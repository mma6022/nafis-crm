import { emzameLoginCredentials, EmzameAuthError } from "./emzame-login-settings";
import { emzameSessionToken, refreshEmzameSession, invalidateEmzameSessionAccess, emzameOtpBackoff, markEmzameOtpRequired, looksLikeOtpRequired } from "./emzame-otp";
let cachedToken: { value: string; expires: number } | undefined;
let lastTokenFromSession = false;

function providerBase(): string {
  return (process.env.EMZAME_BASE_URL || "https://core.emzame.com/api/v1/backoffice").replace(/\/+$/, "");
}

async function timedFetch(url: string, init: RequestInit, timeoutMs = 20_000): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timer);
  }
}

export async function emzameAuth(base = providerBase(), force = false): Promise<string> {
  // t1228: a session opened with the SMS code (one code → many requests while the token is valid) comes first.
  if (!force) { const s = emzameSessionToken(); if (s) { lastTokenFromSession = true; return s; } }
  const refreshed = await refreshEmzameSession();
  if (refreshed) { lastTokenFromSession = true; return refreshed; }
  lastTokenFromSession = false;
  if (!force && cachedToken && cachedToken.expires > Date.now() + 30_000) return cachedToken.value;
  // t1228: Emzami recently answered "OTP required": do not repeat password-only logins (background poll) for a while.
  const backoff = emzameOtpBackoff();
  if (backoff) throw new EmzameAuthError("provider_auth_failed", { ...backoff, otpRequired: true });
  // t1217: admin settings first, env fallback for each of the three login values.
  const { nationalCode, password, mobile } = emzameLoginCredentials();
  if (!nationalCode || !password) throw new Error("provider_configuration");
  // t1213: Emzami login requires the account mobile. Admin setting first, then env EMZAME_MOBILE.
  if (!mobile) throw new EmzameAuthError("provider_login_mobile_missing");
  // The panel client (panel.emzame.ir) names this field phoneNumber; Emzami's error code is REQUIRED_MOBILE.
  const response = await timedFetch(`${base}/login`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ nationalCode, password, phoneNumber: mobile }),
  });
  const body = await response.json().catch(() => ({})) as any;
  const token = body.accessToken ?? body.data?.accessToken ?? body.token;
  if (!response.ok || typeof token !== "string") {
    const text = (v: unknown) => typeof v === "string" && v.trim() ? v.trim().slice(0, 300) : undefined;
    const detail = {
      providerStatus: response.status,
      providerCode: text(body?.message) ?? (body?.errorCode != null ? String(body.errorCode) : undefined),
      providerPersianMessage: text(body?.persianMessage),
      providerMessage: text(body?.persianMessage) ?? text(body?.message),
    };
    const otpFlag = [body?.otpRequired, body?.requireOtp, body?.needOtp, body?.data?.otpRequired].some((v) => v === true);
    const otpRequired = otpFlag || looksLikeOtpRequired(detail.providerCode, detail.providerPersianMessage);
    if (otpRequired) markEmzameOtpRequired(detail);
    throw new EmzameAuthError("provider_auth_failed", { ...detail, ...(otpRequired ? { otpRequired: true } : {}) });
  }
  cachedToken = { value: token, expires: Date.now() + 10 * 60_000 };
  return token;
}

/** Drop the cached login token (used after the admin changes the login mobile). */
export function resetEmzameTokenCache(): void { cachedToken = undefined; }

export async function emzameRequest(
  resource: string,
  init: RequestInit = {},
  timeoutMs = 20_000,
): Promise<Response> {
  const base = providerBase();
  for (let attempt = 0; attempt < 2; attempt++) {
    const token = await emzameAuth(base, attempt > 0);
    const response = await timedFetch(`${base}/${resource.replace(/^\/+/, "")}`, {
      ...init,
      headers: {
        accept: "application/json",
        ...init.headers,
        authorization: `Bearer ${token}`,
      },
    }, timeoutMs);
    if (response.status !== 401 || attempt > 0) return response;
    if (lastTokenFromSession) invalidateEmzameSessionAccess();
    cachedToken = undefined;
    await response.body?.cancel();
  }
  throw new Error("provider_auth_failed");
}

/** Cancel an unsigned Emzame signature request. Never call this for a signed document.
 *  Path follows the existing sendContract style on the same backoffice client. */
export async function cancelEmzameContract(providerContractId: string): Promise<void> {
  const id = String(providerContractId ?? "").trim();
  if (!id) throw new Error("provider_cancel_failed");
  const response = await emzameRequest("contracts/cancelContract", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ contractId: id }),
  });
  if (!response.ok) throw new Error("provider_cancel_failed");
}
