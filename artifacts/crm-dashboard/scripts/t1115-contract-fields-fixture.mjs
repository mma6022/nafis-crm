// t1115 — wizard step 9 «اطلاعات تکمیلی قرارداد»: dark-theme labels/inputs + live «٬» grouping of amount fields (display only).
// Run: node --experimental-strip-types scripts/t1115-contract-fields-fixture.mjs
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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

t('case-details glass boxes: light tokens, dark tokens incl. gold amount highlight', () => {
  const css = read('src/features/contract-manual-fields/contract-manual-fields.css');
  assert.match(css, /--nf-cfb-bg: #F6F7FB;/);
  assert.match(css, /--nf-cfb-border: #E3E6EF;/);
  assert.match(css, /padding: 10px 14px; border-radius: 12px;/);
  assert.match(css, /--nf-cfb-label: rgba\(255, 255, 255, \.62\);/);
  assert.match(css, /--nf-cfb-value: #F2F4FA;/);
  assert.match(css, /--nf-cfb-amount: #E9C46A;/);
  assert.match(css, /--nf-cfb-amount-bg: rgba\(212, 175, 55, \.10\);/);
  assert.match(css, /--nf-cfb-amount-border: rgba\(212, 175, 55, \.35\);/);
  assert.match(css, /\.field\.lwz-cf\.cf-case\[data-amount="true"\]/);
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

console.log(`t1115 fixture: ${n}/${n} passed`);
