#!/usr/bin/env node
/* t1167: editing a sent message in the Bale bot inbox must show at once (editor) and reach other viewers on the next poll.
   Real BaleBotInbox mounted in headless Chrome with a mocked, stateful API that behaves like the server:
   after= polls return only newer ids, plus `changed` (rows id<=after edited/deleted since `since`) when the server sends `now`.
   T1167_SRC=<dashboard dir> bundles another source tree (baseline) for before/after. T1167_SERVER_CHANGED=0 mocks the old server.
   Synthetic data only; non-local requests aborted. */
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
import { createServer } from 'node:http';

const here = path.dirname(fileURLToPath(import.meta.url));
const dash = path.resolve(here, '..');
const srcDash = process.env.T1167_SRC ? path.resolve(process.env.T1167_SRC) : dash;
let pass = 0, fail = 0;
const ok = (c, name, extra = '') => { if (c) { pass++; console.log(`ok   ${name}`); } else { fail++; console.log(`FAIL ${name}${extra ? ' — ' + extra : ''}`); } };

let chromium;
for (const c of ['playwright', '/usr/local/lib/pnpm/5/.pnpm/playwright@1.63.0-alpha-2026-08-31/node_modules/playwright/index.mjs', '/usr/local/lib/pnpm/5/node_modules/playwright-core/index.mjs']) {
  try { ({ chromium } = await import(c.startsWith('/') ? pathToFileURL(c).href : c)); break; } catch { /* next */ }
}
const esbuild = createRequire(path.resolve(dash, '../api-server/package.json'))('esbuild');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 't1167-'));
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
const SRC = path.join(srcDash, 'src');
const sheets = ['index.css', 'theme/nafis-theme.css', 'theme/tokens.css', 'theme/theme-switch.css', 'features/bale-workspace/bale-workspace.css', 'features/bale-bot/bale-bot.css',
  'features/bale-bot/bale-contact.css', 'features/customer-bale/customer-bale.css', 'features/bale-fullheight/bale-fullheight.css', 'features/bale-bot/inbox-t1068.css',
  'features/bale-bot/inbox-t1106-dark.css', 'features/bale-bot/inbox-t1106-layout.css', 'lib/modal-open-dock.css'];
await esbuild.build({
  entryPoints: [path.join(tmp, 'entry.tsx')], bundle: true, outfile: path.join(tmp, 'app.js'), format: 'iife', jsx: 'automatic',
  alias: { '@': SRC }, absWorkingDir: dash, nodePaths: [path.join(dash, 'node_modules')], logLevel: 'error',
  define: { 'import.meta.env.BASE_URL': '"/"', 'import.meta.env.DEV': 'false', 'import.meta.env.PROD': 'true', 'import.meta.env.MODE': '"production"', 'process.env.NODE_ENV': '"production"' },
  loader: { '.png': 'dataurl', '.svg': 'dataurl', '.jpg': 'dataurl', '.woff2': 'dataurl', '.woff': 'dataurl' },
});
const cssLinks = sheets.filter((s) => fs.existsSync(path.join(SRC, s))).map((s) => `<style>${fs.readFileSync(path.join(SRC, s), 'utf8')}</style>`).join('\n');
fs.writeFileSync(path.join(tmp, 'index.html'), `<!doctype html><html dir="rtl" lang="fa"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width">${cssLinks}${fs.existsSync(path.join(tmp, 'app.css')) ? `<link rel="stylesheet" href="/app.css">` : ''}</head><body><div id="root"></div><script src="/app.js"></script></body></html>`);
const server = createServer((rq, rs) => {
  const f = rq.url === '/app.js' ? 'app.js' : rq.url === '/app.css' ? 'app.css' : 'index.html';
  rs.writeHead(200, { 'content-type': f.endsWith('.js') ? 'text/javascript' : f.endsWith('.css') ? 'text/css' : 'text/html; charset=utf-8' }); rs.end(fs.readFileSync(path.join(tmp, f)));
}).listen(0, '127.0.0.1');
await new Promise((r) => server.once('listening', r));
const BASE = `http://127.0.0.1:${server.address().port}`;

const SERVER_CHANGED = process.env.T1167_SERVER_CHANGED !== '0';
function makeState() {
  const now = new Date().toISOString();
  const mk = (id, dir, text) => ({ id, dir, kind: 'text', text, at: now, editedAt: null, deleted: false, file: null, contact: null, location: null, replyTo: null, askContact: false,
    status: dir === 'out' ? 'sent' : null, errorCode: null, author: null, canEdit: dir === 'out', canDelete: dir === 'out', deleteExpired: false });
  return { msgs: [mk(11, 'in', 'سلام وقت بخیر'), mk(12, 'out', 'متن اول کارشناس'), mk(13, 'in', 'ممنون'), mk(14, 'out', 'آخرین پیام کارشناس')],
    changedAt: new Map(), editCalls: [], failEdit: false };
}
const preview = (s) => { const last = s.msgs[s.msgs.length - 1]; return last.deleted ? 'این پیام حذف شد' : last.text; };
async function mount(browser, s, width = 1280) {
  const ctx = await browser.newContext({ viewport: { width, height: 800 }, locale: 'fa-IR' });
  await ctx.route((u) => !u.href.startsWith(BASE), (r) => r.abort());
  const polls = [];
  await ctx.route('**/api/**', async (r) => {
    const u = new URL(r.request().url()); const p = u.pathname.replace(/^.*\/api/, '');
    const j = (data, status = 200) => r.fulfill({ status, contentType: 'application/json', body: JSON.stringify(data) });
    const chat = () => ({ id: 1, name: 'مشتری نمونه', firstName: 'مشتری', lastName: 'نمونه', username: null, bio: null, unread: 0, lastAt: new Date().toISOString(), lastPreview: preview(s), lastOut: true,
      customer: null, linkMethod: null, otherExpert: false, notices: [], lastByManager: false, verifiedPhone: null, phoneVerified: null, contactAskedAt: null, matchNote: null,
      expert: { id: 1, name: 'کارشناس نمونه' }, bot: { username: 'sample_bot', status: 'on' }, canWrite: true, sendBlocked: null, mine: true });
    if (p === '/bale-bot/me') return j({ enabled: true, view: 'own', canManage: false, name: 'کارشناس نمونه', bot: { username: 'sample_bot', status: 'on' }, unread: 0,
      limits: { textMax: 4096, textWarn: 3800, inMaxBytes: 20971520, photoBytes: 10485760, fileBytes: 52428800, voiceBytes: 1048576, deleteHours: 48 }, contactFeature: false });
    if (p === '/bale-bot/chats') return j({ counts: { all: 1, unread: 0, unlinked: 0 }, chats: [chat()], experts: [] });
    if (p === '/bale-bot/chats/1' && r.request().method() === 'GET') {
      const t = new Date().toISOString();
      const after = Number(u.searchParams.get('after') || 0);
      if (!after) return j({ chat: chat(), messages: s.msgs, hasMore: false, ...(SERVER_CHANGED ? { now: t } : {}) });
      polls.push(u.search);
      const since = u.searchParams.get('since');
      const out = { chat: chat(), messages: s.msgs.filter((m) => m.id > after), hasMore: false };
      if (SERVER_CHANGED) { out.now = t; if (since) out.changed = s.msgs.filter((m) => m.id <= after && (s.changedAt.get(m.id) ?? '') >= since); }
      return j(out);
    }
    const em = /^\/bale-bot\/messages\/(\d+)\/edit$/.exec(p);
    if (em && r.request().method() === 'POST') {
      const id = Number(em[1]); const text = r.request().postDataJSON().text; s.editCalls.push({ id, text });
      if (s.failEdit) return j({ error: 'bale_error' }, 502);
      await new Promise((res) => setTimeout(res, 300));
      const m = s.msgs.find((x) => x.id === id); m.text = text; m.editedAt = new Date().toISOString(); s.changedAt.set(id, m.editedAt);
      return j({ message: { ...m } });
    }
    if (p === '/auth/session') return j({ user: { id: 42, role: 'salesperson', permissions: [], fullName: 'کارشناس نمونه' } });
    return j({});
  });
  const page = await ctx.newPage();
  await page.goto(BASE + '/');
  await page.waitForSelector('.bbt .cz textarea', { timeout: 20000 });
  await page.waitForTimeout(1500);
  return { ctx, page, polls };
}
const bubbleText = (page, id) => page.locator(`#bbm-${id} .bb`).innerText();
async function editVia(page, id, text) {
  await page.locator(`#bbm-${id} .bb`).click();
  await page.locator('.bbt .mmenu button[role=menuitem]', { hasText: 'ویرایش' }).click();
  const ta = page.locator('.cz textarea').first();
  await ta.fill(text);
  await page.locator('.cz button.snd[aria-label="ذخیره‌ی ویرایش"]').click();
}

if (!chromium) { console.log('SKIP browser part: playwright not found'); }
else {
  const browser = await chromium.launch({ executablePath: '/usr/bin/google-chrome', args: ['--disable-dev-shm-usage'] });
  {
    const s = makeState();
    const { ctx, page } = await mount(browser, s);
    ok((await bubbleText(page, 12)).includes('متن اول کارشناس'), 'thread loaded with the original text');
    await editVia(page, 12, 'متن ویرایش‌شده‌ی کارشناس');
    await page.waitForTimeout(1200);
    const t = await bubbleText(page, 12);
    ok(s.editCalls.length === 1 && s.editCalls[0].text === 'متن ویرایش‌شده‌ی کارشناس', 'edit request sent once with the new text');
    ok(t.includes('متن ویرایش‌شده‌ی کارشناس') && !t.includes('متن اول کارشناس'), 'editor: edited text visible right after saving, without reload', t);
    ok((await page.locator('#bbm-12 .ed').count()) === 1, 'editor: «ویرایش شده» mark shown');
    ok((await page.locator('.cz .czs', { hasText: 'ویرایش پیام' }).count()) === 0, 'edit bar closed after saving');
    await page.waitForTimeout(5000);
    ok((await bubbleText(page, 12)).includes('متن ویرایش‌شده‌ی کارشناس'), 'editor: edited text stays after the next polls');
    await ctx.close();
  }
  {
    const s = makeState();
    const { ctx, page } = await mount(browser, s);
    await editVia(page, 14, 'آخرین پیام، ویرایش شد');
    await page.waitForTimeout(6500);
    const list = await page.locator('.bbt .pane.lst').innerText().catch(() => '');
    ok(list.includes('آخرین پیام، ویرایش شد'), 'chat list preview shows the edited latest message (after list poll)', list.slice(0, 200));
    await ctx.close();
  }
  {
    const s = makeState();
    const { ctx, page, polls } = await mount(browser, s);
    const m = s.msgs.find((x) => x.id === 12); m.text = 'ویرایش توسط همکار'; m.editedAt = new Date().toISOString(); s.changedAt.set(12, m.editedAt);
    await page.waitForTimeout(9000);
    const t = await bubbleText(page, 12);
    ok(t.includes('ویرایش توسط همکار'), 'other viewer: edit of an older message appears within ~2 polls, no reload', `${t} | polls: ${polls.join(' ')}`);
    await ctx.close();
  }
  {
    const s = makeState(); s.failEdit = true;
    const { ctx, page } = await mount(browser, s);
    await editVia(page, 12, 'نباید نمایش داده شود');
    await page.waitForTimeout(1200);
    const t = await bubbleText(page, 12);
    ok(t.includes('متن اول کارشناس') && !t.includes('نباید نمایش داده شود'), 'failed edit: bubble keeps the old text', t);
    await ctx.close();
  }
  {
    const s = makeState();
    const { ctx, page } = await mount(browser, s, 390);
    if (!(await page.locator('#bbm-12 .bb').isVisible().catch(() => false))) { const row = page.locator('.bbt .pane.lst li').first(); await row.click().catch(() => {}); await page.waitForTimeout(800); }
    try { await editVia(page, 12, 'ویرایش در موبایل'); await page.waitForTimeout(1200);
      ok((await bubbleText(page, 12)).includes('ویرایش در موبایل'), '390px: edited text visible right after saving'); }
    catch (e) { ok(false, '390px: edit flow', String(e).slice(0, 200)); }
    await ctx.close();
  }
  await browser.close();
}
server.close();
fs.rmSync(tmp, { recursive: true, force: true });
console.log(`\n${pass} passed, ${fail} failed`);
process.exit(fail ? 1 : 0);
