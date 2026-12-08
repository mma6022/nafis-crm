/* t1050 «تعریف مدارک»: the admin list of document types customers can submit (admins and sales managers edit; others read).
   Add / edit is a three-step wizard (نام → نوع ورودی → بازبینی). Types are switched on/off, never deleted; order is by arrows. */
import { useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Edit3, FileText, Image as ImageIcon, Keyboard, Lock, Paperclip, Plus } from 'lucide-react';
import { api, errText } from '@/lib/goods-api';
import { ErrorState, SkeletonPanel } from '@/components/CrmShell';
import { Modal } from '@/components/DataTools';
import { Choice, WizardProgress } from '@/components/plans-consult/parts';
import { KIND_FA, KIND_HINT, VT_FA, faNum, kindLabel, useDcMe, type DcKind, type DcType, type DcValueType } from './api';
import './dc.css';

const KEY = ['dc-list'] as const;
const KIND_ICON: Record<DcKind, typeof FileText> = { typed: Keyboard, image: ImageIcon, file: FileText, image_file: Paperclip };

export default function DocumentCatalogPage() {
  const me = useDcMe();
  const qc = useQueryClient();
  const list = useQuery({ queryKey: KEY, enabled: !!me.data?.enabled, queryFn: () => api.get<{ canManage: boolean; types: DcType[] }>('/document-catalog') });
  const [editing, setEditing] = useState<DcType | null | undefined>(undefined);
  const [busy, setBusy] = useState<number | null>(null);
  const [err, setErr] = useState<string | null>(null);
  if (me.isLoading) return <SkeletonPanel rows={4} />;
  if (!me.data?.enabled) return <section className="data-page"><div className="panel"><div className="empty-state"><strong>این بخش فعال نیست</strong></div></div></section>;
  const types = list.data?.types ?? [];
  const can = !!list.data?.canManage;
  const refresh = () => qc.invalidateQueries({ queryKey: KEY });
  const toggle = async (t: DcType) => {
    setBusy(t.id); setErr(null);
    try { await api.patch(`/document-catalog/${t.id}`, { active: !t.active }); await refresh(); } catch (e) { setErr(errText(e)); } finally { setBusy(null); }
  };
  const move = async (i: number, d: -1 | 1) => {
    const ids = types.map((t) => t.id); const j = i + d; if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j], ids[i]]; setBusy(types[i].id); setErr(null);
    try { const r = await api.post<{ types: DcType[] }>('/document-catalog/reorder', { ids }); qc.setQueryData(KEY, { canManage: can, types: r.types }); } catch (e) { setErr(errText(e)); } finally { setBusy(null); }
  };
  const nActive = types.filter((t) => t.active).length;
  return <section className="data-page dc-page" data-testid="page-document-catalog">
    <div className="page-intro">
      <div><div className="eyebrow">مدارک مشتری</div><h2>تعریف مدارک</h2>
        <p>مدارکی که از مشتری می‌گیریم. هر مدرک یک نوع ورودی دارد: تایپی، فقط عکس، فقط فایل یا هر دو. در «طرح‌های تسهیلاتی» برای هر طرح انتخاب می‌شوند و در گفتگوی بله برای ثبت مدرک پیشنهاد می‌شوند.</p></div>
      {can ? <button className="btn btn-primary" onClick={() => setEditing(null)} data-testid="button-dc-new"><Plus size={16} />مدرک تازه</button> : null}
    </div>
    {err ? <div className="gp-alert" role="alert">{err}</div> : null}
    {list.isLoading ? <SkeletonPanel rows={6} /> : list.isError ? <ErrorState onRetry={() => list.refetch()} /> : <div className="panel dc-panel">
      <div className="dc-sum">{faNum(types.length)} نوع مدرک، {faNum(nActive)} فعال</div>
      <ol className="dc-list">{types.map((t, i) => { const Ic = KIND_ICON[t.kind]; return <li key={t.id} className={t.active ? '' : 'off'} data-testid={`row-dc-${t.key}`}>
        <span className="dc-ord">{faNum(i + 1)}</span>
        <span className={`dc-ic k-${t.kind}`} aria-hidden="true"><Ic size={18} /></span>
        <span className="dc-tx"><b>{t.name}{t.system ? <Lock size={12} aria-label="مدرک پایه" /> : null}</b><small>{kindLabel(t)}</small></span>
        <span className={`inline-badge ${t.active ? 'active' : 'inactive'}`}>{t.active ? 'فعال' : 'غیرفعال'}</span>
        {can ? <span className="dc-acts">
          <button type="button" className="dc-ib" disabled={i === 0 || busy != null} onClick={() => void move(i, -1)} aria-label={`بالا بردن ${t.name}`}><ArrowUp size={15} /></button>
          <button type="button" className="dc-ib" disabled={i === types.length - 1 || busy != null} onClick={() => void move(i, 1)} aria-label={`پایین بردن ${t.name}`}><ArrowDown size={15} /></button>
          <button type="button" className="btn btn-ghost dc-sm" disabled={busy != null} onClick={() => void toggle(t)} data-testid={`button-dc-toggle-${t.key}`}>{t.active ? 'غیرفعال کن' : 'فعال کن'}</button>
          <button type="button" className="btn btn-ghost dc-sm" onClick={() => setEditing(t)} data-testid={`button-dc-edit-${t.key}`}><Edit3 size={14} />ویرایش</button>
        </span> : null}
      </li>; })}</ol>
      <p className="subtle-note">مدرک حذف نمی‌شود؛ غیرفعال کنید تا دیگر پیشنهاد نشود. مدارکی که قبلاً از مشتری گرفته شده سر جایشان می‌مانند.</p>
    </div>}
    {editing !== undefined ? <DcWizard type={editing} onClose={() => setEditing(undefined)} onSaved={() => { setEditing(undefined); void refresh(); }} /> : null}
  </section>;
}

const STEPS = [{ key: 'name', title: 'نام مدرک' }, { key: 'kind', title: 'نوع ورودی' }, { key: 'review', title: 'بازبینی' }] as const;
function DcWizard({ type, onClose, onSaved }: { type: DcType | null; onClose: () => void; onSaved: () => void }) {
  const [step, setStep] = useState(0);
  const [name, setName] = useState(type?.name ?? '');
  const [kind, setKind] = useState<DcKind | null>(type?.kind ?? null);
  const [vt, setVt] = useState<DcValueType | null>(type?.valueType ?? null);
  const [exts, setExts] = useState((type?.allowedExts ?? []).join('، '));
  const [err, setErr] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const locked = !!type?.system;
  const extList = exts.split(/[,\s،]+/).map((e) => e.trim().replace(/^\./, '').toLowerCase()).filter(Boolean);
  const submit = async (e: FormEvent) => {
    e.preventDefault(); setErr(null);
    if (step === 0) { if (name.trim().length < 2) return setErr('نام مدرک را بنویسید.'); return setStep(1); }
    if (step === 1) { if (!kind) return setErr('نوع ورودی را انتخاب کنید.'); if (kind === 'typed' && !vt) return setErr('نوع مقدار را انتخاب کنید.'); if (extList.some((x) => !/^[a-z0-9]{1,8}$/.test(x))) return setErr('پسوندها را مثل pdf، xlsx بنویسید.'); return setStep(2); }
    setPending(true);
    const body = { name: name.trim(), ...(locked ? {} : { kind, valueType: kind === 'typed' ? vt : null, allowedExts: kind === 'file' || kind === 'image_file' ? extList : [] }) };
    try { if (type) await api.patch(`/document-catalog/${type.id}`, body); else await api.post('/document-catalog', body); onSaved(); }
    catch (x) { setErr(errText(x)); } finally { setPending(false); }
  };
  return <Modal title={type ? `ویرایش «${type.name}»` : 'مدرک تازه'} eyebrow="تعریف مدارک" onClose={onClose} testId="dc-wizard">
    <div className="pc-wizard">
      <WizardProgress title={STEPS[step].title} index={step} total={STEPS.length} testId="dc-wizard-progress" />
      <form id="dc-form" onSubmit={(e) => void submit(e)}>
        {step === 0 ? <div className="pc-body">
          <div className="field"><label htmlFor="dc-name">نام مدرک <b className="pc-req">*</b></label>
            <input id="dc-name" className="input" value={name} onChange={(e) => setName(e.target.value)} maxLength={80} autoFocus placeholder="مثلاً جواز کسب" data-testid="input-dc-name" /></div>
          <p className="subtle-note">همین نام به کارشناس در گفتگوی بله و در پرونده‌ی تسهیلات نشان داده می‌شود.</p>
        </div> : null}
        {step === 1 ? <div className="pc-body">
          {locked ? <p className="subtle-note dc-lock"><Lock size={14} /> نوع ورودی مدارک هویتی پایه ثابت است: {KIND_FA[type!.kind]}.</p> : <>
            <Choice label="مشتری این مدرک را چطور می‌دهد؟" required value={kind} onChange={(v) => setKind(v)} testId="choice-dc-kind"
              options={(['image', 'file', 'image_file', 'typed'] as DcKind[]).map((k) => ({ value: k, label: KIND_FA[k] }))} />
            {kind ? <p className="subtle-note">{KIND_HINT[kind]}</p> : null}
            {kind === 'typed' ? <Choice label="نوع مقدار" required value={vt} onChange={(v) => setVt(v)} testId="choice-dc-vt"
              options={(['text', 'number', 'amount', 'phone'] as DcValueType[]).map((k) => ({ value: k, label: VT_FA[k] }))} /> : null}
            {kind === 'file' || kind === 'image_file' ? <div className="field"><label htmlFor="dc-exts">پسوندهای مجاز <span className="pc-hint">خالی = همه‌ی اسناد (به‌جز فایل‌های اجرایی)</span></label>
              <input id="dc-exts" className="input" dir="ltr" value={exts} onChange={(e) => setExts(e.target.value)} placeholder="pdf, xlsx, docx" data-testid="input-dc-exts" /></div> : null}
          </>}
        </div> : null}
        {step === 2 ? <div className="pc-review"><div className="pc-review-card"><header><strong>مدرک</strong><button type="button" onClick={() => setStep(0)}>ویرایش</button></header><dl>
          <dt>نام</dt><dd>{name}</dd>
          <dt>نوع ورودی</dt><dd>{kind ? kindLabel({ kind, valueType: vt, allowedExts: kind === 'file' || kind === 'image_file' ? extList : [] }) : '—'}</dd>
        </dl></div></div> : null}
      </form>
      {err ? <div className="gp-alert" role="alert">{err}</div> : null}
      <div className="pc-footer">
        <button className="btn btn-primary" type="submit" form="dc-form" disabled={pending} data-testid="button-dc-next">{step === 2 ? (pending ? 'در حال ذخیره…' : 'ذخیره مدرک') : <>بعدی <ArrowLeft size={16} /></>}</button>
        {step > 0 ? <button className="btn btn-ghost" type="button" onClick={() => setStep(step - 1)}><ArrowRight size={16} /> قبلی</button> : <button className="btn btn-ghost" type="button" onClick={onClose}>انصراف</button>}
      </div>
    </div>
  </Modal>;
}
