// t1068 (Mohammad): case cards on «کارهای امروز من» (daily-customer-inline) must open THAT facility case (/loan-applications/:id),
// including draft-stage cases (they used to link to /loan-applications?new=1&… = the «پرونده‌های من» kanban for sales experts).
// «درخواست تسهیلات جدید» (newCaseHref) still opens the wizard. Temp COPY of a masked DB only; no network.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const src = process.env.DCI_FIXTURE_DB || "/workspace/t861/masked.db";
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t1068-fx-"));
const dbPath = path.join(dir, "crm.db");
for (const suf of ["", "-wal", "-shm"]) if (fs.existsSync(src + suf)) fs.copyFileSync(src + suf, dbPath + suf);
Object.assign(process.env, {
  CRM_DATABASE_PATH: dbPath, NODE_ENV: "production", LOG_LEVEL: "warn",
  SESSION_SECRET: `fixture-only-${Math.random().toString(36).slice(2)}-not-a-real-secret-0123456789`,
});
globalThis.fetch = async () => { throw new Error("unexpected network call in t1068 fixture"); };
const { dciCases } = await import("../src/lib/daily-customer-inline.ts");
const { DatabaseSync } = await import("node:sqlite");
const db = new DatabaseSync(dbPath, { readOnly: true });
let passed = 0;
const ok = (name, fn) => { fn(); passed++; console.log("ok -", name); };

const drafts = db.prepare("SELECT id, customer_id FROM loan_applications WHERE deleted_at IS NULL AND stage='draft'").all();
const others = db.prepare("SELECT id, customer_id FROM loan_applications WHERE deleted_at IS NULL AND (stage IS NULL OR stage<>'draft')").all();
ok("fixture has draft and non-draft cases", () => { assert.ok(drafts.length > 0); assert.ok(others.length > 0); });
ok("draft-stage case card → /loan-applications/:id (direct facility case)", () => {
  for (const r of drafts) {
    const row = dciCases(Number(r.customer_id), { includeCancelled: true }).find((c) => c.id === Number(r.id));
    if (!row) continue;
    assert.equal(row.href, `/loan-applications/${r.id}`);
  }
});
ok("non-draft case card → /loan-applications/:id (unchanged)", () => {
  for (const r of others.slice(0, 50)) {
    const row = dciCases(Number(r.customer_id), { includeCancelled: true }).find((c) => c.id === Number(r.id));
    if (!row) continue;
    assert.equal(row.href, `/loan-applications/${r.id}`);
  }
});
ok("no case card links to the «پرونده‌های من» list", () => {
  const custs = [...new Set([...drafts, ...others].map((r) => Number(r.customer_id)))];
  for (const cid of custs) for (const c of dciCases(cid, { includeCancelled: true })) assert.match(c.href, /^\/loan-applications\/\d+$/);
});
const UI_ROOT = process.env.T1068_UI_SRC || path.resolve(process.cwd(), "../crm-dashboard/src");
const ui = fs.readFileSync(path.join(UI_ROOT, "components/loan-applications/CreateWizard.tsx"), "utf8");
ok("loan wizard: after «ثبت پرونده» → success screen with both navigation buttons, no auto-jump", () => {
  assert.match(ui, /data-testid="wizard-created-customer"[\s\S]{0,200}رفتن به پرونده مشتری/);
  assert.match(ui, /data-testid="wizard-created-loan"[\s\S]{0,200}رفتن به پرونده تسهیلات/);
  assert.match(ui, /setCreatedCase\(\{ id: application\.id/);
  assert.doesNotMatch(ui, /onClose\(\);\s*setLocation\(`\/loan-applications\/\$\{application\.id\}`\)/);
});
const cf = fs.readFileSync(path.join(UI_ROOT, "components/CustomerForm.tsx"), "utf8");
ok("new-customer form: after «ثبت مشتری» → «رفتن به پرونده مشتری»", () => {
  assert.match(cf, /href=\{`\/customers\/\$\{done\.id\}`\}[^>]*data-testid="li-summary-go-customer">رفتن به پرونده مشتری/);
});

// t1068 Armita review: no floating toast on «پرونده ثبت شد»; phone toasts below the header; customer summary without old footer; grey id badge.
ok("loan wizard: no «درخواست ثبت شد» toast on the success path", () => {
  assert.doesNotMatch(ui, /toast\(\{ title: 'درخواست ثبت شد'/);
});
const toastUi = fs.readFileSync(path.join(UI_ROOT, "components/ui/toast.tsx"), "utf8");
const indexCss = fs.readFileSync(path.join(UI_ROOT, "index.css"), "utf8");
ok("global toast viewport: phones (<640px) sit below the header", () => {
  assert.match(toastUi, /crm-toast-viewport/);
  assert.match(indexCss, /@media \(max-width: 639\.98px\) \{\s*\.crm-toast-viewport \{ top: calc\(env\(safe-area-inset-top, 0px\) \+ 76px\) !important; \}/);
});
ok("new-customer summary: old footer («ثبت مشتری» / «بستن») removed, grey id badge next to the name", () => {
  assert.match(cf, /footer=\{done \? undefined : <>/);
  assert.doesNotMatch(cf, /\{done \? 'بستن' : 'انصراف'\}/);
  assert.match(cf, /مشتری «\{done\.name\}» <CustomerIdBadge id=\{done\.id\}[^>]*\/> ثبت شد\./);
});
const dci = fs.readFileSync(path.join(UI_ROOT, "features/daily-customer-inline/DailyCustomerInline.tsx"), "utf8");
ok("facility-card amount thousands separator is U+066C", () => {
  const m = dci.match(/const fa = \(n: string \| number\) => String\(n\)\.replace\(\/\\B\(\?=\(\\d\{3\}\)\+\(\?!\\d\)\)\/g, "(.)"\)/);
  assert.ok(m, "fa() amount formatter found");
  assert.equal(m[1].codePointAt(0), 0x066c);
});
console.log(`t1068 fixture: ${passed} passed`);
