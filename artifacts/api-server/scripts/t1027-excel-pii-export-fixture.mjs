/**
 * t1027: Excel export includes full phone + national ID when includePhones is true,
 * even if those keys are absent from q.columns (the wizard locks them in step 1).
 * Throwaway COPY of a masked DB only; never live. Synthetic PII only is asserted.
 *
 *   T1027_FIXTURE_DB=/path/masked.db node scripts/run-bundled-fixture.mjs scripts/t1027-excel-pii-export-fixture.mjs
 */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const LIVE = "/var/lib/nafisvam/customers.db";
const src = process.env.T1027_FIXTURE_DB || ["/workspace/t861/masked.db", "/workspace/q-480000/mdb/m.db"].find((p) => fs.existsSync(p));
if (!src) { console.log("SKIP (set T1027_FIXTURE_DB to a masked copy)"); process.exit(0); }
if (path.resolve(src) === LIVE || (fs.existsSync(LIVE) && fs.realpathSync(src) === fs.realpathSync(LIVE))) throw new Error("REFUSE_LIVE_DB");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t1027-"));
const dbPath = path.join(dir, "crm.db");
fs.copyFileSync(src, dbPath); fs.chmodSync(dbPath, 0o600);
Object.assign(process.env, { CRM_DATABASE_PATH: dbPath, NODE_ENV: "production", LOG_LEVEL: "warn", SESSION_SECRET: "t1027-fixture-secret-not-real-0123456789" });

const { execute, queryRow } = await import("../src/lib/crm-db.ts");
const { columnsForExport, exportXlsx, DEFAULT_COLUMNS } = await import("../src/lib/customer-segments.ts");

const PHONE = "09120000001";
const NID = "0099009900";
const NAME = "آزمون خروجی اکسل";

let failures = 0;
const ok = (name, fn) => { try { fn(); console.log("  ok ", name); } catch (e) { failures++; console.error("  FAIL", name, e?.message ?? e); } };

const uiColumns = DEFAULT_COLUMNS.filter((k) => k !== "phone" && k !== "nationalCode");
const admin = {
  id: 1, username: "t1027-admin", fullName: "آزمون", mobile: null, telegramId: null,
  priorityColors: {}, role: "admin", roleName: "مدیر", permissions: [], customerScope: "all",
  salespersonId: null, salespersonName: null, active: true, createdAt: new Date().toISOString(),
};

console.log("\n== t1027 excel PII columns (masked copy + synthetic row) ==\n");

ok("columnsForExport: UI columns without PII + includePhones=false omits them", () => {
  const cols = columnsForExport({ source: "both", conditions: [], columns: uiColumns }, false);
  assert.ok(!cols.includes("phone"), "phone must stay out");
  assert.ok(!cols.includes("nationalCode"), "nationalCode must stay out");
  assert.ok(cols.includes("name"));
  assert.ok(cols.includes("customerId"));
});

ok("columnsForExport: same UI columns + includePhones=true inserts phone and nationalCode after customerId", () => {
  const cols = columnsForExport({ source: "both", conditions: [], columns: uiColumns }, true);
  assert.ok(cols.includes("phone"));
  assert.ok(cols.includes("nationalCode"));
  const iId = cols.indexOf("customerId");
  assert.equal(cols[iId + 1], "phone");
  assert.equal(cols[iId + 2], "nationalCode");
  assert.equal(cols.filter((k) => k === "phone" || k === "nationalCode").length, 2);
});

ok("columnsForExport: empty columns + includePhones=false does not fall back to a phone column", () => {
  const cols = columnsForExport({ source: "both", conditions: [], columns: [] }, false);
  assert.ok(!cols.includes("phone"));
  assert.ok(!cols.includes("nationalCode"));
  assert.ok(cols.includes("name"));
});

ok("columnsForExport: empty columns + includePhones=true still adds both PII columns", () => {
  const cols = columnsForExport({ source: "both", conditions: [], columns: [] }, true);
  assert.ok(cols.includes("phone") && cols.includes("nationalCode"));
});

execute(
  `INSERT INTO customers(name, phone, national_code, status, priority, created_at)
   VALUES (?,?,?,?,?,?)`,
  [NAME, PHONE, NID, "in_progress", 1, new Date().toISOString()],
);
const id = Number(queryRow("SELECT id FROM customers WHERE name=? AND phone=?", [NAME, PHONE])?.id);
assert.ok(Number.isFinite(id) && id > 0, "synthetic customer inserted");

const query = {
  source: "both",
  includeUnlinkedLeads: false,
  conditions: [{ field: "customerId", op: "eq", values: [String(id)] }],
  columns: uiColumns,
};

function sheetRows(buf) {
  const xlsxPath = path.join(dir, `out-${Date.now()}-${Math.random().toString(16).slice(2)}.xlsx`);
  fs.writeFileSync(xlsxPath, buf);
  const xml = execFileSync("unzip", ["-p", xlsxPath, "xl/worksheets/sheet1.xml"], { encoding: "utf8" });
  const rows = [];
  for (const m of xml.matchAll(/<row r="(\d+)">([\s\S]*?)<\/row>/g)) {
    const cells = new Map();
    for (const c of m[2].matchAll(/<c r="([A-Z]+)[0-9]+"[^>]*>[\s\S]*?<t(?:[^>]*)>([\s\S]*?)<\/t>/g)) {
      cells.set(c[1], c[2].replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"'));
    }
    const max = [...cells.keys()].reduce((n, k) => Math.max(n, colIndex(k)), -1);
    const arr = Array.from({ length: max + 1 }, (_, i) => cells.get(colName(i)) ?? "");
    rows.push(arr);
  }
  return rows;
}
function colIndex(name) {
  let n = 0;
  for (const ch of name) n = n * 26 + (ch.charCodeAt(0) - 64);
  return n - 1;
}
function colName(i) {
  let n = i, s = "";
  do { s = String.fromCharCode(65 + (n % 26)) + s; n = Math.floor(n / 26) - 1; } while (n >= 0);
  return s;
}

ok("export with includePhones=false has no phone/national columns", () => {
  const { buffer, columns, rowCount } = exportXlsx(query, admin, false);
  assert.ok(!columns.includes("phone") && !columns.includes("nationalCode"));
  assert.equal(rowCount, 1);
  const rows = sheetRows(buffer);
  assert.ok(rows.length >= 2, "header + data");
  const headers = rows[0];
  assert.ok(!headers.includes("شماره تماس"), "no phone header");
  assert.ok(!headers.includes("کد ملی"), "no national header");
  // do not print any cell values
});

ok("export with includePhones=true (UI columns, no PII keys) fills both columns for the synthetic row", () => {
  const { buffer, columns, rowCount } = exportXlsx(query, admin, true);
  assert.ok(columns.includes("phone") && columns.includes("nationalCode"));
  assert.equal(rowCount, 1);
  const rows = sheetRows(buffer);
  const headers = rows[0];
  const phoneCol = headers.indexOf("شماره تماس");
  const nidCol = headers.indexOf("کد ملی");
  const nameCol = headers.indexOf("نام");
  const idCol = headers.indexOf("شناسه مشتری");
  assert.ok(phoneCol >= 0, "phone header present");
  assert.ok(nidCol >= 0, "national header present");
  assert.equal(headers[idCol + 1], "شماره تماس");
  assert.equal(headers[idCol + 2], "کد ملی");
  const data = rows.slice(1).find((r) => r[idCol] === String(id) || r[nameCol] === NAME);
  assert.ok(data, "synthetic row present");
  assert.equal(data[phoneCol], PHONE, "phone cell filled");
  assert.equal(data[nidCol], NID, "national id cell filled");
  const audit = queryRow("SELECT include_phones, columns_json FROM customer_segment_export_log ORDER BY id DESC LIMIT 1");
  assert.equal(Number(audit?.include_phones), 1);
  const logged = JSON.parse(String(audit?.columns_json || "[]"));
  assert.ok(logged.includes("phone") && logged.includes("nationalCode"));
});

if (failures) {
  console.error(`\n${failures} failed`);
  process.exit(1);
}
console.log("\nALL_OK");
