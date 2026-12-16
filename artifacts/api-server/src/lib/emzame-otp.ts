/**
 * t1228 (Mohammad pt1228u): Emzami now asks for an SMS one-time code (OTP) at backoffice login.
 *
 * Emzami's own panel (panel.emzame.ir, common.js/panel.js) does it in two calls:
 *   1. POST {core}/api/v1/users/sendOtp       { nationalCode, phoneNumber }          → Emzami SMSes a 4-digit code
 *   2. POST {core}/api/v1/backoffice/login    { nationalCode, password, phoneNumber, otpThatUserSend }
 *        → { accessToken, refreshToken, userInfo, validFileLink }
 *   On a 401 the panel refreshes once: POST {core}/api/v1/users/accessToken { refreshToken } → { accessToken, refreshToken }.
 * A login without the code answers 400 OTP_SHULD_BE_ENGLISH_DIGIT («رمز یکبار مصرف را به انگلیسی وارد کنید»); it sends no SMS.
 *
 * This module keeps ONE Emzami session (access + refresh token) sealed with AES-256-GCM (SMART_FILING_KEY_FILE) in
 * emzame_session and in memory, so one code covers many sends while the token is valid. The code itself is never
 * logged or stored: only who asked for / entered a code, when, and the outcome go to emzame_otp_audit.
 *
 * flag.emzame_otp_queue_v1 (call_queue_settings, absent = OFF): ON → every contract send goes to the
 * «ارسال نهایی قراردادها» queue. Independently of the flag, a send that meets an OTP answer is queued instead of failing.
 */
import { crmDb, queryRow, queryRows } from "./crm-db";
import { encryptSecret, decryptSecret, hasKey } from "./smart-filing-crypto";
import { emzameLoginCredentials, emzameLoginValue } from "./emzame-login-settings";

export const EMZAME_OTP_QUEUE_FLAG = "flag.emzame_otp_queue_v1";
export const EMZAME_OTP_MIN_INTERVAL_MS = 60_000;
export const EMZAME_OTP_HOURLY_CAP = 10;
export const EMZAME_OTP_VERIFY_MAX_ATTEMPTS = 5;
export const EMZAME_OTP_PENDING_MS = 5 * 60_000;
/** After Emzami answered "OTP required", password-only logins (background signature poll) pause this long. */
export const EMZAME_OTP_BACKOFF_MS = 10 * 60_000;
/** Used when the access token carries no readable exp claim. */
export const EMZAME_DEFAULT_ACCESS_MS = 10 * 60_000;
const HOUR_MS = 60 * 60_000;
const now = () => Date.now();
const iso = (ms = now()) => new Date(ms).toISOString();

export const OTP_RE = /otp|verification|verify|sms|one[\s_-]?time|کد\s*(تایید|تأیید|یکبار|یک\s*بار)|پیامک|رمز\s*یک\s*بار/i;
export function looksLikeOtpRequired(...parts: Array<unknown>): boolean {
  return OTP_RE.test(parts.filter((p) => typeof p === "string").join(" "));
}

export function emzameBackofficeBase(): string {
  return (process.env.EMZAME_BASE_URL || "https://core.emzame.com/api/v1/backoffice").replace(/\/+$/, "");
}
/** {core}/api/v1 — sendOtp and accessToken live under /users, not under /backoffice. */
export function emzameUserApiBase(): string {
  const explicit = process.env.EMZAME_USER_API_BASE_URL?.trim();
  if (explicit) return explicit.replace(/\/+$/, "");
  return emzameBackofficeBase().replace(/\/backoffice$/, "");
}

let schemaReady = false;
export function ensureEmzameOtpSchema(): void {
  if (schemaReady) return;
  crmDb.exec(`CREATE TABLE IF NOT EXISTS emzame_session (
      key TEXT PRIMARY KEY, value TEXT NOT NULL, expires_at TEXT, updated_at TEXT NOT NULL, updated_by_user_id INTEGER);
    CREATE TABLE IF NOT EXISTS emzame_otp_audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, action TEXT NOT NULL, outcome TEXT NOT NULL,
      provider_code TEXT, detail TEXT, created_at TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS emzame_final_send_queue (
      id INTEGER PRIMARY KEY AUTOINCREMENT, generation_id INTEGER NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('queued','sending','sent','cancelled')),
      reason TEXT NOT NULL, requested_by_user_id INTEGER, requested_at TEXT NOT NULL,
      attempts INTEGER NOT NULL DEFAULT 0, last_error_code TEXT, last_message TEXT, last_attempt_at TEXT, last_attempt_by INTEGER,
      sent_at TEXT, sent_by INTEGER, provider_contract_id TEXT);
    CREATE UNIQUE INDEX IF NOT EXISTS idx_emzame_fsq_open ON emzame_final_send_queue(generation_id) WHERE status IN ('queued','sending');`);
  schemaReady = true;
}

// ---------- flag ----------
export function emzameOtpQueueFlagOn(): boolean {
  try { return queryRow<{ value: string }>("SELECT value FROM call_queue_settings WHERE key=?", [EMZAME_OTP_QUEUE_FLAG])?.value === "1"; }
  catch { return false; }
}

// ---------- audit (never the code) ----------
export function auditEmzameOtp(userId: number | null, action: string, outcome: string, providerCode?: string | null, detail?: string | null): void {
  try {
    ensureEmzameOtpSchema();
    crmDb.prepare("INSERT INTO emzame_otp_audit(user_id,action,outcome,provider_code,detail,created_at) VALUES(?,?,?,?,?,?)")
      .run(userId, action, outcome, providerCode ? String(providerCode).slice(0, 80) : null, detail ? String(detail).slice(0, 300) : null, iso());
  } catch { /* audit must never break the flow */ }
}

// ---------- session (sealed tokens) ----------
type Session = { accessToken: string; refreshToken: string | null; accessExp: number; refreshExp: number | null; obtainedAt: number };
let mem: Session | null | undefined; // undefined = not loaded yet
const SESSION_KEY = "session";
const SESSION_AAD = "emzame_session:session";

export function jwtExpMs(token: unknown): number | null {
  if (typeof token !== "string") return null;
  const part = token.split(".")[1];
  if (!part) return null;
  try {
    const payload = JSON.parse(Buffer.from(part.replace(/-/g, "+").replace(/_/g, "/"), "base64").toString("utf8"));
    return typeof payload?.exp === "number" && payload.exp > 0 ? payload.exp * 1000 : null;
  } catch { return null; }
}

function loadSession(): Session | null {
  if (mem !== undefined) return mem;
  mem = null;
  try {
    ensureEmzameOtpSchema();
    const row = queryRow<{ value: string }>("SELECT value FROM emzame_session WHERE key=?", [SESSION_KEY]);
    if (row?.value) mem = JSON.parse(decryptSecret(process.env, row.value, SESSION_AAD).plaintext) as Session;
  } catch { mem = null; }
  return mem;
}

function storeSession(s: Session | null, userId: number | null): void {
  mem = s;
  try {
    ensureEmzameOtpSchema();
    if (!s) { crmDb.prepare("DELETE FROM emzame_session WHERE key=?").run(SESSION_KEY); return; }
    if (!hasKey(process.env)) return; // memory only when the settings key is missing
    const sealed = encryptSecret(process.env, JSON.stringify(s), SESSION_AAD).value;
    const exp = Math.max(s.accessExp, s.refreshExp ?? 0);
    crmDb.prepare(`INSERT INTO emzame_session(key,value,expires_at,updated_at,updated_by_user_id) VALUES(?,?,?,?,?)
      ON CONFLICT(key) DO UPDATE SET value=excluded.value,expires_at=excluded.expires_at,updated_at=excluded.updated_at,updated_by_user_id=excluded.updated_by_user_id`)
      .run(SESSION_KEY, sealed, iso(exp), iso(), userId);
  } catch { /* keep the in-memory session */ }
}

function sessionFromTokens(body: any): Session | null {
  const accessToken = body?.accessToken ?? body?.data?.accessToken ?? body?.token;
  if (typeof accessToken !== "string" || !accessToken) return null;
  const refreshRaw = body?.refreshToken ?? body?.data?.refreshToken;
  const refreshToken = typeof refreshRaw === "string" && refreshRaw ? refreshRaw : null;
  const t = now();
  return {
    accessToken, refreshToken, obtainedAt: t,
    accessExp: jwtExpMs(accessToken) ?? t + EMZAME_DEFAULT_ACCESS_MS,
    refreshExp: refreshToken ? jwtExpMs(refreshToken) : null,
  };
}

/** A usable access token from the OTP session, or null. */
export function emzameSessionToken(at = now()): string | null {
  const s = loadSession();
  return s && s.accessExp > at + 30_000 ? s.accessToken : null;
}
/** The provider refused the session token (401): stop using it, keep the refresh token. */
export function invalidateEmzameSessionAccess(): void {
  const s = loadSession();
  if (s) storeSession({ ...s, accessExp: 0 }, null);
}
export function clearEmzameSession(): void { storeSession(null, null); pending.clear(); }

/** Uses the refresh token (no SMS). Returns a fresh access token or null. */
export async function refreshEmzameSession(): Promise<string | null> {
  const s = loadSession();
  if (!s?.refreshToken || (s.refreshExp != null && s.refreshExp <= now() + 5_000)) return null;
  try {
    const res = await fetchJson(`${emzameUserApiBase()}/users/accessToken`, { refreshToken: s.refreshToken });
    const next = res.ok ? sessionFromTokens(res.body) : null;
    if (!next) { storeSession({ ...s, accessExp: 0, refreshToken: null, refreshExp: null }, null); auditEmzameOtp(null, "token_refresh", "failed", providerCode(res.body)); return null; }
    if (!next.refreshToken) { next.refreshToken = s.refreshToken; next.refreshExp = s.refreshExp; }
    storeSession(next, null);
    auditEmzameOtp(null, "token_refresh", "ok");
    return next.accessToken;
  } catch { return null; }
}

export function emzameSessionStatus(at = now()) {
  const s = loadSession();
  const valid = Boolean(s && s.accessExp > at + 30_000);
  const refreshable = Boolean(s?.refreshToken && (s.refreshExp == null || s.refreshExp > at + 5_000));
  return { valid, expiresAt: valid && s ? iso(s.accessExp) : null, refreshable, refreshExpiresAt: refreshable && s?.refreshExp ? iso(s.refreshExp) : null };
}

// ---------- "OTP required" state (backoff for password-only logins) ----------
let otpRequiredAt = 0;
let otpRequiredDetail: { providerStatus?: number; providerCode?: string; providerPersianMessage?: string; providerMessage?: string } = {};
export function markEmzameOtpRequired(detail: typeof otpRequiredDetail = {}): void { otpRequiredAt = now(); otpRequiredDetail = { ...detail }; }
export function clearEmzameOtpRequired(): void { otpRequiredAt = 0; otpRequiredDetail = {}; }
export function emzameOtpBackoff(at = now()): typeof otpRequiredDetail | null {
  return otpRequiredAt && at - otpRequiredAt < EMZAME_OTP_BACKOFF_MS ? otpRequiredDetail : null;
}
/** Contracts go to the queue: flag ON, or Emzami recently asked for a code and no valid session exists. */
export function emzameQueueModeActive(): { active: boolean; reason: "flag" | "otp_required" | null } {
  if (emzameOtpQueueFlagOn()) return { active: true, reason: "flag" };
  if (emzameOtpBackoff() && !emzameSessionToken()) return { active: true, reason: "otp_required" };
  return { active: false, reason: null };
}

// ---------- OTP request / verify ----------
const requests = new Map<number, number[]>();
const pending = new Map<number, { requestedAt: number; attempts: number }>();
export function resetEmzameOtpState(): void { requests.clear(); pending.clear(); clearEmzameOtpRequired(); mem = undefined; }

/** 1 per 60s and 10 per hour per user. Returns seconds to wait, 0 = allowed (and recorded). */
export function emzameOtpRateLimit(userId: number, at = now()): number {
  const list = (requests.get(userId) ?? []).filter((t) => at - t < HOUR_MS);
  const last = list[list.length - 1];
  let wait = 0;
  if (last != null && at - last < EMZAME_OTP_MIN_INTERVAL_MS) wait = Math.ceil((EMZAME_OTP_MIN_INTERVAL_MS - (at - last)) / 1000);
  if (list.length >= EMZAME_OTP_HOURLY_CAP) wait = Math.max(wait, Math.ceil((HOUR_MS - (at - list[0])) / 1000));
  if (wait > 0) { requests.set(userId, list); return wait; }
  list.push(at); requests.set(userId, list);
  return 0;
}

async function fetchJson(url: string, payload: unknown, timeoutMs = 20_000): Promise<{ ok: boolean; status: number; body: any }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { method: "POST", signal: controller.signal, headers: { "content-type": "application/json", accept: "application/json" }, body: JSON.stringify(payload) });
    const body = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, body };
  } finally { clearTimeout(timer); }
}
const text = (v: unknown) => typeof v === "string" && v.trim() ? v.trim().slice(0, 300) : undefined;
function providerCode(body: any): string | undefined { return text(body?.message) ?? (body?.errorCode != null ? String(body.errorCode).slice(0, 60) : undefined); }

export function emzameMobileLast2(): string | null {
  const v = emzameLoginValue("mobile").value;
  return v ? v.slice(-2) : null;
}

export type OtpFailure = { ok: false; status: number; error: string; message: string; retryAfterSec?: number; providerCode?: string; persianMessage?: string };

export async function requestEmzameOtp(userId: number, purpose: "final_send" | "test"): Promise<{ ok: true; mobileLast2: string | null; validForSec: number } | OtpFailure> {
  const { nationalCode, password, mobile } = emzameLoginCredentials();
  if (!nationalCode || !password) return { ok: false, status: 503, error: "provider_configuration", message: "کد ملی یا رمز عبور امضامی ثبت نشده است." };
  if (!mobile) return { ok: false, status: 503, error: "provider_login_mobile_missing", message: "موبایل ورود امضامی ثبت نشده است." };
  const wait = emzameOtpRateLimit(userId);
  if (wait > 0) {
    auditEmzameOtp(userId, "otp_request", "rate_limited", null, purpose);
    return { ok: false, status: 429, error: "rate_limited", retryAfterSec: wait, message: `درخواست کد پیامکی محدود است؛ ${wait} ثانیه دیگر دوباره تلاش کنید.` };
  }
  let res: { ok: boolean; status: number; body: any };
  try { res = await fetchJson(`${emzameUserApiBase()}/users/sendOtp`, { nationalCode, phoneNumber: mobile }); }
  catch (e) {
    const timeout = e instanceof Error && e.name === "AbortError";
    auditEmzameOtp(userId, "otp_request", timeout ? "provider_timeout" : "provider_unavailable", null, purpose);
    return { ok: false, status: 502, error: timeout ? "provider_timeout" : "provider_unavailable", message: timeout ? "پاسخی از امضامی دریافت نشد." : "ارتباط با امضامی برقرار نشد." };
  }
  if (!res.ok) {
    const code = providerCode(res.body); const persian = text(res.body?.persianMessage);
    auditEmzameOtp(userId, "otp_request", "provider_failed", code, purpose);
    return { ok: false, status: 502, error: "provider_otp_failed", providerCode: code, persianMessage: persian, message: persian ?? code ?? `امضامی با وضعیت ${res.status} پاسخ داد.` };
  }
  pending.set(userId, { requestedAt: now(), attempts: 0 });
  auditEmzameOtp(userId, "otp_request", "sent", null, purpose);
  return { ok: true, mobileLast2: mobile.slice(-2), validForSec: Math.round(EMZAME_OTP_PENDING_MS / 1000) };
}

// t1228 r2 (Armita): Persian/Arabic digits -> Latin, then drop anything that is not a Latin digit, so otpThatUserSend is always English digits.
const latin = (v: unknown) => String(v ?? "").replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d))).replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d))).replace(/\s/g, "").replace(/[^0-9]/g, "");

export async function verifyEmzameOtp(userId: number, rawCode: unknown, purpose: "final_send" | "test"): Promise<{ ok: true; expiresAt: string } | OtpFailure> {
  const code = latin(rawCode);
  if (!/^\d{4,6}$/.test(code)) return { ok: false, status: 400, error: "otp_invalid_format", message: "کد پیامکی باید ۴ رقم باشد." };
  const p = pending.get(userId);
  if (!p || now() - p.requestedAt > EMZAME_OTP_PENDING_MS) {
    pending.delete(userId);
    return { ok: false, status: 409, error: "otp_not_requested", message: "ابتدا کد پیامکی جدید درخواست کنید." };
  }
  if (p.attempts >= EMZAME_OTP_VERIFY_MAX_ATTEMPTS) {
    pending.delete(userId);
    auditEmzameOtp(userId, "otp_verify", "too_many_attempts", null, purpose);
    return { ok: false, status: 429, error: "otp_too_many_attempts", message: "تعداد تلاش‌ها زیاد شد؛ کد جدید درخواست کنید." };
  }
  p.attempts++;
  const { nationalCode, password, mobile } = emzameLoginCredentials();
  if (!nationalCode || !password || !mobile) return { ok: false, status: 503, error: "provider_configuration", message: "اطلاعات ورود امضامی کامل نیست." };
  let res: { ok: boolean; status: number; body: any };
  try { res = await fetchJson(`${emzameBackofficeBase()}/login`, { nationalCode, password, phoneNumber: mobile, otpThatUserSend: code }); }
  catch (e) {
    const timeout = e instanceof Error && e.name === "AbortError";
    auditEmzameOtp(userId, "otp_verify", timeout ? "provider_timeout" : "provider_unavailable", null, purpose);
    return { ok: false, status: 502, error: timeout ? "provider_timeout" : "provider_unavailable", message: timeout ? "پاسخی از امضامی دریافت نشد." : "ارتباط با امضامی برقرار نشد." };
  }
  const session = res.ok ? sessionFromTokens(res.body) : null;
  if (!session) {
    const pc = providerCode(res.body); const persian = text(res.body?.persianMessage);
    auditEmzameOtp(userId, "otp_verify", "provider_failed", pc, purpose);
    return { ok: false, status: 400, error: "otp_rejected", providerCode: pc, persianMessage: persian, message: persian ?? pc ?? "کد پذیرفته نشد." };
  }
  pending.delete(userId);
  storeSession(session, userId);
  clearEmzameOtpRequired();
  auditEmzameOtp(userId, "otp_verify", "ok", null, purpose);
  return { ok: true, expiresAt: iso(session.accessExp) };
}

// ---------- final-send queue ----------
export const FINAL_SEND_LABEL = "در انتظار ارسال نهایی";
export function enqueueFinalSend(generationId: number, userId: number | null, reason: "flag" | "otp_required") {
  ensureEmzameOtpSchema();
  crmDb.prepare(`INSERT INTO emzame_final_send_queue(generation_id,status,reason,requested_by_user_id,requested_at)
    SELECT ?,'queued',?,?,? WHERE NOT EXISTS (SELECT 1 FROM emzame_final_send_queue WHERE generation_id=? AND status IN ('queued','sending'))`)
    .run(generationId, reason, userId, iso(), generationId);
  return finalSendState(generationId);
}
export function finalSendState(generationId: number): { queueId: number; status: "queued" | "sending"; label: string; requestedAt: string; lastMessage: string | null } | null {
  try {
    ensureEmzameOtpSchema();
    const r = queryRow<any>("SELECT * FROM emzame_final_send_queue WHERE generation_id=? AND status IN ('queued','sending') ORDER BY id DESC LIMIT 1", [generationId]);
    return r ? { queueId: Number(r.id), status: r.status, label: FINAL_SEND_LABEL, requestedAt: String(r.requested_at), lastMessage: r.last_message ?? null } : null;
  } catch { return null; }
}
export function finalSendStates(ids: number[]): Map<number, NonNullable<ReturnType<typeof finalSendState>>> {
  const out = new Map<number, NonNullable<ReturnType<typeof finalSendState>>>();
  if (!ids.length) return out;
  try {
    ensureEmzameOtpSchema();
    const rows = queryRows<any>(`SELECT * FROM emzame_final_send_queue WHERE status IN ('queued','sending') AND generation_id IN (${ids.map(() => "?").join(",")})`, ids);
    for (const r of rows) out.set(Number(r.generation_id), { queueId: Number(r.id), status: r.status, label: FINAL_SEND_LABEL, requestedAt: String(r.requested_at), lastMessage: r.last_message ?? null });
  } catch { /* ignore */ }
  return out;
}
export function openFinalSendCount(): number {
  try { ensureEmzameOtpSchema(); return Number(queryRow<{ n: number }>("SELECT count(*) n FROM emzame_final_send_queue WHERE status IN ('queued','sending')")?.n ?? 0); }
  catch { return 0; }
}

function maskName(name: unknown): string {
  const words = String(name ?? "").trim().split(/\s+/).filter(Boolean);
  if (!words.length) return "—";
  return [words[0], ...words.slice(1).map((w) => w.charAt(0) + ".")].join(" ");
}
function maskPhone(v: unknown): string | null {
  const s = latin(v);
  return /^0?9\d{9}$/.test(s) ? s.slice(0, 4) + "***" + s.slice(-2) : null;
}

export function listFinalSendQueue() {
  ensureEmzameOtpSchema();
  const rows = queryRows<any>(`SELECT q.*, g.loan_application_id, g.customer_id, g.loan_plan_id, g.generation_purpose, g.status generation_status,
      c.name customer_name, c.phone customer_phone, p.name plan_name, u.full_name requester_name, u.username requester_username
    FROM emzame_final_send_queue q
    JOIN contract_generations g ON g.id=q.generation_id
    LEFT JOIN customers c ON c.id=g.customer_id
    LEFT JOIN loan_plans p ON p.id=g.loan_plan_id
    LEFT JOIN users u ON u.id=q.requested_by_user_id
    WHERE q.status IN ('queued','sending') AND g.deleted_at IS NULL
    ORDER BY q.requested_at ASC, q.id ASC LIMIT 200`);
  return rows.map((r) => ({
    queueId: Number(r.id), generationId: Number(r.generation_id),
    caseId: r.loan_application_id != null ? Number(r.loan_application_id) : null,
    customer: maskName(r.customer_name), customerPhone: maskPhone(r.customer_phone),
    expert: r.requester_name || r.requester_username || "—", plan: r.plan_name ?? null,
    purpose: r.generation_purpose ?? "primary", status: r.status, requestedAt: String(r.requested_at),
    attempts: Number(r.attempts ?? 0), lastMessage: r.last_message ?? null, lastAttemptAt: r.last_attempt_at ?? null,
  }));
}

export function claimFinalSend(queueId: number, userId: number): any | null {
  ensureEmzameOtpSchema();
  const ch = crmDb.prepare("UPDATE emzame_final_send_queue SET status='sending',last_attempt_at=?,last_attempt_by=?,attempts=attempts+1 WHERE id=? AND status='queued'")
    .run(iso(), userId, queueId);
  if (Number(ch.changes) !== 1) return null;
  return queryRow<any>("SELECT * FROM emzame_final_send_queue WHERE id=?", [queueId]);
}
export function finishFinalSend(queueId: number, userId: number, outcome: { sent: true; providerContractId?: string | null } | { sent: false; code: string; message: string | null }): void {
  if (outcome.sent) {
    crmDb.prepare("UPDATE emzame_final_send_queue SET status='sent',sent_at=?,sent_by=?,provider_contract_id=?,last_error_code=NULL,last_message=NULL WHERE id=?")
      .run(iso(), userId, outcome.providerContractId ?? null, queueId);
  } else {
    crmDb.prepare("UPDATE emzame_final_send_queue SET status='queued',last_error_code=?,last_message=? WHERE id=?")
      .run(outcome.code.slice(0, 80), outcome.message ? outcome.message.slice(0, 500) : null, queueId);
  }
}
/** A generation that left the queue some other way (sent / signed / deleted / superseded) is closed. */
export function closeStaleFinalSends(): void {
  try {
    ensureEmzameOtpSchema();
    crmDb.prepare(`UPDATE emzame_final_send_queue SET status='cancelled',last_message=COALESCE(last_message,'قرارداد دیگر در صف نیست')
      WHERE status='queued' AND generation_id IN (SELECT id FROM contract_generations WHERE deleted_at IS NOT NULL OR superseded_at IS NOT NULL OR provider_contract_id IS NOT NULL)`).run();
    // a 'sending' row older than 15 minutes (process restarted mid-send) goes back to the queue
    crmDb.prepare("UPDATE emzame_final_send_queue SET status='queued' WHERE status='sending' AND last_attempt_at < ?").run(iso(now() - 15 * 60_000));
  } catch { /* ignore */ }
}
