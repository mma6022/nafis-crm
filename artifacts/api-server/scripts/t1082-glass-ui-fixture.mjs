/* t1082 «ظاهر شیشه‌ای»: flag.crm_glass_ui_v1 OFF by default; «مدیریت منوها» API is plain-admin only, display-only, validated, audited, 409 on a stale revision.
 * Local DB copy only (FIXTURE_DB, opened read-only and copied with VACUUM INTO). */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const dir = fs.mkdtempSync(path.join(process.env.FIXTURE_TMP ?? os.tmpdir(), "t1082-"));
const sourceDb = process.env.FIXTURE_DB ?? path.resolve(process.cwd(), "..", "..", "attached_assets/customers_1789823100050.db");
assert.notEqual(fs.realpathSync(sourceDb), "/var/lib/nafisvam/customers.db", "never the live DB");
const copy = path.join(dir, "t.db");
const { DatabaseSync } = await import("node:sqlite");
const src = new DatabaseSync(sourceDb, { readOnly: true }); src.exec(`VACUUM INTO '${copy}'`); src.close();
process.env.CRM_DATABASE_PATH = copy;
process.env.SESSION_SECRET = "fixture-secret-fixture-secret-123456";
const require = createRequire(import.meta.url);
const { build } = require("esbuild");
const out = path.join(process.cwd(), `.t1082-fixture-${process.pid}.mjs`);
await build({
  stdin: { contents: `export { default as glassRouter } from './src/routes/glass-ui'; export { default as darkThemeRouter } from './src/routes/dark-theme'; export * from './src/lib/glass-ui'; export { execute, queryRow, queryRows } from './src/lib/crm-db'; export { createSession } from './src/lib/auth';`, resolveDir: process.cwd(), loader: "ts" },
  bundle: true, platform: "node", format: "esm", outfile: out, external: ["express", "node:*", "pino", "pino-http", "pino-pretty"], logLevel: "error",
  banner: { js: "import {createRequire as __cr} from 'node:module'; const require = __cr(import.meta.url); import {fileURLToPath as __f} from 'node:url'; const __filename=__f(import.meta.url); const __dirname=__filename.slice(0,__filename.lastIndexOf('/'));" },
});
let m; try { m = await import(out); } finally { fs.rmSync(out, { force: true }); }
const { default: express } = await import(require.resolve("express"));
const { default: cookieParser } = await import(require.resolve("cookie-parser"));
const { execute, queryRow, createSession, GLASS_UI_FLAG, DEFAULT_GROUPS } = m;
assert.equal(GLASS_UI_FLAG, "flag.crm_glass_ui_v1");
const now = new Date().toISOString();
const mk = (role) => Number(execute("INSERT INTO users(username,password_hash,full_name,role,active,created_at) VALUES(?,?,?,?,1,?)", [`fx-g-${role}-${process.pid}`, "x", "fx", role, now]));
const adminId = mk("admin"), smId = mk("sales_manager"), spId = mk("salesperson");
const app = express(); app.use(cookieParser()); app.use(express.json());
app.post("/login/:id", (req, res) => { createSession(Number(req.params.id), res); res.json({}); });
app.use("/api", m.glassRouter); app.use("/api", m.darkThemeRouter);
const server = app.listen(0); const base = `http://127.0.0.1:${server.address().port}`;
const login = async (id) => (await fetch(`${base}/login/${id}`, { method: "POST" })).headers.get("set-cookie").split(";")[0];
const [ca, cs, ce] = [await login(adminId), await login(smId), await login(spId)];
const call = (c, method, p, body) => fetch(`${base}/api${p}`, { method, headers: { ...(c ? { cookie: c } : {}), "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
const setFlag = (k, v) => v === null ? execute("DELETE FROM call_queue_settings WHERE key=?", [k]) : execute("INSERT OR REPLACE INTO call_queue_settings(key,value,updated_at) VALUES(?,?,datetime('now'))", [k, v]);
const tableExists = (t) => Boolean(queryRow("SELECT 1 AS x FROM sqlite_master WHERE type='table' AND name=?", [t]));
let n = 0; const ok = (c, msg) => { assert.ok(c, msg); n++; };

// ---- OFF (default) ----
setFlag(GLASS_UI_FLAG, null); setFlag("flag.dark_theme_v1", null);
ok((await call(null, "GET", "/glass-ui/me")).status === 401, "signed-in only");
assert.deepEqual(await (await call(ca, "GET", "/glass-ui/me")).json(), { enabled: false, flag: GLASS_UI_FLAG }); n++;
for (const v of ["0", "", "true", "on"]) { setFlag(GLASS_UI_FLAG, v); ok((await (await call(ca, "GET", "/glass-ui/me")).json()).enabled === false, `value ${JSON.stringify(v)} is OFF`); }
setFlag(GLASS_UI_FLAG, null);
ok((await call(ca, "GET", "/admin/menu-config")).status === 404, "OFF → admin GET 404");
ok((await call(ca, "PUT", "/admin/menu-config", { config: { version: 1, groups: [] }, revision: 0 })).status === 404, "OFF → PUT 404");
ok((await call(ca, "POST", "/admin/menu-config/reset")).status === 404, "OFF → reset 404");
ok(!tableExists("menu_config") && !tableExists("menu_config_audit"), "OFF → no table created");
ok((await (await call(ce, "GET", "/dark-theme/me")).json()).enabled === false, "both flags OFF → theme switch still OFF");

// ---- ON ----
setFlag(GLASS_UI_FLAG, "1");
let me = await (await call(ca, "GET", "/glass-ui/me")).json();
ok(me.enabled && me.role === "admin" && me.menuAdmin === true && me.menu === null && me.revision === 0, "admin: default menu");
me = await (await call(cs, "GET", "/glass-ui/me")).json();
ok(me.role === "sales_manager" && me.menuAdmin === false, "sales manager is not a menu admin");
me = await (await call(ce, "GET", "/glass-ui/me")).json();
ok(me.role === "expert" && me.menuAdmin === false, "expert");
ok(!tableExists("menu_config"), "reading never creates the table");
ok((await (await call(ce, "GET", "/dark-theme/me")).json()).enabled === true, "glass ON → theme switch available");
for (const c of [cs, ce]) {
  ok((await call(c, "GET", "/admin/menu-config")).status === 403, "non-admin GET 403");
  ok((await call(c, "PUT", "/admin/menu-config", { config: { version: 1, groups: [] }, revision: 0 })).status === 403, "non-admin PUT 403");
  ok((await call(c, "POST", "/admin/menu-config/reset")).status === 403, "non-admin reset 403");
}
ok(!tableExists("menu_config"), "403 writes nothing");
const g0 = await (await call(ca, "GET", "/admin/menu-config")).json();
ok(g0.revision === 0 && g0.config === null && g0.defaults.groups.length === 7, "defaults: 7 groups");
ok(!g0.defaults.groups.flatMap((g) => g.hrefs).some((h) => ["/instagram-inbox", "/lead-annotator", "/messengers", "/mobile-calls"].includes(h)), "removed items are not in the default tree");
const def = () => ({ version: 1, groups: DEFAULT_GROUPS.map((g) => ({ id: g.id, label: g.label, icon: g.icon, items: g.hrefs.map((href) => ({ href, label: null })) })) });
const bad = async (cfg, code, rev = 0) => { const r = await call(ca, "PUT", "/admin/menu-config", { config: cfg, revision: rev }); const j = await r.json(); ok(r.status === 400 && j.error === code, `400 ${code} (got ${r.status} ${j.error})`); };
let c1 = def(); c1.groups[0].items.push({ href: "/messengers" }); await bad(c1, "bad_href");
c1 = def(); c1.groups[0].items.push({ href: "https://evil.example" }); await bad(c1, "bad_href");
c1 = def(); c1.groups[1].items.push({ href: "/" }); await bad(c1, "dup_href");
c1 = def(); c1.groups[6].items.find((i) => i.href === "/settings/menus").hidden = true; await bad(c1, "menu_admin_locked");
c1 = def(); c1.groups[6].items.find((i) => i.href === "/settings/menus").removed = true; await bad(c1, "menu_admin_locked");
c1 = def(); c1.groups[6].items.find((i) => i.href === "/settings/menus").roles = ["expert"]; await bad(c1, "menu_admin_locked");
c1 = def(); c1.groups[0].label = "Daily"; await bad(c1, "bad_label");
c1 = def(); c1.groups[0].items[0].roles = ["root"]; await bad(c1, "bad_roles");
ok(!tableExists("menu_config"), "invalid saves write nothing");
// a valid save: hide «لیست‌های روزانه» for experts, move «تماس‌ها» to «کار روزانه», rename a group, remove «حسابداری»
c1 = def();
c1.groups[0].label = "کار امروز";
c1.groups[0].items.find((i) => i.href === "/daily-plans").roles = ["sales_manager", "admin"];
const calls = c1.groups[1].items.shift(); c1.groups[0].items.push(calls);
c1.groups[4].items.find((i) => i.href === "/accounting").removed = true;
c1.groups[5].items.find((i) => i.href === "/sales-kpi").hidden = true;
let r = await call(ca, "PUT", "/admin/menu-config", { config: c1, revision: 0 });
let j = await r.json(); ok(r.status === 200 && j.revision === 1, "save → revision 1");
ok((await call(ca, "PUT", "/admin/menu-config", { config: c1, revision: 0 })).status === 409, "stale revision → 409");
me = await (await call(ce, "GET", "/glass-ui/me")).json();
ok(me.revision === 1 && me.menu.groups[0].label === "کار امروز", "expert sees the renamed group");
ok(me.menu.groups[0].items.some((i) => i.href === "/calls") && !me.menu.groups[1].items.some((i) => i.href === "/calls"), "moved item");
ok(me.menu.hide.includes("/daily-plans") && me.menu.hide.includes("/accounting") && me.menu.hide.includes("/sales-kpi"), "hidden/removed listed in hide (not re-added as new)");
me = await (await call(cs, "GET", "/glass-ui/me")).json();
ok(me.menu.groups[0].items.some((i) => i.href === "/daily-plans") && me.menu.hide.includes("/accounting"), "sales manager keeps daily-plans; removed stays removed");
const aud = queryRow("SELECT COUNT(*) AS n, MAX(revision) AS r FROM menu_config_audit");
ok(aud.n === 1 && aud.r === 1, "one audit row");
r = await call(ca, "POST", "/admin/menu-config/reset"); j = await r.json();
ok(r.status === 200 && j.revision === 2 && j.config === null, "reset → code default, revision 2");
ok(queryRow("SELECT COUNT(*) AS n FROM menu_config_audit").n === 2, "reset audited");
ok((await (await call(ce, "GET", "/glass-ui/me")).json()).menu === null, "after reset: default");
// display only: nothing in these routes touches permissions or roles
const perms = queryRow("SELECT role FROM users WHERE id=?", [spId]);
ok(perms.role === "salesperson", "user role untouched");
setFlag(GLASS_UI_FLAG, "0");
ok((await (await call(ca, "GET", "/glass-ui/me")).json()).enabled === false && (await call(ca, "GET", "/admin/menu-config")).status === 404, "turning OFF takes effect on the next request");
server.close();
fs.rmSync(dir, { recursive: true, force: true });
console.log(`t1082 glass-ui fixture: ${n} checks OK`);
