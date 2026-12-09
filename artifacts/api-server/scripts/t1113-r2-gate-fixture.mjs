// t1113 r2: checklist gating uses the plan's «تعریف مدارک» selection (borrower + guarantor), including the registration steps.
// Scratch copy of the masked fixture DB only (never live); every pre-existing user is deactivated in the copy, all people below are synthetic.
// Real routes. No network beyond 127.0.0.1.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import http from "node:http";

const live = "/var/lib/nafisvam/customers.db";
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t1113-news-"));
const src = process.env.T1113_FIXTURE_DB || "/workspace/t861/masked.db";
const dbPath = path.join(dir, "crm.db");
assert.ok(fs.existsSync(src), "fixture db"); assert.notEqual(fs.realpathSync(src), live); fs.copyFileSync(src, dbPath);
assert.notEqual(path.resolve(dbPath), live);
process.env.CRM_DATABASE_PATH = dbPath;
process.env.AI_INTEGRATIONS_OPENAI_BASE_URL = "http://127.0.0.1:9"; process.env.AI_INTEGRATIONS_OPENAI_API_KEY = "sk-local-unused";
process.env.NODE_ENV = "production"; process.env.LOG_LEVEL = "silent";
process.env.BALE_BOT_WORKER = "0"; process.env.BALE_WORKER = "0"; process.env.SMS_DISABLED = "1";
process.env.SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString("hex");

const express = (await import("express")).default;
const { crmDb, queryRow, queryRows } = await import("../src/lib/crm-db.ts");
const { getAuthUserById } = await import("../src/lib/auth.ts");
const news = await import("../src/lib/plan-news.ts");
const crmRouter = (await import("../src/routes/crm.ts")).default;
const newsRouter = (await import("../src/routes/plan-news.ts")).default;
const dcRouter = (await import("../src/routes/document-catalog.ts")).default;
const dc = await import("../src/lib/document-catalog.ts");
const { PERMISSIONS, permissionsForRole } = await import("../src/lib/access-control.ts");

const setFlag = (k, v) => crmDb.prepare("INSERT OR REPLACE INTO call_queue_settings(key,value,updated_at) VALUES(?,?,datetime('now'))").run(k, v);
const delFlag = (k) => crmDb.prepare("DELETE FROM call_queue_settings WHERE key=?").run(k);
let pass = 0; const ok = (n) => { pass++; console.log("ok", n); };
const now = new Date().toISOString();
const ins = (sql, p) => Number(crmDb.prepare(sql).run(...p).lastInsertRowid);

// ---- synthetic people
crmDb.exec("UPDATE users SET active=0");
const sp = (n) => ins("INSERT INTO salespersons(name,active,created_at) VALUES(?,1,?)", [n, now]);
const user = (username, role, fullName, spId = null, active = 1) => ins("INSERT INTO users(username,password_hash,full_name,role,salesperson_id,active,created_at) VALUES(?,?,?,?,?,?,?)", [username, "x", fullName, role, spId, active, now]);
const admin = user("fx.admin", "admin", "مدیر نمونه");
const mgr = user("fx.manager", "sales_manager", "مدیر فروش نمونه");
const e1 = user("fx.e1", "salesperson", "کارشناس نمونه یک", sp("کارشناس نمونه یک"));
const e2 = user("fx.e2", "salesperson", "کارشناس نمونه دو", sp("کارشناس نمونه دو"));
const e3 = user("fx.e3", "salesperson", "کارشناس نمونه سه", sp("کارشناس نمونه سه"));
const off = user("fx.off", "salesperson", "کارشناس غیرفعال", sp("کارشناس غیرفعال"), 0);
const reg = user("fx.reg", "registrar", "ثبت‌نام‌کننده نمونه");
// a custom role that the admin grants announcements.publish to (the usual role-permission UI writes exactly this table)
crmDb.prepare("INSERT OR IGNORE INTO app_roles(slug,name,description,customer_scope,is_system,created_at) VALUES('fx_pub','ناشر نمونه','',  'all',0,?)").run(now);
const pub = user("fx.pub", "fx_pub", "ناشر نمونه");
// a team (multi-team tables), e1+e2 in it
crmDb.exec(`CREATE TABLE IF NOT EXISTS sales_teams(id INTEGER PRIMARY KEY,name TEXT NOT NULL,enabled INTEGER NOT NULL DEFAULT 1,lead_split_quota INTEGER NOT NULL DEFAULT 0,p1_cursor INTEGER NOT NULL DEFAULT 0,commission_json TEXT NOT NULL DEFAULT '{"mode":"zero"}',created_at TEXT NOT NULL,updated_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS sales_team_members(team_id INTEGER NOT NULL,salesperson_id INTEGER NOT NULL,is_lead INTEGER NOT NULL DEFAULT 0,owns_none INTEGER NOT NULL DEFAULT 0,owns_p1 INTEGER NOT NULL DEFAULT 0,owns_p2 INTEGER NOT NULL DEFAULT 0,owns_p3 INTEGER NOT NULL DEFAULT 0,sort_order INTEGER NOT NULL DEFAULT 0,PRIMARY KEY(team_id,salesperson_id));
  DELETE FROM sales_team_members; DELETE FROM sales_teams;`);
crmDb.prepare("INSERT INTO sales_teams(id,name,created_at,updated_at) VALUES(1,'تیم نمونه الف',?,?)").run(now, now);
for (const u of [e1, e2]) crmDb.prepare("INSERT INTO sales_team_members(team_id,salesperson_id) VALUES(1,?)").run(queryRow("SELECT salesperson_id s FROM users WHERE id=?", [u]).s);

const laRouter = (await import("../src/routes/loan-applications.ts")).default;
const app = express();
app.use((req, res, next) => { const id = Number(req.headers["x-fx-user"]); if (id) res.locals.authUser = getAuthUserById(id); next(); });
app.use(express.json());
app.use("/api", crmRouter, dcRouter, laRouter);
const server = http.createServer(app); await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}/api`;
const call = async (as, method, p, body) => {
  const r = await fetch(base + p, { method, headers: { "x-fx-user": String(as), ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch { /* empty */ }
  return { status: r.status, body: j };
};
try {
  setFlag(dc.DC_FLAG, "1");
  const tpl = queryRow("SELECT id FROM contract_templates LIMIT 1")?.id ?? ins("INSERT INTO contract_templates(name,original_filename,storage_path,sha256,variables_json,mappings_json,created_by,created_at,updated_at) VALUES('قالب نمونه','a','b','c','[]','[]',?,?,?)", [admin, now, now]);
  const mkPlan = async (name, docs) => {
    const r = await call(admin, "POST", "/loan-plans", { name, filingFeeToman: "0", contractTemplateId: tpl, requiredDocuments: [], installmentTerms: [{ installments: 12, prepaymentPercent: 10, deductionPercent: 5, depositPercent: 85 }], conditions: [], ...(docs ? { catalogDocuments: docs } : {}) });
    assert.equal(r.status, 201, JSON.stringify(r.body)); return r.body.id;
  };
  const docs = [
    { party: "borrower", key: "national_card_front", required: true }, { party: "borrower", key: "landline_phone", required: true }, { party: "borrower", key: "business_license", required: false },
    { party: "guarantor", key: "birth_cert_p1", required: true }];
  const planSel = await mkPlan("طرح با مدارک انتخابی", docs);
  const planNone = await mkPlan("طرح بدون انتخاب مدارک", null);
  assert.equal(dc.planRequirements(planSel).length, 4, "wizard catalogDocuments saved to the catalog selection table");
  assert.equal(dc.planRequirements(planNone).length, 0);
  ok("plan saved from the wizard with catalogDocuments → selection rows (borrower + guarantor)");

  // synthetic files: copy the shape of an existing application row
  const cols = queryRows("PRAGMA table_info(loan_applications)").map((c) => c.name).filter((c) => c !== "id");
  const tmpl = queryRow("SELECT id FROM loan_applications WHERE deleted_at IS NULL ORDER BY id DESC LIMIT 1");
  const mkApp = (planId, stage) => { const id = ins(`INSERT INTO loan_applications(${cols.join(",")}) SELECT ${cols.join(",")} FROM loan_applications WHERE id=?`, [tmpl.id]); crmDb.prepare("UPDATE loan_applications SET plan_id=?, plan_ids=?, stage=? WHERE id=?").run(planId, JSON.stringify([planId]), stage, id); return id; };
  const stage = (id) => queryRow("SELECT stage FROM loan_applications WHERE id=?", [id]).stage;
  const keys = (l) => l.map((x) => `${x.party}:${x.key}`).sort();

  // 1. registration steps (draft) are gated for a plan with a selection
  const a1 = mkApp(planSel, "draft");
  assert.deepEqual(keys(dc.missingRequiredCatalogDocs(a1, "draft", "primary_contract_pending_signature")), ["borrower:landline_phone", "borrower:national_card_front"], "draft → next is locked while required borrower docs are missing; optional doc not listed");
  let r = await call(admin, "POST", `/loan-applications/${a1}/submit-primary-contract`, {});
  assert.equal(r.status, 409, JSON.stringify(r.body)); assert.equal(r.body.error, "catalog_required_documents_missing");
  assert.equal(stage(a1), "draft", "stage unchanged");
  assert.ok(Array.isArray(r.body.missing) && r.body.missing.some((m) => m.key === "landline_phone"), "response lists the missing docs");
  r = await call(admin, "GET", `/loan-applications/${a1}/doc-checklist`);
  assert.deepEqual(keys(r.body.advanceBlock), ["borrower:landline_phone", "borrower:national_card_front"], "UI block list at draft");
  ok("registration step «پیش‌نویس»: forward move refused (409) with the missing required docs listed; UI block list matches");

  // 2. guarantor docs gate from the guarantor steps on
  const a2 = mkApp(planSel, "guarantor_documents_upload");
  const g = dc.missingRequiredCatalogDocs(a2, "guarantor_documents_upload", "guarantor_documents_review");
  assert.ok(keys(g).includes("guarantor:birth_cert_p1"), "guarantor required doc is in the gate");
  assert.ok(keys(g).includes("borrower:national_card_front"));
  const a3 = mkApp(planSel, "customer_documents_upload");
  assert.ok(!keys(dc.missingRequiredCatalogDocs(a3, "customer_documents_upload", "customer_documents_review")).some((k) => k.startsWith("guarantor:")), "guarantor docs are not demanded before the guarantor steps");
  ok("guarantor docs of the plan gate at the guarantor steps (and not earlier)");

  // 3. completing the docs lifts the gate
  const cust = queryRow("SELECT customer_id c FROM loan_applications WHERE id=?", [a1]).c;
  r = await call(admin, "PUT", `/loan-applications/${a1}/doc-checklist/borrower/landline_phone/value`, { value: "02100000000" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(keys(dc.missingRequiredCatalogDocs(a1, "draft", "primary_contract_pending_signature")), ["borrower:national_card_front"], "one still missing");
  ok("filling a required doc removes it from the missing list");

  // 4. plan without a catalog selection: unchanged behaviour
  const b1 = mkApp(planNone, "draft");
  assert.deepEqual(dc.missingRequiredCatalogDocs(b1, "draft", "primary_contract_pending_signature"), []);
  ok("plan without catalog selection → no gate");

  // 5. flag OFF → no gate; backward moves never gated
  setFlag(dc.DC_FLAG, "0");
  assert.deepEqual(dc.missingRequiredCatalogDocs(a1, "draft", "primary_contract_pending_signature"), []);
  setFlag(dc.DC_FLAG, "1");
  assert.deepEqual(dc.missingRequiredCatalogDocs(a1, "primary_contract_pending_signature", "draft"), []);
  ok("catalog flag OFF → no gate; backward moves never gated");

  // 7. (r3) the plan's selection is readable by a non-admin who can open the plans page, without edit rights
  const canView = (u) => getAuthUserById(u).permissions.includes("loan_plans.view");
  const viewer = [e1, e2, reg].find(canView); // (sales_manager acts as admin, so it is not a non-admin example)
  assert.ok(viewer, "some non-admin role can view plans");
  r = await call(viewer, "GET", `/document-catalog/plans/${planSel}`);
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.items.length, 4, "the same 4 rows the gate uses");
  assert.equal(r.body.canEdit, false, "read does not grant edit");
  assert.ok(r.body.types.some((t) => t.key === "national_card_front"), "names come with the read");
  assert.equal(JSON.stringify(r.body.items.map((i) => [i.party, i.key, i.required]).sort()), JSON.stringify(docs.map((i) => [i.party, i.key, i.required]).sort()), "read-only list === what the gate demands (selection table)");
  r = await call(viewer, "PUT", `/document-catalog/plans/${planSel}`, { items: docs.slice(0, 1) });
  assert.ok([401, 403].includes(r.status), `non-admin cannot write the selection (${r.status})`);
  assert.equal(dc.planRequirements(planSel).length, 4, "selection untouched");
  const noView = [e1, e2, e3, reg].find((u) => !canView(u));
  if (noView) { r = await call(noView, "GET", `/document-catalog/plans/${planSel}`); assert.equal(r.status, 403, "a role without loan_plans.view cannot read it"); }
  ok("read API: loan_plans.view is enough for the read-only list; no edit rights; PUT refused");

  // 6. display names / labels
  assert.equal(news.docDisplayName("شناسنامه - صفحه اول"), "شناسنامه، صفحه‌ی اول");
  ok("doc display name without hyphen");
  assert.equal(news.docDisplayName("گردش حساب 3 ماهه"), "گردش حساب ۳ ماهه"); assert.equal(news.docDisplayName("گردش حساب 6 ماهه"), "گردش حساب ۶ ماهه");
  ok("doc display name: Persian digits");
  console.log(`\nt1113 r2 gate fixture: ${pass} groups passed`);
} finally { server.close(); }
process.exit(0);
