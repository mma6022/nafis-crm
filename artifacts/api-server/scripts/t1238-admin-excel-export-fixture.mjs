// t1238 admin Excel export + requests last note. Masked DB COPY only; no network.
// Usage: MASKED_DB=/workspace/t861/masked.db node scripts/run-bundled-fixture.mjs scripts/t1238-admin-excel-export-fixture.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { inflateRawSync } from "node:zlib";

const src = process.env.MASKED_DB;
if (!src) { console.log("SKIP (set MASKED_DB)"); process.exit(0); }
if (fs.realpathSync(src) === "/var/lib/nafisvam/customers.db") throw new Error("REFUSE_LIVE_DB");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t1238-"));
const dbPath = path.join(dir, "crm.db");
fs.copyFileSync(src, dbPath);
Object.assign(process.env, { CRM_DATABASE_PATH: dbPath, NODE_ENV: "production", LOG_LEVEL: "warn", SESSION_SECRET: "fixture-" + crypto.randomBytes(20).toString("hex") + "-0123456789abcdef" });
process.env.AI_INTEGRATIONS_OPENAI_BASE_URL ||= "http://127.0.0.1:9";
process.env.AI_INTEGRATIONS_OPENAI_API_KEY ||= "fixture-placeholder";
globalThis.fetch = async () => { throw new Error("unexpected network call"); };

let passed = 0;
const ok = async (name, fn) => { await fn(); passed++; console.log("ok -", name); };
const { execute, queryRow, queryRows } = await import("../src/lib/crm-db.ts");
const auth = await import("../src/lib/auth.ts");
const exp = (await import("../src/routes/admin-excel-export.ts")).default;
const loans = (await import("../src/routes/loan-applications.ts")).default;
const crm = (await import("../src/routes/crm.ts")).default;
(await import("../src/lib/customer-phones.ts")).ensureCustomerPhonesSchema(); // as routes/index.ts does at startup

const setFlag = (k, on) => { if (on) execute("INSERT OR REPLACE INTO call_queue_settings(key,value,updated_at) VALUES(?,?,datetime('now'))", [k, "1"]); else execute("DELETE FROM call_queue_settings WHERE key=?", [k]); };
const EX = "flag.admin_excel_export_v1", LN = "flag.requests_last_note_v1";
const ADMIN = Number(queryRow("SELECT id FROM users WHERE role='admin' AND active=1 ORDER BY id LIMIT 1").id);
const NON = Number(queryRow("SELECT id FROM users WHERE role IN ('salesperson','registrar') AND active=1 ORDER BY id LIMIT 1").id);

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

// minimal zip reader
function unzip(buf) {
  const out = {};
  let eocd = buf.length - 22;
  while (eocd >= 0 && buf.readUInt32LE(eocd) !== 0x06054b50) eocd--;
  const n = buf.readUInt16LE(eocd + 10); let off = buf.readUInt32LE(eocd + 16);
  for (let i = 0; i < n; i++) {
    assert.equal(buf.readUInt32LE(off), 0x02014b50);
    const method = buf.readUInt16LE(off + 10), csize = buf.readUInt32LE(off + 20), nlen = buf.readUInt16LE(off + 28), xlen = buf.readUInt16LE(off + 30), clen = buf.readUInt16LE(off + 32), lho = buf.readUInt32LE(off + 42);
    const name = buf.subarray(off + 46, off + 46 + nlen).toString("utf8");
    const ln = buf.readUInt16LE(lho + 26), lx = buf.readUInt16LE(lho + 28);
    const data = buf.subarray(lho + 30 + ln + lx, lho + 30 + ln + lx + csize);
    out[name] = (method === 8 ? inflateRawSync(data) : data).toString("utf8");
    off += 46 + nlen + xlen + clen;
  }
  return out;
}
const unesc = (s) => s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&amp;/g, "&");
function parseSheet(buf) {
  assert.equal(buf.subarray(0, 2).toString(), "PK");
  const z = unzip(buf);
  const sheet = z["xl/worksheets/sheet1.xml"];
  const rows = [...sheet.matchAll(/<row r="\d+">(.*?)<\/row>/gs)].map((m) => [...m[1].matchAll(/<c [^>]*?(?:\/>|>(?:<is><t[^>]*>(.*?)<\/t><\/is>)?<\/c>)/gs)].map((c) => unesc(c[1] ?? "")));
  return { rows, rtl: /rightToLeft="1"/.test(sheet), workbook: z["xl/workbook.xml"] };
}
async function listAll(router, p, query, uid, pageKey) {
  const items = []; let page = 0;
  for (;;) {
    const q = p === "/customers" ? { ...query, limit: "1000", offset: String(page * 1000) } : { ...query, page: String(page + 1), limit: "100" };
    const r = await call(router, p, { uid, query: q });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    items.push(...r.json.items);
    if (items.length >= r.json.total || !r.json.items.length) return { items, total: r.json.total };
    page++;
  }
}

await ok("flag OFF (default): /me disabled, export endpoints 404 even for admin", async () => {
  setFlag(EX, false);
  const me = await call(exp, "/admin-excel-export/me", { uid: ADMIN });
  assert.equal(me.json.excel.enabled, false); assert.equal(me.json.excel.allowed, false);
  assert.equal((await call(exp, "/admin-excel-export/loan-applications.xlsx", { uid: ADMIN })).status, 404);
  assert.equal((await call(exp, "/admin-excel-export/customers.xlsx", { uid: ADMIN })).status, 404);
});

setFlag(EX, true);
await ok("flag ON: /me allowed only for admin", async () => {
  assert.equal((await call(exp, "/admin-excel-export/me", { uid: ADMIN })).json.excel.allowed, true);
  assert.equal((await call(exp, "/admin-excel-export/me", { uid: NON })).json.excel.allowed, false);
});
await ok("flag ON: non-admin gets 403 on both exports", async () => {
  assert.equal((await call(exp, "/admin-excel-export/loan-applications.xlsx", { uid: NON })).status, 403);
  assert.equal((await call(exp, "/admin-excel-export/customers.xlsx", { uid: NON })).status, 403);
});

const saved = {};
for (const [label, query] of [["all", {}], ["status", { status: "approved" }], ["stage", { stage: "completed" }], ["search", { search: "محمد" }], ["tab-progress", { caseScope: "in-progress" }]]) {
  await ok("loans export (" + label + "): valid RTL xlsx, rows = filtered list total", async () => {
    const r = await call(exp, "/admin-excel-export/loan-applications.xlsx", { uid: ADMIN, query: { ...query, page: "2", limit: "20" } });
    assert.equal(r.status, 200, JSON.stringify(r.json ?? r.body?.toString?.().slice(0, 200)));
    assert.match(String(r.headers["content-type"]), /spreadsheetml/);
    const s = parseSheet(r.body);
    assert.equal(s.rtl, true);
    const list = await listAll(loans, "/loan-applications", query, ADMIN);
    assert.equal(s.rows.length - 1, list.total, "rows vs list total");
    assert.deepEqual(s.rows.slice(1).map((x) => x[0]), list.items.map((a) => String(a.id)), "same cases, same order");
    assert.equal(s.rows[0][0], "شماره پرونده");
    for (const h of ["نام مشتری", "موبایل", "کد ملی", "وضعیت", "کارشناس فروش", "تاریخ ثبت", "طرح"]) assert.ok(s.rows[0].includes(h), h);
    const cd = String(r.headers["content-disposition"]);
    assert.match(cd, /filename="darkhast-haye-tashilat-1[34]\d\d-\d\d-\d\d\.xlsx"/);
    if (label === "all") { saved.loans = r.body; saved.loansSheet = s; }
    console.log("   rows", s.rows.length - 1, "headers:", s.rows[0].join(" | "), "cd:", cd);
  });
}
await ok("loans export: mobile/national id unmasked and Jalali created date", async () => {
  const s = saved.loansSheet;
  const withMobile = s.rows.slice(1).filter((x) => /^09\d{9}$/.test(x[3]));
  assert.ok(withMobile.length > 0, "mobiles present");
  assert.ok(s.rows.slice(1).every((x) => !x[3].includes("*")));
  assert.ok(s.rows.slice(1).some((x) => /^1[34]\d\d\/\d\d\/\d\d$/.test(x[14])), "jalali date");
});

for (const [label, query] of [["default", {}], ["completed", { status: "completed" }], ["search", { search: "09" }], ["priority-none", { hasPriority: "false" }]]) {
  await ok("customers export (" + label + "): valid RTL xlsx, rows = filtered list total", async () => {
    const r = await call(exp, "/admin-excel-export/customers.xlsx", { uid: ADMIN, query: { ...query, limit: "10", offset: "20" } });
    assert.equal(r.status, 200, JSON.stringify(r.json));
    const s = parseSheet(r.body);
    assert.equal(s.rtl, true);
    const list = await listAll(crm, "/customers", query, ADMIN);
    assert.equal(s.rows.length - 1, list.total);
    assert.deepEqual(s.rows.slice(1).map((x) => x[0]), list.items.map((c) => String(c.id)));
    for (const h of ["نام", "موبایل", "کد ملی", "وضعیت", "کارشناس فروش", "تاریخ ثبت"]) assert.ok(s.rows[0].includes(h), h);
    assert.match(String(r.headers["content-disposition"]), /filename="list-moshtarian-1[34]\d\d-\d\d-\d\d\.xlsx"/);
    if (label === "default") { saved.cust = r.body; saved.custSheet = s; }
    console.log("   rows", s.rows.length - 1, "headers:", s.rows[0].join(" | "));
  });
}
await ok("customers export: unmasked mobiles", async () => {
  const s = saved.custSheet;
  assert.ok(s.rows.slice(1).some((x) => /^09\d{9}$/.test(x[2])));
  assert.ok(s.rows.slice(1).every((x) => !x[2].includes("*")));
});

await ok("last note flag OFF: list items have no lastNote; export has no note column", async () => {
  setFlag(LN, false);
  const r = await call(loans, "/loan-applications", { uid: ADMIN, query: { limit: "20" } });
  assert.ok(r.json.items.every((a) => !("lastNote" in a)));
  assert.equal((await call(exp, "/admin-excel-export/me", { uid: ADMIN })).json.lastNote.enabled, false);
  const x = parseSheet((await call(exp, "/admin-excel-export/loan-applications.xlsx", { uid: ADMIN })).body);
  assert.ok(!x.rows[0].includes("آخرین یادداشت"));
});
await ok("last note flag ON: each list item carries its latest note (matches MAX(id) query)", async () => {
  setFlag(LN, true);
  let withNote = 0, without = 0;
  for (const pg of ["1", "2", "3"]) {
    const r = await call(loans, "/loan-applications", { uid: ADMIN, query: { limit: "100", page: pg } });
    for (const a of r.json.items) {
      assert.ok("lastNote" in a);
      const n = queryRow("SELECT text, author_name FROM loan_application_notes WHERE application_id=? ORDER BY id DESC LIMIT 1", [a.id]);
      if (n) { withNote++; assert.equal(a.lastNote.text, n.text); assert.equal(a.lastNote.author, n.author_name); assert.ok(a.lastNote.createdAtJalali); }
      else { without++; assert.equal(a.lastNote, null); }
    }
  }
  console.log("   with note", withNote, "without", without);
  assert.ok(withNote > 0 && without > 0);
});
await ok("last note flag ON: loans export has «آخرین یادداشت» column with latest note text", async () => {
  const x = parseSheet((await call(exp, "/admin-excel-export/loan-applications.xlsx", { uid: ADMIN })).body);
  const col = x.rows[0].indexOf("آخرین یادداشت");
  assert.ok(col > 0);
  const list = await listAll(loans, "/loan-applications", {}, ADMIN);
  let filled = 0;
  x.rows.slice(1).forEach((row, i) => {
    const n = list.items[i].lastNote;
    if (n && n.text.trim()) { filled++; assert.ok(row[col].startsWith(n.text.trim().replace(/\r\n|\r/g, "\n").slice(0, 20)), JSON.stringify([row[col], n.text, n])); }
    else if (!n) assert.equal(row[col], "");
  });
  assert.ok(filled > 0);
  saved.loansNotes = x;
});
await ok("last note ON does not change which cases the list returns", async () => {
  setFlag(LN, false);
  const a = await listAll(loans, "/loan-applications", {}, ADMIN);
  setFlag(LN, true);
  const b = await listAll(loans, "/loan-applications", {}, ADMIN);
  assert.deepEqual(a.items.map((x) => x.id), b.items.map((x) => x.id));
});

fs.mkdirSync("/workspace/t1238/samples", { recursive: true });
if (saved.loans) fs.writeFileSync("/workspace/t1238/samples/darkhast-haye-tashilat-fixture.xlsx", saved.loans);
if (saved.cust) fs.writeFileSync("/workspace/t1238/samples/list-moshtarian.xlsx", saved.cust);
console.log("# passed", passed);
