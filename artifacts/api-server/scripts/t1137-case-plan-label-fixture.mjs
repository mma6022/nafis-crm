// t1137 fixture: a CASE shown for follow-up / in a customer's case list is labelled with its loan plan name
// (loan_plans.name, else the case's plan_snapshot_json name), not «لندتک / {بانک}».
// Covers: Bale bot «پیگیری پرونده‌ی تسهیلات» (track list + details), today customer card case list (dciCases),
// multi-case customer case list (listCustomerCases → McCustomerCases / CaseContextPicker), and the shared helpers
// (API caseDisplayLabel, UI caseDisplayLabel / multiCasePlanLabel used by «پرونده‌های من» board/cards/table).
// Scratch COPY of a masked DB only; Bale HTTP mocked; no network. Synthetic customer/cases only.
// Usage: T1137_FIXTURE_DB=/path/masked.db node scripts/run-bundled-fixture.mjs scripts/t1137-case-plan-label-fixture.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const src = process.env.T1137_FIXTURE_DB;
if (!src) { console.log("SKIP (set T1137_FIXTURE_DB)"); process.exit(0); }
if (path.resolve(src) === "/var/lib/nafisvam/customers.db") throw new Error("Refusing live DB");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t1137-fx-"));
const dbPath = path.join(dir, "crm.db");
fs.copyFileSync(src, dbPath);
fs.chmodSync(dbPath, 0o600);
Object.assign(process.env, { CRM_DATABASE_PATH: dbPath, NODE_ENV: "production", BALE_BOT_WORKER: "0" });
process.env.SESSION_SECRET ||= "fixture-only-not-a-real-secret-0123456789";

let netCalls = 0;
globalThis.fetch = async (url) => { netCalls++; throw new Error("unexpected network call in t1137 fixture: " + String(url).replace(/bot[^/]+/, "bot<redacted>")); };

const failures = [];
let passed = 0;
const check = async (name, fn) => {
  try { await fn(); passed++; console.log("  ok ", name); }
  catch (e) { failures.push(name); console.error("  FAIL", name, e?.message ?? e); }
};

const AT = "2026-12-08T12:00:00.000Z";
const OLD = "لندتک /";

const db = await import("../src/lib/crm-db.ts");
const { queryRow, queryRows, execute } = db;
const pl = await import("../src/lib/plan-label.ts");
const ui = await import("../../crm-dashboard/src/lib/multi-case-plan-label.ts");
const cb = await import("../src/lib/customer-bale.ts");
const baleBot = await import("../src/lib/bale-bot.ts");
const mc = await import("../src/lib/multi-case.ts");
const dci = await import("../src/lib/daily-customer-inline.ts");

baleBot.setBaleBotFetch(async () => new Response(JSON.stringify({ ok: true, result: { message_id: 1 } }), { headers: { "content-type": "application/json" } }));
cb.ensureCustomerBaleSchema();

console.log("\n== t1137 case plan label fixture ==\n");

// ---------- shared helpers ----------
await check("API caseDisplayLabel: plan name → snapshot name → old «لندتک / بانک»", () => {
  assert.equal(pl.caseDisplayLabel({ planName: "ستاره آبی", bankName: "اقتصاد نوین" }), "ستاره آبی");
  assert.equal(pl.caseDisplayLabel({ plan_name: "طرح مروارید", snapshot_plan_name: "x", bank_name: "تجارت" }), "طرح مروارید");
  assert.equal(pl.caseDisplayLabel({ planName: "  ", snapshotPlanName: "ترنم", bankName: "ملت" }), "ترنم");
  assert.equal(pl.caseDisplayLabel({ planName: null, snapshotPlanName: null, bankName: "اقتصاد نوین" }), "لندتک / اقتصاد نوین");
  assert.equal(pl.caseDisplayLabel({ bankName: null }), "لندتک");
});
await check("UI caseDisplayLabel (multi-case lists, «پرونده‌های من»): same rule", () => {
  assert.equal(ui.caseDisplayLabel({ planId: 4, planName: "ستاره آبی", bankName: "اقتصاد نوین" }), "ستاره آبی");
  assert.equal(ui.caseDisplayLabel({ planName: "", snapshotPlanName: "ترنم", bankName: "ملت" }), "ترنم");
  assert.equal(ui.caseDisplayLabel({ bankName: "مسکن" }), "لندتک / مسکن");
  assert.equal(ui.caseDisplayLabel({}), ui.MULTI_CASE_PLAN_UNKNOWN);
});

// ---------- synthetic data ----------
const insId = (sql, args) => { execute(sql, args); return Number(queryRow("SELECT last_insert_rowid() id").id); };
const cust = insId(
  `INSERT INTO customers(name,first_name,phone,description,created_at,salesperson_id,status,verification_status,credit_rank)
   VALUES(?,?,?,NULL,?,?,'in_progress','verified',?)`,
  ["مشتری نمونه t1137", "نمونه", "09120001337", AT, 6, "A1"],
);
const consult = insId("INSERT INTO consultation_forms(customer_id,updated_at) VALUES(?,?)", [cust, AT]);
// a plan whose stored name is empty → snapshot fallback; a deleted/missing plan → old label
const emptyNamePlan = insId("INSERT INTO loan_plans(name,bank_name,created_at) VALUES('','صادرات',?)", [AT]);
const mkCase = (planId, snapshotName, stage = "customer_documents_upload") => insId(
  `INSERT INTO loan_applications(consultation_id,customer_id,plan_ids,plan_id,requested_amount,status,stage,created_at,plan_snapshot_json)
   VALUES(?,?,?,?,?,'reviewing',?,?,?)`,
  [consult, cust, JSON.stringify(planId ? [planId] : []), planId, "200000000", stage, AT, snapshotName == null ? "{}" : JSON.stringify({ name: snapshotName })],
);
const cA = mkCase(4, "ستاره آبی");            // plan 4 = «ستاره آبی» / اقتصاد نوین
const cB = mkCase(7, "ترنم");                  // plan 7 = «ترنم» / گردشگری - اقتصاد نوین - دی
const cC = mkCase(emptyNamePlan, "سپهر قدیمی"); // plan name empty → snapshot
const cD = mkCase(null, null);                   // no plan at all → old label
const planName = (id) => queryRow("SELECT name FROM loan_plans WHERE id=?", [id])?.name;

// ---------- Bale «پیگیری پرونده‌ی تسهیلات» ----------
cb.cbSetFlag("tracking", true, AT);
const bot = queryRow("SELECT * FROM bale_bots ORDER BY id LIMIT 1");
assert.ok(bot, "a bot row in the scratch DB");
const chatId = String(990000 + Math.floor(Math.random() * 1000));
execute(`INSERT INTO bale_bot_chats(bot_id,chat_id,first_name,last_name,username,created_at) VALUES(?,?,?,?,?,?)`, [bot.id, chatId, "نمونه", "آزمایشی", "t1137", AT]);
execute("UPDATE bale_bot_chats SET customer_id=?, link_method='contact' WHERE bot_id=? AND chat_id=?", [cust, bot.id, chatId]);
const chat = queryRow("SELECT * FROM bale_bot_chats WHERE bot_id=? AND chat_id=?", [bot.id, chatId]);
const outs = () => queryRows("SELECT text FROM bale_bot_messages WHERE chat_row=? AND dir='out' ORDER BY id", [chat.id]).map((m) => m.text);
const ctx = (text) => ({ chat: { ...chat, owner_id: bot.user_id, customer_id: cust }, bot, customerId: cust, customerName: "مشتری نمونه t1137", text, at: AT });

let trackTexts = [];
await check("Bale tracking list (cbListCasesForCustomer): each case shows its plan name", () => {
  const list = cb.cbListCasesForCustomer(cust);
  const by = Object.fromEntries(list.map((c) => [c.id, c.plan]));
  assert.equal(by[cA], planName(4));
  assert.equal(by[cB], planName(7));
  assert.equal(by[cC], "سپهر قدیمی");
  assert.equal(by[cD], "لندتک / بانک نامشخص" === by[cD] ? by[cD] : pl.planLabelForCustomer(null));
  for (const id of [cA, cB, cC]) assert.ok(!String(by[id]).includes(OLD), `case ${id} still has ${OLD}`);
});

await check("Bale «پیگیری پرونده‌ی تسهیلات» reply: rendered cards use plan names", async () => {
  execute("DELETE FROM bale_bot_messages WHERE chat_row=?", [chat.id]);
  await cb.cbHandleInbound(ctx(cb.CB_TEXTS.menuTrack));
  trackTexts = outs();
  const all = trackTexts.join("\n---\n");
  assert.ok(all.includes("پرونده‌های متصل"), "list header");
  assert.ok(all.includes(planName(4)), "plan 4 name");
  assert.ok(all.includes(planName(7)), "plan 7 name");
  assert.ok(all.includes("سپهر قدیمی"), "snapshot name");
  assert.ok(!all.includes("لندتک / اقتصاد نوین"), "old label for plan 4");
  assert.ok(!/لندتک \/ گردشگری/.test(all), "old label for plan 7");
});

await check("Bale «جزئیات» reply for one case: plan name", async () => {
  execute("DELETE FROM bale_bot_messages WHERE chat_row=?", [chat.id]);
  const details = cb.CB_BTNS.details;
  await cb.cbHandleInbound(ctx(details));
  const all = outs().join("\n");
  assert.ok(all.includes("مرحله‌ی فعلی"), "detail card");
  assert.ok(!all.includes("لندتک / اقتصاد نوین") && !/لندتک \/ گردشگری/.test(all), "no old label in details");
});

// ---------- today customer card case list ----------
await check("today customer card case list (dciCases): plan names", () => {
  const rows = dci.dciCases(cust, { includeCancelled: true });
  const by = Object.fromEntries(rows.map((r) => [r.id, r.plan]));
  assert.equal(by[cA], planName(4));
  assert.equal(by[cB], planName(7));
  assert.equal(by[cC], "سپهر قدیمی");
  for (const id of [cA, cB, cC]) assert.ok(!String(by[id]).includes(OLD));
});

// ---------- multi-case customer case list ----------
await check("multi-case customer cases (listCustomerCases): planName + snapshotPlanName reach the UI label", () => {
  const rows = mc.listCustomerCases(cust);
  const by = Object.fromEntries(rows.map((r) => [r.id, ui.caseDisplayLabel(r)]));
  assert.equal(by[cA], planName(4));
  assert.equal(by[cB], planName(7));
  assert.equal(by[cC], "سپهر قدیمی");
});

await check("no network calls", () => { assert.equal(netCalls, 0); });

fs.mkdirSync("/var/tmp/t1137/out", { recursive: true });
fs.writeFileSync("/var/tmp/t1137/out/bale-track-reply.json", JSON.stringify({ menu: cb.CB_TEXTS.menuTrack, replies: trackTexts }, null, 2));
console.log(`\n${passed} passed, ${failures.length} failed`);
process.exit(failures.length ? 1 : 0);
