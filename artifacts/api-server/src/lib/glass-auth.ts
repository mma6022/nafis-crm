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
