import { useMemo, useRef, useState } from 'react';
import './consult-tags.css';
import { CT_COLORS, ctApi, ctVars, useConsultTags, useInvalidateConsultTags, type CtTag, CtError } from './api';
import { CHECK14, CtDialog, TagChip } from './chips';
import { fa, fd } from '@/features/bale-bot/api';

const MAX_ACTIVE = 100;
const MAX_NAME = 40;
const norm = (s: string) => s.replace(/[\u200c\s]+/g, ' ').replace(/ي/g, 'ی').replace(/ك/g, 'ک').trim();

const UP = <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M4 10l4-4 4 4" strokeLinecap="round" strokeLinejoin="round" /></svg>;
const DN = <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M4 6l4 4 4-4" strokeLinecap="round" strokeLinejoin="round" /></svg>;
const GRIP = <svg width="16" height="16" viewBox="0 0 16 16" fill="currentColor" aria-hidden="true"><circle cx="6" cy="5" r="1.2" /><circle cx="10" cy="5" r="1.2" /><circle cx="6" cy="8" r="1.2" /><circle cx="10" cy="8" r="1.2" /><circle cx="6" cy="11" r="1.2" /><circle cx="10" cy="11" r="1.2" /></svg>;
const ERR_ICON = <svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><circle cx="7" cy="7" r="5.5" /><path d="M7 4v3.5M7 9.6v.1" strokeLinecap="round" /></svg>;

function firstFreeColor(tags: CtTag[]) {
  const used = new Set(tags.filter((t) => t.active).map((t) => t.color.toLowerCase()));
  return CT_COLORS.find((c) => !used.has(c.bg.toLowerCase()))?.bg ?? CT_COLORS[5].bg;
}

function Editor({ initial, all, onClose, onSaved, onDeactivate }: { initial?: CtTag; all: CtTag[]; onClose: () => void; onSaved: () => void; onDeactivate?: () => void }) {
  const [label, setLabel] = useState(initial?.label ?? '');
  const [color, setColor] = useState(initial?.color ?? firstFreeColor(all));
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [srvErr, setSrvErr] = useState('');
  const v = norm(label);
  const len = [...label].length;
  let err = '';
  if (!v) err = touched ? 'نام تگ را بنویسید' : '';
  else if ([...v].length > MAX_NAME) err = 'نام تگ حداکثر ۴۰ نویسه است';
  else if (all.some((t) => t.id !== initial?.id && norm(t.label) === v)) err = 'این نام قبلاً استفاده شده';
  const ok = !!v && !err;
  const save = async () => {
    if (!ok) { setTouched(true); return; }
    setBusy(true); setSrvErr('');
    try {
      if (initial) await ctApi.update(initial.id, { label: v, color });
      else await ctApi.create({ label: v, color });
      onSaved(); onClose();
    } catch (e) { setSrvErr(e instanceof CtError ? e.message : 'ذخیره نشد.'); }
    finally { setBusy(false); }
  };
  return (
    <CtDialog title={initial ? 'ویرایش تگ' : 'تگ جدید'} onClose={onClose} testid="ct-tag-editor"
      footer={<>
        <button type="button" className={`ct-btn ${ok ? 'pri' : 'dis'}`} disabled={busy || !ok} onClick={() => void save()} data-testid="ct-tag-save">ذخیره</button>
        <button type="button" className="ct-btn ghost" onClick={onClose}>انصراف</button>
        <span className="grow" />
        {initial?.active && onDeactivate ? <button type="button" className="ct-btn danger" onClick={onDeactivate}>غیرفعال‌کردن</button> : null}
      </>}>
      {initial ? <p className="ct-usage">این تگ در {fa(initial.usage ?? 0)} گفتگو و پرونده استفاده شده است.</p> : null}
      <label className="ct-fl" htmlFor="ct-label">نام تگ</label>
      <div className={`ct-inp${err ? ' bad' : ''}`}>
        <input id="ct-label" type="text" value={label} onChange={(e) => { setLabel(e.target.value); setTouched(true); }} placeholder="مثلاً فوری" autoComplete="off" />
        <span className={`ct-cnt${len > MAX_NAME ? ' bad' : ''}`}>{fd(len)} از {fd(MAX_NAME)}</span>
      </div>
      <p className="ct-err">{err ? <>{ERR_ICON}{err}</> : null}</p>
      {srvErr ? <p className="ct-err" role="alert">{ERR_ICON}{srvErr}</p> : null}
      <span className="ct-fl mt">رنگ</span>
      <div className="ct-swg" role="radiogroup" aria-label="رنگ تگ">
        {CT_COLORS.map((c) => (
          <button key={c.id} type="button" role="radio" className="ct-swb" style={ctVars(c.bg) as React.CSSProperties} aria-checked={color.toLowerCase() === c.bg.toLowerCase()} onClick={() => setColor(c.bg)}>
            {CHECK14}{c.name}
          </button>
        ))}
      </div>
      <div className="ct-pvw">پیش‌نمایش <TagChip tag={{ id: 0, label: v || 'نام تگ', color, active: true }} lg /></div>
    </CtDialog>
  );
}

export default function ConsultTagsSettings() {
  const q = useConsultTags({ includeInactive: true });
  const inv = useInvalidateConsultTags();
  const [tab, setTab] = useState<'all' | 'active' | 'off'>('all');
  const [qtext, setQtext] = useState('');
  const [edit, setEdit] = useState<CtTag | 'new' | null>(null);
  const [drop, setDrop] = useState<CtTag | null>(null);
  const [err, setErr] = useState('');
  const [dragId, setDragId] = useState<number | null>(null);
  const [overId, setOverId] = useState<number | null>(null);
  const busyRef = useRef(false);
  const tags = q.data?.tags ?? [];
  const activeN = tags.filter((t) => t.active).length;
  const offN = tags.length - activeN;
  const atCap = activeN >= MAX_ACTIVE;
  const list = useMemo(() => {
    const t = norm(qtext);
    return tags.filter((x) => (tab === 'all' || (tab === 'active' ? x.active : !x.active)) && (!t || norm(x.label).includes(t)));
  }, [tags, tab, qtext]);

  const reorder = async (ids: number[]) => {
    if (busyRef.current) return;
    busyRef.current = true; setErr('');
    try { await ctApi.reorder(ids); inv(); } catch (e) { setErr(e instanceof CtError ? e.message : 'ترتیب ذخیره نشد.'); }
    finally { busyRef.current = false; }
  };
  const move = (id: number, dir: -1 | 1) => {
    const i = list.findIndex((t) => t.id === id); const n = list[i + dir]; if (i < 0 || !n) return;
    const ids = tags.map((t) => t.id);
    const a = ids.indexOf(id); const b = ids.indexOf(n.id);
    [ids[a], ids[b]] = [ids[b]!, ids[a]!];
    void reorder(ids);
  };
  const dropOn = (to: number) => {
    const from = dragId; setDragId(null); setOverId(null);
    if (from == null || from === to) return;
    const ids = tags.map((t) => t.id).filter((x) => x !== from);
    const at = ids.indexOf(to); const orig = tags.findIndex((t) => t.id === from) < tags.findIndex((t) => t.id === to);
    ids.splice(orig ? at + 1 : at, 0, from);
    void reorder(ids);
  };
  const deactivate = async () => {
    if (!drop) return;
    try { await ctApi.remove(drop.id); setDrop(null); setEdit(null); inv(); } catch (e) { setErr(e instanceof CtError ? e.message : 'انجام نشد.'); setDrop(null); }
  };
  if (q.isLoading) return <div className="ct-root" dir="rtl"><p>در حال دریافت تگ‌ها…</p></div>;
  if (!q.data) return null;
  const chipBtn = (k: 'all' | 'active' | 'off', l: string, n: number, bg: string) => (
    <button key={k} type="button" className={`ct-fchip${tab === k ? ' on' : ''}`} aria-pressed={tab === k} onClick={() => setTab(k)}>{l} <span className="n" style={{ background: bg }}>{fd(n)}</span></button>
  );
  const newBtn = <button type="button" className="ct-btn pri nw" disabled={atCap} title={atCap ? 'سقف ۱۰۰ تگ فعال پر است' : undefined} onClick={() => setEdit('new')} data-testid="ct-tag-new">+ تگ جدید</button>;
  return (
    <div className="ct-root ct-settings" dir="rtl" lang="fa" data-testid="ct-settings">
      <div className="ct-tbar">
        {chipBtn('all', 'همه', tags.length, '#5F6B85')}
        {chipBtn('active', 'فعال', activeN, '#1F7A4D')}
        {chipBtn('off', 'غیرفعال', offN, '#6B7488')}
        <span className="ct-tcount">{fd(activeN)} از {fd(MAX_ACTIVE)} تگ فعال</span>
        <label className="ct-search">
          <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="#5F6B85" strokeWidth="2" aria-hidden="true"><circle cx="7" cy="7" r="5.5" /><path d="M15 15l-3-3" strokeLinecap="round" /></svg>
          <input type="search" placeholder="جستجوی تگ" value={qtext} onChange={(e) => setQtext(e.target.value)} aria-label="جستجوی تگ" />
        </label>
        {newBtn}
      </div>
      {err ? <p className="ct-err" role="alert">{ERR_ICON}{err}</p> : null}
      {tags.length === 0 ? (
        <div className="ct-tempty">
          <div className="ic"><svg width="30" height="30" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinejoin="round" aria-hidden="true"><path d="M3 4h10l9 9-8 8-9-9z" /><circle cx="8" cy="9" r="1.4" fill="currentColor" /></svg></div>
          <h3>هنوز تگی نساخته‌اید</h3>
          <p>نخستین تگ را بسازید تا کارشناس‌ها بعد از مشاوره انتخابش کنند.</p>
          {newBtn}
        </div>
      ) : (
        <div className="ct-tcard">
          <div className="thead"><span>ترتیب</span><span>تگ</span><span>تعداد استفاده</span><span>وضعیت</span><span /></div>
          {list.length === 0 ? <div className="ct-nores">تگی با این مشخصات پیدا نشد.</div> : null}
          {list.map((t, i) => (
            <div className={`trow${t.active ? '' : ' off'}${dragId === t.id ? ' dragging' : ''}${overId === t.id && dragId !== t.id ? ' drag-over' : ''}`} key={t.id} data-testid={`ct-row-${t.id}`}
              onDragOver={(e) => { if (dragId == null) return; e.preventDefault(); setOverId(t.id); }}
              onDrop={(e) => { if (dragId == null) return; e.preventDefault(); dropOn(t.id); }}>
              <div className="c-move">
                <button type="button" className="mv" aria-label="بالا" disabled={i === 0} onClick={() => move(t.id, -1)}>{UP}</button>
                <button type="button" className="mv grip" aria-label="جابه‌جایی تگ (بکشید)" title="بکشید و رها کنید" draggable
                  onDragStart={(e) => { setDragId(t.id); try { e.dataTransfer.setData('text/plain', String(t.id)); e.dataTransfer.effectAllowed = 'move'; } catch { /* ignore */ } }}
                  onDragEnd={() => { setDragId(null); setOverId(null); }}>{GRIP}</button>
                <button type="button" className="mv" aria-label="پایین" disabled={i === list.length - 1} onClick={() => move(t.id, 1)}>{DN}</button>
              </div>
              <div className="c-tag"><TagChip tag={t} lg /></div>
              <div className="c-uses uses">{fa(t.usage ?? 0)}<small>مورد</small></div>
              <div className="c-st"><span className={`ct-stpill ${t.active ? 'on' : 'off'}`}>{t.active ? 'فعال' : 'غیرفعال'}</span></div>
              <div className="acts">
                <button type="button" className="ct-btn ghost" onClick={() => setEdit(t)}>ویرایش</button>
                {t.active ? <button type="button" className="ct-btn danger" onClick={() => setDrop(t)}>غیرفعال‌کردن</button>
                  : <button type="button" className="ct-btn ghost" disabled={atCap} onClick={() => void ctApi.update(t.id, { active: true }).then(inv)}>فعال‌سازی</button>}
              </div>
            </div>
          ))}
        </div>
      )}
      {edit ? <Editor initial={edit === 'new' ? undefined : edit} all={tags} onClose={() => setEdit(null)} onSaved={inv} onDeactivate={edit !== 'new' ? () => setDrop(edit) : undefined} /> : null}
      {drop ? (
        <CtDialog title="غیرفعال‌کردن تگ" onClose={() => setDrop(null)} testid="ct-deact"
          footer={<>
            <button type="button" className="ct-btn danger" onClick={() => void deactivate()}>غیرفعال کن</button>
            <button type="button" className="ct-btn ghost" onClick={() => setDrop(null)}>انصراف</button>
          </>}>
          <div style={{ marginBottom: 12 }}><TagChip tag={drop} lg /></div>
          <p className="ct-dsub">این تگ از فهرست انتخاب کارشناس‌ها برداشته می‌شود. روی {fa(drop.usage ?? 0)} مورد قبلی می‌ماند و خاکستری دیده می‌شود. هر وقت خواستید دوباره فعالش کنید.</p>
        </CtDialog>
      ) : null}
    </div>
  );
}
