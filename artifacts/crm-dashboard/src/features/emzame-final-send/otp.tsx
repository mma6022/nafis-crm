/* t1228 «ارسال نهایی قراردادها» + «تست اتصال»: shared pieces of the SMS-code (OTP) step wizard.
   The code typed here goes straight to the CRM API and on to Emzami; it is never stored or logged. */
import { useEffect, useRef, useState } from 'react';
import { Check, Loader2, MessageSquareText, RotateCcw } from 'lucide-react';
import { useQuery } from '@tanstack/react-query';

export type PostResult = { ok: boolean; status: number; data: any };
export async function postJson(path: string, body?: unknown): Promise<PostResult> {
  try {
    const res = await fetch('/api' + path, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: body === undefined ? undefined : JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    return { ok: res.ok, status: res.status, data };
  } catch { return { ok: false, status: 0, data: { message: 'ارتباط با سرور برقرار نشد.' } }; }
}
export async function getJson<T>(path: string): Promise<T> {
  const res = await fetch('/api' + path, { credentials: 'include' });
  if (!res.ok) throw new Error(String(res.status));
  return res.json() as Promise<T>;
}
export type FinalSendMe = { canUse: boolean; enabled: boolean; count: number };
export function useFinalSendMe(enabled = true) {
  return useQuery<FinalSendMe>({ queryKey: ['efs-me'], enabled, staleTime: 60_000, retry: false,
    queryFn: () => getJson<FinalSendMe>('/contracts/final-send/me').catch(() => ({ canUse: false, enabled: false, count: 0 })) });
}

export const fa = (s: unknown) => String(s ?? '').replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[Number(d)]);
/** t1228 r2 (Armita): Persian (۰–۹) and Arabic (٠–٩) digits → Latin; everything that is not a digit is dropped. */
export const toLatinDigits = (s: string) => s.replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d))).replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d))).replace(/\D/g, '');
export const msgOf = (r: PostResult, fallback: string) => (typeof r.data?.message === 'string' && r.data.message) || fallback;
export function faTime(iso?: string | null) {
  if (!iso) return '';
  try { return new Date(iso).toLocaleTimeString('fa-IR', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Tehran' }); } catch { return ''; }
}
export function faDateTime(iso?: string | null) {
  if (!iso) return '';
  try { return new Date(iso).toLocaleString('fa-IR', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Tehran' }); } catch { return ''; }
}

/** Step indicator: «مرحلهٔ ۲ از ۴» + numbered dots with labels. */
export function StepProgress({ steps, current }: { steps: string[]; current: number }) {
  return (
    <div className="efs-progress" data-testid="efs-progress">
      <div className="efs-progress-text">{'مرحلهٔ ' + fa(current + 1) + ' از ' + fa(steps.length)}</div>
      <ol className="efs-steps" aria-label="مراحل">
        {steps.map((label, i) => (
          <li key={label} className={i < current ? 'is-done' : i === current ? 'is-on' : ''} aria-current={i === current ? 'step' : undefined}>
            <span className="efs-dot">{i < current ? <Check size={14} aria-hidden="true" /> : fa(i + 1)}</span>
            <span className="efs-step-label">{label}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}

function useCountdown() {
  const [left, setLeft] = useState(0);
  useEffect(() => { if (left <= 0) return; const t = window.setTimeout(() => setLeft((v) => v - 1), 1000); return () => window.clearTimeout(t); }, [left]);
  return [left, setLeft] as const;
}

/** «دریافت کد»: asks Emzami to SMS the code to the account mobile (only the last 2 digits are shown). */
export function OtpRequestStep({ requestPath, mobileLast2, onSent, onCancel, cancelLabel = 'انصراف' }: {
  requestPath: string; mobileLast2: string | null; onSent: (last2: string | null) => void; onCancel?: () => void; cancelLabel?: string;
}) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [wait, setWait] = useCountdown();
  const send = async () => {
    setBusy(true); setError(null);
    const r = await postJson(requestPath);
    setBusy(false);
    if (r.ok) { onSent(r.data?.mobileLast2 ?? mobileLast2); return; }
    if (r.data?.retryAfterSec) setWait(Number(r.data.retryAfterSec));
    setError(msgOf(r, 'درخواست کد انجام نشد.'));
  };
  return (
    <div className="efs-step-body" data-testid="efs-otp-request">
      <div className="efs-otp-icon" aria-hidden="true"><MessageSquareText size={26} /></div>
      <p className="efs-lead">امضامی برای ورود، یک کد ۴ رقمی پیامک می‌کند.</p>
      <p className="efs-sub">{mobileLast2 ? <>کد به موبایل حساب امضامی که به <b dir="ltr">‎…{fa(mobileLast2)}</b> ختم می‌شود فرستاده می‌شود.</> : 'موبایل ورود امضامی ثبت نشده است؛ اول آن را در کارت «اطلاعات ورود امضامی» وارد کنید.'}</p>
      {error && <p className="efs-error" role="alert">{error}{wait > 0 ? ' (' + fa(wait) + ' ثانیه)' : ''}</p>}
      <div className="efs-actions efs-actions-code">
        <button type="button" className="efs-btn efs-btn-primary" onClick={send} disabled={busy || wait > 0 || !mobileLast2} data-testid="button-efs-request-otp">
          {busy && <Loader2 size={18} className="efs-spin" aria-hidden="true" />}{busy ? 'در حال درخواست…' : wait > 0 ? 'ارسال کد (' + fa(wait) + ' ثانیه)' : 'ارسال کد پیامکی ←'}
        </button>
        {onCancel && <button type="button" className="efs-btn efs-btn-ghost" onClick={onCancel} disabled={busy}>{cancelLabel === 'بازگشت' ? '→ بازگشت' : cancelLabel}</button>}
      </div>
    </div>
  );
}

/** «وارد کردن کد»: the 4-digit code from the SMS. */
export function OtpCodeStep({ verifyPath, requestPath, mobileLast2, onVerified, onBack, verifyLabel = 'تأیید کد' }: {
  verifyPath: string; requestPath: string; mobileLast2: string | null; onVerified: (expiresAt: string | null) => void; onBack?: () => void; verifyLabel?: string;
}) {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [info, setInfo] = useState<string | null>(null);
  const [wait, setWait] = useCountdown();
  const input = useRef<HTMLInputElement | null>(null);
  useEffect(() => { setWait(60); input.current?.focus(); }, [setWait]);
  const verify = async () => {
    if (code.length !== 4 || busy) return;
    setBusy(true); setError(null); setInfo(null);
    const latinCode = toLatinDigits(code); // t1228 r2: always Latin digits before submit (backend normalizes again)
    if (latinCode.length !== 4) return;
    const r = await postJson(verifyPath, { code: latinCode });
    setBusy(false);
    if (r.ok) { setCode(''); onVerified(r.data?.expiresAt ?? null); return; }
    setError(msgOf(r, 'کد پذیرفته نشد.'));
    if (r.data?.error === 'otp_not_requested' || r.data?.error === 'otp_too_many_attempts') setCode('');
  };
  const resend = async () => {
    setError(null); setInfo(null);
    const r = await postJson(requestPath);
    if (r.ok) { setWait(60); setInfo('کد جدید پیامک شد.'); return; }
    if (r.data?.retryAfterSec) setWait(Number(r.data.retryAfterSec));
    setError(msgOf(r, 'درخواست کد انجام نشد.'));
  };
  return (
    <form className="efs-step-body" data-testid="efs-otp-code" onSubmit={(e) => { e.preventDefault(); void verify(); }}>
      <label className="efs-lead" htmlFor="efs-otp-input">کد ۴ رقمی پیامک‌شده را وارد کنید</label>
      <p className="efs-sub">{mobileLast2 ? <>پیامک به موبایل <b dir="ltr">‎…{fa(mobileLast2)}</b> رفته است.</> : null}</p>
      <input id="efs-otp-input" ref={input} className="efs-otp-input mon-mask" data-mon-mask="" dir="ltr" inputMode="numeric" autoComplete="one-time-code" maxLength={8} pattern="[0-9۰-۹٠-٩]*" name="one-time-code"
        value={fa(code)} onChange={(e) => setCode(toLatinDigits(e.target.value).slice(0, 4))} placeholder="– – – –" aria-describedby="efs-otp-help" data-testid="input-efs-otp" />
      <span id="efs-otp-help" className="efs-note">کد فقط برای همین ورود استفاده می‌شود و جایی ذخیره نمی‌شود.</span>
      {error && <p className="efs-error" role="alert">{error}</p>}
      {info && <p className="efs-ok" role="status">{info}</p>}
      {/* t1228 r2 (Armita): CRM order in RTL — forward on the LEFT with «←», resend in the middle, «→ بازگشت» on the RIGHT.
          DOM order is forward → resend → back; on phones they stack and the primary stays on top. */}
      <div className="efs-actions efs-actions-code">
        <button type="submit" className="efs-btn efs-btn-primary" disabled={busy || code.length !== 4} data-testid="button-efs-verify-otp">
          {busy && <Loader2 size={18} className="efs-spin" aria-hidden="true" />}{busy ? 'در حال بررسی…' : verifyLabel + ' ←'}
        </button>
        <button type="button" className="efs-btn efs-btn-ghost" onClick={resend} disabled={busy || wait > 0} data-testid="button-efs-resend-otp">
          <RotateCcw size={16} aria-hidden="true" />{wait > 0 ? 'ارسال دوباره (' + fa(wait) + ' ثانیه)' : 'ارسال دوباره کد'}
        </button>
        {onBack && <button type="button" className="efs-btn efs-btn-link efs-btn-back" onClick={onBack} disabled={busy} data-testid="button-efs-back">→ بازگشت</button>}
      </div>
    </form>
  );
}
