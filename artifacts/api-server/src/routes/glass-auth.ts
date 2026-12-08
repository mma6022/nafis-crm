/**
 * t1083 glass «ورود یا ثبت‌نام» — mounted at /api/auth/glass, PUBLIC (no CRM session needed), flag.crm_glass_ui_v1 only.
 * OFF (default) → GET /status answers {enabled:false}; every other route is 404 and nothing is read, written or sent.
 *   GET  /status                → { enabled }
 *   POST /otp/request {mobile}  → 202 GENERIC (identical for existing / new / throttled numbers) | 503/502 SMS unavailable (same for all)
 *   POST /otp/verify {mobile, code}
 *        → 200 { authenticated:true, is_new_user:false, kind:'staff', has_customer_panel, panel_token?, redirect:'/' }   (staff session)
 *        → 200 { authenticated:true, is_new_user:false, kind:'customer', redirect:'/customer' }                       (customer session)
 *        → 200 { authenticated:false, is_new_user:true, signup_token, mobile }                                          (no session)
 *        → 400 format | 401 wrong/expired | 429 locked or daily limit | 409 ambiguous identity
 *   POST /signup/complete {signup_token, first_name, last_name} → creates ONE customers row + customer session (never a user)
 *   POST /customer-panel {panel_token}  (staff session required) → separate customer-portal session for the same verified mobile
 * Staff password fallback stays POST /api/auth/login (unchanged).
 */
import { Router, type Request, type Response } from "express";
import { createSession, getAuthenticatedUser, getAuthUserById } from "../lib/auth";
import { createCustomerPortalSession } from "../lib/customer-portal-auth";
import { execute, runImmediateTransaction } from "../lib/crm-db";
import { markPortalRegistration, portalNewCustomerOwner, portalOwnerLogged } from "../lib/customer-portal-features";
import { SEND_COOLDOWN_MS, canonicalCustomersForMobile, consumePortalOtp, mobileFrom, requestPortalOtp } from "../lib/portal-otp";
import {
  GLASS_UI_FLAG, challengesSince, glassResendState, sendBlockedBy, hasCustomerPortalSession, consumeGlassToken, glassAuthOn, issueGlassToken, localMobile, normalizePersonName, staffIdsForMobile,
} from "../lib/glass-auth";

const router = Router();
const LOCK_FA = "تعداد تلاش‌ها بیش از حد مجاز است؛ بعداً دوباره کد دریافت کنید.";
const AMBIGUOUS_FA = "اطلاعات حساب شما نیاز به بررسی دارد؛ با پشتیبانی تماس بگیرید.";

const gate = (_req: Request, res: Response, next: () => void) => {
  res.setHeader("Cache-Control", "no-store");
  if (!glassAuthOn()) { res.status(404).json({ error: "not_found" }); return; }
  next();
};

// t1083 r2: while ON, say whether the visitor already has a session, so the login page can send them to their own panel
// (staff → CRM, customer → customer panel; both → staff). OFF keeps the old body { enabled:false, flag }.
router.get("/status", (req, res) => {
  res.setHeader("Cache-Control", "no-store");
  if (!glassAuthOn()) { res.json({ enabled: false, flag: GLASS_UI_FLAG }); return; }
  const signedIn = getAuthenticatedUser(req) ? "staff" : hasCustomerPortalSession(req) ? "customer" : null;
  res.json({ enabled: true, flag: GLASS_UI_FLAG, signed_in: signedIn });
});

router.post("/otp/request", gate, async (req, res): Promise<void> => {
  const mobile = mobileFrom(req.body?.mobile);
  // t1083 r2: did the engine refuse this send (cooldown / daily send limit)? Read-only snapshot BEFORE the request.
  const blocked = sendBlockedBy(challengesSince(req), mobile);
  const outcome = await requestPortalOtp(req.body?.mobile, req);
  const state = glassResendState(mobile, req);
  // Same shape for every number (existing, new, invalid, throttled): the engine's body + resend_in + too_many.
  // An invalid number is never sent a code and gets the same 60 s countdown and too_many:false as a fresh valid number.
  if (!mobile) { res.status(outcome.status).json({ ...outcome.body, resend_in: Math.round(SEND_COOLDOWN_MS / 1000), too_many: false }); return; }
  res.status(outcome.status).json({ ...outcome.body, resend_in: state.resend_in, too_many: blocked || state.too_many });
});

type Who =
  | { kind: "staff"; userId: number; customerId: number | null }
  | { kind: "customer"; customerId: number }
  | { kind: "new" }
  | { kind: "ambiguous" };

function classify(mobile: string): Who {
  const staff = staffIdsForMobile(mobile);
  const customers = canonicalCustomersForMobile(mobile);
  const oneCustomer = customers.ids.length === 1 && !customers.unresolved ? customers.ids[0] : null;
  if (staff.length > 1) return { kind: "ambiguous" };
  if (staff.length === 1) return { kind: "staff", userId: staff[0], customerId: oneCustomer };
  if (customers.ids.length > 1 || customers.unresolved) return { kind: "ambiguous" };
  if (oneCustomer != null) return { kind: "customer", customerId: oneCustomer };
  return { kind: "new" };
}

router.post("/otp/verify", gate, (req, res): void => {
  const mobile = mobileFrom(req.body?.mobile);
  const code = typeof req.body?.code === "string" ? req.body.code : "";
  if (!mobile || !/^\d{6}$/.test(code)) {
    res.status(400).json({ error: "invalid_otp_format", message: "شماره همراه و کد شش‌رقمی معتبر را وارد کنید." });
    return;
  }
  const result = consumePortalOtp(mobile, code, req, () => classify(mobile));
  if (!result.valid) {
    if (result.rateLimited || result.locked) {
      const state = glassResendState(mobile, req);
      res.status(429).json({ error: result.rateLimited ? "otp_rate_limited" : "otp_locked", locked: true, message: LOCK_FA, resend_in: state.resend_in, too_many: true });
    } else {
      res.status(401).json({ error: "invalid_code", message: "کد اشتباه است" });
    }
    return;
  }
  const who = result.value;
  if (who.kind === "ambiguous") { res.status(409).json({ error: "identity_ambiguous", message: AMBIGUOUS_FA }); return; }
  if (who.kind === "staff") {
    const user = getAuthUserById(who.userId);
    if (!user || !user.active) { res.status(409).json({ error: "identity_ambiguous", message: AMBIGUOUS_FA }); return; }
    createSession(user.id, res);
    const panel = who.customerId != null ? issueGlassToken("panel", mobile, who.customerId) : undefined;
    res.json({ authenticated: true, is_new_user: false, kind: "staff", has_customer_panel: Boolean(panel), ...(panel ? { panel_token: panel } : {}), redirect: "/" });
    return;
  }
  if (who.kind === "customer") {
    createCustomerPortalSession(mobile, who.customerId, res);
    res.json({ authenticated: true, is_new_user: false, kind: "customer", redirect: "/customer" });
    return;
  }
  res.json({ authenticated: false, is_new_user: true, signup_token: issueGlassToken("signup", mobile, null), mobile: localMobile(mobile) });
});

router.post("/signup/complete", gate, (req, res): void => {
  const first = normalizePersonName(req.body?.first_name);
  const last = normalizePersonName(req.body?.last_name);
  if (!first || !last) {
    res.status(400).json({ error: "invalid_name", message: "نام و نام خانوادگی را درست وارد کنید." });
    return;
  }
  type Done = { ok: true; customerId: number; mobile: string } | { ok: false; status: number; error: string; message: string };
  let done: Done;
  try {
    done = runImmediateTransaction((): Done => {
      const bound = consumeGlassToken("signup", req.body?.signup_token);
      if (!bound) return { ok: false, status: 401, error: "signup_expired", message: "زمان ثبت‌نام تمام شد؛ دوباره کد دریافت کنید." };
      const who = classify(bound.mobile);
      // The number became known in the meantime: never create a second account; staff are never created here.
      if (who.kind === "customer") return { ok: true, customerId: who.customerId, mobile: bound.mobile };
      if (who.kind !== "new") return { ok: false, status: 409, error: "identity_changed", message: AMBIGUOUS_FA };
      const owner = portalNewCustomerOwner();
      if (owner.salespersonId == null) throw new Error("NO_ACTIVE_SALESPERSON");
      const id = Number(execute(
        `INSERT INTO customers
          (name,first_name,last_name,phone,verification_status,is_urgent,created_at,salesperson_id,status,registered_by,registration_source,source)
          VALUES (?,?,?,?,'unverified',0,?,?,'in_progress',NULL,'portal','site')`,
        [`${first} ${last}`, first, last, localMobile(bound.mobile), new Date().toISOString(), owner.salespersonId],
      ));
      portalOwnerLogged(id, owner);
      markPortalRegistration(id);
      return { ok: true, customerId: id, mobile: bound.mobile };
    });
  } catch (error) {
    if (error instanceof Error && /NO_ACTIVE_SALESPERSON|NO_DEFAULT_ALLOCATION_PROGRAM/.test(error.message)) {
      res.status(503).json({ error: "signup_unavailable", message: "ثبت‌نام فعلاً ممکن نیست؛ کمی بعد دوباره تلاش کنید." });
      return;
    }
    throw error;
  }
  if (!done.ok) { res.status(done.status).json({ error: done.error, message: done.message }); return; }
  createCustomerPortalSession(done.mobile, done.customerId, res);
  res.json({ authenticated: true, is_new_user: false, kind: "customer", redirect: "/customer" });
});

router.post("/customer-panel", gate, (req, res): void => {
  const staffUser = getAuthenticatedUser(req);
  if (!staffUser) { res.status(401).json({ error: "Unauthorized" }); return; }
  const bound = consumeGlassToken("panel", req.body?.panel_token);
  const who = bound ? classify(bound.mobile) : undefined;
  if (!bound || !who || who.kind !== "staff" || who.userId !== staffUser.id || who.customerId == null || who.customerId !== bound.customerId) {
    res.status(401).json({ error: "panel_expired", message: "دوباره با کد پیامکی وارد شوید." });
    return;
  }
  createCustomerPortalSession(bound.mobile, who.customerId, res);
  res.json({ ok: true, redirect: "/customer" });
});

export default router;
