// t1007: paid Bale business send (Safir) for customers who never started a bot. Scratch DB copy only; Bale + Safir HTTP mocked (no network).
// usage: CRM_DATABASE_PATH=/tmp/scratch.db NODE_ENV=production node scripts/run-bundled-fixture.mjs scripts/t1007-paid-send-fixture.mjs
import assert from "node:assert/strict";
import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import crypto from "node:crypto";
import { queryRow, queryRows, execute, executeChanges } from "../src/lib/crm-db.ts";
import { setBaleBotFetch, setBaleBotEnv, ensureBaleBotSchema, _resetSchemaFlagForTests, attemptSend, savePaidKey, paidStatus, paidRouteAvailable, safirPhone, BB_PAID_CAP_KEY } from "../src/lib/bale-bot.ts";
import { sealBotToken, baleBotAad } from "../src/lib/bale-bot-crypto.ts";
import { shSendGate, shFailReasonFa } from "../src/lib/social-hub-send.ts";
import { ensureSocialHubSchema } from "../src/lib/social-hub.ts";
if (!process.env.CRM_DATABASE_PATH || /\/var\/lib\/nafisvam/.test(process.env.CRM_DATABASE_PATH)) throw new Error("scratch DB only");
process.env.BALE_BOT_WORKER = "0";
const failures = []; const check = async (n, f) => { try { await f(); console.log("  ok ", n); } catch (e) { failures.push(n); console.error("  FAIL", n, e?.message ?? e); } };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "t1007-"));
const keyf = path.join(tmp, "k"); fs.writeFileSync(keyf, crypto.randomBytes(32).toString("base64"), { mode: 0o600 });
const ENV = { BALE_BOT_KEY_FILE: keyf, BALE_BOT_FILES_DIR: path.join(tmp, "files") };
setBaleBotEnv(() => ENV);
const SAFIR_KEY = "FAKE-SAFIR-" + crypto.randomBytes(8).toString("hex");
let beh = { shared: "ok", own: "ok", safir: "ok" }; const calls = []; let lastSafir = null;
const J = (o, st = 200) => new Response(JSON.stringify(o), { status: st, headers: { "content-type": "application/json" } });
setBaleBotFetch(async (url, init) => {
  const u = String(url);
  if (u.startsWith("https://safir.bale.ai/api/v3/send_message")) {
    calls.push("safir"); lastSafir = { key: init.headers["api-access-key"], body: JSON.parse(init.body) };
    if (beh.safir === "ok") return J({ message_id: "uuid-1", error_data: null, cost: 2500 });
    return J({ message_id: null, error_data: [{ phone_number: "x", code: Number(beh.safir), description: "e" }] });
  }
  if (!u.includes("tapi.bale.ai")) throw new Error("unexpected network " + u);
  const who = u.includes("FAKE-SHARED") ? "shared" : u.includes("FAKE-OWN") ? "own" : "?"; calls.push(who);
  if (beh[who] === "forbidden") return J({ ok: false, error_code: 403, description: "Forbidden: bot was not started" }, 403);
  return J({ ok: true, result: { message_id: 7000 + calls.length } });
});
const setFlag = (k, v) => v == null ? executeChanges("DELETE FROM call_queue_settings WHERE key=?", [k]) : execute("INSERT INTO call_queue_settings(key,value,updated_by,updated_at) VALUES(?,?,NULL,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [k, v, "2026-12-05T00:00:00Z"]);
_resetSchemaFlagForTests(); ensureBaleBotSchema(); ensureSocialHubSchema();
setFlag("flag.bale_bot", "1"); setFlag("flag.bale_send_via_shared_v1", "1");
const seal = (botId, userId, tok) => { const s = sealBotToken(ENV, tok, baleBotAad(botId, userId)); executeChanges("UPDATE bale_bots SET token_ct=?, token_key_id=?, status='on' WHERE id=?", [s.value, s.keyId, botId]); };
const shared = queryRow("SELECT * FROM bale_bots WHERE user_id=0"); const own = queryRow("SELECT * FROM bale_bots WHERE user_id=8");
seal(shared.id, 0, "FAKE-SHARED"); seal(own.id, 8, "FAKE-OWN"); executeChanges("UPDATE bale_bots SET bot_user_id='111222333' WHERE id=?", [shared.id]);
// A customer with no Bale chat at all + synthetic mobile (never a live number)
const noChat = queryRow("SELECT id FROM customers c WHERE NOT EXISTS (SELECT 1 FROM bale_bot_chats x WHERE x.customer_id=c.id) ORDER BY id DESC LIMIT 1").id;
const freePhone = () => { for (;;) { const p = "09129" + String(Math.floor(Math.random() * 1e6)).padStart(6, "0"); if (!queryRow("SELECT 1 x FROM customers WHERE phone=?", [p])) return p; } };
const P1 = freePhone(); executeChanges("UPDATE customers SET phone=? WHERE id=?", [P1, noChat]);
const chat = queryRow("SELECT * FROM bale_bot_chats WHERE bot_id=? AND customer_id IS NOT NULL LIMIT 1", [own.id]);
const P2 = freePhone(); executeChanges("UPDATE customers SET phone=? WHERE id=?", [P2, chat.customer_id]);
const admin = { id: 1, active: 1, role: "admin", baseRole: "admin", username: "admin", fullName: "مدیر" };
const mk = (chatRow, o = {}) => Number(execute("INSERT INTO bale_bot_messages(chat_row,dir,kind,text,keyboard,status,author_user_id,created_at) VALUES(?,'out',?,?,?, 'sending', ?, ?)", [chatRow, o.kind ?? "text", "سلام آزمایشی", o.keyboard ?? null, o.author === undefined ? 8 : o.author, "2026-12-05T00:00:00Z"]));
const row = (id) => queryRow("SELECT status,error_code FROM bale_bot_messages WHERE id=?", [id]);
const lastSent = () => queryRow("SELECT detail FROM bale_bot_log WHERE action='send' AND outcome='sent' ORDER BY id DESC LIMIT 1")?.detail ?? "";
const placeholders = () => queryRows("SELECT id FROM bale_bot_chats WHERE chat_id LIKE 'tel:%' AND customer_id=?", [noChat]).length;

await check("safirPhone formats", async () => { assert.equal(safirPhone("09121234567"), "989121234567"); assert.equal(safirPhone("+98 912 123 4567"), "989121234567"); assert.equal(safirPhone("۰۹۱۲۱۲۳۴۵۶۷"), "989121234567"); assert.equal(safirPhone("02112345678"), null); });
await check("flag OFF: no-chat customer stays unreachable", async () => { setFlag("flag.bale_business_paid_send_v1", null); const g = shSendGate(admin, noChat); assert.equal(g.ok, false); assert.equal(g.error, "unreachable"); });
await check("flag ON but no Safir key: still unreachable", async () => { setFlag("flag.bale_business_paid_send_v1", "1"); assert.equal(paidRouteAvailable(), false); assert.equal(shSendGate(admin, noChat).ok, false); });
await check("key saved sealed, never stored or logged in plain", async () => { savePaidKey(SAFIR_KEY, 1); assert.ok(paidStatus().keySaved); assert.ok(paidRouteAvailable());
  const r = queryRow("SELECT key_ct FROM bale_paid_config WHERE id=1"); assert.ok(r.key_ct && !r.key_ct.includes(SAFIR_KEY));
  assert.equal(queryRows("SELECT 1 FROM bale_bot_log WHERE detail LIKE ?", ["%" + SAFIR_KEY + "%"]).length, 0); assert.ok(!JSON.stringify(paidStatus()).includes(SAFIR_KEY)); });
await check("today box (no materialize) shows sendable without creating rows", async () => { const g = shSendGate(admin, noChat); assert.equal(g.ok, true); assert.equal(g.chat.chatRow, 0); assert.equal(placeholders(), 0); });
let ph;
await check("real send: placeholder chat on the shared bot, paid via Safir with key header, 98 phone, bot_id, request_id", async () => {
  const g = shSendGate(admin, noChat, { materialize: true }); assert.equal(g.ok, true); assert.equal(placeholders(), 1); ph = g.chat.chatRow;
  calls.length = 0; const id = mk(ph); await attemptSend(id);
  assert.deepEqual(calls, ["safir"]); assert.equal(row(id).status, "sent"); assert.equal(lastSafir.key, SAFIR_KEY);
  assert.equal(lastSafir.body.phone_number, "98" + P1.slice(1)); assert.equal(lastSafir.body.bot_id, 111222333); assert.equal(lastSafir.body.request_id, `nafisvam-out-${id}`);
  assert.match(lastSent(), /"via":"business_paid"/); assert.match(lastSent(), /"cost":2500/); assert.ok(!lastSent().includes("0912")); });
await check("second materialize reuses the same placeholder", async () => { shSendGate(admin, noChat, { materialize: true }); assert.equal(placeholders(), 1); });
await check("existing chat: shared 403 + own 403 → real forbidden, no Safir (t1024)", async () => {
  beh.shared = "forbidden"; beh.own = "forbidden"; calls.length = 0; const id = mk(chat.id); await attemptSend(id);
  beh = { shared: "ok", own: "ok", safir: "ok" };
  assert.deepEqual(calls, ["shared", "own"]); assert.equal(row(id).status, "failed"); assert.equal(row(id).error_code, "forbidden");
  assert.match(shFailReasonFa("forbidden"), /ربات|مسدود/);
  assert.notEqual(shFailReasonFa("forbidden"), shFailReasonFa("no_phone"));
});
await check("t1024: unlinked pending-typed chat with inbound + 403 → forbidden, not no_phone", async () => {
  const cid = "910000001";
  const chatRow = Number(execute(
    "INSERT INTO bale_bot_chats(bot_id,chat_id,bale_user_id,pending_typed_at,contact_asked_at,created_at,profile_checked) VALUES(?,?,?,?,?,?,1)",
    [shared.id, cid, cid, "2026-12-06T12:45:00.000Z", "2026-12-06T12:40:00.000Z", "2026-12-06T12:40:00.000Z"]));
  execute("INSERT INTO bale_bot_messages(chat_row,dir,kind,text,created_at) VALUES(?,'in','text','typed-phone',?)", [chatRow, "2026-12-06T12:45:00.000Z"]);
  beh.shared = "forbidden"; calls.length = 0;
  const id = mk(chatRow);
  await attemptSend(id);
  beh.shared = "ok";
  assert.ok(!calls.includes("safir"), "Safir must not run when a real chat_id exists");
  assert.equal(row(id).status, "failed");
  assert.equal(row(id).error_code, "forbidden");
});
await check("t1024: tel: placeholder retargets to the customer's existing real chat", async () => {
  const tel = `tel:c${chat.customer_id}`;
  let phRow = queryRow("SELECT id FROM bale_bot_chats WHERE chat_id=?", [tel]);
  if (!phRow) {
    const idPh = execute("INSERT INTO bale_bot_chats(bot_id,chat_id,customer_id,link_method,created_at,profile_checked) VALUES(?,?,?,'paid_phone',?,1)",
      [shared.id, tel, chat.customer_id, "2026-12-06T00:00:00.000Z"]);
    phRow = { id: idPh };
  }
  beh = { shared: "ok", own: "ok", safir: "ok" }; calls.length = 0;
  const id = mk(phRow.id);
  await attemptSend(id);
  assert.ok(!calls.includes("safir"));
  assert.ok(calls.includes("shared") || calls.includes("own"));
  assert.equal(row(id).status, "sent");
});
await check("bot-conversation reply (no author) 403 → never paid", async () => { beh.own = "forbidden"; calls.length = 0; const id = mk(chat.id, { author: null }); await attemptSend(id); beh.own = "ok"; assert.deepEqual(calls, ["own"]); assert.equal(row(id).status, "failed"); });
await check("Safir 17 NotBaleUser → honest failure with Persian reason", async () => { beh.safir = "17"; const id = mk(ph); await attemptSend(id); beh.safir = "ok"; assert.equal(row(id).error_code, "not_bale_user"); assert.match(shFailReasonFa("not_bale_user"), /حساب ندارد/); });
await check("Safir 20 PaymentRequired → payment_required", async () => { beh.safir = "20"; const id = mk(ph); await attemptSend(id); beh.safir = "ok"; assert.equal(row(id).error_code, "payment_required"); });
await check("file message to a never-started customer → paid_text_only, no Safir call", async () => { calls.length = 0; const id = mk(ph, { kind: "document" }); await attemptSend(id); assert.equal(row(id).error_code, "paid_text_only"); assert.deepEqual(calls, []); });
await check("daily cap reached → paid_cap, no Safir call", async () => { setFlag(BB_PAID_CAP_KEY, String(paidStatus().attemptsToday)); calls.length = 0; const id = mk(ph); await attemptSend(id); assert.equal(row(id).error_code, "paid_cap"); assert.deepEqual(calls, []); setFlag(BB_PAID_CAP_KEY, null); assert.equal(paidStatus().dailyCap, 200); });
await check("flag OFF again: placeholder row cannot send (paid_off), no network", async () => { setFlag("flag.bale_business_paid_send_v1", null); calls.length = 0; const id = mk(ph); await attemptSend(id); assert.equal(row(id).error_code, "paid_off"); assert.deepEqual(calls, []); });
console.log(failures.length ? `FAILED ${failures.length}: ${failures.join("; ")}` : "ALL OK"); process.exit(failures.length ? 1 : 0);
