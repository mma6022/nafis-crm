import { useEffect, useState } from 'react';
import { useRef } from 'react';
import { AlertTriangle, CheckCircle2, MessageSquareText, Eye, EyeOff, KeyRound, Loader2 } from 'lucide-react';
import { OtpCodeStep, OtpRequestStep, StepProgress, faTime } from '@/features/emzame-final-send/otp';
import '@/features/emzame-final-send/final-send.css';

type FieldStatus = { saved: boolean; source: 'settings' | 'env' | null; last2?: string | null };
type Status = { canSave: boolean; nationalCode: FieldStatus; password: FieldStatus; mobile: FieldStatus };
type Field = 'nationalCode' | 'password' | 'mobile';
type TestResult = { ok: boolean; text: string; hint?: string; otp?: boolean };
const OTP_HINT = 'امضامی برای ورود، کد پیامکی (رمز یک‌بار مصرف) می‌خواهد. با «ادامه با کد پیامکی» کد را بگیرید و وارد کنید تا اتصال کامل تست شود؛ هیچ قراردادی ارسال نمی‌شود.';
const OTP_STEPS = ['دریافت کد', 'وارد کردن کد', 'نتیجه'];

const FIELDS: Array<{ key: Field; label: string; placeholder: string; inputMode: 'numeric' | 'tel' | 'text' }> = [
  { key: 'nationalCode', label: 'کد ملی', placeholder: 'کد ملی ۱۰ رقمی', inputMode: 'numeric' },
  { key: 'password', label: 'رمز عبور', placeholder: 'رمز عبور امضامی', inputMode: 'text' },
  { key: 'mobile', label: 'موبایل', placeholder: 'مثلاً ‎۰۹۱۲۱۲۳۴۵۶۷', inputMode: 'tel' },
];

const fa = (s: string) => s.replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[Number(d)]);

function stateText(key: Field, st?: FieldStatus) {
  if (!st?.saved) return 'ثبت نشده';
  const tail = key !== 'password' && st.last2 ? ` (دو رقم آخر: ${fa(st.last2)})` : '';
  return `ذخیره شده${tail}${st.source === 'env' ? ' — از تنظیمات سرور' : ''}`;
}

/** t1217: admin-only «اطلاعات ورود امضامی» card. Write-only fields: stored values are never sent to the browser. */
export function EmzameLoginMobileSetting() {
  const [status, setStatus] = useState<Status | null>(null);
  const [values, setValues] = useState<Record<Field, string>>({ nationalCode: '', password: '', mobile: '' });
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [showPassword, setShowPassword] = useState(false);
  const [testing, setTesting] = useState(false);
  const [testResult, setTestResult] = useState<TestResult | null>(null);
  // t1228: «تست اتصال» → SMS-code step (proves the OTP login end to end; no contract is sent).
  const [otpStep, setOtpStep] = useState<number | null>(null);
  const [otpDoneUntil, setOtpDoneUntil] = useState<string | null | undefined>(undefined);
  const resultRef = useRef<HTMLDivElement | null>(null);
  // t1220 r4: keep the result (and the OTP hint) visible above the mobile bottom menu.
  useEffect(() => {
    if (!testResult) return;
    const id = window.setTimeout(() => resultRef.current?.scrollIntoView({ block: 'nearest' }), 50);
    return () => window.clearTimeout(id);
  }, [testResult]);

  useEffect(() => {
    let alive = true;
    fetch('/api/contracts/emzame-login-settings', { credentials: 'include' })
      .then(async (res) => { if (res.ok && alive) setStatus(await res.json()); })
      .catch(() => undefined);
    return () => { alive = false; };
  }, []);

  // t1220 «تست اتصال»: tests the saved credentials (with env fallback), not unsaved typing.
  const testConnection = async () => {
    setTesting(true); setTestResult(null); setOtpStep(null); setOtpDoneUntil(undefined);
    try {
      const res = await fetch('/api/contracts/emzame-login-settings/test', { method: 'POST', credentials: 'include' });
      const data = await res.json().catch(() => ({} as Record<string, unknown>));
      if (res.ok && data?.ok === true) { setTestResult({ ok: true, text: 'اتصال به امضامی برقرار است' }); return; }
      let reason = typeof data?.persianMessage === 'string' && data.persianMessage ? data.persianMessage
        : typeof data?.message === 'string' && data.message ? data.message
        : typeof data?.providerCode === 'string' && data.providerCode ? data.providerCode : 'پاسخ نامشخص از سرور';
      if (data?.otpRequired === true && !data?.persianMessage) reason = 'امضامی کد پیامکی (کد تأیید) خواسته است';
      const otp = data?.otpRequired === true || /otp|کد\s*(تایید|تأیید|یکبار)/i.test(`${data?.providerCode ?? ''} ${reason}`);
      // t1228 r2 (Armita): Emzami asking for the SMS code is not an error -> amber info box, not the red box.
      setTestResult({ ok: false, text: otp ? 'امضامی کد پیامکی خواست؛ کد را وارد کنید' : `اتصال ناموفق: ${reason}`, ...(otp ? { hint: OTP_HINT, otp: true } : {}) });
    } catch { setTestResult({ ok: false, text: 'اتصال ناموفق: ارتباط با سرور برقرار نشد.' }); }
    finally { setTesting(false); }
  };

  // t1220 r4: on mobile, bottom padding of the scroll area = bottom menu height + 24px + safe-area inset.
  useEffect(() => {
    const main = resultRef.current?.closest('main') as HTMLElement | null ?? document.querySelector('main.app-main') as HTMLElement | null;
    if (!main) return;
    const mq = window.matchMedia('(max-width: 720px)');
    const prev = main.style.paddingBottom;
    const apply = () => {
      if (!mq.matches) { main.style.paddingBottom = prev; return; }
      const nav = document.querySelector('nav.ss-tb, nav.bottom-nav, .bottom-nav-v2') as HTMLElement | null;
      const navH = nav && getComputedStyle(nav).position === 'fixed' ? Math.round(nav.getBoundingClientRect().height) : 72;
      main.style.setProperty('--emzame-bottom-menu', `${navH}px`);
      main.style.paddingBottom = `calc(${navH}px + 24px + env(safe-area-inset-bottom, 0px))`;
    };
    apply();
    window.addEventListener('resize', apply);
    return () => { window.removeEventListener('resize', apply); main.style.paddingBottom = prev; };
  }, [status]);

  const dirty = FIELDS.some(({ key }) => values[key].trim() !== '');

  const save = async () => {
    setSaving(true); setMessage(null); setError(null);
    const body: Partial<Record<Field, string>> = {};
    for (const { key } of FIELDS) if (values[key].trim() !== '') body[key] = values[key];
    try {
      const res = await fetch('/api/contracts/emzame-login-settings', {
        method: 'PUT', credentials: 'include', headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) { setError(typeof data?.message === 'string' ? data.message : 'ذخیره انجام نشد. دوباره تلاش کنید.'); return; }
      setStatus(data);
      setValues({ nationalCode: '', password: '', mobile: '' });
      setMessage('ذخیره شد'); setShowPassword(false);
    } catch { setError('ذخیره انجام نشد. دوباره تلاش کنید.'); }
    finally { setSaving(false); }
  };

  return (
    <section className="emzame-login-setting" data-testid="emzame-login-settings" aria-labelledby="emzame-login-title">
      <style>{`
        .emzame-login-setting{border:1px solid #e2e8f0;border-radius:12px;padding:16px;margin-bottom:20px;background:#fff;color:#0f172a}
        .emzame-login-setting h3{margin:0 0 6px;font-size:15px}
        .emzame-login-setting .hint{margin:0 0 12px;font-size:13px;color:#64748b}
        .emzame-login-grid{display:grid;grid-template-columns:repeat(3,minmax(0,1fr));gap:12px}
        .emzame-login-field label{display:block;font-size:13px;font-weight:600;margin-bottom:4px}
        .emzame-login-field .state{display:block;font-size:12px;color:#64748b;margin-bottom:6px}
        .emzame-login-field .state.saved{color:#15803d}
        .emzame-login-field input{width:100%;box-sizing:border-box;min-height:44px;padding:0 12px;border-radius:8px;border:1px solid #cbd5e1;background:#fff;color:inherit}
        .emzame-login-password{position:relative}
        .emzame-login-password input{padding-left:52px}
        .emzame-login-eye{position:absolute;left:0;top:50%;transform:translateY(-50%);width:44px;height:44px;display:inline-flex;align-items:center;justify-content:center;border:0;border-radius:8px;background:transparent;color:#475569;cursor:pointer}
        .emzame-login-eye:focus-visible{outline:2px solid #6366f1;outline-offset:-2px}
        .emzame-login-actions .btn{min-height:44px;min-width:96px}
        .emzame-login-setting .emzame-login-actions .btn.btn-primary:not(:disabled){background:var(--nf-brand-600,#29369B);color:#fff;opacity:1;box-shadow:0 4px 12px rgba(41,54,155,.25)}
        .emzame-login-setting .emzame-login-actions .btn.btn-primary:not(:disabled):hover{background:var(--nafiss-dark,#152b6e)}
        .emzame-login-setting .emzame-login-actions .btn.btn-primary:disabled{background:#e2e8f0;color:#94a3b8;opacity:1;box-shadow:none;border:1px solid #e2e8f0}
        .emzame-login-field input#emzame-login-mobile::placeholder{direction:rtl !important;text-align:right !important}
        @media (max-width:720px){.emzame-login-setting{scroll-margin-bottom:calc(var(--emzame-bottom-menu,72px) + 24px + env(safe-area-inset-bottom,0px))}}
        .emzame-login-test-result{scroll-margin-bottom:calc(var(--emzame-bottom-menu,72px) + 24px + env(safe-area-inset-bottom,0px))}
        .emzame-login-success{margin:8px 0 0;font-size:13px;color:#15803d}
        .emzame-login-test{min-height:44px;display:inline-flex;align-items:center;justify-content:center;gap:8px;padding:0 16px;border-radius:8px;border:1px solid #94a3b8;background:transparent;color:inherit;font:inherit;cursor:pointer}
        .emzame-login-test:disabled{opacity:.7;cursor:progress}
        .emzame-login-test .spin{animation:emzame-login-spin 1s linear infinite}
        @keyframes emzame-login-spin{to{transform:rotate(360deg)}}
        .emzame-login-test-result{margin:8px 0 0;font-size:13px}
        .emzame-login-test-result:empty{margin:0}
        .emzame-login-test-result .ok{color:#15803d;font-weight:600}
        .emzame-login-test-result .fail{color:#b91c1c;font-weight:600}
        .emzame-login-test-result .otp-hint{display:block;margin-top:4px;color:#92400e}
        .emzame-login-test-note{font-size:12px;color:#64748b}
        html[data-theme="dark"] .emzame-login-test,.dark .emzame-login-test{border-color:#64748b;color:#e2e8f0}
        html[data-theme="dark"] .emzame-login-test-result .ok,.dark .emzame-login-test-result .ok{color:#4ade80}
        html[data-theme="dark"] .emzame-login-test-result .fail,.dark .emzame-login-test-result .fail{color:#f87171}
        html[data-theme="dark"] .emzame-login-test-result .otp-hint,.dark .emzame-login-test-result .otp-hint{color:#fbbf24}
        html[data-theme="dark"] .emzame-login-test-note,.dark .emzame-login-test-note{color:#94a3b8}
        .emzame-login-success:empty{margin:0}
        .emzame-login-alert.is-otp{border-color:#fcd34d;background:#fffbeb;color:#92400e}
        .emzame-login-alert.is-otp svg{color:#d97706}
        html[data-theme="dark"] .emzame-login-alert.is-otp,.dark .emzame-login-alert.is-otp{background:#2b2410;border-color:#a16207;color:#fde68a}
        html[data-theme="dark"] .emzame-login-alert.is-otp svg,.dark .emzame-login-alert.is-otp svg{color:#fbbf24}
        html[data-theme="dark"] .emzame-login-alert.is-otp .fail,.dark .emzame-login-alert.is-otp .fail{color:#fde68a !important}
        html[data-theme="dark"] .emzame-login-setting .emzame-login-actions .btn.btn-primary:disabled,.dark .emzame-login-setting .emzame-login-actions .btn.btn-primary:disabled{border:1px solid #64748b;background:#1e293b;color:#94a3b8;opacity:1}
        html[data-theme="dark"] .emzame-login-setting .emzame-login-actions .btn.btn-primary:not(:disabled),.dark .emzame-login-setting .emzame-login-actions .btn.btn-primary:not(:disabled){background:#3b4bb8;color:#fff}
        .emzame-login-setting .emzame-login-actions button.emzame-login-test{min-height:44px;height:44px;border:1px solid #64748b !important;background:#fff !important;color:#1e293b !important;border-radius:8px}
        html[data-theme="dark"] .emzame-login-setting .emzame-login-actions button.emzame-login-test,.dark .emzame-login-setting .emzame-login-actions button.emzame-login-test{border:1px solid #94a3b8 !important;background:#1e293b !important;color:#e2e8f0 !important}
        .emzame-login-alert{display:flex;gap:10px;align-items:flex-start;margin-top:10px;padding:10px 12px;border-radius:10px;border:1px solid #fecaca;background:#fef2f2;color:#991b1b;font-size:13px}
        .emzame-login-alert svg{flex:none;margin-top:1px;color:#dc2626}
        .emzame-login-alert .fail{font-weight:600;color:inherit}
        .emzame-login-alert .otp-hint,html[data-theme="dark"] .emzame-login-alert .otp-hint,.dark .emzame-login-alert .otp-hint{display:block;margin-top:4px;color:inherit !important}
        html[data-theme="dark"] .emzame-login-alert,.dark .emzame-login-alert{background:#2a1518;border-color:#7f1d1d;color:#fecaca}
        html[data-theme="dark"] .emzame-login-alert svg,.dark .emzame-login-alert svg{color:#f87171}
        html[data-theme="dark"] .emzame-login-eye,.dark .emzame-login-eye{color:#cbd5e1}
        html[data-theme="dark"] .emzame-login-success,.dark .emzame-login-success{color:#4ade80}
        .emzame-login-actions{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:14px}
        @media (max-width:720px){.emzame-login-grid{grid-template-columns:1fr}.emzame-login-actions .btn,.emzame-login-actions .emzame-login-test{width:100%}}
        html.dark .emzame-login-setting,.dark .emzame-login-setting{background:#0f172a;border-color:#334155;color:#e2e8f0}
        html.dark .emzame-login-setting .hint,.dark .emzame-login-setting .hint,html.dark .emzame-login-field .state,.dark .emzame-login-field .state{color:#94a3b8}
        html.dark .emzame-login-field .state.saved,.dark .emzame-login-field .state.saved{color:#4ade80}
        html.dark .emzame-login-field input,.dark .emzame-login-field input{background:#111c33;border-color:#334155;color:#e2e8f0}
      `}</style>
      <h3 id="emzame-login-title">اطلاعات ورود امضامی</h3>
      <p className="hint">کد ملی، رمز عبور و موبایل حساب امضامی را مدیر وارد می‌کند. مقادیر ذخیره‌شده هیچ‌وقت کامل نمایش داده نمی‌شوند؛ برای تغییر هر مورد، مقدار جدید را بنویسید و ذخیره کنید.</p>
      <div className="emzame-login-grid">
        {FIELDS.map(({ key, label, placeholder, inputMode }) => (
          <div className="emzame-login-field" key={key}>
            <label htmlFor={`emzame-login-${key}`}>{label}</label>
            <span className={`state${status?.[key]?.saved ? ' saved' : ''}`} data-testid={`emzame-login-state-${key}`}>
              {status ? stateText(key, status[key]) : '…'}
            </span>
            <div className={key === 'password' ? 'emzame-login-password' : undefined}>
              <input id={`emzame-login-${key}`} className="mon-mask" data-mon-mask="" type={key === 'mobile' ? 'tel' : key === 'password' && showPassword ? 'text' : 'password'} inputMode={inputMode} dir="ltr"
                autoComplete={key === 'password' ? 'new-password' : 'off'}
                maxLength={key === 'password' ? 200 : 20} placeholder={placeholder}
                value={values[key]} onChange={(e) => setValues({ ...values, [key]: e.target.value })}
                data-testid={`input-emzame-login-${key}`} />
              {key === 'password' && (
                <button type="button" className="emzame-login-eye" onClick={() => setShowPassword((v) => !v)}
                  aria-label={showPassword ? 'پنهان کردن رمز عبور' : 'نمایش رمز عبور'} aria-pressed={showPassword}
                  aria-controls="emzame-login-password" data-testid="button-toggle-emzame-password">
                  {showPassword ? <EyeOff size={20} aria-hidden="true" /> : <Eye size={20} aria-hidden="true" />}
                </button>
              )}
            </div>
          </div>
        ))}
      </div>
      <div className="emzame-login-actions">
        <button type="button" className="btn btn-primary" onClick={save} disabled={saving || !dirty} data-testid="button-save-emzame-login" style={{ minHeight: 44 }}>
          {saving ? 'در حال ذخیره…' : 'ذخیره'}
        </button>
        <button type="button" className="emzame-login-test" onClick={testConnection} disabled={testing || saving}
          aria-busy={testing} data-testid="button-test-emzame-login">
          {testing && <Loader2 size={18} className="spin" aria-hidden="true" />}
          {testing ? 'در حال تست…' : 'تست اتصال'}
        </button>
        {dirty && <span className="emzame-login-test-note">تست اتصال با اطلاعات ذخیره‌شده انجام می‌شود؛ ابتدا تغییرات را ذخیره کنید.</span>}
        {status && !status.canSave && <span role="alert" style={{ fontSize: 13, color: '#b91c1c' }}>کلید رمزنگاری تنظیمات روی سرور در دسترس نیست.</span>}
      </div>
      <p role="status" aria-live="polite" className="emzame-login-success" data-testid="emzame-login-success">{message ?? ''}</p>
      <div ref={resultRef} role="status" aria-live="polite" className="emzame-login-test-result" data-testid="emzame-login-test-result">
        {testResult?.ok && <span className="ok">{testResult.text}</span>}
        {testResult && !testResult.ok && (
          <div role={testResult.otp ? 'status' : 'alert'} className={'emzame-login-alert' + (testResult.otp ? ' is-otp' : '')} data-testid="emzame-login-test-alert">
            {testResult.otp ? <MessageSquareText size={18} aria-hidden="true" /> : <AlertTriangle size={18} aria-hidden="true" />}
            <div>
              <span className="fail">{testResult.text}</span>
              {testResult.hint && <span className="otp-hint" data-testid="emzame-login-test-otp-hint">{testResult.hint}</span>}
              {testResult.hint && otpStep === null && (
                <button type="button" className="efs-btn efs-btn-primary emzame-otp-start" onClick={() => setOtpStep(0)} data-testid="button-emzame-test-otp-start">
                  <KeyRound size={18} aria-hidden="true" />ادامه با کد پیامکی
                </button>
              )}
            </div>
          </div>
        )}
        {otpStep !== null && (
          <div className="efs-sheet efs-inline" data-testid="emzame-test-otp-wizard">
            <StepProgress steps={OTP_STEPS} current={otpStep} />
            {otpStep === 0 && <OtpRequestStep requestPath="/contracts/emzame-login-settings/test/otp/request" mobileLast2={status?.mobile?.last2 ?? null} onSent={() => setOtpStep(1)} onCancel={() => setOtpStep(null)} />}
            {otpStep === 1 && <OtpCodeStep requestPath="/contracts/emzame-login-settings/test/otp/request" verifyPath="/contracts/emzame-login-settings/test/otp/verify" mobileLast2={status?.mobile?.last2 ?? null}
              onVerified={(exp) => { setOtpDoneUntil(exp); setOtpStep(2); }} onBack={() => setOtpStep(0)} />}
            {otpStep === 2 && (
              <div className="efs-step-body" data-testid="emzame-test-otp-done">
                <p className="efs-lead" style={{ display: 'flex', gap: 8, alignItems: 'center' }}><CheckCircle2 size={20} color="#16a34a" aria-hidden="true" />ورود با کد پیامکی موفق بود؛ اتصال به امضامی برقرار است.</p>
                <p className="efs-sub">{'هیچ قراردادی ارسال نشد. ورود امضامی' + (otpDoneUntil ? ' تا حدود ساعت ' + faTime(otpDoneUntil) : '') + ' فعال می‌ماند و ارسال‌ها در این مدت کد جدید نمی‌خواهند.'}</p>
                <div className="efs-actions"><button type="button" className="efs-btn efs-btn-ghost" onClick={() => setOtpStep(null)}>بستن</button></div>
              </div>
            )}
          </div>
        )}
      </div>
      {error && <p role="alert" style={{ margin: '8px 0 0', fontSize: 13, color: '#b91c1c' }}>{error}</p>}
    </section>
  );
}
