// t1361: deleting / editing sent Bale-bot messages — Safir (paid) rows, tel: rerouted rows, shared-bot rows, normal rows.
// Throwaway copy of the masked DB only. Bale HTTP is a recording stub that knows which bot owns each message; global fetch throws.
// Usage: SMC_FIXTURE_DB=/path/masked.db node scripts/run-bundled-fixture.mjs scripts/t1361-bale-delete-fixture.mjs
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const src = process.env.SMC_FIXTURE_DB;
if (!src) { console.log("SKIP (set SMC_FIXTURE_DB)"); process.exit(0); }
assert.notEqual(fs.realpathSync(src), "/var/lib/nafisvam/customers.db", "refusing live DB");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t1361-fx-"));
const dbPath = path.join(dir, "crm.db");
fs.copyFileSync(src, dbPath); fs.chmodSync(dbPath, 0o600);
const keyFile = path.join(dir, "bot.key"); fs.writeFileSync(keyFile, crypto.randomBytes(32).toString("hex"), { mode: 0o600 });
Object.assign(process.env, { CRM_DATABASE_PATH: dbPath, NODE_ENV: "production", LOG_LEVEL: "silent", DP_TEST_NO_BELLS: "1", BALE_BOT_WORKER: "0", SAB_FEEDER: "0",
  AI_INTEGRATIONS_OPENAI_BASE_URL: "http://127.0.0.1:9", AI_INTEGRATIONS_OPENAI_API_KEY: "fixture-placeholder",
  SMS_DISABLED: "1", BALE_BOT_KEY_FILE: keyFile, BALE_BOT_FILES_DIR: path.join(dir, "bale"),
  SESSION_SECRET: "fixture-only-" + Math.random().toString(36).slice(2) + "-not-a-real-secret-0123456789" });
const netCalls = [];
globalThis.fetch = (async (u) => { netCalls.push(String(u)); throw new Error("no network in fixture"); });
let passed = 0, failed = 0; const ok = async (n, f) => { try { await f(); passed++; console.log("ok -", n); } catch (e) { failed++; console.log("FAIL -", n, e?.message ?? e); } };
let server;
try {
  const express = (await import("express")).default;
  const cookieParser = (await import("cookie-parser")).default;
  const db = await import("../src/lib/crm-db.ts");
  const auth = await import("../src/lib/auth.ts");
  const { default: router } = await import("../src/routes/index.ts");
  (await import("../src/lib/social-hub.ts")).ensureSocialHubSchema();
  const bb = await import("../src/lib/bale-bot.ts");
  const cryptoLib = await import("../src/lib/bale-bot-crypto.ts");
  const { queryRow, queryRows, execute } = db;
  const setKey = (k, v) => v == null ? execute("DELETE FROM call_queue_settings WHERE key=?", [k])
    : execute("INSERT INTO call_queue_settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [k, v]);

  // ---- Bale stub: messages live in exactly one bot's view: key who|chat|mid ----
  const OWN = "111111:fixture-own-token", SHARED = "222222:fixture-shared-token";
  const live = new Set(); const baleCalls = [];
  bb.setBaleBotFetch(async (url, init) => {
    const mm = /\/bot([^/]+)\/(\w+)$/.exec(String(url)); const tok = mm?.[1]; const method = mm?.[2] ?? "?";
    const who = tok === OWN ? "own" : tok === SHARED ? "shared" : "other";
    let body = {}; try { body = JSON.parse(init?.body ?? "{}"); } catch { body = {}; }
    baleCalls.push({ who, method, chat_id: body.chat_id ?? null, message_id: body.message_id ?? null });
    const J = (o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { "content-type": "application/json" } });
    if (method === "sendMessage") { const mid = 500000 + baleCalls.length; live.add([who, body.chat_id, mid].join("|")); return J({ ok: true, result: { message_id: mid } }); }
    if (method === "deleteMessage" || method === "editMessageText") {
      const k = [who, body.chat_id, body.message_id].join("|");
      if (!live.has(k)) return J({ ok: false, error_code: 400, description: "Bad Request: message to delete not found" }, 400);
      if (method === "deleteMessage") live.delete(k);
      return J({ ok: true, result: true });
    }
    return J({ ok: true, result: true });
  });

  setKey("flag.bale_bot", "1"); setKey("flag.bale_bot.user.1", "1"); setKey("flag.bale_bot.user.8", "1");
  const own = queryRow("SELECT * FROM bale_bots WHERE user_id=8"); const shared = queryRow("SELECT * FROM bale_bots WHERE user_id=0");
  const seal = (b, tok) => { const s = cryptoLib.sealBotToken(process.env, tok, cryptoLib.baleBotAad(b.id, b.user_id)); execute("UPDATE bale_bots SET token_ct=?, token_key_id=?, status='on' WHERE id=?", [s.value, s.keyId, b.id]); };
  seal(own, OWN); seal(shared, SHARED);
  execute("UPDATE bale_bots SET bot_user_id='111222333' WHERE id=?", [shared.id]);

  await ok("migration adds sent_via_bot_id idempotently", () => {
    bb.ensureBaleBotSentViaColumn(); bb._resetSchemaFlagForTests(); bb.ensureBaleBotSentViaColumn();
    const cols = queryRows("PRAGMA table_info(bale_bot_messages)").filter((c) => c.name === "sent_via_bot_id");
    assert.equal(cols.length, 1);
  });

  const chat = queryRow("SELECT c.* FROM bale_bot_chats c WHERE c.bot_id=? AND c.customer_id IS NOT NULL AND c.chat_id NOT LIKE 'tel:%' ORDER BY id LIMIT 1", [own.id]);
  const now = () => new Date().toISOString();
  const ins = (chatRow, bid, text, extra = {}) => { execute(
    "INSERT INTO bale_bot_messages(chat_row, dir, bale_message_id, kind, text, status, author_user_id, sent_at, created_at) VALUES(?, 'out', ?, 'text', ?, 'sent', 8, ?, ?)",
    [chatRow, bid, text, now(), now()]); const id = Number(queryRow("SELECT last_insert_rowid() id").id);
    if (extra.viaBot !== undefined) execute("UPDATE bale_bot_messages SET sent_via_bot_id=? WHERE id=?", [extra.viaBot, id]); return id; };
  const logSend = (chatRow, botId, via, at) => execute("INSERT INTO bale_bot_log(at,user_id,bot_id,chat_row,action,outcome,detail) VALUES(?,8,?,?,'send','sent',?)", [at, botId, chatRow, JSON.stringify({ kind: "text", via })]);
  const row = (id) => queryRow("SELECT * FROM bale_bot_messages WHERE id=?", [id]);

  const tokens = {};
  for (const id of [1, 8]) {
    const tok = crypto.randomBytes(24).toString("base64url"); tokens[id] = tok;
    execute("INSERT INTO auth_sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)",
      [crypto.createHmac("sha256", process.env.SESSION_SECRET).update(tok).digest("hex"), id, new Date(Date.now() + 86400000).toISOString(), now()]);
  }
  const app = express(); app.use(cookieParser()); app.use(express.json({ limit: "2mb" }));
  app.use("/api", auth.requireAuth, router);
  server = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
  const port = server.address().port;
  const call = (user, method, p, body) => new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const rq = http.request({ host: "127.0.0.1", port, agent: false, method, path: "/api" + p, headers: { cookie: "crm_session=" + tokens[user], ...(data ? { "content-type": "application/json", "content-length": data.length } : {}) } }, (res) => {
      let t = ""; res.setEncoding("utf8"); res.on("data", (c) => (t += c)); res.on("end", () => { let j = null; try { j = JSON.parse(t); } catch { j = t; } resolve({ status: res.statusCode, body: j }); });
    });
    rq.on("error", reject); if (data) rq.write(data); rq.end();
  });
  const K = 8;
  const viewOf = async (chatId, mid, user = K) => { const f = await call(user, "GET", "/bale-bot/chats/" + chatId + "?merged=1"); assert.equal(f.status, 200, JSON.stringify(f.body).slice(0, 200)); const all = [...(f.body.messages ?? [])]; return all.find((m) => m.id === mid); };
  const muts = () => baleCalls.filter((c) => c.method === "deleteMessage" || c.method === "editMessageText");

  // ---------- (d) normal Bot API message via own bot ----------
  setKey("flag.bale_send_via_shared_v1", null);
  let normalId;
  await ok("(d) normal send through own bot records sent_via_bot_id = own bot", async () => {
    execute("INSERT INTO bale_bot_messages(chat_row,dir,kind,text,status,author_user_id,created_at) VALUES(?,'out','text','پیام عادی','sending',8,?)", [chat.id, now()]);
    normalId = Number(queryRow("SELECT last_insert_rowid() id").id);
    await bb.attemptSend(normalId);
    const r = row(normalId); assert.equal(r.status, "sent"); assert.ok(r.bale_message_id); assert.equal(r.sent_via_bot_id, own.id);
    assert.ok(live.has(["own", chat.chat_id, r.bale_message_id].join("|")));
  });
  await ok("(d) normal message view: canDelete & canEdit true", async () => { const v = await viewOf(chat.id, normalId); assert.ok(v, "view missing"); assert.equal(v.canDelete, true); assert.equal(v.canEdit, true); });
  await ok("(d) normal message edits cleanly with own token", async () => {
    baleCalls.length = 0; const e = await call(K, "POST", "/bale-bot/messages/" + normalId + "/edit", { text: "ویرایش عادی" });
    assert.equal(e.status, 200, JSON.stringify(e.body)); assert.deepEqual(muts().map((c) => c.who), ["own"]);
  });
  await ok("(d) normal message deletes cleanly with own token", async () => {
    baleCalls.length = 0; const d = await call(K, "POST", "/bale-bot/messages/" + normalId + "/delete", {});
    assert.equal(d.status, 200, JSON.stringify(d.body)); assert.ok(row(normalId).deleted_at); assert.deepEqual(muts().map((c) => [c.who, String(c.chat_id)]), [["own", String(chat.chat_id)]]);
  });

  // ---------- (c) shared-bot sends ----------
  setKey("flag.bale_send_via_shared_v1", "1");
  let sharedNew;
  await ok("(c) send routed via shared bot records sent_via_bot_id = shared bot", async () => {
    execute("INSERT INTO bale_bot_messages(chat_row,dir,kind,text,status,author_user_id,created_at) VALUES(?,'out','text','پیام ربات مشترک','sending',8,?)", [chat.id, now()]);
    sharedNew = Number(queryRow("SELECT last_insert_rowid() id").id);
    await bb.attemptSend(sharedNew);
    const r = row(sharedNew); assert.equal(r.status, "sent"); assert.equal(r.sent_via_bot_id, shared.id);
    assert.ok(live.has(["shared", chat.chat_id, r.bale_message_id].join("|")));
  });
  await ok("(c) shared-bot message (sent_via_bot_id set) edits with shared token", async () => {
    baleCalls.length = 0; const e = await call(K, "POST", "/bale-bot/messages/" + sharedNew + "/edit", { text: "ویرایش مشترک" });
    assert.equal(e.status, 200, JSON.stringify(e.body)); assert.deepEqual(muts().map((c) => c.who), ["shared"]);
  });
  await ok("(c) shared-bot message (sent_via_bot_id set) deletes cleanly with shared token", async () => {
    baleCalls.length = 0; const d = await call(K, "POST", "/bale-bot/messages/" + sharedNew + "/delete", {});
    assert.equal(d.status, 200, JSON.stringify(d.body)); assert.ok(row(sharedNew).deleted_at); assert.deepEqual(muts().map((c) => c.who), ["shared"]);
  });
  // older rows: sent_via_bot_id NULL
  const oldSharedLog = ins(chat.id, 910001, "قدیمی مشترک با لاگ"); live.add(["shared", chat.chat_id, 910001].join("|"));
  logSend(chat.id, shared.id, "shared", row(oldSharedLog).sent_at);
  await ok("(c) older shared row with log via shared → shared token first, deletes cleanly", async () => {
    baleCalls.length = 0; const d = await call(K, "POST", "/bale-bot/messages/" + oldSharedLog + "/delete", {});
    assert.equal(d.status, 200, JSON.stringify(d.body)); assert.ok(row(oldSharedLog).deleted_at); assert.deepEqual(muts().map((c) => c.who), ["shared"]);
  });
  const oldSharedNoLog = ins(chat.id, 910002, "قدیمی مشترک بدون لاگ"); live.add(["shared", chat.chat_id, 910002].join("|"));
  await ok("(c) older shared row without log: own bot not-found → retry once with shared token, deletes cleanly", async () => {
    baleCalls.length = 0; const d = await call(K, "POST", "/bale-bot/messages/" + oldSharedNoLog + "/delete", {});
    assert.equal(d.status, 200, JSON.stringify(d.body)); assert.ok(row(oldSharedNoLog).deleted_at); assert.ok(muts().some((c) => c.who === "shared"), JSON.stringify(muts())); assert.ok(muts().length <= 2);
  });
  const oldSharedEdit = ins(chat.id, 910003, "قدیمی مشترک ویرایش"); live.add(["shared", chat.chat_id, 910003].join("|"));
  await ok("(c) older shared row edit: own not-found → retry shared, edits cleanly", async () => {
    baleCalls.length = 0; const e = await call(K, "POST", "/bale-bot/messages/" + oldSharedEdit + "/edit", { text: "ویرایش قدیمی" });
    assert.equal(e.status, 200, JSON.stringify(e.body)); assert.ok(muts().some((c) => c.who === "shared"), JSON.stringify(muts())); assert.ok(muts().length <= 2);
  });
  const chat2 = queryRow("SELECT c.* FROM bale_bot_chats c WHERE c.bot_id=? AND c.id<>? AND c.chat_id NOT LIKE 'tel:%' ORDER BY id LIMIT 1", [own.id, chat.id]);
  execute('DELETE FROM bale_bot_log WHERE chat_row=? AND action=?', [chat2.id, 'send']);
  const isoShared = ins(chat2.id, 910012, "قدیمی مشترک، گفتگوی بدون لاگ"); live.add(["shared", chat2.chat_id, 910012].join("|"));
  await ok("(c) older shared row on a chat with no send log: own not-found → retry once with shared, deletes cleanly", async () => {
    assert.equal(queryRow("SELECT COUNT(*) n FROM bale_bot_log WHERE chat_row=? AND action='send'", [chat2.id]).n, 0);
    baleCalls.length = 0; const d = await call(K, "POST", "/bale-bot/messages/" + isoShared + "/delete", {});
    assert.equal(d.status, 200, JSON.stringify(d.body)); assert.ok(row(isoShared).deleted_at); assert.deepEqual(muts().map((c) => c.who), ["own", "shared"]);
  });
  const isoOwn = ins(chat2.id, 910013, "قدیمی ربات خود"); live.add(["own", chat2.chat_id, 910013].join("|"));
  await ok("(d) older own-bot row (no sent_via, no log) deletes with own token, no retry", async () => {
    baleCalls.length = 0; const d = await call(K, "POST", "/bale-bot/messages/" + isoOwn + "/delete", {});
    assert.equal(d.status, 200, JSON.stringify(d.body)); assert.deepEqual(muts().map((c) => c.who), ["own"]);
  });
  const gone = ins(chat.id, 910004, "پیامی که در بله نیست");
  await ok("message missing in both bots → 502 bale_message_not_found with clear Persian text; log records code + description", async () => {
    baleCalls.length = 0; const d = await call(K, "POST", "/bale-bot/messages/" + gone + "/delete", {});
    assert.equal(d.status, 502); assert.equal(d.body.error, "bale_message_not_found"); assert.notEqual(d.body.message, "بله درخواست را انجام نداد. دوباره تلاش کنید."); assert.match(d.body.message, /پیدا نشد/);
    assert.equal(muts().length, 2); assert.equal(row(gone).deleted_at, null);
    const lg = queryRow("SELECT detail FROM bale_bot_log WHERE action='delete' AND outcome='failed' ORDER BY id DESC LIMIT 1");
    assert.match(lg.detail, /"code":400/); assert.match(lg.detail, /"description":"Bad Request: message to delete not found"/);
  });

  // ---------- (a) Safir paid message ----------
  const paidId = ins(chat.id, null, "پیام سفیر");
  logSend(chat.id, shared.id, "business_paid", row(paidId).sent_at);
  await ok("(a) Safir message (bale_message_id NULL): canDelete false, canEdit false, reason paid_not_deletable", async () => {
    const v = await viewOf(chat.id, paidId); assert.ok(v, "view missing"); assert.equal(v.canDelete, false); assert.equal(v.canEdit, false); assert.equal(v.deleteExpired, false); assert.equal(v.notDeletableReason, "paid_not_deletable");
  });
  await ok("(a) Safir message delete → 409 paid_not_deletable, zero Bale calls", async () => {
    baleCalls.length = 0; const d = await call(K, "POST", "/bale-bot/messages/" + paidId + "/delete", {});
    assert.equal(d.status, 409, JSON.stringify(d.body)); assert.equal(d.body.error, "paid_not_deletable"); assert.equal(d.body.message, "پیام‌های ارسال‌شده با سرویس سفیر بله قابل حذف یا ویرایش نیستند.");
    assert.equal(baleCalls.length, 0); assert.equal(row(paidId).deleted_at, null);
  });
  await ok("(a) Safir message edit → 409 paid_not_deletable, zero Bale calls", async () => {
    baleCalls.length = 0; const e = await call(K, "POST", "/bale-bot/messages/" + paidId + "/edit", { text: "x" });
    assert.equal(e.status, 409); assert.equal(e.body.error, "paid_not_deletable"); assert.equal(baleCalls.length, 0);
  });

  // ---------- (b) tel: placeholder chats ----------
  const telChat = (cust) => { const ex = queryRow("SELECT id FROM bale_bot_chats WHERE chat_id=?", ["tel:c" + cust]); if (ex) return ex.id;
    execute("INSERT INTO bale_bot_chats(bot_id,chat_id,customer_id,link_method,created_at,profile_checked) VALUES(?,?,?,'paid_phone',?,1)", [shared.id, "tel:c" + cust, cust, now()]); return Number(queryRow("SELECT last_insert_rowid() id").id); };
  const tel1 = telChat(chat.customer_id);
  const rerout = ins(tel1, 920001, "ارسال هدایت‌شده", { viaBot: shared.id }); live.add(["shared", chat.chat_id, 920001].join("|"));
  await ok("(b) rerouted message on tel: chat view still offers delete", async () => { const v = await viewOf(tel1, rerout); assert.ok(v, "view missing"); assert.equal(v.canDelete, true); });
  await ok("(b) rerouted message on tel: chat → real chat_id from liveBaleChatForCustomer, deletes cleanly", async () => {
    const real = bb.liveBaleChatForCustomer(chat.customer_id); assert.ok(real); assert.ok(!String(real.chat_id).startsWith("tel:"));
    baleCalls.length = 0; const d = await call(K, "POST", "/bale-bot/messages/" + rerout + "/delete", {});
    assert.equal(d.status, 200, JSON.stringify(d.body)); assert.ok(row(rerout).deleted_at);
    assert.deepEqual(muts().map((c) => [c.who, String(c.chat_id)]), [["shared", String(real.chat_id)]]);
  });
  const reroutE = ins(tel1, 920002, "هدایت‌شده ویرایش"); live.add(["own", chat.chat_id, 920002].join("|"));
  await ok("(b) rerouted older row (no sent_via) on tel: chat edits on the real chat", async () => {
    baleCalls.length = 0; const e = await call(K, "POST", "/bale-bot/messages/" + reroutE + "/edit", { text: "ویرایش هدایت" });
    assert.equal(e.status, 200, JSON.stringify(e.body)); assert.ok(muts().length >= 1); assert.ok(muts().every((c) => String(c.chat_id) === String(chat.chat_id)));
  });
  const noChatCust = queryRow("SELECT id FROM customers c WHERE NOT EXISTS (SELECT 1 FROM bale_bot_chats x WHERE x.customer_id=c.id) ORDER BY id DESC LIMIT 1").id;
  const tel2 = telChat(noChatCust);
  const orphan = ins(tel2, 930001, "بدون گفتگوی واقعی");
  await ok("(b) tel: chat with real id but no real Bale chat → 409 paid_not_deletable, zero Bale calls", async () => {
    baleCalls.length = 0; const d = await call(1, "POST", "/bale-bot/messages/" + orphan + "/delete", {});
    assert.equal(d.status, 409, JSON.stringify(d.body)); assert.equal(d.body.error, "paid_not_deletable"); assert.equal(baleCalls.length, 0);
  });
  const telPaid = ins(tel2, null, "سفیر روی tel");
  await ok("(a/b) Safir message on tel: chat → view hides delete, delete 409, zero Bale calls", async () => {
    const v = await viewOf(tel2, telPaid, 1); assert.ok(v); assert.equal(v.canDelete, false);
    baleCalls.length = 0; const d = await call(1, "POST", "/bale-bot/messages/" + telPaid + "/delete", {});
    assert.equal(d.status, 409); assert.equal(d.body.error, "paid_not_deletable"); assert.equal(baleCalls.length, 0);
  });
  await ok("no network calls left the process", () => { assert.deepEqual(netCalls, []); });
  console.log("passed " + passed + ", failed " + failed);
  if (failed) process.exitCode = 1;
} catch (e) { console.error("FAIL", e); process.exitCode = 1; }
finally { server?.close(); fs.rmSync(dir, { recursive: true, force: true }); }
