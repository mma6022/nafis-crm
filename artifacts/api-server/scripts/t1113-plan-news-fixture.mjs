// t1113 «خبر فوری طرح‌ها» + «اعلام عمومی» + wizard documents from «تعریف مدارک».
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

// ---- HTTP (fake session header → the real AuthUser)
const app = express();
app.use((req, res, next) => { const id = Number(req.headers["x-fx-user"]); if (id) res.locals.authUser = getAuthUserById(id); next(); });
app.use(express.json());
app.use("/api", crmRouter, newsRouter, dcRouter);
const server = http.createServer(app); await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}/api`;
const call = async (as, method, p, body) => {
  const r = await fetch(base + p, { method, headers: { "x-fx-user": String(as), ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  let j = null; try { j = await r.json(); } catch { /* empty */ }
  return { status: r.status, body: j };
};

try {
  // ===== permission =====
  assert.ok(PERMISSIONS.includes("announcements.publish")); assert.ok(permissionsForRole("admin").includes("announcements.publish"));
  assert.ok(permissionsForRole("sales_manager").includes("announcements.publish")); assert.ok(!permissionsForRole("salesperson").includes("announcements.publish"));
  ok("announcements.publish: admin + sales manager by default, experts without");

  // ===== flags OFF: nothing created, nothing shown =====
  delFlag(news.PN_FLAG); delFlag(news.AN_FLAG);
  assert.equal(queryRow("SELECT 1 x FROM sqlite_master WHERE name='plan_news_events'"), undefined, "no table while OFF");
  const tpl = ins("INSERT INTO contract_templates(name,original_filename,storage_path,sha256,variables_json,mappings_json,created_by,created_at,updated_at) VALUES('قالب نمونه','محرمانه-نمونه.docx','/nonexistent/محرمانه','0','[]','{}',1,?,?)", [now, now]);
  let r = await call(admin, "POST", "/loan-plans", { name: "طرح بدون خبر", filingFeeToman: "0", contractTemplateId: tpl, notes: "توضیح", requiredDocuments: ["national_card"], conditions: [{ maxPrincipal: "100000000", installmentOptions: [12] }], installmentTerms: [{ installments: 12, prepaymentPercent: 10, deductionPercent: 5, depositPercent: 85 }] });
  assert.equal(r.status, 201, JSON.stringify(r.body));
  assert.equal(queryRow("SELECT 1 x FROM sqlite_master WHERE name='plan_news_events'"), undefined, "plan save with flag OFF creates nothing");
  r = await call(e1, "GET", "/news/pending"); assert.deepEqual(r.body, { items: [] });
  r = await call(admin, "GET", "/announcements"); assert.equal(r.status, 404);
  r = await call(e1, "POST", "/news/ack", { type: "plan_new", id: 1 }); assert.equal(r.status, 404);
  ok("flags OFF: no tables, no events, empty queue, announcements 404");

  // ===== plan news ON =====
  setFlag(news.PN_FLAG, "1");
  const planBody = { name: "طرح آزمایشی ستاره", filingFeeToman: "500000", bankName: "بانک نمونه", principalAmount: "200000000", annualInterest: "23", notes: "این طرح برای کارمندان است.\nپیش‌پرداخت ۱۰٪.", contractTemplateId: tpl,
    requiredDocuments: ["national_card"], installmentTerms: [{ installments: 12, prepaymentPercent: 10, deductionPercent: 5, depositPercent: 85 }],
    conditions: [{ maxPrincipal: "200000000", installmentOptions: [12], customerRanks: ["A1", "A2"], needsGuarantor: true, notes: "ضامن کارمند رسمی" }] };
  r = await call(admin, "POST", "/loan-plans", planBody); assert.equal(r.status, 201, JSON.stringify(r.body));
  const planId = r.body.id;
  let cur = { ...planBody }; // the wizard always sends the whole plan; the PATCH schema requires name + template
  const patch = (as, over) => { cur = { ...cur, ...over }; return call(as, "PATCH", `/loan-plans/${planId}`, cur); };
  let ev = queryRows("SELECT * FROM plan_news_events"); assert.equal(ev.length, 1); assert.equal(ev[0].kind, "created"); assert.equal(ev[0].plan_id, planId);
  const after = JSON.parse(ev[0].after_json);
  assert.ok(!JSON.stringify(after).includes("محرمانه"), "contract text never in a snapshot");
  assert.ok(after.find((x) => x.key === "contractTemplate").value === "قالب نمونه", "only the template name");
  ok("new plan → one 'created' event, no contract text");

  // experts see it; others do not
  r = await call(e1, "GET", "/news/pending"); assert.equal(r.status, 200); assert.equal(r.body.items.length, 1);
  const it = r.body.items[0];
  assert.equal(it.type, "plan_new"); assert.equal(it.title, "طرح آزمایشی ستاره");
  assert.ok(it.description.includes("برای کارمندان") && it.description.includes("پیش‌پرداخت ۱۰٪"), "description in full");
  assert.ok(it.conditions.includes("ضامن کارمند رسمی") && it.conditions.includes("A1، A2") && it.conditions.includes("مسیر ۱"), "conditions text in full");
  for (const u of [admin, mgr, reg, off]) assert.deepEqual((await call(u, "GET", "/news/pending")).body.items, [], `no plan popup for user ${u}`);
  ok("popup audience = active sales experts only (admins / manager / registrar / inactive get nothing)");

  // ack once per user per change
  assert.equal((await call(e1, "POST", "/news/ack", { type: "plan_new", id: it.id })).status, 200);
  assert.equal((await call(e1, "POST", "/news/ack", { type: "plan_new", id: it.id })).status, 200); // idempotent
  assert.equal(queryRows("SELECT 1 FROM plan_news_acks WHERE user_id=?", [e1]).length, 1);
  assert.equal((await call(e1, "GET", "/news/pending")).body.items.length, 0);
  assert.equal((await call(e2, "GET", "/news/pending")).body.items.length, 1, "another expert still sees it");
  assert.equal((await call(admin, "POST", "/news/ack", { type: "plan_new", id: it.id })).status, 403, "admin cannot ack an expert popup");
  assert.equal((await call(e1, "POST", "/news/ack", { type: "plan_new", id: 9999 })).status, 404);
  assert.equal((await call(e1, "POST", "/news/ack", { type: "nope", id: 1 })).status, 400);
  ok("acknowledgement per user per change, idempotent");

  // ===== edit → field-by-field diff =====
  r = await patch(admin, { notes: "توضیح تازه: فقط کارمندان رسمی.", annualInterest: "21", conditions: [{ maxPrincipal: "250000000", installmentOptions: [12], customerRanks: ["A1"], needsGuarantor: false, notes: "بدون ضامن" }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  ev = queryRows("SELECT * FROM plan_news_events ORDER BY id"); assert.equal(ev.length, 2); assert.equal(ev[1].kind, "edited");
  const ch = JSON.parse(ev[1].changes_json); const by = Object.fromEntries(ch.map((c) => [c.key, c]));
  assert.deepEqual(Object.keys(by).sort(), ["annualInterest", "conditions", "notes"].sort(), JSON.stringify(Object.keys(by)));
  assert.equal(by.annualInterest.before, "۲۳٪"); assert.equal(by.annualInterest.after, "۲۱٪");
  assert.ok(by.notes.before.includes("برای کارمندان") && by.notes.after.includes("فقط کارمندان رسمی"));
  assert.ok(by.conditions.before.includes("ضامن کارمند رسمی") && by.conditions.after.includes("بدون ضامن") && by.conditions.after.includes("سقف مبلغ"));
  r = await call(e1, "GET", "/news/pending"); assert.equal(r.body.items.length, 1); assert.equal(r.body.items[0].type, "plan_edit"); assert.equal(r.body.items[0].changes.length, 3);
  ok("edit → one 'edited' event with before/after per changed field (incl. description + conditions)");

  // a save that changes nothing records nothing
  r = await patch(admin, { notes: "توضیح تازه: فقط کارمندان رسمی." }); assert.equal(r.status, 200);
  assert.equal(queryRow("SELECT COUNT(*) c FROM plan_news_events").c, 2);
  ok("no-change save → no event");

  // ===== documents from «تعریف مدارک» (catalog) + legacy list, saved with the plan =====
  r = await patch(admin, { catalogDocuments: [{ party: "borrower", key: "landline_phone", required: true }] });
  assert.equal(r.status, 200, "flag bale_doc_tagging OFF: catalogDocuments ignored");
  assert.equal(queryRow("SELECT COUNT(*) c FROM sqlite_master WHERE name='loan_plan_document_requirements'").c === 0 || queryRow("SELECT COUNT(*) c FROM loan_plan_document_requirements").c === 0, true);
  setFlag("flag.bale_doc_tagging_v1", "1"); dc.ensureDcSchema();
  const planRowBefore = JSON.stringify(queryRow("SELECT * FROM loan_plans WHERE id=?", [planId]));
  const tlist = (await call(admin, "GET", "/document-catalog?active=1")).body.types;
  assert.ok(tlist.some((t) => t.key === "landline_phone" && t.name === "تلفن ثابت"), "تلفن ثابت is in the catalog the wizard reads");
  r = await patch(admin, { requiredDocuments: ["national_card", "guarantee_check"], catalogDocuments: [{ party: "borrower", key: "national_card_front", required: true }, { party: "borrower", key: "landline_phone", required: false }, { party: "guarantor", key: "monthly_salary", required: true }] });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(dc.planRequirements(planId).map((x) => `${x.party}:${x.key}:${x.required}`), ["borrower:national_card_front:true", "borrower:landline_phone:false", "guarantor:monthly_salary:true"]);
  ev = queryRows("SELECT * FROM plan_news_events ORDER BY id"); const last = JSON.parse(ev[ev.length - 1].changes_json).map((c) => c.key).sort();
  assert.deepEqual(last, ["docsBorrower", "docsGuarantor", "docsLegacy"]);
  const dBorrower = JSON.parse(ev[ev.length - 1].changes_json).find((c) => c.key === "docsBorrower");
  assert.ok(dBorrower.after.includes("تلفن ثابت (اختیاری)") && dBorrower.after.includes("روی کارت ملی (الزامی)"));
  r = await call(reg, "PATCH", `/loan-plans/${planId}`, { ...cur, catalogDocuments: [] }); assert.ok([403].includes(r.status), "plan.manage required");
  r = await call(admin, "PATCH", `/loan-plans/${planId}`, { ...cur, catalogDocuments: [{ party: "borrower", key: "no_such_doc" }] }); assert.equal(r.status, 400);
  assert.equal(dc.planRequirements(planId).length, 3, "bad selection changes nothing");
  // legacy-only plan row untouched by unrelated work
  const planRowAfter = queryRow("SELECT * FROM loan_plans WHERE id=?", [planId]);
  assert.notEqual(JSON.stringify(planRowAfter), planRowBefore); // the intended edit
  const untouched = queryRow("SELECT * FROM loan_plans WHERE name='طرح بدون خبر'"); assert.equal(untouched.required_documents, '["national_card"]');
  ok("wizard documents: catalog selection saved with the plan (same tx), diff names changed docs, other plans untouched");

  // ===== queue order: several pending, oldest first =====
  r = await call(admin, "POST", "/loan-plans", { ...planBody, name: "طرح دوم" }); assert.equal(r.status, 201);
  const q = (await call(e3, "GET", "/news/pending")).body.items;
  assert.ok(q.length >= 4 && q.every((x, i, a) => i === 0 || a[i - 1].createdAt <= x.createdAt), "queued oldest first");
  assert.equal(q[q.length - 1].title, "طرح دوم");
  ok("several pending changes are queued oldest-first");

  // ===== announcements =====
  setFlag(news.AN_FLAG, "1");
  assert.equal((await call(e1, "GET", "/announcements/me")).body.canPublish, false);
  assert.equal((await call(admin, "GET", "/announcements/me")).body.canPublish, true);
  assert.equal((await call(mgr, "GET", "/announcements/me")).body.canPublish, true);
  assert.equal((await call(e1, "GET", "/announcements")).status, 403);
  assert.equal((await call(e1, "POST", "/announcements", { title: "x", body: "y", audience: { mode: "all" } })).status, 403);
  assert.equal((await call(pub, "GET", "/announcements")).status, 403, "custom role without the permission");
  crmDb.prepare("INSERT OR IGNORE INTO role_permissions(role_slug,permission) VALUES('fx_pub','announcements.publish')").run();
  assert.equal((await call(pub, "GET", "/announcements")).status, 200, "admin grants it to a role → that user can publish");
  ok("announcements.publish gate (admin/manager default; grantable via role permissions)");

  const dir2 = (await call(admin, "GET", "/announcements/audience")).body;
  assert.ok(dir2.users.some((u) => u.id === e1 && u.teamName === "تیم نمونه الف") && !dir2.users.some((u) => u.id === off), "directory: active users with team names");
  assert.ok(dir2.roles.some((x) => x.slug === "salesperson") && dir2.teams.length === 1);
  assert.equal((await call(admin, "POST", "/announcements", { title: "", body: "y", audience: { mode: "all" } })).status, 400);
  assert.equal((await call(admin, "POST", "/announcements", { title: "عنوان", body: "", audience: { mode: "all" } })).status, 400);
  assert.equal((await call(admin, "POST", "/announcements", { title: "عنوان", body: "متن", audience: { mode: "users", userIds: [] } })).status, 400);
  assert.equal((await call(admin, "POST", "/announcements", { title: "عنوان", body: "متن", audience: { mode: "all" }, expiresAt: "2001-01-01T00:00:00Z" })).status, 400);
  const a1 = await call(admin, "POST", "/announcements", { title: "جلسه فوری فردا", body: "ساعت ۹ صبح جلسه است.\nحضور الزامی.", audience: { mode: "users", userIds: [e1, e2, off] } });
  assert.equal(a1.status, 201); assert.equal(a1.body.recipients, 2, "inactive user is not a recipient");
  const a2 = await call(admin, "POST", "/announcements", { title: "اعلام تیمی", body: "فقط تیم الف", audience: { mode: "teams", teamIds: [1] }, expiresAt: new Date(Date.now() + 3600e3).toISOString() });
  assert.equal(a2.body.recipients, 2);
  const a3 = await call(admin, "POST", "/announcements", { title: "نقش‌ها", body: "برای کارشناسان", audience: { mode: "roles", roles: ["salesperson"] } });
  assert.equal(a3.body.recipients, 3);
  const a4 = await call(admin, "POST", "/announcements", { title: "همه", body: "همه کاربران", audience: { mode: "all" } });
  assert.equal(a4.body.recipients, 7, "every active synthetic user");
  ok("composer: validation + audience (users / team / role / all) resolved to active users");

  // e3 only sees role + all; e1 sees plan news + announcements, one queue
  let q3 = (await call(e3, "GET", "/news/pending")).body.items.filter((x) => x.type === "announcement");
  assert.deepEqual(q3.map((x) => x.title), ["نقش‌ها", "همه"]);
  const q1 = (await call(e1, "GET", "/news/pending")).body.items;
  assert.ok(q1.some((x) => x.type === "announcement") && q1.some((x) => x.type.startsWith("plan_")), "shared queue");
  assert.ok(q1.every((x, i, a) => i === 0 || a[i - 1].createdAt <= x.createdAt));
  // admin (recipient of "all") sees ONLY the announcement, never plan popups
  const qa = (await call(admin, "GET", "/news/pending")).body.items; assert.ok(qa.length === 1 && qa[0].title === "همه");
  // ack
  assert.equal((await call(e3, "POST", "/news/ack", { type: "announcement", id: a3.body.id })).status, 200);
  assert.equal((await call(e3, "POST", "/news/ack", { type: "announcement", id: a1.body.id })).status, 404, "not a recipient");
  q3 = (await call(e3, "GET", "/news/pending")).body.items.filter((x) => x.type === "announcement"); assert.deepEqual(q3.map((x) => x.title), ["همه"]);
  ok("announcement popup: once per user until «متوجه شدم», recorded; shared queue with plan news; admins never get plan popups");

  // admin list: who acknowledged / not
  const list = (await call(admin, "GET", "/announcements")).body.items; const l3 = list.find((x) => x.id === a3.body.id);
  assert.equal(l3.total, 3); assert.equal(l3.acked, 1);
  const rec = (await call(admin, "GET", `/announcements/${a3.body.id}/recipients`)).body.recipients;
  assert.equal(rec.filter((x) => x.ackedAt).length, 1); assert.equal(rec.find((x) => x.ackedAt).userId, e3);
  ok("admin list: recipients with acknowledged / pending");

  // expiry + withdraw
  crmDb.prepare("UPDATE announcements SET expires_at=? WHERE id=?").run(new Date(Date.now() - 1000).toISOString(), a2.body.id);
  assert.ok(!(await call(e2, "GET", "/news/pending")).body.items.some((x) => x.title === "اعلام تیمی"), "expired is hidden");
  assert.equal((await call(admin, "POST", `/announcements/${a1.body.id}/withdraw`)).status, 200);
  assert.ok(!(await call(e2, "GET", "/news/pending")).body.items.some((x) => x.title === "جلسه فوری فردا"), "withdrawn is hidden");
  assert.equal((await call(e1, "POST", `/announcements/${a1.body.id}/withdraw`)).status, 403);
  ok("expiry and withdraw hide the popup");

  // plan news OFF again → plan events are not shown, announcements still are
  delFlag(news.PN_FLAG);
  assert.ok((await call(e1, "GET", "/news/pending")).body.items.every((x) => x.type === "announcement"));
  r = await patch(admin, { notes: "تغییر بدون پرچم" }); assert.equal(r.status, 200);
  assert.equal(queryRow("SELECT COUNT(*) c FROM plan_news_events WHERE after_json LIKE '%تغییر بدون پرچم%'").c, 0);
  ok("plan-news flag OFF → nothing recorded, nothing shown (announcements independent)");

  // additive migration marker
  assert.ok(queryRow("SELECT 1 x FROM schema_migrations WHERE version='t1113_plan_news_v1'"));
  for (const t of ["plan_news_events", "plan_news_acks", "announcements", "announcement_recipients"]) assert.ok(queryRow("SELECT 1 x FROM sqlite_master WHERE name=?", [t]), t);
  ok("additive tables + schema_migrations marker");
  console.log(`\nt1113 fixture: ${pass} groups passed`);
} finally { server.close(); }
process.exit(0);
