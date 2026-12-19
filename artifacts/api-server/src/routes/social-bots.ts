/**
 * t1154 «ربات شبکه‌های اجتماعی» + «انتشار در کانال‌ها» routes (lib/social-bots.ts).
 * GET /social-bots/me always answers (enabled:false while both flags are OFF, no table read or created); every other route 404 while its flag is OFF.
 * Connect / channels / grants: super admin only. Tokens arrive only in a POST body from the masked field; they are never returned or logged.
 */
import express, { Router, type Express, type IRouter, type NextFunction, type Request, type Response } from "express";
import multer from "multer";
import { requireAuth, getAuthenticatedUser, type AuthUser } from "../lib/auth";
import * as S from "../lib/social-bots";
import { WaConfigError, waDisconnect, waPublicConfigView, waSaveConfig } from "../lib/whatsapp-bot";
import { IgConfigError, igDisconnect, igPublicConfigView, igSaveConfig } from "../lib/instagram-bot";
import { getInstagramInsightsSummary, syncAllInstagramChannelsInsights, syncInstagramChannelInsights, syncSingleInstagramPostInsights } from "../lib/instagram-insights";

const router: IRouter = Router();
const fail = (res: Response, status: number, error: string, message?: string) => res.status(status).json({ error, ...(message ? { message } : {}) });
function user(req: Request, res: Response, next: NextFunction) {
  const u = (res.locals.authUser as AuthUser | undefined) ?? getAuthenticatedUser(req);
  if (!u) { fail(res, 401, "unauthenticated"); return; }
  res.locals.authUser = u; res.setHeader("Cache-Control", "private, no-store"); next();
}
const me = (res: Response) => res.locals.authUser as AuthUser as unknown as S.SbUser;
const botsOn = (_q: Request, res: Response, next: NextFunction) => { if (!S.sbOn() && !S.scOn()) { fail(res, 404, "not_found"); return; } S.ensureSbSchema(); next(); };
const chOn = (_q: Request, res: Response, next: NextFunction) => { if (!S.scOn()) { fail(res, 404, "not_found"); return; } S.ensureSbSchema(); next(); };
const schedOn = (_q: Request, res: Response, next: NextFunction) => { if (!S.scOn() || !S.scSchedOn()) { fail(res, 404, "not_found"); return; } S.ensureSbSchema(); next(); };
const waOn = (_q: Request, res: Response, next: NextFunction) => { if (!S.scWaOn()) { fail(res, 404, "not_found"); return; } S.ensureSbSchema(); next(); };
const insightsOn = (_q: Request, res: Response, next: NextFunction) => { if (!S.scOn() || !S.scInsightsOn()) { fail(res, 404, "not_found"); return; } S.ensureSbSchema(); next(); };
const mediaOn = (_q: Request, res: Response, next: NextFunction) => { if (!S.scOn() || !(S.scSchedOn() || S.scWaOn())) { fail(res, 404, "not_found"); return; } S.ensureSbSchema(); next(); };
const mediaUploadMulter = multer({ storage: multer.memoryStorage(), limits: { fileSize: S.SB_MEDIA_MAX_BYTES } });
const mediaUpload = (req: Request, res: Response, next: NextFunction) =>
  mediaUploadMulter.single("file")(req, res, (e: any) => {
    if (!e) { next(); return; }
    if (e?.code === "LIMIT_FILE_SIZE") { fail(res, 400, "bad_media_size", "حجم فایل نباید بیش از ۲۵ مگابایت باشد."); return; }
    fail(res, 400, "bad_media", "خطا در بارگذاری فایل رسانه.");
  });
const superOnly = (_q: Request, res: Response, next: NextFunction) => { if (!S.sbIsSuper(me(res))) { fail(res, 403, "forbidden", "این بخش فقط برای مدیر سیستم است."); return; } next(); };
const id = (v: unknown) => { const n = Number(v); return Number.isSafeInteger(n) && n > 0 ? n : 0; };
const plat = (v: unknown) => (S.platformInfo(String(v)) ? (String(v) as S.Platform) : null);
function run(res: Response, fn: () => unknown, status = 200) {
  void Promise.resolve().then(fn).then((v) => res.status(status).json(v)).catch((e) => {
    if (e instanceof S.SbError || e instanceof WaConfigError || e instanceof IgConfigError) { fail(res, e.status, e.code, e.message); return; }
    if (e && typeof (e as any).status === "number" && typeof (e as any).code === "string") { fail(res, (e as any).status, (e as any).code, (e as any).message); return; }
    console.error("[social-bots]", S.sbRedact((e as Error)?.message)); fail(res, 500, "unknown", "انجام نشد؛ دوباره امتحان کنید.");
  });
}
const json = express.json({ limit: "16kb" });

router.get("/social-bots/me", requireAuth, user, (_q, res) => {
  const a = S.sbOn(), b = S.scOn();
  if (!a && !b) { res.json({ enabled: false }); return; }
  S.ensureSbSchema(); const u = me(res);
  res.json({ enabled: true, bots: a, channels: b, schedule: b && S.scSchedOn(), insights: b && S.scInsightsOn(), whatsapp: S.scWaOn(), isSuper: S.sbIsSuper(u), canPost: b && S.sbCanPost(u), canVars: b && S.sbCanVars(u), platforms: S.sbPlatformsView(u) });
});
router.get("/social-bots/platforms", requireAuth, user, botsOn, (_q, res) => run(res, () => ({ platforms: S.sbPlatformsView(me(res)) })));
router.post("/social-bots/platforms/:p/test", requireAuth, user, botsOn, superOnly, json, (req, res) => run(res, async () => {
  const p = plat(req.params.p); if (!p) throw new S.SbError(404, "not_found", "شبکه پیدا نشد.");
  return { ok: true, bot: await S.sbTestToken(p, String(req.body?.token ?? "")) };
}));
router.post("/social-bots/platforms/:p/connect", requireAuth, user, botsOn, superOnly, json, (req, res) => run(res, async () => {
  const p = plat(req.params.p); if (!p) throw new S.SbError(404, "not_found", "شبکه پیدا نشد.");
  if (p !== "eitaa" && !S.sbOn()) throw new S.SbError(404, "not_found", "پیدا نشد.");
  return { platforms: await S.sbConnect(me(res), p, String(req.body?.token ?? "")) };
}, 201));
router.post("/social-bots/platforms/:p/disconnect", requireAuth, user, botsOn, superOnly, (req, res) => run(res, () => {
  const p = plat(req.params.p); if (!p || p === "bale") throw new S.SbError(404, "not_found", "شبکه پیدا نشد.");
  return { platforms: S.sbDisconnect(me(res), p) };
}));

router.get("/social-bots/channels", requireAuth, user, chOn, (_q, res) => run(res, () => ({ channels: S.sbChannels() })));
router.post("/social-bots/channels", requireAuth, user, chOn, json, (req, res) => run(res, () => ({ channels: S.sbAddChannel(me(res), req.body) }), 201));
router.patch("/social-bots/channels/:id", requireAuth, user, schedOn, json, (req, res) => run(res, () => ({ channels: S.sbUpdateChannel(me(res), id(req.params.id), req.body) })));
router.post("/social-bots/channels/:id/check", requireAuth, user, chOn, (req, res) => run(res, () => S.sbCheckChannel(me(res), id(req.params.id)).then((channels) => ({ channels }))));
router.delete("/social-bots/channels/:id", requireAuth, user, chOn, (req, res) => run(res, () => ({ channels: S.sbArchiveChannel(me(res), id(req.params.id)) })));

router.get("/social-bots/vars", requireAuth, user, chOn, (_q, res) => run(res, () => ({ vars: S.sbVars(), footers: S.sbFooters(), canEdit: S.sbCanVars(me(res)) })));
router.put("/social-bots/vars", requireAuth, user, chOn, json, (req, res) => run(res, () => ({ vars: S.sbSaveVars(me(res), req.body?.vars) })));
router.post("/social-bots/vars/autofill", requireAuth, user, chOn, (_q, res) => run(res, () => ({ vars: S.sbAutoFillVars(me(res)) })));
router.post("/social-bots/footers", requireAuth, user, chOn, json, (req, res) => run(res, () => ({ footers: S.sbSaveFooter(me(res), null, req.body) }), 201));
router.patch("/social-bots/footers/:id", requireAuth, user, chOn, json, (req, res) => run(res, () => ({ footers: S.sbSaveFooter(me(res), id(req.params.id), req.body) })));
router.delete("/social-bots/footers/:id", requireAuth, user, chOn, (req, res) => run(res, () => ({ footers: S.sbArchiveFooter(me(res), id(req.params.id)) })));

router.get("/social-bots/posts", requireAuth, user, chOn, (_q, res) => run(res, () => { if (!S.sbCanPost(me(res))) throw new S.SbError(403, "forbidden", "اجازهٔ انتشار ندارید."); return { posts: S.sbPosts() }; }));
router.post("/social-bots/posts/preview", requireAuth, user, chOn, json, (req, res) => run(res, () => S.sbPreview(me(res), req.body)));
router.post("/social-bots/posts", requireAuth, user, chOn, json, (req, res) => run(res, () => ({ post: S.sbCreatePost(me(res), req.body) }), 201));
router.post("/social-bots/posts/:id/targets/:tid/retry", requireAuth, user, chOn, (req, res) => run(res, () => ({ post: S.sbRetryTarget(me(res), Number(req.params.id), Number(req.params.tid)) }))); // t1154 r2: explicit re-post to one failed channel

// Visual media upload & scheduled publishing queue (flag.social_channels_schedule_v1, default OFF)
router.post("/social-bots/media", requireAuth, user, mediaOn, mediaUpload, (req, res) => run(res, () => {
  if (!S.sbCanPost(me(res))) throw new S.SbError(403, "forbidden", "اجازهٔ بارگذاری رسانه ندارید.");
  const f = (req as any).file;
  if (!f) throw new S.SbError(400, "no_file", "فایلی انتخاب نشده است.");
  return { media: S.sbStoreMedia(me(res).id, f, new Date().toISOString()) };
}, 201));
router.get("/social-bots/media/:token", requireAuth, user, mediaOn, (req, res) => {
  const m = S.sbGetMediaFile(String(req.params.token ?? ""));
  if (!m) { fail(res, 404, "not_found"); return; }
  res.setHeader("Content-Type", m.mimeType);
  res.setHeader("X-Content-Type-Options", "nosniff");
  res.setHeader("Cache-Control", "private, max-age=3600");
  res.sendFile(m.filePath);
});
router.get("/social-bots/scheduled", requireAuth, user, schedOn, (_q, res) => run(res, () => {
  if (!S.sbCanPost(me(res))) throw new S.SbError(403, "forbidden", "اجازهٔ مشاهدهٔ صف زمان‌بندی را ندارید.");
  return { posts: S.sbScheduledPosts() };
}));
router.patch("/social-bots/scheduled/:id", requireAuth, user, schedOn, json, (req, res) => run(res, () => ({ post: S.sbReschedulePost(me(res), id(req.params.id), req.body) })));
router.post("/social-bots/scheduled/:id/cancel", requireAuth, user, schedOn, (req, res) => run(res, () => ({ post: S.sbCancelScheduledPost(me(res), id(req.params.id)) })));
router.post("/social-bots/scheduled/:id/retry", requireAuth, user, schedOn, (req, res) => run(res, () => ({ post: S.sbRetryScheduledPost(me(res), id(req.params.id)) })));

// WhatsApp Channels via a personal WhatsApp account on Whapi.Cloud (flag.social_channels_whatsapp_whapi_v1, default OFF). Super admin only.
router.get("/social-bots/whatsapp/accounts", requireAuth, user, waOn, superOnly, (_q, res) => run(res, () => ({ accounts: S.waAccounts() })));
router.post("/social-bots/whatsapp/accounts", requireAuth, user, waOn, superOnly, json, (req, res) => run(res, () => S.waSaveAccount(me(res), req.body ?? {}), 201));
router.post("/social-bots/whatsapp/accounts/:id/test", requireAuth, user, waOn, superOnly, (req, res) => run(res, () => S.waTestAccount(me(res), id(req.params.id))));
router.get("/social-bots/whatsapp/accounts/:id/channels", requireAuth, user, waOn, superOnly, (req, res) => run(res, () => S.waDiscover(me(res), id(req.params.id))));
router.delete("/social-bots/whatsapp/accounts/:id", requireAuth, user, waOn, superOnly, (req, res) => run(res, () => ({ accounts: S.waRemoveAccount(me(res), id(req.params.id)) })));
router.post("/social-bots/whatsapp/channels", requireAuth, user, waOn, superOnly, json, (req, res) => run(res, () => S.waAddChannel(me(res), req.body ?? {}).then((channels) => ({ channels })), 201));

router.get("/social-bots/grants", requireAuth, user, chOn, superOnly, (_q, res) => run(res, () => ({ users: S.sbGrants() })));
router.put("/social-bots/grants", requireAuth, user, chOn, superOnly, json, (req, res) => run(res, () => ({ users: S.sbSaveGrants(me(res), req.body?.users) })));

// Worker: two settings reads per tick while both flags are OFF. Same switch as the bot worker (BALE_BOT_WORKER=0 → never starts).
if (process.env.BALE_BOT_WORKER !== "0" && process.env.SOCIAL_BOTS_WORKER !== "0" && process.env.NODE_ENV !== "test") S.sbWorker.start();

// WhatsApp Cloud API config (super admin only; secrets are sealed in bale_bots user_id=-4 and never returned)
router.get("/whatsapp-bot/config", requireAuth, user, superOnly, (_q, res) => run(res, () => waPublicConfigView()));
router.post("/whatsapp-bot/config", requireAuth, user, superOnly, json, (req, res) => run(res, () => waSaveConfig(me(res).id, req.body ?? {}), 201));
router.post("/whatsapp-bot/disconnect", requireAuth, user, superOnly, (_q, res) => run(res, () => waDisconnect(me(res).id)));

// Instagram Messaging API config (super admin only; secrets are sealed in bale_bots user_id=-5 and never returned)
router.get("/instagram-bot/config", requireAuth, user, superOnly, (_q, res) => run(res, () => igPublicConfigView()));
router.post("/instagram-bot/config", requireAuth, user, superOnly, json, (req, res) => run(res, () => igSaveConfig(me(res).id, req.body ?? {}), 201));
router.post("/instagram-bot/disconnect", requireAuth, user, superOnly, (_q, res) => run(res, () => igDisconnect(me(res).id)));

/** Public HTTPS media endpoint for Meta Instagram Graph API to fetch uploaded images/videos. Gated by flag.social_channels_schedule_v1. */
export function mountPublicSocialMediaRoutes(app: Express) {
  app.get("/api/public/social-media/:token", (req, res) => {
    if (!S.scOn() || !S.scSchedOn()) { res.status(404).json({ error: "not_found" }); return; }
    S.ensureSbSchema();
    const m = S.sbGetMediaFile(String(req.params.token ?? ""));
    if (!m) { res.status(404).json({ error: "not_found" }); return; }
    res.setHeader("Content-Type", m.mimeType);
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Cache-Control", "public, max-age=86400");
    res.sendFile(m.filePath);
  });
}

router.get("/social-bots/insights", requireAuth, user, insightsOn, (req, res) => run(res, () => {
  const u = me(res);
  if (!S.sbCanPost(u) && !S.sbIsSuper(u)) throw new S.SbError(403, "forbidden", "اجازهٔ مشاهدهٔ آمار را ندارید.");
  const channelId = id(req.query.channel_id ?? req.query.channelId) || null;
  const days = typeof req.query.days === "string" ? req.query.days : undefined;
  const sort = typeof req.query.sort === "string" ? req.query.sort : undefined;
  return getInstagramInsightsSummary({ channelId, days, sort });
}));
router.post("/social-bots/insights/sync", requireAuth, user, insightsOn, json, (req, res) => run(res, async () => {
  const u = me(res);
  if (!S.sbCanPost(u) && !S.sbIsSuper(u)) throw new S.SbError(403, "forbidden", "اجازهٔ به‌روزرسانی آمار را ندارید.");
  const channelId = id(req.body?.channel_id ?? req.body?.channelId) || null;
  const igMediaId = String(req.body?.ig_media_id ?? req.body?.igMediaId ?? "").trim();
  if (igMediaId) {
    if (!channelId) throw new S.SbError(400, "bad_request", "شناسهٔ کانال برای به‌روزرسانی تک‌پست الزامی است.");
    return syncSingleInstagramPostInsights(channelId, igMediaId, u.id);
  }
  if (channelId) {
    return syncInstagramChannelInsights(channelId, u.id);
  }
  return syncAllInstagramChannelsInsights(u.id);
}));

export default router;
