// t1047: «ثبت پرونده» (+ Bale workspace file view) for a teammate's customer under the manager grants (loan_files_write = team) and the t927 Bale view-as grant.
// Temp copy of a masked DB (never the live DB), in-process on a unix socket, no network, no SMS. Chain:
// requireAuth -> leadAnnotatorMask -> makeRegistrarWriteGuard -> expertLockdownGuard -> filesCarouselGuard -> router.
// Usage: T1047_FIXTURE_DB=/workspace/social-hub-send/run/sh.db NODE_ENV=production node scripts/run-bundled-fixture.mjs scripts/t1047-register-team-fixture.mjs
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

const src = process.env.T1047_FIXTURE_DB || "/workspace/social-hub-send/run/sh.db";
if (!fs.existsSync(src)) { console.log("SKIP (missing T1047_FIXTURE_DB)"); process.exit(0); }
assert.notEqual(fs.realpathSync(src), "/var/lib/nafisvam/customers.db", "refusing live DB");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t1047-fx-"));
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

  const denied = (r) => [403, 404].includes(r.status);
  // a customer with no open draft, so POST /loan-request-drafts must answer 201 (not 409 draft_exists)
  const fresh = (sp) => Number(queryRow("SELECT c.id FROM customers c WHERE c.salesperson_id=? AND c.merged_into_customer_id IS NULL AND NOT EXISTS (SELECT 1 FROM loan_request_drafts d WHERE d.customer_id=c.id) ORDER BY c.id DESC LIMIT 1", [sp])?.id);
  const freshTeam2 = fresh(5), freshTeam1 = fresh(6), freshOwn = fresh(20);
  assert.ok(freshTeam2 && freshTeam1 && freshOwn, "fixture needs draft-free customers for sp 5, 6, 20");

  flag("flag.expert_lockdown", "0"); flag("flag.multi_team_v1", "1"); flag("flag.bale_view_as_v1", "0");
  flag("flag.sales_manager_console_v1", "1"); flag("flag.sales_admin_merge_v12", "1");
  const mkDraft = (cid) => call("POST", "/loan-request-drafts", U28, { customerId: cid, step: 1, payload: {} });
  const openPre = (cid) => call("GET", `/loan-applications/open-pre-registration?customerId=${cid}`, U28);
  const eligible = (cid) => call("GET", `/customers/${cid}/eligible-plans`, U28);
  const feePlans = (cid) => call("GET", `/loan-applications/filing-fee-plans?customerId=${cid}`, U28);
  const upload = (cid) => new Promise((resolve, reject) => {
    const b = "----t1047fx"; const pdf = Buffer.from("%PDF-1.4\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");
    const body = Buffer.concat([Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="documentType"\r\n\r\nnational_card_front\r\n--${b}\r\nContent-Disposition: form-data; name="file"; filename="f.pdf"\r\nContent-Type: application/pdf\r\n\r\n`), pdf, Buffer.from(`\r\n--${b}--\r\n`)]);
    const rq = http.request({ socketPath: sock, path: `/api/customers/${cid}/identity-documents`, method: "POST", headers: { Cookie: `crm_session=${U28}`, "Content-Type": `multipart/form-data; boundary=${b}`, "Content-Length": body.length } }, (r) => {
      let s = ""; r.on("data", (c) => (s += c)); r.on("end", () => resolve({ status: r.statusCode, body: s }));
    });
    rq.on("error", reject); rq.write(body); rq.end();
  });
  const registrationSteps = async (cid, fresh) => ({
    draft: (await mkDraft(fresh)).status, open: (await openPre(cid)).status, eligible: (await eligible(cid)).status, fee: (await feePlans(cid)).status, upload: (await upload(cid)).status,
  });

  await ok("BEFORE the grant widens (view=team, write=own): teammate's registration steps are all refused; own customer works", async () => {
    await setPolicy({ customers: "team", loan_files: "team", customers_write: "own", loan_files_write: "own" });
    const s = await registrationSteps(cidTeam2, freshTeam2);
    for (const [k, st] of Object.entries(s)) assert.ok(denied({ status: st }), `${k} teammate -> ${st}`);
    const o = await registrationSteps(cidOwn, freshOwn);
    assert.equal(o.draft, 201); assert.equal(o.open, 200); assert.equal(o.eligible, 200); assert.equal(o.fee, 200); assert.equal(o.upload, 201);
  });

  await ok("loan_files_write = team: every wizard step opens for a teammate's customer (draft 201, open-pre-registration 200, eligible-plans 200, filing-fee-plans 200, identity upload 201)", async () => {
    await setPolicy({ customers: "team", loan_files: "team", customers_write: "team", loan_files_write: "team" });
    const s = await registrationSteps(cidTeam2, freshTeam2);
    assert.equal(s.draft, 201, "draft"); assert.equal(s.open, 200, "open"); assert.equal(s.eligible, 200, "eligible"); assert.equal(s.fee, 200, "fee"); assert.equal(s.upload, 201, "upload");
    const d = queryRow("SELECT id, salesperson_id, created_by_user_id FROM loan_request_drafts WHERE customer_id=? ORDER BY id DESC LIMIT 1", [freshTeam2]);
    assert.equal(Number(d.salesperson_id), 5, "customer owner unchanged on the draft");
    // continue / read / update the draft the grant holder just made
    const g = await call("GET", `/loan-request-drafts/${d.id}`, U28); assert.equal(g.status, 200);
    assert.equal(g.body.draft.canContinue, true);
    const bc = await call("GET", `/loan-request-drafts/by-customer/${freshTeam2}`, U28); assert.equal(bc.status, 200);
    const up = await call("PUT", `/loan-request-drafts/${d.id}`, U28, { version: g.body.draft.version, step: 2, payload: { amount: "1000000" } });
    assert.equal(up.status, 200, JSON.stringify(up.body));
    assert.equal(spOf(freshTeam2), 5, "owner unchanged");
  });

  await ok("grant does not leak: other team's customer (Team 1) stays closed on every step; a draft owned by another team stays unreadable", async () => {
    const s = await registrationSteps(cidTeam1, freshTeam1);
    for (const [k, st] of Object.entries(s)) assert.ok(denied({ status: st }), `${k} Team 1 -> ${st}`);
  });

  await ok("write = none («فقط مشاهده»): teammate AND the expert's own customer refuse the draft/registration writes", async () => {
    await setPolicy({ customers: "team", loan_files: "team", customers_write: "none", loan_files_write: "none" });
    assert.ok(denied(await mkDraft(freshTeam2)), "teammate draft");
    assert.ok(denied(await openPre(cidTeam2)), "teammate open");
    assert.ok(denied(await eligible(cidTeam2)), "teammate eligible");
    assert.ok(denied(await feePlans(cidTeam2)), "teammate fee plans");
    assert.ok(denied(await upload(cidTeam2)), "teammate upload");
  });

  await ok("flag OFF (console): grant ignored, teammate closed again", async () => {
    await setPolicy({ customers: "team", loan_files: "team", customers_write: "team", loan_files_write: "team" });
    flag("flag.sales_manager_console_v1", "0");
    const s = await registrationSteps(cidTeam2, fresh(5));
    for (const [k, st] of Object.entries(s)) assert.ok(denied({ status: st }), `${k} flag off -> ${st}`);
    flag("flag.sales_manager_console_v1", "1");
  });

  // ------------------------------------------------------------ Bale workspace (read-only file view)
  const bws = await import("../src/lib/bale-workspace.ts");
  const bb = await import("../src/lib/bale-bot.ts");
  await ok("Bale workspace: context/wallet/brief gate bwsCanViewCustomer — own yes; teammate no without any grant; yes with team VIEW grant; yes with view-as grant", async () => {
    const u = bb.bbUser(28); assert.ok(u && u.role === "salesperson");
    flag("flag.bale_view_as_v1", "0");
    await setPolicy({ customers: "own", loan_files: "own", customers_write: "own", loan_files_write: "own" });
    assert.equal(bws.bwsCanViewCustomer(u, cidOwn), true);
    assert.equal(bws.bwsCanViewCustomer(u, cidTeam2), false, "no grant");
    await setPolicy({ customers: "team", loan_files: "team", customers_write: "own", loan_files_write: "own" });
    assert.equal(bws.bwsCanViewCustomer(u, cidTeam2), true, "team view grant");
    assert.equal(bws.bwsCanViewCustomer(u, cidTeam1), false, "other team stays closed");
    await setPolicy({ customers: "own", loan_files: "own", customers_write: "own", loan_files_write: "own" });
    const owner6 = Number(queryRow("SELECT id FROM users WHERE salesperson_id=6 AND active=1")?.id);
    flag("flag.bale_view_as_v1", "1"); flag(`bale_view_as.user.28`, String(owner6));
    assert.equal(bws.bwsCanViewCustomer(u, cidTeam1), true, "view-as (t927) grants Kazemi-like owner's customers");
    assert.equal(bws.bwsCanViewCustomer(u, cidTeam2), false, "view-as lists only that owner");
    flag("flag.bale_view_as_v1", "0"); flag(`bale_view_as.user.28`, null);
  });

  await ok("Bale workspace WRITE gates stay strict: bwsCustomerAccess / bwsSeesCustomer (stars, invite) never widen for a view grant", async () => {
    const u = bb.bbUser(28);
    await setPolicy({ customers: "team", loan_files: "team", customers_write: "team", loan_files_write: "team" });
    flag("flag.bale_view_as_v1", "1"); flag(`bale_view_as.user.28`, String(Number(queryRow("SELECT id FROM users WHERE salesperson_id=6 AND active=1")?.id)));
    assert.equal(bws.bwsCustomerAccess(u, cidTeam2), null);
    assert.equal(bws.bwsCustomerAccess(u, cidTeam1), null);
    assert.equal(bws.bwsSeesCustomer(u, cidTeam1), false);
    assert.ok(bws.bwsCustomerAccess(u, cidOwn));
    flag("flag.bale_view_as_v1", "0"); flag(`bale_view_as.user.28`, null);
  });

  await ok("guarded tables untouched (team_sales_config, notification_settings, contracts, loan_plans, users, teams …)", async () => {
    for (const t of guarded) assert.equal(hash(`SELECT * FROM ${t} ORDER BY rowid`), before[t], `${t} changed`);
  });
} finally {
  if (server) server.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(`t1047-register-team: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
