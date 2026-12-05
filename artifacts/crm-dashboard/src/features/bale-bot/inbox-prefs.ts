/* Persist the Bale inbox list filters (status, search, expert, star, and optional consult tags)
   across opening/closing a chat, back navigation, mobile list/chat switching, and a tab reload.
   Root cause: /bale-bot and /bale-bot/:id were two Route elements, so choosing a chat remounted
   Inbox and reset useState to «همه». */
export const INBOX_PREFS_KEY = 'nafis.bb.inbox-prefs';

export const FILTERS = ['all', 'unread', 'unlinked', 'pending'] as const;
export type InboxFilter = (typeof FILTERS)[number];

export type TagFilterPrefs = { ids: number[]; none: boolean; mode: 'any' | 'all' };
export const EMPTY_TAGS: TagFilterPrefs = { ids: [], none: false, mode: 'any' };

export type InboxPrefs = {
  filter: InboxFilter;
  q: string;
  expert: number | '';
  star: string;
  tags: TagFilterPrefs;
};

export const DEFAULT_PREFS: InboxPrefs = { filter: 'all', q: '', expert: '', star: '', tags: { ...EMPTY_TAGS } };

const isFilter = (v: unknown): v is InboxFilter => typeof v === 'string' && (FILTERS as readonly string[]).includes(v);

function parseTags(raw: unknown, url?: URLSearchParams): TagFilterPrefs {
  if (url) {
    const idsRaw = url.get('tag_ids');
    if (idsRaw === 'none') return { ids: [], none: true, mode: 'any' };
    if (idsRaw) {
      const ids = idsRaw.split(',').map((s) => Number(s.trim())).filter((n) => Number.isInteger(n) && n > 0);
      const mode = url.get('tag_mode') === 'all' ? 'all' : 'any';
      if (ids.length) return { ids, none: false, mode };
    }
  }
  if (!raw || typeof raw !== 'object') return { ...EMPTY_TAGS };
  const t = raw as TagFilterPrefs;
  const ids = Array.isArray(t.ids) ? t.ids.map(Number).filter((n) => Number.isInteger(n) && n > 0) : [];
  const mode = t.mode === 'all' ? 'all' : 'any';
  return { ids, none: !!t.none, mode };
}

export function readInboxPrefs(search?: string, storage?: Storage | null): InboxPrefs {
  const qstr = search ?? (typeof window !== 'undefined' ? window.location.search : '');
  const url = new URLSearchParams(qstr.startsWith('?') ? qstr.slice(1) : qstr);
  let stored: Partial<InboxPrefs> = {};
  try {
    const raw = (storage ?? (typeof sessionStorage !== 'undefined' ? sessionStorage : null))?.getItem(INBOX_PREFS_KEY);
    if (raw) stored = JSON.parse(raw) as Partial<InboxPrefs>;
  } catch { /* ignore bad JSON */ }

  const filter = isFilter(url.get('filter')) ? url.get('filter') as InboxFilter : (isFilter(stored.filter) ? stored.filter : 'all');
  const q = url.has('q') ? (url.get('q') ?? '') : (typeof stored.q === 'string' ? stored.q : '');
  let expert: number | '' = '';
  if (url.has('expert')) {
    const n = Number(url.get('expert'));
    expert = Number.isInteger(n) && n > 0 ? n : '';
  } else if (stored.expert === '' || (typeof stored.expert === 'number' && Number.isInteger(stored.expert) && stored.expert > 0)) {
    expert = stored.expert as number | '';
  }
  const star = url.has('star') ? (url.get('star') ?? '') : (typeof stored.star === 'string' ? stored.star : '');
  const tags = parseTags(stored.tags, url.get('tag_ids') != null || url.get('tag_mode') != null ? url : undefined);
  return { filter, q, expert, star, tags };
}

/** Build a query string of inbox prefs, keeping unknown params (e.g. bws=plans). */
export function prefsSearch(prefs: InboxPrefs, currentSearch = ''): string {
  const url = new URLSearchParams(currentSearch.startsWith('?') ? currentSearch.slice(1) : currentSearch);
  for (const k of ['filter', 'q', 'expert', 'star', 'tag_ids', 'tag_mode']) url.delete(k);
  if (prefs.filter && prefs.filter !== 'all') url.set('filter', prefs.filter);
  if (prefs.q.trim()) url.set('q', prefs.q.trim());
  if (prefs.expert) url.set('expert', String(prefs.expert));
  if (prefs.star) url.set('star', prefs.star);
  if (prefs.tags.none) url.set('tag_ids', 'none');
  else if (prefs.tags.ids.length) {
    url.set('tag_ids', prefs.tags.ids.join(','));
    if (prefs.tags.mode === 'all') url.set('tag_mode', 'all');
  }
  return url.toString();
}

export function inboxPath(id?: number | null, prefs?: InboxPrefs, currentSearch?: string): string {
  const path = id != null && Number.isFinite(id) ? `/bale-bot/${id}` : '/bale-bot';
  const qs = prefsSearch(prefs ?? readInboxPrefs(), currentSearch ?? (typeof window !== 'undefined' ? window.location.search : ''));
  return qs ? `${path}?${qs}` : path;
}

export function writeInboxPrefs(prefs: InboxPrefs, storage?: Storage | null, loc?: { path: string; search: string; replace: (href: string) => void } | null): void {
  const store = storage ?? (typeof sessionStorage !== 'undefined' ? sessionStorage : null);
  try { store?.setItem(INBOX_PREFS_KEY, JSON.stringify(prefs)); } catch { /* private mode */ }
  if (typeof window === 'undefined' && !loc) return;
  const path = loc?.path ?? window.location.pathname;
  if (!path.startsWith('/bale-bot') || path.startsWith('/bale-bot/admin')) return;
  const qs = prefsSearch(prefs, loc?.search ?? window.location.search);
  const next = qs ? `${path}?${qs}` : path;
  const cur = loc ? `${loc.path}${loc.search}` : `${window.location.pathname}${window.location.search}`;
  if (next === cur) return;
  if (loc) loc.replace(next);
  else window.history.replaceState(window.history.state, '', next);
}

/** Keep chats the expert opened under the current unread (or other) filter in the list after they drop out (e.g. marked read). Live rows win. */
export function mergeStickyChats<T extends { id: number; lastAt?: string | null; stars?: number; unread?: number }>(chats: T[], sticky: Iterable<T>): T[] {
  const byId = new Map<number, T>();
  for (const c of sticky) byId.set(c.id, c);
  for (const c of chats) byId.set(c.id, c);
  const have = new Set(chats.map((c) => c.id));
  const extras = [...byId.values()].filter((c) => !have.has(c.id));
  if (!extras.length) return chats;
  const all = [...chats, ...extras];
  const at = (c: T) => c.lastAt ?? '';
  if (all.some((c) => c.stars)) return all.slice().sort((a, b) => (b.stars ?? 0) - (a.stars ?? 0) || at(b).localeCompare(at(a)));
  return all.slice().sort((a, b) => at(b).localeCompare(at(a)));
}

/** In-memory sticky rows for the current filter key. Survives Inbox remounts in this tab, not a full reload. Cleared when the filter key changes. */
const stickyStore: { key: string; map: Map<number, unknown> } = { key: '', map: new Map() };

export function stickyBag<T>(key: string): Map<number, T> {
  if (stickyStore.key !== key) {
    stickyStore.key = key;
    stickyStore.map = new Map();
  }
  return stickyStore.map as Map<number, T>;
}
