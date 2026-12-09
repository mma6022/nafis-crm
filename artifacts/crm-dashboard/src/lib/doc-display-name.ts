/* t1113 r2 — document names are shown without a hyphen separator: «شناسنامه - صفحه اول» → «شناسنامه، صفحه‌ی اول».
   Display only: document_catalog rows (live data) are never edited. */
export function docDisplayName(name: string): string {
  return String(name ?? '').replace(/\s+-\s+/g, '، ').replace(/صفحه (اول|دوم|سوم|چهارم)/g, 'صفحه‌ی $1');
}
