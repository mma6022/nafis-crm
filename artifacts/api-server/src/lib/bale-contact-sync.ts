/**
 * «همگام‌سازی دفترچه‌ی بله» (flag.bale_contact_sync_v1, default OFF; Mohammad t1036u).
 *
 * Goal (and ONLY goal): recognise WHO wrote to our bot without the «اشتراک شماره» step. A dedicated Bale account holds the customers'
 * phone numbers as contacts; the sidecar (artifacts/bale-contact-sync) reads each phone's bale user_id; on all live chats the bot's
 * chat_id equals that user_id, so an inbound chat can be matched to the customer and linked.
 *
 * Hard rules (enforced in code, see also the sidecar's own allow-list and tests):
 *  - NOTHING is ever sent to a customer through this module or the sidecar. The sidecar has no send route and no message client.
 *  - Importing contacts is OFF until a super-admin presses the import button (settings.importEnabled) and has a daily cap + batch gap.
 *  - The Bale session token is sealed (AES-256-GCM, BALE_BOT_KEY_FILE, own AAD). OTP codes / 2FA passwords are passed straight to
 *    the sidecar and never stored or logged. Logs/audit carry counts and short codes only — no phones, no ids, no tokens.
 *  - Linking: unique match → link_method 'contact_sync' (audit-logged); ambiguous → suggestion row only (never a link).
 */
import crypto from "node:crypto";
import fs from "node:fs";
import { crmDb, execute, executeChanges, queryRow, queryRows } from "./crm-db";
import { openBotToken, sealBotToken, type BotKeyEnv } from "./bale-bot-crypto";
import { bbLog, normPhone } from "./bale-bot";
import { bcAudit, ensureBaleContactSchema } from "./bale-contact";

export const CS_FLAG = "flag.bale_contact_sync_v1";
const K_IMPORT = "bale_contact_sync.import_enabled";
const K_BATCH = "bale_contact_sync.batch_size";
const K_INTERVAL = "bale_contact_sync.interval_s";
const K_CAP = "bale_contact_sync.daily_cap";
const K_MAX = "bale_contact_sync.max_total";
const K_TEST = "bale_contact_sync.test_done";
const AAD = "bale-contact-sync-session:v1";
export const CS_LIMITS = { batchMax: 25, intervalMin: 15, intervalMax: 3600, capMax: 5000, maxTotalMax: 100_000 } as const;
export const CS_DEFAULTS = { batch: 10, intervalS: 45, dailyCap: 500, maxTotal: 0 } as const;
const FLOW_TTL_MS = 5 * 60_000;
const nowIso = () => new Date(clock()).toISOString();

let clock: () => number = () => Date.now();
export const csSetClock = (f: () => number) => { clock = f; };

/* ---------------- environment (own, so tests can point it anywhere) ---------------- */
export type CsEnv = BotKeyEnv & { BALE_SYNC_URL?: string; BALE_SYNC_TOKEN_FILE?: string };
let envImpl: () => CsEnv = () => process.env as CsEnv;
export const csSetEnv = (f: () => CsEnv) => { envImpl = f; };

/* ---------------- settings ---------------- */
const setting = (k: string): string | undefined => { try { return queryRow<{ value: string }>("SELECT value FROM call_queue_settings WHERE key=?", [k])?.value; } catch { return undefined; } };
const putSetting = (k: string, v: string) => execute("INSERT INTO call_queue_settings(key,value,updated_by,updated_at) VALUES(?,?,NULL,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at", [k, v, nowIso()]);
export const csFlagOn = () => setting(CS_FLAG) === "1";
const num = (k: string, d: number, lo: number, hi: number) => { const n = Number(setting(k)); return Number.isFinite(n) && setting(k) !== undefined ? Math.min(hi, Math.max(lo, Math.trunc(n))) : d; };
export const csSettings = () => ({
  importEnabled: setting(K_IMPORT) === "1",
  batchSize: num(K_BATCH, CS_DEFAULTS.batch, 1, CS_LIMITS.batchMax),
  intervalS: num(K_INTERVAL, CS_DEFAULTS.intervalS, CS_LIMITS.intervalMin, CS_LIMITS.intervalMax),
  dailyCap: num(K_CAP, CS_DEFAULTS.dailyCap, 0, CS_LIMITS.capMax),
  maxTotal: num(K_MAX, CS_DEFAULTS.maxTotal, 0, CS_LIMITS.maxTotalMax),
});
export type CsSettings = ReturnType<typeof csSettings>;

/* ---------------- schema (additive, idempotent) ---------------- */
let schemaReady = false;
export function ensureCsSchema(): void {
  if (schemaReady) { try { if (queryRow("SELECT 1 x FROM sqlite_master WHERE type='table' AND name='bale_contact_ids'")) return; } catch { /* retry */ } schemaReady = false; }
  crmDb.exec(`
    CREATE TABLE IF NOT EXISTS bale_contact_ids (
      phone TEXT PRIMARY KEY,
      bale_user_id TEXT,
      status TEXT NOT NULL,
      via TEXT,
      label TEXT,
      resolved_at TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS ix_bale_contact_ids_user ON bale_contact_ids(bale_user_id);
    CREATE TABLE IF NOT EXISTS bale_contact_sync_config (
      id INTEGER PRIMARY KEY CHECK (id=1),
      session_ct TEXT,
      session_key_id TEXT,
      device_hash TEXT,
      account_user_id TEXT,
      account_last4 TEXT,
      status TEXT NOT NULL DEFAULT 'off',
      last_error TEXT,
      connected_at TEXT,
      last_batch_at TEXT,
      paused_until TEXT,
      updated_by INTEGER,
      updated_at TEXT
    );
    CREATE TABLE IF NOT EXISTS bale_contact_sync_suggestions (
      chat_row INTEGER PRIMARY KEY,
      customer_ids TEXT NOT NULL,
      reason TEXT NOT NULL,
      created_at TEXT NOT NULL,
      resolved_at TEXT
    );
  `);
  schemaReady = true;
}
type Cfg = { session_ct: string | null; session_key_id: string | null; device_hash: string | null; account_user_id: string | null; account_last4: string | null; status: string;
  last_error: string | null; connected_at: string | null; last_batch_at: string | null; paused_until: string | null };
const cfgRow = (): Cfg | undefined => { ensureCsSchema(); return queryRow<Cfg>("SELECT * FROM bale_contact_sync_config WHERE id=1"); };
function cfgSet(patch: Partial<Cfg> & { updated_by?: number | null }) {
  ensureCsSchema();
  execute("INSERT OR IGNORE INTO bale_contact_sync_config(id,status) VALUES(1,'off')");
  const keys = Object.keys(patch) as (keyof typeof patch)[];
  if (!keys.length) return;
  executeChanges(`UPDATE bale_contact_sync_config SET ${keys.map(k => `${String(k)}=?`).join(",")}, updated_at=? WHERE id=1`, [...keys.map(k => (patch[k] ?? null) as string | number | null), nowIso()]);
}

/* ---------------- sidecar client (loopback only; talks to the contact-sync sidecar, NOT the messaging sidecar) ---------------- */
export class CsSidecarError extends Error { constructor(public code: string, public retryAfterS?: number) { super(code); } }
const KNOWN = new Set(["phone_invalid", "rate_limited", "number_banned", "wrong_code", "code_expired", "sign_up_needed", "wrong_password", "flow_expired", "unauthorized", "unknown",
  "not_attached", "session_invalid", "account_banned", "bad_request", "client_error", "timeout", "busy", "device_hash_invalid"]);
export type CsResolveItem = { phone: string; label: string };
export type CsResolveResult = { phone: string; status: "found" | "not_found" | "error"; baleUserId: string | null; via?: string };
export interface CsSidecar {
  configured(): boolean;
  health(): Promise<{ ok: boolean; bootId?: string; attached?: boolean }>;
  startAuth(p: { phone: string; deviceHash: string }): Promise<{ flowId: string; expiresInS: number }>;
  submitCode(p: { flowId: string; code: string }): Promise<{ status: "password_needed" } | { status: "connected"; token: string; baleUserId: string | null }>;
  submitPassword(p: { flowId: string; password: string }): Promise<{ status: "connected"; token: string; baleUserId: string | null }>;
  cancel(p: { flowId: string }): Promise<void>;
  attach(p: { token: string; deviceHash: string }): Promise<{ baleUserId: string | null }>;
  detach(): Promise<void>;
  signOut(p: { token: string }): Promise<void>;
  resolve(p: { items: CsResolveItem[] }): Promise<CsResolveResult[]>;
}
const isLoopbackUrl = (u: string) => { try { const x = new URL(u); return x.protocol === "http:" && ["127.0.0.1", "[::1]", "localhost"].includes(x.hostname); } catch { return false; } };
const syncToken = (env: CsEnv): string | null => {
  const f = env.BALE_SYNC_TOKEN_FILE; if (!f || !f.trim()) return null;
  try { const t = fs.readFileSync(f, "utf8").trim(); return t.length >= 32 ? t : null; } catch { return null; }
};
export function createHttpCsSidecar(env: () => CsEnv, opts: { fetchImpl?: typeof fetch; timeoutMs?: number } = {}): CsSidecar {
  const url = () => (env().BALE_SYNC_URL || "").replace(/\/$/, "");
  const f = opts.fetchImpl ?? fetch;
  const configured = () => isLoopbackUrl(url()) && syncToken(env()) !== null;
  async function call<T>(path: string, body?: unknown, timeoutMs = opts.timeoutMs ?? 30_000): Promise<T> {
    if (!configured()) throw new CsSidecarError("sidecar_not_configured");
    let r: Response;
    try {
      r = await f(url() + path, { method: body === undefined ? "GET" : "POST", redirect: "error", signal: AbortSignal.timeout(timeoutMs),
        headers: { "content-type": "application/json", "x-bale-sync-token": syncToken(env())! }, body: body === undefined ? undefined : JSON.stringify(body) });
    } catch { throw new CsSidecarError("sidecar_unavailable"); }
    let j: any; try { j = await r.json(); } catch { throw new CsSidecarError("sidecar_bad_response"); }
    if (!r.ok) throw new CsSidecarError(KNOWN.has(j?.error) ? j.error : r.status === 401 ? "unauthorized" : "unknown", Number.isFinite(Number(j?.retryAfterS)) ? Number(j.retryAfterS) : undefined);
    return j as T;
  }
  const tokenOf = (j: any) => { if (typeof j?.token !== "string" || !j.token) throw new CsSidecarError("sidecar_bad_response"); return { status: "connected" as const, token: j.token as string, baleUserId: j.baleUserId == null ? null : String(j.baleUserId) }; };
  return {
    configured,
    async health() { try { const j = await call<any>("/v1/health", undefined, 3000); return { ok: j?.ok === true, bootId: typeof j?.bootId === "string" ? j.bootId : undefined, attached: j?.attached === true }; } catch { return { ok: false }; } },
    async startAuth(p) {
      const j = await call<any>("/v1/auth/start", p);
      if (typeof j?.flowId !== "string" || j.flowId.length < 16) throw new CsSidecarError("sidecar_bad_response");
      return { flowId: j.flowId, expiresInS: Math.min(600, Math.max(30, Number(j.expiresInS) || 300)) };
    },
    async submitCode(p) { const j = await call<any>("/v1/auth/code", p); return j?.status === "password_needed" ? { status: "password_needed" as const } : tokenOf(j); },
    async submitPassword(p) { return tokenOf(await call<any>("/v1/auth/password", p)); },
    async cancel(p) { try { await call("/v1/auth/cancel", p, 5000); } catch { /* best effort */ } },
    async attach(p) { const j = await call<any>("/v1/session/attach", p); return { baleUserId: j?.baleUserId == null ? null : String(j.baleUserId) }; },
    async detach() { try { await call("/v1/session/detach", {}, 5000); } catch { /* best effort */ } },
    async signOut(p) { await call("/v1/session/signout", p); },
    async resolve(p) {
      const j = await call<any>("/v1/resolve", p, 120_000);
      if (!Array.isArray(j?.results)) throw new CsSidecarError("sidecar_bad_response");
      return j.results.map((r: any) => ({ phone: String(r?.phone ?? ""), status: r?.status === "found" ? "found" : r?.status === "not_found" ? "not_found" : "error",
        baleUserId: r?.baleUserId == null ? null : String(r.baleUserId), via: typeof r?.via === "string" ? r.via : undefined }));
    },
  };
}
let sidecar: CsSidecar = createHttpCsSidecar(() => envImpl());
export const csSetSidecar = (s: CsSidecar) => { sidecar = s; };

/* ---------------- session (sealed) ---------------- */
function openSession(cfg: Cfg | undefined): string | null {
  if (!cfg?.session_ct) return null;
  try {
    const o = openBotToken(envImpl(), cfg.session_ct, AAD);
    if (o.rotated) executeChanges("UPDATE bale_contact_sync_config SET session_ct=?, session_key_id=? WHERE id=1", [o.rotated.value, o.rotated.keyId]);
    return o.plaintext;
  } catch { return null; }
}
const newDeviceHash = () => crypto.randomUUID();

/* ---------------- phone universe (customers + extra numbers, normalised) ---------------- */
let idxCache: { at: number; byPhone: Map<string, number[]> } | null = null;
export const csResetCaches = () => { idxCache = null; };
/** phone(09…) → customer ids. Active (non-cancelled, non-merged) owners win; cancelled ones only count when no active owner has the number. */
export function csPhoneIndex(): Map<string, number[]> {
  if (idxCache && clock() - idxCache.at < 60_000) return idxCache.byPhone;
  const active = new Map<string, Set<number>>(), cancelled = new Map<string, Set<number>>();
  const add = (m: Map<string, Set<number>>, raw: unknown, id: number) => { const p = normPhone(raw); if (p) { (m.get(p) ?? m.set(p, new Set()).get(p)!).add(id); } };
  let rows: { id: number; phone: string | null; status: string | null }[] = [];
  try { rows = queryRows<any>("SELECT id, phone, status FROM customers WHERE merged_into_customer_id IS NULL"); } catch { rows = []; }
  const st = new Map<number, string | null>();
  for (const r of rows) { st.set(r.id, r.status); add(r.status === "cancelled" ? cancelled : active, r.phone, r.id); }
  try {
    for (const r of queryRows<{ customer_id: number; phone: string }>("SELECT customer_id, phone FROM customer_phones")) {
      if (!st.has(r.customer_id)) continue;
      add(st.get(r.customer_id) === "cancelled" ? cancelled : active, r.phone, r.customer_id);
    }
  } catch { /* table missing */ }
  const byPhone = new Map<string, number[]>();
  for (const [p, s] of active) byPhone.set(p, [...s].sort((a, b) => a - b));
  for (const [p, s] of cancelled) if (!byPhone.has(p)) byPhone.set(p, [...s].sort((a, b) => a - b));
  idxCache = { at: clock(), byPhone };
  return byPhone;
}

/* ---------------- matching ---------------- */
type ChatRow = { id: number; bot_id: number; chat_id: string; bale_user_id: string | null; customer_id: number | null; pending_typed_phone: string | null };
export type CsOutcome = { kind: "link"; customerId: number; via: "map" | "elsewhere" | "both" } | { kind: "suggest"; customerIds: number[]; reason: string } | { kind: "none" };
const isRealChat = (c: { chat_id: string }) => !String(c.chat_id).startsWith("tel:");
const resolveMerged = (id: number): number => { for (let i = 0; i < 5; i++) { const m = queryRow<{ m: number | null }>("SELECT merged_into_customer_id m FROM customers WHERE id=?", [id])?.m; if (!m) return id; id = m; } return id; };

export function csEvaluate(chat: ChatRow): CsOutcome {
  const uid = chat.bale_user_id && /^\d{1,20}$/.test(chat.bale_user_id) ? chat.bale_user_id : null;
  if (!uid) return { kind: "none" };
  const idx = csPhoneIndex();
  const mp = new Set<number>();
  for (const r of queryRows<{ phone: string }>("SELECT phone FROM bale_contact_ids WHERE bale_user_id=? AND status='found'", [uid])) for (const id of idx.get(r.phone) ?? []) mp.add(id);
  const el = new Set<number>();
  for (const r of queryRows<{ customer_id: number }>("SELECT DISTINCT customer_id FROM bale_bot_chats WHERE bale_user_id=? AND customer_id IS NOT NULL AND chat_id NOT LIKE 'tel:%' AND id<>?", [uid, chat.id])) el.add(resolveMerged(r.customer_id));
  if (!mp.size && !el.size) return { kind: "none" };
  const typed = chat.pending_typed_phone ? new Set(idx.get(normPhone(chat.pending_typed_phone) ?? "") ?? []) : new Set<number>();
  const guardTyped = (cid: number) => typed.size > 0 && !typed.has(cid);   // the customer typed a different person's number: let an expert decide
  const all = (...s: Set<number>[]) => [...new Set(s.flatMap(x => [...x]))].sort((a, b) => a - b);
  if (el.size > 1) return { kind: "suggest", customerIds: all(el, mp), reason: "many_chats" };
  if (el.size === 1) {
    const e = [...el][0];
    if (mp.size && !mp.has(e)) return { kind: "suggest", customerIds: all(el, mp), reason: "conflict" };
    if (guardTyped(e)) return { kind: "suggest", customerIds: all(el, typed), reason: "conflict_typed" };
    return { kind: "link", customerId: e, via: mp.has(e) ? "both" : "elsewhere" };
  }
  if (mp.size > 1) return { kind: "suggest", customerIds: all(mp), reason: "shared_phone" };
  const only = [...mp][0];
  if (guardTyped(only)) return { kind: "suggest", customerIds: all(mp, typed), reason: "conflict_typed" };
  return { kind: "link", customerId: only, via: "map" };
}

function recordSuggestion(chat: ChatRow, o: Extract<CsOutcome, { kind: "suggest" }>) {
  const ids = JSON.stringify(o.customerIds);
  const prev = queryRow<{ customer_ids: string; reason: string; resolved_at: string | null }>("SELECT * FROM bale_contact_sync_suggestions WHERE chat_row=?", [chat.id]);
  if (prev && prev.customer_ids === ids && prev.reason === o.reason) return false; // dismissed stays dismissed until the reason or the candidates change
  execute(`INSERT INTO bale_contact_sync_suggestions(chat_row,customer_ids,reason,created_at,resolved_at) VALUES(?,?,?,?,NULL)
    ON CONFLICT(chat_row) DO UPDATE SET customer_ids=excluded.customer_ids, reason=excluded.reason, created_at=excluded.created_at, resolved_at=NULL`, [chat.id, ids, o.reason, nowIso()]);
  bcAudit({ chatRow: chat.id, botId: chat.bot_id, baleUserId: chat.bale_user_id, source: "contact_sync", outcome: "suggested", detail: { reason: o.reason, candidates: o.customerIds.length } });
  return true;
}

function linkChat(chat: ChatRow, o: Extract<CsOutcome, { kind: "link" }>, mode: "inbound" | "backfill" | "import"): boolean {
  ensureBaleContactSchema();
  const at = nowIso();
  const n = executeChanges(
    `UPDATE bale_bot_chats SET customer_id=?, link_method='contact_sync', link_source='contact_sync', linked_at=?, linked_by=NULL, match_note=NULL,
       pending_typed_phone=NULL, pending_typed_at=NULL WHERE id=? AND customer_id IS NULL`, [o.customerId, at, chat.id]);
  if (!n) return false;
  executeChanges("UPDATE bale_contact_sync_suggestions SET resolved_at=? WHERE chat_row=? AND resolved_at IS NULL", [at, chat.id]);
  bcAudit({ chatRow: chat.id, customerId: o.customerId, botId: chat.bot_id, baleUserId: chat.bale_user_id, source: "contact_sync", outcome: "linked", detail: { via: o.via, mode } });
  bbLog({ botId: chat.bot_id, chatRow: chat.id, customerId: o.customerId, action: "contact.sync", outcome: "linked", detail: { via: o.via, mode } });
  return true;
}

/** Inbound hook (storeUpdate): link this chat now if the map identifies the customer. Never throws, never sends. Returns the customer id when linked. */
export function csOnInbound(chatRow: number): number | null {
  try {
    if (!csFlagOn()) return null;
    ensureCsSchema();
    const chat = queryRow<ChatRow>("SELECT id,bot_id,chat_id,bale_user_id,customer_id,pending_typed_phone FROM bale_bot_chats WHERE id=?", [chatRow]);
    if (!chat || chat.customer_id || !isRealChat(chat)) return null;
    const o = csEvaluate(chat);
    if (o.kind === "link") return linkChat(chat, o, "inbound") ? o.customerId : null;
    if (o.kind === "suggest") recordSuggestion(chat, o);
    return null;
  } catch { bbLog({ action: "contact.sync", outcome: "inbound_error" }); return null; }
}

export type CsBackfill = { checked: number; linked: number; suggested: number; none: number };
/** Silent pass over unlinked real chats (all of them, or only chats of the given bale user ids). Sends nothing. */
export function csBackfill(onlyUserIds?: string[]): CsBackfill {
  const out: CsBackfill = { checked: 0, linked: 0, suggested: 0, none: 0 };
  if (!csFlagOn()) return out;
  ensureCsSchema();
  let rows = queryRows<ChatRow>("SELECT id,bot_id,chat_id,bale_user_id,customer_id,pending_typed_phone FROM bale_bot_chats WHERE customer_id IS NULL AND chat_id NOT LIKE 'tel:%' AND bale_user_id IS NOT NULL");
  if (onlyUserIds) { const s = new Set(onlyUserIds); rows = rows.filter(r => s.has(String(r.bale_user_id))); }
  for (const chat of rows) {
    out.checked++;
    try {
      const o = csEvaluate(chat);
      if (o.kind === "link") { if (linkChat(chat, o, onlyUserIds ? "import" : "backfill")) out.linked++; else out.none++; }
      else if (o.kind === "suggest") { recordSuggestion(chat, o); out.suggested++; }
      else out.none++;
    } catch { out.none++; }
  }
  if (!onlyUserIds || out.linked || out.suggested) bbLog({ action: "contact.sync", outcome: onlyUserIds ? "import_match" : "backfill", detail: { ...out } });
  return out;
}

/* ---------------- wizard: login / disconnect ---------------- */
export class CsError extends Error { constructor(public code: string, public http = 400, message?: string) { super(message ?? code); } }
const SIDE_FAIL: Record<string, [number, string]> = {
  sidecar_not_configured: [503, "سرویس همگام‌سازی روی سرور نصب/فعال نیست."], sidecar_unavailable: [503, "سرویس همگام‌سازی در دسترس نیست."],
  sidecar_bad_response: [502, "پاسخ سرویس همگام‌سازی نامعتبر بود."], phone_invalid: [422, "شماره‌ی حساب نامعتبر است."], rate_limited: [429, "بله درخواست‌های زیاد را محدود کرده؛ کمی بعد دوباره تلاش کنید."],
  number_banned: [403, "این شماره در بله مسدود است."], wrong_code: [422, "کد اشتباه است."], code_expired: [410, "کد منقضی شد؛ دوباره شروع کنید."], sign_up_needed: [422, "این شماره هنوز در بله حساب ندارد."],
  wrong_password: [422, "رمز دومرحله‌ای اشتباه است."], flow_expired: [410, "مرحله‌ی ورود منقضی شد؛ دوباره شروع کنید."], unauthorized: [502, "توکن داخلی سرویس همگام‌سازی نادرست است."],
  device_hash_invalid: [400, "شناسه‌ی دستگاه نامعتبر است."],
};
const sideErr = (e: unknown): CsError => { const c = e instanceof CsSidecarError ? e.code : "unknown"; const [http, msg] = SIDE_FAIL[c] ?? [502, "خطای ناشناخته در سرویس همگام‌سازی."]; return new CsError(c, http, msg); };
let flow: { id: string; step: "code" | "password"; expiresAt: number; last4: string } | null = null;
let attachedBoot: string | null = null;

function requireFlag() { if (!csFlagOn()) throw new CsError("flag_off", 409, "این قابلیت خاموش است."); }

export async function csStartLogin(userId: number, rawPhone: string): Promise<{ step: "code"; expiresInS: number }> {
  requireFlag(); ensureCsSchema();
  const phone = normPhone(rawPhone); if (!phone) throw new CsError("phone_invalid", 422, SIDE_FAIL.phone_invalid[1]);
  if (!sidecar.configured()) throw sideErr(new CsSidecarError("sidecar_not_configured"));
  if (flow) { const old = flow.id; flow = null; await sidecar.cancel({ flowId: old }); }
  const cfg = cfgRow(); const deviceHash = cfg?.device_hash || newDeviceHash();
  let r; try { r = await sidecar.startAuth({ phone, deviceHash }); } catch (e) { throw sideErr(e); }
  cfgSet({ device_hash: deviceHash, updated_by: userId });
  flow = { id: r.flowId, step: "code", expiresAt: clock() + Math.min(FLOW_TTL_MS, r.expiresInS * 1000), last4: phone.slice(-4) };
  bbLog({ userId, action: "contact.sync.login", outcome: "code_requested" });
  return { step: "code", expiresInS: Math.round((flow.expiresAt - clock()) / 1000) };
}
function liveFlow() { if (!flow) throw new CsError("flow_expired", 410, SIDE_FAIL.flow_expired[1]); if (clock() > flow.expiresAt) { flow = null; throw new CsError("flow_expired", 410, SIDE_FAIL.flow_expired[1]); } return flow; }
async function finishLogin(userId: number, last4: string, r: { token: string; baleUserId: string | null }) {
  const cfg = cfgRow(); const sealed = sealBotToken(envImpl(), r.token, AAD);
  cfgSet({ session_ct: sealed.value, session_key_id: sealed.keyId, account_user_id: r.baleUserId, account_last4: last4, status: "connected", last_error: null, connected_at: nowIso(), paused_until: null, updated_by: userId });
  attachedBoot = null; flow = null;
  try { const a = await sidecar.attach({ token: r.token, deviceHash: cfg?.device_hash ?? "" }); void a; } catch { /* csTick re-attaches */ }
  bbLog({ userId, action: "contact.sync.login", outcome: "connected" });
}
export async function csSubmitCode(userId: number, code: string): Promise<{ step: "password" | "connected" }> {
  requireFlag(); const f = liveFlow();
  if (!/^\d{4,8}$/.test(String(code))) throw new CsError("wrong_code", 422, SIDE_FAIL.wrong_code[1]);
  let r; try { r = await sidecar.submitCode({ flowId: f.id, code: String(code) }); } catch (e) { const s = sideErr(e); if (["flow_expired", "code_expired", "number_banned", "sign_up_needed"].includes(s.code)) flow = null; throw s; }
  if (r.status === "password_needed") { f.step = "password"; return { step: "password" }; }
  await finishLogin(userId, f.last4, r); return { step: "connected" };
}
export async function csSubmitPassword(userId: number, password: string): Promise<{ step: "connected" }> {
  requireFlag(); const f = liveFlow();
  if (f.step !== "password") throw new CsError("bad_step", 409, "این مرحله هنوز نرسیده است.");
  if (typeof password !== "string" || !password || password.length > 128) throw new CsError("wrong_password", 422, SIDE_FAIL.wrong_password[1]);
  let r; try { r = await sidecar.submitPassword({ flowId: f.id, password }); } catch (e) { const s = sideErr(e); if (s.code === "flow_expired") flow = null; throw s; }
  await finishLogin(userId, f.last4, r); return { step: "connected" };
}
export async function csCancelLogin(): Promise<void> { if (flow) { const id = flow.id; flow = null; await sidecar.cancel({ flowId: id }); } }
/** Disconnect: signs the session out at Bale (best effort), wipes the sealed session. The phone→id map is kept (delete it with csClearMap). */
export async function csDisconnect(userId: number): Promise<void> {
  ensureCsSchema(); const cfg = cfgRow(); const tok = openSession(cfg);
  if (tok) { try { await sidecar.signOut({ token: tok }); } catch { await sidecar.detach(); } } else await sidecar.detach();
  cfgSet({ session_ct: null, session_key_id: null, account_user_id: null, account_last4: null, status: "off", last_error: null, connected_at: null, paused_until: null, updated_by: userId });
  putSetting(K_IMPORT, "0"); attachedBoot = null; flow = null;
  bbLog({ userId, action: "contact.sync.login", outcome: "disconnected" });
}
export function csSaveSettings(userId: number, p: Partial<{ importEnabled: boolean; batchSize: number; intervalS: number; dailyCap: number; maxTotal: number }>): CsSettings {
  ensureCsSchema();
  const chk = (v: unknown, lo: number, hi: number) => { const n = Number(v); if (!Number.isInteger(n) || n < lo || n > hi) throw new CsError("bad_setting", 422, "مقدار تنظیم مجاز نیست."); return String(n); };
  if (p.importEnabled !== undefined) {
    if (p.importEnabled && cfgRow()?.status !== "connected") throw new CsError("not_connected", 409, "ابتدا حساب را وصل کنید.");
    putSetting(K_IMPORT, p.importEnabled ? "1" : "0");
  }
  if (p.batchSize !== undefined) putSetting(K_BATCH, chk(p.batchSize, 1, CS_LIMITS.batchMax));
  if (p.intervalS !== undefined) putSetting(K_INTERVAL, chk(p.intervalS, CS_LIMITS.intervalMin, CS_LIMITS.intervalMax));
  if (p.dailyCap !== undefined) putSetting(K_CAP, chk(p.dailyCap, 0, CS_LIMITS.capMax));
  if (p.maxTotal !== undefined) putSetting(K_MAX, chk(p.maxTotal, 0, CS_LIMITS.maxTotalMax));
  bbLog({ userId, action: "contact.sync.settings", outcome: "saved", detail: { importEnabled: p.importEnabled ?? null, batch: p.batchSize ?? null, cap: p.dailyCap ?? null, max: p.maxTotal ?? null } });
  return csSettings();
}

/* ---------------- import worker ---------------- */
const tehranDayStart = () => { const off = 3.5 * 3600_000, day = 86400_000; return new Date(Math.floor((clock() + off) / day) * day - off).toISOString(); };
const importedToday = () => Number(queryRow<{ n: number }>("SELECT COUNT(*) n FROM bale_contact_ids WHERE resolved_at>=?", [tehranDayStart()])?.n ?? 0);
const mappedTotal = () => Number(queryRow<{ n: number }>("SELECT COUNT(*) n FROM bale_contact_ids")?.n ?? 0);
/** Next phones not yet processed, newest customers first. Label = customer id (no names are uploaded). */
function nextItems(n: number): CsResolveItem[] {
  const retryBefore = new Date(clock() - 86400_000).toISOString();   // a failed lookup is retried after a day, everything else is final
  const done = new Set(queryRows<{ phone: string }>("SELECT phone FROM bale_contact_ids WHERE status<>'error' OR resolved_at>?", [retryBefore]).map(r => r.phone));
  const out: CsResolveItem[] = [];
  const entries = [...csPhoneIndex()].filter(([p]) => !done.has(p)).sort((a, b) => b[1][0] - a[1][0]);
  for (const [phone, ids] of entries) { out.push({ phone, label: `NV-${ids[0]}` }); if (out.length >= n) break; }
  return out;
}
let ticking = false, backfilledOnce = false;
export const csTestReset = () => { ticking = false; backfilledOnce = false; flow = null; attachedBoot = null; idxCache = null; schemaReady = false; };
const pause = (s: number) => cfgSet({ paused_until: new Date(clock() + s * 1000).toISOString() });
const setErr = (code: string) => cfgSet({ last_error: code });

/** One import step. Safe to call every few seconds: it enforces the flag, the explicit import switch, the batch gap, the daily cap and pauses. */
export async function csTick(): Promise<string> {
  if (!csFlagOn()) return "flag_off";
  if (ticking) return "busy";
  ticking = true;
  try {
    ensureCsSchema();
    if (!backfilledOnce) { backfilledOnce = true; csBackfill(); }          // one-time pass: needs no Bale account (links "same id on another bot")
    const cfg = cfgRow(); const s = csSettings();
    if (!cfg || cfg.status !== "connected" || !cfg.session_ct) return "not_connected";
    if (!s.importEnabled) return "import_off";
    if (!sidecar.configured()) return "sidecar_off";
    if (cfg.paused_until && Date.parse(cfg.paused_until) > clock()) return "paused";
    if (cfg.last_batch_at && clock() - Date.parse(cfg.last_batch_at) < s.intervalS * 1000) return "wait";
    const room = Math.min(s.batchSize, s.dailyCap - importedToday(), s.maxTotal > 0 ? s.maxTotal - mappedTotal() : Infinity);
    if (!(room > 0)) return "cap_reached";
    const items = nextItems(room);
    if (!items.length) return "done";
    const h = await sidecar.health();
    if (!h.ok) { setErr("sidecar_unavailable"); pause(60); return "sidecar_down"; }
    if (!h.attached || h.bootId !== attachedBoot) {
      const tok = openSession(cfg);
      if (!tok) { cfgSet({ status: "stopped", last_error: "session_unreadable" }); return "stopped"; }
      try { await sidecar.attach({ token: tok, deviceHash: cfg.device_hash ?? "" }); attachedBoot = h.bootId ?? null; }
      catch (e) { const c = e instanceof CsSidecarError ? e.code : "unknown"; return afterError(c, undefined); }
    }
    cfgSet({ last_batch_at: nowIso() });
    let res: CsResolveResult[];
    try { res = await sidecar.resolve({ items }); } catch (e) { return afterError(e instanceof CsSidecarError ? e.code : "unknown", e instanceof CsSidecarError ? e.retryAfterS : undefined); }
    const asked = new Map(items.map(i => [i.phone, i.label]));
    const at = nowIso(); let found = 0, notFound = 0; const ids: string[] = [];
    for (const r of res) {
      if (!asked.has(r.phone)) continue;
      const ok = r.status === "found" && !!r.baleUserId && /^\d{1,20}$/.test(r.baleUserId);
      if (ok) { found++; ids.push(r.baleUserId!); } else if (r.status === "not_found") notFound++;
      const st = ok ? "found" : r.status === "not_found" ? "not_found" : "error";
      execute(`INSERT INTO bale_contact_ids(phone,bale_user_id,status,via,label,resolved_at,created_at) VALUES(?,?,?,?,?,?,?)
        ON CONFLICT(phone) DO UPDATE SET bale_user_id=excluded.bale_user_id,status=excluded.status,via=excluded.via,resolved_at=excluded.resolved_at`,
        [r.phone, ok ? r.baleUserId : null, st, r.via ?? null, asked.get(r.phone)!, at, at]);
    }
    cfgSet({ last_error: null });
    if (s.maxTotal > 0 && mappedTotal() >= s.maxTotal) putSetting(K_TEST, "1");
    bbLog({ action: "contact.sync.import", outcome: "ok", detail: { asked: items.length, found, notFound } });
    if (ids.length) csBackfill(ids);
    return "imported";
  } catch { setErr("internal"); return "error"; }
  finally { ticking = false; }
}
function afterError(code: string, retryAfterS?: number): string {
  setErr(code);
  bbLog({ action: "contact.sync.import", outcome: code });
  if (code === "session_invalid" || code === "account_banned") { cfgSet({ status: "stopped" }); putSetting(K_IMPORT, "0"); return "stopped"; }
  if (code === "not_attached") { attachedBoot = null; return "reattach"; }
  if (code === "rate_limited") { pause(retryAfterS && retryAfterS <= 30 ? retryAfterS : 3600); return "rate_limited"; }
  pause(120); return "error";
}

/** Admin: forget the whole phone→id map (and nothing else). */
export function csClearMap(userId: number): number {
  ensureCsSchema(); const n = executeChanges("DELETE FROM bale_contact_ids");
  putSetting(K_TEST, "0");
  bbLog({ userId, action: "contact.sync.map", outcome: "cleared", detail: { rows: n } });
  return n;
}

/* ---------------- status / suggestions (super-admin UI) ---------------- */
export function csStatus() {
  ensureCsSchema();
  const cfg = cfgRow(); const s = csSettings(); const uni = csPhoneIndex().size;
  const count = (sql: string, a: (string | number)[] = []) => Number(queryRow<{ n: number }>(sql, a)?.n ?? 0);
  const found = count("SELECT COUNT(*) n FROM bale_contact_ids WHERE status='found'"), notFound = count("SELECT COUNT(*) n FROM bale_contact_ids WHERE status='not_found'");
  const live = flow && clock() <= flow.expiresAt ? flow : null;
  return {
    flagOn: csFlagOn(), sidecarConfigured: sidecar.configured(),
    account: { connected: cfg?.status === "connected", status: cfg?.status ?? "off", last4: cfg?.account_last4 ?? null, connectedAt: cfg?.connected_at ?? null, lastError: cfg?.last_error ?? null },
    login: live ? { step: live.step, last4: live.last4, expiresInS: Math.max(0, Math.round((live.expiresAt - clock()) / 1000)) } : null,
    settings: s,
    contacts: { universe: uni, imported: found + notFound, found, notFound, remaining: Math.max(0, uni - (found + notFound)), importedToday: importedToday() },
    chats: {
      linkedBySync: count("SELECT COUNT(*) n FROM bale_bot_chats WHERE link_method='contact_sync'"),
      unlinked: count("SELECT COUNT(*) n FROM bale_bot_chats WHERE customer_id IS NULL AND chat_id NOT LIKE 'tel:%'"),
      suggestions: count("SELECT COUNT(*) n FROM bale_contact_sync_suggestions WHERE resolved_at IS NULL AND chat_row IN (SELECT id FROM bale_bot_chats WHERE customer_id IS NULL)"),
    },
    lastBatchAt: cfg?.last_batch_at ?? null, pausedUntil: cfg?.paused_until && Date.parse(cfg.paused_until) > clock() ? cfg.paused_until : null,
    testDone: setting(K_TEST) === "1",
  };
}
const REASON_FA: Record<string, string> = { many_chats: "این شناسه روی چند پرونده وصل است", conflict: "دفترچه و گفتگوی دیگر با هم نمی‌خوانند", shared_phone: "این شماره روی چند پرونده ثبت شده", conflict_typed: "شماره‌ی تایپ‌شده با دفترچه نمی‌خواند" };
export function csSuggestions(limit = 100) {
  ensureCsSchema();
  const rows = queryRows<{ chat_row: number; customer_ids: string; reason: string; created_at: string; first_name: string | null; last_name: string | null; bot_id: number }>(
    `SELECT s.chat_row, s.customer_ids, s.reason, s.created_at, c.first_name, c.last_name, c.bot_id FROM bale_contact_sync_suggestions s
     JOIN bale_bot_chats c ON c.id=s.chat_row WHERE s.resolved_at IS NULL AND c.customer_id IS NULL ORDER BY s.created_at DESC LIMIT ?`, [Math.min(500, Math.max(1, limit))]);
  return rows.map(r => ({
    chatRow: r.chat_row, botId: r.bot_id, reason: r.reason, reasonFa: REASON_FA[r.reason] ?? r.reason, at: r.created_at,
    chatName: [r.first_name, r.last_name].filter(Boolean).join(" ") || null,
    candidates: (JSON.parse(r.customer_ids) as number[]).map(id => ({ id, name: queryRow<{ name: string }>("SELECT name FROM customers WHERE id=?", [id])?.name ?? "" })),
  }));
}

/** Super-admin picks one of the suggestion's candidates. Links the still-unlinked chat; audit-logged. Never sends a message. */
export function csAcceptSuggestion(userId: number, chatRow: number, customerId: number): { customerId: number } {
  requireFlag(); ensureCsSchema(); ensureBaleContactSchema();
  if (!Number.isSafeInteger(chatRow) || chatRow <= 0 || !Number.isSafeInteger(customerId) || customerId <= 0) throw new CsError("bad_request", 400, "درخواست نامعتبر است.");
  const sug = queryRow<{ customer_ids: string }>("SELECT customer_ids FROM bale_contact_sync_suggestions WHERE chat_row=? AND resolved_at IS NULL", [chatRow]);
  if (!sug) throw new CsError("not_found", 404, "این مورد دیگر در فهرست بررسی نیست.");
  let ids: number[] = [];
  try { ids = (JSON.parse(sug.customer_ids) as unknown[]).map(Number).filter((n) => Number.isSafeInteger(n) && n > 0); } catch { ids = []; }
  if (!ids.includes(customerId)) throw new CsError("not_candidate", 422, "این پرونده در میان گزینه‌های همین گفتگو نیست.");
  const chat = queryRow<ChatRow>("SELECT id,bot_id,chat_id,bale_user_id,customer_id,pending_typed_phone FROM bale_bot_chats WHERE id=?", [chatRow]);
  if (!chat) throw new CsError("not_found", 404, "گفتگو پیدا نشد.");
  if (chat.customer_id) throw new CsError("already_linked", 409, "این گفتگو از قبل وصل است.");
  if (!queryRow("SELECT id FROM customers WHERE id=? AND merged_into_customer_id IS NULL", [customerId])) throw new CsError("not_found", 404, "این پرونده پیدا نشد.");
  const at = nowIso();
  const n = executeChanges(
    `UPDATE bale_bot_chats SET customer_id=?, link_method='contact_sync', link_source='contact_sync', linked_at=?, linked_by=?, match_note=NULL,
       pending_typed_phone=NULL, pending_typed_at=NULL WHERE id=? AND customer_id IS NULL`, [customerId, at, userId, chat.id]);
  if (!n) throw new CsError("already_linked", 409, "این گفتگو از قبل وصل است.");
  executeChanges("UPDATE bale_contact_sync_suggestions SET resolved_at=? WHERE chat_row=? AND resolved_at IS NULL", [at, chat.id]);
  bcAudit({ chatRow: chat.id, customerId, botId: chat.bot_id, userId, baleUserId: chat.bale_user_id, source: "contact_sync", outcome: "linked_picked" });
  bbLog({ botId: chat.bot_id, chatRow: chat.id, customerId, userId, action: "contact.sync", outcome: "linked_picked" });
  return { customerId };
}

/** Super-admin dismisses an ambiguous suggestion. The chat stays unlinked; a later backfill will not reopen the same case. */
export function csDismissSuggestion(userId: number, chatRow: number): void {
  requireFlag(); ensureCsSchema();
  if (!Number.isSafeInteger(chatRow) || chatRow <= 0) throw new CsError("bad_request", 400, "درخواست نامعتبر است.");
  const at = nowIso();
  const n = executeChanges("UPDATE bale_contact_sync_suggestions SET resolved_at=? WHERE chat_row=? AND resolved_at IS NULL", [at, chatRow]);
  if (!n) throw new CsError("not_found", 404, "این مورد دیگر در فهرست بررسی نیست.");
  const chat = queryRow<ChatRow>("SELECT id,bot_id,bale_user_id,customer_id,chat_id,pending_typed_phone FROM bale_bot_chats WHERE id=?", [chatRow]);
  bcAudit({ chatRow, botId: chat?.bot_id ?? null, userId, baleUserId: chat?.bale_user_id ?? null, source: "contact_sync", outcome: "dismissed" });
  bbLog({ userId, botId: chat?.bot_id ?? null, chatRow, action: "contact.sync", outcome: "dismissed" });
}

/* ---------------- t1063: «مدیر فروش» — team-scoped lookup (Mohammad: «مدیر فروش فقط برای مشتری‌های تیم خودش اجرا کنه و بقیه دست سوپرادمین بمونه») ----------
 * The sales manager may run the lookup (phone → Bale id) only for customers owned by members of their own team(s).
 * Account connect / login (number, OTP, 2FA) / disconnect / sidecar & import settings / full import / clear map / suggestions stay super-admin only.
 * Team membership comes from the multi-team tables (sales_team_members; read only, never ensured/seeded here). Sends nothing to anyone. */
export type CsViewer = { kind: "super" } | { kind: "team"; teamIds: number[]; salespersonIds: number[] } | { kind: "none" };
const tableThere = (name: string) => { try { return !!queryRow("SELECT 1 x FROM sqlite_master WHERE type='table' AND name=?", [name]); } catch { return false; } };

/** Teams of a sales manager = the team(s) their salesperson record belongs to (sales_team_members). No salesperson → no team (fail closed). */
export function csSalesManagerTeams(u: { salespersonId?: number | null } | null | undefined): { teamIds: number[]; salespersonIds: number[] } {
  const sp = u?.salespersonId == null ? null : Number(u.salespersonId);
  if (sp == null || !Number.isSafeInteger(sp) || sp <= 0 || !tableThere("sales_team_members")) return { teamIds: [], salespersonIds: [] };
  const teamIds = queryRows<{ team_id: number }>("SELECT DISTINCT m.team_id FROM sales_team_members m JOIN sales_teams t ON t.id=m.team_id WHERE m.salesperson_id=? AND t.enabled=1 ORDER BY m.team_id", [sp]).map(r => Number(r.team_id));
  if (!teamIds.length) return { teamIds: [], salespersonIds: [] };
  const salespersonIds = queryRows<{ salesperson_id: number }>(`SELECT DISTINCT salesperson_id FROM sales_team_members WHERE team_id IN (${teamIds.map(() => "?").join(",")})`, teamIds)
    .map(r => Number(r.salesperson_id)).filter(n => Number.isSafeInteger(n) && n > 0);
  return { teamIds, salespersonIds: [...new Set(salespersonIds)].sort((a, b) => a - b) };
}

/** phone(09…) → in-scope customer ids, same active/cancelled preference as csPhoneIndex but only customers owned by `salespersonIds`. */
export function csScopedPhoneIndex(salespersonIds: number[]): Map<string, number[]> {
  const out = new Map<string, number[]>();
  if (!salespersonIds.length) return out;
  const inList = salespersonIds.map(() => "?").join(",");
  const active = new Map<string, Set<number>>(), cancelled = new Map<string, Set<number>>();
  const add = (m: Map<string, Set<number>>, raw: unknown, id: number) => { const p = normPhone(raw); if (p) { (m.get(p) ?? m.set(p, new Set()).get(p)!).add(id); } };
  let rows: { id: number; phone: string | null; status: string | null }[] = [];
  try { rows = queryRows<any>(`SELECT id, phone, status FROM customers WHERE merged_into_customer_id IS NULL AND salesperson_id IN (${inList})`, salespersonIds); } catch { rows = []; }
  const st = new Map<number, string | null>();
  for (const r of rows) { st.set(r.id, r.status); add(r.status === "cancelled" ? cancelled : active, r.phone, r.id); }
  try {
    const cids = [...st.keys()];
    const extra = cids.length ? queryRows<{ customer_id: number; phone: string }>(`SELECT p.customer_id, p.phone FROM customer_phones p WHERE p.customer_id IN (${cids.map(() => "?").join(",")})`, cids) : [];
    for (const r of extra) {
      add(st.get(r.customer_id) === "cancelled" ? cancelled : active, r.phone, r.customer_id);
    }
  } catch { /* table missing */ }
  for (const [p, s] of active) out.set(p, [...s].sort((a, b) => a - b));
  for (const [p, s] of cancelled) if (!out.has(p)) out.set(p, [...s].sort((a, b) => a - b));
  return out;
}

const pendingOf = (idx: Map<string, number[]>): [string, number[]][] => {
  const retryBefore = new Date(clock() - 86400_000).toISOString();
  const done = new Set(queryRows<{ phone: string }>("SELECT phone FROM bale_contact_ids WHERE status<>'error' OR resolved_at>?", [retryBefore]).map(r => r.phone));
  return [...idx].filter(([p]) => !done.has(p)).sort((a, b) => b[1][0] - a[1][0]);
};

export type CsTeamLookupResult = { outcome: "imported" | "done" | "wait" | "cap_reached" | "busy" | "paused"; asked: number; found: number; notFound: number };

/**
 * One lookup batch, restricted to the given customers' phones (already verified in scope by the route) or, when no customer is given,
 * to every not-yet-looked-up phone of the viewer's team. Uses the connected account only; never connects, never changes settings,
 * never turns on the global import switch. Honors the batch size, the batch gap, the daily cap and pauses. Counts only in the answer.
 */
export async function csTeamLookup(userId: number, salespersonIds: number[], customerIds?: number[]): Promise<CsTeamLookupResult> {
  requireFlag(); ensureCsSchema();
  const none = (outcome: CsTeamLookupResult["outcome"]): CsTeamLookupResult => ({ outcome, asked: 0, found: 0, notFound: 0 });
  if (ticking) return none("busy");
  ticking = true;
  try {
    const cfg = cfgRow(); const s = csSettings();
    if (!cfg || cfg.status !== "connected" || !cfg.session_ct) throw new CsError("not_connected", 409, "وصل نیست؛ سوپرادمین باید وصل کند.");
    if (!sidecar.configured()) throw new CsError("sidecar_not_configured", 503, SIDE_FAIL.sidecar_not_configured[1]);
    if (cfg.paused_until && Date.parse(cfg.paused_until) > clock()) return none("paused");
    if (cfg.last_batch_at && clock() - Date.parse(cfg.last_batch_at) < s.intervalS * 1000) return none("wait");
    const room = Math.min(s.batchSize, s.dailyCap - importedToday(), s.maxTotal > 0 ? s.maxTotal - mappedTotal() : Infinity);   // same caps as the import worker
    if (!(room > 0)) return none("cap_reached");
    let idx = csScopedPhoneIndex(salespersonIds);
    if (customerIds && customerIds.length) {
      const want = new Set(customerIds);
      idx = new Map([...idx].map(([p, ids]) => [p, ids.filter(id => want.has(id))] as [string, number[]]).filter(([, ids]) => ids.length));
    }
    const items: CsResolveItem[] = pendingOf(idx).slice(0, room).map(([phone, ids]) => ({ phone, label: `NV-${ids[0]}` }));
    if (!items.length) return none("done");
    const h = await sidecar.health();
    if (!h.ok) { setErr("sidecar_unavailable"); pause(60); throw new CsError("sidecar_unavailable", 503, SIDE_FAIL.sidecar_unavailable[1]); }
    if (!h.attached || h.bootId !== attachedBoot) {
      const tok = openSession(cfg);
      if (!tok) { cfgSet({ status: "stopped", last_error: "session_unreadable" }); throw new CsError("not_connected", 409, "وصل نیست؛ سوپرادمین باید وصل کند."); }
      try { await sidecar.attach({ token: tok, deviceHash: cfg.device_hash ?? "" }); attachedBoot = h.bootId ?? null; }
      catch (e) { throw sideErr(e); }
    }
    cfgSet({ last_batch_at: nowIso() });
    let res: CsResolveResult[];
    try { res = await sidecar.resolve({ items }); } catch (e) { const c = e instanceof CsSidecarError ? e.code : "unknown"; afterError(c, e instanceof CsSidecarError ? e.retryAfterS : undefined); throw sideErr(e); }
    const asked = new Map(items.map(i => [i.phone, i.label]));
    const at = nowIso(); let found = 0, notFound = 0; const ids: string[] = [];
    for (const r of res) {
      if (!asked.has(r.phone)) continue;
      const ok = r.status === "found" && !!r.baleUserId && /^\d{1,20}$/.test(r.baleUserId);
      if (ok) { found++; ids.push(r.baleUserId!); } else if (r.status === "not_found") notFound++;
      const st = ok ? "found" : r.status === "not_found" ? "not_found" : "error";
      execute(`INSERT INTO bale_contact_ids(phone,bale_user_id,status,via,label,resolved_at,created_at) VALUES(?,?,?,?,?,?,?)
        ON CONFLICT(phone) DO UPDATE SET bale_user_id=excluded.bale_user_id,status=excluded.status,via=excluded.via,resolved_at=excluded.resolved_at`,
        [r.phone, ok ? r.baleUserId : null, st, r.via ?? null, asked.get(r.phone)!, at, at]);
    }
    cfgSet({ last_error: null });
    bbLog({ userId, action: "contact.sync.team_lookup", outcome: "ok", detail: { asked: items.length, found, notFound, picked: customerIds?.length ?? 0 } });
    if (ids.length) csBackfill(ids);
    return { outcome: "imported", asked: items.length, found, notFound };
  } finally { ticking = false; }
}

/** Throws 403 out_of_team when any requested customer is missing or not owned by a member of the viewer's team(s). */
export function csAssertCustomersInScope(salespersonIds: number[], customerIds: number[]): void {
  for (const id of customerIds) {
    const row = queryRow<{ salesperson_id: number | null }>("SELECT salesperson_id FROM customers WHERE id=? AND merged_into_customer_id IS NULL", [id]);
    if (!row || row.salesperson_id == null || !salespersonIds.includes(Number(row.salesperson_id))) {
      throw new CsError("out_of_team", 403, "این مشتری در تیم شما نیست.");
    }
  }
}

/** Read-only status for the sales manager: connected yes/no (no account tail, no login flow), team-scoped counts only. */
export function csTeamStatus(teamIds: number[], salespersonIds: number[]) {
  ensureCsSchema();
  const cfg = cfgRow(); const s = csSettings();
  const idx = csScopedPhoneIndex(salespersonIds);
  const phones = [...idx.keys()];
  const stat = new Map<string, string>();
  for (let i = 0; i < phones.length; i += 500) {
    const chunk = phones.slice(i, i + 500);
    for (const r of queryRows<{ phone: string; status: string }>(`SELECT phone, status FROM bale_contact_ids WHERE phone IN (${chunk.map(() => "?").join(",")})`, chunk)) stat.set(r.phone, r.status);
  }
  let found = 0, notFound = 0;
  for (const p of phones) { const x = stat.get(p); if (x === "found") found++; else if (x === "not_found") notFound++; }
  const customers = new Set<number>(); for (const ids of idx.values()) for (const id of ids) customers.add(id);
  const teams = teamIds.length && tableThere("sales_teams")
    ? queryRows<{ id: number; name: string }>(`SELECT id, name FROM sales_teams WHERE id IN (${teamIds.map(() => "?").join(",")}) ORDER BY id`, teamIds).map(t => ({ id: Number(t.id), name: t.name }))
    : [];
  return {
    viewer: "team" as const, canManageAccount: false, canFullImport: false,
    flagOn: csFlagOn(), sidecarConfigured: sidecar.configured(),
    account: { connected: cfg?.status === "connected", status: cfg?.status === "connected" ? "connected" : "off", last4: null, connectedAt: null, lastError: null },
    login: null,
    settings: { batchSize: s.batchSize, intervalS: s.intervalS, dailyCap: s.dailyCap },
    teams, teamCustomers: customers.size,
    contacts: { universe: phones.length, imported: found + notFound, found, notFound, remaining: pendingOf(idx).length, importedToday: importedToday() },
    lastBatchAt: cfg?.last_batch_at ?? null, pausedUntil: cfg?.paused_until && Date.parse(cfg.paused_until) > clock() ? cfg.paused_until : null,
  };
}
