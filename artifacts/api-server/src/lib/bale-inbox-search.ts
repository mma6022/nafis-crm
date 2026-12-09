/** t1105: Bale inbox search text normalisation. Pure (no DB, no I/O) so a fixture can import it.
 * Persian and Arabic keyboards type different code points for the same letter (ی/ي/ى, ک/ك) and digit (۱/١/1);
 * ZWNJ and bidi marks are invisible. Both the stored name and the typed query go through this before `includes`,
 * so «کاظمی» finds a profile saved as «كاظمي», and a query copied from a chat with a stray ZWNJ still matches. */
const DIGITS: Record<string, string> = { "۰": "0", "۱": "1", "۲": "2", "۳": "3", "۴": "4", "۵": "5", "۶": "6", "۷": "7", "۸": "8", "۹": "9", "٠": "0", "١": "1", "٢": "2", "٣": "3", "٤": "4", "٥": "5", "٦": "6", "٧": "7", "٨": "8", "٩": "9" };
export function bbSearchNorm(raw: unknown): string {
  return String(raw ?? "")
    .replace(/[۰-۹٠-٩]/g, (d) => DIGITS[d] ?? d)
    .replace(/[يى]/g, "ی")
    .replace(/ك/g, "ک")
    .replace(/ة/g, "ه")
    .replace(/[\u200c\u200d]/g, " ")
    .replace(/[\u200b\u200e\u200f\u202a-\u202e\u2066-\u2069\u0640\u064b-\u065f]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .toLowerCase();
}
