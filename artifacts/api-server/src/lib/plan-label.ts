import { queryRows } from "./crm-db";

/** Multi-word bank names that must never be split on the " - " list joiner
 *  used in some loan_plans.bank_name values. */
const SINGLE_BANK_NAMES = ["اقتصاد نوین", "های بانک", "بانک ملی", "بانک ملت", "بانک سامان"];

/** Customer-facing bank field: keep a single bank intact, and only turn true
 *  multi-bank " - " lists into Persian commas. */
export function publicBankNames(bankName: string | null | undefined): string {
  let s = String(bankName ?? "").trim().replace(/\s+/g, " ");
  if (!s) return "";
  for (const name of SINGLE_BANK_NAMES) {
    const hyphenated = name.split(" ").join(" - ");
    if (hyphenated !== name) s = s.split(hyphenated).join(name);
  }
  return s.split(/\s+-\s+/).map((p) => p.trim()).filter(Boolean).join("، ");
}

/** Public plan label: only «لندتک / {نام بانک}». Never chops a single bank name. */
export function planLabelForCustomer(bankName: string | null | undefined): string {
  const bank = publicBankNames(bankName);
  return bank ? `لندتک / ${bank}` : "لندتک";
}

const LANDTECH_PROVIDER = "لندتک";

/** Bale plan-choice list/card label: the loan_plans.name, plus the bank when the
 *  name does not already contain it. Drops the «لندتک» provider prefix (every plan
 *  is Landtech). Does not invent a name when name is empty or itself «لندتک» —
 *  those fall back to the bank only. Not for contracts, sign reminders, or
 *  tracking cards (those still use planLabelForCustomer). */
export function planChoiceLabel(planName: string | null | undefined, bankName: string | null | undefined): string {
  const name = String(planName ?? "").trim();
  const rawBank = String(bankName ?? "").trim().replace(/\s+/g, " ");
  const bank = publicBankNames(bankName);
  const usable = name && name !== LANDTECH_PROVIDER ? name : "";
  if (usable) {
    const nameNorm = usable.replace(/\s+/g, " ");
    if (bank && !nameNorm.includes(bank) && !(rawBank && nameNorm.includes(rawBank))) {
      // Live name+bank pairs stay well under typical Bale button limits (~64).
      return `${usable} / ${bank}`;
    }
    return usable;
  }
  return bank;
}

/** Internal CRM label: loan_plans.name first. Fall back to the old bank-based «لندتک / {بانک}» only when the name is empty.
 *  Customer-facing Bale / portal copy still uses planLabelForCustomer. Never writes loan_plans. */
/** t856: «طرح X» without doubling — a plan name that already starts with «طرح» (then space/ZWNJ/end) is kept as-is.
 *  Same rule as the UI withPlanPrefix. Display only; never writes loan_plans. */
export function withPlanPrefix(label: string | null | undefined): string {
  const s = String(label ?? "").trim();
  if (!s) return "طرح";
  return /^طرح(?=[\s\u200c]|$)/.test(s) ? s : `طرح ${s}`;
}

export function internalPlanLabel(planName: string | null | undefined, bankName: string | null | undefined): string {
  const name = String(planName ?? "").trim();
  if (name) return name;
  return planLabelForCustomer(bankName);
}


/** t1137 (Mohammad): wherever a CASE is shown for follow-up or in a customer's case list (Bale «پیگیری پرونده‌ی تسهیلات»,
 *  the today customer card's case list, the «پرونده‌های من» list…), the label is the case's loan plan name — loan_plans.name via the
 *  case's plan id, else the name frozen in the case's plan snapshot — instead of the provider/bank label «لندتک / {بانک}».
 *  t1137 r2 (Armita): a case with no plan name and no snapshot name shows «بدون طرح» — never «لندتک» or «لندتک / بانک».
 *  Display only: never writes loan_plans or snapshots.
 *  Plan-CHOICE lists (top-3 plans to apply for) and the contract sign reminder are not case lists and are unchanged. */
export function caseDisplayLabel(c: {
  planName?: string | null;
  plan_name?: string | null;
  snapshotPlanName?: string | null;
  snapshot_plan_name?: string | null;
  bankName?: string | null;
  bank_name?: string | null;
} | null | undefined): string {
  const name = String(c?.planName ?? c?.plan_name ?? "").trim();
  if (name) return name;
  const snap = String(c?.snapshotPlanName ?? c?.snapshot_plan_name ?? "").trim();
  if (snap) return snap;
  // t1137 r2 (Armita, required): never «لندتک» / «لندتک / بانک» for a case — no plan name and no snapshot → «بدون طرح».
  return CASE_NO_PLAN_LABEL;
}

/** Shown for a case that has neither a plan name nor a snapshot plan name. */
export const CASE_NO_PLAN_LABEL = "بدون طرح";

/** SQL fragment: the plan name stored in a case's plan_snapshot_json (NULL when absent/invalid or when the column does not exist).
 *  `alias` = loan_applications alias. */
export function snapshotPlanNameSql(alias = "a", hasColumn = true): string {
  if (!hasColumn) return "NULL";
  const col = `${alias}.plan_snapshot_json`;
  return `CASE WHEN json_valid(${col}) THEN json_extract(${col}, '$.name') END`;
}

let _hasSnapshotCol: boolean | null = null;
/** Whether loan_applications.plan_snapshot_json exists (cached). */
export function hasPlanSnapshotColumn(): boolean {
  if (_hasSnapshotCol == null) {
    try {
      _hasSnapshotCol = queryRows<{ name: string }>("PRAGMA table_info(loan_applications)").some((c) => c.name === "plan_snapshot_json");
    } catch { _hasSnapshotCol = false; }
  }
  return _hasSnapshotCol;
}
