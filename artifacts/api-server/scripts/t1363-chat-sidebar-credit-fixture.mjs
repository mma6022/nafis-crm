// t1363 (FSD-132): «زمینهٔ مشتری» credit rank priority + fuller call/notes history + 1-click staff rank save.
// Full middleware chain on a throwaway copy of the masked DB (never the live DB). No network.
// Usage: unshare -rn env T1363_FIXTURE_DB=/workspace/t861/masked.db NODE_ENV=production node scripts/run-bundled-fixture.mjs scripts/t1363-chat-sidebar-credit-fixture.mjs
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";

globalThis.fetch = async () => { throw new Error("no network in fixture"); };
const src = process.env.T1363_FIXTURE_DB || "/workspace/t861/masked.db";
assert.notEqual(fs.realpathSync(src), "/var/lib/nafisvam/customers.db", "refusing live DB");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t1363-fx-"));
const dbPath = path.join(dir, "crm.db");
fs.copyFileSync(src, dbPath); fs.chmodSync(dbPath, 0o600);
for (const k of Object.keys(process.env)) if (/IPPANEL|TELEGRAM|SMS|RELAY|BALE|OPENAI|DEEPSEEK|KAVENEGAR|VOIP|ISSABEL/i.test(k)) delete process.env[k];
const SECRET = "fixture-only-" + crypto.randomBytes(8).toString("hex") + "-not-a-real-secret-0123456789";
Object.assign(process.env, { CRM_DATABASE_PATH: dbPath, NODE_ENV: "production", LOG_LEVEL: "warn", SESSION_SECRET: SECRET, SMS_DISABLED: "1", BALE_BOT_WORKER: "0",
  AI_INTEGRATIONS_OPENAI_BASE_URL: "http://127.0.0.1:9", AI_INTEGRATIONS_OPENAI_API_KEY: "fixture-placeholder" });

let passed = 0, failed = 0;
const ok = async (name, fn) => { try { await fn(); passed++; console.log("ok -", name); } catch (e) { failed++; console.log("not ok -", name, "::", String(e?.message || e)); } };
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
  const router = (await import("../src/routes/index.ts")).default;
  const app = express();
  app.use(express.json({ limit: "2mb" }));
  app.use(cookieParser());
  app.use("/api", requireAuth, leadAnnotatorMask, makeRegistrarWriteGuard(() => db.crmDb), smcAccessLevelGuard, expertLockdownGuard, filesCarouselGuard, router);
  const sock = path.join(dir, "api.sock");
  server = app.listen(sock); await once(server, "listening");
  const flag = (k, v) => execute("INSERT INTO call_queue_settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [k, v]);
  flag("flag.bale_workspace_v1", "1"); flag("flag.bale_bot", "1");
  const tokFor = (uid) => { const tok = crypto.randomBytes(24).toString("base64url");
    execute("INSERT INTO auth_sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)", [crypto.createHmac("sha256", SECRET).update(tok).digest("hex"), uid, new Date(Date.now() + 864e5).toISOString(), new Date().toISOString()]); return tok; };
  const call = (method, p, tok, body) => new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const rq = http.request({ socketPath: sock, path: "/api" + p, method, headers: { Cookie: "crm_session=" + tok, ...(data ? { "Content-Type": "application/json", "Content-Length": data.length } : {}) } },
      (r) => { let b = ""; r.on("data", (c) => b += c); r.on("end", () => { let j = null; try { j = JSON.parse(b); } catch {} resolve({ status: r.statusCode, body: j }); }); });
    rq.on("error", reject); if (data) rq.write(data); rq.end();
  });

  const admin = tokFor(1);
  // chats: chat 25 = customer 401 (owner salesperson 3 = s.hasani user 2, bot owner user 2); find a chat whose bot owner is kazemi (user 8)
  const chats = queryRows("SELECT c.id, c.customer_id, b.user_id owner, cu.salesperson_id sp FROM bale_bot_chats c JOIN bale_bots b ON b.id=c.bot_id JOIN customers cu ON cu.id=c.customer_id WHERE c.customer_id IS NOT NULL");
  const chatOf = (cust) => chats.find((c) => Number(c.customer_id) === cust);
  const c401 = chatOf(401); assert.ok(c401, "chat for customer 401");

  // Build controlled customers for priority: pick 3 linked customers and reset their rank fields.
  const linked = [...new Set(chats.map((c) => Number(c.customer_id)))];
  const [pOff, pStaff, pDecl, pNone] = [401, ...linked.filter((x) => x !== 401)].slice(0, 4);
  for (const id of [pOff, pStaff, pDecl, pNone]) {
    execute("UPDATE customers SET credit_rank=NULL, credit_grade=NULL, credit_score=NULL, intake_credit_rank=NULL WHERE id=?", [id]);
    execute("DELETE FROM customer_credit_checks WHERE customer_id=?", [id]);
    try { execute("UPDATE customer_dossier SET credit_rank=NULL WHERE customer_id=?", [id]); } catch {}
  }
  const now = new Date().toISOString();
  execute("INSERT INTO customer_credit_checks(national_code,customer_id,provider,status,score,score_label,created_at,updated_at,completed_at) VALUES(?,?,?,?,?,?,?,?,?)", ["0000000000", pOff, "fixture", "report_generated", 612, "B2", now, now, now]);
  execute("UPDATE customers SET intake_credit_rank='D', credit_rank=NULL WHERE id=?", [pOff]);
  execute("UPDATE customers SET intake_credit_rank='C1' WHERE id=?", [pStaff]);
  const hasDossier = queryRow("SELECT 1 x FROM customer_dossier WHERE customer_id=?", [pDecl]);
  if (hasDossier) execute("UPDATE customer_dossier SET credit_rank='E3' WHERE customer_id=?", [pDecl]);
  else execute("INSERT INTO customer_dossier(customer_id, credit_rank, updated_at) VALUES(?,?,?)", [pDecl, "E3", now]);
  execute("UPDATE customer_dossier SET credit_rank='A' WHERE customer_id=?", [pStaff]).catch?.(() => {});
  try { if (!queryRow("SELECT 1 x FROM customer_dossier WHERE customer_id=?", [pStaff])) execute("INSERT INTO customer_dossier(customer_id, credit_rank, updated_at) VALUES(?,?,?)", [pStaff, "A", now]); else execute("UPDATE customer_dossier SET credit_rank='A' WHERE customer_id=?", [pStaff]); } catch {}

  const ctx = async (cust, tok = admin) => { const ch = chatOf(cust); const r = await call("GET", "/bale-workspace/chats/" + ch.id + "/context", tok); assert.equal(r.status, 200, JSON.stringify(r.body)); return r.body.context; };

  await ok("official inquiry wins over staff rank (official > staff)", async () => {
    const c = await ctx(pOff); assert.equal(c.restricted, false);
    assert.equal(c.credit.officialRank, "B2"); assert.equal(c.credit.officialScore, 612); assert.equal(c.credit.intakeRank, "D");
    assert.equal(c.credit.rank, "B2"); assert.equal(c.credit.rankSource, "official");
  });
  await ok("staff-entered rank wins over declared (staff > declared)", async () => {
    const c = await ctx(pStaff);
    assert.equal(c.credit.officialRank, null); assert.equal(c.credit.intakeRank, "C1"); assert.equal(c.credit.declaredRank, "A");
    assert.equal(c.credit.rank, "C1"); assert.equal(c.credit.rankSource, "staff");
  });
  await ok("declared rank used when no official / staff", async () => {
    const c = await ctx(pDecl);
    assert.equal(c.credit.declaredRank, "E3"); assert.equal(c.credit.rank, "E3"); assert.equal(c.credit.rankSource, "declared");
  });
  await ok("no rank → null / none", async () => {
    const c = await ctx(pNone);
    assert.equal(c.credit.rank, null); assert.equal(c.credit.rankSource, "none");
  });
  await ok("customers.credit_rank counts as official when no check row", async () => {
    execute("DELETE FROM customer_credit_checks WHERE customer_id=?", [pNone]);
    execute("UPDATE customers SET credit_rank='A1', credit_score=700 WHERE id=?", [pNone]);
    const c = await ctx(pNone); assert.equal(c.credit.rank, "A1"); assert.equal(c.credit.rankSource, "official"); assert.equal(c.credit.officialScore, 700);
  });

  await ok("call history returns > 6 logs (≤30) newest first with full expert_notes", async () => {
    const c = await ctx(401);
    assert.ok(c.calls.length > 6, "calls=" + c.calls.length); assert.ok(c.calls.length <= 30);
    for (let i = 1; i < c.calls.length; i++) assert.ok(c.calls[i - 1].at >= c.calls[i].at, "newest first");
    const withNotes = c.calls.filter((l) => l.expertNotes);
    assert.ok(withNotes.length > 0, "expert notes present");
    const dbNotes = queryRows("SELECT id, expert_notes FROM call_logs WHERE customer_id=401 AND TRIM(COALESCE(expert_notes,''))<>''");
    for (const l of withNotes) { const d = dbNotes.find((x) => Number(x.id) === Number(l.id)); assert.equal(l.expertNotes, String(d.expert_notes).trim(), "full note, not truncated"); }
    assert.ok(c.calls.some((l) => "customerRequest" in l));
    assert.ok(c.calls.some((l) => l.by), "expert name present");
  });

  const ch401 = chatOf(401);
  await ok("1-click save updates customers.intake_credit_rank, writes audit event, reflected in context", async () => {
    const before = queryRows("SELECT COUNT(*) n FROM customer_intake_events WHERE customer_id=401 AND kind='rank_change'")[0].n;
    const r = await call("PATCH", "/bale-workspace/chats/" + ch401.id + "/credit-rank", admin, { rank: "C2" });
    assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.rank, "C2");
    assert.equal(queryRow("SELECT intake_credit_rank r FROM customers WHERE id=401").r, "C2");
    const ev = queryRows("SELECT * FROM customer_intake_events WHERE customer_id=401 AND kind='rank_change' ORDER BY id DESC");
    assert.equal(ev.length, Number(before) + 1); assert.equal(ev[0].new_value, "C2"); assert.equal(Number(ev[0].actor_user_id), 1);
    const c = await ctx(401); assert.equal(c.credit.intakeRank, "C2");
    if (c.credit.rankSource !== "official") { assert.equal(c.credit.rank, "C2"); assert.equal(c.credit.rankSource, "staff"); }
  });
  await ok("invalid rank rejected (422), nothing changed", async () => {
    const r = await call("PATCH", "/bale-workspace/chats/" + ch401.id + "/credit-rank", admin, { rank: "Z9" });
    assert.equal(r.status, 422); assert.equal(queryRow("SELECT intake_credit_rank r FROM customers WHERE id=401").r, "C2");
    const r2 = await call("PATCH", "/bale-workspace/chats/" + ch401.id + "/credit-rank", admin, { rank: "unknown" });
    assert.equal(r2.status, 422);
  });
  await ok("owning expert can save rank on own customer's chat", async () => {
    const own = chats.find((c) => Number(c.owner) === 2 && Number(c.sp) === 3);
    assert.ok(own, "hasani chat");
    const r = await call("PATCH", "/bale-workspace/chats/" + own.id + "/credit-rank", tokFor(2), { rank: "B" });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(queryRow("SELECT intake_credit_rank r FROM customers WHERE id=?", [own.customer_id]).r, "B");
  });
  await ok("expert cannot change rank of another expert's inaccessible customer", async () => {
    // customer owned by salesperson 3 (hasani); attacker = kazemi user 8 (sp 6)
    const target = chats.find((c) => Number(c.sp) === 3);
    const before = queryRow("SELECT intake_credit_rank r FROM customers WHERE id=?", [target.customer_id]).r;
    const r = await call("PATCH", "/bale-workspace/chats/" + target.id + "/credit-rank", tokFor(8), { rank: "E" });
    assert.ok(r.status === 403 || r.status === 404, "status " + r.status + " " + JSON.stringify(r.body));
    assert.equal(queryRow("SELECT intake_credit_rank r FROM customers WHERE id=?", [target.customer_id]).r, before);
    const cx = await call("GET", "/bale-workspace/chats/" + target.id + "/context", tokFor(8));
    console.log("   (kazemi context on hasani chat:", cx.status, cx.body?.context?.restricted === true ? "restricted" : "full/none", ")");
  });
  await ok("unauthenticated request rejected", async () => {
    const r = await call("PATCH", "/bale-workspace/chats/" + ch401.id + "/credit-rank", "nope", { rank: "A" });
    assert.equal(r.status, 401);
  });
} finally {
  try { server?.close(); } catch {}
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log("# pass " + passed + " fail " + failed);
process.exit(failed ? 1 : 0);
