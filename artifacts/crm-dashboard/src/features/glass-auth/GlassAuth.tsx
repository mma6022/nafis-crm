/* t1083 glass «ورود یا ثبت‌نام» (flag.crm_glass_ui_v1 ON only). One SMS-code flow for staff and customers (HANDOFF §7).
 * Markup mirrors ui-kit-reels/crm-redesign/auth/index.html; behaviour lives in controller.ts (real /api/auth/glass calls).
 * The code is never shown, logged, or kept in storage / URL; signup and panel tokens live only in memory. */
import { useEffect, useRef } from 'react';
import { mountGlassAuth } from './controller';
import './glass-auth.css';

function Icons() {
  return (
    <svg width="0" height="0" style={{ position: 'absolute' }} aria-hidden="true">
      <symbol id="ga-i-phone" viewBox="0 0 24 24"><rect x="7" y="2.5" width="10" height="19" rx="2.5" /><path d="M11 18.5h2" /></symbol>
      <symbol id="ga-i-user" viewBox="0 0 24 24"><circle cx="12" cy="8" r="3.6" /><path d="M5 20c.8-3.6 3.6-5.4 7-5.4s6.2 1.8 7 5.4" /></symbol>
      <symbol id="ga-i-edit" viewBox="0 0 24 24"><path d="M4 20h4L19 9a2.1 2.1 0 0 0-3-3L5 17z" /></symbol>
      <symbol id="ga-i-lock" viewBox="0 0 24 24"><rect x="5" y="10.5" width="14" height="10" rx="2.5" /><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3" /></symbol>
      <symbol id="ga-i-eye" viewBox="0 0 24 24"><path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z" /><circle cx="12" cy="12" r="3" /></symbol>
      <symbol id="ga-i-moon" viewBox="0 0 24 24"><path d="M20 14.5A8 8 0 0 1 9.5 4a8 8 0 1 0 10.5 10.5z" /></symbol>
      <symbol id="ga-i-sun" viewBox="0 0 24 24"><circle cx="12" cy="12" r="4" /><path d="M12 2.5v2M12 19.5v2M2.5 12h2M19.5 12h2M5.3 5.3l1.4 1.4M17.3 17.3l1.4 1.4M5.3 18.7l1.4-1.4M17.3 6.7l1.4-1.4" /></symbol>
    </svg>
  );
}
const I = ({ n }: { n: string }) => <svg className="i"><use href={`#ga-i-${n}`} /></svg>;
const Check = ({ className }: { className?: string }) => <svg className={className ?? 'chk'} viewBox="0 0 24 24"><path d="M5 12.5l4.6 4.6L19 7.5" /></svg>;

export function GlassAuth() {
  const root = useRef<HTMLDivElement>(null);
  useEffect(() => (root.current ? mountGlassAuth(root.current) : undefined), []);
  return (
    <div className="gauth" ref={root} dir="rtl" lang="fa" data-theme="dark" data-testid="glass-auth">
      <Icons />
      <div className="scene" aria-hidden="true">
        <i className="blob b1" /><i className="blob b2" /><i className="blob b3" />
        <i className="shard s1" /><i className="shard s2" /><i className="shard s3" /><i className="shard s4" /><i className="shard s5" /><i className="shard s6" /><i className="shard s7" />
        <i className="vignette" />
      </div>
      <button className="theme-btn" data-ga="themeBtn" type="button" aria-label="تغییر پوسته">
        <svg className="i" data-ga="themeIcon"><use href="#ga-i-sun" /></svg>
      </button>
      <main className="stage">
        <section className="card" data-ga="card" aria-live="polite">
          <span className="grab" aria-hidden="true" />
          <div className="brand"><span className="mark">ن</span><span className="word">نفیس وام</span></div>
          <div className="steps" data-ga="steps">
            <form className="step on" data-ga="stepPhone" noValidate>
              <h1 className="ttl">ورود یا ثبت‌نام</h1>
              <p className="sub">شماره موبایل خود را وارد کنید تا کد تأیید برایتان پیامک شود.</p>
              <label className="fld"><span className="lbl">شماره موبایل</span>
                <span className="field" data-ga="phoneField"><I n="phone" />
                  <input data-ga="phone" className="num" dir="rtl" type="tel" inputMode="numeric" autoComplete="tel-national" placeholder="۰۹۱۲۳۴۵۶۷۸۹" maxLength={11} enterKeyHint="go" data-testid="glass-phone" />
                </span>
              </label>
              <p className="msg" data-ga="phoneMsg" role="alert" />
              <button className="cta" data-ga="getCode" type="submit" data-testid="glass-get-code">دریافت کد ←</button>
              <div className="alt"><button type="button" className="link small" data-ga="pwLink"><I n="lock" />ورود با رمز</button></div>
            </form>

            <form className="step" id="ga-stepPw" data-ga="stepPw" noValidate>
              <h1 className="ttl">ورود با رمز</h1>
              <p className="sub">اگر پیامک نرسید، با نام کاربری و رمز عبور وارد شوید.</p>
              <label className="fld"><span className="lbl">نام کاربری</span>
                <span className="field"><I n="user" /><input data-ga="uname" type="text" autoComplete="username" dir="ltr" /></span>
              </label>
              <label className="fld"><span className="lbl">رمز عبور</span>
                <span className="field"><I n="lock" /><input data-ga="pass" type="password" autoComplete="current-password" dir="ltr" />
                  <button type="button" className="eye" data-ga="eyeBtn" aria-label="نمایش رمز"><I n="eye" /></button></span>
              </label>
              <p className="msg" data-ga="pwMsg" role="alert" />
              <button className="cta" data-ga="pwSubmit" type="submit">ورود</button>
              <div className="alt"><button type="button" className="link small" data-ga="backSms">بازگشت به ورود با کد پیامکی</button></div>
            </form>

            <form className="step" id="ga-stepDone" data-ga="stepDone" noValidate>
              <div className="mini-ok" aria-hidden="true"><Check /></div>
              <h1 className="ttl">تکمیل ثبت‌نام</h1>
              <p className="sub">شماره‌ی <b data-ga="donePhone" className="num" /> تأیید شد. برای ساخت حساب مشتری، نام خود را وارد کنید.</p>
              <div className="row2">
                <label className="fld"><span className="lbl">نام</span>
                  <span className="field"><I n="user" /><input data-ga="fn" type="text" autoComplete="given-name" maxLength={40} enterKeyHint="next" data-testid="glass-first-name" /></span>
                </label>
                <label className="fld"><span className="lbl">نام خانوادگی</span>
                  <span className="field"><I n="user" /><input data-ga="ln" type="text" autoComplete="family-name" maxLength={40} enterKeyHint="go" data-testid="glass-last-name" /></span>
                </label>
              </div>
              <p className="msg" data-ga="doneMsg" role="alert" />
              <button className="cta" data-ga="doneSubmit" type="submit">ثبت‌نام و ورود ←</button>
            </form>

            <div className="step" data-ga="stepOtp">
              <h1 className="ttl" data-ga="otpTitle">تأیید شماره موبایل</h1>
              <p className="sub" data-ga="otpSub">کد ۶ رقمی به <b data-ga="phoneShown" className="num" /> پیامک شد. <span data-ga="autoHint">با وارد کردن رقم آخر، خودکار تأیید می‌شود.</span></p>
              <div className="otp-wrap" data-ga="otpWrap">
                <div className="otp" data-ga="otp" dir="ltr" role="group" aria-label="کد تأیید ۶ رقمی" />
                <div className="vpill" data-ga="vpill" aria-hidden="true"><span className="spin" /><Check /></div>
              </div>
              <p className="msg" data-ga="otpMsg" role="alert"><span data-ga="otpMsgText" /><span data-ga="tooManyMsg" hidden>تلاش‌های زیاد؛ ارسال دوباره تا <b className="num" data-ga="cdMany">۰:۵۹</b></span></p>
              <div className="foot">
                <span className="resend"><span data-ga="resendLead">کد را دریافت نکردید؟ </span><span data-ga="resendTxt"><span data-ga="resendPrefix">ارسال دوباره تا </span><b className="num" data-ga="cd">۰:۵۹</b></span><button type="button" className="link" data-ga="resendBtn" hidden>ارسال دوباره</button></span>
                <button type="button" className="link edit" data-ga="editPhone"><I n="edit" />ویرایش شماره</button>
              </div>
            </div>
          </div>
          <div className="alt suc" data-ga="custSwitch" hidden>
            {/* t1083 r2 (Armita): primary «ادامه در پنل CRM ←», secondary link «ورود به پنل مشتری» below it */}
            <button type="button" className="cta" data-ga="staffBtn">ادامه در پنل CRM ←</button>
            <button type="button" className="link small" data-ga="custBtn">ورود به پنل مشتری</button>
          </div>
          <i className="okglow" aria-hidden="true" />
        </section>
      </main>
    </div>
  );
}
export default GlassAuth;
