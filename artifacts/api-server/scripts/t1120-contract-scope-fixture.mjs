// t1120: contract generate / view / send scope («Customer is outside your assignment») for an expert who registered a TEAMMATE's case
// under the sales manager's grant (loan_files_write = team) — and the cases that must stay blocked.
// Temp copy of a masked DB (never the live DB), in-process, no network, no provider call, no contract is ever generated or sent.
// Usage: T1120_FIXTURE_DB=/workspace/social-hub-send/run/sh.db NODE_ENV=production node scripts/run-bundled-fixture.mjs scripts/t1120-contract-scope-fixture.mjs
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

globalThis.__DatabaseSync = DatabaseSync;
globalThis.fetch = async () => { throw new Error("no network in fixture"); };

const src = process.env.T1120_FIXTURE_DB || "/workspace/social-hub-send/run/sh.db";
if (!fs.existsSync(src)) { console.log("SKIP (missing T1120_FIXTURE_DB)"); process.exit(0); }
assert.notEqual(fs.realpathSync(src), "/var/lib/nafisvam/customers.db", "refusing live DB");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t1120-fx-"));
const dbPath = path.join(dir, "crm.db");
fs.copyFileSync(src, dbPath);
fs.chmodSync(dbPath, 0o600);
for (const k of Object.keys(process.env)) if (/IPPANEL|TELEGRAM|SMS|RELAY|BALE|OPENAI|DEEPSEEK|KAVENEGAR|VOIP|ISSABEL|EMZAME/i.test(k)) delete process.env[k];
Object.assign(process.env, {
  CRM_DATABASE_PATH: dbPath, NODE_ENV: "production", LOG_LEVEL: "warn", SMS_DISABLED: "1",
  SESSION_SECRET: `fixture-only-${crypto.randomBytes(8).toString("hex")}-not-a-real-secret-0123456789`,
});

let passed = 0, failed = 0;
const ok = async (name, fn) => {
  try { await fn(); passed++; console.log("ok -", name); }
  catch (e) { failed++; console.log("not ok -", name, "::", String(e?.message || e), "\n   ", String(e?.stack || "").split("\n").slice(1, 4).join(" | ")); }
};

try {
  const db = await import("../src/lib/crm-db.ts");
  const { queryRow, queryRows, execute } = db;
  const { getAuthUserById } = await import("../src/lib/auth.ts");
  const { contractCustomerAccess } = await import("../src/lib/contract-scope.ts");

  const flag = (k, v) => v == null
    ? execute("DELETE FROM call_queue_settings WHERE key=?", [k])
    : execute("INSERT INTO call_queue_settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [k, v]);
  execute("CREATE TABLE IF NOT EXISTS smc_settings(section TEXT PRIMARY KEY, payload_json TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 0, updated_by INTEGER, updated_at TEXT)");
  const setPolicy = (p) => {
    const row = queryRow("SELECT payload_json FROM smc_settings WHERE section='access'");
    const d = row ? JSON.parse(row.payload_json) : { policies: {} };
    d.policies.e20 = p;
    execute("INSERT INTO smc_settings(section,payload_json,version,updated_by,updated_at) VALUES('access',?,1,1,datetime('now')) ON CONFLICT(section) DO UPDATE SET payload_json=excluded.payload_json", [JSON.stringify(d)]);
  };
  const hash = (sql) => { try { return crypto.createHash("sha256").update(JSON.stringify(queryRows(sql))).digest("hex"); } catch { return "absent"; } };
  const guarded = ["team_sales_config", "notification_settings", "contracts", "contract_generations", "contract_templates", "loan_plans", "users", "sales_teams", "sales_team_members", "customers"];
  const before = Object.fromEntries(guarded.map((t) => [t, hash(`SELECT * FROM ${t} ORDER BY rowid`)]));

  const U = getAuthUserById(28);                   // expert sp=20, Team 2 (with sp=5)
  assert.ok(U && U.role === "salesperson" && U.customerScope === "assigned" && U.salespersonId === 20, "fixture user 28");
  const cust = (sp) => Number(queryRow("SELECT id FROM customers WHERE salesperson_id=? AND merged_into_customer_id IS NULL ORDER BY id DESC LIMIT 1", [sp])?.id);
  const withApp = (sp) => queryRow("SELECT a.id app, a.customer_id cid FROM loan_applications a JOIN customers c ON c.id=a.customer_id WHERE a.deleted_at IS NULL AND c.merged_into_customer_id IS NULL AND c.salesperson_id=? ORDER BY a.id DESC LIMIT 1", [sp]);
  const t2 = withApp(5), t1 = withApp(6);
  assert.ok(t2 && t1, "applications for sp 5 / 6 customers");
  const cidOwn = cust(20), cidTeam2 = Number(t2.cid), cidTeam1 = Number(t1.cid), appTeam2 = Number(t2.app), appTeam1 = Number(t1.app);
  assert.ok(cidOwn, "own customer");

  flag("flag.bale_view_as_v1", "0"); flag("flag.sales_manager_console_v1", "1"); flag("flag.multi_team_v1", "1");

  await ok("BEFORE any grant (write = own): own customer allowed; teammate and other-team customers blocked (today's behaviour)", async () => {
    setPolicy({ customers: "team", loan_files: "team", customers_write: "own", loan_files_write: "own" });
    assert.equal(contractCustomerAccess(U, cidOwn), true);
    assert.equal(contractCustomerAccess(U, cidTeam2), false);
    assert.equal(contractCustomerAccess(U, cidTeam1), false);
    assert.equal(contractCustomerAccess(U, cidTeam2, appTeam2), false, "someone else's case, not the creator");
  });

  await ok("loan_files_write = team (Hasani's grant): teammate's customer + its case allowed; other team's stay blocked", async () => {
    setPolicy({ customers: "team", loan_files: "team", customers_write: "team", loan_files_write: "team" });
    assert.equal(contractCustomerAccess(U, cidTeam2), true);
    assert.equal(contractCustomerAccess(U, cidTeam2, appTeam2), true);
    assert.equal(contractCustomerAccess(U, cidOwn), true);
    assert.equal(contractCustomerAccess(U, cidTeam1), false, "other team");
    assert.equal(contractCustomerAccess(U, cidTeam1, appTeam1), false, "other team case");
  });

  await ok("grant level too low (read) or view-only (write = none) does not open teammate contracts", async () => {
    setPolicy({ customers: "team", loan_files: "team", customers_write: "team", loan_files_write: "team", loan_files_level: "read", customers_level: "read" });
    assert.equal(contractCustomerAccess(U, cidTeam2), false);
    setPolicy({ customers: "team", loan_files: "team", customers_write: "none", loan_files_write: "none" });
    assert.equal(contractCustomerAccess(U, cidTeam2), false);
  });

  await ok("console flag OFF: grant ignored, teammate closed", async () => {
    setPolicy({ customers: "team", loan_files: "team", customers_write: "team", loan_files_write: "team" });
    flag("flag.sales_manager_console_v1", "0");
    assert.equal(contractCustomerAccess(U, cidTeam2), false);
    flag("flag.sales_manager_console_v1", "1");
  });

  await ok("Bale view-as (read-only grant) never opens a contract", async () => {
    setPolicy({ customers: "own", loan_files: "own", customers_write: "own", loan_files_write: "own" });
    const owner5 = Number(queryRow("SELECT id FROM users WHERE salesperson_id=5 AND active=1")?.id);
    flag("flag.bale_view_as_v1", "1"); flag("bale_view_as.user.28", String(owner5));
    assert.equal(contractCustomerAccess(U, cidTeam2), false);
    flag("flag.bale_view_as_v1", "0"); flag("bale_view_as.user.28", null);
  });

  await ok("the case's own expert: creator (requested_by_user_id) or assigned expert (snapshot) is allowed for THAT case only", async () => {
    setPolicy({ customers: "own", loan_files: "own", customers_write: "own", loan_files_write: "own" });
    const other = Number(queryRow("SELECT id FROM loan_applications WHERE deleted_at IS NULL AND id<>? AND customer_id=? ORDER BY id DESC LIMIT 1", [appTeam2, cidTeam1])?.id) || appTeam1;
    const orig = queryRow("SELECT requested_by_user_id r, salesperson_id_snapshot s FROM loan_applications WHERE id=?", [appTeam2]);
    execute("UPDATE loan_applications SET requested_by_user_id=? WHERE id=?", [28, appTeam2]);
    assert.equal(contractCustomerAccess(U, cidTeam2, appTeam2), true, "creator");
    assert.equal(contractCustomerAccess(U, cidTeam2), false, "no application given -> customer rule only");
    assert.equal(contractCustomerAccess(U, cidTeam1, other), false, "a different case stays closed");
    execute("UPDATE loan_applications SET requested_by_user_id=?, salesperson_id_snapshot=? WHERE id=?", [orig.r, 20, appTeam2]);
    assert.equal(contractCustomerAccess(U, cidTeam2, appTeam2), true, "assigned expert (snapshot)");
    execute("UPDATE loan_applications SET requested_by_user_id=?, salesperson_id_snapshot=? WHERE id=?", [orig.r, orig.s, appTeam2]);
    assert.equal(contractCustomerAccess(U, cidTeam2, appTeam2), false, "restored -> closed");
  });

  await ok("«همه» scope users (admin) are unchanged", async () => {
    const admin = getAuthUserById(1);
    assert.equal(admin.customerScope, "all");
    assert.equal(contractCustomerAccess(admin, cidTeam1), true);
  });

  await ok("contracts.ts wiring: every scope check goes through contractCustomerAccess with the case id; no sendContract call in this fixture", async () => {
    const code = fs.readFileSync(path.resolve(process.cwd(), "src/routes/contracts.ts"), "utf8");
    assert.match(code, /function canCustomer\([^)]*loanApplicationId[^)]*\): boolean \{\s*\/\/ t1120[^\n]*\n\s*return contractCustomerAccess\(auth, customerId, loanApplicationId\);/);
    assert.match(code, /canCustomer\(auth, Number\(application\.customer_id\), applicationId\)/);
    assert.match(code, /canCustomer\(auth, Number\(customerId\), application \? Number\(application\.id\) : null\)/);
    assert.match(code, /canCustomer\(auth, Number\(row\.customer_id\), row\.loan_application_id == null/);
  });

  await ok("guarded tables untouched (contracts, generations, templates, loan_plans, team config, users, customers)", async () => {
    for (const t of guarded) assert.equal(hash(`SELECT * FROM ${t} ORDER BY rowid`), before[t], `${t} changed`);
  });
} finally {
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log(`t1120-contract-scope: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
