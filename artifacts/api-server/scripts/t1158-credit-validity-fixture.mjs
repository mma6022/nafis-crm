// t1158 fixture: credit-check validity follows the admin setting (smc_settings 'valid'.credit), not a hardcoded 24 h.
// Throwaway COPY of the masked DB only. No network (fetch throws), no provider / sapi / Shahkar / SMS calls. Live rows are never touched.
// Usage: SMC_FIXTURE_DB=/workspace/t861/masked.db node scripts/run-bundled-fixture.mjs scripts/t1158-credit-validity-fixture.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

const src = process.env.SMC_FIXTURE_DB;
if (!src) { console.log("SKIP (set SMC_FIXTURE_DB)"); process.exit(0); }
assert.notEqual(fs.realpathSync(src), "/var/lib/nafisvam/customers.db", "refusing live DB");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t1158-fx-"));
const dbPath = path.join(dir, "crm.db");
fs.copyFileSync(src, dbPath); fs.chmodSync(dbPath, 0o600);
for (const k of Object.keys(process.env)) if (/^(SAPI_|IR_RELAY|ICS24_|NAFIS_IDTEST)/.test(k)) delete process.env[k];
Object.assign(process.env, { CRM_DATABASE_PATH: dbPath, NODE_ENV: "production", LOG_LEVEL: "silent", DP_TEST_NO_BELLS: "1", BALE_BOT_WORKER: "0", SAB_FEEDER: "0",
  SMS_DISABLED: "1", SESSION_SECRET: "fixture-only-t1158-not-a-real-secret-0123456789" });
process.env.AI_INTEGRATIONS_OPENAI_BASE_URL = "http://127.0.0.1:9"; process.env.AI_INTEGRATIONS_OPENAI_API_KEY = "fixture-placeholder";
const netCalls = [];
globalThis.fetch = async (u) => { netCalls.push(String(u).slice(0, 40)); throw new Error("no network in fixture"); };
let passed = 0; const ok = async (n, f) => { await f(); passed++; console.log("ok -", n); };

const { crmDb, execute } = await import("../src/lib/crm-db");
const V = await import("../src/lib/credit-validity");
const { freshSuccessfulCredit, filingFeePrerequisiteError } = await import("../src/routes/loan-applications");
const { cpView, cpValidHours, ensureCpSchema } = await import("../src/lib/credit-panel");
const { creditValidUntil } = await import("../src/lib/sales-manager-console");

crmDb.exec("CREATE TABLE IF NOT EXISTS smc_settings(section TEXT PRIMARY KEY, payload_json TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 0, updated_by INTEGER, updated_at TEXT NOT NULL)");
const NOW = Date.now(), H = 3_600_000, ago = (h) => new Date(NOW - h * H).toISOString();
const setValid = (credit) => { crmDb.prepare("DELETE FROM smc_settings WHERE section='valid'").run();
  if (credit !== undefined) crmDb.prepare("INSERT INTO smc_settings(section,payload_json,version,updated_by,updated_at) VALUES('valid',?,1,5,?)").run(
    JSON.stringify({ identity: { mode: "forever", hours: 0 }, credit, appliedAt: { identity: null, credit: "2026-11-17T11:20:42.403Z" } }), ago(2000)); };
// A clean customer: no identity change, one finished report (score 750) completed 30 h ago; checks are inserted by hand (no provider).
const CID = 9;
execute("UPDATE customers SET identity_changed_at=NULL WHERE id=?", [CID]);
execute("DELETE FROM customer_credit_checks WHERE customer_id=?", [CID]);
const addCheck = (h) => { execute("DELETE FROM customer_credit_checks WHERE customer_id=?", [CID]);
  execute("INSERT INTO customer_credit_checks(customer_id,provider,national_code,status,score,score_label,created_at,updated_at,completed_at) VALUES(?,?,?,?,?,?,?,?,?)",
    [CID, "fixture", "000***000", "report_generated", 750, "A1", ago(h + 0.1), ago(h), ago(h)]); };

await ok("setting 48 h: 30 h old report is valid, 50 h old is expired", () => {
  setValid({ mode: "hours", hours: 48 });
  assert.equal(V.creditValidHours(), 48);
  addCheck(30); assert.ok(freshSuccessfulCredit(CID), "30 h with 48 h setting must be fresh");
  addCheck(50); assert.equal(freshSuccessfulCredit(CID) ?? null, null, "50 h with 48 h setting must be expired");
  addCheck(47.9); assert.ok(freshSuccessfulCredit(CID));
  addCheck(48.1); assert.equal(freshSuccessfulCredit(CID) ?? null, null);
});
await ok("setting 24 h: 30 h old report is expired, 23 h is valid", () => {
  setValid({ mode: "hours", hours: 24 });
  addCheck(30); assert.equal(freshSuccessfulCredit(CID) ?? null, null);
  addCheck(23); assert.ok(freshSuccessfulCredit(CID));
});
await ok("changing the setting needs no row migration (same row flips valid ↔ expired)", () => {
  addCheck(30);
  setValid({ mode: "hours", hours: 24 }); assert.equal(freshSuccessfulCredit(CID) ?? null, null);
  setValid({ mode: "hours", hours: 48 }); assert.ok(freshSuccessfulCredit(CID));
  setValid({ mode: "hours", hours: 72 }); addCheck(70); assert.ok(freshSuccessfulCredit(CID));
});
await ok("«forever» never expires; missing / broken setting → 24 h default (and nothing is seeded)", () => {
  setValid({ mode: "forever", hours: 0 }); assert.equal(V.creditValidHours(), null); addCheck(5000); assert.ok(freshSuccessfulCredit(CID));
  setValid(undefined); assert.equal(V.creditValidHours(), 24);
  assert.equal(crmDb.prepare("SELECT COUNT(*) n FROM smc_settings WHERE section='valid'").get().n, 0, "reading must not seed/write the setting");
  addCheck(30); assert.equal(freshSuccessfulCredit(CID) ?? null, null); addCheck(20); assert.ok(freshSuccessfulCredit(CID));
  crmDb.prepare("INSERT INTO smc_settings(section,payload_json,version,updated_by,updated_at) VALUES('valid','{not json',1,5,?)").run(ago(1));
  assert.equal(V.creditValidHours(), 24);
  setValid({ mode: "hours", hours: 0 }); assert.equal(V.creditValidHours(), 24); // nonsense hours → default
});
await ok("filing-fee prerequisite («اعتبار استعلام شما پایان یافته است» path) follows the setting", () => {
  const cust = { id: CID, national_code: "0000000000", phone: "09120000000", birth_date_jalali: "1370/01/01", verification_status: "verified" };
  setValid({ mode: "hours", hours: 48 }); addCheck(30); assert.equal(filingFeePrerequisiteError(cust), null);
  addCheck(50); assert.equal(filingFeePrerequisiteError(cust), "credit_check_stale");
  setValid({ mode: "hours", hours: 24 }); addCheck(30); assert.equal(filingFeePrerequisiteError(cust), "credit_check_stale");
});
await ok("helpers: cutoff / until / isFresh agree", () => {
  assert.equal(V.creditFreshCutoffIso(NOW, 48), ago(48));
  assert.equal(V.creditFreshUntilIso(ago(30), 48), ago(-18));
  assert.equal(V.creditFreshUntilIso(ago(30), null), null);
  assert.equal(V.creditIsFresh(ago(30), NOW, 48), true); assert.equal(V.creditIsFresh(ago(50), NOW, 48), false);
  assert.equal(V.creditIsFresh(ago(30), NOW, 24), false); assert.equal(V.creditIsFresh(null, NOW, 48), false);
  assert.equal(V.creditIsFresh(ago(99999), NOW, null), true);
});
await ok("sales-manager console validity (unchanged) agrees: 48 h → 30 h valid, 50 h expired", () => {
  setValid({ mode: "hours", hours: 48 });
  addCheck(30); assert.equal(creditValidUntil(CID, new Date(NOW)).valid, true);
  addCheck(50); assert.equal(creditValidUntil(CID, new Date(NOW)).valid, false);
});
await ok("credit-panel debt inquiry: a run stamped valid_hours=24 at creation is judged by the CURRENT 48 h setting", () => {
  ensureCpSchema(); setValid({ mode: "hours", hours: 48 });
  assert.equal(cpValidHours(), 48);
  execute("DELETE FROM customer_debt_inquiries WHERE customer_id=?", [CID]);
  execute("INSERT INTO customer_debt_inquiries(customer_id,requested_by_user_id,national_code_tail,created_at,valid_hours,ok_parts) VALUES(?,?,?,?,?,?)", [CID, 1, "000", ago(30), 24, 3]);
  const v = cpView(CID, NOW); assert.equal(v.validHours, 48); assert.equal(v.valid, true);
  execute("UPDATE customer_debt_inquiries SET created_at=? WHERE customer_id=?", [ago(50), CID]);
  assert.equal(cpView(CID, NOW).valid, false);
  setValid({ mode: "hours", hours: 24 }); execute("UPDATE customer_debt_inquiries SET created_at=? WHERE customer_id=?", [ago(30), CID]);
  assert.equal(cpView(CID, NOW).valid, false);
});
await ok("no hardcoded 24 h left in the freshness paths (static)", () => {
  const rd = (p) => fs.readFileSync(path.join(process.cwd(), "src", p), "utf8");
  const grepFresh = (p, re) => rd(p).split("\n").filter((l) => re.test(l));
  assert.deepEqual(grepFresh("routes/loan-applications.ts", /const cutoff = new Date\(Date\.now\(\) - 24/), []);
  assert.deepEqual(grepFresh("routes/customer-portal-loans.ts", /getTime\(\) \+ 24 \* 60 \* 60 \* 1000/), []);
  assert.deepEqual(grepFresh("routes/wallets.ts", /completed_at>=\?.*86400000/), []);
  assert.deepEqual(grepFresh("lib/loan-request-drafts.ts", /creditFresh = .*DAY_MS/), []);
  assert.deepEqual(grepFresh("routes/crm.ts", /fresh\.completed_at\) \+ 86400000/), []);
});
assert.deepEqual(netCalls, [], "no network calls");
console.log(passed + " checks passed; network calls: " + netCalls.length);
