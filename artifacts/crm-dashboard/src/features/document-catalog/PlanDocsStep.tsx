/* t1113: the plan wizard's «مدارک» picker, fed by «تعریف مدارک» (document_catalog) — the same list the admin page edits.
   An even grid of equal-size selectable cards, grouped (هویتی / مدارک و اسناد / اطلاعات تایپی), with a متقاضی | ضامن switch.
   Old plans' hardcoded keys that have no catalog twin are shown as «قدیمی» chips (removable on purpose, never dropped silently). */
import { useState } from 'react';
import { docDisplayName } from '@/lib/doc-display-name';
import { Check, FileText, Image as ImageIcon, IdCard, Keyboard, Paperclip, X } from 'lucide-react';
import { faNum, kindLabel, type DcKind, type DcType } from './api';
import type { Need, Party, PlanSel } from './plan-docs-map';
import './plan-docs-step.css';

const KIND_ICON: Record<DcKind, typeof FileText> = { typed: Keyboard, image: ImageIcon, file: FileText, image_file: Paperclip };
const PARTY_FA: Record<Party, string> = { borrower: 'متقاضی', guarantor: 'ضامن' };
const isIdentity = (t: DcType) => /^(national_card_|birth_cert_p)/.test(t.key);
type GroupKey = 'identity' | 'docs' | 'typed';
const GROUPS: Array<{ key: GroupKey; title: string; match: (t: DcType) => boolean }> = [
  { key: 'identity', title: 'مدارک هویتی', match: isIdentity },
  { key: 'docs', title: 'مدارک و اسناد', match: (t) => !isIdentity(t) && t.kind !== 'typed' },
  { key: 'typed', title: 'اطلاعات تایپی', match: (t) => t.kind === 'typed' },
];

export function PlanDocsStep({ types, sel, onSel, legacy, legacyLabel, onDropLegacy }: {
  types: DcType[]; sel: PlanSel; onSel: (next: PlanSel) => void;
  legacy: string[]; legacyLabel: (key: string) => string; onDropLegacy: (key: string) => void;
}) {
  const [party, setParty] = useState<Party>('borrower');
  const shown = types.filter((t) => t.active || sel.borrower[t.key] || sel.guarantor[t.key]);
  const count = (p: Party) => Object.keys(sel[p]).length;
  const toggle = (t: DcType) => { const next = { ...sel[party] }; if (next[t.key]) delete next[t.key]; else next[t.key] = 'req'; onSel({ ...sel, [party]: next }); };
  const setNeed = (t: DcType, need: Need) => onSel({ ...sel, [party]: { ...sel[party], [t.key]: need } });
  return <div className="pds" data-testid="plan-docs-step">
    <div className="pds-bar">
      <div className="pds-tabs" role="tablist" aria-label="مدارک چه کسی">
        {(['borrower', 'guarantor'] as Party[]).map((p) => <button key={p} type="button" role="tab" aria-selected={party === p} className={party === p ? 'is-on' : ''} onClick={() => setParty(p)} data-testid={`pds-tab-${p}`}>
          {PARTY_FA[p]}<i>{faNum(count(p))}</i></button>)}
      </div>
      <p className="pds-hint">مدارک {PARTY_FA[party]} را از «تعریف مدارک» انتخاب کنید؛ برای هر کدام الزامی یا اختیاری بودن را مشخص کنید.</p>
    </div>
    {GROUPS.map((g) => { const list = shown.filter(g.match); if (!list.length) return null;
      return <section className="pds-group" key={g.key} aria-label={g.title}>
        <h5>{g.title}<span>{faNum(list.length)}</span></h5>
        <ul className="pds-grid">{list.map((t) => { const need = sel[party][t.key]; const on = Boolean(need); const Ic = KIND_ICON[t.kind] ?? (isIdentity(t) ? IdCard : FileText);
          return <li key={t.key} className={`pds-card${on ? ' on' : ''}${t.active ? '' : ' off'}`} data-testid={`pds-card-${party}-${t.key}`}>
            <button type="button" className="pds-pick" aria-pressed={on} onClick={() => toggle(t)}>
              <span className="pds-ic"><Ic size={18} /></span>
              <span className="pds-tx"><b>{docDisplayName(t.name)}</b><small>{kindLabel(t)}{t.active ? '' : '، غیرفعال'}</small></span>
              <span className="pds-ck" aria-hidden="true">{on ? <Check size={14} /> : null}</span>
            </button>
            {on ? <span className="pds-seg" role="radiogroup" aria-label={`${docDisplayName(t.name)}: الزامی یا اختیاری`}>
              {([['req', 'الزامی'], ['opt', 'اختیاری']] as const).map(([k, l]) => <button type="button" key={k} role="radio" aria-checked={need === k} className={need === k ? `is-on s-${k}` : ''} onClick={() => setNeed(t, k)} data-testid={`pds-need-${party}-${t.key}-${k}`}>{l}</button>)}
            </span> : <span className="pds-seg idle">انتخاب نشده</span>}
          </li>; })}</ul>
      </section>; })}
    {legacy.length ? <section className="pds-group pds-legacy" aria-label="مدارک قدیمی" data-testid="pds-legacy">
      <h5>مدارک قدیمی این طرح<span>{faNum(legacy.length)}</span></h5>
      <p className="pds-hint">این موارد در «تعریف مدارک» نیستند ولی روی این طرح ثبت شده‌اند و تا وقتی خودتان حذف نکنید نگه داشته می‌شوند.</p>
      <div className="pds-chips">{legacy.map((k) => <span className="pds-chip" key={k} data-testid={`pds-legacy-${k}`}>{legacyLabel(k)}<button type="button" onClick={() => onDropLegacy(k)} aria-label={`حذف ${legacyLabel(k)}`}><X size={12} /></button></span>)}</div>
    </section> : null}
  </div>;
}
