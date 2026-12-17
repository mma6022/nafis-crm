// t1238 r2 (Armita review): source checks for the note popover, prefixes and export button placement.
import fs from 'node:fs';
import assert from 'node:assert/strict';
const rd = (p) => fs.readFileSync(new URL('../' + p, import.meta.url), 'utf8');
const f = rd('src/features/admin-excel-export/index.tsx');
const loans = rd('src/pages/LoanApplications.tsx');
const cust = rd('src/pages/Customers.tsx');
const css = rd('src/pages/loan-requests.css') + rd('src/pages/customers.css');
let n = 0; const ok = (name, fn) => { fn(); n++; console.log('ok -', name); };
ok('popover: dialog role, portal, max 360px, RTL, right aligned', () => {
  assert.match(f, /role="dialog"/); assert.match(f, /createPortal/); assert.match(f, /Math\.min\(360/); assert.match(f, /dir="rtl"/);
  assert.match(css, /\.t1238-note-pop \{[^}]*max-width: 360px[^}]*text-align: right/);
});
ok('popover: author + Jalali date rendered above the text', () => {
  assert.ok(f.indexOf('t1238-note-pop-meta"') < f.indexOf('t1238-note-pop-text"'));
});
ok('popover: Esc closes, outside pointerdown closes, focus returns to trigger', () => {
  assert.match(f, /e\.key === 'Escape'/); assert.match(f, /pointerdown/); assert.match(f, /btn\.current\?\.focus\(\)/);
});
ok('popover: trigger is a native button (Tab focus, Enter/Space activate) with aria-haspopup/expanded', () => {
  assert.match(f, /<button ref=\{btn\} type="button" className="lrx-lastnote-btn" aria-haspopup="dialog" aria-expanded=\{open\}/);
  assert.doesNotMatch(f, /title=\{full\}/);
});
ok('desktop table cell has no «آخرین یادداشت:» prefix; cards keep it', () => {
  assert.match(loans, /<LastNoteLine variant="cell"/);
  assert.match(f, /variant === 'card' \? <span className="lbl">آخرین یادداشت:<\/span> : null/);
});
ok('export button: filter style (52px), mobile 44px icon with aria-label/title', () => {
  assert.match(f, /className=\{`csx-fbtn t1238-xlbtn/);
  assert.match(f, /aria-label="خروجی اکسل" title="خروجی اکسل"/);
  assert.match(css, /\.t1238-xlbtn \{ width: 44px; min-width: 44px; height: 44px;/);
});
ok('requests toolbar: export right after the فهرست/بُرد switch', () => {
  const tools = loans.slice(loans.indexOf('<div className="csx-tools lrx-tools">'));
  const seg = tools.indexOf('data-testid="btn-view-board"'), btn = tools.indexOf('<ExcelExportButton'), grow = tools.indexOf('<span className="grow" />');
  assert.ok(seg < btn && btn < grow);
  assert.equal(loans.split('<ExcelExportButton').length - 1, 1);
});
ok('customers toolbar: desktop export right after the switch; mobile icon beside «فیلتر» in the bar', () => {
  const tools = cust.slice(cust.indexOf('<div className="csx-tools">'));
  const seg = tools.indexOf('data-testid="btn-view-board"'), btn = tools.indexOf('<ExcelExportButton');
  assert.ok(seg < btn);
  const bar = cust.slice(cust.indexOf('<div className="csx-bar">'), cust.indexOf('<div className="csx-tools">'));
  assert.match(bar, /t1238-mgroup[\s\S]*button-open-filters[\s\S]*placement="mobile-bar"/);
});
console.log(`t1238 excel ui fixture: ${n}/${n} passed`);
