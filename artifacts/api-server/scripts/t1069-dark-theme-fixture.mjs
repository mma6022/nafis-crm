/* t1069 «تم تیره»: GET /api/dark-theme/me — flag.dark_theme_v1 OFF by default (absent / '0' / junk → enabled:false), '1' → enabled:true, signed-in only. Local DB copy only. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t1069-"));
const sourceDb = process.env.FIXTURE_DB ?? path.resolve(process.cwd(), "..", "..", "attached_assets/customers_1789823100050.db");
const copy = path.join(dir, "t.db");
const { DatabaseSync } = await import("node:sqlite");
const src = new DatabaseSync(sourceDb, { readOnly: true }); src.exec(`VACUUM INTO '${copy}'`); src.close();
process.env.CRM_DATABASE_PATH = copy;
process.env.SESSION_SECRET = "fixture-secret-fixture-secret-123456";
const require = createRequire(import.meta.url);
const { build } = require("esbuild");
const out = path.join(process.cwd(), `.t1069-fixture-${process.pid}.mjs`);
await build({
  stdin: { contents: `export { default as darkThemeRouter } from './src/routes/dark-theme'; export * from './src/lib/dark-theme'; export * from './src/lib/crm-db'; export { createSession, hashPassword } from './src/lib/auth';`, resolveDir: process.cwd(), loader: "ts" },
  bundle: true, platform: "node", format: "esm", outfile: out, external: ["express", "node:*", "pino", "pino-http", "pino-pretty"], logLevel: "error",
  banner: { js: "import {createRequire as __cr} from 'node:module'; const require = __cr(import.meta.url); import {fileURLToPath as __f} from 'node:url'; const __filename=__f(import.meta.url); const __dirname=__filename.slice(0,__filename.lastIndexOf('/'));" },
});
const m = await import(out);
const { default: express } = await import(require.resolve("express"));
const { default: cookieParser } = await import(require.resolve("cookie-parser"));
const { execute, createSession, darkThemeOn, DARK_THEME_FLAG } = m;
assert.equal(DARK_THEME_FLAG, "flag.dark_theme_v1");
const now = new Date().toISOString();
const uid = Number(execute("INSERT INTO users(username,password_hash,full_name,role,active,created_at) VALUES(?,?,?,?,1,?)", ["fx-dt" + process.pid, "x", "fx", "salesperson", now]));
const app = express(); app.use(cookieParser()); app.use(express.json());
app.post("/login/:id", (req, res) => { createSession(Number(req.params.id), res); res.json({}); });
app.use("/api", m.darkThemeRouter);
const server = app.listen(0); const base = `http://127.0.0.1:${server.address().port}`;
const cookie = (await fetch(`${base}/login/${uid}`, { method: "POST" })).headers.get("set-cookie").split(";")[0];
const me = async (c) => fetch(`${base}/api/dark-theme/me`, { headers: c ? { cookie: c } : {} });
const setFlag = (v) => v === null ? execute("DELETE FROM call_queue_settings WHERE key=?", [DARK_THEME_FLAG]) : execute("INSERT OR REPLACE INTO call_queue_settings(key,value,updated_at) VALUES(?,?,datetime('now'))", [DARK_THEME_FLAG, v]);

setFlag(null);
assert.equal(darkThemeOn(), false, "absent = OFF");
assert.equal((await me()).status, 401, "signed-in only");
let r = await me(cookie); assert.equal(r.status, 200);
assert.deepEqual(await r.json(), { enabled: false, flag: "flag.dark_theme_v1" });
for (const v of ["0", "", "true", "on", "2"]) { setFlag(v); assert.equal(darkThemeOn(), false, `value ${JSON.stringify(v)} is OFF (only '1' is ON)`); assert.equal((await (await me(cookie)).json()).enabled, false); }
setFlag("1");
assert.equal(darkThemeOn(), true);
assert.equal((await (await me(cookie)).json()).enabled, true);
assert.equal(r.headers.get("cache-control"), "no-store");
setFlag("0");
assert.equal((await (await me(cookie)).json()).enabled, false, "turning it off takes effect on the next request");

// ---- per-user preference (additive table, only while ON) ----
const put = async (c, body) => fetch(`${base}/api/dark-theme/pref`, { method: "PUT", headers: { "content-type": "application/json", ...(c ? { cookie: c } : {}) }, body: JSON.stringify(body) });
const hasTable = () => m.queryRow("SELECT name FROM sqlite_master WHERE type='table' AND name='user_theme_prefs'") !== undefined;
setFlag("0");
assert.equal(hasTable(), false, "OFF so far: no table");
assert.equal((await put(cookie, { pref: "dark" })).status, 404, "OFF: PUT is 404");
assert.equal(hasTable(), false, "OFF: PUT creates nothing");
assert.equal("pref" in (await (await me(cookie)).json()), false, "OFF: me carries no pref");
setFlag("1");
assert.equal((await put(null, { pref: "dark" })).status, 401, "PUT needs a signed-in user");
assert.equal((await (await me(cookie)).json()).pref, null, "ON, nothing saved: pref is null");
assert.equal(hasTable(), false, "reading never creates the table");
for (const bad of [{}, { pref: "" }, { pref: "blue" }, { pref: 1 }, { pref: null }]) assert.equal((await put(cookie, bad)).status, 400, `bad pref ${JSON.stringify(bad)}`);
assert.equal(hasTable(), false, "bad input creates nothing");
r = await put(cookie, { pref: "dark" }); assert.equal(r.status, 200); assert.equal((await r.json()).pref, "dark");
assert.equal((await (await me(cookie)).json()).pref, "dark");
assert.equal((await put(cookie, { pref: "light" })).status, 200);
assert.equal((await (await me(cookie)).json()).pref, "light", "last write wins");
assert.equal(m.queryRows("SELECT 1 FROM user_theme_prefs WHERE user_id=?", [uid]).length, 1, "one row per user");
// another user does not see it
const uid2 = Number(execute("INSERT INTO users(username,password_hash,full_name,role,active,created_at) VALUES(?,?,?,?,1,?)", ["fx-dt2-" + process.pid, "x", "fx2", "salesperson", now]));
const cookie2 = (await fetch(`${base}/login/${uid2}`, { method: "POST" })).headers.get("set-cookie").split(";")[0];
assert.equal((await (await me(cookie2)).json()).pref, null, "preferences are per user");
assert.equal((await put(cookie2, { pref: "system" })).status, 200);
assert.equal((await (await me(cookie)).json()).pref, "light", "other user's write does not touch mine");
setFlag("0");
assert.equal("pref" in (await (await me(cookie)).json()), false, "turning OFF hides the saved pref again");
console.log("t1069 dark-theme api fixture ok");
server.close(); fs.rmSync(dir, { recursive: true, force: true }); fs.rmSync(out, { force: true }); process.exit(0);
