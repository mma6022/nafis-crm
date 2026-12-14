/* t1105 «منوی پایین کارشناس فروش»: flag.crm_glass_expert_dock_v1 OFF by default and only under flag.crm_glass_ui_v1; role gating (salesperson only);
 * /nav-badges for the dock; «منوی پایین کارشناسان فروش» admin layout: plain admin only, validated, revision + 409, audited in menu_config_audit.
 * Local DB copy only (FIXTURE_DB, opened read-only and copied with VACUUM INTO). */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const dir = fs.mkdtempSync(path.join(process.env.FIXTURE_TMP ?? os.tmpdir(), "t1105-"));
const sourceDb = process.env.FIXTURE_DB ?? path.resolve(process.cwd(), "..", "..", "attached_assets/customers_1789823100050.db");
assert.notEqual(fs.realpathSync(sourceDb), "/var/lib/nafisvam/customers.db", "never the live DB");
const copy = path.join(dir, "t.db");
const { DatabaseSync } = await import("node:sqlite");
const src = new DatabaseSync(sourceDb, { readOnly: true }); src.exec(`VACUUM INTO '${copy}'`); src.close();
process.env.CRM_DATABASE_PATH = copy;
process.env.SESSION_SECRET = "fixture-secret-fixture-secret-123456";
const require = createRequire(import.meta.url);
const { build } = require("esbuild");
const out = path.join(process.cwd(), `.t1105-fixture-${process.pid}.mjs`);
await build({
  stdin: { contents: `export { default as glassRouter } from './src/routes/glass-ui'; export { default as ssRouter } from './src/routes/sales-shell'; export * from './src/lib/glass-ui'; export { execute, queryRow, queryRows } from './src/lib/crm-db'; export { createSession, requireAuth } from './src/lib/auth';`, resolveDir: process.cwd(), loader: "ts" },
  bundle: true, platform: "node", format: "esm", outfile: out, external: ["express", "node:*", "pino", "pino-http", "pino-pretty"], logLevel: "error",
  banner: { js: "import {createRequire as __cr} from 'node:module'; const require = __cr(import.meta.url); import {fileURLToPath as __f} from 'node:url'; const __filename=__f(import.meta.url); const __dirname=__filename.slice(0,__filename.lastIndexOf('/'));" },
});
let m; try { m = await import(out); } finally { fs.rmSync(out, { force: true }); }
const { default: express } = await import(require.resolve("express"));
const { default: cookieParser } = await import(require.resolve("cookie-parser"));
const { execute, queryRow, createSession, requireAuth, GLASS_UI_FLAG, EXPERT_DOCK_FLAG, DOCK_DEFAULTS } = m;
assert.equal(EXPERT_DOCK_FLAG, "flag.crm_glass_expert_dock_v1");
const now = new Date().toISOString();
const mk = (role, sp = null) => Number(execute("INSERT INTO users(username,password_hash,full_name,role,salesperson_id,active,created_at) VALUES(?,?,?,?,?,1,?)", [`fx-d-${role}-${process.pid}-${Math.random().toString(36).slice(2, 8)}`, "x", "fx", role, sp, now]));
const adminId = mk("admin"), smId = mk("sales_manager"), spId = mk("salesperson", null), trId = mk("salesperson", null), regId = mk("registrar");
const app = express(); app.use(cookieParser()); app.use(express.json());
app.post("/login/:id", (req, res) => { createSession(Number(req.params.id), res); res.json({}); });
app.use("/api", m.glassRouter); app.use("/api", requireAuth, m.ssRouter);
const server = app.listen(0); const base = `http://127.0.0.1:${server.address().port}`;
const login = async (id) => (await fetch(`${base}/login/${id}`, { method: "POST" })).headers.get("set-cookie").split(";")[0];
const [ca, cs, ce, ct, cr] = [await login(adminId), await login(smId), await login(spId), await login(trId), await login(regId)];
const call = (c, method, p, body) => fetch(`${base}/api${p}`, { method, headers: { ...(c ? { cookie: c } : {}), "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
const meOf = async (c) => (await call(c, "GET", "/glass-ui/me")).json();
const setFlag = (k, v) => v === null ? execute("DELETE FROM call_queue_settings WHERE key=?", [k]) : execute("INSERT OR REPLACE INTO call_queue_settings(key,value,updated_at) VALUES(?,?,datetime('now'))", [k, v]);
const tableExists = (t) => Boolean(queryRow("SELECT 1 AS x FROM sqlite_master WHERE type='table' AND name=?", [t]));
const ssUserKey = `flag.sales_shell_v2.user.${spId}`; setFlag(ssUserKey, null); setFlag("flag.sales_shell_v2", null);
let n = 0; const ok = (c, msg) => { assert.ok(c, msg); n++; console.log("ok", msg); };

// ---- flag gating ----
setFlag(GLASS_UI_FLAG, null); setFlag(EXPERT_DOCK_FLAG, null);
ok((await call(null, "GET", "/admin/expert-dock-config")).status === 401, "signed-in only");
setFlag(EXPERT_DOCK_FLAG, "1");
for (const c of [ca, ce]) assert.deepEqual(await meOf(c), { enabled: false, flag: GLASS_UI_FLAG }), n++;
ok((await call(ca, "GET", "/admin/expert-dock-config")).status === 404, "sub-flag ON but glass OFF → admin API 404");
ok((await call(ce, "GET", "/nav-badges")).status === 404, "glass OFF → /nav-badges stays 404 (sales shell off)");
setFlag(GLASS_UI_FLAG, "1"); setFlag(EXPERT_DOCK_FLAG, null);
const offShape = ["enabled", "flag", "role", "menuAdmin", "menu", "revision"];
for (const c of [ca, cs, ce, ct, cr]) { const me = await meOf(c); ok(me.enabled === true && JSON.stringify(Object.keys(me)) === JSON.stringify(offShape), "glass ON + sub-flag OFF → /glass-ui/me exactly the t1082 shape (no expertDock / dock / dockAdmin)"); }
for (const v of ["0", "", "true", "on"]) { setFlag(EXPERT_DOCK_FLAG, v); ok(!("expertDock" in (await meOf(ce))) && (await call(ca, "GET", "/admin/expert-dock-config")).status === 404, `sub-flag value ${JSON.stringify(v)} is OFF`); }
setFlag(EXPERT_DOCK_FLAG, null);
ok((await call(ce, "GET", "/nav-badges")).status === 404, "sub-flag OFF → /nav-badges 404 (unchanged)");
ok((await call(ca, "PUT", "/admin/expert-dock-config", { config: { version: 1, desktop: ["/today"], mobile: ["/today"] }, revision: 0 })).status === 404, "OFF → PUT 404");
ok((await call(ca, "POST", "/admin/expert-dock-config/reset")).status === 404, "OFF → reset 404");
ok(!tableExists("expert_dock_config"), "OFF → no table created");

// ---- role gating (both ON) ----
setFlag(EXPERT_DOCK_FLAG, "1");
let me = await meOf(ce); ok(me.expertDock === true && me.dock === null && !("dockAdmin" in me), "salesperson (expert) → expertDock:true, default layout");
me = await meOf(ct); ok(me.expertDock === true, "second salesperson → expertDock:true (trainee split is client-side: menuKindFor)");
for (const [c, who] of [[ca, "admin"], [cs, "sales manager"], [cr, "registrar"]]) { me = await meOf(c); ok(!("expertDock" in me) && !("dock" in me), `${who} → no dock (keeps the grouped sidebar)`); }
ok((await meOf(ca)).dockAdmin === true && !("dockAdmin" in (await meOf(cs))), "dockAdmin only for the plain admin");
let r = await call(ce, "GET", "/nav-badges"); let j = await r.json();
ok(r.status === 200 && typeof j.reminders.overdue === "number", "dock ON → salesperson reads /nav-badges (own reminder counts)");
ok((await call(ca, "GET", "/nav-badges")).status === 404, "admin (no dock) → /nav-badges still 404");
ok(!tableExists("expert_dock_config"), "reading never creates the table");

// ---- «منوی پایین کارشناسان فروش» admin layout ----
for (const c of [cs, ce, cr]) {
  ok((await call(c, "GET", "/admin/expert-dock-config")).status === 403, "non-admin GET 403");
  ok((await call(c, "PUT", "/admin/expert-dock-config", { config: { version: 1, desktop: ["/today"], mobile: ["/today"] }, revision: 0 })).status === 403, "non-admin PUT 403");
  ok((await call(c, "POST", "/admin/expert-dock-config/reset")).status === 403, "non-admin reset 403");
}
const g0 = await (await call(ca, "GET", "/admin/expert-dock-config")).json();
ok(g0.revision === 0 && g0.config === null, "never saved → revision 0, code default");
assert.deepEqual(g0.defaults, { desktop: ["/today", "/payment-orders", "/loan-applications", "/reminders", "/my-work", "/bale-bot"], mobile: ["/today", "/payment-orders", "/my-work", "/loan-applications"] }); n++;
ok(g0.max.desktop === 7 && g0.max.mobile === 4 && !g0.candidates.includes("/messengers") && !g0.candidates.includes("/users"), "candidates: salesperson pages only; limits 7 / 4");
const auditN = () => (tableExists("menu_config_audit") ? Number(queryRow("SELECT COUNT(*) AS n FROM menu_config_audit WHERE note LIKE 'dock_%'").n) : 0);
const bad = async (cfg, code) => { const rr = await call(ca, "PUT", "/admin/expert-dock-config", { config: cfg, revision: 0 }); const jj = await rr.json(); ok(rr.status === 400 && jj.error === code, `400 ${code} (got ${rr.status} ${jj.error})`); };
await bad({ version: 2, desktop: ["/today"], mobile: ["/today"] }, "bad_config");
await bad({ version: 1, desktop: [], mobile: ["/today"] }, "dock_empty");
await bad({ version: 1, desktop: ["/today", "/messengers"], mobile: ["/today"] }, "bad_href");
await bad({ version: 1, desktop: ["/today", "/users"], mobile: ["/today"] }, "bad_href");
await bad({ version: 1, desktop: ["/today", "/today"], mobile: ["/today"] }, "dup_href");
await bad({ version: 1, desktop: ["/today"], mobile: ["/today", "/payment-orders", "/my-work", "/loan-applications", "/reminders"] }, "dock_too_many");
ok(auditN() === 0 && !tableExists("expert_dock_config"), "invalid saves write nothing");
const c1 = { version: 1, desktop: ["/today", "/customers", "/payment-orders", "/my-work"], mobile: ["/today", "/reminders", "/loan-applications"] };
r = await call(ca, "PUT", "/admin/expert-dock-config", { config: c1, revision: 0 }); j = await r.json();
ok(r.status === 200 && j.revision === 1 && JSON.stringify(j.config) === JSON.stringify(c1), "save → revision 1");
ok(auditN() === 1, "save audited in menu_config_audit");
const a1 = queryRow("SELECT revision, config, updated_by, note FROM menu_config_audit WHERE note LIKE 'dock_%' ORDER BY id DESC LIMIT 1");
ok(a1.note === "dock_save" && a1.revision === 1 && a1.updated_by === adminId && JSON.parse(a1.config).desktop[1] === "/customers", "audit row: note dock_save, revision, admin, config");
r = await call(ca, "PUT", "/admin/expert-dock-config", { config: { ...c1, mobile: ["/today"] }, revision: 0 }); j = await r.json();
ok(r.status === 409 && j.error === "stale_revision", "stale revision → 409");
ok(auditN() === 1 && (await (await call(ca, "GET", "/admin/expert-dock-config")).json()).config.mobile.length === 3, "409 writes nothing");
ok(!tableExists("menu_config") || Number(queryRow("SELECT COUNT(*) AS n FROM menu_config").n) === 0, "the sidebar menu (menu_config) is untouched");
me = await meOf(ce); ok(JSON.stringify(me.dock) === JSON.stringify(c1), "salesperson gets the saved layout in /glass-ui/me");
r = await call(ca, "PUT", "/admin/expert-dock-config", { config: { ...c1, desktop: ["/today", "/bale-bot"] }, revision: 1 }); j = await r.json();
ok(r.status === 200 && j.revision === 2 && auditN() === 2, "second save with the current revision → 2, audited");
// t1105 r3 (Armita 8.12 rule 1): «امروز» stays in the bottom menu, first, on both sizes — server-enforced
for (const bad of [{ ...c1, desktop: ["/bale-bot", "/today"] }, { ...c1, mobile: ["/payment-orders", "/today"] }, { ...c1, desktop: ["/payment-orders", "/loan-applications"] }]) {
  r = await call(ca, "PUT", "/admin/expert-dock-config", { config: bad, revision: 2 }); j = await r.json();
  ok(r.status === 400 && j.error === "dock_today_required", "save without «امروز» first → 400 dock_today_required");
}
ok(auditN() === 2 && (await (await call(ca, "GET", "/admin/expert-dock-config")).json()).revision === 2, "rejected «امروز» saves write nothing");
r = await call(ca, "POST", "/admin/expert-dock-config/reset"); j = await r.json();
ok(r.status === 200 && j.revision === 3 && j.config === null, "reset → code default, revision 3");
const a3 = queryRow("SELECT revision, config, note FROM menu_config_audit WHERE note LIKE 'dock_%' ORDER BY id DESC LIMIT 1");
ok(a3.note === "dock_reset" && a3.revision === 3 && a3.config === null && auditN() === 3, "reset audited (dock_reset)");
ok((await meOf(ce)).dock === null, "after reset: default layout");
ok(queryRow("SELECT role FROM users WHERE id=?", [spId]).role === "salesperson", "display only: user role untouched");
setFlag(EXPERT_DOCK_FLAG, "0");
me = await meOf(ce);
ok(!("expertDock" in me) && (await call(ca, "GET", "/admin/expert-dock-config")).status === 404 && (await call(ce, "GET", "/nav-badges")).status === 404, "turning the sub-flag OFF takes effect on the next request");
setFlag(EXPERT_DOCK_FLAG, "1"); setFlag(GLASS_UI_FLAG, "0");
ok((await meOf(ce)).enabled === false && (await call(ca, "GET", "/admin/expert-dock-config")).status === 404, "glass OFF disables the dock even with the sub-flag ON");
void DOCK_DEFAULTS;
server.close();
fs.rmSync(dir, { recursive: true, force: true });
console.log(`t1105 expert-dock fixture: ${n} checks OK`);
