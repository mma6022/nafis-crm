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

console.log(`t1115 fixture: ${n}/${n} passed`);
