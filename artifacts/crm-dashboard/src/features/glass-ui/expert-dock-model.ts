/**
 * t1105 «منوی پایین کارشناس فروش» (HANDOFF §8) — pure model, no React / DOM.
 * Sub-flag flag.crm_glass_expert_dock_v1 (default OFF) that only works under flag.crm_glass_ui_v1. The server decides the flag + role
 * (GET /glass-ui/me → expertDock:true only for users.role === 'salesperson' while BOTH flags are '1'); the client additionally requires
 * a salesperson menu kind (expert / trainee). Everything here is DISPLAY ONLY and runs after CrmShell's permission filter:
 * it can only pick / re-order hrefs that are already visible, never add one.
 */
export const EXPERT_DOCK_FLAG = 'flag.crm_glass_expert_dock_v1';
export const DOCK_BP_QUERY = '(max-width: 1023px)'; // §8.1: desktop dock ≥ 1024, phone bar ≤ 1023
export type DockBp = 'desktop' | 'mobile';
export type DockState = 'expanded' | 'collapsed';
export const dockStorageKey = (bp: DockBp) => `nafis.crm.expertDock.v1.${bp}`; // §8.7

/** §8.2 — dock only for the salesperson menu kinds; every other role keeps the grouped glass sidebar.
 *  expertLocked is a salesperson too, but see the t1105 report: a locked expert never gets glass at all (403 on /glass-ui/me). */
export function expertDockOn(i: { glassOn: boolean; serverDock: boolean | undefined; menuKind: string | null | undefined }): boolean {
  return i.glassOn === true && i.serverDock === true && (i.menuKind === 'expert' || i.menuKind === 'trainee' || i.menuKind === 'expertLocked');
}

export function readDockState(bp: DockBp, storage?: Pick<Storage, 'getItem'> | null): DockState {
  try { return storage?.getItem(dockStorageKey(bp)) === 'collapsed' ? 'collapsed' : 'expanded'; } catch { return 'expanded'; }
}
export function writeDockState(bp: DockBp, s: DockState, storage?: Pick<Storage, 'setItem'> | null): void {
  try { storage?.setItem(dockStorageKey(bp), s); } catch { /* private mode: state is per page load only */ }
}

export type Tone = 'g' | 'r' | 'n';
export type Badge = { n: number; tone: Tone; what: string } | null;
export type DockKey = string; // today / pay / files / rem / perf / bale / more, or a page key for admin-chosen pages
export type DockSlot = { key: DockKey; href?: string; label: string; badge: Badge };
export type MoreTile = { key: string; href?: string; label: string; badge: Badge };
export type MoreGroup = { id: 'daily' | 'lists' | 'account'; title: string; items: MoreTile[] };
/** Desktop / phone order (t534u: chosen by the main admin in «مدیریت منوها»; null → these defaults). */
export type DockOrder = { desktop: string[]; mobile: string[] };
export const DOCK_DEFAULT_ORDER: DockOrder = {
  desktop: ['/today', '/payment-orders', '/loan-applications', '/reminders', '/my-work', '/bale-bot'],
  mobile: ['/today', '/payment-orders', '/my-work', '/loan-applications'],
};

export const DOCK_LABELS: Record<string, { key: DockKey; label: string }> = {
  '/today': { key: 'today', label: 'امروز' }, '/': { key: 'today', label: 'امروز' },
  '/payment-orders': { key: 'pay', label: 'دستور پرداخت' },
  '/loan-applications': { key: 'files', label: 'پرونده‌ها' },
  '/reminders': { key: 'rem', label: 'یادآورها' },
  '/my-work': { key: 'perf', label: 'عملکرد من' }, // t1105 r2 (Mohammad via PM): replaces the gold «الان مشتری جدید دارم» pill
  '/bale-bot': { key: 'bale', label: 'ربات بله' },
};
/** «کار هر روز» in «بیشتر»: the default dock pages that are not on this dock (phone: یادآورها, ربات بله). */
const DAILY = ['/today', '/payment-orders', '/loan-applications', '/reminders', '/my-work', '/bale-bot'];
/** §8.3 «بیشتر › فهرست‌ها / حساب من» (only the ones that are visible; «مشتریان» is not on the dock, «پیام‌رسان‌ها» is gone). */
const LISTS = ['/customers', '/goods-purchases', '/my-queue'];
const ACCOUNT = ['/my-wallet', '/my-performance'];
export const PAGE_LABELS: Record<string, string> = {
  '/customers': 'مشتری‌های من', '/goods-purchases': 'خرید کالا', '/my-queue': 'صف تماس من',
  '/my-wallet': 'کیف پول من', '/my-performance': 'عملکرد و پورسانت من', // «عملکرد من» (/my-work) is a dock item
};
/** Never shown inside the dock's «بیشتر» (decision of 10 Aban / 17 Azar); «گفتگو» (/chat, /internal-chat) lives in the top bar (§8.3). */
const NEVER = new Set(['/messengers', '/instagram-inbox', '/lead-annotator', '/mobile-calls', '/chat', '/internal-chat']);

export type DockInput = {
  /** hrefs that already passed CrmShell's permission filter (+ lockdown / page-access) */
  visible: string[];
  /** own Bale inbox (bottom-nav-v2 §6.1): /bale-bot opens even if it is not in `visible` */
  hasOwnBaleInbox?: boolean;
  badges: Partial<Record<string, Badge>>;
  /** phone «بیشتر» also counts «گفتگو» (customer chat + internal) — HANDOFF §8.3 */
  chatUnread?: number;
  labels?: Record<string, string>;
  /** admin layout from GET /glass-ui/me `dock` (null / absent → DOCK_DEFAULT_ORDER) */
  order?: DockOrder | null;
};
export type DockLayout = { slots: DockSlot[]; more: MoreGroup[]; moreBadge: Badge; total: number };

const sumOf = (xs: Badge[]) => xs.reduce((a, b) => a + (b && b.n > 0 ? b.n : 0), 0);
export const dockLabelOf = (h: string, labels?: Record<string, string>) => DOCK_LABELS[h]?.label ?? PAGE_LABELS[h] ?? labels?.[h] ?? h;
const keyOf = (h: string) => DOCK_LABELS[h]?.key ?? (h.replace(/^\//, '').replace(/\//g, '-') || 'home');

export function dockLayout(i: DockInput, bp: DockBp): DockLayout {
  const vis = new Set(i.visible);
  if (i.hasOwnBaleInbox) vis.add('/bale-bot');
  const todayHref = vis.has('/today') ? '/today' : vis.has('/') ? '/' : null;
  const real = (h: string) => (h === '/today' || h === '/' ? todayHref : vis.has(h) ? h : null); // «امروز» = /today, else /
  const b = (h: string): Badge => { const x = i.badges[h]; return x && x.n > 0 ? x : null; };
  const order = (i.order?.[bp]?.length ? i.order[bp] : DOCK_DEFAULT_ORDER[bp]);
  // display only: an ordered page the user cannot see is skipped, never added
  const onDock: string[] = [];
  for (const h of order) { const r = real(h); if (r && !onDock.includes(r) && !NEVER.has(r)) onDock.push(r); }
  const on = new Set(onDock); if (on.has('/today') || on.has('/')) { on.add('/today'); on.add('/'); }
  const tile = (h: string): MoreTile => ({ key: h, href: h, label: dockLabelOf(h, i.labels), badge: b(h) });
  const pick = (hs: string[]) => hs.map(real).filter((h): h is string => Boolean(h) && !on.has(h!)).filter((h, k, a) => a.indexOf(h) === k);
  const daily = pick(DAILY).map(tile);
  const known = new Set([...DAILY, '/', ...LISTS, ...ACCOUNT]);
  // safety net (same as nav-layout): a permitted page that is not on the dock is never lost — it goes to «فهرست‌ها».
  const rest = i.visible.filter((h) => !known.has(h) && !on.has(h) && !NEVER.has(h));
  const lists = [...pick(LISTS), ...rest].map(tile);
  const account = pick(ACCOUNT).map(tile);
  const more: MoreGroup[] = [
    ...(daily.length ? [{ id: 'daily' as const, title: 'کار هر روز', items: daily }] : []),
    ...(lists.length ? [{ id: 'lists' as const, title: 'فهرست‌ها', items: lists }] : []),
    ...(account.length ? [{ id: 'account' as const, title: 'حساب من', items: account }] : []),
  ];
  const moreN = sumOf(more.flatMap((g) => g.items.map((t) => t.badge))) + (bp === 'mobile' ? Math.max(0, i.chatUnread ?? 0) : 0);
  const moreBadge: Badge = moreN > 0 ? { n: moreN, tone: 'g', what: 'مورد تازه' } : null; // t1105 r3: gold like «پرونده‌ها» (it sums the other badges)
  const slots: DockSlot[] = [
    ...onDock.map((h) => ({ key: keyOf(h), href: h, label: dockLabelOf(h, i.labels), badge: b(h) })),
    { key: 'more', label: 'بیشتر', badge: moreBadge },
  ];
  return { slots, more, moreBadge, total: dockBadgeTotal(slots) };
}

/** The collapsed handle's badge (§8.5): exactly the sum of the badges shown on the dock (the «بیشتر» badge included). */
export function dockBadgeTotal(slots: Array<Pick<DockSlot, 'badge'>>): number { return sumOf(slots.map((s) => s.badge)); }

const FA = '۰۱۲۳۴۵۶۷۸۹';
export const faDigits = (n: number) => String(n).replace(/\d/g, (d) => FA[Number(d)]);
/** Badge text: Persian digits, «+۹۹» above 99 (the exact number stays in aria-label). */
export const badgeText = (n: number) => (n > 99 ? '+۹۹' : faDigits(n));
