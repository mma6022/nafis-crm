/* t998 FSD-37 — source guards for manager actions on «گزارش مشتریان» step 3.
   node --experimental-strip-types scripts/t998-customer-report-actions-ui-fixture.mjs */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', 'src', 'features', 'customer-segments');
const src = (p) => readFileSync(join(root, p), 'utf8');
let n = 0;
const ok = (name, fn) => { fn(); n++; console.log('  ok ', name); };

const page = src('CustomerSegmentsPage.tsx');
const actions = src('Actions.tsx');
const api = src('api.ts');
const css = src('customer-segments.css');

ok('manager gate is user.role === admin (covers sales_manager effective role)', () => {
  assert.match(actions, /session\.data\?\.user\.role === 'admin'/);
  assert.match(page, /isManager/);
});
ok('actions and checkboxes only for kind === customer with customerId', () => {
  assert.match(actions, /r\.kind === 'customer' && r\.customerId != null/);
  assert.match(page, /row\.kind === 'customer' && row\.customerId != null/);
  assert.match(page, /canAct = Boolean\(manager && row\.kind === 'customer' && row\.customerId != null\)/);
});
ok('single-row and bulk share the four operations', () => {
  assert.match(actions, /'priority' \| 'status' \| 'transfer' \| 'today'/);
  for (const word of ['priority', 'status', 'transfer', 'today']) {
    assert.match(actions, new RegExp(`onAction\\('` + word + `'\\)|onAction\\("` + word + `"\\)|'${word}'`));
  }
  assert.match(page, /type ActionKind/);
  assert.match(page, /onAction=\{\(kind\)/);
  assert.match(actions, /تغییر اولویت/);
  assert.match(actions, /تغییر وضعیت/);
  assert.match(actions, /انتقال به کارشناس/);
  assert.match(actions, /گذاشتن در کارهای امروز/);
  assert.match(actions, /function RowMenu/);
  assert.match(actions, /function BulkBar/);
});
ok('select-all is limited to eligible ids on the current page', () => {
  assert.match(page, /selectableIds\(preview\.rows\)/);
  assert.match(page, /cses-select-all-table/);
  assert.match(actions, /pageIds\.every\(\(id\) => selected\.includes\(id\)\)/);
});
ok('sticky bulk bar + action modal + card and table wiring', () => {
  assert.match(css, /\.cses-bulk\s*\{[^}]*position:\s*sticky/);
  assert.match(page, /<BulkBar/);
  assert.match(page, /<ActionModal/);
  assert.match(page, /<RowMenu/);
  assert.match(page, /cses-card-check/);
});
ok('status reactivation collects a reason and calls POST /api/customers/:id/reactivate', () => {
  assert.match(actions, /needsReason/);
  assert.match(actions, /reactivateCustomer/);
  assert.match(api, /\/api\/customers\/\$\{id\}\/reactivate/);
  assert.match(api, /source: 'admin_page'/);
  assert.match(actions, /cses-act-reactivate-reason/);
});
ok('priority modal warns about nonP1 auto-transfer to the first-call expert', () => {
  assert.match(actions, /اولویت غیر ۱ به کارشناس تماس اول/);
});
ok('transfer can also put the customer on the new owner\'s Today via staff-boost', () => {
  assert.match(actions, /transferToSalespersonId/);
  assert.match(actions, /cses-act-also-today/);
  assert.match(actions, /به کارهای فردای او اضافه می‌شود/);
});
ok('staff-boost client posts to POST /api/daily-plans/staff-boost', () => {
  assert.match(api, /\/api\/daily-plans\/staff-boost/);
  assert.match(api, /export async function staffBoost/);
  assert.match(api, /فقط مدیر یا مدیر فروش می‌تواند این کار را انجام دهد/);
});
ok('patchCustomer reuses PATCH /api/customers/:id and surfaces the transfer header', () => {
  assert.match(api, /method: 'PATCH'/);
  assert.match(api, /x-nafis-customer-transferred/);
  assert.match(api, /reactivation_required/);
});

ok('batch flash lists the first per-customer failure reasons', () => {
  assert.match(actions, /export function withFailures/);
  assert.match(actions, /withFailures\(r\.message, r\.results\)/);
  assert.match(actions, /bad\.slice\(0, 3\)/);
});
console.log(`t998-customer-report-actions-ui: ${n} ok`);
