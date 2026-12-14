/**
 * t1102 «عملکرد من» blank for experts (live since RID 20261206220000).
 * Root cause: my-performance-v12.css carried `.mpv12 .pane{display:none}` (a leftover of the design prototype, scoped by t1006 on 2026-12-05
 * so it stopped hiding the Bale inbox, but then with the SAME specificity and LATER position than `.mpv12 .pane{display:block}`),
 * so every tab pane of /my-work (خلاصه / شاخص‌ها / تماس‌ها) was display:none for every expert. The API was always fine.
 *
 * 1. (always) CSS guard: no stylesheet may hide a bare `.pane` / `.mpv12 .pane`, and the cascade for <div class="mpv12"><div class="pane"> must end in block.
 * 2. (T1102_FIXTURE_DB=/path/copy-of-live.db) full app on a throwaway copy, one minted session per active expert: /my-work/me, /my-work (day, week, month),
 *    /my-work/kpis, /my-work/calls and /sales-performance/me answer 200 with the expert's own team and no colleague names.
 * Usage: [T1102_FIXTURE_DB=...] NODE_ENV=production node scripts/run-bundled-fixture.mjs scripts/t1102-my-work-experts-fixture.mjs
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";

let passed = 0, failed = 0;
const ok = async (name, fn) => { try { await fn(); passed++; console.log("ok -", name); } catch (e) { failed++; console.log("not ok -", name, "::", String(e?.message || e)); } };

/* ---------------- 1. CSS guard (no DB) ---------------- */
const SRC = path.resolve(process.cwd(), "../crm-dashboard/src")/* run from artifacts/api-server (npm run) */;
const cssFiles = [];
(function walk(d) { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p); else if (e.name.endsWith(".css")) cssFiles.push(p); } })(SRC);

/** Flat list of style rules in source order: { sel, body, file, at }. Handles @media/@supports nesting; skips @keyframes/@font-face bodies. */
function rulesOf(text, file) {
  text = text.replace(/\/\*[\s\S]*?\*\//g, "");
  const out = [];
  (function parse(s, at) {
    let i = 0;
    while (i < s.length) {
      const open = s.indexOf("{", i); if (open < 0) break;
      const head = s.slice(i, open).trim();
      let depth = 1, j = open + 1;
      while (j < s.length && depth) { const c = s[j]; if (c === "{") depth++; else if (c === "}") depth--; j++; }
      const body = s.slice(open + 1, j - 1);
      if (head.startsWith("@media") || head.startsWith("@supports") || head.startsWith("@layer")) parse(body, `${at} ${head}`.trim());
      else if (!head.startsWith("@")) out.push({ sel: head, body, file, at });
      i = j;
    }
  })(text, "");
  return out;
}
const allRules = cssFiles.flatMap((f) => rulesOf(fs.readFileSync(f, "utf8"), path.relative(SRC, f)));
const hides = (body) => /(^|[;\s])display\s*:\s*none\s*(!important)?\s*(;|$)/.test(body);
/** a selector whose compounds only use the classes mpv12/mpv11/pane, no attribute/:not/other class — i.e. it matches <div class=mpv12><div class=pane> */
const paneLike = (sel) => {
  const compounds = sel.trim().split(/\s*[>+~]\s*|\s+/).filter(Boolean);
  if (!compounds.length || !/(^|[^\w-])\.pane$/.test(compounds[compounds.length - 1])) return false;
  return compounds.every((c) => /^(\.(mpv12|mpv11|pane))+$/.test(c));
};

await ok("css: no stylesheet hides a bare .pane / .mpv12 .pane (the t1006 scoping kept the rule and still hid every tab)", () => {
  const bad = allRules.filter((r) => hides(r.body) && r.sel.split(",").some(paneLike)).map((r) => `${r.file}: ${r.sel}`);
  assert.deepEqual(bad, []);
});
await ok("css: cascade for <div class=mpv12><div class=pane> ends in display:block (declaration order, equal specificity)", () => {
  const hit = allRules.filter((r) => r.sel.split(",").some(paneLike));
  const last = [...hit].reverse().map((r) => /display\s*:\s*([a-z-]+)/.exec(r.body)?.[1]).find(Boolean);
  assert.equal(last, "block");
});
await ok("css: the page still hides a pane through the hidden attribute", () => {
  assert.ok(allRules.some((r) => /\.mpv12 \.pane\[hidden\]/.test(r.sel) && hides(r.body)));
});
await ok("css: Bale inbox panes keep their own scoped rules (nothing global added)", () => {
  assert.ok(!allRules.some((r) => r.sel.split(",").some((s) => s.trim() === ".pane") && hides(r.body)));
});

/* ---------------- 2. every active expert, full app, throwaway copy ---------------- */
const src = process.env.T1102_FIXTURE_DB;
if (!src || !fs.existsSync(src)) {
  console.log("SKIP expert API checks (set T1102_FIXTURE_DB to a copy of the DB)");
} else {
  assert.notEqual(fs.realpathSync(src), "/var/lib/nafisvam/customers.db", "refusing live DB");
  globalThis.__DatabaseSync = DatabaseSync;
  globalThis.fetch = async () => { throw new Error("no network in fixture"); };
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t1102-fx-")); const dbPath = path.join(dir, "crm.db");
  fs.copyFileSync(src, dbPath); fs.chmodSync(dbPath, 0o600);
  for (const k of Object.keys(process.env)) if (/IPPANEL|TELEGRAM|SMS|RELAY|BALE|OPENAI|DEEPSEEK|KAVENEGAR|VOIP|ISSABEL/i.test(k)) delete process.env[k];
  const SECRET = `fixture-only-${crypto.randomBytes(8).toString("hex")}-not-a-real-secret-0123456789`;
  Object.assign(process.env, { CRM_DATABASE_PATH: dbPath, NODE_ENV: "production", LOG_LEVEL: "warn", SESSION_SECRET: SECRET, SMS_DISABLED: "1", AI_INTEGRATIONS_OPENAI_BASE_URL: "http://127.0.0.1:9", AI_INTEGRATIONS_OPENAI_API_KEY: "fixture-placeholder" });
  const { execute, queryRows, queryRow } = await import("../src/lib/crm-db.ts");
  const app = (await import("../src/app.ts")).default;
  const sock = path.join(dir, "api.sock"); const server = app.listen(sock); await once(server, "listening");
  const call = (p, tok) => new Promise((res, rej) => {
    const rq = http.request({ socketPath: sock, path: "/api" + p, method: "GET", headers: { Cookie: `crm_session=${tok}` } }, (r) => {
      let s = ""; r.on("data", (c) => (s += c)); r.on("end", () => { let j; try { j = JSON.parse(s); } catch { j = s; } res({ status: r.statusCode, body: j }); });
    }); rq.on("error", rej); rq.end();
  });
  const session = (uid) => { const t = crypto.randomBytes(24).toString("base64url"); const h = crypto.createHmac("sha256", SECRET).update(t).digest("hex"); const now = new Date(); execute("INSERT INTO auth_sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)", [h, uid, new Date(+now + 864e5).toISOString(), now.toISOString()]); return t; };
  const flag = (k, v) => execute("INSERT INTO call_queue_settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [k, v]);
  flag("flag.my_performance_v1", "1"); flag("flag.my_performance_v12", "1"); flag("flag.sales_performance_v1", "1");
  const experts = queryRows("SELECT u.id, u.username, u.salesperson_id sp FROM users u JOIN salespersons s ON s.id=u.salesperson_id WHERE u.active=1 AND u.role='salesperson' AND u.id<>29 ORDER BY u.id");
  const names = new Set(queryRows("SELECT name FROM salespersons").map((r) => String(r.name)));
  const fp = () => JSON.stringify(["team_sales_config", "notification_settings", "customers"].map((t) => { try { return crypto.createHash("sha256").update(JSON.stringify(queryRows(t === "customers" ? "SELECT id, salesperson_id FROM customers ORDER BY id" : `SELECT * FROM ${t} ORDER BY rowid`))).digest("hex"); } catch { return "absent"; } }));
  const guardedBefore = fp();
  await ok(`there are active experts to check (${experts.length})`, () => assert.ok(experts.length >= 1));
  for (const u of experts) {
    const tok = session(u.id);
    await ok(`expert #${u.id}: /my-work/me can view, own team resolved`, async () => {
      const r = await call("/my-work/me", tok); assert.equal(r.status, 200); assert.equal(r.body.canView, true); assert.equal(r.body.v12, true);
      assert.equal(r.body.self.salespersonId, Number(u.sp));
    });
    for (const period of ["day", "week", "month"]) {
      await ok(`expert #${u.id}: /my-work?period=${period} answers with own numbers and team block`, async () => {
        const r = await call(`/my-work?period=${period}`, tok); assert.equal(r.status, 200);
        assert.equal(r.body.self.salespersonId, Number(u.sp)); assert.equal(typeof r.body.self.calls.value, "number");
        assert.ok(r.body.team && r.body.team.of >= 1, "team block");
        assert.ok(Array.isArray(r.body.trend.columns) && r.body.trend.columns.length >= 1);
        const txt = JSON.stringify(r.body);
        for (const n of names) if (n !== r.body.self.name && n.length > 3) assert.ok(!txt.includes(n), "no colleague name");
      });
    }
    await ok(`expert #${u.id}: /my-work/kpis and /my-work/calls answer`, async () => {
      const k = await call("/my-work/kpis?period=month", tok); assert.equal(k.status, 200); assert.ok(k.body.groups && k.body.groups.sales);
      const c = await call("/my-work/calls?period=month", tok); assert.equal(c.status, 200); assert.ok(Array.isArray(c.body.rows));
    });
    await ok(`expert #${u.id}: /sales-performance/me can view`, async () => {
      const r = await call("/sales-performance/me", tok); assert.equal(r.status, 200); assert.equal(r.body.canView, true);
    });
  }
  await ok("a registrar and an admin without a salesperson id still get 403 on /my-work (access unchanged)", async () => {
    const reg = queryRow("SELECT id FROM users WHERE active=1 AND role='registrar' ORDER BY id LIMIT 1");
    if (reg) assert.equal((await call("/my-work/me", session(Number(reg.id)))).status, 403);
    const adm = queryRow("SELECT id FROM users WHERE active=1 AND role='admin' AND salesperson_id IS NULL ORDER BY id LIMIT 1");
    if (adm) assert.equal((await call("/my-work/me", session(Number(adm.id)))).status, 403);
  });
  await ok("team_sales_config and notification_settings untouched; no customer moved", () => {
    assert.equal(fp(), guardedBefore);
  });
  server.close(); fs.rmSync(dir, { recursive: true, force: true });
}
console.log(`t1102 my-work: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
