/**
 * t1139: keep a phone / national-ID (masked «۰۹۲۳***۷۶۹» or full) left-to-right inside Persian RTL text.
 *
 * The asterisks / bullets inside a masked number are bidi-neutral (class ON). Between two digit runs in an RTL
 * paragraph they take the RTL direction, so «۰۹۲۳***۷۶۹» is displayed as «۷۶۹***۰۹۲۳».
 * Wrapping the number in LEFT-TO-RIGHT MARK (U+200E) on both sides makes the whole run LTR.
 *
 * Display only: never apply to stored values, provider payloads or values that are compared.
 * Idempotent: an already wrapped value is returned unchanged (never double-wrapped).
 */
export const LRM = "\u200E";

export function ltrNumber(s: string | null | undefined): string {
  const v = String(s ?? "");
  if (!v) return v;
  if (v.length >= 2 && v.startsWith(LRM) && v.endsWith(LRM)) return v;
  // tolerate a half-wrapped value (only one side) so the result is wrapped exactly once on each side
  const core = v.replace(/^\u200E+/, "").replace(/\u200E+$/, "");
  return LRM + core + LRM;
}

/**
 * Remove bidi marks (LRM/RLM, embeddings, isolates, ALM, BOM) from an inbound text before parsing digits
 * (OTP, mobile, national ID), e.g. when a customer copies a wrapped number back into the chat.
 * ZWNJ (U+200C) is kept on purpose: it is part of Persian words in button labels.
 */
export function stripBidiMarks(s: string): string {
  return String(s ?? "").replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069\u061c\ufeff]/g, "");
}
