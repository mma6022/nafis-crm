/**
 * t1123 — the sidebar shell must never stack. Bug: on «کارهای امروز» (and the customer file that redirects to it) the desktop sidebar
 * rendered ABOVE the page and the content started a full screen lower, because a route stylesheet turned the shared `.app-shell`
 * row into a column. Contract (theme/shell-layout.css, ≥1024px): sidebar = fixed-width column on the right, `.app-main` beside it with
 * `grid-template-columns: auto minmax(0, 1fr)`, wide tables / kanbans scroll inside their own column.
 *
 *   node scripts/shell-layout-t1123-fixture.mjs                      # static guards only (always run)
 *   SHELL_LAYOUT_BASE=http://127.0.0.1:42123 SHELL_LAYOUT_TOKENS="admin=<crm_session>,expert=<crm_session>" \
 *     node scripts/shell-layout-t1123-fixture.mjs                    # + every route × 1024/1280/1440/1920 × dark/light in a real browser
 * Browser part runs against a LOCAL scratch stack with synthetic data only (never live). Tokens are read from the environment and never printed.
 * Optional: SHELL_LAYOUT_CUSTOMER_ID=<an existing customer id>  SHELL_LAYOUT_WIDTHS=1280  SHELL_LAYOUT_THEMES=dark  SHELL_LAYOUT_ROUTES=/today,/customers  SHELL_LAYOUT_OUT=table.json  SHELL_LAYOUT_CHROME=/usr/bin/google-chrome
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const src = path.join(root, 'src');
let n = 0;
const check = (name, ok, detail = '') => { n += 1; if (!ok) throw new Error(`FAIL ${n} ${name}${detail ? `: ${detail}` : ''}`); console.log(`ok ${n} ${name}`); };

/* ---------- 1) static guards ---------- */
const read = (p) => fs.readFileSync(path.join(src, p), 'utf8');
const stripComments = (css) => css.replace(/\/\*[\s\S]*?\*\//g, '');
const shellCss = stripComments(read('theme/shell-layout.css'));
check('shell-layout.css: ≥1024 grid, sidebar column + minmax(0,1fr) content, pinned with !important',
  /@media \(min-width: 1024px\)/.test(shellCss)
  && /display:\s*grid\s*!important/.test(shellCss)
  && /grid-template-columns:\s*auto minmax\(0,\s*1fr\)\s*!important/.test(shellCss)
  && /\.gl-side/.test(shellCss) && /\.app-sidebar/.test(shellCss));
check('shell-layout.css is imported with the base styles (main.tsx)', /import '\.\/theme\/shell-layout\.css';/.test(read('main.tsx')));

const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(d, e.name)) : e.name.endsWith('.css') ? [path.join(d, e.name)] : []);
const offenders = [];
for (const f of walk(src)) {
  const rel = path.relative(src, f);
  if (rel === 'theme/shell-layout.css' || rel === 'index.css') continue; // index.css owns the base `.app-shell` row; shell-layout.css owns the desktop grid
  const css = stripComments(fs.readFileSync(f, 'utf8'));
  for (const m of css.matchAll(/([^{}]+)\{([^{}]*)\}/g)) {
    if (!/(^|;|\s)(display|flex-direction|flex-wrap|grid-template-columns|grid-template-areas|grid-auto-flow)\s*:/.test(m[2])) continue;
    for (const sel of m[1].split(',')) {
      const last = sel.trim().split(/\s*[>+~]\s*|\s+/).pop();
      // a rule whose TARGET is the shell itself, for any shell other than the sidebar-less sales shell v2
      if (/\.app-shell\b/.test(last) && !/\.ssv2/.test(last)) offenders.push(`${rel}: ${sel.trim().replace(/\s+/g, ' ')}`);
    }
  }
}
check('no route/feature stylesheet restructures the shared `.app-shell` (display / direction / grid) except the sidebar-less .ssv2', offenders.length === 0, offenders.join(' | '));
const dci = stripComments(read('features/daily-customer-inline/dci.css'));
check('dci.css: the shell column stack is .ssv2-only', !/\.app-shell,\s*body:has\(\[data-testid="dci-page"\]\) \.app-shell\.ssv2 \{[^}]*flex-direction:\s*column/.test(dci)
  && /\.app-shell\.ssv2 \{\s*display:\s*flex;\s*flex-direction:\s*column;\s*\}/.test(dci));
check('header subtitle unchanged', fs.readFileSync(path.join(src, 'components/CrmShell.tsx'), 'utf8').includes('امروز، تمرکز روی قدم بعدی مشتری است.'));

/* ---------- 2) browser: every route × width × theme ---------- */
const base = process.env.SHELL_LAYOUT_BASE;
if (!base) { console.log('browser part skipped (set SHELL_LAYOUT_BASE + SHELL_LAYOUT_TOKENS to run every route in Chrome)'); console.log(`ALL OK (${n} static checks)`); process.exit(0); }

const PARAMS = { ':id?': '', ':id': '1', ':sp': '2', ':date': '2026-12-08' };
const CUSTOMER_ID = process.env.SHELL_LAYOUT_CUSTOMER_ID || '1'; // an id that exists on the scratch DB, so «پرونده مشتری» renders instead of redirecting
const appSrc = read('App.tsx');
let routes = [...appSrc.matchAll(/<Route path="([^"]+)"/g)].map((m) => m[1])
  .filter((p) => p !== '/' && p !== '/login' && !p.startsWith('/wallet/top-up'));
const expanded = new Set();
for (const r of routes) {
  let p = r === '/customers/:id' ? `/customers/${CUSTOMER_ID}` : r; for (const [k, v] of Object.entries(PARAMS)) p = p.split(k).join(v);
  expanded.add(p.replace(/\/+$/, '') || '/');
  if (r.endsWith(':id?')) expanded.add(`${r.replace(':id?', '')}1`.replace(/\/\/+/g, '/'));
}
expanded.add('/this-route-does-not-exist'); // NotFound renders inside the shell too
let list = [...expanded];
if (process.env.SHELL_LAYOUT_ROUTES) list = process.env.SHELL_LAYOUT_ROUTES.split(',');
const widths = (process.env.SHELL_LAYOUT_WIDTHS || '1024,1280,1440,1920').split(',').map(Number);
const themes = (process.env.SHELL_LAYOUT_THEMES || 'dark,light').split(',');
const tokens = Object.fromEntries((process.env.SHELL_LAYOUT_TOKENS || '').split(',').filter(Boolean).map((kv) => { const i = kv.indexOf('='); return [kv.slice(0, i), kv.slice(i + 1)]; }));
if (!Object.keys(tokens).length) throw new Error('SHELL_LAYOUT_TOKENS="admin=<token>,expert=<token>" is required with SHELL_LAYOUT_BASE');

const { default: puppeteer } = await import('puppeteer-core');
const PROBE = () => {
  const box = (el) => { if (!el) return null; const b = el.getBoundingClientRect(); return { l: Math.round(b.left), t: Math.round(b.top), r: Math.round(b.right), b: Math.round(b.bottom) }; };
  const shown = (el) => { if (!el) return false; const s = getComputedStyle(el); const b = el.getBoundingClientRect(); return s.display !== 'none' && s.visibility !== 'hidden' && b.width > 0 && b.height > 0; };
  const side = ['.gl-side', '.app-sidebar'].map((s) => document.querySelector(s)).find(shown) || null;
  const de = document.documentElement;
  return { side: box(side), main: box(document.querySelector('.app-main')), scrollW: de.scrollWidth, clientW: de.clientWidth, path: location.pathname };
};
const verdict = (m) => {
  if (!m.main) return 'NO-MAIN';
  const out = [];
  if (m.side) {
    if (m.main.t > m.side.t + 2) out.push('CONTENT-BELOW-SIDEBAR');       // content top must not be lower than the sidebar top (glass sidebar floats 14px; content may start higher, never lower)
    if (m.side.t - m.main.t > 16) out.push('CONTENT-FAR-ABOVE-SIDEBAR');   // …and ≈ the same line
    const ox = Math.min(m.main.r, m.side.r) - Math.max(m.main.l, m.side.l), oy = Math.min(m.main.b, m.side.b) - Math.max(m.main.t, m.side.t);
    if (ox > 4 && oy > 4) out.push('CONTENT-UNDER-SIDEBAR');
  } else if (m.main.t > 4) out.push('MAIN-OFFSET');
  if (m.scrollW > m.clientW + 1) out.push('PAGE-HSCROLL');
  return out.join('+') || 'OK';
};

const browser = await puppeteer.launch({ executablePath: process.env.SHELL_LAYOUT_CHROME || '/usr/bin/google-chrome', headless: true, args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const table = []; const bad = [];
try {
  for (const [who, token] of Object.entries(tokens)) {
    for (const width of widths) for (const theme of themes) {
      const ctx = await browser.createBrowserContext();
      await ctx.setCookie({ name: 'crm_session', value: token, url: base });
      for (const route of list) {
        const page = await ctx.newPage();
        await page.setViewport({ width, height: 800 });
        await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: theme }]);
        let m = null;
        try {
          await page.goto(base + route, { waitUntil: 'load', timeout: 30000 });
          await page.waitForSelector('.app-main', { timeout: 12000 }).catch(() => {});
          await new Promise((r) => setTimeout(r, 1200));
          m = await page.evaluate(PROBE);
        } catch (e) { m = { main: null, err: String(e).slice(0, 120) }; }
        const v = verdict(m); table.push({ who, route, width, theme, final: m.path, v });
        if (v !== 'OK') bad.push(`${who} ${route} → ${m.path ?? '?'} @${width} ${theme}: ${v}`);
        await page.close();
      }
      await ctx.close();
    }
  }
} finally { await browser.close(); }
if (process.env.SHELL_LAYOUT_OUT) fs.writeFileSync(process.env.SHELL_LAYOUT_OUT, JSON.stringify(table, null, 1));
check(`${table.length} route×user×width×theme cells: content top ≈ sidebar top, nothing under the sidebar, no horizontal page overflow`, bad.length === 0, `\n  ${bad.join('\n  ')}`);
console.log(`ALL OK (${n} checks)`);
