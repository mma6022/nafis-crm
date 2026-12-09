#!/usr/bin/env node
/* t1106: «گفتگوها» (Bale bot inbox) list rows in the dark theme — Armita's spec for [data-theme=dark] only, light unchanged.
 * Loads the real source stylesheets in bundle order (dark chunk both BEFORE and AFTER the Bale chunk, since the lazy dark
 * chunk can land on either side) into a static page with synthetic rows, and checks computed colours + WCAG contrast ≥ 4.5:1.
 * Light theme is compared with the same page without inbox-t1106-dark.css. No server, no DB, no network. */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { pathToFileURL } from 'node:url';
let chromium;
for (const c of ['playwright', '/usr/local/lib/pnpm/5/.pnpm/playwright@1.63.0-alpha-2026-08-31/node_modules/playwright/index.mjs', '/usr/local/lib/pnpm/5/node_modules/playwright-core/index.mjs']) {
  try { ({ chromium } = await import(c.startsWith('/') ? pathToFileURL(c).href : c)); break; } catch { /* next */ }
}
if (!chromium) { console.error('playwright not found'); process.exit(2); }

const here = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.resolve(here, '../src');
const SHEETS = [
  'index.css', 'theme/nafis-theme.css', 'theme/tokens.css', 'theme/theme-switch.css',
  'features/bale-workspace/bale-workspace.css', 'features/consult-tags/consult-tags.css', 'features/bale-bot/bale-bot.css',
  'features/bale-bot/bale-contact.css', 'features/customer-bale/customer-bale.css', 'features/bale-fullheight/bale-fullheight.css',
  'features/bale-bot/inbox-t1068.css', 'features/bale-bot/inbox-t1106-dark.css',
];
// theme/dark.css only @imports the two dark sheets; inline them (an inline <style> cannot resolve @import)
const DARKS = ['theme/dark-generated.css', 'theme/dark-manual.css'];
const FIX = 'features/bale-bot/inbox-t1106-dark.css';
const css = (rel) => `<style data-src="${rel}">\n${fs.readFileSync(path.join(SRC, rel), 'utf8')}\n</style>`;

const row = (id, cls, name, extra = '') => `<li class="cv-r${cls}" data-testid="bb-row-${id}"${cls.includes('sel') ? ' aria-current="true"' : ''}>
  <a class="cv-hit" href="#"></a><span class="ava c2">م</span>
  <span class="nmr"><span class="nm">${name}</span><button class="cid" type="button">#۳۱۰${id}</button></span><span class="tm">۹:۰۲</span>
  <span class="pv pvf"><span class="pt">پیش‌نمایش پیام نمونه</span><span class="tg">${extra}</span></span>
  ${cls.includes('mu') ? '<span class="mud"></span>' : cls.includes('un') ? '<span class="ub">۲</span>' : ''}</li>`;
const html = (theme, darkFirst, withFix) => {
  const sheets = SHEETS.filter((s) => withFix || s !== FIX);
  const links = darkFirst ? [...DARKS.map(css), ...sheets.map(css)] : [...sheets.map(css), ...DARKS.map(css)];
  return `<!doctype html><html dir="rtl" lang="fa"${theme === 'dark' ? ' data-theme="dark" class="dark"' : ''}><head><meta charset="utf-8">${links.join('\n')}</head>
<body><div class="app-main"><div class="bbt bw-on bw-fh bc-on" dir="rtl"><main class="pg bbpg"><div class="bx"><section class="pane lst"><ul class="cvl">
${row(1, '', 'مشتری نمونه ۱')}
${row(2, '', 'مشتری نمونه ۲', '<span class="chip mut">در انتظار شماره</span>')}
${row(3, ' un', 'مشتری نمونه ۳', '<span class="ct-root ct-row-chips"><span class="ct-tg" style="--tg-bg:#DCE6FB;--tg-fg:#1B3A8A;--tg-bd:#A9BEF0"><span class="tx">پیگیری</span></span></span>')}
${row(4, ' sel', 'مشتری نمونه ۴')}
${row(5, ' mu', 'مشتری نمونه ۵')}
</ul></section></div></main></div></div></body></html>`;
};

let pass = 0, fail = 0;
const ok = (cond, msg) => { if (cond) { pass++; console.log('  ok  ', msg); } else { fail++; console.log('  FAIL', msg); } };

const probe = async (page) => page.evaluate(() => {
  const pane = getComputedStyle(document.querySelector('.pane.lst')).backgroundColor;
  const parse = (s) => {
    let m = s.match(/rgba?\(([^)]+)\)/);
    if (m) { const p = m[1].split(/[ ,/]+/).filter(Boolean).map(Number); return { rgb: p.slice(0, 3), a: p.length > 3 ? p[3] : 1 }; }
    m = s.match(/color\(srgb ([^)]+)\)/);
    if (m) { const p = m[1].split(/[ \/]+/).filter(Boolean).map(Number); return { rgb: p.slice(0, 3).map((v) => v * 255), a: p.length > 3 ? p[3] : 1 }; }
    return null;
  };
  const over = (top, bottom) => top.rgb.map((c, i) => top.a * c + (1 - top.a) * bottom[i]);
  const lum = (rgb) => { const f = (c) => { c /= 255; return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; }; return 0.2126 * f(rgb[0]) + 0.7152 * f(rgb[1]) + 0.0722 * f(rgb[2]); };
  const cr = (a, b) => { const x = lum(a), y = lum(b); return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05); };
  const paneRgb = parse(pane).rgb;
  const cv = document.createElement('canvas'); cv.width = cv.height = 1; const cx = cv.getContext('2d', { willReadFrequently: true });
  const px = (cssColor, under) => { cx.clearRect(0, 0, 1, 1); if (under) { cx.fillStyle = `rgb(${under.join(',')})`; cx.fillRect(0, 0, 1, 1); } cx.fillStyle = cssColor; cx.fillRect(0, 0, 1, 1); const d = cx.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2]]; };
  const out = { pane, paneRgb: px(pane), rows: {} };
  for (const li of document.querySelectorAll('li.cv-r')) {
    const cs = getComputedStyle(li); const bg = parse(cs.backgroundColor); const bgRgb = over(bg, paneRgb);
    const nm = li.querySelector('.nmr .nm'), pv = li.querySelector('.pv .pt'), tm = li.querySelector('.tm');
    const chip = li.querySelector('.chip'), tag = li.querySelector('.ct-tg'), cid = li.querySelector('.cid');
    const before = getComputedStyle(li, '::before');
    const r = { cls: li.className, bg: cs.backgroundColor, shadow: cs.boxShadow, nm: getComputedStyle(nm).color, nmWeight: getComputedStyle(nm).fontWeight,
      pv: getComputedStyle(pv).color, tm: getComputedStyle(tm).color, cidBg: getComputedStyle(cid).backgroundColor, cidFg: getComputedStyle(cid).color,
      bracket: `${before.borderTopColor} ${before.borderTopWidth}` };
    r.bgRgb = bgRgb.map(Math.round);
    r.crName = +cr(px(r.nm, bgRgb), bgRgb).toFixed(2); r.crPv = +cr(px(r.pv, bgRgb), bgRgb).toFixed(2); r.crTm = +cr(px(r.tm, bgRgb), bgRgb).toFixed(2);
    if (chip) { const cb = px(getComputedStyle(chip).backgroundColor, bgRgb); r.chip = `${getComputedStyle(chip).backgroundColor} / ${getComputedStyle(chip).color}`; r.crChip = +cr(px(getComputedStyle(chip).color, cb), cb).toFixed(2); }
    if (tag) { const tb = px(getComputedStyle(tag).backgroundColor, bgRgb); r.tag = `${getComputedStyle(tag).backgroundColor} / ${getComputedStyle(tag).color}`; r.crTag = +cr(px(getComputedStyle(tag).color, tb), tb).toFixed(2); }
    const kb = px(r.cidBg, bgRgb); r.crCid = +cr(px(r.cidFg, kb), kb).toFixed(2);
    out.rows[li.dataset.testid.replace('bb-row-', '')] = r;
  }
  return out;
});

const browser = await chromium.launch({ executablePath: process.env.CHROME || '/usr/bin/google-chrome', args: ['--disable-dev-shm-usage'] });
const results = {};
for (const theme of ['dark', 'light']) for (const darkFirst of [true, false]) for (const withFix of [true, false]) {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  await page.setContent(html(theme, darkFirst, withFix), { waitUntil: 'load' });
  const base = await probe(page);
  // hover on the read row
  await page.hover('[data-testid="bb-row-1"]');
  base.rows['1'].hoverBg = await page.evaluate(() => getComputedStyle(document.querySelector('[data-testid="bb-row-1"]')).backgroundColor);
  results[`${theme}|dark${darkFirst ? 'First' : 'Last'}|${withFix ? 'fix' : 'nofix'}`] = base;
  await page.close();
}
await browser.close();

const norm = (s) => s.replace(/\s+/g, '').replace(/,1\)$/, ')').replace(/([,(])0\./g, '$1.');
for (const order of ['darkFirst', 'darkLast']) {
  console.log(`\n== dark theme, dark chunk ${order === 'darkFirst' ? 'before' : 'after'} the Bale chunk`);
  const R = results[`dark|${order}|fix`].rows;
  ok(norm(R['1'].bg) === 'rgba(255,255,255,.03)', `read row bg ${R['1'].bg} = rgba(255,255,255,.03)`);
  ok(norm(R['2'].bg) === 'rgba(255,255,255,.03)', `«در انتظار شماره» row bg ${R['2'].bg} = normal (status only on its chip)`);
  ok(norm(R['1'].nm) === 'rgb(232,236,248)', `read row name ${R['1'].nm} = #E8ECF8`);
  ok(norm(R['1'].pv) === 'rgb(169,179,209)' && norm(R['1'].tm) === 'rgb(169,179,209)', `secondary text ${R['1'].pv} / ${R['1'].tm} = #A9B3D1`);
  for (const k of ['3', '5']) {
    ok(norm(R[k].bg) === 'rgba(212,175,55,.08)', `${k === '3' ? 'unread' : 'marked-unread'} row bg ${R[k].bg} = rgba(212,175,55,.08)`);
    ok(/rgb\(212, ?175, ?55\) -3px 0px 0px 0px inset/.test(R[k].shadow), `${k === '3' ? 'unread' : 'marked-unread'} 3px gold bar on the start (right) edge: ${R[k].shadow}`);
    ok(+R[k].nmWeight >= 700, `unread name bold (${R[k].nmWeight})`);
  }
  ok(norm(R['1'].hoverBg) === 'rgba(255,255,255,.06)', `hover bg ${R['1'].hoverBg} = rgba(255,255,255,.06)`);
  ok(norm(R['4'].bg) === 'rgba(91,110,225,.18)', `selected row bg ${R['4'].bg} = rgba(91,110,225,.18)`);
  ok(/rgba\(140, ?160, ?255, ?0?\.35\) 0px 0px 0px 1px inset/.test(R['4'].shadow), `selected border ${R['4'].shadow}`);
  ok(/rgba\(140, ?160, ?255, ?0?\.35\)/.test(R['4'].bracket), `selected «open bracket» ${R['4'].bracket}`);
  for (const [k, r] of Object.entries(R)) {
    for (const [lbl, v] of [['name', r.crName], ['preview', r.crPv], ['time', r.crTm], ['#ID', r.crCid], ['chip', r.crChip], ['tag', r.crTag]]) {
      if (v == null) continue;
      ok(v >= 4.5, `row ${k} ${lbl} contrast ${v}:1`);
    }
  }
}
console.log('\n== light theme unchanged (with vs without inbox-t1106-dark.css)');
for (const order of ['darkFirst', 'darkLast']) {
  const a = JSON.stringify(results[`light|${order}|fix`].rows), b = JSON.stringify(results[`light|${order}|nofix`].rows);
  ok(a === b, `light rows identical (${order})`);
}
const L = results['light|darkLast|fix'].rows;
ok(norm(L['1'].bg) === 'rgb(255,255,255)' && norm(L['4'].bg) === 'rgb(255,255,255)', `light read/selected rows stay white (${L['1'].bg}, ${L['4'].bg})`);
ok(norm(L['5'].bg) === 'rgb(253,228,228)', `light marked-unread stays #FDE4E4 (${L['5'].bg})`);
console.log(`\nt1106 fixture: ${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
