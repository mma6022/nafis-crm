/** t998 FSD-37: local Playwright screenshots of step-3 actions. No live staff login.
 *  node scripts/t998-shots.mjs
 */
import { createServer } from 'node:http';
import { readFileSync, mkdirSync, existsSync, writeFileSync } from 'node:fs';
import { dirname, extname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';

const here = dirname(fileURLToPath(import.meta.url));
const dash = join(here, '..');
const outDir = process.env.T998_SHOTS || '/workspace/t998/shots';
mkdirSync(outDir, { recursive: true });

const uiReq = createRequire(join(dash, 'package.json'));
const apiReq = createRequire('/workspace/t998/api/package.json');
const esbuild = apiReq('esbuild');
let chromium;
try {
  ({ chromium } = await import(pathToFileURL('/usr/local/lib/pnpm/5/.pnpm/playwright@1.63.0-alpha-2026-08-31/node_modules/playwright/index.mjs').href));
} catch {
  ({ chromium } = await import(pathToFileURL('/usr/local/lib/pnpm/5/node_modules/playwright-core/index.mjs').href));
}

const jsx = join(here, 't998-shots-entry.tsx');
const bundle = join(here, '.t998-shots.js');
await esbuild.build({
  absWorkingDir: dash,
  entryPoints: [jsx],
  outfile: bundle,
  bundle: true,
  format: 'iife',
  platform: 'browser',
  target: 'es2020',
  jsx: 'automatic',
  loader: { '.css': 'css', '.ts': 'ts', '.tsx': 'tsx' },
  nodePaths: [join(dash, 'node_modules'), join(dash, '../../node_modules')],
  alias: {
    '@': join(dash, 'src'),
    '@workspace/api-client-react': join(dash, '../../lib/api-client-react/src/index.ts'),
  },
  define: { 'import.meta.env.BASE_URL': JSON.stringify('/'), 'process.env.NODE_ENV': JSON.stringify('development') },
  logLevel: 'info',
});

const mime = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.woff2': 'font/woff2',
  '.woff': 'font/woff',
  '.map': 'application/json',
};
const fontsCss = readFileSync(join(dash, 'src/fonts.css'), 'utf8');
const html = readFileSync(join(here, 't998-shots.html'), 'utf8');
const js = readFileSync(bundle);
const bundleCss = existsSync(bundle.replace(/\.js$/, '.css')) ? readFileSync(bundle.replace(/\.js$/, '.css')) : Buffer.from('');
const fontsDir = join(dash, 'public/fonts');

const server = createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://127.0.0.1');
  let file = url.pathname;
  if (file === '/' || file === '/index.html') { res.writeHead(200, { 'content-type': mime['.html'] }); res.end(html); return; }
  if (file === '/t998-shots.js') { res.writeHead(200, { 'content-type': mime['.js'] }); res.end(js); return; }
  if (file === '/t998-shots.css') { res.writeHead(200, { 'content-type': mime['.css'] }); res.end(bundleCss); return; }
  if (file === '/fonts.css') { res.writeHead(200, { 'content-type': mime['.css'] }); res.end(fontsCss); return; }
  if (file.startsWith('/fonts/')) {
    const name = file.slice('/fonts/'.length);
    const p = join(fontsDir, name);
    if (existsSync(p) && p.startsWith(fontsDir)) {
      res.writeHead(200, { 'content-type': mime[extname(p)] || 'application/octet-stream' });
      res.end(readFileSync(p));
      return;
    }
  }
  res.writeHead(404); res.end('not found');
});
await new Promise((r) => server.listen(0, '127.0.0.1', r));
const port = server.address().port;
const origin = `http://127.0.0.1:${port}`;
console.log('serving', origin);

const browser = await chromium.launch({
  executablePath: process.env.MC_CHROME || '/usr/bin/google-chrome',
  headless: true,
  args: ['--no-sandbox', '--disable-dev-shm-usage'],
});

async function shot(page, name, fullPage = true) {
  const dest = join(outDir, name);
  await page.screenshot({ path: dest, fullPage });
  console.log('wrote', dest);
}

const page = await browser.newPage({ viewport: { width: 1280, height: 800 }, locale: 'fa-IR' });
page.on('pageerror', (e) => console.error('pageerror', e.message));
await page.goto(origin, { waitUntil: 'domcontentloaded' });
await page.getByTestId('page-customer-segments').waitFor({ timeout: 15_000 });
await page.getByRole('button', { name: 'ادامه: فیلترها' }).click();
await page.getByRole('button', { name: 'پیش‌نمایش', exact: true }).click();
await page.getByTestId('cses-step3').waitFor({ timeout: 10_000 });
await page.getByTestId('cses-preview-table').waitFor();
await shot(page, '01-desktop-table-row-actions.png');

await page.getByTestId('cses-check-101').check();
await page.getByTestId('cses-check-102').check();
await page.getByTestId('cses-bulk-bar').waitFor();
await shot(page, '02-desktop-bulk-bar.png');

await page.getByTestId('cses-bulk-priority').click();
await page.getByTestId('cses-action-modal').waitFor();
await page.getByTestId('cses-act-priority-2').click();
await shot(page, '03-desktop-action-modal.png');

await page.getByRole('button', { name: 'انصراف' }).click();

await page.getByTestId('cses-bulk-transfer').click();
await page.getByTestId('cses-act-salesperson').selectOption('2');
await shot(page, '05-desktop-transfer-modal.png');
await page.getByRole('button', { name: 'انصراف' }).click();

await page.getByTestId('cses-check-103').check();
await page.getByTestId('cses-bulk-today').click();
await page.getByTestId('cses-act-today-reason').fill('پیگیری مدیر');
await shot(page, '06-desktop-today-modal.png');
await page.getByTestId('cses-act-submit').click();
await page.getByTestId('cses-flash').waitFor();
await shot(page, '07-desktop-today-result-with-failure.png');

await page.evaluate(() => { window.__T998_AFTER = true; });
await page.getByTestId('cses-preview-table').getByTestId('cses-row-today').first().click();
await page.getByTestId('cses-act-submit').click();
await page.getByTestId('cses-flash').filter({ hasText: 'فردای' }).waitFor();
await shot(page, '08-desktop-today-after-18-tomorrow.png');

const mobile = await browser.newPage({ viewport: { width: 390, height: 844 }, locale: 'fa-IR', isMobile: true, hasTouch: true });
mobile.on('pageerror', (e) => console.error('mobile pageerror', e.message));
await mobile.goto(origin, { waitUntil: 'domcontentloaded' });
await mobile.getByTestId('page-customer-segments').waitFor({ timeout: 15_000 });
await mobile.getByRole('button', { name: 'ادامه: فیلترها' }).click();
await mobile.getByRole('button', { name: 'پیش‌نمایش', exact: true }).click();
await mobile.getByTestId('cses-preview-cards').waitFor({ timeout: 10_000 });
await mobile.getByTestId('cses-card-check-101').check();
await mobile.getByTestId('cses-bulk-bar').waitFor();
await shot(mobile, '04-mobile-card-view.png');
await mobile.getByTestId('cses-preview-cards').getByTestId('cses-row-status').first().click();
await mobile.getByTestId('cses-action-modal').waitFor();
await shot(mobile, '09-mobile-status-sheet.png', false);

await browser.close();
server.close();
writeFileSync(join(outDir, 'README.txt'), 't998 FSD-37 local Playwright screenshots (mocked APIs, no live staff login).\n');
console.log('t998-shots: done');
