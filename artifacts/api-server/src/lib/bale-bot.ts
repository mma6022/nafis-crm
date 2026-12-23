/**
 * «گفتگوی بله داخل پنل کارشناس» (Bale Bot API inbox) — v1.0, design: nafis-design/screens/bale (Armita v1.0) + Mohammad's decisions.
 *
 * One Bale bot per sales expert. Customers message the expert's bot; the expert (and admins / sales managers, author shown
 * internally only — the customer always sees the bot) answers from the CRM. NOTHING is ever sent automatically: no greeting,
 * no auto-reply, no keyboard removal. Every outbound message is one explicit click by a CRM user.
 *
 * Flags (call_queue_settings, absent/≠'1' = OFF):
 *   flag.bale_bot                 master. OFF → every /api/bale-bot route falls through (404 as before), no schema is created,
 *                                 the supervisor does ONE settings SELECT per tick and nothing else: no poller, no network.
 *   flag.bale_bot.user.<users.id> per user: that user sees the inbox / admin page; that expert's bot is polled only while ON.
 * Settings (same table): bale_bot.no_send_sp = comma list of salesperson ids whose bot never sends (default "4": Ghasemi,
 *   «فعلاً هیچی نفرست»).
 *
 * Bale (docs.bale.ai): https://tapi.bale.ai/bot<token>/<method>; getUpdates long-poll (offset / limit ≤100 / timeout);
 * getFile links last 1 h → every inbound file ≤20 MB is copied into BALE_BOT_FILES_DIR; send: text ≤4096, photo ≤10 MB,
 * file ≤50 MB, voice = ogg ≤1 MB (else sent as a file); delete own message ≤48 h; 429 carries parameters.retry_after.
 * No delivered/read receipts exist → statuses are sending / sent / failed only.
 *
 * Tokens: only via the admin wizard (masked field) → sealed with bale-bot-crypto.ts (own key file, AAD = row + expert).
 * A token is never returned, never logged, never in argv, never in an error: every error text passes redact().
 */
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { crmDb, execute, executeChanges, queryRow, queryRows, runImmediateTransaction } from "./crm-db";
import { isSalesManagerUser, roleSql } from "./sales-manager";
import { baleBotAad, openBotToken, sealBotToken, type BotKeyEnv } from "./bale-bot-crypto";
import * as baleContact from "./bale-contact";
import * as customerBale from "./customer-bale";
import * as contactSync from "./bale-contact-sync";
import { cbMakeIdentityFn } from "./customer-bale-identity";
import { cbMakeCreditFns } from "./customer-bale-credit";
import { FLOW_API_BASE, botPlatform, isMetaPlatform } from "./customer-bot-platform";
import { META_KYC_KB_PREFIX, createMetaKycSession, isMetaKycTrigger, metaKycPromptText, metaKycReplyMarkup } from "./meta-kyc";
import * as signReminder from "./bale-sign-reminder";
import { isTraineeSalesperson, BASE_TRAINEE_SALESPERSON_IDS } from "./multi-team";

export const BB_FLAG = "flag.bale_bot";
export const bbUserFlag = (userId: number) => `${BB_FLAG}.user.${userId}`;
export const BB_EXCLUDED_USER_IDS = [29];
export const BB_TRAINEE_SALESPERSON_IDS: number[] = [...BASE_TRAINEE_SALESPERSON_IDS]; // t1105: empty; was [5, 19, 20]
/** Non-salesperson logins that get their own Bale bot inbox exactly like an expert (Bale inbox only; role/permissions untouched).
 * 7 = Sarina Tajik (registrar) — Mohammad, PM card t826s3343, 2026-11-04. */
export const BB_EXTRA_EXPERT_USER_IDS = [7];
export const BB_LIMITS = { textMax: 4096, inMaxBytes: 20 * 1024 * 1024, photoBytes: 10 * 1024 * 1024, fileBytes: 50 * 1024 * 1024, voiceBytes: 1024 * 1024, deleteHours: 48 } as const;
export const BB_API = "https://tapi.bale.ai";
export const ASK_CONTACT_TEXT = "بی‌زحمت شماره‌تون رو با دکمه‌ی زیر بفرستید تا پرونده‌تون رو پیدا کنم.";
export const ASK_CONTACT_BUTTON = "اشتراک شماره";

/* ---------------- redaction ---------------- */
const TOKEN_RE = /\d{3,15}:[A-Za-z0-9_-]{16,}/g;
/** Removes bot<token> from URLs and anything token-shaped; also every exact token passed in. */
export function redact(s: unknown, ...tokens: (string | null | undefined)[]): string {
  let t = String(s ?? "");
  for (const k of tokens) if (k && k.length >= 8) t = t.split(k).join("<redacted>");
  return t.replace(/bot[^/\s"']+/gi, m => (/\d+:/.test(m) ? "bot<redacted>" : m)).replace(TOKEN_RE, "<redacted>").slice(0, 300);
}
export const tokenShapeOk = (t: string) => /^\d{3,15}:[A-Za-z0-9_-]{16,128}$/.test(t);
type ShSendHooks = {
  shReplyMarkup: (keyboard: string | null | undefined) => Record<string, unknown> | null;
  shOnOutboxSettled: (outMsgId: number, status: "sent" | "failed", errorCode: string | null) => void;
  shClaimStartParam: (bot: { id: number; user_id: number }, chatRow: number, text: string | null | undefined) => boolean;
  shAutoKeyboard: (keyboard: string | null | undefined) => boolean;
  shFailReasonFa: (code: string | null | undefined) => string;
  shRetryable: (code: string | null | undefined) => boolean;
  shRedirectTick: (limit?: number) => void;
};
let shSendHooks: ShSendHooks | null = null;
export const setShSendHooks = (h: ShSendHooks | null) => { shSendHooks = h; };
/** t1122 (flag.bale_broadcast_v1, default OFF): /stop opt-out + campaign tag in the inbox. Set by lib/bale-broadcast; null = no-op. */
export type BroadcastHooks = { onInbound: (bot: BotRow, chatRow: number, text: string | null | undefined) => "stop" | null; messageExtra: (m: any) => { campaign?: boolean; noRetry?: boolean } | null };
let broadcastHooks: BroadcastHooks | null = null;
export const setBroadcastHooks = (h: BroadcastHooks | null) => { broadcastHooks = h; };
/* t1154: platform-bot delivery (social-bots.ts). Injected to keep bale-bot.ts free of an import cycle. */
let platformSendHook: ((m: any, bot: BotRow) => Promise<void>) | null = null;
export const setPlatformSendHook = (h: typeof platformSendHook) => { platformSendHook = h; };


/* ---------------- flags ---------------- */
const setting = (k: string) => { try { return queryRow<{ value: string }>("SELECT value FROM call_queue_settings WHERE key=?", [k])?.value; } catch { return undefined; } };
export const bbMasterOn = () => setting(BB_FLAG) === "1";
export const bbUserOn = (userId: number) => setting(bbUserFlag(userId)) === "1";
export const bbNoSendSp = (): number[] => (setting("bale_bot.no_send_sp") ?? "4").split(",").map(Number).filter(n => Number.isInteger(n) && n > 0);

/* ---------------- schema (lazy, only while ON) ---------------- */
let schemaReady = false;
export function ensureBaleBotSchema(): void {
  if (schemaReady) { ensureBaleBotDirIndex(); return; }
  crmDb.exec(`
    CREATE TABLE IF NOT EXISTS bale_bots(
      id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL UNIQUE, token_ct TEXT, token_key_id TEXT,
      bot_user_id TEXT, bot_username TEXT, bot_name TEXT, status TEXT NOT NULL DEFAULT 'off', next_offset INTEGER NOT NULL DEFAULT 0,
      backlog_skipped INTEGER NOT NULL DEFAULT 0, connected_at TEXT, last_poll_at TEXT, last_ok_at TEXT, last_error TEXT,
      created_by INTEGER, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS bale_bot_updates(bot_id INTEGER NOT NULL, update_id INTEGER NOT NULL, at TEXT NOT NULL, PRIMARY KEY(bot_id, update_id));
    CREATE TABLE IF NOT EXISTS bale_bot_chats(
      id INTEGER PRIMARY KEY AUTOINCREMENT, bot_id INTEGER NOT NULL, chat_id TEXT NOT NULL, bale_user_id TEXT, first_name TEXT, last_name TEXT,
      username TEXT, bio TEXT, profile_checked INTEGER NOT NULL DEFAULT 0, customer_id INTEGER, link_method TEXT, linked_at TEXT, linked_by INTEGER,
      verified_phone TEXT, lead_phone_verified INTEGER, contact_asked_at TEXT, match_note TEXT, unread INTEGER NOT NULL DEFAULT 0, last_at TEXT, last_preview TEXT, last_out INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL, UNIQUE(bot_id, chat_id));
    CREATE INDEX IF NOT EXISTS ix_bbc_customer ON bale_bot_chats(customer_id);
    CREATE INDEX IF NOT EXISTS ix_bbc_last ON bale_bot_chats(bot_id, last_at);
    CREATE TABLE IF NOT EXISTS bale_bot_messages(
      id INTEGER PRIMARY KEY AUTOINCREMENT, chat_row INTEGER NOT NULL, dir TEXT NOT NULL, bale_message_id INTEGER, kind TEXT NOT NULL,
      text TEXT, file_id TEXT, file_name TEXT, mime TEXT, size INTEGER, duration INTEGER, file_path TEXT, file_state TEXT,
      contact_phone TEXT, contact_name TEXT, contact_own INTEGER, lat REAL, lng REAL, reply_to INTEGER, send_as TEXT, keyboard TEXT,
      status TEXT, error_code TEXT, retry_at TEXT, tries INTEGER NOT NULL DEFAULT 0, edited_at TEXT, deleted_at TEXT, author_user_id INTEGER,
      sent_at TEXT, created_at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS ix_bbm_chat ON bale_bot_messages(chat_row, id);
    CREATE INDEX IF NOT EXISTS ix_bbm_status ON bale_bot_messages(status, retry_at);
    CREATE INDEX IF NOT EXISTS ix_bbm_chat_dir ON bale_bot_messages(chat_row, dir, id);
    CREATE TABLE IF NOT EXISTS bale_bot_notices(
      id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, kind TEXT NOT NULL, chat_row INTEGER, customer_id INTEGER, actor_user_id INTEGER,
      at TEXT NOT NULL, seen_at TEXT);
    CREATE INDEX IF NOT EXISTS ix_bbn_user ON bale_bot_notices(user_id, seen_at);
    CREATE TABLE IF NOT EXISTS bale_bot_log(
      id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, user_id INTEGER, bot_id INTEGER, chat_row INTEGER, customer_id INTEGER,
      action TEXT NOT NULL, outcome TEXT NOT NULL, detail TEXT);
  `);
  try { crmDb.exec("ALTER TABLE bale_bot_chats ADD COLUMN lead_phone_verified INTEGER"); } catch { /* already there */ }
  schemaReady = true;
  ensureBaleBotDirIndex();
}
/** Additive (t1021). Split from ensureBaleBotSchema so a live process that already set schemaReady still gets the index on the next request. */
let dirIndexReady = false;
export function ensureBaleBotDirIndex(): void {
  if (dirIndexReady) return;
  try { crmDb.exec("CREATE INDEX IF NOT EXISTS ix_bbm_chat_dir ON bale_bot_messages(chat_row, dir, id)"); } catch { /* already there or no db */ }
  dirIndexReady = true;
}
export const _resetSchemaFlagForTests = () => { schemaReady = false; dirIndexReady = false; sentViaReady = false; };
/** t1361: which bot (bale_bots.id) actually delivered an outbound row — the expert's own bot, the shared «نفیس وام» bot, or the own-bot fallback.
 *  Delete / edit must call Bale with the token of the bot that sent the message. NULL = older row (resolved from bale_bot_log / retry). */
let sentViaReady = false;
export function ensureBaleBotSentViaColumn(): void {
  if (sentViaReady) return;
  try {
    const cols = queryRows<{ name: string }>("PRAGMA table_info(bale_bot_messages)");
    if (cols.length && !cols.some((c) => c.name === "sent_via_bot_id")) crmDb.exec("ALTER TABLE bale_bot_messages ADD COLUMN sent_via_bot_id INTEGER");
    sentViaReady = cols.length > 0;
  } catch { /* table not there yet or column added concurrently */ }
}
function recordSentVia(msgId: number, botId: number | null | undefined): void {
  if (!botId) return;
  ensureBaleBotSentViaColumn();
  try { executeChanges("UPDATE bale_bot_messages SET sent_via_bot_id=? WHERE id=?", [botId, msgId]); } catch { /* never breaks a delivered send */ }
}

/** Audit: ids, codes and counts only — never a token, phone or message text. */
export function bbLog(o: { userId?: number | null; botId?: number | null; chatRow?: number | null; customerId?: number | null; action: string; outcome: string; detail?: Record<string, string | number | boolean | null> }) {
  try {
    execute("INSERT INTO bale_bot_log(at,user_id,bot_id,chat_row,customer_id,action,outcome,detail) VALUES(?,?,?,?,?,?,?,?)",
      [new Date().toISOString(), o.userId ?? null, o.botId ?? null, o.chatRow ?? null, o.customerId ?? null, o.action, o.outcome, o.detail ? redact(JSON.stringify(o.detail)) : null]);
  } catch { /* never breaks the caller */ }
}

/* ---------------- in-app notices (v1.1: mgr_sent / chat_mgr, link_other / file_other). No push in v1.0. ---------------- */
export type NoticeKind = "mgr_wrote" | "linked_other" | "file_other";
export function bbNotice(userId: number | null | undefined, kind: NoticeKind, o: { chatRow?: number; customerId?: number | null; actor?: number | null } = {}) {
  if (!userId || BB_EXCLUDED_USER_IDS.includes(userId)) return;
  // one open notice per (user, kind, chat): repeated manager messages refresh it instead of piling up
  const open = queryRow<{ id: number }>("SELECT id FROM bale_bot_notices WHERE user_id=? AND kind=? AND chat_row IS ? AND seen_at IS NULL", [userId, kind, o.chatRow ?? null]);
  if (open) executeChanges("UPDATE bale_bot_notices SET at=?, actor_user_id=? WHERE id=?", [new Date().toISOString(), o.actor ?? null, open.id]);
  else execute("INSERT INTO bale_bot_notices(user_id,kind,chat_row,customer_id,actor_user_id,at) VALUES(?,?,?,?,?,?)", [userId, kind, o.chatRow ?? null, o.customerId ?? null, o.actor ?? null, new Date().toISOString()]);
}
/** Users who own a customer's file (salesperson login(s) of customers.salesperson_id). */
export const fileOwnerUsers = (customerId: number) => queryRows<{ id: number }>(
  "SELECT u.id FROM users u JOIN customers c ON c.salesperson_id=u.salesperson_id WHERE c.id=? AND u.role='salesperson' AND u.active=1", [customerId]).map(r => r.id);

/* ---------------- users / access ---------------- */
export type BbUser = { id: number; role: string; base_role: string; salesperson_id: number | null; active: number; full_name: string | null; username: string };
export const bbUser = (id: number) => queryRow<BbUser>(`SELECT id,${roleSql()} AS role,role AS base_role,salesperson_id,active,full_name,username FROM users WHERE id=?`, [id]);
export const nameOf = (u: { full_name?: string | null; username?: string; id: number } | undefined | null) => u ? (u.full_name || u.username || `کاربر ${u.id}`) : null;
export function isBotExpert(u: BbUser | undefined | null): boolean {
  if (!u || u.active === 0 || BB_EXCLUDED_USER_IDS.includes(u.id)) return false;
  if (BB_EXTRA_EXPERT_USER_IDS.includes(u.id)) return true;
  return u.role === "salesperson" && !!u.salesperson_id && !isTraineeSalesperson(Number(u.salesperson_id));
}
/** "all" = admin + sales manager (read + write every chat); "own" = an expert's own bot; null = no access. Needs both flags. */
function bbBaseView(u: BbUser | undefined | null): "all" | "own" | null {
  if (!u || u.active === 0 || BB_EXCLUDED_USER_IDS.includes(u.id) || !bbMasterOn() || !bbUserOn(u.id)) return null;
  if (u.role === "admin") return "all";
  return isBotExpert(u) ? "own" : null;
}
/** «مدیریت فروش» v1.3 view level per person/team (own / all / none). Only narrows or re-levels a user who already has access
 * (both bale flags ON); never opens the inbox to someone the flags keep out. No hook / flag OFF → exactly the base view. */
type BbViewHook = (u: BbUser, base: "all" | "own") => "all" | "own" | null;
let viewHook: BbViewHook | null = null;
export const setBbViewHook = (h: BbViewHook | null) => { viewHook = h; };
export function bbView(u: BbUser | undefined | null): "all" | "own" | null {
  const b = bbBaseView(u);
  return b && viewHook ? viewHook(u!, b) : b;
}
/** Bot admin stays role-based (admin / sales manager), independent of the inbox view level. */
export const bbCanManage = (u: BbUser | undefined | null) => bbBaseView(u) === "all" && bbView(u) !== null;

/* ---------------- Bale HTTP (fetch is replaceable for tests; the URL never leaves this function) ---------------- */
type FetchLike = (url: string, init?: any) => Promise<Response>;
let fetchImpl: FetchLike = (u, i) => fetch(u, i);
export const setBaleBotFetch = (f: FetchLike | null) => { fetchImpl = f ?? ((u, i) => fetch(u, i)); };
export type ApiResult<T = any> = { ok: true; result: T } | { ok: false; code: number; description: string; retryAfter: number | null; network?: boolean };
export async function baleCall<T = any>(token: string, method: string, body?: Record<string, unknown> | FormData, timeoutMs = 20_000): Promise<ApiResult<T>> {
  return botApiCall<T>(BB_API, token, method, body, timeoutMs);
}
/** t1247: the same Bot API call against any Bot-API-compatible messenger (Bale: BB_API, Telegram: FLOW_API_BASE.telegram). */
export async function botApiCall<T = any>(apiBase: string, token: string, method: string, body?: Record<string, unknown> | FormData, timeoutMs = 20_000): Promise<ApiResult<T>> {
  const url = `${apiBase}/bot${token}/${method}`;
  try {
    const isForm = typeof FormData !== "undefined" && body instanceof FormData;
    const r = await fetchImpl(url, { method: "POST", signal: AbortSignal.timeout(timeoutMs),
      headers: isForm ? undefined : { "content-type": "application/json" }, body: isForm ? body : JSON.stringify(body ?? {}) });
    const j: any = await r.json().catch(() => null);
    if (j && j.ok === true) return { ok: true, result: j.result as T };
    return { ok: false, code: Number(j?.error_code ?? r.status) || r.status, description: redact(j?.description ?? `http_${r.status}`, token),
      retryAfter: Number(j?.parameters?.retry_after) > 0 ? Number(j.parameters.retry_after) : null };
  } catch (e: any) {
    return { ok: false, code: 0, description: redact(e?.name === "TimeoutError" ? "timeout" : e?.message ?? "network", token), retryAfter: null, network: true };
  }
}
/** Streams https://tapi.bale.ai/file/bot<token>/<file_path> into dest, capped at maxBytes. */
async function baleDownload(token: string, filePath: string, dest: string, maxBytes: number, apiBase: string = BB_API): Promise<"ok" | "too_big" | "error"> {
  const url = `${apiBase}/file/bot${token}/${filePath.replace(/^\/+/, "")}`;
  try {
    const r = await fetchImpl(url, { method: "GET", signal: AbortSignal.timeout(120_000) });
    if (!r.ok || !r.body) return "error";
    const len = Number(r.headers.get("content-length") ?? 0); if (len > maxBytes) return "too_big";
    fs.mkdirSync(path.dirname(dest), { recursive: true, mode: 0o700 });
    const tmp = dest + ".part"; const fd = fs.openSync(tmp, "w", 0o600); let total = 0;
    try {
      for await (const chunk of r.body as any as AsyncIterable<Uint8Array>) {
        total += chunk.byteLength; if (total > maxBytes) { fs.closeSync(fd); fs.rmSync(tmp, { force: true }); return "too_big"; }
        fs.writeSync(fd, chunk);
      }
    } finally { try { fs.closeSync(fd); } catch { /* closed */ } }
    fs.renameSync(tmp, dest); return "ok";
  } catch { return "error"; }
}

/* ---------------- environment ---------------- */
export type BbEnv = BotKeyEnv & { BALE_BOT_FILES_DIR?: string };
let envImpl: () => BbEnv = () => process.env as BbEnv;
export const setBaleBotEnv = (f: () => BbEnv) => { envImpl = f; };
export const filesDir = () => envImpl().BALE_BOT_FILES_DIR || path.join(path.dirname(path.resolve(process.env.CRM_DATABASE_PATH || "crm.db")), "bale-bot-files");

type BotRow = { id: number; user_id: number; token_ct: string | null; token_key_id: string | null; bot_user_id: string | null; bot_username: string | null; bot_name: string | null;
  status: string; next_offset: number; backlog_skipped: number; connected_at: string | null; last_poll_at: string | null; last_ok_at: string | null; last_error: string | null };
export const botById = (id: number) => queryRow<BotRow>("SELECT * FROM bale_bots WHERE id=?", [id]);
export const botOfUser = (userId: number) => queryRow<BotRow>("SELECT * FROM bale_bots WHERE user_id=?", [userId]);
export function botToken(b: BotRow): string | null {
  if (!b.token_ct) return null;
  if (Number(b.user_id) < 0) return null; // t1154: a Telegram / Rubika platform-bot token never reaches tapi.bale.ai (social-bots.ts opens its own)
  try {
    const o = openBotToken(envImpl(), b.token_ct, baleBotAad(b.id, b.user_id));
    if (o.rotated) executeChanges("UPDATE bale_bots SET token_ct=?, token_key_id=? WHERE id=?", [o.rotated.value, o.rotated.keyId, b.id]);
    return o.plaintext;
  } catch { return null; }
}
/** Sentinel users.id for the shared «نفیس وام» customer bot (no owner expert). */
export const BB_SHARED_BOT_USER_ID = 0;
export const isSharedCustomerBot = (b: { user_id: number } | null | undefined) => !!b && Number(b.user_id) === BB_SHARED_BOT_USER_ID;
export const botSends = (b: BotRow) => {
  if (isSharedCustomerBot(b)) return true;
  const u = bbUser(b.user_id); return !!u && !bbNoSendSp().includes(Number(u.salesperson_id));
};
/* t1004: every expert-initiated Bale send goes out through the shared «نفیس وام» bot while this flag is '1' (default OFF = today's routing).
 * Replies inside a customer's own bot conversation (menu / filing / contact-ask keyboards) and the redirect «start» link stay on the bot the customer is talking to. */
export const BB_SHARED_ROUTE_FLAG = "flag.bale_send_via_shared_v1";
export const sharedRouteOn = () => setting(BB_SHARED_ROUTE_FLAG) === "1";
export function sharedSendBot(): BotRow | undefined {
  const b = queryRow<BotRow>("SELECT * FROM bale_bots WHERE user_id=?", [BB_SHARED_BOT_USER_ID]);
  return b && b.status === "on" && !!b.token_ct && botLive(b) && botSends(b) ? b : undefined;
}
/** True when expert-initiated sends can go through the shared bot right now (flag ON and the shared bot is live). */
export const sharedRouteAvailable = () => sharedRouteOn() && !!sharedSendBot();
/** Expert-initiated rows only: typed / ready / quick / workspace / sign-reminder (author set) and social-hub auto sends. Never bot-conversation or redirect rows. */
export function routableViaShared(m: { author_user_id?: number | null; keyboard?: string | null }): boolean {
  const k = m.keyboard ?? "";
  if (k.startsWith("sh_start:") || k === "contact" || k.startsWith("cb_")) return false;
  return m.author_user_id != null || k === "sh_auto";
}
/* t1007: paid Bale business messaging («سفیر», https://docs.bale.ai/safir) for customers who never started any bot.
 * Flag flag.bale_business_paid_send_v1 (default OFF). Needs the organisation «Api Access Key» from the Bale business panel (business.bale.ai),
 * stored sealed (AES-256-GCM, same key file as bot tokens) and never returned. Shared «نفیس وام» bot only. Text (+ url buttons) only.
 * Per-day cap bale_paid.daily_cap (Tehran day, default 200 attempts). Every attempt carries request_id nafisvam-out-<id> (Safir idempotency). */
export const BB_PAID_FLAG = "flag.bale_business_paid_send_v1";
export const BB_PAID_CAP_KEY = "bale_paid.daily_cap";
export const BB_PAID_CAP_DEFAULT = 200;
export const SAFIR_SEND_URL = "https://safir.bale.ai/api/v3/send_message";
const PAID_AAD = "bale-safir-key:1";
let paidSchemaOk = false;
function ensurePaidSchema() {
  if (paidSchemaOk) return;
  crmDb.exec(`CREATE TABLE IF NOT EXISTS bale_paid_config(id INTEGER PRIMARY KEY CHECK(id=1), key_ct TEXT, key_key_id TEXT, updated_by INTEGER, updated_at TEXT)`);
  paidSchemaOk = true;
}
export const _resetPaidSchemaForTests = () => { paidSchemaOk = false; };
export const paidRouteOn = () => setting(BB_PAID_FLAG) === "1";
export function paidDailyCap(): number {
  const n = Number(setting(BB_PAID_CAP_KEY)); return Number.isInteger(n) && n >= 0 && n <= 100000 ? n : BB_PAID_CAP_DEFAULT;
}
function paidKeyRow() { ensurePaidSchema(); return queryRow<{ key_ct: string | null; updated_at: string | null; updated_by: number | null }>("SELECT key_ct, updated_at, updated_by FROM bale_paid_config WHERE id=1"); }
export const paidKeySaved = () => !!paidKeyRow()?.key_ct;
function paidKey(): string | null {
  const r = paidKeyRow(); if (!r?.key_ct) return null;
  try { return openBotToken(envImpl(), r.key_ct, PAID_AAD).plaintext; } catch { return null; }
}
/** Saves (or with "" clears) the Safir key. Never logged, never returned. */
export function savePaidKey(plain: string, userId: number | null) {
  ensurePaidSchema();
  const v = String(plain ?? "").trim(); const t = new Date().toISOString();
  if (!v) { execute("INSERT INTO bale_paid_config(id,key_ct,key_key_id,updated_by,updated_at) VALUES(1,NULL,NULL,?,?) ON CONFLICT(id) DO UPDATE SET key_ct=NULL,key_key_id=NULL,updated_by=excluded.updated_by,updated_at=excluded.updated_at", [userId, t]); bbLog({ userId, action: "paid.key", outcome: "cleared" }); return; }
  if (v.length < 8 || v.length > 512 || /\s/.test(v)) throw new Error("bad_key");
  const sealed = sealBotToken(envImpl(), v, PAID_AAD);
  execute("INSERT INTO bale_paid_config(id,key_ct,key_key_id,updated_by,updated_at) VALUES(1,?,?,?,?) ON CONFLICT(id) DO UPDATE SET key_ct=excluded.key_ct,key_key_id=excluded.key_key_id,updated_by=excluded.updated_by,updated_at=excluded.updated_at", [sealed.value, sealed.keyId, userId, t]);
  bbLog({ userId, action: "paid.key", outcome: "saved" });
}
/** Numeric Bale id of the shared bot (Safir bot_id). */
export function sharedBotNumericId(): number | null {
  const b = sharedSendBot(); const n = Number(b?.bot_user_id); return Number.isSafeInteger(n) && n > 0 ? n : null;
}
export const paidRouteAvailable = () => paidRouteOn() && !!sharedSendBot() && !!sharedBotNumericId() && paidKeySaved();
/** 09xxxxxxxxx / 9xxxxxxxxx / 989xxxxxxxxx / +989… → 989xxxxxxxxx (Safir format); anything else → null. */
export function safirPhone(raw: string | null | undefined): string | null {
  const d = String(raw ?? "").replace(/[۰-۹]/g, (x) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(x))).replace(/\D/g, "");
  const m = d.match(/^(?:0098|98|0)?(9\d{9})$/); return m ? `98${m[1]}` : null;
}
export function customerSafirPhone(customerId: number | null | undefined): string | null {
  if (!customerId) return null;
  return safirPhone(queryRow<{ phone: string | null }>("SELECT phone FROM customers WHERE id=?", [customerId])?.phone);
}
function tehranDayStartIso(now = Date.now()): string {
  const off = 3.5 * 3600_000, day = 86400_000; return new Date(Math.floor((now + off) / day) * day - off).toISOString();
}
export const paidAttemptsToday = () => Number(queryRow<{ n: number }>("SELECT COUNT(*) n FROM bale_bot_log WHERE action='send.paid' AND outcome='attempt' AND at>=?", [tehranDayStartIso()])?.n ?? 0);
export function paidStatus() {
  const r = paidKeyRow();
  return { flagOn: paidRouteOn(), keySaved: !!r?.key_ct, keyUpdatedAt: r?.updated_at ?? null, dailyCap: paidDailyCap(), attemptsToday: paidAttemptsToday(),
    sharedBotReady: !!sharedSendBot(), botIdKnown: !!sharedBotNumericId(), available: paidRouteAvailable() };
}
/** Placeholder chat row on the shared bot for a customer with no Bale chat yet (chat_id "tel:c<customerId>", no phone stored there). */
export function ensurePaidChat(customerId: number): { chatRow: number; botId: number } | null {
  const b = sharedSendBot(); if (!b) return null;
  const cid = `tel:c${customerId}`;
  const ex = queryRow<{ id: number }>("SELECT id FROM bale_bot_chats WHERE bot_id=? AND chat_id=?", [b.id, cid]);
  if (ex) return { chatRow: Number(ex.id), botId: b.id };
  const name = queryRow<{ name: string | null }>("SELECT name FROM customers WHERE id=?", [customerId])?.name ?? null;
  const t = new Date().toISOString();
  const id = execute("INSERT INTO bale_bot_chats(bot_id,chat_id,first_name,customer_id,link_method,linked_at,profile_checked,created_at) VALUES(?,?,?,?,'paid_phone',?,1,?)", [b.id, cid, name, customerId, t, t]);
  bbLog({ botId: b.id, chatRow: Number(id), customerId, action: "paid.chat", outcome: "created" });
  return { chatRow: Number(id), botId: b.id };
}
export const isPaidChatId = (chatId: string | null | undefined) => String(chatId ?? "").startsWith("tel:");
/** Real (non-tel:) Bale chat for this customer, if any. Prefers a thread that already has inbound. */
export function liveBaleChatForCustomer(customerId: number | null | undefined): { id: number; chat_id: string; bot_id: number } | null {
  if (!customerId) return null;
  return queryRow<{ id: number; chat_id: string; bot_id: number }>(
    `SELECT c.id, c.chat_id, c.bot_id FROM bale_bot_chats c
      WHERE c.customer_id=? AND c.chat_id IS NOT NULL AND c.chat_id NOT LIKE 'tel:%' AND trim(c.chat_id) != ''
      ORDER BY EXISTS(SELECT 1 FROM bale_bot_messages m WHERE m.chat_row=c.id AND m.dir='in') DESC,
               COALESCE(c.last_at,'') DESC, c.id DESC LIMIT 1`,
    [customerId]) ?? null;
}

const SAFIR_ERR: Record<number, string> = { 3: "rate_limited", 4: "paid_bad_input", 8: "invalid_phone", 17: "not_bale_user", 20: "payment_required", 21: "contact_limit", 2: "paid_server" };
export type SafirResult = { ok: true; messageId: string; cost: number | null } | { ok: false; code: string; network?: boolean };
export async function safirSend(key: string, botId: number, phone: string, text: string, markup: Record<string, unknown> | null, requestId: string): Promise<SafirResult> {
  const message: Record<string, unknown> = { text }; if (markup) message.reply_markup = markup;
  try {
    const r = await fetchImpl(SAFIR_SEND_URL, { method: "POST", signal: AbortSignal.timeout(20_000), headers: { "api-access-key": key, "content-type": "application/json" },
      body: JSON.stringify({ request_id: requestId, bot_id: botId, phone_number: phone, message_data: { message } }) } as any);
    let j: any = null; try { j = await r.json(); } catch { j = null; }
    const e = Array.isArray(j?.error_data) && j.error_data.length ? j.error_data[0] : (j?.error && typeof j.error === "object" ? j.error : null);
    if (r.ok && j?.message_id && !e) {
      const c = Number(j.cost ?? j.price ?? j.amount); return { ok: true, messageId: String(j.message_id), cost: Number.isFinite(c) ? c : null };
    }
    if (r.status === 401 || r.status === 403) return { ok: false, code: "paid_key_rejected" };
    if (r.status === 429) return { ok: false, code: "rate_limited" };
    return { ok: false, code: (e && SAFIR_ERR[Number(e.code)]) || `paid_http_${r.status}` };
  } catch { return { ok: false, code: "network", network: true }; }
}
/** Safir only takes inline url / web_app / copy_text buttons: keep a markup only when every button is one of those. */
function paidMarkup(mk: any): Record<string, unknown> | null {
  const rows = mk?.inline_keyboard; if (!Array.isArray(rows) || !rows.length) return null;
  const ok = rows.every((r: any) => Array.isArray(r) && r.every((b: any) => b && typeof b.text === "string" && (b.url || b.web_app || b.copy_text)));
  return ok ? { inline_keyboard: rows.map((r: any[]) => r.map((b) => ({ text: b.text, ...(b.url ? { url: b.url } : b.web_app ? { web_app: b.web_app } : { copy_text: b.copy_text }) }))) } : null;
}

/** v1.3: an expert set to «ربات مشترک» in «مدیریت فروش» keeps the token but the own bot is paused (no poll, no send). No hook → never paused. */
let botPausedHook: ((b: { id: number; user_id: number }) => boolean) | null = null;
export const setBotPausedHook = (h: typeof botPausedHook) => { botPausedHook = h; };
export const botLive = (b: BotRow) => {
  if (isSharedCustomerBot(b)) return b.status === "on" && !!b.token_ct && bbMasterOn();
  return b.status === "on" && !!b.token_ct && bbMasterOn() && bbUserOn(b.user_id) && isBotExpert(bbUser(b.user_id)) && !(botPausedHook && botPausedHook(b));
};

/* ---------------- inbound ---------------- */
const now = () => new Date().toISOString();
const safeName = (s: string) => String(s || "file").replace(/[^\p{L}\p{N}._-]+/gu, "_").slice(-80) || "file";
export const normPhone = (raw: unknown): string | null => {
  let s = String(raw ?? "").replace(/[۰-۹]/g, d => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d))).replace(/[٠-٩]/g, d => String("٠١٢٣٤٥٦٧٨٩".indexOf(d))).replace(/[^\d+]/g, "");
  if (s.startsWith("+98")) s = "0" + s.slice(3); else if (s.startsWith("0098")) s = "0" + s.slice(4); else if (/^98\d{10}$/.test(s)) s = "0" + s.slice(2); else if (/^9\d{9}$/.test(s)) s = "0" + s;
  return /^09\d{9}$/.test(s) ? s : null;
};
const PREVIEW: Record<string, string> = { photo: "عکس", video: "ویدیو", animation: "GIF", voice: "پیام صوتی", audio: "فایل صوتی", document: "فایل", sticker: "استیکر", contact: "شماره", location: "موقعیت مکانی" };
const preview = (kind: string, text: string | null) => (text ? text.replace(/\s+/g, " ").slice(0, 80) : PREVIEW[kind] ?? "پیام");

type Parsed = { kind: string; text: string | null; fileId?: string; fileName?: string | null; mime?: string | null; size?: number | null; duration?: number | null;
  contact?: { phone: string | null; name: string; userId: string | null }; lat?: number; lng?: number };
function parseMessage(m: any): Parsed {
  const cap = m.caption ?? null;
  if (typeof m.text === "string") return { kind: "text", text: m.text };
  if (Array.isArray(m.photo) && m.photo.length) {
    const best = [...m.photo].sort((a, b) => (b.file_size ?? (b.width * b.height || 0)) - (a.file_size ?? (a.width * a.height || 0)))[0];
    return { kind: "photo", text: cap, fileId: best.file_id, size: best.file_size ?? null, mime: "image/jpeg", fileName: "photo.jpg" };
  }
  for (const k of ["voice", "audio", "video", "animation", "document", "sticker"] as const) if (m[k]) {
    const f = m[k];
    return { kind: k, text: cap, fileId: f.file_id, size: f.file_size ?? null, mime: f.mime_type ?? (k === "voice" ? "audio/ogg" : k === "sticker" ? "image/webp" : null),
      fileName: f.file_name ?? (k === "voice" ? "voice.ogg" : k === "sticker" ? "sticker.webp" : k === "video" ? "video.mp4" : null), duration: f.duration ?? null };
  }
  if (m.contact) return { kind: "contact", text: null, contact: { phone: normPhone(m.contact.phone_number), name: [m.contact.first_name, m.contact.last_name].filter(Boolean).join(" "), userId: m.contact.user_id != null ? String(m.contact.user_id) : null } };
  if (m.location) return { kind: "location", text: null, lat: Number(m.location.latitude), lng: Number(m.location.longitude) };
  return { kind: "other", text: cap };
}

/** Matching rule (Mohammad): the phone must be the sender's own (contact.user_id == from.id). Then: own customer of the bot's
 * expert first; otherwise the one customer with that mobile even if another expert owns it (attached to that file). */
/** t1168: stored phones are not all «09…» (live: 573 rows are «+989…»). Compare on the normalized mobile, and also
 *  look at extra numbers (customer_phones), so an existing customer is found instead of a new-lead insert that the
 *  ACTIVE_CUSTOMER_MOBILE_CONFLICT trigger then rejects (share/typed → lead_failed, chat stayed unlinked). */
const mobileKey = (raw: unknown): string | null => {
  let d = String(raw ?? "").replace(/[۰-۹]/g, x => String("۰۱۲۳۴۵۶۷۸۹".indexOf(x))).replace(/[٠-٩]/g, x => String("٠١٢٣٤٥٦٧٨٩".indexOf(x))).replace(/\D/g, "");
  if (d.startsWith("0098")) d = d.slice(4); else if (d.startsWith("98") && d.length === 12) d = d.slice(2);
  if (d.length === 10 && d.startsWith("9")) d = "0" + d;
  return /^09\d{9}$/.test(d) ? d : null;
};
export function matchPhone(phone: string, ownerSp: number | null): { customerId: number; own: boolean } | { many: true } | null {
  const key = mobileKey(phone);
  const all = queryRows<{ id: number; salesperson_id: number | null; phone: string | null; status: string | null }>("SELECT id,salesperson_id,phone,status FROM customers WHERE merged_into_customer_id IS NULL ORDER BY id");
  let extraIds = new Set<number>();
  if (key) {
    try { extraIds = new Set(queryRows<{ customer_id: number; phone: string | null }>("SELECT customer_id, phone FROM customer_phones").filter(r => mobileKey(r.phone) === key).map(r => Number(r.customer_id))); } catch { /* table absent */ }
  }
  const hits = all.filter(r => r.phone === phone || (key != null && (mobileKey(r.phone) === key || extraIds.has(Number(r.id)))));
  // Prefer active files; a cancelled-only match keeps today's behaviour.
  const active = hits.filter(r => (r.status ?? "in_progress") !== "cancelled");
  const rows = active.length ? active : hits;
  if (!rows.length) return null;
  const own = rows.filter(r => ownerSp != null && r.salesperson_id === ownerSp);
  if (own.length === 1) return { customerId: own[0].id, own: true };
  if (own.length > 1 || rows.length > 1) return { many: true };
  return { customerId: rows[0].id, own: false };
}

/** t1247: identity / credit providers of the customer flow. Production = SAPI / Shahkar / ics24 as before; fixtures swap in fakes
 *  so a scripted conversation never reaches a real identity, credit or SMS service. */
type FlowDeps = { identityFn: typeof cbMakeIdentityFn; creditFns: typeof cbMakeCreditFns };
const realFlowDeps: FlowDeps = { identityFn: cbMakeIdentityFn, creditFns: cbMakeCreditFns };
let flowDeps: FlowDeps = realFlowDeps;
export const setCustomerFlowDepsForTests = (d: FlowDeps | null) => { flowDeps = d ?? realFlowDeps; };

/**
 * THE inbound pipeline of every customer bot (t1247 / t1248u). Takes a Bot-API-shaped update ({ update_id, message | edited_message })
 * from any adapter — Bale (BaleBotWorker.poll) or Telegram (social-bots sbPollOnce, flag.telegram_bot_flow_v1) — stores it in the
 * shared inbox tables and runs the one customer flow (bale-contact → customer-bale). Returns inbound message ids whose file still has
 * to be copied (adapter: copyInboundFile with its API base). Platform differences live in customer-bot-platform.ts, not here.
 * Stores one update (inside a transaction). Returns ids of messages that still need their file copied.
 */
export function storeUpdate(bot: BotRow, u: any): number[] {
  const t = now();
  if (!Number.isSafeInteger(u?.update_id)) return [];
  if (!executeChanges("INSERT OR IGNORE INTO bale_bot_updates(bot_id,update_id,at) VALUES(?,?,?)", [bot.id, u.update_id, t])) return [];
  const edited = !u.message && u.edited_message; const m = u.message ?? u.edited_message;
  if (!m || m.chat?.type !== "private" || !m.from || m.from.is_bot) return [];
  const chatId = String(m.chat.id), fromId = String(m.from.id);
  let c = queryRow<{ id: number; customer_id: number | null }>("SELECT id,customer_id FROM bale_bot_chats WHERE bot_id=? AND chat_id=?", [bot.id, chatId]);
  if (!c) {
    const id = execute("INSERT INTO bale_bot_chats(bot_id,chat_id,bale_user_id,first_name,last_name,username,created_at) VALUES(?,?,?,?,?,?,?)",
      [bot.id, chatId, fromId, m.from.first_name ?? null, m.from.last_name ?? null, m.from.username ?? null, t]);
    c = { id, customer_id: null }; bbLog({ botId: bot.id, chatRow: id, action: "chat.new", outcome: "ok" });
  } else executeChanges("UPDATE bale_bot_chats SET first_name=COALESCE(?,first_name), last_name=COALESCE(?,last_name), username=COALESCE(?,username) WHERE id=?",
    [m.from.first_name ?? null, m.from.last_name ?? null, m.from.username ?? null, c.id]);
  const p = parseMessage(m);
  // t1057: remember whether this very update linked the chat through a redirect «start» link, so the welcome + menu go out below.
  let linkedByStartLink = false;
  if (p.text && shSendHooks?.shClaimStartParam(bot, c.id, p.text)) {
    const fresh = queryRow<{ id: number; customer_id: number | null }>("SELECT id,customer_id FROM bale_bot_chats WHERE id=?", [c.id]);
    if (fresh) { linkedByStartLink = !c.customer_id && !!fresh.customer_id; c = fresh; }
  }
  if (edited) {
    executeChanges("UPDATE bale_bot_messages SET text=?, edited_at=? WHERE chat_row=? AND dir='in' AND bale_message_id=?", [p.text, t, c.id, m.message_id]);
    return [];
  }
  const replyTo = m.reply_to_message?.message_id != null
    ? queryRow<{ id: number }>("SELECT id FROM bale_bot_messages WHERE chat_row=? AND bale_message_id=?", [c.id, m.reply_to_message.message_id])?.id ?? null : null;
  const own = p.contact ? (p.contact.userId != null && p.contact.userId === fromId ? 1 : 0) : null;
  const fileState = p.fileId ? (p.size != null && p.size > BB_LIMITS.inMaxBytes ? "too_big" : "pending") : null;
  const mid = execute(`INSERT INTO bale_bot_messages(chat_row,dir,bale_message_id,kind,text,file_id,file_name,mime,size,duration,file_state,contact_phone,contact_name,contact_own,lat,lng,reply_to,created_at)
    VALUES(?,'in',?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`, [c.id, m.message_id ?? null, p.kind, p.text, p.fileId ?? null, p.fileName ?? null, p.mime ?? null, p.size ?? null, p.duration ?? null, fileState,
    p.contact?.phone ?? null, p.contact?.name ?? null, own, p.lat ?? null, p.lng ?? null, replyTo, t]);
  executeChanges("UPDATE bale_bot_chats SET unread=unread+1, last_at=?, last_preview=?, last_out=0 WHERE id=?", [t, preview(p.kind, p.text), c.id]);
  // t1122: /stop on the shared bot = opt-out from campaigns; nothing else (no first-ask, no auto-lead) answers it.
  if (p.kind === "text" && broadcastHooks?.onInbound(bot, c.id, p.text) === "stop") return [];
  // t1036u (flag.bale_contact_sync_v1, default OFF): an unlinked chat whose bale user id is in the synced contact map (or already linked on
  // another bot) is linked here, BEFORE the first-ask below, so the «اشتراک شماره» prompt is skipped for it. Never sends; never throws.
  // t1247: the Bale contact-sync map holds Bale user ids only → never applied to a Telegram / other platform chat.
  if (!c.customer_id && !(Number(bot.user_id) < 0)) contactSync.csOnInbound(c.id);
  // bale-contact v1.1 (flag.bale_contact_v1): when ON, first-ask / typed-pending / auto-lead replace this block.
  // When the flag is OFF this block is unchanged (parity with today's inbox).
  // Meta-safe KYC wizard for unlinked WhatsApp/Instagram users who directly tap/type «درخواست تسهیلات»
  const _metaPlat = botPlatform(bot);
  if (!c.customer_id && isMetaPlatform(_metaPlat) && p.kind === "text" && isMetaKycTrigger(p.text)) {
    const session = createMetaKycSession({
      platform: _metaPlat as "whatsapp" | "instagram",
      chatId,
      chatRow: c.id,
      botId: bot.id,
      customerId: null,
      at: t,
    });
    const prompt = metaKycPromptText(_metaPlat as "whatsapp" | "instagram");
    execute(
      "INSERT INTO bale_bot_messages(chat_row,dir,kind,text,keyboard,status,created_at) VALUES(?,'out','text',?,?,'sending',?)",
      [c.id, prompt, META_KYC_KB_PREFIX + session.token, t],
    );
    executeChanges("UPDATE bale_bot_chats SET last_at=?, last_preview=?, last_out=1 WHERE id=?", [t, preview("text", prompt), c.id]);
    return fileState === "pending" ? [mid] : [];
  }
  if (baleContact.bcFlagOn()) {
    baleContact.ensureBaleContactSchema();
    baleContact.bcAfterInbound(bot, c.id, { kind: p.kind, text: p.text, contact: p.contact, fromId, contactOwn: own, isNewChat: false });
    const after = queryRow<any>("SELECT * FROM bale_bot_chats WHERE id=?", [c.id]);
    if (after && customerBale.cbAnyFlagOn()) {
      customerBale.ensureCustomerBaleSchema();
      const linkedNow = (after.customer_id && !c.customer_id) || linkedByStartLink; // t1057: a start-link link also gets the welcome + menu
      if (linkedNow) {
        const cust = queryRow<{ first_name: string; last_name: string; name: string }>("SELECT first_name, last_name, name FROM customers WHERE id=?", [after.customer_id]);
        const nm = cust ? (cust.first_name || cust.name || "") : "";
        customerBale.cbWelcomeAfterLink(after, bot, nm);
      } else if (after.customer_id) {
        const cust = queryRow<{ first_name: string; last_name: string; name: string }>("SELECT first_name, last_name, name FROM customers WHERE id=?", [after.customer_id]);
        const nm = cust ? (cust.first_name || cust.name || "") : "";
        customerBale.cbEnqueueInbound({
          chat: after, bot, customerId: after.customer_id, customerName: nm,
          text: p.kind === "text" ? (p.text ?? "") : (p.kind === "photo" ? "ارسال عکس" : ""),
          hasPhoto: p.kind === "photo",
          identityFn: customerBale.cbIdentityStepsOn() ? flowDeps.identityFn(after.customer_id) : undefined,
          ...flowDeps.creditFns(after.customer_id), // t1068: Shahkar → OTP → verify (these hooks used to be missing, so no code was ever sent)
        });
      }
    }
  } else if (p.contact && own === 1 && p.contact.phone) {
    executeChanges("UPDATE bale_bot_chats SET verified_phone=? WHERE id=?", [p.contact.phone, c.id]);
    if (c.customer_id == null) {
      const owner = bbUser(bot.user_id);
      const hit = matchPhone(p.contact.phone, owner?.salesperson_id ?? null);
      if (hit && "customerId" in hit) {
        executeChanges("UPDATE bale_bot_chats SET customer_id=?, link_method=?, linked_at=?, match_note=NULL WHERE id=?", [hit.customerId, hit.own ? "contact" : "contact_other", t, c.id]);
        bbLog({ botId: bot.id, chatRow: c.id, customerId: hit.customerId, action: "link.contact", outcome: hit.own ? "own" : "other_expert" });
        if (!hit.own) { // owner of the file does not change; both experts are told (link_other / file_other)
          bbNotice(bot.user_id, "linked_other", { chatRow: c.id, customerId: hit.customerId });
          for (const uid of fileOwnerUsers(hit.customerId)) if (uid !== bot.user_id) bbNotice(uid, "file_other", { chatRow: c.id, customerId: hit.customerId });
        }
      } else {
        executeChanges("UPDATE bale_bot_chats SET match_note=? WHERE id=?", [hit ? "many" : "none", c.id]);
        bbLog({ botId: bot.id, chatRow: c.id, action: "link.contact", outcome: hit ? "many" : "no_match" });
      }
    }
  } else if (p.contact) bbLog({ botId: bot.id, chatRow: c.id, action: "link.contact", outcome: "not_own" });
  return fileState === "pending" ? [mid] : [];
}

/** t1247: inbound file copy for any Bot-API adapter (Telegram passes FLOW_API_BASE.telegram). */
export const copyInboundFile = (bot: BotRow, token: string, msgId: number, apiBase: string = FLOW_API_BASE.bale) => copyFile(bot, token, msgId, apiBase);
async function copyFile(bot: BotRow, token: string, msgId: number, apiBase: string = BB_API): Promise<void> {
  const m = queryRow<{ id: number; chat_row: number; file_id: string; file_name: string | null }>("SELECT id,chat_row,file_id,file_name FROM bale_bot_messages WHERE id=?", [msgId]);
  if (!m) return;
  const g = await botApiCall<{ file_path?: string; file_size?: number }>(apiBase, token, "getFile", { file_id: m.file_id });
  if (!g.ok || !g.result?.file_path) { executeChanges("UPDATE bale_bot_messages SET file_state='error', error_code=? WHERE id=?", [g.ok ? "no_path" : `getFile_${g.code}`, m.id]); return; }
  if ((g.result.file_size ?? 0) > BB_LIMITS.inMaxBytes) { executeChanges("UPDATE bale_bot_messages SET file_state='too_big' WHERE id=?", [m.id]); return; }
  const rel = path.join(String(bot.id), `${m.id}-${crypto.randomBytes(6).toString("hex")}-${safeName(m.file_name ?? path.basename(g.result.file_path))}`);
  const r = await baleDownload(token, g.result.file_path, path.join(filesDir(), rel), BB_LIMITS.inMaxBytes, apiBase);
  executeChanges("UPDATE bale_bot_messages SET file_state=?, file_path=?, size=COALESCE(size,?) WHERE id=?", [r === "ok" ? "stored" : r, r === "ok" ? rel : null, g.result.file_size ?? null, m.id]);
}
async function fetchProfile(bot: BotRow, token: string, chatRow: number) {
  const c = queryRow<{ chat_id: string }>("SELECT chat_id FROM bale_bot_chats WHERE id=? AND profile_checked=0", [chatRow]); if (!c) return;
  const r = await baleCall<{ bio?: string }>(token, "getChat", { chat_id: c.chat_id });
  executeChanges("UPDATE bale_bot_chats SET profile_checked=1, bio=? WHERE id=?", [r.ok ? (r.result?.bio ?? null) : null, chatRow]);
}

/* ---------------- outbound ---------------- */
export type SendKind = "text" | "photo" | "document" | "voice" | "video" | "ask_contact";
const METHOD: Record<string, [string, string]> = { photo: ["sendPhoto", "photo"], document: ["sendDocument", "document"], voice: ["sendVoice", "voice"], video: ["sendVideo", "video"], audio: ["sendAudio", "audio"] };
const ERR_CODE = (r: Extract<ApiResult, { ok: false }>) => r.network ? "network" : r.code === 401 || r.code === 404 ? "token_rejected" : r.code === 403 ? "forbidden" : r.code === 400 ? "bad_request" : `http_${r.code}`;

/** t1247: the reply_markup of a queued row's keyboard key — ONE definition for every messenger adapter (Bale attemptSend, Telegram
 *  sbAttemptPlatformSend), so the customer sees the same buttons everywhere. */
export function outboundReplyMarkup(keyboard: string | null | undefined): Record<string, unknown> | null {
  if (keyboard === "contact") return { keyboard: [[{ text: ASK_CONTACT_BUTTON, request_contact: true }]], resize_keyboard: true, one_time_keyboard: true };
  const metaKyc = metaKycReplyMarkup(keyboard ?? null);
  if (metaKyc) return metaKyc;
  const sr = signReminder.srReplyMarkup(keyboard ?? null);
  let mk = sr ?? customerBale.cbReplyMarkup(keyboard ?? null);
  if (!mk && keyboard && shSendHooks) mk = shSendHooks.shReplyMarkup(keyboard) ?? mk;
  return mk ?? null;
}

/** One attempt for one queued message. 429 → stays «sending» with retry_at; other errors → failed. */
export async function attemptSend(msgId: number): Promise<void> {
  const m = queryRow<any>("SELECT m.*, c.chat_id, c.bot_id, c.customer_id chat_customer_id FROM bale_bot_messages m JOIN bale_bot_chats c ON c.id=m.chat_row WHERE m.id=? AND m.dir='out' AND m.status='sending'", [msgId]);
  if (!m) return;
  // t1154 (flag.social_bots_v1): a chat of a Telegram / Rubika platform bot (bale_bots.user_id<0) is delivered by social-bots.ts on its own platform.
  // No such row exists while the flag is OFF, so this is a no-op for every Bale row.
  if (platformSendHook) { const pb = botById(m.bot_id); if (pb && Number(pb.user_id) < 0) { await platformSendHook(m, pb); return; } }
  // t1024: a tel: placeholder must not stay on Safir when this customer already has a real chat.
  if (isPaidChatId(m.chat_id)) {
    const real = liveBaleChatForCustomer(m.chat_customer_id);
    if (real) { m.chat_id = real.chat_id; m.bot_id = real.bot_id; }
  }
  const own = botById(m.bot_id);
  const fail = (code: string) => { executeChanges("UPDATE bale_bot_messages SET status='failed', error_code=?, retry_at=NULL WHERE id=?", [code, m.id]); bbLog({ botId: m.bot_id, chatRow: m.chat_row, action: "send", outcome: "failed", detail: { code } }); shSendHooks?.shOnOutboxSettled(m.id, "failed", code); };
  const markupOf = () => (m.keyboard === "contact" ? null : outboundReplyMarkup(m.keyboard));
  // t1007: paid business send by phone number (Safir). Returns true when it settled the row (sent / failed / rescheduled).
  const paidSend = async (reason: string): Promise<boolean> => {
    if (!paidRouteAvailable() || !routableViaShared(m)) return false; // only expert-initiated rows ever pay; bot-conversation / contact-ask rows never do
    const sb = sharedSendBot()!; const botNum = sharedBotNumericId(); const key = paidKey();
    if (!botNum || !key) return false;
    if (m.kind !== "text" || !m.text) { fail("paid_text_only"); return true; }
    const phone = customerSafirPhone(m.chat_customer_id); if (!phone) { fail("no_phone"); return true; }
    if (paidAttemptsToday() >= paidDailyCap()) { bbLog({ botId: sb.id, chatRow: m.chat_row, action: "send.paid", outcome: "cap", detail: { cap: paidDailyCap() } }); fail("paid_cap"); return true; }
    bbLog({ userId: m.author_user_id, botId: sb.id, chatRow: m.chat_row, customerId: m.chat_customer_id, action: "send.paid", outcome: "attempt", detail: { reason } });
    executeChanges("UPDATE bale_bot_messages SET tries=tries+1 WHERE id=?", [m.id]);
    const pr = await safirSend(key, botNum, phone, m.text, paidMarkup(markupOf()), `nafisvam-out-${m.id}`);
    if (pr.ok) {
      executeChanges("UPDATE bale_bot_messages SET status='sent', bale_message_id=NULL, sent_at=?, error_code=NULL, retry_at=NULL WHERE id=?", [now(), m.id]);
      recordSentVia(m.id, sb.id);
      bbLog({ userId: m.author_user_id, botId: sb.id, chatRow: m.chat_row, customerId: m.chat_customer_id, action: "send", outcome: "sent", detail: { kind: m.kind, via: "business_paid", safirId: pr.messageId, cost: pr.cost } });
      shSendHooks?.shOnOutboxSettled(m.id, "sent", null);
      return true;
    }
    if (pr.code === "rate_limited" || pr.network) {
      executeChanges("UPDATE bale_bot_messages SET error_code=?, retry_at=? WHERE id=?", [pr.code, new Date(Date.now() + 60_000).toISOString(), m.id]);
      bbLog({ botId: sb.id, chatRow: m.chat_row, action: "send.paid", outcome: pr.code }); return true;
    }
    bbLog({ botId: sb.id, chatRow: m.chat_row, action: "send.paid", outcome: "failed", detail: { code: pr.code } });
    fail(pr.code); return true;
  };
  if (isPaidChatId(m.chat_id)) { if (await paidSend("no_chat")) return; return fail("paid_off"); }
  const ownOk = !!own && botLive(own) && botSends(own);
  const shared = own && !isSharedCustomerBot(own) && sharedRouteOn() && routableViaShared(m) ? sharedSendBot() : undefined;
  const sharedToken = shared ? botToken(shared) : null;
  let bot = shared && sharedToken ? shared : own;
  let token: string | null = shared && sharedToken ? sharedToken : null;
  if (!token) {
    if (!own || !botLive(own)) return fail("bot_off");
    if (!botSends(own)) return fail("no_send");
    token = botToken(own); if (!token) return fail("token_missing");
    bot = own;
  }
  executeChanges("UPDATE bale_bot_messages SET tries=tries+1 WHERE id=?", [m.id]);
  const replyId = m.reply_to ? queryRow<{ bale_message_id: number }>("SELECT bale_message_id FROM bale_bot_messages WHERE id=?", [m.reply_to])?.bale_message_id : null;
  const doSend = async (tk: string): Promise<ApiResult<{ message_id: number }>> => {
    let rr: ApiResult<{ message_id: number }>;
  if (m.kind === "text") {
    const body: Record<string, unknown> = { chat_id: m.chat_id, text: m.text };
    if (replyId) body.reply_to_message_id = replyId;
    const mk = outboundReplyMarkup(m.keyboard);
    if (mk) body.reply_markup = mk;
    rr = await baleCall(tk, "sendMessage", body);
  } else {
    const [method, field] = METHOD[m.send_as ?? m.kind] ?? METHOD.document;
    let buf: Buffer;
    try { buf = fs.readFileSync(path.join(filesDir(), m.file_path)); } catch { return { ok: false, code: 0, network: false, fileMissing: true } as any; }
    const fd = new FormData(); fd.set("chat_id", m.chat_id); if (m.text) fd.set("caption", m.text); if (replyId) fd.set("reply_to_message_id", String(replyId));
    fd.set(field, new Blob([new Uint8Array(buf)], { type: m.mime || "application/octet-stream" }), m.file_name || "file");
    rr = await baleCall(tk, method, fd, 180_000);
  }
    return rr;
  };
  let r = await doSend(token);
  if ((r as any).fileMissing) return fail("file_missing");
  let via = shared && bot === shared ? "shared" : "own";
  // Shared bot could not reach this user (403 / 400 / token): one fallback to the customer's own bot when that bot can send. Nothing was delivered in that case.
  if (!r.ok && via === "shared" && !r.network && r.code !== 429 && !r.retryAfter && ownOk && own) {
    const ot = botToken(own);
    if (ot) { bbLog({ botId: shared!.id, chatRow: m.chat_row, action: "send", outcome: "shared_failed_fallback", detail: { code: ERR_CODE(r as any) } }); r = await doSend(ot); bot = own; via = "own_fallback"; }
  }
  if (r.ok) {
    executeChanges("UPDATE bale_bot_messages SET status='sent', bale_message_id=?, sent_at=?, error_code=NULL, retry_at=NULL WHERE id=?", [r.result?.message_id ?? null, now(), m.id]);
    recordSentVia(m.id, bot!.id);
    bbLog({ userId: m.author_user_id, botId: bot!.id, chatRow: m.chat_row, action: "send", outcome: "sent", detail: { kind: m.kind, via } });
    shSendHooks?.shOnOutboxSettled(m.id, "sent", null);
    return;
  }
  if (r.code === 429 || r.retryAfter) {
    const wait = Math.min(Math.max(r.retryAfter ?? 5, 1), 3600);
    executeChanges("UPDATE bale_bot_messages SET error_code='rate_limited', retry_at=? WHERE id=?", [new Date(Date.now() + wait * 1000).toISOString(), m.id]);
    bbLog({ botId: m.bot_id, chatRow: m.chat_row, action: "send", outcome: "rate_limited", detail: { wait } });
    return;
  }
  if (r.code === 401 || r.code === 404) markTokenRejected(bot!);
  // t1007 + t1024: Safir only when there is still no real chat (tel: already handled above).
  // A 403/400 on a live chat_id is reported as-is (often «forbidden»), not as no_phone.
  fail(ERR_CODE(r));
}
export function markTokenRejected(bot: BotRow) {
  executeChanges("UPDATE bale_bots SET status='err', last_error='token_rejected', updated_at=? WHERE id=?", [now(), bot.id]);
  bbLog({ botId: bot.id, action: "bot.token", outcome: "rejected" });
}

/* ---------------- poller / supervisor ---------------- */
type Poller = { stop: () => void; running: boolean };
export class BaleBotWorker {
  pollers = new Map<number, Poller>();
  private timer: NodeJS.Timeout | null = null;
  private sending = false;
  constructor(private opts: { tickMs?: number; pollTimeoutSec?: number; idleMs?: number } = {}) {}
  start() { if (this.timer) return; this.timer = setInterval(() => { this.tick().catch(() => { /* next tick */ }); }, this.opts.tickMs ?? 10_000); this.timer.unref?.(); this.tick().catch(() => { /* next tick */ }); }
  stopAll() { if (this.timer) clearInterval(this.timer); this.timer = null; for (const p of this.pollers.values()) p.stop(); this.pollers.clear(); }
  /** OFF → one settings SELECT, every poller stopped, nothing else. */
  async tick(): Promise<void> {
    if (!bbMasterOn()) { for (const p of this.pollers.values()) p.stop(); this.pollers.clear(); return; }
    ensureBaleBotSchema();
    const live = queryRows<BotRow>("SELECT * FROM bale_bots WHERE status='on' AND token_ct IS NOT NULL").filter(botLive);
    const ids = new Set(live.map(b => b.id));
    for (const [id, p] of this.pollers) if (!ids.has(id) || !p.running) { p.stop(); this.pollers.delete(id); }
    for (const b of live) if (!this.pollers.has(b.id)) this.pollers.set(b.id, this.poll(b.id));
    await this.flushOutbox();
    try { shSendHooks?.shRedirectTick(); } catch { /* social-hub optional */ }
    await this.flushOutbox();
    void contactSync.csTick().catch(() => { /* t1036u: flag OFF → one settings read; never awaited, never delays the outbox */ });
    if (baleContact.bcFlagOn()) {
      baleContact.ensureBaleContactSchema();
      baleContact.bcTickReminders();
      await this.flushOutbox();
    }
  }
  async flushOutbox(): Promise<void> {
    await customerBale.cbDrainInbound();
    // t1250: filings waiting on the credit report → fetch it and send step 3 when ready (shared by every messenger).
    try { await customerBale.cbTickCreditReports(); } catch { /* retried on the next flush */ }
    if (this.sending || !bbMasterOn()) return; this.sending = true;
    let aborted = false;
    try {
      for (;;) {
        const m = queryRow<{ id: number }>("SELECT id FROM bale_bot_messages WHERE dir='out' AND status='sending' AND (retry_at IS NULL OR retry_at<=?) ORDER BY id LIMIT 1", [now()]);
        if (!m) break;
        try { await attemptSend(m.id); } catch { aborted = true; break; } // retried on the next tick
        const still = queryRow<{ status: string; retry_at: string | null }>("SELECT status,retry_at FROM bale_bot_messages WHERE id=?", [m.id]);
        if (still?.status === "sending" && still.retry_at) continue; // rate limited: others may still go
      }
    } finally { this.sending = false; }
    // t1022: a kick() during this flush returns early (sending lock). If a new row landed, pick it up now
    // instead of waiting for the 10s tick. Do not tight-loop when attemptSend threw.
    if (!aborted) {
      const more = queryRow<{ id: number }>("SELECT id FROM bale_bot_messages WHERE dir='out' AND status='sending' AND (retry_at IS NULL OR retry_at<=?) ORDER BY id LIMIT 1", [now()]);
      if (more) setImmediate(() => { void this.flushOutbox(); });
    }
  }
  private poll(botId: number): Poller {
    const ctl = { stop: () => { st.running = false; }, running: true }; const st = ctl;
    const idle = this.opts.idleMs ?? 1000, timeout = this.opts.pollTimeoutSec ?? 25;
    void (async () => {
      let backoff = idle;
      while (st.running) {
       try {
        const bot = botById(botId);
        if (!bot || !botLive(bot)) break;
        const token = botToken(bot);
        if (!token) { executeChanges("UPDATE bale_bots SET last_error='token_unreadable' WHERE id=?", [botId]); break; }
        // «پیام‌های قبل از وصل شدن نمی‌آید»: the first poll after connecting only moves the offset past the backlog.
        const skip = !bot.backlog_skipped;
        const r = await baleCall<any[]>(token, "getUpdates", skip ? { offset: -1, limit: 1, timeout: 0 } : { offset: bot.next_offset, limit: 100, timeout }, (timeout + 10) * 1000);
        if (!st.running) break;
        executeChanges("UPDATE bale_bots SET last_poll_at=? WHERE id=?", [now(), botId]);
        if (r.ok) {
          backoff = idle;
          const ups = Array.isArray(r.result) ? r.result : [];
          if (skip) {
            const last = ups.reduce((a, u) => Math.max(a, Number(u.update_id) || 0), 0);
            executeChanges("UPDATE bale_bots SET backlog_skipped=1, next_offset=?, last_ok_at=?, last_error=NULL WHERE id=?", [last ? last + 1 : 0, now(), botId]);
            bbLog({ botId, action: "poll.backlog_skip", outcome: "ok", detail: { skipped: ups.length } });
            continue;
          }
          let files: number[] = []; const newChats = new Set<number>();
          if (ups.length) runImmediateTransaction(() => {
            for (const u of ups) {
              const before = queryRow<{ n: number }>("SELECT COUNT(*) n FROM bale_bot_chats WHERE bot_id=?", [botId])!.n;
              files = files.concat(storeUpdate(bot, u));
              if (queryRow<{ n: number }>("SELECT COUNT(*) n FROM bale_bot_chats WHERE bot_id=?", [botId])!.n > before) newChats.add(queryRow<{ id: number }>("SELECT MAX(id) id FROM bale_bot_chats WHERE bot_id=?", [botId])!.id);
            }
            const max = ups.reduce((a, u) => Math.max(a, Number(u.update_id) || 0), bot.next_offset - 1);
            executeChanges("UPDATE bale_bots SET next_offset=?, last_ok_at=?, last_error=NULL WHERE id=?", [max + 1, now(), botId]);
          });
          else executeChanges("UPDATE bale_bots SET last_ok_at=?, last_error=NULL WHERE id=?", [now(), botId]);
          for (const id of files) await copyFile(bot, token, id);
          for (const id of newChats) await fetchProfile(bot, token, id);
          continue;
        }
        if (r.code === 401 || r.code === 404) { markTokenRejected(bot); break; }
        const wait = r.retryAfter ? r.retryAfter * 1000 : backoff;
        executeChanges("UPDATE bale_bots SET last_error=? WHERE id=?", [r.code === 409 ? "conflict_elsewhere" : ERR_CODE(r), botId]);
        await new Promise(res => setTimeout(res, Math.min(wait, 60_000)));
        backoff = Math.min(backoff * 2, 60_000);
       } catch (e) { // e.g. SQLITE_BUSY: never crash the process, never lose the offset (updates are re-read and deduped)
        bbLog({ botId, action: "poll.error", outcome: redact((e as any)?.code ?? "error").slice(0, 40) });
        await new Promise(res => setTimeout(res, backoff)); backoff = Math.min(backoff * 2, 60_000);
       }
      }
      st.running = false;
    })();
    return ctl;
  }
}

/* ---------------- views ---------------- */
export const chatName = (c: { first_name: string | null; last_name: string | null; username: string | null }) => [c.first_name, c.last_name].filter(Boolean).join(" ") || (c.username ? `@${c.username}` : "بدون نام");
/** Author label, CRM only (Bale gets the bare text): «مدیر فروش: …» / «مدیر سیستم: …»; the bot owner's own messages carry none. */
export function authorLabel(authorId: number | null, ownerId: number | null): string | null {
  if (!authorId || authorId === ownerId) return null;
  const u = bbUser(authorId); if (!u) return null;
  return `${isSalesManagerUser(u) ? "مدیر فروش" : u.role === "admin" ? "مدیر سیستم" : "همکار"}: ${nameOf(u)}`;
}
/** Mask phone-like runs in a message preview when the viewer must not see the number (other expert / restricted). */
export function redactPhonesInText(text: string | null | undefined): string | null {
  if (text == null || text === "") return text ?? null;
  const toEn = text.replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)));
  const out = toEn.replace(/(?:\+98|0098|98|0)?9\d{9}/g, "••••");
  return out === toEn ? text : out;
}
export function messageView(m: any, ownerId: number | null = null, opts?: { hidePhone?: boolean }) {
  if (ownerId == null && m.dir === "out") ownerId = queryRow<{ u: number }>("SELECT b.user_id u FROM bale_bot_chats c JOIN bale_bots b ON b.id=c.bot_id WHERE c.id=?", [m.chat_row])?.u ?? null;
  const author = m.dir === "out" ? authorLabel(m.author_user_id, ownerId) : null;
  const ageH = (Date.now() - Date.parse(m.sent_at ?? m.created_at)) / 3_600_000;
  const paidOnly = m.dir === "out" && m.status === "sent" && !m.deleted_at && isPaidOnlyMessage(m);
  let text = m.deleted_at ? null : m.text as string | null;
  let contact = m.kind === "contact" ? { phone: m.contact_phone as string | null, name: m.contact_name as string | null, own: m.contact_own === 1, hidden: false } : null;
  if (opts?.hidePhone) {
    if (text) text = redactPhonesInText(text);
    if (contact) contact = { ...contact, phone: null, hidden: true };
  }
  const signUrl = signReminder.srKeyboardUrl(m.keyboard);
  const shMk = !signUrl && m.keyboard && !m.deleted_at ? shSendHooks?.shReplyMarkup(m.keyboard) : null;
  const shBtn = (shMk as { inline_keyboard?: { text: string; url: string }[][] } | null)?.inline_keyboard?.[0]?.[0];
  const bx = broadcastHooks?.messageExtra(m) ?? null;
  const inlineButtons = signUrl && !m.deleted_at ? [{ text: signReminder.SR_BUTTON, url: signUrl }] : shBtn ? [{ text: shBtn.text, url: shBtn.url }] : undefined;
  return { id: m.id, dir: m.dir, kind: m.kind, text, at: m.created_at, editedAt: m.edited_at, deleted: !!m.deleted_at,
    file: m.file_state ? { name: m.file_name, mime: m.mime, size: m.size, duration: m.duration, state: m.file_state, url: m.file_state === "stored" ? `/api/bale-bot/files/${m.id}` : null } : null,
    contact,
    location: m.kind === "location" ? { lat: m.lat, lng: m.lng } : null, replyTo: m.reply_to, askContact: m.keyboard === "contact",
    inlineButtons,
    status: m.dir === "out" ? (m.status === "sending" && m.error_code === "rate_limited" ? "wait" : m.status) : null,
    errorCode: m.dir === "out" && m.status === "failed" ? m.error_code : null,
    failReason: m.dir === "out" && m.status === "failed" ? (shSendHooks?.shFailReasonFa(m.error_code) ?? null) : null,
    retryable: m.dir === "out" && m.status === "failed" && !bx?.noRetry && !!shSendHooks?.shRetryable(m.error_code),
    campaign: bx?.campaign ? true : undefined,
    auto: m.dir === "out" && !m.deleted_at && !!shSendHooks?.shAutoKeyboard(m.keyboard),
    author, canEdit: m.dir === "out" && m.status === "sent" && m.kind === "text" && !m.deleted_at && !m.keyboard && !bx?.campaign && !paidOnly,
    canDelete: m.dir === "out" && m.status === "sent" && !m.deleted_at && ageH < BB_LIMITS.deleteHours && !paidOnly, deleteExpired: m.dir === "out" && m.status === "sent" && !m.deleted_at && ageH >= BB_LIMITS.deleteHours && !paidOnly,
    ...(paidOnly ? { notDeletableReason: "paid_not_deletable" } : {}) };
}

/* ---------------- t1361: delete / edit of a sent message with the bot that actually sent it ---------------- */
/** Shared «نفیس وام» bot row regardless of its live state (its token is still needed to delete what it sent). */
export function sharedBotAny(): BotRow | undefined {
  return queryRow<BotRow>("SELECT * FROM bale_bots WHERE user_id=?", [BB_SHARED_BOT_USER_ID]);
}
/** Outbound row delivered by the paid Safir business service: no Bale message id exists, so Bale cannot delete / edit it.
 *  Only Bale rows (bot owner >= 0); Telegram / Rubika / WhatsApp / Instagram rows keep their current behaviour. */
export function isPaidOnlyMessage(m: { id: number; chat_row: number; bale_message_id?: number | null; sent_at?: string | null; created_at?: string | null }): boolean {
  const owner = queryRow<{ u: number }>("SELECT b.user_id u FROM bale_bot_chats c JOIN bale_bots b ON b.id=c.bot_id WHERE c.id=?", [m.chat_row]);
  if (owner && Number(owner.u) < 0) return false;
  if (m.bale_message_id != null) return false;
  return true;
}
export type BaleMutTarget =
  | { ok: true; chatId: string; bot: BotRow; token: string; fallback: { bot: BotRow; token: string } | null; via: string }
  | { ok: false; error: "paid_not_deletable" | "bot_off" };
/** Resolve chat_id + token for deleteMessage / editMessageText of an outbound row. */
export function resolveBaleMutationTarget(m: any, c: any): BaleMutTarget {
  ensureBaleBotSentViaColumn();
  if (isPaidOnlyMessage(m)) return { ok: false, error: "paid_not_deletable" };
  let chatId = String(c.chat_id); let chatBotId = Number(c.bot_id);
  if (isPaidChatId(chatId)) {
    // tel: placeholder chat: a rerouted send went to the customer's real Bale chat (t1024) — delete / edit there.
    const real = liveBaleChatForCustomer(c.customer_id);
    if (!real) return { ok: false, error: "paid_not_deletable" };
    chatId = String(real.chat_id); chatBotId = Number(real.bot_id);
  }
  const chatBot = botById(chatBotId);
  const shared = sharedBotAny();
  const tok = (b: BotRow | undefined | null) => (b ? botToken(b) : null);
  const sv = queryRow<{ v: number | null }>("SELECT sent_via_bot_id v FROM bale_bot_messages WHERE id=?", [m.id])?.v ?? null;
  if (sv != null) {
    const b = botById(Number(sv)); const t = tok(b);
    if (b && t) return { ok: true, chatId, bot: b, token: t, fallback: null, via: "sent_via" };
  }
  // Older row (sent_via_bot_id NULL): did bale_bot_log record this send as delivered by the shared bot?
  let loggedShared = false;
  if (shared && chatBot && shared.id !== chatBot.id) {
    const at = m.sent_at ?? m.created_at;
    const lg = at ? queryRow<{ bot_id: number | null; detail: string | null }>(
      "SELECT bot_id, detail FROM bale_bot_log WHERE chat_row=? AND action='send' AND outcome='sent' ORDER BY ABS(julianday(at) - julianday(?)) ASC, id DESC LIMIT 1",
      [m.chat_row, at]) : undefined;
    loggedShared = !!lg && Number(lg.bot_id) === shared.id && /"via":"shared"/.test(lg.detail ?? "");
  }
  if (loggedShared && shared) {
    const st = tok(shared);
    if (st) { const ot = tok(chatBot); return { ok: true, chatId, bot: shared, token: st, fallback: chatBot && ot && chatBot.id !== shared.id ? { bot: chatBot, token: ot } : null, via: "log_shared" }; }
  }
  const ot = tok(chatBot);
  if (!chatBot || !ot) {
    const st = tok(shared); if (shared && st && chatBot && shared.id !== chatBot.id) return { ok: true, chatId, bot: shared, token: st, fallback: null, via: "shared_only" };
    return { ok: false, error: "bot_off" };
  }
  const st = shared && shared.id !== chatBot.id ? tok(shared) : null;
  return { ok: true, chatId, bot: chatBot, token: ot, fallback: shared && st ? { bot: shared, token: st } : null, via: "chat_bot" };
}
/** Bale said the message is not there for this bot (wrong bot token, or already gone). */
export const baleNotFound = (r: ApiResult) => !r.ok && !r.network && (r.code === 404 || /not found|message to (delete|edit) not found|message_id_invalid/i.test(r.description ?? ""));
export const baleCantChange = (r: ApiResult) => !r.ok && !r.network && /can.?t be (deleted|edited)|cannot be (deleted|edited)|message can.?t be/i.test(r.description ?? "");
/** Call Bale with the resolved token; on not-found, retry once with the fallback bot (older shared-bot rows). */
export async function baleMutate(tg: Extract<BaleMutTarget, { ok: true }>, method: "deleteMessage" | "editMessageText", body: Record<string, unknown>): Promise<{ r: ApiResult; bot: BotRow; retried: boolean }> {
  let r = await baleCall(tg.token, method, { chat_id: tg.chatId, ...body });
  let bot = tg.bot; let retried = false;
  if (!r.ok && tg.fallback && baleNotFound(r)) {
    retried = true;
    const r2 = await baleCall(tg.fallback.token, method, { chat_id: tg.chatId, ...body });
    if (r2.ok || !baleNotFound(r2)) { r = r2; bot = tg.fallback.bot; }
  }
  return { r, bot, retried };
}
export function baleMutErrCode(r: ApiResult): string {
  if (r.ok) return "bale_error";
  if (r.network) return "network";
  if (baleNotFound(r)) return "bale_message_not_found";
  if (baleCantChange(r)) return "bale_cant_change";
  return "bale_error";
}
