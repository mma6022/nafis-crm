#!/usr/bin/env node
/* t1138 «ایموجی در گفتگوی بله» (flag.bale_chat_emoji_v1, OFF by default) fixture.
   A) pure helpers (emoji-model.ts): caret insert, grapheme count (Intl.Segmenter + fallback), per-user recents.
   B) real Bale inbox (BaleBotInbox) mounted in headless Chrome with a mocked API: flag OFF → no emoji button and the old
      code-point counter; flag ON → button next to «پیوست», popover, caret insert, stays open after picks, recents, Esc / outside
      click / button close, mobile sheet + modal-open signal. Synthetic data only; every non-local request is aborted. */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';
import { execSync } from 'node:child_process';

const here = path.dirname(fileURLToPath(import.meta.url));
const dash = path.resolve(here, '..');
const req = createRequire(path.join(dash, 'package.json'));
let pass = 0, fail = 0;
const ok = (c, name, extra = '') => { if (c) { pass++; console.log(`ok   ${name}`); } else { fail++; console.log(`FAIL ${name}${extra ? ' — ' + extra : ''}`); } };

/* ---------- A) pure helpers ---------- */
const M = await import(pathToFileURL(path.join(dash, 'src/features/bale-bot/emoji/emoji-model.ts')).href);
const D = await import(pathToFileURL(path.join(dash, 'src/features/bale-bot/emoji/emoji-data.ts')).href);
{
  const r = M.insertAtCaret('سلام دنیا', '🌹', 4, 4);
  ok(r.text === 'سلام🌹 دنیا' && r.caret === 4 + '🌹'.length, 'caret insert: middle of text', JSON.stringify(r));
  const e = M.insertAtCaret('سلام', '👍', null, null);
  ok(e.text === 'سلام👍', 'caret insert: no caret → end');
  const sel = M.insertAtCaret('abcdef', '✅', 4, 2);
  ok(sel.text === 'ab✅ef' && sel.caret === 2 + '✅'.length, 'caret insert: selection replaced (reversed range)', JSON.stringify(sel));
  const multi = M.insertAtCaret('ab', '🙏', 1, 1); const multi2 = M.insertAtCaret(multi.text, '❤️', multi.caret, multi.caret);
  ok(multi2.text === 'a🙏❤️b', 'caret insert: several picks in a row keep advancing the caret', multi2.text);

  const s = 'سلام ❤️ ☺️ 👍🏽 👨‍👩‍👧 🇮🇷 a';
  const cp = [...s].length;
  ok(M.graphemeCount(s) === 16, 'grapheme count (Intl.Segmenter): each emoji = 1', `${M.graphemeCount(s)} vs code points ${cp}`);
  ok(M.fallbackGraphemeCount(s) === 16, 'grapheme count (fallback): each emoji = 1', String(M.fallbackGraphemeCount(s)));
  ok(M.graphemeCount('') === 0 && M.graphemeCount('abc') === 3 && M.fallbackGraphemeCount('abc') === 3, 'grapheme count: plain text unchanged');
  ok(M.fallbackGraphemeCount('🇮🇷🇺🇸') === 2 && M.fallbackGraphemeCount('🇮🇷🇺') === M.graphemeCount('🇮🇷🇺'), 'fallback: regional-indicator pairs = flags');

  const mem = () => { const m = new Map(); return { getItem: (k) => (m.has(k) ? m.get(k) : null), setItem: (k, v) => m.set(k, String(v)), m }; };
  const st = mem();
  ok(JSON.stringify(M.readRecents(st, 7)) === JSON.stringify(M.DEFAULT_RECENTS), 'recents: defaults when nothing stored');
  ok(M.DEFAULT_RECENTS.join(' ') === '🙏 👍 ✅ 🌹 😊 ❤️ 👌 🙂 💐 ☺️ 📄 📞', 'recents: default list as specified');
  let list = M.readRecents(st, 7);
  list = M.pushRecent(list, '🎉'); M.writeRecents(st, 7, list);
  ok(M.readRecents(st, 7)[0] === '🎉' && M.readRecents(st, 7).length === 13, 'recents: new pick goes first');
  list = M.pushRecent(M.readRecents(st, 7), '👍'); M.writeRecents(st, 7, list);
  const l7 = M.readRecents(st, 7);
  ok(l7[0] === '👍' && l7.filter((x) => x === '👍').length === 1, 'recents: repeat moves to front, no duplicate');
  ok(JSON.stringify(M.readRecents(st, 8)) === JSON.stringify(M.DEFAULT_RECENTS), 'recents: per user (user 8 untouched)');
  let big = []; for (let i = 0; i < 40; i++) big = M.pushRecent(big, `e${i}`);
  ok(big.length === 24 && big[0] === 'e39', 'recents: capped at 24');
  st.setItem(M.recentKey(9), '{bad json');
  ok(JSON.stringify(M.readRecents(st, 9)) === JSON.stringify(M.DEFAULT_RECENTS), 'recents: corrupt storage → defaults');

  const cats = D.EMOJI_CATEGORIES.map((c) => c.label);
  ok(JSON.stringify(cats) === JSON.stringify(['پرکاربرد', 'شکلک‌ها', 'دست‌ها', 'قلب و نماد', 'اشیا']), 'categories as specified', cats.join(','));
  ok(D.EMOJI_TOTAL >= 180 && D.EMOJI_TOTAL <= 300, `local emoji list ≈ 200 (${D.EMOJI_TOTAL})`);
  const src = fs.readFileSync(path.join(dash, 'src/features/bale-bot/emoji/emoji-data.ts'), 'utf8') + fs.readFileSync(path.join(dash, 'src/features/bale-bot/emoji/EmojiPicker.tsx'), 'utf8');
  ok(!/https?:\/\//.test(src), 'no external CDN / URL in the emoji code');
}

/* ---------- B) real inbox in headless Chrome ---------- */
let chromium;
for (const c of ['playwright', '/usr/local/lib/pnpm/5/.pnpm/playwright@1.63.0-alpha-2026-08-31/node_modules/playwright/index.mjs', '/usr/local/lib/pnpm/5/node_modules/playwright-core/index.mjs']) {
  try { ({ chromium } = await import(c.startsWith('/') ? pathToFileURL(c).href : c)); break; } catch { /* next */ }
}
const esbuild = createRequire(path.resolve(dash, '../api-server/package.json'))('esbuild');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't1138-'));
fs.writeFileSync(path.join(tmp, 'entry.tsx'), `
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Router, Route } from 'wouter';
import { memoryLocation } from 'wouter/memory-location';
import BaleBotInbox from '@/features/bale-bot/BaleBotInbox';
const { hook } = memoryLocation({ path: '/bale-bot/1', static: true });
const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
createRoot(document.getElementById('root')!).render(<QueryClientProvider client={qc}><Router hook={hook}><Route path="/bale-bot/:id?"><BaleBotInbox /></Route></Router></QueryClientProvider>);
`);
const SRC = path.join(dash, 'src');
const sheets = ['index.css', 'theme/nafis-theme.css', 'theme/tokens.css', 'theme/theme-switch.css', 'features/bale-workspace/bale-workspace.css', 'features/bale-bot/bale-bot.css',
  'features/bale-bot/bale-contact.css', 'features/customer-bale/customer-bale.css', 'features/bale-fullheight/bale-fullheight.css', 'features/bale-bot/inbox-t1068.css',
  'features/bale-bot/inbox-t1106-dark.css', 'features/bale-bot/inbox-t1106-layout.css', 'lib/modal-open-dock.css'];
await esbuild.build({
  entryPoints: [path.join(tmp, 'entry.tsx')], bundle: true, outfile: path.join(tmp, 'app.js'), format: 'iife', jsx: 'automatic',
  alias: { '@': SRC }, absWorkingDir: dash, nodePaths: [path.join(dash, 'node_modules')], logLevel: 'error',
  define: { 'import.meta.env.BASE_URL': '"/"', 'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true', 'import.meta.env.MODE': '"production"', 'process.env.NODE_ENV': '"production"' },
  loader: { '.png': 'dataurl', '.svg': 'dataurl', '.jpg': 'dataurl', '.woff2': 'dataurl', '.woff': 'dataurl' },
});
const cssLinks = [...sheets, 'theme/dark-generated.css', 'theme/dark-manual.css'].filter((s) => fs.existsSync(path.join(SRC, s))).map((s) => `<style data-src="${s}">${fs.readFileSync(path.join(SRC, s), 'utf8')}</style>`).join('\n');
fs.writeFileSync(path.join(tmp, 'index.html'), `<!doctype html><html dir="rtl" lang="fa"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">${cssLinks}${fs.existsSync(path.join(tmp, 'app.css')) ? `<link rel="stylesheet" href="/app.css">` : ''}</head><body><div id="root"></div><script src="/app.js"></script></body></html>`);
const server = createServer((rq, rs) => {
  const f = rq.url === '/app.js' ? 'app.js' : rq.url === '/app.css' ? 'app.css' : 'index.html';
  rs.writeHead(200, { 'content-type': f.endsWith('.js') ? 'text/javascript' : f.endsWith('.css') ? 'text/css' : 'text/html; charset=utf-8' }); rs.end(fs.readFileSync(path.join(tmp, f)));
}).listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const BASE = `http://127.0.0.1:${server.address().port}`;

const now = new Date().toISOString();
const chat = { id: 1, name: 'مشتری نمونه', firstName: 'مشتری', lastName: 'نمونه', username: null, bio: null, unread: 0, lastAt: now, lastPreview: 'سلام', lastOut: false,
  customer: null, linkMethod: null, otherExpert: false, notices: [], lastByManager: false, verifiedPhone: null, phoneVerified: null, contactAskedAt: null, matchNote: null,
  expert: { id: 1, name: 'کارشناس نمونه' }, bot: { username: 'sample_bot', status: 'on' }, canWrite: true, sendBlocked: null };
const msgs = [
  { id: 11, dir: 'in', kind: 'text', text: 'سلام 🌹 وقت بخیر', at: now, editedAt: null, deleted: false, file: null, contact: null, location: null, replyTo: null, askContact: false, status: null, errorCode: null, author: null, canEdit: false, canDelete: false, deleteExpired: false },
  { id: 12, dir: 'out', kind: 'text', text: 'سلام 🙏 حتماً پیگیری می‌کنم ✅', at: now, editedAt: null, deleted: false, file: null, contact: null, location: null, replyTo: null, askContact: false, status: 'sent', errorCode: null, author: null, canEdit: false, canDelete: false, deleteExpired: false },
];
const sentBodies = [];
async function mount(browser, { flag, width, theme }) {
  const ctx = await browser.newContext({ viewport: { width, height: width < 600 ? 844 : 800 }, locale: 'fa-IR', hasTouch: width < 600 });
  await ctx.route((u) => !u.href.startsWith(BASE), (r) => r.abort());
  await ctx.route('**/api/**', async (r) => {
    const u = new URL(r.request().url()); const p = u.pathname.replace(/^.*\/api/, '');
    const j = (data, status = 200) => r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
    if (p === '/bale-bot/me') return j({ enabled: true, view: 'own', canManage: false, name: 'کارشناس نمونه', bot: { username: 'sample_bot', status: 'on' }, unread: 0,
      limits: { textMax: 4096, textWarn: 3800, inMaxBytes: 20971520, photoBytes: 10485760, fileBytes: 52428800, voiceBytes: 1048576, deleteHours: 48 }, contactFeature: false, ...(flag ? { chatEmoji: true } : {}) });
    if (p === '/bale-bot/chats') return j({ counts: { all: 1, unread: 0, unlinked: 0 }, chats: [chat] });
    if (/^\/bale-bot\/chats\/1$/.test(p)) return j({ chat, messages: msgs, hasMore: false });
    if (/^\/bale-bot\/chats\/1\/messages$/.test(p) && r.request().method() === 'POST') { sentBodies.push(r.request().postDataJSON()); return j({ message: { ...msgs[1], id: 99 } }); }
    if (p === '/auth/session') return j({ user: { id: 42, role: 'salesperson', permissions: [], fullName: 'کارشناس نمونه' } });
    return j({});
  });
  await ctx.addInitScript((t) => { try { localStorage.setItem('nafis.theme.pref.42', t); localStorage.setItem('nafis.theme.boot', t); } catch {} if (t === 'dark') { document.documentElement.setAttribute('data-theme', 'dark'); document.documentElement.classList.add('dark'); } }, theme);
  const page = await ctx.newPage();
  await page.goto(BASE + '/');
  await page.waitForSelector('.bbt .cz textarea', { timeout: 20000 });
  await page.evaluate((t) => { if (t === 'dark') { document.documentElement.setAttribute('data-theme', 'dark'); document.documentElement.classList.add('dark'); } }, theme);
  return { ctx, page };
}

if (!chromium) { console.log('SKIP browser part: playwright not found'); }
else {
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--disable-dev-shm-usage'] });
  // OFF
  {
    const { ctx, page } = await mount(browser, { flag: false, width: 1280, theme: 'light' });
    ok((await page.locator('[data-testid=bce-button]').count()) === 0 && (await page.locator('[data-testid=bce-panel]').count()) === 0, 'flag OFF: no emoji button / panel');
    ok((await page.locator('.bbt.bce-on').count()) === 0, 'flag OFF: no bce-on class (fonts unchanged)');
    await ctx.close();
  }
  // ON desktop
  {
    const { ctx, page } = await mount(browser, { flag: true, width: 1280, theme: 'dark' });
    const btn = page.locator('[data-testid=bce-button]');
    ok((await btn.count()) === 1, 'flag ON: emoji button rendered');
    const order = await page.evaluate(() => { const a = document.querySelector('.cz .row button[aria-label="پیوست"]'); const b = document.querySelector('[data-testid=bce-button]'); return !!(a && b && (a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING) && a.nextElementSibling === b); });
    ok(order, 'button sits right after «پیوست»');
    ok((await btn.getAttribute('aria-label')) === 'ایموجی' && (await btn.getAttribute('title')) === 'ایموجی', 'aria-label + title «ایموجی»');
    const bb = await btn.boundingBox();
    ok(bb && Math.round(bb.width) === 44 && Math.round(bb.height) === 44, 'button 44×44', bb && `${bb.width}×${bb.height}`);

    const ta = page.locator('.cz textarea').first();
    await ta.click(); await ta.fill('سلام دنیا');
    await ta.evaluate((el) => { el.focus(); el.setSelectionRange(4, 4); el.dispatchEvent(new Event('select', { bubbles: true })); });
    await btn.click();
    const panel = page.locator('[data-testid=bce-panel]');
    ok((await panel.count()) === 1, 'desktop: panel opens');
    const pb = await panel.boundingBox(); const cz = await page.locator('.cz').boundingBox();
    ok(pb && Math.round(pb.width) === 340 && Math.round(pb.height) === 320, 'desktop: panel 340×320', pb && `${pb.width}×${pb.height}`);
    ok(pb && cz && pb.y + pb.height <= cz.y + 1, 'desktop: panel is above the composer', pb && cz && `panel bottom ${pb.y + pb.height} composer top ${cz.y}`);
    ok(pb && cz && Math.abs((pb.x + pb.width) - (cz.x + cz.width - 12)) <= 2, 'desktop: aligned to the right edge of the composer', pb && cz && `panel right ${pb.x + pb.width} composer right ${cz.x + cz.width}`);
    const gold = await btn.evaluate((el) => getComputedStyle(el).color);
    ok(/224, 164, 42|243, 189, 71/.test(gold), 'open: icon gold', gold);
    const cols = await page.locator('[data-testid=bce-grid]').evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length);
    const cell = await page.locator('.bce-cell').first().boundingBox();
    ok(cols === 8 && cell && Math.round(cell.width) === 40, 'desktop: 8 columns of 40px', `${cols} cols, cell ${cell && cell.width}`);
    const tabs = await page.locator('.bce-tab').evaluateAll((els) => els.map((e) => e.getAttribute('aria-label')));
    ok(JSON.stringify(tabs) === JSON.stringify(['پرکاربرد', 'شکلک‌ها', 'دست‌ها', 'قلب و نماد', 'اشیا']), 'tabs row', tabs.join(','));

    // pick from smileys
    await page.click('[data-testid=bce-tab-smileys]');
    await page.locator('.bce-cell', { hasText: '😀' }).first().click();
    let v = await ta.inputValue();
    ok(v === 'سلام😀 دنیا', 'pick inserts at the caret (not the end)', v);
    await page.locator('.bce-cell', { hasText: '😂' }).first().click();
    v = await ta.inputValue();
    ok(v === 'سلام😀😂 دنیا', 'second pick continues at the caret', v);
    ok((await panel.count()) === 1, 'panel stays open after picks');
    const focused = await ta.evaluate((el) => document.activeElement === el);
    ok(focused, 'desktop: focus stays in the field after a pick');
    const stored = await page.evaluate(() => localStorage.getItem('nafis.bale.emoji.recent.v1.42'));
    ok(stored && JSON.parse(stored)[0] === '😂' && JSON.parse(stored)[1] === '😀', 'recents saved per user (id 42)', stored);
    await page.click('[data-testid=bce-tab-recent]');
    const firstRecent = await page.locator('.bce-cell').first().textContent();
    ok(firstRecent === '😂', 'پرکاربرد shows the latest pick first', firstRecent);

    // grapheme counter appears near the limit
    await ta.fill('❤️'.repeat(3850));
    const cnt = await page.locator('.cz .cnt').textContent().catch(() => null);
    ok(cnt && cnt.includes('۳۸۵۰'), 'counter counts each emoji as one (3850 ❤️ → ۳۸۵۰)', cnt ?? 'no counter');

    await page.keyboard.press('Escape');
    ok((await page.locator('[data-testid=bce-panel]').count()) === 0, 'Esc closes');
    await btn.click(); await page.waitForTimeout(100);
    await page.mouse.click(60, 200); await page.waitForTimeout(100);
    ok((await page.locator('[data-testid=bce-panel]').count()) === 0, 'click outside closes');
    await btn.click(); await page.waitForTimeout(100);
    await btn.click(); await page.waitForTimeout(100);
    ok((await page.locator('[data-testid=bce-panel]').count()) === 0, 'button again closes');
    const bubFont = await page.locator('.msg .bb').first().evaluate((el) => getComputedStyle(el).fontFamily);
    const taFont = await ta.evaluate((el) => getComputedStyle(el).fontFamily);
    ok(/Vazirmatn.*Apple Color Emoji.*Segoe UI Emoji.*Noto Color Emoji/.test(bubFont) && /Vazirmatn.*Apple Color Emoji/.test(taFont), 'emoji fonts after Vazirmatn in bubbles + field', `${bubFont} | ${taFont}`);
    await ctx.close();
  }
  // ON mobile
  {
    const { ctx, page } = await mount(browser, { flag: true, width: 390, theme: 'light' });
    const btn = page.locator('[data-testid=bce-button]');
    const ta = page.locator('.cz textarea').first();
    await ta.click();
    await btn.click();
    const panel = page.locator('[data-testid=bce-panel]');
    ok((await panel.count()) === 1 && (await panel.evaluate((el) => el.classList.contains('sheet'))), 'mobile: bottom sheet opens');
    const pb = await panel.boundingBox();
    ok(pb && Math.abs(pb.height - 844 * 0.45) <= 3, 'mobile: sheet 45% tall', pb && String(pb.height));
    ok(pb && Math.abs(pb.y + pb.height - 844) <= 2, 'mobile: sheet at the bottom');
    const czb = await page.locator('.cz .row').first().boundingBox();
    ok(pb && czb && czb.y + czb.height <= pb.y + 1, 'mobile: composer stays visible above the sheet');
    ok((await page.locator('.bce-handle').evaluate((el) => getComputedStyle(el).display)) !== 'none', 'mobile: handle on top');
    const cols = await page.locator('[data-testid=bce-grid]').evaluate((el) => getComputedStyle(el).gridTemplateColumns.split(' ').length);
    const cell = await page.locator('.bce-cell').first().boundingBox();
    ok(cols === 7 && cell && Math.round(cell.width) === 44, 'mobile: 7 columns of 44px', `${cols} cols, cell ${cell && cell.width}`);
    ok(!(await ta.evaluate((el) => document.activeElement === el)), 'mobile: opening the sheet blurs the field (keyboard closes)');
    const modal = await page.evaluate(() => ({ body: document.body.classList.contains('modal-open'), html: document.documentElement.getAttribute('data-modal-open') }));
    ok(modal.body && modal.html === '1', 'mobile: modal-open signal set (expert dock hidden)', JSON.stringify(modal));
    await ta.click();
    await page.waitForTimeout(150);
    ok((await page.locator('[data-testid=bce-panel]').count()) === 0, 'mobile: tapping the field closes the sheet');
    const modal2 = await page.evaluate(() => document.body.classList.contains('modal-open'));
    ok(!modal2, 'mobile: modal-open signal released after closing');
    await ctx.close();
  }
  // ---------- r2 ----------
  // C1) «گفتگو با مشتریان» (StaffChatPage → src/chat/ChatPane.tsx): same picker behind the same flag; old strip only while OFF.
  {
    const tmp2 = fs.mkdtempSync(path.join(os.tmpdir(), 't1138r2-'));
    fs.writeFileSync(path.join(tmp2, 'entry.tsx'), `
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Router } from 'wouter';
import { memoryLocation } from 'wouter/memory-location';
import StaffChatPage from '@/chat/StaffChatPage';
const { hook } = memoryLocation({ path: '/chat?customerId=5', static: true });
const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
createRoot(document.getElementById('root')!).render(<QueryClientProvider client={qc}><Router hook={hook}><StaffChatPage /></Router></QueryClientProvider>);
`);
    await esbuild.build({
      entryPoints: [path.join(tmp2, 'entry.tsx')], bundle: true, outfile: path.join(tmp2, 'app.js'), format: 'iife', jsx: 'automatic',
      alias: { '@': SRC }, absWorkingDir: dash, nodePaths: [path.join(dash, 'node_modules')], logLevel: 'error',
      define: { 'import.meta.env.BASE_URL': '"/"', 'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true', 'import.meta.env.MODE': '"production"', 'process.env.NODE_ENV': '"production"' },
      loader: { '.png': 'dataurl', '.svg': 'dataurl', '.jpg': 'dataurl', '.woff2': 'dataurl', '.woff': 'dataurl' },
    });
    const chatSheets = ['index.css', 'theme/nafis-theme.css', 'theme/tokens.css', 'theme/theme-switch.css', 'chat/chat.css'];
    const links2 = [...chatSheets, 'theme/dark-generated.css', 'theme/dark-manual.css'].filter((x) => fs.existsSync(path.join(SRC, x))).map((x) => `<style data-src="${x}">${fs.readFileSync(path.join(SRC, x), 'utf8')}</style>`).join('\n');
    fs.writeFileSync(path.join(tmp2, 'index.html'), `<!doctype html><html dir="rtl" lang="fa"><head><meta charset="utf-8">${links2}${fs.existsSync(path.join(tmp2, 'app.css')) ? '<link rel="stylesheet" href="/app.css">' : ''}</head><body><div id="root"></div><script src="/app.js"></script></body></html>`);
    const srv2 = createServer((rq, rs) => {
      const f = rq.url === '/app.js' ? 'app.js' : rq.url === '/app.css' ? 'app.css' : 'index.html';
      rs.writeHead(200, { 'content-type': f.endsWith('.js') ? 'text/javascript' : f.endsWith('.css') ? 'text/css' : 'text/html; charset=utf-8' }); rs.end(fs.readFileSync(path.join(tmp2, f)));
    }).listen(0, '127.0.0.1');
    await new Promise((r) => srv2.once('listening', r));
    const BASE2 = `http://127.0.0.1:${srv2.address().port}`;
    const nowIso = new Date().toISOString();
    const thread = { customerId: 5, name: 'مشتری نمونه', mobile: null, online: false, lastMessage: 'سلام', lastMessageAt: nowIso, unreadCount: 0 };
    const cmsgs = [
      { id: 1, senderType: 'customer', kind: 'text', text: 'سلام 🌹', createdAt: nowIso, fileUrl: null },
      { id: 2, senderType: 'staff', kind: 'text', text: 'سلام 🙏 خوش اومدید ✅', createdAt: nowIso, fileUrl: null },
    ];
    async function mountChat(flag, width = 1280) {
      const ctx = await browser.newContext({ viewport: { width, height: 800 }, locale: 'fa-IR' });
      await ctx.route((u) => !u.href.startsWith(BASE2), (r) => r.abort());
      await ctx.route('**/api/**', async (r) => {
        const p = new URL(r.request().url()).pathname.replace(/^.*\/api/, '');
        const j = (data, status = 200) => r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
        if (p === '/chat/emoji-flag') return j(flag ? { chatEmoji: true } : {});
        if (p === '/chat/threads') return j({ items: [thread], nextCursor: null });
        if (/^\/chat\/5\/messages/.test(p)) return j({ items: cmsgs, nextCursor: null, lastReadId: null });
        if (p === '/auth/session') return j({ user: { id: 42, role: 'admin', permissions: ['customers.view'], fullName: 'مدیر نمونه' } });
        return j({});
      });
      const page = await ctx.newPage();
      await page.goto(BASE2 + '/');
      await page.waitForSelector('[data-testid=page-staff-chat]', { timeout: 20000 });
      await page.waitForSelector('[data-testid=input-chat-text]', { timeout: 15000 });
      return { ctx, page };
    }
    {
      const { ctx, page } = await mountChat(false);
      ok((await page.locator('[data-testid=bce-button]').count()) === 0, 'r2 chat: flag OFF → no new emoji button');
      const oldBtn = page.locator('.fld button[aria-label="ایموجی"]');
      ok((await oldBtn.count()) === 1, 'r2 chat: flag OFF → old emoji button inside the field (as live)');
      await oldBtn.click();
      ok((await page.locator('.tg-emoji').count()) === 1 && (await page.locator('[data-testid=bce-panel]').count()) === 0, 'r2 chat: flag OFF → old inline strip opens (as live)');
      await ctx.close();
    }
    {
      const { ctx, page } = await mountChat(true);
      const btn = page.locator('[data-testid=bce-button]');
      ok((await btn.count()) === 1, 'r2 chat: flag ON → new emoji button');
      ok((await page.locator('.fld button[aria-label="ایموجی"]').count()) === 0, 'r2 chat: flag ON → old emoji button removed (one emoji pattern)');
      const order = await page.evaluate(() => { const a = document.querySelector('[data-testid=button-chat-attach]'); const b = document.querySelector('[data-testid=bce-button]'); return !!(a && b && a.nextElementSibling === b); });
      ok(order, 'r2 chat: new button right after «پیوست»');
      const ta = page.locator('[data-testid=input-chat-text]');
      await ta.click(); await ta.fill('سلام دنیا');
      await ta.evaluate((el) => { el.focus(); el.setSelectionRange(4, 4); el.dispatchEvent(new Event('select', { bubbles: true })); });
      await btn.click();
      const panel = page.locator('[data-testid=bce-panel]');
      ok((await panel.count()) === 1, 'r2 chat: shared picker panel opens');
      ok((await page.locator('.tg-emoji').count()) === 0, 'r2 chat: flag ON → old inline strip never shown');
      const pb = await panel.boundingBox(); const comp = await page.locator('.tg-compose.nf-comp').boundingBox();
      ok(pb && Math.round(pb.width) === 340 && Math.round(pb.height) === 320, 'r2 chat: panel 340×320', pb && `${pb.width}×${pb.height}`);
      ok(pb && comp && pb.y + pb.height <= comp.y + 1, 'r2 chat: panel above the composer');
      await page.click('[data-testid=bce-tab-smileys]');
      await page.locator('.bce-cell', { hasText: '😀' }).first().click();
      const v = await ta.inputValue();
      ok(v === 'سلام😀 دنیا', 'r2 chat: pick inserts at the caret', v);
      ok((await panel.count()) === 1, 'r2 chat: stays open after a pick');
      await page.keyboard.press('Escape');
      ok((await page.locator('[data-testid=bce-panel]').count()) === 0, 'r2 chat: Esc closes');
      await ctx.close();
    }
    srv2.close(); fs.rmSync(tmp2, { recursive: true, force: true });
  }
  // C2) r2 required: mobile Bale conversation detail hides the expert dock (dock CSS from feat/t1105-expert-dock, static markup).
  {
    let dockCss = '';
    try { dockCss = execSync(`git -C ${JSON.stringify(dash)} show origin/feat/t1105-expert-dock:artifacts/crm-dashboard/src/features/glass-ui/expert-dock.css`, { encoding: 'utf8' }); } catch { /* branch missing */ }
    if (!dockCss) console.log('SKIP r2 dock check: origin/feat/t1105-expert-dock not available');
    else {
      const ourCss = fs.readFileSync(path.join(SRC, 'features/bale-bot/emoji/bale-emoji.css'), 'utf8');
      const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
      const page = await ctx.newPage();
      const doc = (detail) => `<!doctype html><html dir="rtl" data-xdock="open"><head><style>${dockCss}</style><style>${ourCss}</style></head><body>
        <nav class="gl-tabs"><div class="gl-tab"><a class="side-link">خانه</a></div></nav>
        <div class="xd-scrim"></div><div class="xd-wrap"><nav class="xd-dock mobile"><button class="xd-i"><span class="xd-bd">۱</span></button></nav></div><button class="xd-hd"></button>
        <div class="bbt bw-on"><main class="pg bbpg${detail ? ' chv' : ''}"><div class="bx"><section class="pane ch"><div class="cz"><div class="row"></div></div></section><nav class="bws-tabs"></nav></div></main></div></body></html>`;
      const vis = (sel) => page.locator(sel).evaluate((el) => getComputedStyle(el).visibility);
      await page.setContent(doc(false));
      ok((await vis('.xd-dock')) === 'visible', 'r2 dock: visible on the Bale list (no conversation open)');
      await page.setContent(doc(true));
      ok((await vis('.xd-dock')) === 'hidden' && (await vis('.xd-wrap')) === 'hidden' && (await vis('.xd-hd')) === 'hidden', 'r2 dock: hidden on the mobile conversation detail page');
      ok((await vis('.gl-tabs')) === 'hidden', 'r2 dock: live glass bottom bar (.gl-tabs) hidden on the mobile conversation detail page');
      const bd = await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--bws-dock').trim());
      ok(bd === '0px', 'r2 dock: dock clearance released on the detail page (tabs at the bottom)', bd);
      await page.setViewportSize({ width: 1280, height: 800 });
      await page.setContent(doc(true));
      ok((await vis('.xd-dock')) === 'visible', 'r2 dock: desktop unchanged');
      ok((await vis('.gl-tabs')) === 'visible', 'r2 dock: live glass bar unchanged on desktop');
      await ctx.close();
    }
  }
  // C3) r2 optional: helper line under the composer at 1280 = one right-aligned paragraph, no gap before «؛».
  {
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'fa-IR' });
    await ctx.route((u) => !u.href.startsWith(BASE), (r) => r.abort());
    await ctx.route('**/api/**', async (r) => {
      const p = new URL(r.request().url()).pathname.replace(/^.*\/api/, '');
      const j = (data) => r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(data) });
      if (p === '/bale-bot/me') return j({ enabled: true, view: 'all', canManage: true, name: 'مدیر نمونه', bot: { username: 'sample_bot', status: 'on' }, unread: 0,
        limits: { textMax: 4096, textWarn: 3800, inMaxBytes: 20971520, photoBytes: 10485760, fileBytes: 52428800, voiceBytes: 1048576, deleteHours: 48 } });
      if (p === '/bale-bot/chats') return j({ counts: { all: 1, unread: 0, unlinked: 0 }, chats: [chat] });
      if (/^\/bale-bot\/chats\/1$/.test(p)) return j({ chat, messages: msgs, hasMore: false });
      return j({});
    });
    const page = await ctx.newPage();
    await page.goto(BASE + '/');
    await page.waitForSelector('.cz .czh', { timeout: 20000 });
    const h = await page.locator('.cz .czh').evaluate((el) => {
      const cs = getComputedStyle(el); const r = el.getBoundingClientRect();
      const x = el.querySelector('.czh-x'); const xr = x.getBoundingClientRect();
      const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT); let prev = null; let n;
      while ((n = walker.nextNode())) { if (n.parentElement === x) break; prev = n; }
      let gap = null;
      if (prev && x) { const rg = document.createRange(); rg.setStart(prev, Math.max(0, prev.textContent.length - 1)); rg.setEnd(prev, prev.textContent.length); const a = rg.getBoundingClientRect(); gap = a.left - xr.right; }
      return { display: cs.display, align: cs.textAlign, h: r.height, xh: xr.height, gap, trailingSpace: prev ? /\s$/.test(prev.textContent) : null };
    });
    ok(h.display === 'block' && h.align === 'start' && h.xh < 30, 'r2 helper: one paragraph, right-aligned (1280)', JSON.stringify(h));
    ok(h.gap != null && Math.abs(h.gap) < 2 && h.trailingSpace === false, 'r2 helper: no space before «؛»', JSON.stringify(h));
    await ctx.close();
  }

  // r3) «گفتگو با مشتریان»: phones in the list, the header and the info panel in Persian digits grouped 4-3-4 (formatMobileGrouped),
  //     LTR-isolated; a copy of the phone writes the raw Latin number; shared formatter itself unchanged.
  {
    const tmp3 = fs.mkdtempSync(path.join(os.tmpdir(), 't1138r3-'));
    fs.writeFileSync(path.join(tmp3, 'entry.tsx'), `
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { Router } from 'wouter';
import { memoryLocation } from 'wouter/memory-location';
import StaffChatPage from '@/chat/StaffChatPage';
import { formatMobileGrouped } from '@/lib/phone';
(window as any).__fmt = formatMobileGrouped;
const { hook } = memoryLocation({ path: '/chat?customerId=5', static: true });
const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });
createRoot(document.getElementById('root')!).render(<QueryClientProvider client={qc}><Router hook={hook}><StaffChatPage /></Router></QueryClientProvider>);
`);
    await esbuild.build({
      entryPoints: [path.join(tmp3, 'entry.tsx')], bundle: true, outfile: path.join(tmp3, 'app.js'), format: 'iife', jsx: 'automatic',
      alias: { '@': SRC }, absWorkingDir: dash, nodePaths: [path.join(dash, 'node_modules')], logLevel: 'error',
      define: { 'import.meta.env.BASE_URL': '"/"', 'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true', 'import.meta.env.MODE': '"production"', 'process.env.NODE_ENV': '"production"' },
      loader: { '.png': 'dataurl', '.svg': 'dataurl', '.jpg': 'dataurl', '.woff2': 'dataurl', '.woff': 'dataurl' },
    });
    const chatSheets = ['index.css', 'theme/nafis-theme.css', 'theme/tokens.css', 'theme/theme-switch.css', 'chat/chat.css'];
    const links3 = [...chatSheets, 'theme/dark-generated.css', 'theme/dark-manual.css'].filter((x) => fs.existsSync(path.join(SRC, x))).map((x) => `<style>${fs.readFileSync(path.join(SRC, x), 'utf8')}</style>`).join('\n');
    fs.writeFileSync(path.join(tmp3, 'index.html'), `<!doctype html><html dir="rtl" lang="fa"><head><meta charset="utf-8">${links3}${fs.existsSync(path.join(tmp3, 'app.css')) ? '<link rel="stylesheet" href="/app.css">' : ''}</head><body><div id="root"></div><script src="/app.js"></script></body></html>`);
    const srv3 = createServer((rq, rs) => {
      const f = rq.url === '/app.js' ? 'app.js' : rq.url === '/app.css' ? 'app.css' : 'index.html';
      rs.writeHead(200, { 'content-type': f.endsWith('.js') ? 'text/javascript' : f.endsWith('.css') ? 'text/css' : 'text/html; charset=utf-8' }); rs.end(fs.readFileSync(path.join(tmp3, f)));
    }).listen(0, '127.0.0.1');
    await new Promise((r) => srv3.once('listening', r));
    const BASE3 = `http://127.0.0.1:${srv3.address().port}`;
    const nowIso = new Date().toISOString();
    const threads3 = [
      { customerId: 5, name: 'مشتری نمونه', mobile: '09127000030', online: false, lastMessage: 'سلام', lastMessageAt: nowIso, unreadCount: 0 },
      { customerId: 6, name: 'مشتری بدون پیام', mobile: '09351234567', online: false, lastMessage: null, lastMessageAt: null, unreadCount: 0 },
    ];
    const cmsgs = [{ id: 1, senderType: 'customer', kind: 'text', text: 'سلام', createdAt: nowIso, fileUrl: null }];
    const ctx = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: 'fa-IR', permissions: ['clipboard-read', 'clipboard-write'] });
    await ctx.route((u) => !u.href.startsWith(BASE3), (r) => r.abort());
    await ctx.route('**/api/**', async (r) => {
      const p = new URL(r.request().url()).pathname.replace(/^.*\/api/, '');
      const j = (data, status = 200) => r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
      if (p === '/chat/emoji-flag') return j({});
      if (p === '/chat/threads') return j({ items: threads3, nextCursor: null });
      if (/^\/chat\/5\/messages/.test(p)) return j({ items: cmsgs, nextCursor: null, lastReadId: null });
      if (p === '/auth/session') return j({ user: { id: 42, role: 'admin', permissions: ['customers.view'], fullName: 'مدیر نمونه' } });
      return j({});
    });
    const page = await ctx.newPage();
    await page.goto(BASE3 + '/');
    await page.waitForSelector('[data-testid=page-staff-chat]', { timeout: 20000 });
    await page.waitForSelector('.nf-th .sub .ltr', { timeout: 15000 });
    const WANT = '۰۹۱۲ ۷۰۰ ۰۰۳۰';
    ok((await page.evaluate(() => window.__fmt('09127000030'))) === WANT, 'r3 fmt: formatMobileGrouped(09127000030) = «۰۹۱۲ ۷۰۰ ۰۰۳۰»');
    const hdr = page.locator('.nf-th .sub .ltr').first();
    ok((await hdr.innerText()).trim() === WANT, 'r3 header: phone in Persian digits, grouped', (await hdr.innerText()).trim());
    const iso = await hdr.evaluate((el) => { const cs = getComputedStyle(el); return { dir: cs.direction, ub: cs.unicodeBidi, cls: el.className }; });
    ok(iso.dir === 'ltr' && /isolate/.test(iso.ub), 'r3 header: LTR isolation kept', JSON.stringify(iso));
    const row = page.locator('[data-testid="row-chat-6"] .r-prev .ltr');
    ok((await row.count()) === 1 && (await row.innerText()).trim() === '۰۹۳۵ ۱۲۳ ۴۵۶۷', 'r3 list: phone preview in Persian digits, grouped', (await row.count()) ? (await row.innerText()).trim() : 'missing');
    ok(!(await page.locator('.nf-chat').innerText()).match(/09\d{9}|۰۹\d{9}/), 'r3 page: no ungrouped / Latin 11-digit mobile shown');
    // clipboard: select the header phone and copy → raw Latin
    const clip = await page.evaluate(async () => {
      const el = document.querySelector('.nf-th .sub .ltr'); const r = document.createRange(); r.selectNodeContents(el);
      const s = window.getSelection(); s.removeAllRanges(); s.addRange(r);
      let got = null; const h = (e) => { got = e.clipboardData ? e.clipboardData.getData('text/plain') : null; };
      document.addEventListener('copy', h);
      document.execCommand('copy');
      document.removeEventListener('copy', h);
      s.removeAllRanges();
      return got;
    });
    ok(clip === '09127000030', 'r3 clipboard: copying the phone gives Latin digits', String(clip));
    // info panel
    await page.click('.nf-th button[aria-label="اطلاعات مشتری"].ib').catch(async () => { await page.click('button[aria-label="اطلاعات مشتری"]'); });
    await page.waitForSelector('[data-testid=panel-chat-customer-info] .mo', { timeout: 5000 }).catch(() => {});
    const info = page.locator('[data-testid=panel-chat-customer-info] .mo');
    ok((await info.count()) === 1 && (await info.innerText()).trim() === WANT, 'r3 info panel: phone in Persian digits, grouped', (await info.count()) ? (await info.innerText()).trim() : 'missing');
    await ctx.close();
    srv3.close(); fs.rmSync(tmp3, { recursive: true, force: true });
  }
  await browser.close();
}
server.close();
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
