/** t998: manager/admin actions on «گزارش مشتریان» step-3 preview. Hidden for experts. */
import { useMemo, useState } from 'react';
import { useGetAuthSession, getGetAuthSessionQueryKey, useListSalespersons, getListSalespersonsQueryKey } from '@workspace/api-client-react';
import { faDigits } from '@/lib/credit-grade';
import { patchCustomer, reactivateCustomer, staffBoost, type CustomerPatchOutcome, type PublicRow } from './api';

function faCount(n: string | number): string {
  const digits = String(n).replace(/[^\d]/g, '');
  if (!digits) return '';
  return faDigits(digits.replace(/\B(?=(\d{3})+(?!\d))/g, '٬'));
}

export const STATUS_FA: Record<'in_progress' | 'cancelled' | 'completed', string> = {
  in_progress: 'در جریان', cancelled: 'لغو شده', completed: 'تکمیل شده',
};
const PRIORITIES = [1, 2, 3] as const;
export type ActionKind = 'priority' | 'status' | 'transfer' | 'today';

export function useReportManager() {
  const session = useGetAuthSession({ query: { queryKey: getGetAuthSessionQueryKey(), retry: false } });
  const isManager = session.data?.user.role === 'admin';
  const salespersons = useListSalespersons({ query: { queryKey: getListSalespersonsQueryKey(), staleTime: 60_000, enabled: Boolean(isManager) } });
  const experts = useMemo(
    () => (salespersons.data ?? []).filter((s) => s.active !== false),
    [salespersons.data],
  );
  return { isManager, experts, salespersonsLoading: Boolean(isManager) && (salespersons.isLoading || salespersons.isError) };
}

export function selectableIds(rows: PublicRow[]): number[] {
  return rows.filter((r) => r.kind === 'customer' && r.customerId != null).map((r) => Number(r.customerId));
}

function formatBatch(ok: number, fail: number, extra?: string) {
  if (ok && !fail) return extra || `${faCount(ok)} مورد انجام شد.`;
  if (!ok && fail) return `${faCount(fail)} مورد خطا داشت با علت.`;
  return `${faCount(ok)} مورد انجام شد، ${faCount(fail)} مورد خطا داشت با علت.${extra ? ` ${extra}` : ''}`;
}

/** Batch message + the first three per-customer reasons (server text, Persian). */
export function withFailures(message: string, results: Array<{ customerId: number; ok: boolean; message: string }>): string {
  const bad = results.filter((r) => !r.ok);
  if (!bad.length || results.length === 1) return message;
  return `${message} ${bad.slice(0, 3).map((r) => `#${faDigits(r.customerId)}: ${r.message}`).join(' ')}`;
}

export function ActionModal({
  kind, ids, experts, onClose, onDone,
}: {
  kind: ActionKind; ids: number[]; experts: Array<{ id: number; name: string }>; onClose: () => void; onDone: (msg: string) => void;
}) {
  const [priority, setPriority] = useState<1 | 2 | 3>(1);
  const [status, setStatus] = useState<'in_progress' | 'cancelled' | 'completed'>('in_progress');
  const [sp, setSp] = useState<string>('');
  const [reason, setReason] = useState('');
  const [alsoToday, setAlsoToday] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const n = ids.length;
  const title = kind === 'priority' ? 'تغییر اولویت' : kind === 'status' ? 'تغییر وضعیت' : kind === 'transfer' ? 'انتقال به کارشناس' : 'گذاشتن در کارهای امروز';

  const run = async () => {
    setBusy(true); setErr('');
    try {
      if (kind === 'priority') {
        const results: CustomerPatchOutcome[] = [];
        for (const id of ids) results.push(await patchCustomer(id, { priority }));
        const ok = results.filter((r) => r.ok).length;
        const fail = results.length - ok;
        const moved = results.filter((r) => r.ok && r.transferred).length;
        const extra = moved ? ` ${faCount(moved)} مورد به‌خاطر اولویت غیر ۱ به کارشناس تماس اول منتقل شد.` : '';
        onDone(formatBatch(ok, fail, extra));
      } else if (kind === 'status') {
        const failMsgs: string[] = [];
        let ok = 0;
        for (const id of ids) {
          let r = await patchCustomer(id, { status });
          if (!r.ok && r.needsReason) {
            const why = reason.trim();
            if (!why) { failMsgs.push(`#${faDigits(id)}: برای فعال‌سازی مشتری لغوشده باید دلیل بنویسید.`); continue; }
            if (status === 'in_progress') r = await reactivateCustomer(id, why);
            else {
              const re = await reactivateCustomer(id, why);
              r = re.ok ? await patchCustomer(id, { status }) : re;
            }
          }
          if (r.ok) ok++; else failMsgs.push(`#${faDigits(id)}: ${r.ok === false ? r.message : 'خطا'}`);
        }
        onDone(failMsgs.length ? `${formatBatch(ok, failMsgs.length)} ${failMsgs.slice(0, 3).join(' ')}` : formatBatch(ok, 0));
      } else if (kind === 'transfer') {
        const dest = Number(sp);
        if (!Number.isSafeInteger(dest) || dest <= 0) { setErr('یک کارشناس انتخاب کنید.'); setBusy(false); return; }
        if (alsoToday) {
          const r = await staffBoost(ids.map((customerId) => ({ customerId, transferToSalespersonId: dest })));
          onDone(withFailures(r.message, r.results));
        } else {
          let ok = 0;
          const failMsgs: string[] = [];
          for (const id of ids) {
            const r = await patchCustomer(id, { salespersonId: dest });
            if (r.ok) ok++; else failMsgs.push(`#${faDigits(id)}: ${r.message}`);
          }
          onDone(failMsgs.length ? `${formatBatch(ok, failMsgs.length)} ${failMsgs.slice(0, 3).join(' ')}` : formatBatch(ok, 0));
        }
      } else {
        const r = await staffBoost(ids.map((customerId) => ({ customerId, reason: reason.trim() || undefined })));
        onDone(withFailures(r.message, r.results));
      }
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'انجام نشد.');
      setBusy(false);
      return;
    }
    setBusy(false);
  };

  return (
    <div className="cses-modal" role="dialog" aria-modal="true" aria-labelledby="cses-act-title" data-testid="cses-action-modal">
      <button type="button" className="cses-modal-bg" aria-label="بستن" onClick={onClose} />
      <div className="cses-modal-card">
        <h2 id="cses-act-title">{title}</h2>
        <p className="cses-hint">{faCount(n)} مشتری انتخاب شده است.</p>
        {kind === 'priority' ? (
          <>
            <div className="cses-chips" role="radiogroup" aria-label="اولویت">
              {PRIORITIES.map((p) => (
                <button key={p} type="button" className={`cses-chip${priority === p ? ' on' : ''}`} aria-checked={priority === p} role="radio" data-testid={`cses-act-priority-${p}`} onClick={() => setPriority(p)}>اولویت {faDigits(p)}</button>
              ))}
            </div>
            {priority !== 1 ? <p className="cses-warn" role="status">اگر کارشناس عوض نشود و این مشتری نزد کارشناس فروش (غیر تماس اول) باشد، ممکن است پرونده به‌خاطر اولویت غیر ۱ به کارشناس تماس اول منتقل شود.</p> : null}
          </>
        ) : null}
        {kind === 'status' ? (
          <>
            <div className="cses-chips" role="radiogroup" aria-label="وضعیت">
              {(['in_progress', 'cancelled', 'completed'] as const).map((s) => (
                <button key={s} type="button" className={`cses-chip${status === s ? ' on' : ''}`} role="radio" aria-checked={status === s} data-testid={`cses-act-status-${s}`} onClick={() => setStatus(s)}>{STATUS_FA[s]}</button>
              ))}
            </div>
            <label className="cses-f-lab">دلیل فعال‌سازی (اگر مشتری الان لغو شده باشد)
              <input className="cses-search" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={120} placeholder="مثلاً درخواست مجدد مشتری" data-testid="cses-act-reactivate-reason" />
            </label>
          </>
        ) : null}
        {kind === 'transfer' ? (
          <>
            <label className="cses-f-lab">کارشناس مقصد
              <select className="cses-search" value={sp} onChange={(e) => setSp(e.target.value)} data-testid="cses-act-salesperson">
                <option value="">انتخاب کنید…</option>
                {experts.map((e) => <option key={e.id} value={e.id}>{e.name}</option>)}
              </select>
            </label>
            <label className="cses-opt">
              <input type="checkbox" checked={alsoToday} onChange={(e) => setAlsoToday(e.target.checked)} data-testid="cses-act-also-today" />
              <span><b>بعد از انتقال، در کارهای امروز همین کارشناس هم گذاشته شود</b><span>اگر بعد از ساعت ۱۸ تهران باشد، به کارهای فردای او اضافه می‌شود.</span></span>
            </label>
          </>
        ) : null}
        {kind === 'today' ? (
          <label className="cses-f-lab">یادداشت برای کارشناس (اختیاری)
            <input className="cses-search" value={reason} onChange={(e) => setReason(e.target.value)} maxLength={80} placeholder="مثلاً پیگیری مدیر" data-testid="cses-act-today-reason" />
          </label>
        ) : null}
        {err ? <p className="cses-err" role="alert">{err}</p> : null}
        <div className="cses-actions">
          <button type="button" className="cses-btn ghost" onClick={onClose} disabled={busy}>انصراف</button>
          <button type="button" className="cses-btn primary" onClick={() => void run()} disabled={busy} data-testid="cses-act-submit">{busy ? 'در حال انجام…' : 'انجام'}</button>
        </div>
      </div>
    </div>
  );
}

export function BulkBar({
  selected, pageIds, onToggleAll, onClear, onAction,
}: {
  selected: number[]; pageIds: number[]; onToggleAll: (on: boolean) => void; onClear: () => void; onAction: (k: ActionKind) => void;
}) {
  const allOn = pageIds.length > 0 && pageIds.every((id) => selected.includes(id));
  if (!selected.length) return null;
  return (
    <div className="cses-bulk" data-testid="cses-bulk-bar">
      <label className="cses-bulk-all">
        <input type="checkbox" checked={allOn} onChange={(e) => onToggleAll(e.target.checked)} data-testid="cses-select-all" />
        <span>{faCount(selected.length)} انتخاب شده</span>
      </label>
      <div className="cses-bulk-acts">
        <button type="button" className="cses-btn ghost sm" onClick={() => onAction('priority')} data-testid="cses-bulk-priority">تغییر اولویت</button>
        <button type="button" className="cses-btn ghost sm" onClick={() => onAction('status')} data-testid="cses-bulk-status">تغییر وضعیت</button>
        <button type="button" className="cses-btn ghost sm" onClick={() => onAction('transfer')} data-testid="cses-bulk-transfer">انتقال به کارشناس</button>
        <button type="button" className="cses-btn primary sm" onClick={() => onAction('today')} data-testid="cses-bulk-today">گذاشتن در کارهای امروز</button>
      </div>
      <button type="button" className="cses-btn ghost sm" onClick={onClear}>لغو انتخاب</button>
    </div>
  );
}

export function RowMenu({ onAction }: { onAction: (k: ActionKind) => void }) {
  return (
    <div className="cses-row-menu">
      <button type="button" className="cses-btn ghost sm" data-testid="cses-row-priority" onClick={() => onAction('priority')}>اولویت</button>
      <button type="button" className="cses-btn ghost sm" data-testid="cses-row-status" onClick={() => onAction('status')}>وضعیت</button>
      <button type="button" className="cses-btn ghost sm" data-testid="cses-row-transfer" onClick={() => onAction('transfer')}>انتقال</button>
      <button type="button" className="cses-btn primary sm" data-testid="cses-row-today" onClick={() => onAction('today')}>کارهای امروز</button>
    </div>
  );
}
