/**
 * t1122 «ارسال پیام انبوه از ربات اصلی بله» (flag.bale_broadcast_v1, default OFF) + «تیک وضعیت پیام» (flag.bale_seen_ticks_v1, default OFF).
 * OFF → GET /bale/broadcast/me and /bale/ticks/me answer enabled:false (no table read or created); every other route 404.
 * Permission bale.broadcast.send (view implied) — only the main admin by default; granted to roles in bale_broadcast_grants.
 * Users without it get 403 on every route and never see the button (the UI reads canSend from /me).
 */
import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import multer from "multer";
import { requireAuth, getAuthenticatedUser, type AuthUser } from "../lib/auth";
import { buildXlsx } from "../lib/customer-segments-xlsx";
import * as B from "../lib/bale-broadcast";

const router: IRouter = Router();
const xlsUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: B.BBC_LIMITS.excelBytes, files: 1, fields: 4 } });
const attUpload = multer({ storage: multer.memoryStorage(), limits: { fileSize: B.BBC_LIMITS.fileBytes, files: 1, fields: 4 } });
const U = (res: Response) => res.locals.authUser as AuthUser;
const fail = (res: Response, status: number, error: string, message?: string) => { res.status(status).json({ error, ...(message ? { message } : {}) }); };
const num = (v: unknown) => { const n = Number(v); return Number.isSafeInteger(n) && n > 0 ? n : null; };

function on(req: Request, res: Response, next: NextFunction) {
  if (!B.bcOn()) return fail(res, 404, "not_found");
  const u = (res.locals.authUser as AuthUser | undefined) ?? getAuthenticatedUser(req);
  if (!u) return fail(res, 401, "Unauthorized");
  res.locals.authUser = u; B.ensureBroadcastSchema(); next();
}
const can = (perm: string) => (req: Request, res: Response, next: NextFunction) => {
  if (!B.bcCan(U(res), perm as any)) return fail(res, 403, "forbidden", "دسترسی ارسال پیام انبوه ندارید.");
  next();
};
const send = can(B.BBC_PERM_SEND), view = can(B.BBC_PERM_VIEW);
const admin = (_req: Request, res: Response, next: NextFunction) => { if (!B.bcIsMainAdmin(U(res))) return fail(res, 403, "forbidden", "فقط مدیر اصلی."); next(); };
const wrap = (fn: (req: Request, res: Response) => unknown) => async (req: Request, res: Response) => {
  try { const out = await fn(req, res); if (out !== undefined && !res.headersSent) res.json(out); }
  catch (e) {
    if (e instanceof B.BcError) return fail(res, e.status, e.code, e.fa);
    if ((e as any)?.code === "LIMIT_FILE_SIZE") return fail(res, 413, "too_big", "حجم فایل بیشتر از حد مجاز است.");
    console.error("[bale-broadcast]", (e as Error)?.message); fail(res, 500, "error", "خطای داخلی.");
  }
};
const camp = (req: Request) => { const id = num(req.params.id); const c = id ? B.campaignById(id) : null; if (!c) throw new B.BcError(404, "not_found", "کمپین پیدا نشد."); return c; };

router.get("/bale/broadcast/me", requireAuth, (_req, res) => {
  const u = U(res); const enabled = B.bcOn();
  if (!enabled) { res.json({ enabled: false, flag: B.BBC_FLAG, canSend: false, canView: false, isMainAdmin: false }); return; }
  B.ensureBroadcastSchema();
  const own = B.bcCan(u, B.BBC_PERM_SEND) ? B.ownBaleChat(u) : null;
  res.json({ enabled, flag: B.BBC_FLAG, canSend: B.bcCan(u, B.BBC_PERM_SEND), canView: B.bcCan(u, B.BBC_PERM_VIEW), isMainAdmin: B.bcIsMainAdmin(u),
    permission: B.BBC_PERM_SEND, rate: B.bcRate(), ticks: B.BBC_TICKS_MODE, testSendAvailable: !!own, limits: B.BBC_LIMITS, optOutLine: B.BBC_OPTOUT_LINE });
});
router.get("/bale/ticks/me", requireAuth, (_req, res) => { res.json({ enabled: B.bcTicksOn(), flag: B.BBC_TICKS_FLAG, mode: B.BBC_TICKS_MODE }); });
router.get("/bale/ticks/chats", requireAuth, (req, res) => {
  if (!B.bcTicksOn()) return fail(res, 404, "not_found");
  const ids = String(req.query.ids ?? "").split(",").map(Number).filter((n) => Number.isSafeInteger(n) && n > 0);
  res.json({ mode: B.BBC_TICKS_MODE, chats: B.lastOutStatus(ids) });
});

router.get("/bale/broadcast/overview", requireAuth, on, view, wrap(() => B.botOverview()));
router.get("/bale/broadcast/filter-options", requireAuth, on, send, wrap(() => B.filterOptions()));
router.get("/bale/broadcast/reports", requireAuth, on, send, wrap((_q, res) => ({ reports: B.reportsFor(U(res)) })));
router.post("/bale/broadcast/reports", requireAuth, on, send, wrap((req, res) => ({ id: B.saveReport(U(res), req.body?.name, req.body?.filter ?? {}) })));
router.get("/bale/broadcast/template.xlsx", requireAuth, on, send, (_req, res) => {
  const buf = buildXlsx(["موبایل", "نام", "نام خانوادگی", "کد مشتری"], [["09121234567", "علی", "رضایی", "1001"]]);
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", `attachment; filename="bale-broadcast-template.xlsx"`); res.send(buf);
});
router.post("/bale/broadcast/uploads", requireAuth, on, send, xlsUpload.single("file"), wrap(async (req, res) => {
  const f = req.file; if (!f) throw new B.BcError(400, "no_file", "فایلی انتخاب نشده است.");
  return B.acceptUpload(U(res).id, Buffer.from(f.originalname, "latin1").toString("utf8"), f.buffer);
}));
/** Map columns → audience preview (Excel). The rows are kept on the draft (source_ref) until confirm, then dropped. */
router.post("/bale/broadcast/uploads/:uploadId/map", requireAuth, on, send, wrap((req, res) => {
  const m = B.mapUpload(U(res).id, String(req.params.uploadId), req.body ?? {});
  const ref = { fileName: m.fileName, size: m.size, rows: m.rows };
  return { source: ref, preview: B.audiencePreview(U(res), "excel", ref) };
}));
router.post("/bale/broadcast/audience", requireAuth, on, send, wrap((req, res) => B.audiencePreview(U(res), String(req.body?.source_type), req.body?.source_ref ?? {})));
router.post("/bale/broadcast/audience/rejected.csv", requireAuth, on, send, wrap((req, res) => {
  const p = B.audiencePreview(U(res), String(req.body?.source_type), req.body?.source_ref ?? {});
  res.setHeader("Content-Type", "text/csv; charset=utf-8"); res.setHeader("Content-Disposition", `attachment; filename="rejected.csv"`);
  res.send(B.rejectedCsv(p.problems)); return undefined;
}));

router.get("/bale/broadcast/campaigns", requireAuth, on, view, wrap((req) => B.listCampaigns(req.query.status ? String(req.query.status) : null)));
router.post("/bale/broadcast/campaigns", requireAuth, on, send, wrap((req, res) => B.campaignView(B.saveDraft(U(res), null, req.body ?? {}))));
router.get("/bale/broadcast/campaigns/:id", requireAuth, on, view, wrap((req) => B.campaignView(camp(req))));
router.patch("/bale/broadcast/campaigns/:id", requireAuth, on, send, wrap((req, res) => B.campaignView(B.saveDraft(U(res), camp(req).id, req.body ?? {}))));
router.post("/bale/broadcast/campaigns/:id/attachment", requireAuth, on, send, attUpload.single("file"), wrap((req, res) => {
  const f = req.file; if (!f) throw new B.BcError(400, "no_file", "فایلی انتخاب نشده است.");
  const kind = String(req.body?.kind) === "image" ? "image" : "file";
  return B.campaignView(B.setAttachment(U(res), camp(req).id, { kind, name: Buffer.from(f.originalname, "latin1").toString("utf8"), mime: f.mimetype, buf: f.buffer }));
}));
router.delete("/bale/broadcast/campaigns/:id/attachment", requireAuth, on, send, wrap((req, res) => B.campaignView(B.setAttachment(U(res), camp(req).id, null))));
router.post("/bale/broadcast/campaigns/:id/test-send", requireAuth, on, send, wrap((req, res) => B.testSend(U(res), camp(req).id)));
router.post("/bale/broadcast/campaigns/:id/confirm", requireAuth, on, send, wrap((req, res) => B.campaignView(B.confirmCampaign(U(res), camp(req).id, req.body ?? {}))));
router.post("/bale/broadcast/campaigns/:id/pause", requireAuth, on, send, wrap((req, res) => B.campaignView(B.pauseCampaign(U(res), camp(req).id))));
router.post("/bale/broadcast/campaigns/:id/resume", requireAuth, on, send, wrap((req, res) => B.campaignView(B.resumeCampaign(U(res), camp(req).id))));
router.post("/bale/broadcast/campaigns/:id/cancel", requireAuth, on, send, wrap((req, res) => B.campaignView(B.cancelCampaign(U(res), camp(req).id))));
router.post("/bale/broadcast/campaigns/:id/reschedule", requireAuth, on, send, wrap((req, res) => B.campaignView(B.rescheduleCampaign(U(res), camp(req).id, String(req.body?.scheduled_at ?? "")))));
router.post("/bale/broadcast/campaigns/:id/retry-failed", requireAuth, on, send, wrap((req, res) => { const r = B.retryFailed(U(res), camp(req).id); return { campaign: B.campaignView(r.campaign), retried: r.retried }; }));
router.get("/bale/broadcast/campaigns/:id/recipients.csv", requireAuth, on, view, wrap((req, res) => {
  const csv = B.recipientsCsv(U(res), camp(req).id);
  res.setHeader("Content-Type", "text/csv; charset=utf-8"); res.setHeader("Content-Disposition", `attachment; filename="campaign-${req.params.id}.csv"`); res.send(csv); return undefined;
}));

router.get("/bale/broadcast/grants", requireAuth, on, admin, wrap(() => ({ roles: B.bcGrantTable(), rate: B.bcRate() })));
router.put("/bale/broadcast/grants", requireAuth, on, admin, wrap((req, res) => {
  B.bcSetRoleGrant(U(res), String(req.body?.role ?? ""), String(req.body?.permission ?? ""), req.body?.on === true);
  return { roles: B.bcGrantTable() };
}));
router.put("/bale/broadcast/rate", requireAuth, on, admin, wrap((req, res) => ({ rate: B.bcSetRate(U(res), Number(req.body?.rate)) })));

// Worker: one settings SELECT per tick while flag.bale_broadcast_v1 is OFF. Same switch as the bot worker (BALE_BOT_WORKER=0 → never starts).
if (process.env.BALE_BOT_WORKER !== "0" && process.env.BALE_BROADCAST_WORKER !== "0" && process.env.NODE_ENV !== "test") B.broadcastWorker.start();

export default router;

/* r3: public click-tracking redirect (mounted in app.ts BEFORE the global /api auth). GET only. */
export function mountBroadcastClickRedirect(app: import("express").Express): void {
  app.get("/api/r/:token", (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Robots-Tag", "noindex, nofollow");
    let target: string | null = null;
    try { target = B.resolveClick(String(req.params.token ?? "")); } catch { target = null; }
    if (!target) { res.status(404).type("text/plain; charset=utf-8").send("این پیوند معتبر نیست."); return; }
    res.redirect(302, target);
  });
}
