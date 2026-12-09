// t1121: the sales manager's daily-list edits (smc_daily_override, «مدیریت فروش ← کارهای روزانه») on the expert's
// GET /daily-customer-inline/queue: added rows present + marked smc_manual, removed rows gone, manager `sort` honoured,
// «current»/currentId never point at a removed row. Runs on a COPY of a DB snapshot; refuses the live DB.
// Usage: T1121_DB=/path/snap.db node scripts/run-bundled-fixture.mjs scripts/t1121-manager-daily-assignment-fixture.mjs
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const src = process.env.T1121_DB;
if (!src) { console.log("SKIP (set T1121_DB)"); process.exit(0); }
assert.notEqual(fs.realpathSync(src), "/var/lib/nafisvam/customers.db", "refusing live DB");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t1121-fx-"));
const dbPath = path.join(dir, "crm.db");
fs.copyFileSync(src, dbPath);
Object.assign(process.env, { CRM_DATABASE_PATH: dbPath, NODE_ENV: "production", LOG_LEVEL: "warn",
  SESSION_SECRET: `fixture-only-${Math.random().toString(36).slice(2)}-not-a-real-secret-0123456789` });
process.env.AI_INTEGRATIONS_OPENAI_BASE_URL ||= "http://127.0.0.1:9";
process.env.AI_INTEGRATIONS_OPENAI_API_KEY ||= "fixture-placeholder";
globalThis.fetch = async () => { throw new Error("no network in fixture"); };

let passed = 0; const ok = async (n, f) => { await f(); passed++; console.log("ok -", n); };
let server;
try {
  const express = (await import("express")).default;
  const cookieParser = (await import("cookie-parser")).default;
  const db = await import("../src/lib/crm-db.ts");
  const auth = await import("../src/lib/auth.ts");
  const smc = await import("../src/lib/sales-manager-console.ts");
  const { default: router } = await import("../src/routes/index.ts");
  const { queryRow, queryRows, execute } = db;
  const tokens = {};
  for (const id of [3, 27]) {
    const tok = crypto.randomBytes(24).toString("base64url"); tokens[id] = tok;
    execute("INSERT INTO auth_sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)",
      [crypto.createHmac("sha256", process.env.SESSION_SECRET).update(tok).digest("hex"), id, new Date(Date.now() + 86400000).toISOString(), new Date().toISOString()]);
  }
  const app = express(); app.use(cookieParser()); app.use(express.json({ limit: "2mb" }));
  app.use("/api", auth.requireAuth, router);
  server = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
  const port = server.address().port;
  const call = (user, method, p, body) => new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const rq = http.request({ host: "127.0.0.1", port, method, path: `/api${p}`, headers: { cookie: `crm_session=${tokens[user]}`, ...(data ? { "content-type": "application/json" } : {}) } }, (res) => {
      let t = ""; res.setEncoding("utf8"); res.on("data", (c) => (t += c)); res.on("end", () => { let j = null; try { j = JSON.parse(t); } catch { j = t; } resolve({ status: res.statusCode, body: j }); });
    });
    rq.on("error", reject); if (data) rq.write(data); rq.end();
  });
  const EXPERT = 3; // m.ghasemi «خانم قاسمی», SMC expert e4
  const day = "2026-12-09";
  const expertQueue = async () => { const r = await call(EXPERT, "GET", "/daily-customer-inline/queue"); assert.equal(r.status, 200); assert.equal(r.body.date, day); return r.body; };
  const managerLive = () => smc.arrangeQueue("e4", day).rows.filter((r) => r.source !== "removed");

  const ov = queryRows("SELECT customer_id, action FROM smc_daily_override WHERE expert_id='e4' AND day=? AND undone_at IS NULL ORDER BY id", [day]);
  const adds = [...new Set(ov.filter((o) => o.action === "add").map((o) => Number(o.customer_id)))];
  const removes = new Set(ov.filter((o) => o.action === "remove").map((o) => Number(o.customer_id)));

  await ok("fixture has the manager's edits for e4 on 2026-12-09 (adds + removes)", () => {
    assert.ok(adds.length >= 20, `adds=${adds.length}`); assert.ok(removes.size >= 10, `removes=${removes.size}`);
  });

  const q = await expertQueue();
  const ids = new Set(q.items.map((x) => Number(x.customer_id)));

  await ok("every customer the manager added for today is on the expert's queue", () => {
    const missing = adds.filter((c) => !ids.has(c) && !removes.has(c));
    assert.deepEqual(missing, []);
  });

  await ok("every customer the manager removed for today is gone from the expert's open queue", () => {
    const still = q.items.filter((x) => removes.has(Number(x.customer_id)) && !x.done).map((x) => x.customer_id);
    assert.deepEqual(still, []);
  });

  await ok("manager-added rows carry the smc_manual marker (for the «مدیر فروش» chip)", () => {
    const added = q.items.filter((x) => String(x.id).startsWith("smc-"));
    assert.ok(added.length >= 20, `added=${added.length}`);
    assert.ok(added.every((x) => x.smc_manual === true));
  });

  await ok("expert's open list = manager's list (same customers, design = merge with explicit removes)", () => {
    const ex = new Set(q.items.filter((x) => !x.done).map((x) => Number(x.customer_id)));
    const mg = new Set(managerLive().map((r) => Number(r.customerId)));
    assert.deepEqual([...mg].filter((c) => !ex.has(c)), [], "manager rows missing on expert");
    assert.deepEqual([...ex].filter((c) => !mg.has(c)), [], "expert rows not on manager list");
  });

  await ok("order inside each block follows the manager's explicit sort (same as arrangeQueue)", () => {
    const blocks = q.blocks.length;
    for (let b = 0; b < blocks; b++) {
      const ex = q.items.filter((x) => x.blockIdx === b && !x.done && !x.urgent && !x.current).map((x) => Number(x.customer_id));
      const mg = managerLive().filter((r) => r.blockIdx === b && !r.locked).map((r) => Number(r.customerId)).filter((c) => ex.includes(c));
      assert.deepEqual(ex.filter((c) => mg.includes(c)), mg, `block ${b}`);
    }
  });

  await ok("currentId / «جاری» point at an item that is still on the list", () => {
    if (q.currentId != null) assert.ok(q.items.some((x) => x.id === q.currentId), `currentId ${q.currentId} missing`);
    assert.equal(q.items.filter((x) => x.current).length, q.items.some((x) => !x.done) ? 1 : 0);
  });

  await ok("synthetic: manager removes the expert's current row → current moves to the next open non-urgent row of the block", async () => {
    const before = await expertQueue();
    const cur = before.items.find((x) => x.id === before.currentId);
    assert.ok(cur, "has current");
    execute("INSERT INTO smc_daily_override(expert_id,day,customer_id,action,block_idx,sort,at_time,by_user_id,created_at,audit_id) VALUES('e4',?,?,'remove',NULL,NULL,NULL,27,?,NULL)",
      [day, cur.customer_id, new Date().toISOString()]);
    const after = await expertQueue();
    assert.ok(!after.items.some((x) => x.id === cur.id), "removed current gone");
    assert.notEqual(after.currentId, cur.id);
    const nc = after.items.find((x) => x.id === after.currentId);
    assert.ok(nc && !nc.done, "new current exists and is open");
    assert.equal(after.items.filter((x) => x.current).length, 1);
  });

  console.log(`\n${passed} passed`);
} catch (e) {
  console.error("FAIL", e); process.exitCode = 1;
} finally {
  server?.close(); fs.rmSync(dir, { recursive: true, force: true });
  setTimeout(() => process.exit(process.exitCode ?? 0), 50);
}
