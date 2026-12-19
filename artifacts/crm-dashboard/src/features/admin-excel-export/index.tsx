// t1238 — admin-only «خروجی اکسل» (flag.admin_excel_export_v1) and «آخرین یادداشت» in request rows (flag.requests_last_note_v1).
import { useEffect, useId, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useQuery } from '@tanstack/react-query';
import { FileSpreadsheet } from 'lucide-react';

export type T1238Me = { excel: { enabled: boolean; allowed: boolean }; lastNote: { enabled: boolean } };

export function useT1238Me(enabled = true) {
  return useQuery<T1238Me>({
    queryKey: ['t1238-admin-excel-export-me'],
    enabled,
    retry: false,
    staleTime: 30_000,
    queryFn: async () => {
      const r = await fetch('/api/admin-excel-export/me', { credentials: 'include' });
      if (!r.ok) return { excel: { enabled: false, allowed: false }, lastNote: { enabled: false } };
      return r.json() as Promise<T1238Me>;
    },
  });
}

type Params = Record<string, unknown>;
function qs(params: Params, drop: string[]) {
  const p = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (drop.includes(k) || v === undefined || v === null || v === '') continue;
    p.set(k, String(v));
  }
  const s = p.toString();
  return s ? `?${s}` : '';
}

/**
 * Button: only rendered for an admin while the flag is ON. Downloads all rows matching the current list filters.
 * Desktop: same height as «فیلتر» / «فهرست». Mobile (Armita r2): 44px icon button with aria-label/title «خروجی اکسل».
 */
export function ExcelExportButton({ kind, params, isAdmin, placement = 'tools' }: { kind: 'loan-applications' | 'customers' | 'pending-registrations'; params: Params; isAdmin: boolean; placement?: 'tools' | 'mobile-bar' }) {
  const me = useT1238Me(isAdmin);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  if (!isAdmin || me.data?.excel?.allowed !== true) return null;
  const onClick = async () => {
    setBusy(true); setErr('');
    try {
      const drop = kind === 'customers' ? ['limit', 'offset'] : kind === 'pending-registrations' ? [] : ['page', 'limit', 'mode']; // t1312
      const r = await fetch(`/api/admin-excel-export/${kind}.xlsx${qs(params, drop)}`, { credentials: 'include' });
      if (!r.ok) throw new Error(String(r.status));
      const blob = await r.blob();
      const cd = r.headers.get('content-disposition') || '';
      const m = /filename="([^"]+)"/.exec(cd);
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url; a.download = m?.[1] || `${kind}.xlsx`; a.click();
      setTimeout(() => URL.revokeObjectURL(url), 10_000);
    } catch {
      setErr('خروجی اکسل ساخته نشد. دوباره تلاش کنید.');
    } finally { setBusy(false); }
  };
  return <>
    <button type="button" className={`csx-fbtn t1238-xlbtn${placement === 'mobile-bar' ? ' t1238-xlbtn-bar' : ''}`} onClick={() => void onClick()} disabled={busy}
      data-testid={`button-excel-export-${kind}`} aria-label="خروجی اکسل" title="خروجی اکسل" aria-busy={busy}>
      <FileSpreadsheet size={20} aria-hidden="true" /> <span className="t1238-xlbtn-txt">{busy ? 'در حال ساخت…' : 'خروجی اکسل'}</span>
    </button>
    {err ? <span className="muted" role="alert" data-testid="excel-export-error">{err}</span> : null}
  </>;
}

export type LastNote = { text: string; author: string; createdAt: string; createdAtJalali: string; attachmentName: string | null } | null | undefined;

const faDigits = (s: string) => s.replace(/[0-9]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[Number(d)]);

function NotePopover({ anchor, id, onClose, children }: { anchor: HTMLElement; id: string; onClose: (restoreFocus: boolean) => void; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState<{ top: number; left: number; width: number } | null>(null);
  useLayoutEffect(() => {
    const place = () => {
      const a = anchor.getBoundingClientRect();
      const vw = window.innerWidth, vh = window.innerHeight;
      const width = Math.min(360, vw - 16);
      const h = ref.current?.offsetHeight ?? 120;
      // RTL: align the popover's right edge with the trigger's right edge, keep it inside the viewport.
      let left = a.right - width;
      left = Math.max(8, Math.min(left, vw - width - 8));
      let top = a.bottom + 6;
      if (top + h > vh - 8 && a.top - 6 - h > 8) top = a.top - 6 - h;
      top = Math.max(8, Math.min(top, vh - h - 8));
      setPos({ top, left, width });
    };
    place();
    window.addEventListener('resize', place);
    window.addEventListener('scroll', place, true);
    return () => { window.removeEventListener('resize', place); window.removeEventListener('scroll', place, true); };
  }, [anchor]);
  useEffect(() => { ref.current?.focus(); }, []);
  useEffect(() => {
    const onDown = (e: PointerEvent | MouseEvent) => {
      const t = e.target as Node;
      if (ref.current?.contains(t) || anchor.contains(t)) return;
      onClose(false);
    };
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); onClose(true); } };
    document.addEventListener('pointerdown', onDown, true);
    document.addEventListener('keydown', onKey, true);
    return () => { document.removeEventListener('pointerdown', onDown, true); document.removeEventListener('keydown', onKey, true); };
  }, [anchor, onClose]);
  return createPortal(
    <div ref={ref} id={id} role="dialog" aria-label="آخرین یادداشت" tabIndex={-1} dir="rtl" className="t1238-note-pop" data-testid="last-note-popover"
      style={{ position: 'fixed', top: pos?.top ?? -9999, left: pos?.left ?? -9999, width: pos?.width ?? 360, visibility: pos ? 'visible' : 'hidden' }}>
      {children}
    </div>, document.body);
}

/**
 * «آخرین یادداشت»: one truncated line. Click / tap / Enter / Space opens a popover (max 360px, RTL) with author + Jalali
 * date above the full multi-line text. Closes on outside click or Esc; focus returns to the trigger on Esc / second click.
 * variant "cell" (desktop table): no «آخرین یادداشت:» prefix (the column header says it). variant "card" (mobile): prefix kept.
 */
export function LastNoteLine({ note, variant = 'card' }: { note: LastNote; variant?: 'cell' | 'card' }) {
  const [open, setOpen] = useState(false);
  const btn = useRef<HTMLButtonElement>(null);
  const id = useId();
  const prefix = variant === 'card' ? <span className="lbl">آخرین یادداشت:</span> : null;
  if (!note) return <div className="lrx-lastnote empty" data-testid="last-note-empty">{prefix} <span className="muted">—</span></div>;
  const body = note.text.trim() || (note.attachmentName ? `📎 ${note.attachmentName}` : '—');
  const author = note.author || '';
  const when = note.createdAtJalali ? faDigits(note.createdAtJalali) : '';
  const close = (restoreFocus: boolean) => { setOpen(false); if (restoreFocus) btn.current?.focus(); };
  return <div className="lrx-lastnote" data-testid="last-note">
    <button ref={btn} type="button" className="lrx-lastnote-btn" aria-haspopup="dialog" aria-expanded={open} aria-controls={open ? id : undefined}
      aria-label={`آخرین یادداشت: ${body}`}
      onClick={(e) => { e.preventDefault(); e.stopPropagation(); if (open) close(true); else setOpen(true); }}>
      {prefix} <span className="txt">{body}</span>
    </button>
    {(author || when) ? <small className="meta">{[author, when].filter(Boolean).join(' · ')}</small> : null}
    {open && btn.current ? <NotePopover anchor={btn.current} id={id} onClose={close}>
      {(author || when) ? <div className="t1238-note-pop-meta" data-testid="last-note-popover-meta">{author ? <b>{author}</b> : null}{author && when ? <span> · </span> : null}{when ? <span>{when}</span> : null}</div> : null}
      <div className="t1238-note-pop-text" data-testid="last-note-popover-text">{body}</div>
    </NotePopover> : null}
  </div>;
}
