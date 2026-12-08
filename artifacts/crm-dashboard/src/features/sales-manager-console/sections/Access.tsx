// بخش ۳ — دسترسی کارشناس‌ها (§3.2). مشاهده، محدودهٔ نوشتن و سطح (فقط خواندن / نوشتن / ویرایش) جدا هستند؛ هیچ‌کدام از مشاهده بیشتر نمی‌شود.
import type { SectionProps } from '../SalesManagerConsolePage';
import type { AccessDoc, AccessLevel, AccessPolicy, Level, WriteLevel } from '../api';
import { allowedWriteLevels, capWriteLevel, effectiveAccessLevel, reachCoversOthers } from '../api';
import { c, clone, fa, I, Chip, Seg } from '../ui';

const LV: [Level, string][] = [['locked', 'قفل'], ['own', 'فقط خودش'], ['team', 'تیمش'], ['all', 'همه']];
const WV: [WriteLevel, string][] = [['none', 'فقط مشاهده'], ['own', 'فقط خودش'], ['team', 'تیمش'], ['all', 'همه']];
const AV: [AccessLevel, string][] = [['read', 'فقط خواندن'], ['write', 'نوشتن'], ['edit', 'ویرایش']];
const AV_HINT: Record<AccessLevel, string> = {
  read: 'می‌بیند؛ چیزی ثبت یا عوض نمی‌کند.',
  write: 'یادداشت، ثبت تماس، یادآور و پیام اضافه می‌کند؛ چیزی را ویرایش نمی‌کند.',
  edit: 'علاوه بر نوشتن، مشخصات، وضعیت و مدارک را هم عوض می‌کند.',
};
const writeOpts = (view: Level): [WriteLevel, string][] => WV.filter(([v]) => allowedWriteLevels(view).includes(v));
type Res = 'customers' | 'loan_files';
const WK = (k: Res) => (k === 'customers' ? 'customers_write' : 'loan_files_write') as 'customers_write' | 'loan_files_write';
const LK = (k: Res) => (k === 'customers' ? 'customers_level' : 'loan_files_level') as 'customers_level' | 'loan_files_level';

/** Fills the write reach and the level after any change: a level exists only while the reach covers others; a reach newly widened to team|all starts at «نوشتن» (never silently «ویرایش»). */
function fix(prev: AccessPolicy, next: AccessPolicy): AccessPolicy {
  const out: AccessPolicy = { ...next };
  for (const k of ['customers', 'loan_files'] as Res[]) {
    const reachN = capWriteLevel(next[k], next[WK(k)]);
    const reachP = capWriteLevel(prev[k], prev[WK(k)]);
    out[WK(k)] = reachN;
    if (reachCoversOthers(reachN)) out[LK(k)] = reachCoversOthers(reachP) ? effectiveAccessLevel(reachP, prev[LK(k)]) : 'write';
    else delete out[LK(k)];
  }
  return out;
}

export function AccessSection({ st, doc, docs, set }: SectionProps<'access'>) {
  const saved = st.docs.access.policies;
  const pol = (id: string): AccessPolicy => {
    const p = doc.policies[id] ?? { customers: 'own' as Level, loan_files: 'own' as Level };
    const cw = capWriteLevel(p.customers, p.customers_write), lw = capWriteLevel(p.loan_files, p.loan_files_write);
    const out: AccessPolicy = { ...p, customers_write: cw, loan_files_write: lw };
    if (reachCoversOthers(cw)) out.customers_level = effectiveAccessLevel(cw, p.customers_level); else delete out.customers_level;
    if (reachCoversOthers(lw)) out.loan_files_level = effectiveAccessLevel(lw, p.loan_files_level); else delete out.loan_files_level;
    return out;
  };
  const upd = (fn: (d: AccessDoc) => void, n = 1) => { const d = clone(doc); fn(d); set(d, n); };
  const setView = (id: string, k: Res, v: Level) => upd((d) => { const cur = pol(id); d.policies[id] = fix(cur, { ...cur, [k]: v }); });
  const setWrite = (id: string, k: Res, v: WriteLevel) => upd((d) => { const cur = pol(id); d.policies[id] = fix(cur, { ...cur, [WK(k)]: capWriteLevel(cur[k], v) }); });
  const setLevel = (id: string, k: Res, v: AccessLevel) => upd((d) => { const cur = pol(id); d.policies[id] = { ...cur, [LK(k)]: v }; });
  const teams = docs.teams.teams.filter((t) => !t.deleted);
  return (
    <>
      <div className={c('row1')}><span className={c('hint')}>«مشاهده» مشخص می‌کند کدام پرونده‌ها را می‌بیند. «نوشتن روی» مشخص می‌کند روی پرونده‌های چه کسانی کار می‌کند و از مشاهده بیشتر نمی‌شود؛ «فقط مشاهده» یعنی حتی پروندهٔ خودش را هم فقط می‌بیند. «سطح روی پرونده‌های دیگران» وقتی «تیمش» یا «همه» انتخاب شده، تعیین می‌کند چه کاری بتواند بکند: <b>فقط خواندن</b> (فقط می‌بیند)، <b>نوشتن</b> (یادداشت، ثبت تماس، یادآور و پیام اضافه می‌کند) یا <b>ویرایش</b> (علاوه بر نوشتن، مشخصات و وضعیت و مدارک را هم عوض می‌کند). «قفل» یعنی صفحه‌ی لیست برایش باز نمی‌شود؛ کارهای صف خودش همچنان باز می‌شوند.</span></div>
      <table className={c('tbl')} style={{ marginTop: 8 }}>
        <thead><tr>
          <th>کارشناس</th>
          <th>لیست مشتریان<br /><span className={c('hint')}>مشاهده · نوشتن روی · سطح روی پرونده‌های دیگران</span></th>
          <th>پرونده‌های تسهیلات<br /><span className={c('hint')}>مشاهده · نوشتن روی · سطح روی پرونده‌های دیگران</span></th>
        </tr></thead>
        <tbody>
          {teams.map((t) => {
            const ms = docs.teams.experts.filter((e) => e.teamId === t.id);
            const allView = (k: Res) => (
              <select className={c('btn lk sel')} value="" aria-label={`مشاهده یکسان برای همه‌ی ${t.name}`} onChange={(e) => { const v = e.target.value as Level; if (v) upd((d) => { for (const m of ms) { const cur = pol(m.id); d.policies[m.id] = fix(cur, { ...cur, [k]: v }); } }, ms.length); }}>
                <option value="">مشاهده یکسان برای همه‌ی تیم…</option>{LV.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            );
            const allWrite = (k: Res) => (
              <select className={c('btn lk sel')} value="" aria-label={`نوشتن یکسان برای همه‌ی ${t.name}`} onChange={(e) => { const v = e.target.value as WriteLevel; if (v) upd((d) => { for (const m of ms) { const cur = pol(m.id); d.policies[m.id] = fix(cur, { ...cur, [WK(k)]: capWriteLevel(cur[k], v) }); } }, ms.length); }}>
                <option value="">نوشتن یکسان برای همه‌ی تیم…</option>{WV.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            );
            const allLevel = (k: Res) => (
              <select className={c('btn lk sel')} value="" aria-label={`سطح یکسان برای همه‌ی ${t.name}`} onChange={(e) => { const v = e.target.value as AccessLevel; if (v) upd((d) => { for (const m of ms) { const cur = pol(m.id); if (reachCoversOthers(cur[WK(k)]!)) d.policies[m.id] = { ...cur, [LK(k)]: v }; } }, ms.length); }}>
                <option value="">سطح یکسان (فقط کسانی که «تیمش/همه» دارند)…</option>{AV.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
              </select>
            );
            return [
              <tr key={t.id} className={c('team')}><td>{t.name} <span className={c('hint')}>{fa(ms.length)} کارشناس</span></td>
                <td><div style={{ display: 'grid', gap: 6 }}><span><I n="copy" />{allView('customers')}</span><span><I n="copy" />{allWrite('customers')}</span><span><I n="copy" />{allLevel('customers')}</span></div></td>
                <td><div style={{ display: 'grid', gap: 6 }}><span><I n="copy" />{allView('loan_files')}</span><span><I n="copy" />{allWrite('loan_files')}</span><span><I n="copy" />{allLevel('loan_files')}</span></div></td></tr>,
              ...ms.map((e) => {
                const p = pol(e.id); const s = saved[e.id];
                const sp = s ? { ...s, customers_write: capWriteLevel(s.customers, s.customers_write), loan_files_write: capWriteLevel(s.loan_files, s.loan_files_write) } : null;
                const dirty = !sp || sp.customers !== p.customers || sp.loan_files !== p.loan_files
                  || sp.customers_write !== p.customers_write || sp.loan_files_write !== p.loan_files_write
                  || effectiveAccessLevel(sp.customers_write, sp.customers_level) !== effectiveAccessLevel(p.customers_write!, p.customers_level)
                  || effectiveAccessLevel(sp.loan_files_write, sp.loan_files_level) !== effectiveAccessLevel(p.loan_files_write!, p.loan_files_level);
                const cell = (k: Res, noun: string, viewLabel: string) => {
                  const reach = p[WK(k)]!; const on = reachCoversOthers(reach); const lv = effectiveAccessLevel(reach, p[LK(k)]);
                  return (
                    <div style={{ display: 'grid', gap: 8 }}>
                      <div className={c('acc')}><span className={c('cap')}>مشاهده</span><Seg label={`${viewLabel} ${e.displayName}`} lockFirst value={p[k]} options={LV} onChange={(v) => setView(e.id, k, v)} /></div>
                      <div className={c('acc')}><span className={c('cap')}>نوشتن روی</span><Seg label={`نوشتن روی ${noun} ${e.displayName}`} value={reach} options={writeOpts(p[k])} onChange={(v) => setWrite(e.id, k, v)} /></div>
                      <div className={c('acc')}><span className={c('cap')}>سطح روی {noun} دیگران</span>
                        <Seg label={`سطح ${e.displayName} روی ${noun} دیگران`} disabled={!on} value={lv} options={AV} onChange={(v) => setLevel(e.id, k, v)} />
                        <span className={c('acc-note')}>{on ? AV_HINT[lv] : 'با «تیمش» یا «همه» در «نوشتن روی» فعال می‌شود؛ تا آن موقع فقط می‌بیند.'}</span></div>
                    </div>
                  );
                };
                return (
                  <tr key={e.id}>
                    <td className={c('nm')}><b>{e.displayName}</b> {e.role === 'lead' ? <span className={c('hint')}>سرپرست</span> : null} {dirty && st.docs.access.policies[e.id] ? <Chip k="g">تغییر ذخیره‌نشده</Chip> : null}</td>
                    <td>{cell('customers', 'مشتریان', 'مشاهده مشتریان')}</td>
                    <td>{cell('loan_files', 'پرونده‌های', 'مشاهده پرونده‌های')}</td>
                  </tr>
                );
              }),
            ];
          })}
        </tbody>
      </table>
      <p className={c('hint')} style={{ marginTop: 8 }}>کارشناس تازه با مشاهده و نوشتن «فقط خودش» شروع می‌کند. هر کس که پیش‌تر «تیمش/همه» داشته، همان‌طور که تا حالا کار می‌کرد روی «ویرایش» می‌ماند و چیزی عوض نمی‌شود تا تو سطح را عوض کنی. وقتی «نوشتن روی» را به «تیمش/همه» می‌بری، سطح از «نوشتن» شروع می‌شود. مدیر فروش و ادمین همیشه همهٔ پرونده‌ها را می‌بینند و ویرایش می‌کنند.</p>
    </>
  );
}
