// t1172 «ارسال خودکار مشتری» fixture (flag.auto_assign_rules_v1). Throwaway copy of a masked DB; HTTP over a unix socket.
// ALL outbound fetch is stubbed (recorded, never sent); relay URL blanked in the copy: no SMS / Telegram / staff messages.
// Usage: AA_FIXTURE_DB=/workspace/t861/masked.db NODE_ENV=production node scripts/run-bundled-fixture.mjs scripts/t1172-auto-assign-fixture.mjs
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
globalThis.__DatabaseSync = DatabaseSync;

const outbound = [];
globalThis.fetch = async (input) => { outbound.push(String(input).replace(/\?.*$/, "").slice(0, 60)); return new Response("{}", { status: 503 }); };
let passed = 0; const ok = async (name, fn) => { await fn(); passed++; console.log("ok -", name); };
const src = process.env.AA_FIXTURE_DB;
if (!src) { console.log("SKIP (set AA_FIXTURE_DB)"); process.exit(0); }
const srcHash = crypto.createHash("sha256").update(fs.readFileSync(src)).digest("hex");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "aa-fx-"));
const dbPath = path.join(dir, "customers.db");
fs.copyFileSync(src, dbPath);
process.env.CRM_DATABASE_PATH = dbPath;
process.env.NODE_ENV = "production"; process.env.LOG_LEVEL = "warn";
for (const k of Object.keys(process.env)) if (/IPPANEL|TELEGRAM|SMS|RELAY/i.test(k)) delete process.env[k];
process.env.AI_INTEGRATIONS_OPENAI_BASE_URL ||= "http://127.0.0.1:9";
process.env.AI_INTEGRATIONS_OPENAI_API_KEY ||= "fixture-placeholder";
process.env.SESSION_SECRET ||= `fixture-only-${Math.random().toString(36).slice(2)}-not-a-real-secret-0123456789`;

let server;
try {
  const db = await import("../src/lib/crm-db.ts");
  const ts = await import("../src/lib/team-sales.ts");
  const np = await import("../src/lib/nonp1-transfer.ts");
  const aa = await import("../src/lib/auto-assign-rules.ts");
  const { queryRow, queryRows, execute } = db;
  const express = (await import("express")).default;
  const crmRouter = (await import("../src/routes/crm.ts")).default;
  const tsRouter = (await import("../src/routes/team-sales.ts")).default;
  const aaRouter = (await import("../src/routes/auto-assign.ts")).default;
  ts.ensureTeamSalesSchema();
  execute("UPDATE notification_settings SET value='' WHERE key='ippanelRelayUrl'");
  execute("INSERT OR REPLACE INTO call_queue_settings(key,value,updated_at) VALUES('flag.multi_team_v1','1',datetime('now'))");
  execute("DELETE FROM call_queue_settings WHERE key=?", [aa.AA_FLAG]);
  // user 29 active and linked to salesperson 22 on the copy: it must still never be offered as a target.
  execute("UPDATE users SET active=1, salesperson_id=22 WHERE id=29");
  const P = ["customers.view", "customers.create", "customers.update", "calls.view", "calls.create"];
  const actors = {
    admin: { id: 1, role: "admin", salespersonId: null, fullName: "admin", permissions: [], customerScope: "all", active: true },
    manager: { id: 5, role: "admin", salesManager: true, baseRole: "sales_manager", salespersonId: null, fullName: "m", permissions: [], customerScope: "all", active: true },
    u29: { id: 29, role: "admin", salespersonId: 22, fullName: "x", permissions: [], customerScope: "all", active: true },
    hasani: { id: 2, role: "salesperson", salespersonId: 3, fullName: "h", permissions: P, customerScope: "assigned", active: true },
    kazemi: { id: 8, role: "salesperson", salespersonId: 6, fullName: "k", permissions: P, customerScope: "assigned", active: true },
  };
  const app = express(); app.use(express.json());
  app.use((req, res, next) => { const a = req.headers["x-actor"]; if (a !== "none") res.locals.authUser = actors[a]; req.log = { warn() {}, info() {}, error() {} }; next(); });
  app.use("/api", aaRouter); app.use("/api", crmRouter); app.use("/api", tsRouter);
  const sock = path.join(dir, "api.sock");
  server = app.listen(sock); await once(server, "listening");
  const call = (method, url, actor, body) => new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const r = http.request({ socketPath: sock, path: "/api" + url, method, headers: { "x-actor": actor, ...(payload ? { "content-type": "application/json" } : {}) } }, (res) => {
      let s = ""; res.on("data", (c) => (s += c)); res.on("end", () => { let j = null; try { j = JSON.parse(s); } catch { /* */ } resolve({ status: res.statusCode, body: j, raw: s }); });
    });
    r.on("error", reject); if (payload) r.write(payload); r.end();
  });
  const pool = queryRows(`SELECT id FROM customers WHERE status='in_progress' AND merged_into_customer_id IS NULL AND id NOT IN (181,649)
    AND salesperson_id IN (3,4,6) ORDER BY id DESC LIMIT 400`).map((r) => Number(r.id)).filter((id) => np.openCaseReason(id) == null);
  assert.ok(pool.length >= 30, `need 30 clean customers, got ${pool.length}`);
  let pi = 0;
  const subject = (sp, priority) => { const id = pool[pi++]; execute("UPDATE customers SET salesperson_id=?, priority=? WHERE id=?", [sp, priority, id]); return id; };
  const owner = (id) => { const r = queryRow("SELECT salesperson_id s, priority p FROM customers WHERE id=?", [id]); return { sp: r.s == null ? null : Number(r.s), p: r.p == null ? null : Number(r.p) }; };
  const lastHist = (id) => queryRow("SELECT * FROM customer_priority_history WHERE customer_id=? ORDER BY id DESC LIMIT 1", [id]);
  const aaLogN = () => queryRow("SELECT 1 x FROM sqlite_master WHERE name='auto_assign_log'") ? Number(queryRow("SELECT count(*) n FROM auto_assign_log").n) : 0;
  const lastAaLog = () => queryRow("SELECT * FROM auto_assign_log ORDER BY id DESC LIMIT 1");
  const teamsMembersHash = () => crypto.createHash("sha256").update(JSON.stringify([queryRows("SELECT id,name,enabled FROM sales_teams ORDER BY id"), queryRows("SELECT * FROM sales_team_members ORDER BY team_id, salesperson_id")])).digest("hex");
  const nsHash = () => crypto.createHash("sha256").update(JSON.stringify(queryRows("SELECT key,value FROM notification_settings WHERE key IN ('team_sales_config','team_sales_closer_cursor') ORDER BY key"))).digest("hex");
  const teamsHash = () => crypto.createHash("sha256").update(JSON.stringify([queryRows("SELECT id,name,enabled,p1_cursor FROM sales_teams ORDER BY id"), queryRows("SELECT * FROM sales_team_members ORDER BY team_id,salesperson_id")])).digest("hex");
  const promote = (id, actor = "kazemi") => call("POST", `/customers/${id}/team-sales/promote`, actor, { reason: "مشتری آماده‌ی پیگیری است" });
  const flag = (v) => v == null ? execute("DELETE FROM call_queue_settings WHERE key=?", [aa.AA_FLAG]) : execute("INSERT OR REPLACE INTO call_queue_settings(key,value,updated_at) VALUES(?,?,datetime('now'))", [aa.AA_FLAG, v]);
  let phoneN = 0; const phone = () => `0912888${String(++phoneN).padStart(4, "0")}`;

  /* ---------- flag absent = today's behavior ---------- */
  let legacyNewOwner;
  await ok("flag absent: /sales-admin/auto-assign is 404 even for admin; legacy hand-off + non-P1 move unchanged; nothing logged", async () => {
    assert.equal((await call("GET", "/sales-admin/auto-assign", "admin")).status, 404);
    const a = subject(6, 2); const r = await promote(a);
    assert.equal(r.status, 200, r.raw); assert.ok([3, 4].includes(owner(a).sp), "P1 handed to a closer"); assert.equal(owner(a).p, 1);
    const b = subject(3, 1); const r2 = await call("PATCH", `/customers/${b}`, "admin", { priority: 2 });
    assert.equal(r2.status, 200, r2.raw); assert.equal(owner(b).sp, 6, "non-P1 → Kazemi (legacy)");
    const c = await call("POST", "/customers", "admin", { name: "مشتری نمونه اول", phone: phone(), status: "in_progress" });
    assert.equal(c.status, 201, c.raw); legacyNewOwner = owner(c.body.id).sp;
    assert.equal(aaLogN(), 0);
  });

  /* ---------- flag ON, switch absent (= OFF) ---------- */
  flag("1");
  const ns0 = nsHash(); const teams0 = teamsHash(); const teamsMembers0 = teamsMembersHash(); const ns0rows = queryRows("SELECT key,value FROM notification_settings WHERE key IN ('team_sales_config','team_sales_closer_cursor') ORDER BY key");
  await ok("access: admin 200 (switch OFF by default, no rules); sales manager / expert / user 29 → 403; no session → 401", async () => {
    const s = await call("GET", "/sales-admin/auto-assign", "admin");
    assert.equal(s.status, 200); assert.equal(s.body.global.enabled, false); assert.deepEqual(s.body.rules, []);
    for (const who of ["manager", "hasani", "u29"]) assert.equal((await call("GET", "/sales-admin/auto-assign", who)).status, 403, who);
    assert.equal((await call("PUT", "/sales-admin/auto-assign/global", "manager", { enabled: true })).status, 403);
    assert.equal((await call("GET", "/sales-admin/auto-assign", "none")).status, 401);
  });
  await ok("user 29 is never listed: its salesperson (22) is not an option and cannot be a target", async () => {
    const s = await call("GET", "/sales-admin/auto-assign", "admin");
    assert.ok(!s.body.options.experts.some((e) => e.salespersonId === 22));
    assert.ok(s.body.options.experts.some((e) => e.salespersonId === 4));
    const r = await call("POST", "/sales-admin/auto-assign/rules", "admin", { name: "x", events: ["priority_1"], target: { kind: "expert", salespersonId: 22 } });
    assert.equal(r.status, 422);
  });
  await ok("switch OFF: P1 upgrade by Kazemi → handed to a closer exactly as today (peek not «kept»), history 'promote', nothing in auto_assign_log", async () => {
    const a = subject(6, 2); const n0 = aaLogN();
    const peek = await call("GET", `/sales/next-closer?customerId=${a}`, "kazemi");
    assert.equal(peek.status, 200); assert.notEqual(peek.body.assignment, "kept"); assert.ok([3, 4].includes(peek.body.salespersonId));
    const r = await promote(a);
    assert.equal(r.status, 200, r.raw); assert.equal(owner(a).p, 1); assert.ok([3, 4].includes(owner(a).sp), "P1 handed to a closer");
    assert.notEqual(r.body.assignment, "kept");
    const h = lastHist(a); assert.equal(h.source, "promote");
    assert.equal(Number(queryRow("SELECT count(*) n FROM site_notification_events WHERE customer_id=? AND kind='p1_assigned'", [a]).n), 1);
    assert.equal(aaLogN(), n0);
  });
  await ok("switch OFF: priority 2 on Hasani's customer → back to Kazemi as today; nothing in auto_assign_log", async () => {
    const b = subject(3, 1); const n0 = aaLogN(); const r = await call("PATCH", `/customers/${b}`, "admin", { priority: 2 });
    assert.equal(r.status, 200, r.raw); assert.deepEqual(owner(b), { sp: 6, p: 2 });
    assert.equal(lastHist(b).source, "nonp1_auto_transfer");
    assert.equal(aaLogN(), n0);
  });
  await ok("switch OFF: a new customer gets the same first owner as today (intake untouched)", async () => {
    const c = await call("POST", "/customers", "admin", { name: "مشتری نمونه دوم", phone: phone(), status: "in_progress" });
    assert.equal(c.status, 201, c.raw); assert.equal(owner(c.body.id).sp, legacyNewOwner);
  });

  /* ---------- rules ---------- */
  await ok("validation: missing name / no event / unknown team → 422 with a Persian message", async () => {
    let r = await call("POST", "/sales-admin/auto-assign/rules", "admin", { name: " ", events: ["priority_1"], target: { kind: "keep" } }); assert.equal(r.status, 422); assert.match(r.body.message, /اسم/);
    r = await call("POST", "/sales-admin/auto-assign/rules", "admin", { name: "بدون زمان", events: [], target: { kind: "keep" } }); assert.equal(r.status, 422);
    r = await call("POST", "/sales-admin/auto-assign/rules", "admin", { name: "تیم ناشناس", events: ["priority_1"], target: { kind: "team", teamId: 99 } }); assert.equal(r.status, 422);
  });
  const mk = async (body) => { const r = await call("POST", "/sales-admin/auto-assign/rules", "admin", body); assert.equal(r.status, 201, r.raw); return r.body.rule; };
  const R1 = await mk({ name: "اولویت ۱ تیم یک به قاسمی", enabled: true, events: ["priority_1"], priorities: ["1"], fromTeamIds: [1], target: { kind: "expert", salespersonId: 4 } });
  await ok("rules exist but switch OFF → still today's hand-off (P1 → a closer), rules ignored", async () => {
    const a = subject(6, 3); await promote(a); assert.equal(owner(a).p, 1); assert.ok([3, 4].includes(owner(a).sp));
  });
  await ok("PARITY flag ON + switch OFF = flag OFF: promote gives the same closer, same history source, same bell/reminder counts", async () => {
    const snap = () => ({ ns: queryRows("SELECT key,value FROM notification_settings WHERE key IN ('team_sales_config','team_sales_closer_cursor') ORDER BY key"),
      cur: queryRows("SELECT id,p1_cursor FROM sales_teams ORDER BY id") });
    const restore = (x) => { for (const r of x.ns) execute("UPDATE notification_settings SET value=? WHERE key=?", [r.value, r.key]); for (const r of x.cur) execute("UPDATE sales_teams SET p1_cursor=? WHERE id=?", [r.p1_cursor, r.id]); };
    const histTables = ["customer_priority_history", "team_sales_transfer_snapshot", "call_logs"].filter((t) => queryRow("SELECT 1 x FROM sqlite_master WHERE type='table' AND name=?", [t]));
    const counts = (id) => ({ bells: Number(queryRow("SELECT count(*) n FROM site_notification_events WHERE customer_id=? AND kind='p1_assigned'", [id]).n),
      rem: Number(queryRow("SELECT count(*) n FROM reminders WHERE customer_id=?", [id]).n) });
    for (const [sp, pri] of [[6, 2], [6, 3], [3, 2]]) {
      const a = subject(sp, pri); const s0 = snap();
      const histSnap = histTables.map((t) => [t, Number(queryRow('SELECT MAX(id) m FROM ' + t + ' WHERE customer_id=?', [a])?.m ?? 0)]);
      flag(null); const r0 = await promote(a, "admin"); const o0 = owner(a); const h0 = lastHist(a); const c0 = counts(a);
      assert.equal(r0.status, 200, r0.raw);
      restore(s0); execute("UPDATE customers SET salesperson_id=?, priority=? WHERE id=?", [sp, pri, a]);
      // undo the first promote's traces so the second run sees the same customer history (crm-kz-return reads it)
      for (const [t, m] of histSnap) execute('DELETE FROM ' + t + ' WHERE customer_id=? AND id>?', [a, m]);
      execute("DELETE FROM site_notification_events WHERE customer_id=? AND kind='p1_assigned'", [a]); execute("DELETE FROM reminders WHERE customer_id=?", [a]);
      flag("1"); const n0 = aaLogN();
      const r1 = await promote(a, "admin"); const o1 = owner(a); const h1 = lastHist(a); const c1 = counts(a);
      assert.equal(r1.status, 200, r1.raw);
      assert.deepEqual(o1, o0, `promote sp${sp}/p${pri}: flag on+switch off ${JSON.stringify(o1)} vs flag off ${JSON.stringify(o0)}`);
      if (sp === 6) assert.notEqual(o1.sp, sp, "handed off, not kept");
      assert.equal(h1.source, h0.source); assert.equal(Number(h1.new_salesperson_id), Number(h0.new_salesperson_id));
      assert.equal(r1.body.assignment, r0.body.assignment); assert.deepEqual(c1, c0);
      assert.equal(aaLogN(), n0);
    }
  });
  await ok("PARITY flag ON + switch OFF = flag OFF: priority 2/3 on a closer's customer returns to the same owner (Kazemi / Kheradkar)", async () => {
    for (const [sp, pri] of [[3, 2], [4, 3], [3, null]]) {
      const run = async (f) => { flag(f); const b = subject(sp, 1); const r = await call("PATCH", `/customers/${b}`, "admin", { priority: pri }); assert.equal(r.status, 200, r.raw); return { o: owner(b), src: lastHist(b).source }; };
      const off = await run(null); const on = await run("1");
      assert.deepEqual(on, off, `non-P1 sp${sp}→${pri}`); assert.notEqual(on.o.sp, sp, "moved back as today");
    }
  });
  await ok("switch ON (audited) + matching rule: P1 → the rule's expert (Ghasemi), bell + reminder for her, history 'promote' with the rule, log assigned", async () => {
    const g = await call("PUT", "/sales-admin/auto-assign/global", "admin", { enabled: true }); assert.equal(g.status, 200); assert.equal(g.body.changed, true);
    const a = subject(6, 2);
    const peek = await call("GET", `/sales/next-closer?customerId=${a}`, "kazemi"); assert.equal(peek.body.assignment, "auto_rule"); assert.equal(peek.body.salespersonId, 4);
    const r = await promote(a); assert.equal(r.status, 200, r.raw);
    assert.deepEqual(owner(a), { sp: 4, p: 1 }); assert.equal(r.body.assignment, "auto_rule");
    const h = lastHist(a); assert.equal(h.source, "promote"); assert.equal(Number(h.new_salesperson_id), 4); assert.match(h.reason, /ارسال خودکار/);
    assert.equal(Number(queryRow("SELECT count(*) n FROM site_notification_events WHERE customer_id=? AND kind='p1_assigned' AND owner_id=4", [a]).n), 1);
    const l = lastAaLog(); assert.equal(l.outcome, "assigned"); assert.equal(Number(l.rule_id), R1.id); assert.equal(Number(l.to_salesperson_id), 4);
  });
  const R0 = await mk({ name: "خاموش به اصلانیان", enabled: false, events: ["priority_1"], target: { kind: "expert", salespersonId: 5 } });
  await ok("a disabled rule is ignored even when it is first", async () => {
    const st = (await call("GET", "/sales-admin/auto-assign", "admin")).body;
    const ids = st.rules.map((r) => r.id); const o = await call("PUT", "/sales-admin/auto-assign/order", "admin", { ids: [R0.id, ...ids.filter((x) => x !== R0.id)] }); assert.equal(o.status, 200);
    const a = subject(6, 2); await promote(a); assert.equal(owner(a).sp, 4);
  });
  const R2 = await mk({ name: "اولویت ۱ به حسنی", enabled: true, events: ["priority_1"], priorities: ["1"], target: { kind: "expert", salespersonId: 3 } });
  await ok("ordering: the first matching enabled rule wins; after reorder the other one wins", async () => {
    const a = subject(6, 2); await promote(a); assert.equal(owner(a).sp, 4, "R1 above R2");
    const o = await call("PUT", "/sales-admin/auto-assign/order", "admin", { ids: [R2.id, R1.id, R0.id] }); assert.equal(o.status, 200);
    const b = subject(6, 3); await promote(b); assert.equal(owner(b).sp, 3, "R2 now first");
    const bad = await call("PUT", "/sales-admin/auto-assign/order", "admin", { ids: [R2.id] }); assert.equal(bad.status, 409);
  });
  await ok("enable/disable one rule: R2 off → R1 decides again", async () => {
    const r = await call("PUT", `/sales-admin/auto-assign/rules/${R2.id}/enabled`, "admin", { enabled: false }); assert.equal(r.status, 200);
    const a = subject(6, 2); await promote(a); assert.equal(owner(a).sp, 4);
  });
  await ok("switch ON but no rule matches (filter: only team 2) → today's hand-off to a closer (stay only via a «بماند» rule)", async () => {
    await call("PUT", `/sales-admin/auto-assign/rules/${R1.id}`, "admin", { ...R1, fromTeamIds: [2] });
    const a = subject(6, 2); const n0 = aaLogN(); await promote(a); assert.equal(owner(a).p, 1); assert.ok([3, 4].includes(owner(a).sp)); assert.equal(aaLogN(), n0);
    await call("PUT", `/sales-admin/auto-assign/rules/${R1.id}`, "admin", { ...R1, fromTeamIds: [1] });
  });
  await ok("priority_down rule → team 2's owner of that priority (Kheradkar 20); history nonp1_auto_transfer with the rule", async () => {
    await mk({ name: "اولویت ۳ به تیم دو", enabled: true, events: ["priority_down"], priorities: ["3"], target: { kind: "team", teamId: 2, mode: "priority_owner" } });
    const b = subject(3, 1); const r = await call("PATCH", `/customers/${b}`, "admin", { priority: 3 });
    assert.equal(r.status, 200, r.raw); assert.deepEqual(owner(b), { sp: 20, p: 3 });
    const h = lastHist(b); assert.equal(h.source, "nonp1_auto_transfer"); assert.match(h.reason, /قانون ارسال خودکار/);
    const c = subject(3, 1); await call("PATCH", `/customers/${c}`, "admin", { priority: 2 }); assert.equal(owner(c).sp, 6, "P2 has no rule → back to Kazemi as today");
  });
  await ok("new_customer rule (staff form → team 2 in turn): owners alternate Kheradkar / Aslanian, history auto_assign_rule", async () => {
    await mk({ name: "ثبت کارمندان به تیم دو", enabled: true, events: ["new_customer"], regSources: ["staff_form"], target: { kind: "team", teamId: 2, mode: "round_robin" } });
    const got = [];
    for (let i = 0; i < 2; i++) {
      const c = await call("POST", "/customers", "hasani", { name: `مشتری نمونه نوبتی ${i}`, phone: phone(), status: "in_progress" });
      assert.equal(c.status, 201, c.raw); got.push(owner(c.body.id).sp);
      assert.equal(lastHist(c.body.id).source, "auto_assign_rule");
    }
    assert.deepEqual(got.sort((x, y) => x - y), [5, 20]);
  });
  await ok("dry run (/test) writes nothing and answers with the rule", async () => {
    const n = aaLogN();
    const t = await call("POST", "/sales-admin/auto-assign/test", "admin", { event: "priority_1", priority: 1, ownerSalespersonId: 6 });
    assert.equal(t.status, 200); assert.equal(t.body.decision.kind, "assign"); assert.equal(t.body.decision.toSalespersonId, 4);
    assert.equal(aaLogN(), n);
  });
  await ok("delete is soft and audited; every admin change has one auto_assign_admin_log row", async () => {
    const d = await call("DELETE", `/sales-admin/auto-assign/rules/${R0.id}`, "admin"); assert.equal(d.status, 200);
    assert.equal((await call("GET", "/sales-admin/auto-assign", "admin")).body.rules.some((r) => r.id === R0.id), false);
    assert.ok(queryRow("SELECT deleted_at FROM auto_assign_rules WHERE id=?", [R0.id]).deleted_at);
    const acts = queryRows("SELECT action FROM auto_assign_admin_log ORDER BY id").map((r) => r.action);
    assert.deepEqual(acts, ["create", "global", "create", "reorder", "create", "reorder", "disable", "update", "update", "create", "create", "delete"]);
  });
  let keepRule;
  await ok("switch ON + enabled «پیش کارشناس فعلی بماند» rule → P1 stays with the current owner, log kept_rule_keep", async () => {
    keepRule = await mk({ name: "اولویت ۱ تیم یک بماند", enabled: true, events: ["priority_1"], fromTeamIds: [1], target: { kind: "keep" } });
    const st = (await call("GET", "/sales-admin/auto-assign", "admin")).body;
    await call("PUT", "/sales-admin/auto-assign/order", "admin", { ids: [keepRule.id, ...st.rules.map((r) => r.id).filter((x) => x !== keepRule.id)] });
    const a = subject(6, 2); const r = await promote(a); assert.equal(r.status, 200, r.raw);
    assert.deepEqual(owner(a), { sp: 6, p: 1 }); assert.equal(r.body.assignment, "kept");
    assert.equal(lastAaLog().outcome, "kept_rule_keep");
    const peek = await call("GET", `/sales/next-closer?customerId=${subject(6, 2)}`, "kazemi"); assert.equal(peek.body.assignment, "kept");
  });
  await ok("switch OFF again → today's hand-off again (rules ignored); flag OFF again → legacy hand-off and routes 404", async () => {
    await call("PUT", "/sales-admin/auto-assign/global", "admin", { enabled: false });
    const a = subject(6, 2); await promote(a); assert.equal(owner(a).p, 1); assert.ok([3, 4].includes(owner(a).sp), "switch OFF → closer hand-off as today");
    // never written while the flag was ON: team_sales_config / closer cursor (notification_settings), sales_teams / members
    // r2: with the switch OFF the legacy hand-off runs, so the closer / P1 rotation cursors advance exactly as today; the config and members never change.
    assert.deepEqual(queryRows("SELECT key,value FROM notification_settings WHERE key='team_sales_config'"), ns0rows.filter((r) => r.key === 'team_sales_config'));
    assert.equal(teamsMembersHash(), teamsMembers0);
    flag("0");
    assert.equal((await call("GET", "/sales-admin/auto-assign", "admin")).status, 404);
    const b = subject(6, 2); await promote(b); assert.ok([3, 4].includes(owner(b).sp));
  });
  await ok("no outbound request (no SMS / Telegram)", () => assert.deepEqual(outbound, []));
  await ok("source DB copy never modified", () => assert.equal(crypto.createHash("sha256").update(fs.readFileSync(src)).digest("hex"), srcHash));
  console.log(`\n${passed} passed`);
} finally {
  if (server) server.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
