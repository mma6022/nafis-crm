// t1250 — after the bot's OTP step the credit report is fetched (shared flow: Bale + Telegram).
// Reproduces Mohammad's Telegram case (2026-12-17 21:22 Tehran): OTP accepted → check stays «processing» → step 3 «رتبه‌ی اعتباری شما خوانده نشد».
// Temp copy of the masked DB (never live). Messengers are in-process fakes; identity / Shahkar / OTP fakes; the report provider is a fake
// injected with setCreditReportProviderForTests. global fetch throws. Nothing is sent.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

globalThis.__DatabaseSync = DatabaseSync;
let realNet = 0;
globalThis.fetch = async () => { realNet++; throw new Error("no network in fixture"); };
const src = process.env.T1250_FIXTURE_DB || process.env.MASKED_DB || "/workspace/t861/masked.db";
if (!fs.existsSync(src)) { console.log("SKIP (missing fixture DB)"); process.exit(0); }
assert.notEqual(fs.realpathSync(src), "/var/lib/nafisvam/customers.db", "refusing live DB");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t1250-fx-"));
const dbPath = path.join(dir, "crm.db"); fs.copyFileSync(src, dbPath); fs.chmodSync(dbPath, 0o600);
const keyFile = path.join(dir, "bot.key"); fs.writeFileSync(keyFile, crypto.randomBytes(32).toString("hex"), { mode: 0o600 });
for (const k of Object.keys(process.env)) if (/IPPANEL|TELEGRAM|SMS|RELAY|BALE|OPENAI|DEEPSEEK|KAVENEGAR|VOIP|ISSABEL|SAPI|ICS24|SHAHKAR/i.test(k)) delete process.env[k];
Object.assign(process.env, { CRM_DATABASE_PATH: dbPath, NODE_ENV: "production", LOG_LEVEL: "warn", SESSION_SECRET: "fixture-only-not-a-secret", SMS_DISABLED: "1", BALE_BOT_KEY_FILE: keyFile,
  BALE_BOT_FILES_DIR: path.join(dir, "files"), BALE_BOT_WORKER: "0", BALE_WORKER: "0", SOCIAL_BOTS_WORKER: "0" });

let passed = 0, failed = 0;
const ok = async (name, fn) => { try { await fn(); passed++; console.log("ok -", name); } catch (e) { failed++; console.log("not ok -", name, "::", String(e?.message || e), "\n   ", String(e?.stack || "").split("\n").slice(1, 4).join(" | ")); } };
try {
  const { execute, executeChanges, queryRow, queryRows } = await import("../src/lib/crm-db.ts");
  const BB = await import("../src/lib/bale-bot.ts");
  const S = await import("../src/lib/social-bots.ts");
  const BC = await import("../src/lib/bale-contact.ts");
  const CB = await import("../src/lib/customer-bale.ts");
  const CC = await import("../src/lib/customer-bale-credit.ts");
  const { CB_IDENTITY_STEPS_TEXTS } = await import("../src/lib/bale-identity-parse.ts");
  const P = await import("../src/lib/customer-bot-platform.ts");
  await import("../src/lib/social-hub-send.ts");
  const { sealBotToken, baleBotAad } = await import("../src/lib/bale-bot-crypto.ts");
  const flag = (k, v) => v == null ? execute("DELETE FROM call_queue_settings WHERE key=?", [k]) : execute("INSERT INTO call_queue_settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [k, v]);
  BB._resetSchemaFlagForTests(); BB.ensureBaleBotSchema(); BC.ensureBaleContactSchema(); CB.ensureCustomerBaleSchema(); S.ensureSbSchema();
  for (const k of ["flag.bale_bot", BC.BC_FLAG, "flag.customer_bale_tracking", "flag.customer_bale_filing", "flag.customer_bale_admin", "flag.customer_bale_identity_steps_v1", "flag.social_bots_v1", P.TG_FLOW_FLAG]) flag(k, "1");
  for (const k of ["flag.customer_bale_ai", "flag.bale_contact_sync_v1", "flag.bale_send_via_shared_v1", "flag.bale_business_paid_send_v1"]) flag(k, null);
  const env = { BALE_BOT_KEY_FILE: keyFile };
  const BALE_TOKEN = "123456:" + "B".repeat(20) + crypto.randomBytes(8).toString("hex");
  const TG_TOKEN = "987654321:" + "T".repeat(12) + crypto.randomBytes(12).toString("hex");
  const shared = queryRow("SELECT * FROM bale_bots WHERE user_id=0");
  { const s = sealBotToken(env, BALE_TOKEN, baleBotAad(shared.id, 0)); executeChanges("UPDATE bale_bots SET status='on', token_ct=?, token_key_id=?, bot_username='nafis_vam_bot' WHERE id=?", [s.value, s.keyId, shared.id]); }
  executeChanges("DELETE FROM bale_bots WHERE user_id=-1");
  const tgId = execute("INSERT INTO bale_bots(user_id,status,bot_username,bot_name,created_at,updated_at) VALUES(-1,'platform_on','nafisvambot','ربات تلگرام',datetime('now'),datetime('now'))");
  { const s = sealBotToken(env, TG_TOKEN, baleBotAad(tgId, -1)); executeChanges("UPDATE bale_bots SET token_ct=?, token_key_id=? WHERE id=?", [s.value, s.keyId, tgId]); }
  const baleBot = () => queryRow("SELECT * FROM bale_bots WHERE id=?", [shared.id]);
  const tgBot = () => queryRow("SELECT * FROM bale_bots WHERE id=?", [tgId]);

  const sent = { bale: [], telegram: [] }; let tgUpdates = [];
  const j = (x, status = 200) => ({ ok: status < 400, status, json: async () => x, headers: new Headers() });
  let mid = 50_000;
  const fakeMessenger = async (url, init) => {
    const u = new URL(String(url)); const method = u.pathname.split("/").pop(); const isTg = u.host === "api.telegram.org";
    if (u.host !== "tapi.bale.ai" && !isTg) return j({ ok: false }, 404);
    const body = init?.body && typeof init.body === "string" ? JSON.parse(init.body) : {};
    if (method === "sendMessage") { sent[isTg ? "telegram" : "bale"].push({ text: body.text, reply_markup: body.reply_markup ?? null }); return j({ ok: true, result: { message_id: ++mid } }); }
    if (method === "getUpdates") { const r = tgUpdates; tgUpdates = []; return j({ ok: true, result: r }); }
    return j({ ok: true, result: {} });
  };
  BB.setBaleBotFetch(fakeMessenger); S.setSbFetch(fakeMessenger);
  BB.setPlatformSendHook(S.sbAttemptPlatformSend);

  // ---- fake credit provider: per customer scenario ----
  const scen = new Map(); // customerId → { polls, readyAfter, score, terminal }
  const provCalls = [];
  const refOf = (cid) => "REF" + cid;
  const cidOfRef = (ref) => Number(String(ref).slice(3));
  CC.setCreditReportProviderForTests({
    status: async (ref) => {
      const cid = cidOfRef(ref); const sc = scen.get(cid); provCalls.push(["status", cid]);
      if (!sc) throw new Error("no scenario");
      sc.polls = (sc.polls ?? 0) + 1;
      if (sc.terminal) return { status: sc.terminal, statusTitle: null, reportLink: null, reportCode: null, reportTryCount: null, raw: {} };
      if (sc.polls >= sc.readyAfter) return { status: "ReportGenerated", statusTitle: null, reportLink: "https://x.invalid/report/RC" + cid, reportCode: "RC" + cid, reportTryCount: 1, raw: {} };
      return { status: "InProcessing", statusTitle: null, reportLink: null, reportCode: null, reportTryCount: null, raw: {} };
    },
    report: async (code) => { const cid = Number(String(code).slice(2)); provCalls.push(["report", cid]); return { score: scen.get(cid).score, scoreLabel: null, summary: "بخش‌های گزارش: Score" }; },
  });
  BB.setCustomerFlowDepsForTests({
    identityFn: () => async () => "ok",
    creditFns: (cid) => ({
      shahkarFn: async () => "match",
      creditStartFn: async () => {
        const at = new Date().toISOString();
        execute("INSERT INTO customer_credit_checks(customer_id,requested_by_user_id,requested_by_customer_id,provider,national_code,provider_reference,status,created_at,updated_at) VALUES(?,NULL,?,'ics24','******0000',?,'awaiting_otp',?,?)", [cid, cid, refOf(cid), at, at]);
        return "otp";
      },
      creditValidateFn: async () => { validateOk(cid); return "ok"; },
      creditResendFn: async () => "sent",
      creditRefreshFn: () => CC.cbRefreshCreditReport(cid),
    }),
  });
  // validate goes to ics24 → must be faked too: replace global fetch already throws; stub via module? Use DB shortcut instead.
  const W = new BB.BaleBotWorker();

  let upd = 7_000_000;
  const update = (fromId, m) => ({ update_id: ++upd, message: { message_id: upd, date: 1, chat: { id: fromId, type: "private" }, from: { id: fromId, is_bot: false, first_name: "آزمایش" }, ...m } });
  const settle = async () => { for (let i = 0; i < 6; i++) { await W.flushOutbox(); await new Promise((r) => setTimeout(r, 5)); } };
  const deliver = async (platform, u) => { if (platform === "bale") BB.storeUpdate(baleBot(), u); else { tgUpdates.push(u); await S.sbPollOnce("telegram"); } await settle(); };
  const say = (platform, fromId, step) => step.contact ? deliver(platform, update(fromId, { contact: { phone_number: step.contact, user_id: fromId, first_name: "آزمایش" } })) : deliver(platform, update(fromId, { text: step.text }));
  const nidFor = (base) => { for (let c = 0; c < 10; c++) { const n = base + c; const s = n.slice(0, 9).split("").reduce((a, d, i) => a + Number(d) * (10 - i), 0) % 11; if ((s < 2 ? s : 11 - s) === c) return n; } };
  let seq = 0;
  const mkPerson = (platform) => {
    seq++;
    const phone = "0912998" + String(1000 + seq).slice(-4);
    const nid = nidFor("077413" + String(100 + seq));
    assert.ok(!queryRow("SELECT 1 FROM customers WHERE phone=?", [phone]), "phone free");
    const customerId = execute("INSERT INTO customers(name,first_name,phone,national_code,description,created_at,salesperson_id,status,verification_status,credit_rank,intake_credit_rank) VALUES(?,?,?,?,NULL,datetime('now'),3,'in_progress','verified',NULL,'unknown')", ["آزمایش t1250", "آزمایش", phone, nid]);
    return { platform, from: (platform === "bale" ? 71_000_000 : 72_000_000) + seq, phone, nid, customerId };
  };
  const chatOf = (p) => queryRow("SELECT * FROM bale_bot_chats WHERE chat_id=? AND bot_id=?", [String(p.from), p.platform === "bale" ? shared.id : tgId]);
  const filingOf = (p) => queryRow("SELECT * FROM customer_bale_filings WHERE chat_row=? ORDER BY id DESC LIMIT 1", [chatOf(p).id]);
  const outs = (p) => sent[p.platform];
  const goToOtp = async (p) => {
    for (const st of [{ text: "/start" }, { contact: p.phone }, { text: CB.CB_TEXTS.menuApply }, { text: p.nid }, { text: "1370/01/01" }, { text: CB_IDENTITY_STEPS_TEXTS.yes }, { text: CB.CB_BTNS.sendCode }]) await say(p.platform, p.from, st);
  };
  const joined = (xs) => xs.map((x) => x.text).join("\n---\n");
  const NORANK = "رتبه‌ی اعتباری شما خوانده نشد";
  const WAIT = "گزارش اعتبارسنجی شما در حال آماده‌سازی است";

  // validate: fake the provider by making cbValidateCredit succeed without network — patch the row directly through a wrapper.
  // cbValidateCredit calls ics24.validate (network) → instead emulate its DB effect: awaiting_otp → processing.
  const validateOk = (cid) => executeChanges("UPDATE customer_credit_checks SET status='processing',updated_at=? WHERE customer_id=? AND status='awaiting_otp'", [new Date().toISOString(), cid]);

  const results = {};
  for (const platform of ["bale", "telegram"]) {
    await ok(`[${platform}] report ready right after the OTP → rank stored, step 3 shows plans/step-3 result, never «خوانده نشد»`, async () => {
      const p = mkPerson(platform); scen.set(p.customerId, { readyAfter: 1, score: 700 });
      await goToOtp(p);
      assert.equal(filingOf(p).wait_kind, "credit_otp", "at OTP step: " + joined(outs(p).slice(-3)));
      validateOk(p.customerId);
      const n0 = outs(p).length;
      await say(platform, p.from, { text: "92547" });
      const out = outs(p).slice(n0);
      const c = queryRow("SELECT credit_rank, credit_score FROM customers WHERE id=?", [p.customerId]);
      assert.equal(c.credit_rank, "A1"); assert.equal(Number(c.credit_score), 700);
      assert.equal(queryRow("SELECT status FROM customer_credit_checks WHERE customer_id=?", [p.customerId]).status, "report_generated");
      assert.ok(!joined(out).includes(NORANK), joined(out));
      assert.ok(!joined(out).includes(WAIT), joined(out));
      assert.ok(joined(out).includes("مرحله ۳"), joined(out));
      assert.equal(filingOf(p).wait_kind, null);
      results[platform + "-ready"] = out.map((o) => ({ text: o.text, kb: o.reply_markup }));
    });

    await ok(`[${platform}] report not ready yet → waiting note (not «خوانده نشد»); background tick sends step 3 once the report lands`, async () => {
      const p = mkPerson(platform); scen.set(p.customerId, { readyAfter: 999, score: 589 });
      await goToOtp(p);
      let n0 = outs(p).length;
      await say(platform, p.from, { text: "92547" });
      let out = outs(p).slice(n0);
      assert.ok(joined(out).includes(WAIT), joined(out));
      assert.ok(!joined(out).includes(NORANK), joined(out));
      assert.equal(filingOf(p).wait_kind, "credit_report");
      // tick 1: still InProcessing (poll 2)
      await settle();
      assert.equal(filingOf(p).wait_kind, "credit_report");
      n0 = outs(p).length;
      scen.get(p.customerId).readyAfter = 0; await settle(); // provider finished → ReportGenerated
      out = outs(p).slice(n0);
      assert.equal(queryRow("SELECT credit_rank FROM customers WHERE id=?", [p.customerId]).credit_rank, "B3");
      assert.equal(filingOf(p).wait_kind, null);
      assert.ok(joined(out).includes("مرحله ۳"), "step 3 delivered: " + joined(out));
      assert.ok(!joined(out).includes(NORANK), joined(out));
      results[platform + "-later"] = out.map((o) => ({ text: o.text, kb: o.reply_markup }));
      // no duplicate afterwards
      n0 = outs(p).length; await settle();
      assert.equal(outs(p).length, n0, "no repeat");
    });

    await ok(`[${platform}] filing stuck in «processing» before the fix (step 3 «خوانده نشد») → «بررسی دوباره» fetches the report`, async () => {
      const p = mkPerson(platform); scen.set(p.customerId, { readyAfter: 1, score: 642 });
      await goToOtp(p);
      // simulate the pre-fix state: OTP ok, step 3, rank empty, check processing
      validateOk(p.customerId);
      const f = filingOf(p);
      executeChanges("UPDATE customer_bale_filings SET credit_status='ok', step=3, wait_kind=NULL WHERE id=?", [f.id]);
      const n0 = outs(p).length;
      await say(platform, p.from, { text: CB.CB_BTNS.recheck });
      const out = outs(p).slice(n0);
      assert.equal(queryRow("SELECT credit_rank FROM customers WHERE id=?", [p.customerId]).credit_rank, "A3");
      assert.ok(!joined(out).includes(NORANK), joined(out));
      results[platform + "-recheck"] = out.map((o) => ({ text: o.text, kb: o.reply_markup }));
    });

    await ok(`[${platform}] provider says the request expired → no endless wait; usual step-3 message`, async () => {
      const p = mkPerson(platform); scen.set(p.customerId, { readyAfter: 99, score: 600, terminal: "ReportGenerationFailed" });
      await goToOtp(p);
      const n0 = outs(p).length;
      await say(platform, p.from, { text: "92547" });
      const out = outs(p).slice(n0);
      assert.ok(joined(out).includes(NORANK), joined(out));
      assert.equal(queryRow("SELECT status FROM customer_credit_checks WHERE customer_id=?", [p.customerId]).status, "failed");
    });
  }
  await ok("Bale and Telegram got identical replies in every scenario", async () => {
    for (const k of ["ready", "later", "recheck"]) assert.deepEqual(results["bale-" + k], results["telegram-" + k], k);
  });
  await ok("no real network call", async () => { assert.equal(realNet, 0); });
} catch (e) { failed++; console.log("not ok - fixture crashed ::", e?.stack || e); }
console.log("# passed " + passed + (failed ? " failed " + failed : ""));
process.exit(failed ? 1 : 0);
