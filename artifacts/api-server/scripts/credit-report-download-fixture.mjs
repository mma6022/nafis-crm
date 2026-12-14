// credit-report download v1 fixture (t1145, flag.credit_report_download_v1): «دانلود فایل اعتبارسنجی».
// No network, no provider call: globalThis.fetch throws and records. Synthetic data on a COPY of a masked DB; never the live DB.
// Usage: SMC_FIXTURE_DB=/path/masked.db node scripts/run-bundled-fixture.mjs scripts/credit-report-download-fixture.mjs
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";

const src = process.env.SMC_FIXTURE_DB;
if (!src) { console.log("SKIP (set SMC_FIXTURE_DB)"); process.exit(0); }
assert.notEqual(fs.realpathSync(src), "/var/lib/nafisvam/customers.db", "refusing live DB");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cr-fx-"));
const dbPath = path.join(dir, "crm.db");
fs.copyFileSync(src, dbPath); fs.chmodSync(dbPath, 0o600);
for (const k of Object.keys(process.env)) if (/^(SAPI_|IR_RELAY|ICS24_|NAFIS_IDTEST)/.test(k)) delete process.env[k]; // never a real provider config in tests
Object.assign(process.env, { CRM_DATABASE_PATH: dbPath, NODE_ENV: "production", LOG_LEVEL: "silent", DP_TEST_NO_BELLS: "1", BALE_BOT_WORKER: "0", SAB_FEEDER: "0",
  SMS_DISABLED: "1", SESSION_SECRET: `fixture-only-${Math.random().toString(36).slice(2)}-not-a-real-secret-0123456789` });
process.env.AI_INTEGRATIONS_OPENAI_BASE_URL = "http://127.0.0.1:9";
process.env.AI_INTEGRATIONS_OPENAI_API_KEY = "fixture-placeholder";
delete process.env.OPENAI_API_KEY;
const netCalls = [];
globalThis.fetch = async (u) => { netCalls.push(String(u).slice(0, 40)); throw new Error("no network in fixture"); };
let passed = 0; const ok = async (n, f) => { await f(); passed++; console.log("ok -", n); };
let server;
const nid = (nine) => { const s = nine.split("").reduce((n, d, i) => n + Number(d) * (10 - i), 0) % 11; return nine + String(s < 2 ? s : 11 - s); };
const FAKE_A = nid("000000011"), FAKE_O = nid("000000033");
const have = (bin) => spawnSync("which", [bin]).status === 0;
try {
  const express = (await import("express")).default;
  const cookieParser = (await import("cookie-parser")).default;
  const db = await import("../src/lib/crm-db.ts");
  const auth = await import("../src/lib/auth.ts");
  const { default: router } = await import("../src/routes/index.ts");
  const cr = await import("../src/lib/credit-report.ts");
  const pdfLib = await import("../src/lib/credit-report-pdf.ts");
  const layout = await import("../src/lib/credit-report-layout.ts");
  const el = await import("../src/lib/expert-lockdown.ts");
  const { queryRow, queryRows, execute } = db;
  const setKey = (k, v) => v == null ? execute("DELETE FROM call_queue_settings WHERE key=?", [k])
    : execute("INSERT INTO call_queue_settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [k, v]);
  const hash = (sql) => crypto.createHash("sha256").update(JSON.stringify(queryRows(sql))).digest("hex");
  const tableHash = (t) => { try { return hash(`SELECT * FROM ${t} ORDER BY rowid`); } catch { return "absent"; } };
  const allTables = () => queryRows("SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").map((r) => r.name);
  const hashAll = () => Object.fromEntries(allTables().map((t) => [t, tableHash(t)]));
  const changedSince = (h0) => Object.keys(hashAll()).filter((t) => tableHash(t) !== (h0[t] ?? "new")).sort();
  const audits = () => queryRows("SELECT * FROM credit_check_audit WHERE action='report_download' ORDER BY id");

  const tokens = {};
  const ADMIN = 1, KAZEMI = 8, HASANI = 2;
  for (const id of [ADMIN, HASANI, KAZEMI]) {
    const tok = crypto.randomBytes(24).toString("base64url"); tokens[id] = tok;
    execute("INSERT INTO auth_sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)",
      [crypto.createHmac("sha256", process.env.SESSION_SECRET).update(tok).digest("hex"), id, new Date(Date.now() + 86400000).toISOString(), new Date().toISOString()]);
  }
  const app = express(); app.use(cookieParser()); app.use(express.json({ limit: "2mb" }));
  app.use("/elapi", auth.requireAuth, el.expertLockdownGuard, router); // the live guard order (app.ts) for the lockdown checks
  app.use("/api", auth.requireAuth, router);
  app.use((_req, res) => res.status(404).send("spa"));
  server = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
  const port = server.address().port;
  const call = (user, method, p, prefix = "/api") => new Promise((resolve, reject) => {
    const rq = http.request({ host: "127.0.0.1", port, agent: false, method, path: `${prefix}${p}`, headers: user ? { cookie: `crm_session=${tokens[user]}` } : {} }, (res) => {
      const chunks = []; res.on("data", (c) => chunks.push(c));
      res.on("end", () => { const buf = Buffer.concat(chunks); let j = null; if (/json/.test(String(res.headers["content-type"]))) { try { j = JSON.parse(buf.toString("utf8")); } catch { j = null; } }
        resolve({ status: res.statusCode, headers: res.headers, body: j, buf }); });
    });
    rq.on("error", reject); rq.end();
  });

  // customers: CA + CD (Kazemi's, CD has only a debt bundle) + CN (Kazemi's, nothing) + CO (Hasani's)
  const mine = queryRows("SELECT id FROM customers WHERE salesperson_id=(SELECT salesperson_id FROM users WHERE id=?) AND merged_into_customer_id IS NULL AND COALESCE(status,'in_progress')<>'cancelled' ORDER BY id LIMIT 3", [KAZEMI]).map((r) => r.id);
  const CO = queryRow("SELECT id FROM customers WHERE salesperson_id=(SELECT salesperson_id FROM users WHERE id=?) AND merged_into_customer_id IS NULL ORDER BY id LIMIT 1", [HASANI]).id;
  assert.equal(mine.length, 3);
  const [CA, CD, CN] = mine;
  execute("UPDATE customers SET national_code=NULL WHERE national_code IN (?,?)", [FAKE_A, FAKE_O]);
  execute("UPDATE customers SET name=?, national_code=? WHERE id=?", ["سمیرا نمونه‌ی ژاله‌پور", FAKE_A, CA]);
  execute("UPDATE customers SET name=?, national_code=NULL WHERE id=?", ["علی بدهی‌نمونه", CD]);
  execute("UPDATE customers SET name=?, national_code=NULL WHERE id=?", ["مریم بی‌نتیجه", CN]);
  execute("UPDATE customers SET name=?, national_code=? WHERE id=?", ["دیگران نمونه", FAKE_O, CO]);
  execute("DELETE FROM customer_credit_checks WHERE customer_id IN (?,?,?,?)", [CA, CD, CN, CO]);
  try { execute("DELETE FROM customer_debt_inquiries WHERE customer_id IN (?,?,?,?)", [CA, CD, CN, CO]); } catch { /* table absent */ }
  const now = new Date();
  const iso = (mins) => new Date(now.getTime() - mins * 60000).toISOString();
  const addCheck = (cust, user, status, score, mins, extra = {}) => execute(
    `INSERT INTO customer_credit_checks(customer_id,requested_by_user_id,provider,national_code,provider_reference,status,score,score_label,summary,created_at,updated_at,completed_at)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`, [cust, user, "ics24", extra.nid ?? FAKE_A, `fx-ref-${cust}-${mins}`, status, score, null, extra.summary ?? null, iso(mins + 2), iso(mins), status === "report_generated" ? iso(mins) : null]);
  addCheck(CA, KAZEMI, "report_generated", 655, 3000, { summary: "بخش‌های گزارش: هویت، چک" });         // older
  addCheck(CA, KAZEMI, "report_generated", 712, 60, { summary: "بخش‌های گزارش: اطلاعات هویتی، تسهیلات، چک‌های برگشتی (نمونه‌ی ساختگی)" }); // newest finished
  addCheck(CA, KAZEMI, "failed", null, 20);
  addCheck(CA, KAZEMI, "awaiting_otp", null, 5);
  addCheck(CO, HASANI, "report_generated", 530, 90, { nid: FAKE_O, summary: "نمونه‌ی دیگران" });
  const checkIds = queryRows("SELECT id,customer_id,status,score FROM customer_credit_checks WHERE customer_id IN (?,?) ORDER BY id", [CA, CO]);
  const idOf = (cust, status, score) => checkIds.find((r) => r.customer_id === cust && r.status === status && (score == null || r.score === score)).id;
  const OLD = idOf(CA, "report_generated", 655), NEW = idOf(CA, "report_generated", 712), FAILED = idOf(CA, "failed"), WAIT = idOf(CA, "awaiting_otp"), OTHER = idOf(CO, "report_generated");
  // debt bundle (the credit card's data) for CA and CD — synthetic provider-shaped JSON
  const cp = await import("../src/lib/credit-panel.ts"); cp.ensureCpSchema();
  const debtRow = (cust, mins) => execute(`INSERT INTO customer_debt_inquiries(customer_id,requested_by_user_id,national_code_tail,created_at,valid_hours,unpaid_json,color_json,loans_json,ok_parts) VALUES(?,?,?,?,?,?,?,?,3)`,
    [cust, KAZEMI, "011", iso(mins), 24,
      JSON.stringify({ name: "نمونه", count: 2, chequeList: [
        { chequeNumber: "0001234567", amount: 250000000, bouncedAmount: 250000000, branchDescription: "بانک تجارت — شعبه مرکزی", dishonoringBranchName: "شعبه ولیعصر", dishonorReason: "حساب مسدود", chequeDate: "14051001", backDate: "14051005", accountNumber: "0101234567001" },
        { chequeNumber: "0007654321", amount: 90000000, bouncedAmount: 90000000, branchDescription: "بانک ملی", dishonorReason: "کسری موجودی", chequeDate: "14050915", backDate: "14050920", accountNumber: "5566778899" }] }),
      JSON.stringify({ chequeColor: "زرد", chequeColorCode: 2 }),
      JSON.stringify({ count: 3, info: { totalAmount: 2500000000, debtTotalAmount: 1450000000, pastExpiredTotalAmount: 320000000, deferredTotalAmount: 180000000, suspiciousTotalAmount: 95000000, dishonored: 120000000 } })]);
  debtRow(CA, 55); debtRow(CD, 40);
  const guarded = ["team_sales_config", "notification_settings", "contracts", "contract_templates", "loan_plans", "smc_settings", "users", "sales_teams", "sales_team_members", "sms_outbox", "sms_log",
    "customer_credit_checks", "customer_debt_inquiries", "customers", "call_queue_settings"].filter((t) => tableHash(t) !== "absent");
  const before = Object.fromEntries(guarded.map((t) => [t, tableHash(t)]));
  const info = (u, cust, prefix) => call(u, "GET", `/credit-checks/report-info?customerId=${cust}`, prefix);
  const rep = (u, id, q = "", prefix) => call(u, "GET", `/credit-checks/${id}/report${q}`, prefix);
  const pdfText = (buf) => {
    const f = path.join(dir, `t-${crypto.randomBytes(4).toString("hex")}.pdf`); fs.writeFileSync(f, buf);
    const r = spawnSync("pdftotext", ["-layout", f, "-"], { encoding: "utf8" }); return r.stdout ?? "";
  };

  await ok("flag OFF (absent and '0'): report-info and every report route 404 for admin and expert; nothing written", async () => {
    setKey("flag.credit_report_download_v1", null);
    const h0 = hashAll();
    for (const u of [ADMIN, KAZEMI]) {
      assert.equal((await info(u, CA)).status, 404, `info ${u}`);
      assert.equal((await rep(u, NEW)).status, 404, `id ${u}`);
      assert.equal((await rep(u, "latest", `?customerId=${CA}`)).status, 404, `latest ${u}`);
    }
    setKey("flag.credit_report_download_v1", "0");
    assert.equal((await rep(ADMIN, NEW)).status, 404);
    assert.equal((await info(ADMIN, CA)).status, 404);
    const ch = changedSince(h0).filter((t) => t !== "call_queue_settings"); assert.deepEqual(ch, []);
    assert.equal(audits().length, 0);
    // the old live-provider PDF route and the credit list are untouched by the flag
    assert.equal((await call(KAZEMI, "GET", `/customers/${CA}/credit-checks`)).status, 200);
  });

  setKey("flag.credit_report_download_v1", "1");
  await ok("ON: report-info for the expert's own customer = newest FINISHED check (not failed / awaiting), available; customer with nothing = available:false; debt-only = available", async () => {
    const a = await info(KAZEMI, CA); assert.equal(a.status, 200); assert.equal(a.body.enabled, true); assert.equal(a.body.checkId, NEW); assert.equal(a.body.available, true);
    const n = await info(KAZEMI, CN); assert.equal(n.status, 200); assert.equal(n.body.checkId, null); assert.equal(n.body.available, false);
    const d = await info(KAZEMI, CD); assert.equal(d.status, 200); assert.equal(d.body.checkId, null); assert.equal(d.body.available, true);
    assert.equal((await info(KAZEMI, 0)).status, 404); assert.equal((await info(KAZEMI, "abc")).status, 404);
    assert.equal((await call(null, "GET", `/credit-checks/report-info?customerId=${CA}`)).status, 401);
  });

  let firstPdf;
  await ok("download: application/pdf attachment, Persian + ASCII file name with the Jalali date, no-store, valid PDF with the Vazirmatn fonts, one audit row", async () => {
    const a0 = audits().length;
    const r = await rep(KAZEMI, NEW);
    assert.equal(r.status, 200, r.buf.toString().slice(0, 200));
    assert.match(String(r.headers["content-type"]), /^application\/pdf/);
    assert.match(String(r.headers["cache-control"]), /no-store/);
    const cd = String(r.headers["content-disposition"]);
    assert.match(cd, /^attachment; filename="credit-report-\d+-\d+-\d{8}\.pdf"; filename\*=UTF-8''/);
    assert.ok(decodeURIComponent(cd.split("filename*=UTF-8''")[1]).startsWith("گزارش-اعتبارسنجی-"), cd);
    assert.ok(!/[\u0600-\u06ff]/.test(cd.split(";")[1]), "ASCII fallback has no Persian");
    assert.ok(!cd.includes(FAKE_A));
    assert.equal(r.buf.subarray(0, 5).toString("latin1"), "%PDF-");
    assert.ok(r.buf.subarray(-8).toString("latin1").includes("%%EOF"));
    assert.ok(r.buf.length > 20000 && r.buf.length < 400000, `size ${r.buf.length}`);
    const raw = r.buf.toString("latin1");
    assert.ok(raw.includes("/BaseFont /Vazirmatn-Regular") && raw.includes("/BaseFont /Vazirmatn-Bold") && raw.includes("/FontFile2"));
    firstPdf = r.buf;
    const a = audits(); assert.equal(a.length, a0 + 1);
    const row = a[a.length - 1];
    assert.equal(row.actor_user_id, KAZEMI); assert.equal(row.customer_id, CA); assert.equal(row.check_id, NEW); assert.equal(row.action, "report_download"); assert.equal(row.source, "credit_report"); assert.equal(row.outcome, "ok");
    assert.ok(!JSON.stringify(row).includes(FAKE_A));
  });

  await ok("PDF content: Persian text renders (name, labels, score, rank, summary, masked code, cheque rows, loan rows); the full national code is never in the file", async () => {
    if (!have("pdftotext")) { console.log("  (pdftotext missing — text check skipped)"); return; }
    const t = pdfText(firstPdf);
    for (const needle of ["مشخصات", "اعتبارسنجی", "۷۱۲", "A1"]) assert.ok(t.includes(needle), `missing «${needle}»`);
    assert.ok(t.includes("۰۰۰••••"), "masked national code (first 3 + •••• + last 3)");
    assert.ok(!t.replace(/[‪‫‬‎‏]/g, "").includes(FAKE_A) && !t.includes(FAKE_A.replace(/\d/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[d])), "full code absent");
    for (const needle of ["چک", "تومان", "رتبه"]) assert.ok(t.includes(needle), `missing «${needle}»`); // (lam-alef words are extracted char-reversed by poppler, so not used as needles)
    assert.ok(/۲۵٬۰۰۰٬۰۰۰|۲۵,۰۰۰,۰۰۰/.test(t), "rial → toman with grouping (250,000,000 rial = 25,000,000 toman)");
    if (have("pdfinfo")) { const f = path.join(dir, "v.pdf"); fs.writeFileSync(f, firstPdf); const r = spawnSync("pdfinfo", [f], { encoding: "utf8" }); assert.equal(r.status, 0, r.stderr); assert.match(r.stdout, /Pages:\s+1/); }
    if (have("pdffonts")) { const f = path.join(dir, "v2.pdf"); fs.writeFileSync(f, firstPdf); const r = spawnSync("pdffonts", [f], { encoding: "utf8" }); assert.match(r.stdout, /Vazirmatn-Regular\s+CID TrueType\s+Identity-H\s+yes/); }
  });

  await ok("shaping: every Persian letter / digit / punctuation used maps to an embedded glyph; joined forms come out as presentation forms in visual (RTL) order", async () => {
    const sample = "ابپتثجچحخدذرزژسشصضطظعغفقکگلمنوهیءآأإؤئ ۰۱۲۳۴۵۶۷۸۹ ٬ ٫ — «» () ، ؛ : • A-Z 0-9 /";
    for (const cp of Array.from(sample, (c) => c.codePointAt(0))) {
      const forms = pdfLib.visual(String.fromCodePoint(cp));
      assert.ok(forms.length >= 1 && forms.every((f) => pdfLib.hasGlyph(f)), `no glyph for U+${cp.toString(16)}`);
    }
    const v = pdfLib.visual("لا").map((c) => c.toString(16));
    assert.deepEqual(v, ["fefb"], "lam-alef ligature");
    const word = pdfLib.visual("سلام").map((c) => c.toString(16)); // logical: س(initial) + لا(final ligature) + م(isolated: ا does not join forward); visual = reversed
    assert.deepEqual(word, ["fee1", "fefc", "feb3"], `سلام → ${word}`);
    assert.deepEqual(pdfLib.visual("ه\u200cی").map((c) => c.toString(16)), ["fbfc", "fee9"], "ZWNJ: both letters isolated, no glyph for the ZWNJ itself");
    assert.deepEqual(pdfLib.visual("هی").map((c) => c.toString(16)), ["fbfd", "feeb"], "without ZWNJ: joined (final + initial)");
    assert.deepEqual(pdfLib.visual("ب").map((c) => c.toString(16)), ["fe8f"]);
    assert.ok(pdfLib.measure("گزارش اعتبارسنجی اعتباری", 12, "bold") > 80);
    // digits keep their order inside their run
    assert.equal(String.fromCodePoint(...pdfLib.visual("۱۲۳")), "۱۲۳");
    assert.equal(layout.maskNationalCode("0012345678"), "۰۰۱••••۶۷۸");
  });

  await ok("«latest» + customerId = the same newest finished check; an older check by id works too; debt-only customer gets a report; each download = one more audit row", async () => {
    const a0 = audits().length;
    const l = await rep(KAZEMI, "latest", `?customerId=${CA}`); assert.equal(l.status, 200); assert.equal(l.buf.subarray(0, 5).toString("latin1"), "%PDF-");
    const o = await rep(KAZEMI, OLD); assert.equal(o.status, 200);
    const d = await rep(KAZEMI, "latest", `?customerId=${CD}`); assert.equal(d.status, 200);
    const a = audits(); assert.equal(a.length, a0 + 3);
    assert.deepEqual(a.slice(-3).map((x) => [x.customer_id, x.check_id]), [[CA, NEW], [CA, OLD], [CD, null]]);
    if (have("pdftotext")) { const t = pdfText(d.buf); assert.ok(t.includes("چک") && !t.includes("رتبه‌ی ")); }
  });

  await ok("no result: failed / awaiting_otp check → 409 no_result; customer with nothing → 409; unknown id / bad id → 404; none audited", async () => {
    const a0 = audits().length;
    for (const id of [FAILED, WAIT]) { const r = await rep(KAZEMI, id); assert.equal(r.status, 409, String(id)); assert.equal(r.body.code, "no_result"); }
    assert.equal((await rep(KAZEMI, "latest", `?customerId=${CN}`)).status, 409);
    assert.equal((await rep(KAZEMI, 99999999)).status, 404);
    assert.equal((await rep(KAZEMI, "abc")).status, 404);
    assert.equal((await rep(KAZEMI, "latest")).status, 404);
    assert.equal(audits().length, a0);
  });

  await ok("access: an expert never gets another expert's report (by id, by latest, report-info) = 404; the other expert can; admin can; unauthenticated 401; none of the denials audited", async () => {
    const a0 = audits().length;
    assert.equal((await rep(KAZEMI, OTHER)).status, 404);
    assert.equal((await rep(KAZEMI, "latest", `?customerId=${CO}`)).status, 404);
    assert.equal((await info(KAZEMI, CO)).status, 404);
    assert.equal((await rep(HASANI, NEW)).status, 404);
    assert.equal((await rep(HASANI, "latest", `?customerId=${CA}`)).status, 404);
    assert.equal((await rep(null, NEW)).status, 401);
    assert.equal(audits().length, a0);
    assert.equal((await rep(HASANI, OTHER)).status, 200);
    assert.equal((await rep(ADMIN, NEW)).status, 200);
    assert.equal((await rep(ADMIN, OTHER)).status, 200);
    assert.equal(audits().length, a0 + 3);
    const last = audits().slice(-3); assert.deepEqual(last.map((x) => x.actor_user_id), [HASANI, ADMIN, ADMIN]);
  });

  await ok("a token in the URL does nothing: ?token= / ?access_token= are ignored (the session cookie is the only way in)", async () => {
    const r = await new Promise((resolve, reject) => { const rq = http.request({ host: "127.0.0.1", port, agent: false, method: "GET", path: `/api/credit-checks/${NEW}/report?token=${tokens[KAZEMI]}&access_token=${tokens[KAZEMI]}` }, (res) => { res.resume(); res.on("end", () => resolve(res.statusCode)); }); rq.on("error", reject); rq.end(); });
    assert.equal(r, 401);
  });

  await ok("expert lockdown (flag.expert_lockdown on): own customer → 200 (id, latest, info); another expert's customer → 403 expert_lockdown_customer; flag OFF → no file", async () => {
    setKey("flag.expert_lockdown", "1");
    for (const r of [await rep(KAZEMI, NEW, "", "/elapi"), await rep(KAZEMI, "latest", `?customerId=${CA}`, "/elapi"), await info(KAZEMI, CA, "/elapi")]) assert.equal(r.status, 200, JSON.stringify(r.body));
    for (const r of [await rep(KAZEMI, OTHER, "", "/elapi"), await rep(KAZEMI, "latest", `?customerId=${CO}`, "/elapi"), await info(KAZEMI, CO, "/elapi")]) {
      assert.equal(r.status, 403, JSON.stringify(r.body)); assert.equal(r.body.error, "expert_lockdown_customer");
    }
    setKey("flag.credit_report_download_v1", null);
    const off = await rep(KAZEMI, NEW, "", "/elapi"); assert.ok(off.status === 404 || off.status === 403, `OFF → no access (${off.status})`); assert.ok(!off.buf.subarray(0, 5).toString("latin1").startsWith("%PDF"));
    setKey("flag.credit_report_download_v1", "1"); setKey("flag.expert_lockdown", null);
  });

  await ok("read-only: no table other than credit_check_audit / auth_sessions / call_queue_settings changed; guarded tables untouched; fetch (provider) never called", async () => {
    for (const t of guarded.filter((t) => t !== "call_queue_settings")) assert.equal(tableHash(t), before[t], t);
    assert.deepEqual(netCalls, []);
    const rows = audits(); assert.ok(rows.length >= 8);
    assert.ok(rows.every((r) => r.outcome === "ok" && r.source === "credit_report"));
  });

  await ok("model: rank derived from the score (712 → A1, 655 → A3), masked code only, rial ÷ 10 = toman, Jalali Tehran time", async () => {
    const m = cr.loadReportModel(CA, NEW); assert.equal(m.rank, "A1"); assert.equal(m.score, 712); assert.equal(m.nationalCodeMasked.includes(FAKE_A), false);
    assert.equal(cr.loadReportModel(CA, OLD).rank, "A3");
    assert.equal(layout.tomanText(250000000), "۲۵٬۰۰۰٬۰۰۰ تومان");
    assert.equal(layout.compactJalali("14051001"), "۱ دی ۱۴۰۵");
    assert.match(layout.jalaliDateTimeText("2026-12-09T08:00:00.000Z"), /^۱۸ آذر ۱۴۰۵، ساعت ۱۱:۳۰$/);
    assert.equal(cr.loadReportModel(CN, null).error, "no_result");
  });

  await ok("flag back OFF with results saved: routes 404 again", async () => {
    setKey("flag.credit_report_download_v1", null);
    assert.equal((await rep(ADMIN, NEW)).status, 404); assert.equal((await info(ADMIN, CA)).status, 404);
  });
  console.log(`\n${passed} passed`);
} catch (e) {
  console.error("FAIL", e); process.exitCode = 1;
} finally {
  server?.close();
  fs.rmSync(dir, { recursive: true, force: true });
  setTimeout(() => process.exit(process.exitCode ?? 0), 50).unref();
}
