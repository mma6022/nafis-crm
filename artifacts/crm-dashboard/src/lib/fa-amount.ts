/* t1113 r2 — one shared amount formatter: Persian digits + U+066C ARABIC THOUSANDS SEPARATOR (never the Latin comma). */
const faDigits = (value: number | string) => String(value).replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[Number(d)]);
/** t1113 r3 — shared display helper: every Latin digit in any label becomes a Persian digit («گردش حساب 3 ماهه» → «گردش حساب ۳ ماهه»). Display only. */
export const faText = (value: string | number | null | undefined): string => (value == null ? '' : faDigits(value));

export const FA_THOUSANDS = '\u066C';

/** «300000000» → «۳۰۰٬۰۰۰٬۰۰۰»; text that is not a plain integer is returned with Persian digits only. */
export function faAmount(value: string | number | null | undefined): string {
  if (value == null || value === '') return '';
  const raw = String(value).trim().replace(/[,٬\s]/g, '');
  if (!/^\d+$/.test(raw)) return faDigits(String(value));
  return faDigits(raw.replace(/^0+(?=\d)/, '').replace(/\B(?=(\d{3})+(?!\d))/g, FA_THOUSANDS));
}
export const faTomanAmount = (value: string | number | null | undefined) => { const a = faAmount(value); return a ? `${a} تومان` : ''; };
