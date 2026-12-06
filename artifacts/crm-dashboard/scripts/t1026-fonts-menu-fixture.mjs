// t1026: Vazirmatn must be self-hosted (the UI font is --nf-font-sans), no @font-face may point at a file that does not exist
// (a missing file is served as index.html by the SPA fallback and silently kills that weight), and the «new release» banner
// must not sit on top of the bottom nav / hamburger.
import fs from 'node:fs';
import path from 'node:path';
const root = path.resolve(import.meta.dirname, '..');
let n = 0; const ok = (m) => { n++; console.log('  ok  ' + m); };
const fail = (m) => { console.error('FAIL ' + m); process.exit(1); };
const fontsCss = fs.readFileSync(path.join(root, 'src/fonts.css'), 'utf8');
if (!/font-family:\s*'Vazirmatn'/.test(fontsCss)) fail('fonts.css has no Vazirmatn @font-face'); else ok('fonts.css declares Vazirmatn');
if (!/U\+0600-06FF/.test(fontsCss.slice(fontsCss.indexOf("'Vazirmatn'")))) fail('Vazirmatn arabic subset missing'); else ok('Vazirmatn arabic subset (Persian letters and digits U+06F0-06F9)');
const walk = (d) => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]);
const cssFiles = walk(path.join(root, 'src')).filter((f) => f.endsWith('.css'));
for (const f of cssFiles) {
  const css = fs.readFileSync(f, 'utf8');
  for (const m of css.matchAll(/@font-face\s*\{[^}]*\}/g)) {
    for (const u of m[0].matchAll(/url\(\s*["']?([^)"']+)["']?\s*\)/g)) {
      const url = u[1]; if (/^(data:|https?:)/.test(url)) continue;
      const target = url.startsWith('/') ? path.join(root, 'public', url) : path.resolve(path.dirname(f), url);
      if (!fs.existsSync(target)) fail(`${path.relative(root, f)}: @font-face url(${url}) does not exist`);
    }
  }
}
ok('every @font-face url in src/**/*.css resolves to a real file');
for (const m of fontsCss.matchAll(/url\((\/fonts\/[^)]+)\)/g)) if (!fs.existsSync(path.join(root, 'public', m[1]))) fail('missing public' + m[1]);
ok('every fonts.css file exists in public/fonts');
const av = fs.readFileSync(path.join(root, 'src/lib/app-version.ts'), 'utf8');
if (!/bottomBarInset\(\)/.test(av) || !/style\.bottom\s*=/.test(av)) fail('update banner is not lifted above the bottom bar'); else ok('update banner is placed above the bottom nav');
if (!/nf-drawer-open/.test(av)) fail('banner does not yield to the open drawer'); else ok('banner hides while the hamburger drawer is open');
const indexCss = fs.readFileSync(path.join(root, 'src/index.css'), 'utf8');
if (!/--app-font-sans:\s*"Vazirmatn"/.test(indexCss)) fail('index.css --app-font-sans is not Vazirmatn'); else ok('Tailwind / --app-font-sans is Vazirmatn');
if (/--app-font-sans:\s*"Estedad"/.test(indexCss)) fail('index.css still sets Estedad as the app sans'); else ok('Estedad is no longer the app sans');
const saCss = fs.readFileSync(path.join(root, 'src/features/sales-assist/sales-assist.css'), 'utf8');
const saTsx = fs.readFileSync(path.join(root, 'src/features/sales-assist/SalesAssistBox.tsx'), 'utf8');
if (!/className="sa-tools"/.test(saTsx) || !/@media \(max-width:640px\)[\s\S]*\.sa-tools/.test(saCss)) fail('sales-assist tools are not wrapped under the title at 640px'); else ok('sales-assist tools move under the title below 640px');
if (!/@container \(max-width: 300px\)/.test(saCss)) fail('sales-assist cards do not stack actions when narrow'); else ok('«الان نه» stacks when the card is ≤300px wide');
const dock = fs.readFileSync(path.join(root, 'src/features/assistant/AssistantDock.tsx'), 'utf8');
const asCss = fs.readFileSync(path.join(root, 'src/features/assistant/assistant.css'), 'utf8');
if (!/button-assistant-menu/.test(dock) || !/mergePhone/.test(dock) || !/data-testid="assistant-menu"/.test(dock)) fail('phone assistant heads are not merged into one FAB'); else ok('phone assistant heads merge into one FAB with a picker');
if (!/\.csx-fab/.test(dock) || !/nas-avs-merge/.test(asCss)) fail('merged FAB is missing styles or FAB clearance'); else ok('merged FAB stays clear of «مشتری جدید»');
console.log(`t1026 fonts-menu fixture: ${n} ok`);
