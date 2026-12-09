/* t1113: the plan wizard's «مدارک» step reads «تعریف مدارک» (document_catalog). Plans saved before that still reference the old
   hardcoded keys of consult_options('required_document') in loan_plans.required_documents. This maps old keys → catalog keys where the
   documents really are the same thing; every other old key is shown as a «قدیمی» chip and is never dropped silently. Pure functions. */
export type Party = 'borrower' | 'guarantor';
export type Need = 'req' | 'opt';
export type PlanSel = Record<Party, Record<string, Need>>;

/** old hardcoded key → catalog keys it stands for (the catalog splits «کارت ملی» and «شناسنامه» per page). */
export const LEGACY_TO_CATALOG: Readonly<Record<string, readonly string[]>> = {
  national_card: ['national_card_front', 'national_card_back'],
  birth_certificate_all_pages: ['birth_cert_p1', 'birth_cert_p2', 'birth_cert_p3'],
  employment_proof: ['employment_proof'],
  residence_proof: ['residence_proof'],
  average_balance_3_months: ['average_balance_3_months'],
};
/** catalog key → the old key a legacy consumer (portal list, Instagram, file snapshot) still understands. */
const CATALOG_TO_LEGACY: Record<string, string> = {};
for (const [legacy, cats] of Object.entries(LEGACY_TO_CATALOG)) for (const c of cats) CATALOG_TO_LEGACY[c] = legacy;

export const emptySel = (): PlanSel => ({ borrower: {}, guarantor: {} });

/** Old list → catalog selection (borrower, required) + the old keys that have no catalog twin. `knownKeys` = catalog keys that exist. */
export function legacyToSelection(legacy: readonly string[], knownKeys: ReadonlySet<string>): { sel: PlanSel; unmatched: string[] } {
  const sel = emptySel(); const unmatched: string[] = [];
  for (const k of legacy) {
    const cats = (LEGACY_TO_CATALOG[k] ?? []).filter((c) => knownKeys.has(c));
    if (!cats.length) { if (!unmatched.includes(k)) unmatched.push(k); continue; }
    for (const c of cats) sel.borrower[c] = 'req';
  }
  return { sel, unmatched };
}

/** Selection + the still-kept unmatched old keys → the old-format list saved in loan_plans.required_documents (borrower documents only; it never held the guarantor's). */
export function selectionToLegacy(sel: PlanSel, keptUnmatched: readonly string[]): string[] {
  const out: string[] = [];
  const add = (k: string) => { if (!out.includes(k)) out.push(k); };
  for (const k of Object.keys(sel.borrower)) add(CATALOG_TO_LEGACY[k] ?? k);
  // a catalog-only document (e.g. «تلفن ثابت») has no old key: it lives in the catalog table only
  const catalogOnly = (k: string) => !(k in CATALOG_TO_LEGACY);
  const keep = out.filter((k) => !catalogOnly(k) || k in LEGACY_TO_CATALOG);
  for (const k of keptUnmatched) if (!keep.includes(k)) keep.push(k);
  return keep;
}

export const selectionToItems = (sel: PlanSel, order: readonly string[]) =>
  (['borrower', 'guarantor'] as Party[]).flatMap((party) =>
    order.filter((k) => sel[party][k]).map((key) => ({ party, key, required: sel[party][key] === 'req' })));

export const selectionFromItems = (items: ReadonlyArray<{ party: Party; key: string; required: boolean }>): PlanSel => {
  const s = emptySel();
  for (const i of items) s[i.party][i.key] = i.required ? 'req' : 'opt';
  return s;
}
