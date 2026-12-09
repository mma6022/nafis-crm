/* t1050 «مدارک طرح» on a loan file (flag.bale_doc_tagging_v1; nothing while OFF or when the plan has no selection).
   Exactly the documents the file's plan requires, for one party. Borrower items are the customer's own (already on file from
   earlier requests or tagged from a Bale chat → «از قبل در پروفایل»); guarantor items belong to this file. Typed values are entered
   inline; files are checked against the type's input kind. Data entry only: stages and approvals are unchanged. */
import { useRef, useState } from 'react';
import { docDisplayName } from '@/lib/doc-display-name';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, CheckCircle2, Circle, ClipboardList, Download, MessageCircle, RotateCcw, UploadCloud } from 'lucide-react';
import { api, errText, useMe } from '@/lib/goods-api';
import { acceptAttr, faNum, kindLabel, showValue, useDcMe, type CheckItem, type Checklist } from './api';
import './dc.css';

const STATE_FA: Record<CheckItem['state'], string> = { missing: 'هنوز نیامده', on_file: 'ثبت شده', approved: 'تأیید شده', needs_fix: 'نیاز به اصلاح' };
/** Armita r2: a returned (عودت‌خورده) document or one needing correction does not count as complete. */
export const dcItemComplete = (i: Pick<CheckItem, 'state' | 'returnReason'>) => (i.state === 'on_file' || i.state === 'approved') && i.returnReason === undefined;

export function useChecklist(appId: number, on: boolean) {
  return useQuery({ queryKey: ['dc-checklist', appId], enabled: on, retry: false, queryFn: () => api.get<Checklist>(`/loan-applications/${appId}/doc-checklist`) });
}

export function CatalogChecklist({ appId, party, skin }: { appId: number; party: 'borrower' | 'guarantor'; skin?: 'fdv1' }) {
  const me = useDcMe();
  const q = useChecklist(appId, !!me.data?.enabled);
  if (!me.data?.enabled || !q.data?.hasPlanSelection) return null;
  const items = q.data.items.filter((i) => i.party === party);
  if (!items.length) return null;
  const req = items.filter((i) => i.required), done = req.filter(dcItemComplete).length;
  const noG = party === 'guarantor' && !q.data.hasGuarantor;
  const title = <>مدارک طرح، {party === 'borrower' ? 'متقاضی' : 'ضامن'} <span className="dc-cnt">{faNum(done)} از {faNum(req.length)} الزامی</span></>;
  const sub = party === 'borrower' ? 'روی پروفایل مشتری ذخیره می‌شود؛ هرچه قبلاً آمده (حتی از گفتگوی بله) این‌جا پر است.' : 'برای ضامنِ همین پرونده.';
  const body = <>
    <div className="dc-bar" aria-hidden="true"><i style={{ width: `${(done / Math.max(1, req.length)) * 100}%` }} /></div>
    {noG ? <p className="subtle-note">اول ضامن را ثبت کنید، بعد مدارکش را این‌جا وارد کنید.</p> : null}
    <ul className="dc-items">{items.map((i) => <Row key={i.key} appId={appId} it={i} canEdit={q.data!.canEdit && !noG} max={q.data!.maxBytes} />)}</ul></>;
  if (skin === 'fdv1') return <section className="card sec dc-check" aria-label={`مدارک طرح، ${party === 'borrower' ? 'متقاضی' : 'ضامن'}`} data-testid={`dc-checklist-${party}`}>
    <div className="sh"><div className="sht"><h3><ClipboardList size={20} />{title}</h3><small className="shs">{sub}</small></div></div>{body}</section>;
  return <div className="panel dc-check" data-testid={`dc-checklist-${party}`}>
    <div className="panel-head"><div><h3>{title}</h3><p>{sub}</p></div><ClipboardList size={20} color="#94a3b8" /></div>{body}</div>;
}

function Row({ appId, it, canEdit, max }: { appId: number; it: CheckItem; canEdit: boolean; max: Checklist['maxBytes'] }) {
  const qc = useQueryClient(); const input = useRef<HTMLInputElement>(null);
  const [val, setVal] = useState(it.value ?? ''); const [edit, setEdit] = useState(false);
  const [busy, setBusy] = useState(false); const [err, setErr] = useState<string | null>(null);
  const [retOpen, setRetOpen] = useState(false); const [retReason, setRetReason] = useState('');
  const doReturn = async () => {
    setBusy(true); setErr(null);
    try { await api.post(`/loan-applications/${appId}/doc-checklist/borrower/${it.key}/return`, { reason: retReason.trim() || null }); setRetOpen(false); setRetReason(''); await refresh(); }
    catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };
  const returned = it.party === 'borrower' && it.returnReason !== undefined;
  const refresh = () => qc.invalidateQueries({ queryKey: ['dc-checklist', appId] });
  const saveVal = async () => {
    setBusy(true); setErr(null);
    try { await api.put(`/loan-applications/${appId}/doc-checklist/${it.party}/${it.key}/value`, { value: val }); setEdit(false); await refresh(); }
    catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };
  const upload = async (f: File | undefined) => {
    if (!f) return; setErr(null);
    const img = /^image\//.test(f.type);
    if (f.size > (img ? max.image : max.file)) { setErr(`حجم فایل بیشتر از ${faNum(Math.round((img ? max.image : max.file) / 1048576))} مگابایت است.`); return; }
    setBusy(true);
    try { const fd = new FormData(); fd.append('file', f, f.name); await api.upload(`/loan-applications/${appId}/doc-checklist/${it.party}/${it.key}/file`, fd); await refresh(); }
    catch (e) { setErr(errText(e)); } finally { setBusy(false); if (input.current) input.current.value = ''; }
  };
  const href = it.file ? `/api/loan-applications/${appId}/doc-checklist/file/${it.file.store}/${it.file.id}` : null;
  const typed = it.kind === 'typed';
  const has = it.state !== 'missing';
  return <li className={`st-${it.state}`} data-testid={`dc-item-${it.party}-${it.key}`}>
    <span className="ic" aria-hidden="true">{it.state === 'needs_fix' ? <AlertCircle size={17} /> : has ? <CheckCircle2 size={17} /> : <Circle size={17} />}</span>
    <span className="tx"><b>{docDisplayName(it.name)}<span className={`dc-req ${it.required ? 'r' : 'o'}`}>{it.required ? 'الزامی' : 'اختیاری'}</span></b>
      <small>{typed ? (has && !edit ? <span className="dc-val" dir="auto">{showValue(it.valueType, it.value)}</span> : kindLabel(it)) : `${STATE_FA[it.state]}، ${kindLabel(it)}`}
        {returned ? <span className="dc-ret" data-testid={`dc-returned-${it.key}`}>عودت برای اصلاح{it.returnReason ? `: ${it.returnReason}` : ''}</span> : null}
        {it.pinned ? <span className="dc-pin">نسخه‌ی زمان تأیید نهایی</span> : null}
        {it.fromBale ? <span className="dc-bale"><MessageCircle size={12} /> از گفتگوی بله</span> : has && it.party === 'borrower' && !typed ? <span className="dc-prof">از پروفایل مشتری</span> : null}</small>
      {typed && (edit || !has) && canEdit ? <span className="dc-inline">
        <input value={val} onChange={(e) => setVal(e.target.value)} inputMode={it.valueType === 'text' ? 'text' : it.valueType === 'phone' ? 'tel' : 'numeric'} dir={it.valueType === 'text' ? 'auto' : 'ltr'}
          placeholder={it.valueType === 'amount' ? 'مبلغ به تومان' : it.valueType === 'phone' ? '۰۲۱…' : ''} aria-label={it.name} data-testid={`input-dc-${it.party}-${it.key}`} />
        <button type="button" className="btn btn-primary dc-sm" disabled={busy || !val.trim()} onClick={() => void saveVal()} data-testid={`button-dc-save-${it.party}-${it.key}`}>{busy ? '…' : 'ثبت'}</button>
        {edit ? <button type="button" className="btn btn-ghost dc-sm" onClick={() => { setEdit(false); setVal(it.value ?? ''); }}>انصراف</button> : null}
      </span> : null}
      {err ? <span className="dc-err" role="alert"><AlertCircle size={13} /> {err}</span> : null}
    </span>
    <span className="dc-acts">
      {href ? <a className="btn btn-ghost dc-sm" href={href} download><Download size={14} /> دانلود</a> : null}
      {typed && has && !edit && canEdit ? <button type="button" className="btn btn-ghost dc-sm" onClick={() => setEdit(true)}>ویرایش</button> : null}
      {!typed && canEdit ? <label className="btn btn-ghost dc-sm" style={{ cursor: busy ? 'wait' : 'pointer' }} data-testid={`dc-upload-${it.party}-${it.key}`}>
        <UploadCloud size={14} /> {busy ? 'در حال بارگذاری…' : has ? 'جایگزینی' : 'بارگذاری'}
        <input ref={input} type="file" hidden accept={acceptAttr(it)} disabled={busy} onChange={(e) => void upload(e.target.files?.[0])} /></label> : null}
      {it.party === 'borrower' && canEdit && has && !returned && !it.pinned ? <button type="button" className="btn btn-ghost dc-sm dc-retbtn" onClick={() => setRetOpen((v) => !v)} data-testid={`dc-return-${it.key}`}>
        <RotateCcw size={14} /> عودت برای اصلاح</button> : null}
    </span>
    {retOpen ? <span className="dc-retform" data-testid={`dc-return-form-${it.key}`}>
      <input value={retReason} onChange={(e) => setRetReason(e.target.value)} maxLength={300} placeholder="دلیل عودت (الزامی)، مثلاً عکس ناخواناست" aria-label="دلیل عودت" required data-testid={`input-dc-return-${it.key}`} />
      <button type="button" className="btn btn-primary dc-sm dc-retok" disabled={busy || !retReason.trim()} onClick={() => void doReturn()} data-testid={`button-dc-return-confirm-${it.key}`}>ثبت عودت</button>
      <button type="button" className="btn btn-outline dc-sm dc-retcancel" onClick={() => setRetOpen(false)}>انصراف</button>
      <small>ربات بله دفعه‌ی بعد فقط همین مدرک را از مشتری می‌خواهد. از این‌جا پیامی فرستاده نمی‌شود.</small>
    </span> : null}
  </li>;
}

/** t1052s4130: the advance is locked until the plan's required catalog docs are complete. Server enforces; this shows why. */
export function CatalogAdvanceGate({ appId, docsTab = 'docs', onOpenDocs, planId }: { appId: number; docsTab?: string; onOpenDocs?: () => void; planId?: number | null }) {
  const me = useDcMe();
  const { user } = useMe();
  const q = useChecklist(appId, !!me.data?.enabled);
  const miss = me.data?.enabled ? q.data?.advanceBlock ?? [] : [];
  if (!miss.length) return null;
  // r3: the primary button opens THIS file's «مدارک» tab (FileDetailV1 passes onOpenDocs = switch tab; the classic page falls back to its hash + scroll).
  const open = () => {
    if (onOpenDocs) onOpenDocs(); else window.location.hash = docsTab;
    window.setTimeout(() => document.querySelector('[data-testid^="dc-checklist-"]')?.scrollIntoView({ behavior: 'smooth', block: 'start' }), 150);
  };
  return <div className="dc-gate" role="status" data-testid="dc-advance-gate">
    <b><AlertCircle size={16} /> تا مدارک الزامی طرح کامل نشود، پرونده به مرحله‌ی بعد نمی‌رود.</b>
    <ul>{miss.map((m) => <li key={`${m.party}-${m.key}`}>{docDisplayName(m.name)} ({m.party === 'borrower' ? 'متقاضی' : 'ضامن'}){m.state === 'needs_fix' ? '، عودت برای اصلاح' : ''}</li>)}</ul>
    <div className="dc-gate-acts">
      <button type="button" className="btn dc-gate-link" data-testid="dc-advance-gate-link" onClick={open}>رفتن به مدارک پرونده</button>
      {user?.role === 'admin' ? <a className="dc-gate-edit" href={planId ? `/loan-plans?bws-plan=${planId}` : '/loan-plans'} data-testid="dc-advance-gate-edit-plan">ویرایش مدارک طرح</a> : null}
    </div>
  </div>;
}
export function useCatalogAdvanceBlocked(appId: number): boolean {
  const me = useDcMe();
  const q = useChecklist(appId, !!me.data?.enabled);
  return !!me.data?.enabled && (q.data?.advanceBlock?.length ?? 0) > 0;
}
