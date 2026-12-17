// t1241 regression: loan-file change notifications must reach the registrar («کارشناس ثبت», role registrar, no salesperson_id).
// Runs on a throwaway schema-only DB (CRM_DATABASE_PATH); never touches live data.
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import express from "express";
import { createHmac } from "node:crypto";
import { once } from "node:events";

const dir = mkdtempSync(path.join(tmpdir(), "t1241-"));
const dbFile = path.join(dir, "schema.db");
{
  // Full current schema from a throwaway copy of the masked fixture DB (rows are synthetic inserts below).
  const src = new DatabaseSync(process.env.MASKED_DB ?? "/workspace/t861/masked.db", { readOnly: true });
  src.exec("VACUUM INTO '" + dbFile.replaceAll("'", "''") + "'");
  src.close();
}
process.env.CRM_DATABASE_PATH = dbFile;
const { crmDb, queryRow, queryRows } = await import("../src/lib/crm-db.ts");
const { createSiteNotificationRouter } = await import("../src/lib/site-notifications.ts");
const { withNotificationActor } = await import("../src/lib/notification-actor-context.ts");

const perms = role => queryRows("SELECT permission FROM role_permissions WHERE role_slug=?", [role]).map(r => r.permission);
const actors = {
  admin: { id: 1, role: "admin", permissions: [], customerScope: "all", salespersonId: null },
  // live shape: Sarina, registrar, salesperson_id NULL
  registrar: { id: 7, role: "registrar", permissions: perms("registrar"), customerScope: "all", salespersonId: null },
  hasani: { id: 2, role: "salesperson", permissions: perms("salesperson"), customerScope: "assigned", salespersonId: 3 },
  ghasemi: { id: 3, role: "salesperson", permissions: perms("salesperson"), customerScope: "assigned", salespersonId: 4 },
};
function put(t, v) {
  for (const c of queryRows("PRAGMA table_info(" + t + ")")) if (c.notnull && !c.dflt_value && !c.pk && !(c.name in v))
    v[c.name] = /INT|REAL/.test(c.type) ? 1 : c.name.endsWith("_at") ? new Date().toISOString() : "synthetic";
  const k = Object.keys(v);
  return Number(crmDb.prepare("INSERT INTO " + t + "(" + k.join(",") + ") VALUES(" + k.map(() => "?").join(",") + ")").run(...k.map(x => v[x])).lastInsertRowid);
}
let passed = 0; const ok = m => { passed++; console.log("ok -", m); };
const { default: cookieParser } = await import("cookie-parser");
const app = express(); app.use(express.json()); app.use(cookieParser());
// Real auth: one synthetic session per fixture actor (users already exist in the masked copy).
const tokens = {};
for (const [name, a] of Object.entries(actors)) {
  const u = queryRow("SELECT id, role, salesperson_id, active FROM users WHERE id=?", [a.id]);
  assert(u && u.role === a.role && (u.salesperson_id ?? null) === a.salespersonId && u.active === 1, "fixture user " + name + " matches live shape");
  const tok = "t1241-" + name; tokens[name] = tok;
  crmDb.prepare("INSERT INTO auth_sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)").run(createHmac("sha256", process.env.SESSION_SECRET).update(tok).digest("hex"), a.id, new Date(Date.now() + 3600e3).toISOString(), new Date().toISOString());
}
app.use("/api", createSiteNotificationRouter());
const server = app.listen(0, "127.0.0.1"); await once(server, "listening");
const base = "http://127.0.0.1:" + server.address().port + "/api/site-notifications";
const get = async (actor, suffix = "") => (await (await fetch(base + suffix, { headers: { cookie: "crm_session=" + tokens[actor] } })).json());
try {
  assert(actors.registrar.permissions.includes("loan_applications.view"), "registrar role has loan_applications.view");
  ok("registrar role carries loan_applications.view");
  put("customers", { id: 990001, name: "مشتری آزمایشی یک", phone: "09100000001", salesperson_id: 3 });
  put("customers", { id: 990002, name: "مشتری آزمایشی دو", phone: "09100000002", salesperson_id: 4 });
  put("loan_applications", { id: 990010, customer_id: 990001, requested_amount: "600000", status: "reviewing", stage: "customer_documents_review" });
  put("loan_applications", { id: 990011, customer_id: 990002, requested_amount: "600000", status: "reviewing", stage: "customer_documents_review" });
  crmDb.exec("DELETE FROM site_notification_events");
  // salesperson changes a loan file + adds a note; admin changes another expert's loan file
  withNotificationActor("user:2", () => crmDb.prepare("UPDATE loan_applications SET stage='collateral_upload' WHERE id=990010").run());
  withNotificationActor("user:2", () => put("loan_application_notes", { application_id: 990010, author_id: 2, author_name: "کارشناس", text: "یادداشت آزمون", client_id: "t1241-note", content_hash: "t1241", created_at: new Date().toISOString() }));
  withNotificationActor("user:1", () => crmDb.prepare("UPDATE loan_applications SET status='approved' WHERE id=990011").run());
  withNotificationActor("user:3", () => crmDb.prepare("UPDATE customers SET name='مشتری دو ویرایش' WHERE id=2").run());
  const stored = queryRows("SELECT resource_type, resource_id FROM site_notification_events ORDER BY id");
  assert(stored.filter(e => e.resource_type === "loan").length >= 2, "triggers recorded loan events");
  ok("loan change/note events are recorded by the triggers (" + stored.length + " events)");

  const reg = await get("registrar");
  const regLoan = reg.items.filter(i => i.page === "loan-applications");
  assert(regLoan.some(i => i.target === "/loan-applications/990010"), "registrar sees loan change of salesperson 3's case");
  assert(queryRow("SELECT 1 FROM loan_application_notes WHERE client_id='t1241-note'"), "note stored");
  // a note on a quiet case (separate actor/minute) must reach the registrar as a case-note
  withNotificationActor("user:27", () => put("loan_application_notes", { application_id: 990011, author_id: 27, author_name: "مدیر", text: "یادداشت دوم", client_id: "t1241-note2", content_hash: "t1241b", created_at: new Date().toISOString() }));
  await new Promise(r => setTimeout(r, 1700)); // list responses are cached 1.5 s per user
  const reg2 = await get("registrar");
  assert(reg2.items.some(i => i.kind === "case-note" && i.target === "/loan-applications/990011?focus=notes"), "registrar sees loan note");
  assert(regLoan.some(i => i.target === "/loan-applications/990011"), "registrar sees loan change of salesperson 4's case");
assert((reg.pageCounts["/loan-applications"] ?? reg.pageCounts["loan-applications"] ?? 0) >= 2, "registrar unread count includes loan events");
  ok("registrar (no salesperson_id) sees loan-file change and note notifications of every expert");
  const regPage = await get("registrar", "?page=loan-applications");
  assert(regPage.items.length >= 3 && regPage.items.every(i => i.page === "loan-applications"));
  ok("registrar «این صفحه» tab for تسهیلات lists the loan events");
  assert.equal(reg.items.some(i => i.page === "customers" && i.customerId === 990002), false, "registrar still does not get other generic (customer) rows");
  ok("non-loan generic rows keep the existing owner rule for the registrar");
  const loanEvent = regLoan[0];
  const rd = await fetch(base + "/" + loanEvent.id + "/read", { method: "POST", headers: { cookie: "crm_session=" + tokens.registrar, "Content-Type": "application/json" }, body: "{}" });
  assert.equal(rd.status, 200, "registrar can open/mark a loan notification read");
  ok("registrar can open a loan notification (read endpoint 200)");

  const h = await get("hasani"), g = await get("ghasemi");
  assert(h.items.some(i => i.target?.startsWith("/loan-applications/990010")));
  assert.equal(h.items.some(i => i.target?.startsWith("/loan-applications/990011")), false, "salesperson 3 never sees salesperson 4 loan events");
  assert(g.items.some(i => i.target?.startsWith("/loan-applications/990011")));
  assert.equal(g.items.some(i => i.target?.startsWith("/loan-applications/990010")), false, "salesperson 4 never sees salesperson 3 loan events");
  ok("sales experts still see only their own customers' loan events");
  assert((await get("admin")).items.filter(i => i.page === "loan-applications").length >= 3);
  ok("admin still sees all loan events");
  console.log("# passed " + passed);
} finally { server.close(); rmSync(dir, { recursive: true, force: true }); }
