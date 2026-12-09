/**
 * credit-report download v1 (t1145) — «دانلود فایل اعتبارسنجی».
 * Flag: flag.credit_report_download_v1 (call_queue_settings, global, absent/≠'1' = OFF → both routes answer 404 and the UI shows nothing).
 * Source of the file: the provider's original PDF is NOT stored anywhere (customer_credit_checks keeps score / label / summary only; the debt bundle keeps
 * the provider JSON per part), so the report is GENERATED from what the CRM stored — no provider call, no new inquiry, no message.
 * Read-only: the only write is one credit_check_audit row per download.
 */
import { queryRow, queryRows } from "./crm-db";
import { auditCredit } from "./credit-check-guard";
import { creditRankForScore } from "./credit-rank";
import { buildReportPdf, contentDisposition, maskNationalCode, reportFileName, type DebtBundle, type ReportModel } from "./credit-report-layout";

export { buildReportPdf, contentDisposition, reportFileName };
export type { DebtBundle, ReportModel };
export const CR_FLAG = "flag.credit_report_download_v1";
export const crOn = (): boolean => {
  try { return queryRow<{ value: string }>("SELECT value FROM call_queue_settings WHERE key=?", [CR_FLAG])?.value === "1"; } catch { return false; }
};

/* ---------- data ---------- */
type CheckRow = { id: number; customer_id: number; status: string; score: number | null; score_label: string | null; summary: string | null; provider_status: string | null;
  created_at: string; updated_at: string | null; completed_at: string | null; national_code: string | null };
const LOAN_ROWS: [string, string][] = [["totalAmount", "جمع تسهیلات"], ["debtTotalAmount", "مانده بدهی"], ["pastExpiredTotalAmount", "سررسید گذشته"],
  ["deferredTotalAmount", "معوق"], ["suspiciousTotalAmount", "مشکوک‌الوصول"], ["dishonored", "نکول‌شده"]];

function tableExists(name: string): boolean {
  try { return Boolean(queryRow("SELECT 1 AS x FROM sqlite_master WHERE type='table' AND name=?", [name])); } catch { return false; }
}
/** Newest successful debt-bundle data per part (read-only — never creates the table; same pick rule as the credit card). */
function debtBundle(customerId: number): DebtBundle | null {
  if (!tableExists("customer_debt_inquiries")) return null;
  const rows = queryRows<Record<string, string | number | null>>("SELECT * FROM customer_debt_inquiries WHERE customer_id=? ORDER BY created_at DESC, id DESC LIMIT 50", [customerId]);
  const parse = (col: string) => {
    const hit = rows.find((r) => r[col] != null);
    if (!hit) return null;
    try { return { at: String(hit.created_at), data: JSON.parse(String(hit[col])) as Record<string, any> }; } catch { return null; }
  };
  const unpaid = parse("unpaid_json"), colour = parse("color_json"), loans = parse("loans_json");
  if (!unpaid && !colour && !loans) return null;
  const at = [unpaid?.at, colour?.at, loans?.at].filter(Boolean).sort().reverse()[0] as string;
  const list = Array.isArray(unpaid?.data?.chequeList) ? (unpaid!.data.chequeList as Record<string, unknown>[]) : [];
  const info = (loans?.data?.info ?? {}) as Record<string, unknown>;
  return {
    at,
    colour: typeof colour?.data?.chequeColor === "string" ? colour.data.chequeColor : null,
    chequeCount: unpaid ? Number(unpaid.data.count ?? list.length) || 0 : null,
    cheques: list.slice(0, 60),
    loanCount: loans ? Number(loans.data.count ?? 0) || 0 : null,
    loans: loans ? LOAN_ROWS.map(([k, label]) => ({ label, rial: info[k] ?? 0 })) : [],
  };
}
/** id = a customer_credit_checks id, or null = the customer's newest finished check (a customer with only a debt bundle still gets a report). */
export function loadReportModel(customerId: number, checkId: number | null): ReportModel | { error: "not_found" | "no_result" } {
  const cust = queryRow<{ name: string | null; national_code: string | null; credit_rank: string | null; credit_score: number | null; credit_checked_at: string | null }>(
    "SELECT name,national_code,credit_rank,credit_score,credit_checked_at FROM customers WHERE id=?", [customerId]);
  if (!cust) return { error: "not_found" };
  let check: CheckRow | undefined;
  if (checkId != null) {
    check = queryRow<CheckRow>("SELECT * FROM customer_credit_checks WHERE id=? AND customer_id=?", [checkId, customerId]);
    if (!check) return { error: "not_found" };
    if (check.status !== "report_generated" || check.score == null) return { error: "no_result" };
  } else {
    check = queryRow<CheckRow>("SELECT * FROM customer_credit_checks WHERE customer_id=? AND status='report_generated' AND score IS NOT NULL ORDER BY completed_at DESC, id DESC LIMIT 1", [customerId]);
  }
  const debt = debtBundle(customerId);
  if (!check && !debt) return { error: "no_result" };
  const score = check?.score == null ? null : Number(check.score);
  return {
    customerId, checkId: check?.id ?? null, customerName: String(cust.name ?? "").trim() || "—", nationalCodeMasked: maskNationalCode(check?.national_code || cust.national_code),
    checkedAt: check ? (check.completed_at ?? check.updated_at ?? check.created_at) : debt?.at ?? null,
    score, rank: creditRankForScore(score), summary: check?.summary ?? null, debt, generatedAt: new Date().toISOString(),
  };
}
/** Latest finished check id + whether anything can be downloaded (drives the button's enabled state). */
export function reportInfo(customerId: number): { checkId: number | null; completedAt: string | null; available: boolean } {
  const check = queryRow<{ id: number; completed_at: string | null }>(
    "SELECT id,completed_at FROM customer_credit_checks WHERE customer_id=? AND status='report_generated' AND score IS NOT NULL ORDER BY completed_at DESC, id DESC LIMIT 1", [customerId]);
  const debt = check ? null : debtBundle(customerId);
  return { checkId: check?.id ?? null, completedAt: check?.completed_at ?? debt?.at ?? null, available: Boolean(check || debt) };
}

export function auditDownload(actorUserId: number, model: ReportModel, outcome: "ok" | "failed", detail?: string): void {
  auditCredit({ actorUserId, customerId: model.customerId, checkId: model.checkId, action: "report_download", source: "credit_report", outcome, detail: detail ?? `pdf:${model.checkId ?? "debt"}` });
}

