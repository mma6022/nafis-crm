// t1241 regression: Sarina (user 7, registrar, no salesperson_id) gets loan-file change/note notifications of every customer,
// only behind flag.registrar_loan_notifications_v1 and only for events created at/after the flag row's updated_at (switch-ON time).
// Runs on a throwaway copy of the masked fixture DB (CRM_DATABASE_PATH); never touches live data.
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
  const src = new DatabaseSync(process.env.MASKED_DB ?? "/workspace/t861/masked.db", { readOnly: true });
  src.exec("VACUUM INTO '" + dbFile.replaceAll("'", "''") + "'");
  src.close();
}
process.env.CRM_DATABASE_PATH = dbFile;
const { crmDb, queryRow, queryRows } = await import("../src/lib/crm-db.ts");
const { createSiteNotificationRouter } = await import("../src/lib/site-notifications.ts");
const { withNotificationActor } = await import("../src/lib/notification-actor-context.ts");

const FLAG = "flag.registrar_loan_notifications_v1";
const actors = {
  admin: { id: 1, role: "admin", salespersonId: null },
  registrar: { id: 7, role: "registrar", salespersonId: null }, // Sarina
  registrar2: { id: 4, role: "registrar", salespersonId: null }, // inactive registrar, activated in this throwaway copy only
  hasani: { id: 2, role: "salesperson", salespersonId: 3 },
  ghasemi: { id: 3, role: "salesperson", salespersonId: 4 },
};
crmDb.prepare("UPDATE users SET active=1 WHERE id=4").run();
function put(t, v) {
  for (const c of queryRows("PRAGMA table_info(" + t + ")")) if (c.notnull && !c.dflt_value && !c.pk && !(c.name in v))
    v[c.name] = /INT|REAL/.test(c.type) ? 1 : c.name.endsWith("_at") ? new Date().toISOString() : "synthetic";
  const k = Object.keys(v);
  return Number(crmDb.prepare("INSERT INTO " + t + "(" + k.join(",") + ") VALUES(" + k.map(() => "?").join(",") + ")").run(...k.map(x => v[x])).lastInsertRowid);
}
let passed = 0; const ok = m => { passed++; console.log("ok -", m); };
const { default: cookieParser } = await import("cookie-parser");
const app = express(); app.use(express.json()); app.use(cookieParser());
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
const settle = () => new Promise(r => setTimeout(r, 1700)); // list responses are cached 1.5 s per user
const isoNow = () => queryRow("SELECT strftime('%Y-%m-%dT%H:%M:%fZ','now') t").t;
const setFlag = (value, at = isoNow()) => crmDb.prepare("INSERT INTO call_queue_settings(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at").run(FLAG, value, at);
const loanTargets = b => b.items.filter(i => i.page === "loan-applications").map(i => i.target);
const ids = b => b.items.map(i => i.id).sort((a, b) => a - b);
try {
  assert.equal(queryRow("SELECT 1 FROM call_queue_settings WHERE key=?", [FLAG]), undefined, "flag absent by default");
  ok("flag.registrar_loan_notifications_v1 is absent by default");
  put("customers", { id: 990001, name: "مشتری آزمایشی یک", phone: "09100000001", salesperson_id: 3 });
  put("customers", { id: 990002, name: "مشتری آزمایشی دو", phone: "09100000002", salesperson_id: 4 });
  put("loan_applications", { id: 990010, customer_id: 990001, requested_amount: "600000", status: "reviewing", stage: "customer_documents_review" });
  put("loan_applications", { id: 990011, customer_id: 990002, requested_amount: "600000", status: "reviewing", stage: "customer_documents_review" });
  crmDb.exec("DELETE FROM site_notification_events");
  // OLD events (before the flag is switched on), made by other users
  withNotificationActor("user:2", () => crmDb.prepare("UPDATE loan_applications SET stage='collateral_upload' WHERE id=990010").run());
  withNotificationActor("user:1", () => crmDb.prepare("UPDATE loan_applications SET status='approved' WHERE id=990011").run());
  withNotificationActor("user:3", () => crmDb.prepare("UPDATE customers SET name='مشتری دو ویرایش' WHERE id=990002").run());
  const oldEvents = queryRows("SELECT id, resource_type FROM site_notification_events ORDER BY id");
  assert(oldEvents.filter(e => e.resource_type === "loan").length >= 2, "triggers recorded loan events");
  ok("loan change events are recorded by the triggers (" + oldEvents.length + " events)");
  const oldLoanIds = oldEvents.filter(e => e.resource_type === "loan").map(e => e.id);

  const expertsBefore = { h: ids(await get("hasani")), g: ids(await get("ghasemi")), a: ids(await get("admin")) };
  let reg = await get("registrar");
  assert.equal(loanTargets(reg).length, 0, "flag absent: Sarina sees no loan events of other experts");
  assert.equal(reg.pageCounts["/loan-applications"] ?? 0, 0);
  ok("flag OFF (absent): Sarina sees no loan-file notifications and her تسهیلات unread count is 0");
  setFlag("0");
  reg = await get("registrar");
  assert.equal(loanTargets(reg).length, 0, "flag '0': Sarina sees no loan events");
  ok("flag OFF ('0'): still no change for Sarina");
  setFlag("1", "2026-12-17 10:00:00"); // malformed (non-ISO) updated_at fails closed
  reg = await get("registrar");
  assert.equal(loanTargets(reg).length, 0, "malformed updated_at fails closed");
  ok("flag '1' with a non-ISO updated_at fails closed (no old events shown)");

  await settle();
  setFlag("1"); // switch ON: updated_at = cutoff
  const cutoff = queryRow("SELECT updated_at FROM call_queue_settings WHERE key=?", [FLAG]).updated_at;
  reg = await get("registrar");
  assert.equal(loanTargets(reg).length, 0, "flag ON: old loan events (before cutoff) stay hidden");
  assert.equal(reg.pageCounts["/loan-applications"] ?? 0, 0, "flag ON: unread count excludes old loan events");
  for (const id of oldLoanIds) {
    const rd = await fetch(base + "/" + id + "/read", { method: "POST", headers: { cookie: "crm_session=" + tokens.registrar, "Content-Type": "application/json" }, body: "{}" });
    assert.equal(rd.status, 404, "old loan event stays out of Sarina's scope");
  }
  ok("flag ON: loan notifications created before the switch-ON cutoff stay hidden for Sarina (list, unread count, read endpoint)");

  await settle();
  // NEW events after cutoff, by other users: stage change, note, status change, draft
  withNotificationActor("user:1", () => crmDb.prepare("UPDATE loan_applications SET stage='collateral_review' WHERE id=990010").run());
  withNotificationActor("user:27", () => put("loan_application_notes", { application_id: 990011, author_id: 27, author_name: "مدیر", text: "یادداشت تازه", client_id: "t1241-note2", content_hash: "t1241b", created_at: new Date().toISOString() }));
  withNotificationActor("user:3", () => crmDb.prepare("UPDATE loan_applications SET requested_amount='700000' WHERE id=990011").run());
  const newLoan = queryRows("SELECT id, created_at, kind FROM site_notification_events WHERE resource_type='loan' AND created_at>=?", [cutoff]);
  assert(newLoan.length >= 2, "new loan events recorded after cutoff");
  reg = await get("registrar");
  const t = loanTargets(reg);
  assert(t.some(x => x === "/loan-applications/990010"), "Sarina sees new loan change of salesperson 3's case");
  assert(t.some(x => x === "/loan-applications/990011"), "Sarina sees new loan change of salesperson 4's case");
  assert(reg.items.some(i => i.kind === "case-note" && i.target === "/loan-applications/990011?focus=notes"), "Sarina sees new loan note");
  assert.equal(reg.items.some(i => oldLoanIds.includes(i.id)), false, "old events still hidden");
  assert.equal(reg.pageCounts["/loan-applications"] ?? 0, reg.items.filter(i => i.page === "loan-applications" && !i.readAt).length, "unread count equals visible unread loan items");
  assert((reg.pageCounts["/loan-applications"] ?? 0) >= 2);
  ok("flag ON: Sarina sees new loan-file changes and notes made by others after the cutoff; unread count matches");
  const page = await get("registrar", "?page=loan-applications");
  assert(page.items.length >= 2 && page.items.every(i => i.page === "loan-applications") && page.items.every(i => !oldLoanIds.includes(i.id)));
  ok("flag ON: Sarina's «این صفحه» tab for تسهیلات lists only the new loan events");
  const rd = await fetch(base + "/" + newLoan[0].id + "/read", { method: "POST", headers: { cookie: "crm_session=" + tokens.registrar, "Content-Type": "application/json" }, body: "{}" });
  assert.equal(rd.status, 200, "Sarina can open a new loan notification");
  ok("flag ON: Sarina can open a new loan notification (read endpoint 200)");
  assert.equal(loanTargets(await get("registrar2")).length, 0, "another registrar (not user 7) gets no extra visibility");
  ok("flag ON: another registrar account (not Sarina, user 7) gets no extra loan visibility");

  const h = await get("hasani"), g = await get("ghasemi");
  assert(loanTargets(h).some(x => x.startsWith("/loan-applications/990010")));
  assert.equal(loanTargets(h).some(x => x.startsWith("/loan-applications/990011")), false, "salesperson 3 never sees salesperson 4 loan events");
  assert(loanTargets(g).some(x => x.startsWith("/loan-applications/990011")));
  assert.equal(loanTargets(g).some(x => x.startsWith("/loan-applications/990010")), false, "salesperson 4 never sees salesperson 3 loan events");
  ok("sales experts still see only their own customers' loan events (flag ON)");
  assert((await get("admin")).items.filter(i => i.page === "loan-applications").length >= 4);
  ok("admin still sees all loan events");

  await settle();
  setFlag("0");
  reg = await get("registrar");
  assert.equal(loanTargets(reg).length, 0, "switching OFF hides the extra loan events again immediately");
  ok("switching the flag OFF removes the extra loan visibility again (no restart)");
  setFlag("1");
  const expertsAfter = { h: ids(await get("hasani")), g: ids(await get("ghasemi")) };
  assert(expertsAfter.h.length >= expertsBefore.h.length && expertsAfter.g.length >= expertsBefore.g.length);
  ok("flag toggles do not change what sales experts see");
  console.log("# passed " + passed);
} finally { server.close(); rmSync(dir, { recursive: true, force: true }); }
