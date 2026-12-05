import { useEffect, useId, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { ctVars, type CtLink, type CtTag } from './api';
import { fd } from '@/features/bale-bot/api';

type TagLike = { id: number; label: string; color: string; active?: boolean };

export const CHECK12 = <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="2.4" aria-hidden="true"><path d="M2.5 6.5l2.5 2.5 4.5-5" strokeLinecap="round" strokeLinejoin="round" /></svg>;
export const CHECK14 = <svg className="ck" width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" strokeWidth="2.4" aria-hidden="true"><path d="M3 7.5l3 3 5-6" strokeLinecap="round" strokeLinejoin="round" /></svg>;

/** Everything that floats (dialogs, popovers, sheets) is portalled to <body> so it sits above the bottom dock whatever stacking context the page has. */
export function CtLayer({ children }: { children: ReactNode }) {
  if (typeof document === 'undefined') return null;
  return createPortal(<div className="ct-root ct-layer" dir="rtl" lang="fa">{children}</div>, document.body);
}

export function TagChip({ tag, active, onRemove, title, lg, compact }: { tag: TagLike; active?: boolean; onRemove?: () => void; title?: string; lg?: boolean; compact?: boolean }) {
  const on = active ?? tag.active ?? true;
  return (
    <span className={`ct-tg${on ? '' : ' off'}${lg ? ' lg' : ''}${compact ? ' ctcompact' : ''}`} style={ctVars(tag.color, on) as React.CSSProperties} title={title ?? tag.label} data-testid={`ct-chip-${tag.id}`}>
      <span className="tx">{tag.label}</span>
      {onRemove ? <button type="button" className="ct-x" aria-label={`حذف ${tag.label}`} onClick={(e) => { e.stopPropagation(); onRemove(); }}>×</button> : null}
    </span>
  );
}

/** At most `max` chips + «+N» (dir=ltr). */
export function TagChips({ tags, max = 2, onRemove }: { tags: TagLike[]; max?: number; onRemove?: (id: number) => void }) {
  const shown = tags.slice(0, max);
  const rest = tags.length - shown.length;
  return (
    <span className="ct-chips" data-testid="ct-chips">
      {shown.map((t) => <TagChip key={t.id} tag={t} compact onRemove={onRemove ? () => onRemove(t.id) : undefined} />)}
      {rest > 0 ? <span className="ct-tg more" dir="ltr" title={tags.slice(max).map((t) => t.label).join('، ')}>+{fd(rest)}</span> : null}
    </span>
  );
}

/** Pick pills (wizard + customer editor): colour dot → tick when selected. */
export function TagPicker({ tags, selected, onToggle, max, disabled }: { tags: CtTag[]; selected: number[]; onToggle: (id: number) => void; max: number; disabled?: boolean }) {
  const atMax = selected.length >= max;
  return (
    <div className="ct-picks" data-testid="ct-picker">
      {tags.filter((t) => t.active).map((t) => {
        const on = selected.includes(t.id);
        const off = disabled || (!on && atMax);
        return (
          <button key={t.id} type="button" className={`ct-pk${off ? ' dis' : ''}`} style={ctVars(t.color) as React.CSSProperties}
            aria-pressed={on} disabled={off} title={t.label} onClick={() => onToggle(t.id)}>
            <span className="dt" />{CHECK14}<span className="tx">{t.label}</span>
          </button>
        );
      })}
    </div>
  );
}

/** 44px CRM checkbox (22px box inside a 44px target), never the browser's native one. */
export function CtCheck({ checked, onChange, children, testid }: { checked: boolean; onChange: (v: boolean) => void; children: ReactNode; testid?: string }) {
  return (
    <button type="button" role="checkbox" aria-checked={checked} className={`ct-chk${checked ? ' on' : ''}`} onClick={() => onChange(!checked)} data-testid={testid}>
      <span className="cbx">{CHECK12}</span><span className="lab">{children}</span>
    </button>
  );
}

/** Modal: portalled overlay above the dock; header + scrolling body + sticky footer; bottom sheet on phones. */
export function CtDialog({ title, onClose, children, footer, wide, testid, labelId }: { title: ReactNode; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean; testid?: string; labelId?: string }) {
  const id = useId(); const lid = labelId ?? `ct-dlg-${id}`;
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    document.body.classList.add('ct-ov-on');
    const prev = document.activeElement as HTMLElement | null;
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    document.addEventListener('keydown', k);
    ref.current?.querySelector<HTMLElement>('input,textarea,[data-autofocus]')?.focus();
    return () => { document.body.classList.remove('ct-ov-on'); document.removeEventListener('keydown', k); prev?.focus?.(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return (
    <CtLayer>
      <div className="ct-ov" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
        <div className={`ct-dlg${wide ? ' wide' : ''}`} role="dialog" aria-modal="true" aria-labelledby={lid} data-testid={testid} ref={ref}>
          <span className="grab" />
          <div className="dh"><h2 id={lid}>{title}</h2><button type="button" className="ct-close" aria-label="بستن" onClick={onClose}>×</button></div>
          <div className="db">{children}</div>
          {footer ? <div className="df">{footer}</div> : null}
        </div>
      </div>
    </CtLayer>
  );
}

export function colorOf(tags: Array<CtTag | CtLink>, id: number, fallback = '#DCE6FB') {
  return tags.find((t) => t.id === id)?.color ?? fallback;
}
