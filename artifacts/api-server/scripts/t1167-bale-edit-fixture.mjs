// t1167: editing a sent Bale-bot message must show at once, and the edit must reach Bale via editMessageText.
// Copy of the masked DB only. Bale HTTP is a recording stub; global fetch throws. Zero real sends.
// Usage: SMC_FIXTURE_DB=/path/masked.db node scripts/run-bundled-fixture.mjs scripts/t1167-bale-edit-fixture.mjs
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const src = process.env.SMC_FIXTURE_DB;
if (!src) { console.log("SKIP (set SMC_FIXTURE_DB)"); process.exit(0); }
assert.notEqual(fs.realpathSync(src), "/var/lib/nafisvam/customers.db", "refusing live DB");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t1167-fx-"));
const dbPath = path.join(dir, "crm.db");
fs.copyFileSync(src, dbPath); fs.chmodSync(dbPath, 0o600);
const keyFile = path.join(dir, "bot.key"); fs.writeFileSync(keyFile, crypto.randomBytes(32).toString("hex"), { mode: 0o600 });
Object.assign(process.env, { CRM_DATABASE_PATH: dbPath, NODE_ENV: "production", LOG_LEVEL: "silent", DP_TEST_NO_BELLS: "1", BALE_BOT_WORKER: "0", SAB_FEEDER: "0",
  AI_INTEGRATIONS_OPENAI_BASE_URL: "http://127.0.0.1:9", AI_INTEGRATIONS_OPENAI_API_KEY: "fixture-placeholder",
  SMS_DISABLED: "1", BALE_BOT_KEY_FILE: keyFile, BALE_BOT_FILES_DIR: path.join(dir, "bale"),
  SESSION_SECRET: "fixture-only-" + Math.random().toString(36).slice(2) + "-not-a-real-secret-0123456789" });
const netCalls = [];
globalThis.fetch = (async (u) => { netCalls.push(String(u).replace(/bot[^/]+/, "bot<x>")); throw new Error("no network in fixture"); });
let passed = 0; const ok = async (n, f) => { await f(); passed++; console.log("ok -", n); };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let server;
try {
  const express = (await import("express")).default;
  const cookieParser = (await import("cookie-parser")).default;
  const db = await import("../src/lib/crm-db.ts");
  const auth = await import("../src/lib/auth.ts");
  const { default: router } = await import("../src/routes/index.ts");
  const bb = await import("../src/lib/bale-bot.ts");
  const cryptoLib = await import("../src/lib/bale-bot-crypto.ts");
  const { queryRow, queryRows, execute } = db;
  const setKey = (k, v) => v == null ? execute("DELETE FROM call_queue_settings WHERE key=?", [k])
    : execute("INSERT INTO call_queue_settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [k, v]);

  let baleOk = true;
  const baleCalls = [];
  bb.setBaleBotFetch(async (url, init) => {
    const m = /\/bot[^/]+\/(\w+)$/.exec(String(url)); const method = m ? m[1] : "?"; let body = {};
    try { body = JSON.parse(init?.body ?? "{}"); } catch { body = {}; }
    baleCalls.push({ method, chat_id: body.chat_id ?? null, message_id: body.message_id ?? null, text: body.text ?? null });
    if (!baleOk && method === "editMessageText") return new Response(JSON.stringify({ ok: false, error_code: 400, description: "message can't be edited" }), { status: 400 });
    return new Response(JSON.stringify({ ok: true, result: true }), { status: 200, headers: { "content-type": "application/json" } });
  });

  setKey("flag.bale_bot", "1");
  // fixture-only token sealed with the fixture key (never a real token)
  const sealed = cryptoLib.sealBotToken(process.env, "123456:fixture-not-a-real-token", cryptoLib.baleBotAad(1, 8));
  execute("UPDATE bale_bots SET token_ct=?, token_key_id=?, status='on' WHERE id=1", [sealed.value, sealed.keyId]);
  setKey("flag.bale_bot.user.8", "1");

  const chat = queryRow("SELECT c.* FROM bale_bot_chats c WHERE c.bot_id=1 ORDER BY (SELECT COUNT(*) FROM bale_bot_messages m WHERE m.chat_row=c.id) DESC LIMIT 1");
  const now = () => new Date().toISOString();
  const ins = (d, text, bid) => { execute(
    "INSERT INTO bale_bot_messages(chat_row, dir, bale_message_id, kind, text, status, author_user_id, sent_at, created_at) VALUES(?,?,?,?,?,?,?,?,?)",
    [chat.id, d, bid, "text", text, d === "out" ? "sent" : null, d === "out" ? 8 : null, now(), now()]); return Number(queryRow("SELECT last_insert_rowid() id").id); };
  const mOut1 = ins("out", "متن اول کارشناس", 900001);
  ins("in", "پاسخ مشتری", 900002);
  const mOut2 = ins("out", "آخرین پیام کارشناس", 900003);
  execute("UPDATE bale_bot_chats SET last_preview=?, last_out=1 WHERE id=?", ["آخرین پیام کارشناس", chat.id]);

  const tokens = {};
  for (const id of [1, 2, 5, 8]) {
    const tok = crypto.randomBytes(24).toString("base64url"); tokens[id] = tok;
    execute("INSERT INTO auth_sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)",
      [crypto.createHmac("sha256", process.env.SESSION_SECRET).update(tok).digest("hex"), id, new Date(Date.now() + 86400000).toISOString(), now()]);
  }
  const app = express(); app.use(cookieParser()); app.use(express.json({ limit: "2mb" }));
  app.use("/api", auth.requireAuth, router);
  server = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
  const port = (server.address()).port;
  const call = (user, method, p, body) => new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const rq = http.request({ host: "127.0.0.1", port, agent: false, method, path: "/api" + p, headers: { cookie: "crm_session=" + tokens[user], ...(data ? { "content-type": "application/json", "content-length": data.length } : {}) } }, (res) => {
      let t = ""; res.setEncoding("utf8"); res.on("data", (c) => (t += c)); res.on("end", () => { let j = null; try { j = JSON.parse(t); } catch { j = t; } resolve({ status: res.statusCode, body: j }); });
    });
    rq.on("error", reject); if (data) rq.write(data); rq.end();
  });
  const KAZEMI = 8;
  const full = await call(KAZEMI, "GET", "/bale-bot/chats/" + chat.id + "?merged=1");
  await ok("full thread load 200 and carries server clock now", () => { assert.equal(full.status, 200, JSON.stringify(full.body).slice(0, 200)); assert.ok(typeof full.body.now === "string" || full.body.now === undefined); });
  const lastId = Math.max(...full.body.messages.map((m) => m.id));
  let since = full.body.now ?? new Date(Date.now() - 1000).toISOString();

  await sleep(5);
  const ed = await call(KAZEMI, "POST", "/bale-bot/messages/" + mOut1 + "/edit", { text: "متن ویرایش‌شده" });
  await ok("edit 200, response message has new text + editedAt (client can patch its cache)", () => {
    assert.equal(ed.status, 200, JSON.stringify(ed.body)); assert.equal(ed.body.message.text, "متن ویرایش‌شده"); assert.ok(ed.body.message.editedAt);
  });
  await ok("edit reached Bale as editMessageText with the chat id, Bale message id and new text (stub)", () => {
    const c = baleCalls.filter((x) => x.method === "editMessageText");
    assert.equal(c.length, 1); assert.equal(String(c[0].chat_id), String(chat.chat_id)); assert.equal(Number(c[0].message_id), 900001); assert.equal(c[0].text, "متن ویرایش‌شده");
  });
  await ok("DB row updated", () => { const r = queryRow("SELECT text, edited_at FROM bale_bot_messages WHERE id=?", [mOut1]); assert.equal(r.text, "متن ویرایش‌شده"); assert.ok(r.edited_at); });

  const poll = await call(KAZEMI, "GET", "/bale-bot/chats/" + chat.id + "?merged=1&after=" + lastId + "&since=" + encodeURIComponent(since));
  await ok("other viewer: after= poll with since returns the edited older row in changed[]", () => {
    assert.equal(poll.status, 200);
    assert.ok(Array.isArray(poll.body.changed), "changed missing: " + JSON.stringify(Object.keys(poll.body)));
    const c = poll.body.changed.find((m) => m.id === mOut1);
    assert.ok(c, "edited row not in changed"); assert.equal(c.text, "متن ویرایش‌شده"); assert.ok(c.editedAt);
    assert.ok(!poll.body.messages.some((m) => m.id === mOut1), "edited row must not be duplicated into messages");
  });
  const pollNoSince = await call(KAZEMI, "GET", "/bale-bot/chats/" + chat.id + "?merged=1&after=" + lastId);
  await ok("poll without since (old client) unchanged: no changed field", () => { assert.equal(pollNoSince.status, 200); assert.equal(pollNoSince.body.changed, undefined); });
  since = poll.body.now;
  await sleep(5);
  const poll2 = await call(KAZEMI, "GET", "/bale-bot/chats/" + chat.id + "?merged=1&after=" + lastId + "&since=" + encodeURIComponent(since));
  await ok("next poll: nothing changed → changed empty", () => { assert.equal(poll2.status, 200); assert.deepEqual(poll2.body.changed, []); });

  since = poll2.body.now; await sleep(5);
  const ed2 = await call(KAZEMI, "POST", "/bale-bot/messages/" + mOut2 + "/edit", { text: "آخرین پیام، ویرایش شد" });
  await ok("editing the latest message updates the chat-list preview", () => {
    assert.equal(ed2.status, 200, JSON.stringify(ed2.body));
    assert.equal(queryRow("SELECT last_preview FROM bale_bot_chats WHERE id=?", [chat.id]).last_preview, "آخرین پیام، ویرایش شد");
  });
  const lst = await call(KAZEMI, "GET", "/bale-bot/chats?filter=all");
  await ok("chat list returns the edited preview", () => {
    const row = (lst.body.chats ?? []).find((c) => c.id === chat.id); assert.ok(row, "chat not listed"); assert.equal(row.lastPreview, "آخرین پیام، ویرایش شد");
  });

  since = (await call(KAZEMI, "GET", "/bale-bot/chats/" + chat.id + "?merged=1")).body.now; await sleep(5);
  baleOk = false;
  const bad = await call(KAZEMI, "POST", "/bale-bot/messages/" + mOut1 + "/edit", { text: "نباید ذخیره شود" });
  await ok("Bale refuses edit → 502 and DB text unchanged", () => {
    assert.equal(bad.status, 502); assert.equal(queryRow("SELECT text FROM bale_bot_messages WHERE id=?", [mOut1]).text, "متن ویرایش‌شده");
  });
  baleOk = true;
  await sleep(5);
  const del = await call(KAZEMI, "POST", "/bale-bot/messages/" + mOut1 + "/delete", {});
  const poll3 = await call(KAZEMI, "GET", "/bale-bot/chats/" + chat.id + "?merged=1&after=" + lastId + "&since=" + encodeURIComponent(since));
  await ok("delete of an older message also reaches other viewers via changed[]", () => {
    assert.equal(del.status, 200, JSON.stringify(del.body));
    const c = (poll3.body.changed ?? []).find((m) => m.id === mOut1); assert.ok(c && c.deleted, JSON.stringify(poll3.body.changed));
  });
  await ok("no network calls left the process", () => { assert.deepEqual(netCalls, []); });
  console.log("passed", passed);
} catch (e) { console.error("FAIL", e); process.exitCode = 1; }
finally { server?.close(); fs.rmSync(dir, { recursive: true, force: true }); }
