/* FSD-111 «اتصال ربات واتساپ» — 3-step masked wizard wired to /api/whatsapp-bot/config (super admin only).
   Step 1: Meta IDs & copyable Webhook URL → Step 2: Masked secrets (Access Token, App Secret, Verify Token) → Step 3: Summary & Save (never displays raw secrets). */
import { useState } from 'react';
import { Check, Copy, RefreshCw, ShieldCheck } from 'lucide-react';
import { Wizard } from '@/features/social-hub/ui';
import { toLatin } from '@/features/bale-bot/api';
import { errText, PlatformDot, waBotApi, type WaBotConfig } from './api';

const WA_WEBHOOK_BASE = 'https://crm.nafisvam.com';

function normalizeDigits(raw: string): string {
  return toLatin(raw).replace(/[^0-9]/g, '');
}

function generateLocalVerifyToken(): string {
  const bytes = new Uint8Array(18);
  window.crypto.getRandomValues(bytes);
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // fallback below
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export function WhatsAppBotWizard({
  config,
  onClose,
  onDone,
  toast,
}: {
  config: WaBotConfig | null;
  onClose: () => void;
  onDone: (saved: WaBotConfig) => void;
  toast: (t: string) => void;
}) {
  const isEdit = Boolean(config?.connected || config?.phoneNumberId || config?.hasAccessToken);
  const webhookUrl = WA_WEBHOOK_BASE + (config?.webhookPath || '/api/whatsapp/webhook');

  const [step, setStep] = useState(0);
  const [phoneNumberId, setPhoneNumberId] = useState(config?.phoneNumberId ?? '');
  const [wabaId, setWabaId] = useState(config?.wabaId ?? '');
  const [accessToken, setAccessToken] = useState('');
  const [appSecret, setAppSecret] = useState('');
  const [verifyToken, setVerifyToken] = useState('');
  const [copiedHook, setCopiedHook] = useState(false);
  const [copiedVerify, setCopiedVerify] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const phoneOk = /^\d{5,30}$/.test(phoneNumberId);
  const wabaOk = !wabaId || /^\d{5,30}$/.test(wabaId);
  const step1Ok = phoneOk && wabaOk;

  const trimmedAccess = accessToken.trim();
  const trimmedSecret = appSecret.trim();
  const trimmedVerify = verifyToken.trim();

  const accessOk = trimmedAccess ? trimmedAccess.length >= 20 : Boolean(config?.hasAccessToken);
  const secretOk = !trimmedSecret || trimmedSecret.length >= 16;
  const verifyOk = trimmedVerify ? trimmedVerify.length >= 8 : Boolean(config?.hasVerifyToken);
  const step2Ok = accessOk && secretOk && verifyOk;

  const handleCopyWebhook = async () => {
    const ok = await copyText(webhookUrl);
    if (ok) {
      setCopiedHook(true);
      toast('نشانی وب‌هوک کپی شد.');
      window.setTimeout(() => setCopiedHook(false), 2000);
    } else {
      toast('کپی انجام نشد؛ نشانی را دستی کپی کنید.');
    }
  };

  const handleGenerateVerify = () => {
    const tok = generateLocalVerifyToken();
    setVerifyToken(tok);
    setCopiedVerify(false);
    setErr('');
    toast('توکن تأیید جدید تولید شد؛ آن را کپی کنید و در پنل متا قرار دهید.');
  };

  const handleCopyVerify = async () => {
    if (!trimmedVerify) return;
    const ok = await copyText(trimmedVerify);
    if (ok) {
      setCopiedVerify(true);
      toast('توکن تأیید کپی شد.');
      window.setTimeout(() => setCopiedVerify(false), 2000);
    }
  };

  const save = async () => {
    setBusy(true);
    setErr('');
    try {
      const body: Record<string, string> = { phoneNumberId };
      if (wabaId) body.wabaId = wabaId;
      if (trimmedAccess) body.accessToken = trimmedAccess;
      if (trimmedSecret) body.appSecret = trimmedSecret;
      if (trimmedVerify) body.verifyToken = trimmedVerify;
      const saved = await waBotApi<WaBotConfig>('/config', 'POST', body);
      setAccessToken('');
      setAppSecret('');
      setVerifyToken('');
      onDone(saved);
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const back = (
    <>
      <button
        type="button"
        className="sh-btn ghost"
        onClick={() => {
          setErr('');
          if (step) setStep(step - 1);
          else onClose();
        }}
        data-testid="sb-wa-back"
      >
        {step ? '→ قبلی' : 'انصراف'}
      </button>
      <span className="sh-sp" />
    </>
  );

  const secretStatusLabel = (typed: string, saved?: boolean, optional = false) => {
    if (typed) return saved ? 'تغییر داده می‌شود' : 'ثبت می‌شود';
    if (saved) return 'ثبت شده';
    return optional ? 'تنظیم نشده' : 'وارد نشده';
  };

  return (
    <Wizard
      title={isEdit ? 'ویرایش تنظیمات ربات واتساپ' : 'وصل کردن ربات واتساپ'}
      steps={['شناسه‌های متا و وب‌هوک', 'کلیدها و توکن‌های امنیتی', 'بررسی و ذخیره']}
      cur={step}
      onClose={onClose}
      short
      testId="sb-wa-bot-wz"
      foot={
        step === 0 ? (
          <>
            {back}
            <button
              type="button"
              className="sh-btn pri"
              disabled={!step1Ok}
              onClick={() => {
                setErr('');
                setStep(1);
              }}
              data-testid="sb-wa-next-1"
            >
              ادامه ←
            </button>
          </>
        ) : step === 1 ? (
          <>
            {back}
            <button
              type="button"
              className="sh-btn pri"
              disabled={!step2Ok}
              onClick={() => {
                setErr('');
                setStep(2);
              }}
              data-testid="sb-wa-next-2"
            >
              بررسی و ادامه ←
            </button>
          </>
        ) : (
          <>
            {back}
            <button
              type="button"
              className="sh-btn pri"
              disabled={busy || !step1Ok || !step2Ok}
              onClick={() => void save()}
              data-testid="sb-wa-save"
            >
              {busy ? 'در حال ذخیره…' : isEdit ? 'ذخیره تغییرات' : 'ذخیره و اتصال ربات واتساپ'}
            </button>
          </>
        )
      }
    >
      {step === 0 ? (
        <div className="sh-stack" data-testid="sb-wa-step1">
          <div className="sb-wa-banner">
            <PlatformDot p="whatsapp" size={32} />
            <div>
              <strong>اتصال رسمی با <bdi dir="ltr">Meta Cloud API</bdi></strong>
              <p>
                شناسه‌ها را از بخش <bdi dir="ltr">WhatsApp › API Setup</bdi> در پنل توسعه‌دهندگان متا بردارید و نشانی وب‌هوک زیر را در بخش <bdi dir="ltr">Webhook</bdi> ثبت کنید.
              </p>
            </div>
          </div>

          <label className="sh-frow">
            <span className="sh-lbl">شناسهٔ شماره واتساپ (<bdi dir="ltr">Phone Number ID</bdi>) *</span>
            <div className="sh-fld">
              <input
                type="text"
                inputMode="numeric"
                autoComplete="off"
                dir="ltr"
                value={phoneNumberId}
                placeholder="مثلاً 104298374651234"
                onChange={(e) => setPhoneNumberId(normalizeDigits(e.target.value))}
                data-testid="sb-wa-phone-id"
              />
            </div>
          </label>
          {phoneNumberId && !phoneOk ? (
            <p className="sh-err" role="alert">شناسهٔ شماره باید عددی و بین ۵ تا ۳۰ رقم باشد.</p>
          ) : null}

          <label className="sh-frow">
            <span className="sh-lbl">شناسهٔ حساب کسب‌وکار (<bdi dir="ltr">WABA ID</bdi>) — اختیاری</span>
            <div className="sh-fld">
              <input
                type="text"
                inputMode="numeric"
                autoComplete="off"
                dir="ltr"
                value={wabaId}
                placeholder="مثلاً 109823475612345"
                onChange={(e) => setWabaId(normalizeDigits(e.target.value))}
                data-testid="sb-wa-waba-id"
              />
            </div>
          </label>
          {wabaId && !wabaOk ? (
            <p className="sh-err" role="alert">شناسهٔ حساب باید عددی و بین ۵ تا ۳۰ رقم باشد.</p>
          ) : null}

          <div className="sh-frow">
            <span className="sh-lbl">نشانی وب‌هوک (<bdi dir="ltr">Webhook URL</bdi>)</span>
            <div className="sb-wa-copyrow">
              <div className="sh-fld" style={{ flex: 1 }}>
                <input
                  type="text"
                  readOnly
                  dir="ltr"
                  value={webhookUrl}
                  onFocus={(e) => e.currentTarget.select()}
                  data-testid="sb-wa-webhook-url"
                />
              </div>
              <button
                type="button"
                className="sh-btn sec sm"
                onClick={() => void handleCopyWebhook()}
                data-testid="sb-wa-copy-webhook"
              >
                {copiedHook ? <><Check size={14} aria-hidden="true" />کپی شد</> : <><Copy size={14} aria-hidden="true" />کپی</>}
              </button>
            </div>
          </div>
        </div>
      ) : step === 1 ? (
        <div className="sh-stack" data-testid="sb-wa-step2">
          {(config?.hasAccessToken || config?.hasAppSecret || config?.hasVerifyToken) ? (
            <div className="sb-wa-badges" data-testid="sb-wa-saved-badges">
              {config.hasAccessToken ? <span className="sh-chip ok"><Check size={13} aria-hidden="true" /><bdi dir="ltr">Access Token</bdi> ذخیره شده</span> : null}
              {config.hasAppSecret ? <span className="sh-chip ok"><Check size={13} aria-hidden="true" /><bdi dir="ltr">App Secret</bdi> ذخیره شده</span> : null}
              {config.hasVerifyToken ? <span className="sh-chip ok"><Check size={13} aria-hidden="true" /><bdi dir="ltr">Verify Token</bdi> ذخیره شده</span> : null}
            </div>
          ) : null}

          <label className="sh-frow">
            <span className="sh-lbl"><bdi dir="ltr">Access Token</bdi>{config?.hasAccessToken ? '' : ' *'}</span>
            <div className="sh-fld">
              <input
                type="password"
                autoComplete="new-password"
                dir="ltr"
                value={accessToken}
                placeholder={config?.hasAccessToken ? 'در صورت خالی بودن، مقدار قبلی حفظ می‌شود' : 'توکن دائمی سیستم متا (حداقل ۲۰ نویسه)'}
                onChange={(e) => setAccessToken(e.target.value)}
                data-testid="sb-wa-access-token"
              />
            </div>
          </label>
          {trimmedAccess && trimmedAccess.length < 20 ? (
            <p className="sh-err" role="alert"><bdi dir="ltr">Access Token</bdi> باید حداقل ۲۰ نویسه باشد.</p>
          ) : null}

          <label className="sh-frow">
            <span className="sh-lbl"><bdi dir="ltr">App Secret</bdi> — اختیاری</span>
            <div className="sh-fld">
              <input
                type="password"
                autoComplete="new-password"
                dir="ltr"
                value={appSecret}
                placeholder={config?.hasAppSecret ? 'در صورت خالی بودن، مقدار قبلی حفظ می‌شود' : 'برای تأیید امضای وب‌هوک متا (حداقل ۱۶ نویسه)'}
                onChange={(e) => setAppSecret(e.target.value)}
                data-testid="sb-wa-app-secret"
              />
            </div>
          </label>
          {trimmedSecret && trimmedSecret.length < 16 ? (
            <p className="sh-err" role="alert"><bdi dir="ltr">App Secret</bdi> باید حداقل ۱۶ نویسه باشد.</p>
          ) : null}

          <div className="sh-frow">
            <div className="sb-wa-lblrow">
              <span className="sh-lbl"><bdi dir="ltr">Verify Token</bdi>{config?.hasVerifyToken ? '' : ' *'}</span>
              <div className="sh-row" style={{ gap: 6 }}>
                {trimmedVerify ? (
                  <button
                    type="button"
                    className="sh-btn ghost sm"
                    onClick={() => void handleCopyVerify()}
                    data-testid="sb-wa-copy-verify"
                  >
                    {copiedVerify ? <><Check size={13} aria-hidden="true" />کپی شد</> : <><Copy size={13} aria-hidden="true" />کپی</>}
                  </button>
                ) : null}
                <button
                  type="button"
                  className="sh-btn ghost sm"
                  onClick={handleGenerateVerify}
                  data-testid="sb-wa-gen-verify"
                >
                  <RefreshCw size={13} aria-hidden="true" />تولید خودکار
                </button>
              </div>
            </div>
            <div className="sh-fld">
              <input
                type="password"
                autoComplete="new-password"
                dir="ltr"
                value={verifyToken}
                placeholder={config?.hasVerifyToken ? 'در صورت خالی بودن، مقدار قبلی حفظ می‌شود' : 'حداقل ۸ نویسه (برای تأیید وب‌هوک در پنل متا)'}
                onChange={(e) => {
                  setVerifyToken(e.target.value);
                  setCopiedVerify(false);
                }}
                data-testid="sb-wa-verify-token"
              />
            </div>
          </div>
          {trimmedVerify && trimmedVerify.length < 8 ? (
            <p className="sh-err" role="alert"><bdi dir="ltr">Verify Token</bdi> باید حداقل ۸ نویسه باشد.</p>
          ) : null}
        </div>
      ) : (
        <div className="sh-stack" data-testid="sb-wa-step3">
          <div className="sh-sumbox">
            <div className="sh-sumr">
              <span className="sh-lbl">شناسهٔ شماره (<bdi dir="ltr">Phone Number ID</bdi>)</span>
              <b><bdi dir="ltr">{phoneNumberId}</bdi></b>
            </div>
            <div className="sh-sumr">
              <span className="sh-lbl">شناسهٔ حساب (<bdi dir="ltr">WABA ID</bdi>)</span>
              <b>{wabaId ? <bdi dir="ltr">{wabaId}</bdi> : 'تنظیم نشده'}</b>
            </div>
            <div className="sh-sumr">
              <span className="sh-lbl">نشانی وب‌هوک (<bdi dir="ltr">Webhook URL</bdi>)</span>
              <b style={{ overflowWrap: 'anywhere' }}><bdi dir="ltr">{webhookUrl}</bdi></b>
            </div>
            <div className="sh-sumr">
              <span className="sh-lbl"><bdi dir="ltr">Access Token</bdi></span>
              <span className={'sh-chip ' + (trimmedAccess || config?.hasAccessToken ? 'ok' : '')}>
                {secretStatusLabel(trimmedAccess, config?.hasAccessToken)}
              </span>
            </div>
            <div className="sh-sumr">
              <span className="sh-lbl"><bdi dir="ltr">App Secret</bdi></span>
              <span className={'sh-chip ' + (trimmedSecret || config?.hasAppSecret ? 'ok' : '')}>
                {secretStatusLabel(trimmedSecret, config?.hasAppSecret, true)}
              </span>
            </div>
            <div className="sh-sumr">
              <span className="sh-lbl"><bdi dir="ltr">Verify Token</bdi></span>
              <span className={'sh-chip ' + (trimmedVerify || config?.hasVerifyToken ? 'ok' : '')}>
                {secretStatusLabel(trimmedVerify, config?.hasVerifyToken)}
              </span>
            </div>
          </div>
          <p className="sh-sub" style={{ margin: 0 }}>
            <ShieldCheck size={14} aria-hidden="true" style={{ verticalAlign: '-2px', marginInlineEnd: 4 }} />
            کلیدها و توکن‌های امنیتی به‌صورت رمزنگاری‌شده در سرور ذخیره می‌شوند و هیچ‌گاه در پنل نمایش داده نمی‌شوند.
          </p>
          {err ? <p className="sh-err" role="alert" data-testid="sb-wa-err">{err}</p> : null}
        </div>
      )}
    </Wizard>
  );
}
