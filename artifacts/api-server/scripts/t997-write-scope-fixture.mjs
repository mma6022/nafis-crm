// t997 (FSD-36): manager-granted WRITE scope on top of the t938 VIEW scope.
// «دسترسی کارشناس‌ها»: customers_write / loan_files_write = none | own | team | all (missing = own, capped by the view level).
// Full middleware chain on a temp copy of a masked DB (never the live DB):
// requireAuth -> leadAnnotatorMask -> makeRegistrarWriteGuard -> expertLockdownGuard -> filesCarouselGuard -> router.
// Usage: T997_FIXTURE_DB=/workspace/social-hub-send/run/sh.db NODE_ENV=production node scripts/run-bundled-fixture.mjs scripts/t997-write-scope-fixture.mjs
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";

globalThis.__DatabaseSync = DatabaseSync;
globalThis.fetch = async () => { throw new Error("no network in fixture"); };

const src = process.env.T997_FIXTURE_DB || "/workspace/social-hub-send/run/sh.db";
if (!fs.existsSync(src)) { console.log("SKIP (missing T997_FIXTURE_DB)"); process.exit(0); }
assert.notEqual(fs.realpathSync(src), "/var/lib/nafisvam/customers.db", "refusing live DB");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t997-fx-"));
const dbPath = path.join(dir, "crm.db");
fs.copyFileSync(src, dbPath);
fs.chmodSync(dbPath, 0o600);

for (const k of Object.keys(process.env)) {
  if (/IPPANEL|TELEGRAM|SMS|RELAY|BALE|OPENAI|DEEPSEEK|KAVENEGAR|VOIP|ISSABEL/i.test(k)) delete process.env[k];
}
const SECRET = `fixture-only-${crypto.randomBytes(8).toString("hex")}-not-a-real-secret-0123456789`;
Object.assign(process.env, {
  CRM_DATABASE_PATH: dbPath,
  NODE_ENV: "production",
  LOG_LEVEL: "warn",
  SESSION_SECRET: SECRET,
  SMS_DISABLED: "1",
  AI_INTEGRATIONS_OPENAI_BASE_URL: "http://127.0.0.1:9",
  AI_INTEGRATIONS_OPENAI_API_KEY: "fixture-placeholder",
});

let passed = 0, failed = 0;
const ok = async (name, fn) => {
  try { await fn(); passed++; console.log("ok -", name); }
  catch (e) { failed++; console.log("not ok -", name, "::", String(e?.message || e), "\n   ", String(e?.stack || "").split("\n").slice(1, 4).join(" | ")); }
};

let server;
try {
  const db = await import("../src/lib/crm-db.ts");
  const { queryRow, queryRows, execute } = db;
  const express = (await import("express")).default;
  const cookieParser = (await import("cookie-parser")).default;
  const { requireAuth } = await import("../src/lib/auth.ts");
  const { leadAnnotatorMask } = await import("../src/lib/lead-annotator-mask.ts");
  const { makeRegistrarWriteGuard } = await import("../src/lib/registrar-view.ts");
  const { expertLockdownGuard } = await import("../src/lib/expert-lockdown.ts");
  const { filesCarouselGuard } = await import("../src/lib/files-carousel.ts");
  const smcScope = await import("../src/lib/smc-access-scope.ts");
  const seg = await import("../src/lib/customer-segments.ts");
  const router = (await import("../src/routes/index.ts")).default;

  const app = express();
  app.use(express.json({ limit: "2mb" }));
  app.use(cookieParser());
  app.use("/api", requireAuth, leadAnnotatorMask, makeRegistrarWriteGuard(() => db.crmDb), expertLockdownGuard, filesCarouselGuard, router);

  const sock = path.join(dir, "api.sock");
  server = app.listen(sock);
  await once(server, "listening");

  const call = (method, p, tok, body) => new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const rq = http.request({
      socketPath: sock,
      path: "/api" + p,
      method,
      headers: {
        Cookie: `crm_session=${tok}`,
        ...(data ? { "Content-Type": "application/json", "Content-Length": data.length } : {}),
      },
    }, (r) => {
      let s = "";
      r.on("data", (c) => (s += c));
      r.on("end", () => { let j = null; try { j = JSON.parse(s); } catch { j = s; } resolve({ status: r.statusCode, body: j }); });
    });
    rq.on("error", reject);
    if (data) rq.write(data);
    rq.end();
  });

  const session = (uid) => {
    const t = crypto.randomBytes(24).toString("base64url");
    const h = crypto.createHmac("sha256", SECRET).update(t).digest("hex");
    const now = new Date();
    execute("INSERT INTO auth_sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)", [
      h, uid, new Date(+now + 864e5).toISOString(), now.toISOString(),
    ]);
    return t;
  };
  const flag = (k, v) => v == null
    ? execute("DELETE FROM call_queue_settings WHERE key=?", [k])
    : execute("INSERT INTO call_queue_settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [k, v]);

  const ADMIN = session(1);
  const U28 = session(28); // sp=20, Team 2 (with sp=5)
  const spOf = (cid) => Number(queryRow("SELECT salesperson_id sp FROM customers WHERE id=?", [cid])?.sp);
  const hash = (sql) => { try { return crypto.createHash("sha256").update(JSON.stringify(queryRows(sql))).digest("hex"); } catch { return "absent"; } };
  const guarded = ["team_sales_config", "notification_settings", "contracts", "loan_plans", "contract_templates", "users", "sales_teams", "sales_team_members"];
  const before = Object.fromEntries(guarded.map((t) => [t, hash(`SELECT * FROM ${t} ORDER BY rowid`)]));

  const cust = (sp) => Number(queryRow("SELECT id FROM customers WHERE salesperson_id=? AND merged_into_customer_id IS NULL ORDER BY id DESC LIMIT 1", [sp])?.id);
  const cidOwn = cust(20), cidOwn2 = Number(queryRow("SELECT id FROM customers WHERE salesperson_id=20 AND merged_into_customer_id IS NULL ORDER BY id DESC LIMIT 1 OFFSET 1")?.id);
  const cidTeam2 = cust(5), cidTeam1 = cust(6);
  const appOf = (sp) => queryRow("SELECT la.id, la.customer_id FROM loan_applications la JOIN customers c ON c.id=la.customer_id WHERE la.deleted_at IS NULL AND c.merged_into_customer_id IS NULL AND c.salesperson_id=? ORDER BY la.id DESC LIMIT 1", [sp]);
  const appOwn = appOf(20), appTeam2 = appOf(5), appTeam1 = appOf(6);
  assert.ok(cidOwn && cidOwn2 && cidTeam2 && cidTeam1, "fixture needs customers across sp 20, 5, 6");
  assert.ok(appOwn && appTeam2 && appTeam1, "fixture needs loan_applications across sp 20, 5, 6");

  flag("flag.expert_lockdown", "0"); // live has expert_lockdown OFF since 28 Nov; one test below turns it on
  flag("flag.multi_team_v1", "1");
  flag("flag.daily_customer_inline_v1", "1");
  flag("flag.sales_fixes_480000", null);
  flag("flag.bale_view_as_v1", "0");

  const setPolicy = async (p) => {
    const st = await call("GET", "/sales-admin/state", ADMIN);
    assert.equal(st.status, 200);
    const d = structuredClone(st.body.docs.access);
    d.policies.e20 = p;
    let r = await call("PUT", "/sales-admin/drafts/access", ADMIN, { doc: d, baseVersion: st.body.meta.access.version, changes: 1 });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    r = await call("POST", "/sales-admin/apply", ADMIN, { sections: ["access"] });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    return (await call("GET", "/sales-admin/state", ADMIN)).body.docs.access.policies.e20;
  };
  let n = 0;
  const patch = (cid, tok = U28) => call("PATCH", `/customers/${cid}`, tok, { description: `t997 fixture ${++n}` });
  const note = (cid, tok = U28) => call("POST", `/daily-customer-inline/customers/${cid}/notes`, tok, { body: `t997 note ${++n}` });
  const denied = (r) => [403, 404].includes(r.status);
  const detail = async (cid, tok = U28) => { const r = await call("GET", `/customers/${cid}`, tok); return r; };

  await ok("flag OFF: own customer editable (canEdit=true, access=own); teammate closed for read and write", async () => {
    flag("flag.sales_manager_console_v1", "0"); flag("flag.sales_admin_merge_v12", "0");
    const d = await detail(cidOwn);
    assert.equal(d.status, 200, JSON.stringify(d.body));
    assert.equal(d.body.canEdit, true); assert.equal(d.body.access, "own");
    const po = await patch(cidOwn); assert.equal(po.status, 200, JSON.stringify(po.body));
    assert.ok(denied(await patch(cidTeam2)));
    assert.ok(denied(await note(cidTeam2)));
  });

  flag("flag.sales_manager_console_v1", "1"); flag("flag.sales_admin_merge_v12", "1");

  await ok("view=team, write key missing → default own: teammate opens read-only (canEdit=false), every write refused; own still editable", async () => {
    const st = await call("GET", "/sales-admin/state", ADMIN);
    const d = structuredClone(st.body.docs.access); d.policies.e20 = { customers: "team", loan_files: "team" };
    // write the raw doc (no write keys) straight into smc_settings to prove the "missing = own" default
    execute("UPDATE smc_settings SET payload_json=? WHERE section='access'", [JSON.stringify(d)]);
    const t = await detail(cidTeam2);
    assert.equal(t.status, 200, JSON.stringify(t.body));
    assert.equal(t.body.canEdit, false); assert.equal(t.body.access, "view");
    assert.ok(denied(await patch(cidTeam2)), "PATCH teammate");
    assert.ok(denied(await note(cidTeam2)), "DCI note teammate");
    const pc = await call("POST", "/calls", U28, { customerId: cidTeam2, subject: "t997", expertNotes: "یادداشت آزمایشی تماس t997", call_result: "answered" }); assert.ok(denied(pc), `POST /calls teammate ${pc.status} ${JSON.stringify(pc.body)}`);
    const b = await call("GET", `/daily-customer-inline/customers/${cidTeam2}`, U28);
    assert.equal(b.status, 200); assert.equal(b.body.access, "view"); assert.equal(b.body.canEdit, false);
    const o = await detail(cidOwn);
    assert.equal(o.body.canEdit, true); assert.equal(o.body.access, "own");
    assert.equal((await patch(cidOwn)).status, 200);
    const la = await call("GET", `/loan-applications/${appTeam2.id}`, U28);
    assert.equal(la.status, 200); assert.equal(la.body.canEdit, false);
  });

  await ok("apply normalises the doc: missing write keys are stored as own; write above view is capped", async () => {
    let p = await setPolicy({ customers: "team", loan_files: "own" });
    assert.equal(p.customers_write, "own"); assert.equal(p.loan_files_write, "own");
    p = await setPolicy({ customers: "team", loan_files: "own", customers_write: "all", loan_files_write: "team" });
    assert.equal(p.customers_write, "team", "capped by view=team"); assert.equal(p.loan_files_write, "own", "capped by view=own");
  });

  await ok("view=team, write=team: teammate editable (canEdit=true, access=edit), PATCH + note succeed; Team 1 stays closed", async () => {
    await setPolicy({ customers: "team", loan_files: "team", customers_write: "team", loan_files_write: "team" });
    const t = await detail(cidTeam2);
    assert.equal(t.body.canEdit, true); assert.equal(t.body.access, "edit");
    const pr = await patch(cidTeam2); assert.equal(pr.status, 200, JSON.stringify(pr.body));
    assert.equal(spOf(cidTeam2), 5, "owner unchanged");
    const nr = await note(cidTeam2); assert.ok([200, 201].includes(nr.status), JSON.stringify(nr.body));
    const b = await call("GET", `/daily-customer-inline/customers/${cidTeam2}`, U28);
    assert.equal(b.body.access, "edit"); assert.equal(b.body.canEdit, true); assert.equal(b.body.canPromote, false);
    const pc = await call("POST", "/calls", U28, { customerId: cidTeam2, subject: "t997", expertNotes: "یادداشت تماس هم‌تیمی t997", call_result: "answered" });
    assert.ok([200, 201].includes(pc.status), `POST /calls teammate ${pc.status} ${JSON.stringify(pc.body)}`);
    assert.ok(denied(await call("POST", "/calls", U28, { customerId: cidTeam1, subject: "t997", expertNotes: "یادداشت آزمایشی تماس t997", call_result: "answered" })), "Team 1 call");
    assert.ok(denied(await patch(cidTeam1)), "Team 1 PATCH");
    assert.ok(denied(await note(cidTeam1)), "Team 1 note");
    const la = await call("GET", `/loan-applications/${appTeam2.id}`, U28);
    assert.equal(la.status, 200); assert.equal(la.body.canEdit, true);
  });

  await ok("transfer / delete never widen: DELETE and owner change on a teammate refused even with write=team", async () => {
    assert.ok(denied(await call("DELETE", `/customers/${cidTeam2}`, U28)));
    assert.ok(queryRow("SELECT 1 x FROM customers WHERE id=? AND merged_into_customer_id IS NULL", [cidTeam2]), "still there");
    const r = await call("PATCH", `/customers/${cidTeam2}`, U28, { salespersonId: 20 });
    assert.equal(spOf(cidTeam2), 5, `owner must not move (status ${r.status})`);
  });

  await ok("view=all, write=all: Team 1 customer editable", async () => {
    await setPolicy({ customers: "all", loan_files: "all", customers_write: "all", loan_files_write: "all" });
    const t = await detail(cidTeam1);
    assert.equal(t.status, 200); assert.equal(t.body.canEdit, true);
    assert.equal((await patch(cidTeam1)).status, 200);
    assert.equal(spOf(cidTeam1), 6);
  });

  await ok("write=none («فقط مشاهده»): even own customer is read-only; all writes refused; reads still work", async () => {
    await setPolicy({ customers: "team", loan_files: "team", customers_write: "none", loan_files_write: "none" });
    const o = await detail(cidOwn);
    assert.equal(o.status, 200); assert.equal(o.body.canEdit, false); assert.equal(o.body.access, "view");
    assert.ok(denied(await patch(cidOwn)), "PATCH own");
    assert.ok(denied(await note(cidOwn)), "note own");
    assert.ok(denied(await call("DELETE", `/customers/${cidOwn2}`, U28)), "DELETE own");
    const b = await call("GET", `/daily-customer-inline/customers/${cidOwn}`, U28);
    assert.equal(b.status, 200); assert.equal(b.body.access, "view"); assert.equal(b.body.canEdit, false);
    const la = await call("GET", `/loan-applications/${appOwn.id}`, U28);
    assert.equal(la.status, 200); assert.equal(la.body.canEdit, false);
    assert.ok(denied(await call("POST", `/customers/${cidOwn}/wallet/share-links`, U28, { amountToman: 1000 })), "wallet write");
    assert.equal((await call("GET", `/customers/${cidOwn}/wallet`, U28)).status, 200, "wallet read");
  });

  await ok("inbound-call note (hole from the analysis): view-only expert can no longer save a note on a teammate's inbound call", async () => {
    await setPolicy({ customers: "team", loan_files: "team", customers_write: "own", loan_files_write: "own" });
    let ev = queryRow("SELECT e.id FROM voip_after_call_events e JOIN customers c ON c.id=e.customer_id WHERE c.salesperson_id=5 AND lower(e.direction) IN ('incoming','inbound') ORDER BY e.id DESC LIMIT 1");
    if (!ev) {
      const cols = queryRows("PRAGMA table_info(voip_after_call_events)").filter((c) => c.notnull && c.dflt_value == null && c.name !== "id");
      const vals = { customer_id: cidTeam2, direction: "incoming" };
      const names = cols.map((c) => c.name); for (const k of Object.keys(vals)) if (!names.includes(k)) names.push(k);
      execute(`INSERT INTO voip_after_call_events(${names.join(",")}) VALUES(${names.map(() => "?").join(",")})`,
        names.map((k) => vals[k] ?? (/_at$/.test(k) ? new Date().toISOString() : /type|text|status|key|id$/.test(k) ? (k.endsWith("_id") ? 0 : "x") : 0)));
      ev = queryRow("SELECT id FROM voip_after_call_events WHERE customer_id=? ORDER BY id DESC LIMIT 1", [cidTeam2]);
    }
    const r = await call("POST", `/daily-customer-inline/inbounds/${ev.id}/note`, U28, { body: "t997 inbound" });
    assert.equal(r.status, 403, JSON.stringify(r.body));
    await setPolicy({ customers: "team", loan_files: "team", customers_write: "team", loan_files_write: "team" });
    const r2 = await call("POST", `/daily-customer-inline/inbounds/${ev.id}/note`, U28, { body: "t997 inbound ok" });
    assert.ok([200, 201].includes(r2.status), JSON.stringify(r2.body));
  });

  await ok("expert_lockdown ON: write=none answers «فقط مشاهده» 403; write=team still lets the teammate edit (same as the view grant)", async () => {
    flag("flag.expert_lockdown", "1");
    try {
      await setPolicy({ customers: "team", loan_files: "team", customers_write: "none", loan_files_write: "none" });
      const r = await patch(cidOwn);
      assert.equal(r.status, 403); assert.equal(r.body.error, "expert_lockdown_customer"); assert.match(r.body.message, /فقط مشاهده/);
      await setPolicy({ customers: "team", loan_files: "team", customers_write: "team", loan_files_write: "team" });
      assert.equal((await patch(cidTeam2)).status, 200);
      assert.ok(denied(await patch(cidTeam1)));
    } finally { flag("flag.expert_lockdown", "0"); }
  });

  await ok("«دسترسی این صفحه» (page access) step 3 writes the same write level into «مدیریت فروش» (capped by view) and reads it back", async () => {
    flag("flag.page_access_v1", "1");
    const ver = async () => (await call("GET", "/page-access/pages/customers/subjects", ADMIN)).body.version;
    let r = await call("POST", "/page-access/pages/customers/grants", ADMIN, { subjectKind: "user", userIds: [28], level: "view", scope: "team", scopeWrite: "team", baseVersion: await ver() });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    let pol = (await call("GET", "/sales-admin/state", ADMIN)).body.docs.access.policies.e20;
    assert.equal(pol.customers, "team"); assert.equal(pol.customers_write, "team");
    let subj = (await call("GET", "/page-access/pages/customers/subjects", ADMIN)).body.users.find((u) => u.id === 28);
    assert.equal(subj.scope, "team"); assert.equal(subj.scopeWrite, "team");
    r = await call("POST", "/page-access/pages/customers/grants", ADMIN, { subjectKind: "user", userIds: [28], level: "view", scope: "own", scopeWrite: "all", baseVersion: await ver() });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    pol = (await call("GET", "/sales-admin/state", ADMIN)).body.docs.access.policies.e20;
    assert.equal(pol.customers, "own"); assert.equal(pol.customers_write, "own", "write capped by view=own");
    r = await call("POST", "/page-access/pages/customers/grants", ADMIN, { subjectKind: "user", userIds: [28], level: "view", scope: "team", scopeWrite: "none", baseVersion: await ver() });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    pol = (await call("GET", "/sales-admin/state", ADMIN)).body.docs.access.policies.e20;
    assert.equal(pol.customers_write, "none");
    assert.ok(denied(await patch(cidOwn)), "page-access none → own PATCH refused");
    const audit = queryRow("SELECT summary_fa FROM smc_audit WHERE section='access' ORDER BY id DESC LIMIT 1");
    assert.match(audit.summary_fa, /دسترسی این صفحه/);
  });

  await ok("admin is unaffected (canEdit=true everywhere); helpers return null for admin and for user 29", async () => {
    const a = await detail(cidTeam1, ADMIN);
    assert.equal(a.status, 200); assert.equal(a.body.canEdit, true);
    assert.equal(smcScope.smcCanEditCustomer({ id: 1, role: "admin", salespersonId: null, customerScope: "all" }, cidTeam1), null);
    const fake29 = { id: 29, role: "salesperson", salespersonId: 99, customerScope: "assigned" };
    assert.equal(smcScope.smcCanEditCustomer(fake29, cidTeam1), null);
    assert.equal(smcScope.smcWriteLevel(fake29, "customers"), null);
  });

  await ok("flag OFF again: write keys are ignored (teammate closed, own editable)", async () => {
    flag("flag.sales_manager_console_v1", "0"); flag("flag.sales_admin_merge_v12", "0");
    assert.ok(denied(await patch(cidTeam2)));
    assert.equal((await patch(cidOwn)).status, 200);
    flag("flag.sales_manager_console_v1", "1"); flag("flag.sales_admin_merge_v12", "1");
  });

  await ok("guarded tables untouched (team_sales_config, contracts, loan_plans, users, teams …)", async () => {
    for (const t of guarded) assert.equal(hash(`SELECT * FROM ${t} ORDER BY rowid`), before[t], `${t} changed`);
  });
} finally {
  if (server) server.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(`t997-write-scope: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
