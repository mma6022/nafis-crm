/**
 * Meta-safe «درخواست تسهیلات» web wizard session manager for WhatsApp & Instagram channels ONLY.
 *
 * Bale & Telegram keep their existing in-chat flow 100% unchanged.
 * On WhatsApp & Instagram, instead of collecting national ID, birth date, and credit-score OTP
 * directly inside Meta chat, the bot mints a short-lived (30 min) token in meta_kyc_sessions and
 * sends an official Meta CTA URL button pointing to ${publicBaseUrl}/meta-kyc/${token}.
 * Once OTP verification finishes on the web wizard, the customer record is linked to the chat,
 * the shared filing advances to step 3, and the next-step message is queued straight into
 * their WhatsApp/Instagram chat via the shared pipeline.
 */
import crypto from "node:crypto";
import { execute, executeChanges, queryRow } from "./crm-db";
import { normPhone } from "./bale-bot";
import { bcLinkOrCreateLead, ensureBaleContactSchema } from "./bale-contact";
import {
  cbActiveFiling,
  cbAssignedSalespersonId,
  cbAudit,
  cbResumeAfterMetaKyc,
  cbStartOrResumeFiling,
  ensureCustomerBaleSchema,
} from "./customer-bale";
import { cbMakeIdentityFn } from "./customer-bale-identity";
import { cbMakeCreditFns } from "./customer-bale-credit";
import {
  normalizeDigits,
  parseBirthDate,
  parseNationalId,
} from "./bale-identity-parse";
import { PLATFORM_LABEL, type FlowPlatform } from "./customer-bot-platform";

export const META_KYC_KB_PREFIX = "meta_kyc_url:";
export const META_KYC_TTL_MS = 30 * 60 * 1000;
export const META_KYC_DEFAULT_BASE_URL = "https://crm.nafisvam.com";

export type MetaKycPlatform = "whatsapp" | "instagram";

export type MetaKycSessionRow = {
  token: string;
  platform: MetaKycPlatform;
  chat_id: string;
  chat_row: number;
  bot_id: number;
  state_json: string;
  status: "pending" | "otp_sent" | "completed" | "expired";
  customer_id: number | null;
  expires_at: string;
  completed_at: string | null;
  created_at: string;
};

type MetaKycState = {
  step?: number;
  mobile?: string;
  nid?: string;
  birth?: string;
  otpSent?: boolean;
};

export type MetaKycDeps = {
  identityFn: (customerId: number) => (nationalId: string, birth: string) => Promise<"ok" | "wait" | "fail">;
  creditFns: (customerId: number) => {
    shahkarFn: (nationalId: string, mobile: string) => Promise<"match" | "mismatch" | "error">;
    creditStartFn: (p: { nationalId: string; mobile: string }) => Promise<"otp" | "fail">;
    creditValidateFn: (code: string) => Promise<"ok" | "wrong" | "fail">;
    creditResendFn: () => Promise<"sent" | "fail">;
    creditRefreshFn: () => Promise<"ready" | "pending" | "failed" | "none">;
  };
};

const realMetaKycDeps: MetaKycDeps = {
  identityFn: cbMakeIdentityFn,
  creditFns: cbMakeCreditFns,
};
let kycDeps: MetaKycDeps = realMetaKycDeps;
export const setMetaKycDepsForTests = (d: MetaKycDeps | null) => {
  kycDeps = d ?? realMetaKycDeps;
};

let kycFlowKick: (() => void) | null = null;
export const setMetaKycFlowKick = (k: (() => void) | null) => {
  kycFlowKick = k;
};

const nowIso = () => new Date().toISOString();

let schemaReady = false;
export function ensureMetaKycSchema(): void {
  if (schemaReady) return;
  execute(`
    CREATE TABLE IF NOT EXISTS meta_kyc_sessions (
      token TEXT PRIMARY KEY,
      platform TEXT NOT NULL,
      chat_id TEXT NOT NULL,
      chat_row INTEGER NOT NULL,
      bot_id INTEGER NOT NULL,
      state_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'pending',
      customer_id INTEGER,
      expires_at TEXT NOT NULL,
      completed_at TEXT,
      created_at TEXT NOT NULL
    )
  `);
  execute("CREATE INDEX IF NOT EXISTS idx_meta_kyc_chat ON meta_kyc_sessions(chat_row, status)");
  schemaReady = true;
}

export function resetMetaKycSchemaCacheForTests(): void {
  schemaReady = false;
}

export function metaKycPublicBaseUrl(): string {
  try {
    const r = queryRow<{ value: string }>(
      "SELECT value FROM call_queue_settings WHERE key='meta_kyc.public_base_url'",
    );
    if (r?.value && /^https?:\/\//i.test(r.value.trim())) {
      return r.value.trim().replace(/\/+$/, "");
    }
  } catch {
    /* table may not exist yet */
  }
  const envUrl = String(process.env.META_KYC_PUBLIC_BASE_URL || "").trim();
  if (envUrl && /^https?:\/\//i.test(envUrl)) return envUrl.replace(/\/+$/, "");
  return META_KYC_DEFAULT_BASE_URL;
}

/** Normalize Persian/Arabic spaces & ZWNJ for trigger matching. */
function foldFa(s: string): string {
  return String(s ?? "")
    .replace(/[\u200c\u200d\u200e\u200f]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** True when customer message asks to start/apply for a loan («درخواست تسهیلات» / «ثبت درخواست»). */
export function isMetaKycTrigger(text: string | null | undefined): boolean {
  const f = foldFa(text ?? "");
  return (
    f === "درخواست تسهیلات" ||
    f === "ثبت درخواست" ||
    f === "ثبت درخواست تسهیلات" ||
    f === "ادامه ثبت درخواست" ||
    f === "ادامه از همان مرحله"
  );
}

/** Build Bot-API + Meta CTA URL reply_markup for a meta_kyc_url:<token> keyboard key. */
export function metaKycReplyMarkup(keyboard: string | null | undefined): Record<string, unknown> | null {
  if (!keyboard || !keyboard.startsWith(META_KYC_KB_PREFIX)) return null;
  const token = keyboard.slice(META_KYC_KB_PREFIX.length).trim();
  if (!token || !/^[A-Za-z0-9_-]{12,80}$/.test(token)) return null;
  const url = `${metaKycPublicBaseUrl()}/meta-kyc/${token}`;
  const btnText = "تکمیل اطلاعات";
  return {
    meta_cta_url: { text: btnText, url },
    inline_keyboard: [[{ text: btnText, url }]],
  };
}

export function metaKycPromptText(platform: MetaKycPlatform): string {
  const pLabel = PLATFORM_LABEL[platform];
  return [
    "درخواست تسهیلات نفیس وام",
    `برای حفظ امنیت اطلاعات هویتی شما، ثبت موبایل، کد ملی، تاریخ تولد و کد اعتبارسنجی در صفحهٔ امن سایت انجام می‌شود و بقیهٔ مراحل همین‌جا در ${pLabel} ادامه می‌یابد.`,
  ].join("\n");
}

function parseState(raw: string | null | undefined): MetaKycState {
  try {
    const obj = raw ? JSON.parse(raw) : {};
    return obj && typeof obj === "object" ? (obj as MetaKycState) : {};
  } catch {
    return {};
  }
}

export function maskMobile(mobile: string | null | undefined): string | null {
  const m = String(mobile ?? "").trim();
  if (!/^09\d{9}$/.test(m)) return null;
  return `${m.slice(0, 4)}***${m.slice(-4)}`;
}

export function createMetaKycSession(input: {
  platform: MetaKycPlatform;
  chatId: string;
  chatRow: number;
  botId: number;
  customerId?: number | null;
  ttlMs?: number;
  at?: string;
}): MetaKycSessionRow {
  ensureMetaKycSchema();
  const at = input.at ?? nowIso();
  const expiresAt = new Date(new Date(at).getTime() + (input.ttlMs ?? META_KYC_TTL_MS)).toISOString();
  const token = crypto.randomBytes(24).toString("base64url");
  const initState: MetaKycState = { step: 1 };
  execute(
    `INSERT INTO meta_kyc_sessions(token, platform, chat_id, chat_row, bot_id, state_json, status, customer_id, expires_at, created_at)
     VALUES(?,?,?,?,?,?,'pending',?,?,?)`,
    [
      token,
      input.platform,
      String(input.chatId),
      input.chatRow,
      input.botId,
      JSON.stringify(initState),
      input.customerId ?? null,
      expiresAt,
      at,
    ],
  );
  return queryRow<MetaKycSessionRow>("SELECT * FROM meta_kyc_sessions WHERE token=?", [token])!;
}

export class MetaKycError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

function loadSession(token: string): MetaKycSessionRow {
  ensureMetaKycSchema();
  const clean = String(token ?? "").trim();
  if (!clean || !/^[A-Za-z0-9_-]{12,80}$/.test(clean)) {
    throw new MetaKycError(404, "not_found", "لینک درخواست معتبر نیست.");
  }
  const row = queryRow<MetaKycSessionRow>("SELECT * FROM meta_kyc_sessions WHERE token=?", [clean]);
  if (!row) {
    throw new MetaKycError(404, "not_found", "لینک درخواست یافت نشد.");
  }
  return row;
}

function assertActiveSession(row: MetaKycSessionRow): void {
  if (row.status === "completed") {
    throw new MetaKycError(409, "already_completed", "این درخواست قبلاً تکمیل شده است. می‌توانید به گفتگو برگردید.");
  }
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    executeChanges("UPDATE meta_kyc_sessions SET status='expired' WHERE token=? AND status IN ('pending','otp_sent')", [row.token]);
    throw new MetaKycError(410, "expired", "مهلت این لینک به پایان رسیده است. لطفاً در گفتگو دوباره «درخواست تسهیلات» را بزنید.");
  }
}

export function getMetaKycPublicState(token: string) {
  const row = loadSession(token);
  const pLabel = PLATFORM_LABEL[row.platform as FlowPlatform] ?? row.platform;
  if (row.status === "completed") {
    return {
      status: "completed" as const,
      step: 4,
      platform: row.platform,
      platformLabel: pLabel,
      otpSent: false,
      maskedMobile: null,
    };
  }
  if (new Date(row.expires_at).getTime() <= Date.now()) {
    executeChanges("UPDATE meta_kyc_sessions SET status='expired' WHERE token=? AND status IN ('pending','otp_sent')", [row.token]);
    throw new MetaKycError(410, "expired", "مهلت این لینک به پایان رسیده است. لطفاً در گفتگو دوباره «درخواست تسهیلات» را بزنید.");
  }
  const state = parseState(row.state_json);
  return {
    status: row.status,
    step: state.step ?? 1,
    platform: row.platform,
    platformLabel: pLabel,
    expiresAt: row.expires_at,
    otpSent: !!state.otpSent,
    maskedMobile: maskMobile(state.mobile),
  };
}

/** Strict Iranian mobile validator that explicitly accepts 0900 / 0990 and all 09xxxxxxxxx numbers. */
export function normalizeIranMobile(raw: unknown): string | null {
  const latin = normalizeDigits(String(raw ?? "")).replace(/[\s\-–—()\u200c\u200e\u200f]/g, "");
  const n = normPhone(latin);
  if (n && /^09\d{9}$/.test(n)) return n;
  if (/^09\d{9}$/.test(latin)) return latin;
  if (/^9\d{9}$/.test(latin)) return "0" + latin;
  if (/^(?:\+|00)?989\d{9}$/.test(latin)) return "0" + latin.slice(-10);
  return null;
}

export async function submitMetaKycIdentity(
  token: string,
  input: { mobile?: unknown; nationalId?: unknown; birthDate?: unknown },
) {
  const row = loadSession(token);
  assertActiveSession(row);

  const mobile = normalizeIranMobile(input.mobile);
  if (!mobile) {
    throw new MetaKycError(400, "invalid_mobile", "شماره موبایل معتبر نیست. شماره باید ۱۱ رقمی و با ۰۹ شروع شود.");
  }

  const nidRes = parseNationalId(String(input.nationalId ?? ""));
  if (!nidRes.ok) {
    throw new MetaKycError(
      400,
      nidRes.reason === "checksum" ? "invalid_national_id_checksum" : "invalid_national_id",
      "کد ملی واردشده معتبر نیست. لطفاً کد ملی ۱۰ رقمی صحیح را وارد کنید.",
    );
  }

  const birthRes = parseBirthDate(String(input.birthDate ?? ""));
  if (!birthRes.ok) {
    throw new MetaKycError(
      400,
      "invalid_birth_date",
      "تاریخ تولد شمسی معتبر نیست. مثال: ۱۳۷۰/۰۵/۱۴",
    );
  }

  ensureBaleContactSchema();
  ensureCustomerBaleSchema();

  const chat = queryRow<any>("SELECT * FROM bale_bot_chats WHERE id=?", [row.chat_row]);
  const bot = queryRow<any>("SELECT * FROM bale_bots WHERE id=?", [row.bot_id]);
  if (!chat || !bot) {
    throw new MetaKycError(404, "chat_not_found", "گفتگوی مرتبط یافت نشد.");
  }

  const at = nowIso();
  let customerId: number | null = row.customer_id ?? chat.customer_id ?? null;
  if (!customerId) {
    const linked = bcLinkOrCreateLead(chat, bot, mobile, "typed", null, at);
    if (!linked.ok) {
      throw new MetaKycError(422, "link_failed", "اتصال شماره موبایل به پرونده انجام نشد. لطفاً با کارشناس تماس بگیرید.");
    }
    customerId = linked.customerId;
  }

  // Persist verified national_code on customer if empty (non-destructive)
  try {
    executeChanges(
      "UPDATE customers SET national_code=COALESCE(NULLIF(TRIM(national_code),''), ?) WHERE id=?",
      [nidRes.nid, customerId],
    );
  } catch {
    /* ignore if schema differs */
  }

  // Ensure filing row exists
  const ownerId = cbAssignedSalespersonId(customerId) ?? (chat.owner_id && chat.owner_id > 0 ? chat.owner_id : null);
  const filing = cbStartOrResumeFiling(chat, customerId, ownerId, at);

  // Run identity check (SAPI in production, mock in offline tests)
  const idFn = kycDeps.identityFn(customerId);
  const idRes = await idFn(nidRes.nid, birthRes.jalali);
  if (idRes === "fail") {
    throw new MetaKycError(422, "identity_failed", "استعلام هویت با این کد ملی و تاریخ تولد تأیید نشد. لطفاً اطلاعات را بررسی کنید.");
  }

  // Run Shahkar check (national ID <-> mobile match)
  const creditFns = kycDeps.creditFns(customerId);
  const shahkar = await creditFns.shahkarFn(nidRes.nid, mobile);
  if (shahkar === "mismatch") {
    throw new MetaKycError(
      422,
      "shahkar_mismatch",
      "کد ملی با شماره موبایل واردشده تطابق ندارد. شماره موبایل باید به نام صاحب کد ملی باشد.",
    );
  }

  // Trigger credit-score OTP SMS
  const otpStart = await creditFns.creditStartFn({ nationalId: nidRes.nid, mobile });
  if (otpStart !== "otp") {
    throw new MetaKycError(502, "otp_send_failed", "ارسال کد تأیید اعتبارسنجی در این لحظه انجام نشد. لطفاً کمی بعد دوباره تلاش کنید.");
  }

  // Save state into session & filing
  const nextState: MetaKycState = {
    step: 3,
    mobile,
    nid: nidRes.nid,
    birth: birthRes.jalali,
    otpSent: true,
  };
  executeChanges(
    "UPDATE meta_kyc_sessions SET status='otp_sent', customer_id=?, state_json=? WHERE token=?",
    [customerId, JSON.stringify(nextState), row.token],
  );
  executeChanges(
    "UPDATE customer_bale_filings SET identity_status='ok', step=CASE WHEN step < 2 THEN 2 ELSE step END, credit_status='otp', updated_at=? WHERE id=?",
    [at, filing.id],
  );
  cbAudit("meta_kyc_otp_sent", chat.id, { platform: row.platform, filing: filing.id });

  return {
    ok: true,
    step: 3,
    otpSent: true,
    maskedMobile: maskMobile(mobile),
  };
}

export async function verifyMetaKycOtp(token: string, rawCode: unknown) {
  const row = loadSession(token);
  assertActiveSession(row);

  const state = parseState(row.state_json);
  if (!state.otpSent || !row.customer_id) {
    throw new MetaKycError(400, "otp_not_sent", "ابتدا مرحلهٔ اطلاعات هویتی و ارسال کد را تکمیل کنید.");
  }

  const code = normalizeDigits(String(rawCode ?? "")).replace(/\D/g, "");
  if (code.length < 4 || code.length > 8) {
    throw new MetaKycError(400, "invalid_otp_format", "کد تأیید باید عددی (۴ تا ۸ رقم) باشد.");
  }

  const chat = queryRow<any>("SELECT * FROM bale_bot_chats WHERE id=?", [row.chat_row]);
  const bot = queryRow<any>("SELECT * FROM bale_bots WHERE id=?", [row.bot_id]);
  if (!chat || !bot) {
    throw new MetaKycError(404, "chat_not_found", "گفتگوی مرتبط یافت نشد.");
  }

  const creditFns = kycDeps.creditFns(row.customer_id);
  const verdict = await creditFns.creditValidateFn(code);
  if (verdict === "wrong") {
    throw new MetaKycError(400, "wrong_otp", "کد واردشده نادرست است. لطفاً دوباره بررسی و ارسال کنید.");
  }
  if (verdict !== "ok") {
    throw new MetaKycError(422, "otp_failed", "اعتبار کد به پایان رسیده است. لطفاً دوباره مراحل را آغاز کنید.");
  }

  // Refresh credit report (t1250 pickup)
  let refreshStatus = "none";
  try {
    refreshStatus = await creditFns.creditRefreshFn();
  } catch {
    refreshStatus = "pending";
  }

  const at = nowIso();
  // Ensure chat is linked to customer
  if (!chat.customer_id) {
    executeChanges(
      "UPDATE bale_bot_chats SET customer_id=?, linked_at=COALESCE(linked_at,?), link_method=COALESCE(link_method,'meta_kyc') WHERE id=?",
      [row.customer_id, at, chat.id],
    );
    chat.customer_id = row.customer_id;
  }

  // Advance filing to step 3 (plan selection) & hand back to WhatsApp/Instagram chat
  const ownerId = cbAssignedSalespersonId(row.customer_id) ?? (chat.owner_id && chat.owner_id > 0 ? chat.owner_id : null);
  const filing = cbActiveFiling(chat.id) ?? cbStartOrResumeFiling(chat, row.customer_id, ownerId, at);
  executeChanges(
    "UPDATE customer_bale_filings SET identity_status='ok', credit_status='ok', step=3, wait_kind=NULL, flow_pause_at=NULL, offer_asked_at=NULL, updated_at=? WHERE id=?",
    [at, filing.id],
  );
  filing.identity_status = "ok";
  filing.credit_status = "ok";
  filing.step = 3;
  filing.wait_kind = null;

  const doneState: MetaKycState = { ...state, step: 4, otpSent: false };
  executeChanges(
    "UPDATE meta_kyc_sessions SET status='completed', completed_at=?, state_json=? WHERE token=?",
    [at, JSON.stringify(doneState), row.token],
  );

  // Queue continuation message into WhatsApp/Instagram chat via shared pipeline
  cbResumeAfterMetaKyc(chat, bot, row.customer_id, filing, refreshStatus === "pending", at);
  cbAudit("meta_kyc_completed", chat.id, { platform: row.platform, filing: filing.id, refreshStatus });
  kycFlowKick?.();

  return {
    ok: true,
    status: "completed" as const,
    step: 4,
    platform: row.platform,
    platformLabel: PLATFORM_LABEL[row.platform as FlowPlatform] ?? row.platform,
  };
}
