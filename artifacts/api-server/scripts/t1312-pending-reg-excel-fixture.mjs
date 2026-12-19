// t1312 «خروجی اکسل» for «در انتظار ثبت». Masked DB COPY only; no network. Run under: unshare -rn
// Usage: MASKED_DB=/workspace/t861/masked.db node scripts/run-bundled-fixture.mjs scripts/t1312-pending-reg-excel-fixture.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

const src = process.env.MASKED_DB;
if (!src) { console.log("SKIP (set MASKED_DB)"); process.exit(0); }
if (fs.realpathSync(src) === "/var/lib/nafisvam/customers.db") throw new Error("REFUSE_LIVE_DB");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t1312-"));
const dbPath = path.join(dir, "crm.db");
fs.copyFileSync(src, dbPath);
Object.assign(process.env, { CRM_DATABASE_PATH: dbPath, NODE_ENV: "production", LOG_LEVEL: "warn", LOAN_REQUEST_DRAFTS_JOBS: "off", SESSION_SECRET: "fixture-" + crypto.randomBytes(20).toString("hex") + "-0123456789abcdef" });
process.env.AI_INTEGRATIONS_OPENAI_BASE_URL ||= "http://127.0.0.1:9";
process.env.AI_INTEGRATIONS_OPENAI_API_KEY ||= "fixture-placeholder";
globalThis.fetch = async () => { throw new Error("unexpected network call"); };
const XLSX = createRequire("/workspace/nafisland-store/package.json")("xlsx");

let passed = 0;
const ok = async (name, fn) => { await fn(); passed++; console.log("ok -", name); };
const { execute, queryRow, queryRows } = await import("../src/lib/crm-db.ts");
const auth = await import("../src/lib/auth.ts");
const exp = (await import("../src/routes/admin-excel-export.ts")).default;
const draftsRouter = (await import("../src/routes/loan-request-drafts.ts")).default;

const setFlag = (k, on) => { if (on) execute("INSERT OR REPLACE INTO call_queue_settings(key,value,updated_at) VALUES(?,?,datetime('now'))", [k, "1"]); else execute("DELETE FROM call_queue_settings WHERE key=?", [k]); };
const EX = "flag.admin_excel_export_v1";
const ADMIN = Number(queryRow("SELECT id FROM users WHERE role='admin' AND active=1 ORDER BY id LIMIT 1").id);
const NONS = queryRows("SELECT id, role FROM users WHERE role NOT IN ('admin','sales_manager') AND active=1 GROUP BY role ORDER BY role").map((r) => ({ id: Number(r.id), role: r.role }));

function call(router, routePath, { uid, query = {} } = {}) {
  return new Promise((resolve, reject) => {
    const layer = router.stack.find((l) => l.route?.path === routePath && l.route.methods.get);
    if (!layer) return reject(new Error("no route " + routePath));
    const handlers = layer.route.stack.map((s) => s.handle);
    let status = 200; const headers = {}; let done = false;
    const res = {
      locals: { authUser: uid == null ? undefined : auth.getAuthUserById(uid) }, headersSent: false,
      setHeader(k, v) { headers[String(k).toLowerCase()] = v; return this; }, getHeader(k) { return headers[String(k).toLowerCase()]; }, removeHeader() {}, vary() { return this; }, type() { return this; },
      status(s) { status = s; return this; },
      json(b) { this.headersSent = true; if (!done) { done = true; resolve({ status, json: b, headers }); } return this; },
      send(b) { this.headersSent = true; if (!done) { done = true; resolve({ status, body: b, headers }); } return this; },
      end() { this.headersSent = true; if (!done) { done = true; resolve({ status, headers }); } return this; },
    };
    const req = { method: "GET", url: routePath, path: routePath, params: {}, query, headers: {}, cookies: {}, header: () => undefined, get: () => undefined, on() { return this; } };
    const run = (i) => { if (done) return; if (i >= handlers.length) { done = true; resolve({ status, headers }); return; }
      try { const r = handlers[i](req, res, (e) => e ? reject(e) : run(i + 1)); if (r?.then) r.catch(reject); } catch (e) { reject(e); } };
    run(0);
  });
}
const P = "/admin-excel-export/pending-registrations.xlsx";
function sheet(buf) {
  assert.equal(buf.subarray(0, 2).toString(), "PK", "zip magic");
  const wb = XLSX.read(buf, { type: "buffer" });
  const ws = wb.Sheets[wb.SheetNames[0]];
  const rows = XLSX.utils.sheet_to_json(ws, { header: 1, raw: false, defval: "" }).map((r) => r.map((c) => String(c)));
  const xml = XLSX.CFB ? null : null;
  return { wb, name: wb.SheetNames[0], rows, rtl: Boolean(wb.Workbook?.Views?.[0]?.RTL) };
}
async function queue(uid, query = {}) {
  const r = await call(draftsRouter, "/loan-request-drafts", { uid, query });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  return r.json;
}
const H = (rows, h) => { const i = rows[0].indexOf(h); assert.ok(i >= 0, "header " + h); return i; };

await ok("flag OFF (absent, as default): admin gets 404 on the pending export", async () => {
  setFlag(EX, false);
  assert.equal((await call(exp, P, { uid: ADMIN })).status, 404);
  assert.equal((await call(exp, "/admin-excel-export/me", { uid: ADMIN })).json.excel.allowed, false);
});
await ok("flag OFF: non-admin also 404 (feature hidden)", async () => {
  for (const n of NONS) assert.equal((await call(exp, P, { uid: n.id })).status, 404);
});

setFlag(EX, true);
await ok("flag ON: unauthenticated → 401", async () => {
  assert.equal((await call(exp, P, { uid: null })).status, 401);
});
await ok("flag ON: every non-admin role → 403", async () => {
  assert.ok(NONS.length > 0);
  for (const n of NONS) { const r = await call(exp, P, { uid: n.id }); assert.equal(r.status, 403, n.role); }
  console.log("   non-admin roles checked:", NONS.map((n) => n.role).join(", "));
});
await ok("sales_manager (acts as admin everywhere, same as the other exports) → 200", async () => {
  const sm = queryRow("SELECT id FROM users WHERE role='sales_manager' AND active=1 LIMIT 1");
  if (sm) assert.equal((await call(exp, P, { uid: Number(sm.id) })).status, 200); else console.log("   (no sales_manager user)");
});
await ok("flag ON: /me allowed for admin only (button visibility)", async () => {
  assert.equal((await call(exp, "/admin-excel-export/me", { uid: ADMIN })).json.excel.allowed, true);
  for (const n of NONS) assert.equal((await call(exp, "/admin-excel-export/me", { uid: n.id })).json.excel.allowed, false);
});

let saved;
await ok("flag ON: admin → 200, xlsx MIME, attachment name dar-entezar-sabt-<jalali>.xlsx, no-store", async () => {
  const r = await call(exp, P, { uid: ADMIN });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  assert.match(String(r.headers["content-type"]), /application\/vnd\.openxmlformats-officedocument\.spreadsheetml\.sheet/);
  assert.match(String(r.headers["content-disposition"]), /^attachment; filename="dar-entezar-sabt-1[34]\d\d-\d\d-\d\d\.xlsx"/);
  assert.match(String(r.headers["cache-control"]), /no-store/);
  assert.ok(Buffer.isBuffer(r.body));
  saved = r.body;
});
await ok("parses with xlsx: RTL sheet named «در انتظار ثبت», Persian headers", async () => {
  const s = sheet(saved);
  assert.equal(s.name, "در انتظار ثبت");
  assert.equal(s.rtl, true, "rightToLeft");
  for (const h of ["نوع ردیف", "شناسه مشتری", "نام مشتری", "موبایل", "کد ملی", "طرح", "مرحله", "هزینه‌ی پرونده", "کارشناس فروش", "وضعیت", "تاریخ ایجاد", "آخرین ذخیره"]) assert.ok(s.rows[0].includes(h), h);
  console.log("   headers:", s.rows[0].join(" | "));
});
await ok("rows = exactly the «در انتظار ثبت» queue (drafts + orphan fees + legacy pre-registrations), same order", async () => {
  const q = await queue(ADMIN);
  const s = sheet(saved);
  const kinds = s.rows.slice(1).map((r) => r[0]);
  const ids = s.rows.slice(1).map((r) => r[H(s.rows, "شناسه مشتری")]);
  const expIds = [...q.items.map((d) => String(d.customerId)), ...(q.orphanFees ?? []).map((o) => String(o.customerId)), ...(q.legacyCases ?? []).map((a) => String(a.customerId))];
  assert.deepEqual(ids, expIds);
  assert.equal(kinds.filter((k) => k === "درخواست نیمه‌کاره").length, q.items.length);
  assert.equal(kinds.filter((k) => k === "هزینه‌ی واریزشده بدون پرونده").length, (q.orphanFees ?? []).length);
  assert.equal(kinds.filter((k) => k === "پیش‌ثبت‌نام قدیمی").length, (q.legacyCases ?? []).length);
  assert.ok(q.items.length > 0, "fixture has pending drafts");
  // draft columns match the list item
  const ci = Object.fromEntries(["نام مشتری", "موبایل", "مرحله", "هزینه‌ی پرونده", "وضعیت", "کارشناس فروش"].map((h) => [h, H(s.rows, h)]));
  q.items.forEach((d, i) => {
    const r = s.rows[i + 1];
    assert.equal(r[ci["نام مشتری"]], d.customerName ?? "");
    assert.equal(r[ci["موبایل"]], d.customerPhone ?? "");
    assert.ok(r[ci["مرحله"]].startsWith("مرحله " + d.step + " از " + d.totalSteps));
    assert.equal(r[ci["هزینه‌ی پرونده"]], d.paid ? "واریز شده" : "واریز نشده");
    assert.equal(r[ci["وضعیت"]], "در انتظار ثبت");
  });
  console.log("   drafts", q.items.length, "orphans", (q.orphanFees ?? []).length, "legacy", (q.legacyCases ?? []).length);
});
await ok("excludes submitted / deleted drafts and customers outside the queue", async () => {
  const s = sheet(saved);
  const closed = queryRows("SELECT DISTINCT customer_id FROM loan_request_drafts WHERE (status<>'pending_registration' OR deleted_at IS NOT NULL) AND customer_id NOT IN (SELECT customer_id FROM loan_request_drafts WHERE status='pending_registration' AND deleted_at IS NULL)").map((r) => String(r.customer_id));
  const draftIds = new Set(s.rows.slice(1).filter((r) => r[0] === "درخواست نیمه‌کاره").map((r) => r[1]));
  const leaked = closed.filter((c) => draftIds.has(c));
  assert.equal(leaked.length, 0, "closed-draft customers leaked: " + leaked.join(","));
  console.log("   closed-only draft customers checked:", closed.length);
});
await ok("national code filled from customers, mobiles unmasked, Jalali dates", async () => {
  const s = sheet(saved);
  const nc = H(s.rows, "کد ملی"), mb = H(s.rows, "موبایل"), up = H(s.rows, "آخرین ذخیره");
  const drafts = s.rows.slice(1).filter((r) => r[0] === "درخواست نیمه‌کاره");
  let withNat = 0;
  for (const r of drafts) {
    const n = queryRow("SELECT national_code FROM customers WHERE id=?", [Number(r[1])])?.national_code ?? "";
    assert.equal(r[nc], String(n ?? ""));
    if (r[nc]) withNat++;
    assert.ok(!r[mb].includes("*"));
  }
  assert.ok(drafts.some((r) => /^09\d{9}$/.test(r[mb])), "mobiles present");
  assert.ok(drafts.every((r) => /^1[34]\d\d\/\d\d\/\d\d \d\d:\d\d$/.test(r[up])), "jalali datetime");
  console.log("   with national code", withNat, "/", drafts.length);
});
for (let [label, query] of [["search-name", null], ["search-id", null], ["scope-mine", { scope: "mine" }], ["paid", { paid: "1" }], ["search-none", { search: "zzzz-no-such-customer" }]]) {
  await ok("filters (" + label + "): export rows = queue rows for the same query", async () => {
    if (label === "search-name") { const q0 = await queue(ADMIN); const nm = String(q0.items.find((d) => d.customerName)?.customerName ?? "").split(" ")[0]; query = { search: nm }; }
    if (label === "search-id") { const q0 = await queue(ADMIN); query = { search: "#" + q0.items[0].customerId }; }
    const q = await queue(ADMIN, query);
    const r = await call(exp, P, { uid: ADMIN, query });
    assert.equal(r.status, 200);
    const s = sheet(r.body);
    const expIds = [...q.items.map((d) => String(d.customerId)), ...(q.orphanFees ?? []).map((o) => String(o.customerId)), ...(q.legacyCases ?? []).map((a) => String(a.customerId))];
    assert.deepEqual(s.rows.slice(1).map((x) => x[1]), expIds, JSON.stringify(query));
    if (label === "search-none") assert.equal(s.rows.length, 1, "header only");
    if (label === "search-id") assert.ok(expIds.length >= 1);
    console.log("   ", JSON.stringify(query), "rows", s.rows.length - 1);
  });
}
await ok("existing exports unchanged: customers.xlsx and loan-applications.xlsx still 200 for admin", async () => {
  assert.equal((await call(exp, "/admin-excel-export/customers.xlsx", { uid: ADMIN })).status, 200);
  assert.equal((await call(exp, "/admin-excel-export/loan-applications.xlsx", { uid: ADMIN })).status, 200);
});
await ok("flag back OFF: pending export 404 again", async () => {
  setFlag(EX, false);
  assert.equal((await call(exp, P, { uid: ADMIN })).status, 404);
});

fs.mkdirSync("/workspace/pending-reg-excel-v1", { recursive: true });
if (saved) fs.writeFileSync("/workspace/pending-reg-excel-v1/dar-entezar-sabt-fixture.xlsx", saved);
console.log("# passed", passed);
