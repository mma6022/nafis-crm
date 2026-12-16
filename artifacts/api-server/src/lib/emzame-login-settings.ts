/**
 * t1213/t1217: Emzami backoffice login now also requires the account mobile (HTTP 400 REQUIRED_MOBILE,
 * «وارد کردن موبایل اجباری است»). Mohammad asked (t1217u) that all three Emzami login values —
 * national code (کد ملی), password (رمز عبور) and mobile (موبایل) — are entered by the admin himself in one
 * «اطلاعات ورود امضامی» card. They are stored in emzame_settings, sealed with AES-256-GCM using the same
 * separate key file the app already uses for the «ثبت هوشمند» panel secrets (SMART_FILING_KEY_FILE).
 * When a DB value is empty or cannot be read, the existing env value is used
 * (EMZAME_NATIONAL_CODE, EMZAME_PASSWORD, EMZAME_MOBILE), so nothing breaks before he fills them in.
 * Stored values are never returned to the browser: only a saved flag, the source, and at most the last
 * 2 digits of the national code / mobile.
 */
import { crmDb, queryRow } from "./crm-db";
import { encryptSecret, decryptSecret, hasKey } from "./smart-filing-crypto";

export type EmzameLoginField = "nationalCode" | "password" | "mobile";
const KEYS: Record<EmzameLoginField, string> = { nationalCode: "login_national_code", password: "login_password", mobile: "login_mobile" };
const ENV: Record<EmzameLoginField, string> = { nationalCode: "EMZAME_NATIONAL_CODE", password: "EMZAME_PASSWORD", mobile: "EMZAME_MOBILE" };
const aad = (field: EmzameLoginField) => `emzame_settings:${KEYS[field]}`;

let ensured = false;
export function ensureEmzameSettingsSchema(): void {
  if (ensured) return;
  crmDb.exec(`CREATE TABLE IF NOT EXISTS emzame_settings (
    key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by_user_id INTEGER)`);
  ensured = true;
}

const latinDigits = (v: unknown) => String(v ?? "")
  .replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)))
  .replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)));

/** Persian/Arabic digits to Latin, then to 09xxxxxxxxx. Returns null when not a valid Iranian mobile. */
export function normalizeEmzameLoginMobile(value: unknown): string | null {
  let s = latinDigits(value).trim().replace(/[\s\-().]/g, "");
  s = s.replace(/^\+98/, "0").replace(/^0098/, "0").replace(/^98(?=9\d{9}$)/, "0").replace(/^9(?=\d{9}$)/, "09");
  return /^09\d{9}$/.test(s) ? s : null;
}

export function normalizeEmzameNationalCode(value: unknown): string | null {
  const s = latinDigits(value).trim().replace(/[\s-]/g, "");
  return /^\d{10}$/.test(s) ? s : null;
}

function normalizeField(field: EmzameLoginField, value: unknown): string | null {
  if (field === "mobile") return normalizeEmzameLoginMobile(value);
  if (field === "nationalCode") return normalizeEmzameNationalCode(value);
  const s = String(value ?? "");
  return s.length >= 1 && s.length <= 200 ? s : null;
}

function storedField(field: EmzameLoginField): string | null {
  try {
    ensureEmzameSettingsSchema();
    const row = queryRow<{ value: string }>("SELECT value FROM emzame_settings WHERE key=?", [KEYS[field]]);
    if (!row?.value) return null;
    const plain = row.value.startsWith("v1:") ? decryptSecret(process.env, row.value, aad(field)).plaintext : row.value;
    return normalizeField(field, plain);
  } catch { return null; }
}

export function emzameLoginValue(field: EmzameLoginField): { value: string | null; source: "settings" | "env" | null } {
  const stored = storedField(field);
  if (stored) return { value: stored, source: "settings" };
  const envRaw = process.env[ENV[field]];
  // Env values are passed through as before (only the mobile is normalized to 09xxxxxxxxx); validation applies to admin input.
  const env = field === "mobile" ? normalizeEmzameLoginMobile(envRaw) : field === "nationalCode"
    ? (latinDigits(envRaw).trim() || null) : (envRaw ? envRaw : null);
  if (env) return { value: env, source: "env" };
  return { value: null, source: null };
}

export function emzameLoginMobile(): { mobile: string | null; source: "settings" | "env" | null } {
  const { value, source } = emzameLoginValue("mobile");
  return { mobile: value, source };
}

export function emzameLoginCredentials(): { nationalCode: string | null; password: string | null; mobile: string | null } {
  return {
    nationalCode: emzameLoginValue("nationalCode").value,
    password: emzameLoginValue("password").value,
    mobile: emzameLoginValue("mobile").value,
  };
}

export function emzameLoginSettingsStatus() {
  const out: Record<string, unknown> = { canSave: hasKey(process.env) };
  for (const field of ["nationalCode", "password", "mobile"] as EmzameLoginField[]) {
    const { value, source } = emzameLoginValue(field);
    out[field] = {
      saved: Boolean(value),
      source,
      ...(field === "password" ? {} : { last2: value ? value.slice(-2) : null }),
    };
  }
  return out;
}

/** body: any subset of { nationalCode, password, mobile }. Empty string clears the DB value (falls back to env). */
export function saveEmzameLoginSettings(body: Record<string, unknown>, userId: number | null): { ok: true } | { ok: false; error: string; message: string } {
  ensureEmzameSettingsSchema();
  const updates: Array<[EmzameLoginField, string | null]> = [];
  for (const field of ["nationalCode", "password", "mobile"] as EmzameLoginField[]) {
    if (!(field in body) || body[field] === undefined || body[field] === null) continue;
    const raw = body[field];
    if (typeof raw !== "string") return { ok: false, error: "invalid_" + field, message: "مقدار واردشده معتبر نیست." };
    if (raw.trim() === "") { updates.push([field, null]); continue; }
    const v = normalizeField(field, raw);
    if (!v) {
      if (field === "mobile") return { ok: false, error: "invalid_mobile", message: "شمارهٔ موبایل معتبر نیست. شماره‌ای مثل ۰۹۱۲۳۴۵۶۷۸۹ وارد کنید." };
      if (field === "nationalCode") return { ok: false, error: "invalid_national_code", message: "کد ملی باید ۱۰ رقم باشد." };
      return { ok: false, error: "invalid_password", message: "رمز عبور معتبر نیست." };
    }
    updates.push([field, v]);
  }
  if (!updates.length) return { ok: false, error: "nothing_to_save", message: "مقداری برای ذخیره وارد نشده است." };
  if (updates.some(([, v]) => v !== null) && !hasKey(process.env)) {
    return { ok: false, error: "settings_key_missing", message: "کلید رمزنگاری تنظیمات روی سرور در دسترس نیست؛ ذخیره انجام نشد." };
  }
  const ts = new Date().toISOString();
  crmDb.exec("BEGIN IMMEDIATE");
  try {
    for (const [field, v] of updates) {
      if (v === null) { crmDb.prepare("DELETE FROM emzame_settings WHERE key=?").run(KEYS[field]); continue; }
      const sealed = encryptSecret(process.env, v, aad(field)).value;
      crmDb.prepare(`INSERT INTO emzame_settings(key,value,updated_at,updated_by_user_id) VALUES(?,?,?,?)
        ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at, updated_by_user_id=excluded.updated_by_user_id`)
        .run(KEYS[field], sealed, ts, userId);
    }
    crmDb.exec("COMMIT");
  } catch (e) { crmDb.exec("ROLLBACK"); throw e; }
  return { ok: true };
}

/** Error carrying Emzami's own message so logs and the stored error show what Emzami actually said. */
export class EmzameAuthError extends Error {
  providerStatus?: number;
  providerCode?: string;
  providerPersianMessage?: string;
  providerMessage?: string;
  /** t1228: Emzami asked for the SMS one-time code. */
  otpRequired?: boolean;
  constructor(code: string, detail: { providerStatus?: number; providerCode?: string; providerPersianMessage?: string; providerMessage?: string; otpRequired?: boolean } = {}) {
    super(code);
    this.name = "EmzameAuthError";
    Object.assign(this, detail);
  }
}

export const EMZAME_LOGIN_MOBILE_MISSING_MESSAGE =
  "شمارهٔ موبایل ورود امضامی ثبت نشده است. مدیر باید آن را در کارت «اطلاعات ورود امضامی» در صفحهٔ «مدیریت قراردادها» وارد کند.";
