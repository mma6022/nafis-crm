/* t1069 «تم تیره» UI guards (flag.dark_theme_v1, OFF by default). Run: node --experimental-strip-types scripts/t1069-dark-theme-fixture.mjs */
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import * as T from '../src/theme/dark-theme.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

/* 1) preference storage: per user, three values, default «مطابق سیستم», junk ignored */
const mem = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => void m.set(k, String(v)), removeItem: (k) => void m.delete(k), m }; };
const st = mem();
assert.equal(T.readPref(7, st), 'system');
T.writePref(7, 'dark', st); assert.equal(T.readPref(7, st), 'dark'); assert.equal(T.readPref(8, st), 'system', 'per user');
assert.equal(st.getItem(T.BOOT_KEY), 'dark');
st.setItem(T.prefKey(9), 'purple'); assert.equal(T.readPref(9, st), 'system');
T.clearBoot(st); assert.equal(st.getItem(T.BOOT_KEY), null);
assert.deepEqual(T.THEME_PREFS, ['light', 'dark', 'system']);
assert.deepEqual(Object.values(T.THEME_LABELS), ['روشن', 'تیره', 'مطابق سیستم']);
assert.equal(T.resolveTheme('system', true), 'dark'); assert.equal(T.resolveTheme('system', false), 'light');
assert.equal(T.resolveTheme('light', true), 'light'); assert.equal(T.resolveTheme('dark', false), 'dark');

/* 2) staff CRM only: portal, login and pay pages never get the theme */
for (const p of ['/', '/customers/5', '/social-hub', '/today', '/crm/my-work']) assert.equal(T.themeApplies(p), true, p);
for (const p of ['/customer', '/customer/loans', '/login', '/wallet/top-up', '/wallet/top-up/result', '/~abcdefghijklmn']) assert.equal(T.themeApplies(p), false, p);
/* the inline pre-paint script in index.html uses the same exclusion + only runs with the boot marker */
const html = read('index.html');
assert.match(html, /nafis\.theme\.boot/); assert.match(html, /\(customer\|login\|wallet\)/);
assert.ok(html.indexOf('nafis.theme.boot') > html.indexOf('</title>'));

/* 3) flag OFF = nothing loaded: the dark stylesheet is only a dynamic import, never a static one */
for (const f of ['src/main.tsx', 'src/App.tsx', 'src/components/CrmShell.tsx', 'src/theme/DarkThemeBoot.tsx']) {
  assert.doesNotMatch(read(f), /import\s+['"][^'"]*dark(-generated|-manual)?\.css['"]/, `${f} must not statically import the dark css`);
}
assert.match(read('src/theme/dark-theme.ts'), /import\('\.\/dark\.css'\)/);
assert.match(read('src/theme/DarkThemeBoot.tsx'), /me && !me\.enabled\) \{ resetTheme\(\); clearBoot\(\)/);
assert.match(read('src/theme/DarkThemeBoot.tsx'), /if \(!me\?\.enabled \|\| userId == null\) return null;/, 'switcher hidden while the flag is OFF');
assert.match(read('src/components/CrmShell.tsx'), /<ThemeSwitcher userId=\{user\?\.id\} \/>/);

/* 4) generated stylesheet: every rule is scoped to the dark attribute (inert unless the attribute is set), no @import, no light-theme output */
const gen = read('src/theme/dark-generated.css');
const body = gen.replace(/\/\*[\s\S]*?\*\//g, '');
let depth = 0, unscoped = 0, rules = 0, buf = '';
for (const ch of body) {
  if (ch === '{') { const sel = buf.trim(); if (depth === 0 || /^@(media|supports|container|layer)/.test(buf.trim()) === false) { if (!sel.startsWith('@')) { rules++; if (!sel.split(/,(?![^()\[\]]*[)\]])/).every((x) => x.trim().startsWith('html[data-theme="dark"]'))) { unscoped++; if (unscoped < 4) console.log('unscoped:', sel.slice(0, 120)); } } } buf = ''; depth++; }
  else if (ch === '}') { depth--; buf = ''; }
  else if (ch === ';' && depth > 0) { buf = ''; }
  else buf += ch;
}
assert.ok(rules > 5000, `expected thousands of generated rules, got ${rules}`);
assert.equal(unscoped, 0, 'every generated selector starts with html[data-theme="dark"]');
assert.doesNotMatch(body, /@import/);

/* 5) palette contrast (WCAG AA) on page / card / raised surfaces */
const lin = (c) => { c /= 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
const lum = (h) => { const n = [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)); return 0.2126 * lin(n[0]) + 0.7152 * lin(n[1]) + 0.0722 * lin(n[2]); };
const cr = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
const surfaces = ['#0D1224', '#182040', '#1E2647', '#263052']; // page, card, raised layers (Armita r1)
for (const fg of ['#E8ECF8', '#BCC5DC', '#9DA9C6', '#8F9BB9', '#A9B5FF', '#E9B85C', '#5FD6A0', '#FF9AA5', '#F0B95A']) for (const bg of surfaces) assert.ok(cr(fg, bg) >= 4.5, `${fg} on ${bg} = ${cr(fg, bg).toFixed(2)}`);
for (const [bg, fg] of [['#4256BE', '#FFFFFF'], ['#4966AF', '#FFFFFF'], ['#C0263D', '#FFFFFF'], ['#F2B84B', '#0D1224']]) assert.ok(cr(bg, fg) >= 4.5, `${fg} on ${bg}`);

/* 5b) Armita r1: chart series / disabled labels / logo / sidebar / no-flash / account-synced preference */
for (const fg of ['#A9B5FF', '#E9B85C']) for (const bg of surfaces) assert.ok(cr(fg, bg) >= 3, `chart series ${fg} on ${bg}`);
for (const bg of surfaces) assert.ok(cr('#8F9BB9', bg) >= 3, `disabled label #8F9BB9 on ${bg}`);
const manual = read('src/theme/dark-manual.css');
for (const needle of ['#080C1C', '--chart-s1: #A9B5FF', '--chart-s2: #E9B85C', '--chart-grid: #2C3659', '.bar { background: #A9B5FF', '#3A4570', '#BCC5DC', '.sh-prog { background: #2C3659', 'color: #8F9BB9; background: transparent']) assert.ok(manual.includes(needle), `dark-manual.css has ${needle}`);
assert.match(manual, /brightness\(0\) invert\(1\) !important; opacity: 1 !important/, 'logo is white in dark (wins over the generic image dim rule)');
const sr = read('src/pages/SalesReports.tsx');
assert.match(sr, /var\(--chart-s1, var\(--nf-brand-600\)\)/); assert.match(sr, /var\(--chart-grid, var\(--nf-line\)\)/); assert.match(sr, /var\(--chart-s2, var\(--nf-ink-faint\)\)/);
const indexHtml = read('index.html');
assert.match(indexHtml, /nfdt-preboot/, 'inline script keeps the page dark until the lazy dark css is in');
assert.match(indexHtml, /nafis\.theme\.boot/);
const boot = read('src/theme/DarkThemeBoot.tsx');
assert.match(boot, /\/api\/dark-theme\/pref/, 'preference is saved on the account'); assert.match(boot, /serverPref/, 'server value wins once loaded');
assert.match(read('src/theme/dark-theme.ts'), /dropPreboot/);

/* 6) the header subtitle stays as is */
const shell = read('src/components/CrmShell.tsx');
assert.equal((shell.match(/امروز، تمرکز روی قدم بعدی مشتری است\./g) || []).length, 2, 'both header subtitles untouched');
console.log(`t1069 dark-theme UI fixture ok (${rules} generated rules)`);
