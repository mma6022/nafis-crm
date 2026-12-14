/**
 * t1146: «مجموعه نفیس» Bale customer bot — step 3 of 7 (plan list), v2 layout, behind flag.bale_step3_plans_v2 (OFF by default).
 *
 * Each plan shows exactly three things: the name (always «طرح …»), the NET amount deposited to the customer and the repayment term.
 * Net payout = principal_amount × depositPercent% of one installment term (loan_plans.installment_terms[].depositPercent, the plan editor's
 * «واریزی به مشتری» field) computed by the same customerPayoutForPrincipal() the customer portal uses — never the nominal loan amount.
 *
 * Pure helpers only (no DB, no sends): the eligibility / ordering query stays in customer-bale.ts (shared with today's step 3).
 * Never writes loan_plans; the words «بانک» and «لندتک» never reach the customer.
 */
import { customerPayoutForPrincipal } from "./customer-application-payout";
import { ltrNumber, stripBidiMarks } from "./ltr-number";
import { withPlanPrefix } from "./plan-label";

export const STEP3_V2_FLAG = "flag.bale_step3_plans_v2";
export const STEP3_V2_PAGE_SIZE = 3;

export const STEP3_V2_TEXTS = {
  heading: "طرح‌های مناسب شما:",
  footer: "یکی از طرح‌ها را از دکمه‌های پایین انتخاب کنید.",
  btnMore: "پیشنهادهای دیگه",
  btnNone: "هیچ‌کدوم رو نمی‌خوام",
  noMore: "فعلاً طرح دیگری برای شما نداریم.",
  rejected: "باشه، طرحی انتخاب نشد. هر وقت خواستید از منو «ثبت درخواست» را بزنید.",
  pressButton: "لطفاً یکی از دکمه‌ها را بزنید",
  rejectEvent: "طرح رد شد",
} as const;

export type Step3Offer = { id: number; label: string; months: number; payout: string; /** r2: display label (button, title, confirmation) — the name, plus « NN ماهه» when the name is shared, plus « K» when name and term are both shared. */ dl?: string };
export type Step3PlanRow = { id: number; name: string | null; principal_amount: unknown; installment_terms: unknown };
export type Step3State = { v: 2; mode: "page" | "end" | "rejected"; offset: number; shown: Step3Offer[] };

const PERSIAN_DIGITS = "۰۱۲۳۴۵۶۷۸۹";
const faDigitsLocal = (v: string) => v.replace(/[0-9]/g, (d) => PERSIAN_DIGITS[Number(d)]);

/** 170000000 → «۱۷۰٬۰۰۰٬۰۰۰» (Persian digits, «٬» separator). */
/** U+066C ARABIC THOUSANDS SEPARATOR «٬» — never the Latin comma U+002C or the Arabic comma U+060C. */
export const THOUSANDS_SEP = "\u066C";
export function step3FormatToman(amount: string): string {
  return faDigitsLocal(String(amount).replace(/\B(?=(\d{3})+(?!\d))/g, THOUSANDS_SEP));
}

/** Plan name for the customer: «لندتک» / «بانک» removed, «طرح» prefix exactly once. null when nothing usable is left. */
export function step3PlanName(raw: string | null | undefined): string | null {
  let s = String(raw ?? "").replace(/لندت[کك]/g, " ").replace(/بان[کك]/g, " ");
  s = s.replace(/\(\s*\)/g, " ").replace(/\s+/g, " ").replace(/^[\s/\\\-–—|،,:؛;()]+|[\s/\\\-–—|،,:؛;(]+$/g, "").trim();
  if (!s || /^طرح$/.test(s)) return null;
  return withPlanPrefix(s);
}

/** Arabic/Persian letters, ZWNJ, spaces and digits folded, so typed text can be compared with a button. */
export function step3Normalize(s: string | null | undefined): string {
  return stripBidiMarks(String(s ?? "")).normalize("NFKC")
    .replace(/[يى]/g, "ی").replace(/ك/g, "ک").replace(/ۀ|ە/g, "ه")
    .replace(/[\u064b-\u065f\u0670\u0640]/g, "")
    .replace(/[۰-۹]/g, (d) => String(PERSIAN_DIGITS.indexOf(d))).replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)))
    .replace(/[\u200c\u200d\s]+/g, "").toLowerCase();
}

/** Comparison key of a plan name: normalised, without the «طرح» prefix (typed text matches with or without it). */
export function step3NameKey(s: string | null | undefined): string {
  const n = step3Normalize(s);
  return n.startsWith("طرح") && n.length > 3 ? n.slice(3) : n;
}

export function step3IsButton(text: string, button: string): boolean {
  return step3Normalize(text) === step3Normalize(button);
}

/** One offer per plan: the installment term with the highest net payout (ties → the shorter term). null = payout cannot be computed reliably. */
export function step3OfferFor(row: Step3PlanRow): Step3Offer | null {
  const label = step3PlanName(row.name);
  if (!label) return null;
  let terms: unknown = row.installment_terms;
  if (typeof terms === "string") { try { terms = JSON.parse(terms); } catch { return null; } }
  if (!Array.isArray(terms)) return null;
  let best: { months: number; payout: string } | null = null;
  for (const t of terms) {
    const months = Number((t as { installments?: unknown } | null)?.installments);
    if (!Number.isInteger(months) || months <= 0) continue;
    const payout = customerPayoutForPrincipal({ plan_snapshot_json: { installment_terms: row.installment_terms } }, row.principal_amount, months);
    if (payout == null || !/^[1-9]\d*$/.test(payout)) continue;
    if (!best || BigInt(payout) > BigInt(best.payout) || (BigInt(payout) === BigInt(best.payout) && months < best.months)) best = { months, payout };
  }
  return best ? { id: Number(row.id), label, months: best.months, payout: best.payout } : null;
}

/** Offers in the given (already eligibility-filtered, already ordered) row order. r2: same-name plans are NOT merged — each plan gets its own
 *  row. Only plans whose name is shared get the term in their display label («طرح ستاره آبی ۲۴ ماهه»); when two same-name plans also share
 *  the term, a further number is added in list order («طرح ستاره آبی ۲۴ ماهه ۱»). Plans without a computable net are skipped. */
export function step3BuildOffers(rows: Step3PlanRow[]): Step3Offer[] {
  const out: Step3Offer[] = [];
  for (const r of rows) { const o = step3OfferFor(r); if (o) out.push(o); }
  const nameCount = new Map<string, number>();
  const termCount = new Map<string, number>();
  for (const o of out) {
    const n = step3NameKey(o.label);
    nameCount.set(n, (nameCount.get(n) ?? 0) + 1);
    termCount.set(`${n}|${o.months}`, (termCount.get(`${n}|${o.months}`) ?? 0) + 1);
  }
  const seenTerm = new Map<string, number>();
  for (const o of out) {
    const n = step3NameKey(o.label);
    if ((nameCount.get(n) ?? 0) < 2) { o.dl = o.label; continue; }
    const tk = `${n}|${o.months}`;
    let dl = `${o.label} ${faDigitsLocal(String(o.months))} ماهه`;
    if ((termCount.get(tk) ?? 0) > 1) {
      const k = (seenTerm.get(tk) ?? 0) + 1;
      seenTerm.set(tk, k);
      dl += ` ${faDigitsLocal(String(k))}`;
    }
    o.dl = dl;
  }
  return out;
}

/** Display label of an offer (states saved by the first version have no dl → the plain name). */
export const step3Display = (o: Step3Offer): string => o.dl ?? o.label;

export function step3PageText(stepHead: string, page: Step3Offer[]): string {
  const blocks = page.map((o, i) =>
    `${faDigitsLocal(String(i + 1))}. ${step3Display(o)}\nمبلغ واریزی به شما: ${ltrNumber(step3FormatToman(o.payout))} تومان\nمدت بازپرداخت: ${faDigitsLocal(String(o.months))} ماه`);
  return `${stepHead}\n${STEP3_V2_TEXTS.heading}\n\n${blocks.join("\n\n")}\n\n${STEP3_V2_TEXTS.footer}`;
}

export function step3SelectedText(o: Step3Offer): string {
  return `${step3Display(o)} انتخاب شد: ${ltrNumber(step3FormatToman(o.payout))} تومان، ${faDigitsLocal(String(o.months))} ماه`;
}

/** Reply keyboard: one full-width row per plan (name only), «پیشنهادهای دیگه» | «هیچ‌کدوم رو نمی‌خوام», «بازگشت به منو». */
export function step3Keyboard(labels: string[], withMore: boolean, backLabel: string): { resize_keyboard: boolean; keyboard: { text: string }[][] } {
  const rows: { text: string }[][] = labels.map((l) => [{ text: l }]);
  rows.push(withMore ? [{ text: STEP3_V2_TEXTS.btnMore }, { text: STEP3_V2_TEXTS.btnNone }] : [{ text: STEP3_V2_TEXTS.btnNone }]);
  rows.push([{ text: backLabel }]);
  return { resize_keyboard: true, keyboard: rows };
}

export const STEP3_KB_PREFIX = "cb_plans2:";
export const step3KeyboardKey = (labels: string[], withMore: boolean) => STEP3_KB_PREFIX + JSON.stringify({ p: labels, o: withMore ? 1 : 0 });
export function step3ParseKeyboardKey(key: string | null): { labels: string[]; withMore: boolean } | null {
  if (!key || !key.startsWith(STEP3_KB_PREFIX)) return null;
  try {
    const j = JSON.parse(key.slice(STEP3_KB_PREFIX.length));
    if (!Array.isArray(j.p) || !j.p.every((x: unknown) => typeof x === "string" && x.length > 0 && x.length <= 64)) return null;
    return { labels: j.p.slice(0, STEP3_V2_PAGE_SIZE), withMore: j.o === 1 };
  } catch { return null; }
}

export function step3ParseState(raw: string | null | undefined): Step3State | null {
  if (!raw) return null;
  try {
    const j = JSON.parse(raw);
    if (j?.v !== 2 || !["page", "end", "rejected"].includes(j.mode) || !Array.isArray(j.shown)) return null;
    return j as Step3State;
  } catch { return null; }
}

/** The shown plan a typed text selects, or null (= «لطفاً یکی از دکمه‌ها را بزنید»).
 *  Exact match on the display label / button (normalised, «طرح» optional) always wins. A bare name (no term) selects only when exactly one
 *  shown offer has it and that offer's name is not shared; a shared name typed without its term is ambiguous. A name typed with its term
 *  («ستاره آبی ۲۴ ماهه» or «ستاره آبی 24») selects the shown offer with that name and term, if exactly one. */
export function step3MatchTyped(shown: Step3Offer[], typed: string): Step3Offer | null {
  const k = step3NameKey(typed);
  if (!k) return null;
  const exact = shown.filter((o) => step3NameKey(step3Display(o)) === k);
  if (exact.length === 1) return exact[0];
  if (exact.length > 1) return null;
  const bare = shown.filter((o) => step3NameKey(o.label) === k);
  if (bare.length) return bare.length === 1 && step3Display(bare[0]) === bare[0].label ? bare[0] : null;
  const withTerm: Step3Offer[] = [];
  for (const o of shown) {
    const n = step3NameKey(o.label);
    if (!k.startsWith(n) || k.length === n.length) continue;
    const rest = k.slice(n.length).replace(/ماهه?$/, "");
    if (/^\d{1,3}$/.test(rest) && Number(rest) === o.months) withTerm.push(o);
  }
  return withTerm.length === 1 ? withTerm[0] : null;
}
