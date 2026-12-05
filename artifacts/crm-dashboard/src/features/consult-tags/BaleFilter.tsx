import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import './consult-tags.css';
import { useConsultTags, useConsultTagsMe, ctApi, useInvalidateConsultTags, CtError, type CtTag } from './api';
import { CHECK12, CtLayer, TagChip, TagChips } from './chips';
import { fd } from '@/features/bale-bot/api';

export type TagFilterState = { ids: number[]; none: boolean; mode: 'any' | 'all' };
type Counts = { byTag?: Record<number, number>; unreadByTag?: Record<number, number>; untagged?: number; untaggedUnread?: number };

export function tagQuery(f: TagFilterState): { tag_ids?: string; tag_mode?: string } {
  if (f.none) return { tag_ids: 'none' };
  if (!f.ids.length) return {};
  return { tag_ids: f.ids.join(','), tag_mode: f.mode };
}

const MOBILE = '(max-width: 640px)';
const isMobile = () => typeof window !== 'undefined' && window.matchMedia(MOBILE).matches;
const ARROW = <svg className="chev" width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true"><path d="M3 5l4 4 4-4" strokeLinecap="round" strokeLinejoin="round" /></svg>;

/** «۴ · ۴ نخوانده» — total, then unread (red) when there is any. Each part is its own bidi island so the dot never jumps. */
export function TagCounts({ total, unread }: { total: number; unread: number }) {
  return (
    <span className="ct-cts" data-testid="ct-counts">
      <bdi className="all">{fd(total)}</bdi>
      {unread ? <><span className="sep" aria-hidden="true" /><span className="sr">،</span><bdi className="un">{fd(unread)} نخوانده</bdi></> : null}
    </span>
  );
}

/** Popover under its trigger on desktop, bottom sheet with a scrim on phones. Always above the dock (portal + z-index). */
function CtPop({ anchor, onClose, label, children }: { anchor: React.RefObject<HTMLElement | null>; onClose: () => void; label: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [st, setSt] = useState<React.CSSProperties>({ visibility: 'hidden' });
  const mob = isMobile();
  useLayoutEffect(() => {
    if (mob) { setSt({}); return; }
    const a = anchor.current; if (!a) return;
    const r = a.getBoundingClientRect();
    const w = Math.min(340, window.innerWidth - 16);
    const left = Math.min(Math.max(8, r.right - w), window.innerWidth - w - 8);
    const dock = document.querySelector('.ss-dock,.ss-tb') as HTMLElement | null;
    const limit = dock ? dock.getBoundingClientRect().top - 8 : window.innerHeight - 8;
    setSt({ left, top: r.bottom + 6, width: w, maxHeight: Math.max(220, limit - (r.bottom + 6)) });
  }, [anchor, mob]);
  useEffect(() => {
    document.body.classList.add('ct-pop-on');
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); anchor.current?.focus(); } };
    const d = (e: MouseEvent) => { const t = e.target as Node; if (!ref.current?.contains(t) && !anchor.current?.contains(t)) onClose(); };
    document.addEventListener('keydown', k);
    if (!mob) document.addEventListener('mousedown', d);
    return () => { document.body.classList.remove('ct-pop-on'); document.removeEventListener('keydown', k); document.removeEventListener('mousedown', d); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <CtLayer>
      {mob ? <div className="ct-pscrim" onClick={onClose} /> : null}
      <div className="ct-pop" role="dialog" aria-label={label} style={st} ref={ref}>{children}</div>
    </CtLayer>
  );
}

function PRow({ on, onToggle, children, cts, testid }: { on: boolean; onToggle: () => void; children: ReactNode; cts?: ReactNode; testid?: string }) {
  return (
    <button type="button" role="checkbox" aria-checked={on} className="ct-prow" onClick={onToggle} data-testid={testid}>
      <span className="cb">{CHECK12}</span>{children}{cts}
    </button>
  );
}

/** The «تگ‌ها» chip (lives in the scrolling filter row) + its popover / sheet. The chosen tags show in <BaleTagSummary/> under the row. */
export function BaleTagFilter({ value, onChange, counts, fh }: { value: TagFilterState; onChange: (v: TagFilterState) => void; counts?: Counts; fh?: boolean; compact?: boolean }) {
  const me = useConsultTagsMe();
  const tagsQ = useConsultTags({ enabled: !!me.data?.enabled });
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<TagFilterState>(value);
  const btnRef = useRef<HTMLButtonElement>(null);
  if (!me.data?.enabled) return null;
  const tags = (tagsQ.data?.tags ?? []);
  const act = tags.filter((t) => t.active);
  const ina = tags.filter((t) => !t.active && (draft.ids.includes(t.id) || (counts?.byTag?.[t.id] ?? 0) > 0));
  const n = value.none ? 1 : value.ids.length;
  const active = n > 0;
  const cnt = (m: Record<number, number> | undefined, id: number) => m?.[id] ?? (m as Record<string, number> | undefined)?.[String(id)] ?? 0;
  const toggleId = (id: number) => setDraft((d) => d.none ? { ids: [id], none: false, mode: d.mode } : d.ids.includes(id) ? { ...d, ids: d.ids.filter((x) => x !== id) } : { ...d, ids: [...d.ids, id] });
  const dn = draft.none ? 1 : draft.ids.length;
  const apply = () => { onChange(draft); setOpen(false); };
  const clear = () => { const c = { ids: [], none: false, mode: draft.mode } as TagFilterState; setDraft(c); onChange(c); };
  const row = (t: CtTag) => (
    <PRow key={t.id} on={!draft.none && draft.ids.includes(t.id)} onToggle={() => toggleId(t.id)} testid={`ct-filter-tag-${t.id}`}
      cts={<TagCounts total={cnt(counts?.byTag, t.id)} unread={cnt(counts?.unreadByTag, t.id)} />}><TagChip tag={t} /></PRow>
  );
  return (
    <>
      <button ref={btnRef} type="button" className={fh ? `bfh-chip ct-tagf${active ? ' on' : ''}` : `fb ct-tagf${active ? ' on' : ''}`} aria-haspopup="dialog" aria-expanded={open}
        aria-pressed={fh ? undefined : active} onClick={() => { if (!open) setDraft(value); setOpen((v) => !v); }} data-testid="ct-filter-btn">
        تگ‌ها{active ? <span className="n">{fd(n)}</span> : null}{ARROW}
      </button>
      {open ? (
        <CtPop anchor={btnRef} onClose={() => setOpen(false)} label="فیلتر تگ‌ها">
          <div data-testid="ct-bale-filter-panel" className="ct-popin">
            <div className="ph2"><span>تگ‌ها{dn ? ` · ${fd(dn)}` : ''}</span>
              <button type="button" className="clr" onClick={clear} disabled={!dn && !active} data-testid="ct-filter-clear">پاک‌کردن</button></div>
            <div className="ct-mode" role="radiogroup" aria-label="روش فیلتر">
              <button type="button" role="radio" aria-checked={draft.mode === 'any'} className={`seg${draft.mode === 'any' ? ' on' : ''}`} onClick={() => setDraft({ ...draft, mode: 'any' })}>هر کدام</button>
              <button type="button" role="radio" aria-checked={draft.mode === 'all'} className={`seg${draft.mode === 'all' ? ' on' : ''}`} onClick={() => setDraft({ ...draft, mode: 'all' })}>همه با هم</button>
            </div>
            <div className="pl">
              <PRow on={draft.none} onToggle={() => setDraft({ ids: [], none: !draft.none, mode: draft.mode })} testid="ct-filter-none"
                cts={<TagCounts total={counts?.untagged ?? 0} unread={counts?.untaggedUnread ?? 0} />}><span className="ct-tg none"><span className="tx">بدون برچسب</span></span></PRow>
              {act.map(row)}
              {ina.length ? <><div className="lb2">غیرفعال</div>{ina.map(row)}</> : null}
            </div>
            <div className="pf">
              <button type="button" className="ct-btn pri" onClick={apply} data-testid="ct-filter-apply">اعمال</button>
              <button type="button" className="ct-btn ghost close-m" onClick={() => setOpen(false)} data-testid="ct-filter-close">بستن</button>
            </div>
          </div>
        </CtPop>
      ) : null}
    </>
  );
}

/** What is filtered right now: one chip with the names, an «همه با هم» note and ×. Sits under the filter row. */
export function BaleTagSummary({ value, onChange }: { value: TagFilterState; onChange: (v: TagFilterState) => void }) {
  const me = useConsultTagsMe();
  const tagsQ = useConsultTags({ enabled: !!me.data?.enabled });
  if (!me.data?.enabled) return null;
  if (!value.none && !value.ids.length) return null;
  const names = value.none ? ['بدون برچسب'] : (tagsQ.data?.tags ?? []).filter((t) => value.ids.includes(t.id)).map((t) => t.label);
  const sep = value.mode === 'all' ? ' و ' : ' یا ';
  const lab = names.length <= 2 ? names.join(sep) : `${names[0]}${sep}${fd(names.length - 1)} تگ دیگر`;
  return (
    <div className="ct-root ct-fsum" data-testid="ct-filter-summary">
      <span className="sc"><span className="tx">{lab}{value.mode === 'all' && value.ids.length > 1 ? ' · همه با هم' : ''}</span>
        <button type="button" className="x" aria-label="پاک‌کردن فیلتر تگ" onClick={() => onChange({ ids: [], none: false, mode: value.mode })}>×</button></span>
    </div>
  );
}

/** Chat-header strip: tags of this chat + dashed «+ تگ» (opens the picker popover). */
export function BaleChatTags({ chatId, tags, canEdit, onChanged }: { chatId: number; tags?: Array<{ id: number; label: string; color: string; active?: boolean }>; canEdit?: boolean; onChanged?: () => void }) {
  const me = useConsultTagsMe();
  const tagsQ = useConsultTags({ enabled: !!me.data?.enabled && !!canEdit });
  const inv = useInvalidateConsultTags();
  const [open, setOpen] = useState(false);
  const [err, setErr] = useState('');
  const btn = useRef<HTMLButtonElement>(null);
  if (!me.data?.enabled) return null;
  const mine = tags ?? [];
  const selected = mine.map((t) => t.id);
  const max = me.data.limits?.perCustomerMax ?? 20;
  const toggle = async (id: number) => {
    const next = selected.includes(id) ? selected.filter((x) => x !== id) : selected.length >= max ? selected : [...selected, id];
    try { await ctApi.setChat(chatId, next); setErr(''); inv(); onChanged?.(); } catch (e) { setErr(e instanceof CtError ? e.message : 'ذخیره نشد.'); }
  };
  const act = (tagsQ.data?.tags ?? []).filter((t) => t.active);
  const inaMine = mine.filter((t) => t.active === false);
  const full = selected.length >= max;
  return (
    <div className="ct-root ct-chs" data-testid="ct-bale-chat-tags">
      <span className="tl">{mine.map((t) => <TagChip key={t.id} tag={t} />)}</span>
      {canEdit ? <button ref={btn} type="button" className="ct-addtag" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((v) => !v)} data-testid="ct-bale-addtag"><span className="pb">+ تگ</span></button> : null}
      {open && canEdit ? (
        <CtPop anchor={btn} onClose={() => setOpen(false)} label="تگ‌های این گفتگو">
          <div className="ct-popin">
            <div className="ph2"><span>تگ‌های این گفتگو</span><span className="ct-lim-n">{fd(selected.length)} از {fd(max)}</span></div>
            {full ? <p className="ct-lim warn">حداکثر ۲۰ تگ برای هر مشتری انتخاب شده است.</p> : null}
            {err ? <p className="ct-err" role="alert">{err}</p> : null}
            <div className="pl">
              {act.map((t) => <PRow key={t.id} on={selected.includes(t.id)} onToggle={() => void toggle(t.id)}><TagChip tag={t} /></PRow>)}
              {inaMine.length ? <><div className="lb2">غیرفعال</div>{inaMine.map((t) => <PRow key={t.id} on onToggle={() => void toggle(t.id)}><TagChip tag={t} /></PRow>)}</> : null}
            </div>
            <div className="pf"><button type="button" className="ct-btn pri" onClick={() => setOpen(false)}>تمام</button></div>
          </div>
        </CtPop>
      ) : null}
    </div>
  );
}

export { TagChips };
export type { CtTag };
