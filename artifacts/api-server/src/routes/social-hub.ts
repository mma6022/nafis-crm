/**
 * social-hub v1.1 routes. flag.social_hub_v1 / flag.social_hub_phone_attach_v1 OFF → /social-hub/me {enabled:false} and every other
 * /social-hub route 404 with no schema created.
 * Send/connect/redirect live in social-hub-send.ts and stay no-ops (no network) while their flags are OFF.
 */
import express, { Router, type IRouter, type NextFunction, type Request, type Response } from "express";
import {
  shBuildRedirectPreview, shConnectView, shIsSuperAdmin, shParseCount, shRedirectCampaignDone, shRedirectDisabledReason, shRedirectReadyForStart, shRedirectStatus,
  shRetrySend, shDisconnectUnified, shSaveConnectToken, shStartRedirect, shStopRedirect, shTestConnectToken, shTestSavedToken,
} from "../lib/social-hub-send";
import { execute, queryRow } from "../lib/crm-db";
import { BB_PAID_CAP_KEY, bbLog, paidStatus, savePaidKey } from "../lib/bale-bot";
import {
  CsError, csAcceptSuggestion, csAssertCustomersInScope, csBackfill, csCancelLogin, csClearMap, csDisconnect, csDismissSuggestion, csFlagOn, csSalesManagerTeams, csSaveSettings, csStartLogin, csStatus,
  csSubmitCode, csSubmitPassword, csSuggestions, csTeamLookup, csTeamStatus,
} from "../lib/bale-contact-sync";
import { isSalesManagerUser } from "../lib/sales-manager";
import { requireAuth, getAuthenticatedUser, type AuthUser } from "../lib/auth";
import { elCustomerAccess, elFlagOn, elTarget } from "../lib/expert-lockdown";
import { smcCanViewCustomer, smcCanEditCustomer } from "../lib/smc-access-scope";
import { addCustomerPhone } from "../lib/customer-phones";
import { s132bLinkToCustomer } from "../lib/simotel132b";
import {
  ShError, ensureSocialHubSchema, shAccess, shAddBot, shAddDoc, shArchiveBot, shArchiveDoc, shArchiveMessage, shAttachPhone, shBots, shCanSeeCustomer,
  shCreateMessage, shDocFile, shDocs, shIsManager, shIsStaff, shMarkMigrated, shUndoMigrated, shMe, shMessages, shOn, shPhoneOn, shPhoneSearch, shPlans,
  shSaveAccess, shUpdateBot, shSend, shSendRedirectOnce, shSetRedirectAuto, shSetRedirectText, shTodayBox, shUpdateDoc, shUpdateMessage,
  SH_DOC_MAX_BYTES,
} from "../lib/social-hub";

const router: IRouter = Router();
const fail = (res: Response, status: number, error: string, message?: string, extra: Record<string, unknown> = {}) => res.status(status).json({ error, ...(message ? { message } : {}), ...extra });
function user(req: Request, res: Response, next: NextFunction) {
  const u = (res.locals.authUser as AuthUser | undefined) ?? getAuthenticatedUser(req);
  if (!u) { fail(res, 401, "unauthenticated"); return; }
  res.locals.authUser = u; res.setHeader("Cache-Control", "private, no-store"); next();
}
const me = (res: Response) => res.locals.authUser as AuthUser;
const hubOn = (_q: Request, res: Response, next: NextFunction) => { if (!shOn()) { fail(res, 404, "not_found"); return; } ensureSocialHubSchema(); next(); };
const phoneOn = (_q: Request, res: Response, next: NextFunction) => { if (!shPhoneOn()) { fail(res, 404, "not_found"); return; } next(); };
const mgr = (_q: Request, res: Response, next: NextFunction) => { if (!shIsManager(me(res))) { fail(res, 403, "forbidden", "این صفحه فقط برای مدیر فروش و مدیر سیستم است."); return; } next(); };
const staff = (_q: Request, res: Response, next: NextFunction) => { if (!shIsStaff(me(res))) { fail(res, 403, "forbidden"); return; } next(); };
const id = (v: unknown) => { const n = Number(v); return Number.isSafeInteger(n) && n > 0 ? n : 0; };
function run(res: Response, fn: () => unknown, status = 200) {
  try { res.status(status).json(fn()); }
  catch (e) { if (e instanceof ShError) { fail(res, e.status, e.code, e.message, e.extra); return; } console.error("[social-hub]", (e as Error)?.message); fail(res, 500, "unknown", "انجام نشد؛ دوباره امتحان کنید."); }
}
function runAsync(res: Response, fn: () => Promise<unknown>, status = 200) {
  void fn().then((v) => res.status(status).json(v)).catch((e) => {
    if (e instanceof ShError) { fail(res, e.status, e.code, e.message, e.extra); return; }
    console.error("[social-hub]", (e as Error)?.message); fail(res, 500, "unknown", "انجام نشد؛ دوباره امتحان کنید.");
  });
}
const superAdm = (_q: Request, res: Response, next: NextFunction) => { if (!shIsSuperAdmin(me(res))) { fail(res, 403, "forbidden", "ارسال پیام انتقال فقط برای مدیر سیستم است."); return; } next(); };

const lockdown = (u: AuthUser, cid: number) => Boolean(elFlagOn() && elTarget(u) && elCustomerAccess(u, cid));

router.get("/social-hub/me", requireAuth, user, (_req, res) => { res.json(shMe(me(res))); });

/* -- page (manager) -- */
router.get("/social-hub/plans", requireAuth, user, hubOn, staff, (_q, res) => run(res, () => ({ plans: shPlans() })));
function botsBody(res: Response) {
  const d = shRedirectCampaignDone();
  const connect = shConnectView();
  const body = { ...shBots(), connect, isSuperAdmin: shIsSuperAdmin(me(res)), contactSync: csCanSee(me(res)) && csFlagOn(), contactSyncViewer: shIsSuperAdmin(me(res)) ? "super" : isSalesManagerUser(me(res)) ? "team" : null, redirectDone: d.done, redirectDoneAt: d.finishedAt, redirectDisabledReason: shRedirectDisabledReason() };
  body.bots = body.bots.map((b) => (b.unified && b.network === "bale"
    ? { ...b, status: connect.status, handle: connect.username }
    : b));
  return body;
}
router.get("/social-hub/bots", requireAuth, user, hubOn, mgr, (_q, res) => run(res, () => botsBody(res)));
router.post("/social-hub/bots", requireAuth, user, hubOn, mgr, express.json({ limit: "8kb" }), (req, res) => run(res, () => shAddBot(me(res), req.body), 201));
router.patch("/social-hub/bots/:id", requireAuth, user, hubOn, mgr, express.json({ limit: "4kb" }), (req, res) => run(res, () => { shUpdateBot(me(res), id(req.params.id), req.body); return botsBody(res); }));
/** t945u «حذف ربات»: the unified Bale bot → disconnect (key wiped); any other bot row → archived. */
router.delete("/social-hub/bots/:id", requireAuth, user, hubOn, mgr, (req, res) => run(res, () => {
  const botId = id(req.params.id);
  const row = queryRow<{ unified: number }>("SELECT unified FROM sh_bots WHERE id=? AND archived_at IS NULL", [botId]);
  if (!row) throw new ShError(404, "not_found", "این ربات پیدا نشد.");
  if (Number(row.unified) === 1) shDisconnectUnified(me(res)); else shArchiveBot(me(res), botId);
  return botsBody(res);
}));
router.post("/social-hub/bots/test", requireAuth, user, hubOn, mgr, express.json({ limit: "4kb" }), (req, res) => runAsync(res, () => shTestConnectToken(me(res), req.body?.token)));
router.post("/social-hub/bots/connect", requireAuth, user, hubOn, mgr, express.json({ limit: "4kb" }), (req, res) => runAsync(res, () => shSaveConnectToken(me(res), req.body?.token), 201));
router.post("/social-hub/bots/test-saved", requireAuth, user, hubOn, mgr, (_q, res) => runAsync(res, () => shTestSavedToken()));
router.get("/social-hub/bots/:id/access", requireAuth, user, hubOn, mgr, (req, res) => run(res, () => shAccess(id(req.params.id))));
router.put("/social-hub/bots/:id/access", requireAuth, user, hubOn, mgr, express.json({ limit: "64kb" }), (req, res) => run(res, () => shSaveAccess(me(res), id(req.params.id), req.body?.rows)));
router.put("/social-hub/legacy/:id/redirect", requireAuth, user, hubOn, mgr, express.json({ limit: "2kb" }), (req, res) => run(res, () => ({ legacy: shSetRedirectAuto(me(res), id(req.params.id), Boolean(req.body?.on)) })));
router.post("/social-hub/legacy/:id/send-once", requireAuth, user, hubOn, mgr, (req, res) => run(res, () => shSendRedirectOnce(me(res), id(req.params.id))));
router.post("/social-hub/legacy/:id/migrated", requireAuth, user, hubOn, mgr, (req, res) => run(res, () => ({ legacy: shMarkMigrated(me(res), id(req.params.id)) })));
router.post("/social-hub/legacy/:id/migrated/undo", requireAuth, user, hubOn, mgr, (req, res) => run(res, () => ({ legacy: shUndoMigrated(me(res), id(req.params.id)) })));
router.put("/social-hub/redirect-text", requireAuth, user, hubOn, mgr, express.json({ limit: "16kb" }), (req, res) => run(res, () => ({ text: shSetRedirectText(me(res), req.body?.text) })));
router.get("/social-hub/messages", requireAuth, user, hubOn, mgr, (_q, res) => run(res, () => shMessages()));
router.post("/social-hub/messages", requireAuth, user, hubOn, mgr, express.json({ limit: "32kb" }), (req, res) => run(res, () => ({ message: shCreateMessage(me(res), req.body) }), 201));
router.patch("/social-hub/messages/:id", requireAuth, user, hubOn, mgr, express.json({ limit: "32kb" }), (req, res) => run(res, () => ({ message: shUpdateMessage(me(res), id(req.params.id), req.body) })));
router.delete("/social-hub/messages/:id", requireAuth, user, hubOn, mgr, (req, res) => run(res, () => { shArchiveMessage(me(res), id(req.params.id)); return { ok: true }; }));
router.get("/social-hub/docs", requireAuth, user, hubOn, mgr, (req, res) => run(res, () => ({
  docs: shDocs({ type: typeof req.query.type === "string" ? req.query.type : undefined, planId: req.query.plan === "none" ? 0 : req.query.plan ? id(req.query.plan) || null : null }), maxBytes: SH_DOC_MAX_BYTES })));
router.post("/social-hub/docs", requireAuth, user, hubOn, mgr,
  express.raw({ type: () => true, limit: SH_DOC_MAX_BYTES + 1024 }),
  (req, res) => run(res, () => {
    let meta: any = {}; try { meta = JSON.parse(decodeURIComponent(String(req.headers["x-sh-meta"] ?? "{}"))); } catch { meta = {}; }
    return { doc: shAddDoc(me(res), Buffer.isBuffer(req.body) ? req.body : null, meta) };
  }, 201));
router.patch("/social-hub/docs/:id", requireAuth, user, hubOn, mgr, express.json({ limit: "8kb" }), (req, res) => run(res, () => ({ doc: shUpdateDoc(me(res), id(req.params.id), req.body) })));
router.delete("/social-hub/docs/:id", requireAuth, user, hubOn, mgr, (req, res) => run(res, () => { shArchiveDoc(me(res), id(req.params.id)); return { ok: true }; }));
router.get("/social-hub/docs/:id/file", requireAuth, user, hubOn, staff, (req, res) => {
  const f = shDocFile(id(req.params.id)); if (!f) { fail(res, 404, "not_found"); return; }
  res.setHeader("Content-Type", f.mime); res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Content-Disposition", `inline; filename*=UTF-8''${encodeURIComponent(f.name)}`); res.sendFile(f.path);
});

/* -- today card (any staff with access to that customer) -- */
router.get("/social-hub/customers/:id/today", requireAuth, user, hubOn, staff, (req, res) => {
  const cid = id(req.params.id); const u = me(res);
  if (!cid || (!shCanSeeCustomer(u, cid, lockdown(u, cid)) && !smcCanViewCustomer(u, cid, "customers"))) { fail(res, 404, "not_found"); return; }
  run(res, () => shTodayBox(u, cid));
});

function shCanSend(u: any, cid: number): boolean {
  const edit = smcCanEditCustomer(u, cid, "customers");
  if (edit === false) return false;
  if (edit === true) return true;
  return shCanSeeCustomer(u, cid, lockdown(u, cid));
}
router.post("/social-hub/customers/:id/send", requireAuth, user, hubOn, staff, express.json({ limit: "4kb" }), (req, res) => {
  const cid = id(req.params.id); const u = me(res);
  if (!cid || !shCanSend(u, cid)) { fail(res, 404, "not_found"); return; }
  run(res, () => shSend(u, cid, req.body), 201);
});
router.post("/social-hub/customers/:id/sends/:sendId/retry", requireAuth, user, hubOn, staff, (req, res) => {
  const cid = id(req.params.id); const u = me(res);
  if (!cid || !shCanSend(u, cid)) { fail(res, 404, "not_found"); return; }
  run(res, () => shRetrySend(u, id(req.params.sendId)));
});

router.get("/social-hub/redirect/preview", requireAuth, user, hubOn, superAdm, (_q, res) => run(res, () => shBuildRedirectPreview()));
router.post("/social-hub/redirect/start", requireAuth, user, hubOn, superAdm, express.json({ limit: "4kb" }), (req, res) => runAsync(res, async () => {
  const preview = await shRedirectReadyForStart(me(res));
  const r = shStartRedirect(me(res), { seen: req.body?.seen === true, count: req.body?.count }, preview);
  const { shRedirectTick } = await import("../lib/social-hub-send");
  shRedirectTick();
  return r;
}, 201));
router.post("/social-hub/redirect/stop", requireAuth, user, hubOn, superAdm, (_q, res) => run(res, () => shStopRedirect(me(res))));
router.get("/social-hub/redirect/status", requireAuth, user, hubOn, superAdm, (_q, res) => run(res, () => shRedirectStatus()));
void shParseCount;

/* -- unknown caller → existing customer -- */
/* t1007: paid Bale business send (Safir). Super-admin only. The key is write-only: GET never returns it, only keySaved. */
router.get("/social-hub/paid-send", requireAuth, user, hubOn, superAdm, (_q, res) => run(res, () => paidStatus()));
router.put("/social-hub/paid-send", requireAuth, user, hubOn, superAdm, express.json({ limit: "4kb" }), (req, res) => run(res, () => {
  const b = req.body ?? {};
  if (typeof b.key === "string" || b.clearKey === true) {
    try { savePaidKey(b.clearKey === true ? "" : b.key, me(res).id); }
    catch { throw new ShError(400, "bad_key", "کلید سفیر معتبر نیست (بدون فاصله، دست‌کم ۸ نویسه)."); }
  }
  if (b.dailyCap !== undefined) {
    const n = Number(b.dailyCap);
    if (!Number.isInteger(n) || n < 0 || n > 100000) throw new ShError(400, "bad_cap", "سقف روزانه باید عددی بین ۰ و ۱۰۰۰۰۰ باشد.");
    execute("INSERT INTO call_queue_settings(key,value,updated_by,updated_at) VALUES(?,?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_by=excluded.updated_by, updated_at=excluded.updated_at",
      [BB_PAID_CAP_KEY, String(n), me(res).id, new Date().toISOString()]);
    bbLog({ userId: me(res).id, action: "paid.cap", outcome: "saved", detail: { cap: n } });
  }
  return paidStatus();
}));
/* t1036u: «همگام‌سازی دفترچه‌ی بله» (flag.bale_contact_sync_v1, default OFF → 404). Super-admin only. Codes / 2FA passwords are only relayed to the
 * local sidecar (never stored, never logged); GET status returns counts and a masked account tail, never phones, ids or tokens. Nothing here sends a message. */
const csOn = (_q: Request, res: Response, next: NextFunction) => { if (!csFlagOn()) { fail(res, 404, "not_found"); return; } next(); };
function csRun(res: Response, fn: () => Promise<unknown> | unknown) {
  void Promise.resolve().then(fn).then((v) => res.json(v)).catch((e) => {
    if (e instanceof CsError) { fail(res, e.http, e.code, e.message); return; }
    console.error("[contact-sync]", (e as Error)?.message); fail(res, 500, "unknown", "انجام نشد؛ دوباره امتحان کنید.");
  });
}
const csJson = express.json({ limit: "2kb" });
/* t1063: the sales manager («مدیر فروش») may SEE the wizard and run the lookup for their own team(s) only. Everything else stays super-admin only (server-enforced). */
const csCanSee = (u: AuthUser) => shIsSuperAdmin(u) || isSalesManagerUser(u);
const csViewer = (_q: Request, res: Response, next: NextFunction) => { if (!csCanSee(me(res))) { fail(res, 403, "forbidden", "این بخش فقط برای مدیر سیستم و مدیر فروش است."); return; } next(); };
const csTeamScope = (u: AuthUser) => csSalesManagerTeams(u);
router.get("/social-hub/contact-sync", requireAuth, user, hubOn, csViewer, csOn, (_q, res) => csRun(res, () => {
  if (shIsSuperAdmin(me(res))) return { ...csStatus(), viewer: "super", canManageAccount: true, canFullImport: true };
  const t = csTeamScope(me(res));
  return csTeamStatus(t.teamIds, t.salespersonIds);
}));
router.post("/social-hub/contact-sync/team-lookup", requireAuth, user, hubOn, csViewer, csOn, csJson, (req, res) => csRun(res, async () => {
  const u = me(res);
  let sps: number[]; let teams: number[];
  if (shIsSuperAdmin(u)) { sps = []; teams = []; throw new CsError("super_admin_use_import", 403, "برای مدیر سیستم از «واردکردن شماره‌ها» استفاده کنید."); }
  ({ salespersonIds: sps, teamIds: teams } = csTeamScope(u));
  if (!sps.length) throw new CsError("no_team_scope", 403, "تیمی برای این حساب مشخص نشده است.");
  const raw = req.body?.customerIds;
  let ids: number[] | undefined;
  if (raw !== undefined) {
    if (!Array.isArray(raw) || raw.length > 500) throw new CsError("bad_request", 400, "درخواست نامعتبر است.");
    ids = raw.map(Number);
    if (ids.some((n) => !Number.isSafeInteger(n) || n <= 0)) throw new CsError("bad_request", 400, "درخواست نامعتبر است.");
    csAssertCustomersInScope(sps, ids);
  }
  const result = await csTeamLookup(u.id, sps, ids);
  return { result, status: csTeamStatus(teams, sps) };
}));
router.put("/social-hub/contact-sync/settings", requireAuth, user, hubOn, superAdm, csOn, csJson, (req, res) => csRun(res, () => {
  const b = req.body ?? {}; csSaveSettings(me(res).id, { importEnabled: typeof b.importEnabled === "boolean" ? b.importEnabled : undefined, batchSize: b.batchSize, intervalS: b.intervalS, dailyCap: b.dailyCap, maxTotal: b.maxTotal });
  return csStatus();
}));
router.post("/social-hub/contact-sync/login/start", requireAuth, user, hubOn, superAdm, csOn, csJson, (req, res) => csRun(res, async () => { await csStartLogin(me(res).id, String(req.body?.phone ?? "")); return csStatus(); }));
router.post("/social-hub/contact-sync/login/code", requireAuth, user, hubOn, superAdm, csOn, csJson, (req, res) => csRun(res, async () => { await csSubmitCode(me(res).id, String(req.body?.code ?? "")); return csStatus(); }));
router.post("/social-hub/contact-sync/login/password", requireAuth, user, hubOn, superAdm, csOn, csJson, (req, res) => csRun(res, async () => { await csSubmitPassword(me(res).id, String(req.body?.password ?? "")); return csStatus(); }));
router.post("/social-hub/contact-sync/login/cancel", requireAuth, user, hubOn, superAdm, csOn, (_q, res) => csRun(res, async () => { await csCancelLogin(); return csStatus(); }));
router.post("/social-hub/contact-sync/disconnect", requireAuth, user, hubOn, superAdm, csOn, (_q, res) => csRun(res, async () => { await csDisconnect(me(res).id); return csStatus(); }));
router.post("/social-hub/contact-sync/rematch", requireAuth, user, hubOn, superAdm, csOn, (_q, res) => csRun(res, () => ({ result: csBackfill(), status: csStatus() })));
router.post("/social-hub/contact-sync/clear-map", requireAuth, user, hubOn, superAdm, csOn, csJson, (req, res) => csRun(res, () => {
  if (req.body?.confirm !== true) throw new CsError("confirm_needed", 400, "تأیید لازم است.");
  csClearMap(me(res).id); return csStatus();
}));
router.get("/social-hub/contact-sync/suggestions", requireAuth, user, hubOn, superAdm, csOn, (_q, res) => csRun(res, () => ({ rows: csSuggestions() })));
router.post("/social-hub/contact-sync/suggestions/:id/link", requireAuth, user, hubOn, superAdm, csOn, csJson, (req, res) => csRun(res, () => {
  csAcceptSuggestion(me(res).id, id(req.params.id), Number(req.body?.customerId));
  return { rows: csSuggestions(), status: csStatus() };
}));
router.post("/social-hub/contact-sync/suggestions/:id/dismiss", requireAuth, user, hubOn, superAdm, csOn, (req, res) => csRun(res, () => {
  csDismissSuggestion(me(res).id, id(req.params.id));
  return { rows: csSuggestions(), status: csStatus() };
}));
router.get("/social-hub/phone-attach/search", requireAuth, user, phoneOn, staff, (req, res) => run(res, () => ({ rows: shPhoneSearch(me(res), req.query.q) })));
router.post("/social-hub/phone-attach", requireAuth, user, phoneOn, staff, express.json({ limit: "2kb" }), (req, res) => {
  const u = me(res); if (!u.permissions.includes("customers.update")) { fail(res, 403, "forbidden"); return; }
  const r = shAttachPhone(u, id(req.body?.customerId), req.body?.phone, { callEventId: id(req.body?.callEventId) || null, logCall: req.body?.logCall !== false },
    { add: (uu, cid, ph) => addCustomerPhone(uu, cid, ph, null), link: (uu, ev, cid) => s132bLinkToCustomer(uu, ev, cid) });
  if (!r.ok) { fail(res, r.status, r.error, r.message, r.customer ? { customer: r.customer } : {}); return; }
  res.status(201).json(r);
});

export default router;
