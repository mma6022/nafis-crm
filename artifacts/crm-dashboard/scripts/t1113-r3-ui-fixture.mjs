// t1113 r3: static checks on the sources — Persian digits helper, expert read-only docs, blocked-state buttons, wizard shell CSS, popup focus ring/fade.
import assert from 'node:assert/strict';
import fs from 'node:fs';
const r = (p) => fs.readFileSync(new URL(p, import.meta.url), 'utf8');

// 2. Persian digits everywhere on display
const { faText } = await import('../src/lib/fa-amount.ts');
const { docDisplayName } = await import('../src/lib/doc-display-name.ts');
assert.equal(faText('گردش حساب 3 ماهه'), 'گردش حساب ۳ ماهه');
assert.equal(faText('گردش حساب 6 ماهه'), 'گردش حساب ۶ ماهه');
assert.equal(faText(null), '');
assert.equal(docDisplayName('گردش حساب 3 ماهه'), 'گردش حساب ۳ ماهه');
assert.equal(docDisplayName('شناسنامه - صفحه اول'), 'شناسنامه، صفحه‌ی اول');
const plans = r('../src/pages/LoanPlans.tsx');
assert.ok(plans.includes('faText(labels.get(value) ?? value)'), 'legacy label list is converted');
assert.ok(plans.includes('label: faText(option.labelFa)'), 'dictionary chips are converted');
const step = r('../src/features/document-catalog/PlanDocsStep.tsx');
assert.ok(step.includes('{faText(legacyLabel(k))}'), 'legacy chips are converted');

// 3. expert read-only view
const ro = step.slice(step.indexOf('export function PlanDocsReadOnly'));
assert.ok(ro.includes("'الزامی'") && ro.includes("'اختیاری'"), 'required / optional labels');
assert.ok(!/<button|onClick|aria-pressed|role="radio"/.test(ro), 'no toggles in the read-only view');
assert.ok(plans.includes('<PlanDocsReadOnly items={roDocs.items}'), 'wizard uses it');
assert.ok(/const roDocs = dcMe\.data\?\.enabled && !catalogOn && Boolean\(plan\?\.id\) && \(dcPlanQ\.data\?\.items\.length \?\? 0\) > 0/.test(plans), 'only for non-admins on a plan WITH a catalog selection');
assert.ok(plans.includes(': catalogOn ? (docsReady') && plans.includes('<DictionaryChips selected={documents}'), 'plans without a selection keep the legacy list');
assert.ok(/enabled: dcReadOn/.test(plans) && plans.includes("dcReadOn = Boolean(dcMe.data?.enabled && plan?.id)"), 'read query does not need admin');

// 4. blocked-state buttons
const chk = r('../src/features/document-catalog/Checklist.tsx');
const gate = chk.slice(chk.indexOf('export function CatalogAdvanceGate'), chk.indexOf('export function useCatalogAdvanceBlocked'));
assert.ok(gate.includes('>رفتن به مدارک پرونده</button>') && !gate.includes('رفتن به فهرست مدارک طرح'), 'primary label renamed');
assert.ok(gate.includes('onOpenDocs'), 'opens this file\'s tab via callback');
assert.ok(/user\?\.role === 'admin' \? <a className="dc-gate-edit"[^>]*>ویرایش مدارک طرح<\/a>/.test(gate), 'admin-only secondary link');
assert.ok(gate.includes('/loan-plans?bws-plan=${planId}'), 'link opens the plan editor');
const fdv = r('../src/features/file-detail-v1/FileDetailV1.tsx');
assert.ok(fdv.includes("onOpenDocs={() => go('docs')}"), 'file detail switches to the «مدارک» tab');
assert.ok(fdv.includes("['docs', 'مدارک']"), 'that tab is labelled «مدارک»');
assert.ok(r('../src/features/document-catalog/dc.css').includes('.dc-gate .dc-gate-edit'), 'low-emphasis link style');

// 1. wizard shell
const css = r('../src/features/document-catalog/plan-docs-step.css');
assert.ok(/\.modal-backdrop:has\(\.modal-plan-wizard\)\{z-index:5000/.test(css), 'backdrop stacks like the news popup (5000)');
assert.ok(r('../src/features/news-popup/news-popup.css').includes('.nws-x{position:fixed;inset:0;z-index:5000'), 'same z as news popup');
assert.ok(/\.modal\.modal-plan-wizard\{display:flex;flex-direction:column;overflow:hidden/.test(css) && /\.pc-scroll\{flex:1 1 auto;min-height:0;overflow-y:auto/.test(css), 'flex column, scrolling body with min-height:0');
assert.ok(/\.pc-footer\{flex:none;position:static/.test(css), 'footer pinned');
assert.ok(plans.includes('className="pc-scroll"'), 'scroll wrapper exists');

// 5. «گزارش خطا» icon-only below 600px
assert.ok(/@media \(max-width:599px\)\{[^}]*\.modal-plan-wizard \.modal-head \.diag-inline\{width:44px;height:44px/.test(css.replace(/\n/g, '')), '44×44 icon-only');
const diag = r('../src/diagnostics/DiagnosticsProvider.tsx');
assert.ok(diag.includes('aria-label="گزارش خطا" title="گزارش خطا"'), 'aria-label + title');

// optional: popup fade + focus ring
const pcss = r('../src/features/news-popup/news-popup.css');
assert.ok(pcss.includes('top:-24px;height:24px'), '24px fade above the footer');
assert.ok(pcss.includes('.nws-ok:focus:not(:focus-visible){outline:none}'), 'ring only on :focus-visible');
const host = r('../src/features/news-popup/NewsPopupHost.tsx');
assert.ok(host.includes('(kbd ? btn.current : card.current)?.focus'), 'tap-opened popup does not focus the button');
console.log('t1113 r3 ui fixture: ok');

// t1113 r4: the loan file's «مدارک» summary counter uses the catalog source (same as the «مدارک طرح» line) when the plan has catalog docs.
{
  const fdv = r('../src/features/file-detail-v1/FileDetailV1.tsx');
  assert.ok(/const dcReq = hasDc \? dcq\.data!\.items\.filter\(i => i\.required\) : \[\];\s*const dcDone = dcReq\.filter\(dcItemComplete\)\.length;/.test(fdv), 'counter from required catalog items');
  assert.ok(fdv.includes('const docsCounter = hasDc ? <>{fd(dcDone)} از {fd(dcReq.length)} الزامی</> : <>{fd(done)} از {fd(custDocs.length + idDocs.length)} بارگذاری شده</>;'), 'catalog → «n از m الزامی», otherwise the old file counter');
  assert.ok(fdv.includes('data-testid="fdv1-docs-counter"'), 'top counter is addressable');
  assert.ok(fdv.includes('مدارک طرح: {fd(n)} از {fd(r.length)} مدرک الزامی ثبت شده'), 'lower line unchanged (same source)');
  const api = r('../src/features/file-detail-v1/fdv1-api.ts');
  const sep = api.slice(api.indexOf('export const faAmount')).match(/replace\(\/\\B[^']*'([^']*)'\)/);
  assert.ok(sep && sep[1].codePointAt(0) === 0x066C && sep[1].length === 1, 'file amount formatter uses U+066C');
  const css = r('../src/features/file-detail-v1/fdv1.css');
  assert.ok(css.includes('.fdv1 .g2>.card:first-child,.fdv1 .g2>.fdv1-docs-sum{grid-column:1 / -1}'), 'amount + docs summary span the middle column');
}
