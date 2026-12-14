/**
 * t1068: per-expert access LEVEL (read | write | edit) on cases the expert does not own.
 * One middleware, placed before expertLockdownGuard:
 *  1) classifies the request (write-class «add an entry» vs edit-class) and runs the rest of the chain inside that context, so every
 *     smcCanEdit* helper downstream answers for THIS request (no context = «edit», fail closed);
 *  2) answers a clear 403 `smc_access_level` when the manager's grant covers the case (view + write reach) but the expert's level is too low.
 * It never opens anything: every other outcome (own case, not covered, delegated Bale view-as, answered incoming under lockdown, level high enough)
 * falls through to the handlers' existing checks, unchanged. Legacy grants (no stored level) are «edit», so nothing changes before a manager picks a level.
 */
import type { NextFunction, Request, Response } from "express";
import type { AuthUser } from "./auth";
import { queryRow } from "./crm-db";
import { bvaSalespersonIds } from "./bale-view-as";
import { elCustomerAccess, elLocked } from "./expert-lockdown";
import { SMC_SCOPE_NEVER_USER, smcActionsFor, smcLevelShortfall, smcNeedFor, smcRunWithActions, smcRunWithNeed, smcTicksCoverApplication, smcTicksCoverCustomer, type SmcAccessLevel, type SmcResource } from "./smc-access-scope";

const LEVEL_FA: Record<SmcAccessLevel, string> = { read: "فقط خواندن", write: "نوشتن", edit: "ویرایش" };
const CUSTOMER_PATH = /(?:^|\/)customers\/(\d+)(?=\/|$)/g;
const APPLICATION_PATH = /^\/loan-applications\/(\d+)(?=\/|$)/;

type Target = { resource: SmcResource; customerId?: number; applicationId?: number };

export function smcTargetsOf(req: Pick<Request, "path" | "query" | "body">): Target[] {
  const path = req.path.replace(/\/+$/, "") || "/";
  const out: Target[] = [];
  const addCustomer = (v: unknown, resource: SmcResource) => {
    const n = Number(v);
    if (Number.isSafeInteger(n) && n > 0 && !out.some((t) => t.customerId === n && t.resource === resource)) out.push({ resource, customerId: n });
  };
  const loanSide = /^\/(loan-applications|loan-request-drafts)(\/|$)/.test(path);
  const app = path.match(APPLICATION_PATH);
  if (app) out.push({ resource: "loan_files", applicationId: Number(app[1]) });
  for (const m of path.matchAll(CUSTOMER_PATH)) addCustomer(m[1], loanSide ? "loan_files" : "customers");
  const qy = (req.query ?? {}) as Record<string, unknown>;
  for (const k of ["customerId", "customer_id"]) if (typeof qy[k] === "string") addCustomer(qy[k], loanSide ? "loan_files" : "customers");
  const b = req.body as Record<string, unknown> | undefined;
  if (b && typeof b === "object" && !Array.isArray(b)) {
    for (const k of ["customerId", "customer_id"]) if (b[k] != null) addCustomer(b[k], loanSide ? "loan_files" : "customers");
    if (Array.isArray(b.customerIds)) for (const v of b.customerIds) addCustomer(v, "customers");
  }
  return out;
}

function ownerSalespersonOf(t: Target): number | null {
  if (t.customerId != null) return queryRow<{ s: number | null }>("SELECT salesperson_id s FROM customers WHERE id=? AND merged_into_customer_id IS NULL", [t.customerId])?.s ?? null;
  return queryRow<{ s: number | null }>("SELECT c.salesperson_id s FROM loan_applications a JOIN customers c ON c.id=a.customer_id WHERE a.id=? AND a.deleted_at IS NULL", [t.applicationId!])?.s ?? null;
}

export function smcAccessLevelGuard(req: Request, res: Response, next: NextFunction): void {
  // t1163: which per-action tick(s) this request needs; handlers' smcCanEdit* helpers read it from the context.
  const actions = (() => { try { return smcActionsFor(req.method, req.path, req.body); } catch { return []; } })();
  smcActionsGuard(req, res, next, actions);
}
function smcActionsGuard(req: Request, res: Response, next0: NextFunction, actions: ReturnType<typeof smcActionsFor>): void {
  const next: NextFunction = (...a: unknown[]) => smcRunWithActions(actions, () => (next0 as (...x: unknown[]) => void)(...a));
  const need = smcNeedFor(req.method, req.path);
  if (need == null) { smcRunWithNeed("write", next); return; } // reads: no write happens; display hints («می‌تواند یادداشت بگذارد؟») answer for «write»; the field-edit hint uses canEditFields
  const u = res.locals.authUser as AuthUser | undefined;
  if (!u || u.role !== "salesperson" || Number(u.id) === SMC_SCOPE_NEVER_USER) { next(); return; } // admin / sales manager / everyone else: untouched
  try {
    for (const t of smcTargetsOf(req)) {
      const owner = ownerSalespersonOf(t);
      if (owner != null && u.salespersonId != null && Number(owner) === Number(u.salespersonId)) continue; // own case: levels do not apply
      if (actions.length && (t.customerId != null ? smcTicksCoverCustomer(u, t.customerId, actions) : smcTicksCoverApplication(u, t.applicationId!, actions))) continue; // t1163: ticked
      const short = smcLevelShortfall(u, t.customerId != null ? { customerId: t.customerId } : { applicationId: t.applicationId! }, t.resource, need);
      if (!short) continue;
      if (owner != null && bvaSalespersonIds(u).map(Number).includes(Number(owner))) continue; // Bale view-as delegation keeps its own rule
      if (t.customerId != null && elLocked(u as never) && elCustomerAccess(u as never, t.customerId)) continue; // answered incoming / plan item under lockdown
      res.status(403).json({
        error: "smc_access_level",
        level: short.level,
        need: short.need,
        message: short.level === "read"
          ? "مدیر فروش روی پرونده‌های هم‌تیمی‌ها فقط «خواندن» به تو داده؛ برای ثبت یادداشت یا تغییر، باید سطح «نوشتن» یا «ویرایش» بدهد."
          : `سطح تو روی پرونده‌های هم‌تیمی‌ها «${LEVEL_FA[short.level]}» است (یادداشت، ثبت تماس، یادآور)؛ این کار «${LEVEL_FA[short.need]}» می‌خواهد و باید مدیر فروش سطح را بالا ببرد.`,
      });
      return;
    }
  } catch {
    // a guard failure must never open or break anything: handlers still enforce through the helpers (fail closed on the need context)
  }
  smcRunWithNeed(need, next);
}
