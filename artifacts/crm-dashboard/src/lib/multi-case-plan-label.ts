
/**
 * Display label for multi-case surfaces only. The rest of the CRM keeps loan_plans.name.
 * A later override map, keyed by plan id, wins over bank_name. Never invent a bank.
 */
export const MULTI_CASE_PLAN_LABELS: Readonly<Record<number, string>> = {};

export const MULTI_CASE_PLAN_UNKNOWN = "لندتک / بانک نامشخص";

/**
 * A plan whose primary template cannot be submitted.
 * "show" (default) keeps the tile disabled with Armita's reason.
 * "hide" drops the tile. Switch this one constant; the server rule stays the same.
 */
export const MULTI_CASE_UNREADY_PLAN: "hide" | "show" = "show";
/** Default / plan 17 note (v1.2). Prefer `multiCaseUnreadyReason(planId)` for a tile or 422. */
export const MULTI_CASE_UNREADY_REASON = "فعلاً قابل انتخاب نیست؛ مبلغ وام در قرارداد این طرح مشخص نشده است.";
/** Per-plan one-line notes (spec v1.3). Used as the tile body and the `title` attribute. */
export const MULTI_CASE_UNREADY_REASONS: Readonly<Record<number, string>> = {
  1: "فعلاً قابل انتخاب نیست؛ قالب قرارداد این طرح هنوز آماده نشده است.",
  17: "فعلاً قابل انتخاب نیست؛ مبلغ وام در قرارداد این طرح مشخص نشده است.",
};
export function multiCaseUnreadyReason(planId?: number | null): string {
  const id = Number(planId);
  if (Number.isSafeInteger(id) && id > 0 && MULTI_CASE_UNREADY_REASONS[id]) return MULTI_CASE_UNREADY_REASONS[id];
  return MULTI_CASE_UNREADY_REASON;
}
export const MULTI_CASE_POPULAR_HEADING = "پراستفاده‌ترین طرح‌های ۳۰ روز گذشته";
export const MULTI_CASE_POPULAR_LINE = "پراستفاده در ۳۰ روز گذشته";

/** t855: display «طرح X» without doubling — a plan name that already starts with «طرح» is shown as-is. Display only. */
export function withPlanPrefix(label: string | null | undefined): string {
  const s = String(label ?? "").trim();
  if (!s) return "طرح";
  // t1137 r2 (Armita): the no-plan case label is shown as-is — never «طرح بدون طرح».
  if (s === CASE_NO_PLAN_LABEL) return s;
  return /^طرح(?=[\s\u200c]|$)/.test(s) ? s : `طرح ${s}`;
}

export function multiCasePlanLabel(plan: {
  id?: number | null;
  planId?: number | null;
  bankName?: string | null;
  bank_name?: string | null;
  name?: string | null;
  planName?: string | null;
  plan_name?: string | null;
  snapshotPlanName?: string | null;
  snapshot_plan_name?: string | null;
} | null | undefined): string {
  const id = Number(plan?.planId ?? plan?.id);
  if (Number.isSafeInteger(id) && id > 0 && MULTI_CASE_PLAN_LABELS[id]) return MULTI_CASE_PLAN_LABELS[id];
  // t853u: internal CRM uses loan_plans.name (e.g. «طرح لنتک اسکی‌وام»). Bank-based «لندتک / بانک X» only if the name is empty.
  const named = String(plan?.planName ?? plan?.plan_name ?? plan?.name ?? "").trim();
  if (named) return named;
  // t1137 (Mohammad): a case whose plan row has no name still shows the plan name frozen in its snapshot before the bank label.
  const snap = String(plan?.snapshotPlanName ?? plan?.snapshot_plan_name ?? "").trim();
  if (snap) return snap;
  const raw = String(plan?.bankName ?? plan?.bank_name ?? "").trim();
  if (!raw) return MULTI_CASE_PLAN_UNKNOWN;
  const banks = raw.split(/\s+-\s+/).map((part) => part.trim()).filter(Boolean).join("، ");
  return banks ? `لندتک / ${banks}` : MULTI_CASE_PLAN_UNKNOWN;
}

/** Shown for a case that has neither a plan name nor a snapshot plan name. */
export const CASE_NO_PLAN_LABEL = "بدون طرح";

/** t1137 (Mohammad) + r2 (Armita, required): shared display label for a CASE (follow-up, customer's case lists): the loan plan name
 *  (loan_plans.name, else the case snapshot's plan name); «بدون طرح» when the case has no plan name at all — never «لندتک» /
 *  «لندتک / بانک». Plan-CHOICE tiles keep multiCasePlanLabel. */
export function caseDisplayLabel(c: Parameters<typeof multiCasePlanLabel>[0]): string {
  const label = multiCasePlanLabel(c);
  if (label === MULTI_CASE_PLAN_UNKNOWN || /^لندتک(\s*\/|$)/.test(label)) return CASE_NO_PLAN_LABEL;
  return label;
}
