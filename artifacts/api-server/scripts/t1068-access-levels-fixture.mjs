// t1068: per-expert ACCESS LEVEL (read | write | edit) on cases the expert does not own, on top of the t997 write reach.
// «دسترسی کارشناس‌ها»: customers_level / loan_files_level. Missing level = legacy grant = edit on team|all (nothing changes before a manager picks one).
// Full middleware chain on a temp copy of a masked DB (never the live DB):
// requireAuth -> leadAnnotatorMask -> makeRegistrarWriteGuard -> smcAccessLevelGuard -> expertLockdownGuard -> filesCarouselGuard -> router.
// Usage: T1068_FIXTURE_DB=/workspace/social-hub-send/run/sh.db NODE_ENV=production node scripts/run-bundled-fixture.mjs scripts/t1068-access-levels-fixture.mjs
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

const src = process.env.T1068_FIXTURE_DB || "/workspace/social-hub-send/run/sh.db";
if (!fs.existsSync(src)) { console.log("SKIP (missing T1068_FIXTURE_DB)"); process.exit(0); }
assert.notEqual(fs.realpathSync(src), "/var/lib/nafisvam/customers.db", "refusing live DB");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t1068-fx-"));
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
  const { smcAccessLevelGuard } = await import("../src/lib/smc-access-level-guard.ts");
  const { filesCarouselGuard } = await import("../src/lib/files-carousel.ts");
  const smcScope = await import("../src/lib/smc-access-scope.ts");
  const seg = await import("../src/lib/customer-segments.ts");
  const router = (await import("../src/routes/index.ts")).default;

  const app = express();
  app.use(express.json({ limit: "2mb" }));
  app.use(cookieParser());
  app.use("/api", requireAuth, leadAnnotatorMask, makeRegistrarWriteGuard(() => db.crmDb), smcAccessLevelGuard, expertLockdownGuard, filesCarouselGuard, router);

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
  // A policy stored raw (as a pre-normalisation / hand-edited doc would be): bypasses normalizeAccessDoc so the guard itself is what the 403 tests exercise.
  const setRaw = (p) => {
    const d = JSON.parse(queryRow("SELECT payload_json p FROM smc_settings WHERE section='access'").p);
    d.policies.e20 = p;
    execute("UPDATE smc_settings SET payload_json=? WHERE section='access'", [JSON.stringify(d)]);
    return rawAccess().policies.e20;
  };
  let n = 0;
  const patch = (cid, tok = U28) => call("PATCH", `/customers/${cid}`, tok, { description: `t997 fixture ${++n}` });
  const note = (cid, tok = U28) => call("POST", `/daily-customer-inline/customers/${cid}/notes`, tok, { body: `t997 note ${++n}` });
  const denied = (r) => [403, 404].includes(r.status);
  const detail = async (cid, tok = U28) => { const r = await call("GET", `/customers/${cid}`, tok); return r; };

  const lvl = (extra = {}) => ({ customers: "team", loan_files: "team", customers_write: "team", loan_files_write: "team", ...extra });
  const ACC = "smc_access_level";
  const is403lvl = (r, level, need) => { assert.equal(r.status, 403, JSON.stringify(r.body)); assert.equal(r.body.error, ACC); if (level) assert.equal(r.body.level, level); if (need) assert.equal(r.body.need, need); assert.ok(r.body.message); };
  const callBody = (cid) => ({ customerId: cid, subject: "t1068", expertNotes: "یادداشت تماس t1068", call_result: "answered" });
  const remind = (cid, tok = U28) => call("POST", "/reminders", tok, { customerId: cid, remindAt: new Date(Date.now() + 2 * 864e5).toISOString(), note: "t1068" });
  const rawAccess = () => JSON.parse(queryRow("SELECT payload_json p FROM smc_settings WHERE section='access'").p);

  flag("flag.sales_manager_console_v1", "1"); flag("flag.sales_admin_merge_v12", "1");

  await ok("pure helpers: effectiveAccessLevel + request classification (write-class vs edit-class, fail closed)", async () => {
    assert.equal(smcScope.effectiveAccessLevel("team", undefined), "edit", "legacy team grant = edit");
    assert.equal(smcScope.effectiveAccessLevel("all", "bogus"), "edit");
    assert.equal(smcScope.effectiveAccessLevel("team", "read"), "read");
    assert.equal(smcScope.effectiveAccessLevel("team", "write"), "write");
    assert.equal(smcScope.effectiveAccessLevel("own", "edit"), "read", "reach own never widens");
    assert.equal(smcScope.effectiveAccessLevel("none", "edit"), "read");
    assert.equal(smcScope.smcNeedFor("GET", "/customers/1"), null);
    for (const [m, p] of [["POST", "/calls"], ["POST", "/voip/calls"], ["POST", "/calls/5/report"], ["POST", "/reminders"], ["POST", "/daily-customer-inline/customers/9/notes"], ["POST", "/social-hub/customers/9/send"], ["POST", "/consult-tags/customers/9/tags"], ["POST", "/loan-applications/9/notes"]])
      assert.equal(smcScope.smcNeedFor(m, p), "write", `${m} ${p}`);
    for (const [m, p] of [["PATCH", "/customers/1"], ["DELETE", "/customers/1"], ["POST", "/customers/1/credit-checks"], ["PATCH", "/loan-applications/3"], ["POST", "/loan-applications/3/documents"], ["PUT", "/consult-tags/customers/9"], ["PATCH", "/customers/1/tags"], ["POST", "/anything/new"]])
      assert.equal(smcScope.smcNeedFor(m, p), "edit", `${m} ${p}`);
  });

  await ok("LEGACY grant (no level stored, reach team): nothing changes — level resolves to edit; PATCH + note + call on a teammate all succeed", async () => {
    const st = await call("GET", "/sales-admin/state", ADMIN);
    const d = structuredClone(st.body.docs.access); d.policies.e20 = lvl();
    execute("UPDATE smc_settings SET payload_json=? WHERE section='access'", [JSON.stringify(d)]);
    assert.equal(rawAccess().policies.e20.customers_level, undefined, "no level key stored");
    assert.equal(smcScope.smcAccessLevel({ id: 28, role: "salesperson", salespersonId: 20, customerScope: "assigned" }, "customers"), "edit");
    assert.equal((await patch(cidTeam2)).status, 200);
    assert.ok([200, 201].includes((await note(cidTeam2)).status));
    assert.ok([200, 201].includes((await call("POST", "/calls", U28, callBody(cidTeam2))).status));
    const t = await detail(cidTeam2);
    assert.equal(t.body.canEdit, true); assert.equal(t.body.level, "edit"); assert.equal(t.body.canEditFields, true);
  });

  await ok("apply keeps a stored level only while the reach covers others; own/none reach drops it; invalid level is refused (422); legacy doc stays legacy", async () => {
    let p = await setPolicy(lvl({ customers_level: "write", loan_files_level: "edit" }));
    assert.equal(p.customers_level, "write"); assert.equal(p.loan_files_level, "edit");
    p = await setPolicy({ customers: "team", loan_files: "team", customers_write: "own", loan_files_write: "none", customers_level: "edit", loan_files_level: "edit" });
    assert.equal(p.customers_level, undefined, "reach own → level dropped"); assert.equal(p.loan_files_level, undefined, "reach none → level dropped");
    p = await setPolicy(lvl());
    assert.equal(p.customers_level, undefined, "legacy shape round-trips without a level (additive, no migration)");
    const st = await call("GET", "/sales-admin/state", ADMIN);
    const d = structuredClone(st.body.docs.access); d.policies.e20 = lvl({ customers_level: "superuser" });
    const r = await call("PUT", "/sales-admin/drafts/access", ADMIN, { doc: d, baseVersion: st.body.meta.access.version, changes: 1 });
    const ap = r.status === 200 ? await call("POST", "/sales-admin/apply", ADMIN, { sections: ["access"] }) : r;
    assert.ok(ap.status >= 400 && ap.status < 500, `bogus level must be refused: ${ap.status} ${JSON.stringify(ap.body).slice(0, 200)}`);
  });

  await ok("level READ on a teammate: every write answers 403 smc_access_level (PATCH, note, call, reminder, tags, credit, delete); reads and own cases are untouched", async () => {
    setRaw(lvl({ customers_level: "read", loan_files_level: "read" }));
    const before = queryRow("SELECT description d FROM customers WHERE id=?", [cidTeam2]);
    is403lvl(await patch(cidTeam2), "read", "edit");
    is403lvl(await note(cidTeam2), "read", "write");
    is403lvl(await call("POST", "/calls", U28, callBody(cidTeam2)), "read", "write");
    is403lvl(await remind(cidTeam2), "read", "write");
    is403lvl(await call("PATCH", `/customers/${cidTeam2}/tags`, U28, { tagIds: [] }), "read", "edit");
    is403lvl(await call("POST", `/customers/${cidTeam2}/credit-checks`, U28, {}), "read", "edit");
    is403lvl(await call("DELETE", `/customers/${cidTeam2}`, U28), "read", "edit");
    is403lvl(await call("POST", `/loan-applications/${appTeam2.id}/documents`, U28, {}), "read", "edit");
    is403lvl(await call("PATCH", `/loan-applications/${appTeam2.id}`, U28, { notes: "x" }), "read", "edit");
    assert.deepEqual(queryRow("SELECT description d FROM customers WHERE id=?", [cidTeam2]), before, "teammate row untouched");
    assert.equal(spOf(cidTeam2), 5);
    const t = await detail(cidTeam2);
    assert.equal(t.status, 200); assert.equal(t.body.canEdit, false); assert.equal(t.body.level, "read"); assert.equal(t.body.access, "view");
    const dci = await call("GET", `/daily-customer-inline/customers/${cidTeam2}`, U28);
    assert.equal(dci.status, 200); assert.equal(dci.body.canEdit, false, "notes box closed at level read");
    assert.equal(dci.body.level, "read"); assert.equal(dci.body.canEditFields, false);
    const la = await call("GET", `/loan-applications/${appTeam2.id}`, U28);
    assert.equal(la.status, 200); assert.equal(la.body.canEdit, false);
    assert.equal((await patch(cidOwn)).status, 200, "own PATCH");
    assert.ok([200, 201].includes((await note(cidOwn)).status), "own note");
    assert.ok([200, 201].includes((await call("POST", "/calls", U28, callBody(cidOwn))).status), "own call");
    assert.ok(denied(await patch(cidTeam1)), "Team 1 stays closed");
  });

  await ok("level WRITE on a teammate: notes, call logs, reminders pass the guard; PATCH / tags / credit / delete / loan-file changes answer 403 (need edit)", async () => {
    await setPolicy(lvl({ customers_level: "write", loan_files_level: "write" }));
    const r1 = await note(cidTeam2); assert.ok([200, 201].includes(r1.status), JSON.stringify(r1.body));
    const r2 = await call("POST", "/calls", U28, callBody(cidTeam2)); assert.ok([200, 201].includes(r2.status), `${r2.status} ${JSON.stringify(r2.body)}`);
    const r3 = await remind(cidTeam2); assert.notEqual(r3.body?.error, ACC, `reminder must pass the level guard (${r3.status} ${JSON.stringify(r3.body)})`);
    const before = queryRow("SELECT description d FROM customers WHERE id=?", [cidTeam2]).d;
    is403lvl(await patch(cidTeam2), "write", "edit");
    is403lvl(await call("PATCH", `/customers/${cidTeam2}/tags`, U28, { tagIds: [] }), "write", "edit");
    is403lvl(await call("POST", `/customers/${cidTeam2}/credit-checks`, U28, {}), "write", "edit");
    is403lvl(await call("DELETE", `/customers/${cidTeam2}`, U28), "write", "edit");
    is403lvl(await call("PATCH", `/loan-applications/${appTeam2.id}`, U28, { notes: "x" }), "write", "edit");
    is403lvl(await call("POST", `/loan-applications/${appTeam2.id}/documents`, U28, {}), "write", "edit");
    assert.equal(queryRow("SELECT description d FROM customers WHERE id=?", [cidTeam2]).d, before, "fields unchanged");
    const t = await detail(cidTeam2);
    assert.equal(t.body.canEdit, true, "can add entries"); assert.equal(t.body.level, "write"); assert.equal(t.body.canEditFields, false);
    const dci = await call("GET", `/daily-customer-inline/customers/${cidTeam2}`, U28);
    assert.equal(dci.status, 200); assert.equal(dci.body.canEdit, true, "notes box stays open at level write");
    assert.equal(dci.body.level, "write"); assert.equal(dci.body.canEditFields, false, "board tells the UI that fields / status are locked at write");
    assert.ok(denied(await call("POST", "/calls", U28, callBody(cidTeam1))), "Team 1 call still closed");
    assert.ok(denied(await note(cidTeam1)), "Team 1 note still closed");
    assert.equal((await patch(cidOwn)).status, 200, "own PATCH unaffected");
  });

  await ok("level EDIT on a teammate: PATCH + note + call all succeed; owner and delete never move", async () => {
    await setPolicy(lvl({ customers_level: "edit", loan_files_level: "edit" }));
    const pr = await patch(cidTeam2); assert.equal(pr.status, 200, JSON.stringify(pr.body));
    assert.ok([200, 201].includes((await note(cidTeam2)).status));
    assert.ok([200, 201].includes((await call("POST", "/calls", U28, callBody(cidTeam2))).status));
    assert.ok(denied(await call("DELETE", `/customers/${cidTeam2}`, U28)));
    assert.equal(spOf(cidTeam2), 5, "owner unchanged");
    const t = await detail(cidTeam2); assert.equal(t.body.level, "edit"); assert.equal(t.body.canEditFields, true);
  });

  await ok("customers and loan files carry separate levels: customers=edit but loan_files=read → customer PATCH 200, loan-file change 403 smc_access_level", async () => {
    setRaw(lvl({ customers_level: "edit", loan_files_level: "read" }));
    assert.equal((await patch(cidTeam2)).status, 200);
    is403lvl(await call("PATCH", `/loan-applications/${appTeam2.id}`, U28, { notes: "x" }), "read", "edit");
    const la = await call("GET", `/loan-applications/${appTeam2.id}`, U28); assert.equal(la.status, 200); assert.equal(la.body.canEdit, false);
    setRaw(lvl({ customers_level: "read", loan_files_level: "edit" }));
    is403lvl(await patch(cidTeam2), "read", "edit");
    const la2 = await call("PATCH", `/loan-applications/${appTeam2.id}`, U28, { notes: "x" });
    assert.notEqual(la2.body?.error, ACC, "loan file edit level passes the level guard");
  });

  await ok("two experts, two levels: e20 = write (PATCH 403) while another expert's policy is independent (e5 stays edit)", async () => {
    const st = await call("GET", "/sales-admin/state", ADMIN);
    const d = structuredClone(st.body.docs.access);
    d.policies.e20 = lvl({ customers_level: "write", loan_files_level: "write" });
    d.policies.e5 = lvl({ customers_level: "edit", loan_files_level: "edit" });
    let r = await call("PUT", "/sales-admin/drafts/access", ADMIN, { doc: d, baseVersion: st.body.meta.access.version, changes: 2 }); assert.equal(r.status, 200, JSON.stringify(r.body));
    r = await call("POST", "/sales-admin/apply", ADMIN, { sections: ["access"] }); assert.equal(r.status, 200, JSON.stringify(r.body));
    const p = rawAccess().policies;
    assert.equal(p.e20.customers_level, "write"); assert.equal(p.e5.customers_level, "edit");
    is403lvl(await patch(cidTeam2), "write", "edit");
    const audit = queryRow("SELECT summary_fa s FROM smc_audit WHERE section='access' ORDER BY id DESC LIMIT 1").s;
    assert.match(audit, /سطح روی مشتریان دیگران/);
  });

  await ok("view=all + write=all with level write: Team 1 customer takes notes but not edits; reach own with a stale level never widens", async () => {
    await setPolicy({ customers: "all", loan_files: "all", customers_write: "all", loan_files_write: "all", customers_level: "write", loan_files_level: "write" });
    assert.ok([200, 201].includes((await note(cidTeam1)).status));
    is403lvl(await patch(cidTeam1), "write", "edit");
    await setPolicy({ customers: "team", loan_files: "team", customers_write: "own", loan_files_write: "own", customers_level: "edit" });
    assert.ok(denied(await note(cidTeam2)), "reach own: teammate closed");
    assert.ok(denied(await patch(cidTeam2)));
  });

  await ok("write=none («هیچ‌کدام») still closes even own cases, level or not", async () => {
    await setPolicy({ customers: "team", loan_files: "team", customers_write: "none", loan_files_write: "none", customers_level: "edit" });
    assert.ok(denied(await patch(cidOwn))); assert.ok(denied(await note(cidOwn)));
  });

  await ok("«دسترسی این صفحه» grant carries scopeLevel; history shows it; revert restores the previous level", async () => {
    flag("flag.page_access_v1", "1");
    await setPolicy(lvl({ customers_level: "edit", loan_files_level: "edit" }));
    const ver = async () => (await call("GET", "/page-access/pages/customers/subjects", ADMIN)).body.version;
    let r = await call("POST", "/page-access/pages/customers/grants", ADMIN, { subjectKind: "user", userIds: [28], level: "view", scope: "team", scopeWrite: "team", scopeLevel: "write", baseVersion: await ver() });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(rawAccess().policies.e20.customers_level, "write");
    let subj = (await call("GET", "/page-access/pages/customers/subjects", ADMIN)).body.users.find((u) => u.id === 28);
    assert.equal(subj.scopeLevel, "write");
    is403lvl(await patch(cidTeam2), "write", "edit");
    assert.ok([200, 201].includes((await note(cidTeam2)).status));
    r = await call("POST", "/page-access/pages/customers/grants", ADMIN, { subjectKind: "user", userIds: [28], level: "view", scope: "team", scopeWrite: "team", scopeLevel: "read", baseVersion: await ver() });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(rawAccess().policies.e20.customers_write, "own", "read on a team reach is stored as write reach own");
    assert.equal(rawAccess().policies.e20.customers_level, undefined, "…and the level is dropped");
    assert.ok(denied(await note(cidTeam2)), "teammate note denied after read");
    const hist = (await call("GET", "/page-access/pages/customers/history", ADMIN)).body;
    assert.equal(hist.items[0].scopeLevel, "read");
    r = await call("POST", "/page-access/pages/customers/revert", ADMIN, { batch: hist.revertBatch });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(rawAccess().policies.e20.customers_level, "write", "revert restores write");
    assert.equal(rawAccess().policies.e20.customers_write, "team", "revert restores the team write reach");
    // old client (no scopeLevel): level untouched
    r = await call("POST", "/page-access/pages/customers/grants", ADMIN, { subjectKind: "user", userIds: [28], level: "view", scope: "team", scopeWrite: "team", baseVersion: await ver() });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(rawAccess().policies.e20.customers_level, "write", "grant without scopeLevel keeps the stored level");
    flag("flag.page_access_v1", "0");
  });

  await ok("normalisation: level read on a team|all reach is stored as write reach own with no level (both resources); write/edit keep their level; view-only page grant sends nothing", async () => {
    let p = await setPolicy(lvl({ customers_level: "read", loan_files_level: "read" }));
    assert.equal(p.customers_write, "own"); assert.equal(p.loan_files_write, "own");
    assert.equal(p.customers_level, undefined); assert.equal(p.loan_files_level, undefined);
    p = await setPolicy({ customers: "all", loan_files: "all", customers_write: "all", loan_files_write: "team", customers_level: "read", loan_files_level: "write" });
    assert.equal(p.customers_write, "own"); assert.equal(p.customers_level, undefined);
    assert.equal(p.loan_files_write, "team"); assert.equal(p.loan_files_level, "write");
    assert.equal(p.customers, "all", "view reach is untouched");
    // after normalisation the teammate is read-only through the old rules (denied, not a level 403) and viewing still works
    await setPolicy(lvl({ customers_level: "read", loan_files_level: "read" }));
    assert.ok(denied(await patch(cidTeam2)));
    assert.equal((await detail(cidTeam2)).status, 200);
    assert.equal(smcScope.effectiveAccessLevel("own", undefined), "read");
  });

  await ok("write level on a loan file: the case-notes room POST is write-class (passes the level guard); document / stage / edit calls stay 403", async () => {
    await setPolicy(lvl({ customers_level: "write", loan_files_level: "write" }));
    const r = await call("POST", `/loan-applications/${appTeam2.id}/notes`, U28, { text: "t1068", clientId: "t1068-note-0001" });
    assert.ok([200, 201].includes(r.status), `loan note POST must succeed at write level: ${r.status} ${JSON.stringify(r.body).slice(0, 200)}`);
    let g = await call("GET", `/loan-applications/${appTeam2.id}/notes`, U28);
    assert.equal(g.status, 200, `loan notes GET must succeed at write level: ${g.status} ${JSON.stringify(g.body).slice(0, 200)}`);
    assert.ok(g.body.items.some((n) => n.text === "t1068"), "the posted note is listed");
    setRaw(lvl({ customers_level: "read", loan_files_level: "read" }));
    g = await call("GET", `/loan-applications/${appTeam2.id}/notes`, U28);
    assert.equal(g.status, 200, `loan notes GET must succeed at read level: ${g.status}`);
    is403lvl(await call("POST", `/loan-applications/${appTeam2.id}/notes`, U28, { text: "no", clientId: "t1068-note-0002" }), "read", "write");
    await setPolicy(lvl({ customers_level: "write", loan_files_level: "write" }));
    is403lvl(await call("PATCH", `/loan-applications/${appTeam2.id}`, U28, { notes: "x" }), "write", "edit");
    is403lvl(await call("POST", `/loan-applications/${appTeam2.id}/documents`, U28, {}), "write", "edit");
    const la = await call("GET", `/loan-applications/${appTeam2.id}`, U28);
    assert.equal(la.body.level, "write"); assert.equal(la.body.canEdit, true); assert.equal(la.body.canEditFields, false);
  });

  await ok("credit check + new facility request are edit-class: blocked at write level (403 smc_access_level) and at read level (403 or 404)", async () => {
    await setPolicy(lvl({ customers_level: "write", loan_files_level: "write" }));
    is403lvl(await call("POST", `/credit-panel/customers/${cidTeam2}/inquiry`, U28, {}), "write", "edit");
    is403lvl(await call("POST", "/loan-applications", U28, { customerId: cidTeam2, planId: 1, conditionId: 1, requestedAmount: "1000000", durationMonths: 12 }), "write", "edit");
    is403lvl(await call("POST", "/loan-request-drafts", U28, { customerId: cidTeam2 }), "write", "edit");
    for (const raw of [true]) {
      setRaw(lvl({ customers_level: "read", loan_files_level: "read" }));
      for (const r of [await call("POST", `/credit-panel/customers/${cidTeam2}/inquiry`, U28, {}), await call("POST", "/loan-applications", U28, { customerId: cidTeam2, planId: 1, conditionId: 1, requestedAmount: "1000000", durationMonths: 12 }), await call("POST", "/loan-request-drafts", U28, { customerId: cidTeam2 })])
        assert.ok([403, 404].includes(r.status), `read level must be refused: ${r.status} ${JSON.stringify(r.body).slice(0, 160)}`);
      void raw;
    }
    await setPolicy(lvl({ customers_level: "write", loan_files_level: "write" }));
  });

  await ok("sales manager (user 5) and admin are never limited by levels; user 29 and the helpers stay null; flag OFF ignores levels", async () => {
    setRaw(lvl({ customers_level: "read", loan_files_level: "read" }));
    const MGR = session(5);
    const m = await call("PATCH", `/customers/${cidTeam2}`, MGR, { description: "t1068 manager" });
    assert.notEqual(m.body?.error, ACC, `manager must not hit the level guard (${m.status})`);
    assert.equal((await patch(cidTeam2, ADMIN)).status, 200);
    const fake29 = { id: 29, role: "salesperson", salespersonId: 99, customerScope: "assigned" };
    assert.equal(smcScope.smcAccessLevel(fake29, "customers"), null);
    assert.equal(smcScope.smcCanEditCustomer(fake29, cidTeam1), null);
    assert.equal(smcScope.smcAccessLevel({ id: 1, role: "admin", salespersonId: null, customerScope: "all" }, "customers"), null);
    flag("flag.sales_manager_console_v1", "0"); flag("flag.sales_admin_merge_v12", "0");
    assert.equal(smcScope.smcAccessLevel({ id: 28, role: "salesperson", salespersonId: 20, customerScope: "assigned" }, "customers"), null);
    const x = await patch(cidTeam2);
    assert.notEqual(x.body?.error, ACC, "flag OFF: guard silent, old closed-teammate rule answers"); assert.ok(denied(x));
    flag("flag.sales_manager_console_v1", "1"); flag("flag.sales_admin_merge_v12", "1");
  });

  await ok("guarded tables untouched (team_sales_config, contracts, loan_plans, users, teams …); no sales_team_members change", async () => {
    for (const t of guarded) assert.equal(hash(`SELECT * FROM ${t} ORDER BY rowid`), before[t], `${t} changed`);
  });
} finally {
  if (server) server.close();
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(`t1068-access-levels: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
