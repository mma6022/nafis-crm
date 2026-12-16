// t1227 «مانیتورینگ کاربران». Masked DB COPY only; no network, no device, no real users touched.
// Usage: MASKED_DB=/path/masked.db node scripts/run-bundled-fixture.mjs scripts/t1227-user-monitoring-fixture.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { Readable } from "node:stream";

const src = process.env.MASKED_DB || process.env.T869_FIXTURE_DB;
if (!src) { console.log("SKIP (set MASKED_DB to a masked copy)"); process.exit(0); }
if (path.resolve(src) === "/var/lib/nafisvam/customers.db" || fs.realpathSync(src) === "/var/lib/nafisvam/customers.db") throw new Error("REFUSE_LIVE_DB");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t1227-"));
const dbPath = path.join(dir, "crm.db");
fs.copyFileSync(src, dbPath); fs.chmodSync(dbPath, 0o600);
const SESSION_SECRET = "fixture-only-" + crypto.randomBytes(16).toString("hex") + "-not-a-real-secret-0123456789";
Object.assign(process.env, { CRM_DATABASE_PATH: dbPath, NODE_ENV: "production", LOG_LEVEL: "warn", OPENAI_API_KEY: "fixture-placeholder-not-a-key", SESSION_SECRET });
process.env.AI_INTEGRATIONS_OPENAI_BASE_URL ||= "http://127.0.0.1:9";
process.env.AI_INTEGRATIONS_OPENAI_API_KEY ||= "fixture-placeholder";
globalThis.fetch = async () => { throw new Error("unexpected network call in t1227 fixture"); };

let passed = 0;
const ok = async (name, fn) => { await fn(); passed++; console.log("ok -", name); };

const { execute, executeChanges, queryRow, queryRows } = await import("../src/lib/crm-db.ts");
const auth = await import("../src/lib/auth.ts");
const mon = await import("../src/lib/user-monitoring.ts");
const mask = await import("../../crm-dashboard/src/features/user-monitoring/mask.ts");
const monitoringRouter = (await import("../src/routes/user-monitoring.ts")).default;

const FLAG = mon.MONITORING_FLAG;
const setFlag = (on) => { if (on) execute("INSERT OR REPLACE INTO call_queue_settings(key,value,updated_at) VALUES(?,?,datetime('now'))", [FLAG, "1"]); else execute("DELETE FROM call_queue_settings WHERE key=?", [FLAG]); };

// pick users from the masked copy
const adminRow = queryRow("SELECT id FROM users WHERE role='admin' AND active=1 ORDER BY id LIMIT 1");
const nonAdminRow = queryRow("SELECT id FROM users WHERE role IN ('salesperson','registrar','funder','accounting') AND active=1 ORDER BY id LIMIT 1");
const smRow = queryRow("SELECT id FROM users WHERE role='sales_manager' AND active=1 ORDER BY id LIMIT 1");
assert.ok(adminRow && nonAdminRow, "need an admin and a non-admin in the masked copy");
const ADMIN = Number(adminRow.id), NONADMIN = Number(nonAdminRow.id);

// direct router invocation with res.locals.authUser injected (as the global requireAuth would set it)
const call = (method, routePath, { uid, params = {}, bodyObj = undefined } = {}) => new Promise((resolve, reject) => {
  const layer = monitoringRouter.stack.find((l) => l.route?.path === routePath && l.route.methods[method.toLowerCase()]);
  if (!layer) return reject(new Error("no route " + method + " " + routePath));
  const handlers = layer.route.stack.map((s) => s.handle);
  const authUser = uid == null ? undefined : auth.getAuthUserById(uid);
  let status = 200, json;
  const headers = { "content-type": "application/json" };
  const base = Readable.from([]);
  // _body=true makes express.json pass through our already-parsed body (no stream reading needed).
  const req = Object.assign(base, { method, params, query: {}, headers, cookies: {}, header: (n) => headers[String(n).toLowerCase()], on: base.on.bind(base), _body: bodyObj !== undefined, body: bodyObj });
  const res = {
    locals: { authUser }, headersSent: false,
    setHeader() { return this; }, flushHeaders() {}, write() { return true; }, end() { this.headersSent = true; return this; },
    status(s) { status = s; return this; },
    json(b) { json = b; this.headersSent = true; resolve({ status, json }); return this; },
  };
  const run = (i) => {
    if (res.headersSent) return;
    if (i >= handlers.length) { resolve({ status, json }); return; }
    try { const r = handlers[i](req, res, (err) => { if (err) reject(err); else run(i + 1); }); if (r && typeof r.then === "function") r.catch(reject); }
    catch (e) { reject(e); }
  };
  run(0);
});

// ---- 1. flag OFF: /me enabled:false, and data routes 404, nothing recorded ----
await ok("flag OFF: /me enabled:false", async () => {
  setFlag(false);
  assert.equal(mon.monitoringOn(), false);
  const me = await call("get", "/user-monitoring/me", { uid: ADMIN });
  assert.equal(me.status, 200); assert.equal(me.json.enabled, false); assert.equal(me.json.canView, false);
});
await ok("flag OFF: presence/audit/events are 404", async () => {
  setFlag(false);
  assert.equal((await call("get", "/user-monitoring/presence", { uid: ADMIN })).status, 404);
  assert.equal((await call("get", "/user-monitoring/audit", { uid: ADMIN })).status, 404);
  assert.equal((await call("post", "/user-monitoring/events", { uid: ADMIN, bodyObj: { events: [{ type: 2 }] } })).status, 404);
  assert.equal((await call("post", "/user-monitoring/presence", { uid: ADMIN, bodyObj: { route: "/", title: "x" } })).status, 404);
});

// ---- 2. non-admin gets 403 while ON ----
await ok("flag ON: non-admin gets 403 on monitor routes", async () => {
  setFlag(true);
  const me = await call("get", "/user-monitoring/me", { uid: NONADMIN });
  assert.equal(me.json.enabled, true); assert.equal(me.json.canView, false);
  assert.equal((await call("get", "/user-monitoring/presence", { uid: NONADMIN })).status, 403);
  assert.equal((await call("get", "/user-monitoring/audit", { uid: NONADMIN })).status, 403);
  assert.equal((await call("get", "/user-monitoring/stream/:userId", { uid: NONADMIN, params: { userId: String(ADMIN) } })).status, 403);
});

// ---- 3. admin can list presence ----
await ok("flag ON: admin lists presence (heartbeat shows up)", async () => {
  setFlag(true);
  mon.resetPresence();
  const u = auth.getAuthUserById(NONADMIN);
  mon.recordPresence(u, { route: "/customers", title: "مشتریان", deviceType: "desktop", idle: false });
  const res = await call("get", "/user-monitoring/presence", { uid: ADMIN });
  assert.equal(res.status, 200);
  const found = res.json.users.find((x) => x.userId === NONADMIN);
  assert.ok(found, "the heartbeat user is listed");
  assert.equal(found.route, "/customers"); assert.equal(found.idle, false);
});

// ---- 4. watch start/stop is audited ----
await ok("watch start/stop is audited (started_at then ended_at)", async () => {
  mon.resetRelay();
  const before = mon.recentWatchSessions(5).length;
  const w = mon.startWatch(ADMIN, NONADMIN, () => {});
  const openRow = queryRow("SELECT admin_user_id a, watched_user_id b, started_at s, ended_at e FROM monitor_watch_sessions WHERE id=?", [w.sessionId]);
  assert.equal(Number(openRow.a), ADMIN); assert.equal(Number(openRow.b), NONADMIN);
  assert.ok(openRow.s, "started_at recorded"); assert.equal(openRow.e, null, "ended_at open while watching");
  w.stop();
  const closedRow = queryRow("SELECT ended_at e FROM monitor_watch_sessions WHERE id=?", [w.sessionId]);
  assert.ok(closedRow.e, "ended_at set on stop");
  assert.ok(mon.recentWatchSessions(50).length > before);
});

// ---- 5. relay delivers to the watching admin only ----
await ok("relay delivers to the watching admin only", async () => {
  mon.resetRelay();
  const gotA = [], gotB = [];
  const wA = mon.startWatch(ADMIN, NONADMIN, (d) => gotA.push(JSON.parse(d)));
  const wB = mon.startWatch(ADMIN, ADMIN, (d) => gotB.push(JSON.parse(d)));
  const n = mon.relayEvent(NONADMIN, { type: 3, data: { source: 1 } });
  assert.equal(n, 1, "one admin watching NONADMIN");
  assert.equal(gotA.filter((m) => m.type === "rrweb").length, 1, "watcher of NONADMIN got the event");
  assert.equal(gotB.filter((m) => m.type === "rrweb").length, 0, "watcher of ADMIN got nothing");
  // zero watchers => no delivery
  wA.stop(); wB.stop();
  assert.equal(mon.relayEvent(NONADMIN, { type: 3 }), 0);
});

// ---- 5b. control signal tells the watched client to record only while watched ----
await ok("control signal flips on first watcher and off on last", async () => {
  mon.resetRelay();
  const signals = [];
  const off = mon.addControl(NONADMIN, (d) => signals.push(JSON.parse(d)));
  assert.equal(signals.at(-1).watching, false, "initial: nobody watching");
  const w = mon.startWatch(ADMIN, NONADMIN, () => {});
  assert.equal(signals.at(-1).watching, true, "told to record once an admin watches");
  w.stop();
  assert.equal(signals.at(-1).watching, false, "told to stop once the watcher leaves");
  off();
});

// ---- 6. HTTP relay path: events posted by a user reach only admins watching THAT user ----
await ok("POST /events relays to the caller's own watchers only", async () => {
  setFlag(true); mon.resetRelay();
  const got = [];
  const w = mon.startWatch(ADMIN, NONADMIN, (d) => got.push(JSON.parse(d)));
  const r1 = await call("post", "/user-monitoring/events", { uid: NONADMIN, bodyObj: { events: [{ type: 2, data: {} }, { type: 3, data: {} }] } });
  assert.equal(r1.status, 200); assert.equal(r1.json.watching, true);
  assert.equal(got.filter((m) => m.type === "rrweb").length, 2, "both events relayed to the watcher");
  // an admin (not watched) posting events reaches nobody
  const r2 = await call("post", "/user-monitoring/events", { uid: ADMIN, bodyObj: { events: [{ type: 3 }] } });
  assert.equal(r2.json.watching, false);
  w.stop();
});

// ---- 7. mask config: password / sensitive values never survive into events ----
await ok("mask config: password + sensitive fields are masked, ordinary fields are not", async () => {
  const opts = mask.buildRecordMaskOptions();
  assert.equal(opts.maskInputOptions.password, true, "rrweb told to mask password inputs");
  const fake = (over) => ({ type: "text", name: "", id: "", className: "", autocomplete: "", getAttribute(n){ return this[n === "class" ? "className" : n] ?? null; }, hasAttribute(n){ return Boolean(this.getAttribute(n)); }, ...over });
  assert.ok(mask.isSensitiveInput(fake({ type: "password" })), "password input is sensitive");
  assert.ok(mask.isSensitiveInput(fake({ className: "field mon-mask" })), ".mon-mask is sensitive");
  assert.ok(mask.isSensitiveInput(fake({ ["data-mon-mask"]: "1" })), "[data-mon-mask] is sensitive");
  assert.ok(mask.isSensitiveInput(fake({ name: "nationalCode" })), "national code name is sensitive");
  assert.ok(mask.isSensitiveInput(fake({ name: "otp" })), "otp name is sensitive");
  assert.ok(mask.isSensitiveInput(fake({ autocomplete: "one-time-code" })), "one-time-code autocomplete is sensitive");
  assert.ok(!mask.isSensitiveInput(fake({ type: "text", name: "subject" })), "ordinary field is not masked");
  // the actual value never appears in the masked output
  const secret = "hunter2-SECRET";
  assert.ok(!opts.maskInputFn(secret, fake({ type: "password" })).includes(secret), "password value never passes through");
  assert.ok(!opts.maskInputFn("09121234567", fake({ name: "mobile", className: "mon-mask" })).includes("09121234567"), "masked field value never passes through");
  assert.equal(opts.maskInputFn("ordinary subject", fake({ type: "text", name: "subject" })), "ordinary subject", "ordinary value untouched");
});

// ---- 8. access rule: plain admin yes; sales manager no, unless granted; grant to any role works ----
await ok("canMonitor: plain admin yes; sales manager/other only when granted", async () => {
  const plainAdmin = { role: "admin", salesManager: false, baseRole: "admin" };
  assert.equal(mon.canMonitor(plainAdmin), true);
  const sm = { role: "admin", salesManager: true, baseRole: "sales_manager" };
  assert.equal(mon.canMonitor(sm), false, "sales manager excluded by default");
  const sp = { role: "salesperson", salesManager: false, baseRole: "salesperson" };
  assert.equal(mon.canMonitor(sp), false, "salesperson excluded by default");
  // seeding must NOT have granted users.monitor to sales_manager
  assert.equal(queryRows("SELECT 1 h FROM role_permissions WHERE role_slug='sales_manager' AND permission='users.monitor'").length, 0, "seed did not grant SM");
  // an admin grants it to salesperson -> now allowed
  execute("INSERT OR IGNORE INTO role_permissions(role_slug,permission) VALUES('salesperson','users.monitor')");
  assert.equal(mon.canMonitor(sp), true, "granting users.monitor to a role enables it");
  executeChanges("DELETE FROM role_permissions WHERE role_slug='salesperson' AND permission='users.monitor'");
  if (smRow) {
    const smUser = auth.getAuthUserById(Number(smRow.id));
    assert.equal(mon.canMonitor(smUser), false, "a real sales_manager session cannot monitor by default");
  }
});

setFlag(false);
mon.resetPresence(); mon.resetRelay();
console.log("\nT1227 OK — " + passed + " checks passed");
process.exit(0);
