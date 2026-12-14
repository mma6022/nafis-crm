// t1154 «ربات شبکه‌های اجتماعی» + «انتشار در کانال‌ها». Synthetic data on a temp copy of the masked DB (never the live DB).
// Every platform call is a mock (setSbFetch / setBaleBotFetch) and global fetch throws: no real message, no real channel post, no real token.
// Usage: NODE_ENV=production node scripts/run-bundled-fixture.mjs scripts/t1154-social-bots-fixture.mjs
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
const src = process.env.T1154_FIXTURE_DB || "/workspace/t861/masked.db";
if (!fs.existsSync(src)) { console.log("SKIP (missing T1154_FIXTURE_DB)"); process.exit(0); }
assert.notEqual(fs.realpathSync(src), "/var/lib/nafisvam/customers.db", "refusing live DB");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t1154-fx-"));
const dbPath = path.join(dir, "crm.db"); fs.copyFileSync(src, dbPath); fs.chmodSync(dbPath, 0o600);
const keyFile = path.join(dir, "bot.key"); fs.writeFileSync(keyFile, crypto.randomBytes(32).toString("hex"), { mode: 0o600 });
for (const k of Object.keys(process.env)) if (/IPPANEL|TELEGRAM|SMS|RELAY|BALE|OPENAI|DEEPSEEK|KAVENEGAR|VOIP|ISSABEL/i.test(k)) delete process.env[k];
const SECRET = "fixture-only-" + crypto.randomBytes(8).toString("hex") + "-not-a-real-secret-0123456789";
Object.assign(process.env, { CRM_DATABASE_PATH: dbPath, NODE_ENV: "production", LOG_LEVEL: "warn", SESSION_SECRET: SECRET, SMS_DISABLED: "1", BALE_BOT_KEY_FILE: keyFile,
  BALE_BOT_WORKER: "0", BALE_WORKER: "0", SOCIAL_BOTS_WORKER: "0", CRM_FILES_DIR: path.join(dir, "files"), AI_INTEGRATIONS_OPENAI_BASE_URL: "http://127.0.0.1:9", AI_INTEGRATIONS_OPENAI_API_KEY: "fixture-placeholder" });

let passed = 0, failed = 0;
const ok = async (name, fn) => { try { await fn(); passed++; console.log("ok -", name); } catch (e) { failed++; console.log("not ok -", name, "::", String(e?.message || e), "\n   ", String(e?.stack || "").split("\n").slice(1, 4).join(" | ")); } };
let server;
try {
  const { execute, queryRow, queryRows } = await import("../src/lib/crm-db.ts");
  const express = (await import("express")).default;
  const cookieParser = (await import("cookie-parser")).default;
  const { requireAuth } = await import("../src/lib/auth.ts");
  const router = (await import("../src/routes/index.ts")).default;
  const S = await import("../src/lib/social-bots.ts");
  const BB = await import("../src/lib/bale-bot.ts");
  const { sealBotToken, baleBotAad } = await import("../src/lib/bale-bot-crypto.ts");
  const app = express(); app.use(cookieParser()); app.use("/api", requireAuth, router);
  const sock = path.join(dir, "api.sock"); server = app.listen(sock); await once(server, "listening");
  const call = (method, p, tok, body) => new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const rq = http.request({ socketPath: sock, path: "/api" + p, method, headers: { Cookie: "crm_session=" + tok, ...(data ? { "Content-Type": "application/json", "Content-Length": data.length } : {}) } }, (r) => {
      let s = ""; r.on("data", (c) => (s += c)); r.on("end", () => { let j = null; try { j = JSON.parse(s); } catch { j = s; } resolve({ status: r.statusCode, body: j, raw: s }); }); });
    rq.on("error", reject); if (data) rq.write(data); rq.end();
  });
  const session = (uid) => { const t = crypto.randomBytes(24).toString("base64url"); const h = crypto.createHmac("sha256", SECRET).update(t).digest("hex"); const n = new Date();
    execute("INSERT INTO auth_sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)", [h, uid, new Date(+n + 864e5).toISOString(), n.toISOString()]); return t; };
  const flag = (k, v) => v == null ? execute("DELETE FROM call_queue_settings WHERE key=?", [k]) : execute("INSERT INTO call_queue_settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [k, v]);
  const tableExists = (t) => !!queryRow("SELECT 1 hit FROM sqlite_master WHERE type='table' AND name=?", [t]);
  const ADMIN = session(1), SM = session(5), HASANI = session(2), KAZEMI = session(8);
  for (const k of ["flag.bale_bot", "flag.bale_bot.user.1", "flag.bale_bot.user.2", "flag.bale_bot.user.8"]) flag(k, "1");
  flag(S.SB_FLAG, null); flag(S.SC_FLAG, null);

  // Mocked platforms: record every call, never the network. Tokens are fake and fixture-only.
  const TG_TOKEN = "123456789:" + "F".repeat(8) + crypto.randomBytes(12).toString("hex"), RB_TOKEN = "RB" + crypto.randomBytes(20).toString("hex"), EY_TOKEN = "ey" + crypto.randomBytes(10).toString("hex");
  const calls = []; let tgUpdates = []; let rbUpdates = []; let failChat = null;
  const reply = (j, status = 200) => ({ ok: status < 400, status, json: async () => j });
  S.setSbFetch(async (url, init) => {
    const body = init?.body ? JSON.parse(init.body) : {}; const u = new URL(url); calls.push({ host: u.host, path: u.pathname, body });
    const method = u.pathname.split("/").pop();
    if (u.host === "api.telegram.org") {
      if (!u.pathname.includes(TG_TOKEN)) return reply({ ok: false, error_code: 401 }, 401);
      if (method === "getMe") return reply({ ok: true, result: { id: 777, is_bot: true, first_name: "نفیس وام", username: "nafisvam_tg_bot" } });
      if (method === "getUpdates") { const r = tgUpdates; tgUpdates = []; return reply({ ok: true, result: r }); }
      if (method === "sendMessage") return body.chat_id === failChat ? reply({ ok: false, error_code: 403, description: "Forbidden" }, 403) : reply({ ok: true, result: { message_id: 9000 + calls.length } });
      if (method === "getChat") return reply({ ok: true, result: { id: -100, type: "channel" } });
    }
    if (u.host === "botapi.rubika.ir") {
      if (!u.pathname.includes(RB_TOKEN)) return reply({ status: "INVALID_ACCESS" });
      if (method === "getMe") return reply({ status: "OK", data: { bot: { bot_id: "b0x", bot_title: "نفیس وام", username: "nafisvam_rb_bot" } } });
      if (method === "getUpdates") { const r = rbUpdates; rbUpdates = []; return reply({ status: "OK", data: { updates: r, next_offset_id: "off-2" } }); }
      if (method === "sendMessage") return reply({ status: "OK", data: { message_id: "55" } });
    }
    if (u.host === "eitaayar.ir") {
      if (!u.pathname.includes(EY_TOKEN)) return reply({ ok: false }, 401);
      if (method === "getMe") return reply({ ok: true, result: { id: 1, first_name: "ایتایار", username: "nafis_ey" } });
      if (method === "sendMessage") return reply({ ok: true, result: { message_id: 85917 } });
    }
    return reply({ ok: false }, 404);
  });
  const baleCalls = [];
  BB.setBaleBotFetch(async (url, init) => { const u = new URL(String(url)); baleCalls.push({ path: u.pathname.replace(/bot[^/]+/, "bot<t>"), body: init?.body ? JSON.parse(init.body) : {} }); return { ok: true, status: 200, json: async () => ({ ok: true, result: { message_id: 4242 } }) }; });
  const noSecretIn = (s) => { for (const t of [TG_TOKEN, RB_TOKEN, EY_TOKEN]) assert.ok(!String(s).includes(t), "token leaked"); };

  await ok("flags OFF: /social-bots/me enabled:false, routes 404, no sb_ tables, Bale inbox payload unchanged", async () => {
    const m = await call("GET", "/social-bots/me", ADMIN); assert.equal(m.status, 200); assert.deepEqual(m.body, { enabled: false });
    for (const p of ["/social-bots/platforms", "/social-bots/channels", "/social-bots/vars", "/social-bots/posts"]) assert.equal((await call("GET", p, ADMIN)).status, 404, p);
    assert.equal((await call("POST", "/social-bots/platforms/telegram/connect", ADMIN, { token: TG_TOKEN })).status, 404);
    await S.sbWorker.tick();
    for (const t of ["sb_vars", "sb_channels", "sb_posts", "sb_bot_state"]) assert.ok(!tableExists(t), t);
    const me = await call("GET", "/bale-bot/me", ADMIN); assert.equal(me.status, 200); assert.equal(me.body.social, undefined);
    const list = await call("GET", "/bale-bot/chats", ADMIN); assert.equal(list.status, 200); assert.equal(list.body.counts.platforms, undefined);
    assert.ok(list.body.chats.every((c) => c.platform === undefined && c.source === undefined));
    assert.equal(calls.length, 0); assert.equal(queryRow("SELECT COUNT(*) n FROM bale_bots WHERE user_id<0").n, 0);
  });

  flag(S.SB_FLAG, "1");
  await ok("connect Telegram: super admin only, getMe tested, token sealed (never in DB plaintext, responses or logs)", async () => {
    assert.equal((await call("POST", "/social-bots/platforms/telegram/connect", SM, { token: TG_TOKEN })).status, 403);
    assert.equal((await call("POST", "/social-bots/platforms/telegram/connect", HASANI, { token: TG_TOKEN })).status, 403);
    const bad = await call("POST", "/social-bots/platforms/telegram/connect", ADMIN, { token: "123456789:" + "x".repeat(35) }); assert.equal(bad.status, 400); noSecretIn(bad.raw);
    const r = await call("POST", "/social-bots/platforms/telegram/connect", ADMIN, { token: TG_TOKEN }); assert.equal(r.status, 201, r.raw); noSecretIn(r.raw);
    const tg = r.body.platforms.find((p) => p.key === "telegram"); assert.equal(tg.connected, true); assert.equal(tg.username, "nafisvam_tg_bot");
    const row = queryRow("SELECT * FROM bale_bots WHERE user_id=-1"); assert.equal(row.status, "platform_on"); assert.ok(row.token_ct.startsWith("v1:")); noSecretIn(JSON.stringify(row));
    noSecretIn(JSON.stringify(queryRows("SELECT * FROM sb_log"))); noSecretIn(JSON.stringify(queryRows("SELECT * FROM bale_bot_log ORDER BY id DESC LIMIT 50")));
    assert.equal(BB.botToken(row), null, "Bale paths can never open a platform token");
    const wa = await call("POST", "/social-bots/platforms/whatsapp/connect", ADMIN, { token: TG_TOKEN }); assert.equal(wa.status, 400);
    await new Promise((r) => setTimeout(r, 3100)); // /bale-bot/me is cached 3 s
    const me = await call("GET", "/bale-bot/me", ADMIN); assert.equal(me.body.social.title, "ربات شبکه‌های اجتماعی"); assert.deepEqual(me.body.social.platforms.map((p) => p.key), ["bale", "telegram", "rubika"]);
  });

  let tgChat = null; const custPhone = queryRow("SELECT phone FROM customers WHERE salesperson_id=3 AND phone LIKE '09%' AND phone NOT IN (SELECT phone FROM customers GROUP BY phone HAVING COUNT(*)>1) LIMIT 1")?.phone;
  await ok("Telegram inbound lands in the same inbox with source «ربات تلگرام»; no auto reply; filter + counts by platform", async () => {
    tgUpdates = [{ update_id: 501, message: { message_id: 11, date: 1, chat: { id: 4400, type: "private" }, from: { id: 4400, is_bot: false, first_name: "مشتری", last_name: "تلگرام" }, text: "سلام وام می‌خواهم" } },
      { update_id: 502, message: { message_id: 12, date: 1, chat: { id: -100999, type: "channel" }, from: { id: 1, is_bot: false }, text: "channel noise" } }];
    const before = calls.filter((c) => c.path.endsWith("/sendMessage")).length;
    assert.equal(await S.sbPollOnce("telegram"), 1);
    assert.equal(await S.sbPollOnce("telegram"), 0, "offset advanced, dedup");
    assert.equal(calls.filter((c) => c.path.endsWith("/getUpdates")).at(-1).body.offset, 503);
    assert.equal(calls.filter((c) => c.path.endsWith("/sendMessage")).length, before, "nothing sent automatically");
    const list = await call("GET", "/bale-bot/chats", ADMIN); const row = list.body.chats.find((c) => c.platform === "telegram");
    assert.ok(row, "telegram row in admin inbox"); assert.equal(row.source, "ربات تلگرام"); assert.equal(row.bot.displayName, "ربات تلگرام"); tgChat = row.id;
    assert.equal(list.body.counts.platforms.telegram, 1); assert.ok(list.body.counts.platforms.bale >= 1);
    const only = await call("GET", "/bale-bot/chats?platform=telegram", ADMIN); assert.deepEqual(only.body.chats.map((c) => c.id), [tgChat]);
    const bale = await call("GET", "/bale-bot/chats?platform=bale", ADMIN); assert.ok(bale.body.chats.every((c) => c.platform === "bale"));
    const exp = await call("GET", "/bale-bot/chats", HASANI); assert.ok(!exp.body.chats.some((c) => c.id === tgChat), "unlinked platform chat: managers only (like the shared Bale bot)");
  });

  await ok("contact share of the sender's own number links the chat; the customer's expert then sees and can answer it", async () => {
    assert.ok(custPhone, "masked customer of s.hasani");
    tgUpdates = [{ update_id: 503, message: { message_id: 13, date: 1, chat: { id: 4400, type: "private" }, from: { id: 4400, is_bot: false, first_name: "مشتری" }, contact: { phone_number: "+98" + custPhone.slice(1), user_id: 4400 } } }];
    await S.sbPollOnce("telegram");
    const c = queryRow("SELECT customer_id, verified_phone FROM bale_bot_chats WHERE id=?", [tgChat]); assert.ok(c.customer_id); assert.equal(c.verified_phone, custPhone);
    const exp = await call("GET", "/bale-bot/chats", HASANI); const row = exp.body.chats.find((x) => x.id === tgChat || (x.bots ?? []).some((b) => b.id === tgChat));
    assert.ok(row, "s.hasani sees her customer's Telegram chat");
    const other = await call("GET", "/bale-bot/chats", KAZEMI); assert.ok(!other.body.chats.some((x) => x.id === tgChat), "another expert does not");
  });

  await ok("reply from the inbox leaves on Telegram (same chat id), never on Bale; text only", async () => {
    const r = await call("POST", "/bale-bot/chats/" + tgChat + "/messages", ADMIN, { text: "سلام، بفرمایید" }); assert.equal(r.status, 200, r.raw);
    const baleBefore = baleCalls.length;
    await BB.attemptSend(r.body.message.id);
    const m = queryRow("SELECT status, bale_message_id FROM bale_bot_messages WHERE id=?", [r.body.message.id]); assert.equal(m.status, "sent"); assert.ok(m.bale_message_id > 9000);
    const sent = calls.filter((c) => c.host === "api.telegram.org" && c.path.endsWith("/sendMessage")).at(-1); assert.equal(sent.body.chat_id, "4400"); assert.equal(sent.body.text, "سلام، بفرمایید");
    assert.equal(baleCalls.length, baleBefore, "no Bale call");
    const id2 = execute("INSERT INTO bale_bot_messages(chat_row,dir,kind,text,status,author_user_id,created_at) VALUES(?,'out','photo',NULL,'sending',1,datetime('now'))", [tgChat]);
    await BB.attemptSend(id2); assert.equal(queryRow("SELECT error_code FROM bale_bot_messages WHERE id=?", [id2]).error_code, "platform_text_only");
  });

  await ok("disconnect → reply blocked (409 bot_off), poll stops", async () => {
    await call("POST", "/social-bots/platforms/telegram/disconnect", ADMIN);
    assert.equal((await call("POST", "/bale-bot/chats/" + tgChat + "/messages", ADMIN, { text: "x" })).status, 409);
    const n = calls.length; assert.equal(await S.sbPollOnce("telegram"), 0); assert.equal(calls.length, n);
    await call("POST", "/social-bots/platforms/telegram/connect", ADMIN, { token: TG_TOKEN });
  });

  await ok("Rubika: connect + inbound + reply through botapi.rubika.ir", async () => {
    const r = await call("POST", "/social-bots/platforms/rubika/connect", ADMIN, { token: RB_TOKEN }); assert.equal(r.status, 201, r.raw); noSecretIn(r.raw);
    rbUpdates = [{ type: "NewMessage", chat_id: "b0RUBIKA1", new_message: { message_id: "321", text: "سلام از روبیکا", time: "1", sender_type: "User", sender_id: "u0abc" } }];
    assert.equal(await S.sbPollOnce("rubika"), 1);
    assert.equal(queryRow("SELECT offset_text FROM sb_bot_state WHERE platform='rubika'").offset_text, "off-2");
    const list = await call("GET", "/bale-bot/chats?platform=rubika", ADMIN); assert.equal(list.body.chats.length, 1); assert.equal(list.body.chats[0].source, "ربات روبیکا");
    const s = await call("POST", "/bale-bot/chats/" + list.body.chats[0].id + "/messages", ADMIN, { text: "جواب" }); await BB.attemptSend(s.body.message.id);
    assert.equal(queryRow("SELECT status FROM bale_bot_messages WHERE id=?", [s.body.message.id]).status, "sent");
    assert.equal(calls.filter((c) => c.host === "botapi.rubika.ir" && c.path.endsWith("/sendMessage")).at(-1).body.chat_id, "b0RUBIKA1");
  });

  await ok("s.hasani with her «همهٔ گفتگوها» view (sab.bale_view.user.2=all) sees and answers unlinked Telegram/Rubika chats; without it: managers only", async () => {
    tgUpdates = [{ update_id: 12, message: { message_id: 13, chat: { id: 4401, type: "private", first_name: "ناشناس" }, from: { id: 4401, first_name: "ناشناس" }, text: "سلام، شرایط وام؟" } }];
    assert.equal(await S.sbPollOnce("telegram"), 1);
    const tl = await call("GET", "/bale-bot/chats?platform=telegram", ADMIN); const tg2 = tl.body.chats.find((c) => !c.customerId && !c.customer_id) ?? tl.body.chats.find((c) => c.id !== tgChat);
    assert.ok(tg2, "new unlinked telegram chat"); assert.equal(queryRow("SELECT customer_id FROM bale_bot_chats WHERE id=?", [tg2.id]).customer_id, null);
    const rbId = queryRow("SELECT c.id FROM bale_bot_chats c JOIN bale_bots b ON b.id=c.bot_id WHERE b.user_id=-2").id;
    assert.equal(queryRow("SELECT customer_id FROM bale_bot_chats WHERE id=?", [rbId]).customer_id, null);
    const seen = async (tok, id) => (await call("GET", "/bale-bot/chats", tok)).body.chats?.some((c) => c.id === id || (c.members || c.chats || []).some?.((m) => m.id === id)) ?? false;
    const saved = queryRows("SELECT key,value FROM call_queue_settings WHERE key IN ('flag.sales_manager_console_v1','flag.sales_admin_merge_v12','flag.sales_admin_bale_v13','sab.bale_view.user.2')");
    const restore = () => { for (const k of ['flag.sales_manager_console_v1','flag.sales_admin_merge_v12','flag.sales_admin_bale_v13','sab.bale_view.user.2']) flag(k, null); for (const r of saved) flag(r.key, r.value); };
    try {
      // live today: s.hasani's per-person view is «all» under flag.sales_admin_bale_v13
      for (const k of ['flag.sales_manager_console_v1','flag.sales_admin_merge_v12','flag.sales_admin_bale_v13']) flag(k, "1");
      flag("sab.bale_view.user.2", "all");
      await new Promise((r) => setTimeout(r, 3200));
      const me = await call("GET", "/bale-bot/me", HASANI); assert.equal(me.body.view, "all", me.raw);
      const list = await call("GET", "/bale-bot/chats", HASANI); assert.equal(list.status, 200, list.raw);
      for (const [id, src] of [[tg2.id, "ربات تلگرام"], [rbId, "ربات روبیکا"]]) {
        const row = list.body.chats.find((c) => c.id === id); assert.ok(row, "s.hasani sees unlinked " + src); assert.equal(row.source, src); assert.notEqual(row.canWrite, false);
        assert.equal((await call("GET", "/bale-bot/chats/" + id, HASANI)).status, 200);
        const kz = await call("GET", "/bale-bot/chats", KAZEMI); assert.ok(!kz.body.chats.some((c) => c.id === id), "another expert without the view does not see it");
        assert.ok([403, 404].includes((await call("POST", "/bale-bot/chats/" + id + "/messages", KAZEMI, { text: "x" })).status));
      }
      const a = await call("POST", "/bale-bot/chats/" + tg2.id + "/messages", HASANI, { text: "سلام، پاسخ تلگرام" }); assert.equal(a.status, 200, a.raw); await BB.attemptSend(a.body.message.id);
      assert.equal(queryRow("SELECT status FROM bale_bot_messages WHERE id=?", [a.body.message.id]).status, "sent");
      let last = calls.filter((c) => c.host === "api.telegram.org" && c.path.endsWith("/sendMessage")).at(-1); assert.equal(String(last.body.chat_id), "4401");
      const b = await call("POST", "/bale-bot/chats/" + rbId + "/messages", HASANI, { text: "سلام، پاسخ روبیکا" }); assert.equal(b.status, 200, b.raw); await BB.attemptSend(b.body.message.id);
      assert.equal(queryRow("SELECT status FROM bale_bot_messages WHERE id=?", [b.body.message.id]).status, "sent");
      last = calls.filter((c) => c.host === "botapi.rubika.ir" && c.path.endsWith("/sendMessage")).at(-1); assert.equal(last.body.chat_id, "b0RUBIKA1");
      // grant removed → back to «own»: unlinked platform chats are hidden and not repliable
      flag("sab.bale_view.user.2", null); await new Promise((r) => setTimeout(r, 3200));
      assert.equal((await call("GET", "/bale-bot/me", HASANI)).body.view, "own");
      const own = await call("GET", "/bale-bot/chats", HASANI);
      for (const id of [tg2.id, rbId]) { assert.ok(!own.body.chats.some((c) => c.id === id)); assert.equal((await call("POST", "/bale-bot/chats/" + id + "/messages", HASANI, { text: "x" })).status, 404); }
    } finally { restore(); await new Promise((r) => setTimeout(r, 3200)); }
  });

  await ok("channels flag OFF: channel / vars / posts 404 even with the bots flag ON", async () => {
    for (const p of ["/social-bots/channels", "/social-bots/vars", "/social-bots/posts"]) assert.equal((await call("GET", p, ADMIN)).status, 404);
  });

  flag(S.SC_FLAG, "1");
  // the shared Bale bot in the copy gets a fixture-only token sealed with the fixture key, so a Bale channel can be posted to (mocked).
  const shared = queryRow("SELECT id FROM bale_bots WHERE user_id=0"); const sealed = sealBotToken({ BALE_BOT_KEY_FILE: keyFile }, "987654321:" + "B".repeat(32), baleBotAad(shared.id, 0));
  execute("UPDATE bale_bots SET token_ct=?, token_key_id=?, status='on', bot_username='nafis_vam_bot' WHERE id=?", [sealed.value, sealed.keyId, shared.id]);
  let ch = {};
  await ok("channels: super admin adds Bale / Telegram / Rubika / Eitaa channels; WhatsApp refused; experts cannot add", async () => {
    assert.equal((await call("POST", "/social-bots/channels", SM, { platform: "telegram", title: "x", chatRef: "@x_chan" })).status, 403);
    assert.equal((await call("POST", "/social-bots/channels", ADMIN, { platform: "whatsapp", title: "x", chatRef: "@x_chan" })).status, 400);
    const e = await call("POST", "/social-bots/platforms/eitaa/connect", ADMIN, { token: EY_TOKEN }); assert.equal(e.status, 201, e.raw); noSecretIn(e.raw);
    for (const [p, ref] of [["bale", "@nafisvam"], ["telegram", "nafisvam"], ["rubika", "c0NAFIS"], ["eitaa", "nafisvam"]]) {
      const r = await call("POST", "/social-bots/channels", ADMIN, { platform: p, title: "کانال نفیس وام " + p, chatRef: ref }); assert.equal(r.status, 201, r.raw);
    }
    assert.equal((await call("POST", "/social-bots/channels", ADMIN, { platform: "telegram", title: "dup", chatRef: "@nafisvam" })).status, 409);
    const l = (await call("GET", "/social-bots/channels", ADMIN)).body.channels; assert.equal(l.length, 4); assert.ok(l.every((c) => c.ready), JSON.stringify(l));
    for (const c of l) ch[c.platform] = c;
    assert.equal(ch.telegram.chatRef, "@nafisvam");
    const chk = await call("POST", "/social-bots/channels/" + ch.telegram.id + "/check", ADMIN); assert.equal(chk.body.channels.find((c) => c.id === ch.telegram.id).status, "ok");
  });

  await ok("variables: admin edits; expert needs a grant; autofill from connected bots; unknown variable in a footer refused", async () => {
    const v = await call("GET", "/social-bots/vars", HASANI); assert.equal(v.status, 200); assert.equal(v.body.canEdit, false);
    assert.equal((await call("PUT", "/social-bots/vars", HASANI, { vars: [{ key: "site_url", value: "nafisvam.com" }] })).status, 403);
    await call("PUT", "/social-bots/grants", ADMIN, { users: [{ id: 2, canPost: true, canVars: true }] });
    assert.equal((await call("PUT", "/social-bots/vars", HASANI, { vars: [{ key: "site_url", value: "nafisvam.com" }] })).status, 200);
    assert.equal((await call("PUT", "/social-bots/vars", HASANI, { vars: [{ key: "site_url", value: "a\nb" }] })).status, 400);
    const af = await call("POST", "/social-bots/vars/autofill", ADMIN); const vm = Object.fromEntries(af.body.vars.map((x) => [x.key, x.value]));
    assert.equal(vm.telegram_bot_id, "@nafisvam_tg_bot"); assert.equal(vm.rubika_bot_id, "@nafisvam_rb_bot"); assert.equal(vm.bale_bot_id, "@nafis_vam_bot");
    assert.equal((await call("POST", "/social-bots/footers", ADMIN, { title: "بد", body: "{{nope_var}}" })).status, 400);
    const f = await call("POST", "/social-bots/footers", ADMIN, { title: "پیام‌رسان‌های ما", body: "ما را در بله {{bale_bot_id}} و تلگرام {{telegram_bot_id}} دنبال کنید — {{site_url}}" }); assert.equal(f.status, 201);
    assert.equal(f.body.footers.length, 1);
  });

  await ok("broadcast: preview renders the footer variables and lists problems; no confirm → 400; confirm → one post per ticked channel", async () => {
    const footerId = (await call("GET", "/social-bots/vars", ADMIN)).body.footers[0].id;
    const missing = await call("POST", "/social-bots/posts/preview", ADMIN, { text: "تخفیف {{support_phone}}", footerId, channelIds: [ch.telegram.id] });
    assert.equal(missing.body.ok, false); assert.ok(missing.body.problems[0].includes("support_phone"));
    const pv = await call("POST", "/social-bots/posts/preview", HASANI, { text: "اطلاعیهٔ طرح جدید", footerId, channelIds: Object.values(ch).map((c) => c.id) });
    assert.equal(pv.body.ok, true, JSON.stringify(pv.body.problems)); assert.ok(pv.body.text.includes("@nafisvam_tg_bot") && pv.body.text.includes("nafisvam.com"));
    assert.equal((await call("POST", "/social-bots/posts", HASANI, { text: "x", footerId, channelIds: [ch.telegram.id] })).status, 400, "confirm needed");
    assert.equal((await call("POST", "/social-bots/posts", KAZEMI, { text: "x", channelIds: [ch.telegram.id], confirm: true })).status, 403, "no grant");
    const n0 = calls.length, b0 = baleCalls.length;
    const p = await call("POST", "/social-bots/posts", HASANI, { text: "اطلاعیهٔ طرح جدید", footerId, channelIds: Object.values(ch).map((c) => c.id), confirm: true }); assert.equal(p.status, 201, p.raw);
    assert.equal(p.body.post.targets.length, 4); assert.ok(p.body.post.targets.every((t) => t.status === "queued"));
    assert.equal(calls.length, n0, "nothing sent before the worker"); await S.sbFlushPosts();
    const sends = calls.slice(n0).filter((c) => c.path.endsWith("/sendMessage"));
    assert.deepEqual(sends.map((c) => c.host).sort(), ["api.telegram.org", "botapi.rubika.ir", "eitaayar.ir"]);
    assert.equal(sends.find((c) => c.host === "api.telegram.org").body.chat_id, "@nafisvam"); assert.equal(sends.find((c) => c.host === "eitaayar.ir").body.chat_id, "nafisvam");
    const bs = baleCalls.slice(b0); assert.equal(bs.length, 1); assert.equal(bs[0].body.chat_id, "@nafisvam"); assert.ok(bs[0].body.text.includes("اطلاعیهٔ طرح جدید"));
    const post = (await call("GET", "/social-bots/posts", ADMIN)).body.posts[0]; assert.equal(post.status, "done"); assert.ok(post.targets.every((t) => t.status === "sent"));
    await S.sbFlushPosts(); assert.equal(calls.slice(n0).filter((c) => c.path.endsWith("/sendMessage")).length, 3, "no resend");
  });

  await ok("one failing channel → post «partial», the others still sent; failures are not retried", async () => {
    failChat = "@nafisvam";
    const p = await call("POST", "/social-bots/posts", ADMIN, { text: "دوم", channelIds: [ch.telegram.id, ch.rubika.id], confirm: true }); await S.sbFlushPosts();
    const post = (await call("GET", "/social-bots/posts", ADMIN)).body.posts.find((x) => x.id === p.body.post.id);
    assert.equal(post.status, "partial"); assert.equal(post.targets.find((t) => t.platform === "telegram").errorCode, "forbidden"); failChat = null;
  });

  await ok("r2: outgoing post wraps each variable value in LRM; preview display stays clean; empty used variable is reported", async () => {
    const footerId = (await call("GET", "/social-bots/vars", ADMIN)).body.footers[0].id;
    const pv = await call("POST", "/social-bots/posts/preview", ADMIN, { text: "اطلاعیه", footerId, channelIds: [ch.telegram.id] });
    assert.ok(pv.body.text.includes("\u200E@nafisvam_tg_bot\u200E"), "LRM around the handle");
    assert.ok(!pv.body.display.includes("\u200E"), "display text has no LRM");
    const miss = await call("POST", "/social-bots/posts/preview", ADMIN, { text: "کانال روبیکا: {{rubika_channel_id}}", channelIds: [ch.telegram.id] });
    assert.deepEqual(miss.body.missing, ["rubika_channel_id"]);
  });

  await ok("r2: «انتشار دوباره» re-posts only the failed channel, only on an explicit request; sent channels are not touched", async () => {
    const part = (await call("GET", "/social-bots/posts", ADMIN)).body.posts.find((x) => x.status === "partial");
    const failed = part.targets.find((t) => t.status === "failed"); const sentBefore = part.targets.filter((t) => t.status === "sent").length;
    assert.equal((await call("POST", "/social-bots/posts/" + part.id + "/targets/" + failed.id + "/retry", KAZEMI)).status, 403);
    const sentT = part.targets.find((t) => t.status === "sent");
    assert.equal((await call("POST", "/social-bots/posts/" + part.id + "/targets/" + sentT.id + "/retry", ADMIN)).status, 409);
    const n0 = calls.length;
    const r = await call("POST", "/social-bots/posts/" + part.id + "/targets/" + failed.id + "/retry", ADMIN); assert.equal(r.status, 200, r.raw);
    assert.equal(calls.length, n0, "request itself sends nothing");
    await S.sbFlushPosts();
    const after = (await call("GET", "/social-bots/posts", ADMIN)).body.posts.find((x) => x.id === part.id);
    assert.equal(after.targets.find((t) => t.id === failed.id).status, "sent"); assert.equal(after.status, "done");
    assert.equal(after.targets.filter((t) => t.status === "sent").length, sentBefore + 1);
    assert.equal(calls.slice(n0).filter((c) => c.path.endsWith("/sendMessage")).length, 1, "only the failed channel is posted again");
  });

  await ok("r2: access table marks super admins and the sales manager as always allowed to post", async () => {
    const g = (await call("GET", "/social-bots/grants", ADMIN)).body.users;
    assert.equal(g.find((x) => x.id === 1).alwaysPost, true); assert.equal(g.find((x) => x.id === 1).alwaysVars, true);
    assert.equal(g.find((x) => x.id === 5).alwaysPost, true); assert.equal(g.find((x) => x.id === 5).alwaysVars, false);
    assert.equal(g.find((x) => x.id === 8).alwaysPost, false);
  });

  await ok("no real network was used and no token appears in any sb_ / bale_bot_log row", async () => {
    for (const t of ["sb_log", "sb_posts", "sb_post_targets", "sb_channels", "sb_publishers", "sb_bot_state"]) noSecretIn(JSON.stringify(queryRows("SELECT * FROM " + t)));
    noSecretIn(JSON.stringify(queryRows("SELECT detail FROM bale_bot_log WHERE action LIKE 'sb.%' OR action='send'")));
  });
} catch (e) { failed++; console.log("not ok - setup ::", e?.stack || e); }
finally { server?.close(); fs.rmSync(dir, { recursive: true, force: true }); }
console.log("\n" + passed + " passed, " + failed + " failed"); process.exit(failed ? 1 : 0);
