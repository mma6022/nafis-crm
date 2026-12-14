/**
 * Sidebar layout by role (SIDEBAR-FILTER-PROPOSAL.md + PM 2026-10-26 17:10 Tehran).
 * DISPLAY ONLY: applied after CrmShell's permission filter, so it can only re-order, re-label or move an item
 * under «بیشتر». It never grants an item the user cannot already see, and hiding an item never changes
 * access — every route stays reachable by link/URL with the same permission checks as before.
 * Roles without a layout here (funder, accounting, salesperson without salespersonId) keep the old grouped menu.
 */
import { isTraineeUi, UI_TRAINEE_SALESPERSON_IDS } from '../lib/trainees.ts';
export type MenuKind = 'expert' | 'trainee' | 'registrar' | 'admin' | 'expertLocked';
export type MainEntry = { href: string; label?: string; fallback?: string } | { action: 'assistant'; label: string };
export type MoreGroup = { id: string; label?: string; hrefs: string[] };
export type RoleMenu = { main: MainEntry[]; more: MoreGroup[]; hide?: string[]; shortcuts: string[] };

/** t1105: trainees come from lib/trainees.ts (server isTrainee; the fallback list is empty — was [19, 22]). */
export const TRAINEE_SALESPERSON_IDS: readonly number[] = UI_TRAINEE_SALESPERSON_IDS;

export const menuKindFor = (user?: { role?: string | null; salespersonId?: number | null; isTrainee?: boolean | null } | null): MenuKind | null => {
  if (!user) return null;
  if (user.role === 'admin') return 'admin';
  if (user.role === 'registrar') return 'registrar';
  if (user.role === 'salesperson' && user.salespersonId) return isTraineeUi(user) ? 'trainee' : 'expert';
  return null;
};

export const ROLE_MENUS: Record<MenuKind, RoleMenu> = {
  // expert lockdown (flag.expert_lockdown, users 2/3/8 only): the 4 allowed areas + messenger, nothing under «بیشتر».
  expertLocked: {
    main: [
      { href: '/today', label: 'کارهای امروز من' },
      { href: '/customers', label: 'مشتریان من' }, // SALES-FIXES 480000: shown only while the server lists /customers in allowedPages (flag.sf480_open_lists)
      { href: '/loan-applications', label: 'پرونده‌های من' },
      { href: '/customer-segments', label: 'گزارش مشتریان' },
      { href: '/sales-kpi', label: 'شاخص‌های فروش' },
      { href: '/payment-orders' },
      { href: '/goods-purchases' },
      { href: '/messengers', label: 'گفتگو در پیام‌رسان‌ها' },
      { href: '/internal-chat' },
      { action: 'assistant', label: 'چت دستیار' },
    ],
    more: [{ id: 'more', hrefs: [] }],
    shortcuts: ['/today', '/loan-applications', '/messengers', '/internal-chat'],
  },
  // PM: exactly these 8; everything else (incl. the proposal's «حذف از منو» items) goes under «بیشتر».
  expert: {
    main: [
      { href: '/', label: 'کارهای امروز من' }, // «کارهای امروز من» page does not exist yet → nearest existing page
      { href: '/today' }, // crm-daily-plan: only present when flag.daily_plan is ON (then «/my-queue» is filtered out)
      { href: '/my-queue' }, // crm-call-queue: only present when flag.queue is ON (otherwise filtered out before layout)
      { href: '/customers', label: 'مشتری‌های من' },
      { href: '/loan-applications', label: 'پرونده‌های وام من' },
      { href: '/payment-orders' },
      { href: '/messengers', label: 'گفتگو در پیام‌رسان‌ها' },
      { href: '/internal-chat' },
      { href: '/my-performance', label: 'عملکرد و پورسانت من', fallback: '/sales-commissions' },
      { action: 'assistant', label: 'چت دستیار' },
    ],
    more: [{ id: 'more', hrefs: ['/reminders', '/calls', '/callback-requests', '/consultations', '/loan-plans', '/smart-filing', '/goods-purchases', '/chat', '/phone', '/settings/bale', '/mobile-calls', '/my-wallet', '/sales-commissions', '/contracts', '/wallet-management', '/bank-accounts', '/customer-segments', '/sales-kpi'] }],
    shortcuts: ['/', '/customers', '/messengers', '/internal-chat'],
  },
  // «کارهای امروز من» for trainees is UNDECIDED → «/» keeps its old label.
  // TRAINEE-PERM (Mohammad 2026-11-03 t744u): «دستور پرداخت» and «خرید کالا» shown to trainees. Display only — trainees share the
  // salesperson role, so their server permissions and own-customer scoping are exactly the experts' (no create/admin-approve/pay).
  trainee: {
    main: [{ href: '/' }, { href: '/customers', label: 'مشتری‌های من' }, { href: '/loan-applications', label: 'پرونده‌های وام من' }, { href: '/payment-orders' }, { href: '/goods-purchases' }, { href: '/reminders' }, { href: '/loan-plans' }, { href: '/internal-chat' }],
    more: [{ id: 'more', hrefs: ['/calls', '/consultations', '/callback-requests', '/my-wallet', '/chat', '/phone', '/customer-segments', '/sales-kpi'] }],
    hide: ['/mobile-calls', '/contracts', '/sales-commissions', '/my-performance', '/wallet-management', '/bank-accounts', '/messengers'],
    shortcuts: ['/', '/customers', '/reminders', '/internal-chat'],
  },
  registrar: {
    main: [{ href: '/', label: 'کارتابل ثبت من' }, { href: '/loan-applications' }, { href: '/smart-filing' }, { href: '/goods-purchases' }, { href: '/internal-chat' }],
    more: [{ id: 'more', hrefs: ['/customers', '/contracts', '/loan-plans', '/payment-orders', '/reminders', '/chat', '/phone', '/instagram-inbox'] }],
    hide: ['/calls', '/consultations', '/callback-requests', '/sales-commissions', '/my-performance', '/wallet-management', '/bank-accounts', '/messengers', '/mobile-calls'],
    shortcuts: ['/', '/loan-applications', '/smart-filing', '/internal-chat'],
  },
  // Admin: nothing removed, only re-ordered; the other 24 items sit under a grouped «بیشتر».
  admin: {
    main: [{ href: '/', label: 'داشبورد مدیر فروش' }, { href: '/loan-applications' }, { href: '/customers' }, { href: '/calls' }, { href: '/goods-purchases' }, { href: '/payment-orders' }, { href: '/internal-chat' }, { href: '/sales-reports' }, { href: '/attendance' }, { href: '/customer-segments' }, { href: '/sales-kpi' }, { href: '/site-analytics' }, { href: '/settings/assistants' }],
    more: [
      { id: 'sales', label: 'فروش', hrefs: ['/daily-plans', '/reminders', '/consultations', '/callback-requests', '/smart-filing', '/loan-plans', '/document-catalog', '/contracts'] },
      { id: 'finance', label: 'مالی', hrefs: ['/sales-commissions', '/my-performance', '/my-wallet', '/wallet-management', '/bank-accounts', '/accounting'] },
      { id: 'comms', label: 'پیام و تلفن', hrefs: ['/chat', '/messengers', '/settings/bale', '/instagram-inbox', '/social-hub', '/announcements', '/mobile-calls', '/phone', '/call-center'] },
      { id: 'exceptions', label: 'استثناها', hrefs: ['/manual-verifications', '/credit-rank-overrides'] },
      { id: 'manage', label: 'مدیریت', hrefs: ['/settings/links'] }, // links v1.0 («بیشتر > مدیریت > صفحه‌ی لینک‌ها»); empty → hidden while the flag is off
      { id: 'settings', label: 'تنظیمات', hrefs: ['/social-monitor-reports', '/voice-notes-usage', '/users', '/settings/notifications', '/settings/releases'] },
    ],
    shortcuts: ['/', '/loan-applications', '/customers', '/internal-chat'],
  },
};

export type LaidOut<T> = { main: Array<{ kind: 'link'; item: T } | { kind: 'assistant'; label: string }>; more: Array<{ id: string; label?: string; items: T[] }>; shortcuts: T[] };

/** `visible` = items that already passed the permission filter. Pure re-arrangement of that list. */
export function layoutFor<T extends { href: string; label: string }>(kind: MenuKind, visible: T[]): LaidOut<T> {
  const cfg = ROLE_MENUS[kind];
  const by = new Map(visible.map((i) => [i.href, i]));
  const used = new Set<string>();
  const main: LaidOut<T>['main'] = [];
  for (const e of cfg.main) {
    if ('action' in e) { main.push({ kind: 'assistant', label: e.label }); continue; }
    const href = by.has(e.href) ? e.href : e.fallback && by.has(e.fallback) ? e.fallback : null;
    if (!href || used.has(href)) continue;
    used.add(href); main.push({ kind: 'link', item: { ...by.get(href)!, label: e.label ?? by.get(href)!.label } });
  }
  const hidden = new Set(cfg.hide ?? []);
  const more = cfg.more.map((g) => ({ id: g.id, label: g.label, items: g.hrefs.filter((h) => by.has(h) && !used.has(h) && !hidden.has(h)).map((h) => (used.add(h), by.get(h)!)) }));
  // Safety net: a permitted item this layout does not mention (e.g. a future page) is never lost — it goes to «بیشتر».
  const rest = visible.filter((i) => !used.has(i.href) && !hidden.has(i.href));
  if (rest.length) more[more.length - 1].items.push(...rest);
  const mainItems = main.flatMap((m) => (m.kind === 'link' ? [m.item] : []));
  const shortcuts = cfg.shortcuts.map((h) => mainItems.find((i) => i.href === h) ?? null).filter((i): i is T => Boolean(i));
  return { main, more: more.filter((g) => g.items.length), shortcuts };
}
