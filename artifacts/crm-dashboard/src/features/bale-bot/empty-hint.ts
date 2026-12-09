/* t1105: why the Bale inbox list is empty while the counters beside it are not.
   The counters (the chip badges) always count the whole inbox; the list also obeys the search box, status chip, expert, tags and stars,
   and those persist across visits (sessionStorage + URL). So «جستجو: فرامرز» left in the box + «در انتظار شماره» = an empty list under a badge of 70,
   with nothing saying why. This builds the sentence and the one-tap way out. Pure: no React, no network. */
export type EmptyHintInput = {
  q: string;
  filter: string;
  expert: number | '';
  expertName?: string | null;
  tagsActive: boolean;
  star: string;
  contactFeature: boolean;
  /** counts.search from GET /bale-bot/chats: how many entries the same search finds under each status chip (absent without a search). */
  search?: { all: number; unread: number; pending: number };
};
export type EmptyHint = {
  /** The active narrowing criteria, in reading order, e.g. «جستجوی «فرامرز»», «در انتظار شماره». */
  parts: string[];
  /** The search alone finds this many entries in «همه» (only offered when a status chip is hiding them). */
  searchInAll: number;
  /** True when at least one criterion is active; false = the inbox is genuinely empty for this viewer. */
  narrowed: boolean;
};

export const filterLabel = (filter: string, contactFeature: boolean): string | null =>
  filter === 'unread' ? 'خوانده‌نشده' : filter === 'pending' || (filter === 'unlinked' && contactFeature) ? 'در انتظار شماره' : filter === 'unlinked' ? 'وصل‌نشده به مشتری' : null;

export function emptyHint(i: EmptyHintInput): EmptyHint {
  const parts: string[] = [];
  const q = i.q.trim();
  if (q) parts.push(`جستجوی «${q}»`);
  const fl = filterLabel(i.filter, i.contactFeature);
  if (fl) parts.push(`وضعیت «${fl}»`);
  if (i.expert) parts.push(`کارشناس «${i.expertName || 'انتخاب‌شده'}»`);
  if (i.tagsActive) parts.push("فیلتر برچسب");
  if (i.star !== '') parts.push("فیلتر ستاره");
  const searchInAll = q && fl && i.search ? i.search.all : 0;
  return { parts, searchInAll, narrowed: parts.length > 0 };
}
