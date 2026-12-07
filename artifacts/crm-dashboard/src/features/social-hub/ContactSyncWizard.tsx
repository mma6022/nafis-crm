import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { fa, faDateTime, messageError, shApi } from './api';
import { Wizard } from './ui';

/* t1036u «شناسایی خودکار از دفترچه‌ی بله» — super-admin only (flag.bale_contact_sync_v1). Nothing here sends a message to anyone.
 * The login code and the 2FA password are masked fields that go straight to the server and are never shown again. */
type Status = {
  flagOn: boolean; sidecarConfigured: boolean;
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

export function ContactSyncWizard({ onClose, toast }: { onClose: () => void; toast: (m: string) => void }) {
  const q = useQuery<Status>({ queryKey: ['sh-cs'], queryFn: () => shApi('/contact-sync'), retry: false, refetchInterval: (s) => (s.state.data?.settings.importEnabled || s.state.data?.login ? 5000 : false) });
  const sug = useQuery<{ rows: Sug[] }>({ queryKey: ['sh-cs-sug'], queryFn: () => shApi('/contact-sync/suggestions'), retry: false, enabled: Boolean(q.data?.account.connected) && (q.data?.chats.suggestions ?? 0) > 0 });
  const [phone, setPhone] = useState(''); const [code, setCode] = useState(''); const [pw, setPw] = useState('');
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false); const [confirmFull, setConfirmFull] = useState(false); const [confirmOff, setConfirmOff] = useState(false);
  const st = q.data;
  const go = async (fn: () => Promise<unknown>, ok?: string) => { setBusy(true); setErr(''); try { await fn(); await q.refetch(); if (ok) toast(ok); } catch (e) { setErr(messageError(e)); } finally { setBusy(false); } };
  if (!st) return <Wizard title="شناسایی خودکار از دفترچه‌ی بله" short onClose={onClose} testId="sh-cs" foot={<button type="button" className="sh-btn ghost" onClick={onClose}>بستن</button>}>
    <p className={q.isError ? 'sh-err' : 'sh-sub'} role={q.isError ? 'alert' : undefined}>{q.isError ? 'دریافت وضعیت انجام نشد.' : 'در حال دریافت…'}</p></Wizard>;
  const connected = st.account.connected; const s = st.settings; const c = st.contacts;
  const cur = !connected ? (st.login ? 1 : 0) : c.imported > 0 && !s.importEnabled ? 3 : 2;
  const pct = c.universe ? Math.min(100, Math.round((c.imported / c.universe) * 100)) : 0;
  const testRun = s.maxTotal > 0 && s.maxTotal <= 5;
  const foot = <>
    {!connected && !st.login ? <button type="button" className="sh-btn pri" disabled={busy || !phone || !st.sidecarConfigured} onClick={() => void go(async () => { await shApi('/contact-sync/login/start', 'POST', { phone }); setPhone(''); }, 'کد ورود به همان حساب فرستاده شد.')} data-testid="sh-cs-start">ارسال کد ورود</button> : null}
    {st.login?.step === 'code' ? <button type="button" className="sh-btn pri" disabled={busy || code.length < 4} onClick={() => void go(async () => { await shApi('/contact-sync/login/code', 'POST', { code }); setCode(''); }, undefined)} data-testid="sh-cs-code-ok">تأیید کد</button> : null}
    {st.login?.step === 'password' ? <button type="button" className="sh-btn pri" disabled={busy || !pw} onClick={() => void go(async () => { await shApi('/contact-sync/login/password', 'POST', { password: pw }); setPw(''); }, undefined)} data-testid="sh-cs-pw-ok">تأیید رمز</button> : null}
    {st.login ? <button type="button" className="sh-btn sec" disabled={busy} onClick={() => void go(() => shApi('/contact-sync/login/cancel', 'POST'))} data-testid="sh-cs-cancel">انصراف از ورود</button> : null}
    <button type="button" className="sh-btn ghost" onClick={onClose}>بستن</button></>;
  return <Wizard title="شناسایی خودکار از دفترچه‌ی بله" steps={STEPS} cur={cur} onClose={onClose} testId="sh-cs" foot={foot}>
    <div className="sh-stack">
      <p className="sh-sub" style={{ margin: 0 }} data-testid="sh-cs-intro">یک حساب بلهٔ جدا، شماره‌ی مشتری‌ها را در دفترچه‌اش نگه می‌دارد تا وقتی مشتری به ربات پیام داد، بدون «اشتراک شماره» بفهمیم کیست. <b>از این حساب هیچ پیامی برای مشتری فرستاده نمی‌شود.</b></p>
      <div className="sh-row sh-wrap" data-testid="sh-cs-chips">
        <span className={`sh-chip ${connected ? 'ok' : st.account.status === 'stopped' ? 'bad' : ''}`} data-testid="sh-cs-account">{connected ? `حساب وصل است${st.account.last4 ? ` (…${fa(st.account.last4)})` : ''}` : st.account.status === 'stopped' ? 'حساب متوقف شد' : 'حساب وصل نیست'}</span>
        <span className="sh-chip" data-testid="sh-cs-imported">شماره‌های واردشده {fa(c.imported)} از {fa(c.universe)}</span>
        <span className="sh-chip ok" data-testid="sh-cs-linked">گفتگوی وصل‌شده {fa(st.chats.linkedBySync)}</span>
        {st.chats.suggestions ? <span className="sh-chip amber" data-testid="sh-cs-sug-count">نیازمند بررسی {fa(st.chats.suggestions)}</span> : null}
        {st.pausedUntil ? <span className="sh-chip amber">مکث تا {faDateTime(st.pausedUntil)}</span> : null}</div>
      {!st.sidecarConfigured ? <p className="sh-err" role="alert" data-testid="sh-cs-nosidecar">سرویس همگام‌سازی روی سرور هنوز نصب نشده است؛ اول نصب آن لازم است.</p> : null}
      {st.account.lastError ? <p className="sh-err" role="alert" data-testid="sh-cs-lasterr">{ERR_FA[st.account.lastError] ?? 'خطا: ' + st.account.lastError}</p> : null}

      {!connected && !st.login ? <>
        <p className="sh-sub" style={{ margin: 0 }}><b>گام ۱.</b> شمارهٔ حساب بلهٔ اختصاصی را بنویسید (یک سیم‌کارت جدا، نه شمارهٔ شخصی کارمندان). بله یک کد ورود به همان حساب می‌فرستد.</p>
        <label className="sh-frow"><span className="sh-lbl">شمارهٔ حساب بله</span><div className="sh-fld"><input inputMode="tel" dir="ltr" autoComplete="off" placeholder="09xxxxxxxxx" value={phone} onChange={(e) => setPhone(e.target.value)} data-testid="sh-cs-phone" /></div></label>
        <p className="sh-sub" style={{ margin: 0 }}>بله ممکن است حسابی را که دفترچه‌اش را پُر می‌کند محدود کند؛ به همین دلیل از حساب اختصاصی استفاده می‌شود و واردکردن آهسته و با سقف روزانه است.</p></> : null}

      {st.login?.step === 'code' ? <>
        <p className="sh-sub" style={{ margin: 0 }}><b>گام ۲.</b> کد ورودی را که بله به حساب {fa(st.login.last4)}… فرستاد وارد کنید. کد فقط به سرویس می‌رود و ذخیره یا نمایش داده نمی‌شود. اعتبار: {fa(Math.ceil(st.login.expiresInS / 60))} دقیقه.</p>
        <label className="sh-frow"><span className="sh-lbl">کد ورود</span><div className="sh-fld"><input type="password" inputMode="numeric" dir="ltr" autoComplete="one-time-code" maxLength={8} value={code} onChange={(e) => setCode(e.target.value.replace(/[^0-9]/g, ''))} data-testid="sh-cs-code" /></div></label></> : null}
      {st.login?.step === 'password' ? <>
        <p className="sh-sub" style={{ margin: 0 }}>این حساب رمز دومرحله‌ای دارد. رمز را وارد کنید؛ ذخیره یا نمایش داده نمی‌شود.</p>
        <label className="sh-frow"><span className="sh-lbl">رمز دومرحله‌ای</span><div className="sh-fld"><input type="password" dir="ltr" autoComplete="off" value={pw} onChange={(e) => setPw(e.target.value)} data-testid="sh-cs-pw" /></div></label></> : null}

      {connected ? <>
        <p className="sh-sub" style={{ margin: 0 }}><b>گام ۳.</b> شماره‌ها آهسته و دسته‌ای وارد دفترچه می‌شوند ({fa(s.batchSize)} شماره هر {fa(s.intervalS)} ثانیه، حداکثر {fa(s.dailyCap)} در روز). اول با ۵ شماره امتحان کنید و نتیجه را ببینید.</p>
        <div className="sh-prog" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} data-testid="sh-cs-bar"><i style={{ width: `${pct}%` }} /></div>
        <div className="sh-row sh-wrap">
          <span className="sh-chip ok">در بله هست {fa(c.found)}</span><span className="sh-chip">در بله نیست {fa(c.notFound)}</span><span className="sh-chip">امروز {fa(c.importedToday)} از {fa(s.dailyCap)}</span>
          <span className={`sh-chip ${s.importEnabled ? 'ok' : ''}`} data-testid="sh-cs-state">{s.importEnabled ? (testRun ? 'در حال آزمایش ۵ شماره' : 'واردکردن در جریان است') : 'واردکردن خاموش است'}</span></div>
        <div className="sh-row sh-wrap">
          {!s.importEnabled ? <button type="button" className="sh-btn sec" disabled={busy || !st.sidecarConfigured} onClick={() => void go(() => shApi('/contact-sync/settings', 'PUT', { maxTotal: Math.max(5, c.imported + 5), importEnabled: true }), 'آزمایش ۵ شماره شروع شد.')} data-testid="sh-cs-test5">آزمایش با ۵ شماره</button> : null}
          {!s.importEnabled && !confirmFull ? <button type="button" className="sh-btn pri" disabled={busy || !st.sidecarConfigured} onClick={() => setConfirmFull(true)} data-testid="sh-cs-full">شروع واردکردن همهٔ شماره‌ها</button> : null}
          {!s.importEnabled && confirmFull ? <span className="sh-row sh-wrap" data-testid="sh-cs-full-confirm"><span className="sh-sub">{fa(c.remaining)} شماره باقی مانده؛ مطمئنید؟</span>
            <button type="button" className="sh-btn pri" disabled={busy} onClick={() => void go(async () => { await shApi('/contact-sync/settings', 'PUT', { maxTotal: 0, importEnabled: true }); setConfirmFull(false); }, 'واردکردن شروع شد.')} data-testid="sh-cs-full-yes">بله، شروع کن</button>
            <button type="button" className="sh-btn ghost" onClick={() => setConfirmFull(false)}>نه</button></span> : null}
          {s.importEnabled ? <button type="button" className="sh-btn sec" disabled={busy} onClick={() => void go(() => shApi('/contact-sync/settings', 'PUT', { importEnabled: false }), 'واردکردن متوقف شد.')} data-testid="sh-cs-stop">توقف واردکردن</button> : null}
          <button type="button" className="sh-btn ghost" disabled={busy} onClick={() => void go(async () => { const r = await shApi<{ result: { linked: number; suggested: number } }>('/contact-sync/rematch', 'POST'); toast(`${fa(r.result.linked)} گفتگو وصل شد، ${fa(r.result.suggested)} برای بررسی.`); })} data-testid="sh-cs-rematch">بررسی دوبارهٔ گفتگوهای وصل‌نشده</button></div>
        <p className="sh-sub" style={{ margin: 0 }}><b>گام ۴.</b> {fa(st.chats.linkedBySync)} گفتگو خودکار وصل شده؛ {fa(st.chats.unlinked)} گفتگوی وصل‌نشده مانده است.{st.lastBatchAt ? ` آخرین دسته: ${faDateTime(st.lastBatchAt)}.` : ''}</p>
        {st.chats.suggestions ? <div className="sh-stack" data-testid="sh-cs-sug">
          <h3 className="sh-h3" style={{ margin: 0 }}>موارد مبهم (وصل نمی‌شوند؛ کارشناس تصمیم می‌گیرد)</h3>
          {(sug.data?.rows ?? []).slice(0, 8).map((r) => <div key={r.chatRow} className="sh-sub" style={{ margin: 0 }}>{r.chatName ?? 'گفتگو'} — {r.reasonFa}: {r.candidates.map((x) => x.name || `#${fa(x.id)}`).join('، ')}</div>)}</div> : null}
        <div className="sh-row sh-wrap" style={{ marginTop: 4 }}>
          {!confirmOff ? <button type="button" className="sh-btn sh-del" disabled={busy} onClick={() => setConfirmOff(true)} data-testid="sh-cs-disconnect">قطع حساب</button>
            : <span className="sh-row sh-wrap"><span className="sh-sub">حساب خارج می‌شود و نشست پاک می‌شود؛ شماره‌های واردشده در بله می‌مانند.</span>
              <button type="button" className="sh-btn sh-del" disabled={busy} onClick={() => void go(async () => { await shApi('/contact-sync/disconnect', 'POST'); setConfirmOff(false); }, 'حساب قطع شد.')} data-testid="sh-cs-disconnect-yes">بله، قطع کن</button>
              <button type="button" className="sh-btn ghost" onClick={() => setConfirmOff(false)}>نه</button></span>}</div></> : null}
      {err ? <p className="sh-err" role="alert" data-testid="sh-cs-err">{err}</p> : null}
    </div>
  </Wizard>;
}
