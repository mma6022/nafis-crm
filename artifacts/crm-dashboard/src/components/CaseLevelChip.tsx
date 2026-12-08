// t1068: «دسترسی شما» on a case the expert does not own. Grey on purpose (a limit that was granted, not an error).
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Lock } from 'lucide-react';
import './case-level.css';

export type CaseLevel = 'read' | 'write' | 'edit' | null | undefined;
/** What the server said about this file: `canEdit` (write-class actions) and `canEditFields` (fields, stage, documents). Missing = today's behaviour (edit). */
export function caseAccess(file: { canEdit?: boolean; canEditFields?: boolean; level?: CaseLevel } | undefined) {
  const canEdit = file?.canEdit !== false;
  const writeOnly = canEdit && file?.canEditFields === false;
  return { canEdit, writeOnly, readOnly: !canEdit, canFields: canEdit && !writeOnly };
}

export const WRITE_LEVEL_TIP = 'یادداشت، ثبت تماس، یادآور و پیام می‌توانید؛ مشخصات، وضعیت و مدارک را کارشناس مسئول یا مدیر عوض می‌کند.';
export const READ_LEVEL_TIP = 'مدیر فروش فقط خواندن این پرونده را به شما داده است؛ چیزی ثبت یا عوض نمی‌شود.';

export function CaseLevelChip({ mode, testId, className = '' }: { mode: 'write' | 'read'; testId?: string; className?: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  const tip = mode === 'write' ? WRITE_LEVEL_TIP : READ_LEVEL_TIP;
  useEffect(() => {
    if (!open) return;
    const close = (e: Event) => { if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false); };
    document.addEventListener('pointerdown', close); document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('pointerdown', close); document.removeEventListener('keydown', esc); };
  }, [open]);
  return (
    <span className="csx-lvlwrap" ref={ref}>
      <button type="button" className={`csx-lvlchip ${className}`.trim()} title={tip} aria-expanded={open} onClick={() => setOpen((v) => !v)} data-testid={testId ?? `chip-case-level-${mode}`}>
        <Lock size={14} aria-hidden="true" />{mode === 'write' ? 'دسترسی شما: نوشتن' : 'فقط خواندن'}
      </button>
      <span className={`csx-lvltip${open ? ' on' : ''}`} role="tooltip" data-testid="text-case-level-tip">{tip}</span>
    </span>
  );
}

/** A control the level does not allow: stays visible, disabled, with a small lock and the reason right under it. */
export function LockedAction({ label, reason, testId, cls = 'csx-ghost sm' }: { label: string; reason: string; testId?: string; cls?: string }) {
  return (
    <span className="csx-locked" data-testid={testId}>
      <button type="button" className={cls} disabled aria-disabled="true"><Lock size={14} aria-hidden="true" /> {label}</button>
      <small>{reason}</small>
    </span>
  );
}
export const LOCK_REASON_FIELDS = 'فقط کارشناس مسئول یا مدیر می‌تواند عوض کند.';

/** Greys out a whole block of inputs / buttons natively (<fieldset disabled>) and says why, with a small lock. Renders the children untouched when `on` is false. */
export function LevelLock({ on, reason = LOCK_REASON_FIELDS, children, testId }: { on: boolean; reason?: string; children: ReactNode; testId?: string }) {
  if (!on) return <>{children}</>;
  return (
    <div className="csx-lvlock-w" data-testid={testId}>
      <fieldset disabled className="csx-lvlock">{children}</fieldset>
      <small className="csx-lvlock-why"><Lock size={12} aria-hidden="true" /> {reason}</small>
    </div>
  );
}
