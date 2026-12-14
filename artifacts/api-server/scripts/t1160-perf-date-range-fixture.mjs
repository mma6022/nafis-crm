/**
 * t1160 — «گزارش عملکرد فروش»: «بازهٔ دلخواه» custom date range. Synthetic in-memory DB only
 * (no live DB, no network, no staff login).
 *  - custom range without from/to is rejected (400) — the page must not request it before dates are applied
 *  - a custom range counts only activity inside it; the end day is inclusive through 23:59:59 Tehran
 *  - two different custom ranges give different numbers
 *  - Jalali picker values convert to the same Gregorian Tehran days
 *  - UI wiring: the page subscribes to query-string changes (useSearch) and waits for both dates
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
globalThis.__DatabaseSync = DatabaseSync;

const here = path.resolve(process.cwd(), "scripts"); // bundled fixture runs from a temp dir
const sp = await import("../src/lib/sales-performance.ts");
const dates = await import("../../crm-dashboard/src/features/sales-performance/sales-performance-dates.ts");

let passed = 0;
const ok = (name, fn) => { fn(); passed++; console.log("ok", passed, "-", name); };
const NOW = new Date("2026-11-20T08:30:00.000Z");
const admin = { id: 1, role: "admin", baseRole: "admin", username: "admin", fullName: "مدیر سامانه", permissions: [], customerScope: "all" };

function synthDb() {
  const d = new DatabaseSync(":memory:");
  d.exec(`
    CREATE TABLE call_queue_settings(key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT);
    CREATE TABLE salespersons(id INTEGER PRIMARY KEY, name TEXT);
    CREATE TABLE users(id INTEGER PRIMARY KEY, username TEXT, full_name TEXT, role TEXT, salesperson_id INTEGER, active INTEGER DEFAULT 1);
    CREATE TABLE sales_teams(id INTEGER PRIMARY KEY, name TEXT NOT NULL, enabled INTEGER NOT NULL DEFAULT 1, created_at TEXT, updated_at TEXT);
    CREATE TABLE sales_team_members(team_id INTEGER NOT NULL, salesperson_id INTEGER NOT NULL, is_lead INTEGER DEFAULT 0, owns_none INTEGER DEFAULT 0, owns_p1 INTEGER DEFAULT 0, owns_p2 INTEGER DEFAULT 0, owns_p3 INTEGER DEFAULT 0, sort_order INTEGER DEFAULT 0, PRIMARY KEY(team_id, salesperson_id));
    CREATE TABLE customers(id INTEGER PRIMARY KEY, name TEXT, phone TEXT, salesperson_id INTEGER, created_at TEXT, merged_into_customer_id INTEGER, status TEXT, priority INTEGER, first_name TEXT, last_name TEXT, description TEXT);
    CREATE TABLE call_logs(id INTEGER PRIMARY KEY, customer_id INTEGER, salesperson_id INTEGER, salesperson_name_snapshot TEXT, subject TEXT, created_at TEXT, call_result TEXT);
    CREATE TABLE voip_after_call_events(id INTEGER PRIMARY KEY, call_log_id INTEGER, customer_id INTEGER, salesperson_id INTEGER, expert_user_id INTEGER, expert_name TEXT, extension TEXT, phone TEXT, started_at TEXT, ended_at TEXT, status TEXT, direction TEXT, is_live INTEGER DEFAULT 0, mobile_answered_at TEXT, duration_seconds INTEGER);
    CREATE TABLE loan_applications(id INTEGER PRIMARY KEY, customer_id INTEGER, created_at TEXT, deleted_at TEXT, is_pre_registration INTEGER DEFAULT 0, salesperson_id_snapshot INTEGER, status TEXT, stage TEXT);
    CREATE TABLE loan_application_stage_history(id INTEGER PRIMARY KEY, application_id INTEGER, from_stage TEXT, to_stage TEXT, action TEXT, created_at TEXT);
    CREATE TABLE wallet_accounts_v2(id INTEGER PRIMARY KEY, customer_id INTEGER, wallet_type TEXT, balance TEXT DEFAULT '0');
    CREATE TABLE wallet_ledger_v2(id INTEGER PRIMARY KEY, wallet_id INTEGER, amount TEXT, kind TEXT, idempotency_key TEXT, created_at TEXT);
    CREATE TABLE assistant_settings(key TEXT PRIMARY KEY, value TEXT);
    INSERT INTO assistant_settings(key,value) VALUES('exclude_test_customers','0');
    INSERT INTO call_queue_settings(key,value,updated_at) VALUES('flag.multi_team_v1','1','2026-11-10T00:00:00Z');
    INSERT INTO call_queue_settings(key,value,updated_at) VALUES('flag.sales_performance_v1','1','2026-11-10T00:00:00Z');
  `);
  const created = "2026-10-01T00:00:00.000Z";
  const people = [
    [6, "آقای کاظمی", 8], [3, "خانم حسنی", 2], [4, "خانم قاسمی", 3],
    [20, "حسین خردکار", 7], [5, "آرش اصلانیان", 6], [19, "خانم یونسی", 27], [22, "کارشناس ۲۲", 31],
  ];
  for (const [spid, name, uid] of people) {
    d.prepare("INSERT INTO salespersons(id,name) VALUES(?,?)").run(spid, name);
    d.prepare("INSERT INTO users(id,username,full_name,role,salesperson_id,active) VALUES(?,?,?,?,?,1)").run(uid, "u"+uid, name, "salesperson", spid);
  }
  d.prepare("INSERT INTO users(id,username,full_name,role,salesperson_id,active) VALUES(1,'admin','مدیر سامانه','admin',NULL,1)").run();
  d.prepare("INSERT INTO users(id,username,full_name,role,salesperson_id,active) VALUES(5,'mhmab','محمدحسین مهرپور','sales_manager',NULL,1)").run();
  const at = "2026-11-10T00:00:00.000Z";
  d.prepare("INSERT INTO sales_teams(id,name,enabled,created_at,updated_at) VALUES(1,'تیم فروش ۱',1,?,?)").run(at, at);
  d.prepare("INSERT INTO sales_teams(id,name,enabled,created_at,updated_at) VALUES(2,'تیم فروش ۲',1,?,?)").run(at, at);
  const mem = (team, spid, lead, none, p1, p2, p3, sort) =>
    d.prepare("INSERT INTO sales_team_members(team_id,salesperson_id,is_lead,owns_none,owns_p1,owns_p2,owns_p3,sort_order) VALUES(?,?,?,?,?,?,?,?)")
      .run(team, spid, lead, none, p1, p2, p3, sort);
  mem(1, 6, 1, 1, 0, 1, 1, 0);
  mem(1, 3, 0, 0, 1, 0, 0, 1);
  mem(1, 4, 0, 0, 1, 0, 0, 2);
  mem(2, 20, 1, 1, 0, 1, 1, 0);
  mem(2, 5, 0, 0, 1, 0, 0, 1);

  const addCust = (id, name, phone, spid) =>
    d.prepare("INSERT INTO customers(id,name,phone,salesperson_id,created_at) VALUES(?,?,?,?,?)").run(id, name, phone, spid, created);
  const addCall = (id, cust, spid, atIso, result, extra = {}) => {
    d.prepare("INSERT INTO call_logs(id,customer_id,salesperson_id,subject,created_at,call_result) VALUES(?,?,?,'تماس',?,?)")
      .run(id, cust, spid, atIso, result);
    if (extra.voip) {
      d.prepare(`INSERT INTO voip_after_call_events(id,call_log_id,customer_id,salesperson_id,phone,started_at,ended_at,status,direction,is_live,duration_seconds)
        VALUES(?,?,?,?,?,?,?,?,?,0,?)`).run(id, id, cust, spid, extra.phone || "0", atIso, extra.ended || atIso, extra.status || (result === "answered" ? "ANSWERED" : "NO ANSWER"), extra.dir || "outgoing", extra.dur ?? extra.billsec ?? null);
    }
  };
  addCust(1, "A", "09000000001", 6);
  for (let i = 0; i < 20; i++) {
    if (i > 0) addCust(10 + i, "K"+i, "090000010"+String(i).padStart(2, "0"), 6);
    addCall(100 + i, i === 0 ? 1 : 10 + i, 6, "2026-11-10T06:00:00.000Z", i < 16 ? "answered" : "no_answer", {
      voip: true, dir: i < 8 ? "incoming" : "outgoing", billsec: 720, ended: "2026-11-10T06:12:00.000Z",
      status: i < 16 ? "ANSWERED" : "NO ANSWER",
    });
  }
  for (let i = 0; i < 10; i++) {
    addCust(40 + i, "H"+i, "090000020"+String(i).padStart(2, "0"), 20);
    addCall(200 + i, 40 + i, 20, "2026-11-10T07:00:00.000Z", i < 8 ? "answered" : "no_answer", {
      voip: true, dir: i < 4 ? "incoming" : "outgoing", billsec: 720, ended: "2026-11-10T07:12:00.000Z",
      status: i < 8 ? "ANSWERED" : "NO ANSWER",
    });
  }
  for (let i = 0; i < 22; i++) {
    addCust(80 + i, "P"+i, "090000030"+String(i).padStart(2, "0"), 3);
    addCall(300 + i, 80 + i, 3, "2026-11-10T08:00:00.000Z", i < 18 ? "answered" : "no_answer", {
      voip: true, dir: "outgoing", billsec: 900, ended: "2026-11-10T08:15:00.000Z",
      status: i < 18 ? "ANSWERED" : "NO ANSWER",
    });
  }
  for (let i = 0; i < 5; i++) {
    d.prepare("INSERT INTO loan_applications(id,customer_id,created_at,salesperson_id_snapshot,is_pre_registration) VALUES(?,?,?,?,0)")
      .run(1 + i, 80 + i, "2026-11-10T07:20:00.000Z", 3);
  }
  for (const id of [10, 11, 12]) {
    d.prepare("INSERT INTO loan_applications(id,customer_id,created_at,salesperson_id_snapshot,is_pre_registration) VALUES(?,?,?,?,0)")
      .run(id, 1, "2026-11-10T07:20:00.000Z", 6);
    d.prepare("INSERT INTO loan_application_stage_history(application_id,from_stage,to_stage,action,created_at) VALUES(?,'draft','customer_documents_upload','advance','2026-11-10T07:30:00.000Z')").run(id);
  }
  for (const id of [1, 2, 3, 4]) {
    d.prepare("INSERT INTO loan_application_stage_history(application_id,from_stage,to_stage,action,created_at) VALUES(?,'draft','customer_documents_upload','advance','2026-11-10T07:30:00.000Z')").run(id);
  }
  for (const id of [1, 2, 3]) {
    d.prepare("INSERT INTO loan_application_stage_history(application_id,from_stage,to_stage,action,created_at) VALUES(?,'final_invoice_pending_signature','completed','complete','2026-11-10T07:40:00.000Z')").run(id);
  }
  d.prepare("INSERT INTO loan_application_stage_history(application_id,from_stage,to_stage,action,created_at) VALUES(10,'customer_documents_upload','customer_documents_upload','case-note-added','2026-11-10T07:35:00.000Z')").run();
  d.prepare("INSERT INTO wallet_accounts_v2(id,customer_id,wallet_type,balance) VALUES(1,80,'cash','0')").run();
  for (let i = 0; i < 4; i++) {
    d.prepare("INSERT INTO wallet_ledger_v2(id,wallet_id,amount,kind,idempotency_key,created_at) VALUES(?,?,?,'cash_payment',?,?)")
      .run(1 + i, 1, "1000000", "fx-"+i, "2026-11-10T07:50:00.000Z");
  }
  for (let i = 0; i < 16; i++) addCall(500 + i, 1, 6, "2026-11-09T06:00:00.000Z", "answered");
  addCall(900, 1, 6, "2026-11-09T20:29:59.000Z", "answered");
  addCall(901, 1, 6, "2026-11-09T20:30:00.000Z", "answered");
  addCall(800, 1, 6, "2026-11-02T08:00:00.000Z", "answered", { voip: true, dir: "incoming", billsec: 60, ended: "2026-11-02T08:01:00.000Z" });
  for (let i = 0; i < 6; i++) {
    addCust(200 + i, "Y"+i, "090000040"+String(i).padStart(2, "0"), 19);
    addCall(600 + i, 200 + i, 19, "2026-11-10T06:30:00.000Z", "answered");
  }
  return d;
}

const syn = synthDb();
sp.ensureSalesPerformanceSchema(syn);
const ex = (r, id) => r.experts.find((e) => e.salespersonId === id);
const calls = (r, id) => ex(r, id)?.metrics.calls.value ?? 0;

ok("custom range without from/to is rejected by the API", () => {
  assert.throws(() => sp.salesPerformanceReport(syn, admin, { period: "custom" }, NOW), /شروع و پایان بازه/);
  assert.throws(() => sp.salesPerformanceReport(syn, admin, { period: "custom", from: "2026-11-09" }, NOW), /شروع و پایان بازه/);
});

// salesperson 6 (کاظمی): 16 calls at 2026-11-09T06:00Z (۹ آبان, inside), 1 at 2026-11-09T20:29:59Z (still ۹ آبان Tehran),
// 1 at 2026-11-09T20:30:00Z (= ۰۰:۰۰ on ۱۰ آبان Tehran) and 20 calls on 2026-11-10.
const r9 = sp.salesPerformanceReport(syn, admin, { period: "custom", from: "2026-11-09", to: "2026-11-09" }, NOW);
const r10 = sp.salesPerformanceReport(syn, admin, { period: "custom", from: "2026-11-10", to: "2026-11-10" }, NOW);
const rBoth = sp.salesPerformanceReport(syn, admin, { period: "custom", from: "2026-11-09", to: "2026-11-10" }, NOW);
const rOut = sp.salesPerformanceReport(syn, admin, { period: "custom", from: "2026-11-15", to: "2026-11-16" }, NOW);

ok("custom range counts only calls inside it (data outside the range is excluded)", () => {
  assert.equal(r9.period, "custom");
  assert.equal(r9.range.from, "2026-11-09"); assert.equal(r9.range.to, "2026-11-09");
  assert.equal(calls(r9, 6), 17, "۹ آبان: 16 + the 23:59:59 Tehran call");
  assert.equal(calls(r10, 6), 21, "۱۰ آبان: 20 + the 00:00 Tehran call");
  assert.equal(calls(rBoth, 6), 38);
  assert.equal(calls(rOut, 6), 0, "range with no data");
});

ok("two different custom ranges give different results", () => {
  assert.notEqual(calls(r9, 6), calls(r10, 6));
  assert.notEqual(r9.range.label, r10.range.label);
});

ok("custom range bounds are Tehran days and the end day is inclusive", () => {
  assert.equal(r9.range.fromIso, "2026-11-08T20:30:00.000Z");
  assert.equal(r9.range.toIso, "2026-11-09T20:30:00.000Z");
  assert.equal(rBoth.range.toIso, "2026-11-10T20:30:00.000Z");
});

ok("Jalali picker values (Persian or Latin digits) map to the same Gregorian range", () => {
  const from = dates.toApiDay("۱۴۰۵/۰۸/۱۸"); const to = dates.toApiDay("1405/08/18");
  assert.equal(from, "2026-11-09"); assert.equal(to, "2026-11-09");
  const r = sp.salesPerformanceReport(syn, admin, { period: "custom", from, to }, NOW);
  assert.equal(calls(r, 6), calls(r9, 6));
  assert.equal(dates.toApiDay("۱۴۰۵/۰۸/۱۹"), "2026-11-10");
  // reversed range is rejected
  assert.throws(() => sp.salesPerformanceReport(syn, admin, { period: "custom", from: "2026-11-10", to: "2026-11-09" }, NOW), /تاریخ پایان باید بعد از تاریخ شروع باشد/);
});

ok("UI wiring: page re-reads the query string on «اعمال بازه» and does not request a custom range without dates", () => {
  const page = fs.readFileSync(path.join(here, "../../crm-dashboard/src/features/sales-performance/SalesPerformancePage.tsx"), "utf8");
  const ui = fs.readFileSync(path.join(here, "../../crm-dashboard/src/features/sales-performance/sales-performance-ui.ts"), "utf8");
  assert.match(page, /useSearch\b/);
  assert.match(page, /const search = useSearch\(\)/);
  assert.doesNotMatch(page, /window\.location\.search/);
  assert.match(page, /useSalesPerformanceReport\(ready && !awaitingCustom/);
  assert.match(page, /toApiDay\(parsed\.from\)/);
  assert.match(ui, /awaitingCustom/);
  assert.match(ui, /data-sp-awaiting-custom/);
});


ok("t1160 r2: reversed custom range gives the clear server message; >366 days keeps the old message", () => {
  assert.throws(() => sp.performanceWindow({ period: "custom", from: "2026-11-11", to: "2026-10-27" }, NOW), (e) => e.message === "تاریخ پایان باید بعد از تاریخ شروع باشد.");
  assert.throws(() => sp.performanceWindow({ period: "custom", from: "2024-01-01", to: "2026-01-01" }, NOW), /۳۶۶/);
  const w = sp.performanceWindow({ period: "custom", from: "2026-11-09", to: "2026-11-09" }, NOW);
  assert.equal(w.current.startDay, w.current.endDay);
});

ok("t1160 r2 (Armita): inline error under «تا», apply disabled until valid, duplicated in-page title removed, 390 title fits", () => {
  const uiDir = path.join(here, "../../crm-dashboard/src/features/sales-performance");
  const ui = fs.readFileSync(path.join(uiDir, "sales-performance-ui.ts"), "utf8");
  const page = fs.readFileSync(path.join(uiDir, "SalesPerformancePage.tsx"), "utf8");
  const css = fs.readFileSync(path.join(uiDir, "sales-performance.css"), "utf8");
  assert.match(ui, /DATE_ORDER_MSG = 'تاریخ پایان باید بعد از تاریخ شروع باشد'/);
  assert.match(ui, /data-sp-range-error role="alert"/);
  assert.match(ui, /data-sp-apply disabled/);
  assert.match(ui, /apply\.disabled = !\(fr && to\) \|\| reversed/);
  assert.match(ui, /if \(!fr \|\| !to \|\| to < fr\)/);
  assert.match(ui, /if \(title === 'گزارش عملکرد فروش'\) return '';/);
  assert.match(page, /!awaitingCustom && !invalidCustom/);
  assert.match(css, /body:has\(\.sp-page\) \.topbar h1/);
  assert.doesNotMatch(css, /امروز، تمرکز/);
});

console.log(`t1160 perf date range fixture: ${passed} ok`);
