// t1000 «کنترل پنل CRM» (Mohammad t1000u): a visible open/closed badge, manual close/open at any hour, and «بستن خودکار پنل» (default OFF).
// «Panel» = every expert's «کارهای امروز». The server enforces who may use it (403 for everyone but the sales manager and admin) and audits each change.
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { smcApi, usePanelControl, type ApiError, type PanelAct } from '../api';
import { c, fa, hm, I, Chip, Stp, Tgl } from '../ui';

const toMin = (t: string) => { const [h = '18', m = '0'] = t.split(':'); return Number(h) * 60 + Number(m); };
const hhmm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, '0')}:${String(min % 60).padStart(2, '0')}`;

export function PanelSection({ onToast }: { onToast: (msg: string, auditId?: number | null) => void }) {
  const q = usePanelControl(); const qc = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const [askClose, setAskClose] = useState(false);
  const [timeMin, setTimeMin] = useState<number | null>(null);
  if (q.isLoading) return <p className={c('loading')}>در حال باز کردن…</p>;
  if (q.error || !q.data) return <p className={c('err')} role="alert">کنترل پنل باز نشد؛ دوباره تلاش کنید.</p>;
  const v = q.data; const closed = !v.open;
  const shownMin = timeMin ?? toMin(v.closeTime); const dirtyTime = timeMin != null && hhmm(timeMin) !== v.closeTime;
  const run = async (key: string, path: string, method: 'PUT' | 'POST', body?: unknown) => {
    setBusy(key);
    try {
      const r = await smcApi<PanelAct>(path, { method, body });
      onToast(r.message || (r.changed === false ? 'تغییری نبود.' : 'ذخیره شد. در تاریخچه ثبت شد.'), null);
      setAskClose(false); setTimeMin(null);
      await qc.invalidateQueries({ queryKey: ['smc-panel'] }); await qc.invalidateQueries({ queryKey: ['smc-audit'] }); await qc.invalidateQueries({ queryKey: ['smc-state'] });
    } catch (e) { onToast((e as ApiError).message); } finally { setBusy(null); }
  };
  return (
    <div className={c('panelc')} data-testid="smc-panel-control" data-state={v.state}>
      <div className={c('pc-top', closed ? 'closed' : 'open')}>
        <span className={c('pc-badge')} role="status" data-testid="smc-panel-badge"><I n={closed ? 'lock' : 'play'} />{v.stateFa}</span>
        <span className={c('hint')}>
          {v.state === 'closed_manual' ? 'مدیر دستی بسته است؛ فقط برای امروز.' : v.state === 'closed_auto' ? `با ساعت ${fa(v.closeTimeFa)} بسته شد.` : 'همه‌ی کارشناس‌ها می‌توانند «کارهای امروز» را ببینند و کار کنند.'}
          {' '}مدیر فروش و ادمین همیشه دسترسی دارند.
        </span>
      </div>
      {v.last ? <p className={c('hint')} data-testid="smc-panel-last">آخرین تغییر: {v.last.summary ?? '—'} · {v.last.who ?? ''} · {v.last.atFa ? fa(v.last.atFa) : ''}</p> : <p className={c('hint')}>هنوز تغییری ثبت نشده؛ پنل با ساعت بسته نمی‌شود.</p>}

      <h3 className={c('h3')}>بستن یا باز کردن دستی</h3>
      {closed
        ? <div className={c('row1')}>
            <button className={c('btn pri')} type="button" disabled={busy != null} onClick={() => void run('open', '/panel-control/open', 'POST')} data-testid="smc-panel-open"><I n="play" />باز کردن پنل CRM</button>
            <span className={c('hint')}>{v.state === 'closed_auto' ? 'اگر لیست امروز قبلاً بسته و به روز بعد منتقل شده باشد، دوباره باز نمی‌شود.' : 'کارشناس‌ها همان لحظه ادامه می‌دهند.'}</span>
          </div>
        : askClose
          ? <div className={c('row1')} role="alert">
              <b>همه‌ی کارشناس‌ها از «کارهای امروز» بیرون می‌روند. بسته شود؟</b>
              <button className={c('btn pri')} type="button" disabled={busy != null} onClick={() => void run('close', '/panel-control/close', 'POST')} data-testid="smc-panel-close-yes">بله، ببند</button>
              <button className={c('btn gh')} type="button" onClick={() => setAskClose(false)}>انصراف</button>
            </div>
          : <div className={c('row1')}>
              <button className={c('btn')} type="button" disabled={busy != null} onClick={() => setAskClose(true)} data-testid="smc-panel-close"><I n="lock" />بستن دستی پنل CRM</button>
              <span className={c('hint')}>هر ساعتی؛ چیزی از لیست کارشناس‌ها پاک یا منتقل نمی‌شود و آخر همین روز خودش تمام می‌شود.</span>
            </div>}

      <h3 className={c('h3')}>بستن خودکار پنل</h3>
      <div className={c('row1')}>
        <Tgl on={v.autoClose} disabled={busy != null} onClick={() => void run('auto', '/panel-control/auto', 'PUT', { autoClose: !v.autoClose })} cls="pc-auto">بستن خودکار پنل <Chip k={v.autoClose ? 'g' : 'ok'}>{v.autoClose ? 'روشن' : 'خاموش'}</Chip></Tgl>
      </div>
      <div className={c('row1')}>
        <span className={c('lbl')}>ساعت بستن (به وقت تهران)</span>
        <Stp label="ساعت بستن" value={shownMin} min={9 * 60} max={23 * 60 + 45} step={15} fmt={hm} onChange={setTimeMin} />
        {dirtyTime ? <button className={c('btn pri')} type="button" disabled={busy != null} onClick={() => void run('time', '/panel-control/auto', 'PUT', { closeTime: hhmm(shownMin) })} data-testid="smc-panel-time-save">ذخیره ساعت</button> : null}
        {dirtyTime ? <button className={c('btn gh')} type="button" onClick={() => setTimeMin(null)}>لغو</button> : null}
      </div>
      <p className={c('hint')} data-testid="smc-panel-note">{v.noteFa}{v.autoSkippedToday ? ' امشب مدیر باز نگه داشته؛ امروز بسته نمی‌شود.' : ''}</p>
    </div>
  );
}
export const panelSum = (st: string, auto: boolean, time: string) => `${st === 'open' ? 'پنل باز است' : 'پنل بسته است'}؛ بستن خودکار ${auto ? `روشن (${fa(time)})` : 'خاموش'}`;
