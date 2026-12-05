import { useEffect, useMemo, useState } from 'react';
import './consult-tags.css';
import { ctApi, useConsultTags, useConsultTemplates, useCustomerConsultTags, useInvalidateConsultTags, CtError } from './api';
import { TagPicker } from './chips';
import { fd } from '@/features/bale-bot/api';

export default function AfterConsult({ customerId, customerName, onClose, onDone }: { customerId: number; customerName?: string; onClose: () => void; onDone?: () => void }) {
  const tagsQ = useConsultTags({ includeInactive: false });
  const custQ = useCustomerConsultTags(customerId);
  const inv = useInvalidateConsultTags();
  const [step, setStep] = useState<'tags' | 'msg'>('tags');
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
  const [tab, setTab] = useState<'plans' | 'general' | 'educational' | 'all'>('all');
  const tpl = useConsultTemplates(sms ? 'sms' : 'bale', customerId, step === 'msg');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [sendErr, setSendErr] = useState('');
  const [sent, setSent] = useState<'bale' | 'sms' | null>(null);
  const max = 20;
  const items = useMemo(() => {
    const all = [...(tpl.data?.items ?? []), ...(sms ? [] : (tpl.data?.quick ?? []))];
    if (tab === 'all') return all;
    return all.filter((i) => (i.tab ?? 'general') === tab);
  }, [tpl.data, tab]);

  const toggle = (id: number) => setSelected((s) => {
    const cur = s ?? initial;
    return cur.includes(id) ? cur.filter((x) => x !== id) : cur.length >= max ? cur : [...cur, id];
  });

  const saveTags = async () => {
    await ctApi.setCustomer(customerId, sel);
    inv();
  };

  const finish = async (doSend: boolean) => {
    setBusy(true); setErr(''); setSendErr('');
    try {
      await saveTags();
      if (doSend) {
        if (!text.trim()) { setErr('متن پیام را بنویسید.'); setBusy(false); return; }
        try {
          const r = await ctApi.sendConsult(customerId, text.trim());
          setSent(r.channel);
          inv();
        } catch (e) {
          setSendErr(e instanceof CtError ? e.message : 'ارسال انجام نشد.');
          setBusy(false);
          return;
        }
      }
      onDone?.();
      if (!doSend) onClose();
    } catch (e) { setErr(e instanceof CtError ? e.message : 'ثبت تگ‌ها انجام نشد.'); }
    finally { setBusy(false); }
  };

  const retry = async () => { await finish(true); };

  return (
    <div className="ct-modal" role="dialog" aria-modal="true" aria-labelledby="ct-after-title" data-testid="ct-after-consult">
      <div className="bk" onClick={onClose} />
      <div className="box" style={{ width: 'min(520px, 100%)' }}>
        <h3 id="ct-after-title">بعد از مشاوره{customerName ? ` — ${customerName}` : ''}</h3>
        <div className="ct-steps" data-testid="ct-after-progress">
          <span className="done">نتیجه</span>
          <span>←</span>
          <span className={step === 'tags' ? 'on' : 'done'}>تگ‌ها</span>
          <span>←</span>
          <span className={step === 'msg' ? 'on' : ''}>پیام (اختیاری)</span>
        </div>

        {step === 'tags' ? (
          <div className="ct-wz" data-testid="ct-after-tags">
            <p className="ct-hint">انتخاب تگ اختیاری است. {fd(sel.length)} از {fd(max)} تگ</p>
            {sel.length >= max ? <p className="ct-warn">حداکثر ۲۰ تگ برای هر مشتری انتخاب شده است.</p> : null}
            <TagPicker tags={tagsQ.data?.tags ?? []} selected={sel} onToggle={toggle} max={max} />
            {err ? <p className="ct-err" role="alert">{err}</p> : null}
            <div className="ct-acts">
              <button type="button" className="ct-btn pri" disabled={busy} onClick={() => { void saveTags().then(() => setStep('msg')).catch((e) => setErr(e instanceof CtError ? e.message : 'ثبت نشد.')); }} data-testid="ct-after-next">بعدی</button>
              <button type="button" className="ct-btn" onClick={onClose}>بعداً</button>
            </div>
          </div>
        ) : (
          <div className="ct-wz" data-testid={sms ? 'ct-after-sms' : 'ct-after-bale'}>
            <div className="ct-row">
              <label className="ct-row">
                <input type="checkbox" checked={wantSend} onChange={(e) => setWantSend(e.target.checked)} data-testid="ct-send-tick" />
                ارسال پیام
              </label>
              <span className={`ct-chan${sms ? ' sms' : ''}`}>{sms ? 'پیامک' : 'بله'}</span>
            </div>
            {sms ? <p className="ct-note">این مشتری در ربات بله نیست. پیام به‌صورت پیامک از طریق سفیر فرستاده می‌شود و هزینه‌دار است.</p> : null}
            {wantSend ? (
              <>
                <div className="ct-tabs-msg" role="tablist">
                  {([['all', 'همه'], ['plans', 'طرح‌ها'], ['general', 'عمومی'], ['educational', 'آموزشی']] as const).map(([k, l]) => (
                    <button key={k} type="button" className="ct-btn" aria-pressed={tab === k} onClick={() => setTab(k)}>{l}</button>
                  ))}
                </div>
                <div className="ct-tray" data-testid="ct-templates">
                  {items.map((it) => (
                    <button key={String(it.id)} type="button" className="ct-btn" onClick={() => setText(it.body)}>{it.title}</button>
                  ))}
                  {sms && (tpl.data?.hiddenBaleOnly ?? 0) > 0 ? <p className="ct-hint hid-note">{fd(tpl.data!.hiddenBaleOnly)} پیام آماده فقط برای گفتگوی بله پنهان شد.</p> : null}
                </div>
                <textarea className="ct-text" value={text} onChange={(e) => setText(e.target.value)} maxLength={4096} placeholder="متن پیام" data-testid="ct-send-text" />
                {!text.trim() ? <p className="ct-err">اگر ارسال پیام تیک خورده باشد، متن الزامی است.</p> : null}
              </>
            ) : null}
            {err ? <p className="ct-err" role="alert">{err}</p> : null}
            {sendErr ? (
              <div className="ct-fail" role="alert" data-testid="ct-send-fail">
                <p>{sendErr}</p>
                <button type="button" className="ct-btn pri" disabled={busy} onClick={() => void retry()} data-testid="ct-send-retry">تلاش دوباره</button>
              </div>
            ) : null}
            {sent ? <p className="ct-ok" data-testid="ct-send-ok">{sent === 'sms' ? 'پیامک از طریق سفیر ارسال شد' : 'پیام در بله ارسال شد'}</p> : null}
            <div className="ct-acts">
              {sent ? <button type="button" className="ct-btn pri" onClick={() => { onDone?.(); onClose(); }} data-testid="ct-after-done">بستن</button>
                : <button type="button" className="ct-btn pri" disabled={busy || (wantSend && !text.trim())} onClick={() => void finish(wantSend)} data-testid="ct-after-submit">{wantSend ? 'ارسال پیام' : 'ثبت'}</button>}
              <button type="button" className="ct-btn" onClick={() => setStep('tags')}>قبلی</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
