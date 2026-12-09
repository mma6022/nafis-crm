import { Router } from "express";
import {
  createCustomerPortalSession,
  destroyCustomerPortalSession,
} from "../lib/customer-portal-auth";
import { queryRow } from "../lib/crm-db";
import { customerPortalIdentityReady } from "../lib/customer-portal-identity";
// t1083: the code engine (generation, HMAC storage, cooldown, limits, lockout, expiry) lives in lib/portal-otp.ts,
// moved there verbatim so the glass «ورود یا ثبت‌نام» reuses it. Responses of these routes are unchanged.
import { canonicalCustomersForMobile, consumePortalOtp, mobileFrom, requestPortalOtp } from "../lib/portal-otp";

const router = Router();

router.post("/otp/request", async (req, res): Promise<void> => {
  const outcome = await requestPortalOtp(req.body?.mobile, req);
  res.status(outcome.status).json(outcome.body);
});

router.post("/otp/verify", (req, res): void => {
  const mobile = mobileFrom(req.body?.mobile);
  const code = typeof req.body?.code === "string" ? req.body.code : "";
  if (!mobile || !/^\d{6}$/.test(code)) {
    res.status(400).json({ error: "invalid_otp_format", message: "شماره همراه و کد شش‌رقمی معتبر را وارد کنید." });
    return;
  }
  const consumed = consumePortalOtp(mobile, code, req, () => {
    const customers = canonicalCustomersForMobile(mobile);
    if (customers.ids.length > 1 || customers.unresolved) {
      return { valid: false as const, ambiguous: true as const };
    }
    return {
      valid: true as const,
      customerId: customers.ids.length === 1 ? customers.ids[0] : null,
    };
  });
  type VerifyResult =
    | { valid: true; customerId: number | null; ambiguous?: undefined; rateLimited?: undefined }
    | { valid: false; ambiguous?: true; rateLimited?: true };
  const result: VerifyResult = consumed.valid ? consumed.value
    : consumed.rateLimited ? { valid: false, rateLimited: true } : { valid: false };
  if (!result.valid) {
    res.status(result.ambiguous ? 409 : result.rateLimited ? 429 : 401).json({
      error: result.ambiguous
        ? "Customer identity is ambiguous; support must resolve it before login."
        : result.rateLimited
          ? "Too many verification attempts; request a new code later."
          : "The mobile or verification code is invalid or expired.",
      message: result.ambiguous ? "اطلاعات حساب شما نیاز به بررسی دارد؛ با پشتیبانی تماس بگیرید."
        : result.rateLimited ? "تعداد تلاش‌ها بیش از حد مجاز است؛ بعداً دوباره کد دریافت کنید."
        : "کد ورود نادرست یا منقضی شده است؛ کد پیامک‌شده را بررسی کنید.",
    });
    return;
  }
  const session = createCustomerPortalSession(mobile, result.customerId, res);
  const identityReady = session.customerId !== null && customerPortalIdentityReady(
    queryRow<any>("SELECT * FROM customers WHERE id=?", [session.customerId]),
  );
  res.status(200).json({
    authenticated: true,
    mobile: session.mobile,
    customerId: session.customerId,
    profileComplete: identityReady,
    identityReady,
  });
});

router.post("/logout", (req, res): void => {
  destroyCustomerPortalSession(req, res);
  res.status(200).json({ ok: true });
});

export default router;