// t1068: Bale customer bot credit step «اعتبارسنجی»: Shahkar (national ID ↔ mobile) FIRST, a clear mismatch message with edit options, then the OTP.
// Empty scratch DB (run-customer-bale-credit-fixture.sh). Shahkar / ICS24 / Bale are all mocked; any other host fails the run. Zero real sends.
import assert from "node:assert/strict";
import { queryRow, queryRows, execute, executeChanges } from "../src/lib/crm-db.ts";
import { ensureBaleBotSchema, _resetSchemaFlagForTests, setBaleBotFetch } from "../src/lib/bale-bot.ts";
import { ensureBaleContactSchema, _resetBcSchemaFlagForTests } from "../src/lib/bale-contact.ts";
import {
  CB_TEXTS, CB_BTNS, ensureCustomerBaleSchema, _resetCustomerBaleSchemaFlag, cbSetFlag, cbSetSetting,
  cbHandleInbound, cbStartOrResumeFiling, cbActiveFiling, cbReplyMarkup, cbMaskMobile, stepLine,
  ensureSharedCustomerBot, cbSharedBot, CB_SHAHKAR_MAX, CB_OTP_RESEND_COOLDOWN_MS, CB_IDENTITY_STEPS_FLAG,
} from "../src/lib/customer-bale.ts";
import { cbRunShahkar, cbStartCredit, cbValidateCredit, cbResendCredit, cbMakeCreditFns } from "../src/lib/customer-bale-credit.ts";
import { validNationalChecksum, extractIdentity } from "../src/lib/bale-identity-parse.ts";

process.env.BALE_BOT_WORKER = "0";
const failures = [];
const checkAsync = async (name, fn) => {
  try { await fn(); console.log("  ok ", name); } catch (e) { failures.push(name); console.error("  FAIL", name, e?.message ?? e); }
};

/* ---- mocks: the ONLY hosts that may be called ---- */
process.env.SAPI_API_BASE_URL = "https://sapi.mock.invalid";
process.env.SAPI_API_TOKEN = "mock-token";
process.env.ICS24_BASE_URL = "https://ics24.mock.invalid";
process.env.ICS24_USERNAME = "mock-user";
process.env.ICS24_PASSWORD = "mock-pass";
delete process.env.ICS24_BRIDGE_URL; delete process.env.SAPI_RELAY_URL;
const calls = []; // { host, path } in order (no bodies kept: no codes, no IDs)
const mock = { shahkar: "match", initiate: "ok", validateOk: new Set(["111111"]), renew: "ok", sapiStatus: 200 };
let hashSeq = 0;
setBaleBotFetch(async (url) => { throw new Error("REAL Bale call attempted: " + String(url).replace(/bot[^/]+/, "bot<x>")); });
globalThis.fetch = async (url, init) => {
  const u = new URL(String(url));
  const body = init?.body ? String(init.body) : "";
  const json = (o, status = 200) => new Response(JSON.stringify(o), { status, headers: { "content-type": "application/json" } });
  if (u.host === "sapi.mock.invalid") {
    calls.push({ host: "sapi", path: u.pathname });
    if (mock.sapiStatus !== 200) return json({}, mock.sapiStatus);
    if (u.pathname.endsWith("/ShahkarLite")) return json({ success: true, data: mock.shahkar === "match" });
    throw new Error("unexpected sapi path " + u.pathname);
  }
  if (u.host === "ics24.mock.invalid") {
    calls.push({ host: "ics24", path: u.pathname.replace(/HASH\d+/, "HASH") });
    if (u.pathname === "/Connect/Token") return json({ data: { accessToken: "a", refreshToken: "r", apiKey: "k" } });
    if (u.pathname === "/b2b/api/request") { if (mock.initiate !== "ok") return json({ hasError: true, messages: "provider down" }, 500); return json({ data: "HASH" + (++hashSeq) }); }
    if (u.pathname.endsWith("/validate")) {
      const tok = new URLSearchParams(body).get("Token");
      if (u.pathname.includes("EXPIRED")) return json({ hasError: true, messages: "RequestExpired" }, 400);
      return mock.validateOk.has(tok) ? json({ data: true }) : json({ hasError: true, messages: "invalid token" }, 400);
    }
    if (u.pathname.endsWith("/RenewToken")) return mock.renew === "ok" ? json({ data: true }) : json({ hasError: true, messages: "x" }, 400);
    throw new Error("unexpected ics24 path " + u.pathname);
  }
  throw new Error("REAL network blocked: " + u.host);
};

_resetSchemaFlagForTests(); _resetBcSchemaFlagForTests(); _resetCustomerBaleSchemaFlag();
ensureBaleBotSchema(); ensureBaleContactSchema(); ensureCustomerBaleSchema();
ensureSharedCustomerBot();
const bot = cbSharedBot();
assert.ok(bot, "shared bot");
const AT0 = Date.parse("2026-12-08T12:00:00.000Z");
let clock = AT0;
const at = () => new Date(clock).toISOString();
for (const k of ["tracking", "ai", "filing"]) cbSetFlag(k, true, at());
cbSetSetting(CB_IDENTITY_STEPS_FLAG, "1", at());

/* valid synthetic national IDs (checksum-valid, not anybody's) */
function makeNid(seed) {
  const base = String(seed).padStart(9, "0");
  for (let c = 0; c < 10; c++) { const n = base + c; if (validNationalChecksum(n)) return n; }
  throw new Error("no nid");
}
const NID_A = makeNid(123456789), NID_B = makeNid(987654321);
const MOBILE_NEW = "09120000002";
executeChanges("DELETE FROM call_queue_settings WHERE key='identity_egress'"); // scratch copy: force the direct (mocked) SAPI path, never the Iran proxy
let MOBILE_ON_FILE = "";

let seq = 0;
function setup({ nationalCode = null } = {}) {
  const n = ++seq;
  const phone = "0999" + String(1000000 + n * 7 + Date.now() % 1000);
  MOBILE_ON_FILE = phone; // the mobile of the customer just created (each customer needs a unique mobile)
  const cid = execute(
    `INSERT INTO customers(name,first_name,phone,national_code,created_at,status,verification_status) VALUES(?,?,?,?,?, 'in_progress','verified')`,
    ["مشتری آزمایشی " + n, "مشتری", phone, nationalCode, at()],
  );
  const chatId = execute(
    `INSERT INTO bale_bot_chats(bot_id,chat_id,first_name,last_name,username,customer_id,link_method,created_at) VALUES(?,?,?,?,?,?, 'contact', ?)`,
    [bot.id, "fx-t1068-" + n, "مشتری", "آزمایشی", "fx_t1068_" + n, cid, at()],
  );
  const chat = queryRow("SELECT * FROM bale_bot_chats WHERE id=?", [chatId]);
  const f = cbStartOrResumeFiling(chat, cid, null, at());
  return { cid, chat, f };
}
const spy = () => {
  const log = [];
  return {
    log,
    shahkarFn: async (nid, mobile) => { log.push(["shahkar", nid, mobile]); return spy.shahkar ?? "match"; },
    creditStartFn: async (p) => { log.push(["start", p.nationalId, p.mobile]); return spy.start ?? "otp"; },
    creditValidateFn: async (code) => { log.push(["validate"]); return spy.validate ?? "ok"; },
    creditResendFn: async () => { log.push(["resend"]); return spy.resend ?? "sent"; },
  };
};
const reset = () => { delete spy.shahkar; delete spy.start; delete spy.validate; delete spy.resend; };
const say = (s, text, extra = {}) => cbHandleInbound({ chat: { ...s.chat, owner_id: 0, customer_id: s.cid }, bot, customerId: s.cid, customerName: "مشتری", text, at: at(), ...extra });
const outTexts = (s) => queryRows("SELECT text,keyboard FROM bale_bot_messages WHERE chat_row=? AND dir='out' ORDER BY id", [s.chat.id]);
const lastOut = (s, n = 1) => outTexts(s).slice(-n).map((m) => m.text).join("\n");
const filing = (s) => cbActiveFiling(s.chat.id);
const identityOk = async (s, nid = NID_A) => {
  // real step-1 path with a mocked identity function (SAPI personInfo is never called)
  await say(s, CB_TEXTS.menuApply);
  await say(s, nid);
  await say(s, "1370/05/10");
  await say(s, "بله", { identityFn: async () => "ok" });
  assert.equal(filing(s).step, 2); assert.equal(filing(s).identity_status, "ok");
};
const fa = (v) => String(v).replace(/[0-9]/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[d]);

console.log("\n== t1068 bale credit step (Shahkar → OTP) ==\n");

await checkAsync("order: Shahkar first, then the OTP is started; the code is verified; plans follow (no OTP stored or echoed)", async () => {
  reset(); const s = setup(); const sp = spy(); await identityOk(s);
  assert.match(lastOut(s, 2), /مرحله ۲ از ۷/); assert.ok(lastOut(s, 2).includes("موافقت کنید"));
  assert.ok(lastOut(s, 2).includes(fa(cbMaskMobile(MOBILE_ON_FILE))), "masked mobile shown on the consent screen");
  assert.ok(!lastOut(s, 3).includes(MOBILE_ON_FILE) && !lastOut(s, 3).includes(fa(MOBILE_ON_FILE)), "full mobile never shown");
  await say(s, CB_BTNS.sendCode, sp);
  assert.deepEqual(sp.log.map((x) => x[0]), ["shahkar", "start"]);
  assert.deepEqual(sp.log[0], ["shahkar", NID_A, MOBILE_ON_FILE]);
  assert.deepEqual(sp.log[1], ["start", NID_A, MOBILE_ON_FILE]);
  assert.equal(filing(s).wait_kind, "credit_otp");
  const t = lastOut(s, 4);
  assert.ok(t.includes(CB_TEXTS.creditShahkarOk) && t.includes(CB_TEXTS.creditOtp));
  assert.equal(outTexts(s).at(-1).keyboard, "cb_otp");
  await say(s, "۱۲۳۴۵۶", sp); // Persian digits accepted
  assert.deepEqual(sp.log.map((x) => x[0]), ["shahkar", "start", "validate"]);
  const f = filing(s);
  assert.equal(f.credit_status, "ok"); assert.equal(f.step, 3); assert.equal(f.wait_kind, null);
  assert.ok(lastOut(s, 3).includes("مرحله ۳ از ۷"));
  const blob = JSON.stringify(queryRow("SELECT * FROM customer_bale_filings WHERE id=?", [f.id])) + JSON.stringify(outTexts(s)) + JSON.stringify(queryRows("SELECT * FROM customer_bale_audit"));
  assert.ok(!blob.includes("123456") && !blob.includes("۱۲۳۴۵۶"), "OTP never stored or echoed");
});

await checkAsync("identity step: sending the birth date never replaces the national ID typed before it (8-digit date padded into a checksum-valid «ID»)", async () => {
  reset();
  for (const date of ["1370/05/10", "۱۳۷۰/۰۵/۱۰", "1370-05-10", "1370 05 10"]) {
    const s = setup();
    await say(s, CB_TEXTS.menuApply); await say(s, NID_A); await say(s, date);
    const d = JSON.parse(filing(s).identity_draft_json);
    assert.equal(d.nid, NID_A, "nid kept for " + date); assert.equal(d.birth, "1370/05/10"); assert.equal(d.sub, "confirm");
  }
  const s = setup(); await say(s, CB_TEXTS.menuApply); await say(s, NID_A + " 1370/05/10"); // both in one message still works
  assert.equal(JSON.parse(filing(s).identity_draft_json).nid, NID_A);
});

await checkAsync("identity parser unchanged for real inputs (nid alone, Persian digits, nid+date, date alone, leading-zero ID)", async () => {
  assert.equal(extractIdentity(NID_A).nid, NID_A);
  assert.equal(extractIdentity(fa(NID_A)).nid, NID_A);
  const both = extractIdentity(NID_A + " 1365/10/22"); assert.equal(both.nid, NID_A); assert.equal(both.birth.jalali, "1365/10/22");
  const zero = extractIdentity("0012345678".replace(/.$/, "")); // 9 digits → padded
  assert.ok(zero.nid === undefined || zero.nid.length === 10);
  const dateOnly = extractIdentity("1370/05/10"); assert.equal(dateOnly.nid, undefined); assert.equal(dateOnly.birth.jalali, "1370/05/10");
  assert.equal(extractIdentity("13700510").nid, undefined);
});

await checkAsync("mismatch: clear message + edit options, OTP is NOT started; edit mobile → re-check → OTP; customer phone untouched", async () => {
  reset(); const s = setup(); const sp = spy(); await identityOk(s);
  spy.shahkar = "mismatch";
  await say(s, CB_BTNS.sendCode, sp);
  assert.deepEqual(sp.log.map((x) => x[0]), ["shahkar"], "no start after a mismatch");
  const m = outTexts(s).at(-1);
  assert.ok(m.text.includes("تطابق ندارد")); assert.ok(m.text.includes(fa(cbMaskMobile(MOBILE_ON_FILE))));
  assert.equal(m.keyboard, "cb_credit_mismatch");
  const kb = JSON.stringify(cbReplyMarkup("cb_credit_mismatch"));
  assert.ok(kb.includes(CB_BTNS.editMobile) && kb.includes(CB_BTNS.editNid));
  assert.ok(!JSON.stringify(queryRows("SELECT * FROM bale_bot_messages WHERE chat_row=? AND dir='out'", [s.chat.id])).includes("پیامک شد"), "never claims a code was sent");
  assert.equal(filing(s).wait_kind, null);
  await say(s, CB_BTNS.editMobile, sp);
  assert.ok(lastOut(s).includes(CB_TEXTS.creditAskMobile.slice(0, 20)));
  await say(s, "0912", sp); // bad shape → asks again, no provider call
  assert.ok(lastOut(s).includes("معتبر نیست"));
  assert.equal(sp.log.length, 1);
  spy.shahkar = "match";
  await say(s, fa(MOBILE_NEW), sp); // Persian digits
  assert.deepEqual(sp.log.slice(1).map((x) => x[0]), ["shahkar", "start"]);
  assert.deepEqual(sp.log[1], ["shahkar", NID_A, MOBILE_NEW]); assert.deepEqual(sp.log[2], ["start", NID_A, MOBILE_NEW]);
  assert.equal(filing(s).wait_kind, "credit_otp");
  assert.ok(lastOut(s, 2).includes(fa(cbMaskMobile(MOBILE_NEW))));
  assert.equal(queryRow("SELECT phone FROM customers WHERE id=?", [s.cid]).phone, MOBILE_ON_FILE, "customer phone not rewritten");
});

await checkAsync("mismatch: a mobile typed straight away (no button) is taken as the correction", async () => {
  reset(); const s = setup(); const sp = spy(); await identityOk(s);
  spy.shahkar = "mismatch"; await say(s, "موافقم", sp);
  spy.shahkar = "match"; await say(s, MOBILE_NEW, sp);
  assert.deepEqual(sp.log.map((x) => x[0]), ["shahkar", "shahkar", "start"]);
  assert.equal(filing(s).wait_kind, "credit_otp");
});

await checkAsync("mismatch → edit national ID: back to step 1 (re-verified with birth date), then Shahkar with the new ID; mobile edit survives", async () => {
  reset(); const s = setup(); const sp = spy(); await identityOk(s, NID_A);
  spy.shahkar = "mismatch"; await say(s, CB_BTNS.sendCode, sp);
  await say(s, CB_BTNS.editMobile, sp); spy.shahkar = "mismatch"; await say(s, MOBILE_NEW, sp); // still a mismatch
  await say(s, CB_BTNS.editNid, sp);
  let f = filing(s); assert.equal(f.step, 1); assert.equal(f.identity_status, null);
  assert.ok(lastOut(s, 2).includes("مرحله ۱ از ۷") && lastOut(s, 2).includes(CB_TEXTS.creditEditNid));
  await say(s, NID_B); await say(s, "1371/01/02");
  await say(s, "بله", { identityFn: async () => "ok" });
  f = filing(s); assert.equal(f.step, 2); assert.equal(f.identity_status, "ok");
  spy.shahkar = "match"; await say(s, CB_BTNS.sendCode, sp);
  const last = sp.log.filter((x) => x[0] === "shahkar").at(-1);
  assert.deepEqual(last, ["shahkar", NID_B, MOBILE_NEW]);
  assert.equal(filing(s).wait_kind, "credit_otp");
});

await checkAsync("no verified national ID on the filing (older in-flight filing): asks for it again, no provider call", async () => {
  reset(); const s = setup();
  executeChanges("UPDATE customer_bale_filings SET identity_status='ok', step=2 WHERE id=?", [s.f.id]);
  const sp = spy(); await say(s, CB_BTNS.sendCode, sp);
  assert.equal(sp.log.length, 0); assert.equal(filing(s).step, 1);
  assert.ok(lastOut(s, 2).includes(CB_TEXTS.creditNeedNid));
});

await checkAsync("in-flight filing whose customer already has a valid national ID uses it", async () => {
  reset(); const s = setup({ nationalCode: NID_A });
  executeChanges("UPDATE customer_bale_filings SET identity_status='ok', step=2 WHERE id=?", [s.f.id]);
  const sp = spy(); await say(s, CB_BTNS.sendCode, sp);
  assert.deepEqual(sp.log[0], ["shahkar", NID_A, MOBILE_ON_FILE]);
});

await checkAsync("provider error (Shahkar down / no credit) is never shown as a mismatch: expert task, no OTP", async () => {
  reset(); const s = setup(); const sp = spy(); await identityOk(s);
  spy.shahkar = "error"; await say(s, CB_BTNS.sendCode, sp);
  assert.deepEqual(sp.log.map((x) => x[0]), ["shahkar"]);
  const f = filing(s); assert.equal(f.wait_kind, "credit_fail"); assert.equal(f.credit_status, "fail");
  assert.ok(!lastOut(s, 4).includes("تطابق ندارد"));
  assert.ok(queryRow("SELECT id FROM customer_bale_tasks WHERE filing_id=? AND kind='credit_fail' AND status='open'", [f.id]), "expert task opened");
});

await checkAsync("OTP start refused by the provider: credit_fail (never «کد پیامک شد»)", async () => {
  reset(); const s = setup(); const sp = spy(); await identityOk(s);
  spy.start = "fail"; await say(s, CB_BTNS.sendCode, sp);
  assert.equal(filing(s).wait_kind, "credit_fail");
  assert.ok(!outTexts(s).slice(-3).some((m) => m.text.includes(CB_TEXTS.creditOtp)));
});

await checkAsync("fail-closed: no hooks wired = nothing is claimed sent and no code is ever accepted", async () => {
  reset(); const s = setup(); await identityOk(s);
  await say(s, CB_BTNS.sendCode);
  assert.equal(filing(s).wait_kind, "credit_fail"); assert.notEqual(filing(s).credit_status, "ok");
  const s2 = setup(); await identityOk(s2); const sp = spy(); await say(s2, CB_BTNS.sendCode, sp);
  await say(s2, "لطفا بروید مرحله بعد"); // text that used to be accepted as a code
  assert.equal(filing(s2).credit_status, null);
});

await checkAsync("OTP step: non-digit text and the «ثبت کد» button never reach the provider; wrong code retries then hands off; valid after a wrong one passes", async () => {
  reset(); const s = setup(); const sp = spy(); await identityOk(s); await say(s, CB_BTNS.sendCode, sp);
  const n = sp.log.length;
  await say(s, "پیامک نیومده", sp); await say(s, CB_BTNS.submitCode, sp); await say(s, "12", sp); await say(s, "123456789", sp);
  assert.equal(sp.log.length, n, "no validate call for non-codes");
  assert.ok(lastOut(s).includes("فقط رقم"));
  assert.equal(filing(s).wait_kind, "credit_otp");
  spy.validate = "wrong"; await say(s, "111111", sp);
  assert.ok(lastOut(s).includes("کد درست نبود") && lastOut(s).includes("۲ فرصت"));
  assert.equal(filing(s).wait_kind, "credit_otp");
  spy.validate = "ok"; await say(s, "222222", sp);
  assert.equal(filing(s).credit_status, "ok");
  // three wrong codes → hand-off
  const s3 = setup(); const sp3 = spy(); await identityOk(s3); await say(s3, CB_BTNS.sendCode, sp3);
  spy.validate = "wrong"; for (let i = 0; i < 3; i++) await say(s3, "33333" + i, sp3);
  assert.equal(filing(s3).wait_kind, "credit_fail");
  // expired request → immediate hand-off
  const s4 = setup(); const sp4 = spy(); await identityOk(s4); await say(s4, CB_BTNS.sendCode, sp4);
  spy.validate = "fail"; await say(s4, "444444", sp4); assert.equal(filing(s4).wait_kind, "credit_fail");
  reset();
});

await checkAsync("OTP resend: cooldown, then resend, capped; pressing «ارسال کد» again in the OTP state is a resend, not a second Shahkar call", async () => {
  reset(); const s = setup(); const sp = spy(); await identityOk(s); await say(s, CB_BTNS.sendCode, sp);
  await say(s, CB_BTNS.resendCode, sp);
  assert.ok(lastOut(s).includes(CB_TEXTS.creditResendWait)); assert.equal(sp.log.filter((x) => x[0] === "resend").length, 0);
  for (let i = 1; i <= 3; i++) { clock += CB_OTP_RESEND_COOLDOWN_MS + 1000; await say(s, i === 2 ? CB_BTNS.sendCode : CB_BTNS.resendCode, sp); }
  assert.equal(sp.log.filter((x) => x[0] === "resend").length, 3);
  assert.equal(sp.log.filter((x) => x[0] === "shahkar").length, 1, "no extra Shahkar call");
  assert.ok(lastOut(s, 2).includes(CB_TEXTS.creditResent));
  clock += CB_OTP_RESEND_COOLDOWN_MS + 1000; await say(s, CB_BTNS.resendCode, sp);
  assert.equal(filing(s).wait_kind, "credit_fail", "4th resend → expert");
});

await checkAsync("Shahkar spend cap per filing", async () => {
  reset(); const s = setup(); const sp = spy(); await identityOk(s);
  spy.shahkar = "mismatch";
  for (let i = 0; i < CB_SHAHKAR_MAX + 2; i++) await say(s, i % 2 ? MOBILE_NEW : "09120000003", sp);
  await say(s, CB_BTNS.sendCode, sp);
  assert.equal(sp.log.filter((x) => x[0] === "shahkar").length, CB_SHAHKAR_MAX);
  assert.equal(filing(s).wait_kind, "credit_fail"); reset();
});

await checkAsync("edit mobile from the OTP screen goes back to Shahkar; the OTP keyboard no longer has the dead «ثبت کد» button", async () => {
  reset(); const s = setup(); const sp = spy(); await identityOk(s); await say(s, CB_BTNS.sendCode, sp);
  const kb = JSON.stringify(cbReplyMarkup("cb_otp"));
  assert.ok(!kb.includes(CB_BTNS.submitCode)); assert.ok(kb.includes(CB_BTNS.resendCode) && kb.includes(CB_BTNS.editMobile) && kb.includes(CB_BTNS.editNid));
  await say(s, CB_BTNS.editMobile, sp); assert.equal(filing(s).wait_kind, null);
  await say(s, MOBILE_NEW, sp);
  assert.deepEqual(sp.log.map((x) => x[0]), ["shahkar", "start", "shahkar", "start"]);
  assert.equal(filing(s).wait_kind, "credit_otp");
});

/* ---------- production hooks against mocked providers (fetch only to *.mock.invalid) ---------- */
await checkAsync("hooks: Shahkar match / mismatch / provider error map correctly (sapi mocked)", async () => {
  mock.sapiStatus = 200; mock.shahkar = "match"; assert.equal(await cbRunShahkar(NID_A, MOBILE_ON_FILE), "match");
  mock.shahkar = "mismatch"; assert.equal(await cbRunShahkar(NID_A, MOBILE_ON_FILE), "mismatch");
  mock.sapiStatus = 500; assert.equal(await cbRunShahkar(NID_A, MOBILE_ON_FILE), "error");
  mock.sapiStatus = 402; assert.equal(await cbRunShahkar(NID_A, MOBILE_ON_FILE), "error");
  mock.sapiStatus = 200; mock.shahkar = "match";
  assert.ok(calls.every((c) => c.host === "sapi" ? c.path.endsWith("/ShahkarLite") : true), "only ShahkarLite is called");
});

await checkAsync("hooks: start/validate/resend with ICS24 mocked; rows written, ID stored masked, double tap sends once, old request replaced", async () => {
  mock.initiate = "ok"; calls.length = 0;
  const { cid } = setup();
  assert.equal(await cbStartCredit(cid, NID_A, MOBILE_ON_FILE), "otp");
  assert.equal(calls.filter((c) => c.path === "/b2b/api/request").length, 1);
  let row = queryRow("SELECT * FROM customer_credit_checks WHERE customer_id=? ORDER BY id DESC", [cid]);
  assert.equal(row.status, "awaiting_otp"); assert.ok(row.provider_reference.startsWith("HASH")); assert.equal(row.national_code, "******" + NID_A.slice(-4));
  assert.equal(row.requested_by_user_id, null); assert.equal(row.requested_by_customer_id, cid);
  assert.equal(await cbStartCredit(cid, NID_A, MOBILE_ON_FILE), "otp");
  assert.equal(calls.filter((c) => c.path === "/b2b/api/request").length, 1, "double tap: no second SMS");
  assert.equal(await cbResendCredit(cid), "sent");
  assert.equal(await cbValidateCredit(cid, "999999"), "wrong");
  assert.equal(queryRow("SELECT status FROM customer_credit_checks WHERE id=?", [row.id]).status, "awaiting_otp", "wrong code keeps the request open");
  assert.equal(await cbValidateCredit(cid, "111111"), "ok");
  assert.equal(queryRow("SELECT status FROM customer_credit_checks WHERE id=?", [row.id]).status, "processing");
  assert.equal(await cbValidateCredit(cid, "111111"), "fail", "nothing open any more");
  // a new request after the old one is older than the double-tap window replaces an open one
  const c2 = setup().cid;
  assert.equal(await cbStartCredit(c2, NID_A, MOBILE_ON_FILE), "otp");
  const first = queryRow("SELECT id FROM customer_credit_checks WHERE customer_id=?", [c2]).id;
  executeChanges("UPDATE customer_credit_checks SET created_at='2026-12-01T00:00:00.000Z' WHERE id=?", [first]);
  assert.equal(await cbStartCredit(c2, NID_A, MOBILE_NEW), "otp");
  assert.equal(queryRow("SELECT status FROM customer_credit_checks WHERE id=?", [first]).status, "failed");
  assert.equal(queryRows("SELECT id FROM customer_credit_checks WHERE customer_id=? AND status='awaiting_otp'", [c2]).length, 1);
  // provider down
  mock.initiate = "down"; const c3 = setup().cid;
  assert.equal(await cbStartCredit(c3, NID_A, MOBILE_ON_FILE), "fail");
  assert.equal(queryRow("SELECT status FROM customer_credit_checks WHERE customer_id=?", [c3]).status, "failed");
  mock.initiate = "ok";
  // expired request on validate → terminal fail, row closed
  const c4 = setup().cid; await cbStartCredit(c4, NID_A, MOBILE_ON_FILE);
  const r4 = queryRow("SELECT id FROM customer_credit_checks WHERE customer_id=?", [c4]);
  executeChanges("UPDATE customer_credit_checks SET provider_reference='EXPIRED1' WHERE id=?", [r4.id]);
  assert.equal(await cbValidateCredit(c4, "111111"), "fail");
  assert.equal(queryRow("SELECT status FROM customer_credit_checks WHERE id=?", [r4.id]).status, "failed");
  assert.ok(!JSON.stringify(queryRows("SELECT * FROM customer_credit_checks")).includes(NID_A), "full national ID never stored in credit checks");
});

await checkAsync("end to end through cbMakeCreditFns with mocked providers: SMS only via the provider call, zero Bale sends", async () => {
  mock.shahkar = "match"; mock.initiate = "ok"; mock.sapiStatus = 200; calls.length = 0;
  const s = setup(); await identityOk(s);
  const fns = cbMakeCreditFns(s.cid);
  await say(s, CB_BTNS.sendCode, fns);
  assert.deepEqual(calls.map((c) => c.host + ":" + c.path.split("/").pop()).filter((x) => x !== "ics24:Token"), ["sapi:ShahkarLite", "ics24:request"]);
  assert.equal(filing(s).wait_kind, "credit_otp");
  await say(s, "000000", fns); assert.equal(filing(s).wait_kind, "credit_otp"); assert.ok(lastOut(s).includes("کد درست نبود"));
  await say(s, "111111", fns); assert.equal(filing(s).credit_status, "ok"); assert.equal(filing(s).step, 3);
  // mismatch variant through the real hooks: ICS24 must not be touched
  mock.shahkar = "mismatch"; calls.length = 0;
  const s2 = setup(); await identityOk(s2); const f2 = cbMakeCreditFns(s2.cid);
  await say(s2, CB_BTNS.sendCode, f2);
  assert.ok(!calls.some((c) => c.host === "ics24"), "mismatch: ICS24 never called");
  assert.ok(lastOut(s2).includes("تطابق ندارد"));
});

console.log(failures.length ? `\nFAILED: ${failures.length}\n - ${failures.join("\n - ")}` : "\nALL PASS");
process.exitCode = failures.length ? 1 : 0;
