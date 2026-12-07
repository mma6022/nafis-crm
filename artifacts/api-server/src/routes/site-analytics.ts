/**
 * t1042 «آمار بازدید سایت» routes (flag.site_analytics_v1, default OFF).
 *  - public (mounted in app.ts before the global cors, like links/leads; own CORS = PUBLIC_LEAD_ORIGINS):
 *      GET  /api/public/site-analytics/beacon.js   the first-party beacon nafisvam.com loads
 *      POST /api/public/site-analytics/e           text/plain JSON batch from navigator.sendBeacon → always 204
 *    While the flag is OFF both fall through (the API answers exactly as before: 401 without a session).
 *  - staff (routes/index.ts, behind requireApiAuth): admin + «مدیر فروش» only.
 *      GET /api/site-analytics/me      { enabled, canView }  (always answers; drives the nav item)
 *      GET /api/site-analytics/report  ?from=YYYY-MM-DD&to=YYYY-MM-DD (Tehran days) &page=/path
 *      GET /api/site-analytics/live    live visitors (2-minute window)
 */
import express, { Router, type Express, type IRouter, type NextFunction, type Request, type Response } from "express";
import cookieParser from "cookie-parser";
import { getAuthenticatedUser, requireAuth, type AuthUser } from "../lib/auth";
import { trustedClientIp } from "../lib/client-ip";
import { logger } from "../lib/logger";
import { AttemptLimiter, PUBLIC_LEAD_ORIGINS } from "./public-leads";
import { BEACON_JS } from "../lib/site-analytics-beacon";
import {
  SA_FLAG, canViewSiteAnalytics, ensureSiteAnalyticsSchema, excludedIps, ingestBatch, liveNow, saFlagOn, siteAnalyticsReport,
} from "../lib/site-analytics";

export const SITE_ANALYTICS_PUBLIC_PATH = "/api/public/site-analytics";

export function createPublicSiteAnalyticsRouter(limiter = new AttemptLimiter(10 * 60 * 1000, 300)): IRouter {
  const r: IRouter = Router();
  r.use((_req, _res, next) => (saFlagOn() ? next() : next("router")));
  r.get("/beacon.js", (_req, res) => {
    res.setHeader("Cache-Control", "public, max-age=3600");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.type("application/javascript; charset=utf-8").send(BEACON_JS);
  });
  r.options("/e", (req, res) => {
    const origin = req.get("Origin");
    if (origin && PUBLIC_LEAD_ORIGINS.has(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin); res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Credentials", "true");
      res.setHeader("Access-Control-Allow-Methods", "POST"); res.setHeader("Access-Control-Allow-Headers", "Content-Type");
      res.setHeader("Access-Control-Max-Age", "600");
    }
    res.status(204).end();
  });
  r.post("/e", express.text({ type: () => true, limit: "16kb" }), cookieParser(), (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    const origin = req.get("Origin");
    if (origin && PUBLIC_LEAD_ORIGINS.has(origin)) {
      res.setHeader("Access-Control-Allow-Origin", origin); res.setHeader("Vary", "Origin");
      res.setHeader("Access-Control-Allow-Credentials", "true");
    }
    const done = (why?: string) => { if (why) res.setHeader("X-NV-Drop", why); res.status(204).end(); };
    if (!origin || !PUBLIC_LEAD_ORIGINS.has(origin)) return done("origin");
    if (/prefetch|prerender/i.test(`${req.get("Sec-Purpose") ?? ""} ${req.get("Purpose") ?? ""}`)) return done("prefetch");
    const ip = trustedClientIp(req);
    if (limiter.take(ip) > 0) return done("rate");
    if (excludedIps().has(ip)) return done("staff");
    try { if (getAuthenticatedUser(req)) return done("staff"); } catch { /* no session table → not staff */ }
    let body: unknown;
    try { body = JSON.parse(typeof req.body === "string" ? req.body : ""); } catch { return done("json"); }
    try { ingestBatch(body, { ua: String(req.get("User-Agent") ?? ""), now: Date.now() }); }
    catch (e) { logger.warn({ err: (e as Error).message }, "site-analytics ingest failed"); }
    done();
  });
  return r;
}

/** Before the global cors and the same-host Origin check (both would reflect / reject the site's cross-origin POST). */
export function mountPublicSiteAnalytics(app: Express): void {
  app.use(SITE_ANALYTICS_PUBLIC_PATH, createPublicSiteAnalyticsRouter());
}

const router: IRouter = Router();
const fail = (res: Response, status: number, error: string, message?: string) => res.status(status).json({ error, ...(message ? { message } : {}) });
function user(req: Request, res: Response): AuthUser | undefined {
  return (res.locals.authUser as AuthUser | undefined) ?? getAuthenticatedUser(req);
}
function guarded(req: Request, res: Response, next: NextFunction): void {
  if (!saFlagOn()) { fail(res, 404, "not_found"); return; }
  const u = user(req, res);
  if (!u) { fail(res, 401, "unauthenticated"); return; }
  if (!canViewSiteAnalytics(u)) { fail(res, 403, "forbidden", "گزارش آمار بازدید سایت فقط برای مدیر و مدیر فروش است."); return; }
  ensureSiteAnalyticsSchema();
  res.setHeader("Cache-Control", "private, no-store");
  next();
}

router.get("/site-analytics/me", requireAuth, (req, res) => {
  const u = user(req, res);
  res.setHeader("Cache-Control", "private, no-store");
  const enabled = saFlagOn();
  res.json({ enabled, flag: SA_FLAG, canView: enabled && canViewSiteAnalytics(u) });
});

router.get("/site-analytics/report", requireAuth, guarded, (req, res) => {
  for (const k of ["from", "to", "page"]) {
    if (req.query[k] !== undefined && typeof req.query[k] !== "string") { fail(res, 400, "پارامتر گزارش معتبر نیست."); return; }
  }
  try {
    res.json(siteAnalyticsReport(req.query.from, req.query.to, req.query.page));
  } catch (e) {
    const err = e as Error & { status?: number };
    if (err.status === 400) { fail(res, 400, err.message); return; }
    throw e;
  }
});

router.get("/site-analytics/live", requireAuth, guarded, (_req, res) => {
  res.json(liveNow());
});

export default router;
