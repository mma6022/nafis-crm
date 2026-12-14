// بخش ۳ — دسترسی کارشناس‌ها (§3.2). مشاهده، محدودهٔ نوشتن و سطح (فقط خواندن / نوشتن / ویرایش) جدا هستند؛ هیچ‌کدام از مشاهده بیشتر نمی‌شود.
import type { SectionProps } from '../SalesManagerConsolePage';
import type { AccessDoc, AccessLevel, AccessPolicy, Level, TeammateAction, WriteLevel } from '../api';
import { allowedWriteLevels, capWriteLevel, effectiveAccessLevel, reachCoversOthers, TEAMMATE_ACTIONS } from '../api';
import { c, clone, fa, Chip, Seg } from '../ui';
const Mixed = () => <span className={c('mixed')} data-testid="seg-mixed">متفاوت</span>;

const LV: [Level, string][] = [['locked', 'قفل'], ['own', 'فقط خودش'], ['team', 'تیمش'], ['all', 'همه']];
const WV: [WriteLevel, string][] = [['none', 'هیچ‌کدام'], ['own', 'فقط خودش'], ['team', 'تیمش'], ['all', 'همه']];
const AV: [AccessLevel, string][] = [['read', 'فقط خواندن'], ['write', 'نوشتن'], ['edit', 'ویرایش']];
const AV_HINT: Record<AccessLevel, string> = {
  read: 'فقط می‌بیند. انتخابش «نوشتن روی» را به «فقط خودش» برمی‌گرداند.',
  write: 'یادداشت، ثبت تماس، یادآور و پیام اضافه می‌کند؛ چیزی را ویرایش نمی‌کند.',
  edit: 'علاوه بر نوشتن، مشخصات، وضعیت و مدارک را هم عوض می‌کند.',
};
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
  // r2: ticks need «نوشتن روی» تیمش/همه on customers or loan files (server: smcTicksCoverCustomer).
  return out;
}
const onActs = (p: AccessPolicy): TeammateAction[] => TEAMMATE_ACTIONS.map(([k]) => k).filter((k) => p.actions?.[k] === true);
const sameActs = (a: AccessPolicy | null | undefined, b: AccessPolicy) => (a ? onActs(a).join(',') : '') === onActs(b).join(',');
const withAct = (p: AccessPolicy, k: TeammateAction, on: boolean): AccessPolicy => {
  const acts = { ...(p.actions ?? {}) }; if (on) acts[k] = true; else delete acts[k];
  const out: AccessPolicy = { ...p }; if (Object.keys(acts).length) out.actions = acts; else delete out.actions;
  return out;
};
const ACTS_TITLE = 'کار روی مشتری‌های دیگران';
const ACTS_WHO = 'دیگران یعنی مشتری‌هایی که در دامنهٔ «نوشتن روی» این کارشناس هستند (تیمش یا همه) و مال خودش نیستند.';
const ACTS_NEED = 'اول سطح را «نوشتن» یا «ویرایش» کنید';
/** r2: ticks can apply only while «نوشتن روی» covers others (team|all) on customers or loan files. */
const ticksUsable = (p: AccessPolicy): boolean => reachCoversOthers(p.customers_write ?? 'own') || reachCoversOthers(p.loan_files_write ?? 'own');
/** «کار روی مشتری‌های دیگران»: one tick per action (t1163u). The group title + «دیگران» line show at every width (r2). */
function ActTicks({ label, value, onToggle, disabled, mixedKeys, onAll, onNone, state }: { label: string; value: TeammateAction[]; onToggle: (k: TeammateAction, on: boolean) => void; disabled?: boolean; mixedKeys?: TeammateAction[]; onAll?: () => void; onNone?: () => void; state?: string }) {
  return (
    <div className={c('actg', disabled && 'off')} data-testid="smc-actg">
      <b className={c('actg-t')}>{ACTS_TITLE}</b>
      <span className={c('acc-note')}>{ACTS_WHO}</span>
      {onAll && onNone ? <span className={c('actg-b')}>
        <button type="button" className={c('btn', 'sm')} disabled={disabled} onClick={onAll} aria-label={`همهٔ کارها — ${label}`}>همه</button>
        <button type="button" className={c('btn', 'sm')} disabled={disabled} onClick={onNone} aria-label={`هیچ‌کدام از کارها — ${label}`}>هیچ‌کدام</button>
      </span> : null}
    <div className={c('acts')} role="group" aria-label={label} data-testid="smc-acts">
      {TEAMMATE_ACTIONS.map(([k, t, hint]) => {
        const on = value.includes(k); const mixed = !on && !!mixedKeys?.includes(k);
        return (
          <label key={k} className={c('pick', 'act', on && 'on', mixed && 'mx', disabled && 'off')} title={hint}>
            <input type="checkbox" checked={on} disabled={disabled} aria-label={`${t} — ${label}`}
              ref={(el) => { if (el) el.indeterminate = mixed; }} onChange={(e) => onToggle(k, e.target.checked)} />
            <span>{t}</span>
          </label>
        );
      })}
    </div>
      {state ? <span className={c('acc-note')} data-testid="smc-acts-state">{state}</span> : null}
      {disabled ? <span className={c('acc-note', 'actg-sub')} data-testid="smc-acts-kept">تیک‌ها ذخیره می‌مانند ولی فعلاً اثری ندارند</span> : null}
    </div>
  );
}

export function AccessSection({ st, doc, docs, set, toast }: SectionProps<'access'>) {
  const saved = st.docs.access.policies;
  const pol = (id: string): AccessPolicy => {
    const p = doc.policies[id] ?? { customers: 'own' as Level, loan_files: 'own' as Level };
    // «فقط خواندن» روی دامنهٔ تیمش/همه همان «فقط خودش» است؛ همان‌جا یکی می‌شود تا ذخیره هم همین باشد.
    const flat = (k: Res) => { const r = capWriteLevel(p[k], p[WK(k)]); return reachCoversOthers(r) && p[LK(k)] === 'read' ? ('own' as WriteLevel) : r; };
    const cw = flat('customers'), lw = flat('loan_files');
    const out: AccessPolicy = { ...p, customers_write: cw, loan_files_write: lw };
    if (reachCoversOthers(cw)) out.customers_level = effectiveAccessLevel(cw, p.customers_level); else delete out.customers_level;
    if (reachCoversOthers(lw)) out.loan_files_level = effectiveAccessLevel(lw, p.loan_files_level); else delete out.loan_files_level;
    return out;
  };
  const upd = (fn: (d: AccessDoc) => void, n = 1) => { const d = clone(doc); fn(d); set(d, n); };
  const setView = (id: string, k: Res, v: Level) => upd((d) => { const cur = pol(id); d.policies[id] = fix(cur, { ...cur, [k]: v }); });
  const setWrite = (id: string, k: Res, v: WriteLevel) => upd((d) => { const cur = pol(id); d.policies[id] = fix(cur, { ...cur, [WK(k)]: capWriteLevel(cur[k], v) }); });
  const setAct = (id: string, k: TeammateAction, on: boolean) => upd((d) => { d.policies[id] = withAct(pol(id), k, on); });
  const setLevel = (id: string, k: Res, v: AccessLevel) => upd((d) => {
    const cur = pol(id);
    if (v === 'read') { const nx: AccessPolicy = { ...cur, [WK(k)]: 'own' }; delete nx[LK(k)]; d.policies[id] = nx; } // فقط خواندن = نوشتن روی «فقط خودش»
    else d.policies[id] = { ...cur, [LK(k)]: v };
  });
  const same = <T,>(xs: T[]): T | null => (xs.length && xs.every((x) => x === xs[0]) ? xs[0] : null);
  const GROUP_FA: Record<Res, string> = { customers: 'لیست مشتریان', loan_files: 'پرونده‌های تسهیلات' };
  const plural = (n: number) => `${fa(n)} کارشناس`;
  const done = (n: number, skipped: number, why: string) => toast?.(`برای ${plural(n)} اعمال شد${skipped ? `؛ ${fa(skipped)} نفر شامل نشد (${why})` : ''}`);
  const teams = docs.teams.teams.filter((t) => !t.deleted);
  return (
    <>
      <div className={c('row1')}><span className={c('hint')}>«مشاهده»: کدام پرونده‌ها را می‌بیند. «نوشتن روی»: روی پرونده‌های چه کسانی کار می‌کند. «سطح»: روی پرونده‌های دیگران فقط بخواند، بنویسد یا ویرایش کند.{' '}
        <details className={c('acc-more')}><summary>بیشتر</summary>«هیچ‌کدام» یعنی حتی پروندهٔ خودش را هم فقط می‌بیند؛ «نوشتن روی» از «مشاهده» بیشتر نمی‌شود. سطح فقط وقتی «نوشتن روی» روی «تیمش» یا «همه» باشد معنا دارد: <b>فقط خواندن</b> همان «فقط خودش» است، <b>نوشتن</b> یعنی یادداشت، ثبت تماس، یادآور و پیام، و <b>ویرایش</b> یعنی علاوه بر نوشتن، مشخصات، وضعیت و مدارک را هم عوض می‌کند. «قفل» یعنی صفحه‌ی لیست برایش باز نمی‌شود؛ کارهای صف خودش همچنان باز می‌شوند. <b>کار روی مشتری‌های دیگران</b>: هر تیک فقط همان کار را روی مشتری‌هایی که می‌بیند ولی مال خودش نیستند باز می‌کند (ستاره، اولویت، ویرایش، قرارداد، یادداشت و تماس، یادآور، پیام، پرونده‌ی تسهیلات)؛ مشتری جابه‌جا نمی‌شود.</details></span></div>
      <table className={c('tbl')} style={{ marginTop: 8 }}>
        <thead><tr>
          <th>کارشناس</th>
          <th>لیست مشتریان</th>
          <th>پرونده‌های تسهیلات</th>
          <th>کار روی مشتری‌های دیگران</th>
        </tr></thead>
        <tbody>
          {teams.map((t) => {
            const ms = docs.teams.experts.filter((e) => e.teamId === t.id);
            const bulk = (k: Res, noun: string) => {
              const pols = ms.map((m) => pol(m.id));
              const vView = same(pols.map((p) => p[k]));
              const vWrite = same(pols.map((p) => p[WK(k)]!));
              const cov = pols.filter((p) => reachCoversOthers(p[WK(k)]!));
              const vLevel = same(cov.map((p) => effectiveAccessLevel(p[WK(k)]!, p[LK(k)])));
              const skipLvl = ms.length - cov.length;
              return (
                <div style={{ display: 'grid', gap: 8 }}>
                  <div className={c('acc')}><span className={c('cap')}>مشاهده{vView === null && ms.length > 1 ? <Mixed /> : null}</span><div className={c('acc-row')}>
                    <Seg label={`مشاهده یکسان برای همه‌ی ${t.name}`} lockFirst value={vView} options={LV}
                      onChange={(v) => { upd((d) => { for (const m of ms) { const cur = pol(m.id); d.policies[m.id] = fix(cur, { ...cur, [k]: v }); } }, ms.length); done(ms.length, 0, ''); }} /></div></div>
                  <div className={c('acc')}><span className={c('cap')}>نوشتن روی{vWrite === null && ms.length > 1 ? <Mixed /> : null}</span><div className={c('acc-row')}>
                    <Seg label={`نوشتن یکسان برای همه‌ی ${t.name}`} value={vWrite} options={WV}
                      onChange={(v) => { let skipped = 0; upd((d) => { for (const m of ms) { const cur = pol(m.id); const got = capWriteLevel(cur[k], v); if (got !== v) skipped++; d.policies[m.id] = fix(cur, { ...cur, [WK(k)]: got }); } }, ms.length); done(ms.length - skipped, skipped, 'مشاهده‌شان کمتر از این است'); }} /></div></div>
                  <div className={c('acc')}><span className={c('cap')}>سطح روی {noun} دیگران{vLevel === null && cov.length > 1 ? <Mixed /> : null}</span><div className={c('acc-row')}>
                    <Seg label={`سطح یکسان برای همه‌ی ${t.name}`} disabled={!cov.length} value={vLevel} options={AV}
                      onChange={(v) => { upd((d) => { for (const m of ms) { const cur = pol(m.id); if (!reachCoversOthers(cur[WK(k)]!)) continue; if (v === 'read') { const nx: AccessPolicy = { ...cur, [WK(k)]: 'own' }; delete nx[LK(k)]; d.policies[m.id] = nx; } else d.policies[m.id] = { ...cur, [LK(k)]: v }; } }, cov.length); done(cov.length, skipLvl, 'دامنه‌اش «فقط خودش» است'); }} /></div>
                    <span className={c('acc-note')}>{!cov.length ? 'اول دامنه را تیمش یا همه کنید' : skipLvl ? `${fa(skipLvl)} نفر دامنه‌اش «فقط خودش» است و شامل نمی‌شود.` : 'برای همه‌ی کارشناس‌های این تیم'}</span></div>
                </div>
              );
            };
            return [
              <tr key={t.id} className={c('team')}><td><b className={c('tname')}>{t.name}</b><span className={c('tcnt')}>{fa(ms.length)} کارشناس</span><span className={c('hint')} style={{ display: 'block', fontWeight: 600 }}>یکسان برای همه‌ی تیم</span></td>
                <td><b className={c('grp')}>{GROUP_FA.customers}</b>{bulk('customers', 'مشتریان')}</td>
                <td><b className={c('grp')}>{GROUP_FA.loan_files}</b>{bulk('loan_files', 'پرونده‌های')}</td>
                <td>{(() => {
                  const can = ms.filter((m) => ticksUsable(pol(m.id)));
                  const all = TEAMMATE_ACTIONS.map(([k]) => k).filter((k) => can.length > 0 && can.every((m) => pol(m.id).actions?.[k] === true));
                  const some = TEAMMATE_ACTIONS.map(([k]) => k).filter((k) => !all.includes(k) && can.some((m) => pol(m.id).actions?.[k] === true));
                  const setAll = (on: boolean) => { upd((d) => { for (const m of can) { let p = pol(m.id); for (const [k] of TEAMMATE_ACTIONS) p = withAct(p, k, on); d.policies[m.id] = p; } }, can.length); done(can.length, ms.length - can.length, 'سطحشان «فقط خواندن» است'); };
                  return <ActTicks label={`یکسان برای همه‌ی ${t.name}`} value={all} mixedKeys={some} disabled={!can.length}
                      onAll={() => setAll(true)} onNone={() => setAll(false)}
                      state={!can.length ? ACTS_NEED : 'هر تیک فقط همان کار را باز می‌کند.'}
                      onToggle={(k, on) => { upd((d) => { for (const m of can) d.policies[m.id] = withAct(pol(m.id), k, on); }, can.length); done(can.length, ms.length - can.length, 'سطحشان «فقط خواندن» است'); }} />;
                })()}</td></tr>,
              ...ms.map((e) => {
                const p = pol(e.id); const s = saved[e.id];
                const sp = s ? { ...s, customers_write: capWriteLevel(s.customers, s.customers_write), loan_files_write: capWriteLevel(s.loan_files, s.loan_files_write) } : null;
                const dirty = !sp || sp.customers !== p.customers || sp.loan_files !== p.loan_files
                  || sp.customers_write !== p.customers_write || sp.loan_files_write !== p.loan_files_write
                  || effectiveAccessLevel(sp.customers_write, sp.customers_level) !== effectiveAccessLevel(p.customers_write!, p.customers_level)
                  || effectiveAccessLevel(sp.loan_files_write, sp.loan_files_level) !== effectiveAccessLevel(p.loan_files_write!, p.loan_files_level)
                  || !sameActs(s, p);
                const cell = (k: Res, noun: string, viewLabel: string) => {
                  const reach = p[WK(k)]!; const on = reachCoversOthers(reach); const lv = effectiveAccessLevel(reach, p[LK(k)]);
                  return (
                    <div style={{ display: 'grid', gap: 8 }}>
                      <div className={c('acc')}><span className={c('cap')}>مشاهده</span><Seg label={`${viewLabel} ${e.displayName}`} lockFirst value={p[k]} options={LV} onChange={(v) => setView(e.id, k, v)} /></div>
                      <div className={c('acc')}><span className={c('cap')}>نوشتن روی</span><Seg label={`نوشتن روی ${noun} ${e.displayName}`} value={reach} options={WV} disabledOptions={WV.map(([v]) => v).filter((v) => !allowedWriteLevels(p[k]).includes(v))} onChange={(v) => setWrite(e.id, k, v)} /></div>
                      <div className={c('acc')}><span className={c('cap')}>سطح روی {noun} دیگران</span>
                        <Seg label={`سطح ${e.displayName} روی ${noun} دیگران`} disabled={!on} value={lv} options={AV} onChange={(v) => setLevel(e.id, k, v)} />
                        <span className={c('acc-note')}>{on ? AV_HINT[lv] : 'اول دامنه را تیمش یا همه کنید'}</span></div>
                    </div>
                  );
                };
                return (
                  <tr key={e.id}>
                    <td className={c('nm')}><b>{e.displayName}</b> {e.role === 'lead' ? <span className={c('hint')}>سرپرست</span> : null} {dirty && st.docs.access.policies[e.id] ? <Chip k="g">تغییر ذخیره‌نشده</Chip> : null}</td>
                    <td><b className={c('grp')}>{GROUP_FA.customers}</b>{cell('customers', 'مشتریان', 'مشاهده مشتریان')}</td>
                    <td><b className={c('grp')}>{GROUP_FA.loan_files}</b>{cell('loan_files', 'پرونده‌های', 'مشاهده پرونده‌های')}</td>
                    <td>
                      <ActTicks label={`کار ${e.displayName} روی مشتری‌های دیگران`} value={onActs(p)} disabled={!ticksUsable(p)} onToggle={(k, on) => setAct(e.id, k, on)}
                        onAll={() => upd((d) => { let q = pol(e.id); for (const [k] of TEAMMATE_ACTIONS) q = withAct(q, k, true); d.policies[e.id] = q; })}
                        onNone={() => upd((d) => { const q: AccessPolicy = { ...pol(e.id) }; delete q.actions; d.policies[e.id] = q; })}
                        state={!ticksUsable(p) ? ACTS_NEED : onActs(p).length ? `${fa(onActs(p).length)} کار روشن` : 'همه خاموش'} /></td>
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
