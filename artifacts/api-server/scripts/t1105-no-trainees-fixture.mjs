/**
 * t1105 trainees unified (Mohammad 2026-12-09 «دیگه کارآموز نداریم همه کارآموز ها کارشناس فروشن»): the server trainee set is EMPTY with
 * flag.multi_team_v1 ON or OFF; every copy derives from multi-team.ts; GET /api/auth/session says isTrainee:false; the dock goes to every
 * salesperson while admin / sales manager / registrar keep the sidebar. The fixture flips flags on a throwaway copy only.
 * Usage: T1105_FIXTURE_DB=/path/any-copy.db node scripts/run-bundled-fixture.mjs scripts/t1105-no-trainees-fixture.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
import { DatabaseSync } from "node:sqlite"; globalThis.__DatabaseSync = DatabaseSync;
const LIVE = "/var/lib/nafisvam/customers.db";
const src = process.env.T1105_FIXTURE_DB && path.resolve(process.env.T1105_FIXTURE_DB);
if (!src || !fs.existsSync(src)) { console.log("SKIP (set T1105_FIXTURE_DB to a throwaway DB copy)"); process.exit(0); }
if (fs.realpathSync(src) === LIVE) { console.error("Refusing to use the live database."); process.exit(2); }
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t1105-nt-")); const dbPath = path.join(dir, "customers.db");
{ const s = new DatabaseSync(src, { readOnly: true }); s.exec(`VACUUM INTO '${dbPath}'`); s.close(); }
process.env.CRM_DATABASE_PATH = dbPath; process.env.NODE_ENV = "production"; process.env.LOG_LEVEL = "warn";
process.env.BALE_BOT_WORKER = "0"; process.env.SAB_FEEDER = "0";
for (const k of Object.keys(process.env)) if (/IPPANEL|TELEGRAM|SMS|RELAY|BALE_/i.test(k) && k !== "BALE_BOT_WORKER") delete process.env[k];
process.env.SESSION_SECRET ||= `fixture-only-${Math.random().toString(36).slice(2)}-not-a-real-secret-0123456789`;
let passed = 0; const ok = async (n, fn) => { await fn(); passed++; console.log("ok -", n); };

const { crmDb, execute, queryRow } = await import("../src/lib/crm-db.ts");
const mt = await import("../src/lib/multi-team.ts");
const lists = {
  assistants: (await import("../src/lib/assistants.ts")).TRAINEE_SALESPERSON_IDS,
  cqSp: (await import("../src/lib/call-queue.ts")).CQ_TRAINEE_SALESPERSON_IDS,
  cqUser: (await import("../src/lib/call-queue.ts")).CQ_TRAINEE_USER_IDS,
  nonp1: (await import("../src/lib/nonp1-transfer.ts")).NONP1_TRAINEE_SALESPERSON_IDS,
  baleBot: (await import("../src/lib/bale-bot.ts")).BB_TRAINEE_SALESPERSON_IDS,
  intro: (await import("../src/lib/expert-intro-sms-core.ts")).EXPERT_INTRO_TRAINEE_SALESPERSON_IDS,
  manager: (await import("../src/lib/assistant-manager.ts")).MANAGER_TRAINEE_SALESPERSON_IDS,
  gl: (await import("../src/lib/gl-reports.ts")).GL_FINANCE_TRAINEE_SALESPERSON_IDS,
  pageAccess: (await import("../src/lib/page-access.ts")).PA_TRAINEE_USER_IDS,
  salesAssist: (await import("../src/lib/sales-assist.ts")).SALES_ASSIST_EXCLUDED_SALESPERSONS,
  leadAnnotator: (await import("../src/lib/lead-annotator.ts")).LEAD_ANNOTATOR_BLOCKED_SALESPERSONS,
};
const { default: authRouter } = await import("../src/routes/auth.ts");
const { default: glassRouter } = await import("../src/routes/glass-ui.ts");
const { createSession } = await import("../src/lib/auth.ts");
const { GLASS_UI_FLAG, EXPERT_DOCK_FLAG } = await import("../src/lib/glass-ui.ts");
const { default: express } = await import("express");
const { default: cookieParser } = await import("cookie-parser");
const flag = (k, v) => v == null ? execute("DELETE FROM call_queue_settings WHERE key=?", [k])
  : execute("INSERT INTO call_queue_settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [k, v]);
const FORMER_SP = [5, 19, 20, 22], FORMER_USERS = [6, 27, 28, 31];
const allSp = crmDb.prepare("SELECT id FROM salespersons").all().map((r) => Number(r.id));
const allUsers = crmDb.prepare("SELECT id, salesperson_id sp FROM users").all();
const now = new Date().toISOString();
const mk = (role, sp = null) => Number(execute("INSERT INTO users(username,password_hash,full_name,role,salesperson_id,active,created_at) VALUES(?,?,?,?,?,1,?)", [`fx-nt-${role}-${sp}-${Math.random().toString(36).slice(2, 8)}`, "x", "fx", role, sp, now]));
const mkSp = () => Number(execute("INSERT INTO salespersons(name,active,created_at) VALUES(?,1,?)", [`fx-nt-sp-${Math.random().toString(36).slice(2, 6)}`, now]));
const loneSp = mkSp(); // a salesperson on NO team: was a trainee under flag.multi_team_v1 ON, must not be now

await ok("NO_TRAINEES is on and the base lists are empty; traineeNotInSql() adds no filter", () => {
  assert.equal(mt.NO_TRAINEES, true);
  assert.deepEqual([...mt.BASE_TRAINEE_SALESPERSON_IDS], []); assert.deepEqual([...mt.BASE_TRAINEE_USER_IDS], []);
  assert.equal(mt.traineeNotInSql(), "");
});
await ok("every server copy of the trainee list is empty", () => {
  for (const [k, v] of Object.entries(lists)) assert.deepEqual([...v], [], k);
});
const mtBefore = queryRow("SELECT value FROM call_queue_settings WHERE key='flag.multi_team_v1'")?.value ?? null;
for (const mtv of ["1", "0"]) {
  flag("flag.multi_team_v1", mtv);
  await ok(`multi_team_v1=${mtv}: nobody is a trainee (former 5/19/20/22, every salesperson, a salesperson on no team, every user)`, () => {
    for (const sp of [...FORMER_SP, ...allSp, loneSp]) {
      assert.equal(mt.isTraineeSalesperson(sp), false, `sp ${sp}`);
      assert.equal(mt.isTraineeSalespersonOn(crmDb, sp), false, `sp ${sp} (db)`);
    }
    for (const u of [...FORMER_USERS.map((id) => ({ id, sp: null })), ...allUsers]) {
      assert.equal(mt.isTraineeUser(Number(u.id), u.sp), false, `user ${u.id}`);
      assert.equal(mt.isTraineeUserOn(crmDb, Number(u.id), u.sp), false, `user ${u.id} (db)`);
    }
    assert.deepEqual(mt.traineeSalespersonIdsOn(crmDb), []); assert.deepEqual(mt.traineeUserIdsOn(crmDb), []); assert.deepEqual(mt.traineeSalespersonIds(), []);
  });
  await ok(`multi_team_v1=${mtv}: assistant-bell guard trigger blocks only user 29 and role 'trainee'`, () => {
    const sql = mt.assistantBellGuardTriggerSql(crmDb);
    assert.match(sql, /recipient_user_id IN \(29\)/); assert.match(sql, /salesperson_id IN \(NULL\)/); assert.doesNotMatch(sql, /sales_team_members/);
  });
}
flag("flag.multi_team_v1", mtBefore);

const app = express(); app.use(cookieParser()); app.use(express.json());
app.post("/login/:id", (req, res) => { createSession(Number(req.params.id), res); res.json({}); });
app.use("/api/auth", authRouter); app.use("/api", glassRouter);
const server = app.listen(0); const base = `http://127.0.0.1:${server.address().port}`;
const login = async (id) => (await fetch(`${base}/login/${id}`, { method: "POST" })).headers.get("set-cookie").split(";")[0];
const get = async (c, p) => (await fetch(`${base}/api${p}`, { headers: { cookie: c } })).json();
try {

  const others = [["admin", mk("admin")], ["sales_manager", mk("sales_manager")], ["registrar", mk("registrar")]];
  // the copy's own users bound to 5/19/20/22 (sample: 6, 27, 28, 31) — a bound admin (27) must keep the sidebar; a missing one is created
  const bound = FORMER_SP.map((sp) => { const r = queryRow("SELECT id, role FROM users WHERE salesperson_id=?", [sp]); return [sp, r ? Number(r.id) : mk("salesperson", sp), r?.role ?? "salesperson"]; })
    .concat([[loneSp, mk("salesperson", loneSp), "salesperson"]]);
  console.log("  bound users:", JSON.stringify(bound.map(([sp, id, role]) => ({ sp, id, role }))));
  const experts = bound.filter(([, , role]) => role === "salesperson");
  others.push(...bound.filter(([, , role]) => role !== "salesperson").map(([sp, id, role]) => [`${role} bound to sp ${sp}`, id]));
  flag(GLASS_UI_FLAG, "1"); flag(EXPERT_DOCK_FLAG, "1");
  await ok("GET /api/auth/session → isTrainee:false for every former trainee (and a salesperson on no team)", async () => {
    for (const [sp, id] of experts) { const s = await get(await login(id), "/auth/session"); assert.equal(s.user.salespersonId, sp); assert.equal(s.user.isTrainee, false, `sp ${sp}`); }
  });
  await ok("dock flag ON: every former trainee gets expertDock:true", async () => {
    for (const [sp, id] of experts) { const me = await get(await login(id), "/glass-ui/me"); assert.equal(me.expertDock, true, `sp ${sp}`); }
  });
  await ok("admin / sales manager / registrar: no dock (sidebar stays), isTrainee:false", async () => {
    for (const [role, id] of others) {
      const c = await login(id); const me = await get(c, "/glass-ui/me");
      assert.equal(me.enabled, true, role); assert.ok(!("expertDock" in me) && !("dock" in me), role);
      assert.equal((await get(c, "/auth/session")).user.isTrainee, false, role);
    }
  });
} finally { server.close(); fs.rmSync(dir, { recursive: true, force: true }); }
console.log(`t1105 no-trainees API fixture: ${passed} checks passed`);
