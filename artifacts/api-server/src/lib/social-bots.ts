/**
 * t1154 «ربات شبکه‌های اجتماعی» — one shared bot per messenger feeding the existing Bale inbox, plus «انتشار در کانال‌ها»
 * (ready text + footer built from variables → the channels an expert ticks, posted by our bots at once).
 *
 * Flags (call_queue_settings, absent / ≠'1' = OFF; both default absent):
 *   flag.social_bots_v1      platform bots (Telegram / Rubika) connect + poll + reply from the inbox, inbox renamed «ربات شبکه‌های اجتماعی»,
 *                            source badge + platform filter. OFF → no table is created, no row with a negative bale_bots.user_id exists,
 *                            the Bale inbox / worker behave exactly as before (every hook below returns early).
 *   flag.social_channels_v1  channels + broadcast composer + variables / footers. OFF → /social-bots/* (except /me) 404, nothing posted.
 *
 * Platform bots live in bale_bots with a sentinel user_id per platform (telegram -1, rubika -2) and status 'platform_on' / 'off':
 * the Bale poller only reads status='on', and botToken() in bale-bot.ts returns null for user_id<0, so a Telegram / Rubika token
 * can never be sent to tapi.bale.ai. Chats / messages use the same bale_bot_chats / bale_bot_messages tables, so the inbox,
 * customer linking, marks and search work unchanged; replies are delivered by sbAttemptPlatformSend (hooked at the top of attemptSend).
 *
 * Platform facts (2026-12, see t1154 report): Telegram Bot API = inbox + channel post (bot admin); Bale = same API shape (shared bot
 * «نفیس وام» posts to Bale channels); Rubika Bot API v3 (botapi.rubika.ir) = inbox (getUpdates) + channel post (bot admin);
 * Eitaa = no chat-bot API for free text — channel post only through «ایتایار» (eitaayar.ir token, channel registered there);
 * WhatsApp = Business Cloud API only (Meta business verification, 24 h window / templates); WhatsApp Channels have no posting API.
 *
 * Tokens: entered only by the super admin in a masked field; sealed with bale-bot-crypto (AAD = row); never returned, logged or put in errors.
 * Nothing is ever sent automatically: inbound messages get no auto reply; a broadcast needs an explicit confirm.
 */
import fs from "node:fs";
import { ltrNumber } from "./ltr-number";
import * as WA from "./whatsapp-channel-whapi";
import { crmDb, execute, executeChanges, queryRow, queryRows, runImmediateTransaction } from "./crm-db";
import { baleBotAad, openBotToken, sealBotToken, type BotKeyEnv } from "./bale-bot-crypto";
import { baleCall, bbLog, bbUser, bbView, botById, botToken as baleBotToken, matchPhone, sharedSendBot, type BbUser, storeUpdate, copyInboundFile, outboundReplyMarkup } from "./bale-bot";
import { FLOW_API_BASE, flowFlagOn } from "./customer-bot-platform";
import { setWaFlowKick, waAttemptSend } from "./whatsapp-bot";
import { igAttemptSend, setIgFlowKick } from "./instagram-bot";
import { setMetaKycFlowKick } from "./meta-kyc";
import {
  SB_IG_CAPTION_MAX,
  SB_MEDIA_MAX_BYTES,
  igCheckBusinessAccount,
  igPublishChannelPost,
  jalaliTehranToUtcIso,
  parseScheduleInput,
  sbGetMediaFile,
  sbParseMediaJson,
  sbResolveMediaTokens,
  sbStoreMedia,
  setSbIgPollDelayMs,
  setSbPublicBaseUrl,
  utcIsoToJalaliTehran,
  type IgPostFormat,
  type SbMediaItem,
} from "./social-channel-schedule";
export {
  SB_IG_CAPTION_MAX,
  SB_MEDIA_MAX_BYTES,
  jalaliTehranToUtcIso,
  sbGetMediaFile,
  sbStoreMedia,
  setSbIgPollDelayMs,
  setSbPublicBaseUrl,
  utcIsoToJalaliTehran,
  type IgPostFormat,
  type SbMediaItem,
};

/** t1247: wake the Bale outbox (it drains the customer-flow queue and delivers every platform's rows) right after a Telegram
 *  update went through the shared pipeline, instead of waiting for its 10 s tick. Set by routes/bale-bot.ts. */
let flowKick: (() => void) | null = null;
export const setSbFlowKick = (k: (() => void) | null) => { flowKick = k; setWaFlowKick(k); setIgFlowKick(k); setMetaKycFlowKick(k); };

export const SB_FLAG = "flag.social_bots_v1";
export const SC_FLAG = "flag.social_channels_v1";
export const SC_SCHED_FLAG = "flag.social_channels_schedule_v1";
export const SC_INSIGHTS_FLAG = "flag.social_channels_insights_v1";
export const SC_WA_FLAG = "flag.social_channels_whatsapp_whapi_v1";
const setting = (k: string) => { try { return queryRow<{ value: string }>("SELECT value FROM call_queue_settings WHERE key=?", [k])?.value; } catch { return undefined; } };
export const sbOn = () => setting(SB_FLAG) === "1";
export const scOn = () => setting(SC_FLAG) === "1";
export const scSchedOn = () => setting(SC_SCHED_FLAG) === "1";
export const scInsightsOn = () => setting(SC_INSIGHTS_FLAG) === "1";
export const scWaOn = () => scOn() && setting(SC_WA_FLAG) === "1";

export type Platform = "bale" | "telegram" | "rubika" | "eitaa" | "whatsapp" | "instagram";
export type PlatformInfo = { key: Platform; label: string; botLabel: string; inbox: boolean; channel: boolean; sentinel: number | null; note: string | null; blocked: string | null };
export const SB_PLATFORMS: PlatformInfo[] = [
  { key: "bale", label: "بله", botLabel: "ربات بله", inbox: true, channel: true, sentinel: null, note: "ربات «نفیس وام» همین حالا وصل است؛ برای کانال، آن را مدیر کانال کنید.", blocked: null },
  { key: "telegram", label: "تلگرام", botLabel: "ربات تلگرام", inbox: true, channel: true, sentinel: -1, note: "کلید از ‎@BotFather‎ تلگرام؛ برای کانال، ربات را مدیر کانال با اجازهٔ ارسال پیام کنید.", blocked: null },
  { key: "rubika", label: "روبیکا", botLabel: "ربات روبیکا", inbox: true, channel: true, sentinel: -2, note: "کلید از ‎@BotFather‎ روبیکا؛ برای کانال، ربات را مدیر کانال کنید.", blocked: null },
  { key: "eitaa", label: "ایتا", botLabel: "ایتایار", inbox: false, channel: true, sentinel: null, note: "ایتا ربات گفتگو ندارد؛ فقط انتشار در کانال با کلید «ایتایار» (کانال باید در پنل ایتایار ثبت شده باشد).", blocked: null },
  { key: "whatsapp", label: "واتساپ", botLabel: "ربات واتساپ", inbox: false, channel: false, sentinel: -4, note: null, blocked: "واتساپ فقط با حساب کسب‌وکار تأییدشده در Meta وصل می‌شود و کانال واتساپ راه ارسال خودکار ندارد." },
  { key: "instagram", label: "اینستاگرام", botLabel: "ربات اینستاگرام", inbox: false, channel: false, sentinel: -5, note: null, blocked: "اینستاگرام فقط با حساب کسب‌وکار متصل در Meta وصل می‌شود." },
];
export const platformInfo = (p: string) => SB_PLATFORMS.find(x => x.key === p);
export const platformOfOwner = (ownerId: number | null | undefined): Platform => {
  const n = Number(ownerId); if (!(n < 0)) return "bale";
  return (SB_PLATFORMS.find(x => x.sentinel === n)?.key ?? "bale") as Platform;
};
export const isPlatformOwner = (ownerId: number | null | undefined) => Number(ownerId) < 0;
export const sbBotLabel = (ownerId: number) => platformInfo(platformOfOwner(ownerId))?.botLabel ?? "ربات";

export class SbError extends Error { constructor(public status: number, public code: string, message: string) { super(message); } }

/* ---------------- transport (injectable for fixtures) ---------------- */
type FetchLike = (url: string, init?: any) => Promise<{ ok: boolean; status: number; json: () => Promise<any>; text?: () => Promise<string> }>;
let fetchImpl: FetchLike = (u, i) => fetch(u, i) as any;
export const setSbFetch = (f: FetchLike | null) => { fetchImpl = f ?? ((u, i) => fetch(u, i) as any); };
export const getSbFetch = () => fetchImpl;
let envImpl: () => BotKeyEnv = () => process.env as BotKeyEnv;
export const setSbEnv = (f: () => BotKeyEnv) => { envImpl = f; };

const TG_API = "https://api.telegram.org";
const RB_API = "https://botapi.rubika.ir/v3";
const EY_API = "https://eitaayar.ir/api";
export type CallResult<T = any> = { ok: true; result: T } | { ok: false; code: string; retryAfter: number | null; network?: boolean };
export function sbRedact(s: unknown, ...tokens: (string | null | undefined)[]): string {
  let t = String(s ?? "");
  for (const k of tokens) if (k && k.length >= 8) t = t.split(k).join("<redacted>");
  return t
    .replace(/access_token=[^&\s"']+/gi, "access_token=<redacted>")
    .replace(/\b(?:EAA|IGAA|IGQV)[A-Za-z0-9_-]{16,}/g, "<redacted>")
    .replace(/bot[^/\s"']+/gi, m => (/\d+:/.test(m) ? "bot<redacted>" : m))
    .replace(/\d{3,15}:[A-Za-z0-9_-]{16,}/g, "<redacted>")
    .slice(0, 200);
}
async function post(url: string, body: Record<string, unknown>, timeoutMs = 20_000): Promise<{ status: number; json: any } | { network: true }> {
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetchImpl(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body), signal: ac.signal });
    let j: any = null; try { j = await r.json(); } catch { j = null; }
    return { status: r.status, json: j };
  } catch { return { network: true }; } finally { clearTimeout(t); }
}
async function postForm(url: string, form: FormData, timeoutMs = 60_000): Promise<{ status: number; json: any } | { network: true }> {
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetchImpl(url, { method: "POST", body: form, signal: ac.signal });
    let j: any = null; try { j = await r.json(); } catch { j = null; }
    return { status: r.status, json: j };
  } catch { return { network: true }; } finally { clearTimeout(t); }
}
/** Telegram (and Bale-shaped) Bot API call. The token only ever appears in the URL of this one request. */
export async function tgCall<T = any>(token: string, method: string, body: Record<string, unknown> | FormData = {}, timeoutMs?: number): Promise<CallResult<T>> {
  const url = TG_API + "/bot" + token + "/" + method;
  const r = typeof FormData !== "undefined" && body instanceof FormData ? await postForm(url, body, timeoutMs ?? 60_000) : await post(url, body as Record<string, unknown>, timeoutMs);
  if ("network" in r) return { ok: false, code: "network", retryAfter: null, network: true };
  if (r.json?.ok === true) return { ok: true, result: r.json.result };
  const code = r.status === 429 || r.json?.error_code === 429 ? "rate_limited" : r.status === 401 || r.json?.error_code === 401 ? "token_rejected"
    : r.status === 403 ? "forbidden" : r.status === 400 ? "bad_request" : "http_" + r.status;
  return { ok: false, code, retryAfter: Number(r.json?.parameters?.retry_after) || null };
}
/** Rubika Bot API v3: POST https://botapi.rubika.ir/v3/<token>/<method>, answer {status:"OK", data}. */
export async function rbCall<T = any>(token: string, method: string, body: Record<string, unknown> = {}, timeoutMs?: number): Promise<CallResult<T>> {
  const r = await post(RB_API + "/" + token + "/" + method, body, timeoutMs);
  if ("network" in r) return { ok: false, code: "network", retryAfter: null, network: true };
  if (r.json?.status === "OK") return { ok: true, result: r.json.data };
  const st = String(r.json?.status ?? "");
  const code = r.status === 429 || /TOO_?MANY/i.test(st) ? "rate_limited" : /INVALID_ACCESS|INVALID_TOKEN|NOT_?AUTH/i.test(st) || r.status === 401 ? "token_rejected" : st ? "rb_" + st.toLowerCase().slice(0, 30) : "http_" + r.status;
  return { ok: false, code, retryAfter: null };
}
/** Eitaayar (channel publisher): https://eitaayar.ir/api/<token>/<method>, answer {ok, result}. */
export async function eyCall<T = any>(token: string, method: string, body: Record<string, unknown> | FormData = {}, timeoutMs?: number): Promise<CallResult<T>> {
  const url = EY_API + "/" + token + "/" + method;
  const r = typeof FormData !== "undefined" && body instanceof FormData ? await postForm(url, body, timeoutMs ?? 60_000) : await post(url, body as Record<string, unknown>, timeoutMs);
  if ("network" in r) return { ok: false, code: "network", retryAfter: null, network: true };
  if (r.json?.ok === true) return { ok: true, result: r.json.result };
  return { ok: false, code: r.status === 401 ? "token_rejected" : r.status === 429 ? "rate_limited" : "http_" + r.status, retryAfter: null };
}

/* ---------------- schema (created only while a flag is ON) ---------------- */
let schemaReady = false;
export const _resetSbSchemaForTests = () => { schemaReady = false; };
export function ensureSbSchema(): void {
  if (schemaReady) return;
  crmDb.exec(`
    CREATE TABLE IF NOT EXISTS sb_bot_state(bot_id INTEGER PRIMARY KEY, platform TEXT NOT NULL, offset_text TEXT, updated_at TEXT);
    CREATE TABLE IF NOT EXISTS sb_publishers(platform TEXT PRIMARY KEY, token_ct TEXT, token_key_id TEXT, name TEXT, username TEXT, status TEXT NOT NULL DEFAULT 'off', updated_by INTEGER, updated_at TEXT);
    CREATE TABLE IF NOT EXISTS sb_channels(id INTEGER PRIMARY KEY AUTOINCREMENT, platform TEXT NOT NULL, title TEXT NOT NULL, chat_ref TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'unchecked', last_check_at TEXT, last_error TEXT, created_by INTEGER, created_at TEXT NOT NULL, archived_at TEXT);
    CREATE TABLE IF NOT EXISTS sb_vars(key TEXT PRIMARY KEY, label TEXT NOT NULL, value TEXT NOT NULL DEFAULT '', sort INTEGER NOT NULL DEFAULT 0, updated_by INTEGER, updated_at TEXT);
    CREATE TABLE IF NOT EXISTS sb_footers(id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, body TEXT NOT NULL, created_by INTEGER, created_at TEXT NOT NULL, updated_at TEXT, archived_at TEXT);
    CREATE TABLE IF NOT EXISTS sb_grants(user_id INTEGER PRIMARY KEY, can_post INTEGER NOT NULL DEFAULT 0, can_vars INTEGER NOT NULL DEFAULT 0, granted_by INTEGER, at TEXT);
    CREATE TABLE IF NOT EXISTS sb_posts(id INTEGER PRIMARY KEY AUTOINCREMENT, text TEXT NOT NULL, footer_id INTEGER, body TEXT NOT NULL, status TEXT NOT NULL,
      created_by INTEGER, created_at TEXT NOT NULL, finished_at TEXT);
    CREATE TABLE IF NOT EXISTS sb_post_targets(id INTEGER PRIMARY KEY AUTOINCREMENT, post_id INTEGER NOT NULL, channel_id INTEGER NOT NULL, status TEXT NOT NULL,
      error_code TEXT, remote_id TEXT, tries INTEGER NOT NULL DEFAULT 0, retry_at TEXT, sent_at TEXT, UNIQUE(post_id, channel_id));
    CREATE INDEX IF NOT EXISTS ix_sbpt_status ON sb_post_targets(status, retry_at);
    CREATE TABLE IF NOT EXISTS sb_log(id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, user_id INTEGER, action TEXT NOT NULL, outcome TEXT NOT NULL, detail TEXT);
    CREATE TABLE IF NOT EXISTS sb_media(id INTEGER PRIMARY KEY AUTOINCREMENT, token TEXT NOT NULL UNIQUE, kind TEXT NOT NULL, mime_type TEXT NOT NULL, filename TEXT NOT NULL, file_path TEXT NOT NULL, size_bytes INTEGER NOT NULL, created_by INTEGER, created_at TEXT NOT NULL);
  `);
  // Additive columns for visual Instagram publishing & scheduled posts (flag.social_channels_schedule_v1)
  const addCol = (table: string, col: string, def: string) => {
    const cols = queryRows<{ name: string }>(`PRAGMA table_info(${table})`).map(r => r.name);
    if (!cols.includes(col)) crmDb.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
  };
  addCol("sb_channels", "token_ct", "TEXT");
  addCol("sb_channels", "token_key_id", "TEXT");
  addCol("sb_channels", "ig_user_id", "TEXT");
  addCol("sb_channels", "meta_json", "TEXT");
  addCol("sb_posts", "scheduled_at", "TEXT");
  addCol("sb_posts", "media_json", "TEXT");
  addCol("sb_posts", "ig_format", "TEXT");
  addCol("sb_posts", "canceled_at", "TEXT");
  addCol("sb_posts", "claimed_at", "TEXT");
  crmDb.exec("CREATE INDEX IF NOT EXISTS ix_sbp_sched ON sb_posts(status, scheduled_at)");
  crmDb.exec(`
    CREATE TABLE IF NOT EXISTS sb_instagram_insights(
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ig_media_id TEXT NOT NULL,
      channel_id INTEGER NOT NULL,
      post_id INTEGER,
      media_type TEXT,
      caption TEXT,
      permalink TEXT,
      thumbnail_url TEXT,
      published_at TEXT,
      views INTEGER NOT NULL DEFAULT 0,
      reach INTEGER NOT NULL DEFAULT 0,
      likes INTEGER NOT NULL DEFAULT 0,
      comments INTEGER NOT NULL DEFAULT 0,
      saves INTEGER NOT NULL DEFAULT 0,
      shares INTEGER NOT NULL DEFAULT 0,
      total_interactions INTEGER NOT NULL DEFAULT 0,
      avg_watch_time_ms INTEGER,
      total_watch_time_ms INTEGER,
      synced_at TEXT NOT NULL,
      last_error TEXT,
      UNIQUE(channel_id, ig_media_id)
    );
    CREATE INDEX IF NOT EXISTS ix_sb_ig_ins_ch_pub ON sb_instagram_insights(channel_id, published_at);
    CREATE TABLE IF NOT EXISTS sb_whapi_accounts(id INTEGER PRIMARY KEY AUTOINCREMENT, label TEXT NOT NULL, base_url TEXT NOT NULL DEFAULT 'https://gate.whapi.cloud',
      token_ct TEXT, token_key_id TEXT, token_last4 TEXT, phone TEXT, status TEXT NOT NULL DEFAULT 'on', last_check_at TEXT, last_error TEXT,
      created_by INTEGER, created_at TEXT NOT NULL, updated_by INTEGER, updated_at TEXT, archived_at TEXT);
  `);
  addCol("sb_channels", "whapi_account_id", "INTEGER");
  const seed: Array<[string, string]> = [
    ["brand_name", "نام مجموعه"], ["bale_bot_id", "آیدی ربات بله"], ["telegram_bot_id", "آیدی ربات تلگرام"], ["rubika_bot_id", "آیدی ربات روبیکا"],
    ["bale_channel_id", "آیدی کانال بله"], ["telegram_channel_id", "آیدی کانال تلگرام"], ["rubika_channel_id", "آیدی کانال روبیکا"], ["eitaa_channel_id", "آیدی کانال ایتا"],
    ["site_url", "نشانی سایت"], ["support_phone", "شمارهٔ پشتیبانی"],
  ];
  seed.forEach(([k, l], i) => execute("INSERT OR IGNORE INTO sb_vars(key,label,value,sort) VALUES(?,?,?,?)", [k, l, k === "brand_name" ? "نفیس وام" : "", i]));
  schemaReady = true;
}
let clockImpl: () => Date = () => new Date();
export const setSbClock = (f: (() => Date) | null) => { clockImpl = f ?? (() => new Date()); };
const nowDate = () => clockImpl();
const now = () => nowDate().toISOString();
export const getSbNowDate = () => nowDate();
export const getSbNow = () => now();
export function sbLog(userId: number | null, action: string, outcome: string, detail?: Record<string, unknown>) {
  try { execute("INSERT INTO sb_log(at,user_id,action,outcome,detail) VALUES(?,?,?,?,?)", [now(), userId, action, outcome, detail ? JSON.stringify(detail).slice(0, 800) : null]); } catch { /* never blocks */ }
}

/* ---------------- permissions ---------------- */
export type SbUser = { id: number; role: string; baseRole?: string | null; salesManager?: boolean; active?: boolean | number };
export const sbIsSuper = (u: SbUser | null | undefined) => !!u && (u.active === undefined || !!u.active) && (u.baseRole === "admin" || (u.role === "admin" && !u.baseRole && !u.salesManager));
const grant = (uid: number) => { try { return queryRow<{ can_post: number; can_vars: number }>("SELECT can_post,can_vars FROM sb_grants WHERE user_id=?", [uid]); } catch { return undefined; } };
/** Post to channels: super admin, admin / sales manager («همه» view in the inbox, e.g. s.hasani), or a granted expert. */
export function sbCanPost(u: SbUser): boolean {
  if (sbIsSuper(u)) return true;
  if (u.baseRole === "sales_manager" || u.role === "sales_manager" || u.salesManager) return true; // r2 (Armita): the sales manager always may post, shown locked in «دسترسی‌ها»
  const bu = bbUser(u.id); if (bu && bbView(bu) === "all") return true;
  return !!grant(u.id)?.can_post;
}
/** Change variable values / footers: super admin or a granted user («متغیرهایی که بهش دسترسی دادی»). */
export const sbCanVars = (u: SbUser) => sbIsSuper(u) || !!grant(u.id)?.can_vars;

/* ---------------- platform bots (inbox) ---------------- */
type BotRow = NonNullable<ReturnType<typeof botById>>;
export const tokenShape: Record<string, RegExp> = {
  telegram: /^\d{3,15}:[A-Za-z0-9_-]{30,64}$/,
  rubika: /^[A-Za-z0-9_-]{20,200}$/,
  eitaa: /^[A-Za-z0-9:_-]{16,200}$/,
};
export const platformBot = (p: Platform) => { const s = platformInfo(p)?.sentinel; return s == null ? undefined : queryRow<BotRow>("SELECT * FROM bale_bots WHERE user_id=?", [s]); };
function openPlatformToken(b: BotRow): string | null {
  if (!b.token_ct || !(Number(b.user_id) < 0)) return null;
  try { return openBotToken(envImpl(), b.token_ct, baleBotAad(b.id, b.user_id)).plaintext; } catch { return null; }
}
export async function sbTestToken(p: Platform, token: string): Promise<{ name: string | null; username: string | null; id: string | null }> {
  const t = String(token ?? "").trim();
  const shape = tokenShape[p]; if (!shape) throw new SbError(400, "unsupported", "این شبکه اتصال ربات ندارد.");
  if (!shape.test(t)) throw new SbError(400, "bad_token", "شکل کلید درست نیست.");
  if (p === "telegram") {
    const r = await tgCall<any>(t, "getMe", {});
    if (!r.ok) throw new SbError(r.code === "token_rejected" ? 400 : 502, r.code, r.code === "token_rejected" ? "تلگرام این کلید را قبول نکرد." : "تلگرام پاسخ نداد؛ دوباره امتحان کنید.");
    return { name: r.result?.first_name ?? null, username: r.result?.username ?? null, id: r.result?.id != null ? String(r.result.id) : null };
  }
  if (p === "rubika") {
    const r = await rbCall<any>(t, "getMe", {});
    if (!r.ok) throw new SbError(r.code === "token_rejected" ? 400 : 502, r.code, r.code === "token_rejected" ? "روبیکا این کلید را قبول نکرد." : "روبیکا پاسخ نداد؛ دوباره امتحان کنید.");
    const b = r.result?.bot ?? r.result ?? {};
    return { name: b.bot_title ?? null, username: b.username ?? null, id: b.bot_id != null ? String(b.bot_id) : null };
  }
  const r = await eyCall<any>(t, "getMe", {});
  if (!r.ok) throw new SbError(r.code === "token_rejected" ? 400 : 502, r.code, r.code === "token_rejected" ? "ایتایار این کلید را قبول نکرد." : "ایتایار پاسخ نداد؛ دوباره امتحان کنید.");
  return { name: r.result?.first_name ?? null, username: r.result?.username ?? null, id: r.result?.id != null ? String(r.result.id) : null };
}
/** Super admin only (route-checked). Tests the token (getMe) first; then seals it. Never returns or logs it. */
export async function sbConnect(u: SbUser, p: Platform, token: string) {
  ensureSbSchema();
  const info = platformInfo(p); if (!info || info.blocked) throw new SbError(400, "unsupported", info?.blocked ?? "این شبکه پشتیبانی نمی‌شود.");
  if (p === "bale") throw new SbError(400, "use_social_hub", "ربات بله از «مدیریت شبکه‌های اجتماعی» وصل می‌شود.");
  const me = await sbTestToken(p, token); const t = String(token).trim(); const at = now();
  if (p === "eitaa") {
    const sealed = sealBotToken(envImpl(), t, "sb-publisher:eitaa");
    execute("INSERT INTO sb_publishers(platform,token_ct,token_key_id,name,username,status,updated_by,updated_at) VALUES('eitaa',?,?,?,?,'on',?,?) ON CONFLICT(platform) DO UPDATE SET token_ct=excluded.token_ct, token_key_id=excluded.token_key_id, name=excluded.name, username=excluded.username, status='on', updated_by=excluded.updated_by, updated_at=excluded.updated_at",
      [sealed.value, sealed.keyId, me.name, me.username, u.id, at]);
    sbLog(u.id, "connect", "ok", { platform: p }); return sbPlatformsView(u);
  }
  const sentinel = info.sentinel!;
  let b = platformBot(p);
  if (!b) { const id = execute("INSERT INTO bale_bots(user_id,status,created_by,created_at,updated_at) VALUES(?,'off',?,?,?)", [sentinel, u.id, at, at]); b = botById(id)!; }
  const sealed = sealBotToken(envImpl(), t, baleBotAad(b.id, sentinel));
  executeChanges("UPDATE bale_bots SET token_ct=?, token_key_id=?, bot_user_id=?, bot_username=?, bot_name=?, status='platform_on', last_error=NULL, connected_at=?, updated_at=?, next_offset=0 WHERE id=?",
    [sealed.value, sealed.keyId, me.id, me.username, me.name, at, at, b.id]);
  execute("INSERT INTO sb_bot_state(bot_id,platform,offset_text,updated_at) VALUES(?,?,NULL,?) ON CONFLICT(bot_id) DO UPDATE SET offset_text=NULL, updated_at=excluded.updated_at", [b.id, p, at]);
  sbLog(u.id, "connect", "ok", { platform: p, botId: b.id });
  return sbPlatformsView(u);
}
export function sbDisconnect(u: SbUser, p: Platform) {
  ensureSbSchema();
  if (p === "eitaa") executeChanges("UPDATE sb_publishers SET token_ct=NULL, token_key_id=NULL, status='off', updated_by=?, updated_at=? WHERE platform='eitaa'", [u.id, now()]);
  else { const b = platformBot(p); if (b) executeChanges("UPDATE bale_bots SET token_ct=NULL, token_key_id=NULL, status='off', updated_at=? WHERE id=?", [now(), b.id]); }
  sbLog(u.id, "disconnect", "ok", { platform: p });
  return sbPlatformsView(u);
}
export const platformBotLive = (b: { user_id: number; status: string; token_ct: string | null } | null | undefined) => !!b && Number(b.user_id) < 0 && b.status === "platform_on" && !!b.token_ct && (platformOfOwner(b.user_id) === "whatsapp" ? flowFlagOn("whatsapp") : platformOfOwner(b.user_id) === "instagram" ? flowFlagOn("instagram") : sbOn());
export function sbPlatformsView(u: SbUser) {
  const pub = (() => { try { return queryRow<any>("SELECT * FROM sb_publishers WHERE platform='eitaa'"); } catch { return undefined; } })();
  const shared = queryRow<any>("SELECT bot_username, status, token_ct FROM bale_bots WHERE user_id=0");
  return SB_PLATFORMS.map(pi => {
    let connected = false; let username: string | null = null; let status = "off";
    if (pi.key === "bale") { connected = !!shared?.token_ct && shared.status === "on"; username = shared?.bot_username ?? null; status = connected ? "on" : "off"; }
    else if (pi.key === "eitaa") { connected = !!pub?.token_ct && pub.status === "on"; username = pub?.username ?? null; status = connected ? "on" : "off"; }
    else { const b = platformBot(pi.key); connected = !!b?.token_ct && b.status === "platform_on"; username = b?.bot_username ?? null; status = b?.last_error ? "err" : connected ? "on" : "off"; }
    const igVisual = pi.key === "instagram" && scSchedOn();
    return {
      key: pi.key,
      label: pi.label,
      botLabel: pi.botLabel,
      inbox: pi.inbox,
      channel: igVisual ? true : pi.channel,
      note: igVisual ? "انتشار تصویری (پست، ریلز و آلبوم اسلایدی) از طریق حساب کسب‌وکار اینستاگرام در Meta." : pi.note,
      blocked: igVisual ? null : pi.blocked,
      connected,
      username,
      status,
      canConnect: sbIsSuper(u) && !pi.blocked && pi.key !== "bale",
    };
  });
}

/* ---------------- inbound (poll) ---------------- */
export type Inbound = { updateId: number; chatId: string; fromId: string; firstName: string | null; lastName: string | null; username: string | null; messageId: number | null; text: string | null; kind: string; contactPhone: string | null; contactUserId: string | null };
const normPhone = (raw: unknown) => { let d = String(raw ?? "").replace(/[^\d]/g, ""); if (d.startsWith("98")) d = "0" + d.slice(2); if (d.length === 10 && d.startsWith("9")) d = "0" + d; return /^09\d{9}$/.test(d) ? d : null; };
export function tgToInbound(u: any): Inbound | null {
  const m = u?.message; if (!Number.isSafeInteger(u?.update_id) || !m || m.chat?.type !== "private" || !m.from || m.from.is_bot) return null;
  const kind = m.text != null ? "text" : m.contact ? "contact" : m.photo ? "photo" : m.document ? "document" : m.voice ? "voice" : m.video ? "video" : "other";
  return { updateId: u.update_id, chatId: String(m.chat.id), fromId: String(m.from.id), firstName: m.from.first_name ?? null, lastName: m.from.last_name ?? null, username: m.from.username ?? null,
    messageId: Number.isSafeInteger(m.message_id) ? m.message_id : null, text: m.text ?? m.caption ?? null, kind,
    contactPhone: m.contact ? normPhone(m.contact.phone_number) : null, contactUserId: m.contact?.user_id != null ? String(m.contact.user_id) : null };
}
const hashId = (s: string) => { let h = 0; for (const ch of s) h = (h * 31 + ch.charCodeAt(0)) | 0; return Math.abs(h); };
export function rbToInbound(u: any): Inbound | null {
  if (u?.type !== "NewMessage" || !u.chat_id || !u.new_message) return null;
  const m = u.new_message; if (m.sender_type && m.sender_type !== "User") return null;
  const mid = String(m.message_id ?? ""); const n = Number(mid);
  const kind = m.text != null && !m.file ? "text" : m.contact_message ? "contact" : m.file ? "document" : "other";
  return { updateId: Number.isSafeInteger(n) && n > 0 ? n : hashId(u.chat_id + ":" + mid), chatId: String(u.chat_id), fromId: String(m.sender_id ?? u.chat_id), firstName: null, lastName: null, username: null,
    messageId: Number.isSafeInteger(n) ? n : null, text: m.text ?? null, kind, contactPhone: m.contact_message ? normPhone(m.contact_message.phone_number) : null, contactUserId: null };
}
const KIND_PREVIEW: Record<string, string> = { photo: "عکس", document: "فایل", voice: "صدا", video: "ویدیو", contact: "شماره", other: "پیام" };
/** Stores one inbound message from a platform bot. No auto reply, no Bale-specific hooks. Contact share of the sender's own number links the chat. */
export function sbStoreInbound(bot: BotRow, x: Inbound): number | null {
  if (!executeChanges("INSERT OR IGNORE INTO bale_bot_updates(bot_id,update_id,at) VALUES(?,?,?)", [bot.id, x.updateId, now()])) return null;
  const t = now();
  let c = queryRow<{ id: number; customer_id: number | null }>("SELECT id,customer_id FROM bale_bot_chats WHERE bot_id=? AND chat_id=?", [bot.id, x.chatId]);
  if (!c) { const id = execute("INSERT INTO bale_bot_chats(bot_id,chat_id,bale_user_id,first_name,last_name,username,created_at) VALUES(?,?,?,?,?,?,?)", [bot.id, x.chatId, x.fromId, x.firstName, x.lastName, x.username, t]); c = { id, customer_id: null }; }
  else executeChanges("UPDATE bale_bot_chats SET first_name=COALESCE(?,first_name), last_name=COALESCE(?,last_name), username=COALESCE(?,username) WHERE id=?", [x.firstName, x.lastName, x.username, c.id]);
  const own = x.contactPhone ? (x.contactUserId == null || x.contactUserId === x.fromId ? 1 : 0) : null;
  const mid = execute("INSERT INTO bale_bot_messages(chat_row,dir,bale_message_id,kind,text,contact_phone,contact_own,created_at) VALUES(?,'in',?,?,?,?,?,?)",
    [c.id, x.messageId, x.kind === "other" ? "text" : x.kind, x.kind === "text" ? x.text : (x.text ?? null), x.contactPhone, own, t]);
  const pv = x.kind === "text" ? String(x.text ?? "").replace(/\s+/g, " ").slice(0, 80) : (KIND_PREVIEW[x.kind] ?? "پیام");
  executeChanges("UPDATE bale_bot_chats SET unread=unread+1, last_at=?, last_preview=?, last_out=0 WHERE id=?", [t, pv, c.id]);
  if (x.contactPhone && own === 1) {
    executeChanges("UPDATE bale_bot_chats SET verified_phone=? WHERE id=?", [x.contactPhone, c.id]);
    if (c.customer_id == null) {
      const hit = matchPhone(x.contactPhone, null);
      if (hit && "customerId" in hit) executeChanges("UPDATE bale_bot_chats SET customer_id=?, link_method='contact', linked_at=? WHERE id=? AND customer_id IS NULL", [hit.customerId, t, c.id]);
      else executeChanges("UPDATE bale_bot_chats SET match_note=? WHERE id=?", [hit ? "many" : "none", c.id]);
    }
  }
  bbLog({ botId: bot.id, chatRow: c.id, action: "sb.inbound", outcome: "ok", detail: { platform: platformOfOwner(bot.user_id), kind: x.kind } });
  return mid;
}
export async function sbPollOnce(p: Platform): Promise<number> {
  const b = platformBot(p); if (!b || !platformBotLive(b)) return 0;
  const token = openPlatformToken(b); if (!token) return 0;
  const st = queryRow<{ offset_text: string | null }>("SELECT offset_text FROM sb_bot_state WHERE bot_id=?", [b.id]);
  let n = 0;
  if (p === "telegram") {
    const off = Number(st?.offset_text ?? 0) || 0;
    // t1247 (flag.telegram_bot_flow_v1): ON → Telegram is one more adapter of the shared customer-bot pipeline (storeUpdate in bale-bot.ts):
    // same storage, same first-ask / menu / identity / credit / filing flow as Bale. OFF → t1154 inbox-only path, unchanged.
    const flow = flowFlagOn("telegram");
    const r = await tgCall<any[]>(token, "getUpdates", { offset: off || undefined, limit: 100, timeout: 0, allowed_updates: flow ? ["message", "edited_message"] : ["message"] }, 25_000);
    if (!r.ok) { if (r.code === "token_rejected") executeChanges("UPDATE bale_bots SET last_error=? WHERE id=?", ["token_rejected", b.id]); return 0; }
    let max = off - 1;
    if (flow) {
      let files: number[] = [];
      const ups = (r.result ?? []).filter((u: any) => Number.isSafeInteger(u?.update_id));
      if (ups.length) runImmediateTransaction(() => { for (const u of ups) { max = Math.max(max, u.update_id); files = files.concat(storeUpdate(b, u)); n++; } });
      for (const id of files) { try { await copyInboundFile(b, token, id, FLOW_API_BASE.telegram); } catch { /* file stays pending; text flow unaffected */ } }
      if (ups.length) flowKick?.();
    } else
    for (const u of r.result ?? []) { if (Number.isSafeInteger(u?.update_id)) max = Math.max(max, u.update_id); const x = tgToInbound(u); if (x && sbStoreInbound(b, x) != null) n++; }
    if (max >= off) execute("INSERT INTO sb_bot_state(bot_id,platform,offset_text,updated_at) VALUES(?,?,?,?) ON CONFLICT(bot_id) DO UPDATE SET offset_text=excluded.offset_text, updated_at=excluded.updated_at", [b.id, p, String(max + 1), now()]);
  } else if (p === "rubika") {
    const r = await rbCall<any>(token, "getUpdates", { limit: 100, ...(st?.offset_text ? { offset_id: st.offset_text } : {}) }, 25_000);
    if (!r.ok) { if (r.code === "token_rejected") executeChanges("UPDATE bale_bots SET last_error=? WHERE id=?", ["token_rejected", b.id]); return 0; }
    for (const u of r.result?.updates ?? []) { const x = rbToInbound(u); if (x && sbStoreInbound(b, x) != null) n++; }
    if (r.result?.next_offset_id) execute("INSERT INTO sb_bot_state(bot_id,platform,offset_text,updated_at) VALUES(?,?,?,?) ON CONFLICT(bot_id) DO UPDATE SET offset_text=excluded.offset_text, updated_at=excluded.updated_at", [b.id, p, String(r.result.next_offset_id), now()]);
  }
  executeChanges("UPDATE bale_bots SET last_poll_at=?, last_ok_at=?, last_error=NULL WHERE id=?", [now(), now(), b.id]);
  return n;
}

/* ---------------- outbound (reply from the inbox) ---------------- */
/** Called from bale-bot attemptSend for a row whose bot has user_id<0. Text only; settles the row itself. */
export async function sbAttemptPlatformSend(m: any, bot: BotRow): Promise<void> {
  if (platformOfOwner(bot.user_id) === "whatsapp") { await waAttemptSend(m, bot as any); return; }
  if (platformOfOwner(bot.user_id) === "instagram") { await igAttemptSend(m, bot as any); return; }
  const settle = (status: "sent" | "failed", code: string | null, remote: number | null = null) => {
    if (status === "sent") executeChanges("UPDATE bale_bot_messages SET status='sent', bale_message_id=?, sent_at=?, error_code=NULL, retry_at=NULL WHERE id=?", [remote, now(), m.id]);
    else executeChanges("UPDATE bale_bot_messages SET status='failed', error_code=?, retry_at=NULL WHERE id=?", [code, m.id]);
    bbLog({ userId: m.author_user_id ?? null, botId: bot.id, chatRow: m.chat_row, action: "send", outcome: status, detail: { via: platformOfOwner(bot.user_id), ...(code ? { code } : {}) } });
  };
  if (!platformBotLive(bot)) return settle("failed", "bot_off");
  if (m.kind !== "text" || !m.text) return settle("failed", "platform_text_only");
  const token = openPlatformToken(bot); if (!token) return settle("failed", "no_token");
  const p = platformOfOwner(bot.user_id);
  executeChanges("UPDATE bale_bot_messages SET tries=tries+1 WHERE id=?", [m.id]);
  // t1247: with the Telegram flow ON, the row's keyboard goes out exactly as on Bale (one outboundReplyMarkup for every adapter).
  const tgBody: Record<string, unknown> = { chat_id: m.chat_id, text: m.text };
  if (p === "telegram" && flowFlagOn("telegram")) {
    const mk = outboundReplyMarkup(m.keyboard);
    if (mk) tgBody.reply_markup = mk;
    if (m.reply_to) { const rid = queryRow<{ bale_message_id: number | null }>("SELECT bale_message_id FROM bale_bot_messages WHERE id=?", [m.reply_to])?.bale_message_id; if (rid) tgBody.reply_to_message_id = rid; }
  }
  const r = p === "telegram" ? await tgCall<any>(token, "sendMessage", tgBody)
    : p === "rubika" ? await rbCall<any>(token, "sendMessage", { chat_id: m.chat_id, text: m.text }) : { ok: false as const, code: "unsupported", retryAfter: null };
  if (r.ok) { const id = Number(p === "telegram" ? r.result?.message_id : r.result?.message_id); return settle("sent", null, Number.isSafeInteger(id) ? id : null); }
  if ((r.code === "rate_limited" || (r as any).network) && Number(m.tries ?? 0) < 5) {
    executeChanges("UPDATE bale_bot_messages SET error_code=?, retry_at=? WHERE id=?", [r.code, new Date(Date.now() + 1000 * Math.max(5, r.retryAfter ?? 30)).toISOString(), m.id]); return;
  }
  settle("failed", r.code);
}
/** Write gate for a chat of a platform bot (mirrors writable() for Bale). */
export const sbChatWritable = (botId: number) => platformBotLive(botById(botId));

/* ---------------- variables + footers ---------------- */
export const VAR_RE = /\{\{\s*([a-z0-9_]{2,40})\s*\}\}/g;
export function sbVars() { ensureSbSchema(); return queryRows<{ key: string; label: string; value: string; updated_at: string | null }>("SELECT key,label,value,updated_at FROM sb_vars ORDER BY sort, key"); }
export function sbSaveVars(u: SbUser, rows: unknown) {
  ensureSbSchema(); if (!sbCanVars(u)) throw new SbError(403, "forbidden", "اجازهٔ تغییر متغیرها را ندارید.");
  if (!Array.isArray(rows) || rows.length > 50) throw new SbError(400, "bad_request", "درخواست نامعتبر است.");
  const at = now();
  for (const r of rows as any[]) {
    const key = String(r?.key ?? ""); const value = String(r?.value ?? "").trim();
    if (!queryRow("SELECT 1 FROM sb_vars WHERE key=?", [key])) throw new SbError(400, "bad_var", "متغیر ناشناخته.");
    if ([...value].length > 200 || /[\r\n]/.test(value)) throw new SbError(400, "bad_value", "مقدار متغیر باید یک خط و حداکثر ۲۰۰ نویسه باشد.");
    executeChanges("UPDATE sb_vars SET value=?, updated_by=?, updated_at=? WHERE key=?", [value, u.id, at, key]);
  }
  sbLog(u.id, "vars.save", "ok", { n: (rows as any[]).length });
  return sbVars();
}
/** Fills empty bot-id variables from the connected bots' usernames (no network). */
export function sbAutoFillVars(u: SbUser) {
  ensureSbSchema(); if (!sbCanVars(u)) throw new SbError(403, "forbidden", "اجازهٔ تغییر متغیرها را ندارید.");
  const at = (s: string | null | undefined) => (s ? "@" + String(s).replace(/^@/, "") : "");
  const map: Record<string, string> = {
    bale_bot_id: at(queryRow<any>("SELECT bot_username FROM bale_bots WHERE user_id=0")?.bot_username),
    telegram_bot_id: at(platformBot("telegram")?.bot_username), rubika_bot_id: at(platformBot("rubika")?.bot_username),
  };
  for (const [k, v] of Object.entries(map)) if (v) executeChanges("UPDATE sb_vars SET value=?, updated_by=?, updated_at=? WHERE key=? AND value=''", [v, u.id, now(), k]);
  return sbVars();
}
/** opts.ltr (t1154 r2, Armita): the outgoing channel post wraps every variable value in LRM on both sides, so @handles / ids keep their order inside Persian text. */
export function sbRender(text: string, vars = sbVars(), opts: { ltr?: boolean } = {}): { text: string; missing: string[]; unknown: string[] } {
  const m = new Map(vars.map(v => [v.key, v.value])); const missing = new Set<string>(); const unknown = new Set<string>();
  const out = String(text ?? "").replace(VAR_RE, (_s, k: string) => { if (!m.has(k)) { unknown.add(k); return _s; } const v = m.get(k)!; if (!v) missing.add(k); return v && opts.ltr ? ltrNumber(v) : v; });
  return { text: out, missing: [...missing], unknown: [...unknown] };
}
export function sbFooters() { ensureSbSchema(); return queryRows<any>("SELECT id,title,body,updated_at FROM sb_footers WHERE archived_at IS NULL ORDER BY id"); }
export function sbSaveFooter(u: SbUser, id: number | null, body: any) {
  ensureSbSchema(); if (!sbCanVars(u)) throw new SbError(403, "forbidden", "اجازهٔ تغییر پانویس‌ها را ندارید.");
  const title = String(body?.title ?? "").trim(); const text = String(body?.body ?? "").trim();
  if (!title || [...title].length > 60) throw new SbError(400, "bad_title", "عنوان پانویس لازم است (حداکثر ۶۰ نویسه).");
  if (!text || [...text].length > 1000) throw new SbError(400, "bad_body", "متن پانویس لازم است (حداکثر ۱۰۰۰ نویسه).");
  const r = sbRender(text); if (r.unknown.length) throw new SbError(400, "unknown_var", "متغیر ناشناخته: " + r.unknown.join("، "));
  if (id) { if (!executeChanges("UPDATE sb_footers SET title=?, body=?, updated_at=? WHERE id=? AND archived_at IS NULL", [title, text, now(), id])) throw new SbError(404, "not_found", "پانویس پیدا نشد."); }
  else id = execute("INSERT INTO sb_footers(title,body,created_by,created_at,updated_at) VALUES(?,?,?,?,?)", [title, text, u.id, now(), now()]);
  return sbFooters();
}
export function sbArchiveFooter(u: SbUser, id: number) {
  ensureSbSchema(); if (!sbCanVars(u)) throw new SbError(403, "forbidden", "اجازهٔ تغییر پانویس‌ها را ندارید.");
  executeChanges("UPDATE sb_footers SET archived_at=? WHERE id=?", [now(), id]); return sbFooters();
}

/* ---------------- channels ---------------- */
const CHAT_REF_RE = /^(@[A-Za-z0-9_.]{3,64}|-?\d{5,20}|[A-Za-z0-9_-]{6,64})$/;
const IG_USER_ID_RE = /^\d{5,30}$/;
const IG_TOKEN_RE = /^[A-Za-z0-9_.:|-]{20,512}$/;

function openChannelToken(c: { id: number; token_ct?: string | null }): string | null {
  if (!c?.token_ct) return null;
  try { return openBotToken(envImpl(), c.token_ct, "sb-channel:" + c.id).plaintext; } catch { return null; }
}
export function openInstagramChannelCreds(c: { id: number; token_ct?: string | null; ig_user_id?: string | null }): { igUserId: string; accessToken: string } | null {
  const tok = openChannelToken(c);
  if (tok && c.ig_user_id) return { igUserId: String(c.ig_user_id), accessToken: tok };
  // Optional fallback to the connected Instagram Business bot (bale_bots user_id = -5) if per-channel token is absent
  const b = platformBot("instagram");
  if (b && b.token_ct && b.status === "platform_on") {
    try {
      const parsed = JSON.parse(openBotToken(envImpl(), b.token_ct, baleBotAad(b.id, b.user_id)).plaintext);
      const igId = c.ig_user_id || parsed?.igAccountId || b.bot_user_id;
      const accessToken = parsed?.accessToken;
      if (igId && accessToken) return { igUserId: String(igId), accessToken: String(accessToken) };
    } catch { /* ignore */ }
  }
  return null;
}
function channelRowReady(c: { id: number; platform: Platform; token_ct?: string | null; ig_user_id?: string | null }): boolean {
  if (c.platform === "instagram") {
    if (!scSchedOn()) return false;
    return !!openInstagramChannelCreds(c);
  }
  if (c.platform === "whatsapp") return WA.waChannelReady(c as any);
  return channelPublisherReady(c.platform);
}
export function sbChannels() {
  ensureSbSchema();
  const rows = queryRows<any>(
    "SELECT id,platform,title,chat_ref chatRef,status,last_check_at lastCheckAt,last_error lastError,ig_user_id igUserId,token_ct,whapi_account_id,meta_json FROM sb_channels WHERE archived_at IS NULL ORDER BY platform,id"
  );
  return rows
    .filter(c => c.platform !== "instagram" || scSchedOn())
    .filter(c => c.platform !== "whatsapp" || scWaOn())
    .map(c => ({
      id: c.id,
      platform: c.platform as Platform,
      platformLabel: platformInfo(c.platform)?.label ?? c.platform,
      title: c.title,
      chatRef: c.chatRef,
      status: c.status,
      lastCheckAt: c.lastCheckAt,
      lastError: c.lastError,
      igUserId: c.platform === "instagram" ? (c.igUserId ?? null) : null,
      hasToken: c.platform === "instagram" ? !!c.token_ct : undefined,
      visual: c.platform === "instagram",
      ...(c.platform === "whatsapp" ? { whapiAccountId: c.whapi_account_id ?? null, subscribers: WA.waChannelSubscribers(c.meta_json) } : {}),
      ready: channelRowReady({ id: c.id, platform: c.platform, token_ct: c.token_ct, ig_user_id: c.igUserId, whapi_account_id: c.whapi_account_id } as any),
    }));
}
export function sbAddChannel(u: SbUser, body: any) {
  ensureSbSchema(); if (!sbIsSuper(u)) throw new SbError(403, "forbidden", "افزودن کانال فقط برای مدیر سیستم است.");
  const p = String(body?.platform ?? "") as Platform; const info = platformInfo(p);
  const igAllowed = p === "instagram" && scSchedOn();
  if (p === "whatsapp" && scWaOn()) throw new SbError(400, "use_whatsapp_wizard", "کانال واتساپ از «اتصال کانال واتساپ» اضافه می‌شود.");
  if (!info || (!info.channel && !igAllowed)) throw new SbError(400, "unsupported", info?.blocked ?? "این شبکه انتشار در کانال ندارد.");
  const title = String(body?.title ?? "").trim(); let ref = String(body?.chatRef ?? "").trim();
  if (/^[A-Za-z][A-Za-z0-9_.]{2,63}$/.test(ref) && p !== "rubika" && p !== "eitaa") ref = "@" + ref;
  if (!title || [...title].length > 60) throw new SbError(400, "bad_title", "نام کانال لازم است.");
  if (!CHAT_REF_RE.test(ref)) throw new SbError(400, "bad_ref", "آیدی کانال درست نیست (مثل ‎@nafisvam‎ یا شناسهٔ عددی).");
  if (queryRow("SELECT 1 FROM sb_channels WHERE platform=? AND chat_ref=? AND archived_at IS NULL", [p, ref])) throw new SbError(409, "exists", "این کانال قبلاً اضافه شده است.");

  if (p === "instagram") {
    const igUserId = String(body?.igUserId ?? "").trim();
    const accessToken = String(body?.accessToken ?? "").trim();
    if (!IG_USER_ID_RE.test(igUserId)) throw new SbError(400, "bad_ig_user_id", "شناسهٔ عددی حساب کسب‌وکار اینستاگرام معتبر نیست.");
    if (accessToken && !IG_TOKEN_RE.test(accessToken)) throw new SbError(400, "bad_token", "شکل کلید دسترسی اینستاگرام درست نیست.");
    runImmediateTransaction(() => {
      const cid = execute(
        "INSERT INTO sb_channels(platform,title,chat_ref,ig_user_id,created_by,created_at) VALUES(?,?,?,?,?,?)",
        [p, title, ref, igUserId, u.id, now()]
      );
      if (accessToken) {
        const sealed = sealBotToken(envImpl(), accessToken, "sb-channel:" + cid);
        executeChanges("UPDATE sb_channels SET token_ct=?, token_key_id=? WHERE id=?", [sealed.value, sealed.keyId, cid]);
      }
    });
    sbLog(u.id, "channel.add", "ok", { platform: p });
    return sbChannels();
  }

  execute("INSERT INTO sb_channels(platform,title,chat_ref,created_by,created_at) VALUES(?,?,?,?,?)", [p, title, ref, u.id, now()]);
  sbLog(u.id, "channel.add", "ok", { platform: p }); return sbChannels();
}
export function sbUpdateChannel(u: SbUser, id: number, body: any) {
  ensureSbSchema(); if (!sbIsSuper(u)) throw new SbError(403, "forbidden", "ویرایش کانال فقط برای مدیر سیستم است.");
  if (!scSchedOn()) throw new SbError(404, "not_found", "این قابلیت فعال نیست.");
  const c = queryRow<any>("SELECT * FROM sb_channels WHERE id=? AND archived_at IS NULL", [id]);
  if (!c) throw new SbError(404, "not_found", "کانال پیدا نشد.");
  const title = body?.title !== undefined ? String(body.title).trim() : c.title;
  if (!title || [...title].length > 60) throw new SbError(400, "bad_title", "نام کانال لازم است.");
  let ref = body?.chatRef !== undefined ? String(body.chatRef).trim() : c.chat_ref;
  if (/^[A-Za-z][A-Za-z0-9_.]{2,63}$/.test(ref) && c.platform !== "rubika" && c.platform !== "eitaa") ref = "@" + ref;
  if (!CHAT_REF_RE.test(ref)) throw new SbError(400, "bad_ref", "آیدی کانال درست نیست.");
  if (queryRow("SELECT 1 FROM sb_channels WHERE platform=? AND chat_ref=? AND archived_at IS NULL AND id<>?", [c.platform, ref, id])) {
    throw new SbError(409, "exists", "کانال دیگری با این آیدی ثبت شده است.");
  }
  let igUserId: string | null = c.ig_user_id ?? null;
  if (c.platform === "instagram" && body?.igUserId !== undefined) {
    const v = String(body.igUserId).trim();
    if (!IG_USER_ID_RE.test(v)) throw new SbError(400, "bad_ig_user_id", "شناسهٔ عددی حساب کسب‌وکار اینستاگرام معتبر نیست.");
    igUserId = v;
  }
  const accessToken = c.platform === "instagram" && body?.accessToken !== undefined ? String(body.accessToken).trim() : "";
  if (accessToken && !IG_TOKEN_RE.test(accessToken)) throw new SbError(400, "bad_token", "شکل کلید دسترسی اینستاگرام درست نیست.");
  executeChanges("UPDATE sb_channels SET title=?, chat_ref=?, ig_user_id=? WHERE id=?", [title, ref, igUserId, id]);
  if (accessToken) {
    const sealed = sealBotToken(envImpl(), accessToken, "sb-channel:" + id);
    executeChanges("UPDATE sb_channels SET token_ct=?, token_key_id=? WHERE id=?", [sealed.value, sealed.keyId, id]);
  }
  sbLog(u.id, "channel.update", "ok", { id, platform: c.platform, tokenRotated: !!accessToken });
  return sbChannels();
}
export function sbArchiveChannel(u: SbUser, id: number) {
  ensureSbSchema(); if (!sbIsSuper(u)) throw new SbError(403, "forbidden", "فقط مدیر سیستم.");
  executeChanges("UPDATE sb_channels SET archived_at=? WHERE id=?", [now(), id]); return sbChannels();
}
function publisherToken(p: Platform): string | null {
  if (p === "bale") { const b = sharedSendBot(); return b ? baleBotToken(b) : null; }
  if (p === "eitaa") { const r = queryRow<any>("SELECT token_ct,status FROM sb_publishers WHERE platform='eitaa'"); if (!r?.token_ct || r.status !== "on") return null; try { return openBotToken(envImpl(), r.token_ct, "sb-publisher:eitaa").plaintext; } catch { return null; } }
  const b = platformBot(p); return b && platformBotLive(b) ? openPlatformToken(b) : null;
}
function channelPublisherReady(p: Platform): boolean {
  if (p === "bale") return !!sharedSendBot();
  if (p === "eitaa") { try { const r = queryRow<any>("SELECT token_ct,status FROM sb_publishers WHERE platform='eitaa'"); return !!r?.token_ct && r.status === "on"; } catch { return false; } }
  const b = platformBot(p); return !!b && platformBotLive(b);
}
/** Read-only admin check (getChat / IG Business Account read): is the channel reachable. Sends nothing. */
export async function sbCheckChannel(u: SbUser, id: number) {
  ensureSbSchema(); if (!sbIsSuper(u)) throw new SbError(403, "forbidden", "فقط مدیر سیستم.");
  const c = queryRow<any>("SELECT * FROM sb_channels WHERE id=? AND archived_at IS NULL", [id]); if (!c) throw new SbError(404, "not_found", "کانال پیدا نشد.");
  let status = "no_bot"; let err: string | null = null;
  if (c.platform === "instagram") {
    if (!scSchedOn()) throw new SbError(404, "not_found", "این قابلیت فعال نیست.");
    const creds = openInstagramChannelCreds(c);
    if (creds) {
      const r = await igCheckBusinessAccount(fetchImpl, creds.igUserId, creds.accessToken);
      status = r.ok ? "ok" : "err";
      err = r.ok ? null : r.code.slice(0, 60);
    }
  } else if (c.platform === "whatsapp") {
    if (!scWaOn()) throw new SbError(404, "not_found", "این قابلیت فعال نیست.");
    const w = await WA.waCheckChannel(c);
    status = w.status; err = w.err;
  } else {
    const token = publisherToken(c.platform);
    if (token) {
      const r = c.platform === "telegram" ? await tgCall(token, "getChat", { chat_id: c.chat_ref }) : c.platform === "bale" ? await baleCall(token, "getChat", { chat_id: c.chat_ref }) as any
        : c.platform === "rubika" ? await rbCall(token, "getChat", { chat_id: c.chat_ref }) : { ok: true, result: null };
      status = r.ok ? "ok" : "err"; err = r.ok ? null : String((r as any).code ?? (r as any).description ?? "error").slice(0, 60);
    }
  }
  executeChanges("UPDATE sb_channels SET status=?, last_error=?, last_check_at=? WHERE id=?", [status, err, now(), id]);
  return sbChannels();
}

/* ---------------- posts (broadcast & scheduled publishing) ---------------- */
export const SB_TEXT_MAX = 4000;
export const SB_MEDIA_CAPTION_MAX = 1024;
export const TG_PHOTO_MAX_BYTES = 10 * 1024 * 1024; // 10 MB Telegram sendPhoto limit
const MIN_SCHEDULE_LEAD_MS = 30_000; // at least 30 seconds in the future
const MAX_SCHEDULE_AHEAD_MS = 365 * 24 * 60 * 60 * 1000;

function composeBody(text: string, footerId: number | null) {
  const footer = footerId ? queryRow<{ body: string }>("SELECT body FROM sb_footers WHERE id=? AND archived_at IS NULL", [footerId]) : undefined;
  if (footerId && !footer) throw new SbError(400, "bad_footer", "پانویس پیدا نشد.");
  const raw = String(text ?? "").trim() + (footer ? "\n\n" + footer.body : "");
  return { ...sbRender(raw, sbVars(), { ltr: true }), display: sbRender(raw).text };
}
function normalizeIgFormat(raw: unknown, media: SbMediaItem[]): IgPostFormat | null {
  if (raw === "photo" || raw === "reel" || raw === "carousel") return raw;
  if (raw != null && String(raw).trim() !== "") return null;
  if (media.length >= 2) return "carousel";
  if (media.length === 1 && media[0].kind === "video") return "reel";
  return "photo";
}
function validateScheduleTime(body: any): { scheduled: boolean; scheduledAt: string | null; error: string | null } {
  const parsed = parseScheduleInput(body);
  if (!parsed.scheduled) return { scheduled: false, scheduledAt: null, error: null };
  if (parsed.error || !parsed.utcIso) return { scheduled: true, scheduledAt: null, error: parsed.error ?? "زمان انتشار نامعتبر است." };
  const targetMs = new Date(parsed.utcIso).getTime();
  const curMs = nowDate().getTime();
  if (targetMs < curMs + MIN_SCHEDULE_LEAD_MS) {
    return { scheduled: true, scheduledAt: null, error: "زمان انتشار زماندار باید دست‌کم ۱ دقیقه در آینده باشد." };
  }
  if (targetMs > curMs + MAX_SCHEDULE_AHEAD_MS) {
    return { scheduled: true, scheduledAt: null, error: "زمان انتشار نمی‌تواند بیشتر از یک سال آینده باشد." };
  }
  return { scheduled: true, scheduledAt: parsed.utcIso, error: null };
}
export function sbPreview(u: SbUser, body: any) {
  ensureSbSchema(); if (!sbCanPost(u)) throw new SbError(403, "forbidden", "اجازهٔ انتشار در کانال‌ها را ندارید.");
  const scheduleFieldsOnly =
    (typeof body?.scheduledAt === "string" && body.scheduledAt.trim().length > 0) ||
    (typeof body?.scheduleJalali === "string" && body.scheduleJalali.trim().length > 0) ||
    (typeof body?.scheduleTime === "string" && body.scheduleTime.trim().length > 0) ||
    (body?.igFormat != null && String(body.igFormat).trim() !== "");
  if (scheduleFieldsOnly && !scSchedOn()) {
    throw new SbError(404, "not_found", "قابلیت انتشار تصویری اینستاگرام و زمان‌بندی فعال نیست.");
  }

  const ids: number[] = Array.isArray(body?.channelIds) ? body.channelIds.map(Number).filter((n: number) => Number.isSafeInteger(n) && n > 0) : [];
  const chans = sbChannels().filter(c => ids.includes(c.id));
  const hasIg = chans.some(c => c.platform === "instagram");
  const hasWa = chans.some(c => c.platform === "whatsapp");
  const hasTg = chans.some(c => c.platform === "telegram");
  const hasTgOrBale = chans.some(c => c.platform === "telegram" || c.platform === "bale");
  const text = String(body?.text ?? "");
  const hasRawMedia = Array.isArray(body?.mediaTokens) && body.mediaTokens.length > 0;
  if (!text.trim() && !hasIg && !hasRawMedia) throw new SbError(400, "empty", "متن پیام خالی است.");
  const r = text.trim() ? composeBody(text, Number(body?.footerId) || null) : { text: "", display: "", missing: [] as string[], unknown: [] as string[] };
  const problems: string[] = [];
  if (r.unknown.length) problems.push("متغیر ناشناخته: " + r.unknown.join("، "));
  if (r.missing.length) problems.push("این متغیرها مقدار ندارند: " + r.missing.join("، "));

  const { items: media, missing: missingMedia } = sbResolveMediaTokens(body?.mediaTokens);
  if (missingMedia.length) problems.push("برخی فایل‌های رسانه پیدا نشدند؛ دوباره بارگذاری کنید.");
  if (!text.trim() && !media.length && !hasIg) problems.push("نوشتن متن پیام یا افزودن عکس/ویدیو الزامی است.");
  if (hasWa && !scWaOn()) problems.push("انتشار در کانال واتساپ فعال نیست.");

  const charCount = [...r.text].length;
  if (media.length > 0 && hasTgOrBale && charCount > SB_MEDIA_CAPTION_MAX) {
    problems.push("کپشن همراه با عکس یا ویدیو در تلگرام و بله نباید بیش از ۱۰۲۴ نویسه باشد.");
  } else if (charCount > SB_TEXT_MAX) {
    problems.push("متن نهایی بیش از ۴۰۰۰ نویسه است.");
  }
  if (hasIg && charCount > SB_IG_CAPTION_MAX) problems.push("کپشن اینستاگرام نباید بیش از ۲۲۰۰ نویسه باشد.");

  if (media.length > 0) {
    if (hasTg && media.some(m => m.kind === "image" && m.size > TG_PHOTO_MAX_BYTES)) {
      problems.push("حجم عکس برای تلگرام نباید بیش از ۱۰ مگابایت باشد.");
    }
    if (hasTg && media.some(m => m.kind === "video" && m.size > SB_MEDIA_MAX_BYTES)) {
      problems.push("حجم ویدیو برای تلگرام نباید بیش از ۲۵ مگابایت باشد.");
    }
    if (hasWa && media.some(m => m.size > WA.WHAPI_MEDIA_MAX_BYTES)) {
      problems.push("حجم فایل برای کانال واتساپ نباید بیش از ۱۶ مگابایت باشد.");
    }
    if (chans.some(c => c.platform === "bale" || c.platform === "rubika" || c.platform === "eitaa") && media.some(m => m.size > SB_MEDIA_MAX_BYTES)) {
      problems.push("حجم فایل رسانه نباید بیش از ۲۵ مگابایت باشد.");
    }
  }

  if (!chans.length) problems.push("دست‌کم یک کانال انتخاب کنید.");
  for (const c of chans) if (!c.ready) problems.push((c.platform === "instagram" || c.platform === "whatsapp" ? "حساب " : "ربات ") + c.platformLabel + " وصل نیست؛ «" + c.title + "» فرستاده نمی‌شود.");
  let igFormat: IgPostFormat | null = null;
  if (hasIg) {
    igFormat = normalizeIgFormat(body?.igFormat, media);
    if (!igFormat) {
      problems.push("قالب پست اینستاگرام معتبر نیست.");
    } else if (!media.length) {
      problems.push("برای انتشار در اینستاگرام افزودن دست‌کم یک تصویر یا ویدیو الزامی است.");
    } else if (igFormat === "photo") {
      if (media.length !== 1 || media[0].kind !== "image") problems.push("قالب «پست تصویری» اینستاگرام دقیقاً به یک تصویر نیاز دارد.");
    } else if (igFormat === "reel") {
      if (media.length !== 1 || media[0].kind !== "video") problems.push("قالب «ریلز ویدیویی» اینستاگرام دقیقاً به یک ویدیو نیاز دارد.");
    } else if (igFormat === "carousel") {
      if (media.length < 2 || media.length > 10) problems.push("قالب «آلبوم اسلایدی» اینستاگرام به ۲ تا ۱۰ تصویر یا ویدیو نیاز دارد.");
    }
  }

  const sched = validateScheduleTime(body);
  if (sched.error) problems.push(sched.error);

  return {
    text: r.text,
    display: r.display,
    chars: [...r.text].length,
    channels: chans,
    media,
    igFormat,
    scheduledAt: sched.scheduledAt,
    scheduleDisplay: sched.scheduledAt ? utcIsoToJalaliTehran(sched.scheduledAt) : null,
    problems,
    ok: problems.length === 0,
    missing: r.missing,
  };
}
export function sbCreatePost(u: SbUser, body: any) {
  const pv = sbPreview(u, body);
  if (body?.confirm !== true) throw new SbError(400, "confirm_needed", "تأیید نهایی لازم است.");
  if (!pv.ok) throw new SbError(400, "not_ready", pv.problems[0]);
  const at = now();
  const isScheduled = !!pv.scheduledAt;
  const postStatus = isScheduled ? "scheduled" : "sending";
  const targetStatus = isScheduled ? "scheduled" : "queued";
  const mediaJson = pv.media.length ? JSON.stringify(pv.media.map(m => ({ token: m.token, kind: m.kind, mimeType: m.mimeType, filename: m.filename, size: m.size }))) : null;
  const id = execute(
    "INSERT INTO sb_posts(text,footer_id,body,status,created_by,created_at,scheduled_at,media_json,ig_format) VALUES(?,?,?,?,?,?,?,?,?)",
    [String(body.text ?? "").trim(), Number(body?.footerId) || null, pv.text, postStatus, u.id, at, pv.scheduledAt, mediaJson, pv.igFormat]
  );
  for (const c of pv.channels) execute("INSERT INTO sb_post_targets(post_id,channel_id,status) VALUES(?,?,?)", [id, c.id, targetStatus]);
  sbLog(u.id, isScheduled ? "post.schedule" : "post.create", "ok", { post: id, channels: pv.channels.length, scheduledAt: pv.scheduledAt, igFormat: pv.igFormat });
  if (!isScheduled) kickWorker();
  return sbPost(id);
}
export function sbPost(id: number) {
  const p = queryRow<any>("SELECT p.*, u.full_name, u.username FROM sb_posts p LEFT JOIN users u ON u.id=p.created_by WHERE p.id=?", [id]); if (!p) return null;
  const targets = queryRows<any>("SELECT t.id, t.status, t.error_code errorCode, t.sent_at sentAt, t.remote_id remoteId, c.title, c.platform, c.chat_ref chatRef FROM sb_post_targets t JOIN sb_channels c ON c.id=t.channel_id WHERE t.post_id=? ORDER BY c.platform, c.id", [id])
    .map(t => ({ ...t, platformLabel: platformInfo(t.platform)?.label ?? t.platform }));
  return {
    id: p.id,
    body: p.body,
    status: p.status,
    createdAt: p.created_at,
    finishedAt: p.finished_at,
    scheduledAt: p.scheduled_at ?? null,
    scheduleDisplay: p.scheduled_at ? utcIsoToJalaliTehran(p.scheduled_at) : null,
    canceledAt: p.canceled_at ?? null,
    igFormat: p.ig_format ?? null,
    media: sbParseMediaJson(p.media_json),
    by: p.full_name || p.username || null,
    targets,
  };
}
/** Lists scheduled posts (both upcoming and historical scheduled runs) for the Scheduled Posts Queue tab. */
export function sbScheduledPosts(limit = 50) {
  ensureSbSchema();
  if (!scSchedOn()) throw new SbError(404, "not_found", "این قابلیت فعال نیست.");
  return queryRows<{ id: number }>(
    "SELECT id FROM sb_posts WHERE scheduled_at IS NOT NULL ORDER BY CASE status WHEN 'scheduled' THEN 0 WHEN 'sending' THEN 1 ELSE 2 END, scheduled_at ASC, id DESC LIMIT ?",
    [limit]
  ).map(r => sbPost(r.id)!);
}
/** Atomically cancels a queued scheduled post before the scheduler claims it. */
export function sbCancelScheduledPost(u: SbUser, postId: number) {
  ensureSbSchema();
  if (!scSchedOn()) throw new SbError(404, "not_found", "این قابلیت فعال نیست.");
  if (!sbCanPost(u)) throw new SbError(403, "forbidden", "اجازهٔ لغو انتشار را ندارید.");
  const p = queryRow<any>("SELECT id, status FROM sb_posts WHERE id=? AND scheduled_at IS NOT NULL", [postId]);
  if (!p) throw new SbError(404, "not_found", "پست زمان‌بندی‌شده پیدا نشد.");
  const at = now();
  const changed = runImmediateTransaction(() => {
    const n = executeChanges(
      "UPDATE sb_posts SET status='canceled', canceled_at=?, finished_at=? WHERE id=? AND status='scheduled' AND claimed_at IS NULL",
      [at, at, postId]
    );
    if (n === 1) executeChanges("UPDATE sb_post_targets SET status='canceled' WHERE post_id=? AND status='scheduled'", [postId]);
    return n;
  });
  if (changed !== 1) throw new SbError(409, "not_cancelable", "این پست در حال انتشار یا قبلاً پردازش شده است و قابل لغو نیست.");
  sbLog(u.id, "post.cancel", "ok", { post: postId });
  return sbPost(postId);
}
/** Reschedules a queued scheduled post to a new Jalali/Tehran or UTC time. */
export function sbReschedulePost(u: SbUser, postId: number, body: any) {
  ensureSbSchema();
  if (!scSchedOn()) throw new SbError(404, "not_found", "این قابلیت فعال نیست.");
  if (!sbCanPost(u)) throw new SbError(403, "forbidden", "اجازهٔ ویرایش زمان انتشار را ندارید.");
  const p = queryRow<any>("SELECT id, status FROM sb_posts WHERE id=? AND scheduled_at IS NOT NULL", [postId]);
  if (!p) throw new SbError(404, "not_found", "پست زمان‌بندی‌شده پیدا نشد.");
  const sched = validateScheduleTime(body);
  if (!sched.scheduled || !sched.scheduledAt || sched.error) {
    throw new SbError(400, "bad_schedule", sched.error ?? "زمان جدید معتبر نیست.");
  }
  const n = executeChanges(
    "UPDATE sb_posts SET scheduled_at=? WHERE id=? AND status='scheduled' AND claimed_at IS NULL",
    [sched.scheduledAt, postId]
  );
  if (n !== 1) throw new SbError(409, "not_reschedulable", "فقط پست‌هایی که هنوز در صف زمان‌بندی هستند قابل ویرایش‌اند.");
  sbLog(u.id, "post.reschedule", "ok", { post: postId, scheduledAt: sched.scheduledAt });
  return sbPost(postId);
}
/** Retries all failed targets of a failed/partial scheduled post. */
export function sbRetryScheduledPost(u: SbUser, postId: number) {
  ensureSbSchema();
  if (!scSchedOn()) throw new SbError(404, "not_found", "این قابلیت فعال نیست.");
  if (!sbCanPost(u)) throw new SbError(403, "forbidden", "اجازهٔ تلاش مجدد را ندارید.");
  const p = queryRow<any>("SELECT id, status FROM sb_posts WHERE id=?", [postId]);
  if (!p) throw new SbError(404, "not_found", "پست پیدا نشد.");
  if (p.status !== "failed" && p.status !== "partial") {
    throw new SbError(409, "not_failed", "فقط پست‌های ناموفق یا ناقص قابل تلاش مجدد هستند.");
  }
  const n = executeChanges(
    "UPDATE sb_post_targets SET status='queued', error_code=NULL, tries=0, retry_at=NULL WHERE post_id=? AND status='failed'",
    [postId]
  );
  if (!n) throw new SbError(409, "no_failed_targets", "کانال ناموفقی برای تلاش مجدد وجود ندارد.");
  executeChanges("UPDATE sb_posts SET status='sending', finished_at=NULL WHERE id=?", [postId]);
  sbLog(u.id, "post.retry_scheduled", "ok", { post: postId, targets: n });
  kickWorker();
  return sbPost(postId);
}
/**
 * Atomically promotes due scheduled posts (scheduled_at <= now, status='scheduled', claimed_at IS NULL)
 * to 'sending' and moves their targets to 'queued'. Safe against double-publishing.
 */
export function sbPromoteDueScheduledPosts(max = 20): number {
  if (!scOn() || !scSchedOn()) return 0;
  ensureSbSchema();
  const at = now();
  return runImmediateTransaction(() => {
    const due = queryRows<{ id: number }>(
      "SELECT id FROM sb_posts WHERE status='scheduled' AND scheduled_at IS NOT NULL AND scheduled_at<=? AND claimed_at IS NULL ORDER BY scheduled_at ASC, id ASC LIMIT ?",
      [at, max]
    );
    let promoted = 0;
    for (const row of due) {
      const n = executeChanges(
        "UPDATE sb_posts SET status='sending', claimed_at=? WHERE id=? AND status='scheduled' AND claimed_at IS NULL",
        [at, row.id]
      );
      if (n === 1) {
        executeChanges("UPDATE sb_post_targets SET status='queued' WHERE post_id=? AND status='scheduled'", [row.id]);
        promoted++;
      }
    }
    return promoted;
  });
}
/** t1154 r2 (Armita, optional): an expert asks to post again ONLY to one channel whose target failed. Explicit action; nothing is retried automatically. */
export function sbRetryTarget(u: SbUser, postId: number, targetId: number) {
  ensureSbSchema(); if (!sbCanPost(u)) throw new SbError(403, "forbidden", "اجازهٔ انتشار در کانال‌ها را ندارید.");
  const t = queryRow<any>("SELECT t.*, c.archived_at, c.platform, c.id cid, c.token_ct, c.ig_user_id, c.whapi_account_id FROM sb_post_targets t JOIN sb_channels c ON c.id=t.channel_id WHERE t.id=? AND t.post_id=?", [targetId, postId]);
  if (!t) throw new SbError(404, "not_found", "این کانال در این انتشار پیدا نشد.");
  if (t.status !== "failed") throw new SbError(409, "not_failed", "فقط کانالی که انتشار در آن ناموفق بوده دوباره فرستاده می‌شود.");
  if (t.archived_at) throw new SbError(409, "channel_gone", "این کانال برداشته شده است.");
  if (!channelRowReady({ id: t.cid, platform: t.platform, token_ct: t.token_ct, ig_user_id: t.ig_user_id, whapi_account_id: t.whapi_account_id } as any)) throw new SbError(409, "bot_off", "ربات این پیام‌رسان وصل نیست.");
  executeChanges("UPDATE sb_post_targets SET status='queued', error_code=NULL, tries=0, retry_at=NULL WHERE id=? AND status='failed'", [targetId]);
  executeChanges("UPDATE sb_posts SET status='sending', finished_at=NULL WHERE id=?", [postId]);
  sbLog(u.id, "post.retry_target", "ok", { post: postId, target: targetId });
  kickWorker();
  return sbPost(postId);
}
export function sbPosts(limit = 30) { ensureSbSchema(); return queryRows<{ id: number }>("SELECT id FROM sb_posts ORDER BY id DESC LIMIT ?", [limit]).map(r => sbPost(r.id)!); }
async function sendTarget(t: any): Promise<void> {
  const c = queryRow<any>("SELECT * FROM sb_channels WHERE id=?", [t.channel_id]);
  const p = queryRow<any>("SELECT body, media_json, ig_format FROM sb_posts WHERE id=?", [t.post_id]);
  const fail = (code: string) => executeChanges("UPDATE sb_post_targets SET status='failed', error_code=?, retry_at=NULL WHERE id=?", [code, t.id]);
  if (!c || !p || c.archived_at) return void fail("channel_gone");
  executeChanges("UPDATE sb_post_targets SET tries=tries+1 WHERE id=?", [t.id]);

  if (c.platform === "instagram") {
    if (!scSchedOn()) return void fail("flag_off");
    const creds = openInstagramChannelCreds(c);
    if (!creds) return void fail("bot_off");
    const media = sbParseMediaJson(p.media_json);
    const fmt: IgPostFormat = p.ig_format === "reel" || p.ig_format === "carousel" ? p.ig_format : "photo";
    const r = await igPublishChannelPost(fetchImpl, {
      igUserId: creds.igUserId,
      accessToken: creds.accessToken,
      format: fmt,
      media,
      caption: p.body || "",
    });
    if (r.ok) {
      const sentAt = now();
      executeChanges("UPDATE sb_post_targets SET status='sent', remote_id=?, sent_at=?, error_code=NULL, retry_at=NULL WHERE id=?", [r.mediaId, sentAt, t.id]);
      try {
        const mediaType = fmt === "reel" ? "REELS" : fmt === "carousel" ? "CAROUSEL_ALBUM" : "IMAGE";
        execute(
          `INSERT INTO sb_instagram_insights(ig_media_id, channel_id, post_id, media_type, caption, published_at, synced_at)
           VALUES(?,?,?,?,?,?,?)
           ON CONFLICT(channel_id, ig_media_id) DO UPDATE SET
             post_id = COALESCE(excluded.post_id, sb_instagram_insights.post_id),
             media_type = COALESCE(sb_instagram_insights.media_type, excluded.media_type),
             caption = COALESCE(sb_instagram_insights.caption, excluded.caption),
             published_at = COALESCE(sb_instagram_insights.published_at, excluded.published_at)`,
          [r.mediaId, c.id, t.post_id, mediaType, String(p.body || "").slice(0, 2200), sentAt, sentAt]
        );
      } catch { /* never block publishing */ }
      return;
    }
    if ((r.code === "rate_limited" || r.network || r.retryAfter) && Number(t.tries) < 3) {
      executeChanges("UPDATE sb_post_targets SET error_code=?, retry_at=? WHERE id=?", [r.code, new Date(nowDate().getTime() + 1000 * Math.max(5, Number(r.retryAfter) || 30)).toISOString(), t.id]);
      return;
    }
    return void fail(r.code);
  }

  if (c.platform === "whatsapp") {
    const wr = await WA.waPublishToChannel(c, String(p.body ?? ""), sbParseMediaJson(p.media_json));
    if (wr.ok) { executeChanges("UPDATE sb_post_targets SET status='sent', remote_id=?, sent_at=?, error_code=NULL, retry_at=NULL WHERE id=?", [wr.remoteId, now(), t.id]); return; }
    if ((wr.code === "rate_limited" || wr.network) && Number(t.tries) < 3) { executeChanges("UPDATE sb_post_targets SET error_code=?, retry_at=? WHERE id=?", [wr.code, new Date(nowDate().getTime() + 30_000).toISOString(), t.id]); return; }
    return void fail(wr.code);
  }

  const token = publisherToken(c.platform); if (!token) return void fail("bot_off");
  const media = sbParseMediaJson(p.media_json);
  const caption = String(p.body ?? "").trim();

  const sendOne = async (): Promise<any> => {
    if (!media.length) {
      const body = { chat_id: c.chat_ref, text: p.body };
      return c.platform === "telegram" ? await tgCall(token, "sendMessage", body)
        : c.platform === "bale" ? await baleCall(token, "sendMessage", body)
        : c.platform === "rubika" ? await rbCall(token, "sendMessage", body)
        : c.platform === "eitaa" ? await eyCall(token, "sendMessage", { chat_id: String(c.chat_ref).replace(/^@/, ""), text: p.body })
        : { ok: false, code: "unsupported" };
    }

    let lastRes: any = { ok: false, code: "unsupported" };
    for (let i = 0; i < media.length; i++) {
      const item = media[i];
      const f = sbGetMediaFile(item.token);
      if (!f) return { ok: false, code: "media_missing" };
      let buf: Buffer;
      try { buf = fs.readFileSync(f.filePath); } catch { return { ok: false, code: "media_missing" }; }
      const mimeType = f.mimeType || item.mimeType || "application/octet-stream";
      const filename = f.filename || item.filename || (item.kind === "video" ? "media.mp4" : "media.jpg");
      const blob = new Blob([new Uint8Array(buf)], { type: mimeType });
      const itemCaption = i === 0 ? caption : "";

      if (c.platform === "telegram" || c.platform === "bale") {
        if (c.platform === "telegram" && item.kind === "image" && buf.length > TG_PHOTO_MAX_BYTES) {
          return { ok: false, code: "media_too_large" };
        }
        const method = item.kind === "video" ? "sendVideo" : "sendPhoto";
        const field = item.kind === "video" ? "video" : "photo";
        const fd = new FormData();
        fd.set("chat_id", String(c.chat_ref));
        fd.set(field, blob, filename);
        if (itemCaption) fd.set("caption", itemCaption);
        lastRes = c.platform === "telegram" ? await tgCall(token, method, fd, 60_000) : await baleCall(token, method, fd, 60_000);
      } else if (c.platform === "rubika") {
        const req = await rbCall<{ upload_url?: string }>(token, "requestSendFile", { type: item.kind === "video" ? "Video" : "Image" });
        if (!req.ok) return req;
        const uploadUrl = String(req.result?.upload_url ?? "").trim();
        if (!uploadUrl) return { ok: false, code: "rb_no_upload_url" };
        const fd = new FormData();
        fd.set("file", blob, filename);
        const up = await postForm(uploadUrl, fd, 60_000);
        if ("network" in up) return { ok: false, code: "network", retryAfter: null, network: true };
        const fileId = String(up.json?.data?.file_id ?? up.json?.file_id ?? "").trim();
        if ((up.json?.status && up.json.status !== "OK") || !fileId) {
          return { ok: false, code: up.status === 429 ? "rate_limited" : "rb_upload_failed", retryAfter: null };
        }
        const sendBody: Record<string, unknown> = { chat_id: c.chat_ref, file_id: fileId };
        if (itemCaption) sendBody.text = itemCaption;
        lastRes = await rbCall(token, "sendFile", sendBody);
      } else if (c.platform === "eitaa") {
        const fd = new FormData();
        fd.set("chat_id", String(c.chat_ref).replace(/^@/, ""));
        fd.set("file", blob, filename);
        if (itemCaption) fd.set("caption", itemCaption);
        lastRes = await eyCall(token, "sendFile", fd, 60_000);
      } else {
        return { ok: false, code: "unsupported" };
      }

      if (!lastRes.ok) return lastRes;
    }
    return lastRes;
  };

  const r = await sendOne();
  if (r.ok) { executeChanges("UPDATE sb_post_targets SET status='sent', remote_id=?, sent_at=?, error_code=NULL, retry_at=NULL WHERE id=?", [String(r.result?.message_id ?? "") || null, now(), t.id]); return; }
  const code = String(r.code ?? (r.network ? "network" : "error"));
  if ((code === "rate_limited" || r.network || r.retryAfter) && Number(t.tries) < 3) { executeChanges("UPDATE sb_post_targets SET error_code=?, retry_at=? WHERE id=?", [code, new Date(nowDate().getTime() + 1000 * Math.max(5, Number(r.retryAfter) || 30)).toISOString(), t.id]); return; }
  fail(code);
}
function finishPosts() {
  for (const p of queryRows<{ id: number }>("SELECT id FROM sb_posts WHERE status='sending'")) {
    const left = queryRow<{ n: number }>("SELECT COUNT(*) n FROM sb_post_targets WHERE post_id=? AND status='queued'", [p.id])!.n;
    if (left) continue;
    const f = queryRow<{ n: number }>("SELECT COUNT(*) n FROM sb_post_targets WHERE post_id=? AND status='failed'", [p.id])!.n;
    const s = queryRow<{ n: number }>("SELECT COUNT(*) n FROM sb_post_targets WHERE post_id=? AND status='sent'", [p.id])!.n;
    executeChanges("UPDATE sb_posts SET status=?, finished_at=? WHERE id=?", [f && s ? "partial" : f ? "failed" : "done", now(), p.id]);
  }
}
export async function sbFlushPosts(max = 20): Promise<number> {
  if (!scOn()) return 0; ensureSbSchema();
  if (scSchedOn()) sbPromoteDueScheduledPosts(max);
  let n = 0;
  for (; n < max; n++) {
    const t = queryRow<any>("SELECT * FROM sb_post_targets WHERE status='queued' AND (retry_at IS NULL OR retry_at<=?) ORDER BY id LIMIT 1", [now()]);
    if (!t) break; await sendTarget(t);
  }
  finishPosts(); return n;
}

/* ---------------- grants ---------------- */
export function sbGrants() {
  ensureSbSchema();
  const users = queryRows<any>("SELECT id, full_name, username, role FROM users WHERE active=1 AND id<>29 ORDER BY id");
  const g = new Map(queryRows<any>("SELECT * FROM sb_grants").map(r => [Number(r.user_id), r]));
  return users.map(x => { const bu = bbUser(x.id);
    const su: SbUser = { id: x.id, role: bu?.role ?? x.role, baseRole: bu?.base_role ?? x.role };
    const alwaysPost = sbIsSuper(su) || su.baseRole === "sales_manager" || su.role === "sales_manager" || (!!bu && bbView(bu) === "all"); // r2 (Armita): admins + sales manager always, like the bulk-message table // super admin, sales manager, anyone with «همهٔ گفتگوها»
    const alwaysVars = sbIsSuper(su);
    return { id: x.id, name: x.full_name || x.username, role: x.role, canPost: alwaysPost || !!g.get(x.id)?.can_post, canVars: alwaysVars || !!g.get(x.id)?.can_vars, alwaysPost, alwaysVars }; });
}
export function sbSaveGrants(u: SbUser, rows: unknown) {
  ensureSbSchema(); if (!sbIsSuper(u)) throw new SbError(403, "forbidden", "فقط مدیر سیستم.");
  if (!Array.isArray(rows) || rows.length > 500) throw new SbError(400, "bad_request", "درخواست نامعتبر است.");
  for (const r of rows as any[]) {
    const id = Number(r?.id); if (!Number.isSafeInteger(id) || id <= 0 || id === 29) continue;
    execute("INSERT INTO sb_grants(user_id,can_post,can_vars,granted_by,at) VALUES(?,?,?,?,?) ON CONFLICT(user_id) DO UPDATE SET can_post=excluded.can_post, can_vars=excluded.can_vars, granted_by=excluded.granted_by, at=excluded.at",
      [id, r.canPost ? 1 : 0, r.canVars ? 1 : 0, u.id, now()]);
  }
  return sbGrants();
}

/* ---------------- worker ---------------- */
let kick: (() => void) | null = null;
const kickWorker = () => { try { kick?.(); } catch { /* next tick */ } };
export class SbWorker {
  private timer: ReturnType<typeof setInterval> | null = null; private busy = false;
  start(tickMs = 10_000) { if (this.timer) return; kick = () => { void this.tick(); }; this.timer = setInterval(() => { void this.tick(); }, tickMs); (this.timer as any).unref?.(); }
  stop() { if (this.timer) clearInterval(this.timer); this.timer = null; kick = null; }
  /** OFF → two settings reads, nothing else (no table, no network). */
  async tick(): Promise<void> {
    const a = sbOn(), b = scOn(); if ((!a && !b) || this.busy) return; this.busy = true;
    try {
      ensureSbSchema();
      if (a) for (const p of ["telegram", "rubika"] as Platform[]) { try { await sbPollOnce(p); } catch (e) { console.error("[social-bots] poll", sbRedact((e as Error)?.message)); } }
      if (b) await sbFlushPosts();
    } finally { this.busy = false; }
  }
}
export const sbWorker = new SbWorker();
export const _sbUserForTests = (u: BbUser) => u;

/* ---------------- WhatsApp Channels via Whapi.Cloud (flag.social_channels_whatsapp_whapi_v1) ---------------- */
WA.setWaErrorClass(SbError as any);
WA.setWaDeps({
  fetch: () => fetchImpl as any,
  env: () => envImpl(),
  now: () => now(),
  isSuper: (u) => sbIsSuper(u),
  flagOn: () => scWaOn(),
  ensureSchema: () => ensureSbSchema(),
  log: (uid, a, o, d) => sbLog(uid, a, o, d),
});
export const waAccounts = WA.waAccounts;
export const waSaveAccount = WA.waSaveAccount;
export const waTestAccount = WA.waTestAccount;
export const waDiscover = WA.waDiscover;
export const waRemoveAccount = WA.waRemoveAccount;
export const setWhapiAllowLoopbackForTests = WA.setWhapiAllowLoopbackForTests;
export async function waAddChannel(u: SbUser, body: any) { await WA.waAddChannel(u, body); return sbChannels(); }
