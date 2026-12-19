/* «اتصال کانال واتساپ» — 3-step wizard (flag.social_channels_whatsapp_whapi_v1).
   Step 1: personal WhatsApp account (Whapi.Cloud API token, masked) → Step 2: pick a @newsletter channel → Step 3: confirm & add. */
import { useEffect, useState } from 'react';
import { Check, MessageCircle } from 'lucide-react';
import { Wizard } from '@/features/social-hub/ui';
import { errText, fa, sbApi, PlatformDot } from './api';

export type WaAccount = {
  id: number;
  label: string;
  baseUrl: string;
  hasToken: boolean;
  tokenMasked: string | null;
  phone: string | null;
  status: string;
  channelCount: number;
};
export type WaNewsletter = { id: string; name: string; role: string | null; canPost: boolean; subscribers: number | null; picture: string | null; alreadyAdded: boolean };

export const WA_ROLE_FA: Record<string, string> = { owner: 'مالک', admin: 'مدیر', subscriber: 'فقط دنبال‌کننده', guest: 'مهمان' };

export function WhatsAppChannelWizard({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [step, setStep] = useState(0);
  const [accounts, setAccounts] = useState<WaAccount[]>([]);
  const [accountId, setAccountId] = useState<number | null>(null); // existing account chosen in step 1
  const [token, setToken] = useState('');
  const [label, setLabel] = useState('');
  const [account, setAccount] = useState<WaAccount | null>(null);
  const [channels, setChannels] = useState<WaNewsletter[]>([]);
  const [discoverError, setDiscoverError] = useState('');
  const [picked, setPicked] = useState<WaNewsletter | null>(null);
  const [manualOpen, setManualOpen] = useState(false);
  const [manual, setManual] = useState('');
  const [manualTitle, setManualTitle] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  useEffect(() => {
    sbApi<{ accounts: WaAccount[] }>('/whatsapp/accounts')
      .then((r) => setAccounts((r.accounts ?? []).filter((a) => a.hasToken)))
      .catch(() => setAccounts([]));
  }, []);

  const connect = async () => {
    setBusy(true);
    setErr('');
    try {
      let r: { account: WaAccount; channels: WaNewsletter[]; discoverError: string | null };
      if (accountId && !token.trim()) {
        r = { ...(await sbApi<{ account: WaAccount; channels: WaNewsletter[] }>('/whatsapp/accounts/' + accountId + '/channels')), discoverError: null };
      } else {
        r = await sbApi('/whatsapp/accounts', 'POST', { token: token.trim(), label: label.trim() || undefined, ...(accountId ? { accountId } : {}) });
      }
      setAccount(r.account);
      setChannels(r.channels ?? []);
      setDiscoverError(r.discoverError ?? '');
      setManualOpen(!(r.channels ?? []).some((c) => c.canPost && !c.alreadyAdded));
      setToken('');
      setStep(1);
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const manualId = manual.trim().replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)));
  const manualOk = /^\d{5,32}(@newsletter)?$/.test(manualId);
  const chosen: { id: string; name: string; subscribers: number | null } | null = picked
    ? { id: picked.id, name: picked.name, subscribers: picked.subscribers }
    : manualOpen && manualOk
      ? { id: manualId.endsWith('@newsletter') ? manualId : manualId + '@newsletter', name: manualTitle.trim() || 'کانال واتساپ', subscribers: null }
      : null;

  const save = async () => {
    if (!account || !chosen) return;
    setBusy(true);
    setErr('');
    try {
      await sbApi('/whatsapp/channels', 'POST', { accountId: account.id, channelId: chosen.id, title: chosen.name });
      onDone();
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const step1Ok = accountId ? true : token.trim().length >= 16;
  const back = (
    <>
      <button type="button" className="sh-btn ghost" onClick={() => { setErr(''); if (step) setStep(step - 1); else onClose(); }} data-testid="sbc-wa-back">
        {step ? '→ قبلی' : 'انصراف'}
      </button>
      <span className="sh-sp" />
    </>
  );

  return (
    <Wizard
      title="اتصال کانال واتساپ"
      steps={['اکانت شخصی', 'انتخاب کانال', 'تأیید و افزودن']}
      cur={step}
      onClose={onClose}
      short
      testId="sbc-wawz"
      foot={
        step === 0 ? (
          <>
            {back}
            <button type="button" className="sh-btn pri" disabled={!step1Ok || busy} onClick={() => void connect()} data-testid="sbc-wa-connect">
              {busy ? 'در حال بررسی…' : 'بررسی اتصال و ادامه ←'}
            </button>
          </>
        ) : step === 1 ? (
          <>
            {back}
            <button type="button" className="sh-btn pri" disabled={!chosen} onClick={() => { setErr(''); setStep(2); }} data-testid="sbc-wa-next">
              ادامه ←
            </button>
          </>
        ) : (
          <>
            {back}
            <button type="button" className="sh-btn pri" disabled={busy || !chosen} onClick={() => void save()} data-testid="sbc-wa-save">
              افزودن به کانال‌ها
            </button>
          </>
        )
      }
    >
      {step === 0 ? (
        <div className="sh-stack" data-testid="sbc-wa-step1">
          <div className="sb-wa-banner">
            <PlatformDot p="whatsapp" size={32} />
            <div>
              <strong>اتصال اکانت شخصی واتساپ</strong>
              <p>توکن <bdi dir="ltr">API</bdi> را از پنل <bdi dir="ltr">Whapi.Cloud</bdi> کپی کنید. پیشنهاد: از یک شمارهٔ شخصیِ جداگانه برای انتشار محتوا استفاده کنید.</p>
            </div>
          </div>
          {accounts.length ? (
            <div className="sh-stack" style={{ gap: 6 }}>
              <span className="sh-lbl">اکانت‌های ذخیره‌شده</span>
              {accounts.map((a) => (
                <button
                  key={a.id}
                  type="button"
                  className={'sb-wa-card' + (accountId === a.id ? ' on' : '')}
                  aria-pressed={accountId === a.id}
                  onClick={() => { setAccountId(accountId === a.id ? null : a.id); setToken(''); }}
                  data-testid={'sbc-wa-acc-' + a.id}
                >
                  <span className="sb-wa-card-t">{a.label}</span>
                  <span className="sh-sub">
                    توکن <bdi dir="ltr">{a.tokenMasked}</bdi>
                    {a.phone ? <> · <bdi dir="ltr">{a.phone}</bdi></> : null}
                    {' · '}{fa(a.channelCount)} کانال
                  </span>
                  {accountId === a.id ? <Check size={16} aria-hidden="true" className="sb-wa-check" /> : null}
                </button>
              ))}
            </div>
          ) : null}
          {!accountId ? (
            <>
              <label className="sh-frow">
                <span className="sh-lbl">توکن API واتساپ (Whapi.Cloud)</span>
                <div className="sh-fld">
                  <input dir="ltr" type="password" autoComplete="new-password" value={token} onChange={(e) => setToken(e.target.value)} placeholder="Whapi API Token" data-testid="sbc-wa-token" />
                </div>
              </label>
              <label className="sh-frow">
                <span className="sh-lbl">نام اکانت (اختیاری)</span>
                <div className="sh-fld">
                  <input value={label} maxLength={60} onChange={(e) => setLabel(e.target.value)} placeholder="خط محتوای نفیس" data-testid="sbc-wa-label" />
                </div>
              </label>
              <p className="sh-sub" style={{ margin: 0 }}>توکن به‌صورت رمزنگاری‌شده ذخیره می‌شود و پس از ثبت هرگز نمایش داده نمی‌شود.</p>
            </>
          ) : (
            <p className="sh-sub" style={{ margin: 0 }}>کانال‌های واتساپی که این اکانت مدیر یا مالک آن‌هاست در گام بعد نمایش داده می‌شوند.</p>
          )}
          {err ? <p className="sh-err" role="alert" data-testid="sbc-wa-err">{err}</p> : null}
        </div>
      ) : step === 1 ? (
        <div className="sh-stack" data-testid="sbc-wa-step2">
          <p className="sh-sub" style={{ margin: 0 }}>کانال واتساپی را که می‌خواهید در آن منتشر کنید انتخاب کنید.</p>
          {discoverError ? <p className="sh-err" role="alert">{discoverError}</p> : null}
          {!channels.length && !discoverError ? <p className="sh-sub">کانالی برای این اکانت پیدا نشد. اگر اکانت مدیر کانال است، شناسهٔ کانال را دستی وارد کنید.</p> : null}
          <div className="sh-stack" style={{ gap: 8 }}>
            {channels.map((c) => {
              const disabled = !c.canPost || c.alreadyAdded;
              const on = picked?.id === c.id;
              return (
                <button
                  key={c.id}
                  type="button"
                  className={'sb-wa-card' + (on ? ' on' : '')}
                  disabled={disabled}
                  aria-pressed={on}
                  onClick={() => { setPicked(on ? null : c); setManual(''); }}
                  data-testid={'sbc-wa-nl-' + c.id}
                >
                  <span className="sb-wa-card-row">
                    {c.picture ? <img src={c.picture} alt="" className="sb-wa-pic" referrerPolicy="no-referrer" /> : <PlatformDot p="whatsapp" size={28} />}
                    <span className="sb-wa-card-t">{c.name}</span>
                  </span>
                  <span className="sh-sub"><bdi dir="ltr">{c.id}</bdi></span>
                  <span className="sh-sub">
                    {c.subscribers != null ? fa(c.subscribers) + ' دنبال‌کننده' : null}
                    {c.role ? (c.subscribers != null ? ' · ' : '') + 'نقش: ' + (WA_ROLE_FA[c.role] ?? c.role) : null}
                    {c.alreadyAdded ? ' · قبلاً اضافه شده' : !c.canPost ? ' · اجازهٔ انتشار ندارد' : null}
                  </span>
                  {on ? <Check size={16} aria-hidden="true" className="sb-wa-check" /> : null}
                </button>
              );
            })}
          </div>
          {!manualOpen ? (
            <button type="button" className="sh-btn ghost sm" onClick={() => setManualOpen(true)} data-testid="sbc-wa-manual-open">وارد کردن دستی شناسهٔ کانال</button>
          ) : (
            <div className="sh-stack" style={{ gap: 6 }}>
              <label className="sh-frow">
                <span className="sh-lbl">شناسهٔ کانال واتساپ (دستی)</span>
                <div className="sh-fld">
                  <input dir="ltr" value={manual} maxLength={48} onChange={(e) => { setManual(e.target.value); setPicked(null); }} placeholder="120363012345678901@newsletter" data-testid="sbc-wa-manual" />
                </div>
              </label>
              <label className="sh-frow">
                <span className="sh-lbl">نام نمایشی کانال (اختیاری)</span>
                <div className="sh-fld">
                  <input value={manualTitle} maxLength={60} onChange={(e) => setManualTitle(e.target.value)} placeholder="کانال واتساپ نفیس" data-testid="sbc-wa-manual-title" />
                </div>
              </label>
              {manual && !manualOk ? <p className="sh-err" role="alert">شناسه باید عددی و با ‎@newsletter تمام شود.</p> : null}
            </div>
          )}
        </div>
      ) : (
        <div className="sh-stack" data-testid="sbc-wa-step3">
          <div className="sh-sumbox">
            <div className="sh-sumr"><span className="sh-lbl">اکانت شخصی واتساپ</span><b>{account?.label}</b></div>
            <div className="sh-sumr"><span className="sh-lbl">توکن</span><bdi dir="ltr">{account?.tokenMasked ?? '—'}</bdi></div>
            {account?.phone ? <div className="sh-sumr"><span className="sh-lbl">شمارهٔ اکانت</span><bdi dir="ltr">{account.phone}</bdi></div> : null}
            <div className="sh-sumr"><span className="sh-lbl">کانال واتساپ</span><b>{chosen?.name}</b></div>
            <div className="sh-sumr"><span className="sh-lbl">شناسهٔ کانال</span><bdi dir="ltr">{chosen?.id}</bdi></div>
            {chosen?.subscribers != null ? <div className="sh-sumr"><span className="sh-lbl">دنبال‌کننده‌ها</span><b>{fa(chosen.subscribers)}</b></div> : null}
          </div>
          <p className="sh-sub" style={{ margin: 0 }}>
            <MessageCircle size={13} aria-hidden="true" style={{ verticalAlign: '-2px', marginInlineEnd: 4 }} />
            پس از افزودن، این کانال کنار کانال‌های بله و تلگرام در «انتشار تازه» قابل انتخاب است. کانال واتساپ فقط متن، تصویر/پوستر و ویدیو را می‌پذیرد.
          </p>
          {err ? <p className="sh-err" role="alert" data-testid="sbc-wa-err">{err}</p> : null}
        </div>
      )}
    </Wizard>
  );
}
