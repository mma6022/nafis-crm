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

/** t1105 r2 (Mohammad: search SHOULD match phone numbers): canonical digits of a phone-like string, so a stored «+98912…», «۰۹۱۲…» and a typed «0912…» / «912…» compare equal.
 * Persian / Arabic digits → Latin; every non-digit (spaces, dashes, parentheses, +) dropped; a leading 0098 / 98 (Iran country code) dropped.
 * Returns "" when there is no digit. */
export function bbPhoneKey(raw: unknown): string {
  let d = String(raw ?? "").replace(/[۰-۹٠-٩]/g, (x) => DIGITS[x] ?? x).replace(/\D/g, "");
  if (d.startsWith("0098")) d = d.slice(4);
  else if (d.startsWith("98") && d.length >= 4) d = d.slice(2);
  if (d.startsWith("0")) d = d.slice(1);
  return d;
}
/** The query's phone key, only when the whole query looks like a phone (digits and + - ( ) spaces) and has at least 3 digits: «a1» or a name never triggers a phone match. */
export function bbPhoneQuery(q: string): string {
  const s = String(q ?? "").trim();
  if (!s || !/^[0-9۰-۹٠-٩+\-()\s.]+$/.test(s)) return "";
  const k = bbPhoneKey(s);
  return k.length >= 3 ? k : "";
}
/** Does `stored` (a phone) contain the phone-key `qk`? The leading 0 is dropped on both sides, so «912…», «0912…» and «+98912…» all meet. */
export function bbPhoneMatches(stored: unknown, qk: string): boolean {
  if (!qk || stored == null || stored === "") return false;
  const k = bbPhoneKey(stored);
  if (!k) return false;
  return k.includes(qk);
}
