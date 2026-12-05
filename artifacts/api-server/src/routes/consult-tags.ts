/**
 * t1006 «برچسب‌های مشاوره» routes (lib/consult-tags.ts), behind requireApiAuth under /api.
 * flag.consult_tags_v1 OFF (default) → /consult-tags/me answers {enabled:false}; every other route falls through with next("router") (404), no schema, nothing read.
 * Tag definitions: admin + sales manager only. Listing active tags: any signed-in staff. Customer tags: FSD-36 write scope (missing level = own).
 * User 29 is never served. No message is sent from here: «ارسال پیام بعد از مشاوره» is POST /bale-bot/customers/:cid/consult-message (existing Bale queue).
 */
import { Router, type IRouter, type NextFunction, type Request, type Response } from "express";
import type { AuthUser } from "../lib/auth";
import { SMC_SCOPE_NEVER_USER } from "../lib/smc-access-scope";
import {
  ConsultTagError, CONSULT_TAGS_FLAG, ERR_FA, LABEL_MAX, PER_CUSTOMER_MAX, ACTIVE_TAGS_MAX, addCustomerTag, canReadCustomerTags, canWriteCustomerTags, consultTagsOn, createTag,
  customerHasBaleChat, customerIdForInboxTagging, customerSendChannel, customerTags, deleteTag, ensureConsultTagsSchema, isManager, lastConsultSend, listTags, removeCustomerTag, reorderTags, setCustomerTags, updateTag,
} from "../lib/consult-tags";
import { paidRouteAvailable } from "../lib/bale-bot";
import { baleShOn, baleShReady } from "../lib/bale-sh-messages";
import { sabOn, sabQuickMessages } from "../lib/sales-admin-bale";


const router: IRouter = Router();
const user = (res: Response) => res.locals.authUser as AuthUser | undefined;
const fail = (res: Response, status: number, error: string, message?: string) => { if (!res.headersSent) res.status(status).json({ error, message: message ?? ERR_FA[error] ?? "درخواست انجام نشد." }); };
const num = (v: unknown) => { const n = Number(v); return Number.isSafeInteger(n) && n > 0 ? n : 0; };
const wrap = (fn: (u: AuthUser, req: Request, res: Response) => void) => (req: Request, res: Response) => {
  try { fn(user(res)!, req, res); }
  catch (e) { if (e instanceof ConsultTagError) return fail(res, e.status, e.code, e.messageFa); throw e; }
};

router.get("/consult-tags/me", (_req, res) => {
  const u = user(res); if (!u) return fail(res, 401, "unauthorized", "وارد شوید.");
  const enabled = consultTagsOn() && Number(u.id) !== SMC_SCOPE_NEVER_USER;
  res.json({ enabled, flag: CONSULT_TAGS_FLAG, canManage: enabled && isManager(u), paidAvailable: enabled && paidRouteAvailable(), limits: { labelMax: LABEL_MAX, perCustomerMax: PER_CUSTOMER_MAX, activeTagsMax: ACTIVE_TAGS_MAX } });
});

router.use("/consult-tags", (_req: Request, res: Response, next: NextFunction) => {
  if (!consultTagsOn()) return next("router");
  const u = user(res); if (!u) return fail(res, 401, "unauthorized", "وارد شوید.");
  if (Number(u.id) === SMC_SCOPE_NEVER_USER) return fail(res, 403, "forbidden", "دسترسی ندارید.");
  ensureConsultTagsSchema();
  next();
});
const mgr = (u: AuthUser, res: Response): boolean => { if (!isManager(u)) { fail(res, 403, "forbidden"); return false; } return true; };

/* ---- tag definitions ---- */
router.get("/consult-tags", wrap((u, req, res) => {
  const all = req.query.includeInactive === "1" || req.query.all === "1";
  if (all && !isManager(u)) return fail(res, 403, "forbidden");
  res.json({ tags: listTags({ includeInactive: all }), canManage: isManager(u) });
}));
router.post("/consult-tags", wrap((u, req, res) => { if (!mgr(u, res)) return; res.status(201).json({ tag: createTag(u, req.body ?? {}) }); }));
router.post("/consult-tags/reorder", wrap((u, req, res) => { if (!mgr(u, res)) return; res.json({ tags: reorderTags(u, req.body?.ids) }); }));
router.patch("/consult-tags/:id", wrap((u, req, res) => { if (!mgr(u, res)) return; const id = num(req.params.id); if (!id) return fail(res, 404, "not_found"); res.json({ tag: updateTag(u, id, req.body ?? {}) }); }));
router.delete("/consult-tags/:id", wrap((u, req, res) => { if (!mgr(u, res)) return; const id = num(req.params.id); if (!id) return fail(res, 404, "not_found"); res.json(deleteTag(id)); }));

/* ---- ready messages for the consult send step (filtered by channel; sms uses bodySms when set) ---- */
router.get("/consult-tags/templates", wrap((u, req, res) => {
  const ch = String(req.query.channel ?? "") === "sms" ? "sms" : "bale";
  const cid = num(req.query.customerId);
  const ready = baleShOn() ? baleShReady(cid || null) : { items: [] as ReturnType<typeof baleShReady>["items"] };
  const hiddenBaleOnly = ch === "sms" ? ready.items.filter((it) => (it.channel ?? "both") === "bale").length : 0;
  const items = ready.items
    .filter((it) => { const c = it.channel ?? "both"; return ch === "sms" ? c === "sms" || c === "both" : c === "bale" || c === "both"; })
    .map((it) => ({ ...it, body: ch === "sms" && it.bodySms ? it.bodySms : it.body }));
  res.json({ channel: ch, items, hiddenBaleOnly, quick: sabOn() ? sabQuickMessages().map((q) => ({ id: q.id, title: q.title, body: q.body, channel: "bale" as const })) : [] });
}));

/* ---- tags on a customer (write = FSD-36 scope) ---- */
router.get("/consult-tags/customers/:customerId", wrap((u, req, res) => {
  const cid = num(req.params.customerId); if (!cid || !canReadCustomerTags(u, cid)) return fail(res, 404, "customer_not_found");
  const ch = customerSendChannel(cid);
  res.json({ customerId: cid, tags: customerTags(cid), canEdit: canWriteCustomerTags(u, cid), hasBaleChat: customerHasBaleChat(cid), channel: ch, paidAvailable: paidRouteAvailable(), lastSend: lastConsultSend(cid) ?? null });
}));
router.put("/consult-tags/customers/:customerId", wrap((u, req, res) => {
  const cid = num(req.params.customerId); if (!cid) return fail(res, 404, "customer_not_found");
  res.json({ customerId: cid, tags: setCustomerTags(u, cid, req.body?.tagIds), canEdit: true });
}));
router.post("/consult-tags/customers/:customerId/tags", wrap((u, req, res) => {
  const cid = num(req.params.customerId); if (!cid) return fail(res, 404, "customer_not_found");
  res.json({ customerId: cid, tags: addCustomerTag(u, cid, Number(req.body?.tagId)), canEdit: true });
}));
router.delete("/consult-tags/customers/:customerId/tags/:tagId", wrap((u, req, res) => {
  const cid = num(req.params.customerId); if (!cid) return fail(res, 404, "customer_not_found");
  res.json({ customerId: cid, tags: removeCustomerTag(u, cid, Number(req.params.tagId)), canEdit: true });
}));

/* ---- t1008: tagging from the Bale inbox. Permission = can *see* the chat (existing inbox rules), even when FSD-36 would deny a customer-page write.
 * Grants no other write. Unlinked chats → 404 not_linked. User 29 is already refused by the /consult-tags middleware. */
const inboxWrite = { skipWriteCheck: true as const };
router.get("/consult-tags/chats/:chatId", wrap((u, req, res) => {
  const chatId = num(req.params.chatId); if (!chatId) return fail(res, 404, "not_found");
  const cid = customerIdForInboxTagging(u, chatId);
  res.json({ chatId, customerId: cid, tags: customerTags(cid), canEdit: true, via: "inbox" });
}));
router.put("/consult-tags/chats/:chatId", wrap((u, req, res) => {
  const chatId = num(req.params.chatId); if (!chatId) return fail(res, 404, "not_found");
  const cid = customerIdForInboxTagging(u, chatId);
  res.json({ chatId, customerId: cid, tags: setCustomerTags(u, cid, req.body?.tagIds, inboxWrite), canEdit: true, via: "inbox" });
}));
router.post("/consult-tags/chats/:chatId/tags", wrap((u, req, res) => {
  const chatId = num(req.params.chatId); if (!chatId) return fail(res, 404, "not_found");
  const cid = customerIdForInboxTagging(u, chatId);
  res.json({ chatId, customerId: cid, tags: addCustomerTag(u, cid, Number(req.body?.tagId), inboxWrite), canEdit: true, via: "inbox" });
}));
router.delete("/consult-tags/chats/:chatId/tags/:tagId", wrap((u, req, res) => {
  const chatId = num(req.params.chatId); if (!chatId) return fail(res, 404, "not_found");
  const cid = customerIdForInboxTagging(u, chatId);
  res.json({ chatId, customerId: cid, tags: removeCustomerTag(u, cid, Number(req.params.tagId), inboxWrite), canEdit: true, via: "inbox" });
}));

export default router;
