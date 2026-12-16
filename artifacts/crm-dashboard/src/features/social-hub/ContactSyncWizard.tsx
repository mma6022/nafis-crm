import { useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { fa, faDateTime, messageError, shApi } from './api';
import { etaText } from './contact-sync-eta';
import { Wizard } from './ui';
import { CustomerName } from '@/components/customer/CustomerName';

/* t1036u «شناسایی خودکار از دفترچه‌ی بله» — super-admin only (flag.bale_contact_sync_v1). Nothing here sends a message to anyone.
 * The login code shows Persian digits (LTR, accepts FA/Latin). The 2FA password is masked and is never shown again. */
type Status = {
  viewer?: 'super' | 'team';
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
  return <input className="mon-mask" data-mon-mask="" type={kind === 'password' ? 'password' : 'text'} inputMode={kind === 'tel' ? 'tel' : 'numeric'} dir="ltr" style={{ textAlign: 'left' }} autoComplete={kind === 'password' ? 'current-password' : 'one-time-code'}
    maxLength={max} placeholder={placeholder} value={toFa(value)} onChange={(e) => onChange(digitsOf(e.target.value).slice(0, max))} data-testid={testId} />;
}

const rateText = (s: { batchSize: number; intervalS: number; dailyCap: number }) =>
  `${fa(s.batchSize)} شماره هر ${fa(s.intervalS)} ثانیه، حداکثر ${fa(s.dailyCap)} در روز`;

export function ContactSyncWizard({ onClose, toast, teamViewer = false }: { onClose: () => void; toast: (m: string) => void; teamViewer?: boolean }) {
  const q = useQuery<Status>({ queryKey: ['sh-cs'], queryFn: () => shApi('/contact-sync'), retry: false, refetchInterval: (s) => (s.state.data?.settings.importEnabled || s.state.data?.login ? 4000 : false) });
  const sug = useQuery<{ rows: Sug[] }>({ queryKey: ['sh-cs-sug'], queryFn: () => shApi('/contact-sync/suggestions'), retry: false, enabled: (q.data?.chats?.suggestions ?? 0) > 0 });
  const [phone, setPhone] = useState(''); const [code, setCode] = useState(''); const [pw, setPw] = useState('');
  const [err, setErr] = useState(''); const [busy, setBusy] = useState(false);
  const [confirmFull, setConfirmFull] = useState(false); const [confirmOff, setConfirmOff] = useState(false);
  const [wantResult, setWantResult] = useState(false);
  const st = q.data;
  const refreshAll = async () => { await Promise.all([q.refetch(), sug.refetch()]); };
  const go = async (fn: () => Promise<unknown>, ok?: string) => { setBusy(true); setErr(''); try { await fn(); await refreshAll(); if (ok) toast(ok); } catch (e) { setErr(messageError(e)); } finally { setBusy(false); } };
  if (!st) return <Wizard title="شناسایی خودکار از دفترچه‌ی بله" short onClose={onClose} testId="sh-cs" foot={<button type="button" className="sh-btn ghost" onClick={onClose}>بستن</button>}>
    <p className={q.isError ? 'sh-err' : 'sh-sub'} role={q.isError ? 'alert' : undefined}>{q.isError ? 'دریافت وضعیت انجام نشد.' : 'در حال دریافت…'}</p></Wizard>;

  if (teamViewer || st.viewer === 'team') return <TeamLookupView st={st as unknown as TeamStatus} busy={busy} err={err} go={go} onClose={onClose} />;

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
        <p className="sh-sub" style={{ margin: 0 }} data-testid="sh-cs-full-count">{fa(c.remaining)} شماره وارد می‌شود، با آهنگ {rateText(s)}. {etaText(c.remaining, s.batchSize, s.intervalS, { prefix: 'حدود ', suffix: ' طول می‌کشد', dailyCap: s.dailyCap, importedToday: c.importedToday })}.</p>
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
          <span className="eta">{c.remaining ? etaText(c.remaining, s.batchSize, s.intervalS, { dailyCap: s.dailyCap, importedToday: c.importedToday }) : 'تمام شده'}</span></div>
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
              <button type="button" className="sh-btn sec pick" disabled={busy} onClick={() => void go(() => shApi(`/contact-sync/suggestions/${r.chatRow}/link`, 'POST', { customerId: x.id }), 'گفتگو وصل شد.')} data-testid={`sh-cs-link-${r.chatRow}-${x.id}`}>وصل به این پرونده</button>
            </div>)}
            <button type="button" className="sh-btn ghost" disabled={busy} onClick={() => void go(() => shApi(`/contact-sync/suggestions/${r.chatRow}/dismiss`, 'POST'), 'رد شد.')} data-testid={`sh-cs-dismiss-${r.chatRow}`}>رد کردن</button>
          </article>)}</div> : null}</> : null}

      {err ? <p className="sh-err" role="alert" data-testid="sh-cs-err">{err}</p> : null}
    </div>
  </Wizard></>;
}


/* t1063: «مدیر فروش» view — read-only about the account; the only action is the lookup for the customers of the enabled sales teams. */
type TeamStatus = {
  viewer: 'team'; account: { connected: boolean }; sidecarConfigured: boolean;
  teams: { id: number; name: string }[]; teamCustomers: number;
  settings: { batchSize: number; intervalS: number; dailyCap: number };
  contacts: { universe: number; imported: number; found: number; notFound: number; remaining: number; importedToday: number };
  lastBatchAt: string | null; pausedUntil: string | null;
};
type TeamResult = { outcome: 'imported' | 'done' | 'wait' | 'cap_reached' | 'busy' | 'paused'; asked: number; found: number; notFound: number };
const OUTCOME_FA: Record<TeamResult['outcome'], string> = {
  imported: 'شناسایی انجام شد.', done: 'همهٔ شماره‌های تیم شما بررسی شده است.', wait: 'کمی صبر کنید و دوباره امتحان کنید.',
  cap_reached: 'سقف امروز پر شده است؛ فردا دوباره امتحان کنید.', busy: 'یک شناسایی دیگر در جریان است؛ کمی بعد دوباره امتحان کنید.', paused: 'شناسایی موقتاً متوقف است؛ کمی بعد دوباره امتحان کنید.',
};
function TeamLookupView({ st, busy, err, go, onClose }: { st: TeamStatus; busy: boolean; err: string; go: (fn: () => Promise<unknown>, ok?: string) => Promise<void>; onClose: () => void }) {
  const connected = st.account.connected; const c = st.contacts;
  const noTeam = !st.teams.length;
  const scopeText = st.teams.length === 2 ? 'هر دو تیم فروش' : `تیم‌های فروش (${st.teams.map((t) => t.name).join('، ')})`;
  const pct = c.universe ? Math.min(100, Math.round((c.imported / c.universe) * 100)) : 0;
  const [last, setLast] = useState<TeamResult | null>(null);
  const run = () => go(async () => {
    const r = await shApi<{ result: TeamResult }>('/contact-sync/team-lookup', 'POST', {});
    setLast(r.result);
  });
  const canRun = connected && st.sidecarConfigured && !noTeam && c.remaining > 0;
  const foot = <>
    {connected && !noTeam ? <button type="button" className="sh-btn pri" disabled={busy || !canRun} onClick={() => void run()} data-testid="sh-cs-team-run">اجرای شناسایی برای تیم‌های فروش</button> : null}
    <button type="button" className="sh-btn ghost" onClick={onClose}>بستن</button></>;
  return <Wizard title="شناسایی خودکار از دفترچه‌ی بله" short onClose={onClose} testId="sh-cs" foot={foot}>
    <div className="sh-stack sh-cs" data-testid="sh-cs-team-view">
      {/* t1063 v3: status chip on its own line; team chips together on the next line (390 width). */}
      <div className="sh-stack" style={{ gap: 8 }} data-testid="sh-cs-team-head">
        <div className="sh-row"><span className={`sh-chip ${connected ? 'ok' : 'bad'}`} data-testid="sh-cs-account">{connected ? 'حساب بله وصل است' : 'وصل نیست'}</span></div>
        {st.teams.length ? <div className="sh-row sh-wrap" data-testid="sh-cs-team-chips">{st.teams.map((t) => <span key={t.id} className="sh-chip" data-testid={`sh-cs-team-${t.id}`}>{t.name}</span>)}</div> : null}
      </div>
      {!connected ? <p className="sh-sub" style={{ margin: 0 }} data-testid="sh-cs-team-offline">حساب بلهٔ اختصاصی وصل نیست؛ سوپرادمین باید وصل کند. بعد از وصل شدن، می‌توانید شناسایی مشتری‌های تیم‌های فروش را اجرا کنید. وصل و قطع حساب، تنظیمات و واردکردن همهٔ شماره‌ها فقط دست سوپرادمین است.</p> : null}
      {noTeam ? <p className="sh-err" role="alert" data-testid="sh-cs-team-none">هیچ تیم فروشِ فعالی تعریف نشده است.</p> : null}
      {connected && !noTeam ? <>
        <p className="sh-sub" style={{ margin: 0 }} data-testid="sh-cs-team-intro">شناسایی برای مشتری‌های {scopeText} اجرا می‌شود (مشتری‌های بدون تیم کنار گذاشته می‌شوند). <b>هیچ پیامی برای مشتری فرستاده نمی‌شود.</b></p>
        <div className="sh-cs-progmeta" data-testid="sh-cs-progmeta"><span dir="rtl"><bdi>{fa(c.imported)}</bdi> از <bdi>{fa(c.universe)}</bdi> · <bdi>{fa(pct)}٪</bdi></span>
          <span className="eta">{c.remaining ? etaText(c.remaining, st.settings.batchSize, st.settings.intervalS, { dailyCap: st.settings.dailyCap, importedToday: c.importedToday }) : 'تمام شده'}</span></div>
        <div className="sh-prog" role="progressbar" aria-valuenow={pct} aria-valuemin={0} aria-valuemax={100} data-testid="sh-cs-bar"><i style={{ width: `${pct}%` }} /></div>
        <div className="sh-row sh-wrap" data-testid="sh-cs-chips">
          <span className="sh-chip ok">در بله هست {fa(c.found)}</span><span className="sh-chip">در بله نیست {fa(c.notFound)}</span>
          <span className="sh-chip">باقی‌مانده {fa(c.remaining)}</span>
          <span className="sh-chip">امروز {fa(c.importedToday)} از {fa(st.settings.dailyCap)}</span></div>
        <p className="sh-sub" style={{ margin: 0 }}>هر بار تا {fa(st.settings.batchSize)} شماره بررسی می‌شود.{st.lastBatchAt ? ` آخرین دسته: ${faDateTime(st.lastBatchAt)}.` : ''}</p>
        {last ? <p className="sh-sub" style={{ margin: 0 }} data-testid="sh-cs-team-result">{last.outcome === 'imported' ? `${fa(last.asked)} شماره بررسی شد: ${fa(last.found)} در بله هست، ${fa(last.notFound)} در بله نیست.` : OUTCOME_FA[last.outcome]}</p> : null}
      </> : null}
      {err ? <p className="sh-err" role="alert" data-testid="sh-cs-err">{err}</p> : null}
    </div>
  </Wizard>;
}
