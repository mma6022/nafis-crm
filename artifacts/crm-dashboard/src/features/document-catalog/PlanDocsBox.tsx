/* t1050 «مدارک این طرح» inside a plan's detail (flag.bale_doc_tagging_v1; nothing while OFF). The manager picks from «تعریف مدارک»
   what the borrower (متقاضی) and the guarantor (ضامن) must bring, each required or optional — a three-step wizard.
   Stored in its own table keyed by plan id; the plan itself (and its contract text / templates) is never written.
   A plan with no selection keeps today's behaviour (its loan files show no checklist). */
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, ClipboardList, Edit3 } from 'lucide-react';
import { api, errText } from '@/lib/goods-api';
import { Modal } from '@/components/DataTools';
import { WizardProgress } from '@/components/plans-consult/parts';
import { faNum, kindLabel, useDcMe, type DcType, type PlanReq } from './api';
import './dc.css';

type Data = { planId: number; items: PlanReq[]; types: DcType[]; canEdit: boolean };
type Party = 'borrower' | 'guarantor';
const PARTY_FA: Record<Party, string> = { borrower: 'متقاضی', guarantor: 'ضامن' };
type Pick = Record<string, 'req' | 'opt'>;

export function PlanDocsBox({ planId }: { planId: number }) {
  const me = useDcMe();
  const q = useQuery({ queryKey: ['dc-plan', planId], enabled: !!me.data?.enabled, retry: false, queryFn: () => api.get<Data>(`/document-catalog/plans/${planId}`) });
  const [open, setOpen] = useState(false);
  if (!me.data?.enabled || !q.data) return null;
  const names = new Map(q.data.types.map((t) => [t.key, t.name]));
  const side = (p: Party) => q.data!.items.filter((i) => i.party === p);
  return <section className="panel plan-detail-section dc-plan" data-testid={`panel-plan-docs-${planId}`} aria-labelledby={`h-plan-docs-${planId}`}>
    <h4 id={`h-plan-docs-${planId}`}><ClipboardList size={15} /> مدارک لازم این طرح</h4>
    {q.data.items.length ? <div className="dc-plan-sides">{(['borrower', 'guarantor'] as Party[]).map((p) => <div key={p} className="dc-plan-side">
      <b>{PARTY_FA[p]}</b>
      {side(p).length ? <ul>{side(p).map((i) => <li key={i.key}><span>{names.get(i.key) ?? i.key}</span><span className={`dc-req ${i.required ? 'r' : 'o'}`}>{i.required ? 'الزامی' : 'اختیاری'}</span></li>)}</ul>
        : <p className="muted">مدرکی خواسته نشده.</p>}
    </div>)}</div> : <p className="muted" data-testid={`text-plan-docs-none-${planId}`}>هنوز از «تعریف مدارک» چیزی برای این طرح انتخاب نشده است؛ پرونده‌ها مثل امروز کار می‌کنند.</p>}
    {q.data.canEdit ? <div className="bl-acts"><button type="button" className="btn btn-primary" onClick={() => setOpen(true)} data-testid={`button-plan-docs-edit-${planId}`}><Edit3 size={15} /> {q.data.items.length ? 'ویرایش مدارک طرح' : 'انتخاب مدارک طرح'}</button></div> : null}
    {open ? <PlanDocsWizard data={q.data} onClose={() => setOpen(false)} /> : null}
  </section>;
}

const STEPS = [{ key: 'borrower', title: 'مدارک متقاضی' }, { key: 'guarantor', title: 'مدارک ضامن' }, { key: 'review', title: 'بازبینی' }] as const;
function PlanDocsWizard({ data, onClose }: { data: Data; onClose: () => void }) {
  const qc = useQueryClient();
  const init = (p: Party): Pick => Object.fromEntries(data.items.filter((i) => i.party === p).map((i) => [i.key, i.required ? 'req' : 'opt']));
  const [sel, setSel] = useState<Record<Party, Pick>>({ borrower: init('borrower'), guarantor: init('guarantor') });
  const [step, setStep] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const types = data.types.filter((t) => t.active || Object.values(sel).some((s) => s[t.key]));
  const set = (p: Party, k: string, v: 'none' | 'req' | 'opt') => setSel((s) => { const n = { ...s[p] }; if (v === 'none') delete n[k]; else n[k] = v; return { ...s, [p]: n }; });
  const save = async () => {
    setPending(true); setErr(null);
    const items = (['borrower', 'guarantor'] as Party[]).flatMap((p) => types.filter((t) => sel[p][t.key]).map((t) => ({ party: p, key: t.key, required: sel[p][t.key] === 'req' })));
    try { await api.put(`/document-catalog/plans/${data.planId}`, { items }); await qc.invalidateQueries({ queryKey: ['dc-plan', data.planId] }); onClose(); }
    catch (e) { setErr(errText(e)); } finally { setPending(false); }
  };
  const cur = STEPS[step].key;
  const count = (p: Party) => Object.keys(sel[p]).length;
  return <Modal title="مدارک لازم این طرح" eyebrow="طرح‌های تسهیلاتی" onClose={onClose} testId="plan-docs-wizard" wide hideDiagnostics>
    <div className="pc-wizard">
      <WizardProgress title={STEPS[step].title} index={step} total={STEPS.length} testId="plan-docs-progress" />
      {cur !== 'review' ? <div className="pc-body">
        <p className="subtle-note">برای هر مدرک بگویید {PARTY_FA[cur]} باید بیاورد (الزامی)، اگر داشت بیاورد (اختیاری)، یا لازم نیست. {faNum(count(cur))} مدرک انتخاب شده.</p>
        <ul className="dc-pick">{types.map((t) => { const v = (sel[cur][t.key] as 'req' | 'opt' | undefined) ?? 'none'; return <li key={t.key} className={v !== 'none' ? 'on' : ''} data-testid={`row-plan-doc-${cur}-${t.key}`}>
          <span className="dc-tx"><b>{t.name}</b><small>{kindLabel(t)}{t.active ? '' : '، غیرفعال'}</small></span>
          <span className="dc-seg" role="radiogroup" aria-label={t.name}>{([['req', 'الزامی'], ['opt', 'اختیاری'], ['none', 'لازم نیست']] as const).map(([k, l]) =>
            <button type="button" key={k} role="radio" aria-checked={v === k} className={v === k ? `is-on s-${k}` : ''} onClick={() => set(cur, t.key, k)} data-testid={`seg-${cur}-${t.key}-${k}`}>{l}</button>)}</span>
        </li>; })}</ul>
      </div> : <div className="pc-review">{(['borrower', 'guarantor'] as Party[]).map((p, i) => <div key={p} className="pc-review-card"><header><strong>{PARTY_FA[p]}</strong><button type="button" onClick={() => setStep(i)}>ویرایش</button></header>
        {count(p) ? <ul className="dc-rv">{types.filter((t) => sel[p][t.key]).map((t) => <li key={t.key}><span>{t.name}</span><span className={`dc-req ${sel[p][t.key] === 'req' ? 'r' : 'o'}`}>{sel[p][t.key] === 'req' ? 'الزامی' : 'اختیاری'}</span></li>)}</ul>
          : <p className="subtle-note">مدرکی خواسته نمی‌شود.</p>}</div>)}
        <p className="subtle-note">فقط فهرست مدارک این طرح ذخیره می‌شود؛ مشخصات طرح، متن قرارداد و قالب‌ها تغییر نمی‌کنند.</p></div>}
      {err ? <div className="gp-alert" role="alert">{err}</div> : null}
      <div className="pc-footer">
        {cur === 'review' ? <button className="btn btn-primary" type="button" disabled={pending} onClick={() => void save()} data-testid="button-plan-docs-save">{pending ? 'در حال ذخیره…' : 'ذخیره مدارک طرح'}</button>
          : <button className="btn btn-primary" type="button" onClick={() => setStep(step + 1)} data-testid="button-plan-docs-next">بعدی <ArrowLeft size={16} /></button>}
        {step > 0 ? <button className="btn btn-ghost" type="button" onClick={() => setStep(step - 1)}><ArrowRight size={16} /> قبلی</button> : <button className="btn btn-ghost" type="button" onClick={onClose}>انصراف</button>}
      </div>
    </div>
  </Modal>;
}
