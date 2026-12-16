/* t1228 «ارسال نهایی قراردادها» (sales manager + system admin only).
   Contracts an expert sent while Emzami asks for an SMS code (or while flag.emzame_otp_queue_v1 is ON) wait here.
   The manager selects some, gets the SMS code once, and the CRM sends them; one code covers further sends while Emzami's token is valid. */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, CheckCircle2, FileSignature, KeyRound, Loader2, Send, ShieldCheck, X, XCircle } from 'lucide-react';
import { ErrorState, SkeletonPanel } from '@/components/CrmShell';
import { OtpCodeStep, OtpRequestStep, StepProgress, fa, faDateTime, faTime, getJson, msgOf, postJson } from './otp';
import './final-send.css';

type QueueItem = { queueId: number; generationId: number; caseId: number | null; customer: string; customerPhone: string | null; expert: string; plan: string | null;
  purpose: string; status: 'queued' | 'sending'; requestedAt: string; attempts: number; lastMessage: string | null; lastAttemptAt: string | null };
type Session = { valid: boolean; expiresAt: string | null; refreshable: boolean };
type QueueData = { items: QueueItem[]; session: Session; mobileLast2: string | null; flagOn: boolean };
type SendResult = { queueId: number; generationId?: number; ok: boolean; code?: string; message?: string | null };
const PURPOSE_FA: Record<string, string> = { primary: 'قرارداد اصلی', amendment: 'الحاقیه', toman_replacement: 'جایگزین تومانی' };

export default function FinalSendPage() {
  const qc = useQueryClient();
  const q = useQuery<QueueData>({ queryKey: ['efs-queue'], queryFn: () => getJson<QueueData>('/contracts/final-send/queue'), refetchInterval: 30_000, retry: false });
  const [selected, setSelected] = useState<number[]>([]);
  const [wizard, setWizard] = useState(false);
  const items = q.data?.items ?? [];
  const queuedIds = useMemo(() => items.filter((i) => i.status === 'queued').map((i) => i.queueId), [items]);
  // t1228 r2 (Armita): «انتخاب همه» skips rows whose last final send failed; they can still be ticked one by one.
  const allIds = useMemo(() => items.filter((i) => i.status === 'queued' && !i.lastMessage).map((i) => i.queueId), [items]);
  const sel = selected.filter((id) => queuedIds.includes(id));
  const allOn = allIds.length > 0 && allIds.every((id) => sel.includes(id));
  const toggle = (id: number) => setSelected((s) => (s.includes(id) ? s.filter((x) => x !== id) : [...s, id]));
  // t1228 r2 (Armita): on phones the action bar is fixed right above the bottom nav; measure nav + bar for the list's bottom padding.
  const barRef = useRef<HTMLDivElement | null>(null);
  const loaded = !q.isLoading && !q.isError && !!q.data;
  const hasItems = (q.data?.items.length ?? 0) > 0;
  useEffect(() => {
    const page = document.querySelector('[data-testid="page-final-send"]') as HTMLElement | null;
    if (!page) return;
    const apply = () => {
      const nav = [...document.querySelectorAll('nav.ss-tb, nav.bottom-nav, .bottom-nav-v2, nav.xd-dock, .xd-dock, nav.gl-tabs')]
        .find((n) => getComputedStyle(n).position === 'fixed' && n.getBoundingClientRect().height > 0) as HTMLElement | undefined;
      const navH = nav ? Math.round(window.innerHeight - nav.getBoundingClientRect().top) : 0;
      page.style.setProperty('--efs-nav', navH + 'px');
      const bar = barRef.current;
      if (bar) page.style.setProperty('--efs-bar-h', Math.round(bar.getBoundingClientRect().height) + 'px');
    };
    apply();
    const t = window.setTimeout(apply, 400);
    window.addEventListener('resize', apply);
    return () => { window.clearTimeout(t); window.removeEventListener('resize', apply); };
  }, [loaded, hasItems, selected.length]);
  if (q.isLoading) return <SkeletonPanel rows={5} />;
  if (q.isError || !q.data) return <section className="data-page"><div className="panel">{(q.error as Error | null)?.message === '403'
    ? <div className="empty-state"><strong>این بخش فقط برای مدیر فروش و مدیر سیستم است.</strong></div> : <ErrorState onRetry={() => q.refetch()} />}</div></section>;
  const s = q.data.session;
  return (
    <section className="data-page efs" data-testid="page-final-send">
      <div className={'efs-session ' + (s.valid ? 'is-valid' : 'is-off')} data-testid="efs-session">
        {s.valid ? <ShieldCheck size={20} aria-hidden="true" /> : <KeyRound size={20} aria-hidden="true" />}
        <div>
          <strong>{s.valid ? 'ورود امضامی فعال است' : 'برای ارسال، کد پیامکی امضامی لازم است'}</strong>
          <span>{s.valid ? 'تا حدود ساعت ' + faTime(s.expiresAt) + ' ارسال‌ها بدون کد جدید انجام می‌شود.' : q.data.mobileLast2 ? 'کد به موبایل حساب امضامی که به ‎…' + fa(q.data.mobileLast2) + ' ختم می‌شود پیامک می‌شود.' : 'موبایل ورود امضامی ثبت نشده است.'}</span>
        </div>
      </div>
      <p className="efs-intro">قراردادهایی که کارشناس‌ها فرستاده‌اند و امضامی برای ارسالشان کد پیامکی می‌خواهد، اینجا منتظر ارسال نهایی هستند. یک یا چند مورد را انتخاب کنید و «ارسال نهایی» را بزنید.</p>
      <div className="panel efs-panel">
        {items.length === 0 ? (
          <div className="efs-empty" data-testid="efs-empty"><FileSignature size={28} aria-hidden="true" /><strong>قراردادی در انتظار ارسال نهایی نیست</strong></div>
        ) : (
          <>
            <div className="efs-toolbar">
              <label className="efs-check-all">
                <input type="checkbox" checked={allOn} onChange={() => setSelected(allOn ? [] : allIds)} disabled={allIds.length === 0} data-testid="efs-select-all" />
                <span>{'انتخاب همه (' + fa(allIds.length) + ')'}</span>
              </label>
            </div>
            <ul className="efs-list" data-testid="efs-list">
              <li className="efs-row efs-head" aria-hidden="true">
                <span /><span>پرونده</span><span>مشتری</span><span>کارشناس</span><span>طرح</span><span>زمان درخواست</span><span>وضعیت</span>
              </li>
              {items.map((it) => (
                <li key={it.queueId} className={'efs-row' + (sel.includes(it.queueId) ? ' is-sel' : '')} data-testid={'efs-row-' + it.queueId}>
                  <span className="efs-cell-check"><input type="checkbox" aria-label={'انتخاب قرارداد پرونده ' + fa(it.caseId ?? it.generationId)} checked={sel.includes(it.queueId)} disabled={it.status !== 'queued'} onChange={() => toggle(it.queueId)} /></span>
                  <span className="efs-cell-case"><b>{it.caseId ? 'پرونده ' + fa(it.caseId) : 'قرارداد ' + fa(it.generationId)}</b><small>{PURPOSE_FA[it.purpose] ?? it.purpose}</small></span>
                  <span className="efs-cell-customer"><span className="efs-pii">{it.customer}</span>{it.customerPhone && <small dir="ltr" className="efs-pii">{fa(it.customerPhone)}</small>}</span>
                  <span className="efs-cell-expert"><small className="efs-k">کارشناس</small>{it.expert}</span>
                  <span className="efs-cell-plan"><small className="efs-k">طرح</small>{it.plan ?? '—'}</span>
                  <span className="efs-cell-time"><small className="efs-k">درخواست</small>{faDateTime(it.requestedAt)}</span>
                  <span className="efs-cell-status">
                    <span className={'efs-chip ' + (it.status === 'sending' ? 'is-sending' : it.lastMessage ? 'is-failed' : '')}>{it.status === 'sending' ? 'در حال ارسال' : it.lastMessage ? 'خطا در ارسال' : 'در انتظار ارسال نهایی'}</span>
                    {it.lastMessage && <small className="efs-last-error" title={it.lastMessage}><AlertTriangle size={13} aria-hidden="true" />{it.lastMessage}</small>}
                  </span>
                </li>
              ))}
            </ul>
          </>
        )}
      </div>
      {items.length > 0 && (
        <div className="efs-bar" data-testid="efs-bar" ref={barRef}>
          <span>{sel.length ? fa(sel.length) + ' قرارداد انتخاب شد' : 'قراردادی انتخاب نشده'}</span>
          <button type="button" className="efs-btn efs-btn-primary" disabled={!sel.length} onClick={() => setWizard(true)} data-testid="button-efs-final-send"><Send size={18} aria-hidden="true" />ارسال نهایی</button>
        </div>
      )}
      {wizard && <FinalSendWizard ids={sel} items={items} session={s} mobileLast2={q.data.mobileLast2}
        onClose={() => { setWizard(false); setSelected([]); void qc.invalidateQueries({ queryKey: ['efs-queue'] }); void qc.invalidateQueries({ queryKey: ['efs-me'] }); }} />}
    </section>
  );
}

function FinalSendWizard({ ids, items, session, mobileLast2, onClose }: { ids: number[]; items: QueueItem[]; session: Session; mobileLast2: string | null; onClose: () => void }) {
  const [needCode, setNeedCode] = useState(!session.valid);
  const steps = needCode ? ['تأیید', 'دریافت کد', 'وارد کردن کد', 'نتیجه'] : ['تأیید', 'نتیجه'];
  const [step, setStep] = useState(0);
  const [last2, setLast2] = useState(mobileLast2);
  const [sending, setSending] = useState(false);
  const [results, setResults] = useState<SendResult[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [codeAgain, setCodeAgain] = useState(false);
  // t1228 r2 (Armita): «تلاش دوباره برای ناموفق‌ها» re-sends only the failed ones.
  const [sendIds, setSendIds] = useState(ids);
  const chosen = items.filter((i) => sendIds.includes(i.queueId));
  const send = async (idsToSend: number[] = sendIds) => {
    setSendIds(idsToSend);
    setSending(true); setError(null); setResults(null); setStep(steps.length - 1);
    const r = await postJson('/contracts/final-send/send', { queueIds: idsToSend });
    setSending(false);
    if (r.ok) { setResults(r.data?.results ?? []); return; }
    if (r.data?.error === 'otp_required') { setCodeAgain(true); setNeedCode(true); }
    setError(msgOf(r, 'ارسال انجام نشد.'));
  };
  const okCount = results?.filter((x) => x.ok).length ?? 0;
  const failedIds = results?.filter((x) => !x.ok && x.code !== 'otp_required').map((x) => x.queueId) ?? [];
  const label = (id: number) => { const it = items.find((i) => i.queueId === id); return it ? (it.caseId ? 'پرونده ' + fa(it.caseId) : 'قرارداد ' + fa(it.generationId)) + ' · ' + it.customer : 'قرارداد'; };
  return (
    <div className="efs-overlay" role="dialog" aria-modal="true" aria-labelledby="efs-wiz-title" data-testid="efs-wizard">
      <div className="efs-sheet">
        <div className="efs-sheet-head">
          <h2 id="efs-wiz-title">ارسال نهایی به امضامی</h2>
          <button type="button" className="efs-icon-btn" onClick={onClose} aria-label="بستن" disabled={sending}><X size={20} /></button>
        </div>
        <StepProgress steps={steps} current={step} />
        {step === 0 && (
          <div className="efs-step-body" data-testid="efs-step-confirm">
            <p className="efs-lead">{fa(chosen.length) + ' قرارداد برای امضای مشتری به امضامی فرستاده می‌شود:'}</p>
            <ul className="efs-mini-list">{chosen.map((c) => <li key={c.queueId}><FileSignature size={15} aria-hidden="true" />{label(c.queueId)}</li>)}</ul>
            {!needCode && <p className="efs-sub">{'ورود امضامی تا حدود ساعت ' + faTime(session.expiresAt) + ' فعال است؛ کد جدید لازم نیست.'}</p>}
            <div className="efs-actions efs-actions-code">
              <button type="button" className="efs-btn efs-btn-primary" onClick={() => (needCode ? setStep(1) : void send())} data-testid="button-efs-confirm">{(needCode ? 'ادامه' : 'ارسال') + ' ←'}</button>
              <button type="button" className="efs-btn efs-btn-ghost" onClick={onClose}>انصراف</button>
            </div>
          </div>
        )}
        {needCode && step === 1 && <OtpRequestStep requestPath="/contracts/final-send/otp/request" mobileLast2={last2} onSent={(l) => { setLast2(l); setStep(2); }} onCancel={() => setStep(0)} cancelLabel="بازگشت" />}
        {needCode && step === 2 && <OtpCodeStep requestPath="/contracts/final-send/otp/request" verifyPath="/contracts/final-send/otp/verify" mobileLast2={last2} verifyLabel="تأیید کد و ارسال" onVerified={() => void send()} onBack={() => setStep(1)} />}
        {step === steps.length - 1 && (
          <div className="efs-step-body" data-testid="efs-step-result">
            {sending && <p className="efs-lead efs-sending"><Loader2 size={20} className="efs-spin" aria-hidden="true" />در حال ارسال به امضامی…</p>}
            {error && <p className="efs-error" role="alert">{error}</p>}
            {results && (
              <>
                <p className="efs-lead">{fa(okCount) + ' از ' + fa(results.length) + ' قرارداد ارسال شد.'}</p>
                <ul className="efs-results" data-testid="efs-results">
                  {results.map((r) => (
                    <li key={r.queueId} className={r.ok ? 'ok' : 'fail'}>
                      {r.ok ? <CheckCircle2 size={18} aria-hidden="true" /> : <XCircle size={18} aria-hidden="true" />}
                      <div><b>{label(r.queueId)}</b><span>{r.ok ? 'ارسال شد؛ منتظر امضای مشتری' : (r.message ?? 'ارسال نشد') + ' — به صف برگشت'}</span></div>
                    </li>
                  ))}
                </ul>
              </>
            )}
            {!sending && (
              <div className={'efs-actions' + (failedIds.length > 0 || codeAgain ? ' efs-actions-result' : '')}>
                <button type="button" className="efs-btn efs-btn-ghost" onClick={onClose} data-testid="button-efs-close">بستن</button>
                {codeAgain && <button type="button" className="efs-btn efs-btn-primary" onClick={() => { setCodeAgain(false); setError(null); setStep(1); }}>دریافت کد جدید ←</button>}
                {!codeAgain && failedIds.length > 0 && <button type="button" className="efs-btn efs-btn-primary" onClick={() => void send(failedIds)} data-testid="button-efs-retry-failed">تلاش دوباره برای ناموفق‌ها</button>}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
