// t1146: Bale customer bot step 3 v2 (flag.bale_step3_plans_v2). Scratch copy of a masked DB + synthetic plans/cases only.
// Bale HTTP is mocked and any real call fails the run; nothing is sent. Run via scripts/run-bundled-fixture.mjs with CRM_DATABASE_PATH=<scratch>.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { queryRow, queryRows, execute, executeChanges } from "../src/lib/crm-db.ts";
import { ensureBaleBotSchema, setBaleBotFetch } from "../src/lib/bale-bot.ts";
import { ensureBaleContactSchema } from "../src/lib/bale-contact.ts";
import {
  CB_TEXTS, CB_BTNS, ensureCustomerBaleSchema, cbSetFlag, cbHandleInbound, cbTop3Plans, cbStep3Offers, cbActiveFiling, cbReplyMarkup,
  cbStartOrResumeFiling, cbCreateApplicationFromFiling, cbStep3V2On, stepLine,
} from "../src/lib/customer-bale.ts";
import { STEP3_V2_FLAG, step3FormatToman, step3PlanName, step3Normalize } from "../src/lib/bale-step3-plans.ts";
import { LRM } from "../src/lib/ltr-number.ts";

const DB = process.env.CRM_DATABASE_PATH;
if (!DB || DB === "/var/lib/nafisvam/customers.db" || DB.startsWith("/var/lib/nafisvam")) throw new Error("scratch CRM_DATABASE_PATH required (never live)");
process.env.BALE_BOT_WORKER = "0";

const failures = [];
const check = (name, fn) => { try { fn(); console.log("  ok ", name); } catch (e) { failures.push(name); console.error("  FAIL", name, e?.message ?? e); } };
const checkAsync = async (name, fn) => { try { await fn(); console.log("  ok ", name); } catch (e) { failures.push(name); console.error("  FAIL", name, e?.message ?? e); } };

const baleCalls = [];
setBaleBotFetch(async (url) => { baleCalls.push(String(url)); throw new Error("fixture must never reach Bale: " + String(url).replace(/bot[^/]+/, "bot<redacted>")); });
const realFetch = globalThis.fetch;
globalThis.fetch = async (url) => { baleCalls.push(String(url)); throw new Error("no network in fixture: " + String(url)); };

ensureBaleBotSchema(); ensureBaleContactSchema(); ensureCustomerBaleSchema();
const NOW = new Date();
const AT = NOW.toISOString();
const setSetting = (key, value) => {
  if (value == null) executeChanges("DELETE FROM call_queue_settings WHERE key=?", [key]);
  else execute("INSERT INTO call_queue_settings(key,value,updated_by,updated_at) VALUES(?,?,NULL,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at", [key, value, AT]);
};
cbSetFlag("tracking", true, AT); cbSetFlag("ai", false, AT); cbSetFlag("filing", true, AT);

/* ---- synthetic plans (scratch copy only); every other plan is switched off here so the list is deterministic ---- */
executeChanges("UPDATE loan_plans SET active=0");
const terms = (arr) => JSON.stringify(arr.map(([installments, depositPercent]) => ({ installments, prepaymentPercent: 0, deductionPercent: 20, depositPercent })));
const mkPlan = (id, name, bank, principal, termArr, active = 1, ranks = null) => {
  execute("INSERT INTO loan_plans(id,name,bank_name,principal_amount,installments,installment_terms,active,created_at) VALUES(?,?,?,?,?,?,?,?)",
    [id, name, bank, principal, termArr.map((t) => t[0]).join(","), terms(termArr), active, AT]);
  if (ranks) execute("INSERT INTO loan_plan_conditions(plan_id,customer_ranks) VALUES(?,?)", [id, ranks]);
};
for (const id of [9101, 9102, 9103, 9104, 9105, 9106, 9107, 9108, 9109, 9110]) { executeChanges("DELETE FROM loan_plans WHERE id=?", [id]); executeChanges("DELETE FROM loan_plan_conditions WHERE plan_id=?", [id]); }
mkPlan(9101, "ترنم", "ملت", "300000000", [[12, 60], [24, 55]]);            // best net = 12 months × 60% = 180,000,000
mkPlan(9102, "طرح سپهر", "پاسارگاد", "300000000", [[18, 56.7]]);           // name already has «طرح»; 170,100,000
mkPlan(9103, "ستاره آبی", "اقتصاد نوین", "200000000", [[24, 55]]);          // 110,000,000
mkPlan(9104, "کیان ۲", "ملی", "400000000", [[24, 53]]);                      // 212,000,000 — digits / ک / ی normalising
mkPlan(9105, "ترنم", "ملت", "100000000", [[12, 63]]);                        // same name as 9101 → skipped (buttons carry the name only)
mkPlan(9106, "بانک ملت لندتک پلاس", "ملت", "250000000", [[24, 60]]);        // forbidden words stripped → «طرح ملت پلاس», 150,000,000
mkPlan(9107, "بدون درصد", "ملت", "300000000", []);                           // no net payout → never offered
mkPlan(9108, "غیرفعال", "ملت", "300000000", [[24, 60]], 0);                  // inactive → never offered
mkPlan(9109, "فقط D3", "ملت", "300000000", [[24, 60]], 1, "D3");            // rank D3 only; the customer is A1 → not offered
mkPlan(9110, "زحل", "ملت", "300000000", [[12, 80], [24, 80]]);               // tie on net → shorter term (12) → 240,000,000

const plansHash = () => createHash("sha256").update(JSON.stringify(queryRows("SELECT * FROM loan_plans ORDER BY id"))).digest("hex");
const hashBefore = plansHash();

const bot = queryRow("SELECT * FROM bale_bots WHERE user_id=8");
assert.ok(bot, "synthetic: bot of user 8 exists in the scratch copy");
let uid = 940000;
const insCust = (name, phone, rank) => execute(
  `INSERT INTO customers(name,first_name,phone,description,created_at,salesperson_id,status,verification_status,credit_rank)
   VALUES(?,?,?,NULL,?,6,'in_progress','verified',?)`, [name, name.split(" ")[0], phone, AT, rank]);
const seedApp = (customerId, planId, daysAgo = 1) => {
  const at = new Date(NOW.getTime() - daysAgo * 86400000).toISOString();
  const cid = execute("INSERT INTO consultation_forms(customer_id,requested_amount,updated_at) VALUES(?,?,?)", [customerId, 0, at]);
  return execute(`INSERT INTO loan_applications(consultation_id,customer_id,plan_ids,plan_id,requested_amount,stage,status,created_at,updated_at)
    VALUES(?,?,?,?,?,'draft','requested',?,?)`, [cid, customerId, JSON.stringify([planId]), planId, 0, at, at]);
};
// popularity (cases in the last 30 days) fixes today's ordering: 9101(9) > 9102(8) > 9103(7) > 9104(6) > 9110(5) > 9106(4) > the rest
const others = [insCust("نمونه یک", "09120009001", "B1"), insCust("نمونه دو", "09120009002", "B1")];
const pop = { 9101: 9, 9102: 8, 9103: 7, 9104: 6, 9110: 5, 9106: 4, 9105: 3, 9107: 2, 9108: 2, 9109: 2 };
for (const [pid, n] of Object.entries(pop)) for (let i = 0; i < n; i++) seedApp(others[i % 2], Number(pid), 1 + (i % 20));

const FORBIDDEN = ["بانک", "لندتک", "بان" + "ك", "لندت" + "ك"];
const noForbidden = (s, what) => { for (const w of FORBIDDEN) assert.ok(!String(s).includes(w), `${what} contains «${w}»`); };
const noLrm = (s) => String(s).replaceAll(LRM, "");

function newScenario(rank = "A1", suffix = "") {
  uid++;
  const custId = insCust("مشتری آزمایشی" + suffix, "0912000" + String(8000 + (uid % 1000)), rank);
  const chatId = String(uid);
  execute("INSERT INTO bale_bot_chats(bot_id,chat_id,first_name,last_name,username,created_at) VALUES(?,?,?,?, 'step3_t', ?)", [bot.id, chatId, "آزمایش", "نمونه", AT]);
  const chat0 = queryRow("SELECT * FROM bale_bot_chats WHERE bot_id=? AND chat_id=?", [bot.id, chatId]);
  executeChanges("UPDATE bale_bot_chats SET customer_id=?, link_method='contact' WHERE id=?", [custId, chat0.id]);
  const chat = queryRow("SELECT * FROM bale_bot_chats WHERE id=?", [chat0.id]);
  const f = cbStartOrResumeFiling(chat, custId, 6, AT);
  executeChanges("UPDATE customer_bale_filings SET step=3, identity_status='ok', credit_status='ok', wait_kind=NULL WHERE id=?", [f.id]);
  const ctx = (text, extra = {}) => ({ chat: { ...chat, owner_id: bot.user_id, customer_id: custId }, bot, customerId: custId, customerName: "آزمایش", text, at: AT, ...extra });
  const outs = () => queryRows("SELECT * FROM bale_bot_messages WHERE chat_row=? AND dir='out' ORDER BY id", [chat.id]);
  const last = () => outs().at(-1);
  const wipe = () => executeChanges("DELETE FROM bale_bot_messages WHERE chat_row=?", [chat.id]);
  const say = async (text, extra) => { wipe(); await cbHandleInbound(ctx(text, extra)); return outs(); };
  return { custId, chat, filingId: f.id, ctx, outs, last, wipe, say, filing: () => queryRow("SELECT * FROM customer_bale_filings WHERE id=?", [f.id]), sys: () => queryRows("SELECT * FROM bale_bot_messages WHERE chat_row=? AND dir='sys' ORDER BY id", [chat.id]) };
}
const rowsOf = (m) => cbReplyMarkup(m.keyboard).keyboard.map((r) => r.map((b) => b.text));

console.log("\n== t1146 step 3 v2 fixture ==\n");

check("flag default OFF (absent) and OFF means off", () => {
  setSetting(STEP3_V2_FLAG, null);
  assert.equal(cbStep3V2On(), false);
  setSetting(STEP3_V2_FLAG, "0"); assert.equal(cbStep3V2On(), false);
  setSetting(STEP3_V2_FLAG, "true"); assert.equal(cbStep3V2On(), false);
});

await checkAsync("flag OFF: classic step 3 exactly as today (text, card, cb_back keyboard, no new state)", async () => {
  setSetting(STEP3_V2_FLAG, null);
  const s = newScenario();
  const out = await s.say(CB_BTNS.resume);
  const classic = cbTop3Plans(s.custId, NOW);
  assert.equal(classic.length, 3);
  const txt = out.map((m) => m.text);
  assert.equal(txt[0].split("\n")[0], noLrm(stepLine(3)).replace(/[0-9]/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[d]));
  assert.ok(txt.some((t) => t.includes(CB_TEXTS.plans)), "classic intro line");
  assert.equal(txt.at(-1), classic.map((p) => p.label).join("\n"), "classic card = today's labels");
  assert.equal(out.at(-1).keyboard, "cb_back");
  assert.ok(!txt.join("\n").includes("مبلغ واریزی به شما"));
  assert.equal(s.filing().plan_state_json ?? null, null);
  // classic pick by label still works and never writes the new columns
  await s.say(classic[0].label);
  const f = s.filing();
  assert.equal(f.plan_id, classic[0].id); assert.equal(f.step, 4); assert.equal(f.plan_term_months ?? null, null);
});

setSetting(STEP3_V2_FLAG, "1");

check("flag ON reads as on", () => assert.equal(cbStep3V2On(), true));

let S;
await checkAsync("list: exact spec format, ≤3 plans, Persian digits with «٬», amounts wrapped in LRM, name prefix once", async () => {
  S = newScenario();
  const out = await S.say(CB_BTNS.resume);
  const m = out.at(-1);
  const expected =
`مرحله ۳ از ۷ — انتخاب طرح
طرح‌های مناسب شما:

۱. طرح ترنم
مبلغ واریزی به شما: ۱۸۰٬۰۰۰٬۰۰۰ تومان
مدت بازپرداخت: ۱۲ ماه

۲. طرح سپهر
مبلغ واریزی به شما: ۱۷۰٬۱۰۰٬۰۰۰ تومان
مدت بازپرداخت: ۱۸ ماه

۳. طرح ستاره آبی
مبلغ واریزی به شما: ۱۱۰٬۰۰۰٬۰۰۰ تومان
مدت بازپرداخت: ۲۴ ماه

یکی از طرح‌ها را از دکمه‌های پایین انتخاب کنید.`;
  assert.equal(noLrm(m.text), expected);
  const amounts = m.text.match(/مبلغ واریزی به شما: (.*?) تومان/g);
  assert.equal(amounts.length, 3);
  for (const a of amounts) assert.match(a, /: \u200E[۰-۹٬]+\u200E تومان$/, "amount wrapped in LRM on both sides: " + a);
  assert.ok(!/[0-9]/.test(m.text), "no Latin digits");
  assert.ok(!m.text.includes("طرح طرح"));
  assert.equal(m.text.split("\n\n").length, 5);
  noForbidden(m.text, "list text");
  for (const w of ["قسط", "سود", "توضیح", "بانک", "لندتک", "٪", "%"]) assert.ok(!m.text.includes(w), "only name, net payout and term are shown: " + w);
});

check("keyboard: one full-width row per plan (name only), two-button row, back row", () => {
  assert.deepEqual(rowsOf(S.last()), [["طرح ترنم"], ["طرح سپهر"], ["طرح ستاره آبی"], ["پیشنهادهای دیگه", "هیچ‌کدوم رو نمی‌خوام"], [CB_TEXTS.backMenu]]);
  const mk = cbReplyMarkup(S.last().keyboard);
  assert.equal(mk.resize_keyboard, true);
  noForbidden(JSON.stringify(mk), "keyboard");
});

check("ordering/eligibility parity with today's step 3 (first three offers = classic top 3)", () => {
  const classic = cbTop3Plans(S.custId, NOW).map((p) => p.id);
  const offers = cbStep3Offers(S.custId, NOW);
  assert.deepEqual(offers.slice(0, 3).map((o) => o.id), classic);
  assert.ok(!offers.some((o) => [9105, 9107, 9108, 9109].includes(o.id)), "dup name / no net / inactive / other rank never offered");
  assert.deepEqual(offers.map((o) => o.id), [9101, 9102, 9103, 9104, 9110, 9106]);
});

await checkAsync("«پیشنهادهای دیگه»: next 3 in the same format, then the rest, then the end message with only none/back", async () => {
  let out = await S.say("پیشنهادهای دیگه");
  let m = out.at(-1);
  const t = noLrm(m.text);
  assert.ok(t.startsWith("مرحله ۳ از ۷ — انتخاب طرح\nطرح‌های مناسب شما:\n\n۱. طرح کیان ۲\nمبلغ واریزی به شما: ۲۱۲٬۰۰۰٬۰۰۰ تومان\nمدت بازپرداخت: ۲۴ ماه\n\n۲. طرح زحل\nمبلغ واریزی به شما: ۲۴۰٬۰۰۰٬۰۰۰ تومان\nمدت بازپرداخت: ۱۲ ماه\n\n۳. طرح ملت پلاس\nمبلغ واریزی به شما: ۱۵۰٬۰۰۰٬۰۰۰ تومان\nمدت بازپرداخت: ۲۴ ماه\n\n"), t);
  noForbidden(m.text, "page 2");
  assert.deepEqual(rowsOf(m), [["طرح کیان ۲"], ["طرح زحل"], ["طرح ملت پلاس"], ["پیشنهادهای دیگه", "هیچ‌کدوم رو نمی‌خوام"], [CB_TEXTS.backMenu]]);
  out = await S.say("پیشنهادهای دیگه");
  m = out.at(-1);
  assert.equal(out.length, 1);
  assert.equal(m.text, "فعلاً طرح دیگری برای شما نداریم.");
  assert.deepEqual(rowsOf(m), [["هیچ‌کدوم رو نمی‌خوام"], [CB_TEXTS.backMenu]]);
  // still at the end: another «more» repeats the end message, a plan name is no longer a selection
  out = await S.say("پیشنهادهای دیگه"); assert.equal(out.at(-1).text, "فعلاً طرح دیگری برای شما نداریم.");
  out = await S.say("طرح ترنم"); assert.equal(out.at(-1).text, "لطفاً یکی از دکمه‌ها را بزنید");
  assert.deepEqual(rowsOf(out.at(-1)), [["هیچ‌کدوم رو نمی‌خوام"], [CB_TEXTS.backMenu]]);
  assert.equal(S.filing().plan_id, null);
});

await checkAsync("«هیچ‌کدوم رو نمی‌خوام»: reply text, main-menu keyboard, «طرح رد شد» event for the expert, request NOT closed", async () => {
  const s = newScenario(); await s.say(CB_BTNS.resume);
  const appsBefore = queryRows("SELECT id,stage,status,deleted_at FROM loan_applications WHERE customer_id=?", [s.custId]);
  const tasksBefore = queryRow("SELECT COUNT(*) n FROM customer_bale_tasks WHERE customer_id=?", [s.custId]).n;
  const out = await s.say("هیچ‌کدوم رو نمی‌خوام");
  assert.equal(out.length, 1);
  assert.equal(out[0].text, "باشه، طرحی انتخاب نشد. هر وقت خواستید از منو «طرح‌ها» را بزنید.");
  assert.equal(out[0].keyboard, "cb_menu");
  assert.deepEqual(rowsOf(out[0]).flat(), [CB_TEXTS.menuTrack, CB_TEXTS.menuApply, CB_TEXTS.menuAi, CB_TEXTS.menuExpert]);
  const ev = s.sys();
  assert.equal(ev.length, 1); assert.equal(ev[0].text, "طرح رد شد"); assert.equal(ev[0].dir, "sys"); assert.equal(ev[0].status, "sent");
  const f = s.filing();
  assert.equal(f.cancelled, 0, "filing not cancelled"); assert.equal(f.step, 3); assert.equal(f.plan_id, null);
  assert.deepEqual(queryRows("SELECT id,stage,status,deleted_at FROM loan_applications WHERE customer_id=?", [s.custId]), appsBefore, "no case closed or changed");
  assert.equal(queryRow("SELECT COUNT(*) n FROM customer_bale_tasks WHERE customer_id=?", [s.custId]).n, tasksBefore);
  // the request is still resumable: «ثبت درخواست» / «ادامه» shows the list again from page 1
  const again = await s.say(CB_BTNS.resume);
  assert.ok(noLrm(again.at(-1).text).startsWith("مرحله ۳ از ۷ — انتخاب طرح\nطرح‌های مناسب شما:\n\n۱. طرح ترنم"));
});

await checkAsync("plan button: selection recorded → step 4 with «طرح … انتخاب شد: … تومان، … ماه»", async () => {
  const s = newScenario(); await s.say(CB_BTNS.resume);
  const out = await s.say("طرح ترنم");
  assert.equal(noLrm(out[0].text), "طرح ترنم انتخاب شد: ۱۸۰٬۰۰۰٬۰۰۰ تومان، ۱۲ ماه");
  assert.ok(out[0].text.includes(LRM + "۱۸۰٬۰۰۰٬۰۰۰" + LRM));
  assert.ok(out[1].text.startsWith("مرحله ۴ از ۷"), "then the step-4 prompt: " + out[1].text);
  const f = s.filing();
  assert.equal(f.plan_id, 9101); assert.equal(f.step, 4); assert.equal(f.plan_term_months, 12); assert.equal(f.plan_state_json, null); assert.equal(f.cancelled, 0);
  noForbidden(out.map((m) => m.text).join("\n"), "selection texts");
  // the case made from this filing carries exactly the chosen term
  const appId = cbCreateApplicationFromFiling(cbActiveFiling(s.chat.id), AT);
  const app = queryRow("SELECT duration_months, requested_duration_months FROM loan_applications WHERE id=?", [appId]);
  assert.equal(Number(app.duration_months), 12); assert.equal(Number(app.requested_duration_months), 12);
});

await checkAsync("selection from page 2 (button) works and uses that page's plan", async () => {
  const s = newScenario(); await s.say(CB_BTNS.resume); await s.say("پیشنهادهای دیگه");
  const out = await s.say("طرح زحل");
  assert.equal(noLrm(out[0].text), "طرح زحل انتخاب شد: ۲۴۰٬۰۰۰٬۰۰۰ تومان، ۱۲ ماه");
  assert.equal(s.filing().plan_id, 9110);
});

await checkAsync("typed text: with/without «طرح», ZWNJ, extra spaces, Arabic ي/ك, Persian/Arabic digits → that selection", async () => {
  const cases = [
    ["ترنم", 9101], ["طرح ترنم", 9101], ["طرح‌ترنم", 9101], ["  طرح   ترنم  ", 9101], ["سپهر", 9102], ["طرح سپهر", 9102],
    ["ستاره آبی", 9103], ["ستاره‌آبی", 9103], ["طرح ستاره آبي", 9103], ["ستاره آبی".replace("ی", "ي"), 9103],
  ];
  for (const [typed, id] of cases) {
    const s = newScenario(); await s.say(CB_BTNS.resume);
    await s.say(typed);
    assert.equal(s.filing().plan_id, id, `typed «${typed}»`);
  }
  // page 2: digits + Arabic kaf/yeh
  for (const typed of ["کیان ۲", "كيان ۲", "طرح كيان 2", "كيان ٢", "طرح‌کیان‌۲"]) {
    const s = newScenario(); await s.say(CB_BTNS.resume); await s.say("پیشنهادهای دیگه");
    await s.say(typed);
    assert.equal(s.filing().plan_id, 9104, `typed «${typed}»`);
  }
  // a plan that is not on the shown page is not a selection
  const s = newScenario(); await s.say(CB_BTNS.resume);
  const out = await s.say("زحل");
  assert.equal(out.at(-1).text, "لطفاً یکی از دکمه‌ها را بزنید"); assert.equal(s.filing().plan_id, null);
  // typed button names with Arabic letters / ZWNJ variants
  const t2 = newScenario(); await t2.say(CB_BTNS.resume);
  const more = await t2.say("پیشنهادهای دیگه".replace("ی", "ي"));
  assert.ok(noLrm(more.at(-1).text).includes("طرح کیان ۲"));
  const none = await t2.say("هیچ کدوم رو نمیخوام".replace("ی", "ي"));
  assert.equal(none.at(-1).text, "باشه، طرحی انتخاب نشد. هر وقت خواستید از منو «طرح‌ها» را بزنید.");
});

await checkAsync("other text → «لطفاً یکی از دکمه‌ها را بزنید» with the same keyboard; state and plan untouched", async () => {
  const s = newScenario(); await s.say(CB_BTNS.resume);
  for (const junk of ["سلام", "۱", "نمیدونم", "طرح"]) {
    const out = await s.say(junk);
    assert.equal(out.length, 1); assert.equal(out[0].text, "لطفاً یکی از دکمه‌ها را بزنید");
    assert.deepEqual(rowsOf(out[0]), [["طرح ترنم"], ["طرح سپهر"], ["طرح ستاره آبی"], ["پیشنهادهای دیگه", "هیچ‌کدوم رو نمی‌خوام"], [CB_TEXTS.backMenu]]);
  }
  const f = s.filing(); assert.equal(f.plan_id, null); assert.equal(f.step, 3);
});

await checkAsync("«بازگشت به منو» still returns to the main menu and keeps the request open", async () => {
  const s = newScenario(); await s.say(CB_BTNS.resume);
  const out = await s.say(CB_TEXTS.backMenu);
  assert.equal(out.at(-1).keyboard, "cb_menu");
  assert.equal(s.filing().cancelled, 0);
});

await checkAsync("no eligible plan at all: the «no more» text with reject/back only", async () => {
  const s = newScenario();
  const saved = queryRows("SELECT id,active FROM loan_plans");
  executeChanges("UPDATE loan_plans SET active=0");
  try {
    const out = await s.say(CB_BTNS.resume);
    assert.equal(out.at(-1).text, "فعلاً طرح دیگری برای شما نداریم.");
    assert.deepEqual(rowsOf(out.at(-1)), [["هیچ‌کدوم رو نمی‌خوام"], [CB_TEXTS.backMenu]]);
  } finally { for (const r of saved) executeChanges("UPDATE loan_plans SET active=? WHERE id=?", [r.active, r.id]); }
});

check("helpers: amount format, name prefix, forbidden words, normaliser", () => {
  assert.equal(step3FormatToman("170000000"), "۱۷۰٬۰۰۰٬۰۰۰");
  assert.equal(step3FormatToman("999"), "۹۹۹");
  assert.equal(step3PlanName("ترنم"), "طرح ترنم");
  assert.equal(step3PlanName("طرح ترنم"), "طرح ترنم");
  assert.equal(step3PlanName("طرح‌ترنم"), "طرح‌ترنم");
  assert.equal(step3PlanName("لندتک / اقتصاد نوین"), "طرح اقتصاد نوین");
  assert.equal(step3PlanName("بانک ملت"), "طرح ملت");
  assert.equal(step3PlanName("لندتک"), null);
  assert.equal(step3PlanName(""), null);
  assert.equal(step3Normalize("طرح‌ كيان ۲"), "طرحکیان2");
  for (const o of cbStep3Offers(S.custId, NOW)) { noForbidden(o.label, "offer label"); assert.ok(/^طرح(\s|\u200c)/.test(o.label)); assert.ok(!/^طرح(\s|\u200c)+طرح/.test(o.label)); }
});

check("net payout = principal × depositPercent, per plan term (never the nominal principal)", () => {
  const byId = Object.fromEntries(cbStep3Offers(S.custId, NOW).map((o) => [o.id, o]));
  assert.equal(byId[9101].payout, "180000000"); assert.equal(byId[9101].months, 12);
  assert.equal(byId[9102].payout, "170100000"); assert.equal(byId[9103].payout, "110000000");
  assert.equal(byId[9110].payout, "240000000"); assert.equal(byId[9110].months, 12);
  for (const o of Object.values(byId)) { const p = queryRow("SELECT principal_amount FROM loan_plans WHERE id=?", [o.id]); assert.notEqual(o.payout, String(p.principal_amount)); }
});

check("no loan_plans row was written, and nothing reached Bale / the network", () => {
  assert.equal(plansHash(), hashBefore);
  assert.equal(baleCalls.length, 0);
  const sent = queryRow("SELECT COUNT(*) n FROM bale_bot_messages WHERE dir='out' AND created_at>=? AND status NOT IN ('sending','failed')", [AT]).n;
  assert.equal(sent, 0, "no message from this run was marked sent");
});

// Preview data for the rendered 390 shots: the real texts + reply keyboards the bot queued for these synthetic conversations.
if (process.env.T1146_OUT) {
  const view = (out) => out.map((m) => ({ text: noLrm(m.text), kb: m.keyboard ? cbReplyMarkup(m.keyboard)?.keyboard.map((r) => r.map((b) => b.text)) ?? null : null }));
  const shots = {};
  { const s = newScenario(); shots.a = { user: CB_BTNS.resume, bot: view(await s.say(CB_BTNS.resume)) }; }
  { const s = newScenario(); await s.say(CB_BTNS.resume); await s.say("پیشنهادهای دیگه"); shots.b = { user: "پیشنهادهای دیگه", bot: view(await s.say("پیشنهادهای دیگه")) }; }
  { const s = newScenario(); await s.say(CB_BTNS.resume); shots.c = { user: "هیچ‌کدوم رو نمی‌خوام", bot: view(await s.say("هیچ‌کدوم رو نمی‌خوام")) }; }
  writeFileSync(process.env.T1146_OUT, JSON.stringify(shots, null, 1));
}
globalThis.fetch = realFetch;
console.log(failures.length ? `\nFAILED: ${failures.length}\n - ${failures.join("\n - ")}` : "\nALL PASS");
process.exitCode = failures.length ? 1 : 0;
