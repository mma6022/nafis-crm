// customer call-status filter v1 (flag.customer_call_status_filter_v1) backend fixture.
// Runs on a temp copy of the masked DB (never the live DB). Global fetch throws so no external request can happen.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";

globalThis.__DatabaseSync = DatabaseSync;
globalThis.fetch = async () => { throw new Error("no network allowed in customer-call-status-filter fixture"); };

const src = process.env.CSF_FIXTURE_DB || "/workspace/t861/masked.db";
assert.equal(fs.existsSync(src), true, `Missing masked fixture DB at ${src}`);
assert.notEqual(fs.realpathSync(src), "/var/lib/nafisvam/customers.db", "refusing live DB");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "csf-fx-"));
const dbPath = path.join(dir, "crm.db");
fs.copyFileSync(src, dbPath);
for (const k of Object.keys(process.env)) if (/IPPANEL|TELEGRAM|SMS|RELAY|BALE|OPENAI|DEEPSEEK|KAVENEGAR|VOIP|ISSABEL/i.test(k)) delete process.env[k];
const SECRET = `fixture-only-${crypto.randomBytes(8).toString("hex")}-not-a-real-secret-0123456789`;
Object.assign(process.env, {
  CRM_DATABASE_PATH: dbPath, NODE_ENV: "production", LOG_LEVEL: "warn", SESSION_SECRET: SECRET,
  IR_RELAY_SHARED_SECRET: "fixture-relay-secret", BALE_BOT_WORKER: "0", BALE_WORKER: "0",
  CRM_FILES_DIR: path.join(dir, "files"), AI_INTEGRATIONS_OPENAI_BASE_URL: "http://127.0.0.1:9", AI_INTEGRATIONS_OPENAI_API_KEY: "fixture-placeholder",
});

let passed = 0, failed = 0;
const test = async (name, fn) => {
  try { await fn(); passed++; console.log(`ok - ${name}`); }
  catch (e) { failed++; console.log(`not ok - ${name} :: ${String(e?.stack || e)}`); }
};

let server;
try {
  const { crmDb, execute, queryRow } = await import("../src/lib/crm-db.ts");
  const app = (await import("../src/app.ts")).default;
  const sock = path.join(dir, "api.sock");
  server = app.listen(sock);
  await once(server, "listening");

  const call = (method, p, tok) => new Promise((resolve, reject) => {
    const rq = http.request({ socketPath: sock, path: "/api" + p, method, headers: tok ? { Cookie: `crm_session=${tok}` } : {} }, (r) => {
      let s = ""; r.on("data", (c) => (s += c)); r.on("end", () => { let j = null; try { j = JSON.parse(s); } catch {} resolve({ status: r.statusCode, json: j }); });
    });
    rq.on("error", reject); rq.end();
  });
  const makeSession = (uid) => {
    const t = crypto.randomBytes(24).toString("base64url");
    const h = crypto.createHmac("sha256", SECRET).update(t).digest("hex");
    execute("INSERT INTO auth_sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)", [h, uid, new Date(Date.now() + 864e5).toISOString(), new Date().toISOString()]);
    return t;
  };
  const setFlag = (on) => {
    if (on) execute("INSERT INTO call_queue_settings(key,value,updated_at) VALUES('flag.customer_call_status_filter_v1','1',?) ON CONFLICT(key) DO UPDATE SET value='1'", [new Date().toISOString()]);
    else execute("DELETE FROM call_queue_settings WHERE key='flag.customer_call_status_filter_v1'");
  };

  const admin = queryRow("SELECT id FROM users WHERE role='admin' AND active=1 ORDER BY id LIMIT 1");
  const experts = crmDb.prepare("SELECT id, salesperson_id FROM users WHERE role='salesperson' AND active=1 AND salesperson_id IS NOT NULL ORDER BY id").all();
  assert.ok(admin && experts.length >= 2, "need admin and two experts in masked DB");
  // The fixture checks role scoping, not the expert lockdown: switch the lockdown flag off in this temp copy.
  execute("DELETE FROM call_queue_settings WHERE key='flag.expert_lockdown'");
  const adminTok = makeSession(admin.id);
  const exA = experts[0], exB = experts[1];
  const exATok = makeSession(exA.id);

  // ---- synthetic customers (tag CSF in the name, used as search to isolate them from masked data) ----
  const now = new Date().toISOString();
  const mk = (label, sp, status = "in_progress") => Number(crmDb.prepare("INSERT INTO customers(name,phone,status,salesperson_id,created_at) VALUES(?,?,?,?,?)")
    .run(`CSF ${label}`, `0900${String(1000000 + Math.floor(Math.random() * 8999999))}`, status, sp, now).lastInsertRowid);
  const A = Number(exA.salesperson_id), B = Number(exB.salesperson_id);
  const c = {
    never: mk("never", A),
    onlyUpgradeNote: mk("upgrade-note", A),
    onlyInboundMissed: mk("inbound-missed", A),
    smsOnly: mk("sms-only", A),
    manualNoAnswer: mk("manual-noanswer", A),
    voipNoAnswer: mk("voip-noanswer", A),
    legacyTextNoAnswer: mk("legacy-text", A),
    busyThenNoAnswer: mk("busy", A),
    manualAnswered: mk("manual-answered", A),
    noAnswerThenAnswered: mk("later-answered", A),
    inboundAnsweredOnly: mk("inbound-answered", A),
    legacyNote: mk("legacy-note", A),
    unlinkedOutgoingFailed: mk("unlinked-failed", A),
    otherExpertNoAnswer: mk("other-expert", B),
    otherExpertNever: mk("other-expert-never", B),
    cancelledNever: mk("cancelled-never", A, "cancelled"),
  };
  const log = (cid, cols) => {
    const keys = ["customer_id", "created_at", ...Object.keys(cols)];
    crmDb.prepare(`INSERT INTO call_logs(${keys.join(",")}) VALUES(${keys.map(() => "?").join(",")})`).run(cid, now, ...Object.values(cols));
    return Number(queryRow("SELECT MAX(id) id FROM call_logs").id);
  };
  let evSeq = 0;
  const ev = (cid, direction, status, callLogId = null) => {
    evSeq++;
    crmDb.prepare("INSERT INTO voip_after_call_events(external_id,phone,direction,status,started_at,ended_at,extensions_json,customer_id,call_log_id,has_recording) VALUES(?,?,?,?,?,?,?,?,?,0)")
      .run(`csf-${evSeq}`, "09000000000", direction, status, now, now, "[]", cid, callLogId);
  };
  log(c.onlyUpgradeNote, { subject: "ارتقا به اولویت ۱ توسط کاظمی" });
  { const id = log(c.onlyInboundMissed, { subject: "تماس ورودی مرکز تماس (NO ANSWER)" }); ev(c.onlyInboundMissed, "incoming", "NO ANSWER", id); }
  log(c.smsOnly, { subject: "پیامک", expert_notes: "پیامک ارسال شد" });
  log(c.manualNoAnswer, { subject: "کارهای امروز", source: "out_of_list", outcome: "no_answer", call_result: "no_answer" });
  { const id = log(c.voipNoAnswer, { subject: "تماس خروجی مرکز تماس (NO ANSWER)" }); ev(c.voipNoAnswer, "outgoing", "NO ANSWER", id); }
  log(c.legacyTextNoAnswer, { subject: "تماس اولیه — بی‌پاسخ", expert_notes: "جواب نداد" });
  log(c.busyThenNoAnswer, { subject: "پیگیری", outcome: "no_answer", call_result: "off_or_busy" });
  log(c.manualAnswered, { subject: "مشاوره", source: "manual", outcome: "answered", call_result: "answered" });
  log(c.noAnswerThenAnswered, { subject: "پیگیری", call_result: "no_answer" });
  { const id = log(c.noAnswerThenAnswered, { subject: "تماس خروجی مرکز تماس (ANSWERED)" }); ev(c.noAnswerThenAnswered, "outgoing", "ANSWERED", id); }
  { const id = log(c.inboundAnsweredOnly, { subject: "تماس ورودی مرکز تماس (ANSWERED)" }); ev(c.inboundAnsweredOnly, "incoming", "ANSWERED", id); }
  log(c.legacyNote, { subject: "مشاوره", expert_notes: "صحبت شد، مدارک را می‌فرستد" });
  ev(c.unlinkedOutgoingFailed, "outgoing", "FAILED", null);
  log(c.otherExpertNoAnswer, { subject: "پیگیری", call_result: "no_answer" });

  const ids = async (tok, qs) => {
    const r = await call("GET", `/customers?limit=1000&${qs}`, tok);
    assert.equal(r.status, 200, JSON.stringify(r.json));
    return { ids: r.json.items.map((x) => Number(x.id)).sort((a, b) => a - b), total: Number(r.json.total) };
  };
  const sorted = (arr) => [...arr].sort((a, b) => a - b);
  const base = "search=CSF";

  await test("flag OFF (absent): probe 404 and callStatus ignored", async () => {
    setFlag(false);
    assert.equal((await call("GET", "/customer-call-status-filter/me", adminTok)).status, 404);
    const all = await ids(adminTok, base);
    const f = await ids(adminTok, `${base}&callStatus=no_contact`);
    assert.deepEqual(f.ids, all.ids);
    assert.equal(f.total, all.total);
    assert.equal(all.ids.length, Object.keys(c).length);
  });

  setFlag(true);
  await test("flag ON: probe enabled for signed-in user, 401 anonymous", async () => {
    const r = await call("GET", "/customer-call-status-filter/me", adminTok);
    assert.equal(r.status, 200); assert.equal(r.json.enabled, true);
    assert.equal((await call("GET", "/customer-call-status-filter/me", null)).status, 401);
  });

  const expectNoContact = [c.never, c.onlyUpgradeNote, c.onlyInboundMissed, c.smsOnly, c.otherExpertNever, c.cancelledNever];
  const expectNoAnswer = [c.manualNoAnswer, c.voipNoAnswer, c.legacyTextNoAnswer, c.busyThenNoAnswer, c.unlinkedOutgoingFailed, c.otherExpertNoAnswer];

  await test("«بدون تماس»: never called (upgrade note / missed inbound / SMS-only do not count as a call)", async () => {
    const r = await ids(adminTok, `${base}&callStatus=no_contact`);
    assert.deepEqual(r.ids, sorted(expectNoContact));
    assert.equal(r.total, expectNoContact.length);
  });
  await test("«بی‌پاسخ»: called but never answered; answered / inbound-answered / legacy noted calls excluded", async () => {
    const r = await ids(adminTok, `${base}&callStatus=no_answer`);
    assert.deepEqual(r.ids, sorted(expectNoAnswer));
    assert.equal(r.total, expectNoAnswer.length);
  });
  await test("combined with another filter (status=cancelled) and totals respect it", async () => {
    const r = await ids(adminTok, `${base}&status=cancelled&callStatus=no_contact`);
    assert.deepEqual(r.ids, [c.cancelledNever]);
    assert.equal(r.total, 1);
    const p = await ids(adminTok, `${base}&status=in_progress&callStatus=no_answer`);
    assert.equal(p.total, expectNoAnswer.length);
  });
  await test("pagination total is the filtered total", async () => {
    const r = await call("GET", `/customers?limit=2&offset=0&${base}&callStatus=no_answer`, adminTok);
    assert.equal(r.json.items.length, 2);
    assert.equal(Number(r.json.total), expectNoAnswer.length);
  });
  await test("expert scoping: expert sees only own customers in both filters", async () => {
    const nc = await ids(exATok, `${base}&purpose=incoming_call&callStatus=no_contact`);
    assert.ok(!nc.ids.includes(c.otherExpertNever), "other expert's never-called customer leaked");
    assert.ok(nc.ids.includes(c.never));
    const na = await ids(exATok, `${base}&purpose=incoming_call&callStatus=no_answer`);
    assert.ok(!na.ids.includes(c.otherExpertNoAnswer), "other expert's no-answer customer leaked");
    assert.equal(na.total, na.ids.length);
    const all = await ids(exATok, `${base}&purpose=incoming_call`);
    for (const id of [...nc.ids, ...na.ids]) assert.ok(all.ids.includes(id));
  });
  await test("unknown callStatus value is ignored", async () => {
    const all = await ids(adminTok, base);
    const r = await ids(adminTok, `${base}&callStatus=bogus`);
    assert.deepEqual(r.ids, all.ids);
  });
  await test("index on voip_after_call_events(customer_id) exists", async () => {
    assert.ok(queryRow("SELECT 1 x FROM sqlite_master WHERE type='index' AND name='idx_after_call_customer'"));
  });
} catch (e) {
  failed++; console.log("fixture crashed", e);
} finally {
  server?.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log(`${passed} passed, ${failed} failed`);
process.exit(failed ? 1 : 0);
