import { useMemo, useState } from 'react';
import './consult-tags.css';
import { CT_COLORS, ctApi, useConsultTags, useInvalidateConsultTags, type CtTag, CtError } from './api';
import { TagChip } from './chips';
import { fa, fd } from '@/features/bale-bot/api';

function firstFreeColor(tags: CtTag[]) {
  const used = new Set(tags.filter((t) => t.active).map((t) => t.color.toLowerCase()));
  return CT_COLORS.find((c) => !used.has(c.bg.toLowerCase()))?.bg ?? CT_COLORS[0].bg;
}

function Editor({ initial, used, onClose, onSaved }: { initial?: CtTag; used: CtTag[]; onClose: () => void; onSaved: () => void }) {
  const [label, setLabel] = useState(initial?.label ?? '');
  const [color, setColor] = useState(initial?.color ?? firstFreeColor(used));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const n = [...label.trim()].length;
  const save = async () => {
    if (!label.trim() || n > 40) return;
    setBusy(true); setErr('');
    try {
      if (initial) await ctApi.update(initial.id, { label: label.trim(), color });
      else await ctApi.create({ label: label.trim(), color });
      onSaved(); onClose();
    } catch (e) { setErr(e instanceof CtError ? e.message : 'ذخیره نشد.'); }
    finally { setBusy(false); }
  };
  return (
    <div className="ct-modal" role="dialog" aria-modal="true" aria-labelledby="ct-ed-title" data-testid="ct-tag-editor">
      <div className="bk" onClick={onClose} />
      <div className="box">
        <h3 id="ct-ed-title">{initial ? 'ویرایش تگ' : 'تگ جدید'}</h3>
        <div className="ct-field">
          <label htmlFor="ct-label">نام تگ</label>
          <input id="ct-label" type="text" value={label} maxLength={40} onChange={(e) => setLabel(e.target.value)} autoFocus />
          <span className="ct-hint">{fd(n)} از {fd(40)}</span>
        </div>
        <div className="ct-field">
          <span>رنگ</span>
          <div className="ct-swatches">
            {CT_COLORS.map((c) => (
              <button key={c.id} type="button" className="ct-sw" style={{ background: c.bg }} aria-pressed={color.toLowerCase() === c.bg.toLowerCase()}
                aria-label={c.name} title={c.name} onClick={() => setColor(c.bg)} />
            ))}
          </div>
        </div>
        {err ? <p className="ct-err" role="alert">{err}</p> : null}
        <div className="ct-acts">
          <button type="button" className="ct-btn pri" disabled={busy || !label.trim()} onClick={() => void save()} data-testid="ct-tag-save">ذخیره</button>
          <button type="button" className="ct-btn" onClick={onClose}>انصراف</button>
        </div>
      </div>
    </div>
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
  const tags = q.data?.tags ?? [];
  const activeN = tags.filter((t) => t.active).length;
  const atCap = activeN >= 100;
  const list = useMemo(() => {
    const t = qtext.trim();
    return tags.filter((x) => (tab === 'all' || (tab === 'active' ? x.active : !x.active)) && (!t || x.label.includes(t)));
  }, [tags, tab, qtext]);
  const move = async (id: number, dir: -1 | 1) => {
    const ids = tags.map((t) => t.id);
    const i = ids.indexOf(id); if (i < 0) return;
    const j = i + dir; if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    await ctApi.reorder(ids); inv();
  };
  const deactivate = async () => {
    if (!drop) return;
    try { await ctApi.remove(drop.id); setDrop(null); inv(); } catch (e) { setErr(e instanceof CtError ? e.message : 'انجام نشد.'); }
  };
  if (q.isLoading) return <div className="ct-root" dir="rtl"><p>در حال دریافت تگ‌ها…</p></div>;
  if (!q.data) return null;
  return (
    <div className="ct-root" dir="rtl" lang="fa" data-testid="ct-settings">
      <div className="ct-tbar">
        <div className="ct-tabs" role="tablist">
          {([['all', 'همه'], ['active', 'فعال'], ['off', 'غیرفعال']] as const).map(([k, l]) => (
            <button key={k} type="button" role="tab" aria-pressed={tab === k} onClick={() => setTab(k)}>{l}</button>
          ))}
        </div>
        <span className="ct-tcount">{fd(activeN)} از {fd(100)} تگ فعال</span>
        <input type="search" placeholder="جستجوی نام تگ" value={qtext} onChange={(e) => setQtext(e.target.value)} aria-label="جستجوی تگ" />
        <button type="button" className="ct-btn pri" disabled={atCap} title={atCap ? 'سقف ۱۰۰ تگ فعال پر است' : undefined} onClick={() => setEdit('new')} data-testid="ct-tag-new">تگ جدید</button>
      </div>
      {err ? <p className="ct-err" role="alert">{err}</p> : null}
      {tags.length === 0 ? (
        <div className="ct-empty ct-card"><b>هنوز تگی نساخته‌اید</b><button type="button" className="ct-btn pri" onClick={() => setEdit('new')}>تگ جدید</button></div>
      ) : (
        <div className="ct-card">
          <div className="ct-thead"><span>ترتیب</span><span>تگ</span><span>استفاده</span><span>وضعیت</span><span>عملیات</span></div>
          {list.map((t) => (
            <div className="ct-trow" key={t.id} data-testid={`ct-row-${t.id}`}>
              <div className="ct-move">
                <button type="button" className="ct-mv" aria-label="بالا" disabled={tags.findIndex((x) => x.id === t.id) === 0} onClick={() => void move(t.id, -1)}>↑</button>
                <button type="button" className="ct-mv" aria-label="پایین" disabled={tags.findIndex((x) => x.id === t.id) === tags.length - 1} onClick={() => void move(t.id, 1)}>↓</button>
              </div>
              <TagChip tag={t} />
              <span>{fa(t.usage ?? 0)}</span>
              <span>{t.active ? 'فعال' : 'غیرفعال'}</span>
              <div className="ct-acts">
                <button type="button" className="ct-btn" onClick={() => setEdit(t)}>ویرایش</button>
                {t.active ? <button type="button" className="ct-btn danger" onClick={() => setDrop(t)}>غیرفعال‌کردن</button>
                  : <button type="button" className="ct-btn" disabled={atCap} onClick={() => void ctApi.update(t.id, { active: true }).then(inv)}>فعال‌کردن</button>}
              </div>
            </div>
          ))}
        </div>
      )}
      {edit ? <Editor initial={edit === 'new' ? undefined : edit} used={tags} onClose={() => setEdit(null)} onSaved={inv} /> : null}
      {drop ? (
        <div className="ct-modal" role="dialog" aria-modal="true" data-testid="ct-deact">
          <div className="bk" onClick={() => setDrop(null)} />
          <div className="box">
            <h3>غیرفعال‌کردن تگ</h3>
            <p>تگ «{drop.label}» دیگر در انتخاب‌های جدید دیده نمی‌شود، ولی روی مشتری‌های قبلی می‌ماند.</p>
            <div className="ct-acts">
              <button type="button" className="ct-btn danger" onClick={() => void deactivate()}>غیرفعال کن</button>
              <button type="button" className="ct-btn" onClick={() => setDrop(null)}>انصراف</button>
            </div>
          </div>
        </div>
      ) : null}
    </div>
  );
}
