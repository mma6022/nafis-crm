/**
 * Dual-mode IPPanel Edge SMS transport for Admin Bulk SMS (flag.admin_bulk_sms_v1).
 * Reuses the exact same smsFetch proxy/HMAC-relay transport and notification_settings
 * config as the rest of Nafis Vam CRM, supporting both:
 *   1. sending_type: "webservice" (free text)
 *   2. sending_type: "pattern" (template/pattern with params)
 *
 * Mobile normalization explicitly accepts ALL valid Iranian 09XXXXXXXXX prefixes
 * including 0900 and 0990.
 */
import crypto, { createHmac } from "node:crypto";
import { smsFetch } from "./sms-proxy";
import { getNotificationSettings } from "./customer-notifications";

export type NormalizedMobile = {
  /** Canonical 11-digit key: 09XXXXXXXXX */
  key: string;
  /** Display format: 09XXXXXXXXX */
  display: string;
  /** IPPanel Edge format: +989XXXXXXXXX */
  e164: string;
};

export function toAsciiDigits(value: string): string {
  return String(value ?? "")
    .replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)));
}

/**
 * Normalizes any Iranian mobile format (09XXXXXXXXX, 9XXXXXXXXX, 989XXXXXXXXX,
 * +989XXXXXXXXX, 00989XXXXXXXXX), accepting 0900, 0990, and all 09[0-9]{9} numbers.
 */
export function normalizeBulkSmsMobile(raw: string): NormalizedMobile | null {
  const cleaned = toAsciiDigits(raw).replace(/[^\d+]/g, "");
  if (!cleaned) return null;
  let local11: string | null = null;
  if (/^09\d{9}$/.test(cleaned)) {
    local11 = cleaned;
  } else if (/^9\d{9}$/.test(cleaned)) {
    local11 = `0${cleaned}`;
  } else if (/^989\d{9}$/.test(cleaned)) {
    local11 = `0${cleaned.slice(2)}`;
  } else if (/^\+989\d{9}$/.test(cleaned)) {
    local11 = `0${cleaned.slice(3)}`;
  } else if (/^00989\d{9}$/.test(cleaned)) {
    local11 = `0${cleaned.slice(4)}`;
  }
  if (!local11) return null;
  return {
    key: local11,
    display: local11,
    e164: `+98${local11.slice(1)}`,
  };
}

export function formatSenderNumber(raw: string): string {
  const s = toAsciiDigits(raw).replace(/[^\d+]/g, "").trim();
  if (!s) return "+983000505";
  if (s.startsWith("+")) return s;
  if (s.startsWith("00")) return `+${s.slice(2)}`;
  if (s.startsWith("98")) return `+${s}`;
  if (s.startsWith("0")) return `+98${s.slice(1)}`;
  return `+98${s}`;
}

export type SmsPartsInfo = {
  chars: number;
  pages: number;
  isUnicode: boolean;
  singleLimit: number;
  multiLimit: number;
};

/**
 * Computes SMS segment count:
 * - Persian / Unicode (any char > 127): 70 chars single part, 67 chars per part when multi-part.
 * - English / ASCII: 160 chars single part, 153 chars per part when multi-part.
 */
export function calculateSmsParts(text: string): SmsPartsInfo {
  const chars = [...(text ?? "")].length;
  const isUnicode = /[^\x00-\x7F]/.test(text ?? "");
  const singleLimit = isUnicode ? 70 : 160;
  const multiLimit = isUnicode ? 67 : 153;
  const pages = chars === 0 ? 0 : chars <= singleLimit ? 1 : Math.ceil(chars / multiLimit);
  return { chars, pages, isUnicode, singleLimit, multiLimit };
}

export type FreeTextSmsArgs = {
  mobile: string;
  message: string;
  senderNumber?: string;
};

export type PatternSmsArgs = {
  mobile: string;
  patternCode: string;
  params: Record<string, string>;
  senderNumber?: string;
};

export type SmsSendResult = {
  ok: boolean;
  providerMessageId?: string;
  error?: string;
  errorCode?: string;
};

export type BulkSmsSender = {
  sendFreeText: (args: FreeTextSmsArgs) => Promise<SmsSendResult>;
  sendPattern: (args: PatternSmsArgs) => Promise<SmsSendResult>;
};

let testSenderOverride: BulkSmsSender | null = null;
/** Test-only dependency injection hook; never called in production code paths. */
export function __setBulkSmsSenderForTests(sender: BulkSmsSender | null): void {
  testSenderOverride = sender;
}

function resolveRelayUrl(raw: string): URL {
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    throw new Error("sms_relay_not_configured");
  }
  const localHosts = new Set(["localhost", "127.0.0.1", "::1", "[::1]"]);
  if (
    !["http:", "https:"].includes(url.protocol) ||
    !localHosts.has(url.hostname.toLowerCase()) ||
    url.username ||
    url.password
  ) {
    throw new Error("sms_relay_not_configured");
  }
  return url;
}

async function postToIppanel(
  payload: Record<string, unknown>,
  fetcher: typeof fetch = smsFetch,
): Promise<SmsSendResult> {
  if (process.env.ADMIN_BULK_SMS_MOCK === "1") {
    return { ok: true, providerMessageId: `mock-${crypto.randomUUID().slice(0, 8)}` };
  }

  const settings = getNotificationSettings();
  if (!settings.ippanelEnabled) {
    return { ok: false, errorCode: "sms_disabled", error: "ارسال پیامک در تنظیمات سیستم غیرفعال است." };
  }

  const hasProxy = Boolean((process.env.SMS_PROXY_URL ?? "").trim());
  const relaySecret = (process.env.IR_RELAY_SHARED_SECRET ?? "").trim();
  if (!hasProxy && !relaySecret) {
    return { ok: false, errorCode: "sms_relay_not_configured", error: "رله ارسال پیامک پیکربندی نشده است." };
  }

  let relayUrl: URL;
  try {
    relayUrl = resolveRelayUrl(settings.ippanelRelayUrl);
  } catch {
    return { ok: false, errorCode: "sms_relay_not_configured", error: "نشانی رله پیامک معتبر نیست." };
  }

  const body = JSON.stringify(payload);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    Accept: "application/json",
  };
  if (relaySecret) {
    headers["X-Relay-Timestamp"] = timestamp;
    headers["X-Relay-Signature"] = createHmac("sha256", relaySecret)
      .update(`${timestamp}.${body}`)
      .digest("hex");
  }

  let response: Response;
  try {
    response = await fetcher(relayUrl, {
      method: "POST",
      headers,
      body,
      signal: AbortSignal.timeout(30_000),
    });
  } catch {
    return { ok: false, errorCode: "sms_network_error", error: "خطای ارتباط با درگاه پیامک." };
  }

  type RelayResp = {
    ok?: boolean;
    error?: string;
    data?: {
      meta?: { status?: boolean; message?: string; message_code?: string };
      data?: { message_outbox_ids?: unknown[] };
    };
  };
  let parsed: RelayResp | null = null;

  try {
    const raw: unknown = await response.json();
    if (raw && typeof raw === "object") parsed = raw as RelayResp;
  } catch {
    return { ok: false, errorCode: "sms_invalid_response", error: "پاسخ درگاه پیامک نامعتبر است." };
  }

  const meta = parsed?.data?.meta;
  const outboxId = parsed?.data?.data?.message_outbox_ids?.[0];
  if (
    meta?.status === false ||
    ["provider_rejected", "invalid_payload", "invalid_signature", "expired_signature"].includes(parsed?.error ?? "")
  ) {
    const detail = meta?.message ? ` (${meta.message})` : "";
    return {
      ok: false,
      errorCode: meta?.message_code || parsed?.error || "provider_rejected",
      error: `درگاه پیامک درخواست را رد کرد${detail}`,
    };
  }

  if (!response.ok || parsed?.ok !== true || meta?.status !== true) {
    return {
      ok: false,
      errorCode: parsed?.error || `http_${response.status}`,
      error: meta?.message || "ارسال پیامک با خطا مواجه شد.",
    };
  }

  return {
    ok: true,
    providerMessageId: outboxId != null ? String(outboxId) : undefined,
  };
}

export async function sendFreeTextSms(
  args: FreeTextSmsArgs,
  fetcher?: typeof fetch,
): Promise<SmsSendResult> {
  if (testSenderOverride) {
    return testSenderOverride.sendFreeText(args);
  }
  const norm = normalizeBulkSmsMobile(args.mobile);
  if (!norm) {
    return { ok: false, errorCode: "invalid_mobile", error: "شماره موبایل معتبر نیست." };
  }
  const message = String(args.message ?? "").trim();
  if (!message) {
    return { ok: false, errorCode: "empty_message", error: "متن پیامک نمی‌تواند خالی باشد." };
  }
  const settings = getNotificationSettings();
  const fromNumber = formatSenderNumber(args.senderNumber || settings.ippanelFromNumber);

  return postToIppanel(
    {
      sending_type: "webservice",
      from_number: fromNumber,
      message,
      params: {
        recipients: [norm.e164],
      },
    },
    fetcher,
  );
}

export async function sendPatternSms(
  args: PatternSmsArgs,
  fetcher?: typeof fetch,
): Promise<SmsSendResult> {
  if (testSenderOverride) {
    return testSenderOverride.sendPattern(args);
  }
  const norm = normalizeBulkSmsMobile(args.mobile);
  if (!norm) {
    return { ok: false, errorCode: "invalid_mobile", error: "شماره موبایل معتبر نیست." };
  }
  const patternCode = String(args.patternCode ?? "").trim();
  if (!patternCode) {
    return { ok: false, errorCode: "empty_pattern_code", error: "کد الگو الزامی است." };
  }
  const settings = getNotificationSettings();
  const fromNumber = formatSenderNumber(args.senderNumber || settings.ippanelFromNumber);

  const cleanParams: Record<string, string> = {};
  for (const [k, v] of Object.entries(args.params ?? {})) {
    const key = k.trim();
    if (!key) continue;
    cleanParams[key] = String(v ?? "").trim();
  }

  return postToIppanel(
    {
      sending_type: "pattern",
      from_number: fromNumber,
      code: patternCode,
      recipients: [norm.e164],
      params: cleanParams,
    },
    fetcher,
  );
}