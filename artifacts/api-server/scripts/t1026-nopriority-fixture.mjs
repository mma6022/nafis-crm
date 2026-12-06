// t1026: «بدون اولویت» is a first-class priority filter option (NULL or empty).
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = process.env.T1026_API_ROOT || path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
if (!fs.existsSync(path.join(here, "src/routes/crm.ts"))) {
  // bundled fixture runs from a temp dir; pin the repo path.
  // eslint-disable-next-line no-import-assign
}
const apiRoot = fs.existsSync(path.join(here, "src/routes/crm.ts")) ? here : path.resolve("/workspace/t1018/nafis-crm/artifacts/api-server");
const live = "/var/lib/nafisvam/customers.db";
const src = process.env.T1026_FIXTURE_DB || "/workspace/t861/masked.db";
assert.ok(fs.existsSync(src), "masked fixture db");
assert.notEqual(fs.realpathSync(src), live);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t1026-nopriority-"));
const dbPath = path.join(dir, "crm.db");
fs.copyFileSync(src, dbPath);
assert.notEqual(fs.realpathSync(dbPath), live);
process.env.CRM_DATABASE_PATH = dbPath;
process.env.NODE_ENV = "production";
process.env.LOG_LEVEL = "silent";

const { FIELDS, LABELS, matchesCondition, conditionActive, fieldValues } = await import("../src/lib/customer-segments.ts");

const pri = FIELDS.find((f) => f.key === "priority");
assert.ok(pri, "priority field");
assert.ok(pri.options?.some((o) => o.value === "none" && o.label === "بدون اولویت"), "catalog option بدون اولویت");
assert.equal(LABELS.priority.none, "بدون اولویت");

const base = { kind: "customer", customerId: 1, leadKey: "c1", hasDossier: "yes", tags: [], tagLabels: [], documents: [], creditRankAny: [], creditRankAnyFile: [], creditRankAnySite: [], sources: {} };
const noneP = { ...base, customerId: 11, leadKey: "c11", priority: "" };
const noneSentinel = { ...base, customerId: 12, leadKey: "c12", priority: "none" };
const p1 = { ...base, customerId: 13, leadKey: "c13", priority: "1" };
const p2 = { ...base, customerId: 14, leadKey: "c14", priority: "2" };

const noneCond = { field: "priority", op: "in", values: ["none"] };
assert.equal(conditionActive(noneCond), true);
assert.equal(matchesCondition(noneP, noneCond), true);
assert.equal(matchesCondition(noneSentinel, noneCond), true);
assert.equal(matchesCondition(p1, noneCond), false);
assert.equal(matchesCondition(p1, { field: "priority", op: "in", values: ["1"] }), true);
assert.equal(matchesCondition(noneP, { field: "priority", op: "in", values: ["1"] }), false);
assert.equal(matchesCondition(noneP, { field: "priority", op: "in", values: ["1", "none"] }), true);
assert.equal(matchesCondition(noneP, { field: "priority", op: "not_exists" }), true);
assert.equal(matchesCondition(noneP, { field: "priority", op: "exists" }), false);
assert.equal(matchesCondition(p1, { field: "priority", op: "exists" }), true);

const stats = fieldValues([noneP, p1, p2], { source: "both" });
const pr = stats.find((s) => s.field === "priority");
assert.ok(pr, "fieldValues priority");
const noneVal = pr.values.find((v) => v.value === "none");
assert.ok(noneVal, "fieldValues includes none");
assert.equal(noneVal.label, "بدون اولویت");
assert.equal(noneVal.count, pr.empty);
assert.deepEqual(pr.values.map((v) => v.value), ["1", "2", "none"]);

const crm = fs.readFileSync(path.join(apiRoot, "src/routes/crm.ts"), "utf8");
assert.match(crm, /hasPriority === false[\s\S]{0,160}priority IS NULL OR TRIM\(CAST\(c\.priority AS TEXT\)\) = ''/);

const distUi = fs.readFileSync(path.join(apiRoot, "../crm-dashboard/src/features/sales-manager-console/sections/Dist.tsx"), "utf8");
assert.match(distUi, /\['none', 'بدون اولویت'\]/);

const distLib = fs.readFileSync(path.join(apiRoot, "src/lib/sales-manager-console.ts"), "utf8");
assert.ok(distLib.includes('if (c.field === "priority"') && distLib.includes('v = "none"'), "dist condHit none");

const customers = fs.readFileSync(path.join(apiRoot, "../crm-dashboard/src/pages/Customers.tsx"), "utf8");
assert.match(customers, /\['null', 'بدون اولویت'\]/);

fs.rmSync(dir, { recursive: true, force: true });
console.log("ALL OK t1026-nopriority");
