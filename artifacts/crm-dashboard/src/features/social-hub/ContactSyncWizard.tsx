import { useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { fa, faDateTime, messageError, shApi } from './api';
import { Wizard } from './ui';
import { CustomerName } from '@/components/customer/CustomerName';

/* t1036u «شناسایی خودکار از دفترچه‌ی بله» — super-admin only (flag.bale_contact_sync_v1). Nothing here sends a message to anyone.
 * The login code shows Persian digits (LTR, accepts FA/Latin). The 2FA password is masked and is never shown again. */
type Status = {
  flagOn: boolean; sidecarConfigured: boolean; testDone: boolean;
  account: { connected: boolean; status: string; last4: string | null; connectedAt: string | null; lastError: string | null };
  login: { step: 'code' | 'password'; last4: string; expiresInS: number } | null;
  settings: { importEnabled: boolean; batchSize: number; intervalS: number; dailyCap: number; maxTotal: number };
  contacts: { universe: number; imported: number; found: number; notFound: number; remaining: number; importedToday: number };
  chats: { linkedBySync: number; unlinked: number; suggestions: number };
  lastBatchAt: string | null; pausedUntil: string | null;
};
type Sug = { chatRow: number; botId: number; reasonFa: string; at: string; chatName: string | null; candidates: { id: number; name: string }[] };
const STEPS = ['اتصال حساب', 'کد ورود', 'واردکردن شماره‌ها', 'نتیجه'];
const ERR_FA: Record<string, string> = { session_invalid: 'نشست حساب بله منقضی شد؛ دوباره وارد شوید.', account_banned: 'حساب بله محدود شد. واردکردن متوقف شد.', rate_limited: 'بله درخواست‌ها را محدود کرد؛ خودکار صبر می‌کند.',
  sidecar_unavailable: 'سرویس همگام‌سازی در دسترس نیست.', internal: 'خطای داخلی.', timeout: 'پاسخ بله دیر آمد.', client_error: 'خطای کتابخانه‌ی بله.', unknown: 'خطای نامشخص.' };
const FA = '۰۱۲۳۴۵۶۷۸۹';
const toFa = (s: string) => s.replace(/[0-9]/g, (d) => FA[+d]);
const toLat = (s: string) => s.replace(/[۰-۹]/g, (d) => String(FA.indexOf(d))).replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)));
const digitsOf = (s: string) => toLat(s).replace(/\D/g, '');

function FaDigitsInput({ value, onChange, max, kind, testId, placeholder }: { value: string; onChange: (v: string) => void; max: number; kind: 'tel' | 'numeric' | 'password'; testId: string; placeholder?: string }) {
  return <input type={kind === 'password' ? 'password' : 'text'} inputMode={kind === 'tel' ? 'tel' : 'numeric'} dir="ltr" style={{ textAlign: 'left' }} autoComplete={kind === 'password' ? 'current-password' : 'one-time-code'}
    maxLength={max} placeholder={placeholder} value={toFa(value)} onChange={(e) => onChange(digitsOf(e.target.value).slice(0, max))} data-testid={testId} />;
}

/** Remaining work as a spoken duration. No word «تخمینی». */
export function etaText(remaining: number, batch: number, intervalS: number, { prefix = '', suffix = ' مانده' }: { prefix?: string; suffix?: string } = {}): string {
  if (remaining <= 0) return 'تمام شده';
  const sec = Math.ceil(remaining / Math.max(1, batch)) * Math.max(1, intervalS);
  if (sec < 60) return `${prefix}کمتر از ۱ دقیقه${suffix}`;
  const m = Math.round(sec / 60);
  if (m < 60) return `${prefix}${fa(m)} دقیقه${suffix}`;
  const h = Math.floor(m / 60), r = m % 60;
  return r ? `${prefix}${fa(h)} ساعت و ${fa(r)} دقیقه${suffix}` : `${prefix}${fa(h)} ساعت${suffix}`;
}
const rateText = (s: { batchSize: number; intervalS: number; dailyCap: number }) =>
  `${fa(s.batchSize)} شماره هر ${fa(s.intervalS)} ثانیه، حداکثر ${fa(s.dailyCap)} در روز`;

export function ContactSyncWizard({ onClose, toast }: { onClose: () => void; toast: (m: string) => void }) {
  const q = useQuery<Status>({ queryKey: ['sh-cs'], queryFn: () => shApi('/contact-sync'), retry: false, refetchInterval: (s) => (s.state.data?.settings.importEnabled || s.state.data?.login ? 4000 : false) });
  const sug = useQuery<{ rows: Sug[] }>({ queryKey: ['sh-cs-sug'], queryFn: () => shApi('/contact-sync/suggestions'), retry: false, enabled: (q.data?.chats.suggestions ?? 0) > 0 });
  const [phone, setPhone] = useState(''); const [code, setCode] = useState(''); const [pw, setPw] = useState('');
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const [confirmFull, setConfirmFull] = useState(false); const [confirmOff, setConfirmOff] = useState(false);
  const [wantResult, setWantResult] = useState(false);
  const st = q.data;
  const refreshAll = async () => { await Promise.all([q.refetch(), sug.refetch()]); };
  const go = async (fn: () => Promise<unknown>, ok?: string) => { setBusy(true); setErr(''); try { await fn(); await refreshAll(); if (ok) toast(ok); } catch (e) { setErr(messageError(e)); } finally { setBusy(false); } };
  if (!st) return <Wizard title="شناسایی خودکار از دفترچه‌ی بله" short onClose={onClose} testId="sh-cs" foot={<button type="button" className="sh-btn ghost" onClick={onClose}>بستن</button>}>
    <p className={q.isError ? 'sh-err' : 'sh-sub'} role={q.isError ? 'alert' : undefined}>{q.isError ? 'دریافت وضعیت انجام نشد.' : 'در حال دریافت…'}</p></Wizard>;

  const connected = st.account.connected; const s = st.settings; const c = st.contacts;
  const importDone = c.universe > 0 && c.remaining === 0 && !s.importEnabled;
  const cur = !connected ? (st.login ? 1 : 0) : (importDone || wantResult) && !s.importEnabled ? 3 : 2;
  const pct = c.universe ? Math.min(100, Math.round((c.imported / c.universe) * 100)) : 0;
  const close = () => { if (st.login) void shApi('/contact-sync/login/cancel', 'POST'); onClose(); };

  let foot: ReactNode = <button type="button" className="sh-btn ghost" onClick={close}>بستن</button>;
  if (cur === 0) foot = <><button type="button" className="sh-btn pri" disabled={busy || !phone || !st.sidecarConfigured} onClick={() => void go(async () => { await shApi('/contact-sync/login/start', 'POST', { phone }); setPhone(''); }, 'کد ورود به همان حساب فرستاده شد.')} data-testid="sh-cs-start">ارسال کد ورود</button>
    <button type="button" className="sh-btn ghost" onClick={close}>بستن</button></>;
  if (st.login?.step === 'code') foot = <><button type="button" className="sh-btn pri" disabled={busy || code.length < 4} onClick={() => void go(async () => { await shApi('/contact-sync/login/code', 'POST', { code }); setCode(''); })} data-testid="sh-cs-code-ok">تأیید کد</button>
    <button type="button" className="sh-btn ghost" disabled={busy} onClick={() => void go(async () => { await shApi('/contact-sync/login/cancel', 'POST'); setCode(''); setPw(''); }, undefined)} data-testid="sh-cs-back">بازگشت</button></>;
  if (st.login?.step === 'password') foot = <><button type="button" className="sh-btn pri" disabled={busy || !pw} onClick={() => void go(async () => { await shApi('/contact-sync/login/password', 'POST', { password: pw }); setPw(''); })} data-testid="sh-cs-pw-ok">تأیید رمز</button>
    <button type="button" className="sh-btn ghost" disabled={busy} onClick={() => void go(async () => { await shApi('/contact-sync/login/cancel', 'POST'); setCode(''); setPw(''); })} data-testid="sh-cs-back">بازگشت</button></>;
  if (cur === 2) {
    const testBtn = !s.importEnabled ? <button type="button" className="sh-btn sec" disabled={busy || !st.sidecarConfigured || st.testDone} onClick={() => void go(() => shApi('/contact-sync/settings', 'PUT', { maxTotal: c.imported + 5, importEnabled: true }), 'آزمایش ۵ شماره شروع شد.')} data-testid="sh-cs-test5">{st.testDone ? 'آزمایش ۵ شماره انجام شد' : 'آزمایش با ۵ شماره'}</button> : null;
    const startBtn = !s.importEnabled ? <button type="button" className="sh-btn pri" disabled={busy || !st.sidecarConfigured || !st.testDone} onClick={() => setConfirmFull(true)} data-testid="sh-cs-full">شروع واردکردن همهٔ شماره‌ها</button> : null;
    const stopBtn = s.importEnabled ? <button type="button" className="sh-btn sec" disabled={busy} onClick={() => void go(() => shApi('/contact-sync/settings', 'PUT', { importEnabled: false }), 'واردکردن متوقف شد.')} data-testid="sh-cs-stop">توقف واردکردن</button> : null;
    foot = <>{startBtn}{testBtn}{stopBtn}<button type="button" className="sh-btn ghost" onClick={close}>بستن</button></>;
  }
  if (cur === 3) foot = <><button type="button" className="sh-btn sh-del" disabled={busy} onClick={() => setConfirmOff(true)} data-testid="sh-cs-disconnect">قطع حساب</button>
    {c.remaining > 0 ? <button type="button" className="sh-btn sec" onClick={() => setWantResult(false)} data-testid="sh-cs-back-import">بازگشت به واردکردن</button> : null}
    <button type="button" className="sh-btn ghost" onClick={close}>بستن</button></>;

  if (confirmFull) foot = <><button type="button" className="sh-btn pri" disabled={busy} onClick={() => void go(async () => { await shApi('/contact-sync/settings', 'PUT', { maxTotal: 0, importEnabled: true }); setConfirmFull(false); setWantResult(false); }, 'واردکردن شروع شد.')} data-testid="sh-cs-full-yes">بله، شروع کن</button>
    <button type="button" className="sh-btn ghost" onClick={() => setConfirmFull(false)}>انصراف</button></>;
  if (confirmOff) foot = <><button type="button" className="sh-btn sh-del" disabled={busy} onClick={() => void go(async () => { await shApi('/contact-sync/disconnect', 'POST'); setConfirmOff(false); setWantResult(false); }, 'حساب قطع شد.')} data-testid="sh-cs-disconnect-yes">بله، قطع کن</button>
    <button type="button" className="sh-btn ghost" onClick={() => setConfirmOff(false)}>انصراف</button></>;

    return <><Wizard title="شناسایی خودکار از دفترچه‌ی بله" steps={STEPS} cur={cur} onClose={close} testId="sh-cs" foot={foot}>
    <div className="sh-stack sh-cs">
      {confirmFull ? <div data-testid="sh-cs-full-confirm">
        <p className="sh-sub" style={{ margin: 0 }} data-testid="sh-cs-full-count">{fa(c.remaining)} شماره وارد می‌شود، با آهنگ {rateText(s)}. {etaText(c.remaining, s.batchSize, s.intervalS, { prefix: 'حدود ', suffix: ' طول می‌کشد' })}.</p>
      </div> : confirmOff ? <div data-testid="sh-cs-off-confirm">
        <p className="sh-sub" style={{ margin: 0 }}>نشست این حساب در سامانه بسته می‌شود و از بله خارج می‌شود. واردکردن شماره‌ها هم خاموش می‌شود.</p>
        <p className="sh-sub" style={{ margin: 0 }}><b>می‌ماند:</b></p>
        <ul className="sh-cs-stay">
          <li>گفتگوهایی که تا الان وصل شده‌اند</li>
          <li>نقشهٔ شماره به شناسهٔ بله در سامانه (برای وصل کردن گفتگوهای بعدی لازم نیست دوباره وارد شوند)</li>
          <li>شماره‌هایی که در دفترچهٔ همین حساب بله ذخیره شده‌اند — سامانه آن‌ها را از بله پاک نمی‌کند</li>
        </ul>
        <p className="sh-sub" style={{ margin: 0 }}><b>پاک می‌شود:</b></p>
        <ul className="sh-cs-gone"><li>نشست ورود و رمز ذخیره‌شدهٔ حساب</li></ul>
      </div> : null}
      {!confirmFull && !confirmOff && cur === 0 ? <>
        <p className="sh-sub" style={{ margin: 0 }} data-testid="sh-cs-intro">یک حساب بلهٔ جدا، شماره‌ی مشتری‌ها را در دفترچه‌اش نگه می‌دارد تا وقتی مشتری به ربات پیام داد، بدون «اشتراک شماره» بفهمیم کیست. <b>از این حساب هیچ پیامی برای مشتری فرستاده نمی‌شود.</b></p>
        {!st.sidecarConfigured ? <p className="sh-err" role="alert" data-testid="sh-cs-nosidecar">سرویس همگام‌سازی روی سرور هنوز نصب نشده است؛ اول نصب آن لازم است.</p> : null}
        <p className="sh-sub" style={{ margin: 0 }}><b>گام ۱.</b> شمارهٔ حساب بلهٔ اختصاصی را بنویسید (یک سیم‌کارت جدا، نه شمارهٔ شخصی کارمندان). بله یک کد ورود به همان حساب می‌فرستد.</p>
        <label className="sh-frow"><span className="sh-lbl">شمارهٔ حساب بله</span><div className="sh-fld"><FaDigitsInput kind="tel" max={11} value={phone} onChange={setPhone} placeholder="۰۹۱۲۱۲۳۴۵۶۷" testId="sh-cs-phone" /></div></label>
        <p className="sh-sub" style={{ margin: 0 }}>بله ممکن است حسابی را که دفترچه‌اش را پُر می‌کند محدود کند؛ به همین دلیل از حساب اختصاصی استفاده می‌شود و واردکردن آهسته و با سقف روزانه است.</p></> : null}

      {!confirmFull && !confirmOff && st.login?.step === 'code' ? <>
        <p className="sh-sub" style={{ margin: 0 }}><b>گام ۲.</b> کد ورودی را که بله به حساب {toFa(st.login.last4)}… فرستاد وارد کنید. کد فقط به سرویس می‌رود و ذخیره یا نمایش داده نمی‌شود. اعتبار: {fa(Math.ceil(st.login.expiresInS / 60))} دقیقه.</p>
        <label className="sh-frow"><span className="sh-lbl">کد ورود</span><div className="sh-fld"><FaDigitsInput kind="numeric" max={8} value={code} onChange={setCode} testId="sh-cs-code" /></div></label></> : null}
      {!confirmFull && !confirmOff && st.login?.step === 'password' ? <>
        <p className="sh-sub" style={{ margin: 0 }}>این حساب رمز دومرحله‌ای دارد. رمز را وارد کنید؛ ذخیره یا نمایش داده نمی‌شود. اعتبار: {fa(Math.ceil(st.login.expiresInS / 60))} دقیقه.</p>
        <label className="sh-frow"><span className="sh-lbl">رمز دومرحله‌ای</span><div className="sh-fld"><input type="password" dir="ltr" style={{ textAlign: "left" }} autoComplete="off" value={pw} onChange={(e) => setPw(e.target.value)} data-testid="sh-cs-pw" /></div></label></> : null}

      {!confirmFull && !confirmOff && cur === 2 ? <>
        {st.account.lastError ? <p className="sh-err" role="alert" data-testid="sh-cs-lasterr">{ERR_FA[st.account.lastError] ?? 'خطا: ' + st.account.lastError}</p> : null}
        {st.pausedUntil ? <p className="sh-sub" style={{ margin: 0 }}>مکث تا {faDateTime(st.pausedUntil)}</p> : null}
        <p className="sh-cs-rate" data-testid="sh-cs-rate">شماره‌ها با آهنگ {rateText(s)} وارد دفترچه می‌شوند. اول با ۵ شماره امتحان کنید؛ واردکردن همه بعد از آن فعال می‌شود.</p>
        <div className="sh-cs-progmeta" data-testid="sh-cs-progmeta"><span dir="rtl"><bdi>{fa(c.imported)}</bdi> از <bdi>{fa(c.universe)}</bdi> · <bdi>{fa(pct)}٪</bdi></span>
          <span className="eta">{c.remaining ? etaText(c.remaining, s.batchSize, s.intervalS) : 'تمام شده'}</span></div>
        <div className="sh-prog" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} data-testid="sh-cs-bar"><i style={{ width: `${pct}%` }} /></div>
        <div className="sh-row sh-wrap">
          <span className="sh-chip ok">در بله هست {fa(c.found)}</span><span className="sh-chip">در بله نیست {fa(c.notFound)}</span>
          <span className="sh-chip">امروز {fa(c.importedToday)} از {fa(s.dailyCap)}</span>
          <span className={`sh-chip ${s.importEnabled ? 'ok' : ''}`} data-testid="sh-cs-state">{s.importEnabled ? (s.maxTotal > 0 && s.maxTotal - c.imported <= 5 ? 'در حال آزمایش ۵ شماره' : 'واردکردن در جریان است') : 'واردکردن خاموش است'}</span></div>
        <div className="sh-cs-actions">
          <button type="button" className="sh-btn ghost" disabled={busy} onClick={() => void go(async () => { const r = await shApi<{ result: { linked: number; suggested: number } }>('/contact-sync/rematch', 'POST'); toast(`${fa(r.result.linked)} گفتگو وصل شد، ${fa(r.result.suggested)} برای بررسی.`); })} data-testid="sh-cs-rematch">بررسی دوبارهٔ گفتگوهای وصل‌نشده</button>
          {(c.imported > 0 || st.chats.linkedBySync > 0 || st.chats.suggestions > 0) && !s.importEnabled ? <button type="button" className="sh-btn sec" onClick={() => setWantResult(true)} data-testid="sh-cs-to-result">مشاهدهٔ نتیجه</button> : null}</div></> : null}

      {!confirmFull && !confirmOff && cur === 3 ? <>
        <div className="sh-row sh-wrap" data-testid="sh-cs-chips">
          <span className={`sh-chip ${connected ? 'ok' : st.account.status === 'stopped' ? 'bad' : ''}`} data-testid="sh-cs-account">{connected ? `حساب وصل است${st.account.last4 ? ` (…${toFa(st.account.last4)})` : ''}` : 'حساب وصل نیست'}</span>
          <span className="sh-chip" data-testid="sh-cs-imported">شماره‌های واردشده {fa(c.imported)} از {fa(c.universe)}</span>
          <span className="sh-chip ok" data-testid="sh-cs-linked">گفتگوی وصل‌شده {fa(st.chats.linkedBySync)}</span>
          {st.chats.unlinked ? <span className="sh-chip">گفتگوی وصل‌نشده {fa(st.chats.unlinked)}</span> : null}</div>
        <p className="sh-sub" style={{ margin: 0 }} data-testid="sh-cs-summary">{fa(st.chats.linkedBySync)} گفتگو خودکار وصل شده؛ {fa(st.chats.unlinked)} گفتگوی وصل‌نشده مانده است.{st.lastBatchAt ? ` آخرین دسته: ${faDateTime(st.lastBatchAt)}.` : ''}</p>
        {st.chats.suggestions ? <div className="sh-stack" data-testid="sh-cs-sug">
          <h3 className="sh-h3" style={{ margin: 0 }}>نیازمند بررسی ({fa(st.chats.suggestions)})</h3>
          {(sug.data?.rows ?? []).slice(0, 12).map((r) => <article key={r.chatRow} className="sh-cs-card" data-testid={`sh-cs-sug-${r.chatRow}`}>
            <div><b>{r.chatName ?? 'گفتگو'}</b><p className="why">{r.reasonFa}</p></div>
            {r.candidates.map((x) => <div key={x.id} className="sh-cs-cand">
              <span className="who"><CustomerName id={x.id} name={x.name || 'بدون نام'} badgeTestId={`sh-cs-id-${x.id}`} /></span>
              <button type="button" className="sh-btn pri pick" disabled={busy} onClick={() => void go(() => shApi(`/contact-sync/suggestions/${r.chatRow}/link`, 'POST', { customerId: x.id }), 'گفتگو وصل شد.')} data-testid={`sh-cs-link-${r.chatRow}-${x.id}`}>وصل به این پرونده</button>
            </div>)}
            <button type="button" className="sh-btn ghost" disabled={busy} onClick={() => void go(() => shApi(`/contact-sync/suggestions/${r.chatRow}/dismiss`, 'POST'), 'رد شد.')} data-testid={`sh-cs-dismiss-${r.chatRow}`}>رد کردن</button>
          </article>)}</div> : null}</> : null}

      {err ? <p className="sh-err" role="alert" data-testid="sh-cs-err">{err}</p> : null}
    </div>
  </Wizard></>;
}

