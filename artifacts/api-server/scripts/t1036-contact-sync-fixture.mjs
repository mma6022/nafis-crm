// t1036u «همگام‌سازی دفترچه‌ی بله» fixture: real modules on a scratch copy of the masked DB, the contact-sync sidecar MOCKED (no network, no Bale).
// usage: CRM_DATABASE_PATH=/path/scratch-copy.db node scripts/run-bundled-fixture.mjs scripts/t1036-contact-sync-fixture.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { queryRow, queryRows, execute, executeChanges } from "../src/lib/crm-db.ts";
import { storeUpdate, ensureBaleBotSchema, _resetSchemaFlagForTests, setBaleBotFetch } from "../src/lib/bale-bot.ts";
import { BC_FLAG, BC_ASK_FIRST, BC_ASK_FIRST_SHARED, ensureBaleContactSchema, _resetBcSchemaFlagForTests, bcSourceLine } from "../src/lib/bale-contact.ts";
import {
  CS_FLAG, CsSidecarError, csSetClock, csSetEnv, csSetSidecar, csTestReset, csResetCaches, csFlagOn, csOnInbound, csBackfill, csTick, csStatus, csSuggestions,
  csStartLogin, csSubmitCode, csSubmitPassword, csSaveSettings, csDisconnect, csClearMap, csAcceptSuggestion, csDismissSuggestion, createHttpCsSidecar, CsError,
} from "../src/lib/bale-contact-sync.ts";

if (!process.env.CRM_DATABASE_PATH) throw new Error("CRM_DATABASE_PATH required (scratch copy only)");
if (path.resolve(process.env.CRM_DATABASE_PATH) === "/var/lib/nafisvam/customers.db") throw new Error("refusing live DB");
process.env.BALE_BOT_WORKER = "0"; process.env.NODE_ENV = "test";

const failures = [];
const check = async (name, fn) => { try { await fn(); console.log("  ok ", name); } catch (e) { failures.push(name); console.error("  FAIL", name, e?.stack ?? e); } };
const setFlag = (k, v) => { if (v == null) executeChanges("DELETE FROM call_queue_settings WHERE key=?", [k]); else execute("INSERT INTO call_queue_settings(key,value,updated_by,updated_at) VALUES(?,?,NULL,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [k, v, "2026-12-07T00:00:00Z"]); };

// any Bale HTTP at all is a failure of this fixture
let baleHttp = 0;
setBaleBotFetch(async (url) => { baleHttp++; return new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { headers: { "content-type": "application/json" } }); });
const keyFile = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "t1036-")), "bot.key"); fs.writeFileSync(keyFile, "ab".repeat(32), { mode: 0o600 });
csSetEnv(() => ({ BALE_BOT_KEY_FILE: keyFile }));
let T = Date.now(); csSetClock(() => T); const advance = (s) => { T += s * 1000; };

_resetSchemaFlagForTests(); _resetBcSchemaFlagForTests(); ensureBaleBotSchema(); ensureBaleContactSchema();
const tablesBefore = queryRows("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'bale_contact_%'").map(r => r.name);

/* ---- mock sidecar: the whole contract surface; there is deliberately no send method ---- */
const SECRET_TOKEN = "JWT-SECRET-DO-NOT-LOG", SECRET_CODE = "424242", SECRET_PW = "pw-secret-xyz";
const book = new Map(); // phone09 -> bale user id  (who "exists" on Bale)
const mock = {
  calls: [], attached: false, boot: "boot-1", failResolve: null, resolveItems: [], needPassword: false, lastToken: null,
  configured: () => true,
  async health() { mock.calls.push("health"); return { ok: true, bootId: mock.boot, attached: mock.attached }; },
  async startAuth(p) { mock.calls.push("startAuth"); assert.match(p.phone, /^09\d{9}$/); assert.ok(p.deviceHash.length >= 16); return { flowId: "f".repeat(24), expiresInS: 300 }; },
  async submitCode(p) {
    mock.calls.push("submitCode");
    if (p.code !== SECRET_CODE) throw new CsSidecarError("wrong_code");
    return mock.needPassword ? { status: "password_needed" } : { status: "connected", token: SECRET_TOKEN, baleUserId: "5550001" };
  },
  async submitPassword(p) { mock.calls.push("submitPassword"); if (p.password !== SECRET_PW) throw new CsSidecarError("wrong_password"); return { status: "connected", token: SECRET_TOKEN, baleUserId: "5550001" }; },
  async cancel() { mock.calls.push("cancel"); },
  async attach(p) { mock.calls.push("attach"); mock.lastToken = p.token; mock.attached = true; return { baleUserId: "5550001" }; },
  async detach() { mock.calls.push("detach"); mock.attached = false; },
  async signOut(p) { mock.calls.push("signOut"); assert.equal(p.token, SECRET_TOKEN); mock.attached = false; },
  async resolve(p) {
    mock.calls.push("resolve"); mock.resolveItems.push(p.items);
    if (mock.failResolve) { const f = mock.failResolve; mock.failResolve = null; throw f; }
    return p.items.map(i => book.has(i.phone) ? { phone: i.phone, status: "found", baleUserId: book.get(i.phone), via: "contact_info" } : { phone: i.phone, status: "not_found", baleUserId: null });
  },
};
csSetSidecar(mock);

const bot = (userId) => queryRow("SELECT * FROM bale_bots WHERE user_id=?", [userId]);
const kazemi = bot(8), hasani = bot(2), ghasemi = bot(3);
let upd = 9_000_000;
const msg = (b, fromId, text = "سلام") => storeUpdate(b, { update_id: ++upd, message: { message_id: upd, chat: { id: fromId, type: "private" }, from: { id: fromId, is_bot: false, first_name: "تست", username: null }, text } });
const chatOf = (b, id) => queryRow("SELECT * FROM bale_bot_chats WHERE bot_id=? AND chat_id=?", [b.id, String(id)]);
const outs = (row) => queryRows("SELECT * FROM bale_bot_messages WHERE chat_row=? AND dir='out' ORDER BY id", [row]);
const outTotal = () => queryRow("SELECT COUNT(*) n FROM bale_bot_messages WHERE dir='out'").n;
const insChat = (b, uid, o = {}) => execute("INSERT INTO bale_bot_chats(bot_id,chat_id,bale_user_id,first_name,customer_id,link_method,linked_at,pending_typed_phone,pending_typed_at,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
  [b.id, o.chatId ?? String(uid), uid, "تست", o.cust ?? null, o.cust ? "manual" : null, o.cust ? "2026-12-07T00:00:00Z" : null, o.typed ?? null, o.typed ? "2026-12-07T00:00:00Z" : null, "2026-12-07T00:00:00Z"]);
const insCust = (name, phone, sp = 3) => execute("INSERT INTO customers(name,phone,description,created_at,salesperson_id,status,verification_status) VALUES(?,?,NULL,?,?,'in_progress','unverified')", [name, phone, "2026-12-07T00:00:00Z", sp]);

// Synthetic customers (phones 09120000400..): these are the NEWEST rows, so the import worker takes them first.
const C = {};
for (let i = 1; i <= 12; i++) C[i] = insCust("مشتری آزمایشی " + i, i === 5 ? "+98 912 000 0405" : "091200004" + String(i).padStart(2, "0"));
const ph = (i) => "091200004" + String(i).padStart(2, "0");
// Bale accounts that exist for these phones
const U = { 1: "770000101", 2: "770000102", 3: "770000103", 5: "770000105", 6: "770000106", 7: "770000107", 8: "770000108" };
book.set(ph(1), U[1]); book.set(ph(2), U[2]); book.set(ph(3), U[3]); book.set(ph(5), U[5]);
book.set(ph(6), "770000199"); book.set(ph(7), "770000199");      // two customers' phones resolve to the SAME Bale user → ambiguous
book.set(ph(8), U[8]);                                              // maps to customer 8, but that user is already linked to customer 9 elsewhere → conflict
// phone 4 is not on Bale at all
csResetCaches();

console.log("== flag OFF parity ==");
setFlag(BC_FLAG, "1"); setFlag(CS_FLAG, null);
await check("flag off: no tables needed, hook and tick are no-ops, first-ask still sent", async () => {
  assert.equal(csFlagOn(), false);
  assert.equal(await csTick(), "flag_off");
  assert.equal(csOnInbound(1), null);
  assert.deepEqual(csBackfill(), { checked: 0, linked: 0, suggested: 0, none: 0 });
  insChat(kazemi, "770000103", { cust: null }); // existing unlinked chat that WOULD match later
  const before = chatOf(kazemi, "770000103");
  msg(kazemi, 770000103);
  const c = chatOf(kazemi, "770000103");
  assert.equal(c.customer_id, null);
  assert.ok(outs(c.id).some(m => m.text === BC_ASK_FIRST || m.text === BC_ASK_FIRST_SHARED), "flag off: first-ask as today");
  assert.equal(before.id, c.id);
  const t = queryRows("SELECT name FROM sqlite_master WHERE type='table' AND name LIKE 'bale_contact_%'").map(r => r.name);
  assert.deepEqual(t.sort(), tablesBefore.sort(), "flag off created no sync tables");
  assert.equal(mock.calls.length, 0, "flag off: sidecar never contacted");
});

console.log("== flag ON, backfill needs no Bale account ==");
setFlag(CS_FLAG, "1"); csTestReset(); csResetCaches();
// pre-existing situation: customer 9 is linked on the Ghasemi bot via the old flow; the SAME user id has an unlinked chat on Hasani's bot
insChat(ghasemi, U[8], { cust: C[9] }); const elsewhereChat = insChat(hasani, U[8]);
// unlinked chat of a user whose phone will be imported later (U[3]) — the old row from the parity test above already exists on kazemi
const outBefore1 = outTotal();
await check("first tick: not connected → only the one-time backfill ran (links 'same id on another bot' as conflict-aware)", async () => {
  assert.equal(await csTick(), "not_connected");
  const s = csStatus(); assert.equal(s.account.connected, false);
  // U[8] chat on hasani: elsewhere = customer 9, map empty → linked silently
  const c = queryRow("SELECT * FROM bale_bot_chats WHERE id=?", [elsewhereChat]);
  assert.equal(c.customer_id, C[9]); assert.equal(c.link_method, "contact_sync");
  const a = queryRow("SELECT * FROM bale_contact_audit WHERE chat_row=? AND source='contact_sync'", [elsewhereChat]);
  assert.equal(a.outcome, "linked"); assert.ok(JSON.parse(a.detail).via === "elsewhere"); assert.equal(JSON.parse(a.detail).mode, "backfill");
  assert.equal(outTotal(), outBefore1, "backfill sent nothing");
  assert.match(bcSourceLine(c) ?? "", /شناسایی خودکار/);
  assert.equal(mock.calls.length, 0);
});
await check("tel: chats and already-linked chats are never touched", () => {
  const t = insChat(kazemi, "x", { chatId: "tel:09120000499" });
  const n = csBackfill(); assert.equal(queryRow("SELECT customer_id FROM bale_bot_chats WHERE id=?", [t]).customer_id, null); assert.ok(n.checked >= 0);
});

console.log("== wizard: login → sealed session ==");
await check("login needs the flag, code, optional 2FA; secrets never stored in clear or logged", async () => {
  await assert.rejects(() => csStartLogin(1, "123"), (e) => e instanceof CsError && e.code === "phone_invalid");
  await csStartLogin(1, "۰۹۱۲۰۰۰۰۵۰۰");  // Persian digits accepted
  assert.equal(csStatus().login.step, "code"); assert.equal(csStatus().login.last4, "0500");
  await assert.rejects(() => csSubmitCode(1, "111111"), (e) => e.code === "wrong_code");
  assert.equal(csStatus().login.step, "code", "wrong code keeps the flow");
  mock.needPassword = true;
  assert.deepEqual(await csSubmitCode(1, SECRET_CODE), { step: "password" });
  await assert.rejects(() => csSubmitPassword(1, "nope"), (e) => e.code === "wrong_password");
  assert.deepEqual(await csSubmitPassword(1, SECRET_PW), { step: "connected" });
  const cfg = queryRow("SELECT * FROM bale_contact_sync_config WHERE id=1");
  assert.equal(cfg.status, "connected"); assert.match(cfg.session_ct, /^v1:/); assert.ok(!cfg.session_ct.includes(SECRET_TOKEN));
  assert.equal(cfg.account_last4, "0500"); assert.equal(mock.lastToken, SECRET_TOKEN, "sidecar got the token to attach");
  const dump = JSON.stringify([queryRows("SELECT * FROM bale_bot_log"), queryRows("SELECT * FROM bale_contact_audit"), queryRows("SELECT * FROM bale_contact_sync_config"), csStatus(), csSuggestions()]);
  for (const s of [SECRET_TOKEN, SECRET_CODE, SECRET_PW, "09120000500"]) assert.ok(!dump.includes(s), "secret/phone leaked: " + s.slice(0, 3));
  assert.equal(csStatus().login, null);
});
await check("importing is NOT automatic after connecting (explicit switch, defaults capped)", async () => {
  const s = csStatus(); assert.equal(s.settings.importEnabled, false); assert.equal(s.settings.dailyCap, 500); assert.equal(s.settings.batchSize, 10); assert.equal(s.testDone, false);
  const before = mock.calls.filter(c => c === "resolve").length;
  assert.equal(await csTick(), "import_off"); assert.equal(mock.calls.filter(c => c === "resolve").length, before);
  assert.throws(() => csSaveSettings(1, { batchSize: 99 }), (e) => e.code === "bad_setting");
  assert.throws(() => csSaveSettings(1, { intervalS: 1 }), (e) => e.code === "bad_setting");
});

console.log("== import (rate-limited batches) ==");
const outBefore2 = outTotal();
// chats that exist BEFORE their phone is imported: matched by the post-import backfill, silently
const preChat3 = chatOf(kazemi, "770000103").id, preChat1 = insChat(hasani, U[1]), preChat4 = insChat(hasani, "770000104"), preAmb = insChat(hasani, "770000199");
await check("batch size / gap / total cap are enforced, labels carry no names, only 09… phones go out", async () => {
  csSaveSettings(1, { importEnabled: true, batchSize: 4, intervalS: 15, dailyCap: 100, maxTotal: 12 });
  mock.resolveItems.length = 0;
  assert.equal(await csTick(), "imported");
  assert.equal(mock.resolveItems[0].length, 4);
  for (const it of mock.resolveItems[0]) { assert.match(it.phone, /^09\d{9}$/); assert.match(it.label, /^NV-\d+$/); assert.deepEqual(Object.keys(it).sort(), ["label", "phone"]); }
  assert.equal(await csTick(), "wait", "second tick inside the interval waits");
  advance(16); assert.equal(await csTick(), "imported");
  advance(16); assert.equal(await csTick(), "imported");
  advance(16); assert.equal(await csTick(), "cap_reached", "max total (12) reached");
  const s = csStatus(); assert.equal(s.contacts.imported, 12); assert.equal(s.contacts.found, 7); assert.equal(s.testDone, true, "a finished capped run marks the 5-number test as done");
});
await check("the non-standard stored phone (+98 912 …) is normalised before import", () => {
  const r = queryRow("SELECT * FROM bale_contact_ids WHERE phone=?", [ph(5)]); assert.equal(r?.status, "found"); assert.equal(r.bale_user_id, U[5]);
  assert.equal(queryRow("SELECT * FROM bale_contact_ids WHERE phone=?", [ph(4)])?.status, "not_found");
});
await check("map → pre-existing unlinked chats linked silently; ambiguous → suggestion only; no message sent by import", () => {
  const link = (id) => ({ ...queryRow("SELECT customer_id, link_method FROM bale_bot_chats WHERE id=?", [id]) });
  assert.deepEqual(link(preChat3), { customer_id: C[3], link_method: "contact_sync" });
  assert.deepEqual(link(preChat1), { customer_id: C[1], link_method: "contact_sync" });
  assert.equal(link(preChat4).customer_id, null);
  assert.equal(link(preAmb).customer_id, null);
  const sg = csSuggestions().find(s => s.chatRow === preAmb); assert.equal(sg.reason, "shared_phone");
  assert.deepEqual(sg.candidates.map(c => c.id).sort(), [C[6], C[7]].sort());
  assert.equal(outTotal(), outBefore2, "import/backfill queued no outbound message");
  const a = queryRow("SELECT * FROM bale_contact_audit WHERE chat_row=? AND source='contact_sync'", [preChat1]); assert.equal(JSON.parse(a.detail).mode, "import");
});

console.log("== inbound ==");
await check("new inbound chat from a mapped user links BEFORE the first-ask: no «اشتراک شماره» prompt", () => {
  msg(kazemi, Number(U[2]));
  const c = chatOf(kazemi, U[2]); assert.equal(c.customer_id, C[2]); assert.equal(c.link_method, "contact_sync"); assert.equal(c.link_source, "contact_sync");
  assert.ok(!outs(c.id).some(m => m.text === BC_ASK_FIRST || m.text === BC_ASK_FIRST_SHARED), "no share-contact prompt");
  assert.equal(c.first_ask_at ?? null, null); assert.equal(c.contact_asked_at ?? null, null);
  assert.equal(queryRow("SELECT outcome FROM bale_contact_audit WHERE chat_row=? AND source='contact_sync'", [c.id]).outcome, "linked");
});
await check("control: an unknown user still gets the first-ask", () => {
  msg(kazemi, 770000444); const c = chatOf(kazemi, 770000444); assert.equal(c.customer_id, null);
  assert.ok(outs(c.id).some(m => m.text === BC_ASK_FIRST || m.text === BC_ASK_FIRST_SHARED), "unknown user is asked as before"); assert.ok(c.contact_asked_at);
});
await check("same user writing on a second bot links through the existing link (and map)", () => {
  msg(hasani, Number(U[2]));
  const c = chatOf(hasani, U[2]); assert.equal(c.customer_id, C[2]); assert.equal(c.link_method, "contact_sync");
  assert.equal(JSON.parse(queryRow("SELECT detail FROM bale_contact_audit WHERE chat_row=? AND source='contact_sync'", [c.id]).detail).via, "both");
});
await check("ambiguous inbound (two customers behind one Bale user) stays unlinked → suggestion", () => {
  msg(kazemi, 770000199);
  const c = chatOf(kazemi, 770000199); assert.equal(c.customer_id, null);
  assert.ok(csSuggestions().some(s => s.chatRow === c.id && s.reason === "shared_phone"));
});
await check("map says customer A, but the user is linked elsewhere to customer B → conflict suggestion, no link", () => {
  // user U[8]: map → customer 8; already linked to customer 9 (see backfill above) → the unlinked chat there got linked to 9 by backfill (map was empty then).
  // a NEW chat on kazemi for the same user now sees map=8 vs elsewhere=9
  msg(kazemi, Number(U[8]));
  const c = chatOf(kazemi, U[8]); assert.equal(c.customer_id, null, "conflict is never auto-linked");
  const sg = csSuggestions().find(s => s.chatRow === c.id); assert.equal(sg.reason, "conflict"); assert.deepEqual(sg.candidates.map(x => x.id).sort(), [C[8], C[9]].sort());
});
await check("a customer who TYPED someone else's number is not auto-linked (typed vs map conflict)", () => {
  const id = insChat(kazemi, U[5], { typed: ph(10) });
  assert.equal(csOnInbound(id), null);
  assert.equal(queryRow("SELECT customer_id FROM bale_bot_chats WHERE id=?", [id]).customer_id, null);
  assert.equal(csSuggestions().find(s => s.chatRow === id)?.reason, "conflict_typed");
});
await check("typed number that AGREES with the map links and clears the pending typed phone", () => {
  const id = insChat(kazemi, "770000103", { typed: ph(3), chatId: "770000103-b" });
  assert.equal(csOnInbound(id), C[3]);
  const r = queryRow("SELECT customer_id, pending_typed_phone FROM bale_bot_chats WHERE id=?", [id]); assert.equal(r.customer_id, C[3]); assert.equal(r.pending_typed_phone, null);
});
await check("already linked chats are never overwritten", () => {
  const id = insChat(kazemi, U[1], { cust: C[11], chatId: "keep-1" });
  assert.equal(csOnInbound(id), null); assert.equal(queryRow("SELECT customer_id FROM bale_bot_chats WHERE id=?", [id]).customer_id, C[11]);
});

console.log("== suggestion pick / dismiss ==");
await check("accepting a suggestion links that customer, is audit-logged, and sends nothing", () => {
  const before = outTotal();
  const r = csAcceptSuggestion(1, preAmb, C[6]);
  assert.equal(r.customerId, C[6]);
  const c = queryRow("SELECT customer_id, link_method, linked_by FROM bale_bot_chats WHERE id=?", [preAmb]);
  assert.equal(c.customer_id, C[6]); assert.equal(c.link_method, "contact_sync"); assert.equal(c.linked_by, 1);
  assert.equal(queryRow("SELECT outcome FROM bale_contact_audit WHERE chat_row=? AND source='contact_sync' AND outcome='linked_picked'", [preAmb]).outcome, "linked_picked");
  assert.equal(outTotal(), before);
  assert.ok(!csSuggestions().some(s => s.chatRow === preAmb));
  assert.throws(() => csAcceptSuggestion(1, preAmb, C[6]), (e) => e.code === "not_found" || e.code === "already_linked");
});
await check("dismissing a suggestion leaves the chat unlinked and a later backfill does not reopen it", () => {
  const chat = chatOf(kazemi, U[8]); assert.equal(chat.customer_id, null);
  const before = csSuggestions().length;
  csDismissSuggestion(1, chat.id);
  assert.equal(queryRow("SELECT customer_id FROM bale_bot_chats WHERE id=?", [chat.id]).customer_id, null);
  assert.equal(queryRow("SELECT outcome FROM bale_contact_audit WHERE chat_row=? AND outcome='dismissed'", [chat.id]).outcome, "dismissed");
  assert.ok(!csSuggestions().some(s => s.chatRow === chat.id));
  const n = csBackfill();
  assert.equal(queryRow("SELECT customer_id FROM bale_bot_chats WHERE id=?", [chat.id]).customer_id, null);
  assert.ok(!csSuggestions().some(s => s.chatRow === chat.id), "same case stays dismissed");
  assert.ok(csSuggestions().length <= before);
  void n;
});

console.log("== failures, pause, disconnect ==");
await check("rate_limited pauses; session_invalid stops and switches importing off; not_attached re-attaches", async () => {
  csSaveSettings(1, { maxTotal: 0 }); advance(20);
  mock.failResolve = new CsSidecarError("rate_limited"); assert.equal(await csTick(), "rate_limited");
  assert.ok(csStatus().pausedUntil); advance(20); assert.equal(await csTick(), "paused"); advance(3700);
  mock.failResolve = new CsSidecarError("not_attached"); assert.equal(await csTick(), "reattach");
  advance(20); mock.attached = false; assert.equal(await csTick(), "imported"); assert.ok(mock.calls.includes("attach"));
  advance(20); mock.failResolve = new CsSidecarError("session_invalid"); assert.equal(await csTick(), "stopped");
  const s = csStatus(); assert.equal(s.account.status, "stopped"); assert.equal(s.settings.importEnabled, false); assert.equal(s.account.lastError, "session_invalid");
  advance(20); assert.equal(await csTick(), "not_connected");
});
await check("disconnect signs out, wipes the sealed session, keeps the map until cleared", async () => {
  // reconnect first (stopped → login again)
  mock.needPassword = false; await csStartLogin(1, "09120000500"); await csSubmitCode(1, SECRET_CODE);
  const before = queryRow("SELECT COUNT(*) n FROM bale_contact_ids").n; assert.ok(before > 0);
  await csDisconnect(1);
  const cfg = queryRow("SELECT * FROM bale_contact_sync_config WHERE id=1"); assert.equal(cfg.session_ct, null); assert.equal(cfg.status, "off");
  assert.ok(mock.calls.includes("signOut")); assert.equal(csStatus().settings.importEnabled, false);
  assert.equal(queryRow("SELECT COUNT(*) n FROM bale_contact_ids").n, before);
  assert.equal(csClearMap(1), before); assert.equal(csStatus().contacts.imported, 0);
});

console.log("== daily cap / Tehran day ==");
await check("importedToday uses the Tehran day boundary and the daily cap resets after midnight", async () => {
  mock.needPassword = false; await csStartLogin(1, "09120000500"); await csSubmitCode(1, SECRET_CODE);
  const prevT = T;
  T = Date.parse("2026-12-20T08:00:00.000Z"); // 11:30 Tehran on 29 آذر / 20 Dec
  assert.equal(csStatus().contacts.importedToday, 0, "rows from earlier fixture days do not count on a later Tehran day");
  const insMap = (phone, at) => execute(
    "INSERT INTO bale_contact_ids(phone,bale_user_id,status,via,label,resolved_at,created_at) VALUES(?,?,?,?,?,?,?)",
    [phone, null, "not_found", null, "NV-day", at, at],
  );
  // 20:29:59Z on the 19th is 23:59:59 Tehran on the 19th — still yesterday
  insMap("09129999001", "2026-12-19T20:29:59.000Z");
  insMap("09129999002", "2026-12-19T20:29:59.000Z");
  assert.equal(csStatus().contacts.importedToday, 0, "resolved just before Tehran midnight is yesterday");
  // exact Tehran midnight 20 Dec = 2026-12-19T20:30:00.000Z, plus one mid-morning row
  insMap("09129999003", "2026-12-19T20:30:00.000Z");
  insMap("09129999004", "2026-12-20T08:00:00.000Z");
  assert.equal(csStatus().contacts.importedToday, 2, "midnight and later today are counted");

  csSaveSettings(1, { importEnabled: true, batchSize: 10, intervalS: 15, dailyCap: 2, maxTotal: 0 });
  assert.equal(await csTick(), "cap_reached", "today's cap (2) already used, even with unused phones left");

  T = Date.parse("2026-12-20T20:31:00.000Z"); // 00:01 Tehran on 21 Dec
  assert.equal(csStatus().contacts.importedToday, 0, "counter resets at the next Tehran midnight");
  assert.equal(await csTick(), "imported");
  assert.equal(csStatus().contacts.importedToday, 2);
  assert.equal(await csTick(), "wait");
  advance(16);
  assert.equal(await csTick(), "cap_reached", "new day's cap is also enforced");
  assert.equal(csStatus().contacts.importedToday, 2);

  csSaveSettings(1, { importEnabled: false, dailyCap: 500, batchSize: 10, intervalS: 45, maxTotal: 0 });
  T = prevT;
});

console.log("== no-send enforcement ==");
await check("sidecar surface has no send/forward/upload and the HTTP client only ever calls the allow-listed paths", async () => {
  const names = Object.keys(mock).filter(k => typeof mock[k] === "function");
  for (const n of names) assert.ok(!/send(?!.*auth)|forward|reply|upload|photo|document/i.test(n), n);
  const seen = [];
  const env = { BALE_SYNC_URL: "http://127.0.0.1:18471", BALE_SYNC_TOKEN_FILE: path.join(path.dirname(keyFile), "tok") }; fs.writeFileSync(env.BALE_SYNC_TOKEN_FILE, "t".repeat(40));
  const http = createHttpCsSidecar(() => env, { fetchImpl: async (u, init) => { seen.push(new URL(u).pathname); assert.equal(new URL(u).hostname, "127.0.0.1"); assert.equal(init.redirect, "error"); return new Response(JSON.stringify(u.endsWith("health") ? { ok: true } : { results: [], flowId: "x".repeat(20), baleUserId: "1", status: "password_needed" }), { status: 200 }); } });
  assert.equal(http.configured(), true);
  await http.health(); await http.resolve({ items: [] }); await http.startAuth({ phone: "09120000500", deviceHash: "d".repeat(32) }); await http.detach(); await http.cancel({ flowId: "x" });
  const allowed = new Set(["/v1/health", "/v1/resolve", "/v1/auth/start", "/v1/auth/code", "/v1/auth/password", "/v1/auth/cancel", "/v1/session/attach", "/v1/session/detach", "/v1/session/signout"]);
  assert.ok(seen.every(p => allowed.has(p)), seen.join());
  assert.equal(createHttpCsSidecar(() => ({ ...env, BALE_SYNC_URL: "http://10.0.0.5:18471" })).configured(), false, "non-loopback refused");
  assert.equal(createHttpCsSidecar(() => ({ ...env, BALE_SYNC_URL: "https://127.0.0.1:18471" })).configured(), false);
});
await check("module source has no path to Bale's bot API / Safir / message queue", () => {
  const src = fs.readFileSync(path.resolve("src/lib/bale-contact-sync.ts"), "utf8").replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/.*$/gm, "");
  for (const bad of ["tapi.bale.ai", "safir", "sendMessage", "bbSend", "bcQueueText", "bale_bot_messages", "bale_outbox", "queueOut"]) assert.ok(!src.toLowerCase().includes(bad.toLowerCase()), "found " + bad);
});
await check("no Bale HTTP traffic at all during the whole run", () => { assert.equal(baleHttp, 0); });

if (failures.length) { console.error("\nFAILED:", failures.length, failures.join(" | ")); process.exit(1); }
console.log("\nALL OK");
