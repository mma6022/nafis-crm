/**
 * t1115 — wizard step 9 «اطلاعات تکمیلی قرارداد»: the dynamic manual fields of the plan's contract template.
 * Display-only helpers: the amount fields are shown grouped with «٬» and in Persian digits, while the stored/submitted
 * value keeps exactly the characters the user typed (digit script included), minus thousands separators.
 */

const FA = '۰۱۲۳۴۵۶۷۸۹';
const AR = '٠١٢٣٤٥٦٧٨٩';
const SEP = /[,٬،]/;

export const isGroupingSeparator = (ch: string) => SEP.test(ch);

/** Drop thousands separators (Latin comma, Persian ٬, Arabic ،); everything else is kept as typed. */
export function stripGrouping(value: string): string {
  return value.replace(/[,٬،]/g, '');
}

function digitIndex(ch: string): number {
  if (ch >= '0' && ch <= '9') return ch.charCodeAt(0) - 48;
  const f = FA.indexOf(ch);
  if (f >= 0) return f;
  return AR.indexOf(ch);
}

export function toPersianDigits(value: string): string {
  return Array.from(value, (ch) => { const i = digitIndex(ch); return i >= 0 ? FA[i] : ch; }).join('');
}

/** Same heuristic as the server's contract-number-format moneyLabel for manual mappings. */
export function isContractAmountField(variable: string, label: string): boolean {
  const description = `${variable ?? ''} ${label ?? ''}`.replace(/\u200c/g, ' ');
  if (/(?:percent|percentage|rate|number|code|duration|count|installments|درصد|نرخ|شماره|شناسه|کد|تعداد|مدت)/i.test(description)) return false;
  return /(?:amount|price|balance|total|payable|payment|credit|principal|مبلغ|تومان|ریال)/i.test(description);
}

const DIGITS_ONLY = /^[0-9۰-۹٠-٩]+(?:[.٫][0-9۰-۹٠-٩]+)?$/;

/**
 * Digits-only values of non-amount fields (e.g. «شماره سفته یا چک») are shown in Persian digits, without grouping.
 * Free text is shown exactly as typed.
 */
export function formatPlainDisplay(raw: string): string {
  const value = String(raw ?? '');
  return /^[0-9۰-۹٠-٩]+$/.test(value) ? toPersianDigits(value) : value;
}

/** «1234567» → «۱٬۲۳۴٬۵۶۷». Non-numeric text only gets Persian digits. */
export function formatAmountDisplay(raw: string): string {
  const value = stripGrouping(String(raw ?? ''));
  if (!DIGITS_ONLY.test(value)) return toPersianDigits(value);
  const chars = Array.from(value);
  const dec = chars.findIndex((ch) => ch === '.' || ch === '٫');
  const intPart = dec < 0 ? chars : chars.slice(0, dec);
  const frac = dec < 0 ? '' : chars.slice(dec).join('');
  let grouped = '';
  for (let i = 0; i < intPart.length; i++) {
    grouped += intPart[i];
    const left = intPart.length - 1 - i;
    if (left > 0 && left % 3 === 0) grouped += '٬';
  }
  return toPersianDigits(grouped + frac);
}

/**
 * Map an edit made on the displayed (Persian, grouped) text back onto the raw stored value, so untouched digits keep the
 * script the user originally typed. Separators are ignored on both sides.
 */
export function reconcileRaw(prevRaw: string, prevShown: string, nextShown: string): string {
  const raw = Array.from(stripGrouping(prevRaw));
  const before = Array.from(stripGrouping(prevShown));
  const after = Array.from(stripGrouping(nextShown));
  let p = 0;
  while (p < before.length && p < after.length && before[p] === after[p]) p++;
  let s = 0;
  while (s < before.length - p && s < after.length - p && before[before.length - 1 - s] === after[after.length - 1 - s]) s++;
  const inserted = after.slice(p, after.length - s);
  return [...raw.slice(0, p), ...inserted, ...raw.slice(raw.length - s)].join('');
}

/** How many non-separator characters sit before the caret in the displayed text. */
export function significantBefore(value: string, caret: number): number {
  return Array.from(value.slice(0, Math.max(0, caret))).filter((ch) => !isGroupingSeparator(ch)).length;
}

/** Caret offset in `display` placed after `count` non-separator characters. */
export function caretAfterSignificant(display: string, count: number): number {
  let seen = 0, i = 0;
  for (const ch of display) {
    if (seen >= count) break;
    i += ch.length;
    if (!isGroupingSeparator(ch)) seen++;
  }
  return i;
}

/** Split a label into plain and parenthetical parts: «مبلغ سفته ( به تومان )» → [main, «( به تومان )»]. */
export function splitLabelParenthetical(label: string): Array<{ text: string; paren: boolean }> {
  const out: Array<{ text: string; paren: boolean }> = [];
  const re = /([(（][^)）]*[)）])/g;
  let last = 0;
  for (const m of String(label ?? '').matchAll(re)) {
    const at = m.index ?? 0;
    if (at > last) out.push({ text: label.slice(last, at), paren: false });
    out.push({ text: m[1], paren: true });
    last = at + m[1].length;
  }
  if (last < label.length) out.push({ text: label.slice(last), paren: false });
  return out;
}
