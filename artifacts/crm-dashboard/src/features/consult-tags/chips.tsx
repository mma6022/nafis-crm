import { CT_INACTIVE, ctInk, type CtLink, type CtTag } from './api';
import { fd } from '@/features/bale-bot/api';

function ellipsis(label: string, max = 22) {
  const chars = [...label];
  if (chars.length <= max) return label;
  // don't cut mid-word: trim to last space before max, then …
  const cut = chars.slice(0, max).join('');
  const sp = cut.lastIndexOf(' ');
  return `${(sp > 8 ? cut.slice(0, sp) : cut).replace(/\s+$/, '')}…`;
}

export function TagChip({ tag, active, onRemove, title, compact }: { tag: { id: number; label: string; color: string; active?: boolean }; active?: boolean; onRemove?: () => void; title?: string; compact?: boolean }) {
  const on = active ?? tag.active ?? true;
  const bg = on ? tag.color : CT_INACTIVE.bg;
  const fg = ctInk(tag.color, on);
  const shown = compact ? ellipsis(tag.label, 18) : ellipsis(tag.label, 28);
  return (
    <span className={`ct-chip${on ? '' : ' off'}`} style={{ background: bg, color: fg }} title={title ?? tag.label} data-testid={`ct-chip-${tag.id}`}>
      {shown}
      {onRemove ? <button type="button" className="ct-x" aria-label={`حذف ${tag.label}`} onClick={(e) => { e.stopPropagation(); onRemove(); }}>×</button> : null}
    </span>
  );
}

/** At most two chips + «+N» (dir=ltr). A chip that would overflow is dropped, never mid-word. */
export function TagChips({ tags, max = 2, onRemove }: { tags: Array<{ id: number; label: string; color: string; active?: boolean }>; max?: number; onRemove?: (id: number) => void }) {
  const shown = tags.slice(0, max);
  const rest = tags.length - shown.length;
  return (
    <span className="ct-chips" data-testid="ct-chips">
      {shown.map((t) => <TagChip key={t.id} tag={t} compact onRemove={onRemove ? () => onRemove(t.id) : undefined} />)}
      {rest > 0 ? <span className="ct-more" dir="ltr" title={tags.slice(max).map((t) => t.label).join('، ')}>+{fd(rest)}</span> : null}
    </span>
  );
}

export function TagPicker({ tags, selected, onToggle, max, disabled }: { tags: CtTag[]; selected: number[]; onToggle: (id: number) => void; max: number; disabled?: boolean }) {
  const atMax = selected.length >= max;
  return (
    <div className="ct-chips" data-testid="ct-picker">
      {tags.filter((t) => t.active).map((t) => {
        const on = selected.includes(t.id);
        const off = disabled || (!on && atMax);
        return (
          <button key={t.id} type="button" className="ct-chip pick" style={{ background: t.color, color: ctInk(t.color) }}
            aria-pressed={on} disabled={off} title={t.label} onClick={() => onToggle(t.id)}>
            {ellipsis(t.label, 28)}
          </button>
        );
      })}
    </div>
  );
}

export function colorOf(tags: Array<CtTag | CtLink>, id: number, fallback = '#DCE6FB') {
  return tags.find((t) => t.id === id)?.color ?? fallback;
}
