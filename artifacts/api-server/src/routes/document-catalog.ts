/**
 * t1050 «تعریف مدارک» admin API + plan document selection (flag.bale_doc_tagging_v1; OFF → 404 everywhere).
 * Catalog changes and plan selection: admins and sales managers only (role admin; plan selection also needs loan_plans.manage).
 * Plan selection lives in its own table (loan_plan_document_requirements); loan_plans rows are never written.
 */
import express, { Router } from "express";
import { requirePermission } from "../lib/access-control";
import type { AuthUser } from "../lib/auth";
import { queryRow } from "../lib/crm-db";
import { dcCanManage, dcCreate, dcList, dcOn, dcReorder, dcUpdate, ensureDcSchema, planRequirements, setPlanRequirements } from "../lib/document-catalog";

const ERR: Record<string, string> = {
  not_found: "پیدا نشد.", forbidden: "دسترسی ندارید.", bad_name: "نام مدرک باید بین ۲ تا ۸۰ نویسه باشد.", bad_kind: "نوع ورودی معتبر نیست.",
  bad_value_type: "نوع مقدار (متن، عدد، مبلغ یا تلفن) را انتخاب کنید.", bad_exts: "پسوندهای مجاز معتبر نیستند.", duplicate_name: "مدرکی با همین نام وجود دارد.",
  system_kind: "نوع ورودی مدارک هویتی پایه قابل تغییر نیست.", bad_items: "فهرست مدارک طرح معتبر نیست.",
};
const fail = (res: any, status: number, error: string) => res.status(status).json({ error, message: ERR[error] ?? ERR.not_found });
const user = (res: any) => res.locals.authUser as AuthUser;
const gate = (res: any) => { if (!dcOn()) { fail(res, 404, "not_found"); return false; } ensureDcSchema(); return true; };

const r = Router();
r.get("/document-catalog/me", (_req, res) => {
  if (!dcOn()) { res.json({ enabled: false }); return; }
  ensureDcSchema();
  res.json({ enabled: true, canManage: dcCanManage(user(res)) });
});
r.get("/document-catalog", (req, res) => {
  if (!gate(res)) return;
  res.json({ canManage: dcCanManage(user(res)), types: dcList({ activeOnly: req.query.active === "1" }) });
});
r.post("/document-catalog", express.json({ limit: "8kb" }), (req, res) => {
  if (!gate(res)) return; if (!dcCanManage(user(res))) return fail(res, 403, "forbidden");
  const out = dcCreate(req.body ?? {}, user(res).id); if (!out.ok) return fail(res, out.status, out.error);
  res.status(201).json(out.value);
});
r.patch("/document-catalog/:id", express.json({ limit: "8kb" }), (req, res) => {
  if (!gate(res)) return; if (!dcCanManage(user(res))) return fail(res, 403, "forbidden");
  const out = dcUpdate(Number(req.params.id), req.body ?? {}); if (!out.ok) return fail(res, out.status, out.error);
  res.json(out.value);
});
r.post("/document-catalog/reorder", express.json({ limit: "8kb" }), (req, res) => {
  if (!gate(res)) return; if (!dcCanManage(user(res))) return fail(res, 403, "forbidden");
  const ids = Array.isArray(req.body?.ids) ? req.body.ids.map(Number).filter((n: number) => Number.isInteger(n) && n > 0) : [];
  if (!ids.length) return fail(res, 400, "bad_items");
  dcReorder(ids); res.json({ types: dcList() });
});
r.get("/document-catalog/plans/:planId", requirePermission("loan_plans.view"), (req, res) => {
  if (!gate(res)) return;
  const planId = Number(req.params.planId);
  if (!queryRow("SELECT 1 x FROM loan_plans WHERE id=?", [planId])) return fail(res, 404, "not_found");
  res.json({ planId, items: planRequirements(planId), types: dcList(), canEdit: dcCanManage(user(res)) });
});
r.put("/document-catalog/plans/:planId", requirePermission("loan_plans.manage"), express.json({ limit: "32kb" }), (req, res) => {
  if (!gate(res)) return; if (!dcCanManage(user(res))) return fail(res, 403, "forbidden");
  const out = setPlanRequirements(Number(req.params.planId), req.body?.items, user(res).id);
  if (!out.ok) return fail(res, out.status, out.error);
  res.json({ planId: Number(req.params.planId), items: out.value });
});
export default r;
