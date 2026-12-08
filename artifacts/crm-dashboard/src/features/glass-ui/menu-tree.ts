/**
 * t1082 «ظاهر شیشه‌ای» — the 7-group menu (HANDOFF §4.3). DISPLAY ONLY, applied AFTER CrmShell's permission filter:
 *   1. server access / permission filter (navItems, as today) — the source of truth
 *   2. role labels (ROLE_MENUS relabels, e.g. «مشتری‌های من» for experts)
 *   3. «مدیریت منوها» layout from the server (order, group, label, hidden/removed per role)
 * It can only drop, re-order, re-group or re-label items the user can already see. Hiding never blocks a route.
 * Keep DEFAULT_GROUPS identical to api-server/src/lib/glass-ui.ts (checked by scripts/t1082-glass-ui-fixture.mjs).
 */
import type { UserMenu } from './api';

export const MENU_ADMIN_HREF = '/settings/menus';
export const DEFAULT_GROUPS: Array<{ id: string; label: string; icon: string; hrefs: string[] }> = [
  { id: 'daily', label: 'کار روزانه', icon: 'check', hrefs: ['/', '/today', '/my-queue', '/reminders', '/daily-plans'] },
  { id: 'sales', label: 'فروش', icon: 'funnel', hrefs: ['/calls', '/consultations', '/callback-requests', '/loan-plans', '/goods-purchases', '/payment-orders'] },
  { id: 'cust', label: 'مشتریان و پرونده‌ها', icon: 'users', hrefs: ['/customers', '/loan-applications', '/smart-filing', '/document-catalog', '/contracts'] },
  { id: 'comms', label: 'ارتباطات و بله', icon: 'chat', hrefs: ['/bale-bot', '/bale-bot/admin', '/internal-chat', '/chat', '/bale/autoreply', '/settings/bale', '/phone', '/social-hub'] },
  { id: 'finance', label: 'مالی', icon: 'money', hrefs: ['/sales-commissions', '/my-performance', '/my-wallet', '/wallet-management', '/bank-accounts', '/accounting'] },
  { id: 'reports', label: 'گزارش‌ها', icon: 'chart', hrefs: ['/sales-reports', '/customer-segments', '/sales-kpi', '/sales-performance', '/my-work', '/site-analytics', '/call-center', '/call-queue-events', '/call-queue-discipline', '/social-monitor-reports', '/voice-notes-usage'] },
  { id: 'manage', label: 'مدیریت', icon: 'gear', hrefs: ['/users', '/sales-admin', '/sales-teams', '/sales-team-admin', '/settings/assistants', '/settings/default-owner', '/settings/call-queue', '/manual-verifications', '/credit-rank-overrides', '/settings/links', '/settings/notifications', '/settings/releases', MENU_ADMIN_HREF] },
];
/** Removed by Mohammad (17 Azar 1405). Never shown in the glass menu for any role; the old routes redirect (see glassRedirect). */
export const REMOVED_HREFS = ['/instagram-inbox', '/lead-annotator', '/messengers', '/mobile-calls'];
export const REMOVED_LABELS: Array<{ href: string; label: string; tab?: string }> = [
  { href: '/instagram-inbox', label: 'سرنخ‌های دایرکت اینستاگرام' },
  { href: '/lead-annotator', label: 'یادداشت سرنخ (اینستاگرام)' },
  { href: '/messengers', label: 'پیام‌رسان‌ها' },
  { href: '/mobile-calls', label: 'تماس‌های موبایل', tab: 'تماس‌ها ← تب تماس‌های موبایل' },
];

export type GlassGroup<T> = { id: string; label: string; icon: string; items: T[] };

/** `visible` already passed the permission filter. `labels` = role relabels. Returns only non-empty groups. */
export function buildGlassMenu<T extends { href: string; label: string }>(visible: T[], menu: UserMenu | null | undefined, labels: Record<string, string> = {}): GlassGroup<T>[] {
  const removed = new Set(REMOVED_HREFS);
  const by = new Map(visible.filter((i) => !removed.has(i.href)).map((i) => [i.href, labels[i.href] ? { ...i, label: labels[i.href] } : i]));
  const used = new Set<string>(menu?.hide ?? []);
  const defGroupOf = new Map(DEFAULT_GROUPS.flatMap((g) => g.hrefs.map((h) => [h, g.id] as const)));
  const source: Array<{ id: string; label: string; icon: string; items: Array<{ href: string; label: string | null }> }> = menu
    ? [...menu.groups].sort((a, b) => a.order - b.order)
    : DEFAULT_GROUPS.map((g) => ({ ...g, items: g.hrefs.map((href) => ({ href, label: null })) }));
  const out: GlassGroup<T>[] = source.map((g) => ({ id: g.id, label: g.label, icon: g.icon, items: [] }));
  source.forEach((g, gi) => {
    for (const e of g.items) {
      const it = by.get(e.href);
      if (!it || used.has(e.href)) continue;
      used.add(e.href); out[gi].items.push(e.label ? { ...it, label: e.label } : it);
    }
  });
  // Safety net: a permitted item the layout does not mention (a page added after the last save) joins its default group, at the end.
  for (const it of by.values()) {
    if (used.has(it.href)) continue;
    used.add(it.href);
    const gid = defGroupOf.get(it.href) ?? 'manage';
    (out.find((g) => g.id === gid) ?? out[out.length - 1])?.items.push(it);
  }
  return out.filter((g) => g.items.length > 0);
}

/** HANDOFF §4.2: old routes of removed / merged items (glass ON only). Returns the target or null. Never changes access: the target page keeps its own checks. */
export function glassRedirect(path: string, search: string, canSee: (href: string) => boolean): string | null {
  if (path === '/instagram-inbox' || path.startsWith('/instagram-inbox/') || path === '/lead-annotator') return '/';
  if (path === '/messengers' || path.startsWith('/messengers/')) return canSee('/bale-bot') ? '/bale-bot' : '/';
  if (path === '/mobile-calls') {
    const q = new URLSearchParams(search); q.set('tab', 'mobile');
    return canSee('/calls') ? `/calls?${q.toString()}` : '/';
  }
  return null;
}

/** Group of the current page (the only group open by default). */
export const activeGroupOf = <T extends { href: string }>(groups: GlassGroup<T>[], isActive: (href: string) => boolean) =>
  groups.find((g) => g.items.some((i) => isActive(i.href)))?.id ?? null;
