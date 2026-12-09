/**
 * «دانلود فایل اعتبارسنجی» (t1145) — flag.credit_report_download_v1, OFF (absent) → both routes fall through = 404.
 *   GET /api/credit-checks/report-info?customerId=N   → { enabled, checkId, completedAt, available }   (drives the button; 403/404 → button hidden)
 *   GET /api/credit-checks/:id/report[?customerId=N]  → application/pdf attachment; :id = a check id, or «latest» (+ customerId) for the newest result
 * Same permission as viewing the result (customers.credit_check + the customer scope of the credit list / credit panel). No token in the URL;
 * the normal session cookie only. Every download writes one credit_check_audit row (action report_download).
 */
import { Router, type IRouter, type RequestHandler } from "express";
import { requirePermission } from "../lib/access-control";
import type { AuthUser } from "../lib/auth";
import { queryRow } from "../lib/crm-db";
import { auditDownload, buildReportPdf, contentDisposition, crOn, loadReportModel, reportFileName, reportInfo } from "../lib/credit-report";
import { getCustomer } from "./crm";

const router: IRouter = Router();
const gate: RequestHandler = (_req, _res, next): void => { if (crOn()) next(); else next("route"); };
const posInt = (v: unknown): number | null => { const n = Number(v); return typeof v !== "object" && Number.isSafeInteger(n) && n > 0 ? n : null; };

router.get("/credit-checks/report-info", gate, requirePermission("customers.credit_check"), (req, res): void => {
  const user = res.locals.authUser as AuthUser;
  const customerId = posInt(req.query.customerId);
  res.setHeader("Cache-Control", "private, no-store");
  if (!customerId || !getCustomer(customerId, user, false, true)) { res.status(404).json({ error: "Customer not found" }); return; }
  res.json({ enabled: true, customerId, ...reportInfo(customerId) });
});

router.get("/credit-checks/:id/report", gate, requirePermission("customers.credit_check"), (req, res): void => {
  const user = res.locals.authUser as AuthUser;
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("X-Content-Type-Options", "nosniff");
  let customerId: number | null;
  let checkId: number | null = null;
  if (req.params.id === "latest") customerId = posInt(req.query.customerId);
  else {
    checkId = posInt(req.params.id);
    customerId = checkId ? queryRow<{ customer_id: number }>("SELECT customer_id FROM customer_credit_checks WHERE id=?", [checkId])?.customer_id ?? null : null;
  }
  // 404 for a missing check and for a customer outside the caller's scope alike (no hint that the id exists).
  if (!customerId || (req.params.id !== "latest" && !checkId) || !getCustomer(customerId, user, false, true)) { res.status(404).json({ error: "Credit check not found" }); return; }
  const model = loadReportModel(customerId, checkId);
  if ("error" in model) {
    if (model.error === "no_result") res.status(409).json({ error: "این استعلام هنوز نتیجه ندارد.", code: "no_result" });
    else res.status(404).json({ error: "Credit check not found" });
    return;
  }
  let pdf: Buffer;
  try { pdf = buildReportPdf(model); }
  catch (e) {
    auditDownload(user.id, model, "failed", "pdf_error");
    res.status(500).json({ error: "ساخت فایل گزارش انجام نشد.", code: "pdf_failed" });
    return;
  }
  auditDownload(user.id, model, "ok");
  res.setHeader("Content-Type", "application/pdf");
  res.setHeader("Content-Disposition", contentDisposition(reportFileName(model.customerId, model.checkId, model.checkedAt)));
  res.setHeader("Content-Length", String(pdf.length));
  res.send(pdf);
});

export default router;
