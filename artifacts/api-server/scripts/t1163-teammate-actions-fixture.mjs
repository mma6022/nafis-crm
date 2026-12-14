// t1163: per-action ticks («کار روی مشتری‌های دیگران») on customers an expert SEES but does not own.
// Full middleware chain on a temp copy of a masked DB (never the live DB). No SMS, no contract generation, no network.
// Usage: T1163_FIXTURE_DB=/workspace/t861/masked.db NODE_ENV=production node scripts/run-bundled-fixture.mjs scripts/t1163-teammate-actions-fixture.mjs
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

const src = process.env.T1163_FIXTURE_DB || "/workspace/t861/masked.db";
if (!fs.existsSync(src)) { console.log("SKIP (missing T1163_FIXTURE_DB)"); process.exit(0); }
assert.notEqual(fs.realpathSync(src), "/var/lib/nafisvam/customers.db", "refusing live DB");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t1163-fx-"));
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
  const HAS = session(2); // s.hasani: sp 3, team t1 (with sp 4, sp 6)
  const U28 = session(28); // sp 20, team t2 (with sp 5)
  flag("flag.expert_lockdown", "0");
  flag("flag.multi_team_v1", "1");
  flag("flag.daily_customer_inline_v1", "1");
  flag("flag.bale_view_as_v1", "0");
  flag("flag.bale_workspace_v1", "1");
  flag("flag.sales_manager_console_v1", "1"); flag("flag.sales_admin_merge_v12", "1");

  const hash = (sql) => { try { return crypto.createHash("sha256").update(JSON.stringify(queryRows(sql))).digest("hex"); } catch { return "absent"; } };
  const guarded = ["team_sales_config", "notification_settings", "contracts", "contract_templates", "loan_plans", "users"];
  const before = Object.fromEntries(guarded.map((t) => [t, hash("SELECT * FROM " + t + " ORDER BY rowid")]));

  // live-like teams doc (e6/e3/e4 = t1, e20/e5 = t2)
  let st = await call("GET", "/sales-admin/state", ADMIN);
  assert.equal(st.status, 200, JSON.stringify(st.body).slice(0, 300));
  const teamsDoc = structuredClone(st.body.docs.teams);
  const want = [["e6", 8, 6, "t1"], ["e3", 2, 3, "t1"], ["e4", 3, 4, "t1"], ["e20", 28, 20, "t2"], ["e5", 6, 5, "t2"]];
  teamsDoc.teams = [{ id: "t1", name: "تیم ۱", leadExpertId: null }, { id: "t2", name: "تیم ۲", leadExpertId: null }];
  teamsDoc.experts = want.map(([id, userId, sp, teamId]) => ({ ...(teamsDoc.experts.find((e) => e.id === id) ?? {}), id, userId, salespersonId: sp, teamId, displayName: (teamsDoc.experts.find((e) => e.id === id)?.displayName) ?? id, extension: null, role: "expert", status: "active", leaveUntil: null }));
  execute("UPDATE smc_settings SET payload_json=? WHERE section='teams'", [JSON.stringify(teamsDoc)]);
  const rawAccess = () => JSON.parse(queryRow("SELECT payload_json p FROM smc_settings WHERE section='access'").p);
  const setRaw = (id, p) => { const d = rawAccess(); d.policies = d.policies || {}; d.policies[id] = p; execute("UPDATE smc_settings SET payload_json=? WHERE section='access'", [JSON.stringify(d)]); };
  const setPolicy = async (id, p) => {
    const s1 = await call("GET", "/sales-admin/state", ADMIN);
    const d = structuredClone(s1.body.docs.access); d.policies[id] = p;
    let r = await call("PUT", "/sales-admin/drafts/access", ADMIN, { doc: d, baseVersion: s1.body.meta.access.version, changes: 1 });
    if (r.status !== 200) return r;
    r = await call("POST", "/sales-admin/apply", ADMIN, { sections: ["access"] });
    return r.status === 200 ? { status: 200, policy: rawAccess().policies[id] } : r;
  };

  const ALL = ["stars", "priority", "edit_info", "contract", "notes_calls", "reminders", "messages", "loan_file"];
  const ticks = (...ks) => Object.fromEntries(ks.map((k) => [k, true]));
  // r2: ticks need «نوشتن روی» team|all, so the base policy for tick tests is write team (legacy level = edit).
  const viewOnly = (acts) => ({ customers: "team", loan_files: "team", customers_write: "team", loan_files_write: "team", customers_level: "write", loan_files_level: "write", ...(acts ? { actions: acts } : {}) });
  const writeOwn = (acts) => ({ customers: "team", loan_files: "team", customers_write: "own", loan_files_write: "own", ...(acts ? { actions: acts } : {}) });
  const custOf = (sp, extra = "") => Number(queryRow("SELECT id FROM customers WHERE salesperson_id=? AND merged_into_customer_id IS NULL " + extra + " ORDER BY id DESC LIMIT 1", [sp])?.id);
  const prioCands = queryRows("SELECT id FROM customers WHERE salesperson_id=6 AND merged_into_customer_id IS NULL AND status='in_progress' AND COALESCE(priority,0)<>1 ORDER BY id DESC LIMIT 40").map((r) => Number(r.id));
  const mate = custOf(6); // Kazemi's customer: Hasani's teammate
  const own = custOf(3);
  const outside = custOf(5); // team t2: Hasani cannot see it
  const appMate = queryRow("SELECT la.id FROM loan_applications la JOIN customers c ON c.id=la.customer_id WHERE la.deleted_at IS NULL AND c.merged_into_customer_id IS NULL AND c.salesperson_id=6 ORDER BY la.id DESC LIMIT 1")?.id;
  assert.ok(mate && own && outside && prioCands.length > 10, "fixture data");
  const spOf = (cid) => Number(queryRow("SELECT salesperson_id s FROM customers WHERE id=?", [cid])?.s);
  const hasAuth = { id: 2, role: "salesperson", salespersonId: 3, customerScope: "assigned" };
  const scope = await import("../src/lib/smc-access-scope.ts");
  const cscope = await import("../src/lib/contract-scope.ts");

  // a Bale chat on Hasani's own bot linked to the teammate's customer (stars live on the customer)
  const botId = Number(queryRow("SELECT id FROM bale_bots WHERE user_id=2")?.id);
  const chatId = execute("INSERT INTO bale_bot_chats(bot_id,chat_id,customer_id,first_name,created_at,last_at) VALUES(?,?,?,?,datetime('now'),datetime('now'))", [botId, "fx-1163", mate, "fx"]);
  const chatRow = Number(queryRow("SELECT id FROM bale_bot_chats WHERE chat_id='fx-1163'")?.id);

  let n = 0;
  const denied = (r) => [403, 404].includes(r.status);
  const okS = (r) => [200, 201].includes(r.status);
  let prioIdx = 0;
  const HTTP = {
    stars: (cid) => call("POST", "/bale-workspace/chats/" + chatRow + "/stars", HAS, { stars: (n++ % 3) + 1 }),
    priority: (cid) => call("POST", "/customers/" + (cid === mate ? prioCands[prioIdx++] : cid) + "/priority", HAS, { level: 1, reason: "t1163 fixture" }),
    edit_info: (cid) => call("PATCH", "/customers/" + cid, HAS, { description: "t1163 fixture " + (++n) }),
    notes_calls: (cid) => call("POST", "/daily-customer-inline/customers/" + cid + "/notes", HAS, { body: "t1163 note " + (++n) }),
    reminders: (cid) => call("POST", "/reminders", HAS, { customerId: cid, subject: "پیگیری t1163", message: "پیگیری t1163", remindAt: (() => { const d = new Date(Date.now() + 2 * 864e5); d.setUTCHours(8, 30, 0, 0); if (d.getUTCDay() === 5) d.setUTCDate(d.getUTCDate() + 1); return d.toISOString(); })(), note: "t1163" }),
  };
  // helper-level for actions whose HTTP path would generate a contract / message a customer / move a loan file
  const HELPER = {
    contract: (cid) => scope.smcRunWithActions(["contract"], () => cscope.contractCustomerAccess(hasAuth, cid)),
    messages: (cid) => scope.smcRunWithActions(["messages"], () => scope.smcCanEditCustomer(hasAuth, cid, "customers") === true),
    loan_file: () => scope.smcRunWithActions(["loan_file"], () => scope.smcCanEditLoanFile(hasAuth, Number(appMate)) === true),
  };
  const can = async (action, cid = mate) => {
    if (HTTP[action]) { const r = await HTTP[action](cid); return { ok: okS(r), r }; }
    return { ok: Boolean(HELPER[action](cid)), r: null };
  };

  await ok("pure: request classification → tick(s) (reads need none; PATCH with only priority = priority; mixed = both)", async () => {
    const f = scope.smcActionsFor;
    assert.deepEqual(f("GET", "/customers/1"), []);
    assert.deepEqual(f("POST", "/bale-workspace/chats/5/stars"), ["stars"]);
    assert.deepEqual(f("POST", "/customers/5/priority"), ["priority"]);
    assert.deepEqual(f("POST", "/customers/5/upgrade-priority"), ["priority"]);
    assert.deepEqual(f("PATCH", "/customers/5/urgent"), ["priority"]);
    assert.deepEqual(f("PATCH", "/customers/5", { priority: 2 }), ["priority"]);
    assert.deepEqual(f("PATCH", "/customers/5", { priority: 2, city: "x" }), ["edit_info", "priority"]);
    assert.deepEqual(f("PATCH", "/customers/5", { description: "x" }), ["edit_info"]);
    assert.deepEqual(f("PATCH", "/customers/5/name"), ["edit_info"]);
    assert.deepEqual(f("POST", "/customers/5/phones"), ["edit_info"]);
    assert.deepEqual(f("POST", "/contracts/generate"), ["contract"]);
    assert.deepEqual(f("POST", "/contracts/generations/9/send"), ["contract"]);
    assert.deepEqual(f("POST", "/contracts/templates"), []);
    assert.deepEqual(f("POST", "/calls"), ["notes_calls"]);
    assert.deepEqual(f("POST", "/daily-customer-inline/customers/9/notes"), ["notes_calls"]);
    assert.deepEqual(f("POST", "/reminders"), ["reminders"]);
    assert.deepEqual(f("POST", "/social-hub/customers/9/send"), ["messages"]);
    assert.deepEqual(f("PATCH", "/loan-applications/9"), ["loan_file"]);
    assert.deepEqual(f("POST", "/loan-applications"), ["loan_file"]);
    assert.deepEqual(f("DELETE", "/customers/9"), [], "delete / transfer never opens by a tick");
    assert.deepEqual(f("POST", "/customers/merge"), []);
  });

  await ok("apply: ticks saved only as known keys = true; bogus key/value refused; dropped when «مشاهده» is own/locked; audit line in Persian", async () => {
    let r = await setPolicy("e3", viewOnly({ stars: true, priority: false, contract: true }));
    assert.equal(r.status, 200, JSON.stringify(r).slice(0, 300));
    assert.deepEqual(r.policy.actions, { stars: true, contract: true });
    const aud = queryRow("SELECT summary_fa s FROM smc_audit WHERE section='access' ORDER BY id DESC LIMIT 1")?.s ?? "";
    assert.match(aud, /ستاره دادن روی مشتری‌های دیگران: روشن/);
    r = await setPolicy("e3", viewOnly({ superpower: true }));
    assert.ok(r.status >= 400 && r.status < 500, "bogus key refused: " + r.status);
    r = await setPolicy("e3", viewOnly({ stars: "yes" }));
    assert.ok(r.status >= 400 && r.status < 500, "non-boolean refused: " + r.status);
    r = await setPolicy("e3", { customers: "own", loan_files: "own", customers_write: "own", loan_files_write: "own", actions: { stars: true } });
    assert.equal(r.status, 200); assert.equal(r.policy.actions, undefined, "no view of others → ticks dropped");
    r = await setPolicy("e3", writeOwn({ stars: true }));
    assert.equal(r.status, 200); assert.equal(r.policy.actions, undefined, "r2: «نوشتن روی» فقط خودش (level read) → ticks dropped");
    r = await setPolicy("e3", viewOnly());
    assert.equal(r.status, 200); assert.equal(r.policy.actions, undefined, "default: no ticks");
  });

  await ok("ticks OFF (view team, write team, level «نوشتن»): every action on the teammate's customer is refused (403/404); nothing changed", async () => {
    setRaw("e3", viewOnly());
    const spBefore = spOf(mate);
    for (const a of ALL.filter((x) => !["notes_calls", "reminders"].includes(x))) { // notes/calls/reminders already allowed by level «نوشتن»
      const { ok: allowed, r } = await can(a);
      assert.equal(allowed, false, a + " must be refused, got " + (r ? r.status + " " + JSON.stringify(r.body).slice(0, 160) : "helper true"));
      if (r) assert.ok(denied(r), a + " status " + r.status);
    }
    assert.equal(spOf(mate), spBefore, "customer not moved");
  });

  await ok("each tick enables ONLY its own action (8 × 8 matrix on the teammate's customer)", async () => {
    for (const on of ALL) {
      setRaw("e3", viewOnly(ticks(on)));
      for (const a of ALL) {
        const { ok: allowed, r } = await can(a);
        const byLevel = ["notes_calls", "reminders"].includes(a); // level «نوشتن» already allows these on teammates
        assert.equal(allowed, a === on || byLevel, "tick=" + on + " action=" + a + " → " + (r ? r.status + " " + String(JSON.stringify(r.body)).slice(0, 160) : allowed));
      }
    }
  });

  await ok("priority via tick upgrades IN PLACE: customer stays with its own expert, priority=1, history row by Hasani", async () => {
    setRaw("e3", viewOnly(ticks("priority")));
    const cid = prioCands[prioIdx++];
    const r = await call("POST", "/customers/" + cid + "/priority", HAS, { level: 1, reason: "t1163 in place" });
    assert.equal(r.status, 200, JSON.stringify(r.body).slice(0, 200));
    const row = queryRow("SELECT salesperson_id s, priority p FROM customers WHERE id=?", [cid]);
    assert.equal(Number(row.s), 6); assert.equal(Number(row.p), 1);
    const h = queryRow("SELECT actor_user_id a FROM customer_priority_history WHERE customer_id=? ORDER BY id DESC LIMIT 1", [cid]);
    assert.equal(Number(h?.a), 2);
  });

  await ok("r2: ticks stored raw but «نوشتن روی» = فقط خودش (level «فقط خواندن») or «هیچ‌کدام»: every action stays refused; display hints empty", async () => {
    for (const pol of [writeOwn(ticks(...ALL)), { customers: "team", loan_files: "team", customers_write: "none", loan_files_write: "none", actions: ticks(...ALL) }]) {
      setRaw("e3", pol);
      for (const a of ALL) { const { ok: allowed, r } = await can(a); assert.equal(allowed, false, a + " " + (r ? r.status : "")); }
      const d = await call("GET", "/customers/" + mate, HAS);
      assert.deepEqual(d.body.teammateActions ?? [], []);
      assert.equal(scope.smcTicksUsable(hasAuth), false);
    }
    setRaw("e3", { customers: "team", loan_files: "team", customers_write: "team", loan_files_write: "own", actions: ticks(...ALL) });
    assert.equal(scope.smcTicksUsable(hasAuth), true, "write team on one resource is enough");
    assert.equal((await HTTP.stars(mate)).status, 200);
  });

  await ok("r2: view = همه but «نوشتن روی» = تیمش: a tick opens the teammate (in write reach) but not a customer of the other team", async () => {
    setRaw("e3", { customers: "all", loan_files: "all", customers_write: "team", loan_files_write: "team", actions: ticks("edit_info", "notes_calls") });
    assert.equal((await HTTP.edit_info(mate)).status, 200);
    const o = await HTTP.edit_info(outside);
    assert.ok(denied(o), "outside write reach " + o.status);
    const d = await call("GET", "/customers/" + outside, HAS);
    assert.deepEqual(d.body.teammateActions ?? [], []);
  });

  await ok("all ticks ON but the customer is OUTSIDE the view (team t2): still refused", async () => {
    setRaw("e3", viewOnly(ticks(...ALL)));
    for (const a of ["edit_info", "notes_calls", "reminders"]) { const { ok: allowed, r } = await can(a, outside); assert.equal(allowed, false, a + " " + r?.status); }
    for (const a of ["contract", "messages"]) assert.equal(Boolean(HELPER[a](outside)), false, a);
    const pr = await call("POST", "/customers/" + outside + "/priority", HAS, { level: 1, reason: "x" });
    assert.ok(denied(pr), "priority outside " + pr.status);
  });

  await ok("owner unaffected: with ticks OFF Hasani still edits / notes / reminds her OWN customer", async () => {
    setRaw("e3", viewOnly());
    for (const a of ["edit_info", "notes_calls", "reminders"]) { const { ok: allowed, r } = await can(a, own); assert.equal(allowed, true, a + " " + r?.status + " " + String(JSON.stringify(r?.body)).slice(0, 160)); }
  });

  await ok("admin unaffected; another expert (U28, team t2) gets nothing from Hasani's ticks", async () => {
    setRaw("e3", viewOnly(ticks(...ALL)));
    const a = await call("PATCH", "/customers/" + mate, ADMIN, { description: "admin t1163" });
    assert.equal(a.status, 200);
    const u = await call("PATCH", "/customers/" + mate, U28, { description: "u28 t1163" });
    assert.ok(denied(u), "U28 " + u.status);
  });

  await ok("display hints: GET /customers/:id → teammateActions + canEdit/canEditFields follow the ticks; own customer has none", async () => {
    setRaw("e3", viewOnly(ticks("stars", "edit_info")));
    const d = await call("GET", "/customers/" + mate, HAS);
    assert.equal(d.status, 200);
    assert.deepEqual(d.body.teammateActions, ["stars", "edit_info"]);
    assert.equal(d.body.canEditFields, true);
    setRaw("e3", viewOnly());
    const d2 = await call("GET", "/customers/" + mate, HAS);
    assert.deepEqual(d2.body.teammateActions, []); assert.equal(d2.body.canEdit, true, "level «نوشتن» keeps its own write controls"); assert.equal(d2.body.canEditFields, false);
    const o = await call("GET", "/customers/" + own, HAS);
    assert.deepEqual(o.body.teammateActions, []);
  });

  await ok("user 29 never widened and never listed among experts", async () => {
    assert.deepEqual(scope.smcTicks({ id: 29, role: "salesperson", salespersonId: 3, customerScope: "assigned" }), []);
    const s2 = await call("GET", "/sales-admin/state", ADMIN);
    assert.ok(!s2.body.docs.teams.experts.some((e) => Number(e.userId) === 29));
  });

  await ok("Hasani's LIVE-like policy (team view + team write, legacy level) + all 8 ticks: stars and priority now open on Kazemi's customer; no customer moved", async () => {
    setRaw("e3", { customers: "team", loan_files: "team", customers_write: "team", loan_files_write: "team" });
    const s0 = await HTTP.stars(mate); assert.ok(denied(s0), "before: stars refused (" + s0.status + ")");
    const p0 = await call("POST", "/customers/" + prioCands[prioIdx++] + "/priority", HAS, { level: 1, reason: "x" }); assert.ok(denied(p0), "before: priority refused (" + p0.status + ")");
    setRaw("e3", { customers: "team", loan_files: "team", customers_write: "team", loan_files_write: "team", actions: ticks(...ALL) });
    for (const a of ALL) { const { ok: allowed, r } = await can(a); assert.equal(allowed, true, a + " " + r?.status + " " + String(JSON.stringify(r?.body)).slice(0, 160)); }
    assert.equal(spOf(mate), 6);
  });

  await ok("guarded tables untouched (team_sales_config, notification_settings, contracts, templates, loan_plans, users)", async () => {
    for (const t of guarded) assert.equal(hash("SELECT * FROM " + t + " ORDER BY rowid"), before[t], t);
  });
} catch (e) {
  failed++; console.log("not ok - fixture crashed ::", e?.stack || e);
} finally {
  try { server?.close(); } catch {}
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
  console.log("\n" + passed + " passed, " + failed + " failed");
  process.exit(failed ? 1 : 0);
}
