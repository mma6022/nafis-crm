// t1247 regression: dump what Bale customers receive for a scripted conversation, so base and branch can be diffed (must be identical).
// Uses only APIs that exist before t1247. Temp copy of the masked DB; fake Bale API; global fetch throws (identity/credit fail closed the same way on both).
// Usage: NODE_ENV=production node scripts/run-bundled-fixture.mjs scripts/t1247-bale-regression-dump.mjs > out.json
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
globalThis.__DatabaseSync = DatabaseSync;
globalThis.fetch = async () => { throw new Error("no network in fixture"); };
const src = process.env.T1247_FIXTURE_DB || process.env.MASKED_DB || "/workspace/t861/masked.db";
if (!fs.existsSync(src)) { console.log("SKIP"); process.exit(0); }
assert.notEqual(fs.realpathSync(src), "/var/lib/nafisvam/customers.db", "refusing live DB");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t1247-reg-"));
const dbPath = path.join(dir, "crm.db"); fs.copyFileSync(src, dbPath);
const keyFile = path.join(dir, "bot.key"); fs.writeFileSync(keyFile, "ab".repeat(32), { mode: 0o600 });
for (const k of Object.keys(process.env)) if (/IPPANEL|TELEGRAM|SMS|RELAY|BALE|OPENAI|DEEPSEEK|KAVENEGAR|VOIP|ISSABEL|SAPI|ICS24|SHAHKAR/i.test(k)) delete process.env[k];
Object.assign(process.env, { CRM_DATABASE_PATH: dbPath, NODE_ENV: "production", LOG_LEVEL: "silent", SESSION_SECRET: "fixture-only", SMS_DISABLED: "1", BALE_BOT_KEY_FILE: keyFile,
  BALE_BOT_FILES_DIR: path.join(dir, "files"), BALE_BOT_WORKER: "0", BALE_WORKER: "0", SOCIAL_BOTS_WORKER: "0", AI_INTEGRATIONS_OPENAI_BASE_URL: "http://127.0.0.1:9", AI_INTEGRATIONS_OPENAI_API_KEY: "x" });
const out = { steps: [], rows: {} };
try {
  const { execute, executeChanges, queryRow, queryRows } = await import("../src/lib/crm-db.ts");
  const BB = await import("../src/lib/bale-bot.ts");
  const BC = await import("../src/lib/bale-contact.ts");
  const CB = await import("../src/lib/customer-bale.ts");
  const S = await import("../src/lib/social-bots.ts");
  const { CB_IDENTITY_STEPS_TEXTS } = await import("../src/lib/bale-identity-parse.ts");
  await import("../src/lib/social-hub-send.ts");
  const { sealBotToken, baleBotAad } = await import("../src/lib/bale-bot-crypto.ts");
  const flag = (k, v) => v == null ? execute("DELETE FROM call_queue_settings WHERE key=?", [k]) : execute("INSERT INTO call_queue_settings(key,value,updated_at) VALUES(?,?,'2026-12-17T00:00:00Z') ON CONFLICT(key) DO UPDATE SET value=excluded.value", [k, v]);
  BB._resetSchemaFlagForTests(); BB.ensureBaleBotSchema(); BC.ensureBaleContactSchema(); CB.ensureCustomerBaleSchema(); S.ensureSbSchema();
  for (const k of ["flag.bale_bot", "flag.bale_bot.user.2", BC.BC_FLAG, "flag.customer_bale_tracking", "flag.customer_bale_filing", "flag.customer_bale_admin", "flag.customer_bale_identity_steps_v1", "flag.social_bots_v1"]) flag(k, "1");
  for (const k of ["flag.customer_bale_ai", "flag.bale_contact_sync_v1", "flag.bale_send_via_shared_v1", "flag.bale_business_paid_send_v1", "flag.telegram_bot_flow_v1"]) flag(k, null);
  const env = { BALE_BOT_KEY_FILE: keyFile }; const TOK = "123456:" + "R".repeat(30);
  for (const uid of [0, 2]) { const b = queryRow("SELECT * FROM bale_bots WHERE user_id=?", [uid]); assert.ok(b, "bot " + uid); const s = sealBotToken(env, TOK, baleBotAad(b.id, uid)); executeChanges("UPDATE bale_bots SET status='on', token_ct=?, token_key_id=?, bot_username=? WHERE id=?", [s.value, s.keyId, uid ? "expert_bot" : "nafis_vam_bot", b.id]); }
  const sent = []; let mid = 1;
  BB.setBaleBotFetch(async (url, init) => { const u = new URL(String(url)); const method = u.pathname.split("/").pop(); const body = init?.body && typeof init.body === "string" ? JSON.parse(init.body) : {};
    if (method === "sendMessage") sent.push({ chat: body.chat_id, text: body.text, reply_markup: body.reply_markup ?? null });
    return { ok: true, status: 200, json: async () => ({ ok: true, result: method === "getFile" ? { file_path: "a.jpg", file_size: 3 } : { message_id: ++mid } }), headers: new Headers(), body: null }; });
  const W = new BB.BaleBotWorker();
  const settle = async () => { const snap = () => JSON.stringify(queryRow("SELECT COUNT(*) n, SUM(status='sending') s FROM bale_bot_messages WHERE dir='out'")); let last = null, st = 0;
    for (let i = 0; i < 200 && st < 3; i++) { await W.flushOutbox(); await new Promise((r) => setTimeout(r, 10)); const n = snap(); st = n === last && !JSON.parse(n).s ? st + 1 : 0; last = n; } };
  let upd = 8_000_000;
  const say = async (uid, from, step) => { const b = queryRow("SELECT * FROM bale_bots WHERE user_id=?", [uid]);
    const m = step.contact ? { contact: { phone_number: step.contact, user_id: step.other ? from + 1 : from, first_name: "آ" } } : step.photo ? { photo: [{ file_id: "p", file_size: 3, width: 1, height: 1 }] } : { text: step.text };
    BB.storeUpdate(b, { update_id: ++upd, message: { message_id: upd, chat: { id: from, type: "private" }, from: { id: from, is_bot: false, first_name: "آزمایش" }, ...m } }); await settle(); };
  const ins = (phone, nid) => execute("INSERT INTO customers(name,first_name,phone,national_code,created_at,salesperson_id,status,verification_status,credit_rank) VALUES('آزمایش رگرسیون','آزمایش',?,?,'2026-12-17T00:00:00Z',3,'in_progress','verified','A1')", [phone, nid]);
  ins("09129990101", "0774123910"); ins("09129990102", null);
  const conv = [
    [0, 71000001, [{ text: "/start" }, { text: "سلام" }, { contact: "09129990999", other: true }, { text: "0912 999 01" }, { text: "اشتراک شماره" }, { text: "09129990101" }]],
    [0, 71000002, [{ text: "/start" }, { contact: "09129990101" }, { text: "/start" }, { text: CB.CB_TEXTS.menuTrack }, { text: CB.CB_TEXTS.backMenu }, { text: CB.CB_TEXTS.menuApply },
      { text: "0774123910" }, { text: "1370/01/01" }, { text: CB_IDENTITY_STEPS_TEXTS.yes }, { text: CB.CB_BTNS.sendCode }, { text: "123456" }, { text: CB.CB_TEXTS.backMenu }, { text: CB.CB_TEXTS.menuExpert }, { photo: true }, { text: "/stop" }]],
    [0, 71000003, [{ text: "/start" }, { contact: "09129990177" }, { text: CB.CB_TEXTS.menuApply }]],
    [2, 72000001, [{ text: "/start" }, { contact: "09129990102" }, { text: "/start" }, { text: CB.CB_TEXTS.menuApply }, { text: "سلام" }]],
    [2, 72000002, [{ text: "/start" }, { contact: "09129990188" }]],
  ];
  for (const [uid, from, steps] of conv) for (const st of steps) { const b = sent.length; await say(uid, from, st); out.steps.push({ bot: uid, from, in: st.contact ? "contact:" + st.contact : st.photo ? "photo" : st.text, out: sent.slice(b).map((x) => ({ text: x.text, reply_markup: x.reply_markup })) }); }
  const strip = (r) => { const o = { ...r }; for (const k of Object.keys(o)) if (/(_at|^at|created|updated|^id$|_id$|^token|key_id)/.test(k) && !/customer_id|salesperson_id|registered_by/.test(k)) delete o[k]; return o; };
  out.rows.chats = queryRows("SELECT * FROM bale_bot_chats WHERE chat_id IN ('71000001','71000002','71000003','72000001','72000002') ORDER BY chat_id").map(strip);
  out.rows.leads = queryRows("SELECT name, phone, description, salesperson_id, status FROM customers WHERE phone IN ('09129990177','09129990188','09129990101','09129990102','09129990999') ORDER BY phone");
  out.rows.msgs = queryRows("SELECT m.dir, m.kind, m.text, m.keyboard, m.status, m.error_code, m.file_state FROM bale_bot_messages m JOIN bale_bot_chats c ON c.id=m.chat_row WHERE c.chat_id LIKE '7%' AND length(c.chat_id)=8 ORDER BY m.id");
  out.rows.tasks = queryRows("SELECT kind, owner_id, status, detail FROM customer_bale_tasks t JOIN bale_bot_chats c ON c.id=t.chat_row WHERE c.chat_id LIKE '7%' AND length(c.chat_id)=8 ORDER BY t.id");
  out.rows.filings = queryRows("SELECT step, wait_kind, identity_status, credit_status, salesperson_id FROM customer_bale_filings f JOIN bale_bot_chats c ON c.id=f.chat_row WHERE c.chat_id LIKE '7%' AND length(c.chat_id)=8 ORDER BY f.id");
  out.rows.audit = queryRows("SELECT source, outcome FROM bale_contact_audit a JOIN bale_bot_chats c ON c.id=a.chat_row WHERE c.chat_id LIKE '7%' AND length(c.chat_id)=8 ORDER BY a.id");
  out.rows.log = queryRows("SELECT action, outcome FROM bale_bot_log l JOIN bale_bot_chats c ON c.id=l.chat_row WHERE c.chat_id LIKE '7%' AND length(c.chat_id)=8 ORDER BY l.id");
} catch (e) { out.crash = String(e?.stack || e); }
finally { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} }
process.stdout.write(JSON.stringify(out, null, 1) + "\n");
process.exit(0);
