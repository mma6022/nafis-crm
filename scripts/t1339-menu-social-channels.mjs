// Offline test: «انتشار در کانال‌ها» in the menu manager. Run: node scripts/t1339-menu-social-channels.mjs
import { createRequire } from 'node:module';
const { build } = createRequire(import.meta.url)(new URL('../node_modules/.pnpm/esbuild@0.28.2/node_modules/esbuild', import.meta.url).pathname);
import { mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os'; import { join } from 'node:path'; import assert from 'node:assert/strict';
const dir = mkdtempSync(join(tmpdir(), 't1339-'));
const stub = join(dir, 'crm-db.ts'); writeFileSync(stub, 'export const execute=()=>{throw new Error("no db")};export const queryRow=execute;export const runImmediateTransaction=execute;');
const stubDb = { name: 'stub-db', setup(b) { b.onResolve({ filter: /\/crm-db$/ }, () => ({ path: stub })); } };
async function load(entry, name) { const out = join(dir, name + '.mjs'); await build({ entryPoints: [entry], bundle: true, format: 'esm', platform: 'node', outfile: out, plugins: [stubDb], logLevel: 'error', packages: 'external' }); return import(out); }
const srv = await load('artifacts/api-server/src/lib/glass-ui.ts', 'srv');
const cli = await load('artifacts/crm-dashboard/src/features/glass-ui/menu-tree.ts', 'cli');
const H = '/social-channels', L = 'انتشار در کانال‌ها';
// 1. default menu
for (const [n, m] of [['server', srv], ['client', cli]]) assert.ok(m.DEFAULT_GROUPS.find((g) => g.id === 'comms').hrefs.includes(H), n + ' comms has ' + H);
// note: pre-existing drift — server 'customers' group lacks /contracts/final-send; only comms is compared here
assert.deepEqual(srv.DEFAULT_GROUPS.find((g) => g.id === 'comms'), cli.DEFAULT_GROUPS.find((g) => g.id === 'comms'), 'server/client comms identical');
assert.equal(cli.HREF_LABELS[H], L); assert.ok(srv.ALLOWED_HREFS.has(H));
// 2. old saved layout (no /social-channels), custom order
const old = { version: 1, groups: srv.DEFAULT_GROUPS.map((g) => ({ id: g.id, label: g.label, icon: g.icon, items: g.hrefs.filter((h) => h !== H).reverse().map((href) => ({ href })) })) };
const v = srv.validateMenuConfig(old); assert.ok(!v.groups.some((g) => g.items.some((i) => i.href === H)));
// Menu Manager merge (same code as withNewPages in MenuManagerPage.tsx)
const src = readFileSync('artifacts/crm-dashboard/src/features/glass-ui/MenuManagerPage.tsx', 'utf8');
assert.ok(/function withNewPages[\s\S]*?if \(!have\.has\(href\)\)/.test(src), 'withNewPages merge present');
const ALL = ['admin']; const have = new Set(v.groups.flatMap((g) => g.items.map((i) => i.href)));
const merged = v.groups.map((g) => ({ ...g, items: [...g.items] }));
for (const d of srv.DEFAULT_GROUPS) for (const href of d.hrefs) if (!have.has(href)) (merged.find((g) => g.id === d.id) ?? merged.at(-1)).items.push({ href, label: null, hidden: false, roles: ALL, removed: false });
const comms = merged.find((g) => g.id === 'comms');
assert.equal(comms.items.at(-1).href, H, 'appended at end of comms');
assert.deepEqual(comms.items.slice(0, -1).map((i) => i.href), v.groups.find((g) => g.id === 'comms').items.map((i) => i.href), 'admin order kept');
// admin can now move it to another group and save
const moved = structuredClone(merged); moved.find((g) => g.id === 'comms').items.pop(); moved[0].items.unshift({ href: H });
assert.equal(srv.validateMenuConfig({ version: 1, groups: moved }).groups[0].items[0].href, H);
// 3. live sidebar with old saved layout still shows it in comms
const uc = srv.menuConfigFor(v, 'admin');
const visible = [...srv.ALLOWED_HREFS].map((href) => ({ href, label: cli.HREF_LABELS[href] ?? href }));
const menu = cli.buildGlassMenu(visible, uc);
assert.ok(menu.find((g) => g.id === 'comms').items.some((i) => i.href === H && i.label === L), 'sidebar shows it');
console.log('t1339 menu social-channels: all checks passed');
