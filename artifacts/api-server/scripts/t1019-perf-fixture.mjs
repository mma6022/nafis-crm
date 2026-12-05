/**
 * t1019 perf: migrateMultiTeam skip-while-unchanged + assistant-bell trigger only rebuilt on change.
 * Usage: MULTI_TEAM_FIXTURE_DB=/path/masked-copy.db node scripts/run-bundled-fixture.mjs scripts/t1019-perf-fixture.mjs
 * Throwaway copy only; never the live database.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
globalThis.__DatabaseSync = DatabaseSync;
const LIVE = "/var/lib/nafisvam/customers.db";
const src = process.env.MULTI_TEAM_FIXTURE_DB && path.resolve(process.env.MULTI_TEAM_FIXTURE_DB);
if (!src || !fs.existsSync(src)) { console.log("SKIP (set MULTI_TEAM_FIXTURE_DB to a masked DB copy)"); process.exit(0); }
if (fs.realpathSync(src) === LIVE) { console.error("Refusing to use the live database."); process.exit(2); }
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t1019-perf-fx-"));
const dbPath = path.join(dir, "customers.db");
fs.copyFileSync(src, dbPath);
process.env.CRM_DATABASE_PATH = dbPath; process.env.NODE_ENV = "production"; process.env.LOG_LEVEL = "warn";
for (const k of Object.keys(process.env)) if (/IPPANEL|TELEGRAM|SMS|RELAY|BALE/i.test(k)) delete process.env[k];
process.env.AI_INTEGRATIONS_OPENAI_BASE_URL ||= "http://127.0.0.1:9";
process.env.AI_INTEGRATIONS_OPENAI_API_KEY ||= "fixture-placeholder";
process.env.SESSION_SECRET ||= `fixture-only-${Math.random().toString(36).slice(2)}-not-a-real-secret-0123456789`;
let passed = 0; const ok = (n, fn) => { fn(); passed++; console.log("ok -", n); };
const { queryRow, execute, crmDb } = await import("../src/lib/crm-db.ts");
const mt = await import("../src/lib/multi-team.ts");
const { elUsers } = await import("../src/lib/expert-lockdown.ts");
const sv = () => Number(crmDb.prepare("PRAGMA schema_version").get().schema_version);
const trg = () => crmDb.prepare("SELECT sql FROM sqlite_master WHERE type='trigger' AND name='trg_assistant_bell_recipient_guard'").get()?.sql ?? null;
const setFlag = (v) => execute("INSERT OR REPLACE INTO call_queue_settings(key,value,updated_at) VALUES('flag.multi_team_v1',?,datetime('now'))", [v]);

setFlag("1");
mt.migrateMultiTeam();
const v0 = sv(); const t0 = trg();
ok("trigger installed after first run", () => assert.ok(t0 && t0.includes("sales_team_members")));
ok("200 hot reads: no DDL, same trigger", () => { for (let i = 0; i < 200; i++) { elUsers(); mt.resolveTeam({ salespersonId: 6 }); } assert.equal(sv(), v0); assert.equal(trg(), t0); });
ok("flag OFF → trigger rebuilt to the fixed-list form", () => { setFlag("0"); mt.migrateMultiTeam(); const t = trg(); assert.ok(t && !t.includes("sales_team_members")); assert.notEqual(sv(), v0); });
ok("flag ON again → membership form back", () => { setFlag("1"); mt.migrateMultiTeam(); assert.equal(trg(), t0); });
ok("trigger dropped by hand → recreated on next run", () => { crmDb.exec("DROP TRIGGER trg_assistant_bell_recipient_guard"); mt.migrateMultiTeam(); assert.equal(trg(), t0); });
ok("missing lead-split state row → re-seeded on the next read (write invalidates the skip)", () => {
  mt.migrateMultiTeam(); execute("DELETE FROM sales_lead_split_state WHERE id=1");
  assert.equal(queryRow("SELECT 1 x FROM sales_lead_split_state WHERE id=1"), undefined);
  elUsers(); assert.ok(queryRow("SELECT 1 x FROM sales_lead_split_state WHERE id=1"));
});
ok("unchanged DB → migrate returns no seeds", () => { assert.deepEqual(mt.migrateMultiTeam(), { seeded: [] }); });
ok("other connection commit (data_version) → full run", () => {
  const o = new DatabaseSync(dbPath); o.exec("DELETE FROM sales_lead_split_state WHERE id=1"); o.close();
  elUsers(); assert.ok(queryRow("SELECT 1 x FROM sales_lead_split_state WHERE id=1"));
});
console.log(`t1019-perf: ${passed} passed, 0 failed`);
fs.rmSync(dir, { recursive: true, force: true });
