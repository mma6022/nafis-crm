/**
 * t1120: who may generate / view / send a contract for a customer.
 *
 * Before: contracts.ts `canCustomer` only accepted the customer's OWN expert (customers.salesperson_id = auth.salespersonId).
 * But registering the case (loan-applications POST, t1047) already honours the sales manager's grants
 * (smc access «ویرایش و یادداشت پرونده‌ها: تیمش/همه») and the case page opens for those experts, so an expert who legitimately
 * registered a teammate's case got «Customer is outside your assignment» at the very next step, «صدور قرارداد».
 *
 * Now (customerScope === "assigned" only; admin / sales manager / «همه» roles are untouched):
 *  1. own customer (merge-chain survivor owner)                                  -> allowed (as before)
 *  2. manager grant: smcCanEditCustomer(u, customer, "loan_files"|"customers")   -> allowed only when it is `true`
 *     (reach covers the owner AND the level satisfies the request; «فقط مشاهده» = false and low levels stay blocked)
 *  3. the case itself: the expert who registered it (requested_by_user_id) or the expert it was assigned to
 *     (salesperson_id_snapshot) -> allowed for that case's contract only.
 * Everything else (an unrelated expert) stays blocked. Bale view-as is read-only by design and is NOT a contract grant.
 */
import type { AuthUser } from "./auth";
import { queryRow } from "./crm-db";
import { smcCanEditCustomer } from "./smc-access-scope";

const survivorOf = (customerId: string) => `(WITH RECURSIVE customer_chain(id,merged_into_customer_id) AS (
  SELECT id,merged_into_customer_id FROM customers WHERE id=${customerId}
  UNION ALL SELECT target.id,target.merged_into_customer_id
    FROM customer_chain previous
    JOIN customer_merge_audit audit ON audit.source_customer_id=previous.id
      AND audit.survivor_customer_id=previous.merged_into_customer_id
    JOIN customers target ON target.id=audit.survivor_customer_id
)
SELECT survivor.id, survivor.salesperson_id FROM customer_chain
JOIN customers survivor ON survivor.id=customer_chain.id
WHERE customer_chain.merged_into_customer_id IS NULL LIMIT 1)`;

export function contractCustomerAccess(auth: AuthUser, customerId: number, loanApplicationId?: number | null): boolean {
  if (auth.customerScope !== "assigned") return true;
  const survivor = queryRow<{ id: number; salesperson_id: number | null }>(
    `SELECT s.id, s.salesperson_id FROM ${survivorOf("?")} s`,
    [customerId],
  );
  if (survivor?.salesperson_id != null && auth.salespersonId != null && Number(survivor.salesperson_id) === Number(auth.salespersonId)) return true;
  if (auth.role !== "salesperson") return false;
  const target = survivor?.id ?? customerId;
  if (smcCanEditCustomer(auth, target, "loan_files") === true || smcCanEditCustomer(auth, target, "customers") === true) return true;
  if (loanApplicationId != null && Number.isSafeInteger(Number(loanApplicationId))) {
    const app = queryRow<{ requested_by_user_id: number | null; salesperson_id_snapshot: number | null }>(
      "SELECT requested_by_user_id, salesperson_id_snapshot FROM loan_applications WHERE id=? AND deleted_at IS NULL",
      [Number(loanApplicationId)],
    );
    if (app) {
      if (app.requested_by_user_id != null && Number(app.requested_by_user_id) === Number(auth.id)) return true;
      if (app.salesperson_id_snapshot != null && auth.salespersonId != null && Number(app.salesperson_id_snapshot) === Number(auth.salespersonId)) return true;
    }
  }
  return false;
}
