/**
 * t1028: Tehran-inclusive date filters (customers list, segments/Excel date_range, loan files).
 * No live DB. Synthetic timestamps only. Does not import crm-db.
 *
 *   node scripts/run-bundled-fixture.mjs scripts/t1028-date-filter-fixture.mjs
 */
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { callReportDateBounds, inTehranDayRange } from "../src/lib/call-report-filters.ts";

let failures = 0;
const ok = (name, fn) => { try { fn(); console.log("  ok ", name); } catch (e) { failures++; console.error("  FAIL", name, e?.message ?? e); } };

// 2026-12-06 Tehran civil day:
//   00:00 Tehran = 2026-12-05T20:30:00.000Z
//   24:00 Tehran = 2026-12-06T20:30:00.000Z
const DAY = "2026-12-06";
const earlyTehran = "2026-12-05T21:00:00.000Z";      // 00:30 Tehran on DAY
const earlySqlite = "2026-12-05 21:00:00";           // same instant, UTC-naive SQLite form
const morningTehran = "2026-12-06T04:30:00.000Z";    // 08:00 Tehran on DAY (before noon)
const noonish = "2026-12-06T08:30:00.000Z";          // 12:00 Tehran
const lateTehran = "2026-12-06T20:00:00.000Z";       // 23:30 Tehran on DAY
const nextEarly = "2026-12-06T21:00:00.000Z";        // 00:30 Tehran on Dec 7
const prevLate = "2026-12-05T20:00:00.000Z";         // 23:30 Tehran on Dec 5

console.log("\n== t1028 Tehran date filters ==\n");

ok("bounds: start is 00:00 Tehran, endExclusive is next 00:00 Tehran", () => {
  const b = callReportDateBounds({ from: DAY, to: DAY });
  assert.equal(b.start, "2026-12-05T20:30:00.000Z");
  assert.equal(b.endExclusive, "2026-12-06T20:30:00.000Z");
});

ok("in range: 00:30 Tehran of the start day is included", () => {
  assert.equal(inTehranDayRange(earlyTehran, DAY, DAY), true);
  assert.equal(inTehranDayRange(earlySqlite, DAY, DAY), true);
});

ok("in range: 08:00 Tehran (before noon) of the start day is included", () => {
  assert.equal(inTehranDayRange(morningTehran, DAY, DAY), true);
});

ok("in range: 23:30 Tehran of the end day is included", () => {
  assert.equal(inTehranDayRange(lateTehran, DAY, DAY), true);
});

ok("out of range: 23:30 Tehran of the previous day is excluded", () => {
  assert.equal(inTehranDayRange(prevLate, DAY, DAY), false);
});

ok("out of range: 00:30 Tehran of the next day is excluded", () => {
  assert.equal(inTehranDayRange(nextEarly, DAY, DAY), false);
});

ok("from-only and to-only bounds", () => {
  assert.equal(inTehranDayRange(earlyTehran, DAY, null), true);
  assert.equal(inTehranDayRange(prevLate, DAY, null), false);
  assert.equal(inTehranDayRange(lateTehran, null, DAY), true);
  assert.equal(inTehranDayRange(nextEarly, null, DAY), false);
});

ok("from > to matches nothing", () => {
  assert.equal(inTehranDayRange(noonish, "2026-12-07", DAY), false);
});

ok("old noon-based segments comparison (the bug we fixed)", () => {
  const noon = Date.parse(`${DAY}T12:00:00+03:30`);
  const morning = Date.parse(morningTehran);
  const nextMorning = Date.parse(nextEarly);
  // Previous logic: t < noon rejected 08:00 Tehran; t > noon+24h-1 included next day's 00:30.
  assert.ok(morning < noon, "08:00 Tehran is before noon");
  assert.ok(nextMorning <= noon + 86_400_000 - 1, "next 00:30 was incorrectly included");
});

ok("sqlite: new julianday bounds vs old UTC date() on mixed timestamp forms", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE c(id INTEGER, created_at TEXT)");
  const rows = [
    [1, earlyTehran],
    [2, earlySqlite],
    [3, morningTehran],
    [4, lateTehran],
    [5, nextEarly],
    [6, prevLate],
    [7, "2026-12-06T12:00:00.000Z"],
  ];
  const ins = db.prepare("INSERT INTO c(id, created_at) VALUES(?,?)");
  for (const r of rows) ins.run(r[0], r[1]);

  const oldIds = db.prepare("SELECT id FROM c WHERE date(created_at) >= date(?) AND date(created_at) <= date(?) ORDER BY id")
    .all(DAY, DAY).map((r) => r.id);
  const b = callReportDateBounds({ from: DAY, to: DAY });
  const newIds = db.prepare("SELECT id FROM c WHERE julianday(created_at) >= julianday(?) AND julianday(created_at) < julianday(?) ORDER BY id")
    .all(b.start, b.endExclusive).map((r) => r.id);

  // Old UTC date() drops early-Tehran ISO/SQLite rows (1,2) and wrongly keeps next-day 00:30 (5).
  assert.deepEqual(oldIds, [3, 4, 5, 7], "document UTC date() miss (1,2) and leak (5)");
  assert.deepEqual(newIds, [1, 2, 3, 4, 7]);
});

ok("sqlite: date-only string comparison drops the whole end day of ISO timestamps", () => {
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE a(id INTEGER, created_at TEXT)");
  db.prepare("INSERT INTO a VALUES(1,?), (2,?)").run(morningTehran, lateTehran);
  const leaked = db.prepare("SELECT id FROM a WHERE created_at<=?").all(DAY).map((r) => r.id);
  assert.deepEqual(leaked, [], "created_at <= 'YYYY-MM-DD' excludes every ISO timestamp on that day");
  const b = callReportDateBounds({ from: DAY, to: DAY });
  const kept = db.prepare("SELECT id FROM a WHERE julianday(created_at)>=julianday(?) AND julianday(created_at)<julianday(?)")
    .all(b.start, b.endExclusive).map((r) => r.id);
  assert.deepEqual(kept, [1, 2]);
});

ok("Jalali dateFrom strings match no ISO loan rows (the UI used to send them unconverted)", () => {
  const jalali = "1405/09/15";
  assert.equal(/^\d{4}-\d{2}-\d{2}$/.test(jalali), false);
  const db = new DatabaseSync(":memory:");
  db.exec("CREATE TABLE a(created_at TEXT)");
  db.prepare("INSERT INTO a VALUES(?)").run(morningTehran);
  const n = db.prepare("SELECT COUNT(*) n FROM a WHERE created_at>=? AND created_at<=?").get(jalali, jalali).n;
  assert.equal(n, 0);
});

if (failures) {
  console.error(`\n${failures} failed`);
  process.exit(1);
}
console.log("\nALL_OK");
