// t1122: «پیام انبوه از ربات اصلی بله» + «تیک وضعیت پیام». Synthetic data on a temp copy of a masked DB (never the live DB).
// Every Bale call is a mock (setBroadcastSender) and global fetch throws: no real message, no SMS, no token is ever opened.
// Covers: flag OFF = no UI / 404 / no tables; permission hiding (sales_manager, salesperson, never-user) + grants; audience
// classification sums; /stop opt-out at inbound and at send time; token bucket rate; live-chat priority; one campaign per bot;
// 429 / permanent / temporary errors; CSV formula guard; ticks mode basic (never delivered/seen).
// Usage: NODE_ENV=production node scripts/run-bundled-fixture.mjs scripts/t1122-bale-broadcast-fixture.mjs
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

const src = process.env.T1122_FIXTURE_DB || "/workspace/t861/masked.db";
if (!fs.existsSync(src)) { console.log("SKIP (missing T1122_FIXTURE_DB)"); process.exit(0); }
assert.notEqual(fs.realpathSync(src), "/var/lib/nafisvam/customers.db", "refusing live DB");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t1122-fx-"));
const dbPath = path.join(dir, "crm.db");
fs.copyFileSync(src, dbPath); fs.chmodSync(dbPath, 0o600);
for (const k of Object.keys(process.env)) if (/IPPANEL|TELEGRAM|SMS|RELAY|BALE|OPENAI|DEEPSEEK|KAVENEGAR|VOIP|ISSABEL/i.test(k)) delete process.env[k];
const SECRET = `fixture-only-${crypto.randomBytes(8).toString("hex")}-not-a-real-secret-0123456789`;
Object.assign(process.env, { CRM_DATABASE_PATH: dbPath, NODE_ENV: "production", LOG_LEVEL: "warn", SESSION_SECRET: SECRET, SMS_DISABLED: "1",
  BALE_BOT_WORKER: "0", BALE_WORKER: "0", CRM_FILES_DIR: path.join(dir, "files"), AI_INTEGRATIONS_OPENAI_BASE_URL: "http://127.0.0.1:9", AI_INTEGRATIONS_OPENAI_API_KEY: "fixture-placeholder" });

let passed = 0, failed = 0;
const ok = async (name, fn) => { const t0 = Date.now(); try { await fn(); passed++; console.log("ok -", name, `(${Date.now() - t0}ms)`); } catch (e) { failed++; console.log("not ok -", name, "::", String(e?.message || e), "\n   ", String(e?.stack || "").split("\n").slice(1, 4).join(" | ")); } };
let server;
try {
  const db = await import("../src/lib/crm-db.ts");
  const { execute, executeChanges, queryRow, queryRows } = db;
  const express = (await import("express")).default;
  const cookieParser = (await import("cookie-parser")).default;
  const { requireAuth } = await import("../src/lib/auth.ts");
  const router = (await import("../src/routes/index.ts")).default;
  const B = await import("../src/lib/bale-broadcast.ts");
  const BB = await import("../src/lib/bale-bot.ts");
  const app = express(); app.use(express.json({ limit: "2mb" })); app.use(cookieParser());
  const { mountBroadcastClickRedirect } = await import("../src/routes/bale-broadcast.ts"); mountBroadcastClickRedirect(app); // before auth, as in app.ts
  app.use("/api", requireAuth, router);
  const sock = path.join(dir, "api.sock"); server = app.listen(sock); await once(server, "listening");
  const call = (method, p, tok, body) => new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const rq = http.request({ socketPath: sock, path: "/api" + p, method, headers: { Cookie: `crm_session=${tok}`, ...(data ? { "Content-Type": "application/json", "Content-Length": data.length } : {}) } }, (r) => {
      let s = ""; r.on("data", (c) => (s += c)); r.on("end", () => { let j = null; try { j = JSON.parse(s); } catch { j = s; } resolve({ status: r.statusCode, body: j }); }); });
    rq.on("error", reject); if (data) rq.write(data); rq.end();
  });
  const session = (uid) => { const t = crypto.randomBytes(24).toString("base64url"); const h = crypto.createHmac("sha256", SECRET).update(t).digest("hex"); const n = new Date();
    execute("INSERT INTO auth_sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)", [h, uid, new Date(+n + 864e5).toISOString(), n.toISOString()]); return t; };
  const flag = (k, v) => v == null ? execute("DELETE FROM call_queue_settings WHERE key=?", [k]) : execute("INSERT INTO call_queue_settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [k, v]);
  const tableExists = (t) => !!queryRow("SELECT 1 hit FROM sqlite_master WHERE type='table' AND name=?", [t]);
  const ADMIN = session(1), SM = session(5), SP = session(28), NEVER = session(29);
  const uAdmin = { id: 1, role: "admin", baseRole: "admin", salesManager: false, fullName: "مدیر", mobile: "09127000040" };

  // Mocked Bale: records every call, never touches the network.
  const calls = []; let mode = () => ({ ok: true, result: { message_id: 1000 + calls.length } });
  B.setBroadcastSender(async (token, method, body) => { calls.push({ token, method, body, at: clock.t }); return mode(body); });
  B.setBroadcastToken((bot) => (bot && bot.status === "on" ? "FAKE-TOKEN-fixture" : null));
  const clock = { t: Date.now() };
  const sleep = async (ms) => { clock.t += ms; };

  flag(B.BBC_FLAG, null); flag(B.BBC_TICKS_FLAG, null);
  await ok("flag OFF: /me enabled:false, other routes 404, ticks off, no table created, worker idle", async () => {
    let r = await call("GET", "/bale/broadcast/me", ADMIN); assert.equal(r.status, 200); assert.equal(r.body.enabled, false); assert.equal(r.body.canSend, false);
    for (const p of ["/bale/broadcast/overview", "/bale/broadcast/campaigns", "/bale/broadcast/grants", "/bale/broadcast/template.xlsx"]) assert.equal((await call("GET", p, ADMIN)).status, 404, p);
    assert.equal((await call("POST", "/bale/broadcast/campaigns", ADMIN, {})).status, 404);
    r = await call("GET", "/bale/ticks/me", ADMIN); assert.equal(r.body.enabled, false); assert.equal(r.body.mode, "basic");
    assert.equal((await call("GET", "/bale/ticks/chats?ids=1", ADMIN)).status, 404);
    const w = new B.BroadcastWorker({ now: () => clock.t, sleep }); await w.tick();
    assert.equal(B.bcOnInbound({ id: 5, user_id: 0 }, 1, "/stop"), null);
    assert.ok(!tableExists("bale_campaigns") && !tableExists("bale_opt_outs") && !tableExists("bale_broadcast_grants"), "no table while OFF");
    assert.equal(calls.length, 0);
  });

  // ---- synthetic shared bot + chats (scratch DB only) ----
  flag(B.BBC_FLAG, "1"); flag("flag.bale_bot", "1");
  executeChanges("UPDATE bale_bots SET status='on', token_ct='fixture-not-a-token', bot_username='nafisvam_bot', bot_name='نفیس وام' WHERE user_id=0");
  const SB = Number(queryRow("SELECT id FROM bale_bots WHERE user_id=0").id);
  const ph = (i) => `0912${String(7000000 + i)}`;
  const chatRows = [];
  for (let i = 1; i <= 40; i++) chatRows.push(execute("INSERT INTO bale_bot_chats(bot_id,chat_id,bale_user_id,first_name,verified_phone,unread,created_at) VALUES(?,?,?,?,?,0,datetime('now'))", [SB, `fx-${i}`, `u${i}`, `fx${i}`, ph(i)]));
  execute("INSERT INTO bale_bot_chats(bot_id,chat_id,verified_phone,unread,created_at) VALUES(?,?,?,0,datetime('now'))", [SB, "tel:09127999999", "09127999999"]); // paid placeholder: never reachable
  executeChanges("UPDATE users SET mobile=? WHERE id=1", [ph(40)]); // admin's own Bale = chat 40
  const rows = (list) => list.map((p, i) => [p, `نام${i}`, `خانواده${i}`, String(500 + i)]);

  await ok("permission: main admin + sales_manager (r3 code default) can; salesperson / never-user cannot (button hidden, 403)", async () => {
    let r = await call("GET", "/bale/broadcast/me", ADMIN); assert.equal(r.body.enabled, true); assert.equal(r.body.canSend, true); assert.equal(r.body.isMainAdmin, true);
    assert.equal(r.body.rate, 3); assert.equal(r.body.permission, "bale.broadcast.send");
    r = await call("GET", "/bale/broadcast/me", SM); assert.equal(r.body.canSend, true, "sales_manager has send by default (r3)");
    assert.equal(queryRow("SELECT COUNT(*) n FROM bale_broadcast_grants").n, 0, "no grant row written for the default");
    for (const t of [SP, NEVER]) {
      r = await call("GET", "/bale/broadcast/me", t); assert.ok(r.status === 401 || r.body.canSend === false, `status ${r.status}`); if (r.status === 401) continue; assert.equal(r.body.canSend, false); assert.equal(r.body.canView, false);
      assert.equal((await call("GET", "/bale/broadcast/overview", t)).status, 403);
      assert.equal((await call("POST", "/bale/broadcast/campaigns", t, { source_type: "excel" })).status, 403);
      assert.equal((await call("GET", "/bale/broadcast/grants", t)).status, 403);
    }
    assert.ok(!(await import("../src/lib/access-control.ts")).PERMISSIONS?.includes?.("bale.broadcast.send"), "not in the implicit-all PERMISSIONS list");
  });
  await ok("grants: admin grants salesperson → can send; revoke → hidden again; admin role fixed; sales_manager: default ON → revoke → re-grant (override record)", async () => {
    let r = await call("PUT", "/bale/broadcast/grants", ADMIN, { role: "salesperson", permission: "bale.broadcast.send", on: true }); assert.equal(r.status, 200);
    assert.equal((await call("GET", "/bale/broadcast/me", SP)).body.canSend, true);
    assert.equal((await call("PUT", "/bale/broadcast/grants", SM, { role: "salesperson", permission: "bale.broadcast.send", on: true })).status, 403, "only the main admin grants");
    r = await call("PUT", "/bale/broadcast/grants", ADMIN, { role: "salesperson", permission: "bale.broadcast.send", on: false }); assert.equal(r.status, 200);
    assert.equal((await call("GET", "/bale/broadcast/me", SP)).body.canSend, false);
    const smRow = async () => (await call("GET", "/bale/broadcast/grants", ADMIN)).body.roles.find((x) => x.slug === "sales_manager");
    let sm = await smRow(); assert.equal(sm.send, true, "default ON"); assert.equal(sm.fixed, false, "not locked");
    assert.equal(queryRow("SELECT COUNT(*) n FROM bale_broadcast_grant_overrides").n, 0, "no override row before any change");
    r = await call("PUT", "/bale/broadcast/grants", ADMIN, { role: "sales_manager", permission: "bale.broadcast.send", on: false }); assert.equal(r.status, 200);
    sm = await smRow(); assert.equal(sm.send, false, "revoked");
    assert.equal((await call("GET", "/bale/broadcast/me", SM)).body.canSend, false);
    assert.equal((await call("GET", "/bale/broadcast/overview", SM)).status, 403);
    const ovr = queryRows("SELECT role_slug, permission, allowed FROM bale_broadcast_grant_overrides"); assert.equal(ovr.length, 1); assert.equal(ovr[0].role_slug, "sales_manager"); assert.equal(ovr[0].permission, "bale.broadcast.send"); assert.equal(ovr[0].allowed, 0);
    r = await call("PUT", "/bale/broadcast/grants", ADMIN, { role: "sales_manager", permission: "bale.broadcast.send", on: true }); assert.equal(r.status, 200);
    sm = await smRow(); assert.equal(sm.send, true, "re-granted");
    assert.equal((await call("GET", "/bale/broadcast/me", SM)).body.canSend, true);
    assert.equal(queryRow("SELECT allowed FROM bale_broadcast_grant_overrides WHERE role_slug='sales_manager'").allowed, 1);
    assert.equal((await call("PUT", "/bale/broadcast/grants", ADMIN, { role: "admin", permission: "bale.broadcast.send", on: false })).status, 400);
    const nv = await call("GET", "/bale/broadcast/me", NEVER); assert.ok(nv.status === 401 || nv.body.canSend === false, "user 29 never");
    assert.equal(B.bcCan({ id: 29, role: "admin", baseRole: "admin" }, "bale.broadcast.send"), false, "user 29 never, even as admin");
    assert.equal((await call("PUT", "/bale/broadcast/rate", ADMIN, { rate: 9 })).status, 400);
  });

  await ok("audience classify: bad → dup → opt → nobale → ok, sum = total", async () => {
    B.optOut({ phone: ph(3), baleUserId: "u3", chatRow: chatRows[2], source: "staff", byUser: 1 });
    const list = [ph(1), ph(2), "0912", ph(1), ph(3), "09129999999", "+98 912 700 0004", "۰۹۱۲۷۰۰۰۰۰۵", "09127999999"];
    const p = B.audiencePreview(uAdmin, "excel", { rows: rows(list) });
    assert.deepEqual(p.counts, { total: 9, ok: 4, nobale: 2, opt: 1, dup: 1, bad: 1 });
    assert.equal(p.counts.ok + p.counts.nobale + p.counts.opt + p.counts.dup + p.counts.bad, p.counts.total);
    B.revokeOptOut(ph(3), "u3", 1);
  });
  await ok("message: opt-out line always appended, {نام} fallback, limits and https buttons enforced", async () => {
    const t = B.renderText("سلام {نام} عزیز", { first: "", last: null });
    assert.ok(t.endsWith("\n\nلغو دریافت: /stop")); assert.ok(t.includes("مشتری گرامی"));
    assert.throws(() => B.validateMessage("x".repeat(4090), [], false), /text_long/);
    assert.throws(() => B.validateMessage("x".repeat(1010), [], true), /text_long/);
    assert.throws(() => B.validateMessage("hi", [{ label: "a", url: "http://x.ir" }], false), /button_url/);
    assert.throws(() => B.validateMessage("hi", [1, 2, 3, 4].map(() => ({ label: "a", url: "https://x.ir" })), false), /buttons/);
    B.validateMessage("hi", [{ label: "ثبت", url: "https://nafisvam.com" }], false);
  });

  const mk = async (phones, extra = {}) => {
    const c = B.saveDraft(uAdmin, null, { name: "fx", source_type: "excel", source_ref: { fileName: "a.xlsx", size: 10, rows: rows(phones) }, message_text: "سلام {نام}", send_mode: "now", ...extra });
    return B.confirmCampaign(uAdmin, c.id, { confirmed: true });
  };
  await ok("confirm: needs «مطمئنم», freezes recipients, drops Excel rows, no time window («همین الان» at 23:30 Tehran is fine)", async () => {
    const c = B.saveDraft(uAdmin, null, { source_type: "excel", source_ref: { rows: rows([ph(1)]) }, message_text: "x" });
    assert.throws(() => B.confirmCampaign(uAdmin, c.id, {}), /not_confirmed/);
    const late = new Date(); // whatever the clock says; there is no 9–21 window
    const done = B.confirmCampaign(uAdmin, c.id, { confirmed: true }); assert.equal(done.status, "scheduled"); assert.ok(Date.parse(done.scheduled_at) <= Date.now() + 1000 && late);
    assert.equal(JSON.parse(done.source_ref).rows, undefined, "excel rows not kept after confirm");
    assert.equal(queryRow("SELECT COUNT(*) n FROM bale_campaign_recipients WHERE campaign_id=?", [c.id]).n, 1);
    B.cancelCampaign(uAdmin, c.id);
  });

  await ok("token bucket: never more than rate/s (3/s default, burst ≤ rate)", async () => {
    const b = new B.TokenBucket(3, () => clock.t); let sent = 0; const t0 = clock.t;
    while (clock.t - t0 < 10_000) { if (b.take()) sent++; else clock.t += b.waitMs(); }
    assert.ok(sent <= 31 && sent >= 29, `sent=${sent} in 10s`);
  });

  await ok("worker: sends at 3/s, every message mocked, opt-out line present, chat row + preview written", async () => {
    calls.length = 0;
    const c = await mk([ph(1), ph(2), ph(4), ph(5), ph(6), ph(7)]);
    const w = new B.BroadcastWorker({ now: () => clock.t, sleep }, { budgetMs: 10_000 });
    const t0 = clock.t; await w.tick();
    assert.equal(calls.length, 6); assert.ok(calls.every((x) => x.method === "sendMessage" && x.token === "FAKE-TOKEN-fixture"));
    assert.ok(calls.every((x) => String(x.body.text).endsWith("لغو دریافت: /stop")));
    const span = calls[5].at - calls[0].at; assert.ok(span >= 1600, `6 msgs at 3/s need ≥ ~1.67s, got ${span}ms`);
    for (let i = 1; i < 6; i++) assert.ok(calls[i].at - calls[i - 1].at >= 300, "≥ 1/3 s apart");
    assert.ok(clock.t >= t0);
    await w.tick();
    const cc = B.campaignById(c.id); assert.equal(cc.status, "completed"); assert.equal(B.counters(c.id).sent, 6);
    const m = queryRow("SELECT * FROM bale_bot_messages WHERE id=(SELECT chat_message_id FROM bale_campaign_recipients WHERE campaign_id=? LIMIT 1)", [c.id]);
    assert.equal(m.status, "sent"); assert.equal(m.dir, "out");
    const v = BB.messageView(m); assert.equal(v.campaign, true); assert.equal(v.canEdit, false);
    assert.match(queryRow("SELECT last_preview p FROM bale_bot_chats WHERE id=?", [chatRows[0]]).p, /^پیام تبلیغاتی: /);
    assert.equal(queryRow("SELECT COUNT(*) n FROM bale_bot_messages WHERE status='sending'").n, 0, "never left in the live outbox");
  });

  await ok("priority: a due live-chat outbox row makes the campaign wait; it resumes once the reply is sent", async () => {
    calls.length = 0;
    const live = execute("INSERT INTO bale_bot_messages(chat_row,dir,kind,text,status,created_at) VALUES(?,'out','text','پاسخ کارشناس','sending',datetime('now'))", [chatRows[10]]);
    const c = await mk([ph(11), ph(12)]);
    const w = new B.BroadcastWorker({ now: () => clock.t, sleep }, { budgetMs: 2000 });
    await w.tick(); assert.equal(calls.length, 0, "yielded to the live reply");
    executeChanges("UPDATE bale_bot_messages SET status='sent' WHERE id=?", [live]);
    const w2 = new B.BroadcastWorker({ now: () => clock.t, sleep }, { budgetMs: 5000 }); await w2.tick(); await w2.tick();
    assert.equal(calls.length, 2); assert.equal(B.campaignById(c.id).status, "completed");
  });

  await ok("one running campaign per bot: the second waits until the first completes", async () => {
    calls.length = 0;
    const a = await mk([ph(13), ph(14), ph(15)]); const b = await mk([ph(16), ph(17)]);
    const w = new B.BroadcastWorker({ now: () => clock.t, sleep }, { budgetMs: 400 });
    w.promote(); assert.equal(B.campaignById(a.id).status, "sending"); assert.equal(B.campaignById(b.id).status, "scheduled");
    assert.equal(queryRow("SELECT COUNT(*) n FROM bale_campaigns WHERE bot_id=? AND status='sending'", [SB]).n, 1);
    for (let i = 0; i < 20 && B.campaignById(b.id).status !== "completed"; i++) { await w.tick(); assert.ok(queryRow("SELECT COUNT(*) n FROM bale_campaigns WHERE bot_id=? AND status='sending'", [SB]).n <= 1); }
    const order = calls.map((x) => x.body.chat_id); assert.deepEqual(order, ["fx-13", "fx-14", "fx-15", "fx-16", "fx-17"]);
    assert.equal(B.campaignById(a.id).status, "completed"); assert.equal(B.campaignById(b.id).status, "completed");
  });

  await ok("/stop: inbound opt-out (reply queued once), skipped at send time, excluded from later audiences; plain /start revokes", async () => {
    calls.length = 0;
    const c = await mk([ph(20), ph(21)]);
    // the customer sends /stop after the campaign was frozen
    const r = BB.storeUpdate(BB.botById(SB), { update_id: 990001, message: { message_id: 7, chat: { id: "fx-21", type: "private" }, from: { id: "u21", first_name: "fx21" }, text: "/stop" } });
    assert.deepEqual(r, []);
    assert.ok(B.isOptedOut(ph(21), "u21"));
    const reply = queryRows("SELECT * FROM bale_bot_messages WHERE chat_row=? AND dir='out' AND status='sending'", [chatRows[20]]); assert.equal(reply.length, 1); assert.match(reply[0].text, /دیگر پیام تبلیغاتی/);
    executeChanges("UPDATE bale_bot_messages SET status='sent' WHERE id=?", [reply[0].id]); // the live worker would send it; never here
    const w = new B.BroadcastWorker({ now: () => clock.t, sleep }, { budgetMs: 5000 }); await w.tick(); await w.tick();
    assert.deepEqual(calls.map((x) => x.body.chat_id), ["fx-20"]);
    assert.equal(queryRow("SELECT status FROM bale_campaign_recipients WHERE campaign_id=? AND phone=?", [c.id, ph(21)]).status, "skipped_opted_out");
    assert.equal(B.audiencePreview(uAdmin, "excel", { rows: rows([ph(21)]) }).counts.opt, 1);
    BB.storeUpdate(BB.botById(SB), { update_id: 990002, message: { message_id: 8, chat: { id: "fx-21", type: "private" }, from: { id: "u21" }, text: "/start abc" } });
    assert.ok(B.isOptedOut(ph(21), "u21"), "a start-link does not revoke");
    BB.storeUpdate(BB.botById(SB), { update_id: 990003, message: { message_id: 9, chat: { id: "fx-21", type: "private" }, from: { id: "u21" }, text: "/start" } });
    assert.ok(!B.isOptedOut(ph(21), "u21"));
    // whatever the existing bot flows queued for these synthetic updates stays in the live outbox (sent by the live worker, mocked off here)
    const other = queryRows("SELECT id, text FROM bale_bot_messages WHERE dir='out' AND status='sending'");
    assert.ok(other.every((m) => !String(m.text ?? "").includes("لغو دریافت")), "no campaign text in the live outbox");
    executeChanges("UPDATE bale_bot_messages SET status='sent' WHERE dir='out' AND status='sending'");
  });

  await ok("errors: 429 holds + slows + pauses after 3; 403 permanent; 5xx retried ≤3; 401 pauses bot_off; retry only temporary", async () => {
    calls.length = 0;
    mode = () => ({ ok: false, code: 429, description: "Too Many Requests", retryAfter: 2 });
    const c = await mk([ph(22), ph(23)]);
    const w = new B.BroadcastWorker({ now: () => clock.t, sleep }, { budgetMs: 1000 });
    for (let i = 0; i < 10 && B.campaignById(c.id).status !== "paused"; i++) { await w.tick(); clock.t += 2500; }
    assert.equal(B.campaignById(c.id).status, "paused"); assert.equal(B.campaignById(c.id).paused_reason, "rate_limited");
    assert.equal(B.counters(c.id).queued, 2, "nothing lost on 429");
    B.cancelCampaign(uAdmin, c.id);
    mode = (body) => body.chat_id === "fx-24" ? { ok: false, code: 403, description: "Forbidden" } : { ok: false, code: 502, description: "Bad Gateway" };
    const d = await mk([ph(24), ph(25)]);
    const w2 = new B.BroadcastWorker({ now: () => clock.t, sleep }, { budgetMs: 1000 });
    for (let i = 0; i < 10 && B.campaignById(d.id).status !== "completed"; i++) { await w2.tick(); clock.t += 60_000; }
    const st = Object.fromEntries(queryRows("SELECT phone, status, error_kind, attempts FROM bale_campaign_recipients WHERE campaign_id=?", [d.id]).map((r) => [r.phone, r]));
    assert.equal(st[ph(24)].error_kind, "perm"); assert.equal(st[ph(25)].error_kind, "temp"); assert.equal(st[ph(25)].attempts, 3);
    assert.equal(B.audiencePreview(uAdmin, "excel", { rows: rows([ph(24)]) }).counts.nobale, 1, "blocked chat = بدون بله until it writes again");
    const failedMsg = queryRow("SELECT * FROM bale_bot_messages WHERE id=?", [queryRow("SELECT chat_message_id m FROM bale_campaign_recipients WHERE campaign_id=? AND phone=?", [d.id, ph(24)]).m]);
    assert.equal(BB.messageView(failedMsg).retryable, false, "campaign failures are never re-sent from the chat");
    mode = () => ({ ok: true, result: { message_id: 1 } });
    const r = B.retryFailed(uAdmin, d.id); assert.equal(r.retried, 1, "only the temporary one");
    mode = () => ({ ok: false, code: 401, description: "Unauthorized" });
    const w3 = new B.BroadcastWorker({ now: () => clock.t, sleep }, { budgetMs: 1000 }); await w3.tick();
    assert.equal(B.campaignById(d.id).status, "paused"); assert.equal(B.campaignById(d.id).paused_reason, "bot_off");
    mode = () => ({ ok: true, result: { message_id: 1000 + calls.length } });
    B.cancelCampaign(uAdmin, d.id);
  });

  await ok("pause / resume / cancel; test send only to the sender's own linked Bale chat", async () => {
    calls.length = 0;
    const c = await mk([ph(30), ph(31)]);
    B.pauseCampaign(uAdmin, c.id); const w = new B.BroadcastWorker({ now: () => clock.t, sleep }, { budgetMs: 3000 }); await w.tick(); assert.equal(calls.length, 0);
    B.resumeCampaign(uAdmin, c.id); assert.equal(B.campaignById(c.id).status, "scheduled");
    B.cancelCampaign(uAdmin, c.id); await w.tick(); assert.equal(calls.length, 0); assert.equal(B.counters(c.id).cancelled, 2);
    const d = B.saveDraft(uAdmin, null, { source_type: "excel", source_ref: { rows: rows([ph(1)]) }, message_text: "تست" });
    const r = await B.testSend(uAdmin, d.id); assert.equal(r.ok, true); assert.equal(calls.length, 1); assert.equal(calls[0].body.chat_id, "fx-40");
    await assert.rejects(B.testSend({ ...uAdmin, mobile: "09120000000" }, d.id), /no_own_chat/);
  });

  await ok("CSV: formula injection neutralised; recipient export audited without phones in the audit row", async () => {
    assert.equal(B.csvCell("=HYPERLINK(1)"), "'=HYPERLINK(1)"); assert.equal(B.csvCell("+98"), "'+98"); assert.equal(B.csvCell("a,b"), '"a,b"');
    const id = queryRow("SELECT id FROM bale_campaigns WHERE status='completed' ORDER BY id LIMIT 1").id;
    const r = await call("GET", `/bale/broadcast/campaigns/${id}/recipients.csv`, ADMIN); assert.equal(r.status, 200); assert.match(String(r.body), /ارسال شد/);
    const a = queryRow("SELECT * FROM bale_broadcast_audit WHERE action='bale_campaign.download_recipients' ORDER BY id DESC LIMIT 1"); assert.ok(a);
    assert.doesNotMatch(JSON.stringify(queryRows("SELECT * FROM bale_broadcast_audit")), /0912700/);
  });

  await ok("ticks: OFF → 404; ON → basic only (queued/sent/failed), never delivered/seen", async () => {
    flag(B.BBC_TICKS_FLAG, "1");
    const r = await call("GET", `/bale/ticks/chats?ids=${chatRows.slice(0, 26).join(",")}`, ADMIN); assert.equal(r.status, 200); assert.equal(r.body.mode, "basic");
    const vals = Object.values(r.body.chats); assert.ok(vals.length > 0);
    assert.ok(vals.every((x) => ["queued", "sent", "failed"].includes(x.status)));
    assert.ok(vals.some((x) => x.status === "failed")); assert.ok(vals.some((x) => x.campaign));
    assert.equal(queryRow("SELECT COUNT(*) n FROM bale_campaign_recipients WHERE delivered_at IS NOT NULL OR seen_at IS NOT NULL").n, 0);
  });

  await ok("click tracking: per-recipient opaque /api/r/<token> links, no PII in URL, open-redirect guard, click counted once per recipient", async () => {
    calls.length = 0;
    const c = await mk([ph(20), ph(21)], { message_text: "سلام {نام} ببینید https://nafisvam.com/plans?x=1.", buttons: [{ label: "مشاوره", url: "https://nafisvam.com/consult" }] });
    const w = new B.BroadcastWorker({ now: () => clock.t, sleep }, { budgetMs: 10_000 }); await w.tick(); await w.tick();
    assert.equal(calls.length, 2);
    const links = queryRows("SELECT * FROM bale_campaign_links WHERE campaign_id=?", [c.id]);
    assert.equal(links.length, 4, "2 recipients × (1 text url + 1 button)");
    const recips = queryRows("SELECT * FROM bale_campaign_recipients WHERE campaign_id=?", [c.id]);
    for (const x of calls) {
      const txt = String(x.body.text); const btn = x.body.reply_markup.inline_keyboard[0][0].url;
      const m = txt.match(/https:\/\/crm\.nafisvam\.com\/api\/r\/([A-Za-z0-9_-]{22})/); assert.ok(m, "text url rewritten: " + txt);
      assert.match(btn, /^https:\/\/crm\.nafisvam\.com\/api\/r\/[A-Za-z0-9_-]{22}$/, "button url rewritten");
      assert.ok(!txt.includes("nafisvam.com/plans"), "original link not left in text");
      assert.ok(txt.endsWith("لغو دریافت: /stop"));
    }
    // no PII in tokens/urls
    for (const l of links) {
      assert.match(l.token, /^[A-Za-z0-9_-]{22}$/);
      for (const r of recips) for (const pii of [r.phone, r.bale_chat_id, r.bale_user_id, r.customer_id && String(r.customer_id)].filter(Boolean)) assert.ok(!l.token.includes(String(pii)), "token has no PII");
    }
    assert.equal(new Set(links.map((l) => l.token)).size, 4, "unique per recipient+link");
    // public redirect, no cookie
    const raw = (p) => new Promise((resolve, reject) => { const rq = http.request({ socketPath: sock, path: p, method: "GET" }, (r) => { let s = ""; r.on("data", (c) => (s += c)); r.on("end", () => resolve({ status: r.statusCode, loc: r.headers.location, body: s })); }); rq.on("error", reject); rq.end(); });
    const textLink = links.find((l) => l.kind === "text");
    let r = await raw("/api/r/" + textLink.token); assert.equal(r.status, 302); assert.equal(r.loc, "https://nafisvam.com/plans?x=1");
    r = await raw("/api/r/" + textLink.token); assert.equal(r.status, 302);
    assert.equal(B.counters(c.id).clicked, 1, "same recipient twice = 1");
    const other = links.find((l) => l.kind === "button" && l.recipient_id !== textLink.recipient_id);
    r = await raw("/api/r/" + other.token); assert.equal(r.status, 302); assert.equal(r.loc, "https://nafisvam.com/consult");
    assert.equal(B.counters(c.id).clicked, 2);
    // unknown / malformed / injection tokens → 404, no redirect
    for (const bad of ["AAAAAAAAAAAAAAAAAAAAAA", "..%2F..%2Fetc", "abc", "a".repeat(22) + "?url=https://evil.example"]) { r = await raw("/api/r/" + bad); assert.equal(r.status, 404, bad); assert.equal(r.loc, undefined); }
    // open-redirect guard: a tampered stored target (non-https / javascript) is refused
    execute("UPDATE bale_campaign_links SET target_url='javascript:alert(1)' WHERE token=?", [other.token]);
    r = await raw("/api/r/" + other.token); assert.equal(r.status, 404); assert.equal(r.loc, undefined);
    execute("UPDATE bale_campaign_links SET target_url='http://evil.example/' WHERE token=?", [other.token]);
    r = await raw("/api/r/" + other.token); assert.equal(r.status, 404);
    assert.equal(B.safeClickTarget("https://user:pw@x.example/"), null);
    // flag OFF → 404
    flag("flag.bale_broadcast_v1", "0");
    r = await raw("/api/r/" + textLink.token); assert.equal(r.status, 404);
    flag("flag.bale_broadcast_v1", "1");
  });

  await ok("no SMS, no network, no live outbox row left by campaigns", async () => {
    for (const t of ["sms_outbox", "sms_logs", "sms_log"]) if (tableExists(t)) assert.equal(queryRow(`SELECT COUNT(*) n FROM ${t} WHERE created_at > datetime('now','-1 hour')`)?.n ?? 0, 0, t);
    assert.ok(calls.every((x) => x.token === "FAKE-TOKEN-fixture"));
  });
} catch (e) { failed++; console.log("not ok - setup ::", e?.stack || e); }
finally { server?.close(); fs.rmSync(dir, { recursive: true, force: true }); }
console.log(`t1122-bale-broadcast: ${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
