// t1159 fixture: «در حال انجام» count vs list pagination for sales experts.
// Root cause: smcEnforceGuard → narrow() replaced a paginated list's `total` with the number of rows kept on THAT page,
// so the customers list (50 per page), the priority kanban columns (15 per page) and the loan-applications list looked like one page.
// Usage: T1159_FIXTURE_DB=/workspace/t861/masked.db node scripts/run-bundled-fixture.mjs scripts/t1159-list-pagination-fixture.mjs
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const src = process.env.T1159_FIXTURE_DB || process.env.SMC_FIXTURE_DB;
if (!src) { console.log("SKIP (set T1159_FIXTURE_DB)"); process.exit(0); }
assert.notEqual(fs.realpathSync(src), "/var/lib/nafisvam/customers.db", "refusing live DB");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t1159-fx-"));
const dbPath = path.join(dir, "crm.db");
{
  const { DatabaseSync } = await import("node:sqlite");
  const s = new DatabaseSync(src, { readOnly: true });
  s.exec(`VACUUM INTO '${dbPath.replace(/'/g, "''")}'`);
  s.close();
}
fs.chmodSync(dbPath, 0o600);
Object.assign(process.env, { CRM_DATABASE_PATH: dbPath, NODE_ENV: "production", LOG_LEVEL: "warn",
  SESSION_SECRET: `fixture-only-${Math.random().toString(36).slice(2)}-not-a-real-secret-0123456789` });
process.env.AI_INTEGRATIONS_OPENAI_BASE_URL ||= "http://127.0.0.1:9";
process.env.AI_INTEGRATIONS_OPENAI_API_KEY ||= "fixture-placeholder";
globalThis.fetch = async () => { throw new Error("no network in fixture"); };

let passed = 0; const ok = async (n, f) => { await f(); passed++; console.log("ok -", n); };
let server;
try {
  const express = (await import("express")).default;
  const db = await import("../src/lib/crm-db.ts");
  const auth = await import("../src/lib/auth.ts");
  const { default: router } = await import("../src/routes/index.ts");
  const { queryRow, queryRows, execute } = db;

  // mirror the live flags this bug depends on (copy only)
  for (const [k, v] of [["flag.sales_manager_console_v1", "1"], ["flag.customers_priority_kanban_v1", "1"], ["flag.multi_team_v1", "1"]])
    execute("INSERT INTO call_queue_settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [k, v]);

  const ARASH = 6; // آرش اصلانیان, salesperson 5
  const tokens = {};
  for (const id of [1, 3, 5, ARASH]) {
    const tok = crypto.randomBytes(24).toString("base64url"); tokens[id] = tok;
    execute("INSERT INTO auth_sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)",
      [crypto.createHmac("sha256", process.env.SESSION_SECRET).update(tok).digest("hex"), id, new Date(Date.now() + 86400000).toISOString(), new Date().toISOString()]);
  }
  const cookieParser = (await import("cookie-parser")).default;
  const app = express(); app.use(cookieParser()); app.use(express.json({ limit: "2mb" }));
  app.use("/api", auth.requireAuth, router);
  server = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
  const port = server.address().port;
  const get = (user, p) => new Promise((resolve, reject) => {
    const rq = http.request({ host: "127.0.0.1", port, method: "GET", path: `/api${p}`, headers: { cookie: `crm_session=${tokens[user]}` } }, (res) => {
      let t = ""; res.setEncoding("utf8"); res.on("data", (c) => (t += c)); res.on("end", () => { let j = null; try { j = JSON.parse(t); } catch { j = t; } resolve({ status: res.statusCode, body: j }); });
    });
    rq.on("error", reject); rq.end();
  });

  const sp = Number(queryRow("SELECT salesperson_id s FROM users WHERE id=?", [ARASH]).s);
  assert.equal(sp, 5);
  const ownInProgress = Number(queryRow("SELECT COUNT(*) n FROM customers WHERE salesperson_id=? AND merged_into_customer_id IS NULL AND COALESCE(status,'in_progress')='in_progress'", [sp]).n);

  // Make sure this expert has > 50 «در حال انجام» customers (fixture copy only; no live writes).
  if (ownInProgress <= 50) {
    execute("UPDATE customers SET status='in_progress' WHERE salesperson_id=? AND merged_into_customer_id IS NULL AND status<>'in_progress'", [sp]);
  }
  const ownNow = Number(queryRow("SELECT COUNT(*) n FROM customers WHERE salesperson_id=? AND merged_into_customer_id IS NULL AND COALESCE(status,'in_progress')='in_progress'", [sp]).n);
  assert.ok(ownNow > 50, `fixture needs >50 in-progress customers, has ${ownNow}`);
  console.log(`fixture: user ${ARASH} (salesperson ${sp}) owns ${ownNow} in-progress customers`);

  // masked.db has no smc_settings: seed the live teams/access docs (configuration only, copied read-only from live).
  const smcLib = await import("../src/lib/sales-manager-console.ts");
  smcLib.ensureSmcSchema();
  const liveDocs = JSON.parse(fs.readFileSync(process.env.T1159_SMC_DOCS || "/workspace/t1159/smc-docs.json", "utf8"));
  for (const s of ["teams", "access"])
    execute("INSERT INTO smc_settings(section,payload_json,version,updated_at) VALUES(?,?,1,datetime('now')) ON CONFLICT(section) DO UPDATE SET payload_json=excluded.payload_json", [s, JSON.stringify(liveDocs[s])]);
  const setAccess = (level) => {
    const row = queryRow("SELECT payload_json p FROM smc_settings WHERE section='access'");
    const doc = row ? JSON.parse(row.p) : { policies: {} };
    doc.policies ||= {}; doc.policies.e5 = { ...(doc.policies.e5 || {}), customers: level, loan_files: level };
    if (row) execute("UPDATE smc_settings SET payload_json=? WHERE section='access'", [JSON.stringify(doc)]);
    else execute("INSERT INTO smc_settings(section,payload_json,version,updated_at) VALUES('access',?,1,datetime('now'))", [JSON.stringify(doc)]);
  };

  for (const level of ["own", "team"]) {
    setAccess(level);
    await ok(`[${level}] customers list, 50 per page: total is the full count (>50), not the page length`, async () => {
      const p1 = await get(ARASH, "/customers?status=in_progress&limit=50&offset=0");
      assert.equal(p1.status, 200);
      assert.equal(p1.body.items.length, 50);
      assert.ok(p1.body.total > 50, `total ${p1.body.total} should exceed 50`);
      if (level === "own") assert.ok(p1.body.total >= ownNow, `total ${p1.body.total} < own in-progress ${ownNow}`);
      const p2 = await get(ARASH, "/customers?status=in_progress&limit=50&offset=50");
      assert.equal(p2.status, 200);
      assert.equal(p2.body.total, p1.body.total, "total stable across pages");
      assert.equal(p2.body.items.length, Math.min(50, p1.body.total - 50));
      const ids1 = new Set(p1.body.items.map((x) => x.id));
      assert.ok(p2.body.items.every((x) => !ids1.has(x.id)), "page 2 has different rows");
      // walk all pages: union equals total
      const seen = new Set();
      for (let off = 0; off < p1.body.total; off += 50) {
        const pg = await get(ARASH, `/customers?status=in_progress&limit=50&offset=${off}`);
        for (const it of pg.body.items) seen.add(it.id);
      }
      assert.equal(seen.size, p1.body.total, "all pages together return exactly total rows");
      console.log(`   [${level}] list total=${p1.body.total}, page1=${p1.body.items.length}, page2=${p2.body.items.length}`);
    });
    await ok(`[${level}] customers list, 10 per page: total independent of page size`, async () => {
      const a = await get(ARASH, "/customers?status=in_progress&limit=10&offset=0");
      const b = await get(ARASH, "/customers?status=in_progress&limit=50&offset=0");
      assert.equal(a.body.items.length, 10);
      assert.equal(a.body.total, b.body.total);
    });
    await ok(`[${level}] priority kanban columns report the column total, so «بیشتر» can load the rest`, async () => {
      let sum = 0;
      for (const q of ["priority=1", "priority=2", "priority=3", "hasPriority=false"]) {
        const r = await get(ARASH, `/customers?status=in_progress&sortBy=boardTags&${q}&offset=0&limit=15`);
        assert.equal(r.status, 200);
        assert.ok(r.body.total >= r.body.items.length);
        if (r.body.total > 15) assert.equal(r.body.items.length, 15);
        if (r.body.total > r.body.items.length) {
          const nx = await get(ARASH, `/customers?status=in_progress&sortBy=boardTags&${q}&offset=${r.body.items.length}&limit=15`);
          assert.ok(nx.body.items.length > 0, `${q}: next column page empty while total>${r.body.items.length}`);
        }
        sum += r.body.total;
      }
      const all = await get(ARASH, "/customers?status=in_progress&limit=50&offset=0");
      assert.equal(sum, all.body.total, "column totals add up to the in-progress list total");
    });
    await ok(`[${level}] loan-applications list keeps its full total`, async () => {
      const a = await get(ARASH, "/loan-applications?page=1&limit=5");
      const b = await get(ARASH, "/loan-applications?page=1&limit=20");
      assert.equal(a.status, 200);
      assert.equal(a.body.total, b.body.total);
      if (a.body.total > 5) assert.equal(a.body.items.length, 5);
    });
    await ok(`[${level}] scope unchanged: expert never receives customers outside the allowed owners`, async () => {
      const allowed = new Set([sp]);
      if (level === "team") {
        const t = JSON.parse(queryRow("SELECT payload_json p FROM smc_settings WHERE section='teams'").p);
        const me = t.experts.find((e) => Number(e.userId) === ARASH);
        for (const e of t.experts) if (me && e.teamId === me.teamId && e.salespersonId) allowed.add(Number(e.salespersonId));
      }
      for (const other of [3, 4, 6, 20]) {
        const r = await get(ARASH, `/customers?limit=50&salespersonId=${other}`);
        assert.equal(r.status, 200);
        for (const it of r.body.items) assert.ok(allowed.has(Number(it.salespersonId)), `owner ${it.salespersonId} outside ${[...allowed]}`);
      }
      const r = await get(ARASH, "/customers?limit=1000");
      for (const it of r.body.items) assert.ok(allowed.has(Number(it.salespersonId)));
      assert.equal(r.body.items.length, Math.min(1000, r.body.total));
    });
  }

  await ok("admin and sales manager totals unchanged by the guard (guard skips managers)", async () => {
    for (const u of [1, 5]) {
      const a = await get(u, "/customers?status=in_progress&limit=10&offset=0");
      const b = await get(u, "/customers?status=in_progress&limit=50&offset=0");
      assert.equal(a.body.total, b.body.total);
      assert.ok(a.body.total > 50);
    }
  });

  await ok("flag OFF: totals unchanged (guard inactive)", async () => {
    execute("UPDATE call_queue_settings SET value='0' WHERE key='flag.sales_manager_console_v1'");
    const a = await get(ARASH, "/customers?status=in_progress&limit=10&offset=0");
    assert.ok(a.body.total > 10);
    execute("UPDATE call_queue_settings SET value='1' WHERE key='flag.sales_manager_console_v1'");
  });

  console.log(`t1159-list-pagination: ${passed} passed`);
} catch (e) {
  console.error("FAIL", e);
  process.exitCode = 1;
} finally {
  if (server) server.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
