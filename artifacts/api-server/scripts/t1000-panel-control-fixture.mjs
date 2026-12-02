/**
 * t1000 «کنترل پنل CRM»: the manager owns when «کارهای امروز» closes (default: never by the clock).
 * Throwaway COPY of a masked DB only; never live.
 *
 *   T1000_FIXTURE_DB=/path/masked.db node scripts/run-bundled-fixture.mjs scripts/t1000-panel-control-fixture.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const LIVE = "/var/lib/nafisvam/customers.db";
const src = process.env.T1000_FIXTURE_DB || ["/workspace/t861/masked.db", "/workspace/q-480000/mdb/m.db"].find((p) => fs.existsSync(p));
if (!src) { console.log("SKIP (set T1000_FIXTURE_DB to a masked copy)"); process.exit(0); }
if (path.resolve(src) === LIVE || (fs.existsSync(LIVE) && fs.realpathSync(src) === fs.realpathSync(LIVE))) throw new Error("REFUSE_LIVE_DB");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t1000-"));
const dbPath = path.join(dir, "crm.db");
fs.copyFileSync(src, dbPath); fs.chmodSync(dbPath, 0o600);
Object.assign(process.env, { CRM_DATABASE_PATH: dbPath, NODE_ENV: "production", LOG_LEVEL: "warn", SESSION_SECRET: "t1000-fixture-secret-not-real-0123456789" });

const { queryRow, queryRows, execute } = await import("../src/lib/crm-db.ts");
const pc = await import("../src/lib/panel-control.ts");
const dp = await import("../src/lib/daily-plan.ts");
const { default: express } = await import("express");
const smcRouter = (await import("../src/routes/sales-manager-console.ts")).default;

let failures = 0;
const ok = async (name, fn) => { try { await fn(); console.log("  ok ", name); } catch (e) { failures++; console.error("  FAIL", name, e?.message ?? e); } };
const T = (ymd, hm) => new Date(`${ymd}T${hm}:00+03:30`);
const setFlag = (k, v) => execute("INSERT INTO call_queue_settings(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [k, v, new Date().toISOString()]);
setFlag("flag.daily_plan", "1"); setFlag("flag.dp_team_no_assistant", "1");
setFlag("flag.sales_manager_console_v1", "1"); setFlag("flag.sales_admin_merge_v12", "1");
dp.ensureDailyPlanSchema();

const ADMIN = { id: 1, role: "admin", active: true }, MANAGER = { id: 5, role: "sales_manager", active: true }, EXPERT_ROW = { id: 8, role: "salesperson", active: true, salespersonId: 6 };
const expert = dp.dpExperts().find((e) => e.id === 8); assert.ok(expert, "expert 8 has a daily list");
// five consecutive work days after the fixture's last stored plan
const lastDay = queryRow("SELECT MAX(day) d FROM dp_plans")?.d ?? "2026-11-28";
const days = []; { let d = lastDay < "2026-12-06" ? "2026-12-05" : lastDay; while (days.length < 6) { d = dp.dpNextWork(d); days.push(d); } }
const [D1, D2, D3, D4, D5, D6] = days;
const planOf = (day) => queryRow("SELECT * FROM dp_plans WHERE salesperson_id=6 AND day=?", [day]);
const auditRows = () => queryRows("SELECT * FROM smc_audit WHERE section='panel_control' ORDER BY id");
console.log(`\n== t1000 panel control (days ${days.join(" ")}) ==\n`);

await ok("defaults: auto-close OFF, panel open, nothing stored yet", () => {
  const d = pc.pcLoad();
  assert.deepEqual([d.autoClose, d.closeTime, d.manualClosed], [false, "18:00", false]);
  assert.equal(pc.pcAutoCloseMin(T(D1, "19:00")), null);
  assert.equal(pc.pcState(T(D1, "19:00")), "open");
  assert.equal(queryRow("SELECT 1 x FROM sqlite_master WHERE name='smc_settings'"), undefined, "reading never creates the smc tables");
});

await ok("default state: after 18:00 Tehran the expert's list stays OPEN (tick at 18:00, 19:00, 23:30)", () => {
  dp.dpTick(T(D1, "08:30")); assert.ok(planOf(D1)?.started_at, "plan started at 08:30");
  for (const hm of ["17:59", "18:00", "18:01", "19:00", "23:30"]) dp.dpTick(T(D1, hm));
  assert.equal(planOf(D1).closed_at, null, "not closed by the clock");
  const v = dp.dpExpertView(EXPERT_ROW, T(D1, "19:00"));
  assert.notEqual(v.state, "closed"); assert.equal(v.closesAt, null); assert.equal(v.panelClosedByManager, false);
  assert.ok(dp.dpActiveFor(EXPERT_ROW, T(D1, "19:00")), "still the active plan after 18:00");
  assert.equal(dp.dpConfig(T(D1, "19:00")).limits.close, null);
});

await ok("day rollover still closes yesterday's plan (carry works with auto-close OFF)", () => {
  dp.dpTick(T(D2, "08:30"));
  assert.ok(planOf(D1).closed_at, "yesterday's plan closed at the next day's first tick"); assert.ok(planOf(D2)?.started_at);
});

await ok("manual close by sales_manager at 14:00: experts closed, nothing stored/carried, manager unaffected", () => {
  const r = pc.pcManualClose(MANAGER, T(D2, "14:00")); assert.equal(r.ok, true); assert.equal(r.changed, true);
  assert.equal(r.view.state, "closed_manual"); assert.equal(r.view.stateFa, "پنل بسته است");
  const v = dp.dpExpertView(EXPERT_ROW, T(D2, "14:01"));
  assert.equal(v.state, "closed"); assert.equal(v.panelClosedByManager, true);
  assert.equal(dp.dpActiveFor(EXPERT_ROW, T(D2, "14:01")), null);
  assert.equal(planOf(D2).closed_at, null, "virtual close: dp_plans untouched");
  dp.dpTick(T(D2, "14:02")); assert.equal(planOf(D2).closed_at, null, "tick does not carry a manually closed day");
  for (const u of [ADMIN, MANAGER]) assert.deepEqual(dp.dpExpertView(u, T(D2, "14:01")), { enabled: true, eligible: false }, "admin / sales_manager are never experts");
  assert.equal(pc.pcManualClose(MANAGER, T(D2, "14:05")).changed, false, "idempotent");
});

await ok("manual close expires with the Tehran day", () => {
  assert.equal(pc.pcManualClosed(T(D2, "23:59")), true);
  assert.equal(pc.pcManualClosed(T(D3, "08:00")), false);
});

await ok("manual reopen (admin) at 19:30: experts regain access immediately, even after 18:00", () => {
  const r = pc.pcManualOpen(ADMIN, T(D2, "19:30")); assert.equal(r.ok, true); assert.equal(r.changed, true); assert.equal(r.view.state, "open");
  const v = dp.dpExpertView(EXPERT_ROW, T(D2, "19:31"));
  assert.notEqual(v.state, "closed"); assert.equal(v.panelClosedByManager, false);
  assert.ok(dp.dpActiveFor(EXPERT_ROW, T(D2, "19:31")));
  assert.equal(planOf(D2).closed_at, null);
  assert.equal(pc.pcManualOpen(ADMIN, T(D2, "19:32")).changed, false, "idempotent when auto-close is off");
});

await ok("auto-close ON 18:00: open at 17:59, closed from 18:00; manual open overrides tonight only", () => {
  const r = pc.pcSetAuto(ADMIN, { autoClose: true, closeTime: "18:00" }, T(D3, "09:00")); assert.equal(r.ok, true); assert.equal(r.view.autoClose, true);
  dp.dpTick(T(D3, "08:30")); dp.dpTick(T(D3, "17:59")); assert.equal(planOf(D3).closed_at, null);
  assert.equal(dp.dpExpertView(EXPERT_ROW, T(D3, "17:59")).closesAt, "18:00");
  dp.dpTick(T(D3, "18:00")); assert.ok(planOf(D3).closed_at, "closed at 18:00");
  assert.equal(dp.dpExpertView(EXPERT_ROW, T(D3, "18:05")).state, "closed");
  assert.equal(pc.pcState(T(D3, "18:05")), "closed_auto");
  // next day: manager opens at 17:50 → the clock skips that day only
  dp.dpTick(T(D4, "08:30")); assert.ok(planOf(D4)?.started_at);
  const o = pc.pcManualOpen(MANAGER, T(D4, "17:50")); assert.equal(o.changed, true); assert.equal(o.view.autoSkippedToday, true);
  dp.dpTick(T(D4, "18:30")); dp.dpTick(T(D4, "21:00")); assert.equal(planOf(D4).closed_at, null, "kept open past the configured hour");
  assert.notEqual(dp.dpExpertView(EXPERT_ROW, T(D4, "21:00")).state, "closed");
  // the day after the clock is back
  dp.dpTick(T(D5, "08:30")); dp.dpTick(T(D5, "18:00")); assert.ok(planOf(D5).closed_at, "auto-close applies again on the next day");
});

await ok("manual open AFTER an auto close reports the already-carried lists (cannot be reopened)", () => {
  const o = pc.pcManualOpen(MANAGER, T(D5, "18:20"));
  assert.equal(o.ok, true); assert.ok(o.closedPlansToday >= 1); assert.match(o.message, /دوباره باز نمی‌شود/);
});

await ok("custom hour 20:30: open at 19:00, closes at 20:30; invalid hours refused", () => {
  assert.equal(pc.pcSetAuto(ADMIN, { closeTime: "25:00" }, T(D6, "09:00")).ok, false);
  assert.equal(pc.pcSetAuto(ADMIN, { closeTime: "08:00" }, T(D6, "09:00")).status, 422);
  assert.equal(pc.pcSetAuto(ADMIN, { autoClose: "yes" }, T(D6, "09:00")).status, 400);
  assert.equal(pc.pcSetAuto(ADMIN, { closeTime: "۲۰:۳۰" }, T(D6, "09:00")).view.closeTime, "20:30");
  dp.dpTick(T(D6, "08:30")); dp.dpTick(T(D6, "19:00")); assert.equal(planOf(D6).closed_at, null);
  assert.equal(dp.dpExpertView(EXPERT_ROW, T(D6, "19:00")).lastMoveAt, "20:15");
  dp.dpTick(T(D6, "20:30")); assert.ok(planOf(D6).closed_at);
});

await ok("turning auto-close OFF again: the clock never closes (default restored)", () => {
  const r = pc.pcSetAuto(ADMIN, { autoClose: false }, T(D6, "21:00")); assert.equal(r.view.autoClose, false);
  assert.equal(pc.pcAutoCloseMin(T(D6, "23:00")), null);
});

await ok("every change is audited in smc_audit (section panel_control) with before/after and the actor", () => {
  const rows = auditRows(); assert.ok(rows.length === 7, `audit rows ${rows.length}`);
  assert.ok(rows.every((r) => r.section === "panel_control" && r.summary_fa && JSON.parse(r.before_json) && JSON.parse(r.after_json)));
  assert.deepEqual([...new Set(rows.map((r) => r.user_id))].sort(), [1, 5]);
  const first = rows[0]; assert.match(first.summary_fa, /پنل CRM دستی بسته شد/);
  assert.equal(JSON.parse(first.before_json).manualClosed, false); assert.equal(JSON.parse(first.after_json).manualClosed, true);
  assert.ok(rows.some((r) => /بستن خودکار پنل روشن شد/.test(r.summary_fa)) && rows.some((r) => /بستن خودکار پنل خاموش شد/.test(r.summary_fa)));
  assert.equal(queryRow("SELECT version FROM smc_settings WHERE section='panel_control'").version, rows.length, "one settings version per audited change");
  const v = pc.pcView(T(D6, "21:01")); assert.ok(v.last.atFa && v.last.who && v.last.summary);
});

await ok("no other smc section is created or written by this module", () => {
  assert.equal(queryRow("SELECT COUNT(*) n FROM smc_settings WHERE section NOT IN ('panel_control')")?.n ?? 0, 0, "no other smc section was created by this run");
});

/* ---------------- HTTP: who may call it ---------------- */
const app = express(); app.use(express.json());
app.use((req, res, next) => { const k = String(req.headers["x-user"] ?? ""); res.locals.authUser = k === "admin" ? { ...ADMIN, username: "admin" } : k === "manager" ? { ...MANAGER, username: "mhmab" } : k === "expert" ? { ...EXPERT_ROW, username: "m.kazemi" } : k === "expert2" ? { id: 2, role: "salesperson", active: true, salespersonId: 3 } : undefined; next(); });
app.use(smcRouter);
const server = http.createServer(app); await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}/sales-admin/panel-control`;
const call = async (method, p, user, body) => { const r = await fetch(base + p, { method, headers: { "content-type": "application/json", ...(user ? { "x-user": user } : {}) }, body: body ? JSON.stringify(body) : undefined }); return { status: r.status, json: await r.json().catch(() => null) }; };

await ok("a regular salesperson cannot read or toggle anything (403), anonymous is 401", async () => {
  for (const u of ["expert", "expert2"]) {
    for (const [m, p, b] of [["GET", ""], ["PUT", "/auto", { autoClose: true }], ["POST", "/close"], ["POST", "/open"]]) {
      const r = await call(m, p, u, b); assert.equal(r.status, 403, `${u} ${m} ${p}`); assert.equal(r.json.error, "smc_forbidden");
    }
  }
  assert.equal((await call("GET", "", null)).status, 401);
  assert.equal(pc.pcLoad().autoClose, false, "the refused calls changed nothing");
});

await ok("admin and sales_manager can use all four endpoints over HTTP", async () => {
  for (const u of ["admin", "manager"]) {
    const g = await call("GET", "", u); assert.equal(g.status, 200); assert.equal(g.json.ok, true); assert.ok(["open", "closed_manual", "closed_auto"].includes(g.json.state));
    assert.equal((await call("PUT", "/auto", u, { autoClose: true, closeTime: "18:00" })).status, 200);
    const c = await call("POST", "/close", u); assert.equal(c.status, 200); assert.equal(c.json.view.manualClosed, true);
    const o = await call("POST", "/open", u); assert.equal(o.status, 200); assert.equal(o.json.view.manualClosed, false);
    assert.equal((await call("PUT", "/auto", u, { autoClose: false })).status, 200);
  }
  assert.equal((await call("PUT", "/auto", "admin", { closeTime: "7" })).status, 422);
  assert.equal((await call("PUT", "/auto", "admin", {})).status, 400);
});

await ok("an audit row of this section cannot be «reverted» through the generic revert", async () => {
  const id = auditRows().at(-1).id;
  const r = await fetch(`http://127.0.0.1:${server.address().port}/sales-admin/audit/${id}/revert`, { method: "POST", headers: { "x-user": "admin", "content-type": "application/json" }, body: "{}" });
  assert.equal(r.status, 400); assert.equal((await r.json()).error, "not_revertable");
});

await ok("full app, real session: a regular salesperson (flag.expert_lockdown OFF) gets 403 on every panel-control endpoint", async () => {
  setFlag("flag.expert_lockdown", "0");
  Object.assign(process.env, { AI_INTEGRATIONS_OPENAI_BASE_URL: "http://127.0.0.1:9", AI_INTEGRATIONS_OPENAI_API_KEY: "sk-local-unused", SMS_DISABLED: "1", BALE_BOT_WORKER: "0", BALE_WORKER: "0" });
  const { createHmac, randomBytes } = await import("node:crypto");
  const full = (await import("../src/app.ts")).default;
  const srv2 = http.createServer(full); await new Promise((r) => srv2.listen(0, "127.0.0.1", r));
  const mint = (uid) => { const tok = randomBytes(24).toString("hex"); const th = createHmac("sha256", process.env.SESSION_SECRET).update(tok).digest("hex");
    execute("INSERT INTO auth_sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)", [th, uid, new Date(Date.now() + 3600e3).toISOString(), new Date().toISOString()]); return tok; };
  const sp = queryRow("SELECT id FROM users WHERE role='salesperson' AND active=1 AND id<>29 ORDER BY id LIMIT 1").id;
  const tokSp = mint(sp), tokMgr = mint(5);
  const b2 = `http://127.0.0.1:${srv2.address().port}/api/sales-admin/panel-control`;
  const before = pc.pcLoad();
  try {
    for (const [m, p, body] of [["GET", ""], ["PUT", "/auto", { autoClose: true }], ["POST", "/close"], ["POST", "/open"]]) {
      const r = await fetch(b2 + p, { method: m, headers: { cookie: `crm_session=${tokSp}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
      assert.equal(r.status, 403, `salesperson ${sp} ${m} ${p}`);
      const j = await r.json().catch(() => ({})); assert.notEqual(j.error, "expert_lockdown", "must be refused by the panel-control gate, not lockdown");
    }
    const g = await fetch(b2, { headers: { cookie: `crm_session=${tokMgr}` } }); assert.equal(g.status, 200, "sales_manager reads it through the full app");
    assert.deepEqual(pc.pcLoad(), before, "the refused calls changed nothing");
  } finally { srv2.close(); }
});

server.close();
console.log(failures ? `\n${failures} FAILED` : "\nall passed");
process.exit(failures ? 1 : 0);
