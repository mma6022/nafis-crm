/* t1138 «ایموجی در گفتگوی بله» (flag.bale_chat_emoji_v1, absent/OFF by default) — pure helpers: caret insert, grapheme count,
   per-user «پرکاربرد» recents (localStorage). No DOM, no network, so the fixture can run them in plain node. */

/** Insert `ins` at the caret [start, end] (a selection is replaced). A missing caret (null) means «end of text». */
export function insertAtCaret(text: string, ins: string, start: number | null | undefined, end: number | null | undefined): { text: string; caret: number } {
  const len = text.length;
  let s = start == null ? len : Math.max(0, Math.min(start, len));
  let e = end == null ? s : Math.max(0, Math.min(end, len));
  if (e < s) [s, e] = [e, s];
  return { text: text.slice(0, s) + ins + text.slice(e), caret: s + ins.length };
}

type SegmenterLike = { segment(input: string): Iterable<unknown> };
let seg: SegmenterLike | null | undefined;
function segmenter(): SegmenterLike | null {
  if (seg !== undefined) return seg;
  try {
    const S = (Intl as unknown as { Segmenter?: new (l?: string, o?: { granularity: string }) => SegmenterLike }).Segmenter;
    seg = typeof S === 'function' ? new S(undefined, { granularity: 'grapheme' }) : null;
  } catch { seg = null; }
  return seg;
}

const isRI = (cp: number) => cp >= 0x1f1e6 && cp <= 0x1f1ff;
const isSkin = (cp: number) => cp >= 0x1f3fb && cp <= 0x1f3ff;
const isExtend = (cp: number) =>
  cp === 0xfe0e || cp === 0xfe0f || cp === 0x20e3 || isSkin(cp) || (cp >= 0x0300 && cp <= 0x036f) || (cp >= 0xe0020 && cp <= 0xe007f);

/** Fallback when Intl.Segmenter is missing: code points, gluing variation selectors, skin tones, keycaps, tag chars,
    ZWJ sequences and regional-indicator pairs (flags) into one grapheme. */
export function fallbackGraphemeCount(text: string): number {
  const cps = Array.from(text, (c) => c.codePointAt(0)!);
  let n = 0; let riRun = 0; let joinNext = false;
  for (let i = 0; i < cps.length; i++) {
    const cp = cps[i];
    if (cp === 0x200d) { joinNext = true; continue; }
    if (joinNext) { joinNext = false; riRun = 0; continue; } // glued to the previous grapheme by ZWJ
    if (isExtend(cp) && n > 0) continue;
    if (isRI(cp)) { riRun++; if (riRun % 2 === 0) continue; n++; continue; }
    riRun = 0; n++;
  }
  return n;
}

/** Characters as the user sees them: each emoji (❤️, ☺️, 👍🏽, 👨‍👩‍👧, 🇮🇷) counts as one. */
export function graphemeCount(text: string): number {
  if (!text) return 0;
  const s = segmenter();
  if (s) { let n = 0; for (const _ of s.segment(text)) n++; return n; }
  return fallbackGraphemeCount(text);
}

/* ---------------- «پرکاربرد» ---------------- */
export const RECENT_LIMIT = 24;
export const DEFAULT_RECENTS: readonly string[] = ['🙏', '👍', '✅', '🌹', '😊', '❤️', '👌', '🙂', '💐', '☺️', '📄', '📞'];
export const recentKey = (userId: string | number | null | undefined) => `nafis.bale.emoji.recent.v1.${userId ?? 'anon'}`;

type Store = Pick<Storage, 'getItem' | 'setItem'>;

/** Stored recents for this user; the defaults when nothing is stored yet (or storage is unavailable / corrupt). */
export function readRecents(store: Store | null | undefined, userId: string | number | null | undefined): string[] {
  try {
    const raw = store?.getItem(recentKey(userId));
    if (!raw) return [...DEFAULT_RECENTS];
    const arr: unknown = JSON.parse(raw);
    if (!Array.isArray(arr)) return [...DEFAULT_RECENTS];
    const clean = arr.filter((x): x is string => typeof x === 'string' && x.length > 0);
    return clean.length ? Array.from(new Set(clean)).slice(0, RECENT_LIMIT) : [...DEFAULT_RECENTS];
  } catch { return [...DEFAULT_RECENTS]; }
}

/** Most recent first; a repeat moves to the front; capped at 24. */
export function pushRecent(list: readonly string[], emoji: string): string[] {
  return [emoji, ...list.filter((e) => e !== emoji)].slice(0, RECENT_LIMIT);
}

export function writeRecents(store: Store | null | undefined, userId: string | number | null | undefined, list: readonly string[]): void {
  try { store?.setItem(recentKey(userId), JSON.stringify(list.slice(0, RECENT_LIMIT))); } catch { /* private mode / quota: recents stay in memory */ }
}
