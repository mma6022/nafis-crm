/**
 * t1161 (Mohammad t1161u): customer name editable while NOT identity-verified, locked when verified.
 * - unverified: anyone who may already edit the customer (owner, teammate with team write, admin, sales manager) can rename;
 *   an expert whose write reach is «own» cannot rename another expert's customer.
 * - verified: rename rejected server-side with 403 + «نام از استعلام ثبت احوال تأیید شده و قابل تغییر نیست» on
 *   PATCH /customers/:id and PATCH /customers/:id/name; unchanged name still saves other fields.
 * - every rename writes customer_name_edits (audit).
 * Throwaway COPY of the masked DB. No SMS / Bale / identity calls. Never prints phones or national ids.
 *   T1161_FIXTURE_DB=/workspace/t861/masked.db T1161_SMC_JSON=/workspace/t1161/smc-live.json node scripts/run-bundled-fixture.mjs scripts/t1161-editable-name-fixture.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";
globalThis.__DatabaseSync = DatabaseSync;
globalThis.fetch = async (input) => { throw new Error("outbound blocked: " + String(input).slice(0, 40)); };

const src = process.env.T1161_FIXTURE_DB || "/workspace/t861/masked.db";
if (!fs.existsSync(src)) { console.log("SKIP (no masked DB)"); process.exit(0); }
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t1161-fx-"));
const dbPath = path.join(dir, "customers.db");
fs.copyFileSync(src, dbPath); fs.chmodSync(dbPath, 0o600);
process.env.CRM_DATABASE_PATH = dbPath;
process.env.NODE_ENV = "production";
process.env.LOG_LEVEL = "warn";
for (const k of Object.keys(process.env)) if (/IPPANEL|TELEGRAM|SMS|RELAY|BALE|OPENAI|DEEPSEEK/i.test(k)) delete process.env[k];
process.env.SESSION_SECRET ||= "fixture-only-" + Math.random().toString(36).slice(2) + "-not-a-real-secret-0123456789";
process.env.AI_INTEGRATIONS_OPENAI_BASE_URL ||= "http://127.0.0.1:9";
process.env.AI_INTEGRATIONS_OPENAI_API_KEY ||= "fixture-placeholder";

let passed = 0;
const ok = async (name, fn) => { await fn(); passed += 1; console.log("ok -", name); };
const LOCK = "نام از استعلام ثبت احوال تأیید شده و قابل تغییر نیست.";
let server;
try {
  const db = await import("../src/lib/crm-db.ts");
  const lib = await import("../src/lib/customer-name-edit.ts");
  const { queryRow, execute, executeChanges } = db;
  const express = (await import("express")).default;
  const crm = (await import("../src/routes/crm.ts")).default;
  const cne = (await import("../src/routes/customer-name-edit.ts")).default;
  lib.ensureCneSchema();

  const setSetting = (k, v) => execute("INSERT INTO call_queue_settings(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [k, v, new Date().toISOString()]);
  setSetting("flag.customer_name_edit", "1");
  // Mirror the live sales-manager access policies (read-only export) so team write reach behaves like live.
  execute("CREATE TABLE IF NOT EXISTS smc_settings(section TEXT PRIMARY KEY, payload_json TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 0, updated_by INTEGER, updated_at TEXT NOT NULL)");
  const smcJson = process.env.T1161_SMC_JSON || "/workspace/t1161/smc-live.json";
  for (const [section, payload] of JSON.parse(fs.readFileSync(smcJson, "utf8"))) {
    execute("INSERT INTO smc_settings(section,payload_json,version,updated_at) VALUES(?,?,1,?) ON CONFLICT(section) DO UPDATE SET payload_json=excluded.payload_json", [section, payload, new Date().toISOString()]);
  }
  setSetting("flag.sales_manager_console_v1", "1");

  const userBySp = (sp) => queryRow("SELECT id FROM users WHERE salesperson_id=? AND role='salesperson' AND active=1 ORDER BY id LIMIT 1", [sp]);
  const admin = queryRow("SELECT id FROM users WHERE role='admin' AND active=1 AND id<>29 ORDER BY id LIMIT 1");
  const sm = queryRow("SELECT id FROM users WHERE role='sales_manager' AND active=1 ORDER BY id LIMIT 1");
  const P = ["customers.view", "customers.create", "customers.update", "loan_applications.view"];
  const actors = {
    admin: { id: Number(admin.id), role: "admin", baseRole: "admin", salespersonId: null, fullName: "مدیر سیستم", username: "admin", permissions: [], customerScope: "all" },
    salesmgr: { id: Number(sm.id), role: "admin", baseRole: "sales_manager", salesManager: true, salespersonId: null, fullName: "مدیر فروش", username: "sm", permissions: P, customerScope: "all" },
    hasani: { id: Number(userBySp(3).id), role: "salesperson", baseRole: "salesperson", salespersonId: 3, fullName: "خانم حسنی", username: "s.hasani", permissions: P, customerScope: "assigned" },
    kazemi: { id: Number(userBySp(6).id), role: "salesperson", baseRole: "salesperson", salespersonId: 6, fullName: "آقای کاظمی", username: "m.kazemi", permissions: P, customerScope: "assigned" },
    aslanian: { id: Number(userBySp(5).id), role: "salesperson", baseRole: "salesperson", salespersonId: 5, fullName: "اصلانیان", username: "arash", permissions: P, customerScope: "assigned" },
  };

  const now = "2026-12-14T10:00:00.000Z";
  const seed = (id, sp, name, verified) => execute(
    "INSERT INTO customers(id,name,phone,created_at,salesperson_id,status,verification_status,description) VALUES(?,?,?,?,?,'in_progress',?,?)",
    [id, name, "0997" + String(id).slice(-7), now, sp, verified ? "verified" : "unverified", "t1161"]);
  const BALE_PLACEHOLDER = 961001; // «کاربر جدید» from the Bale profile, kazemi's (sp 6), unverified
  const KAZEMI_VERIFIED = 961002;
  const HASANI_UNVERIFIED = 961003;
  const ASLANIAN_UNVERIFIED = 961004; // other team
  seed(BALE_PLACEHOLDER, 6, "کاربر جدید", false);
  seed(KAZEMI_VERIFIED, 6, "بهرام صالحی", true);
  seed(HASANI_UNVERIFIED, 3, "سمیره نادری", false);
  seed(ASLANIAN_UNVERIFIED, 5, "نگار سلیمی", false);

  const app = express();
  app.use(express.json());
  app.use((req, res, next) => { res.locals.authUser = actors[req.headers["x-actor"]]; if (!res.locals.authUser) { res.sendStatus(401); return; } req.log = { warn() {}, info() {}, error() {} }; next(); });
  app.use("/api", crm);
  app.use("/api", cne);
  const sock = path.join(dir, "api.sock");
  server = app.listen(sock);
  await once(server, "listening");
  const call = (method, url, actor, body) => new Promise((resolve, reject) => {
    const payload = body === undefined ? undefined : JSON.stringify(body);
    const r = http.request({ socketPath: sock, path: "/api" + url, method, headers: { "x-actor": actor, ...(payload ? { "content-type": "application/json" } : {}) } }, (res) => {
      let s = ""; res.on("data", (c) => { s += c; });
      res.on("end", () => { let j = null; try { j = JSON.parse(s); } catch { /* */ } resolve({ status: res.statusCode, body: j }); });
    });
    r.on("error", reject); if (payload) r.write(payload); r.end();
  });
  const nameOf = (id) => queryRow("SELECT name FROM customers WHERE id=?", [id]).name;
  const edits = (id) => Number(queryRow("SELECT COUNT(*) n FROM customer_name_edits WHERE customer_id=?", [id]).n);

  await ok("owner renames own unverified «کاربر جدید» (Bale placeholder) via the dossier PATCH; audit row written", async () => {
    const r = await call("PATCH", "/customers/" + BALE_PLACEHOLDER, "kazemi", { name: "رضا محمدی" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(nameOf(BALE_PLACEHOLDER), "رضا محمدی");
    assert.equal(edits(BALE_PLACEHOLDER), 1);
  });

  await ok("registration: POST /customers accepts a typed name (no «کاربر جدید» default)", async () => {
    const r = await call("POST", "/customers", "kazemi", { name: "زهرا کریمی", phone: "09970000009" });
    assert.ok(r.status === 201 || r.status === 200, r.status + " " + JSON.stringify(r.body));
    assert.equal(r.body.name, "زهرا کریمی");
    assert.notEqual(r.body.verificationStatus, "verified");
  });

  await ok("teammate with team write (خانم حسنی) renames kazemi's unverified customer; pencil offered", async () => {
    const g = await call("GET", "/customers/" + BALE_PLACEHOLDER + "/name-edit", "hasani");
    assert.equal(g.status, 200); assert.equal(g.body.canEdit, true, JSON.stringify(g.body));
    const r = await call("PATCH", "/customers/" + BALE_PLACEHOLDER, "hasani", { name: "رضا محمدی اصل" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(nameOf(BALE_PLACEHOLDER), "رضا محمدی اصل");
    const p = await call("PATCH", "/customers/" + BALE_PLACEHOLDER + "/name", "hasani", { firstName: "رضا", lastName: "محمدی" });
    assert.equal(p.status, 200, JSON.stringify(p.body));
    assert.equal(edits(BALE_PLACEHOLDER), 3);
  });

  await ok("sales manager renames an unverified customer of another expert", async () => {
    const r = await call("PATCH", "/customers/" + HASANI_UNVERIFIED, "salesmgr", { name: "سمیرا نادری" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
  });

  await ok("expert with «own» write reach cannot rename another team's unverified customer (permission respected)", async () => {
    const before = nameOf(ASLANIAN_UNVERIFIED);
    const r = await call("PATCH", "/customers/" + ASLANIAN_UNVERIFIED, "kazemi", { name: "نام دیگر" });
    assert.ok(r.status === 403 || r.status === 404, r.status + " " + JSON.stringify(r.body));
    const p = await call("PATCH", "/customers/" + ASLANIAN_UNVERIFIED + "/name", "kazemi", { firstName: "نام", lastName: "دیگر" });
    assert.equal(p.status, 403, JSON.stringify(p.body));
    assert.equal(nameOf(ASLANIAN_UNVERIFIED), before);
    assert.equal(edits(ASLANIAN_UNVERIFIED), 0);
  });

  await ok("verified name: dossier PATCH rename → 403 with the lock message; name unchanged", async () => {
    const r = await call("PATCH", "/customers/" + KAZEMI_VERIFIED, "kazemi", { name: "بهرام کاظمی" });
    assert.equal(r.status, 403, JSON.stringify(r.body));
    assert.equal(r.body.error, "identity_verified");
    assert.equal(r.body.message, LOCK);
    assert.equal(nameOf(KAZEMI_VERIFIED), "بهرام صالحی");
  });

  await ok("verified name: dedicated /name route → 403 for owner, teammate and admin", async () => {
    for (const who of ["kazemi", "hasani", "admin"]) {
      const r = await call("PATCH", "/customers/" + KAZEMI_VERIFIED + "/name", who, { firstName: "بهرام", lastName: "کاظمی" });
      assert.equal(r.status, 403, who + " " + JSON.stringify(r.body));
      assert.equal(r.body.message, LOCK, who);
    }
    const g = await call("GET", "/customers/" + KAZEMI_VERIFIED + "/name-edit", "kazemi");
    assert.equal(g.body.canEdit, false); assert.equal(g.body.showVerifiedBadge, true);
    assert.equal(nameOf(KAZEMI_VERIFIED), "بهرام صالحی");
    assert.equal(edits(KAZEMI_VERIFIED), 0);
  });

  await ok("verified customer: saving other fields with the same name still works", async () => {
    const r = await call("PATCH", "/customers/" + KAZEMI_VERIFIED, "kazemi", { name: "بهرام صالحی", description: "یادداشت تازه" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(nameOf(KAZEMI_VERIFIED), "بهرام صالحی");
  });

  console.log("t1161 fixture PASS (" + passed + " checks)");
} catch (e) {
  console.error("FAIL", e);
  process.exitCode = 1;
} finally {
  if (server) await new Promise((r) => server.close(r));
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* */ }
}
