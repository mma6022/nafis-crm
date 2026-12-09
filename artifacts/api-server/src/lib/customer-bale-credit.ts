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
import { execute, executeChanges, queryRow } from "./crm-db";
import { verifyCustomer } from "./sapi";
import * as ics24 from "./ics24";
import { creditProviderFailure } from "./credit-provider-failure";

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
  };
}
