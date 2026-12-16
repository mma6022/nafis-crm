import { useEffect, useState } from 'react';

type FieldStatus = { saved: boolean; source: 'settings' | 'env' | null; last2?: string | null };
type Status = { canSave: boolean; nationalCode: FieldStatus; password: FieldStatus; mobile: FieldStatus };
type Field = 'nationalCode' | 'password' | 'mobile';

const FIELDS: Array<{ key: Field; label: string; placeholder: string; inputMode: 'numeric' | 'tel' | 'text' }> = [
  { key: 'nationalCode', label: 'کد ملی', placeholder: 'کد ملی ۱۰ رقمی', inputMode: 'numeric' },
  { key: 'password', label: 'رمز عبور', placeholder: 'رمز عبور امضامی', inputMode: 'text' },
  { key: 'mobile', label: 'موبایل', placeholder: '09xxxxxxxxx', inputMode: 'tel' },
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

  useEffect(() => {
    let alive = true;
    fetch('/api/contracts/emzame-login-settings', { credentials: 'include' })
      .then(async (res) => { if (res.ok && alive) setStatus(await res.json()); })
      .catch(() => undefined);
    return () => { alive = false; };
  }, []);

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
      setMessage('اطلاعات ورود امضامی ذخیره شد.');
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
        .emzame-login-field input{width:100%;box-sizing:border-box;min-height:42px;padding:0 12px;border-radius:8px;border:1px solid #cbd5e1;background:#fff;color:inherit}
        .emzame-login-actions{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-top:14px}
        @media (max-width:720px){.emzame-login-grid{grid-template-columns:1fr}.emzame-login-actions .btn{width:100%}}
        html.dark .emzame-login-setting,.dark .emzame-login-setting{background:#0f172a;border-color:#334155;color:#e2e8f0}
        html.dark .emzame-login-setting .hint,.dark .emzame-login-setting .hint,html.dark .emzame-login-field .state,.dark .emzame-login-field .state{color:#94a3b8}
        html.dark .emzame-login-field .state.saved,.dark .emzame-login-field .state.saved{color:#4ade80}
        html.dark .emzame-login-field input,.dark .emzame-login-field input{background:#111c33;border-color:#334155;color:#e2e8f0}
      `}</style>
      <h3 id="emzame-login-title">اطلاعات ورود امضامی</h3>
      <p className="hint">کد ملی، رمز عبور و موبایل حساب امضامی را مدیر وارد می‌کند. مقادیر ذخیره‌شده هرگز نمایش داده نمی‌شوند؛ برای تغییر هر مورد، مقدار جدید را بنویسید و ذخیره کنید.</p>
      <div className="emzame-login-grid">
        {FIELDS.map(({ key, label, placeholder, inputMode }) => (
          <div className="emzame-login-field" key={key}>
            <label htmlFor={`emzame-login-${key}`}>{label}</label>
            <span className={`state${status?.[key]?.saved ? ' saved' : ''}`} data-testid={`emzame-login-state-${key}`}>
              {status ? stateText(key, status[key]) : '…'}
            </span>
            <input id={`emzame-login-${key}`} type="password" inputMode={inputMode} dir="ltr" autoComplete="new-password"
              maxLength={key === 'password' ? 200 : 20} placeholder={placeholder}
              value={values[key]} onChange={(e) => setValues({ ...values, [key]: e.target.value })}
              data-testid={`input-emzame-login-${key}`} />
          </div>
        ))}
      </div>
      <div className="emzame-login-actions">
        <button type="button" className="btn btn-primary" onClick={save} disabled={saving || !dirty} data-testid="button-save-emzame-login" style={{ minHeight: 42 }}>
          {saving ? 'در حال ذخیره…' : 'ذخیره'}
        </button>
        {status && !status.canSave && <span role="alert" style={{ fontSize: 13, color: '#b91c1c' }}>کلید رمزنگاری تنظیمات روی سرور در دسترس نیست.</span>}
      </div>
      {message && <p role="status" style={{ margin: '8px 0 0', fontSize: 13, color: '#15803d' }}>{message}</p>}
      {error && <p role="alert" style={{ margin: '8px 0 0', fontSize: 13, color: '#b91c1c' }}>{error}</p>}
    </section>
  );
}
