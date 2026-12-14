/* t1166u «سایر» (Mohammad): extra documents of the customer that are not in «تعریف مدارک». Shown on the loan file's «مدارک» tab,
   under «مدارک طرح». The expert picks «سایر» and only then a required title field appears; the document is always shown by that
   title, never as «سایر». Not part of the plan's required documents, so completeness counters and gates ignore it. */
import { useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertCircle, Download, Eye, FolderPlus, MessageCircle, Plus, Trash2 } from 'lucide-react';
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

export function OtherDocs({ appId, skin }: { appId: number; skin?: 'fdv1' }) {
  const me = useDcMe();
  const q = useQuery({ queryKey: ['other-docs', appId], enabled: !!me.data?.enabled, retry: false,
    queryFn: () => api.get<OtherList>(`/loan-applications/${appId}/other-documents`).catch(() => null) });
  if (!me.data?.enabled || !q.data) return null;
  const body = <Body appId={appId} d={q.data} />;
  const title = <>مدارک دیگر مشتری (سایر) <span className="od-cnt">{faNum(q.data.items.length)} ثبت شده</span></>;
  const sub = 'مدرک‌هایی که در «تعریف مدارک» نیستند ولی ارزش نگه‌داری دارند، مثل عکس کارت بانکی یا چک. روی پروفایل مشتری ذخیره می‌شود و جزو مدارک الزامی طرح نیست.';
  if (skin === 'fdv1') return <section className="card sec od-sec" aria-labelledby={`od-h-${appId}`} data-testid="other-docs">
    <div className="sh"><div className="sht"><h3 id={`od-h-${appId}`}><FolderPlus size={20} />{title}</h3><small className="shs">{sub}</small></div></div>{body}</section>;
  return <div className="panel od-sec" data-testid="other-docs">
    <div className="panel-head"><div><h3>{title}</h3><p>{sub}</p></div><FolderPlus size={20} color="#94a3b8" /></div>{body}</div>;
}

function Body({ appId, d }: { appId: number; d: OtherList }) {
  const qc = useQueryClient();
  const input = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<'' | 'other'>('');
  const [title, setTitle] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);
  const refresh = () => qc.invalidateQueries({ queryKey: ['other-docs', appId] });
  const reset = () => { setOpen(false); setKind(''); setTitle(''); setFile(null); setErr(null); setTouched(false); if (input.current) input.current.value = ''; };
  const tErr = kind === 'other' ? otherTitleError(title) : null;
  const save = async () => {
    setTouched(true);
    if (kind !== 'other') { setErr('نوع مدرک را انتخاب کنید.'); return; }
    if (tErr) { setErr(tErr); return; }
    if (!file) { setErr('فایل مدرک را انتخاب کنید.'); return; }
    const img = /^image\//.test(file.type);
    if (file.size > (img ? d.maxBytes.image : d.maxBytes.file)) { setErr(`حجم فایل بیشتر از ${faNum(Math.round((img ? d.maxBytes.image : d.maxBytes.file) / 1048576))} مگابایت است.`); return; }
    setBusy(true); setErr(null);
    try {
      const fd = new FormData(); fd.append('title', title.trim()); fd.append('file', file, file.name);
      await api.upload(`/loan-applications/${appId}/other-documents`, fd);
      reset(); await refresh();
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };
  const del = async (it: OtherDoc) => {
    if (!window.confirm(`مدرک «${it.title}» از فهرست مدارک دیگر این مشتری برداشته شود؟`)) return;
    try { const rr = await fetch(`/api/loan-applications/${appId}/other-documents/${it.id}`, { method: 'DELETE', credentials: 'include' }); if (!rr.ok) throw new Error('حذف انجام نشد. دوباره تلاش کنید.'); await refresh(); } catch (e) { setErr(errText(e)); }
  };
  const href = (it: OtherDoc) => `/api/loan-applications/${appId}/other-documents/${it.id}/download`;
  return <>
    {d.items.length ? <ul className="od-list">{d.items.map((it) => <li key={it.id} data-testid={`other-doc-${it.id}`}>
      <span className="tx"><b data-testid="other-doc-title">{it.title}</b><small>{day(it.at)}{it.byName ? `، ${it.byName}` : ''}{it.fromBale ? <>، <MessageCircle size={12} /> از گفتگوی بله</> : null}</small></span>
      <span className="ac">
        <a className="btn btn-ghost od-sm" href={`${href(it)}?preview=1`} target="_blank" rel="noopener noreferrer"><Eye size={14} /> مشاهده</a>
        <a className="btn btn-ghost od-sm" href={href(it)} download><Download size={14} /> دانلود</a>
        {d.canEdit ? <button type="button" className="btn btn-ghost od-sm od-del" onClick={() => void del(it)} aria-label={`حذف ${it.title}`}><Trash2 size={14} /></button> : null}
      </span></li>)}</ul> : <p className="od-empty">هنوز مدرک دیگری برای این مشتری ثبت نشده است.</p>}
    {d.canEdit && !open ? <button type="button" className="btn btn-ghost od-add" onClick={() => setOpen(true)} data-testid="other-docs-add"><Plus size={15} /> افزودن مدرک دیگر</button> : null}
    {d.canEdit && open ? <div className="od-form" data-testid="other-docs-form">
      <div className="od-f"><label htmlFor={`od-kind-${appId}`}>نوع مدرک</label>
        <select id={`od-kind-${appId}`} value={kind} onChange={(e) => { setKind(e.target.value as '' | 'other'); setErr(null); }} data-testid="other-docs-kind">
          <option value="">انتخاب کنید…</option>
          <option value="other">سایر</option>
        </select>
        <small className="od-hint">برای مدرکی که در فهرست «تعریف مدارک» نیست، «سایر» را انتخاب کنید و عنوانش را خودتان بنویسید.</small></div>
      {kind === 'other' ? <>
        <div className="od-f"><label htmlFor={`od-title-${appId}`}>عنوان مدرک <span className="od-req">الزامی</span></label>
          <input id={`od-title-${appId}`} value={title} onChange={(e) => { setTitle(e.target.value); setErr(null); }} onBlur={() => setTouched(true)} maxLength={80}
            placeholder="مثلاً: عکس کارت بانکی، عکس چک، عکس سفته" autoFocus data-testid="other-docs-title" aria-invalid={touched && !!tErr} aria-describedby={`od-title-h-${appId}`} />
          <small id={`od-title-h-${appId}`} className={touched && tErr ? 'od-bad' : 'od-hint'}>{touched && tErr ? tErr : 'همین عنوان به‌جای «سایر» روی مدرک نمایش داده می‌شود. هر مشتری می‌تواند چند مدرک سایر با عنوان‌های مختلف داشته باشد.'}</small></div>
        <div className="od-f"><span className="od-l" id={`od-file-l-${appId}`}>فایل مدرک</span>
          <input ref={input} type="file" hidden accept="image/jpeg,image/png,image/webp,application/pdf,.doc,.docx,.xls,.xlsx,.txt,.csv,.zip" onChange={(e) => { setFile(e.target.files?.[0] ?? null); setErr(null); }} data-testid="other-docs-file" />
          <div className="od-pick"><button type="button" className="btn btn-ghost od-sm" onClick={() => input.current?.click()} aria-describedby={`od-file-l-${appId}`} data-testid="other-docs-pick">انتخاب فایل</button>
            <span className="od-fn">{file ? <bdi dir="ltr">{file.name}</bdi> : 'هنوز فایلی انتخاب نشده'}</span></div></div>
      </> : null}
      {err ? <p className="od-err" role="alert" data-testid="other-docs-error"><AlertCircle size={14} /> {err}</p> : null}
      <div className="od-acts">
        <button type="button" className="btn btn-primary od-sm" disabled={busy || kind !== 'other'} onClick={() => void save()} data-testid="other-docs-save">{busy ? 'در حال ذخیره…' : 'ثبت مدرک'}</button>
        <button type="button" className="btn btn-ghost od-sm" disabled={busy} onClick={reset}>انصراف</button>
      </div>
    </div> : null}
  </>;
}
