// t1004: expert-initiated Bale sends go through the shared bot when flag.bale_send_via_shared_v1 = 1. Scratch DB copy, Bale HTTP mocked (no network).
// usage: T1004_DB=/path/scratch.db CRM_DATABASE_PATH=/path/scratch.db node scripts/run-bundled-fixture.mjs scripts/t1004-shared-route-fixture.mjs
import assert from "node:assert/strict";
import fs from "node:fs"; import os from "node:os"; import path from "node:path"; import crypto from "node:crypto";
import { queryRow, queryRows, execute, executeChanges } from "../src/lib/crm-db.ts";
import { setBaleBotFetch, setBaleBotEnv, ensureBaleBotSchema, _resetSchemaFlagForTests, attemptSend, botById, botLive, botSends, sharedRouteAvailable, routableViaShared } from "../src/lib/bale-bot.ts";
import { sealBotToken, baleBotAad } from "../src/lib/bale-bot-crypto.ts";
if (!process.env.CRM_DATABASE_PATH || /\/var\/lib\/nafisvam/.test(process.env.CRM_DATABASE_PATH)) throw new Error("scratch DB only");
process.env.BALE_BOT_WORKER = "0"; process.env.NODE_ENV = "production";
const failures = []; const check = async (n, f) => { try { await f(); console.log("  ok ", n); } catch (e) { failures.push(n); console.error("  FAIL", n, e?.message ?? e); } };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "t1004-"));
const keyf = path.join(tmp, "k"); fs.writeFileSync(keyf, crypto.randomBytes(32).toString("base64"), { mode: 0o600 });
const ENV = { BALE_BOT_KEY_FILE: keyf, BALE_BOT_FILES_DIR: path.join(tmp, "files") };
setBaleBotEnv(() => ENV);
let behaviour = { shared: "ok", own: "ok" };
const calls = [];
setBaleBotFetch(async (url, init) => {
  const u = String(url); if (!u.includes("tapi.bale.ai")) throw new Error("unexpected network " + u);
  const who = u.includes("FAKE-SHARED") ? "shared" : u.includes("FAKE-OWN") ? "own" : "?"; calls.push(who);
  const b = behaviour[who];
  if (b === "forbidden") return new Response(JSON.stringify({ ok: false, error_code: 403, description: "Forbidden" }), { status: 403, headers: { "content-type": "application/json" } });
  return new Response(JSON.stringify({ ok: true, result: { message_id: 7000 + calls.length } }), { headers: { "content-type": "application/json" } });
});
const setFlag = (k, v) => v == null ? executeChanges("DELETE FROM call_queue_settings WHERE key=?", [k]) : execute("INSERT INTO call_queue_settings(key,value,updated_by,updated_at) VALUES(?,?,NULL,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [k, v, "2026-12-03T00:00:00Z"]);
_resetSchemaFlagForTests(); ensureBaleBotSchema();
setFlag("flag.bale_bot", "1");
const seal = (botId, userId, tok) => { const s = sealBotToken(ENV, tok, baleBotAad(botId, userId)); executeChanges("UPDATE bale_bots SET token_ct=?, token_key_id=?, status='on' WHERE id=?", [s.value, s.keyId, botId]); };
const shared = queryRow("SELECT * FROM bale_bots WHERE user_id=0"); const own = queryRow("SELECT * FROM bale_bots WHERE user_id=8");
seal(shared.id, 0, "FAKE-SHARED"); seal(own.id, 8, "FAKE-OWN");
executeChanges("DELETE FROM call_queue_settings WHERE key LIKE 'bale_bot.no_send%'");
const chat = queryRow("SELECT * FROM bale_bot_chats WHERE bot_id=? AND customer_id IS NOT NULL LIMIT 1", [own.id]);
const mk = (o = {}) => { const id = execute("INSERT INTO bale_bot_messages(chat_row,dir,kind,text,keyboard,status,author_user_id,created_at) VALUES(?,'out','text','test',?, 'sending', ?, ?)", [chat.id, o.keyboard ?? null, o.author === undefined ? 8 : o.author, "2026-12-03T00:00:00Z"]); return Number(id); };
const row = (id) => queryRow("SELECT status,error_code FROM bale_bot_messages WHERE id=?", [id]);
const lastLog = () => queryRow("SELECT outcome, detail FROM bale_bot_log WHERE action='send' ORDER BY id DESC LIMIT 1");

await check("flag OFF: expert message leaves from the expert's own bot", async () => { setFlag("flag.bale_send_via_shared_v1", null); calls.length = 0; const id = mk(); await attemptSend(id); assert.deepEqual(calls, ["own"]); assert.equal(row(id).status, "sent"); });
await check("flag ON: expert message leaves from the shared bot", async () => { setFlag("flag.bale_send_via_shared_v1", "1"); assert.ok(sharedRouteAvailable()); calls.length = 0; const id = mk(); await attemptSend(id); assert.deepEqual(calls, ["shared"]); assert.equal(row(id).status, "sent"); assert.match(lastLog().detail, /"via":"shared"/); });
await check("flag ON: social-hub auto row (no author, sh_auto) goes via shared", async () => { calls.length = 0; const id = mk({ author: null, keyboard: "sh_auto" }); await attemptSend(id); assert.deepEqual(calls, ["shared"]); });
await check("flag ON: bot conversation reply (no author) stays on its own bot", async () => { calls.length = 0; const id = mk({ author: null }); await attemptSend(id); assert.deepEqual(calls, ["own"]); });
await check("flag ON: redirect start link stays on its own bot", async () => { assert.equal(routableViaShared({ author_user_id: 8, keyboard: "sh_start:5" }), false); assert.equal(routableViaShared({ author_user_id: null, keyboard: "contact" }), false); });
await check("flag ON, own bot set to no-send: still delivered via shared (no error)", async () => { setFlag("bale_bot.no_send_sp", String(8)); calls.length = 0; const id = mk(); await attemptSend(id); setFlag("bale_bot.no_send_sp", null); assert.equal(row(id).status, "sent"); assert.deepEqual(calls, ["shared"]); });
await check("shared 403 -> falls back to the own bot once, delivered", async () => { behaviour.shared = "forbidden"; calls.length = 0; const id = mk(); await attemptSend(id); behaviour.shared = "ok"; assert.deepEqual(calls, ["shared", "own"]); assert.equal(row(id).status, "sent"); assert.match(lastLog().detail, /own_fallback/); });
await check("shared 403 and own 403 -> one honest failure", async () => { behaviour.shared = "forbidden"; behaviour.own = "forbidden"; calls.length = 0; const id = mk(); await attemptSend(id); behaviour = { shared: "ok", own: "ok" }; assert.equal(row(id).status, "failed"); assert.equal(row(id).error_code, "forbidden"); });
await check("shared bot off -> flag has no effect, own bot used", async () => { executeChanges("UPDATE bale_bots SET status='off' WHERE id=?", [shared.id]); assert.equal(sharedRouteAvailable(), false); calls.length = 0; const id = mk(); await attemptSend(id); executeChanges("UPDATE bale_bots SET status='on' WHERE id=?", [shared.id]); assert.deepEqual(calls, ["own"]); });
console.log(failures.length ? `FAILED ${failures.length}: ${failures.join("; ")}` : "ALL OK"); process.exit(failures.length ? 1 : 0);
