/* t1171u «ثبت مدرک برای دیگران»: pieces used by DocTagSheet. A person in the chat (e.g. a mother) may send documents of ANOTHER customer who is
   already in the system (her son). The sheet has two tabs: «ثبت مدرک برای خود مشتری» (default, as before) and «ثبت مدرک برای دیگران», which is a
   2-step wizard: 1) find and pick the other customer (name / mobile / national-code tail, only customers the expert may access) →
   2) pick the document type (shown against THAT customer's own slots). The server re-checks access; ownership and approvals never change. */
import { useEffect, useState, type SyntheticEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { bbFetch, fa, fd } from './api';
import { copyText, I } from './ui';
import { formatMobileGrouped } from '@/lib/phone';
import './doc-for-other.css';

export type BdtTargetRow = { id: number; name: string; phone: string; phoneMasked: boolean; nationalTail: string | null; status: string | null; expert: string | null };
export type BdtPicked = { id: number; name: string };

/** Armita r2: grey #ID badge after the customer name; click copies «#id» (a span, because it sits inside the result row button). */
export function BdoId({ id, toast }: { id: number; toast?: (t: string) => void }) {
  const copy = (e: SyntheticEvent) => { e.stopPropagation(); e.preventDefault(); copyText('#' + id, toast ?? (() => undefined)); };
  return <span className="cid bdo-cid" role="button" tabIndex={0} dir="ltr" aria-label={'شناسه‌ی مشتری ' + fd(id) + '، کپی'} title="کپی شناسه" onClick={copy} onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') copy(e); }} data-testid={'bdo-cid-' + id}>{'#' + fd(id)}</span>;
}

/** Full number for a customer the actor may open; masked only when the server says so. */
const phoneText = (x: BdtTargetRow) => (x.phoneMasked ? fd(x.phone) : formatMobileGrouped(x.phone));

export function BdoTabs({ tab, onTab, disabled }: { tab: 'self' | 'other'; onTab: (t: 'self' | 'other') => void; disabled?: boolean }) {
  const items: { k: 'self' | 'other'; t: string }[] = [{ k: 'self', t: 'ثبت مدرک برای خود مشتری' }, { k: 'other', t: 'ثبت مدرک برای دیگران' }];
  return <div className="bdo-tabs" role="tablist" aria-label="این مدرک برای کیست؟" data-testid="bdo-tabs">
    {items.map((x) => <button key={x.k} type="button" role="tab" id={'bdo-tab-' + x.k} aria-selected={tab === x.k} aria-controls="bdo-panel" disabled={disabled} className={'bdo-tab' + (tab === x.k ? ' on' : '')} onClick={() => onTab(x.k)} data-testid={'bdo-tab-' + x.k}>{x.t}</button>)}
  </div>;
}

export function BdoTargetPicker({ chatId, onPick, toast }: { chatId: number; onPick: (t: BdtPicked) => void; toast?: (t: string) => void }) {
  const [q, setQ] = useState(''); const [term, setTerm] = useState('');
  useEffect(() => { const h = setTimeout(() => setTerm(q.trim()), 250); return () => clearTimeout(h); }, [q]);
  const rq = useQuery<{ results: BdtTargetRow[] }>({ queryKey: ['bb-doc-targets', chatId, term], enabled: term.length >= 2, staleTime: 10_000, retry: false,
    queryFn: () => bbFetch('/bale-bot/chats/' + chatId + '/doc-tags/targets?q=' + encodeURIComponent(term)) });
  const R = rq.data?.results ?? [];
  return <div className="bdo-pick" data-testid="bdo-pick">
    <label className="srch bdo-srch"><I n="search" /><input type="search" autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="نام، شماره‌ی موبایل یا چند رقم آخر کد ملی" aria-label="جستجوی مشتری" data-testid="bdo-search" /></label>
    <p className="bdt-hint">فقط مشتری‌هایی که به پرونده‌شان دسترسی دارید پیدا می‌شوند.</p>
    {term.length < 2 ? null : rq.isLoading ? <p className="bdt-hint" role="status">در حال جستجو…</p> : rq.isError ? <p className="aerr" role="alert"><I n="alert" />جستجو انجام نشد. دوباره تلاش کنید.</p>
      : R.length ? <ul className="bdt-opts bdo-res" aria-label="نتیجه‌ی جستجو" data-testid="bdo-results">{R.map((x) => <li key={x.id}>
        <button type="button" className="bdt-opt bdo-row" onClick={() => onPick({ id: x.id, name: x.name })} data-testid={'bdo-res-' + x.id}>
          <span className="rd" aria-hidden="true" />
          <span className="nm"><b>{x.name}<BdoId id={x.id} toast={toast} /></b><small><bdi dir="ltr" className="num">{phoneText(x)}</bdi>{x.nationalTail ? <>{' · کد ملی '}<bdi dir="ltr" className="num">{'····' + fd(x.nationalTail)}</bdi></> : null}</small></span>
          {x.expert ? <span className="chip mut">{x.expert}</span> : null}
        </button></li>)}</ul>
      : <div className="bdo-none" role="status" data-testid="bdo-none"><I n="search" /><b>مشتری‌ای پیدا نشد.</b><span>نام را کوتاه‌تر بنویسید یا چهار رقم آخر کد ملی را امتحان کنید. مشتری باید از قبل در سامانه ثبت شده و پرونده‌اش در دسترس شما باشد.</span></div>}
  </div>;
}

/** «مرحله ۱ از ۲» progress for the second tab (own markup: the wizard Steps of the modal header are sized for the header). */
export function BdoSteps({ step }: { step: 1 | 2 }) {
  return <ol className="bdo-steps" aria-label={'مرحله‌ی ' + fa(step) + ' از ' + fa(2)} data-testid="bdo-steps">
    <li className={step === 1 ? 'on' : 'done'} aria-current={step === 1 ? 'step' : undefined}><span className="n">{step === 2 ? <I n="check" /> : fa(1)}</span><span className="l">انتخاب مشتری</span></li>
    <li className={step === 2 ? 'on' : ''} aria-current={step === 2 ? 'step' : undefined}><span className="n">{fa(2)}</span><span className="l">نوع مدرک</span></li>
  </ol>;
}

/** Step-2 header: who the document goes to, with «تغییر». */
export function BdoPicked({ target, onChange, locked, toast }: { target: BdtPicked; onChange: () => void; locked?: boolean; toast?: (t: string) => void }) {
  return <div className="bdo-picked" data-testid="bdo-picked"><span className="ic" aria-hidden="true"><I n="contact" /></span>
    <span className="tx"><small>مدرک برای</small><b>{target.name}<BdoId id={target.id} toast={toast} /></b></span>
    {locked ? null : <button type="button" className="bdt-lk" onClick={onChange} data-testid="bdo-change">تغییر مشتری</button>}</div>;
}
