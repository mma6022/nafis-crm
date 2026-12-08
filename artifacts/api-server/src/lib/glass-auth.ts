/**
 * t1083 glass «ورود یا ثبت‌نام» (behind flag.crm_glass_ui_v1, OFF by default). One SMS-code flow for staff AND customers.
 *
 * Rules (HANDOFF §7, Mohammad 17 Azar 1405):
 * - The code engine is lib/portal-otp.ts (the customer portal's own): same generation, HMAC storage, cooldown, limits,
 *   per-code lockout and expiry, same challenge table. The plaintext code is never returned, logged or stored.
 * - New/existing is decided ONLY after a correct code. /otp/request answers identically for every number.
 * - Staff = an ACTIVE row of users («کاربران CRM») whose mobile equals the verified mobile. A staff account is NEVER created here.
 * - A verified number that is neither staff nor customer gets a short-lived single-use signup token; completing the signup
 *   creates ONLY a customers row (portal registration, the portal's own owner rule) and a customer-portal session.
 * - Staff + customer → staff session, plus a single-use panel token bound to (mobile, customer) that can open a SEPARATE
 *   customer-portal session. Nothing grants extra permissions: staff keep their role; the customer portal keeps its own gates.
 * - Tokens are random 32 bytes, stored only as HMAC (glass_auth_tokens, created lazily while the flag is ON).
 */
import { createHmac, randomBytes } from "node:crypto";
import { crmDb, execute, executeChanges, queryRow, queryRows } from "./crm-db";
import { normalizeIranianMobile } from "./customer-notifications";
import { GLASS_UI_FLAG } from "./glass-ui";

export { GLASS_UI_FLAG };
export const SIGNUP_TOKEN_TTL_MS = 10 * 60 * 1000;
export const PANEL_TOKEN_TTL_MS = 10 * 60 * 1000;

/** Same reading as glass-ui.ts (absent or ≠ '1' = OFF). */
export function glassAuthOn(): boolean {
  try {
    return queryRow<{ value: string }>("SELECT value FROM call_queue_settings WHERE key=?", [GLASS_UI_FLAG])?.value === "1";
  } catch {
    return false;
  }
}

let tableReady = false;
function ensureTokenTable(): void {
  if (tableReady) return;
  crmDb.exec(`CREATE TABLE IF NOT EXISTS glass_auth_tokens(
    token_hash TEXT PRIMARY KEY,
    kind TEXT NOT NULL CHECK(kind IN ('signup','panel')),
    mobile TEXT NOT NULL,
    customer_id INTEGER,
    expires_at TEXT NOT NULL,
    consumed_at TEXT,
    created_at TEXT NOT NULL)`);
  tableReady = true;
}

function tokenHash(token: string): string {
  const secret = process.env.SESSION_SECRET;
  if (!secret) throw new Error("Glass auth is not configured");
  return createHmac("sha256", secret).update(`glass-auth-token:${token}`).digest("hex");
}

export function issueGlassToken(kind: "signup" | "panel", mobile: string, customerId: number | null): string {
  ensureTokenTable();
  const now = Date.now();
  executeChanges("DELETE FROM glass_auth_tokens WHERE expires_at <= ?", [new Date(now).toISOString()]);
  const token = randomBytes(32).toString("base64url");
  const ttl = kind === "signup" ? SIGNUP_TOKEN_TTL_MS : PANEL_TOKEN_TTL_MS;
  execute(
    "INSERT INTO glass_auth_tokens(token_hash,kind,mobile,customer_id,expires_at,created_at) VALUES(?,?,?,?,?,?)",
    [tokenHash(token), kind, mobile, customerId, new Date(now + ttl).toISOString(), new Date(now).toISOString()],
  );
  return token;
}

/** Single use: returns the bound (mobile, customer) once, or undefined if unknown / expired / already used / wrong kind. */
export function consumeGlassToken(kind: "signup" | "panel", token: unknown): { mobile: string; customerId: number | null } | undefined {
  if (typeof token !== "string" || !/^[A-Za-z0-9_-]{43}$/.test(token)) return undefined;
  ensureTokenTable();
  const hash = tokenHash(token);
  const nowIso = new Date().toISOString();
  const row = queryRow<{ mobile: string; customer_id: number | null }>(
    "SELECT mobile, customer_id FROM glass_auth_tokens WHERE token_hash=? AND kind=? AND consumed_at IS NULL AND expires_at>?",
    [hash, kind, nowIso],
  );
  if (!row) return undefined;
  const changes = executeChanges(
    "UPDATE glass_auth_tokens SET consumed_at=? WHERE token_hash=? AND consumed_at IS NULL",
    [nowIso, hash],
  );
  if (changes !== 1) return undefined;
  return { mobile: row.mobile, customerId: row.customer_id == null ? null : Number(row.customer_id) };
}

/** Active «کاربران CRM» rows whose mobile is this verified mobile (normalized the same way as the OTP mobile). */
export function staffIdsForMobile(mobile: string): number[] {
  const rows = queryRows<{ id: number; mobile: string | null }>(
    "SELECT id, mobile FROM users WHERE active=1 AND mobile IS NOT NULL AND TRIM(mobile)<>''",
  );
  return rows.filter((r) => typeof r.mobile === "string" && normalizeIranianMobile(r.mobile) === mobile).map((r) => Number(r.id));
}

/** «نام» / «نام خانوادگی»: letters (any script), spaces, ZWNJ, apostrophe and hyphen; 2–40 characters; no digits. */
export function normalizePersonName(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const v = value.normalize("NFC").replace(/[\u064A]/g, "ی").replace(/[\u0643]/g, "ک").replace(/\s+/g, " ").trim();
  if (v.length < 2 || v.length > 40) return undefined;
  return /^[\p{L}\p{M}\u200c' -]+$/u.test(v) ? v : undefined;
}

/** Local display form of a +98 mobile (0912…). */
export const localMobile = (mobile: string) => mobile.replace(/^\+98/, "0");

/* ---- t1083 r2 (Armita review): when may this mobile / IP ask for a NEW code, and when may it VERIFY again? ----
 * Read-only over customer_portal_otp_challenges, the same rows and limits the portal engine uses (lib/portal-otp.ts), so the answer
 * depends only on earlier requests from this mobile / IP, never on whether the number is staff, customer or new. */
import type { Request } from "express";
import {
  portalHmac, MAX_DAILY_IP_ATTEMPTS, MAX_DAILY_IP_SENDS, MAX_DAILY_MOBILE_ATTEMPTS, MAX_DAILY_MOBILE_SENDS, MAX_OTP_ATTEMPTS, SEND_COOLDOWN_MS, requestIp,
} from "./portal-otp";

const DAY_MS = 24 * 60 * 60 * 1000;
const ts = (iso: string) => Date.parse(iso);
/** Seconds from `now` until `at`, rounded up; 0 when already passed. */
const secsUntil = (at: number, now: number) => Math.max(0, Math.ceil((at - now) / 1000));

/** Earliest t ≥ now at which the rows inside the rolling 24 h window (created_at > t − 24 h) weigh < max. */
function rollingFree(rows: Array<{ created_at: string; w: number }>, max: number, now: number): number {
  const sorted = rows.filter((r) => ts(r.created_at) > now - DAY_MS).sort((a, b) => ts(a.created_at) - ts(b.created_at));
  let sum = sorted.reduce((a, r) => a + Number(r.w), 0);
  let t = now;
  for (const r of sorted) {
    if (sum < max) break;
    sum -= Number(r.w);
    t = Math.max(t, ts(r.created_at) + DAY_MS);
  }
  return t;
}

export type GlassResendState = { resend_in: number; too_many: boolean };

/**
 * resend_in = seconds until this mobile / IP may get a new code (normal 60 s cooldown after a send, or a longer limit).
 * too_many  = «تلاش‌های زیاد»: the newest code for this mobile used all its tries, or a daily send / verify limit is reached.
 */
export function glassResendState(mobile: string | undefined, req: Request, now = Date.now()): GlassResendState {
  return evaluateResend(challengesSince(req), mobile, req, now);
}

type ChallengeRow = { mobile: string; ip_hash: string; attempts: number; created_at: string; expires_at: string; consumed_at: string | null; delivery_status: string };
/** Snapshot of the recent challenge rows (last 24 h / today), so «before» and «after» a request can be compared. */
export function challengesSince(req: Request, now = Date.now()): { rows: ChallengeRow[]; ipHash: string } {
  const ipHash = portalHmac(requestIp(req), "customer-portal-ip");
  const dayStart = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate());
  const rows = queryRows<ChallengeRow>(
    "SELECT mobile, ip_hash, attempts, created_at, expires_at, consumed_at, delivery_status FROM customer_portal_otp_challenges WHERE created_at>=? OR created_at>=?",
    [new Date(now - DAY_MS).toISOString(), new Date(dayStart).toISOString()],
  );
  return { rows, ipHash };
}
/** The engine refuses a send while this mobile or IP has a request in the last 60 s, or hit its daily send limit. */
export function sendBlockedBy(snapshot: { rows: ChallengeRow[]; ipHash: string }, mobile: string | undefined, now = Date.now()): boolean {
  const dayStart = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate());
  const mine = mobile ? snapshot.rows.filter((r) => r.mobile === mobile) : [];
  const ip = snapshot.rows.filter((r) => r.ip_hash === snapshot.ipHash);
  const recent = (list: ChallengeRow[]) => list.some((r) => ts(r.created_at) > now - SEND_COOLDOWN_MS);
  const today = (list: ChallengeRow[]) => list.filter((r) => ts(r.created_at) >= dayStart).length;
  return recent(mine) || recent(ip) || today(mine) >= MAX_DAILY_MOBILE_SENDS || today(ip) >= MAX_DAILY_IP_SENDS;
}
function evaluateResend(snapshot: { rows: ChallengeRow[]; ipHash: string }, mobile: string | undefined, _req: Request, now: number): GlassResendState {
  const { rows, ipHash } = snapshot;
  const dayStart = Date.UTC(new Date(now).getUTCFullYear(), new Date(now).getUTCMonth(), new Date(now).getUTCDate());
  const mine = mobile ? rows.filter((r) => r.mobile === mobile) : [];
  const ip = rows.filter((r) => r.ip_hash === ipHash);
  const lastCreated = (list: typeof rows) => list.reduce((a, r) => Math.max(a, ts(r.created_at)), 0);
  // send cooldown (60 s after the last request of this mobile or IP)
  let sendAt = Math.max(lastCreated(mine) + SEND_COOLDOWN_MS, lastCreated(ip) + SEND_COOLDOWN_MS, now);
  // daily send limits (UTC day, like the engine)
  const today = (list: typeof rows) => list.filter((r) => ts(r.created_at) >= dayStart);
  if (today(mine).length >= MAX_DAILY_MOBILE_SENDS || today(ip).length >= MAX_DAILY_IP_SENDS) sendAt = Math.max(sendAt, dayStart + DAY_MS);
  // daily verify-attempt limits (rolling 24 h of summed attempts, like the engine)
  const verifyAt = Math.max(
    rollingFree(mine.map((r) => ({ created_at: r.created_at, w: r.attempts })), MAX_DAILY_MOBILE_ATTEMPTS, now),
    rollingFree(ip.map((r) => ({ created_at: r.created_at, w: r.attempts })), MAX_DAILY_IP_ATTEMPTS, now),
  );
  // per-code lockout: the newest sent challenge of this mobile used all its tries → a new code is needed
  const newestSent = mine.filter((r) => r.delivery_status === "sent").sort((a, b) => ts(b.created_at) - ts(a.created_at))[0];
  const codeLocked = Boolean(newestSent && newestSent.consumed_at == null && ts(newestSent.expires_at) > now && Number(newestSent.attempts) >= MAX_OTP_ATTEMPTS);
  // «تلاش‌های زیاد»: per-code lockout, daily verify limit, or a send limit LONGER than the normal 60 s cooldown
  const dailySend = sendAt > Math.max(lastCreated(mine), lastCreated(ip), now) + SEND_COOLDOWN_MS;
  const tooMany = codeLocked || verifyAt > now || dailySend;
  return { resend_in: secsUntil(Math.max(sendAt, verifyAt), now), too_many: tooMany };
}

/** Read-only: does the request carry a live customer-portal session? (same token hash as lib/customer-portal-auth.ts; never clears cookies) */
export function hasCustomerPortalSession(req: Request): boolean {
  const cookies = req.cookies as Record<string, unknown> | undefined;
  const token = cookies?.customer_portal_session;
  const secret = process.env.SESSION_SECRET;
  if (typeof token !== "string" || !token || !secret) return false;
  const hash = createHmac("sha256", secret).update(`customer-portal-session:${token}`).digest("hex");
  return Boolean(queryRow("SELECT 1 AS x FROM customer_portal_sessions WHERE token_hash=? AND expires_at>?", [hash, new Date().toISOString()]));
}
