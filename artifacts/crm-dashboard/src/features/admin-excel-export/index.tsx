// t1238 — admin-only «خروجی اکسل» (flag.admin_excel_export_v1) and «آخرین یادداشت» in request rows (flag.requests_last_note_v1).
import { useState } from 'react';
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

/** Button: only rendered for an admin while the flag is ON. Downloads all rows matching the current list filters. */
export function ExcelExportButton({ kind, params, isAdmin }: { kind: 'loan-applications' | 'customers'; params: Params; isAdmin: boolean }) {
  const me = useT1238Me(isAdmin);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  if (!isAdmin || me.data?.excel?.allowed !== true) return null;
  const onClick = async () => {
    setBusy(true); setErr('');
    try {
      const drop = kind === 'customers' ? ['limit', 'offset'] : ['page', 'limit', 'mode'];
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
    <button type="button" className="csx-ghost sm" onClick={() => void onClick()} disabled={busy} data-testid={`button-excel-export-${kind}`} title="خروجی اکسل همه ردیف‌های مطابق فیلتر و جستجوی فعلی">
      <FileSpreadsheet size={17} aria-hidden="true" /> {busy ? 'در حال ساخت…' : 'خروجی اکسل'}
    </button>
    {err ? <span className="muted" role="alert" data-testid="excel-export-error">{err}</span> : null}
  </>;
}

export type LastNote = { text: string; author: string; createdAt: string; createdAtJalali: string; attachmentName: string | null } | null | undefined;

const faDigits = (s: string) => s.replace(/[0-9]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[Number(d)]);

/** «آخرین یادداشت»: one truncated line; full text + author + Jalali date in the tooltip; tap/click toggles the full text. */
export function LastNoteLine({ note }: { note: LastNote }) {
  const [open, setOpen] = useState(false);
  if (!note) return <div className="lrx-lastnote empty" data-testid="last-note-empty"><span className="muted">آخرین یادداشت: —</span></div>;
  const body = note.text.trim() || (note.attachmentName ? `📎 ${note.attachmentName}` : '—');
  const meta = [note.author, note.createdAtJalali ? faDigits(note.createdAtJalali) : ''].filter(Boolean).join(' · ');
  const full = meta ? `${body}
${meta}` : body;
  return <div className={`lrx-lastnote${open ? ' open' : ''}`} title={full} data-testid="last-note">
    <button type="button" className="lrx-lastnote-btn" aria-expanded={open} onClick={(e) => { e.preventDefault(); e.stopPropagation(); setOpen((o) => !o); }}>
      <span className="lbl">آخرین یادداشت:</span> <span className="txt">{body}</span>
    </button>
    {meta ? <small className="meta">{meta}</small> : null}
  </div>;
}
