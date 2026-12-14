// t1168 fixture: share-number / typed phone. Scratch copy of masked.db only; Bale HTTP mocked; nothing leaves the machine.
import assert from "node:assert/strict";
import { queryRow, queryRows, execute, executeChanges } from "../src/lib/crm-db.ts";
import { storeUpdate, setBaleBotFetch, ensureBaleBotSchema, _resetSchemaFlagForTests, bbUser, matchPhone } from "../src/lib/bale-bot.ts";
import {
  BC_FLAG, BC_TYPED_OK, BC_BUTTON_AS_TEXT, ensureBaleContactSchema, _resetBcSchemaFlagForTests,
  bcApproveTyped, bcResendAsk, bcTickReminders, bcCanActOnChat, bcExtractTypedPhone,
} from "../src/lib/bale-contact.ts";
import "../src/lib/sales-admin-bale.ts"; // installs the «مدیریت فروش» view hook, as the server does

if (!process.env.CRM_DATABASE_PATH) throw new Error("CRM_DATABASE_PATH required (scratch copy only)");
process.env.BALE_BOT_WORKER = "0";
const failures = [];
const check = (name, fn) => { try { fn(); console.log("  ok ", name); } catch (e) { failures.push(name); console.error("  FAIL", name, e?.message ?? e); } };
setBaleBotFetch(async (url) => { throw new Error("network disabled in fixture " + String(url).replace(/bot[^/]+/, "bot<redacted>")); });
_resetSchemaFlagForTests(); _resetBcSchemaFlagForTests(); ensureBaleBotSchema();
execute("INSERT INTO call_queue_settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [BC_FLAG, "1"]);
ensureBaleContactSchema();
// shared bot on in the copy (masked copy has it off); no token needed because nothing is sent.
executeChanges("UPDATE bale_bots SET status='on' WHERE user_id=0");
const shared = queryRow("SELECT * FROM bale_bots WHERE user_id=0");
const kazemi = queryRow("SELECT * FROM bale_bots WHERE user_id=8");
assert.ok(shared && kazemi);

let uid = 870000, up = 500000;
const nextId = () => ++uid;
function upd(o) {
  const fromId = o.fromId;
  const message = { message_id: ++up, chat: { id: fromId, type: "private" }, from: { id: fromId, is_bot: false, first_name: o.first ?? "Feri", last_name: "" } };
  if (o.contact) message.contact = o.contact; else message.text = o.text ?? "سلام";
  return { update_id: ++up, message };
}
const chatOf = (botId, chatId) => queryRow("SELECT c.*, b.user_id owner_id FROM bale_bot_chats c JOIN bale_bots b ON b.id=c.bot_id WHERE c.bot_id=? AND c.chat_id=?", [botId, String(chatId)]);
const outs = (r) => queryRows("SELECT * FROM bale_bot_messages WHERE chat_row=? AND dir='out' ORDER BY id", [r]);
const contactPrompts = (r) => outs(r).filter(m => m.keyboard === "contact").length;
const insCust = (name, phone, sp) => execute(
  "INSERT INTO customers(name,phone,description,created_at,salesperson_id,status,verification_status) VALUES(?,?,NULL,?,?,'in_progress','unverified')", [name, phone, "2026-12-01T00:00:00.000Z", sp]);

// synthetic numbers only
for (const p of ["09900000301", "+989990000302", "09900000303", "+989120000304", "09900000305"]) executeChanges("DELETE FROM customers WHERE phone=?", [p]);

console.log("== extraction ==");
check("099x Persian digits accepted", () => assert.equal(bcExtractTypedPhone("۰۹۹۰۰۰۰۰۳۰۱"), "09900000301"));
check("Arabic digits accepted", () => assert.equal(bcExtractTypedPhone("٠٩٩٠٠٠٠٠٣٠١"), "09900000301"));
check("phone with spaces / dashes / +98", () => { assert.equal(bcExtractTypedPhone("0990 000 0301"), "09900000301"); assert.equal(bcExtractTypedPhone("+98 990 000 0301"), "09900000301"); assert.equal(bcExtractTypedPhone("۰۹۹۰-۰۰۰-۰۳۰۱"), "09900000301"); });
check("phone inside a sentence", () => assert.equal(bcExtractTypedPhone("شماره من ۰۹۹۰۰۰ ۰۰۳۰۱ هست"), "09900000301"));
check("two different mobiles → null", () => assert.equal(bcExtractTypedPhone("۰۹۹۰۰۰۰۰۳۰۱ یا ۰۹۹۰۰۰ ۰۰۳۰۳"), null));
check("national code (10 digits, not 9…) → null", () => assert.equal(bcExtractTypedPhone("2050000091"), null));

console.log("== (b) customer 1621 scenario on the shared bot ==");
const feri = nextId();
check("typed ۰۹۹۰… → pending, reply WITHOUT «اشتراک شماره» keyboard", () => {
  storeUpdate(shared, upd({ fromId: feri, text: "/start" }));
  let c = chatOf(shared.id, feri);
  assert.equal(contactPrompts(c.id), 1, "first ask has the button");
  storeUpdate(shared, upd({ fromId: feri, text: "۰۹۹۰۰۰۰۰۳۰۱" }));
  c = chatOf(shared.id, feri);
  assert.equal(c.pending_typed_phone, "09900000301");
  const last = outs(c.id).at(-1);
  assert.equal(last.text, BC_TYPED_OK);
  assert.equal(last.keyboard, null);
  assert.equal(contactPrompts(c.id), 1);
});
check("later customer messages do not re-send the share prompt", () => {
  for (const t of ["سلام", "۰۹۹۰۰۰۰۰۳۰۱", "/start", "شرایط وام؟"]) storeUpdate(shared, upd({ fromId: feri, text: t }));
  const c = chatOf(shared.id, feri);
  assert.equal(contactPrompts(c.id), 1);
  assert.equal(c.pending_typed_phone, "09900000301");
});
check("expert «اشتراک شماره» resend refused while a typed number is pending", () => {
  const c = chatOf(shared.id, feri);
  const r = bcResendAsk(c, shared, bbUser(1));
  assert.equal(r.ok, false); assert.equal((r).error, "typed_pending");
  assert.equal(contactPrompts(c.id), 1);
});
check("24h reminder skips a chat with a pending typed number", () => {
  const c = chatOf(shared.id, feri);
  executeChanges("UPDATE bale_bot_chats SET first_ask_at=? WHERE id=?", ["2026-12-01T00:00:00.000Z", c.id]);
  bcTickReminders(new Date("2026-12-10T00:00:00.000Z"));
  assert.equal(contactPrompts(c.id), 1);
});
check("Kazemi (own view) cannot confirm on shared bot; Hasani with «همهٔ گفتگوها» can (one click)", () => {
  const c = chatOf(shared.id, feri);
  assert.equal(bcCanActOnChat(bbUser(8), c, 0), false);
  for (const [k,v] of [['flag.sales_manager_console_v1','1'],['flag.sales_admin_merge_v12','1'],['flag.sales_admin_bale_v13','1'],['sab.bale_view.user.2','all']]) execute("INSERT INTO call_queue_settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [k, v]);
  const h = bbUser(2);
  const canH = bcCanActOnChat(h, c, 0);
  console.log("     Hasani bb view-all grant → canActOnChat =", canH);
  assert.equal(canH, true);
  const r = bcApproveTyped(c, shared, h);
  assert.equal(r.ok, true, JSON.stringify(r));
  const c2 = chatOf(shared.id, feri);
  assert.ok(c2.customer_id);
  assert.equal(c2.link_source, "typed");
  assert.equal(c2.pending_typed_phone, null);
  assert.equal(queryRow("SELECT phone FROM customers WHERE id=?", [c2.customer_id]).phone, "09900000301");
});

console.log("== (a) existing customer stored as +98 ==");
const plus = insCust("مشتری تستی قدیمی", "+989990000302", 6);
check("matchPhone finds +98-stored customer from 09… input", () => {
  const m = matchPhone("09990000302", 6);
  assert.ok(m && "customerId" in m && m.customerId === plus, JSON.stringify(m));
});
const sharer = nextId();
check("share contact of +98-stored customer links instead of lead_failed", () => {
  storeUpdate(shared, upd({ fromId: sharer, text: "/start" }));
  storeUpdate(shared, upd({ fromId: sharer, contact: { phone_number: "989990000302", first_name: "قدیمی", user_id: sharer } }));
  const c = chatOf(shared.id, sharer);
  const aud = queryRows("SELECT source,outcome FROM bale_contact_audit WHERE chat_row=? ORDER BY id", [c.id]);
  console.log("     audit:", aud.map(a => a.source + ":" + a.outcome).join(", "));
  assert.equal(c.customer_id, plus);
  assert.ok(!aud.some(a => a.outcome === "lead_failed"));
});
const typer = nextId();
check("typed number of +98-stored customer, expert approve links existing (no duplicate lead)", () => {
  const before = queryRow("SELECT COUNT(*) n FROM customers").n;
  storeUpdate(kazemi, upd({ fromId: typer, text: "/start" }));
  storeUpdate(kazemi, upd({ fromId: typer, text: "۰۹۹۰۰۰۰۰۳۰۵" }));
  const c = chatOf(kazemi.id, typer);
  assert.equal(c.pending_typed_phone, "09900000305");
  // store that number as +98 on an existing customer
  insCust("مشتری تستی دوم", "+989900000305", 3);
  const before2 = queryRow("SELECT COUNT(*) n FROM customers").n;
  const r = bcApproveTyped(c, kazemi, bbUser(8));
  assert.equal(r.ok, true);
  const c2 = chatOf(kazemi.id, typer);
  assert.equal(queryRow("SELECT phone FROM customers WHERE id=?", [c2.customer_id]).phone, "+989900000305");
  assert.equal(queryRow("SELECT COUNT(*) n FROM customers").n, before2);
  void before;
});

console.log("== button label typed as text (request_contact not delivered) ==");
const btn = nextId();
check("«اشتراک شماره» typed as text → ask to type the number, no new share keyboard", () => {
  storeUpdate(shared, upd({ fromId: btn, text: "/start" }));
  storeUpdate(shared, upd({ fromId: btn, text: "اشتراک شماره" }));
  const c = chatOf(shared.id, btn);
  assert.equal(outs(c.id).at(-1).text, BC_BUTTON_AS_TEXT);
  assert.equal(contactPrompts(c.id), 1);
  storeUpdate(shared, upd({ fromId: btn, text: "09900000303" }));
  const c2 = chatOf(shared.id, btn);
  assert.equal(c2.pending_typed_phone, "09900000303");
  assert.equal(contactPrompts(c2.id), 1);
});

console.log("== own-bot expert behaviour unchanged ==");
check("Kazemi still confirms typed number on his own bot; other expert cannot", () => {
  const f = nextId();
  storeUpdate(kazemi, upd({ fromId: f, text: "/start" }));
  storeUpdate(kazemi, upd({ fromId: f, text: "09120000039" }));
  const c = chatOf(kazemi.id, f);
  assert.equal(c.pending_typed_phone, "09120000039");
  assert.equal(outs(c.id).at(-1).keyboard, null);
  const other = bcApproveTyped(c, kazemi, bbUser(7));
  assert.equal(other.ok, false);
  const r = bcApproveTyped(c, kazemi, bbUser(8));
  assert.equal(r.ok, true);
});
check("resend still works when no number was received (admin, after 5 min)", () => {
  const f = nextId();
  storeUpdate(shared, upd({ fromId: f, text: "/start" }));
  const c = chatOf(shared.id, f);
  executeChanges("UPDATE bale_bot_chats SET contact_asked_at=? WHERE id=?", ["2026-12-01T00:00:00.000Z", c.id]);
  const r = bcResendAsk(chatOf(shared.id, f), shared, bbUser(1));
  assert.equal(r.ok, true, JSON.stringify(r));
});

console.log(failures.length ? "FAILED " + failures.length + ": " + failures.join(" | ") : "ALL OK");
process.exit(failures.length ? 1 : 0);
