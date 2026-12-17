/**
 * Production hooks for the Bale customer bot's credit step «اعتبارسنجی» (t1068).
 *
 *   1. Shahkar (ShahkarLite through the existing SAPI client) must say the national ID and the mobile belong together.
 *   2. Only then the credit inquiry starts: ics24.initiate sends the one-time code by SMS to that mobile (the provider sends it, not us).
 *   3. The code the customer types is verified with ics24.validate; «ارسال مجدد کد» uses ics24.renew.
 *
 * Before t1068 customer-bale.ts had creditStartFn / creditValidateFn hooks that nothing ever provided: the bot said «کد پیامک شد» without any
 * call, then accepted any text as the code (or looped on the «ثبت کد» button). Tests inject mocks into InboundCtx or mock fetch; they must never
 * reach these functions with real provider config.
 *
 * Rows go to customer_credit_checks exactly like the staff / portal paths (status awaiting_otp → processing; the report is picked up by the
 * existing status refresh). The national ID is stored masked (as the staff path does); codes, mobiles and provider payloads are never logged.
 */
import { execute, executeChanges, queryRow, runTransaction } from "./crm-db";
import { verifyCustomer } from "./sapi";
import * as ics24 from "./ics24";
import { creditProviderFailure } from "./credit-provider-failure";
import { deriveCreditRank, invalidCreditScoreMessage } from "./credit-rank";

type Row = { id: number; provider_reference: string | null; created_at: string };

const starting = new Set<number>();
const RECENT_START_MS = 60_000;
const nowIso = () => new Date().toISOString();

/** "match" only when the provider answered and said they belong together; "mismatch" only when it answered and said they do not.
 *  Any provider problem (no credit, timeout, relay down) is "error": the customer is never told «تطابق ندارد» because of our outage. */
export async function cbRunShahkar(nationalId: string, mobile: string): Promise<"match" | "mismatch" | "error"> {
  try {
    const r = await verifyCustomer({ nationalCode: nationalId, mobile }, {}, ["shahkarLite"]);
    const c = r.checks.shahkarLite;
    if (r.status === "verified" && c.ok) return "match";
    if (c.completed === true && !c.ok) return "mismatch";
    return "error";
  } catch {
    return "error";
  }
}

function openRow(customerId: number): Row | undefined {
  return queryRow<Row>(
    "SELECT id,provider_reference,created_at FROM customer_credit_checks WHERE customer_id=? AND status='awaiting_otp' ORDER BY created_at DESC,id DESC LIMIT 1",
    [customerId],
  );
}

export async function cbStartCredit(customerId: number, nationalId: string, mobile: string): Promise<"otp" | "fail"> {
  if (starting.has(customerId)) return "fail";
  starting.add(customerId);
  try {
    const open = openRow(customerId);
    // A double tap: the SMS for this request is already on its way, do not send a second one.
    if (open?.provider_reference && Date.now() - Date.parse(open.created_at) < RECENT_START_MS) return "otp";
    const at = nowIso();
    // Older open requests belong to a previous mobile / national ID: close them, the new one replaces them.
    executeChanges(
      "UPDATE customer_credit_checks SET status='failed',error_message=?,updated_at=? WHERE customer_id=? AND status='awaiting_otp'",
      ["replaced_by_new_request", at, customerId],
    );
    const id = execute(
      `INSERT INTO customer_credit_checks(customer_id,requested_by_user_id,requested_by_customer_id,provider,national_code,status,created_at,updated_at)
       VALUES(?,NULL,?,'ics24',?,'awaiting_otp',?,?)`,
      [customerId, customerId, `******${nationalId.slice(-4)}`, at, at],
    );
    try {
      const hash = await ics24.initiate(nationalId, mobile);
      executeChanges("UPDATE customer_credit_checks SET provider_reference=?,updated_at=? WHERE id=?", [hash, nowIso(), id]);
      return "otp";
    } catch {
      executeChanges("UPDATE customer_credit_checks SET status='failed',error_message=?,updated_at=? WHERE id=?",
        ["credit_check_provider_unavailable", nowIso(), id]);
      return "fail";
    }
  } finally {
    starting.delete(customerId);
  }
}

export async function cbValidateCredit(customerId: number, code: string): Promise<"ok" | "wrong" | "fail"> {
  const row = openRow(customerId);
  if (!row?.provider_reference) return "fail";
  try {
    await ics24.validate(row.provider_reference, code);
    executeChanges("UPDATE customer_credit_checks SET status='processing',updated_at=? WHERE id=? AND status='awaiting_otp'", [nowIso(), row.id]);
    return "ok";
  } catch (e) {
    const terminal = creditProviderFailure(null, e instanceof Error ? e.message : null);
    if (terminal) {
      executeChanges("UPDATE customer_credit_checks SET status='failed',provider_status='RequestExpired',error_message=?,updated_at=? WHERE id=? AND status='awaiting_otp'",
        [terminal, nowIso(), row.id]);
      return "fail";
    }
    return "wrong";
  }
}

export async function cbResendCredit(customerId: number): Promise<"sent" | "fail"> {
  const row = openRow(customerId);
  if (!row?.provider_reference) return "fail";
  try {
    await ics24.renew(row.provider_reference);
    executeChanges("UPDATE customer_credit_checks SET updated_at=? WHERE id=?", [nowIso(), row.id]);
    return "sent";
  } catch (e) {
    const terminal = creditProviderFailure(null, e instanceof Error ? e.message : null);
    if (terminal) {
      executeChanges("UPDATE customer_credit_checks SET status='failed',provider_status='RequestExpired',error_message=?,updated_at=? WHERE id=? AND status='awaiting_otp'",
        [terminal, nowIso(), row.id]);
    }
    return "fail";
  }
}

export function cbMakeCreditFns(customerId: number) {
  return {
    shahkarFn: (nationalId: string, mobile: string) => cbRunShahkar(nationalId, mobile),
    creditStartFn: (p: { nationalId: string; mobile: string }) => cbStartCredit(customerId, p.nationalId, p.mobile),
    creditValidateFn: (code: string) => cbValidateCredit(customerId, code),
    creditResendFn: () => cbResendCredit(customerId),
    creditRefreshFn: () => cbRefreshCreditReport(customerId), // t1250
  };
}

/* ---------------- t1250: pick up the credit report after the bot's OTP step ----------------
 * Staff and portal paths refresh a «processing» check themselves (ics24.status → ics24.report → customers.credit_rank). The bot never
 * did, so a customer who finished the OTP in a bot kept credit_rank empty and step 3 said «رتبه‌ی اعتباری شما خوانده نشد» (since t1165,
 * on Bale and therefore on every messenger of the shared flow). Same rules and writes as the staff refresh; provider payloads are never logged.
 */
export type CbCreditRefresh = "ready" | "pending" | "failed" | "none";
type CheckRow = { id: number; customer_id: number; provider_reference: string | null; provider_status: string | null; status: string; score: number | null; score_label: string | null; error_message: string | null; created_at: string };
type ReportProvider = { status: typeof ics24.status; report: typeof ics24.report };
let reportProvider: ReportProvider = ics24;
/** Fixtures only: swap the report provider so no test reaches ics24. */
export const setCreditReportProviderForTests = (p: ReportProvider | null) => { reportProvider = p ?? ics24; };

const READABLE = /^[A-E][1-3]?$/;
function hasRank(customerId: number): boolean {
  const r = queryRow<{ credit_rank: string | null; credit_grade: string | null; intake_credit_rank: string | null }>(
    "SELECT credit_rank, credit_grade, intake_credit_rank FROM customers WHERE id=?", [customerId]);
  return !!r && [r.credit_rank, r.credit_grade, r.intake_credit_rank].some((v) => READABLE.test(String(v ?? "").trim().toUpperCase()));
}
function applyGenerated(row: CheckRow, providerStatus: string | null, summary: ics24.Ics24Summary): CbCreditRefresh {
  const rank = deriveCreditRank(summary.score);
  const at = nowIso();
  if (!rank.ok) {
    executeChanges(`UPDATE customer_credit_checks SET status='failed',provider_status=?,score=?,score_label=NULL,error_message=?,updated_at=?,completed_at=NULL
      WHERE id=? AND status NOT IN ('report_generated','failed')`, [providerStatus, summary.score, invalidCreditScoreMessage(rank.reason), at, row.id]);
    return "failed";
  }
  runTransaction(() => {
    const changed = executeChanges(`UPDATE customer_credit_checks SET status='report_generated',provider_status=?,score=?,score_label=?,summary=?,
        error_message=NULL,updated_at=?,completed_at=? WHERE id=? AND status NOT IN ('report_generated','failed')`,
      [providerStatus, summary.score, rank.rank, summary.summary, at, at, row.id]);
    if (changed) {
      executeChanges(`UPDATE customers SET credit_score=?,credit_rank=?,credit_checked_at=? WHERE id=? AND NOT EXISTS (
          SELECT 1 FROM customer_credit_checks newer WHERE newer.customer_id=? AND newer.status='report_generated'
            AND (newer.created_at>? OR (newer.created_at=? AND newer.id>?)))`,
        [summary.score, rank.rank, at, row.customer_id, row.customer_id, row.created_at, row.created_at, row.id]);
    }
  });
  return hasRank(row.customer_id) ? "ready" : "failed";
}

/** Refresh the customer's latest credit check once. "ready" = a readable rank is on the customer (or this report just wrote one). */
export async function cbRefreshCreditReport(customerId: number): Promise<CbCreditRefresh> {
  const row = queryRow<CheckRow>("SELECT * FROM customer_credit_checks WHERE customer_id=? ORDER BY created_at DESC, id DESC LIMIT 1", [customerId]);
  if (!row) return hasRank(customerId) ? "ready" : "none";
  if (row.status === "report_generated") {
    if (!hasRank(customerId) && row.score_label && READABLE.test(row.score_label)) {
      executeChanges("UPDATE customers SET credit_rank=? WHERE id=? AND (credit_rank IS NULL OR credit_rank='')", [row.score_label, customerId]);
    }
    return hasRank(customerId) ? "ready" : "failed";
  }
  if (hasRank(customerId)) return "ready";
  if (row.status === "failed") return "failed";
  if (row.status !== "processing" || !row.provider_reference) return "none";
  const expired = creditProviderFailure("RequestExpired")!;
  if (creditProviderFailure(null, row.error_message) === expired || row.provider_status === "RequestExpired") {
    executeChanges("UPDATE customer_credit_checks SET status='failed',provider_status='RequestExpired',error_message=?,updated_at=? WHERE id=? AND status='processing'", [expired, nowIso(), row.id]);
    return "failed";
  }
  try {
    const provider = await reportProvider.status(row.provider_reference);
    if (provider.status === "ReportGenerated" && provider.reportCode) {
      return applyGenerated(row, provider.status, await reportProvider.report(provider.reportCode));
    }
    const terminal = creditProviderFailure(provider.status, provider.statusTitle);
    if (terminal !== null) {
      executeChanges("UPDATE customer_credit_checks SET status='failed',provider_status=?,error_message=?,updated_at=? WHERE id=? AND status='processing'", [provider.status, terminal, nowIso(), row.id]);
      return "failed";
    }
    executeChanges("UPDATE customer_credit_checks SET provider_status=?,updated_at=? WHERE id=? AND status='processing'", [provider.status, nowIso(), row.id]);
    return "pending";
  } catch (e) {
    const terminal = creditProviderFailure(null, e instanceof Error ? e.message : null);
    if (terminal) {
      executeChanges("UPDATE customer_credit_checks SET status='failed',provider_status='RequestExpired',error_message=?,updated_at=? WHERE id=? AND status='processing'", [terminal, nowIso(), row.id]);
      return "failed";
    }
    return "pending"; // provider hiccup: try again later
  }
}
