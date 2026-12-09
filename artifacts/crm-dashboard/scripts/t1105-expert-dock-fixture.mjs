// t1105 «منوی پایین کارشناس فروش»: flag gating, role gating, dock order (desktop / phone, admin layout), «بیشتر», badge sum, storage keys.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  EXPERT_DOCK_FLAG, expertDockOn, dockLayout, dockBadgeTotal, badgeText, readDockState, writeDockState, dockStorageKey, DOCK_DEFAULT_ORDER,
} from '../src/features/glass-ui/expert-dock-model.ts';
import { menuKindFor } from '../src/components/nav-layout.ts';

let n = 0;
const check = (name, fn) => { n++; fn(); console.log('ok', name); };
const EXPERT = ['/today', '/', '/customers', '/loan-applications', '/reminders', '/payment-orders', '/goods-purchases', '/messengers', '/internal-chat', '/chat',
  '/bale-bot', '/my-wallet', '/my-performance', '/my-work', '/calls', '/callback-requests'];
const B = { '/payment-orders': { n: 3, tone: 'g', what: 'x' }, '/loan-applications': { n: 2, tone: 'g', what: 'x' }, '/reminders': { n: 4, tone: 'r', what: 'x' },
  '/bale-bot': { n: 7, tone: 'n', what: 'x' }, '/goods-purchases': { n: 0, tone: 'r', what: 'x' } };
const keys = (l) => l.slots.map((s) => s.key);

check('flag name', () => assert.equal(EXPERT_DOCK_FLAG, 'flag.crm_glass_expert_dock_v1'));
check('flag gating: dock only when glass ON and the server sent expertDock:true', () => {
  for (const glassOn of [false, true]) for (const serverDock of [undefined, false, true]) {
    assert.equal(expertDockOn({ glassOn, serverDock, menuKind: 'expert' }), glassOn && serverDock === true, `${glassOn}/${serverDock}`);
  }
});
check('role gating: salesperson kinds only; admin / sales manager / registrar / funder keep the sidebar', () => {
  const kind = (u) => menuKindFor(u);
  assert.equal(expertDockOn({ glassOn: true, serverDock: true, menuKind: kind({ role: 'salesperson', salespersonId: 6 }) }), true, 'expert');
  assert.equal(expertDockOn({ glassOn: true, serverDock: true, menuKind: kind({ role: 'salesperson', salespersonId: 19 }) }), true, 'trainee');
  assert.equal(expertDockOn({ glassOn: true, serverDock: true, menuKind: kind({ role: 'salesperson', salespersonId: null }) }), false, 'salesperson without salespersonId → no menu kind');
  for (const role of ['admin', 'registrar', 'funder', 'accounting']) assert.equal(expertDockOn({ glassOn: true, serverDock: true, menuKind: kind({ role, salespersonId: 3 }) }), false, role);
  assert.equal(expertDockOn({ glassOn: true, serverDock: true, menuKind: null }), false);
});
check('desktop default order: امروز، دستور پرداخت، پرونده‌ها، یادآورها، عملکرد من، ربات بله، بیشتر — no gold pill', () => {
  const l = dockLayout({ visible: EXPERT, badges: B }, 'desktop');
  assert.deepEqual(keys(l), ['today', 'pay', 'files', 'rem', 'perf', 'bale', 'more']);
  assert.deepEqual(l.slots.map((s) => s.label), ['امروز', 'دستور پرداخت', 'پرونده‌ها', 'یادآورها', 'عملکرد من', 'ربات بله', 'بیشتر']);
  assert.equal(l.slots.find((s) => s.key === 'perf').href, '/my-work');
  assert.ok(!l.slots.some((s) => /مشتری جدید/.test(s.label)));
  assert.equal(l.slots[0].href, '/today', '«امروز» prefers /today');
});
check('mobile default order: امروز، دستور پرداخت، عملکرد من، پرونده‌ها، بیشتر; یادآورها + ربات بله in «بیشتر › کار هر روز»', () => {
  const l = dockLayout({ visible: EXPERT, badges: B, chatUnread: 58 }, 'mobile');
  assert.deepEqual(keys(l), ['today', 'pay', 'perf', 'files', 'more']);
  const daily = l.more.find((g) => g.id === 'daily');
  assert.deepEqual(daily.items.map((t) => t.href), ['/reminders', '/bale-bot']);
});
check('«بیشتر»: lists + account, never messengers / chat / internal chat; nothing on the dock repeated', () => {
  const l = dockLayout({ visible: EXPERT, badges: B }, 'desktop');
  const all = l.more.flatMap((g) => g.items.map((t) => t.href));
  for (const h of ['/messengers', '/chat', '/internal-chat', '/today', '/', '/payment-orders', '/loan-applications', '/reminders', '/my-work', '/bale-bot']) assert.ok(!all.includes(h), h);
  assert.deepEqual(l.more.find((g) => g.id === 'lists').items.map((t) => t.href), ['/customers', '/goods-purchases', '/calls', '/callback-requests']);
  assert.deepEqual(l.more.find((g) => g.id === 'account').items.map((t) => t.href), ['/my-wallet', '/my-performance']);
  assert.ok(!l.more.some((g) => g.id === 'daily'), 'desktop: daily items are on the dock');
});
check('display only: an item the user cannot see is skipped, never added', () => {
  const l = dockLayout({ visible: ['/', '/loan-applications', '/reminders'], badges: B }, 'desktop');
  assert.deepEqual(l.slots.map((s) => s.href ?? s.key), ['/', '/loan-applications', '/reminders', 'more']);
  const own = dockLayout({ visible: ['/today'], hasOwnBaleInbox: true, badges: {} }, 'desktop');
  assert.deepEqual(own.slots.map((s) => s.href ?? s.key), ['/today', '/bale-bot', 'more'], 'own Bale inbox (§6.1)');
});
check('badge sum desktop: handle = 3 + 2 + 4 + 7 (+ «بیشتر» 0) = 16 (mockup value)', () => {
  const l = dockLayout({ visible: EXPERT, badges: B, chatUnread: 58 }, 'desktop');
  assert.equal(l.moreBadge, null, 'desktop «بیشتر» has no badged item here and does not count chat');
  assert.equal(l.total, 16);
  assert.equal(l.total, dockBadgeTotal(l.slots));
});
check('badge sum mobile: «بیشتر» = 4 + 7 + 58 chat = 69; handle = 3 + 2 + 69 = 74 (mockup value)', () => {
  const l = dockLayout({ visible: EXPERT, badges: B, chatUnread: 58 }, 'mobile');
  assert.equal(l.moreBadge.n, 69);
  assert.equal(l.total, 74);
  assert.equal(l.total, l.slots.reduce((a, s) => a + (s.badge?.n ?? 0), 0), 'exactly the sum of the badges shown on the dock');
});
check('badge sum ignores zero / negative / missing badges; display caps at +۹۹', () => {
  assert.equal(dockBadgeTotal([{ badge: null }, { badge: { n: 0, tone: 'r', what: '' } }, { badge: { n: -3, tone: 'r', what: '' } }, { badge: { n: 5, tone: 'g', what: '' } }]), 5);
  assert.equal(badgeText(16), '۱۶'); assert.equal(badgeText(99), '۹۹'); assert.equal(badgeText(100), '+۹۹');
  const big = dockLayout({ visible: EXPERT, badges: { ...B, '/bale-bot': { n: 250, tone: 'n', what: 'x' } } }, 'desktop');
  assert.equal(big.total, 259, 'the number itself stays exact (aria-label)');
});
check('admin layout (t534u): order + membership per breakpoint; rest goes to «بیشتر»; unknown / invisible skipped', () => {
  const order = { desktop: ['/bale-bot', '/customers', '/today', '/not-a-page'], mobile: ['/reminders', '/today'] };
  const d = dockLayout({ visible: EXPERT, badges: B, order }, 'desktop');
  assert.deepEqual(d.slots.map((s) => s.href ?? s.key), ['/bale-bot', '/customers', '/today', 'more']);
  assert.deepEqual(d.more.find((g) => g.id === 'daily').items.map((t) => t.href), ['/payment-orders', '/loan-applications', '/reminders', '/my-work']);
  assert.ok(!d.more.find((g) => g.id === 'lists').items.some((t) => t.href === '/customers'), 'customers is on the dock now');
  assert.equal(d.total, 7 + d.moreBadge.n);
  const m = dockLayout({ visible: EXPERT, badges: B, order }, 'mobile');
  assert.deepEqual(m.slots.map((s) => s.href ?? s.key), ['/reminders', '/today', 'more']);
  assert.deepEqual(dockLayout({ visible: EXPERT, badges: B, order: null }, 'mobile').slots.map((s) => s.href ?? s.key), [...DOCK_DEFAULT_ORDER.mobile, 'more']);
});
check('collapsed state persists per breakpoint in localStorage (default expanded)', () => {
  const m = new Map(); const st = { getItem: (k) => m.get(k) ?? null, setItem: (k, v) => m.set(k, v) };
  assert.equal(dockStorageKey('desktop'), 'nafis.crm.expertDock.v1.desktop');
  assert.equal(readDockState('desktop', st), 'expanded');
  writeDockState('desktop', 'collapsed', st);
  assert.equal(readDockState('desktop', st), 'collapsed'); assert.equal(readDockState('mobile', st), 'expanded', 'desktop collapse does not close the phone dock');
  assert.equal(readDockState('desktop', { getItem: () => { throw new Error('private'); } }), 'expanded');
});
check('source guards: flag-off path, handle arrow points left, no big «کارهای امروز من» heading, subtitle untouched', () => {
  const shell = readFileSync(new URL('../src/components/CrmShell.tsx', import.meta.url), 'utf8');
  assert.match(shell, /const xdOn = expertDockOn\(\{ glassOn, serverDock: glassMe\?\.expertDock/);
  assert.match(shell, /\{glassOn && xdOn \? \(\s*<ExpertDock/);
  assert.equal((shell.match(/امروز، تمرکز روی قدم بعدی مشتری است\./g) ?? []).length, 2, 'header subtitle unchanged');
  const dock = readFileSync(new URL('../src/features/glass-ui/ExpertDock.tsx', import.meta.url), 'utf8');
  assert.match(dock, /chevl: <path d="M15 6l-6 6 6 6" \/>/); assert.match(dock, /<DockIc n="chevl" \/><span className="xd-grip"/);
  assert.ok(!/کارهای امروز من/.test(dock), 'no in-body page heading');
  assert.ok(!/مشتری جدید/.test(dock), 'gold pill removed (t1105 r2)');
  const css = readFileSync(new URL('../src/features/glass-ui/expert-dock.css', import.meta.url), 'utf8');
  for (const sel of css.match(/^[^@\s/*}][^{]*\{/gm) ?? []) if (!/^\s*(to|from|\d)/.test(sel)) assert.match(sel, /xd|gl-dock|data-xdock/, `unscoped selector: ${sel}`);
  assert.match(css, /width: calc\(var\(--xd-hd-w\) \+ var\(--xd-safe-r\)\); height: var\(--xd-hd-h\)/); assert.match(css, /--xd-hd-w: 44px; --xd-hd-h: 72px/);
});

check('r4: dock + collapsed handle hide (opacity 0, translateY(16px), 180ms, pointer-events none) while any modal is open', () => {
  const css = readFileSync(new URL('../src/features/glass-ui/expert-dock.css', import.meta.url), 'utf8');
  const i = css.indexOf('t1105 r4: hide the dock');
  assert.ok(i > 0, 'r4 modal-hide block present');
  const block = css.slice(i, css.indexOf('t1105 r4: «بیشتر» sheet', i));
  for (const sig of ['html[data-xdock][data-modal-open]', 'body.modal-open', 'body.nf-overlay-open',
    'body:has([aria-modal="true"]:not([hidden]))', 'body:has(.modal-backdrop:not([hidden])']) {
    for (const part of ['xd-wrap', 'xd-hd']) assert.ok(block.split('\n').some((l) => l.includes(sig) && l.includes(`.${part}`)), `signal ${sig} hides ${part}`);
  }
  assert.match(block, /opacity: 0; transform: translateY\(16px\); pointer-events: none; visibility: hidden;/);
  assert.match(block, /transition: opacity 180ms ease, transform 180ms ease, visibility 0s linear 180ms;/);
  // the dock's own «بیشتر» sheet is not a signal and is not hidden by the rule
  const rules = block.slice(block.indexOf('*/') + 2);
  assert.ok(!/xd-more/.test(rules), 'own «بیشتر» sheet not targeted');
  const dock = readFileSync(new URL('../src/features/glass-ui/ExpertDock.tsx', import.meta.url), 'utf8');
  const more = dock.slice(dock.indexOf('id="xd-more"'), dock.indexOf('id="xd-more"') + 400);
  assert.ok(!/aria-modal|role="dialog"/.test(more), 'own «بیشتر» sheet carries no dialog/aria-modal marker');
});
check('r4: «بیشتر» sheet (mobile) bottom padding includes safe-area; bottom fade overlay hides at scroll end', () => {
  const css = readFileSync(new URL('../src/features/glass-ui/expert-dock.css', import.meta.url), 'utf8');
  assert.match(css, /\.xd-more\.sheet \{ padding-bottom: calc\(28px \+ env\(safe-area-inset-bottom, 0px\)\); \}/);
  assert.match(css, /\.xd-more\.sheet::after \{[^}]*position: sticky;[^}]*pointer-events: none;/);
  assert.match(css, /\.xd-more\.sheet \{ --xd-more-fade-o: 1; animation: xd-more-fade-out linear both; animation-timeline: scroll\(self block\);/);
});
console.log(`t1105 expert dock: ${n} checks passed`);
