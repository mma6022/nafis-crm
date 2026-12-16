import { useEffect, useState } from 'react';
import { Eye, EyeOff, Loader2 } from 'lucide-react';

type FieldStatus = { saved: boolean; source: 'settings' | 'env' | null; last2?: string | null };
type Status = { canSave: boolean; nationalCode: FieldStatus; password: FieldStatus; mobile: FieldStatus };
type Field = 'nationalCode' | 'password' | 'mobile';
type TestResult = { ok: boolean; text: string; hint?: string };
const OTP_HINT = 'به نظر می‌رسد امضامی برای ورود، کد پیامکی (کد تأیید) می‌خواهد. این CRM فعلاً کد پیامکی را ارسال نمی‌کند؛ اگر تست اتصال این پیام را نشان داد، به تیم فنی اطلاع دهید.';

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

  useEffect(() => {
    let alive = true;
    fetch('/api/contracts/emzame-login-settings', { credentials: 'include' })
      .then(async (res) => { if (res.ok && alive) setStatus(await res.json()); })
      .catch(() => undefined);
    return () => { alive = false; };
  }, []);

  // t1220 «تست اتصال»: tests the saved credentials (with env fallback), not unsaved typing.
  const testConnection = async () => {
    setTesting(true); setTestResult(null);
    try {
      const res = await fetch('/api/contracts/emzame-login-settings/test', { method: 'POST', credentials: 'include' });
      const data = await res.json().catch(() => ({} as Record<string, unknown>));
      if (res.ok && data?.ok === true) { setTestResult({ ok: true, text: 'اتصال به امضامی برقرار است' }); return; }
      let reason = typeof data?.persianMessage === 'string' && data.persianMessage ? data.persianMessage
        : typeof data?.message === 'string' && data.message ? data.message
        : typeof data?.providerCode === 'string' && data.providerCode ? data.providerCode : 'پاسخ نامشخص از سرور';
      if (data?.otpRequired === true && !data?.persianMessage) reason = 'امضامی کد پیامکی (کد تأیید) خواسته است';
      const otp = data?.otpRequired === true || /otp|کد\s*(تایید|تأیید|یکبار)/i.test(`${data?.providerCode ?? ''} ${reason}`);
      setTestResult({ ok: false, text: `اتصال ناموفق: ${reason}`, ...(otp ? { hint: OTP_HINT } : {}) });
    } catch { setTestResult({ ok: false, text: 'اتصال ناموفق: ارتباط با سرور برقرار نشد.' }); }
    finally { setTesting(false); }
  };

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
        .emzame-login-actions .btn:disabled{opacity:.6;cursor:not-allowed}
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
        html[data-theme="dark"] .emzame-login-actions .btn:disabled,.dark .emzame-login-actions .btn:disabled{border:1px solid #64748b;opacity:1;color:#cbd5e1}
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
              <input id={`emzame-login-${key}`} type={key === 'password' && showPassword ? 'text' : 'password'} inputMode={inputMode} dir="ltr"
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
      <div role="status" aria-live="polite" className="emzame-login-test-result" data-testid="emzame-login-test-result">
        {testResult && <span className={testResult.ok ? 'ok' : 'fail'}>{testResult.text}</span>}
        {testResult?.hint && <span className="otp-hint" data-testid="emzame-login-test-otp-hint">{testResult.hint}</span>}
      </div>
      {error && <p role="alert" style={{ margin: '8px 0 0', fontSize: 13, color: '#b91c1c' }}>{error}</p>}
    </section>
  );
}
