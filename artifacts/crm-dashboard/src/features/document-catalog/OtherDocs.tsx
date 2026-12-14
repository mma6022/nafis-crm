/* t1166u «سایر» (Mohammad): extra documents of the customer that are not in «تعریف مدارک». Shown on the loan file's «مدارک» tab,
   under «مدارک طرح». The expert picks «سایر» and only then a required title field appears; the document is always shown by that
   title, never as «سایر». Not part of the plan's required documents, so completeness counters and gates ignore it.
   r2 (Armita review): on the file-detail page the section spans the full grid (list + notes column) with the doc cards in a grid and
   the add form beside the list; navy primary «ثبت مدرک» (44px, enabled only with a valid title and a file); dropzone
   «انتخاب یا رها کردن فایل» with drag & drop and a picked-file chip with ×; delete asks in a small modal (no browser confirm);
   duplicate title shows a soft inline warning; phones get bottom padding for the dock. */
import { useEffect, useRef, useState, type DragEvent } from 'react';
import { createPortal } from 'react-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, Download, Eye, FileText, FolderPlus, MessageCircle, Plus, Trash2, UploadCloud, X } from 'lucide-react';
import { api, errText } from '@/lib/goods-api';
import { faNum, useDcMe } from './api';
import './other-docs.css';

type OtherDoc = { id: number; title: string; name: string; mime: string; size: number; at: string; byName: string | null; fromBale: boolean };
type OtherList = { items: OtherDoc[]; canEdit: boolean; maxBytes: { image: number; file: number } };

const fold = (s: string) => s.replace(/[يى]/g, 'ی').replace(/ك/g, 'ک').replace(/[\u200c\s]+/g, '').toLowerCase();
export function otherTitleError(raw: string): string | null {
  const t = raw.replace(/\s+/g, ' ').trim();
  if (!t) return 'عنوان مدرک را بنویسید؛ مدرک «سایر» بدون عنوان ذخیره نمی‌شود.';
  const n = [...t].length;
  if (n < 2 || n > 60) return 'عنوان مدرک باید بین ۲ تا ۶۰ نویسه باشد.';
  if (/^(مدرک|مدارک)?(سایر|other|sayer)(مدرک|مدارک)?$/.test(fold(t))) return 'به‌جای «سایر» عنوان واقعی مدرک را بنویسید، مثلاً «عکس چک».';
  return null;
}
const day = (iso: string) => { try { return new Intl.DateTimeFormat('fa-IR', { timeZone: 'Asia/Tehran', month: 'short', day: 'numeric' }).format(new Date(iso)); } catch { return ''; } };
const sizeFa = (n: number) => n >= 1048576 ? `${faNum((n / 1048576).toFixed(1)).replace('.', '٫')} مگابایت` : `${faNum(Math.max(1, Math.round(n / 1024)))} کیلوبایت`;

export function OtherDocs({ appId, skin }: { appId: number; skin?: 'fdv1' }) {
  const me = useDcMe();
  const anchor = useRef<HTMLSpanElement>(null);
  const [host, setHost] = useState<HTMLElement | null>(null);
  const q = useQuery({ queryKey: ['other-docs', appId], enabled: !!me.data?.enabled, retry: false,
    queryFn: () => api.get<OtherList>(`/loan-applications/${appId}/other-documents`).catch(() => null) });
  // fdv1: move the section out of the narrow main column to the end of the page grid, so it spans the full width.
  useEffect(() => {
    if (skin !== 'fdv1') return;
    const grid = anchor.current?.closest('.fgrid');
    if (!grid || !grid.parentElement) return;
    const el = document.createElement('div'); el.className = 'od-full'; el.setAttribute('data-testid', 'other-docs-full');
    grid.parentElement.insertBefore(el, grid.nextSibling); setHost(el);
    return () => { el.remove(); setHost(null); };
  }, [skin, q.data, me.data?.enabled]);
  if (!me.data?.enabled || !q.data) return null;
  const body = <Body appId={appId} d={q.data} />;
  const title = <>مدارک دیگر مشتری (سایر) <span className="od-cnt" data-testid="other-docs-count">{faNum(q.data.items.length)} مدرک سایر</span></>;
  const sub = 'مدرک‌هایی که در «تعریف مدارک» نیستند ولی ارزش نگه‌داری دارند، مثل عکس کارت بانکی یا چک. روی پروفایل مشتری ذخیره می‌شود و جزو مدارک الزامی طرح نیست. عدد کنار تب «مدارک» مدرک‌های مانده‌ی همین پرونده را می‌شمارد، نه این‌ها را.';
  const section = skin === 'fdv1'
    ? <section className="card sec od-sec od-wide" aria-labelledby={`od-h-${appId}`} data-testid="other-docs">
      <div className="sh"><div className="sht"><h3 id={`od-h-${appId}`}><FolderPlus size={20} />{title}</h3><small className="shs">{sub}</small></div></div>{body}</section>
    : <div className="panel od-sec" data-testid="other-docs">
      <div className="panel-head"><div><h3>{title}</h3><p>{sub}</p></div><FolderPlus size={20} color="#94a3b8" /></div>{body}</div>;
  if (skin !== 'fdv1') return section;
  return <><span ref={anchor} hidden />{host ? createPortal(section, host) : null}</>;
}

function Body({ appId, d }: { appId: number; d: OtherList }) {
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<'' | 'other'>('');
  const [title, setTitle] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [drag, setDrag] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);
  const [delIt, setDelIt] = useState<OtherDoc | null>(null);
  const [delBusy, setDelBusy] = useState(false);
  const [delErr, setDelErr] = useState<string | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ['other-docs', appId] });
  const clearFile = () => { setFile(null); if (input.current) input.current.value = ''; };
  const reset = () => { setOpen(false); setKind(''); setTitle(''); clearFile(); setErr(null); setTouched(false); setDrag(false); };
  const tErr = kind === 'other' ? otherTitleError(title) : null;
  const dup = kind === 'other' && !!title.trim() && d.items.some((it) => fold(it.title) === fold(title.trim()));
  const ready = kind === 'other' && !tErr && !!file && !dup;
  const pick = (f: File | null | undefined) => { if (!f) return; setFile(f); setErr(null); };
  const onDrop = (e: DragEvent) => { e.preventDefault(); setDrag(false); pick(e.dataTransfer?.files?.[0]); };
  const save = async () => {
    setTouched(true);
    if (!ready || !file) return;
    const img = /^image\//.test(file.type);
    if (file.size > (img ? d.maxBytes.image : d.maxBytes.file)) { setErr(`حجم فایل بیشتر از ${faNum(Math.round((img ? d.maxBytes.image : d.maxBytes.file) / 1048576))} مگابایت است.`); return; }
    setBusy(true); setErr(null);
    try {
      const fd = new FormData(); fd.append('title', title.trim()); fd.append('file', file, file.name);
      await api.upload(`/loan-applications/${appId}/other-documents`, fd);
      reset(); await refresh();
    } catch (e) { setErr(errText(e)); await refresh(); } finally { setBusy(false); }
  };
  const doDelete = async () => {
    if (!delIt) return; setDelBusy(true); setDelErr(null);
    try {
      const rr = await fetch(`/api/loan-applications/${appId}/other-documents/${delIt.id}`, { method: 'DELETE', credentials: 'include' });
      if (!rr.ok) throw new Error('حذف انجام نشد. دوباره تلاش کنید.');
      setDelIt(null); await refresh();
    } catch (e) { setDelErr((e as Error).message || 'حذف انجام نشد.'); } finally { setDelBusy(false); }
  };
  const href = (it: OtherDoc) => `/api/loan-applications/${appId}/other-documents/${it.id}/download`;
  const list = <div className="od-col-list">
    {d.items.length ? <ul className="od-list">{d.items.map((it) => <li key={it.id} data-testid={`other-doc-${it.id}`}>
      <span className="tx"><b data-testid="other-doc-title">{it.title}</b><small>{day(it.at)}{it.byName ? `، ${it.byName}` : ''}{it.fromBale ? <>، <MessageCircle size={12} /> از گفتگوی بله</> : null}</small></span>
      <span className="ac">
        <a className="btn btn-ghost od-sm" href={`${href(it)}?preview=1`} target="_blank" rel="noopener noreferrer"><Eye size={14} /> مشاهده</a>
        <a className="btn btn-ghost od-sm" href={href(it)} download><Download size={14} /> دانلود</a>
        {d.canEdit ? <button type="button" className="btn btn-ghost od-sm od-del" onClick={() => { setDelErr(null); setDelIt(it); }} aria-label={`حذف ${it.title}`} data-testid={`other-doc-delete-${it.id}`}><Trash2 size={16} /></button> : null}
      </span></li>)}</ul> : <p className="od-empty">هنوز مدرک دیگری برای این مشتری ثبت نشده است.</p>}
    {d.canEdit && !open ? <button type="button" className="btn btn-ghost od-add" onClick={() => setOpen(true)} data-testid="other-docs-add"><Plus size={15} /> افزودن مدرک دیگر</button> : null}
  </div>;
  const form = d.canEdit && open ? <div className="od-form od-col-form" data-testid="other-docs-form">
    <div className="od-f"><label htmlFor={`od-kind-${appId}`}>نوع مدرک</label>
      <select id={`od-kind-${appId}`} value={kind} onChange={(e) => { setKind(e.target.value as '' | 'other'); setErr(null); }} data-testid="other-docs-kind">
        <option value="">انتخاب کنید…</option>
        <option value="other">سایر</option>
      </select>
      <small className="od-hint">برای مدرکی که در فهرست «تعریف مدارک» نیست، «سایر» را انتخاب کنید و عنوانش را خودتان بنویسید.</small></div>
    {kind === 'other' ? <>
      <div className="od-f"><label htmlFor={`od-title-${appId}`}>عنوان مدرک <span className="od-req">الزامی</span></label>
        <input id={`od-title-${appId}`} value={title} onChange={(e) => { setTitle(e.target.value); setErr(null); }} onBlur={() => setTouched(true)} maxLength={80}
          placeholder="مثلاً: عکس کارت بانکی، عکس چک، عکس سفته" autoFocus data-testid="other-docs-title" aria-invalid={(touched && !!tErr) || dup} aria-describedby={`od-title-h-${appId}`} />
        {dup ? <small id={`od-title-h-${appId}`} className="od-warn" role="status" data-testid="other-docs-dup"><AlertCircle size={13} /> این عنوان قبلاً ثبت شده</small>
          : <small id={`od-title-h-${appId}`} className={touched && tErr && title.trim() ? 'od-bad' : 'od-hint'}>{touched && tErr && title.trim() ? tErr : 'همین عنوان به‌جای «سایر» روی مدرک نمایش داده می‌شود. هر مشتری می‌تواند چند مدرک سایر با عنوان‌های مختلف داشته باشد.'}</small>}</div>
      <div className="od-f"><span className="od-l" id={`od-file-l-${appId}`}>فایل مدرک <span className="od-req">الزامی</span></span>
        <input ref={input} type="file" hidden accept="image/jpeg,image/png,image/webp,application/pdf,.doc,.docx,.xls,.xlsx,.txt,.csv,.zip" onChange={(e) => { pick(e.target.files?.[0]); }} data-testid="other-docs-file" />
        {file ? <div className="od-picked" data-testid="other-docs-picked">
          <span className="fi" aria-hidden="true"><FileText size={18} /></span>
          <span className="tx"><b><bdi dir="ltr">{file.name}</bdi></b><small>{sizeFa(file.size)}</small></span>
          <button type="button" className="od-x" onClick={clearFile} aria-label="برداشتن فایل انتخاب‌شده" data-testid="other-docs-unpick"><X size={16} /></button>
        </div> : <button type="button" className={`od-drop${drag ? ' on' : ''}`} onClick={() => input.current?.click()} aria-describedby={`od-file-l-${appId}`}
          onDragOver={(e) => { e.preventDefault(); setDrag(true); }} onDragEnter={(e) => { e.preventDefault(); setDrag(true); }} onDragLeave={() => setDrag(false)} onDrop={onDrop} data-testid="other-docs-pick">
          <UploadCloud size={22} aria-hidden="true" /><b>انتخاب یا رها کردن فایل</b><small>عکس، PDF یا فایل اداری</small></button>}
      </div>
    </> : null}
    {err ? <p className="od-err" role="alert" data-testid="other-docs-error"><AlertCircle size={14} /> {err}</p> : null}
    <div className="od-acts">
      <button type="button" className="od-btn od-pri" disabled={busy || !ready} onClick={() => void save()} data-testid="other-docs-save">{busy ? 'در حال ذخیره…' : 'ثبت مدرک'}</button>
      <button type="button" className="od-btn od-sec" disabled={busy} onClick={reset} data-testid="other-docs-cancel">انصراف</button>
    </div>
  </div> : null;
  return <>
    <div className={`od-body${form ? ' with-form' : ''}`}>{list}{form}</div>
    {delIt ? <DelModal it={delIt} busy={delBusy} err={delErr} onCancel={() => { if (!delBusy) setDelIt(null); }} onConfirm={() => void doDelete()} /> : null}
  </>;
}

function DelModal({ it, busy, err, onCancel, onConfirm }: { it: OtherDoc; busy: boolean; err: string | null; onCancel: () => void; onConfirm: () => void }) {
  const ok = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    ok.current?.focus();
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onCancel(); };
    window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k);
  }, [onCancel]);
  return createPortal(<div className="od-mx" onClick={(e) => { if (e.target === e.currentTarget) onCancel(); }} data-testid="other-docs-del-modal">
    <div className="od-dlg" role="alertdialog" aria-modal="true" aria-labelledby="od-del-t">
      <span className="ic" aria-hidden="true"><Trash2 size={22} /></span>
      <h3 id="od-del-t">«{it.title}» حذف شود؟</h3>
      <p>این مدرک سایر از فهرست مدارک دیگر این مشتری برداشته می‌شود.</p>
      {err ? <p className="od-err" role="alert"><AlertCircle size={14} /> {err}</p> : null}
      <div className="od-dlg-acts">
        <button ref={ok} type="button" className="od-btn od-danger" disabled={busy} onClick={onConfirm} data-testid="other-docs-del-confirm">{busy ? 'در حال حذف…' : 'حذف'}</button>
        <button type="button" className="od-btn od-sec" disabled={busy} onClick={onCancel} data-testid="other-docs-del-cancel">انصراف</button>
      </div>
    </div>
  </div>, document.body);
}
