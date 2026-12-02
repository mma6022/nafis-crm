// بخش ۳ — دسترسی کارشناس‌ها (§3.2). مشاهده و ویرایش و یادداشت جدا هستند؛ مقدار نوشتن هیچ‌وقت از مشاهده بیشتر نمی‌شود.
import type { SectionProps } from '../SalesManagerConsolePage';
import type { AccessDoc, Level, WriteLevel } from '../api';
import { allowedWriteLevels, capWriteLevel } from '../api';
import { c, clone, fa, I, Chip, Seg } from '../ui';

const LV: [Level, string][] = [['locked', 'قفل'], ['own', 'فقط خودش'], ['team', 'تیمش'], ['all', 'همه']];
const WV: [WriteLevel, string][] = [['none', 'فقط مشاهده'], ['own', 'فقط خودش'], ['team', 'تیمش'], ['all', 'همه']];
const writeOpts = (view: Level): [WriteLevel, string][] => WV.filter(([v]) => allowedWriteLevels(view).includes(v));

export function AccessSection({ st, doc, docs, set }: SectionProps<'access'>) {
  const saved = st.docs.access.policies;
  const pol = (id: string) => {
    const p = doc.policies[id] ?? { customers: 'own' as Level, loan_files: 'own' as Level };
    return {
      ...p,
      customers_write: capWriteLevel(p.customers, p.customers_write),
      loan_files_write: capWriteLevel(p.loan_files, p.loan_files_write),
    };
  };
  const upd = (fn: (d: AccessDoc) => void, n = 1) => { const d = clone(doc); fn(d); set(d, n); };
  const setView = (id: string, k: 'customers' | 'loan_files', v: Level) => upd((d) => {
    const cur = pol(id);
    const wk = k === 'customers' ? 'customers_write' : 'loan_files_write';
    d.policies[id] = { ...cur, [k]: v, [wk]: capWriteLevel(v, cur[wk]) };
  });
  const setWrite = (id: string, k: 'customers_write' | 'loan_files_write', v: WriteLevel) => upd((d) => {
    const cur = pol(id);
    const view = k === 'customers_write' ? cur.customers : cur.loan_files;
    d.policies[id] = { ...cur, [k]: capWriteLevel(view, v) };
  });
  const teams = docs.teams.teams.filter((t) => !t.deleted);
  return (
    <>
      <div className={c('row1')}><span className={c('hint')}>«مشاهده» مشخص می‌کند کدام پرونده‌ها را می‌بیند. «ویرایش و یادداشت» جدا است و از مشاهده بیشتر نمی‌شود. «فقط مشاهده» یعنی حتی پروندهٔ خودش را هم فقط می‌بیند. «قفل» یعنی صفحه‌ی لیست برایش باز نمی‌شود؛ کارهای صف خودش همچنان باز می‌شوند.</span></div>
      <table className={c('tbl')} style={{ marginTop: 8 }}>
        <thead><tr>
          <th>کارشناس</th>
          <th>لیست مشتریان<br /><span className={c('hint')}>مشاهده · ویرایش و یادداشت</span></th>
          <th>پرونده‌های تسهیلات<br /><span className={c('hint')}>مشاهده · ویرایش و یادداشت</span></th>
        </tr></thead>
        <tbody>
          {teams.map((t) => {
            const ms = docs.teams.experts.filter((e) => e.teamId === t.id);
            const allView = (k: 'customers' | 'loan_files') => (
              <select className={c('btn lk sel')} value="" aria-label={`مشاهده یکسان برای همه‌ی ${t.name}`} onChange={(e) => { const v = e.target.value as Level; if (v) upd((d) => { for (const m of ms) { const cur = pol(m.id); const wk = k === 'customers' ? 'customers_write' : 'loan_files_write'; d.policies[m.id] = { ...cur, [k]: v, [wk]: capWriteLevel(v, cur[wk]) }; } }, ms.length); }}>
                <option value="">مشاهده یکسان برای همه‌ی تیم…</option>{LV.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            );
            const allWrite = (k: 'customers' | 'loan_files') => (
              <select className={c('btn lk sel')} value="" aria-label={`ویرایش یکسان برای همه‌ی ${t.name}`} onChange={(e) => { const v = e.target.value as WriteLevel; if (v) upd((d) => { for (const m of ms) { const cur = pol(m.id); const wk = k === 'customers' ? 'customers_write' : 'loan_files_write'; d.policies[m.id] = { ...cur, [wk]: capWriteLevel(cur[k], v) }; } }, ms.length); }}>
                <option value="">ویرایش یکسان برای همه‌ی تیم…</option>{WV.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            );
            return [
              <tr key={t.id} className={c('team')}><td>{t.name} <span className={c('hint')}>{fa(ms.length)} کارشناس</span></td>
                <td><div style={{ display: 'grid', gap: 6 }}><span><I n="copy" />{allView('customers')}</span><span><I n="copy" />{allWrite('customers')}</span></div></td>
                <td><div style={{ display: 'grid', gap: 6 }}><span><I n="copy" />{allView('loan_files')}</span><span><I n="copy" />{allWrite('loan_files')}</span></div></td></tr>,
              ...ms.map((e) => {
                const p = pol(e.id); const s = saved[e.id];
                const dirty = !s || s.customers !== p.customers || s.loan_files !== p.loan_files
                  || capWriteLevel(s.customers, s.customers_write) !== p.customers_write
                  || capWriteLevel(s.loan_files, s.loan_files_write) !== p.loan_files_write;
                return (
                  <tr key={e.id}>
                    <td className={c('nm')}><b>{e.displayName}</b> {e.role === 'lead' ? <span className={c('hint')}>سرپرست</span> : null} {dirty && st.docs.access.policies[e.id] ? <Chip k="g">تغییر ذخیره‌نشده</Chip> : null}</td>
                    <td>
                      <div style={{ display: 'grid', gap: 6 }}>
                        <Seg label={`مشاهده مشتریان ${e.displayName}`} lockFirst value={p.customers} options={LV} onChange={(v) => setView(e.id, 'customers', v)} />
                        <Seg label={`ویرایش و یادداشت مشتریان ${e.displayName}`} value={p.customers_write} options={writeOpts(p.customers)} onChange={(v) => setWrite(e.id, 'customers_write', v)} />
                      </div>
                    </td>
                    <td>
                      <div style={{ display: 'grid', gap: 6 }}>
                        <Seg label={`مشاهده پرونده‌های ${e.displayName}`} lockFirst value={p.loan_files} options={LV} onChange={(v) => setView(e.id, 'loan_files', v)} />
                        <Seg label={`ویرایش و یادداشت پرونده‌های ${e.displayName}`} value={p.loan_files_write} options={writeOpts(p.loan_files)} onChange={(v) => setWrite(e.id, 'loan_files_write', v)} />
                      </div>
                    </td>
                  </tr>
                );
              }),
            ];
          })}
        </tbody>
      </table>
      <p className={c('hint')} style={{ marginTop: 8 }}>کارشناس تازه با مشاهده و ویرایش «فقط خودش» شروع می‌کند (اگر ویرایش در سند نباشد همان رفتار فعلی است). مدیر فروش و ادمین همیشه همهٔ پرونده‌ها را می‌بینند و ویرایش می‌کنند.</p>
    </>
  );
}
