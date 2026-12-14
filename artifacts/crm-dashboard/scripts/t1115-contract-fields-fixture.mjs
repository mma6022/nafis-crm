// t1115 — wizard step 9 «اطلاعات تکمیلی قرارداد»: dark-theme labels/inputs + live «٬» grouping of amount fields (display only).
// Run: node --experimental-strip-types scripts/t1115-contract-fields-fixture.mjs
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import {
  caretAfterSignificant, formatAmountDisplay, isContractAmountField, reconcileRaw, significantBefore, splitLabelParenthetical, stripGrouping, formatPlainDisplay,
} from '../src/features/contract-manual-fields/contract-manual-fields.ts';

let n = 0;
const t = (name, fn) => { fn(); n++; console.log('ok', n, name); };
const read = (f) => readFileSync(new URL(`../${f}`, import.meta.url), 'utf8');

t('amount detection mirrors the server money heuristic', () => {
  assert.equal(isContractAmountField('promissoryamount', 'مبلغ سفته یا چک ( به تومان )'), true);
  assert.equal(isContractAmountField('x', 'مبلغ چک'), true);
  assert.equal(isContractAmountField('promissorynoteno', 'شماره سفته یا چک'), false);
  assert.equal(isContractAmountField('d', 'تاریخ سفته'), false);
  assert.equal(isContractAmountField('c', 'تعداد چک'), false);
});

t('display groups with «٬» and Persian digits', () => {
  assert.equal(formatAmountDisplay('1234567'), '۱٬۲۳۴٬۵۶۷');
  assert.equal(formatAmountDisplay('۱۲۳۴۵۶۷'), '۱٬۲۳۴٬۵۶۷');
  assert.equal(formatAmountDisplay('123'), '۱۲۳');
  assert.equal(formatAmountDisplay('1234'), '۱٬۲۳۴');
  assert.equal(formatAmountDisplay(''), '');
  assert.equal(formatAmountDisplay('1,234,567'), '۱٬۲۳۴٬۵۶۷');
  assert.equal(formatAmountDisplay('۱۲۳۴٫۵'), '۱٬۲۳۴٫۵');
  assert.equal(formatAmountDisplay('ندارد'), 'ندارد');
});

// Simulate typing: browser shows the displayed text with the typed char inserted; we map back to raw.
function typeInto(raw, typed, at) {
  const shown = formatAmountDisplay(raw);
  const next = shown.slice(0, at) + typed + shown.slice(at);
  return reconcileRaw(raw, shown, next);
}
t('raw keeps the typed digit script and never gains separators', () => {
  let raw = '';
  for (const ch of '1234567') raw = typeInto(raw, ch, formatAmountDisplay(raw).length);
  assert.equal(raw, '1234567', 'latin typing stays latin in the payload');
  assert.equal(formatAmountDisplay(raw), '۱٬۲۳۴٬۵۶۷');
  raw = '';
  for (const ch of '۱۲۳۴۵۶۷') raw = typeInto(raw, ch, formatAmountDisplay(raw).length);
  assert.equal(raw, '۱۲۳۴۵۶۷', 'persian typing stays persian');
  assert.ok(!/[,٬،]/.test(raw));
});

t('middle insertion and deletion keep the other digits', () => {
  // shown «۱٬۲۳۴٬۵۶۷», insert 9 after «۲» (index 3)
  assert.equal(typeInto('1234567', '9', 3), '12934567');
  // backspace removes «٬»? browser deletes the char before caret; simulate removing «۳» (index 3..4 in «۱٬۲۳۴٬۵۶۷»)
  const shown = formatAmountDisplay('1234567');
  const i = shown.indexOf('۳');
  assert.equal(reconcileRaw('1234567', shown, shown.slice(0, i) + shown.slice(i + 1)), '124567');
  // select-all + retype
  assert.equal(reconcileRaw('1234567', shown, '۵۵'), '۵۵');
});

t('caret maps across inserted separators', () => {
  assert.equal(significantBefore('۱٬۲۳۴', 2), 1);
  assert.equal(significantBefore('۱٬۲۳۴', 5), 4);
  assert.equal(caretAfterSignificant('۱٬۲۳۴٬۵۶۷', 4), 5);
  assert.equal(caretAfterSignificant('۱٬۲۳۴٬۵۶۷', 7), 9);
  assert.equal(stripGrouping('۱٬۲۳۴,۵۶۷،'), '۱۲۳۴۵۶۷');
});

t('label parenthetical split', () => {
  assert.deepEqual(splitLabelParenthetical('مبلغ سفته یا چک ( به تومان )'), [
    { text: 'مبلغ سفته یا چک ', paren: false }, { text: '( به تومان )', paren: true }]);
  assert.deepEqual(splitLabelParenthetical('شماره سفته یا چک'), [{ text: 'شماره سفته یا چک', paren: false }]);
});

t('wizard step 9 uses the component; payload path unchanged', () => {
  const wiz = read('src/components/loan-applications/CreateWizard.tsx');
  assert.match(wiz, /className="lwz-form lwz-contract-fields" data-testid="wizard-contract-fields"/);
  assert.match(wiz, /<ContractManualField/);
  assert.match(wiz, /onNext\(manualValues\)/);
});

t('dark styles: tokens, scoped to step 9, light untouched', () => {
  const manual = read('src/theme/dark-manual.css');
  for (const needle of ['--nf-cf-label: #E6E9F2', '--nf-cf-label-paren: rgba(255, 255, 255, .6)', '--nf-cf-input-bg: rgba(255, 255, 255, .05)',
    '--nf-cf-input-border: rgba(255, 255, 255, .18)', '--nf-cf-input-focus: rgba(212, 175, 55, .6)', '--nf-cf-input-text: #F2F4FA']) assert.ok(manual.includes(needle), needle);
  const rules = manual.split('\n').filter((l) => l.includes('.lwz-contract-fields'));
  assert.ok(rules.length >= 4);
  for (const r of rules) assert.ok(r.startsWith('html[data-theme="dark"]'), `dark-only: ${r}`);
});

t('digits-only non-amount values display Persian digits, free text unchanged', () => {
  assert.equal(formatPlainDisplay('654321'), '۶۵۴۳۲۱');
  assert.equal(formatPlainDisplay('۱۲۳'), '۱۲۳');
  assert.equal(formatPlainDisplay('AB12'), 'AB12');
});

// Case details: the dynamic manual contract fields appear in the «تأیید مقادیر و صدور قرارداد اصلی» dialog and the admin «ویرایش اطلاعات پرونده» dialog.
t('case-details issue-contract dialog uses the shared manual field (raw value kept)', () => {
  const src = read('src/pages/LoanApplicationDetail.tsx');
  assert.match(src, /<ContractManualField key=\{item\.variable\} className="cf-case" unitSuffix item=\{item\}/);
  assert.match(src, /testId=\{`confirm-contract-variable-\$\{item\.variable\}`\}/);
  assert.match(src, /onChange=\{\(raw\) => setIssueValues\(\(current\) => \(\{ \.\.\.current, \[item\.variable\]: raw \}\)\)\}/);
  assert.doesNotMatch(src, /<input data-testid=\{`confirm-contract-variable-/);
});

t('case-details admin edit dialog uses the shared manual field (raw value kept)', () => {
  const src = read('src/components/loan-applications/AdminCaseCorrections.tsx');
  assert.match(src, /<ContractManualField key=\{v\.variable\} className="cf-case" unitSuffix item=\{v\} testId=\{`admin-edit-manual-\$\{v\.variable\}`\}/);
  assert.match(src, /onChange=\{raw => setManual\(m => \(\{ \.\.\.m, \[v\.variable\]: raw \}\)\)\}/);
});

t('case-details input boxes: light tokens, dark tokens (r2: step-9 pattern, gold only on focus)', () => {
  const css = read('src/features/contract-manual-fields/contract-manual-fields.css');
  assert.match(css, /--nf-cfb-bg: #F6F7FB;/);
  assert.match(css, /--nf-cfb-border: #E3E6EF;/);
  assert.match(css, /border-radius: 12px; padding: 0 14px;/);
  assert.match(css, /--nf-cfb-label: rgba\(255, 255, 255, \.78\);/);
  assert.match(css, /--nf-cfb-value: #F2F4FA;/);
  // Light theme text colours are not overridden: value/label colour rules are dark-scoped only.
  // Light theme text colours are not overridden: every value/label/amount colour rule sits in a dark-scoped block.
  let selector = '';
  for (const line of css.split('\n')) {
    if (line.includes('{')) selector = line.split('{')[0].trim() || selector;
    if (/color: var\(--nf-cfb-(value|label|amount)\)/.test(line)) assert.match(selector, /^html\[data-theme="dark"\]/, line);
  }
  const comp = read('src/features/contract-manual-fields/ContractManualField.tsx');
  assert.match(comp, /import "\.\/contract-manual-fields\.css";/);
});

// r2 — thousands separator must be U+066C ARABIC THOUSANDS SEPARATOR, never the Latin comma U+002C or Arabic comma U+060C.
t('r2: grouped amount display uses U+066C only (codepoint check)', () => {
  for (const raw of ['1234567', '1000000', '۱۲۳۴۵۶۷', '1234567890']) {
    const shown = formatAmountDisplay(raw);
    const cps = Array.from(shown, (ch) => ch.codePointAt(0));
    assert.ok(cps.includes(0x066C), `${raw} → ${shown} has no U+066C`);
    assert.ok(!cps.includes(0x002C), `${raw} → ${shown} has a Latin comma`);
    assert.ok(!cps.includes(0x060C), `${raw} → ${shown} has an Arabic comma`);
  }
  assert.equal(formatAmountDisplay('1234567'), '۱\u066C۲۳۴\u066C۵۶۷');
  const helper = read('src/features/contract-manual-fields/contract-manual-fields.ts');
  assert.match(helper, /grouped \+= '\u066C';/);
  assert.doesNotMatch(helper, /grouped \+= ',';/);
  // No second shared formatter file: t1113 owns lib/fa-amount.ts.
  // t1151 release merge: t1113 is merged, so lib/fa-amount.ts may exist — it must be t1113's file (faText), not a second t1115 formatter.
  { const fa = new URL('../src/lib/fa-amount.ts', import.meta.url); if (existsSync(fa)) { assert.match(read('src/lib/fa-amount.ts'), /faText/); assert.doesNotMatch(helper, /lib\/fa-amount/); } }
});

// r2 — admin «ثبت ویرایش» disabled until the reason is valid and the confirmation checkbox is ticked.
t('r2: admin «ثبت ویرایش» is disabled until reason + confirmation', () => {
  const src = read('src/components/loan-applications/AdminCaseCorrections.tsx');
  assert.match(src, /data-testid="admin-edit-submit"/);
  assert.match(src, /disabled=\{pending \|\| !reasonOk \|\| !confirmed\} onClick=\{submitEdit\} data-testid="admin-edit-submit"/);
  assert.match(src, /const reasonOk = reason\.trim\(\)\.length >= 2/);
});

// r2 — issue dialog follows the step-9 pattern: label outside, 48px input box, gold only on focus; footer buttons.
t('r2: issue dialog field/footer styles', () => {
  const css = read('src/features/contract-manual-fields/contract-manual-fields.css');
  assert.match(css, /\.field\.lwz-cf\.cf-case \{[^}]*border: 0; background: none;/);
  assert.match(css, /min-height: 48px; height: 48px; border-radius: 12px;/);
  assert.doesNotMatch(css, /cf-case\[data-amount="true"\]/);
  assert.match(css, /--nf-cfb-label: rgba\(255, 255, 255, \.78\);/);
  const page = read('src/pages/LoanApplicationDetail.tsx');
  const footer = page.slice(page.indexOf('form-footer cf-issue-footer'));
  assert.ok(footer.indexOf('cf-issue-submit') < footer.indexOf('cf-issue-cancel'), 'primary button comes first');
  assert.match(css, /@media \(max-width: 599px\) \{\s*\.form-footer\.cf-issue-footer \{ flex-direction: column;/);
});

// r2 — «گزارش خطا» icon-only 44×44 below 600px in shared Modal headers, with aria-label/title.
t('r2: shared diagnostics inline button icon-only under 600px', () => {
  const diag = read('src/diagnostics/DiagnosticsProvider.tsx');
  assert.match(diag, /aria-label="گزارش خطا" title="گزارش خطا" data-testid="button-diagnostics-inline"/);
  const css = read('src/features/contract-manual-fields/contract-manual-fields.css');
  assert.match(css, /@media \(max-width: 599px\) \{\s*\.modal \.modal-head \.diag-inline \{ width: 44px; height: 44px;/);
});

// r3 — admin edit labels all match the safte label size (16px / 600); wizard «قبلی» uses text arrow «→» (U+2192).
t('r3: admin edit field labels 16px/600; wizard «قبلی» text arrow →', () => {
  const css = read('src/features/contract-manual-fields/contract-manual-fields.css');
  assert.match(css, /\.cf-admin label\[style\]:not\(:has\(> input\[type="checkbox"\]\)\),\s*\.cf-admin div\[style\] > span:first-child:not\(\.cf-unit\) \{\s*font-size: 16px !important; font-weight: 600 !important;/);
  const wiz = read('src/components/loan-applications/CreateWizard.tsx');
  assert.equal((wiz.match(/<span className="lwz-prev-arrow" aria-hidden="true">\u2192<\/span>\s*قبلی/g) || []).length, 5);
  assert.doesNotMatch(wiz, /<ChevronRight size=\{18\} \/>\s*قبلی/);
});

// r3b — admin «طرح» select must stay inside its grid column (a native select is otherwise as wide as its longest option and overlapped «شرط طرح»).
t('r3b: admin edit controls constrained to their grid cell', () => {
  const css = read('src/features/contract-manual-fields/contract-manual-fields.css');
  assert.match(css, /\.cf-admin select,\s*\.cf-admin input,\s*\.cf-admin textarea,\s*\.cf-admin \.field\.lwz-cf \{ width: 100%; max-width: 100%; min-width: 0; box-sizing: border-box; \}/);
  assert.match(css, /\.cf-admin div\[style\*="grid"\] > \* \{ min-width: 0; \}/);
});

console.log(`t1115 fixture: ${n}/${n} passed`);
