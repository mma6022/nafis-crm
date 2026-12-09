import { faText } from './fa-amount.ts';

/* t1113 r2 — document names are shown without a hyphen separator: «شناسنامه - صفحه اول» → «شناسنامه، صفحه‌ی اول».
   Display only: document_catalog rows (live data) are never edited. */
export function docDisplayName(name: string): string {
  return faText(String(name ?? '').replace(/\s+-\s+/g, '، ').replace(/صفحه (اول|دوم|سوم|چهارم)/g, 'صفحه‌ی $1')); // r3: + Persian digits
}

/** Built-in Persian labels for the plan's «نوع طرح» (used when the consult_options dictionary has no row). */
export const LOAN_TYPE_FA: Record<string, string> = { score: 'وام امتیازی (نقدی)', goods: 'وام خرید کالا', cash: 'نقدی', cash_and_goods: 'نقدی و خرید کالا', credit: 'اعتباری' };
