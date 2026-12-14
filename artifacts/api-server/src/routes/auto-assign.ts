/**
 * t1172 «ارسال خودکار مشتری» admin API (flag.auto_assign_rules_v1, absent/OFF → falls through = 404).
 * Admin only: users.role='admin' (active, never user 29). Sales managers, leads and experts get 403.
 *   GET    /sales-admin/auto-assign                 state (global switch, rules + sentences, options, recent log)
 *   PUT    /sales-admin/auto-assign/global          { enabled }
 *   POST   /sales-admin/auto-assign/rules           rule body → created (new rules go to the end)
 *   PUT    /sales-admin/auto-assign/rules/:id       rule body
 *   PUT    /sales-admin/auto-assign/rules/:id/enabled { enabled }
 *   DELETE /sales-admin/auto-assign/rules/:id       soft delete (kept for the history)
 *   PUT    /sales-admin/auto-assign/order           { ids: [...] } top = checked first
 *   POST   /sales-admin/auto-assign/test            { event, priority, ownerSalespersonId, registrationSource, creditRank, rule? } dry run, nothing written
 */
import { Router, type IRouter, type NextFunction, type Request, type Response } from "express";
import { getAuthenticatedUser, type AuthUser } from "../lib/auth";
import { queryRow } from "../lib/crm-db";
import {
  AA_EVENTS, AA_NEVER_USER, aaCreateRule, aaDecide, aaDeleteRule, aaFlagOn, aaGetRule, aaReorder, aaRuleSentence, aaSetGlobal, aaSetRuleEnabled,
  aaState, aaUpdateRule, aaValidateRule, ensureAutoAssignSchema, type AaEvent, type AaRule,
} from "../lib/auto-assign-rules";

const router: IRouter = Router();
const P = "/sales-admin/auto-assign";
const me = (res: Response) => res.locals.authUser as AuthUser;
const fail = (res: Response, status: number, error: string, message?: string) => void res.status(status).json({ error, ...(message ? { message } : {}) });
const idOf = (v: unknown) => { const n = Number(v); return Number.isSafeInteger(n) && n > 0 ? n : null; };

export function aaIsAdmin(u: AuthUser | null | undefined): boolean {
  if (!u || Number(u.id) === AA_NEVER_USER || u.active === false) return false;
  const dbRole = queryRow<{ role: string }>("SELECT role FROM users WHERE id=? AND active=1", [u.id])?.role;
  return dbRole === "admin";
}

router.use((req: Request, res: Response, next: NextFunction) => {
  if (req.path !== P && !req.path.startsWith(P + "/")) return next("router");
  if (!aaFlagOn()) return next("router");
  res.setHeader("Cache-Control", "private, no-store");
  const u = (res.locals.authUser as AuthUser | undefined) ?? getAuthenticatedUser(req);
  if (!u) return fail(res, 401, "unauthenticated");
  res.locals.authUser = u;
  if (!aaIsAdmin(u)) return fail(res, 403, "aa_forbidden", "تنظیم ارسال خودکار مشتری فقط برای ادمین است.");
  try { ensureAutoAssignSchema(); } catch { return fail(res, 500, "schema_failed", "صفحه باز نشد."); }
  next();
});

router.get(P, (_req, res) => { res.json(aaState()); });

router.put(P + "/global", (req, res) => {
  const enabled = req.body?.enabled;
  if (typeof enabled !== "boolean") return fail(res, 422, "invalid", "روشن یا خاموش را انتخاب کنید.");
  const r = aaSetGlobal(Number(me(res).id), enabled);
  res.json({ ok: true, changed: r.changed, message: r.changed ? (enabled ? "ارسال خودکار مشتری روشن شد. در تاریخچه ثبت شد." : "ارسال خودکار مشتری خاموش شد. در تاریخچه ثبت شد.") : "تغییری نبود.", state: aaState() });
});

router.post(P + "/rules", (req, res) => {
  const v = aaValidateRule(req.body);
  if (!v.ok) return void res.status(422).json({ error: "invalid", field: v.field, message: v.message });
  const rule = aaCreateRule(Number(me(res).id), v.rule);
  res.status(201).json({ ok: true, rule, message: "قانون ذخیره شد. در تاریخچه ثبت شد.", state: aaState() });
});

router.put(P + "/rules/:id/enabled", (req, res) => {
  const id = idOf(req.params.id); const enabled = req.body?.enabled;
  if (!id) return fail(res, 404, "not_found");
  if (typeof enabled !== "boolean") return fail(res, 422, "invalid", "روشن یا خاموش را انتخاب کنید.");
  const rule = aaSetRuleEnabled(Number(me(res).id), id, enabled);
  if (!rule) return fail(res, 404, "not_found", "این قانون پیدا نشد.");
  res.json({ ok: true, rule, message: enabled ? "قانون روشن شد." : "قانون خاموش شد.", state: aaState() });
});

router.put(P + "/rules/:id", (req, res) => {
  const id = idOf(req.params.id);
  if (!id || !aaGetRule(id)) return fail(res, 404, "not_found", "این قانون پیدا نشد.");
  const v = aaValidateRule(req.body);
  if (!v.ok) return void res.status(422).json({ error: "invalid", field: v.field, message: v.message });
  const rule = aaUpdateRule(Number(me(res).id), id, v.rule);
  res.json({ ok: true, rule, message: "قانون ویرایش شد. در تاریخچه ثبت شد.", state: aaState() });
});

router.delete(P + "/rules/:id", (req, res) => {
  const id = idOf(req.params.id);
  if (!id || !aaDeleteRule(Number(me(res).id), id)) return fail(res, 404, "not_found", "این قانون پیدا نشد.");
  res.json({ ok: true, message: "قانون حذف شد. در تاریخچه ثبت شد.", state: aaState() });
});

router.put(P + "/order", (req, res) => {
  const r = aaReorder(Number(me(res).id), req.body?.ids);
  if (!r.ok) return fail(res, 409, "order_changed", r.message);
  res.json({ ok: true, message: "ترتیب ذخیره شد.", state: aaState() });
});

/** Dry run («آزمایش با یک مشتری نمونه»): nothing is written, no counter moves. With body.rule, only that draft rule is tried (even if the switch is OFF). */
router.post(P + "/test", (req, res) => {
  const b = (req.body ?? {}) as Record<string, unknown>;
  const event = (AA_EVENTS as readonly string[]).includes(String(b.event)) ? (b.event as AaEvent) : "priority_1";
  const pri = b.priority === "none" || b.priority == null ? null : Number(b.priority);
  const ctx = { event, priority: pri === 1 || pri === 2 || pri === 3 ? pri : null, ownerSalespersonId: idOf(b.ownerSalespersonId),
    registrationSource: typeof b.registrationSource === "string" ? b.registrationSource : null, creditRank: typeof b.creditRank === "string" ? b.creditRank : null };
  let rules: AaRule[] | undefined; let globalOn: boolean | undefined;
  if (b.rule) {
    const v = aaValidateRule({ ...(b.rule as object), enabled: true });
    if (!v.ok) return void res.status(422).json({ error: "invalid", field: v.field, message: v.message });
    rules = [{ ...v.rule, id: 0, sortOrder: 0, createdAt: "", updatedAt: "" }]; globalOn = true;
  }
  const d = aaDecide(ctx, { commit: false, rules, globalOn });
  res.json({ ok: true, decision: { kind: d.kind, toSalespersonId: d.kind === "assign" ? d.toSalespersonId : null, ruleName: d.rule?.name ?? null, reasonFa: d.reasonFa },
    ...(rules ? { sentence: aaRuleSentence(rules[0]!) } : {}) });
});

export default router;
