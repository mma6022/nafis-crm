// t1113: old hardcoded document keys ↔ «تعریف مدارک» keys (pure mapping used by the plan wizard's documents step).
import assert from 'node:assert/strict';
import * as m from '../src/features/document-catalog/plan-docs-map.ts';
{
  const known = new Set(['national_card_front', 'national_card_back', 'birth_cert_p1', 'birth_cert_p2', 'birth_cert_p3', 'employment_proof', 'residence_proof', 'average_balance_3_months', 'landline_phone', 'monthly_salary']);
  // the live plan «ترنم»: five old keys
  const legacy = ['national_card', 'birth_certificate_all_pages', 'employment_proof', 'average_balance_3_months', 'guarantee_check'];
  const { sel, unmatched } = m.legacyToSelection(legacy, known);
  assert.deepEqual(Object.keys(sel.borrower).sort(), ['average_balance_3_months', 'birth_cert_p1', 'birth_cert_p2', 'birth_cert_p3', 'employment_proof', 'national_card_back', 'national_card_front']);
  assert.deepEqual(unmatched, ['guarantee_check'], 'an old item without a catalog twin is surfaced, not dropped');
  assert.deepEqual(m.legacyToSelection(['juale_contract', 'account_turnover_3_months', 'average_balance_6_months', 'guarantee_promissory'], known).unmatched, ['juale_contract', 'account_turnover_3_months', 'average_balance_6_months', 'guarantee_promissory']);
  // an old key whose catalog twin was deleted/unknown stays visible too
  assert.deepEqual(m.legacyToSelection(['residence_proof'], new Set()).unmatched, ['residence_proof']);
  // round trip: untouched selection + kept unmatched reproduces the old list (as a set, stable order)
  assert.deepEqual(new Set(m.selectionToLegacy(sel, unmatched)), new Set(legacy));
  // adding a catalog-only doc (تلفن ثابت) does not leak a catalog key into the old list; removing a mapped doc removes its old key
  const s2 = structuredClone(sel); s2.borrower.landline_phone = 'opt'; s2.guarantor.monthly_salary = 'req';
  assert.ok(!m.selectionToLegacy(s2, unmatched).includes('landline_phone'));
  delete s2.borrower.employment_proof;
  assert.ok(!m.selectionToLegacy(s2, unmatched).includes('employment_proof'));
  // dropping an unmatched item on purpose is the only way it disappears
  assert.ok(!m.selectionToLegacy(sel, []).includes('guarantee_check'));
  const items = m.selectionToItems(s2, ['national_card_front', 'landline_phone', 'monthly_salary']);
  assert.deepEqual(items, [{ party: 'borrower', key: 'national_card_front', required: true }, { party: 'borrower', key: 'landline_phone', required: false }, { party: 'guarantor', key: 'monthly_salary', required: true }]);
  assert.deepEqual(m.selectionFromItems(items).borrower.landline_phone, 'opt');
  console.log('plan-docs-map fixture: ok');
}
