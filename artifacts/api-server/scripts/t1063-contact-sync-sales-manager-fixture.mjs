// t1063: «شناسایی خودکار از دفترچه» for the sales manager («مدیر فروش»), lookup scoped to the customers of ALL enabled sales teams. Mohammad: «برای مشتری‌های هر دو تیم فروش اجرا کنه»; the rest stays super-admin only.
// Real router on a scratch copy of a masked DB, in-process on a unix socket, contact-sync sidecar MOCKED (no network, no Bale, no messages).
// Usage: T1063_FIXTURE_DB=/workspace/social-hub-send/run/sh.db NODE_ENV=production node scripts/run-bundled-fixture.mjs scripts/t1063-contact-sync-sales-manager-fixture.mjs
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

const src = process.env.T1063_FIXTURE_DB || "/workspace/social-hub-send/run/sh.db";
if (!fs.existsSync(src)) { console.log("SKIP (missing T1063_FIXTURE_DB)"); process.exit(0); }
assert.notEqual(fs.realpathSync(src), "/var/lib/nafisvam/customers.db", "refusing live DB");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t1063-fx-"));
const dbPath = path.join(dir, "crm.db");
fs.copyFileSync(src, dbPath); fs.chmodSync(dbPath, 0o600);
for (const k of Object.keys(process.env)) if (/IPPANEL|TELEGRAM|SMS|RELAY|BALE|OPENAI|DEEPSEEK|KAVENEGAR|VOIP|ISSABEL/i.test(k)) delete process.env[k];
const SECRET = `fixture-only-${crypto.randomBytes(8).toString("hex")}-not-a-real-secret-0123456789`;
const keyFile = path.join(dir, "bot.key"); fs.writeFileSync(keyFile, "ab".repeat(32), { mode: 0o600 });
Object.assign(process.env, { CRM_DATABASE_PATH: dbPath, NODE_ENV: "production", LOG_LEVEL: "warn", SESSION_SECRET: SECRET, SMS_DISABLED: "1", BALE_BOT_WORKER: "0",
  BALE_BOT_KEY_FILE: keyFile, AI_INTEGRATIONS_OPENAI_BASE_URL: "http://127.0.0.1:9", AI_INTEGRATIONS_OPENAI_API_KEY: "fixture-placeholder" });

let passed = 0, failed = 0;
const ok = async (name, fn) => { try { await fn(); passed++; console.log("ok -", name); } catch (e) { failed++; console.log("not ok -", name, "::", String(e?.message || e)); } };

let server;
try {
  const db = await import("../src/lib/crm-db.ts");
  const { queryRow, queryRows, execute } = db;
  const express = (await import("express")).default;
  const cookieParser = (await import("cookie-parser")).default;
  const { requireAuth } = await import("../src/lib/auth.ts");
  const cs = await import("../src/lib/bale-contact-sync.ts");
  const router = (await import("../src/routes/index.ts")).default;

  const app = express();
  app.use(cookieParser());
  app.use("/api", requireAuth, router);
  const sock = path.join(dir, "api.sock");
  server = app.listen(sock); await once(server, "listening");

  const call = (method, p, tok, body) => new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const rq = http.request({ socketPath: sock, path: "/api" + p, method, headers: { Cookie: `crm_session=${tok}`, ...(data ? { "Content-Type": "application/json", "Content-Length": data.length } : {}) } }, (r) => {
      let s = ""; r.on("data", (c) => (s += c)); r.on("end", () => { let j = null; try { j = JSON.parse(s); } catch { j = s; } resolve({ status: r.statusCode, body: j }); });
    });
    rq.on("error", reject); if (data) rq.write(data); rq.end();
  });
  const session = (uid) => {
    const t = crypto.randomBytes(24).toString("base64url");
    const h = crypto.createHmac("sha256", SECRET).update(t).digest("hex");
    const now = new Date();
    execute("INSERT INTO auth_sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)", [h, uid, new Date(+now + 864e5).toISOString(), now.toISOString()]);
    return t;
  };
  const flag = (k, v) => v == null ? execute("DELETE FROM call_queue_settings WHERE key=?", [k])
    : execute("INSERT INTO call_queue_settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [k, v]);

  // mock sidecar
  const mock = { calls: [], resolved: [], attached: false, boot: "b1",
    configured: () => true,
    async health() { mock.calls.push("health"); return { ok: true, bootId: mock.boot, attached: mock.attached }; },
    async startAuth() { mock.calls.push("startAuth"); return { flowId: "f".repeat(24), expiresInS: 300 }; },
    async submitCode() { mock.calls.push("submitCode"); return { status: "connected", token: "jwt-fixture", baleUserId: "5550001" }; },
    async submitPassword() { mock.calls.push("submitPassword"); return { status: "connected", token: "jwt-fixture", baleUserId: "5550001" }; },
    async cancel() { mock.calls.push("cancel"); },
    async attach() { mock.calls.push("attach"); mock.attached = true; return { baleUserId: "5550001" }; },
    async detach() { mock.calls.push("detach"); mock.attached = false; },
    async signOut() { mock.calls.push("signOut"); mock.attached = false; },
    async resolve(p) { mock.calls.push("resolve"); mock.resolved.push(...p.items.map(i => i.phone)); return p.items.map(i => ({ phone: i.phone, status: "found", baleUserId: "77" + i.phone.slice(-6), via: "full" })); },
  };
  cs.csSetSidecar(mock);
  cs.csSetEnv(() => ({ BALE_BOT_KEY_FILE: keyFile }));

  const ADMIN = session(1);   // super-admin
  const SM = session(5);      // sales manager (users.role = sales_manager), salesperson_id NULL in the masked copy
  const EXPERT = session(2);  // expert (salesperson)
  assert.equal(queryRow("SELECT role FROM users WHERE id=5").role, "sales_manager");
  flag("flag.social_hub_v1", "1"); flag("flag.bale_contact_sync_v1", "1"); flag("flag.multi_team_v1", "1");

  const teams = queryRows("SELECT team_id, salesperson_id FROM sales_team_members ORDER BY team_id, salesperson_id");
  const team2 = teams.filter(r => r.team_id === 2).map(r => r.salesperson_id);
  const team1 = teams.filter(r => r.team_id === 1).map(r => r.salesperson_id);
  assert.ok(team1.length && team2.length, "fixture needs two teams");
  const custOf = (sp) => Number(queryRow("SELECT id FROM customers WHERE salesperson_id=? AND merged_into_customer_id IS NULL AND phone LIKE '09%' ORDER BY id DESC LIMIT 1", [sp])?.id);
  const cTeam2 = custOf(team2[0]), cTeam1 = custOf(team1[0]);
  assert.ok(cTeam2 && cTeam1);
  const cNoTeam = Number(queryRow("SELECT id FROM customers WHERE merged_into_customer_id IS NULL AND phone LIKE '09%' AND (salesperson_id IS NULL OR salesperson_id NOT IN (SELECT salesperson_id FROM sales_team_members)) ORDER BY id DESC LIMIT 1")?.id);
  assert.ok(cNoTeam, "fixture needs a customer whose owner is in no team");
  const inTeams = new Set([...team1, ...team2]);
  const teamPhones = new Set(cs.csScopedPhoneIndex([...inTeams]).keys());

  const adminOnly = [
    ["PUT", "/social-hub/contact-sync/settings", { importEnabled: true, maxTotal: 0 }],
    ["POST", "/social-hub/contact-sync/login/start", { phone: "09120000500" }],
    ["POST", "/social-hub/contact-sync/login/code", { code: "424242" }],
    ["POST", "/social-hub/contact-sync/login/password", { password: "x" }],
    ["POST", "/social-hub/contact-sync/login/cancel", undefined],
    ["POST", "/social-hub/contact-sync/disconnect", undefined],
    ["POST", "/social-hub/contact-sync/rematch", undefined],
    ["POST", "/social-hub/contact-sync/clear-map", { confirm: true }],
    ["GET", "/social-hub/contact-sync/suggestions", undefined],
    ["POST", "/social-hub/contact-sync/suggestions/1/link", { customerId: 1 }],
    ["POST", "/social-hub/contact-sync/suggestions/1/dismiss", undefined],
  ];

  await ok("button flag: /social-hub/bots → contactSync true for super-admin and sales manager, false for expert", async () => {
    const a = await call("GET", "/social-hub/bots", ADMIN); assert.equal(a.status, 200); assert.equal(a.body.contactSync, true); assert.equal(a.body.contactSyncViewer, "super");
    const m = await call("GET", "/social-hub/bots", SM); assert.equal(m.status, 200); assert.equal(m.body.contactSync, true); assert.equal(m.body.contactSyncViewer, "team");
    const e = await call("GET", "/social-hub/bots", EXPERT); if (e.status === 200) assert.equal(e.body.contactSync, false);
    flag("flag.bale_contact_sync_v1", "0");
    const m0 = await call("GET", "/social-hub/bots", SM); assert.equal(m0.body.contactSync, false);
    const g0 = await call("GET", "/social-hub/contact-sync", SM); assert.equal(g0.status, 404, "flag off → 404 for SM");
    flag("flag.bale_contact_sync_v1", "1");
  });

  await ok("expert: GET status and team-lookup → 403; admin-only routes → 403", async () => {
    assert.equal((await call("GET", "/social-hub/contact-sync", EXPERT)).status, 403);
    assert.equal((await call("POST", "/social-hub/contact-sync/team-lookup", EXPERT, {})).status, 403);
    for (const [m, p, b] of adminOnly) assert.equal((await call(m, p, EXPERT, b)).status, 403, `${m} ${p}`);
  });

  await ok("sales manager: connect/login/OTP/disconnect/settings/full import/clear/rematch/suggestions → 403 (server-enforced)", async () => {
    for (const [m, p, b] of adminOnly) { const r = await call(m, p, SM, b); assert.equal(r.status, 403, `${m} ${p} -> ${r.status}`); }
    assert.equal(mock.calls.filter(c => c === "startAuth" || c === "resolve").length, 0, "no sidecar call from refused routes");
    assert.notEqual(queryRow("SELECT value FROM call_queue_settings WHERE key='bale_contact_sync.import_enabled'")?.value, "1", "global import switch untouched");
  });

  await ok("sales manager WITHOUT a salesperson record: status = read-only view of both enabled teams (no account tail, no login)", async () => {
    assert.equal(queryRow("SELECT salesperson_id FROM users WHERE id=5").salesperson_id, null);
    const s = await call("GET", "/social-hub/contact-sync", SM); assert.equal(s.status, 200, JSON.stringify(s.body));
    assert.equal(s.body.viewer, "team"); assert.deepEqual(s.body.teams.map(t => t.id), [1, 2]); assert.equal(s.body.canManageAccount, false); assert.equal(s.body.canFullImport, false);
    assert.equal(s.body.account.connected, false); assert.equal(s.body.account.last4, null); assert.equal(s.body.login, null);
    assert.equal(s.body.contacts.universe, teamPhones.size);
    assert.ok(teamPhones.size <= cs.csPhoneIndex().size, "scope never exceeds all customers");
  });

  await ok("scope = owners of ALL enabled teams; a disabled team drops out; a customer with no team is never in scope", async () => {
    assert.deepEqual(cs.csSalesManagerTeams().teamIds, [1, 2]);
    const idx = cs.csScopedPhoneIndex(cs.csSalesManagerTeams().salespersonIds);
    const np = (await import("../src/lib/bale-bot.ts")).normPhone(queryRow("SELECT phone FROM customers WHERE id=?", [cNoTeam]).phone);
    const ownersOfNp = np ? (cs.csPhoneIndex().get(np) ?? []) : [];
    const onlyNoTeamOwns = ownersOfNp.length > 0 && ownersOfNp.every(id => !inTeams.has(Number(queryRow("SELECT salesperson_id s FROM customers WHERE id=?", [id])?.s)));
    if (onlyNoTeamOwns) assert.ok(!idx.has(np), "no-team customer phone must not be in scope");
    execute("UPDATE sales_teams SET enabled=0 WHERE id=1");
    try {
      assert.deepEqual(cs.csSalesManagerTeams().teamIds, [2]);
      assert.deepEqual(cs.csSalesManagerTeams().salespersonIds, [...team2].sort((a, b) => a - b));
      const s = await call("GET", "/social-hub/contact-sync", SM); assert.deepEqual(s.body.teams.map(t => t.id), [2]);
    } finally { execute("UPDATE sales_teams SET enabled=1 WHERE id=1"); }
    assert.deepEqual(cs.csSalesManagerTeams().teamIds, [1, 2]);
  });

  await ok("sales manager: lookup while account not connected → 409 «وصل نیست؛ سوپرادمین باید وصل کند»", async () => {
    const r = await call("POST", "/social-hub/contact-sync/team-lookup", SM, {}); assert.equal(r.status, 409); assert.equal(r.body.error, "not_connected");
    assert.match(r.body.message, /وصل نیست؛ سوپرادمین باید وصل کند/);
  });

  // super-admin connects through the mocked sidecar (login flow), as today
  await ok("super-admin unchanged: status viewer super, login flow works", async () => {
    let r = await call("POST", "/social-hub/contact-sync/login/start", ADMIN, { phone: "09120000500" }); assert.equal(r.status, 200, JSON.stringify(r.body));
    r = await call("POST", "/social-hub/contact-sync/login/code", ADMIN, { code: "424242" }); assert.equal(r.status, 200, JSON.stringify(r.body));
    const s = await call("GET", "/social-hub/contact-sync", ADMIN); assert.equal(s.status, 200);
    assert.equal(s.body.viewer, "super"); assert.equal(s.body.account.connected, true); assert.equal(s.body.canFullImport, true);
    assert.ok("universe" in s.body.contacts && "settings" in s.body && "importEnabled" in s.body.settings, "super-admin status keeps all fields");
  });

  await ok("sales manager: lookup resolves ONLY phones of customers in the enabled teams (both teams), nothing else", async () => {
    cs.csResetCaches();
    const before = new Set(queryRows("SELECT phone FROM bale_contact_ids").map(r => r.phone));
    mock.resolved.length = 0;
    const r = await call("POST", "/social-hub/contact-sync/team-lookup", SM, {});
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.result.outcome, "imported"); assert.ok(r.body.result.asked > 0);
    for (const p of mock.resolved) assert.ok(teamPhones.has(p), "resolved phone outside the enabled teams");
    for (const p of queryRows("SELECT phone FROM bale_contact_ids").map(r => r.phone).filter(p => !before.has(p))) assert.ok(teamPhones.has(p));
    assert.equal(r.body.status.viewer, "team"); assert.deepEqual(r.body.status.teams.map(t => t.id), [1, 2]);
  });

  await ok("sales manager: customerIds from team 1 and team 2 OK; a customer with no team → 403 out_of_team (whole list refused)", async () => {
    execute("UPDATE bale_contact_sync_config SET last_batch_at=NULL");
    let r = await call("POST", "/social-hub/contact-sync/team-lookup", SM, { customerIds: [cNoTeam] });
    assert.equal(r.status, 403); assert.equal(r.body.error, "out_of_team");
    r = await call("POST", "/social-hub/contact-sync/team-lookup", SM, { customerIds: [cTeam1, cNoTeam] });
    assert.equal(r.status, 403, "mixed list refused as a whole");
    for (const cid of [cTeam1, cTeam2]) {
      execute("UPDATE bale_contact_sync_config SET last_batch_at=NULL");
      mock.resolved.length = 0;
      r = await call("POST", "/social-hub/contact-sync/team-lookup", SM, { customerIds: [cid] });
      assert.equal(r.status, 200, JSON.stringify(r.body));
      const own = new Set([...cs.csScopedPhoneIndex([...inTeams])].filter(([, ids]) => ids.includes(cid)).map(([p]) => p));
      for (const p of mock.resolved) assert.ok(own.has(p), "picked-customer lookup touched another customer's phone");
    }
  });

  await ok("super-admin unchanged: settings / full import switch / disconnect still work; team-lookup is not a super-admin path", async () => {
    let r = await call("PUT", "/social-hub/contact-sync/settings", ADMIN, { batchSize: 5 }); assert.equal(r.status, 200, JSON.stringify(r.body));
    r = await call("GET", "/social-hub/contact-sync/suggestions", ADMIN); assert.equal(r.status, 200);
    r = await call("POST", "/social-hub/contact-sync/team-lookup", ADMIN, {}); assert.equal(r.status, 403); assert.equal(r.body.error, "super_admin_use_import");
    r = await call("POST", "/social-hub/contact-sync/disconnect", ADMIN, undefined); assert.equal(r.status, 200);
    assert.equal(r.body.account.connected, false);
  });
} catch (e) {
  failed++; console.log("not ok - fixture crashed ::", e?.stack || e);
} finally {
  if (server) server.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log(`# ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
