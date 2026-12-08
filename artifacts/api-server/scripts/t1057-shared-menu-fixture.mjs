// t1057: the shared «نفیس وام» bot must always show «اشتراک شماره» (unlinked) / «پیگیری پرونده‌ی تسهیلات» + «ثبت درخواست» (linked).
// Real modules on a scratch copy of the masked DB (never the live DB); no network, no Bale call, no SMS.
// usage: cp /workspace/social-hub-send/run/sh.db /tmp/t1057.db && CRM_DATABASE_PATH=/tmp/t1057.db pnpm run test:t1057-shared-menu
//        T1057_RENDER=1 prints the text rendering of the bot chat (used for before/after).
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { queryRow, queryRows, execute, executeChanges } from "../src/lib/crm-db.ts";
import { storeUpdate, ensureBaleBotSchema, _resetSchemaFlagForTests, setBaleBotFetch, ASK_CONTACT_BUTTON } from "../src/lib/bale-bot.ts";
import { BC_FLAG, ensureBaleContactSchema, _resetBcSchemaFlagForTests } from "../src/lib/bale-contact.ts";
import { cbDrainInbound, cbReplyMarkup, ensureCustomerBaleSchema } from "../src/lib/customer-bale.ts";
import { ensureSocialHubSchema } from "../src/lib/social-hub.ts";
import "../src/lib/social-hub-send.ts"; // registers the start-param hook

if (!process.env.CRM_DATABASE_PATH) throw new Error("CRM_DATABASE_PATH required (scratch copy only)");
if (path.resolve(process.env.CRM_DATABASE_PATH) === "/var/lib/nafisvam/customers.db") throw new Error("refusing live DB");
process.env.BALE_BOT_WORKER = "0"; process.env.NODE_ENV = "test";

let baleHttp = 0;
setBaleBotFetch(async () => { baleHttp++; return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { headers: { "content-type": "application/json" } }); });
const failures = [];
const check = async (name, fn) => { try { await fn(); console.log("  ok ", name); } catch (e) { failures.push(name); console.error("  FAIL", name, e?.message ?? e); } };
const setFlag = (k, v) => execute("INSERT INTO call_queue_settings(key,value,updated_by,updated_at) VALUES(?,?,NULL,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [k, v, "2026-12-08T00:00:00Z"]);

_resetSchemaFlagForTests(); _resetBcSchemaFlagForTests(); ensureBaleBotSchema(); ensureBaleContactSchema(); ensureCustomerBaleSchema(); ensureSocialHubSchema();
for (const k of ["flag.bale_bot", BC_FLAG, "flag.customer_bale_tracking", "flag.customer_bale_filing", "flag.customer_bale_admin"]) setFlag(k, "1");
// shared bot + one expert bot as «connected» in the scratch copy only (dummy ciphertext, never decrypted: no network)
executeChanges("UPDATE bale_bots SET status='on', token_ct='fixture-not-a-token', bot_username='nafis_vam_bot' WHERE user_id=0");
executeChanges("UPDATE bale_bots SET status='on', token_ct='fixture-not-a-token' WHERE user_id=2");
const shared = queryRow("SELECT * FROM bale_bots WHERE user_id=0"), hasani = queryRow("SELECT * FROM bale_bots WHERE user_id=2");
assert.ok(shared && hasani);

let upd = 9_500_000;
const msg = (b, fromId, text) => storeUpdate(b, { update_id: ++upd, message: { message_id: upd, chat: { id: fromId, type: "private" }, from: { id: fromId, is_bot: false, first_name: "آزمایش", username: null }, text } });
const chatOf = (b, id) => queryRow("SELECT * FROM bale_bot_chats WHERE bot_id=? AND chat_id=?", [b.id, String(id)]);
const outs = (row) => queryRows("SELECT * FROM bale_bot_messages WHERE chat_row=? AND dir='out' ORDER BY id", [row]);
const buttonsOf = (m) => {
  if (m.keyboard === "contact") return [[`${ASK_CONTACT_BUTTON} (request_contact)`]];
  const mk = cbReplyMarkup(m.keyboard); return mk?.keyboard ? mk.keyboard.map(r => r.map(b => b.text)) : null;
};
const render = (title, row) => {
  if (!process.env.T1057_RENDER) return;
  console.log(`\n┌── ${title}`);
  for (const m of queryRows("SELECT * FROM bale_bot_messages WHERE chat_row=? ORDER BY id", [row])) {
    if (m.dir === "in") console.log(`│ مشتری  ▸ ${m.text}`);
    else if (m.dir === "out") { const b = buttonsOf(m); console.log(`│ ربات   ◂ ${String(m.text).replace(/\n/g, " ⏎ ").slice(0, 90)}`); if (b) for (const r of b) console.log(`│          [ ${r.join(" ] [ ")} ]`); }
  }
  console.log("│ (پایان)\n└──");
};

const insCust = (name, phone, sp) => execute("INSERT INTO customers(name,phone,description,created_at,salesperson_id,status,verification_status) VALUES(?,?,NULL,?,?,'in_progress','unverified')", [name, phone, "2026-12-08T00:00:00Z", sp]);
const cust = insCust("مشتری آزمایشی", "09120005701", 3);
const hasaniChatRow = execute("INSERT INTO bale_bot_chats(bot_id,chat_id,bale_user_id,first_name,customer_id,created_at) VALUES(?,?,?,?,?,?)", [hasani.id, "880001", "880001", "x", cust, "2026-12-08T00:00:00Z"]);
const insToken = (tok) => execute("INSERT INTO sh_redirect_items(campaign_id,customer_id,from_chat_row,from_bot_id,expert_user_id,token,status,created_at) VALUES(1,?,?,?,2,?,'sent','2026-12-08T00:00:00Z')", [cust, hasaniChatRow, hasani.id, tok]);
const TOKEN = "T1057fixtureTokenAAAAAAAAAAAAAAAA";
execute("INSERT OR IGNORE INTO sh_redirect_campaigns(id,started_by,started_at,status,recipient_count,snapshot) VALUES(1,NULL,'2026-12-08T00:00:00Z','done',1,'{}')");
insToken(TOKEN);

console.log("== A. redirect start link on the shared bot ==");
await check("first tap of the link: chat linked AND welcome + menu are queued", async () => {
  msg(shared, 770100, `/start ${TOKEN}`); await cbDrainInbound();
  const c = chatOf(shared, 770100); assert.equal(c.customer_id, cust); assert.equal(c.link_method, "sh_start");
  const o = outs(c.id); assert.ok(o.length >= 1, "no outbound at all (silent bot)");
  const menu = o.find(m => m.keyboard === "cb_menu"); assert.ok(menu, "no menu keyboard");
  const labels = buttonsOf(menu).flat(); assert.ok(labels.includes("پیگیری پرونده‌ی تسهیلات") && labels.includes("ثبت درخواست"), labels.join());
  assert.equal(o.filter(m => m.keyboard === "cb_menu").length, 1, "exactly one menu, no duplicates");
  render("A1 — مشتری روی لینک ریدایرکت زد (ربات نفیس وام)", c.id);
});
await check("tapping the same link again: menu again (no silence)", async () => {
  const c = chatOf(shared, 770100); const before = outs(c.id).length;
  msg(shared, 770100, `/start ${TOKEN}`); await cbDrainInbound();
  const o = outs(c.id); assert.equal(o.length, before + 1); assert.equal(o.at(-1).keyboard, "cb_menu");
});
await check("linked customer sends plain «/start»: menu", async () => {
  const c = chatOf(shared, 770100); const before = outs(c.id).length;
  msg(shared, 770100, "/start"); await cbDrainInbound();
  const o = outs(c.id); assert.equal(o.length, before + 1); assert.equal(o.at(-1).keyboard, "cb_menu");
});
await check("linked customer's free text («سلام») is still left to the expert (no auto reply)", async () => {
  const c = chatOf(shared, 770100); const before = outs(c.id).length;
  msg(shared, 770100, "سلام"); await cbDrainInbound();
  assert.equal(outs(c.id).length, before);
});

console.log("== B. unlinked chat: «اشتراک شماره» comes back on a repeated /start ==");
await check("first /start asks for the number; an immediate second /start does not duplicate", async () => {
  msg(shared, 770200, "/start"); await cbDrainInbound();
  const c = chatOf(shared, 770200); assert.equal(outs(c.id).length, 1); assert.equal(outs(c.id)[0].keyboard, "contact");
  msg(shared, 770200, "/start"); await cbDrainInbound();
  assert.equal(outs(c.id).length, 1, "double /start inside 20 s must not duplicate");
});
await check("a /start after the keyboard was dismissed (≥20 s later) asks again with the button", async () => {
  const c = chatOf(shared, 770200);
  executeChanges("UPDATE bale_bot_chats SET contact_asked_at=? WHERE id=?", [new Date(Date.now() - 60_000).toISOString(), c.id]);
  msg(shared, 770200, "/start"); await cbDrainInbound();
  const o = outs(c.id); assert.equal(o.length, 2); assert.equal(o.at(-1).keyboard, "contact");
  render("B — مشتری بی‌شماره، دوباره /start زد", c.id);
});
await check("typed-number pending chat is not re-asked by /start", async () => {
  msg(shared, 770300, "/start"); await cbDrainInbound();
  const c = chatOf(shared, 770300);
  executeChanges("UPDATE bale_bot_chats SET pending_typed_phone='09120005799', contact_asked_at=? WHERE id=?", [new Date(Date.now() - 60_000).toISOString(), c.id]);
  const before = outs(c.id).length; msg(shared, 770300, "/start"); await cbDrainInbound();
  assert.equal(outs(c.id).length, before);
});

console.log("== C. expert bot (hasani) unaffected except /start now shows the menu for a linked chat ==");
await check("expert-bot linked chat /start → menu; unlinked normal text → unchanged", async () => {
  msg(hasani, 880001, "/start"); await cbDrainInbound();
  assert.equal(outs(hasaniChatRow).at(-1)?.keyboard, "cb_menu");
});
await check("no Bale HTTP at all", () => assert.equal(baleHttp, 0));
if (failures.length) { console.error("\nFAILED:", failures.length, failures.join(" | ")); process.exit(1); }
console.log("\nALL OK");
