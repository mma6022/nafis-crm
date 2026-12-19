/**
 * WhatsApp Channel (@newsletter) publishing through a personal WhatsApp account linked on Whapi.Cloud.
 * flag.social_channels_whatsapp_whapi_v1 (default OFF; needs flag.social_channels_v1 too).
 *
 * - «اکانت شخصی واتساپ» = one Whapi.Cloud channel (API token). Token is sealed with bale-bot-crypto
 *   (AAD = sb-whapi-account:<id>), only its last 4 chars are kept in clear for the masked display, and it is
 *   never returned, logged or put in an error.
 * - WhatsApp Channels live in sb_channels with platform='whatsapp', chat_ref=<id>@newsletter and whapi_account_id.
 * - Publishing: POST {base}/messages/text | /messages/image | /messages/video with Authorization: Bearer <token>.
 *   Local uploads are sent as base64 data URIs (Whapi limit 16 MB). WhatsApp Channels cannot receive PDF/documents.
 */
import fs from "node:fs";
import { execute, executeChanges, queryRow, queryRows, runImmediateTransaction } from "./crm-db";
import { openBotToken, sealBotToken, type BotKeyEnv } from "./bale-bot-crypto";
import { sbGetMediaFile, type SbMediaItem } from "./social-channel-schedule";

export const WHAPI_DEFAULT_BASE = "https://gate.whapi.cloud";
export const WHAPI_MEDIA_MAX_BYTES = 16 * 1024 * 1024;
export const WA_NEWSLETTER_RE = /^\d{5,32}@newsletter$/;
const WA_TOKEN_RE = /^[A-Za-z0-9_\-.=]{16,512}$/;

type WaError = new (status: number, code: string, message: string) => Error & { status: number; code: string };
let ErrCls: WaError | null = null;
export const setWaErrorClass = (c: WaError) => { ErrCls = c; };
const fail = (status: number, code: string, message: string): never => { throw new (ErrCls as any)(status, code, message); };

type FetchLike = (url: string, init?: any) => Promise<{ ok: boolean; status: number; json: () => Promise<any> }>;
let deps: {
  fetch: () => FetchLike;
  env: () => BotKeyEnv;
  now: () => string;
  isSuper: (u: any) => boolean;
  flagOn: () => boolean;
  ensureSchema: () => void;
  log: (uid: number | null, action: string, outcome: string, detail?: Record<string, unknown>) => void;
} | null = null;
export const setWaDeps = (d: NonNullable<typeof deps>) => { deps = d; };
const D = () => { if (!deps) throw new Error("whapi deps missing"); return deps; };

let allowLoopback = false;
/** Offline fixtures only: lets an account point at a local mock Whapi server on 127.0.0.1. Never enabled in the app. */
export const setWhapiAllowLoopbackForTests = (v: boolean) => { allowLoopback = v; };

export function normalizeWhapiBase(raw: unknown): string {
  const s = String(raw ?? "").trim().replace(/\/+$/, "");
  if (!s) return WHAPI_DEFAULT_BASE;
  let u: URL;
  try { u = new URL(s); } catch { return fail(400, "bad_base_url", "نشانی سرور Whapi درست نیست."); }
  if (allowLoopback && u.protocol === "http:" && (u.hostname === "127.0.0.1" || u.hostname === "localhost")) return u.origin;
  if (u.protocol !== "https:" || !/(^|\.)whapi\.cloud$/.test(u.hostname) || u.username || u.password) {
    return fail(400, "bad_base_url", "نشانی سرور باید یکی از نشانی‌های https دامنهٔ whapi.cloud باشد.");
  }
  return u.origin + (u.pathname === "/" ? "" : u.pathname.replace(/\/+$/, ""));
}

type AccountRow = { id: number; label: string; base_url: string; token_ct: string | null; token_key_id: string | null; token_last4: string | null; phone: string | null; status: string; last_check_at: string | null; last_error: string | null; archived_at: string | null };

function openAccountToken(a: { id: number; token_ct: string | null } | null | undefined): string | null {
  if (!a?.token_ct) return null;
  try { return openBotToken(D().env(), a.token_ct, "sb-whapi-account:" + a.id).plaintext; } catch { return null; }
}

const accountView = (a: AccountRow) => ({
  id: a.id,
  label: a.label,
  baseUrl: a.base_url,
  hasToken: !!a.token_ct,
  tokenMasked: a.token_ct ? "••••" + (a.token_last4 ?? "") : null,
  phone: a.phone,
  status: a.status,
  lastCheckAt: a.last_check_at,
  lastError: a.last_error,
  channelCount: queryRow<{ n: number }>("SELECT COUNT(*) n FROM sb_channels WHERE platform='whatsapp' AND whapi_account_id=? AND archived_at IS NULL", [a.id])?.n ?? 0,
});

export function waAccounts() {
  D().ensureSchema();
  return queryRows<AccountRow>("SELECT * FROM sb_whapi_accounts WHERE archived_at IS NULL ORDER BY id").map(accountView);
}

function accountRow(id: number): AccountRow {
  const a = queryRow<AccountRow>("SELECT * FROM sb_whapi_accounts WHERE id=? AND archived_at IS NULL", [id]);
  if (!a) fail(404, "not_found", "اکانت واتساپ پیدا نشد.");
  return a!;
}

function superOnly(u: any) { if (!D().isSuper(u)) fail(403, "forbidden", "اتصال کانال واتساپ فقط برای مدیر سیستم است."); }

type WhapiRes = { status: number; json: any } | { network: true };
async function whapi(base: string, token: string, method: "GET" | "POST", p: string, body?: unknown, timeoutMs = 20_000): Promise<WhapiRes> {
  const ac = new AbortController(); const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await D().fetch()(base + p, {
      method,
      headers: { Authorization: "Bearer " + token, Accept: "application/json", ...(body !== undefined ? { "Content-Type": "application/json" } : {}) },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
      signal: ac.signal,
    });
    let j: any = null; try { j = await r.json(); } catch { j = null; }
    return { status: r.status, json: j };
  } catch { return { network: true }; } finally { clearTimeout(t); }
}

/** Maps a Whapi failure to a stable code. */
export function whapiErrorCode(r: WhapiRes): string {
  if ("network" in r) return "network";
  const st = r.status;
  const msg = String(r.json?.error?.message ?? r.json?.message ?? r.json?.error ?? "").toLowerCase();
  if (st === 401 || st === 403 && /token|unauthor|auth/.test(msg)) return "token_rejected";
  if (st === 402 || /trial|payment|limit|quota/.test(msg) && st !== 429) return "plan_limit";
  if (st === 404 || /not found|no such/.test(msg)) return "channel_not_found";
  if (st === 403) return "forbidden";
  if (st === 413 || /too large|payload/.test(msg)) return "media_too_large";
  if (st === 429) return "rate_limited";
  if (st === 400) return "bad_request";
  if (st >= 500) return "whapi_unavailable";
  if (st >= 200 && st < 300 && r.json?.sent === false) return "wa_send_failed";
  return "http_" + st;
}
export const WA_ERR_FA: Record<string, string> = {
  token_rejected: "Whapi این توکن را قبول نکرد. توکن را از پنل Whapi.Cloud دوباره کپی کنید.",
  plan_limit: "محدودیت پلن Whapi.Cloud؛ وضعیت اشتراک یا سقف پیام را در پنل Whapi بررسی کنید.",
  channel_not_found: "این کانال واتساپ در Whapi پیدا نشد.",
  forbidden: "این اکانت واتساپ اجازهٔ انتشار در این کانال را ندارد (باید مدیر یا مالک کانال باشد).",
  media_too_large: "حجم فایل برای کانال واتساپ زیاد است (حداکثر ۱۶ مگابایت).",
  rate_limited: "محدودیت تعداد درخواست در Whapi؛ کمی بعد دوباره امتحان کنید.",
  bad_request: "درخواست توسط Whapi پذیرفته نشد؛ شناسهٔ کانال را بررسی کنید.",
  whapi_unavailable: "سرور Whapi پاسخ درست نداد؛ کمی بعد دوباره امتحان کنید.",
  wa_send_failed: "واتساپ ارسال پیام را تأیید نکرد.",
  network: "ارتباط با سرور Whapi برقرار نشد.",
  not_connected: "اکانت شخصی واتساپ این کانال وصل نیست یا از Whapi خارج شده است.",
  wa_account_gone: "اکانت شخصی واتساپ این کانال حذف شده است.",
  wa_flag_off: "انتشار در کانال واتساپ فعال نیست.",
  unsupported_document: "کانال واتساپ فایل PDF یا سند را پشتیبانی نمی‌کند؛ فقط متن، تصویر/پوستر و ویدیو.",
  wa_empty: "برای کانال واتساپ متن یا تصویر/ویدیو لازم است.",
  media_missing: "فایل رسانه پیدا نشد؛ دوباره بارگذاری کنید.",
};
const okStatus = (r: WhapiRes) => !("network" in r) && r.status >= 200 && r.status < 300;

type Probe = { phone: string | null; authenticated: boolean | null };
async function probeAccount(base: string, token: string): Promise<Probe> {
  const h = await whapi(base, token, "GET", "/health?wakeup=false&channel_type=web", undefined, 15_000);
  if ("network" in h) fail(502, "network", WA_ERR_FA.network);
  const hh = h as { status: number; json: any };
  if (hh.status === 401 || hh.status === 403) fail(400, "token_rejected", WA_ERR_FA.token_rejected);
  let user: any = null; let authenticated: boolean | null = null;
  if (okStatus(h)) {
    user = hh.json?.user ?? null;
    const st = hh.json?.status?.text ?? hh.json?.status;
    if (typeof hh.json?.user?.isAuthenticated === "boolean") authenticated = hh.json.user.isAuthenticated;
    else if (typeof st === "string") authenticated = /^(AUTH|CONNECTED|READY)/i.test(st) ? true : /QR|INIT|LAUNCH|NOT/i.test(st) ? false : null;
  }
  if (!user?.id) {
    const p = await whapi(base, token, "GET", "/users/profile", undefined, 15_000);
    if (!("network" in p) && (p.status === 401 || p.status === 403)) fail(400, "token_rejected", WA_ERR_FA.token_rejected);
    if (okStatus(p)) { user = (p as any).json; authenticated = authenticated ?? true; }
    else if (!okStatus(h)) { const c = whapiErrorCode(p); fail(c === "network" ? 502 : 400, c, WA_ERR_FA[c] ?? "بررسی اتصال Whapi انجام نشد."); }
  }
  const idRaw = user?.id != null ? String(user.id).replace(/@.*$/, "") : "";
  return { phone: /^\d{6,16}$/.test(idRaw) ? idRaw : null, authenticated };
}

export type WaNewsletter = { id: string; name: string; role: string | null; canPost: boolean; subscribers: number | null; picture: string | null; alreadyAdded: boolean };
function parseNewsletters(json: any): WaNewsletter[] {
  const arr: any[] = Array.isArray(json?.newsletters) ? json.newsletters : Array.isArray(json) ? json : Array.isArray(json?.data) ? json.data : [];
  const out: WaNewsletter[] = [];
  for (const n of arr) {
    const id = String(n?.id ?? "").trim();
    if (!WA_NEWSLETTER_RE.test(id)) continue;
    const role = n?.role != null ? String(n.role).toLowerCase() : null;
    const subs = Number(n?.subscribers_count);
    out.push({
      id,
      name: String(n?.name ?? "").trim() || id,
      role,
      canPost: role == null || role === "owner" || role === "admin",
      subscribers: Number.isFinite(subs) ? subs : null,
      picture: typeof n?.chat_pic === "string" ? n.chat_pic : typeof n?.preview === "string" ? n.preview : null,
      alreadyAdded: !!queryRow("SELECT 1 FROM sb_channels WHERE platform='whatsapp' AND chat_ref=? AND archived_at IS NULL", [id]),
    });
  }
  return out.sort((a, b) => Number(b.canPost) - Number(a.canPost));
}
async function fetchNewsletters(a: AccountRow, token: string): Promise<WaNewsletter[]> {
  const r = await whapi(a.base_url, token, "GET", "/newsletters?count=100");
  if (!okStatus(r)) { const c = whapiErrorCode(r); fail(c === "network" || c === "whapi_unavailable" ? 502 : 400, c, WA_ERR_FA[c] ?? "دریافت فهرست کانال‌های واتساپ انجام نشد."); }
  return parseNewsletters((r as any).json);
}

/** Step 1: verify token with Whapi, seal & store it, and return discovered channels for step 2. */
export async function waSaveAccount(u: any, body: any) {
  D().ensureSchema(); superOnly(u);
  const token = String(body?.token ?? "").trim();
  if (!WA_TOKEN_RE.test(token)) fail(400, "bad_token", "شکل توکن Whapi درست نیست.");
  const label = String(body?.label ?? "").trim().slice(0, 60) || "اکانت شخصی واتساپ";
  const base = normalizeWhapiBase(body?.baseUrl);
  const probe = await probeAccount(base, token);
  if (probe.authenticated === false) fail(409, "not_connected", "این کانال Whapi هنوز به واتساپ وصل نشده است؛ در پنل Whapi.Cloud کد QR را با گوشی اسکن کنید و دوباره امتحان کنید.");
  const at = D().now();
  const existingId = Number(body?.accountId) || 0;
  let id: number;
  if (existingId) {
    accountRow(existingId); id = existingId;
    const sealed = sealBotToken(D().env(), token, "sb-whapi-account:" + id);
    executeChanges("UPDATE sb_whapi_accounts SET label=?, base_url=?, token_ct=?, token_key_id=?, token_last4=?, phone=COALESCE(?,phone), status='on', last_check_at=?, last_error=NULL, updated_by=?, updated_at=? WHERE id=?",
      [label, base, sealed.value, sealed.keyId, token.slice(-4), probe.phone, at, u.id, at, id]);
  } else {
    id = runImmediateTransaction(() => {
      const nid = execute("INSERT INTO sb_whapi_accounts(label,base_url,phone,status,last_check_at,created_by,created_at,updated_at) VALUES(?,?,?,'on',?,?,?,?)", [label, base, probe.phone, at, u.id, at, at]);
      const sealed = sealBotToken(D().env(), token, "sb-whapi-account:" + nid);
      executeChanges("UPDATE sb_whapi_accounts SET token_ct=?, token_key_id=?, token_last4=? WHERE id=?", [sealed.value, sealed.keyId, token.slice(-4), nid]);
      return nid;
    });
  }
  D().log(u.id, "whapi.account.save", "ok", { account: id, updated: !!existingId });
  const a = accountRow(id);
  let channels: WaNewsletter[] = []; let discoverError: string | null = null;
  try { channels = await fetchNewsletters(a, token); } catch (e: any) { discoverError = String(e?.message ?? "دریافت فهرست کانال‌ها انجام نشد."); }
  return { account: accountView(a), channels, discoverError };
}

export async function waTestAccount(u: any, id: number) {
  D().ensureSchema(); superOnly(u);
  const a = accountRow(id); const token = openAccountToken(a);
  let status = "err"; let err: string | null = "token_unreadable";
  if (token) {
    try { const p = await probeAccount(a.base_url, token); status = p.authenticated === false ? "err" : "on"; err = p.authenticated === false ? "not_connected" : null; if (p.phone) executeChanges("UPDATE sb_whapi_accounts SET phone=? WHERE id=?", [p.phone, id]); }
    catch (e: any) { err = String(e?.code ?? "error").slice(0, 60); }
  }
  executeChanges("UPDATE sb_whapi_accounts SET status=?, last_error=?, last_check_at=? WHERE id=?", [status === "on" ? "on" : "err", err, D().now(), id]);
  return { ok: status === "on", error: err, message: err ? WA_ERR_FA[err] ?? null : null, accounts: waAccounts() };
}

export async function waDiscover(u: any, id: number) {
  D().ensureSchema(); superOnly(u);
  const a = accountRow(id); const token = openAccountToken(a);
  if (!token) fail(409, "token_unreadable", "توکن این اکانت خوانده نشد؛ توکن را دوباره وارد کنید.");
  return { account: accountView(a), channels: await fetchNewsletters(a, token!) };
}

/** Archive an account; its WhatsApp channels stop being ready (shown «اکانت وصل نیست»). */
export function waRemoveAccount(u: any, id: number) {
  D().ensureSchema(); superOnly(u);
  accountRow(id);
  executeChanges("UPDATE sb_whapi_accounts SET archived_at=?, token_ct=NULL, token_key_id=NULL, status='off', updated_by=? WHERE id=?", [D().now(), u.id, id]);
  D().log(u.id, "whapi.account.remove", "ok", { account: id });
  return waAccounts();
}

/** Step 3: add the chosen WhatsApp Channel linked to the saved account. */
export async function waAddChannel(u: any, body: any) {
  D().ensureSchema(); superOnly(u);
  const accountId = Number(body?.accountId) || 0;
  const a = accountRow(accountId);
  let ref = String(body?.channelId ?? body?.chatRef ?? "").trim();
  if (/^\d{5,32}$/.test(ref)) ref += "@newsletter";
  if (!WA_NEWSLETTER_RE.test(ref)) fail(400, "bad_ref", "شناسهٔ کانال واتساپ باید به شکل ‎120363…@newsletter‎ باشد.");
  if (queryRow("SELECT 1 FROM sb_channels WHERE platform='whatsapp' AND chat_ref=? AND archived_at IS NULL", [ref])) fail(409, "exists", "این کانال واتساپ قبلاً اضافه شده است.");
  let title = String(body?.title ?? "").trim();
  const token = openAccountToken(a);
  if (!token) fail(409, "token_unreadable", "توکن این اکانت خوانده نشد؛ توکن را دوباره وارد کنید.");
  let status = "unchecked"; let subscribers: number | null = null;
  try {
    const list = await fetchNewsletters(a, token!);
    const hit = list.find(n => n.id === ref);
    if (hit) {
      if (!hit.canPost) fail(400, "forbidden", WA_ERR_FA.forbidden);
      if (!title) title = hit.name;
      subscribers = hit.subscribers; status = "ok";
    }
  } catch (e: any) { if (e?.code === "forbidden") throw e; /* discovery failure: allow manual add, status stays unchecked */ }
  if (!title) title = "کانال واتساپ";
  if ([...title].length > 60) title = [...title].slice(0, 60).join("");
  const meta = JSON.stringify({ subscribers });
  execute("INSERT INTO sb_channels(platform,title,chat_ref,status,whapi_account_id,meta_json,created_by,created_at) VALUES('whatsapp',?,?,?,?,?,?,?)", [title, ref, status, a.id, meta, u.id, D().now()]);
  D().log(u.id, "channel.add", "ok", { platform: "whatsapp", account: a.id });
}

export function waChannelReady(c: { whapi_account_id?: number | null }): boolean {
  if (!D().flagOn() || !c.whapi_account_id) return false;
  const a = queryRow<AccountRow>("SELECT * FROM sb_whapi_accounts WHERE id=? AND archived_at IS NULL", [c.whapi_account_id]);
  return !!a && !!a.token_ct && a.status !== "off";
}
export function waChannelSubscribers(metaJson: string | null | undefined): number | null {
  try { const v = JSON.parse(String(metaJson ?? "{}"))?.subscribers; return Number.isFinite(Number(v)) && v != null ? Number(v) : null; } catch { return null; }
}

/** Read-only check: is the channel visible to the linked account and can it post. */
export async function waCheckChannel(c: { id: number; chat_ref: string; whapi_account_id?: number | null }): Promise<{ status: string; err: string | null }> {
  if (!c.whapi_account_id) return { status: "no_bot", err: null };
  const a = queryRow<AccountRow>("SELECT * FROM sb_whapi_accounts WHERE id=? AND archived_at IS NULL", [c.whapi_account_id]);
  const token = openAccountToken(a);
  if (!a || !token) return { status: "no_bot", err: null };
  let list: WaNewsletter[];
  try { list = await fetchNewsletters(a, token); } catch (e: any) { return { status: "err", err: String(e?.code ?? "error").slice(0, 60) }; }
  const hit = list.find(n => n.id === c.chat_ref);
  if (!hit) {
    // Not listed (e.g. manual id): ask channel info directly.
    const r = await whapi(a.base_url, token, "GET", "/newsletters/" + encodeURIComponent(c.chat_ref));
    if (okStatus(r)) return { status: "ok", err: null };
    return { status: "err", err: whapiErrorCode(r) };
  }
  if (hit.subscribers != null) executeChanges("UPDATE sb_channels SET meta_json=? WHERE id=?", [JSON.stringify({ subscribers: hit.subscribers }), c.id]);
  return hit.canPost ? { status: "ok", err: null } : { status: "err", err: "forbidden" };
}

export type WaSendResult = { ok: true; remoteId: string | null } | { ok: false; code: string; retryAfter: number | null; network?: boolean };

/** Publishes one post to one WhatsApp Channel. Text only → /messages/text; image/video → media with caption. */
export async function waPublishToChannel(c: { chat_ref: string; whapi_account_id?: number | null }, body: string, media: SbMediaItem[]): Promise<WaSendResult> {
  if (!D().flagOn()) return { ok: false, code: "wa_flag_off", retryAfter: null };
  if (!c.whapi_account_id) return { ok: false, code: "wa_account_gone", retryAfter: null };
  const a = queryRow<AccountRow>("SELECT * FROM sb_whapi_accounts WHERE id=? AND archived_at IS NULL", [c.whapi_account_id]);
  if (!a) return { ok: false, code: "wa_account_gone", retryAfter: null };
  const token = openAccountToken(a);
  if (!token || a.status === "off") return { ok: false, code: "bot_off", retryAfter: null };
  const to = c.chat_ref;
  const text = String(body ?? "");
  const send = async (p: string, payload: Record<string, unknown>): Promise<WaSendResult & { network?: boolean }> => {
    const r = await whapi(a.base_url, token, "POST", p, payload, 90_000);
    if (okStatus(r) && (r as any).json?.sent !== false) {
      const j = (r as any).json ?? {};
      const mid = j?.message?.id ?? j?.id ?? j?.message_id ?? null;
      return { ok: true, remoteId: mid != null ? String(mid) : null };
    }
    const code = whapiErrorCode(r);
    return { ok: false, code, retryAfter: null, network: code === "network" };
  };
  if (!media.length) {
    if (!text.trim()) return { ok: false, code: "wa_empty", retryAfter: null };
    return send("/messages/text", { to, body: text });
  }
  let last: string | null = null;
  for (let i = 0; i < media.length; i++) {
    const m = media[i];
    const f = sbGetMediaFile(m.token);
    if (!f) return { ok: false, code: "media_missing", retryAfter: null };
    if (!/^image\//.test(f.mimeType) && !/^video\//.test(f.mimeType)) return { ok: false, code: "unsupported_document", retryAfter: null };
    const buf = fs.readFileSync(f.filePath);
    if (buf.length > WHAPI_MEDIA_MAX_BYTES) return { ok: false, code: "media_too_large", retryAfter: null };
    const mime = f.mimeType === "image/jpg" ? "image/jpeg" : f.mimeType;
    const payload: Record<string, unknown> = { to, media: "data:" + mime + ";base64," + buf.toString("base64") };
    if (i === 0 && text.trim()) payload.caption = text;
    const r = await send(f.kind === "video" ? "/messages/video" : "/messages/image", payload);
    if (!r.ok) return r;
    last = r.remoteId ?? last;
  }
  return { ok: true, remoteId: last };
}
