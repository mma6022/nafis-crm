import { useEffect, useMemo, useRef, useState } from 'react';
import './consult-tags.css';
import { ctApi, useConsultTags, useConsultTemplates, useCustomerConsultTags, useInvalidateConsultTags, CtError } from './api';
import { CtCheck, CtDialog, TagPicker } from './chips';
import { fd } from '@/features/bale-bot/api';

type Tab = 'plans' | 'general' | 'educational';
const TABS: Array<[Tab, string]> = [['plans', 'طرح‌ها'], ['general', 'عمومی'], ['educational', 'آموزشی']];
const ERR_ICON = <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="7" cy="7" r="5.5" /><path d="M7 4v3.5M7 9.6v.1" strokeLinecap="round" /></svg>;

function Stepper({ step }: { step: 2 | 3 }) {
  const names = ['نتیجه', 'تگ‌ها', 'پیام'];
  return (
    <div className="ct-stp" data-testid="ct-after-progress" role="list" aria-label="مرحله‌ها">
      {names.map((n, i) => {
        const cls = i + 1 < step ? 'done' : i + 1 === step ? 'on' : '';
        return (
          <span className="stpw" key={n}>
            <span className={`s ${cls}`} role="listitem" aria-current={cls === 'on' ? 'step' : undefined}><i>{cls === 'done' ? '✓' : fd(i + 1)}</i>{n}</span>
            {i < 2 ? <span className={`ln${i + 1 < step ? ' done' : ''}`} /> : null}
          </span>
        );
      })}
    </div>
  );
}

export default function AfterConsult({ customerId, customerName, onClose, onDone }: { customerId: number; customerName?: string; onClose: () => void; onDone?: () => void }) {
  const tagsQ = useConsultTags({ includeInactive: false });
  const custQ = useCustomerConsultTags(customerId);
  const inv = useInvalidateConsultTags();
  const [step, setStep] = useState<2 | 3>(2);
  const [selected, setSelected] = useState<number[] | null>(null);
  const initial = (custQ.data?.tags ?? []).filter((t) => t.active).map((t) => t.id);
  const sel = selected ?? initial;
  const channel = custQ.data?.channel ?? (custQ.data?.hasBaleChat ? 'bale' : 'sms');
  const sms = channel === 'sms';
  const [wantSend, setWantSend] = useState(false);
  const [wantInit, setWantInit] = useState(false);
  useEffect(() => {
    if (wantInit || !custQ.data) return;
    setWantSend(custQ.data.channel !== 'sms');
    setWantInit(true);
  }, [custQ.data, wantInit]);
  const [text, setText] = useState('');
  const [tplId, setTplId] = useState<string | null>(null);
  const [tab, setTab] = useState<Tab | null>(null);
  const tpl = useConsultTemplates(sms ? 'sms' : 'bale', customerId, step === 3);
  const [busy, setBusy] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [err, setErr] = useState('');
  const [sendErr, setSendErr] = useState('');
  const [sent, setSent] = useState<'bale' | 'sms' | null>(null);
  const taRef = useRef<HTMLTextAreaElement>(null);
  const max = 20;

  const all = useMemo(() => [...(tpl.data?.items ?? []), ...(sms ? [] : (tpl.data?.quick ?? []))], [tpl.data, sms]);
  const inTab = (t: Tab) => all.filter((i) => ((i.tab ?? 'general') as Tab) === t);
  const curTab: Tab = tab ?? (TABS.find(([k]) => inTab(k).length)?.[0] ?? 'plans');
  const items = inTab(curTab);

  const toggle = (id: number) => setSelected((s) => {
    const cur = s ?? initial;
    return cur.includes(id) ? cur.filter((x) => x !== id) : cur.length >= max ? cur : [...cur, id];
  });
  const saveTags = async () => { await ctApi.setCustomer(customerId, sel); inv(); };
  const missing = attempted && !text.trim();
  useEffect(() => { if (missing) document.querySelector('[data-testid=ct-text-required]')?.scrollIntoView({ block: 'nearest' }); }, [missing]);

  const finish = async (doSend: boolean) => {
    if (doSend && !text.trim()) { setAttempted(true); taRef.current?.focus(); return; }
    setBusy(true); setErr(''); setSendErr('');
    try {
      await saveTags();
      if (doSend) {
        try {
          const r = await ctApi.sendConsult(customerId, text.trim());
          setSent(r.channel);
          inv();
        } catch (e) {
          setSendErr(e instanceof CtError ? e.message : 'ارسال انجام نشد.');
          return;
        }
      }
      onDone?.();
      if (!doSend) onClose();
    } catch (e) { setErr(e instanceof CtError ? e.message : 'ثبت تگ‌ها انجام نشد.'); }
    finally { setBusy(false); }
  };

  const title = <>ثبت نتیجهٔ مشاوره{customerName ? <> · <span>{customerName}</span></> : null} <span className="ct-idb" dir="ltr">#{fd(customerId)}</span></>;
  const footer = step === 2 ? (
    <>
      <button type="button" className="ct-btn ghost" onClick={onClose}>بعداً</button>
      <span className="grow" />
      <button type="button" className="ct-btn pri" disabled={busy} onClick={() => { void saveTags().then(() => setStep(3)).catch((e) => setErr(e instanceof CtError ? e.message : 'ثبت نشد.')); }} data-testid="ct-after-next">ادامه</button>
    </>
  ) : (
    <>
      <button type="button" className="ct-btn ghost" onClick={() => setStep(2)} disabled={busy || !!sent}>قبلی</button>
      <span className="grow" />
      {sent ? <button type="button" className="ct-btn pri" onClick={() => { onDone?.(); onClose(); }} data-testid="ct-after-done">بستن</button>
        : <button type="button" className="ct-btn pri" disabled={busy} onClick={() => void finish(wantSend)} data-testid="ct-after-submit">{wantSend ? 'ثبت و ارسال پیام' : 'ثبت'}</button>}
    </>
  );

  return (
    <CtDialog title={title} onClose={onClose} wide testid="ct-after-consult" labelId="ct-after-title" footer={footer}>
      <Stepper step={step} />
      {step === 2 ? (
        <div data-testid="ct-after-tags">
          <div className="ct-sh"><h3>تگ‌های این مشاوره</h3>{sel.length ? <span className="cn">{fd(sel.length)} از {fd(max)} تگ</span> : <span className="ct-opt-pill">اختیاری</span>}</div>
          {sel.length >= max ? <p className="ct-lim warn">حداکثر ۲۰ تگ برای هر مشتری انتخاب شده است.</p> : sel.length ? <p className="ct-lim">{fd(sel.length)} از {fd(max)} تگ</p> : null}
          <TagPicker tags={tagsQ.data?.tags ?? []} selected={sel} onToggle={toggle} max={max} />
          {err ? <p className="ct-err" role="alert">{ERR_ICON}{err}</p> : null}
        </div>
      ) : (
        <div data-testid={sms ? 'ct-after-sms' : 'ct-after-bale'}>
          <div className="ct-sh"><h3>ارسال پیام</h3><span className="ct-opt-pill">اختیاری</span></div>
          <CtCheck checked={wantSend} onChange={(v) => { setWantSend(v); if (!v) setAttempted(false); }} testid="ct-send-tick">
            ارسال پیام <span className={`ct-chlab ${sms ? 'sms' : 'bale'}`}>{sms ? 'پیامک' : 'بله'}</span>
          </CtCheck>
          {sms ? <p className="ct-note-sms">این مشتری در ربات بله نیست. پیام به‌صورت پیامک از طریق سفیر فرستاده می‌شود و هزینه‌دار است.</p> : null}
          {wantSend ? (
            <>
              <div className="ct-qt" role="tablist">
                {TABS.map(([k, l]) => (
                  <button key={k} type="button" role="tab" aria-selected={curTab === k} className={curTab === k ? 'on' : ''} onClick={() => setTab(k)}>{l}<span className="n">{fd(inTab(k).length)}</span></button>
                ))}
              </div>
              <div data-testid="ct-templates" role="radiogroup" aria-label="پیام‌های آماده">
                {items.length ? items.map((it) => {
                  const k = String(it.id); const on = tplId === k;
                  return (
                    <button key={k} type="button" role="radio" aria-checked={on} className={`ct-opt${on ? ' on' : ''}`} onClick={() => { setTplId(k); setText(it.body); }}>
                      <span className="rd" /><span className="bd"><b>{it.title}</b><span className="tx">{it.body}</span></span>
                    </button>
                  );
                }) : <div className="ct-nores">پیامی در این دسته نیست.</div>}
              </div>
              {sms && (tpl.data?.hiddenBaleOnly ?? 0) > 0 ? <p className="ct-hid-note">{fd(tpl.data!.hiddenBaleOnly)} پیام آماده فقط برای بله در این فهرست نیست.</p> : null}
              <textarea ref={taRef} className={`ct-tarea${missing ? ' bad' : ''}`} value={text} rows={3} maxLength={4096} placeholder="متن پیام را بنویسید" aria-label="متن پیام" aria-invalid={missing || undefined}
                onChange={(e) => { setText(e.target.value); if (e.target.value.trim()) setAttempted(false); }} data-testid="ct-send-text" />
              {missing ? <p className="ct-err" role="alert" data-testid="ct-text-required">{ERR_ICON}متن الزامی است. متن پیام را بنویسید یا یک پیام آماده انتخاب کنید.</p> : null}
            </>
          ) : null}
          {err ? <p className="ct-err" role="alert">{ERR_ICON}{err}</p> : null}
          {sendErr ? (
            <div className="ct-failine" role="alert" data-testid="ct-send-fail">
              <span>{sendErr}</span>
              <button type="button" className="ct-btn ghost" disabled={busy} onClick={() => void finish(true)} data-testid="ct-send-retry">تلاش دوباره</button>
            </div>
          ) : null}
          {sent ? <p className="ct-okline" data-testid="ct-send-ok">{sent === 'sms' ? 'پیامک از طریق سفیر ارسال شد' : 'پیام در بله ارسال شد'}</p> : null}
        </div>
      )}
    </CtDialog>
  );
}
