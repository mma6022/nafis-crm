import { useEffect, useRef, useState } from 'react';
import './consult-tags.css';
import { useConsultTags, useConsultTagsMe, ctApi, useInvalidateConsultTags, type CtTag } from './api';
import { TagChip, TagChips, TagPicker } from './chips';
import { fa, fd } from '@/features/bale-bot/api';

export type TagFilterState = { ids: number[]; none: boolean; mode: 'any' | 'all' };

export function tagQuery(f: TagFilterState): { tag_ids?: string; tag_mode?: string } {
  if (f.none) return { tag_ids: 'none' };
  if (!f.ids.length) return {};
  return { tag_ids: f.ids.join(','), tag_mode: f.mode };
}

export function BaleTagFilter({
  value, onChange, counts, compact,
}: {
  value: TagFilterState;
  onChange: (v: TagFilterState) => void;
  counts?: { byTag?: Record<number, number>; unreadByTag?: Record<number, number>; untagged?: number; untaggedUnread?: number };
  compact?: boolean;
}) {
  const me = useConsultTagsMe();
  const tagsQ = useConsultTags({ enabled: !!me.data?.enabled });
  const [open, setOpen] = useState(false);
  const btnRef = useRef<HTMLButtonElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number } | null>(null);
  const tags = tagsQ.data?.tags ?? [];
  const active = value.none || value.ids.length > 0;
  const isMobile = typeof window !== 'undefined' && window.matchMedia('(max-width: 640px)').matches;

  useEffect(() => {
    if (!open || !btnRef.current || isMobile) return;
    const r = btnRef.current.getBoundingClientRect();
    const width = Math.min(340, window.innerWidth - 24);
    let left = r.left;
    if (document.dir === 'rtl' || getComputedStyle(document.body).direction === 'rtl') left = Math.min(r.right - width, window.innerWidth - width - 12);
    left = Math.max(12, left);
    setPos({ top: r.bottom + 8, left });
  }, [open, isMobile]);

  if (!me.data?.enabled) return null;
  const toggleId = (id: number) => {
    if (value.none) onChange({ ids: [id], none: false, mode: value.mode });
    else if (value.ids.includes(id)) onChange({ ...value, ids: value.ids.filter((x) => x !== id) });
    else onChange({ ...value, ids: [...value.ids, id] });
  };

  const body = (
    <div data-testid="ct-bale-filter-panel">
      <div className="ct-row">
        <button type="button" className="ct-btn" aria-pressed={value.mode === 'any'} onClick={() => onChange({ ...value, mode: 'any' })}>هر کدام</button>
        <button type="button" className="ct-btn" aria-pressed={value.mode === 'all'} onClick={() => onChange({ ...value, mode: 'all' })}>همه با هم</button>
      </div>
      <button type="button" className="ct-btn" aria-pressed={value.none} onClick={() => onChange({ ids: [], none: !value.none, mode: value.mode })} data-testid="ct-filter-none">
        بدون برچسب {counts?.untagged != null ? <span>({fd(counts.untagged)}{counts.untaggedUnread ? ` / ${fd(counts.untaggedUnread)} نخوانده` : ''})</span> : null}
      </button>
      <div className="ct-tray">
        {tags.filter((t) => t.active).map((t) => {
          const n = counts?.byTag?.[t.id] ?? (counts?.byTag as Record<string, number> | undefined)?.[String(t.id)] ?? 0;
          const u = counts?.unreadByTag?.[t.id] ?? (counts?.unreadByTag as Record<string, number> | undefined)?.[String(t.id)] ?? 0;
          const on = !value.none && value.ids.includes(t.id);
          return (
            <button key={t.id} type="button" className="ct-btn" aria-pressed={on} onClick={() => toggleId(t.id)} style={{ display: 'flex', justifyContent: 'space-between' }}>
              <TagChip tag={t} />
              <span className="ct-hint">{fd(n)}{u ? ` · ${fd(u)} نخوانده` : ''}</span>
            </button>
          );
        })}
      </div>
    </div>
  );

  return (
    <span className="ct-root" data-testid="ct-bale-filter">
      <button ref={btnRef} type="button" className="fb" aria-pressed={active || open} onClick={() => setOpen((v) => !v)} data-testid="ct-filter-btn">تگ‌ها</button>
      {open && !isMobile && pos ? <div className="ct-pop" style={{ top: pos.top, left: pos.left }}>{body}</div> : null}
      {open && isMobile ? <div className="ct-sheet"><div className="bk" onClick={() => setOpen(false)} /><div className="box">{body}<button type="button" className="ct-btn" onClick={() => setOpen(false)}>بستن</button></div></div> : null}
      {active ? (
        <div className="ct-sum" data-testid="ct-filter-summary">
          {value.none ? <span className="ct-chip">بدون برچسب<button type="button" className="ct-x" aria-label="پاک‌کردن" onClick={() => onChange({ ids: [], none: false, mode: value.mode })}>×</button></span> : null}
          {value.ids.map((id) => {
            const t = tags.find((x) => x.id === id);
            return t ? <span key={id}><TagChip tag={t} onRemove={() => onChange({ ...value, ids: value.ids.filter((x) => x !== id) })} /></span> : null;
          })}
        </div>
      ) : null}
    </span>
  );
}

export function BaleChatTags({ chatId, tags, canEdit, onChanged }: { chatId: number; tags?: Array<{ id: number; label: string; color: string }>; canEdit?: boolean; onChanged?: () => void }) {
  const me = useConsultTagsMe();
  const tagsQ = useConsultTags({ enabled: !!me.data?.enabled && !!canEdit });
  const inv = useInvalidateConsultTags();
  const [open, setOpen] = useState(false);
  if (!me.data?.enabled) return null;
  const selected = (tags ?? []).map((t) => t.id);
  const toggle = async (id: number) => {
    const next = selected.includes(id) ? selected.filter((x) => x !== id) : [...selected, id];
    await ctApi.setChat(chatId, next);
    inv(); onChanged?.();
  };
  return (
    <span className="ct-root" data-testid="ct-bale-chat-tags">
      <TagChips tags={tags ?? []} max={2} />
      {canEdit ? <button type="button" className="ct-btn" onClick={() => setOpen((v) => !v)} data-testid="ct-bale-addtag">+ تگ</button> : null}
      {open && canEdit ? <TagPicker tags={tagsQ.data?.tags ?? []} selected={selected} onToggle={(id) => void toggle(id)} max={20} /> : null}
    </span>
  );
}

export type { CtTag };
