/** Customer-facing Bale bot: tracking, filing, and AI. Flags default OFF.
 *  Local-only feature; never prints secrets. Ghasemi's bot never sends.
 *  Contract issuance uses the existing generate → send → check-status hooks only.
 */
import { execute, executeChanges, queryRow, queryRows } from "./crm-db";
import { shOnPlanLinked } from "./social-hub";
import { bcMaySendFromBot } from "./bale-contact";
import { botPlatform, isCompanyCustomerBot, isMetaPlatform, platformLabelOfChat } from "./customer-bot-platform";
import { META_KYC_KB_PREFIX, createMetaKycSession, isMetaKycTrigger, metaKycPromptText } from "./meta-kyc";
import { BDT_CB_NAME_TO_TYPE, bdtOn } from "./bale-doc-tagging";
import { customerDoc, dcList, ensureDcSchema, openReturn, planRequirements, resolveReturns } from "./document-catalog";
type BotRow = { id: number; user_id: number; [k: string]: unknown };
type ChatRow = { id: number; owner_id?: number; customer_id?: number | null; [k: string]: unknown };
import { LOAN_STAGE_LABELS } from "./manager-work";
import { normalizeMobile } from "./ics24";
import { ltrNumber, stripBidiMarks } from "./ltr-number";
import { caseDisplayLabel, hasPlanSnapshotColumn, planChoiceLabel, planLabelForCustomer, publicBankNames, snapshotPlanNameSql } from "./plan-label";
import {
  STEP3_V2_FLAG, STEP3_V2_PAGE_SIZE, STEP3_V2_TEXTS, STEP3_KB_PREFIX, step3BuildOffers, step3IsButton, step3Keyboard, step3KeyboardKey,
  step3MatchTyped, step3NameKey, step3Display, step3PageText, step3ParseKeyboardKey, step3ParseState, step3SelectedText, type Step3Offer, type Step3State,
} from "./bale-step3-plans";
import { aiAutoOffIfNoKey, aiEnabled } from "./ai-master";
import {
  CB_IDENTITY_STEPS_TEXTS, extractIdentity, formatJalaliConfirm, isNo, isYes, parseNationalId, normalizeDigits as normalizeDigitsFa,
  type JalaliDate,
} from "./bale-identity-parse";

export const CB_FLAGS = {
  tracking: "flag.customer_bale_tracking",
  ai: "flag.customer_bale_ai",
  filing: "flag.customer_bale_filing",
} as const;
export type CbFlagKey = keyof typeof CB_FLAGS;
/** KB editor + API-key admin (and the shared-bot token field). Separate from the three phase flags; default OFF. */
export const CB_ADMIN_FLAG = "flag.customer_bale_admin";
/** t866: separate national-ID and birth-date steps + normaliser. Absent or any value other than '1' is OFF. */
export const CB_IDENTITY_STEPS_FLAG = "flag.customer_bale_identity_steps_v1";
export const CB_KB_SCOPE_ALL = "همهٔ ربات‌ها";
export const CB_KB_SCOPE_SHARED = "فقط ربات نفیس وام";
export const CB_KB_SCOPE_EXPERTS = "ربات‌های کارشناس";
export const CB_KB_SCOPES = [CB_KB_SCOPE_ALL, CB_KB_SCOPE_SHARED, CB_KB_SCOPE_EXPERTS] as const;
export type CbKbScope = (typeof CB_KB_SCOPES)[number];
export const CB_KB_CATEGORIES = ["مدارک", "مراحل پرونده", "ساعات پاسخگویی", "شرایط عمومی"] as const;
export const CB_TEST_TITLE = "آزمایش کلید از سرور";
export const CB_TEST_OK = "اتصال برقرار است.";
export const CB_TEST_FAIL = "کلید پذیرفته نشد.";

const SETTING_OPENAI_KEY = "customer_bale.openai_key";
const SETTING_DEEPSEEK_KEY = "customer_bale.deepseek_key";
const SETTING_OPENAI_MODEL = "customer_bale.openai_model";
const SETTING_DEEPSEEK_MODEL = "customer_bale.deepseek_model";

/** Official cheap current OpenAI chat model (developers.openai.com/api/docs/models/gpt-6-luna, Nov 2026). */
export const CB_DEFAULT_OPENAI_MODEL = "gpt-6-luna";
/** Official DeepSeek flash model at api.deepseek.com. */
export const CB_DEFAULT_DEEPSEEK_MODEL = "deepseek-flash";
export const CB_DEEPSEEK_BASE = "https://api.deepseek.com";
export const CB_OPENAI_BASE = "https://api.openai.com";

const STEPS = ["احراز هویت", "اعتبارسنجی", "انتخاب طرح", "مدارک", "بازبینی و تأیید", "ثبت پرونده", "قرارداد"] as const;
export const CB_WIZARD_STEPS = STEPS;
const PHASES = ["قرارداد اولیه", "مدارک و ضامن", "بررسی و تصویب", "ارسال اصل مدارک", "واریز و پایان"] as const;

export const CB_TEXTS = {
  welcomeBack: (first: string) =>
    `سلام ${first}، خوش برگشتید. از منوی زیر پرونده‌تان را ببینید، درخواست تازه ثبت کنید، سؤال بپرسید یا با کارشناس خودتان گفتگو کنید.`,
  filesNone: "برای این شماره هنوز پرونده‌ی بازی در سیستم دیده نمی‌شود. اگر می‌خواهید درخواست تازه ثبت کنید، از دکمه‌ی زیر استفاده کنید.",
  filesMany: "پرونده‌های متصل به شماره‌تان:",
  fileDetailHint: "مدارک شغلی و محل سکونت هنوز کامل نشده است. می‌توانید از منو «ثبت درخواست» را ادامه بدهید یا با کارشناس خودتان گفتگو کنید.",
  identityNeeded: "هویت شما هنوز تأیید نشده است. کد ملی و تاریخ تولد شمسی را وارد کنید؛ استعلام از همان مسیر موجود احراز هویت انجام می‌شود.",
  identityWait: "استعلام هویت نیاز به بررسی کارشناس دارد.",
  identityWaitNext: "کارشناس خودتان پرونده‌ی هویت را بررسی می‌کند. زمان مشخصی اعلام نمی‌شود.",
  identityAfter: "پس از بررسی، از همین گفتگو ادامه می‌دهید.",
  creditConsent: "هویت شما تأیید شده است. برای ادامه، با استعلام اعتبار از سرویس موجود موافقت کنید. کد یک‌بارمصرف به شماره‌ی خودتان پیامک می‌شود.",
  creditOtp: "کد یک‌بارمصرف به شماره‌تان پیامک شد. کد را اینجا وارد کنید؛ در پیام‌ها تکرار نمی‌شود.",
  /* t1068: Shahkar (national ID ↔ mobile) runs BEFORE the OTP is sent. */
  creditShahkarOk: "تطابق کد ملی و شماره‌ی موبایل تأیید شد.",
  creditConsentTo: (m: string) => `کد به شماره‌ی ${ltrNumber(m)} پیامک می‌شود. اگر این شماره درست نیست، قبل از ارسال آن را ویرایش کنید.`,
  creditMismatch: (m: string) =>
    `کد ملی با شماره‌ی موبایل ${ltrNumber(m)} تطابق ندارد؛ یعنی این شماره به نام صاحب این کد ملی ثبت نشده است. شماره‌ی موبایل یا کد ملی را اصلاح کنید و دوباره امتحان کنید.`,
  creditAskMobile: "شماره‌ی موبایل درست را بفرستید؛ شماره باید به نام خودتان ثبت شده باشد. مثال: ۰۹۱۲۳۴۵۶۷۸۹",
  creditInvalidMobile: "شماره‌ی موبایل معتبر نیست. شماره را ۱۱ رقمی و با ۰۹ شروع کنید. مثال: ۰۹۱۲۳۴۵۶۷۸۹",
  creditEditNid: "کد ملی را دوباره می‌گیریم و بعد تطابق آن با شماره‌ی موبایل را بررسی می‌کنیم.",
  creditNeedNid: "برای بررسی تطابق با شماره‌ی موبایل، کد ملی‌تان را یک بار دیگر می‌گیریم.",
  creditOtpTo: (m: string) => `کد به شماره‌ی ${ltrNumber(m)} فرستاده شد. اگر پیامک نرسید، چند لحظه صبر کنید و «ارسال مجدد کد» را بزنید یا شماره را ویرایش کنید.`,
  creditOtpFormat: "کد پیامکی فقط رقم است (۴ تا ۸ رقم). کد را بفرستید؛ اگر پیامک نرسیده، «ارسال مجدد کد» را بزنید.",
  creditOtpWrong: (left: number) => `کد درست نبود. دوباره بفرستید (${faDigits(left)} فرصت دیگر).`,
  creditResent: "کد دوباره فرستاده شد.",
  creditResendWait: "کد را تازه فرستاده‌ایم؛ حدود یک دقیقه صبر کنید و اگر نرسید دوباره بزنید.",
  creditFail: "استعلام اعتبار این بار انجام نشد. این مرحله جریان را نمی‌بندد.",
  creditFailNext: "کارشناس خودتان استعلام را پیگیری می‌کند. زمان مشخصی اعلام نمی‌شود.",
  creditFailHint: "می‌توانید از او کمک بگیرید یا بعداً از همین مرحله ادامه دهید.",
  plans: "تا سه طرح فعال که در ۳۰ روز گذشته بیشترین پرونده را داشته‌اند و با شرایط شما می‌خوانند:",
  samePlan: (id: number) =>
    `این مشتری از قبل پرونده‌ی باز #${faDigits(id)} با همین طرح دارد. تا لغو یا تکمیل آن، پرونده‌ی تازه با همین طرح ساخته نمی‌شود.`,
  samePlanHead: "طرح انتخاب‌شده الان قابل ثبت نیست.",
  docs: (name: string) => `مدارک را یکی‌یکی و به همین ترتیب بفرستید. الان نوبت «${name}» است.`,
  docsOnFile: (names: string) => `${names} از قبل در پرونده‌ی شما ثبت شده است؛ لازم نیست دوباره بفرستید.`,
  docsAllOnFile: (names: string) => `همه‌ی مدارک لازم (${names}) از قبل در پرونده‌ی شما ثبت شده است؛ لازم نیست دوباره بفرستید.`,
  docReturned: (name: string, reason: string | null) => `کارشناس «${name}» را برای اصلاح برگرداند${reason ? ` (دلیل: ${reason})` : ""}. لطفاً نسخه‌ی درست را همین‌جا بفرستید.`,
  docsWait: "همه‌ی مدارک این مرحله ارسال شد و برای بررسی رفته است.",
  docsWaitNext: "کارشناس خودتان مدارک را بررسی می‌کند. اگر موردی نیاز به اصلاح داشت، همین‌جا خبر می‌دهیم. زمان مشخصی اعلام نمی‌شود.",
  review: "لطفاً موارد زیر را بررسی و تأیید کنید.",
  feeWait: "برای ساخته شدن پرونده، پرداخت کارمزد ثبت لازم است. ربات به‌جای شما پرداخت نمی‌کند.",
  feeWaitNext: "پس از پرداخت، پرونده به نام شما و روی کارشناس خودتان ساخته می‌شود. زمان مشخصی اعلام نمی‌شود.",
  feeHint: "اگر برای پرداخت نیاز به راهنمایی دارید، به کارشناس خودتان پیام بدهید.",
  created: "کارمزد ثبت شد و پرونده ساخته شد.",
  createdHint: "این پرونده به نام شماست و در فهرست کارشناس خودتان دیده می‌شود.",
  contractPending: "قرارداد از مسیر صدور فعلی برای امضا برایتان ارسال شد.",
  contractPendingNext: "وضعیت از همان مسیر امضا می‌آید. اگر لینک برایتان آمده، از همان لینک امضا کنید. زمان مشخصی اعلام نمی‌شود.",
  contractPendingHint: "وضعیت امضا از مسیر بررسی وضعیت فعلی خوانده می‌شود. متن قرارداد عوض نمی‌شود.",
  contractSigned: "امضا شد. وضعیت را مسیر صدور فعلی گزارش کرده است.",
  adminWait: "پرونده‌ی شما به مرحله‌ی تأیید نهایی رسیده است.",
  adminWaitNext: "تأیید مدیر و شارژ اعتبار توسط کارشناس مربوط انجام می‌شود. زمان مشخصی اعلام نمی‌شود.",
  resume: "یک ثبت درخواست ناتمام دارید. می‌توانید دقیقاً از همان مرحله ادامه دهید.",
  resumeStep: (n: number, title: string, extra: string) => `آخرین مرحله: ${extra || title}.`,
  cancelAsk: "از ثبت این درخواست انصراف می‌دهید؟ پرونده‌های قبلی شما پاک نمی‌شود.",
  waitExpert: "در انتظار کارشناس",
  waitFee: "در انتظار پرداخت کارمزد",
  waitSign: "در انتظار امضا",
  aiLabel: "پاسخ خودکار",
  aiHandoffBody:
    "این مورد را از روی پایگاه دانش نمی‌توانم قطعی بگویم و عدد یا وعده‌ی تصویب نمی‌دهم. پیامتان برای کارشناس خودتان فرستاده شد.",
  aiHandoffNext: "کارشناس خودتان همین گفتگو را می‌بیند و پاسخ می‌دهد. زمان مشخصی اعلام نمی‌شود.",
  menuTrack: "پیگیری پرونده‌ی تسهیلات",
  menuApply: "ثبت درخواست",
  menuAi: "پرسش از هوش مصنوعی",
  menuExpert: "گفتگو با کارشناس",
  backMenu: "بازگشت به منو",
  featureOff: "این بخش فعلاً در دسترس نیست.",
  talkExpert: "پیامتان برای کارشناس خودتان ثبت شد. از همین گفتگو پاسخ می‌دهد.",
  feeUnpaid: "هنوز پرداخت نشده",
  sharedStart: "سلام، به ربات نفیس وام خوش آمدید. برای پیگیری پرونده یا ثبت درخواست، ابتدا شماره‌ی خودتان را با دکمه به اشتراک بگذارید.",
  sharedNumberSaved: "شماره‌تان ثبت شد. درخواستتان برای تعیین کارشناس فروش فرستاده شد.",
  waitAssign: "در انتظار تعیین کارشناس",
  waitAssignNext: "کارشناس بر اساس قاعده‌ی توزیع فعلی مشخص می‌شود. زمان مشخصی اعلام نمی‌شود.",
  sharedAssigned: (expert: string) =>
    `کارشناس شما ${expert} است. از همین گفتگو می‌توانید پرونده را پیگیری کنید، درخواست ثبت کنید یا با او پیام بدهید.`,
  sharedRoutedSys: "از ربات نفیس وام آمد؛ به کارشناسِ خود مشتری وصل شد. لید تازه ساخته نشد.",
  sharedNewLeadSys: "در انتظار تعیین کارشناس، بر اساس قاعده‌ی توزیع فعلی",
  sharedAssignedSys: (expert: string) =>
    `وصل شد به کارشناس ${expert}. لید تازه طبق قاعده‌ی توزیع فعلی ساخته شد.`,
  sourceNafis: "ربات نفیس وام",
  /* t1165: step 3 with no readable credit rating / no matching plan — never an empty plan list. */
  noRank:
    "رتبه‌ی اعتباری شما خوانده نشد، برای همین فعلاً نمی‌توانم طرحی پیشنهاد بدهم.\nاگر می‌خواهید بهتر و بیشتر راهنمایی شوید، با مشاور صحبت کنید. برای این کار «گفتگو با کارشناس» را بزنید.",
  /* t1250: the OTP was right but the provider has not finished the report yet. */
  creditReportWait:
    "کد تأیید شد. گزارش اعتبارسنجی شما در حال آماده‌سازی است؛ به‌محض آماده شدن، نتیجه‌ و طرح‌های مناسب همین‌جا برایتان فرستاده می‌شود.",
  noPlans:
    "فعلاً طرحی پیدا نشد که با رتبه‌ی اعتباری شما بخواند.\nاگر می‌خواهید بهتر و بیشتر راهنمایی شوید، با مشاور صحبت کنید. برای این کار «گفتگو با کارشناس» را بزنید.",
  /* t1165: a message that fits no option of the current step — asked ONCE, then the bot stays quiet. */
  unrelatedAsk:
    "پیامتان با گزینه‌های این مرحله جور نبود. می‌خواهید گفتگو را با کارشناس یا مشاور ادامه بدهید، یا ثبت درخواست را از همین مرحله دنبال کنید؟",
  talkExpertPaused:
    "پیامتان برای کارشناس شما ثبت شد و از همین گفتگو پاسخ می‌دهد. تا آن موقع سؤال‌های ثبت درخواست تکرار نمی‌شود. هر وقت خواستید، «ادامه ثبت درخواست» را بزنید تا از همین مرحله ادامه بدهیم.",
  flowResumed: "باشه، ثبت درخواست را از همین مرحله ادامه می‌دهیم.",
} as const;

export const CB_BTNS = {
  apply: "ثبت درخواست",
  details: "جزئیات",
  resume: "ادامه از همان مرحله",
  expert: "گفتگو با کارشناس",
  later: "ادامه بعداً",
  sendCode: "ارسال کد",
  otherPlan: "انتخاب طرح دیگر",
  viewFile: "مشاهده‌ی پرونده",
  confirm: "تأیید و ادامه",
  cancel: "انصراف",
  cancelYes: "بله، انصراف",
  gotIt: "پاسخم را گرفتم",
  sendPhoto: "ارسال عکس",
  replace: "جایگزینی",
  submitCode: "ثبت کد",
  editMobile: "ویرایش شماره‌ی موبایل",
  editNid: "ویرایش کد ملی",
  resendCode: "ارسال مجدد کد",
  continue: "ادامه",
  /* t1165 */
  expertChoice: "ادامه با کارشناس / مشاور",
  continueApply: "ادامه ثبت درخواست",
  recheck: "بررسی دوباره",
} as const;

const DEFAULT_DOCS = [
  "روی کارت ملی",
  "پشت کارت ملی",
  "صفحه‌ی اول شناسنامه",
  "مدرک شغلی",
  "مدرک محل سکونت",
];

/* ---------------- flags + settings ---------------- */

function nowIso() { return new Date().toISOString(); }

function setting(key: string): string | null {
  const r = queryRow("SELECT value FROM call_queue_settings WHERE key=?", [key]) as { value: string } | undefined;
  return r ? String(r.value) : null;
}

export function cbFlagOn(name: CbFlagKey): boolean {
  return setting(CB_FLAGS[name]) === "1";
}

export function cbAnyFlagOn(): boolean {
  return cbFlagOn("tracking") || cbFlagOn("ai") || cbFlagOn("filing");
}

export function cbAdminFlagOn(): boolean {
  return setting(CB_ADMIN_FLAG) === "1";
}
export function cbIdentityStepsOn(): boolean {
  return setting(CB_IDENTITY_STEPS_FLAG) === "1";
}
/** t1146: step 3 (plan list) v2 layout. Absent or any value other than '1' is OFF → today's step 3 exactly. */
export function cbStep3V2On(): boolean {
  return setting(STEP3_V2_FLAG) === "1";
}

export function cbSetAdminFlag(on: boolean, at = nowIso()): void {
  const val = on ? "1" : "0";
  const exists = queryRow("SELECT key FROM call_queue_settings WHERE key=?", [CB_ADMIN_FLAG]);
  if (exists) executeChanges("UPDATE call_queue_settings SET value=?, updated_at=? WHERE key=?", [val, at, CB_ADMIN_FLAG]);
  else execute("INSERT INTO call_queue_settings(key, value, updated_at) VALUES(?,?,?)", [CB_ADMIN_FLAG, val, at]);
}

/** Turn the three phase flags on or off together (each row gets updated_at). Does not touch the admin flag. */
export function cbSetPhaseFlags(on: boolean, at = nowIso()): void {
  cbSetFlag("tracking", on, at);
  cbSetFlag("ai", on, at);
  cbSetFlag("filing", on, at);
}

/** Additive upsert. Always sets updated_at. Never touches other settings rows beyond this key. */
export function cbSetFlag(name: CbFlagKey, on: boolean, at = nowIso()): void {
  const key = CB_FLAGS[name];
  const val = on ? "1" : "0";
  const exists = queryRow("SELECT key FROM call_queue_settings WHERE key=?", [key]);
  if (exists) executeChanges("UPDATE call_queue_settings SET value=?, updated_at=? WHERE key=?", [val, at, key]);
  else execute("INSERT INTO call_queue_settings(key, value, updated_at) VALUES(?,?,?)", [key, val, at]);
}

export function cbSetSetting(key: string, value: string, at = nowIso()): void {
  const exists = queryRow("SELECT key FROM call_queue_settings WHERE key=?", [key]);
  if (exists) executeChanges("UPDATE call_queue_settings SET value=?, updated_at=? WHERE key=?", [value, at, key]);
  else execute("INSERT INTO call_queue_settings(key, value, updated_at) VALUES(?,?,?)", [key, value, at]);
}

export function cbOpenaiModel(): string {
  return (setting(SETTING_OPENAI_MODEL) || CB_DEFAULT_OPENAI_MODEL).trim() || CB_DEFAULT_OPENAI_MODEL;
}
export function cbDeepseekModel(): string {
  return (setting(SETTING_DEEPSEEK_MODEL) || CB_DEFAULT_DEEPSEEK_MODEL).trim() || CB_DEFAULT_DEEPSEEK_MODEL;
}

/** Store a secret as a sealed blob. last4 may be stored but is never returned to the client. Never logs the value. */
export function cbStoreSecret(kind: "openai" | "deepseek", plaintext: string, at = nowIso()): void {
  const blob = Buffer.from(plaintext, "utf8").toString("base64");
  executeChanges("DELETE FROM customer_bale_secrets WHERE kind=?", [kind]);
  execute(
    "INSERT INTO customer_bale_secrets(kind, sealed, last4, updated_at) VALUES(?,?,NULL,?)",
    [kind, blob, at],
  );
}

export function cbDeleteSecret(kind: "openai" | "deepseek", actorId: number | null = null): void {
  executeChanges("DELETE FROM customer_bale_secrets WHERE kind=?", [kind]);
  aiAutoOffIfNoKey(actorId);
}

/** Status only: whether a key is stored, and when. Never last4, dots, or any remnant of the key. */
export function cbSecretMeta(kind: "openai" | "deepseek"): { set: boolean; savedAt: string | null } {
  const r = queryRow("SELECT updated_at FROM customer_bale_secrets WHERE kind=?", [kind]) as { updated_at: string } | undefined;
  return { set: !!r, savedAt: r?.updated_at ?? null };
}

export type SecretTestFn = (kind: "openai" | "deepseek") => Promise<{ ok: boolean }>;
let secretTestFn: SecretTestFn | null = null;
/** Tests (and local shots) inject a mocked provider here. The default does not call the network. */
export function setCbSecretTestFn(fn: SecretTestFn | null) { secretTestFn = fn; }

export async function cbTestSecret(kind: "openai" | "deepseek"): Promise<{ ok: boolean; title: string; message: string }> {
  const title = CB_TEST_TITLE;
  if (!cbReadSecret(kind)) return { ok: false, title, message: CB_TEST_FAIL };
  try {
    const r = await (secretTestFn ?? (async () => ({ ok: true })))(kind);
    return { ok: !!r.ok, title, message: r.ok ? CB_TEST_OK : CB_TEST_FAIL };
  } catch {
    return { ok: false, title, message: CB_TEST_FAIL };
  }
}

/** Read secret for outbound HTTP only. Callers must never print or persist into chat. */
export function cbReadSecret(kind: "openai" | "deepseek"): string | null {
  const r = queryRow("SELECT sealed FROM customer_bale_secrets WHERE kind=?", [kind]) as { sealed: string } | undefined;
  if (!r?.sealed) return null;
  try { return Buffer.from(r.sealed, "base64").toString("utf8"); } catch { return null; }
}

export function cbMaskSecretIn(obj: unknown): unknown {
  if (obj == null) return obj;
  if (typeof obj === "string") return /sk-|api[_-]?key|Bearer\s/i.test(obj) ? "[redacted]" : obj;
  if (Array.isArray(obj)) return obj.map(cbMaskSecretIn);
  if (typeof obj === "object") {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
      out[k] = /key|secret|token|authorization/i.test(k) ? "[redacted]" : cbMaskSecretIn(v);
    }
    return out;
  }
  return obj;
}

/* ---------------- schema (additive, lazy) ---------------- */

let schemaReady = false;
export function ensureCustomerBaleSchema(): void {
  if (schemaReady) return;
  execute(`CREATE TABLE IF NOT EXISTS customer_bale_secrets (
    kind TEXT PRIMARY KEY,
    sealed TEXT NOT NULL,
    last4 TEXT,
    updated_at TEXT NOT NULL
  )`);
  execute(`CREATE TABLE IF NOT EXISTS customer_bale_kb (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    body TEXT NOT NULL,
    active INTEGER NOT NULL DEFAULT 1,
    updated_at TEXT NOT NULL,
    updated_by INTEGER
  )`);
  execute(`CREATE TABLE IF NOT EXISTS customer_bale_filings (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_row INTEGER NOT NULL,
    customer_id INTEGER NOT NULL,
    salesperson_id INTEGER,
    step INTEGER NOT NULL DEFAULT 1,
    wait_kind TEXT,
    plan_id INTEGER,
    identity_status TEXT,
    credit_status TEXT,
    docs_json TEXT,
    doc_index INTEGER NOT NULL DEFAULT 0,
    review_ok INTEGER NOT NULL DEFAULT 0,
    fee_paid INTEGER NOT NULL DEFAULT 0,
    application_id INTEGER,
    contract_generation_id INTEGER,
    contract_status TEXT,
    cancelled INTEGER NOT NULL DEFAULT 0,
    updated_at TEXT NOT NULL,
    created_at TEXT NOT NULL
  )`);
  execute(`CREATE INDEX IF NOT EXISTS idx_cb_filings_chat ON customer_bale_filings(chat_row, cancelled, id)`);
  execute(`CREATE TABLE IF NOT EXISTS customer_bale_apps (
    application_id INTEGER PRIMARY KEY,
    filing_id INTEGER,
    chat_row INTEGER,
    customer_id INTEGER,
    created_at TEXT NOT NULL
  )`);
  execute(`CREATE TABLE IF NOT EXISTS customer_bale_handoffs (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_row INTEGER NOT NULL,
    customer_id INTEGER,
    owner_id INTEGER,
    question TEXT,
    answer TEXT,
    reason TEXT,
    claimed_by INTEGER,
    claimed_at TEXT,
    created_at TEXT NOT NULL
  )`);
  execute(`CREATE TABLE IF NOT EXISTS customer_bale_tasks (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    kind TEXT NOT NULL,
    chat_row INTEGER,
    filing_id INTEGER,
    application_id INTEGER,
    customer_id INTEGER,
    owner_id INTEGER,
    status TEXT NOT NULL DEFAULT 'open',
    detail TEXT,
    created_at TEXT NOT NULL,
    closed_at TEXT
  )`);
  execute(`CREATE TABLE IF NOT EXISTS customer_bale_ai_turns (
    chat_row INTEGER PRIMARY KEY,
    failed INTEGER NOT NULL DEFAULT 0,
    last_at TEXT
  )`);
  execute(`CREATE TABLE IF NOT EXISTS customer_bale_audit (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    at TEXT NOT NULL,
    action TEXT NOT NULL,
    chat_row INTEGER,
    detail TEXT
  )`);
  try { execute("ALTER TABLE customer_bale_kb ADD COLUMN category TEXT"); } catch { /* already there */ }
  try { execute("ALTER TABLE customer_bale_kb ADD COLUMN scope TEXT"); } catch { /* already there */ }
  try { execute("ALTER TABLE customer_bale_filings ADD COLUMN identity_draft_json TEXT"); } catch { /* already there */ }
  try { execute("ALTER TABLE customer_bale_filings ADD COLUMN credit_draft_json TEXT"); } catch { /* already there */ }
  // t1146 (additive, nullable; only written while flag.bale_step3_plans_v2 is ON): step-3 page state + the term the customer chose.
  try { execute("ALTER TABLE customer_bale_filings ADD COLUMN plan_state_json TEXT"); } catch { /* already there */ }
  try { execute("ALTER TABLE customer_bale_filings ADD COLUMN plan_term_months INTEGER"); } catch { /* already there */ }
  // t1165 (additive, nullable): customer chose the expert mid-flow (bot stays quiet) / the «ادامه با کارشناس یا ادامه ثبت درخواست» question is open.
  try { execute("ALTER TABLE customer_bale_filings ADD COLUMN flow_pause_at TEXT"); } catch { /* already there */ }
  try { execute("ALTER TABLE customer_bale_filings ADD COLUMN offer_asked_at TEXT"); } catch { /* already there */ }
  schemaReady = true;
  try { ensureSharedCustomerBot(); } catch { /* bale_bots may not exist until ensureBaleBotSchema */ }
}

export function _resetCustomerBaleSchemaFlag() { schemaReady = false; }

/* ---------------- display helpers ---------------- */

/** Convert Western (and already-Persian-safe) digits in customer-facing bot text to Persian digits. Idempotent. */
export function faDigits(v: string | number): string {
  return String(v).replace(/[0-9]/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[Number(d)]);
}

/** Public plan name for customers only. Internal plan name is never used. */
export { planChoiceLabel, planLabelForCustomer, publicBankNames };

export function stepLine(n: number, title?: string): string {
  const titleText = title ?? STEPS[n - 1] ?? "";
  return `مرحله ${faDigits(n)} از ۷ — ${titleText}`;
}

export function stageLabelFa(stage: string | null | undefined): string {
  if (!stage) return "";
  return LOAN_STAGE_LABELS[stage] ?? stage;
}

/** Map loan stage to the five customer-facing phases (0–4). */
export function stageToPhase(stage: string | null | undefined): number {
  const s = stage ?? "";
  if (s === "draft" || s === "primary_contract_pending_signature") return 0;
  if (s.startsWith("customer_documents") || s.startsWith("guarantor") || s.startsWith("collateral")) return 1;
  if (s === "funder_initial_approval" || s === "expert_approval" || s.startsWith("funder_")) return 2;
  if (s.startsWith("physical_")) return 3;
  if (s === "admin_approval" || s === "wallet_charge_pending" || s === "final_invoice_pending_signature" || s === "completed") return 4;
  return 0;
}

export function phaseLabel(i: number): string { return PHASES[Math.max(0, Math.min(4, i))]; }

function firstName(name: string | null | undefined): string {
  const n = String(name ?? "").trim();
  return n.split(/\s+/)[0] || "مشتری";
}

/* ---------------- rolling last 30 days (Asia/Tehran now minus 30 days) ---------------- */

/** Rolling 30-day window ending at `now` (Mohammad t927s3827). Inclusive start, exclusive end, ISO UTC.
 *  "Asia/Tehran now" is the instant passed in (callers should pass a clock aligned with the request);
 *  the duration is exactly 30 × 24 hours back from that instant. */
export function last30DaysTehranWindow(now = new Date()): { start: string; end: string } {
  const endMs = now.getTime();
  const startMs = endMs - 30 * 24 * 60 * 60 * 1000;
  return { start: new Date(startMs).toISOString(), end: now.toISOString() };
}

/* ---------------- queue ---------------- */

export type CbKeyboard = "cb_menu" | "cb_back" | "cb_docs" | "cb_otp" | "cb_credit_consent" | "cb_credit_mismatch" | "cb_identity" | "cb_identity_confirm" | "cb_noplans" | "cb_unrelated" | "cb_paused" | "contact" | `cb_plans2:${string}` | null;

export function cbQueueText(chat: { id: number }, bot: { id: number; user_id: number }, text: string, keyboard: CbKeyboard = null, at = nowIso()): number | null {
  if (!bcMaySendFromBot(bot as BotRow)) {
    cbAudit("queue_blocked", chat.id, { reason: "no_send" });
    return null;
  }
  const outText = faDigits(text);
  const id = execute(
    `INSERT INTO bale_bot_messages(chat_row,dir,kind,text,keyboard,status,created_at)
     VALUES(?,'out','text',?,?, 'sending', ?)`,
    [chat.id, outText, keyboard, at],
  );
  const preview = outText.replace(/\s+/g, " ").slice(0, 80);
  executeChanges("UPDATE bale_bot_chats SET last_at=?, last_preview=?, last_out=1 WHERE id=?", [at, preview, chat.id]);
  return id;
}

export function cbMenuKeyboard(): { keyboard: { text: string }[][]; resize_keyboard: boolean } {
  return {
    resize_keyboard: true,
    keyboard: [
      [{ text: CB_TEXTS.menuTrack }],
      [{ text: CB_TEXTS.menuApply }, { text: CB_TEXTS.menuAi }],
      [{ text: CB_TEXTS.menuExpert }],
    ],
  };
}

export function cbBackKeyboard(): { keyboard: { text: string }[][]; resize_keyboard: boolean } {
  return { resize_keyboard: true, keyboard: [[{ text: CB_TEXTS.backMenu }]] };
}

export function cbReplyMarkup(keyboard: string | null): Record<string, unknown> | null {
  if (keyboard === "cb_menu") return cbMenuKeyboard();
  if (keyboard === "cb_back") return cbBackKeyboard();
  if (keyboard === "cb_docs") return { resize_keyboard: true, keyboard: [[{ text: CB_BTNS.sendPhoto }], [{ text: CB_BTNS.replace }], [{ text: CB_TEXTS.backMenu }]] };
  // t1068: «ثبت کد» used to be the only button here and only repeated the prompt (the customer thought it submitted the code). The code is typed as a message.
  if (keyboard === "cb_otp") return { resize_keyboard: true, keyboard: [[{ text: CB_BTNS.resendCode }], [{ text: CB_BTNS.editMobile }, { text: CB_BTNS.editNid }], [{ text: CB_TEXTS.backMenu }]] };
  if (keyboard === "cb_credit_consent") return { resize_keyboard: true, keyboard: [[{ text: CB_BTNS.sendCode }], [{ text: CB_BTNS.editMobile }, { text: CB_BTNS.editNid }], [{ text: CB_TEXTS.backMenu }]] };
  if (keyboard === "cb_credit_mismatch") return { resize_keyboard: true, keyboard: [[{ text: CB_BTNS.editMobile }, { text: CB_BTNS.editNid }], [{ text: CB_TEXTS.backMenu }]] };
  // t1165
  if (keyboard === "cb_noplans") return { resize_keyboard: true, keyboard: [[{ text: CB_BTNS.expert }], [{ text: CB_BTNS.recheck }], [{ text: CB_TEXTS.backMenu }]] };
  if (keyboard === "cb_unrelated") return { resize_keyboard: true, keyboard: [[{ text: CB_BTNS.expertChoice }], [{ text: CB_BTNS.continueApply }], [{ text: CB_TEXTS.backMenu }]] };
  if (keyboard === "cb_paused") return { resize_keyboard: true, keyboard: [[{ text: CB_BTNS.continueApply }], [{ text: CB_TEXTS.backMenu }]] };
  if (keyboard === "cb_identity") return { resize_keyboard: true, keyboard: [[{ text: CB_BTNS.continue }]] };
  if (keyboard === "cb_identity_confirm") return { resize_keyboard: true, keyboard: [[{ text: CB_IDENTITY_STEPS_TEXTS.yes }, { text: CB_IDENTITY_STEPS_TEXTS.no }]] };
  if (keyboard && keyboard.startsWith(STEP3_KB_PREFIX)) { // t1146: step-3 v2 plan keyboard (plan names are in the stored keyboard key)
    const k = step3ParseKeyboardKey(keyboard);
    return k ? step3Keyboard(k.labels, k.withMore, CB_TEXTS.backMenu) : cbBackKeyboard();
  }
  return null;
}

export function cbAudit(action: string, chatRow: number | null, detail?: unknown) {
  try {
    execute("INSERT INTO customer_bale_audit(at,action,chat_row,detail) VALUES(?,?,?,?)",
      [nowIso(), action, chatRow, detail != null ? JSON.stringify(cbMaskSecretIn(detail)) : null]);
  } catch { /* schema may not exist in off-path */ }
}

/* ---------------- tracking ---------------- */

export type TrackedCase = {
  id: number;
  plan: string;
  feePaid: boolean;
  feeAmount: number | null;
  feeText: string;
  stage: string;
  stageKey: string;
  phase: number;
  phaseLabel: string;
  dateIso: string;
  fromBale: boolean;
};

function feeForApp(appId: number): { amount: number; paid: boolean } | null {
  const r = queryRow(
    "SELECT amount_toman FROM loan_filing_fee_charges WHERE application_id=? ORDER BY id DESC LIMIT 1",
    [appId],
  ) as { amount_toman: number } | undefined;
  if (!r) return null;
  return { amount: Number(r.amount_toman), paid: true };
}

export function cbListCasesForCustomer(customerId: number): TrackedCase[] {
  const rows = queryRows(
    `SELECT a.id, a.stage, a.created_at, a.status, p.bank_name, p.name AS plan_name,
            ${snapshotPlanNameSql("a", hasPlanSnapshotColumn())} AS snapshot_plan_name
     FROM loan_applications a
     LEFT JOIN loan_plans p ON p.id = a.plan_id
     WHERE a.customer_id=? AND a.deleted_at IS NULL
     ORDER BY a.id DESC`,
    [customerId],
  ) as { id: number; stage: string; created_at: string; status: string; bank_name: string | null; plan_name: string | null; snapshot_plan_name: string | null }[];
  const fromBale = new Set(
    (queryRows("SELECT application_id FROM customer_bale_apps WHERE customer_id=?", [customerId]) as { application_id: number }[])
      .map((x) => x.application_id),
  );
  return rows.map((r) => {
    const fee = feeForApp(r.id);
    return {
      id: r.id,
      // t1137 (Mohammad): the tracking card names the case's loan plan, not «لندتک / {بانک}».
      plan: caseDisplayLabel(r),
      feePaid: !!fee,
      feeAmount: fee?.amount ?? null,
      feeText: fee ? `${fee.amount}` : CB_TEXTS.feeUnpaid,
      stage: stageLabelFa(r.stage),
      stageKey: r.stage,
      phase: stageToPhase(r.stage),
      phaseLabel: phaseLabel(stageToPhase(r.stage)),
      dateIso: r.created_at,
      fromBale: fromBale.has(r.id),
    };
  });
}

export function cbFormatCaseCard(c: TrackedCase): string {
  const fee = c.feePaid && c.feeAmount != null
    ? `${Number(c.feeAmount).toLocaleString("fa-IR")} تومان`
    : CB_TEXTS.feeUnpaid;
  return `${c.plan}\nپرونده #${faDigits(c.id)}\nکارمزد ثبت: ${fee}\nمرحله‌ی فعلی: ${c.stage}\n${c.phaseLabel} (${faDigits(c.phase + 1)} از ۵)`;
}

/* ---------------- top-3 plans ---------------- */

function rankList(raw: string | null): string[] {
  const s = String(raw ?? "").trim();
  if (!s) return [];
  if (s.startsWith("[")) {
    try {
      const arr = JSON.parse(s);
      if (Array.isArray(arr)) return arr.map((x) => String(x).trim()).filter(Boolean);
    } catch { /* fall through */ }
  }
  return s.split(/[,\s]+/).map((x) => x.trim().replace(/^[\["']+|[\]"']+$/g, "")).filter(Boolean);
}

function rankMatches(condRanks: string, customerRank: string | null): boolean {
  if (!customerRank) return true; // if we don't know the rank yet, still offer (safest: do not hide all plans)
  const list = rankList(condRanks);
  if (!list.length) return true;
  const r = customerRank.trim();
  if (list.includes(r)) return true;
  // letter-only match: A1 matches A, A1-A3 style lists often stored as A1,A2,...
  const letter = r.replace(/\d+$/, "");
  if (list.includes(letter)) return true;
  // range like A1-C3 is already expanded in data usually; also accept prefix
  return list.some((x) => r.startsWith(x) || x.startsWith(letter));
}

/** t1165: a readable credit rank is a real grade (A1…E3, or a bare letter). «unknown» / «نامشخص» / any other text means the rating could not be read.
 *  Before, the first non-empty column won even when it was «unknown», so no plan condition ever matched and step 3 showed an empty list. */
const READABLE_RANK_RE = /^[A-E][1-3]?$/;
export function cbCustomerRank(customerId: number): string | null {
  const r = queryRow("SELECT credit_rank, credit_grade, intake_credit_rank FROM customers WHERE id=?", [customerId]) as
    | { credit_rank: string | null; credit_grade: string | null; intake_credit_rank: string | null }
    | undefined;
  if (!r) return null;
  for (const v of [r.credit_rank, r.credit_grade, r.intake_credit_rank]) {
    const x = String(v ?? "").trim().toUpperCase();
    if (READABLE_RANK_RE.test(x)) return x;
  }
  return null;
}

/** t1165: why step 3 cannot show a plan list. "norank" = the credit rating is missing / unreadable; "noplans" = rating read but no active plan matches. null = a list exists. */
export type Step3Block = "norank" | "noplans" | null;
export function cbStep3Block(customerId: number, now = new Date()): Step3Block {
  if (!cbCustomerRank(customerId)) return "norank";
  const n = cbStep3V2On() ? cbStep3Offers(customerId, now).length : cbTop3Plans(customerId, now).length;
  return n > 0 ? null : "noplans";
}
function step3BlockedReply(kind: "norank" | "noplans"): CbReply {
  return { text: stepLine(3) + "\n" + (kind === "norank" ? CB_TEXTS.noRank : CB_TEXTS.noPlans), keyboard: "cb_noplans", buttons: [CB_BTNS.expert, CB_BTNS.recheck] };
}

type EligiblePlanRow = { id: number; name: string | null; bank_name: string; n: number; principal_amount: unknown; installment_terms: unknown };

/** Active plans with cases in the rolling 30 days, most cases first, that match the customer's credit rank — today's step-3 eligibility and
 *  ordering, shared by the classic list (limit 3) and the t1146 v2 list (no limit, paged by 3). */
function cbEligiblePlanRows(customerId: number, now = new Date(), limit?: number): EligiblePlanRow[] {
  const w = last30DaysTehranWindow(now);
  const rank = cbCustomerRank(customerId);
  const rows = queryRows(
    `SELECT p.id, p.name, p.bank_name, p.principal_amount, p.installment_terms, COUNT(*) AS n
     FROM loan_applications a
     JOIN loan_plans p ON p.id = a.plan_id
     WHERE a.deleted_at IS NULL AND p.active = 1
       AND a.created_at >= ? AND a.created_at < ?
     GROUP BY p.id
     ORDER BY n DESC, p.id ASC`,
    [w.start, w.end],
  ) as EligiblePlanRow[];
  const out: EligiblePlanRow[] = [];
  for (const r of rows) {
    const conds = queryRows(
      "SELECT customer_ranks FROM loan_plan_conditions WHERE plan_id=?",
      [r.id],
    ) as { customer_ranks: string }[];
    const ok = !conds.length || conds.some((c) => rankMatches(c.customer_ranks, rank));
    if (!ok) continue;
    out.push(r);
    if (limit != null && out.length >= limit) break;
  }
  return out;
}

export function cbTop3Plans(customerId: number, now = new Date()): { id: number; label: string; bankName: string; n: number }[] {
  return cbEligiblePlanRows(customerId, now, 3).map((r) => ({ id: r.id, label: planChoiceLabel(r.name, r.bank_name), bankName: String(r.bank_name ?? "").trim(), n: r.n }));
}

/* ---------------- t1146: step 3 v2 (flag.bale_step3_plans_v2) ---------------- */

/** All offers (name, net payout, term) in today's eligibility + ordering. Plans whose net payout cannot be computed are left out. */
export function cbStep3Offers(customerId: number, now = new Date()): Step3Offer[] {
  return step3BuildOffers(cbEligiblePlanRows(customerId, now));
}

/** One page of the v2 plan list. offset ≥ list length (or an empty list) → the «no more» reply with only the reject / back buttons. */
export function cbStep3PageReply(f: FilingRow, customerId: number, offset: number, now = new Date()): CbReply {
  const offers = cbStep3Offers(customerId, now);
  const page = offers.slice(offset, offset + STEP3_V2_PAGE_SIZE);
  if (!page.length) {
    return { text: STEP3_V2_TEXTS.noMore, keyboard: step3KeyboardKey([], false) as CbKeyboard, plan2: { filingId: f.id, state: { v: 2, mode: "end", offset, shown: [] } } };
  }
  return {
    text: step3PageText(stepLine(3), page),
    keyboard: step3KeyboardKey(page.map((o) => step3Display(o)), true) as CbKeyboard,
    plan2: { filingId: f.id, state: { v: 2, mode: "page", offset, shown: page } },
  };
}

export function cbOpenSamePlan(customerId: number, planId: number): number | null {
  const r = queryRow(
    `SELECT id FROM loan_applications
     WHERE customer_id=? AND plan_id=? AND deleted_at IS NULL
       AND COALESCE(status,'') <> 'rejected'
       AND COALESCE(stage,'') <> 'completed'
     ORDER BY id DESC LIMIT 1`,
    [customerId, planId],
  ) as { id: number } | undefined;
  return r ? Number(r.id) : null;
}

/* ---------------- filing ---------------- */

export type FilingRow = {
  id: number;
  chat_row: number;
  customer_id: number;
  salesperson_id: number | null;
  step: number;
  wait_kind: string | null;
  plan_id: number | null;
  identity_status: string | null;
  credit_status: string | null;
  docs_json: string | null;
  doc_index: number;
  review_ok: number;
  fee_paid: number;
  application_id: number | null;
  contract_generation_id: number | null;
  contract_status: string | null;
  cancelled: number;
  updated_at: string;
  created_at: string;
  identity_draft_json?: string | null;
  credit_draft_json?: string | null;
  plan_state_json?: string | null;
  plan_term_months?: number | null;
  /** t1165 */
  flow_pause_at?: string | null;
  offer_asked_at?: string | null;
};

export function cbActiveFiling(chatRow: number): FilingRow | null {
  return (queryRow(
    "SELECT * FROM customer_bale_filings WHERE chat_row=? AND cancelled=0 ORDER BY id DESC LIMIT 1",
    [chatRow],
  ) as FilingRow | undefined) ?? null;
}

function saveFiling(f: FilingRow, at = nowIso()) {
  executeChanges(
    `UPDATE customer_bale_filings SET step=?, wait_kind=?, plan_id=?, identity_status=?, credit_status=?,
     docs_json=?, doc_index=?, review_ok=?, fee_paid=?, application_id=?, contract_generation_id=?,
     contract_status=?, cancelled=?, identity_draft_json=?, credit_draft_json=?, updated_at=? WHERE id=?`,
    [f.step, f.wait_kind, f.plan_id, f.identity_status, f.credit_status, f.docs_json, f.doc_index,
      f.review_ok, f.fee_paid, f.application_id, f.contract_generation_id, f.contract_status, f.cancelled,
      f.identity_draft_json ?? null, f.credit_draft_json ?? null, at, f.id],
  );
}

export function cbStartOrResumeFiling(chat: ChatRow, customerId: number, salespersonId: number | null, at = nowIso()): FilingRow {
  const existing = cbActiveFiling(chat.id);
  if (existing) return existing;
  const cust = queryRow("SELECT salesperson_id FROM customers WHERE id=?", [customerId]) as { salesperson_id: number | null } | undefined;
  const sp = salespersonId ?? cust?.salesperson_id ?? (Number(chat.owner_id) < 0 ? null : chat.owner_id) ?? null; // t1247: a platform bot sentinel is never a salesperson
  const id = execute(
    `INSERT INTO customer_bale_filings(chat_row,customer_id,salesperson_id,step,wait_kind,docs_json,doc_index,review_ok,fee_paid,cancelled,updated_at,created_at)
     VALUES(?,?,?,?,NULL,'[]',0,0,0,0,?,?)`,
    [chat.id, customerId, sp, 1, at, at],
  );
  return cbActiveFiling(chat.id)!;
}

export function cbCancelFiling(f: FilingRow, at = nowIso()) {
  f.cancelled = 1;
  f.wait_kind = null;
  saveFiling(f, at);
}

function docsOf(f: FilingRow): { name: string; sent: boolean }[] {
  try { return JSON.parse(f.docs_json || "[]"); } catch { return []; }
}

export function cbDocList(): string[] { return DEFAULT_DOCS.slice(); }
/** t1049: identity documents already on the customer (e.g. tagged from a Bale photo) count as sent; flag OFF → list unchanged. */
export type CbDoc = { name: string; sent: boolean; fromFile?: boolean; key?: string; returned?: boolean; reason?: string | null };
/**
 * t1049 / t1055u: documents already on the customer's profile (e.g. tagged from a Bale photo, uploaded in an earlier file) count as sent.
 * When the chosen plan has «مدارک لازم این طرح» picks, the list is exactly the plan's borrower file documents (typed values are asked of
 * the expert, not the customer). A document an expert returned («عودت برای اصلاح») is asked again, with the reason. flag OFF → unchanged.
 */
export function cbSyncFromFile(list: CbDoc[], customerId: number, planId?: number | null): CbDoc[] {
  if (!bdtOn()) return list;
  const reqs = planId ? planRequirements(Number(planId)).filter((r) => r.party === "borrower" && r.required) : [];
  const types = new Map(dcList().map((t) => [t.key, t]));
  let out: CbDoc[];
  if (reqs.length) {
    out = [];
    for (const r of reqs) {
      const t = types.get(r.key); if (!t || t.kind === "typed") continue;
      const prev = list.find((d) => d.key === r.key || BDT_CB_NAME_TO_TYPE[d.name] === r.key);
      out.push({ name: t.name, sent: !!prev?.sent && !prev?.fromFile, key: r.key });
    }
  } else out = list.map((d) => ({ ...d, key: d.key ?? BDT_CB_NAME_TO_TYPE[d.name] }));
  for (const d of out) {
    if (!d.key) continue;
    const ret = openReturn(customerId, d.key);
    if (ret) { d.sent = false; d.returned = true; d.reason = ret.reason; d.fromFile = undefined; continue; }
    if (d.sent) continue;
    const doc = customerDoc(customerId, d.key);
    if (doc) { d.sent = true; d.fromFile = true; }
  }
  return out;
}
/** Borrower document types an expert returned for this customer (asked by the bot even outside the filing list). */
export function cbReturnedDocs(customerId: number): { key: string; name: string; reason: string | null }[] {
  if (!bdtOn()) return [];
  ensureDcSchema();
  const names = new Map(dcList().map((t) => [t.key, t.name]));
  return queryRows<{ doc_key: string; reason: string | null }>("SELECT doc_key,reason FROM customer_document_returns WHERE customer_id=? AND party='borrower' AND resolved_at IS NULL ORDER BY id", [customerId])
    .map((r) => ({ key: r.doc_key, name: names.get(r.doc_key) ?? r.doc_key, reason: r.reason }));
}

export function cbOpenTask(kind: string, opts: { chatRow?: number; filingId?: number; applicationId?: number; customerId?: number; ownerId?: number; detail?: string }, at = nowIso()) {
  return execute(
    `INSERT INTO customer_bale_tasks(kind,chat_row,filing_id,application_id,customer_id,owner_id,status,detail,created_at)
     VALUES(?,?,?,?,?,?, 'open', ?,?)`,
    [kind, opts.chatRow ?? null, opts.filingId ?? null, opts.applicationId ?? null, opts.customerId ?? null, opts.ownerId ?? null, opts.detail ?? null, at],
  );
}

/* ---------------- contract path ---------------- */

export type ContractPath = {
  generate: (applicationId: number) => Promise<{ id: number }>;
  send: (generationId: number) => Promise<{ ok: boolean }>;
  checkStatus: (generationId: number) => Promise<{ status: string }>;
};

/** Calls existing generate → Emzami send → check-status in that order. Does not touch templates. */
export async function cbIssueContract(applicationId: number, path: ContractPath): Promise<{ generationId: number; status: string; order: string[] }> {
  const order: string[] = [];
  const g = await path.generate(applicationId);
  order.push("generate");
  await path.send(g.id);
  order.push("send");
  const st = await path.checkStatus(g.id);
  order.push("check-status");
  return { generationId: g.id, status: st.status, order };
}

export type SignCheckPath = {
  /** Same hook the CRM «بررسی وضعیت امضا» button uses (Emzami check-status). */
  checkStatus: (generationId: number) => Promise<{ status: string }>;
  /** Optional reminder/resend on the existing issuance path; must not invent or edit contract text. */
  remind?: (generationId: number) => Promise<{ ok: boolean }>;
};

let signPathImpl: SignCheckPath | null = null;
/** Tests inject a mocked Emzami path here. Production route may also set one. */
export function setCbSignPath(p: SignCheckPath | null) { signPathImpl = p; }
export function getCbSignPath(): SignCheckPath | null { return signPathImpl; }

/** Poll the existing Emzami check-status path (and reminder, if provided). Updates only the filing's stored status.
 *  Never writes contract templates, generation rows, or contract text. */
export async function cbCheckSign(chatRow: number, path?: SignCheckPath | null, at = nowIso()): Promise<{
  status: string; applicationId: number; generationId: number; path: string; reminded: boolean;
}> {
  const f = cbActiveFiling(chatRow);
  if (!f?.application_id || !f.contract_generation_id) {
    const err = new Error("no_contract");
    throw err;
  }
  const hook = path ?? signPathImpl;
  if (!hook) {
    const err = new Error("no_sign_path");
    throw err;
  }
  const st = await hook.checkStatus(f.contract_generation_id);
  let reminded = false;
  if (hook.remind) {
    const r = await hook.remind(f.contract_generation_id);
    reminded = !!r?.ok;
  }
  cbSetContractStatus(f, st.status, at);
  return { status: st.status, applicationId: f.application_id, generationId: f.contract_generation_id, path: "check-status", reminded };
}

/* ---------------- AI ---------------- */

const RATE_RE = /(\d+(?:[.,]\d+)?\s*%|نرخ\s*(سود|بهره)|سود\s*سالیانه|کارمزد\s*\d)/;
const APPROVE_RE = /(حتماً?\s*تصویب|قطعاً?\s*تصویب|تأیید\s*می‌شوید|مصوب\s*می‌شود|تصویب\s*می‌شود|حتماً?\s*وام\s*می‌گیر)/;

export function cbGuardAiText(text: string): { ok: true } | { ok: false; reason: "rate" | "approval" } {
  if (RATE_RE.test(text)) return { ok: false, reason: "rate" };
  if (APPROVE_RE.test(text)) return { ok: false, reason: "approval" };
  return { ok: true };
}

export function cbKbScopeForBot(bot?: { user_id: number } | null): CbKbScope | "any" {
  if (!bot) return "any";
  return isCompanyCustomerBot(bot) ? CB_KB_SCOPE_SHARED : CB_KB_SCOPE_EXPERTS;
}

function kbVisibleTo(scope: string | null | undefined, botScope: CbKbScope | "any"): boolean {
  const s = (scope && String(scope).trim()) || CB_KB_SCOPE_ALL;
  if (s === CB_KB_SCOPE_ALL || botScope === "any") return true;
  return s === botScope;
}

export function cbKbText(bot?: { user_id: number } | null): string {
  const rows = queryRows("SELECT title, body, scope FROM customer_bale_kb WHERE active=1 ORDER BY id") as { title: string; body: string; scope: string | null }[];
  const want = cbKbScopeForBot(bot);
  const visible = rows.filter((r) => kbVisibleTo(r.scope, want));
  if (!visible.length) {
    return "برای شروع معمولاً تصویر روی و پشت کارت ملی، صفحات شناسنامه، مدرک شغلی و مدرک محل سکونت لازم است. فهرست دقیق هر طرح را در همان مرحله‌ی مدارک می‌بینید. نرخ سود یا وعده‌ی تصویب داده نمی‌شود.";
  }
  return visible.map((r) => `## ${r.title}\n${r.body}`).join("\n\n");
}

/** Preview from active KB texts only — never calls a model, never invents numbers. */
export function cbPreviewKb(question: string, bot?: { user_id: number } | null): { ok: true; text: string } | { ok: false; text: string } {
  const q = String(question ?? "").trim();
  const rows = queryRows("SELECT title, body, scope FROM customer_bale_kb WHERE active=1 ORDER BY id") as { title: string; body: string; scope: string | null }[];
  const want = cbKbScopeForBot(bot);
  const visible = rows.filter((r) => kbVisibleTo(r.scope, want));
  if (!visible.length) return { ok: false, text: CB_TEXTS.aiHandoffBody };
  const tokens = q.split(/\s+/).map((x) => x.replace(/[^\p{L}\p{N}]+/gu, "")).filter((x) => x.length >= 2);
  let best = visible[0];
  let score = -1;
  for (const r of visible) {
    const hay = `${r.title}\n${r.body}`;
    const n = tokens.length ? tokens.filter((tok) => hay.includes(tok)).length : (q && hay.includes(q) ? 1 : 0);
    if (n > score) { score = n; best = r; }
  }
  if (q && score <= 0) return { ok: false, text: CB_TEXTS.aiHandoffBody };
  return { ok: true, text: best.body };
}

export type ChatCompletionsFn = (opts: {
  baseUrl: string; apiKey: string; model: string; messages: { role: string; content: string }[]; timeoutMs: number;
}) => Promise<{ ok: true; text: string } | { ok: false; status?: number; error: string }>;

export const defaultChatCompletions: ChatCompletionsFn = async ({ baseUrl, apiKey, model, messages, timeoutMs }) => {
  if (!aiEnabled()) return { ok: false as const, error: "ai_off" };
  const ac = new AbortController();
  const t = setTimeout(() => ac.abort(), timeoutMs);
  try {
    const r = await fetch(`${baseUrl.replace(/\/$/, "")}/v1/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
      body: JSON.stringify({ model, messages, temperature: 0.2, thinking: false }),
      signal: ac.signal,
    });
    if (r.status === 429) return { ok: false, status: 429, error: "429" };
    if (!r.ok) return { ok: false, status: r.status, error: `http_${r.status}` };
    const j = await r.json() as any;
    const text = String(j?.choices?.[0]?.message?.content ?? "").trim();
    if (!text) return { ok: false, error: "empty" };
    return { ok: true, text };
  } catch (e: any) {
    const aborted = e?.name === "AbortError";
    return { ok: false, error: aborted ? "timeout" : "network" };
  } finally { clearTimeout(t); }
};

const SYSTEM = `تو دستیار پایگاه دانش نفیس وام هستی. فقط از متن دانش پاسخ بده. اگر نمی‌دانی بگو UNKNOWN. هرگز نرخ سود، درصد، مبلغ تسهیلات یا وعده‌ی تصویب نده. شماره تلفن و کد ملی را در پاسخ نیاور. به فارسی و کوتاه جواب بده.`;

export type AiResult =
  | { kind: "answer"; text: string; provider: "openai" | "deepseek" }
  | { kind: "handoff"; reason: "unknown" | "guard" | "error"; text: string; provider?: string };

export function cbAiLive(): boolean {
  return cbFlagOn("ai") && aiEnabled();
}
/** «مدیریت فروش» v1.3 (flag.sales_admin_bale_v13): per-bot AI switch. No hook / flag OFF → exactly cbAiLive() (today). */
let aiBotHook: ((bot: { id: number; user_id: number }) => boolean) | null = null;
export const setCbAiBotHook = (h: typeof aiBotHook) => { aiBotHook = h; };
export function cbAiLiveFor(bot: { id: number; user_id: number } | null | undefined): boolean {
  if (!cbAiLive()) return false;
  return !aiBotHook || !bot ? true : aiBotHook(bot);
}

export async function cbAnswerAi(question: string, opts?: { fetchFn?: ChatCompletionsFn; timeoutMs?: number }): Promise<AiResult> {
  if (!aiEnabled()) return { kind: "handoff", reason: "error", text: CB_TEXTS.aiHandoffBody };
  const fetchFn = opts?.fetchFn ?? defaultChatCompletions;
  const timeoutMs = opts?.timeoutMs ?? 12_000;
  const kb = cbKbText();
  const messages = [
    { role: "system", content: SYSTEM + "\n\nپایگاه دانش:\n" + kb },
    { role: "user", content: question.replace(/\d{10,}/g, "[redacted]") },
  ];
  const tryOne = async (provider: "openai" | "deepseek") => {
    const key = cbReadSecret(provider);
    if (!key) return { ok: false as const, error: "no_key" };
    const base = provider === "openai" ? (setting("customer_bale.openai_base") || CB_OPENAI_BASE) : (setting("customer_bale.deepseek_base") || CB_DEEPSEEK_BASE);
    const model = provider === "openai" ? cbOpenaiModel() : cbDeepseekModel();
    return fetchFn({ baseUrl: base, apiKey: key, model, messages, timeoutMs });
  };
  let used: "openai" | "deepseek" = "openai";
  let r = await tryOne("openai");
  if (!r.ok) {
    used = "deepseek";
    r = await tryOne("deepseek");
  }
  if (!r.ok) return { kind: "handoff", reason: "error", text: CB_TEXTS.aiHandoffBody };
  const raw = r.text.trim();
  if (/^UNKNOWN\b/i.test(raw) || /نمی‌دانم|نمیدانم|نمی ?دانم/.test(raw)) {
    return { kind: "handoff", reason: "unknown", text: CB_TEXTS.aiHandoffBody, provider: used };
  }
  const g = cbGuardAiText(raw);
  if (!g.ok) return { kind: "handoff", reason: "guard", text: CB_TEXTS.aiHandoffBody, provider: used };
  return { kind: "answer", text: raw, provider: used };
}

export function cbRecordAiTurn(chatRow: number, failed: boolean, at = nowIso()) {
  const prev = queryRow("SELECT failed FROM customer_bale_ai_turns WHERE chat_row=?", [chatRow]) as { failed: number } | undefined;
  if (!prev) execute("INSERT INTO customer_bale_ai_turns(chat_row,failed,last_at) VALUES(?,?,?)", [chatRow, failed ? 1 : 0, at]);
  else executeChanges("UPDATE customer_bale_ai_turns SET failed=?, last_at=? WHERE chat_row=?", [failed ? 1 : 0, at, chatRow]);
}

export function cbAiFailed(chatRow: number): boolean {
  const r = queryRow("SELECT failed FROM customer_bale_ai_turns WHERE chat_row=?", [chatRow]) as { failed: number } | undefined;
  return !!r?.failed;
}

export function cbCreateHandoff(opts: { chatRow: number; customerId?: number; ownerId?: number; question: string; answer: string; reason: string }, at = nowIso()) {
  return execute(
    `INSERT INTO customer_bale_handoffs(chat_row,customer_id,owner_id,question,answer,reason,created_at)
     VALUES(?,?,?,?,?,?,?)`,
    [opts.chatRow, opts.customerId ?? null, opts.ownerId ?? null, opts.question, opts.answer, opts.reason, at],
  );
}

/* ---------------- inbound conversational engine ---------------- */

export type CbReply = { text: string; keyboard: CbKeyboard; extras?: string[]; buttons?: string[]; wait?: { title: string; next: string }; card?: string; plan2?: { filingId: number; state: Step3State } };


type IdentityDraft = { nid?: string; birth?: string; year?: number; month?: number; day?: number; sub?: "nid" | "birth" | "confirm" };

function identityDraft(f: FilingRow): IdentityDraft {
  try { return f.identity_draft_json ? JSON.parse(f.identity_draft_json) as IdentityDraft : {}; }
  catch { return {}; }
}

function setIdentityDraft(f: FilingRow, draft: IdentityDraft | null) {
  f.identity_draft_json = draft && (draft.nid || draft.birth || draft.sub) ? JSON.stringify(draft) : null;
}

/* ---------------- t1068: credit step (Shahkar → OTP) state ---------------- */

/** nid = verified national ID of this filing (kept only here + masked in customer_credit_checks), mobile = number used for Shahkar and the OTP
 *  (defaults to the customer's number; an edit stays on the filing and never rewrites the customer's phone), sub = waiting for a new mobile,
 *  shahkar/wrong/resent = spend and abuse caps, sentAt = last OTP send (resend cooldown). */
type CreditDraft = { nid?: string; mobile?: string; sub?: "mobile"; shahkar?: number; wrong?: number; resent?: number; sentAt?: string };
export const CB_SHAHKAR_MAX = 6;
export const CB_OTP_WRONG_MAX = 3;
export const CB_OTP_RESEND_MAX = 3;
export const CB_OTP_RESEND_COOLDOWN_MS = 60_000;

function creditDraft(f: FilingRow): CreditDraft {
  try { return f.credit_draft_json ? JSON.parse(f.credit_draft_json) as CreditDraft : {}; }
  catch { return {}; }
}
function setCreditDraft(f: FilingRow, d: CreditDraft | null) {
  const clean = d ? Object.fromEntries(Object.entries(d).filter(([, v]) => v !== undefined)) : null;
  f.credit_draft_json = clean && Object.keys(clean).length ? JSON.stringify(clean) : null;
}
function patchCreditDraft(f: FilingRow, patch: CreditDraft) { setCreditDraft(f, { ...creditDraft(f), ...patch }); }

/** 0912***789: enough for the customer to recognise the number, never the full mobile in a chat line. */
export function cbMaskMobile(m: string | null | undefined): string {
  const d = String(m ?? "").replace(/\D/g, "");
  return d.length >= 8 ? `${d.slice(0, 4)}***${d.slice(-3)}` : "***";
}

function creditMobile(f: FilingRow, customerId: number): string | undefined {
  const d = creditDraft(f);
  if (d.mobile) return d.mobile;
  const c = queryRow("SELECT phone FROM customers WHERE id=?", [customerId]) as { phone?: string | null } | undefined;
  return normalizeMobile(String(c?.phone ?? ""));
}
function creditNid(f: FilingRow, customerId: number): string | undefined {
  const d = creditDraft(f);
  if (d.nid) return d.nid;
  const c = queryRow("SELECT national_code FROM customers WHERE id=?", [customerId]) as { national_code?: string | null } | undefined;
  const nid = parseNationalId(String(c?.national_code ?? ""));
  return nid.ok ? nid.nid : undefined;
}

function identityStepsPrompt(f: FilingRow): CbReply {
  const d = identityDraft(f);
  const head = stepLine(1) + "\n";
  if (d.sub === "confirm" && d.year && d.month && d.day) {
    return { text: head + formatJalaliConfirm({ year: d.year, month: d.month, day: d.day, jalali: d.birth ?? "" }), keyboard: "cb_identity_confirm" };
  }
  if (d.nid) return { text: head + CB_IDENTITY_STEPS_TEXTS.askBirth, keyboard: "cb_identity" };
  return { text: head + CB_IDENTITY_STEPS_TEXTS.askNid, keyboard: "cb_identity" };
}

/* ---------------- t1250: credit report pickup ---------------- */
export const CB_CREDIT_REPORT_WAIT = "credit_report";
/** Give up waiting for the provider after this long; the customer then gets the usual step-3 message (with «بررسی دوباره»). */
export const CB_CREDIT_REPORT_WAIT_MAX_MS = 15 * 60_000;
function creditReportWaitReply(): CbReply {
  return { text: stepLine(3) + "\n" + CB_TEXTS.creditReportWait, keyboard: "cb_back" };
}
function creditDraftOf(f: FilingRow): CreditDraft & { rw?: string } {
  try { const d = JSON.parse(f.credit_draft_json || "{}"); return d && typeof d === "object" ? d : {}; } catch { return {}; }
}
function cbMarkCreditReportWait(f: FilingRow, at: string) {
  const d = creditDraftOf(f);
  f.wait_kind = CB_CREDIT_REPORT_WAIT;
  f.credit_draft_json = JSON.stringify({ ...d, rw: typeof d.rw === "string" ? d.rw : at });
  saveFiling(f, at);
}
/** Called after a customer completes the Meta web KYC wizard (/meta-kyc/:token) to seamlessly resume step 3 in WhatsApp/Instagram chat. */
export function cbResumeAfterMetaKyc(chat: ChatRow, bot: BotRow, customerId: number, f: FilingRow, reportPending = false, at = nowIso()): CbReply {
  const ctx: InboundCtx = { chat, bot, customerId, customerName: null, text: "", at };
  if (reportPending && !cbCustomerRank(customerId)) {
    cbMarkCreditReportWait(f, at);
    return send(ctx, creditReportWaitReply());
  }
  return send(ctx, filingPrompt(f, customerId));
}

/** After a correct OTP: true → the report is still being prepared (waiting note queued by the caller is NOT done here; caller sends it). */
async function cbAfterCreditOk(ctx: InboundCtx, f: FilingRow, customerId: number, at: string): Promise<boolean> {
  if (!ctx.creditRefreshFn || cbCustomerRank(customerId)) return false;
  let st = "pending";
  try { st = await ctx.creditRefreshFn(); } catch { st = "pending"; }
  cbAudit("credit_report_refresh", ctx.chat.id, { filing: f.id, result: st });
  if (cbCustomerRank(customerId) || st !== "pending") return false;
  cbMarkCreditReportWait(f, at);
  // send the waiting note now; the background tick sends step 3 when the report lands
  send(ctx, creditReportWaitReply());
  return true;
}

let creditReportTickBusy = false;
/** t1250: background pickup for filings waiting on the credit report. Called from the shared outbox flush (every messenger).
 *  refresh defaults to the production ics24 refresh; fixtures pass a fake. */
export async function cbTickCreditReports(
  refresh?: (customerId: number) => Promise<"ready" | "pending" | "failed" | "none">,
  nowMs = Date.now(),
): Promise<number> {
  if (creditReportTickBusy) return 0;
  creditReportTickBusy = true;
  let sent = 0;
  try {
    const rows = queryRows<FilingRow>("SELECT * FROM customer_bale_filings WHERE wait_kind=? AND cancelled=0 ORDER BY id", [CB_CREDIT_REPORT_WAIT]);
    if (!rows.length) return 0;
    const fn = refresh ?? (await import("./customer-bale-credit")).cbRefreshCreditReport;
    for (const f of rows) {
      let st: string = "pending";
      if (!cbCustomerRank(f.customer_id)) { try { st = await fn(f.customer_id); } catch { st = "pending"; } }
      const ready = !!cbCustomerRank(f.customer_id);
      const d = creditDraftOf(f);
      const since = Date.parse(typeof d.rw === "string" ? d.rw : f.updated_at);
      const expired = Number.isFinite(since) && nowMs - since > CB_CREDIT_REPORT_WAIT_MAX_MS;
      if (!ready && st === "pending" && !expired) continue;
      // re-read: the customer may have moved on meanwhile
      const cur = queryRow<FilingRow>("SELECT * FROM customer_bale_filings WHERE id=?", [f.id]);
      if (!cur || cur.cancelled || cur.wait_kind !== CB_CREDIT_REPORT_WAIT) continue;
      delete d.rw;
      cur.wait_kind = null;
      cur.credit_draft_json = Object.keys(d).length ? JSON.stringify(d) : null;
      saveFiling(cur, new Date(nowMs).toISOString());
      cbAudit("credit_report_done", cur.chat_row, { filing: cur.id, ready, result: st, expired: !ready && expired });
      if (cur.flow_pause_at || cur.plan_id || cur.step > 3) continue; // customer went to an expert / chose a plan: no step message
      const chat = queryRow<ChatRow>("SELECT * FROM bale_bot_chats WHERE id=?", [cur.chat_row]);
      const bot = chat ? queryRow<BotRow>("SELECT * FROM bale_bots WHERE id=?", [(chat as any).bot_id]) : undefined;
      if (!chat || !bot) continue;
      const r = filingPrompt(cur, cur.customer_id);
      const parts = [r.text, ...(r.extras ?? [])];
      if (r.card) parts.push(r.card);
      let queued = false;
      for (let i = 0; i < parts.length; i++) if (cbQueueText(chat, bot, parts[i], i === parts.length - 1 ? r.keyboard : null, new Date(nowMs).toISOString()) != null) queued = true;
      if (r.plan2 && queued) executeChanges("UPDATE customer_bale_filings SET plan_state_json=? WHERE id=?", [JSON.stringify(r.plan2.state), cur.id]);
      if (queued) sent++;
    }
  } finally { creditReportTickBusy = false; }
  return sent;
}

function filingPrompt(f: FilingRow, customerId: number): CbReply {
  const head = (n: number) => stepLine(n) + "\n";
  if (f.wait_kind === CB_CREDIT_REPORT_WAIT && !cbCustomerRank(customerId)) return creditReportWaitReply();
  if (f.wait_kind === "identity") return { text: head(1) + CB_TEXTS.identityWait, keyboard: "cb_back", wait: { title: CB_TEXTS.waitExpert, next: CB_TEXTS.identityWaitNext }, extras: [CB_TEXTS.identityAfter] };
  if (f.wait_kind === "credit_otp") return { text: head(2) + CB_TEXTS.creditOtp, keyboard: "cb_otp", extras: [CB_TEXTS.creditOtpTo(cbMaskMobile(creditMobile(f, customerId)))] };
  if (f.wait_kind === "credit_fail") return { text: head(2) + CB_TEXTS.creditFail, keyboard: "cb_back", wait: { title: CB_TEXTS.waitExpert, next: CB_TEXTS.creditFailNext }, extras: [CB_TEXTS.creditFailHint], buttons: [CB_BTNS.expert, CB_BTNS.later] };
  if (f.wait_kind === "docs") return { text: head(4) + CB_TEXTS.docsWait, keyboard: "cb_back", wait: { title: CB_TEXTS.waitExpert, next: CB_TEXTS.docsWaitNext } };
  if (f.wait_kind === "fee") return { text: head(6) + CB_TEXTS.feeWait, keyboard: "cb_back", wait: { title: CB_TEXTS.waitFee, next: CB_TEXTS.feeWaitNext }, extras: [CB_TEXTS.feeHint], buttons: [CB_BTNS.expert] };
  if (f.wait_kind === "admin") return { text: CB_TEXTS.adminWait, keyboard: "cb_back", wait: { title: CB_TEXTS.waitExpert, next: CB_TEXTS.adminWaitNext } };
  if (f.wait_kind === "sign") return { text: head(7) + CB_TEXTS.contractPending, keyboard: "cb_back", wait: { title: CB_TEXTS.waitSign, next: CB_TEXTS.contractPendingNext }, extras: [CB_TEXTS.contractPendingHint] };
  if (f.step <= 1) {
    if (f.identity_status === "ok") { /* fall through to 2 */ }
    else if (cbIdentityStepsOn()) return identityStepsPrompt(f);
    else return { text: head(1) + CB_TEXTS.identityNeeded, keyboard: "cb_identity" };
  }
  if (f.step <= 2 && f.identity_status === "ok" && f.credit_status !== "ok") {
    return { text: head(2) + CB_TEXTS.creditConsent, keyboard: "cb_credit_consent", extras: [CB_TEXTS.creditConsentTo(cbMaskMobile(creditMobile(f, customerId)))], buttons: [CB_BTNS.sendCode, CB_BTNS.editMobile, CB_BTNS.editNid] };
  }
  if (f.step <= 3 && (f.credit_status === "ok" || f.credit_status === "fail_continue") && !f.plan_id) {
    const blocked = cbStep3Block(customerId);
    if (blocked) return step3BlockedReply(blocked); // t1165: never an empty plan list
    if (cbStep3V2On()) {
      // The page the customer is on (state is only stored when a page was really sent); a fresh start after «end» / «rejected» / no state.
      const st = step3ParseState(f.plan_state_json);
      const offset = st && st.mode === "page" ? st.offset : 0;
      const r = cbStep3PageReply(f, customerId, offset);
      return r.plan2?.state.mode === "end" && offset > 0 ? cbStep3PageReply(f, customerId, 0) : r;
    }
    const plans = cbTop3Plans(customerId);
    const card = plans.map((p) => p.label).join("\n");
    return { text: head(3) + CB_TEXTS.plans, keyboard: "cb_back", card };
  }
  if (f.step <= 4) {
    const docs = docsOf(f);
    const list = cbSyncFromFile(docs.length ? docs : cbDocList().map((name) => ({ name, sent: false })), customerId, f.plan_id);
    const synced = JSON.stringify(list); if (synced !== f.docs_json) { f.docs_json = synced; }
    const cur = list.find((d) => !d.sent) ?? list[list.length - 1];
    const fromFile = list.filter((d) => (d as CbDoc).fromFile).map((d) => d.name);
    if (list.length && list.every((d) => d.sent)) {
      // t1055u: everything the plan needs is already on the customer's profile → skip the documents step
      f.step = 5; f.wait_kind = null; saveFiling(f, nowIso());
      return { text: head(5) + (fromFile.length ? CB_TEXTS.docsAllOnFile(fromFile.join("، ")) + "\n" : "") + CB_TEXTS.review, keyboard: "cb_back", buttons: [CB_BTNS.confirm, CB_BTNS.cancel] };
    }
    const ret = list.find((d) => !d.sent && (d as CbDoc).returned) as CbDoc | undefined;
    const ask = ret ? CB_TEXTS.docReturned(ret.name, ret.reason ?? null) : CB_TEXTS.docs(cur.name);
    return { text: head(4) + ask + (fromFile.length ? "\n" + CB_TEXTS.docsOnFile(fromFile.join("، ")) : ""), keyboard: "cb_docs" };
  }
  if (f.step === 5) return { text: head(5) + CB_TEXTS.review, keyboard: "cb_back", buttons: [CB_BTNS.confirm, CB_BTNS.cancel] };
  if (f.step === 6 && !f.application_id) return { text: head(6) + CB_TEXTS.feeWait, keyboard: "cb_back", wait: { title: CB_TEXTS.waitFee, next: CB_TEXTS.feeWaitNext }, extras: [CB_TEXTS.feeHint], buttons: [CB_BTNS.expert] };
  if (f.step >= 7) {
    if (f.contract_status === "signed") return { text: head(7) + CB_TEXTS.contractSigned, keyboard: "cb_menu" };
    return { text: head(7) + CB_TEXTS.contractPending, keyboard: "cb_back", wait: { title: CB_TEXTS.waitSign, next: CB_TEXTS.contractPendingNext } };
  }
  return { text: CB_TEXTS.resume, keyboard: "cb_back", buttons: [CB_BTNS.resume, CB_BTNS.cancel] };
}

function trackReplies(customerId: number): CbReply[] {
  const cases = cbListCasesForCustomer(customerId);
  if (!cases.length) return [{ text: CB_TEXTS.filesNone, keyboard: "cb_back", buttons: [CB_BTNS.apply] }];
  if (cases.length === 1) return [{ text: cbFormatCaseCard(cases[0]), keyboard: "cb_back", buttons: [CB_BTNS.details] }];
  return [{ text: CB_TEXTS.filesMany, keyboard: "cb_back" }, ...cases.map((c) => ({ text: cbFormatCaseCard(c), keyboard: "cb_back" as const, buttons: [CB_BTNS.details] }))];
}

export type InboundCtx = {
  chat: ChatRow;
  bot: BotRow;
  customerId: number | null;
  customerName: string | null;
  text: string;
  hasPhoto?: boolean;
  // injectable services for tests
  identityFn?: (nationalId: string, birth: string) => Promise<"ok" | "wait" | "fail">;
  /** t1068: Shahkar national-ID ↔ mobile match. "error" = the provider could not answer (never shown to the customer as a mismatch). */
  shahkarFn?: (nationalId: string, mobile: string) => Promise<"match" | "mismatch" | "error">;
  /** Starts the credit inquiry for this national ID + mobile; "otp" only when the provider really accepted it (the SMS is sent by the provider). */
  creditStartFn?: (p: { nationalId: string; mobile: string }) => Promise<"otp" | "fail">;
  /** "wrong" = the code was rejected but the request is still open (the customer may retry); "fail" = the request is over. */
  creditValidateFn?: (code: string) => Promise<"ok" | "wrong" | "fail">;
  creditResendFn?: () => Promise<"sent" | "fail">;
  /** t1250: refresh the customer's credit check once (fetch the report if the provider has it). Absent → old behaviour. */
  creditRefreshFn?: () => Promise<"ready" | "pending" | "failed" | "none">;
  contractPath?: ContractPath;
  aiFetch?: ChatCompletionsFn;
  at?: string;
};

function send(ctx: InboundCtx, r: CbReply) {
  const parts = [r.text, ...(r.extras ?? [])];
  if (r.wait) parts.splice(1, 0, `${r.wait.title}\n${r.wait.next}`);
  if (r.card) parts.push(r.card);
  let queued = false;
  for (let i = 0; i < parts.length; i++) {
    if (cbQueueText(ctx.chat, ctx.bot, parts[i], i === parts.length - 1 ? r.keyboard : null, ctx.at) != null) queued = true;
  }
  // t1146: remember the step-3 page the customer is now looking at (written only when the page was really queued).
  if (r.plan2 && queued) executeChanges("UPDATE customer_bale_filings SET plan_state_json=? WHERE id=?", [JSON.stringify(r.plan2.state), r.plan2.filingId]);
  return r;
}

const _pendingInbound: InboundCtx[] = [];
export function cbEnqueueInbound(ctx: InboundCtx) { _pendingInbound.push(ctx); }
export async function cbDrainInbound(): Promise<void> {
  const jobs = _pendingInbound.splice(0);
  for (const j of jobs) await cbHandleInbound(j);
}

/** t1165: a button typed by hand (digits / ZWNJ / spaces folded) counts as the button. */
function isBtn(t: string, button: string): boolean {
  return t === button || step3IsButton(t, button);
}

export const CB_START_RE = /^\/start(?:@[A-Za-z0-9_]+)?(?:[\s_]\S*)?$/i;

export async function cbHandleInbound(ctx: InboundCtx): Promise<CbReply | null> {
  ensureCustomerBaleSchema();
  if (!cbAnyFlagOn()) return null;
  // t1139: drop bidi marks (LRM …) a customer may paste back with a wrapped number; ZWNJ in button labels is kept.
  const t = stripBidiMarks(ctx.text || "").trim();
  const at = ctx.at ?? nowIso();
  ctx.at = at;

  if (!ctx.customerId) return null; // number not linked yet — bale-contact owns this

  // t1057: «/start» (also «/start <token>» from a redirect link) from an already-linked customer must always show the menu again.
  // Before, it fell through every branch below and the bot stayed silent (no «پیگیری پرونده‌ی تسهیلات» / «ثبت درخواست»).
  if (CB_START_RE.test(t)) {
    return send(ctx, { text: CB_TEXTS.welcomeBack(firstName(ctx.customerName)), keyboard: "cb_menu" });
  }

  if (t === CB_TEXTS.backMenu || t === CB_BTNS.gotIt) {
    return send(ctx, { text: CB_TEXTS.welcomeBack(firstName(ctx.customerName)), keyboard: "cb_menu" });
  }

  if (t === CB_TEXTS.menuExpert || isBtn(t, CB_BTNS.expert) || isBtn(t, CB_BTNS.expertChoice)) {
    // t1165: with an open filing the expert talk also PAUSES the auto flow for this chat (no more step questions) until the customer taps «ادامه ثبت درخواست».
    const open = cbActiveFiling(ctx.chat.id);
    let detail = "گفتگو با کارشناس";
    if (open) {
      if (open.step <= 3 && !open.plan_id && (open.credit_status === "ok" || open.credit_status === "fail_continue")) {
        const b = cbStep3Block(ctx.customerId);
        if (b) detail = b === "norank" ? "گفتگو با کارشناس — رتبه‌ی اعتباری خوانده نشد" : "گفتگو با کارشناس — طرح مناسبی پیدا نشد";
        else detail = "گفتگو با کارشناس — وسط ثبت درخواست";
      } else detail = "گفتگو با کارشناس — وسط ثبت درخواست";
    }
    cbOpenTask("talk_expert", { chatRow: ctx.chat.id, filingId: open?.id, customerId: ctx.customerId, ownerId: cbHandoffOwnerId(ctx.customerId, ctx.chat.owner_id), detail }, at);
    if (open) {
      executeChanges("UPDATE customer_bale_filings SET flow_pause_at=?, offer_asked_at=NULL WHERE id=?", [at, open.id]);
      cbAudit("flow_paused", ctx.chat.id, { filing: open.id, step: open.step });
      return send(ctx, { text: CB_TEXTS.talkExpertPaused, keyboard: "cb_paused" });
    }
    return send(ctx, { text: CB_TEXTS.talkExpert, keyboard: "cb_menu" });
  }

  if (t === CB_TEXTS.menuTrack) {
    if (!cbFlagOn("tracking")) return send(ctx, { text: CB_TEXTS.featureOff, keyboard: "cb_menu" });
    const replies = trackReplies(ctx.customerId);
    replies.forEach((r, i) => send(ctx, i === replies.length - 1 ? r : { ...r, keyboard: null }));
    return replies[0];
  }

  if (t === CB_BTNS.details || /^جزئیات/.test(t) || /^#\d+$/.test(t)) {
    if (!cbFlagOn("tracking")) return send(ctx, { text: CB_TEXTS.featureOff, keyboard: "cb_menu" });
    const cases = cbListCasesForCustomer(ctx.customerId);
    const one = t.startsWith("#") ? cases.find((c) => c.id === Number(t.slice(1))) : cases[0];
    if (!one) return send(ctx, { text: CB_TEXTS.filesNone, keyboard: "cb_back", buttons: [CB_BTNS.apply] });
    return send(ctx, { text: cbFormatCaseCard(one) + "\n" + CB_TEXTS.fileDetailHint, keyboard: "cb_back", buttons: [CB_BTNS.resume, CB_BTNS.expert] });
  }

  /* ---- AI ---- */
  if (t === CB_TEXTS.menuAi) {
    if (!cbAiLiveFor(ctx.bot)) return send(ctx, { text: CB_TEXTS.featureOff, keyboard: "cb_menu" });
    cbSetAiMode(ctx.chat.id, true);
    return send(ctx, { text: "سؤال خود را بنویسید. پاسخ از پایگاه دانش است و نرخ یا وعده‌ی تصویب داده نمی‌شود.", keyboard: "cb_back" });
  }

  const filing = cbActiveFiling(ctx.chat.id);
  const inAi = cbAiLiveFor(ctx.bot) && !filing && t && t !== CB_TEXTS.menuApply && t !== CB_BTNS.apply && t !== CB_BTNS.resume
    && t !== CB_BTNS.cancel && t !== CB_BTNS.cancelYes && t !== CB_BTNS.confirm && t !== CB_BTNS.sendCode
    && t !== CB_BTNS.later && t !== CB_TEXTS.backMenu;

  // If user is mid-filing, text is for the wizard, not AI — except "پرسش"
  const mid = !!filing && filing.cancelled === 0;

  if (cbAiLiveFor(ctx.bot) && !mid && t && t !== CB_TEXTS.menuTrack && t !== CB_TEXTS.menuApply && t !== CB_TEXTS.menuExpert
      && t !== CB_BTNS.apply && t !== CB_BTNS.details && t !== CB_BTNS.resume && t.length > 1
      && (cbAiMode(ctx.chat.id) || t === CB_TEXTS.menuAi || looksLikeQuestion(t))) {
    if (t === CB_TEXTS.menuAi) { /* already handled */ }
    else return await handleAi(ctx, t);
  }

  /* ---- filing ---- */
  if (t === CB_TEXTS.menuApply || t === CB_BTNS.apply || t === CB_BTNS.resume || isBtn(t, CB_BTNS.continueApply) || isMetaKycTrigger(t)) {
    if (!cbFlagOn("filing")) return send(ctx, { text: CB_TEXTS.featureOff, keyboard: "cb_menu" });
    // WhatsApp & Instagram ONLY: collect mobile, national ID, birth date & credit OTP via secure web wizard link
    const _plat = botPlatform(ctx.bot);
    if (isMetaPlatform(_plat) && (!filing || filing.cancelled !== 0 || filing.step <= 2)) {
      const session = createMetaKycSession({
        platform: _plat as "whatsapp" | "instagram",
        chatId: String((ctx.chat as any).chat_id ?? ""),
        chatRow: ctx.chat.id,
        botId: ctx.bot.id,
        customerId: ctx.customerId,
        at,
      });
      return send(ctx, {
        text: metaKycPromptText(_plat as "whatsapp" | "instagram"),
        keyboard: META_KYC_KB_PREFIX + session.token,
      });
    }
    const f = cbStartOrResumeFiling(ctx.chat, ctx.customerId as number, cbAssignedSalespersonId(ctx.customerId) ?? (ctx.chat.owner_id && ctx.chat.owner_id > 0 ? ctx.chat.owner_id : null), at);
    // t1165: the customer (not the bot) restarts the auto flow: pause + open question are cleared, the current step is asked again once.
    if (filing && (f.flow_pause_at || f.offer_asked_at)) {
      executeChanges("UPDATE customer_bale_filings SET flow_pause_at=NULL, offer_asked_at=NULL WHERE id=?", [f.id]);
      f.flow_pause_at = null; f.offer_asked_at = null;
      cbAudit("flow_resumed", ctx.chat.id, { filing: f.id, step: f.step });
      if (isBtn(t, CB_BTNS.continueApply)) { cbQueueText(ctx.chat, ctx.bot, CB_TEXTS.flowResumed, null, at); return send(ctx, filingPrompt(f, ctx.customerId as number)); }
    }
    if (isBtn(t, CB_BTNS.continueApply)) return send(ctx, filingPrompt(f, ctx.customerId as number));
    if (t === CB_BTNS.resume && filing) return send(ctx, filingPrompt(f, ctx.customerId as number));
    if (filing && t !== CB_BTNS.resume) {
      const docs = docsOf(f);
      const cur = (docs.find((d) => !d.sent)?.name) || STEPS[f.step - 1];
      cbQueueText(ctx.chat, ctx.bot, CB_TEXTS.resume, null, at);
      const extra = f.step === 4 ? `ارسال «${cur}»` : STEPS[f.step - 1];
      cbQueueText(ctx.chat, ctx.bot, stepLine(f.step) + "\n" + CB_TEXTS.resumeStep(f.step, STEPS[f.step - 1], extra), "cb_back", at);
      return { text: CB_TEXTS.resume, keyboard: "cb_back", buttons: [CB_BTNS.resume, CB_BTNS.cancel] };
    }
    return send(ctx, filingPrompt(f, ctx.customerId));
  }

  if (t === CB_BTNS.cancel) {
    return send(ctx, { text: CB_TEXTS.cancelAsk, keyboard: "cb_back", buttons: [CB_BTNS.cancelYes, CB_BTNS.resume] });
  }
  if (t === CB_BTNS.cancelYes && filing) {
    cbCancelFiling(filing, at);
    return send(ctx, { text: CB_TEXTS.welcomeBack(firstName(ctx.customerName)), keyboard: "cb_menu" });
  }

  if (mid && cbFlagOn("filing") && filing) {
    return await handleFilingInput(ctx, filing, t);
  }

  return null;
}

const aiModeChats = new Set<number>();
function cbAiMode(chatRow: number) { return aiModeChats.has(chatRow); }
export function cbSetAiMode(chatRow: number, on: boolean) { if (on) aiModeChats.add(chatRow); else aiModeChats.delete(chatRow); }

function looksLikeQuestion(t: string) {
  return /[؟?]|چقدر|چیست|چطور|مدارک|ثبت درخواست|وام|تسهیلات/.test(t) && t.length >= 6;
}

async function handleAi(ctx: InboundCtx, question: string): Promise<CbReply> {
  cbSetAiMode(ctx.chat.id, true);
  if (cbAiFailed(ctx.chat.id)) {
    // already handed off once — stay with expert, don't call models again
    return send(ctx, { text: CB_TEXTS.aiHandoffBody, keyboard: "cb_back", wait: { title: CB_TEXTS.waitExpert, next: CB_TEXTS.aiHandoffNext } });
  }
  const r = await cbAnswerAi(question, { fetchFn: ctx.aiFetch });
  const body = (r.kind === "answer" ? r.text : r.text);
  const labeled = `${CB_TEXTS.aiLabel}\n${body}`;
  if (r.kind === "handoff") {
    cbRecordAiTurn(ctx.chat.id, true, ctx.at);
    cbCreateHandoff({
      chatRow: ctx.chat.id, customerId: ctx.customerId ?? undefined, ownerId: cbHandoffOwnerId(ctx.customerId, ctx.chat.owner_id),
      question, answer: body, reason: r.reason,
    }, ctx.at);
    cbOpenTask("ai_handoff", { chatRow: ctx.chat.id, customerId: ctx.customerId ?? undefined, ownerId: cbHandoffOwnerId(ctx.customerId, ctx.chat.owner_id), detail: question }, ctx.at);
    return send(ctx, { text: labeled, keyboard: "cb_back", wait: { title: CB_TEXTS.waitExpert, next: CB_TEXTS.aiHandoffNext } });
  }
  cbRecordAiTurn(ctx.chat.id, false, ctx.at);
  return send(ctx, { text: labeled, keyboard: "cb_back", buttons: [CB_BTNS.gotIt, CB_BTNS.expert] });
}


async function applyIdentityResult(ctx: InboundCtx, f: FilingRow, customerId: number, at: string, nid: string, birth: string): Promise<CbReply> {
  const res = ctx.identityFn ? await ctx.identityFn(nid, birth) : "wait";
  if (res === "ok") {
    f.identity_status = "ok"; f.step = 2; f.wait_kind = null;
    setIdentityDraft(f, null);
    patchCreditDraft(f, { nid, sub: undefined });
    saveFiling(f, at);
    return send(ctx, filingPrompt(f, customerId));
  }
  f.identity_status = "wait"; f.wait_kind = "identity";
  saveFiling(f, at);
  cbOpenTask("identity_manual", { chatRow: ctx.chat.id, filingId: f.id, customerId, ownerId: cbHandoffOwnerId(customerId, ctx.chat.owner_id) }, at);
  return send(ctx, filingPrompt(f, customerId));
}

function goConfirm(f: FilingRow, birth: JalaliDate, nid: string): IdentityDraft {
  return { nid, birth: birth.jalali, year: birth.year, month: birth.month, day: birth.day, sub: "confirm" };
}

async function handleIdentitySteps(ctx: InboundCtx, f: FilingRow, t: string): Promise<CbReply> {
  const at = ctx.at!;
  const customerId = ctx.customerId!;
  const head = () => identityStepsPrompt(f);
  if (t === CB_BTNS.continue) return send(ctx, head());

  const draft = identityDraft(f);

  if (draft.sub === "confirm" && draft.nid && draft.birth) {
    if (isYes(t)) return await applyIdentityResult(ctx, f, customerId, at, draft.nid, draft.birth);
    if (isNo(t)) {
      setIdentityDraft(f, { nid: draft.nid, sub: "birth" });
      saveFiling(f, at);
      return send(ctx, identityStepsPrompt(f));
    }
    // A new date (or both) replaces the pending confirmation.
  }

  const extracted = extractIdentity(t);
  let nid = draft.nid;
  if (extracted.nid) nid = extracted.nid;

  if (extracted.birth && nid) {
    setIdentityDraft(f, goConfirm(f, extracted.birth, nid));
    saveFiling(f, at);
    return send(ctx, identityStepsPrompt(f));
  }

  if (!draft.nid && !extracted.nid) {
    const retry = extracted.nidReason === "checksum" ? CB_IDENTITY_STEPS_TEXTS.retryNidChecksum : CB_IDENTITY_STEPS_TEXTS.retryNid;
    return send(ctx, { text: stepLine(1) + "\n" + retry, keyboard: "cb_identity" });
  }

  if (extracted.nid && !extracted.birth) {
    setIdentityDraft(f, { nid: extracted.nid, sub: "birth" });
    saveFiling(f, at);
    // If they only sent a date-less nid while we already had a confirm pending, just ask the date again.
    if (extracted.birthReason === "range") {
      return send(ctx, { text: stepLine(1) + "\n" + CB_IDENTITY_STEPS_TEXTS.retryBirthRange, keyboard: "cb_identity" });
    }
    return send(ctx, identityStepsPrompt(f));
  }

  if (nid && !extracted.birth) {
    const retry = extracted.birthReason === "range" ? CB_IDENTITY_STEPS_TEXTS.retryBirthRange : CB_IDENTITY_STEPS_TEXTS.retryBirth;
    if (extracted.nid && extracted.nid !== draft.nid) {
      setIdentityDraft(f, { nid: extracted.nid, sub: "birth" });
      saveFiling(f, at);
    }
    return send(ctx, { text: stepLine(1) + "\n" + retry, keyboard: "cb_identity" });
  }

  return send(ctx, identityStepsPrompt(f));
}

/* ---------------- t1068: credit step ---------------- */

function creditFailed(ctx: InboundCtx, f: FilingRow, customerId: number, at: string): CbReply {
  f.credit_status = "fail"; f.wait_kind = "credit_fail"; saveFiling(f, at);
  cbOpenTask("credit_fail", { chatRow: ctx.chat.id, filingId: f.id, customerId, ownerId: cbHandoffOwnerId(customerId, ctx.chat.owner_id) }, at);
  return send(ctx, filingPrompt(f, customerId));
}

/** Back to step 1 for a new national ID: it must be re-checked against the birth date (the identity check was for the old one). The mobile edit is kept. */
function creditBackToNid(ctx: InboundCtx, f: FilingRow, customerId: number, at: string, intro: string): CbReply {
  f.step = 1; f.identity_status = null; f.wait_kind = null; f.credit_status = null;
  setIdentityDraft(f, { sub: "nid" });
  patchCreditDraft(f, { nid: undefined, sub: undefined, wrong: 0 });
  saveFiling(f, at);
  const p = identityStepsPrompt(f);
  return send(ctx, { text: p.text, keyboard: p.keyboard, extras: [intro] });
}

/** Shahkar first; a mismatch is told clearly with edit options; only a match sends the OTP. */
async function creditShahkarThenOtp(ctx: InboundCtx, f: FilingRow, customerId: number, at: string): Promise<CbReply> {
  const nid = creditNid(f, customerId);
  if (!nid) return creditBackToNid(ctx, f, customerId, at, CB_TEXTS.creditNeedNid);
  const mobile = creditMobile(f, customerId);
  if (!mobile) {
    patchCreditDraft(f, { sub: "mobile" }); f.wait_kind = null; saveFiling(f, at);
    return send(ctx, { text: stepLine(2) + "\n" + CB_TEXTS.creditAskMobile, keyboard: "cb_back" });
  }
  const d = creditDraft(f);
  if ((d.shahkar ?? 0) >= CB_SHAHKAR_MAX) { cbAudit("credit_shahkar_cap", ctx.chat.id, { filing: f.id }); return creditFailed(ctx, f, customerId, at); }
  patchCreditDraft(f, { nid, mobile, sub: undefined, shahkar: (d.shahkar ?? 0) + 1 });
  let sh: "match" | "mismatch" | "error" = "error";
  try { if (ctx.shahkarFn) sh = await ctx.shahkarFn(nid, mobile); } catch { sh = "error"; }
  cbAudit("credit_shahkar", ctx.chat.id, { filing: f.id, result: sh });
  if (sh === "mismatch") {
    f.wait_kind = null; f.credit_status = null; saveFiling(f, at);
    return send(ctx, { text: stepLine(2) + "\n" + CB_TEXTS.creditMismatch(cbMaskMobile(mobile)), keyboard: "cb_credit_mismatch", buttons: [CB_BTNS.editMobile, CB_BTNS.editNid] });
  }
  if (sh !== "match") return creditFailed(ctx, f, customerId, at);
  let start: "otp" | "fail" = "fail";
  try { if (ctx.creditStartFn) start = await ctx.creditStartFn({ nationalId: nid, mobile }); } catch { start = "fail"; }
  cbAudit("credit_otp_start", ctx.chat.id, { filing: f.id, result: start });
  if (start !== "otp") return creditFailed(ctx, f, customerId, at);
  f.wait_kind = "credit_otp"; f.credit_status = null;
  patchCreditDraft(f, { wrong: 0, resent: 0, sentAt: at });
  saveFiling(f, at);
  const p = filingPrompt(f, customerId);
  return send(ctx, { ...p, text: stepLine(2) + "\n" + CB_TEXTS.creditShahkarOk, extras: [CB_TEXTS.creditOtp, ...(p.extras ?? [])] });
}

async function creditResend(ctx: InboundCtx, f: FilingRow, customerId: number, at: string): Promise<CbReply> {
  const d = creditDraft(f);
  const age = d.sentAt ? Date.parse(at) - Date.parse(d.sentAt) : Infinity;
  if (Number.isFinite(age) && age >= 0 && age < CB_OTP_RESEND_COOLDOWN_MS) {
    return send(ctx, { text: stepLine(2) + "\n" + CB_TEXTS.creditResendWait, keyboard: "cb_otp" });
  }
  if ((d.resent ?? 0) >= CB_OTP_RESEND_MAX) return creditFailed(ctx, f, customerId, at);
  let r: "sent" | "fail" = "fail";
  try { if (ctx.creditResendFn) r = await ctx.creditResendFn(); } catch { r = "fail"; }
  cbAudit("credit_otp_resend", ctx.chat.id, { filing: f.id, result: r });
  if (r !== "sent") return creditFailed(ctx, f, customerId, at);
  patchCreditDraft(f, { resent: (d.resent ?? 0) + 1, sentAt: at }); saveFiling(f, at);
  return send(ctx, { text: stepLine(2) + "\n" + CB_TEXTS.creditResent, keyboard: "cb_otp", extras: [CB_TEXTS.creditOtpTo(cbMaskMobile(creditMobile(f, customerId)))] });
}

async function handleCreditStep(ctx: InboundCtx, f: FilingRow, t: string): Promise<CbReply | null> {
  const at = ctx.at!;
  const customerId = ctx.customerId!;
  const d = creditDraft(f);
  const isStart = t === CB_BTNS.sendCode || t.includes("موافقم");

  if (t === CB_BTNS.editNid) return creditBackToNid(ctx, f, customerId, at, CB_TEXTS.creditEditNid);
  if (t === CB_BTNS.editMobile) {
    patchCreditDraft(f, { sub: "mobile" }); f.wait_kind = null; saveFiling(f, at);
    return send(ctx, { text: stepLine(2) + "\n" + CB_TEXTS.creditAskMobile, keyboard: "cb_back" });
  }

  // waiting for a corrected mobile: validate its shape, then re-run Shahkar with it
  if (d.sub === "mobile") {
    const m = normalizeMobile(t);
    if (!m) return send(ctx, { text: stepLine(2) + "\n" + CB_TEXTS.creditInvalidMobile, keyboard: "cb_back" });
    patchCreditDraft(f, { mobile: m, sub: undefined }); saveFiling(f, at);
    return await creditShahkarThenOtp(ctx, f, customerId, at);
  }

  if (f.wait_kind === "credit_otp") {
    if (t === CB_BTNS.resendCode || isStart) return await creditResend(ctx, f, customerId, at);
    // OTP is validated but NEVER stored or echoed. A code is digits only: anything else («ثبت کد», «پیامک نیومده») is NOT sent to the provider.
    const code = normalizeDigitsFa(t).replace(/\s+/g, "");
    if (!/^\d{4,8}$/.test(code)) return send(ctx, { text: stepLine(2) + "\n" + CB_TEXTS.creditOtpFormat, keyboard: "cb_otp" });
    let res: "ok" | "wrong" | "fail" = "fail";
    try { if (ctx.creditValidateFn) res = await ctx.creditValidateFn(code); } catch { res = "fail"; }
    cbAudit("credit_otp_validate", ctx.chat.id, { filing: f.id, result: res });
    if (res === "ok") {
      f.credit_status = "ok"; f.step = 3; f.wait_kind = null; setCreditDraft(f, null); saveFiling(f, at);
      // t1250: fetch the report before judging the rating (the staff path refreshes right after validate; the bot never did).
      if (await cbAfterCreditOk(ctx, f, customerId, at)) return creditReportWaitReply();
      return send(ctx, filingPrompt(f, customerId));
    }
    if (res === "wrong") {
      const wrong = (d.wrong ?? 0) + 1;
      if (wrong < CB_OTP_WRONG_MAX) {
        patchCreditDraft(f, { wrong }); saveFiling(f, at);
        return send(ctx, { text: stepLine(2) + "\n" + CB_TEXTS.creditOtpWrong(CB_OTP_WRONG_MAX - wrong), keyboard: "cb_otp" });
      }
    }
    return creditFailed(ctx, f, customerId, at);
  }

  // a mobile typed on its own at the consent / mismatch screen is the corrected number (no need to press the edit button first)
  if ((!f.wait_kind || f.wait_kind === "credit_fail") && /^[\d۰-۹٠-٩+\s-]{10,16}$/.test(t)) {
    const m = normalizeMobile(t);
    if (m) {
      if (f.wait_kind === "credit_fail") { f.wait_kind = null; f.credit_status = null; patchCreditDraft(f, { wrong: 0, resent: 0 }); }
      patchCreditDraft(f, { mobile: m, sub: undefined }); saveFiling(f, at);
      return await creditShahkarThenOtp(ctx, f, customerId, at);
    }
  }

  if (isStart) {
    if (f.wait_kind === "credit_fail") { f.wait_kind = null; f.credit_status = null; patchCreditDraft(f, { wrong: 0, resent: 0 }); }
    return await creditShahkarThenOtp(ctx, f, customerId, at);
  }
  return null;
}

/* ---------------- t991: never re-send an unchanged step prompt for free text ---------------- */

/** A step prompt (e.g. «مرحله ۲ از ۷ — اعتبارسنجی») is sent when the filing enters or is resumed at that step.
 *  Free text that is not a wizard action (an expert is talking to the customer, small talk, a voice note) must
 *  not make the bot paste the same prompt again. The prompt is still repeated once after this quiet period,
 *  so a customer who comes back days later is guided once, not on every message. */
export const CB_STEP_PROMPT_COOLDOWN_MS = 12 * 60 * 60 * 1000;

/** True when `r` is the exact step prompt the bot already sent in this chat, no wizard state has changed since
 *  (the text is derived from the state), and either an expert wrote after it or it is still inside the cooldown. */
export function cbStepPromptAlreadySent(chat: { id: number }, r: { text: string }, at: string): boolean {
  const text = faDigits(r.text);
  const last = queryRow(
    `SELECT id, text, created_at FROM bale_bot_messages
      WHERE chat_row=? AND dir='out' AND author_user_id IS NULL AND (text LIKE 'مرحله % از ۷%' OR text LIKE ?)
      ORDER BY id DESC LIMIT 1`,
    // t1165: the final-approval wait prompt has no «مرحله n از ۷» line, so it was never recognised as «already sent» and was pasted on every message
    [chat.id, faDigits(CB_TEXTS.adminWait) + "%"],
  ) as { id: number; text: string; created_at: string } | undefined;
  if (!last || last.text !== text) return false;
  const expert = queryRow(
    "SELECT id FROM bale_bot_messages WHERE chat_row=? AND dir='out' AND author_user_id IS NOT NULL AND id>? LIMIT 1",
    [chat.id, last.id],
  );
  if (expert) return true;
  const age = Date.parse(at) - Date.parse(last.created_at);
  return Number.isFinite(age) && age >= 0 && age < CB_STEP_PROMPT_COOLDOWN_MS;
}

/** Reply to free text with the current step prompt, once per step (see cbStepPromptAlreadySent). */
function sendPromptOnce(ctx: InboundCtx, f: FilingRow, customerId: number): CbReply | null {
  const r = filingPrompt(f, customerId);
  if (cbStepPromptAlreadySent(ctx.chat, r, ctx.at ?? nowIso())) {
    cbAudit("step_prompt_suppressed", ctx.chat.id, { filing: f.id, step: f.step, wait_kind: f.wait_kind });
    return null;
  }
  return send(ctx, r);
}

/** t1146: customer input at step 3 with the v2 list (text only; photos / empty text keep the classic path). */
async function handleStep3V2(ctx: InboundCtx, f: FilingRow, t: string): Promise<CbReply | null> {
  const at = ctx.at!;
  const customerId = ctx.customerId!;
  const st = step3ParseState(f.plan_state_json);
  // No list was shown with the new buttons yet (e.g. the flag was turned on mid-way), or the customer left via «هیچ‌کدوم رو نمی‌خوام»: show the list again.
  if (!st || st.mode === "rejected") return sendPromptOnce(ctx, f, customerId);
  const kb = (): CbKeyboard => (st.mode === "end" ? step3KeyboardKey([], false) : step3KeyboardKey(st.shown.map((o) => step3Display(o)), true)) as CbKeyboard;

  if (step3IsButton(t, STEP3_V2_TEXTS.btnNone)) {
    // Not a cancel: the filing / request stays open; the expert sees «طرح رد شد» in the customer's Bale timeline.
    cbQueueSys(ctx.chat, STEP3_V2_TEXTS.rejectEvent, at);
    return send(ctx, { text: STEP3_V2_TEXTS.rejected, keyboard: "cb_menu", plan2: { filingId: f.id, state: { v: 2, mode: "rejected", offset: st.offset, shown: [] } } });
  }
  if (step3IsButton(t, STEP3_V2_TEXTS.btnMore)) {
    return send(ctx, cbStep3PageReply(f, customerId, st.offset + STEP3_V2_PAGE_SIZE));
  }
  if (t === CB_BTNS.otherPlan) return send(ctx, filingPrompt(f, customerId));

  const pick = st.mode === "page" ? step3MatchTyped(st.shown, t) : null;
  if (!pick) return send(ctx, { text: STEP3_V2_TEXTS.pressButton, keyboard: kb() });

  // The plan must still be offered (active); otherwise the list is refreshed instead of recording a stale choice.
  if (!cbStep3Offers(customerId).some((o) => o.id === pick.id && o.months === pick.months)) return send(ctx, cbStep3PageReply(f, customerId, 0));
  const open = cbOpenSamePlan(customerId, pick.id);
  if (open) {
    return send(ctx, { text: stepLine(3) + "\n" + CB_TEXTS.samePlanHead + "\n" + CB_TEXTS.samePlan(open), keyboard: kb(), buttons: [CB_BTNS.otherPlan, CB_BTNS.viewFile] });
  }
  f.plan_id = pick.id; f.step = 4; f.docs_json = JSON.stringify(cbDocList().map((name) => ({ name, sent: false }))); f.doc_index = 0;
  saveFiling(f, at);
  executeChanges("UPDATE customer_bale_filings SET plan_term_months=?, plan_state_json=NULL WHERE id=?", [pick.months, f.id]);
  f.plan_term_months = pick.months; f.plan_state_json = null;
  try { shOnPlanLinked(customerId, pick.id, new Date(), { chatRow: ctx.chat.id, botId: ctx.bot.id }); } catch { /* social-hub off or unread */ }
  send(ctx, { text: step3SelectedText(pick), keyboard: null });
  return send(ctx, filingPrompt(f, customerId));
}

/* ---------------- t1165: stop re-asking the step question ---------------- */

/** An expert (a staff user) wrote in this chat within this window and no bot message came after it → the expert is talking to the customer. */
export const CB_EXPERT_ACTIVE_MS = 24 * 60 * 60 * 1000;
/** «ادامه با کارشناس» pauses the auto flow; it ends when the customer taps «ادامه ثبت درخواست», or after this long. */
export const CB_PAUSE_MAX_MS = 48 * 60 * 60 * 1000;

export function cbExpertActiveInChat(chatRow: number, at: string): boolean {
  const last = queryRow(
    "SELECT author_user_id, created_at FROM bale_bot_messages WHERE chat_row=? AND dir='out' AND COALESCE(status,'')<>'failed' ORDER BY id DESC LIMIT 1",
    [chatRow],
  ) as { author_user_id: number | null; created_at: string } | undefined;
  if (!last || last.author_user_id == null) return false;
  const age = Date.parse(at) - Date.parse(last.created_at);
  return !Number.isFinite(age) || age < CB_EXPERT_ACTIVE_MS;
}

/** The steps where the bot waits for the customer's own input (identity, credit, plan, documents, review). Waits for an expert (and steps 6–7) keep the t991 once-per-prompt rule. */
function interactiveKind(f: FilingRow): "identity" | "credit" | "plans" | "docs" | "review" | null {
  if (f.wait_kind && f.wait_kind !== "credit_otp") return null;
  if (f.step <= 1 && f.identity_status !== "ok") return "identity";
  if (f.step <= 2 && f.identity_status === "ok" && f.credit_status !== "ok") return "credit";
  if (f.step <= 3 && !f.plan_id && (f.credit_status === "ok" || f.credit_status === "fail_continue")) return "plans";
  if (f.step === 4) return "docs";
  if (f.step === 5 && !f.wait_kind) return "review";
  return null;
}

const hasDigit = (t: string) => /\d/.test(normalizeDigitsFa(t));

/** True when the text is an attempt at what this step asks for (even a wrong one, which the step answers with its own retry hint). */
function relatedToStep(ctx: InboundCtx, f: FilingRow, t: string, kind: NonNullable<ReturnType<typeof interactiveKind>>): boolean {
  const customerId = ctx.customerId!;
  if (kind === "docs") return !!ctx.hasPhoto || t === CB_BTNS.sendPhoto || t === CB_BTNS.replace;
  if (!t) return false;
  if (kind === "review") return t === CB_BTNS.confirm;
  if (kind === "identity") {
    if (t === CB_BTNS.continue) return true;
    if (!cbIdentityStepsOn()) return /\d{10}\s+\d{4}/.test(normalizeDigitsFa(t));
    const d = identityDraft(f);
    if (d.sub === "confirm" && (isYes(t) || isNo(t))) return true;
    return hasDigit(t);
  }
  if (kind === "credit") {
    if (t === CB_BTNS.sendCode || t.includes("موافقم") || t === CB_BTNS.editNid || t === CB_BTNS.editMobile || t === CB_BTNS.resendCode) return true;
    // the one-time code (4–8 digits), a corrected mobile, or — while a new mobile is awaited — any digits; other text is never an answer
    const digits = normalizeDigitsFa(t).replace(/\s+/g, "");
    if (f.wait_kind === "credit_otp") return /^\d+$/.test(digits);
    if (creditDraft(f).sub === "mobile") return hasDigit(t);
    return /^[\d۰-۹٠-٩+\s-]{10,16}$/.test(t);
  }
  // plans
  if (isBtn(t, CB_BTNS.recheck)) return true;
  if (cbStep3Block(customerId)) return false; // nothing else is an answer while there is no list
  if (t === CB_BTNS.otherPlan) return true;
  if (cbStep3V2On()) {
    const st = step3ParseState(f.plan_state_json);
    if (!st) return true; // the list with the new buttons was never shown (flag turned on mid-way): the list is shown again
    if (step3IsButton(t, STEP3_V2_TEXTS.btnNone) || step3IsButton(t, STEP3_V2_TEXTS.btnMore)) return true;
    if (st.mode === "page" && step3MatchTyped(st.shown, t)) return true;
    // a try at choosing (the list is numbered; or a plan name that is ambiguous / not on this page): the step answers it with «لطفاً یکی از دکمه‌ها را بزنید»
    const n = Number(normalizeDigitsFa(t.trim()));
    if (st.mode === "page" && Number.isInteger(n) && n >= 1 && n <= st.shown.length) return true;
    const k = step3NameKey(t);
    return !!k && cbStep3Offers(customerId).some((o) => { const nk = step3NameKey(o.label); return k === nk || k.startsWith(nk); });
  }
  return cbTop3Plans(customerId).some((p) => t.includes(p.label) || t === String(p.id) || t.includes(p.bankName));
}

/** undefined = carry on with the step; null = the bot stays quiet; a reply = the one question the bot asks. */
function flowGate(ctx: InboundCtx, f: FilingRow, t: string): CbReply | null | undefined {
  const at = ctx.at!;
  if (f.flow_pause_at) {
    const age = Date.parse(at) - Date.parse(f.flow_pause_at);
    if (!Number.isFinite(age) || age < CB_PAUSE_MAX_MS) {
      cbAudit("flow_paused_silent", ctx.chat.id, { filing: f.id, step: f.step });
      return null; // the customer chose the expert: no step question, no retry hint
    }
    executeChanges("UPDATE customer_bale_filings SET flow_pause_at=NULL WHERE id=?", [f.id]);
    f.flow_pause_at = null;
  }
  const kind = interactiveKind(f);
  if (!kind) return undefined;
  if (relatedToStep(ctx, f, t, kind)) {
    if (f.offer_asked_at) { executeChanges("UPDATE customer_bale_filings SET offer_asked_at=NULL WHERE id=?", [f.id]); f.offer_asked_at = null; }
    return undefined;
  }
  if (cbExpertActiveInChat(ctx.chat.id, at)) {
    cbAudit("expert_active_silent", ctx.chat.id, { filing: f.id, step: f.step });
    return null; // an expert is talking to the customer: no step prompt
  }
  if (f.offer_asked_at) {
    cbAudit("unrelated_silent", ctx.chat.id, { filing: f.id, step: f.step });
    return null; // already asked once; never ask again
  }
  executeChanges("UPDATE customer_bale_filings SET offer_asked_at=? WHERE id=?", [at, f.id]);
  f.offer_asked_at = at;
  cbAudit("unrelated_offer", ctx.chat.id, { filing: f.id, step: f.step });
  return send(ctx, { text: CB_TEXTS.unrelatedAsk, keyboard: "cb_unrelated", buttons: [CB_BTNS.expertChoice, CB_BTNS.continueApply] });
}

async function handleFilingInput(ctx: InboundCtx, f: FilingRow, t: string): Promise<CbReply | null> {
  const at = ctx.at!;
  const customerId = ctx.customerId!;

  const gate = flowGate(ctx, f, t);
  if (gate !== undefined) return gate;

  // t1165: step 3 with no readable rating / no plan: only «بررسی دوباره» is an action here (the expert button is handled before the filing).
  if (f.step <= 3 && !f.plan_id && (f.credit_status === "ok" || f.credit_status === "fail_continue") && isBtn(t, CB_BTNS.recheck)) {
    // t1250: «بررسی دوباره» also asks the provider for the report (e.g. filings stuck in «processing» before this fix).
    if (ctx.creditRefreshFn && !cbCustomerRank(customerId)) {
      let st = "pending";
      try { st = await ctx.creditRefreshFn(); } catch { st = "pending"; }
      cbAudit("credit_report_recheck", ctx.chat.id, { filing: f.id, result: st });
      if (!cbCustomerRank(customerId) && st === "pending") { cbMarkCreditReportWait(f, at); return send(ctx, creditReportWaitReply()); }
      if (f.wait_kind === CB_CREDIT_REPORT_WAIT) { f.wait_kind = null; saveFiling(f, at); }
    }
    return send(ctx, filingPrompt(f, customerId));
  }
  // t1250: while the report is being prepared, any other text just repeats the waiting note (no «unrelated» question).
  if (f.wait_kind === CB_CREDIT_REPORT_WAIT && !cbCustomerRank(customerId)) return send(ctx, creditReportWaitReply());

  // identity
  if (f.step <= 1 && f.identity_status !== "ok" && f.wait_kind !== "identity") {
    if (cbIdentityStepsOn()) return await handleIdentitySteps(ctx, f, t);
    const m = t.match(/(\d{10})\s+(\d{4}[\/-]?\d{1,2}[\/-]?\d{1,2})/);
    if (m && ctx.identityFn) {
      const res = await ctx.identityFn(m[1], m[2]);
      if (res === "ok") {
        f.identity_status = "ok"; f.step = 2; f.wait_kind = null;
        const legacyNid = parseNationalId(m[1]); if (legacyNid.ok) patchCreditDraft(f, { nid: legacyNid.nid });
        saveFiling(f, at);
        return send(ctx, filingPrompt(f, customerId));
      }
      f.identity_status = "wait"; f.wait_kind = "identity"; saveFiling(f, at);
      cbOpenTask("identity_manual", { chatRow: ctx.chat.id, filingId: f.id, customerId, ownerId: cbHandoffOwnerId(customerId, ctx.chat.owner_id) }, at);
      return send(ctx, filingPrompt(f, customerId));
    }
    if (t === CB_BTNS.continue) return send(ctx, filingPrompt(f, customerId));
  }

  if (f.wait_kind === "identity") return sendPromptOnce(ctx, f, customerId);

  // t1068: the credit step = Shahkar (national ID ↔ mobile) → OTP sent by the provider → code verified. See handleCreditStep.
  if (f.step <= 2 && f.identity_status === "ok" && f.credit_status !== "ok") {
    const r = await handleCreditStep(ctx, f, t);
    if (r) return r;
  }

  // t1146: step 3 v2 (flag.bale_step3_plans_v2). Flag OFF → this block is skipped and the classic step 3 below runs unchanged.
  if (f.step <= 3 && !f.plan_id && (f.credit_status === "ok" || f.credit_status === "fail_continue") && t && cbStep3V2On()) {
    return await handleStep3V2(ctx, f, t);
  }

  if (f.step <= 3 && !f.plan_id) {
    const plans = cbTop3Plans(customerId);
    const pick = plans.find((p) => t.includes(p.label) || t === String(p.id) || t.includes(p.bankName));
    if (pick) {
      const open = cbOpenSamePlan(customerId, pick.id);
      if (open) {
        return send(ctx, { text: stepLine(3) + "\n" + CB_TEXTS.samePlanHead + "\n" + CB_TEXTS.samePlan(open), keyboard: "cb_back", buttons: [CB_BTNS.otherPlan, CB_BTNS.viewFile] });
      }
      f.plan_id = pick.id; f.step = 4; f.docs_json = JSON.stringify(cbDocList().map((name) => ({ name, sent: false }))); f.doc_index = 0;
      saveFiling(f, at);
      try { shOnPlanLinked(customerId, pick.id, new Date(), { chatRow: ctx.chat.id, botId: ctx.bot.id }); } catch { /* social-hub off or unread */ }
      return send(ctx, filingPrompt(f, customerId));
    }
    if (t === CB_BTNS.otherPlan) return send(ctx, filingPrompt(f, customerId));
  }

  if (f.step === 4 && (ctx.hasPhoto || t === CB_BTNS.sendPhoto || t === CB_BTNS.replace)) {
    const docs = docsOf(f);
    const list = cbSyncFromFile(docs.length ? docs : cbDocList().map((name) => ({ name, sent: false })), customerId, f.plan_id);
    const idx = list.findIndex((d) => !d.sent);
    if (idx >= 0) {
      // t1055u: the customer sent the document an expert returned → that return is answered (the expert reviews the new photo in the chat)
      if ((list[idx] as CbDoc).returned && (list[idx] as CbDoc).key) resolveReturns(customerId, (list[idx] as CbDoc).key!, null);
      list[idx].sent = true; (list[idx] as CbDoc).returned = false;
    }
    f.docs_json = JSON.stringify(list);
    f.doc_index = list.filter((d) => d.sent).length;
    if (list.every((d) => d.sent)) {
      f.wait_kind = "docs"; f.step = 5; saveFiling(f, at);
      cbOpenTask("docs_review", { chatRow: ctx.chat.id, filingId: f.id, customerId, ownerId: cbHandoffOwnerId(customerId, ctx.chat.owner_id) }, at);
    } else saveFiling(f, at);
    return send(ctx, filingPrompt(f, customerId));
  }

  if (f.step === 5 && t === CB_BTNS.confirm) {
    f.review_ok = 1; f.step = 6; f.wait_kind = "fee"; saveFiling(f, at);
    cbOpenTask("fee_unpaid", { chatRow: ctx.chat.id, filingId: f.id, customerId, ownerId: cbHandoffOwnerId(customerId, ctx.chat.owner_id) }, at);
    return send(ctx, filingPrompt(f, customerId));
  }

  // Free text that matched no wizard action: answer with the step prompt once, not on every message (t991).
  return sendPromptOnce(ctx, f, customerId);
}

/** After filing fee is recorded on a plan/customer, create the application under the customer's salesperson. */
export function cbCreateApplicationFromFiling(f: FilingRow, at = nowIso()): number {
  if (f.application_id) return f.application_id;
  const cust = queryRow("SELECT id, salesperson_id FROM customers WHERE id=?", [f.customer_id]) as { id: number; salesperson_id: number | null } | undefined;
  const sp = cust?.salesperson_id ?? f.salesperson_id ?? null;
  const spName = sp ? ((queryRow("SELECT name FROM salespersons WHERE id=?", [sp]) as { name?: string } | undefined)?.name
    ?? (queryRow("SELECT full_name FROM users WHERE salesperson_id=?", [sp]) as { full_name?: string } | undefined)?.full_name
    ?? null) : null;
  const plan = f.plan_id ? queryRow("SELECT * FROM loan_plans WHERE id=?", [f.plan_id]) as any : null;
  const amount = plan?.principal_amount ?? 0;
  // t1146: a customer who chose a term in the v2 list gets exactly that term on the case (classic filings keep the plan's whole term list).
  const duration = f.plan_term_months ? f.plan_term_months : (plan?.installments ?? null);
  const viaNote = "ثبت از ربات " + platformLabelOfChat(f.chat_row); // t1247: «ثبت از ربات بله» unchanged for Bale chats
  const consultationId = execute(
    "INSERT INTO consultation_forms(customer_id,requested_amount,extra_notes,updated_at) VALUES(?,?,?,?)",
    [f.customer_id, amount, viaNote, at],
  );
  const cond = f.plan_id ? queryRow("SELECT * FROM loan_plan_conditions WHERE plan_id=? ORDER BY sort_order, id LIMIT 1", [f.plan_id]) : null;
  const id = execute(
    `INSERT INTO loan_applications(
      consultation_id,customer_id,requested_by_user_id,requested_by_customer_id,plan_ids,plan_id,
      requested_amount,duration_months,requested_duration_months,stage,status,plan_snapshot_json,
      condition_snapshot_json,document_requirements_snapshot_json,primary_manual_values_json,notes,
      is_pre_registration,salesperson_id_snapshot,salesperson_name_snapshot,new_case_workflow,created_at,updated_at
    ) VALUES(?,?,NULL,?,?,?,?,?,?,?,?,?,?,?,?,?,0,?,?,1,?,?)`,
    [
      consultationId, f.customer_id, f.customer_id, JSON.stringify([f.plan_id]), f.plan_id, amount, duration,
      duration, "draft", "requested", plan ? JSON.stringify(plan) : "{}", cond ? JSON.stringify(cond) : "{}",
      "[]", "{}", viaNote, sp, spName, at, at,
    ],
  );
  f.application_id = id; f.fee_paid = 1; f.wait_kind = null; f.step = 6; saveFiling(f, at);
  execute("INSERT INTO customer_bale_apps(application_id,filing_id,chat_row,customer_id,created_at) VALUES(?,?,?,?,?)",
    [id, f.id, f.chat_row, f.customer_id, at]);
  return id;
}

/** Mark fee paid (called when a charge is linked, never pays on the customer's behalf). */
export function cbOnFeePaid(filingId: number, at = nowIso()): number | null {
  const f = queryRow("SELECT * FROM customer_bale_filings WHERE id=?", [filingId]) as FilingRow | undefined;
  if (!f || f.cancelled) return null;
  f.fee_paid = 1;
  const appId = cbCreateApplicationFromFiling(f, at);
  f.step = 7;
  saveFiling(f, at);
  return appId;
}

export async function cbAdvanceContract(f: FilingRow, path: ContractPath, at = nowIso()) {
  if (!f.application_id) throw new Error("no_application");
  const r = await cbIssueContract(f.application_id, path);
  f.contract_generation_id = r.generationId;
  f.contract_status = r.status;
  f.step = 7;
  f.wait_kind = r.status === "signed" ? null : "sign";
  saveFiling(f, at);
  return r;
}

export function cbSetContractStatus(f: FilingRow, status: string, at = nowIso()) {
  f.contract_status = status;
  if (status === "signed") f.wait_kind = null;
  else f.wait_kind = "sign";
  saveFiling(f, at);
}

/** Sentinel users.id for the shared «نفیس وام» customer bot (no owner expert). */
export const CB_SHARED_BOT_USER_ID = 0;
export const CB_SHARED_BOT_NAME = "نفیس وام";
export function isSharedCustomerBot(bot: { user_id: number } | null | undefined): boolean {
  return !!bot && Number(bot.user_id) === CB_SHARED_BOT_USER_ID;
}

/** Ensure one shared bot row exists (status off, no token). Additive; does not touch expert bots. */
export function ensureSharedCustomerBot(at = nowIso()): number {
  const existing = queryRow("SELECT id FROM bale_bots WHERE user_id=?", [CB_SHARED_BOT_USER_ID]) as { id: number } | undefined;
  if (existing) return existing.id;
  return execute(
    `INSERT INTO bale_bots(user_id, bot_name, status, created_at, updated_at) VALUES(?, ?, 'off', ?, ?)`,
    [CB_SHARED_BOT_USER_ID, CB_SHARED_BOT_NAME, at, at],
  );
}

export function cbSharedBot() {
  return queryRow("SELECT * FROM bale_bots WHERE user_id=?", [CB_SHARED_BOT_USER_ID]) as any;
}

/** Admin/API view of the shared bot: never includes the token. Status is «off»
 *  unless a token is stored, even if the row was left status='on'. */
export function cbSharedBotPublic(shared = cbSharedBot()) {
  if (!shared) return null;
  const hasToken = !!shared.token_ct;
  const raw = String(shared.status || "off");
  const status = hasToken ? (raw === "err" ? "err" : "on") : "off";
  return {
    id: shared.id,
    name: shared.bot_name || CB_SHARED_BOT_NAME,
    username: shared.bot_username ?? null,
    status,
    hasToken,
    connectedAt: hasToken ? (shared.connected_at ?? null) : null,
  };
}

export function cbClearSharedBotToken(at = nowIso()): void {
  const id = ensureSharedCustomerBot(at);
  executeChanges(
    "UPDATE bale_bots SET token_ct=NULL, token_key_id=NULL, status='off', connected_at=NULL, last_error=NULL, updated_at=? WHERE id=?",
    [at, id],
  );
}

export function cbAssignedSalespersonId(customerId: number | null | undefined): number | null {
  if (!customerId) return null;
  const r = queryRow("SELECT salesperson_id FROM customers WHERE id=?", [customerId]) as { salesperson_id: number | null } | undefined;
  const sp = r?.salesperson_id;
  return sp && Number(sp) > 0 ? Number(sp) : null;
}

export function cbExpertUserIdForSalesperson(salespersonId: number | null | undefined): number | null {
  if (!salespersonId) return null;
  const u = queryRow(
    "SELECT id FROM users WHERE salesperson_id=? AND role='salesperson' AND active=1 ORDER BY id LIMIT 1",
    [salespersonId],
  ) as { id: number } | undefined;
  return u ? Number(u.id) : null;
}

/** Assigned expert for a customer, else the chat's expert owner, else null (unassigned / admin queue). */
export function cbHandoffOwnerId(customerId?: number | null, chatOwnerId?: number | null): number | null {
  // Expert bots: the chat belongs to that expert. Shared bot (owner 0) or unknown: use the assigned expert, else unassigned.
  if (chatOwnerId && Number(chatOwnerId) > 0) return Number(chatOwnerId);
  return cbExpertUserIdForSalesperson(cbAssignedSalespersonId(customerId));
}

export function cbOpenUnassignedTasks() {
  return queryRows("SELECT * FROM customer_bale_tasks WHERE owner_id IS NULL AND status='open' ORDER BY id DESC");
}

export function cbQueueSys(chat: { id: number }, text: string, at = nowIso()): number {
  return execute(
    `INSERT INTO bale_bot_messages(chat_row,dir,kind,text,status,created_at) VALUES(?,'sys','sys',?, 'sent', ?)`,
    [chat.id, text, at],
  );
}

function expertDisplayName(customerId: number | null | undefined): string | null {
  const uid = cbHandoffOwnerId(customerId, null);
  if (!uid) return null;
  const u = queryRow("SELECT full_name, username FROM users WHERE id=?", [uid]) as { full_name: string | null; username: string | null } | undefined;
  const n = (u?.full_name || u?.username || "").trim();
  return n || null;
}

/** After a number is linked: expert bots get welcome-back; the shared bot follows Armita §۶.۴ (wait, then name if assigned). */
export function cbWelcomeAfterLink(chat: ChatRow, bot: BotRow, customerName: string | null, at = nowIso()): number | null {
  if (!cbAnyFlagOn()) return null;
  if (isCompanyCustomerBot(bot)) {
    const newLead = Number((chat as any).lead_from_bale) === 1;
    const expert = expertDisplayName((chat as any).customer_id);
    if (newLead) {
      cbQueueText(chat, bot, CB_TEXTS.sharedNumberSaved, null, at);
      cbQueueText(chat, bot, CB_TEXTS.waitAssign + "\n" + CB_TEXTS.waitAssignNext, expert ? "cb_menu" : "cb_back", at);
      cbQueueSys(chat, CB_TEXTS.sharedNewLeadSys, at);
      if (expert) {
        cbQueueText(chat, bot, CB_TEXTS.sharedAssigned(expert), "cb_menu", at);
        cbQueueSys(chat, CB_TEXTS.sharedAssignedSys(expert), at);
      }
      return 1;
    }
    if (expert) cbQueueSys(chat, CB_TEXTS.sharedRoutedSys, at);
    return cbQueueText(chat, bot, CB_TEXTS.welcomeBack(firstName(customerName)), "cb_menu", at);
  }
  return cbQueueText(chat, bot, CB_TEXTS.welcomeBack(firstName(customerName)), "cb_menu", at);
}

export function cbIsFromBale(applicationId: number): boolean {
  return !!queryRow("SELECT application_id FROM customer_bale_apps WHERE application_id=?", [applicationId]);
}

export function cbFilingView(chatRow: number) {
  const f = cbActiveFiling(chatRow);
  if (!f) return null;
  const plan = f.plan_id
    ? (queryRow("SELECT bank_name FROM loan_plans WHERE id=?", [f.plan_id]) as { bank_name: string } | undefined)
    : null;
  return {
    id: f.id,
    step: f.step,
    stepTitle: STEPS[f.step - 1],
    stepLine: stepLine(f.step),
    waitKind: f.wait_kind,
    waitTitle: f.wait_kind === "fee" ? CB_TEXTS.waitFee : f.wait_kind === "sign" ? CB_TEXTS.waitSign : (f.wait_kind ? CB_TEXTS.waitExpert : null),
    planLabel: plan ? planLabelForCustomer(plan.bank_name) : null,
    applicationId: f.application_id,
    contractStatus: f.contract_status,
    identity: f.identity_status,
    credit: f.credit_status,
    docIndex: f.doc_index,
    cancelled: !!f.cancelled,
    flowPaused: !!f.flow_pause_at, // t1165
  };
}

export function cbOpenHandoff(chatRow: number) {
  return queryRow("SELECT * FROM customer_bale_handoffs WHERE chat_row=? AND claimed_at IS NULL ORDER BY id DESC LIMIT 1", [chatRow]) as any;
}

export function cbClaimHandoff(id: number, userId: number, at = nowIso()) {
  executeChanges("UPDATE customer_bale_handoffs SET claimed_by=?, claimed_at=? WHERE id=?", [userId, at, id]);
}

export function cbOpenTasksForOwner(ownerId: number) {
  return queryRows("SELECT * FROM customer_bale_tasks WHERE owner_id=? AND status='open' ORDER BY id DESC", [ownerId]);
}

export function cbKbList() {
  return queryRows("SELECT id,title,body,active,category,scope,updated_at,updated_by FROM customer_bale_kb ORDER BY id DESC, id");
}
export function cbNormalizeKbScope(raw: unknown): CbKbScope {
  const s = String(raw ?? "").trim();
  return (CB_KB_SCOPES as readonly string[]).includes(s) ? (s as CbKbScope) : CB_KB_SCOPE_ALL;
}
export function cbKbUpsert(id: number | null, title: string, body: string, active: boolean, userId: number | null, at = nowIso(), extra?: { category?: string | null; scope?: string | null }) {
  const category = String(extra?.category ?? "").trim() || "مدارک";
  const scope = cbNormalizeKbScope(extra?.scope);
  if (id) {
    executeChanges("UPDATE customer_bale_kb SET title=?, body=?, active=?, category=?, scope=?, updated_at=?, updated_by=? WHERE id=?",
      [title, body, active ? 1 : 0, category, scope, at, userId, id]);
    return id;
  }
  return execute("INSERT INTO customer_bale_kb(title,body,active,category,scope,updated_at,updated_by) VALUES(?,?,?,?,?,?,?)",
    [title, body, active ? 1 : 0, category, scope, at, userId]);
}
export function cbKbDelete(id: number): boolean {
  return executeChanges("DELETE FROM customer_bale_kb WHERE id=?", [id]) > 0;
}
export function cbKbSetActive(id: number, active: boolean, userId: number | null, at = nowIso()): boolean {
  return executeChanges("UPDATE customer_bale_kb SET active=?, updated_at=?, updated_by=? WHERE id=?", [active ? 1 : 0, at, userId, id]) > 0;
}

export function lockDownOn(): boolean {
  return setting("flag.expert_lockdown") === "1";
}
