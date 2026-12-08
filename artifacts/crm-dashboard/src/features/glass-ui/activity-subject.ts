/**
 * t1082 Armita review r2 — «آخرین فعالیت‌ها»: raw call-center status codes in the stored subject
 * («تماس ورودی مرکز تماس (NO ANSWER)») are shown in Persian. Display only (nothing stored changes), applied ONLY while
 * flag.crm_glass_ui_v1 is ON. Same wording as the customer timeline (api-server simotel132b): never a raw Latin code.
 */
const ST: Record<string, string> = {
  ANSWERED: 'جواب داد', 'NO ANSWER': 'جواب نداد', NOANSWER: 'جواب نداد', NO_ANSWER: 'جواب نداد', BUSY: 'اشغال',
  FAILED: 'ناموفق', BARRED: 'مسدود', NOT_DIALED: 'شماره‌گیری نشد', CONGESTION: 'خطوط مشغول', CANCEL: 'لغو شد', CANCELLED: 'لغو شد',
};
const LIVE = new Set(['RINGING', 'ACTIVE', 'UP', 'RING', 'INUSE']);

export function glassSubjectFa(subject: string | null | undefined, createdAt?: string | null, now = Date.now()): string {
  if (!subject) return 'تماس با مشتری';
  const m = /^(.*مرکز تماس) \(([^()]*)\)$/.exec(subject);
  if (!m) return subject;
  const code = m[2].trim().toUpperCase().replace(/\s+/g, ' ');
  const fresh = !createdAt || now - Date.parse(createdAt) < 3 * 3600_000;
  return `${m[1]}: ${LIVE.has(code) ? (fresh ? 'در حال تماس' : 'ناموفق') : ST[code] ?? 'ناموفق'}`;
}
