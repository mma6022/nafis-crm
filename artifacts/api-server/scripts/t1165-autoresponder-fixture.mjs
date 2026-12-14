// t1165: Bale customer bot auto-responder — (1) step 3 never shows an empty plan list (unreadable rating / no matching plan → message + «گفتگو با کارشناس»),
// (2) a message that fits no option of the step is asked about ONCE («ادامه با کارشناس / مشاور» vs «ادامه ثبت درخواست»), an expert's own message or the customer choosing
// the expert pauses the step questions. Scratch copy of a masked DB + synthetic plans/customers only; every HTTP call fails the run; nothing is sent.
import assert from "node:assert/strict";
import { queryRow, queryRows, execute, executeChanges } from "../src/lib/crm-db.ts";
import { ensureBaleBotSchema, setBaleBotFetch } from "../src/lib/bale-bot.ts";
import { ensureBaleContactSchema } from "../src/lib/bale-contact.ts";
import {
  CB_TEXTS, CB_BTNS, CB_IDENTITY_STEPS_FLAG, ensureCustomerBaleSchema, cbSetFlag, cbHandleInbound, cbActiveFiling, cbReplyMarkup, cbStartOrResumeFiling,
  cbCustomerRank, cbStep3Block, cbFilingView, stepLine,
} from "../src/lib/customer-bale.ts";
import { STEP3_V2_FLAG, STEP3_V2_TEXTS } from "../src/lib/bale-step3-plans.ts";

const DB = process.env.CRM_DATABASE_PATH;
if (!DB || DB.startsWith("/var/lib/nafisvam")) throw new Error("scratch CRM_DATABASE_PATH required (never live)");
process.env.BALE_BOT_WORKER = "0";

const failures = [];
const checkAsync = async (name, fn) => { try { await fn(); console.log("  ok ", name); } catch (e) { failures.push(name); console.error("  FAIL", name, e?.message ?? e); } };

const netCalls = [];
setBaleBotFetch(async (url) => { netCalls.push(String(url)); throw new Error("fixture must never reach Bale"); });
globalThis.fetch = async (url) => { netCalls.push(String(url)); throw new Error("no network in fixture: " + String(url)); };

ensureBaleBotSchema(); ensureBaleContactSchema(); ensureCustomerBaleSchema();
const NOW = new Date();
const AT = NOW.toISOString();
const setSetting = (key, value) => execute("INSERT INTO call_queue_settings(key,value,updated_by,updated_at) VALUES(?,?,NULL,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at", [key, value, AT]);
cbSetFlag("tracking", true, AT); cbSetFlag("ai", false, AT); cbSetFlag("filing", true, AT);
setSetting(CB_IDENTITY_STEPS_FLAG, "1");

executeChanges("UPDATE loan_plans SET active=0");
const terms = JSON.stringify([{ installments: 24, prepaymentPercent: 0, deductionPercent: 20, depositPercent: 60 }]);
for (const id of [9201, 9202]) { executeChanges("DELETE FROM loan_plans WHERE id=?", [id]); executeChanges("DELETE FROM loan_plan_conditions WHERE plan_id=?", [id]); }
const mkPlan = (id, name, ranks) => {
  execute("INSERT INTO loan_plans(id,name,bank_name,principal_amount,installments,installment_terms,active,created_at) VALUES(?,?,?,?,?,?,1,?)", [id, name, "ملت", "300000000", "24", terms, AT]);
  if (ranks) execute("INSERT INTO loan_plan_conditions(plan_id,customer_ranks) VALUES(?,?)", [id, ranks]);
};
mkPlan(9201, "ترنم", '["A1","A2","A3","B1","B2","B3","C1","C2","C3"]');
mkPlan(9202, "سپهر", '["A1","A2","A3","B1","B2","B3","C1","C2","C3"]');
const bot = queryRow("SELECT * FROM bale_bots WHERE user_id=8");
assert.ok(bot, "synthetic: bot of user 8 exists in the scratch copy");
const seeder = execute("INSERT INTO customers(name,first_name,phone,created_at,salesperson_id,status,verification_status,credit_rank) VALUES('نمونه','نمونه','09120009999',?,6,'in_progress','verified','B1')", [AT]);
for (const pid of [9201, 9202]) for (let i = 0; i < 3; i++) {
  const cid = execute("INSERT INTO consultation_forms(customer_id,requested_amount,updated_at) VALUES(?,?,?)", [seeder, 0, AT]);
  execute("INSERT INTO loan_applications(consultation_id,customer_id,plan_ids,plan_id,requested_amount,stage,status,created_at,updated_at) VALUES(?,?,?,?,?,'draft','requested',?,?)", [cid, seeder, JSON.stringify([pid]), pid, 0, AT, AT]);
}

let uid = 960000;
/** a customer + chat + filing set to the given wizard state. rank goes to credit_rank (null / «unknown» / grade); grade2 to credit_grade. */
function scenario({ rank = "B1", grade2 = null, step = 3, wait = null, identity = "ok", credit = "ok", planId = null } = {}) {
  uid++;
  const custId = execute("INSERT INTO customers(name,first_name,phone,created_at,salesperson_id,status,verification_status,credit_rank,credit_grade) VALUES(?,?,?,?,6,'in_progress','verified',?,?)",
    ["مشتری آزمایشی", "آزمایش", "0912000" + String(7000 + (uid % 1000)), AT, rank, grade2]);
  execute("INSERT INTO bale_bot_chats(bot_id,chat_id,first_name,last_name,username,created_at) VALUES(?,?,?,?, 't1165', ?)", [bot.id, String(uid), "آزمایش", "نمونه", AT]);
  const chat0 = queryRow("SELECT * FROM bale_bot_chats WHERE bot_id=? AND chat_id=?", [bot.id, String(uid)]);
  executeChanges("UPDATE bale_bot_chats SET customer_id=?, link_method='contact' WHERE id=?", [custId, chat0.id]);
  const chat = queryRow("SELECT * FROM bale_bot_chats WHERE id=?", [chat0.id]);
  const f = cbStartOrResumeFiling(chat, custId, 6, AT);
  executeChanges("UPDATE customer_bale_filings SET step=?, identity_status=?, credit_status=?, wait_kind=?, plan_id=? WHERE id=?", [step, identity, credit, wait, planId, f.id]);
  const ctx = (text, extra = {}) => ({ chat: { ...chat, owner_id: bot.user_id, customer_id: custId }, bot, customerId: custId, customerName: "آزمایش", text, at: AT, ...extra });
  const maxId = () => queryRow("SELECT COALESCE(MAX(id),0) m FROM bale_bot_messages WHERE chat_row=?", [chat.id]).m;
  /** the bot's new outgoing rows caused by this one customer message */
  const say = async (text, extra) => { const m = maxId(); await cbHandleInbound(ctx(text, extra)); return queryRows("SELECT * FROM bale_bot_messages WHERE chat_row=? AND id>? AND dir='out' ORDER BY id", [chat.id, m]); };
  const expertSays = (text, createdAt = AT) => execute("INSERT INTO bale_bot_messages(chat_row,dir,kind,text,status,author_user_id,created_at) VALUES(?,'out','text',?,'sent',6,?)", [chat.id, text, createdAt]);
  const filing = () => queryRow("SELECT * FROM customer_bale_filings WHERE id=?", [f.id]);
  const tasks = () => queryRows("SELECT * FROM customer_bale_tasks WHERE chat_row=? ORDER BY id", [chat.id]);
  return { custId, chat, filingId: f.id, say, expertSays, filing, tasks, ctx };
}
const rowsOf = (m) => cbReplyMarkup(m.keyboard).keyboard.map((r) => r.map((b) => b.text));
const flat = (m) => rowsOf(m).flat();
const joined = (outs) => outs.map((m) => m.text).join("\n---\n");
const PLAN_WORDS = ["مبلغ واریزی", "طرح ترنم", "طرح سپهر", "تا سه طرح", STEP3_V2_TEXTS.heading];

console.log("\n== t1165 auto-responder fixture ==\n");

for (const v2 of [false, true]) {
  setSetting(STEP3_V2_FLAG, v2 ? "1" : "0");
  const tag = v2 ? "v2" : "classic";

  await checkAsync("[" + tag + "] rank «unknown» (the live bug): message + «گفتگو با کارشناس», never an empty plan list", async () => {
    const s = scenario({ rank: "unknown" });
    assert.equal(cbCustomerRank(s.custId), null);
    assert.equal(cbStep3Block(s.custId), "norank");
    const out = await s.say(CB_BTNS.resume);
    assert.equal(out.length, 1, joined(out));
    assert.ok(out[0].text.startsWith(stepLine(3).replace(/[0-9]/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[d])));
    assert.ok(out[0].text.includes("رتبه‌ی اعتباری شما خوانده نشد"));
    assert.ok(out[0].text.includes("با مشاور صحبت کنید"));
    for (const w of PLAN_WORDS) assert.ok(!out[0].text.includes(w), "no plan list: " + w);
    assert.equal(out[0].keyboard, "cb_noplans");
    assert.ok(flat(out[0]).includes(CB_BTNS.expert), "button «گفتگو با کارشناس»");
    assert.equal(out[0].author_user_id ?? null, null);
  });

  await checkAsync("[" + tag + "] rank missing everywhere / garbage in the first column but a real grade in the next → readable one wins", async () => {
    const a = scenario({ rank: null });
    assert.equal(cbStep3Block(a.custId), "norank");
    const b = scenario({ rank: "نامشخص", grade2: "c2" });
    assert.equal(cbCustomerRank(b.custId), "C2");
    assert.equal(cbStep3Block(b.custId), null);
    const out = await b.say(CB_BTNS.resume);
    assert.ok(PLAN_WORDS.some((w) => joined(out).includes(w)), "plans are shown");
  });

  await checkAsync("[" + tag + "] rating read but no active plan matches → «طرحی پیدا نشد» + expert button (not an empty list)", async () => {
    const s = scenario({ rank: "E3" });
    assert.equal(cbStep3Block(s.custId), "noplans");
    const out = await s.say(CB_BTNS.resume);
    assert.equal(out.length, 1);
    assert.ok(out[0].text.includes("فعلاً طرحی پیدا نشد که با رتبه‌ی اعتباری شما بخواند"));
    assert.ok(!out[0].text.includes("خوانده نشد"), "does not claim the rating was unreadable");
    assert.ok(flat(out[0]).includes(CB_BTNS.expert));
  });

  await checkAsync("[" + tag + "] readable rank with plans: list unchanged (regression)", async () => {
    const s = scenario({ rank: "B1" });
    const out = await s.say(CB_BTNS.resume);
    assert.ok(joined(out).includes("ترنم"), joined(out));
    assert.ok(!joined(out).includes("خوانده نشد"));
  });

  await checkAsync("[" + tag + "] «گفتگو با کارشناس» from the blocked step: same talk_expert task + owner as the existing handoff, flow paused, no more step questions", async () => {
    const s = scenario({ rank: "unknown" });
    await s.say(CB_BTNS.resume);
    const out = await s.say(CB_BTNS.expert);
    assert.equal(out.length, 1);
    assert.equal(out[0].text, CB_TEXTS.talkExpertPaused);
    assert.deepEqual(rowsOf(out[0]), [[CB_BTNS.continueApply], [CB_TEXTS.backMenu]]);
    const t = s.tasks().filter((x) => x.kind === "talk_expert");
    assert.equal(t.length, 1); assert.equal(t[0].status, "open"); assert.equal(t[0].owner_id, 8); assert.equal(t[0].filing_id, s.filingId);
    assert.ok(t[0].detail.includes("رتبه‌ی اعتباری خوانده نشد"));
    assert.ok(s.filing().flow_pause_at);
    assert.equal(cbFilingView(s.chat.id).flowPaused, true);
    for (const txt of ["سلام", "کی جواب میدید؟", "طرح ترنم", "۱۲۳۴۵۶"]) assert.equal((await s.say(txt)).length, 0, "silent for «" + txt + "»");
    assert.equal(s.tasks().filter((x) => x.kind === "talk_expert").length, 1, "no extra tasks");
  });

  await checkAsync("[" + tag + "] «ادامه ثبت درخواست» resumes from the same step; «بررسی دوباره» re-reads the rating", async () => {
    const s = scenario({ rank: "unknown" });
    await s.say(CB_BTNS.expert);
    let out = await s.say(CB_BTNS.continueApply);
    assert.equal(s.filing().flow_pause_at, null);
    assert.equal(out[0].text, CB_TEXTS.flowResumed);
    assert.ok(out.at(-1).text.includes("رتبه‌ی اعتباری شما خوانده نشد"), "still blocked: the same honest message");
    out = await s.say(CB_BTNS.recheck);
    assert.equal(out.length, 1); assert.ok(out[0].text.includes("خوانده نشد"));
    executeChanges("UPDATE customers SET credit_rank='B1' WHERE id=?", [s.custId]);
    out = await s.say(CB_BTNS.recheck);
    assert.ok(PLAN_WORDS.some((w) => joined(out).includes(w)) && !joined(out).includes("خوانده نشد"), "the list appears once the rating is readable: " + joined(out));
  });

  await checkAsync("[" + tag + "] blocked step: any other text → asked ONCE (expert / continue), then silent", async () => {
    const s = scenario({ rank: "unknown" });
    await s.say(CB_BTNS.resume);
    const o1 = await s.say("کدوم طرح؟");
    assert.equal(o1.length, 1); assert.equal(o1[0].text, CB_TEXTS.unrelatedAsk);
    assert.deepEqual(rowsOf(o1[0]), [[CB_BTNS.expertChoice], [CB_BTNS.continueApply], [CB_TEXTS.backMenu]]);
    for (const txt of ["کدوم طرح؟", "سلام", "کسی هست؟", "طرح ترنم"]) assert.equal((await s.say(txt)).length, 0, txt);
  });
}
setSetting(STEP3_V2_FLAG, "1");

/* ---- the step-by-step «first unrelated text → one question; then quiet» for every step 1–7 ---- */
const STEPS = [
  ["1 identity (national id)", { step: 1, identity: null, credit: null }, "سلام"],
  ["1 identity (birth date)", { step: 1, identity: null, credit: null }, "یه سؤال دارم"],
  ["2 credit consent", { step: 2, credit: null }, "کی استعلام تموم میشه؟"],
  ["2 credit otp", { step: 2, credit: null, wait: "credit_otp" }, "پیامک نیومده"],
  ["3 plans (v2 list)", { step: 3, rank: "B1" }, "کدوم بهتره؟"],
  ["4 documents", { step: 4, planId: 9201 }, "مدارک رو بعدا میفرستم"],
  ["5 review", { step: 5, planId: 9201 }, "یه چیزی یادم رفت"],
];
for (const [name, init, junk] of STEPS) {
  await checkAsync("step " + name + ": first unrelated text → ONE question; repeats are silent; a related input clears it", async () => {
    const s = scenario(init);
    if (init.step === 3) await s.say(CB_BTNS.resume); // the plan list (with its state) was shown before the customer says something else
    if (name.includes("birth")) executeChanges("UPDATE customer_bale_filings SET identity_draft_json=? WHERE id=?", [JSON.stringify({ nid: "0012345678", sub: "birth" }), s.filingId]);
    if (name.includes("otp")) executeChanges("UPDATE customer_bale_filings SET credit_draft_json=? WHERE id=?", [JSON.stringify({ nid: "0012345678" }), s.filingId]);
    const o1 = await s.say(junk);
    assert.equal(o1.length, 1, name + ": " + joined(o1));
    assert.equal(o1[0].text, CB_TEXTS.unrelatedAsk);
    assert.ok(s.filing().offer_asked_at);
    for (let i = 0; i < 4; i++) assert.equal((await s.say(junk)).length, 0, "no repeat #" + i);
    assert.equal((await s.say("")).length, 0, "voice / file with no text is also quiet after the question");
    // the customer answers the step for real → the question state is cleared
    const real = name.startsWith("1") ? "۰۰۱۲۳۴۵۶۷۸" : name.startsWith("2 credit otp") ? "123456" : name.startsWith("2") ? CB_BTNS.editNid : name.startsWith("3") ? STEP3_V2_TEXTS.btnMore : name.startsWith("4") ? CB_BTNS.sendPhoto : CB_BTNS.cancel;
    if (!name.startsWith("5")) { await s.say(real, name.startsWith("4") ? { hasPhoto: true } : undefined); assert.equal(s.filing().offer_asked_at ?? null, null, "cleared by a related input"); }
  });
}

await checkAsync("choosing «ادامه با کارشناس / مشاور»: handoff task (same as «گفتگو با کارشناس»), flow paused, then quiet; only «ادامه ثبت درخواست» restarts it", async () => {
  const s = scenario({ step: 4, planId: 9201 });
  await s.say("سلام");
  const out = await s.say(CB_BTNS.expertChoice);
  assert.equal(out.length, 1); assert.equal(out[0].text, CB_TEXTS.talkExpertPaused);
  const t = s.tasks().filter((x) => x.kind === "talk_expert");
  assert.equal(t.length, 1); assert.equal(t[0].owner_id, 8);
  assert.ok(s.filing().flow_pause_at); assert.equal(s.filing().offer_asked_at ?? null, null);
  for (const txt of ["ممنون", "عکس بفرستم؟", "۱۲۳"]) assert.equal((await s.say(txt)).length, 0);
  assert.equal((await s.say("", { hasPhoto: true })).length, 0, "a photo while paused is left to the expert");
  const back = await s.say(CB_BTNS.continueApply);
  assert.equal(back[0].text, CB_TEXTS.flowResumed);
  assert.ok(back.at(-1).text.includes("مرحله ۴ از ۷"), "the current step is asked again once");
  assert.equal(s.filing().flow_pause_at ?? null, null);
  assert.equal((await s.say("سلام دوباره")).length, 1, "a new unrelated text after resuming gets its one question again");
});

await checkAsync("the pause ends by itself after 48 hours (an old pause never silences the bot forever)", async () => {
  const s = scenario({ step: 5, planId: 9201 });
  await s.say(CB_BTNS.expert);
  executeChanges("UPDATE customer_bale_filings SET flow_pause_at=? WHERE id=?", [new Date(NOW.getTime() - 49 * 3600e3).toISOString(), s.filingId]);
  const out = await s.say("سلام");
  assert.equal(out.length, 1); assert.equal(out[0].text, CB_TEXTS.unrelatedAsk);
});

await checkAsync("an expert wrote in the chat: unrelated text gets NO step question and no choice, at every interactive step", async () => {
  for (const init of [{ step: 1, identity: null, credit: null }, { step: 2, credit: null }, { step: 3, rank: "B1" }, { step: 3, rank: "unknown" }, { step: 4, planId: 9201 }, { step: 5, planId: 9201 }]) {
    const s = scenario(init);
    if (init.step === 3) await s.say(CB_BTNS.resume);
    s.expertSays("سلام، من کارشناس شما هستم. چه کمکی می‌خواهید؟");
    for (const txt of ["سلام آقای ...", "ممنون", "اون طرح چقدره؟"]) assert.equal((await s.say(txt)).length, 0, JSON.stringify(init) + " " + txt);
    assert.equal(s.filing().offer_asked_at ?? null, null);
  }
});

await checkAsync("expert active + a real answer for the step still works; an expert message older than 24 h no longer silences the bot", async () => {
  const s = scenario({ step: 5, planId: 9201 });
  s.expertSays("شما مدارک را دیدید؟");
  assert.ok((await s.say(CB_BTNS.confirm)).length >= 1, "«تأیید و ادامه» is processed");
  assert.equal(s.filing().step, 6);
  const s2 = scenario({ step: 3, rank: "B1" });
  await s2.say(CB_BTNS.resume);
  s2.expertSays("سلام", new Date(NOW.getTime() - 30 * 3600e3).toISOString());
  const out = await s2.say("سلام");
  assert.equal(out.length, 1); assert.equal(out[0].text, CB_TEXTS.unrelatedAsk);
  // the bot's own question is now the latest message → the expert is no longer "the latest voice", but the question is not repeated
  assert.equal((await s2.say("سلام")).length, 0);
});

await checkAsync("waits for an expert (identity / docs / fee / admin / sign): free text never re-asks more than the t991 once-per-prompt rule", async () => {
  for (const [wait, step] of [["identity", 1], ["docs", 5], ["fee", 6], ["admin", 6], ["sign", 7]]) {
    const s = scenario({ step, wait, identity: wait === "identity" ? "wait" : "ok", credit: wait === "identity" ? null : "ok", planId: 9201 });
    const first = await s.say("سلام");
    const next = [];
    for (let i = 0; i < 4; i++) next.push(...(await s.say("سلام " + i)));
    assert.ok(first.length <= 3, wait + " first");
    assert.equal(next.length, 0, wait + ": no repetition (" + next.map((m) => m.text.slice(0, 30)).join("|") + ")");
  }
});

await checkAsync("OTP wait: non-digit chatter is never sent to the provider nor answered with the format hint again and again", async () => {
  const s = scenario({ step: 2, credit: null, wait: "credit_otp" });
  executeChanges("UPDATE customer_bale_filings SET credit_draft_json=? WHERE id=?", [JSON.stringify({ nid: "0012345678" }), s.filingId]);
  let validated = 0;
  const extra = { creditValidateFn: async () => { validated++; return "wrong"; } };
  const o = [];
  for (const txt of ["پیامک نیومده", "کجاست؟", "ثبت کد"]) o.push(await s.say(txt, extra));
  assert.equal(o[0].length, 1); assert.equal(o[0][0].text, CB_TEXTS.unrelatedAsk);
  assert.equal(o[1].length + o[2].length, 0);
  assert.equal(validated, 0);
});

await checkAsync("zero real sends: every outgoing row is only queued (status sending / sent by an expert row), no network call at all", async () => {
  assert.equal(netCalls.length, 0, netCalls.join(","));
  const sent = queryRows("SELECT id FROM bale_bot_messages WHERE dir='out' AND author_user_id IS NULL AND status NOT IN ('sending') AND chat_row IN (SELECT id FROM bale_bot_chats WHERE username='t1165')");
  assert.equal(sent.length, 0);
});

console.log(failures.length ? "\nFAILED " + failures.join(", ") : "\nALL OK");
process.exit(failures.length ? 1 : 0);
