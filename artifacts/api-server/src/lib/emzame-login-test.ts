/**
 * t1220: admin «تست اتصال» for the «اطلاعات ورود امضامی» card. Performs ONLY the Emzami login
 * (POST {base}/login) with the effective credentials (saved settings, env fallback). It never uploads,
 * creates or sends a contract or file, never touches a case, and never returns the token or a credential.
 */
import { emzameLoginCredentials } from "./emzame-login-settings";
import { markEmzameOtpRequired } from "./emzame-otp";

export const EMZAME_TEST_MIN_INTERVAL_MS = 10_000;
export const EMZAME_TEST_HOURLY_CAP = 20;
const HOUR_MS = 60 * 60_000;
const history = new Map<number, number[]>();

/** Returns retryAfter seconds when this admin must wait, otherwise records the attempt and returns 0. */
export function emzameTestRateLimit(adminId: number, now = Date.now()): number {
  const list = (history.get(adminId) ?? []).filter((t) => now - t < HOUR_MS);
  const last = list[list.length - 1];
  let wait = 0;
  if (last != null && now - last < EMZAME_TEST_MIN_INTERVAL_MS) wait = Math.ceil((EMZAME_TEST_MIN_INTERVAL_MS - (now - last)) / 1000);
  if (list.length >= EMZAME_TEST_HOURLY_CAP) wait = Math.max(wait, Math.ceil((HOUR_MS - (now - list[0])) / 1000));
  if (wait > 0) { history.set(adminId, list); return wait; }
  list.push(now); history.set(adminId, list);
  return 0;
}
export function resetEmzameTestRateLimit(): void { history.clear(); }

export type EmzameTestResult = {
  ok: boolean;
  code?: string;
  providerStatus?: number;
  providerCode?: string;
  persianMessage?: string;
  otpRequired?: boolean;
  message: string;
};

const OTP_RE = /otp|verification|verify|sms|one[\s_-]?time|کد\s*(تایید|تأیید|یکبار|یک\s*بار)|پیامک/i;

function providerBase(): string {
  return (process.env.EMZAME_BASE_URL || "https://core.emzame.com/api/v1/backoffice").replace(/\/+$/, "");
}

export async function testEmzameLogin(): Promise<EmzameTestResult> {
  const { nationalCode, password, mobile } = emzameLoginCredentials();
  if (!nationalCode || !password) return { ok: false, code: "provider_configuration", message: "کد ملی یا رمز عبور امضامی ثبت نشده است." };
  if (!mobile) return { ok: false, code: "provider_login_mobile_missing", message: "موبایل ورود امضامی ثبت نشده است." };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  let response: Response;
  try {
    response = await fetch(`${providerBase()}/login`, {
      method: "POST", signal: controller.signal,
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ nationalCode, password, phoneNumber: mobile }),
    });
  } catch (e) {
    const timeout = e instanceof Error && e.name === "AbortError";
    return { ok: false, code: timeout ? "provider_timeout" : "provider_unavailable", message: timeout ? "پاسخی از امضامی دریافت نشد (زمان انتظار تمام شد)." : "ارتباط با امضامی برقرار نشد." };
  } finally { clearTimeout(timer); }
  const body = await response.json().catch(() => ({})) as any;
  const token = body?.accessToken ?? body?.data?.accessToken ?? body?.token;
  const text = (v: unknown) => typeof v === "string" && v.trim() ? v.trim().slice(0, 300) : undefined;
  const otpFlag = [body?.otpRequired, body?.requireOtp, body?.needOtp, body?.data?.otpRequired, body?.data?.requireOtp].some((v) => v === true);
  if (response.ok && typeof token === "string" && !otpFlag) return { ok: true, providerStatus: response.status, message: "اتصال به امضامی برقرار است" };
  const providerCode = text(body?.message) ?? (body?.errorCode != null ? String(body.errorCode).slice(0, 60) : undefined);
  const persian = text(body?.persianMessage);
  const otpRequired = otpFlag || (response.ok && typeof token !== "string") || OTP_RE.test(`${providerCode ?? ""} ${persian ?? ""} ${text(body?.error) ?? ""}`);
  // t1228: queue mode turns on automatically while Emzami asks for the SMS code.
  if (otpRequired) markEmzameOtpRequired({ providerStatus: response.status, providerCode, providerPersianMessage: persian, providerMessage: persian ?? providerCode });
  return {
    ok: false, code: "provider_auth_failed", providerStatus: response.status,
    ...(providerCode ? { providerCode } : {}), ...(persian ? { persianMessage: persian } : {}),
    ...(otpRequired ? { otpRequired: true } : {}),
    message: persian ?? providerCode ?? `امضامی با وضعیت ${response.status} پاسخ داد.`,
  };
}
