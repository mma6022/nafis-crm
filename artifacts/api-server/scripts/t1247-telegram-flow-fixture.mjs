// t1247 / t1248u — ONE customer-bot flow on every messenger: Bale and Telegram adapters of the shared pipeline.
// Synthetic data on a temp copy of the masked DB (never the live DB). Every messenger call goes to an in-process fake
// (setBaleBotFetch / setSbFetch); identity, Shahkar, credit (OTP/SMS) go to fakes (setCustomerFlowDepsForTests); global fetch throws.
// Usage: NODE_ENV=production node scripts/run-bundled-fixture.mjs scripts/t1247-telegram-flow-fixture.mjs   (T1247_RENDER=1 prints both chats)
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

globalThis.__DatabaseSync = DatabaseSync;
let realNet = 0;
globalThis.fetch = async () => { realNet++; throw new Error("no network in fixture"); };
const src = process.env.T1247_FIXTURE_DB || process.env.MASKED_DB || "/workspace/t861/masked.db";
if (!fs.existsSync(src)) { console.log("SKIP (missing T1247_FIXTURE_DB)"); process.exit(0); }
assert.notEqual(fs.realpathSync(src), "/var/lib/nafisvam/customers.db", "refusing live DB");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t1247-fx-"));
const dbPath = path.join(dir, "crm.db"); fs.copyFileSync(src, dbPath); fs.chmodSync(dbPath, 0o600);
const keyFile = path.join(dir, "bot.key"); fs.writeFileSync(keyFile, crypto.randomBytes(32).toString("hex"), { mode: 0o600 });
for (const k of Object.keys(process.env)) if (/IPPANEL|TELEGRAM|SMS|RELAY|BALE|OPENAI|DEEPSEEK|KAVENEGAR|VOIP|ISSABEL|SAPI|ICS24|SHAHKAR/i.test(k)) delete process.env[k];
Object.assign(process.env, { CRM_DATABASE_PATH: dbPath, NODE_ENV: "production", LOG_LEVEL: "warn", SESSION_SECRET: "fixture-only-not-a-secret", SMS_DISABLED: "1", BALE_BOT_KEY_FILE: keyFile,
  BALE_BOT_FILES_DIR: path.join(dir, "files"), BALE_BOT_WORKER: "0", BALE_WORKER: "0", SOCIAL_BOTS_WORKER: "0", AI_INTEGRATIONS_OPENAI_BASE_URL: "http://127.0.0.1:9", AI_INTEGRATIONS_OPENAI_API_KEY: "fixture-placeholder" });

let passed = 0, failed = 0;
const ok = async (name, fn) => { try { await fn(); passed++; console.log("ok -", name); } catch (e) { failed++; console.log("not ok -", name, "::", String(e?.message || e), "\n   ", String(e?.stack || "").split("\n").slice(1, 4).join(" | ")); } };
try {
  const { execute, executeChanges, queryRow, queryRows } = await import("../src/lib/crm-db.ts");
  const BB = await import("../src/lib/bale-bot.ts");
  const S = await import("../src/lib/social-bots.ts");
  const BC = await import("../src/lib/bale-contact.ts");
  const CB = await import("../src/lib/customer-bale.ts");
  const { CB_IDENTITY_STEPS_TEXTS } = await import("../src/lib/bale-identity-parse.ts");
  const P = await import("../src/lib/customer-bot-platform.ts");
  await import("../src/lib/social-hub-send.ts"); // registers the social-hub send hooks exactly like production
  const { sealBotToken, baleBotAad } = await import("../src/lib/bale-bot-crypto.ts");
  const flag = (k, v) => v == null ? execute("DELETE FROM call_queue_settings WHERE key=?", [k]) : execute("INSERT INTO call_queue_settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [k, v]);
  BB._resetSchemaFlagForTests(); BB.ensureBaleBotSchema(); BC.ensureBaleContactSchema(); CB.ensureCustomerBaleSchema(); S.ensureSbSchema();
  for (const k of ["flag.bale_bot", BC.BC_FLAG, "flag.customer_bale_tracking", "flag.customer_bale_filing", "flag.customer_bale_admin", "flag.customer_bale_identity_steps_v1", "flag.social_bots_v1"]) flag(k, "1");
  for (const k of ["flag.customer_bale_ai", "flag.bale_contact_sync_v1", "flag.bale_send_via_shared_v1", "flag.bale_business_paid_send_v1", P.TG_FLOW_FLAG]) flag(k, null);
  const env = { BALE_BOT_KEY_FILE: keyFile };
  const BALE_TOKEN = "123456:" + "B".repeat(20) + crypto.randomBytes(8).toString("hex");
  const TG_TOKEN = "987654321:" + "T".repeat(12) + crypto.randomBytes(12).toString("hex");
  const shared = queryRow("SELECT * FROM bale_bots WHERE user_id=0");
  assert.ok(shared, "shared bot row");
  { const s = sealBotToken(env, BALE_TOKEN, baleBotAad(shared.id, 0)); executeChanges("UPDATE bale_bots SET status='on', token_ct=?, token_key_id=?, bot_username='nafis_vam_bot' WHERE id=?", [s.value, s.keyId, shared.id]); }
  executeChanges("DELETE FROM bale_bots WHERE user_id=-1");
  const tgId = execute("INSERT INTO bale_bots(user_id,status,bot_username,bot_name,created_at,updated_at) VALUES(-1,'platform_on','nafisvambot','ربات تلگرام',datetime('now'),datetime('now'))");
  { const s = sealBotToken(env, TG_TOKEN, baleBotAad(tgId, -1)); executeChanges("UPDATE bale_bots SET token_ct=?, token_key_id=? WHERE id=?", [s.value, s.keyId, tgId]); }
  const baleBot = () => queryRow("SELECT * FROM bale_bots WHERE id=?", [shared.id]);
  const tgBot = () => queryRow("SELECT * FROM bale_bots WHERE id=?", [tgId]);

  // ---- fake messengers (record every call; the URL keeps the token in-process only, never printed) ----
  const sent = { bale: [], telegram: [] }; const other = []; let tgUpdates = []; let tgGetUpdates = [];
  const j = (x, status = 200) => ({ ok: status < 400, status, json: async () => x, headers: new Headers() });
  let mid = 50_000;
  BB.setBaleBotFetch(async (url, init) => {
    const u = new URL(String(url)); const method = u.pathname.split("/").pop();
    const isTg = u.host === "api.telegram.org";
    if (u.host !== "tapi.bale.ai" && !isTg) { other.push(u.host); return j({ ok: false }, 404); }
    if (!u.pathname.includes(isTg ? TG_TOKEN : BALE_TOKEN)) return j({ ok: false, error_code: 401 }, 401);
    const body = init?.body && typeof init.body === "string" ? JSON.parse(init.body) : {};
    if (method === "sendMessage") { sent[isTg ? "telegram" : "bale"].push({ text: body.text, reply_markup: body.reply_markup ?? null }); return j({ ok: true, result: { message_id: ++mid } }); }
    if (method === "getFile") return j({ ok: true, result: { file_path: "photos/f1.jpg", file_size: 5 } });
    if (u.pathname.includes("/file/bot")) return new Response(new Uint8Array([1, 2, 3, 4, 5]), { status: 200 });
    if (method === "getChat") return j({ ok: true, result: { bio: null } });
    other.push(u.host + ":" + method); return j({ ok: false }, 404);
  });
  S.setSbFetch(async (url, init) => {
    const u = new URL(String(url)); const method = u.pathname.split("/").pop();
    if (u.host !== "api.telegram.org") { other.push(u.host); return j({ ok: false }, 404); }
    if (!u.pathname.includes(TG_TOKEN)) return j({ ok: false, error_code: 401 }, 401);
    const body = init?.body ? JSON.parse(init.body) : {};
    if (method === "getUpdates") { tgGetUpdates.push(body); const r = tgUpdates; tgUpdates = []; return j({ ok: true, result: r }); }
    if (method === "sendMessage") { sent.telegram.push({ text: body.text, reply_markup: body.reply_markup ?? null }); return j({ ok: true, result: { message_id: ++mid } }); }
    other.push("tg:" + method); return j({ ok: false }, 404);
  });
  BB.setPlatformSendHook(S.sbAttemptPlatformSend); // production: routes/bale-bot.ts
  // ---- fake identity / Shahkar / credit (OTP SMS is the provider's; never reached) ----
  const fakeCalls = [];
  BB.setCustomerFlowDepsForTests({
    identityFn: (cid) => async (nid, birth) => { fakeCalls.push(["identity", cid]); return "ok"; },
    creditFns: (cid) => ({
      shahkarFn: async () => { fakeCalls.push(["shahkar", cid]); return "match"; },
      creditStartFn: async () => { fakeCalls.push(["credit_start", cid]); return "otp"; },
      creditValidateFn: async (code) => { fakeCalls.push(["credit_validate", cid]); return code === "11111" ? "wrong" : "ok"; },
      creditResendFn: async () => { fakeCalls.push(["credit_resend", cid]); return "sent"; },
    }),
  });
  const W = new BB.BaleBotWorker();

  // ---- one scripted conversation, two adapters ----
  let upd = 7_000_000;
  const update = (fromId, m) => ({ update_id: ++upd, message: { message_id: upd, date: 1, chat: { id: fromId, type: "private" }, from: { id: fromId, is_bot: false, first_name: "آزمایش", last_name: "فلو" }, ...m } });
  // flush until the customer-flow queue and the outbox are quiet (delivery timing must not split one step's replies)
  const settle = async () => {
    const snap = () => JSON.stringify(queryRow("SELECT COUNT(*) n, SUM(status='sending') s FROM bale_bot_messages WHERE dir='out'"));
    let last = null, stable = 0;
    for (let i = 0; i < 200 && stable < 3; i++) { await W.flushOutbox(); await new Promise((r) => setTimeout(r, 10)); const now = snap(); stable = now === last && !JSON.parse(now).s ? stable + 1 : 0; last = now; }
  };
  const deliver = async (platform, u) => {
    if (platform === "bale") BB.storeUpdate(baleBot(), u);
    else { tgUpdates.push(u); await S.sbPollOnce("telegram"); }
    await settle();
  };
  const say = (platform, fromId, step) => step.contact
    ? deliver(platform, update(fromId, { contact: { phone_number: step.contact, user_id: fromId, first_name: "آزمایش" } }))
    : deliver(platform, update(fromId, { text: step.text }));
  const nidFor = (base) => { for (let c = 0; c < 10; c++) { const n = base + c; const s = n.slice(0, 9).split("").reduce((a, d, i) => a + Number(d) * (10 - i), 0) % 11; if ((s < 2 ? s : 11 - s) === c) return n; } };
  const insCust = (phone, nid) => execute("INSERT INTO customers(name,first_name,phone,national_code,description,created_at,salesperson_id,status,verification_status,credit_rank) VALUES(?,?,?,?,NULL,datetime('now'),3,'in_progress','verified','A1')", ["آزمایش فلو", "آزمایش", phone, nid]);
  const people = {
    bale: { from: 61_000_001, phone: "09129990001", nid: nidFor("077412391"), leadFrom: 61_000_101, leadPhone: "09129990011" },
    telegram: { from: 62_000_001, phone: "09129990002", nid: nidFor("077412392"), leadFrom: 62_000_101, leadPhone: "09129990012" },
  };
  for (const p of Object.values(people)) { assert.ok(!queryRow("SELECT 1 FROM customers WHERE phone IN (?,?)", [p.phone, p.leadPhone]), "phones free in masked DB"); p.customerId = insCust(p.phone, p.nid); }
  const script = (p) => [
    { text: "/start" }, { text: "/start" }, { contact: p.phone }, { text: "/start" },
    { text: CB.CB_TEXTS.menuTrack }, { text: CB.CB_TEXTS.backMenu }, { text: CB.CB_TEXTS.menuApply },
    { text: p.nid }, { text: "1370/01/01" }, { text: CB_IDENTITY_STEPS_TEXTS.yes }, { text: CB.CB_BTNS.continue },
    { text: CB.CB_BTNS.sendCode }, { text: "11111" }, { text: "123456" },
    { text: CB.CB_TEXTS.backMenu }, { text: CB.CB_TEXTS.menuExpert },
  ];
  const norm = (platform, xs) => { const p = people[platform]; const fa = (s) => String(s ?? "").replace(/[۰-۹]/g, (d) => "۰۱۲۳۴۵۶۷۸۹".indexOf(d)).replace(/[\u200e\u200f\u2066-\u2069]/g, "");
    const sub = (s) => fa(s).split(p.phone).join("<PHONE>").split(p.phone.slice(0, 4) + "***" + p.phone.slice(-3)).join("<PHONE_MASKED>").split(p.phone.slice(1)).join("<PHONE>").split(p.nid).join("<NID>").split(p.leadPhone).join("<LEADPHONE>");
    return xs.map((x) => ({ text: sub(x.text), reply_markup: x.reply_markup ? JSON.parse(sub(JSON.stringify(x.reply_markup))) : null })); };
  const run = async (platform) => {
    const p = people[platform]; const steps = [];
    for (const st of script(p)) { const before = sent[platform].length; await say(platform, p.from, st); steps.push({ in: st.contact ? "<contact>" : st.text, out: sent[platform].slice(before) }); }
    const leadSteps = [];
    for (const st of [{ text: "/start" }, { contact: p.leadPhone }]) { const before = sent[platform].length; await say(platform, p.leadFrom, st); leadSteps.push({ in: st.contact ? "<contact>" : st.text, out: sent[platform].slice(before) }); }
    return { steps, leadSteps };
  };
  const render = (title, r) => { if (!process.env.T1247_RENDER) return; console.log("\n┌── " + title); for (const s of [...r.steps, ...r.leadSteps]) { console.log("│ مشتری ▸ " + s.in); for (const o of s.out) { console.log("│ ربات  ◂ " + String(o.text).replace(/\n/g, " ⏎ ").slice(0, 110)); const kb = o.reply_markup?.keyboard ?? o.reply_markup?.inline_keyboard; if (kb) for (const row of kb) console.log("│          [ " + row.map((b) => b.text + (b.request_contact ? " (request_contact)" : "")).join(" ] [ ") + " ]"); } } console.log("└──"); };

  // ================= flag OFF =================
  await ok("flag.telegram_bot_flow_v1 is absent by default → OFF; Bale is unaffected by it", async () => {
    assert.equal(queryRow("SELECT value FROM call_queue_settings WHERE key=?", [P.TG_FLOW_FLAG]), undefined);
    assert.equal(P.flowFlagOn("telegram"), false); assert.equal(P.flowFlagOn("bale"), true);
    assert.equal(P.isCompanyCustomerBot(baleBot()), true); assert.equal(P.isCompanyCustomerBot(tgBot()), false);
    assert.equal(BC.bcMaySendFromBot(tgBot()), false, "Telegram bot may not auto-send while OFF");
  });
  let offChat;
  await ok("flag OFF: Telegram /start is stored exactly as today (t1154 inbox path), nothing is sent, getUpdates asks only for message", async () => {
    const n0 = sent.telegram.length;
    tgUpdates.push(update(63_000_001, { text: "/start" })); await S.sbPollOnce("telegram"); await W.flushOutbox();
    assert.deepEqual(tgGetUpdates.at(-1).allowed_updates, ["message"]);
    offChat = queryRow("SELECT * FROM bale_bot_chats WHERE bot_id=? AND chat_id='63000001'", [tgId]);
    assert.ok(offChat); assert.equal(offChat.unread, 1); assert.equal(offChat.last_preview, "/start"); assert.equal(offChat.contact_asked_at, null);
    const msgs = queryRows("SELECT dir,kind,text FROM bale_bot_messages WHERE chat_row=?", [offChat.id]);
    assert.deepEqual(msgs.map((m) => [m.dir, m.kind, m.text]), [["in", "text", "/start"]]);
    assert.ok(queryRow("SELECT 1 FROM bale_bot_log WHERE chat_row=? AND action='sb.inbound'", [offChat.id]), "t1154 sb.inbound path");
    assert.equal(sent.telegram.length, n0, "no Telegram send");
    assert.equal(queryRow("SELECT COUNT(*) n FROM bale_bot_messages WHERE chat_row=? AND dir<>'in'", [offChat.id]).n, 0);
  });
  await ok("flag OFF: an expert reply to a Telegram chat stays text-only (no keyboard), as today", async () => {
    const n0 = sent.telegram.length;
    execute("INSERT INTO bale_bot_messages(chat_row,dir,kind,text,keyboard,status,author_user_id,created_at) VALUES(?,'out','text','سلام از کارشناس','cb_menu','sending',1,datetime('now'))", [offChat.id]);
    await W.flushOutbox();
    assert.equal(sent.telegram.length, n0 + 1); assert.equal(sent.telegram.at(-1).reply_markup, null);
  });

  // ================= flag ON =================
  flag(P.TG_FLOW_FLAG, "1");
  await ok("flag ON: the /start stored while OFF is NOT replayed (no catch-up send)", async () => {
    const n0 = sent.telegram.length; await S.sbPollOnce("telegram"); await W.flushOutbox();
    assert.equal(sent.telegram.length, n0);
    assert.equal(queryRow("SELECT COUNT(*) n FROM bale_bot_messages WHERE chat_row=? AND dir='out' AND author_user_id IS NULL", [offChat.id]).n, 0);
  });
  await ok("flag ON but Telegram disconnected (status off) → no auto send, platform bot not a flow bot", async () => {
    executeChanges("UPDATE bale_bots SET status='off' WHERE id=?", [tgId]);
    assert.equal(P.isFlowPlatformBot(tgBot()), false); assert.equal(BC.bcMaySendFromBot({ user_id: -1 }), false);
    executeChanges("UPDATE bale_bots SET status='platform_on' WHERE id=?", [tgId]);
    assert.equal(P.isFlowPlatformBot(tgBot()), true);
  });

  const R = {};
  await ok("the same scripted conversation runs on the Bale adapter", async () => { R.bale = await run("bale"); render("بله (ربات نفیس وام)", R.bale); });
  await ok("the same scripted conversation runs on the Telegram adapter (getUpdates now also asks for edited_message)", async () => {
    R.telegram = await run("telegram"); render("تلگرام", R.telegram);
    assert.deepEqual(tgGetUpdates.at(-1).allowed_updates, ["message", "edited_message"]);
  });
  await ok("Bale and Telegram customers get IDENTICAL texts and keyboards, step by step (customer's own phone / national id masked)", async () => {
    const a = R.bale, b = R.telegram;
    assert.equal(a.steps.length, b.steps.length);
    for (let i = 0; i < a.steps.length; i++) assert.deepEqual(norm("telegram", b.steps[i].out), norm("bale", a.steps[i].out), "step " + (i + 1) + " «" + a.steps[i].in + "»");
    for (let i = 0; i < a.leadSteps.length; i++) assert.deepEqual(norm("telegram", b.leadSteps[i].out), norm("bale", a.leadSteps[i].out), "lead step " + (i + 1));
    const total = a.steps.reduce((n, s) => n + s.out.length, 0); assert.ok(total >= 8, "conversation produced " + total + " bot messages");
  });
  await ok("flag ON: Telegram /start gets the welcome + «اشتراک شماره» request_contact button", async () => {
    const first = R.telegram.steps[0].out; assert.equal(first.length, 1);
    assert.equal(first[0].text, BC.BC_ASK_FIRST_SHARED);
    assert.deepEqual(first[0].reply_markup, { keyboard: [[{ text: BB.ASK_CONTACT_BUTTON, request_contact: true }]], resize_keyboard: true, one_time_keyboard: true });
    assert.equal(R.telegram.steps[1].out.length, 0, "a second /start inside 20 s does not duplicate (same as Bale)");
  });
  await ok("a shared contact links the Telegram chat to the existing customer and shows the menu", async () => {
    const c = queryRow("SELECT * FROM bale_bot_chats WHERE bot_id=? AND chat_id=?", [tgId, String(people.telegram.from)]);
    assert.equal(c.customer_id, people.telegram.customerId); assert.equal(c.verified_phone, people.telegram.phone);
    const kb = R.telegram.steps[2].out.concat(R.telegram.steps[3].out).map((o) => o.reply_markup).filter(Boolean);
    assert.ok(kb.some((k) => JSON.stringify(k) === JSON.stringify(CB.cbMenuKeyboard())), "menu keyboard sent");
  });
  await ok("menu buttons work on Telegram (tracking, back, apply → filing created, expert handoff task)", async () => {
    const tr = R.telegram.steps[4].out; assert.ok(tr.length >= 1, "tracking answered");
    const c = queryRow("SELECT * FROM bale_bot_chats WHERE bot_id=? AND chat_id=?", [tgId, String(people.telegram.from)]);
    assert.ok(queryRow("SELECT id FROM customer_bale_filings WHERE chat_row=?", [c.id]), "filing started from «ثبت درخواست»");
    assert.ok(queryRow("SELECT id FROM customer_bale_tasks WHERE chat_row=? AND kind='talk_expert'", [c.id]), "talk_expert task opened");
    const t = queryRow("SELECT owner_id FROM customer_bale_tasks WHERE chat_row=? AND kind='talk_expert'", [c.id]); assert.ok(t.owner_id == null || t.owner_id > 0, "owner never a platform sentinel");
  });
  await ok("identity → Shahkar → OTP (wrong, then right) ran through the fakes for both platforms, same order", async () => {
    const seq = (cid) => fakeCalls.filter((x) => x[1] === cid).map((x) => x[0]);
    const a = seq(people.bale.customerId), b = seq(people.telegram.customerId);
    assert.deepEqual(b, a); assert.ok(a.includes("identity") && a.includes("shahkar") && a.includes("credit_start") && a.includes("credit_validate"), a.join(","));
    const f = queryRow("SELECT f.* FROM customer_bale_filings f JOIN bale_bot_chats c ON c.id=f.chat_row WHERE c.bot_id=? AND c.chat_id=?", [tgId, String(people.telegram.from)]);
    assert.equal(f.identity_status, "ok"); assert.equal(f.credit_status, "ok");
    assert.ok(!JSON.stringify(f).includes("123456"), "OTP never stored");
  });
  await ok("a shared unknown number creates a lead whose source is «تلگرام» (Bale lead keeps «بله»)", async () => {
    const tl = queryRow("SELECT * FROM customers WHERE phone=?", [people.telegram.leadPhone]); const bl = queryRow("SELECT * FROM customers WHERE phone=?", [people.bale.leadPhone]);
    assert.ok(tl && bl, "both leads created");
    assert.ok(String(tl.description).startsWith("منبع: تلگرام (ربات @nafisvambot)"), tl.description);
    assert.ok(String(bl.description).startsWith("منبع: بله (ربات @nafis_vam_bot)"), bl.description);
    assert.ok(String(tl.description).includes("اتصال: اشتراک تلگرام")); assert.ok(String(bl.description).includes("اتصال: اشتراک بله"));
    const intake = (cid) => JSON.stringify(queryRows("SELECT * FROM customer_intake WHERE customer_id=?", [cid]).concat(queryRows("SELECT lead_source, lead_source_other FROM customers WHERE id=?", [cid])));
    try { assert.ok(intake(tl.id).includes("تلگرام")); assert.ok(!intake(tl.id).includes("بله")); } catch (e) { if (!/no such table/.test(String(e))) throw e; }
    const tc = queryRow("SELECT * FROM bale_bot_chats WHERE bot_id=? AND chat_id=?", [tgId, String(people.telegram.leadFrom)]);
    assert.equal(tc.customer_id, tl.id); assert.equal(tc.lead_from_bale, 1);
    assert.equal(tl.registered_by_user_id ?? null, null, "company bot: no fake registrar id (-1)");
  });
  await ok("Telegram chats live in the same inbox tables (customer linked, outbound rows settled 'sent')", async () => {
    const bad = queryRows("SELECT m.status, COUNT(*) n FROM bale_bot_messages m JOIN bale_bot_chats c ON c.id=m.chat_row WHERE c.bot_id=? AND m.dir='out' GROUP BY m.status", [tgId]);
    assert.deepEqual(bad.map((r) => r.status), ["sent"], JSON.stringify(bad));
  });
  await ok("an inbound Telegram photo is copied through the Telegram Bot API (getFile + /file/) into the shared files dir", async () => {
    tgUpdates.push(update(people.telegram.from, { photo: [{ file_id: "ph1", file_size: 5, width: 1, height: 1 }] })); await S.sbPollOnce("telegram");
    const m = queryRow("SELECT m.* FROM bale_bot_messages m JOIN bale_bot_chats c ON c.id=m.chat_row WHERE c.bot_id=? AND m.kind='photo' ORDER BY m.id DESC LIMIT 1", [tgId]);
    assert.equal(m.file_state, "stored"); assert.ok(fs.existsSync(path.join(process.env.BALE_BOT_FILES_DIR, m.file_path)));
  });
  await ok("flag back OFF: Telegram returns to inbox-only at once (no restart), nothing auto-sent", async () => {
    flag(P.TG_FLOW_FLAG, "0"); const n0 = sent.telegram.length;
    tgUpdates.push(update(64_000_001, { text: "/start" })); await S.sbPollOnce("telegram"); await W.flushOutbox();
    assert.equal(sent.telegram.length, n0); assert.deepEqual(tgGetUpdates.at(-1).allowed_updates, ["message"]);
  });
  await ok("no real network, no unknown host, no token in any stored row or log", async () => {
    assert.equal(realNet, 0, "global fetch was never used"); assert.deepEqual(other, []);
    const blob = JSON.stringify(queryRows("SELECT * FROM bale_bot_log")) + JSON.stringify(queryRows("SELECT * FROM bale_bot_messages WHERE id>0 ORDER BY id DESC LIMIT 400"));
    assert.ok(!blob.includes(TG_TOKEN) && !blob.includes(BALE_TOKEN));
  });
} catch (e) { failed++; console.log("not ok - fixture crashed ::", String(e?.stack || e)); }
finally { try { fs.rmSync(dir, { recursive: true, force: true }); } catch {} }
console.log("# passed " + passed + (failed ? " failed " + failed : ""));
process.exit(failed ? 1 : 0);
