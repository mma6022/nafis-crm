/**
 * Public routes for the Meta-safe «درخواست تسهیلات» web wizard (/meta-kyc/:token)
 * and its token-gated JSON API (/api/public/meta-kyc/:token/...).
 * Mounted BEFORE requireApiAuth; strictly rate-limited per IP and gated by unexpired session tokens.
 */
import express, { type Express, type Request, type Response, type NextFunction } from "express";
import {
  MetaKycError,
  getMetaKycPublicState,
  submitMetaKycIdentity,
  verifyMetaKycOtp,
} from "../lib/meta-kyc";
import { renderMetaKycWizardHtml } from "../lib/meta-kyc-page";
import { mountMetaFontRoutes } from "../lib/meta-fonts";

const RATE_WINDOW_MS = 60_000;
const RATE_MAX = 30;
const rateBuckets = new Map<string, { count: number; resetAt: number }>();

function rateLimit(req: Request, res: Response, next: NextFunction): void {
  const ip = String(req.ip || req.socket?.remoteAddress || "unknown");
  const now = Date.now();
  const bucket = rateBuckets.get(ip);
  if (!bucket || bucket.resetAt <= now) {
    rateBuckets.set(ip, { count: 1, resetAt: now + RATE_WINDOW_MS });
    next();
    return;
  }
  bucket.count++;
  if (bucket.count > RATE_MAX) {
    res.status(429).json({ error: "rate_limited", message: "تعداد درخواست‌ها بیش از حد مجاز است. لطفاً یک دقیقه صبر کنید." });
    return;
  }
  next();
}

function handleErr(res: Response, err: unknown): void {
  if (err instanceof MetaKycError) {
    res.status(err.status).json({ error: err.code, message: err.message });
    return;
  }
  res.status(500).json({ error: "internal_error", message: "خطای داخلی سرور رخ داد." });
}

export function mountMetaKycRoutes(app: Express): void {
  mountMetaFontRoutes(app);
  const json = express.json({ limit: "32kb" });

  // Clean RTL Persian step-by-step wizard page
  app.get("/meta-kyc/:token", rateLimit, (req, res) => {
    const token = String(req.params.token ?? "").trim();
    if (!token || !/^[A-Za-z0-9_-]{12,80}$/.test(token)) {
      res.status(404).type("text/html; charset=utf-8").send(renderMetaKycWizardHtml("invalid"));
      return;
    }
    res.status(200).type("text/html; charset=utf-8").send(renderMetaKycWizardHtml(token));
  });

  // Token-gated public API
  app.get("/api/public/meta-kyc/:token", rateLimit, (req, res) => {
    try {
      res.status(200).json(getMetaKycPublicState(String(req.params.token ?? "")));
    } catch (err) {
      handleErr(res, err);
    }
  });

  app.post("/api/public/meta-kyc/:token/identity", rateLimit, json, async (req, res) => {
    try {
      const result = await submitMetaKycIdentity(String(req.params.token ?? ""), req.body ?? {});
      res.status(200).json(result);
    } catch (err) {
      handleErr(res, err);
    }
  });

  app.post("/api/public/meta-kyc/:token/verify-otp", rateLimit, json, async (req, res) => {
    try {
      const result = await verifyMetaKycOtp(String(req.params.token ?? ""), req.body?.code);
      res.status(200).json(result);
    } catch (err) {
      handleErr(res, err);
    }
  });
}
