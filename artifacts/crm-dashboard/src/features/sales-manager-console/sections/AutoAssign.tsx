// t1172 «ارسال خودکار مشتری» (Mohammad t1172u) — admin only; shown only while flag.auto_assign_rules_v1 is ON (/sales-admin/me → autoAssign).
// Live writes (no draft): the global switch, each rule (wizard), on/off, order and delete. The server audits every change.
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { smcApi, type ApiError } from '../api';
import { c, fa, I, Chip, Pick, Seg, Tgl } from '../ui';
import { CustomerIdBadge } from '@/components/customer/CustomerName';
import './autoassign.css';

type Ev = 'new_customer' | 'priority_1' | 'priority_down';
type Target = { kind: 'expert'; salespersonId: number } | { kind: 'team'; teamId: number; mode: 'priority_owner' | 'round_robin' } | { kind: 'keep' };
type Rule = { id: number; name: string; enabled: boolean; sortOrder: number; events: Ev[]; priorities: string[]; fromTeamIds: number[]; fromSalespersonIds: number[];
  regSources: string[]; creditRanks: string[]; target: Target; sentence: string; targetFa: string };
type Opt<T = string> = { value: T; label: string };
export type AaState = {
  flag: boolean; global: { enabled: boolean; updatedAt: string | null };
  rules: Rule[];
  options: { events: Opt<Ev>[]; priorities: Opt[]; creditRanks: Opt[]; regSources: Opt[]; experts: { salespersonId: number; name: string; teamId: number | null }[];
    teams: { id: number; name: string; enabled: boolean; memberIds: number[] }[] };
  log: { id: number; at: string; customerId: number | null; customerName: string; eventFa: string; outcome: string; outcomeFa: string; ruleName: string | null; from: string | null; to: string | null }[];
  adminLog: { id: number; at: string; who: string; summary: string }[];
};
export const useAutoAssign = (on: boolean) => useQuery({ queryKey: ['smc-aa'], enabled: on, retry: false, queryFn: () => smcApi<AaState>('/auto-assign') });
const when = (iso: string | null) => {
  if (!iso) return '';
  try { return new Intl.DateTimeFormat('fa-IR', { timeZone: 'Asia/Tehran', day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' }).format(new Date(iso)); } catch { return ''; }
};
export const aaSum = (s: AaState | undefined) => s ? `${s.global.enabled ? 'روشن' : 'خاموش'}؛ ${fa(s.rules.filter((r) => r.enabled).length)} قانون روشن از ${fa(s.rules.length)}` : '';

type Draft = { id: number | null; name: string; enabled: boolean; events: Ev[]; priorities: string[]; fromTeamIds: number[]; fromSalespersonIds: number[];
  regSources: string[]; creditRanks: string[]; target: Target | null };
const EMPTY: Draft = { id: null, name: '', enabled: true, events: ['priority_1'], priorities: [], fromTeamIds: [], fromSalespersonIds: [], regSources: [], creditRanks: [], target: null };
const STEPS = ['اسم و زمان', 'اولویت و تیم', 'جزئیات بیشتر', 'مقصد', 'مرور و ذخیره'];
const tog = <T,>(a: T[], v: T) => (a.includes(v) ? a.filter((x) => x !== v) : [...a, v]);

export function AutoAssignSection({ onToast }: { onToast: (msg: string) => void }) {
  const q = useAutoAssign(true); const qc = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const [askOn, setAskOn] = useState(false);
  const [askDel, setAskDel] = useState<number | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  if (q.isLoading) return <p className={c('loading')}>در حال باز کردن…</p>;
  if (q.error || !q.data) return <p className={c('err')} role="alert">{(q.error as ApiError | null)?.status === 403 ? 'این بخش فقط برای ادمین است.' : 'ارسال خودکار باز نشد؛ دوباره تلاش کنید.'}</p>;
  const s = q.data;
  const run = async (key: string, path: string, method: 'PUT' | 'POST' | 'DELETE', body?: unknown) => {
    setBusy(key);
    try {
      const r = await smcApi<{ message?: string; state?: AaState }>(path, { method, body });
      if (r.state) qc.setQueryData(['smc-aa'], r.state); else await qc.invalidateQueries({ queryKey: ['smc-aa'] });
      onToast(r.message ?? 'ذخیره شد.'); return true;
    } catch (e) { onToast((e as ApiError).message); return false; } finally { setBusy(null); }
  };
  const move = (i: number, d: -1 | 1) => {
    const ids = s.rules.map((r) => r.id); const j = i + d; if (j < 0 || j >= ids.length) return;
    [ids[i], ids[j]] = [ids[j]!, ids[i]!];
    void run('order', '/auto-assign/order', 'PUT', { ids });
  };
  const on = s.global.enabled;
  return (
    <div className={c('aa')} data-testid="aa-root" data-global={on ? 'on' : 'off'}>
      <div className={c('aa-top', on ? 'on' : 'off')}>
        <div className={c('aa-topx')}>
          <span className={c('aa-badge')} role="status" data-testid="aa-global-badge"><I n={on ? 'play' : 'lock'} />ارسال خودکار مشتری</span>
          <p className={c('hint')}>{on
            ? 'قانون‌های روشن به ترتیب بررسی می‌شوند و اولین قانونی که به مشتری بخورد تصمیم می‌گیرد. اگر هیچ قانونی نخورد، مثل قبل از روشن کردن کلید عمل می‌شود.'
            : 'تا وقتی این کلید خاموش است، همه‌چیز مثل قبل کار می‌کند: «ارتقا به اولویت ۱» مشتری را به کارشناس پیگیری می‌سپارد و اولویت ۲ یا ۳ طبق قانون قبلی برمی‌گردد. قانون‌ها فقط وقتی این کلید روشن باشد اعمال می‌شوند.'}</p>
        </div>
        {askOn
          ? <div className={c('row1')} role="alert">
              <b>{on ? 'خاموش شود؟ از همین لحظه قانون‌ها اعمال نمی‌شوند و همه‌چیز مثل قبل کار می‌کند.' : `روشن شود؟ ${fa(s.rules.filter((r) => r.enabled).length)} قانون روشن از همین لحظه اعمال می‌شود.`}</b>
              <button className={c('btn pri')} type="button" disabled={busy != null} data-testid="aa-global-yes" onClick={() => void run('global', '/auto-assign/global', 'PUT', { enabled: !on }).then(() => setAskOn(false))}>{on ? 'بله، خاموش کن' : 'بله، روشن کن'}</button>
              <button className={c('btn gh')} type="button" onClick={() => setAskOn(false)}>انصراف</button>
            </div>
          : <Tgl on={on} disabled={busy != null} onClick={() => setAskOn(true)} cls="aa-gtgl">ارسال خودکار</Tgl>}
      </div>

      <h3 className={c('h3')}>قانون‌ها <span className={c('hint')}>به ترتیب از بالا بررسی می‌شوند</span></h3>
      {s.rules.length === 0 ? <p className={c('hint')} data-testid="aa-empty">هنوز قانونی تعریف نشده. با «قانون تازه» مثلاً بگویید «اولویت ۱ تیم یک برود برای خانم قاسمی».</p> : null}
      <ol className={c('aa-list')}>
        {s.rules.map((r, i) => (
          <li key={r.id} className={c('aa-rule', !r.enabled && 'off')} data-testid={`aa-rule-${r.id}`}>
            <span className={c('aa-n')}>{fa(i + 1)}</span>
            <div className={c('aa-rx')}>
              <b>{r.name}</b>
              <p>{fa(r.sentence)}</p>
            </div>
            <div className={c('aa-ract')}>
              <Tgl on={r.enabled} disabled={busy != null} onClick={() => void run('en', `/auto-assign/rules/${r.id}/enabled`, 'PUT', { enabled: !r.enabled })}>{r.enabled ? 'روشن' : 'خاموش'}</Tgl>
              <button className={c('btn ic')} type="button" aria-label="بالاتر" disabled={i === 0 || busy != null} onClick={() => move(i, -1)}><I n="up" /></button>
              <button className={c('btn ic')} type="button" aria-label="پایین‌تر" disabled={i === s.rules.length - 1 || busy != null} onClick={() => move(i, 1)}><I n="down" /></button>
              <button className={c('btn ic')} type="button" aria-label="ویرایش" onClick={() => setDraft({ id: r.id, name: r.name, enabled: r.enabled, events: r.events, priorities: r.priorities, fromTeamIds: r.fromTeamIds, fromSalespersonIds: r.fromSalespersonIds, regSources: r.regSources, creditRanks: r.creditRanks, target: r.target })}><I n="edit" /></button>
              <button className={c('btn ic bad aa-del')} type="button" aria-label="حذف" data-testid={`aa-del-${r.id}`} onClick={() => setAskDel(r.id)}><I n="trash" /></button>
            </div>
          </li>
        ))}
      </ol>
      <div className={c('row1')}><button className={c('btn pri')} type="button" data-testid="aa-new" onClick={() => setDraft({ ...EMPTY })}><I n="plus" />قانون تازه</button></div>

      <h3 className={c('h3')}>آخرین ارسال‌های خودکار</h3>
      {s.log.length === 0 ? <p className={c('hint')}>هنوز موردی ثبت نشده.</p> : (
        <ul className={c('aa-log')} data-testid="aa-log">
          {s.log.slice(0, 10).map((l) => (
            <li key={l.id}><span className={c('aa-when')}>{when(l.at)}</span><b>{l.customerName}</b>{l.customerId != null ? <CustomerIdBadge id={l.customerId} /> : null}<span>{l.eventFa}</span>
              <Chip k={l.outcome === 'assigned' ? 'b' : 'lock'}>{l.outcomeFa}</Chip>
              <span className={c('hint')}>{l.outcome === 'assigned' ? `${l.from ?? '—'} ← ${l.to ?? '—'}` : (l.from ?? '')}{l.ruleName ? ` · ${l.ruleName}` : ''}</span></li>
          ))}
        </ul>
      )}
      {s.adminLog.length ? <p className={c('hint')} data-testid="aa-last">آخرین تغییر: {s.adminLog[0]!.summary} · {s.adminLog[0]!.who} · {when(s.adminLog[0]!.at)}</p> : null}
      {askDel != null && s.rules.some((r) => r.id === askDel) ? (() => { const dr = s.rules.find((r) => r.id === askDel)!; return (
        <div className={c('scrim')} onClick={(e) => { if (e.target === e.currentTarget && busy == null) setAskDel(null); }}>
          <div className={c('dlg aa-deldlg')} role="alertdialog" aria-modal="true" aria-labelledby="aa-del-t" data-testid="aa-delete-modal">
            <h3 id="aa-del-t">قانون «{dr.name}» حذف شود؟</h3>
            <p className={c('hint')}>این قانون دیگر بررسی نمی‌شود. مشتری‌هایی که قبلاً با آن جابه‌جا شده‌اند تغییر نمی‌کنند.</p>
            <div className={c('row1 aa-delact')}>
              <button className={c('btn gh')} type="button" onClick={() => setAskDel(null)}>انصراف</button>
              <button className={c('btn danger')} type="button" disabled={busy != null} data-testid="aa-delete-yes" onClick={() => void run('del', `/auto-assign/rules/${dr.id}`, 'DELETE').then(() => setAskDel(null))}><I n="trash" />حذف</button>
            </div>
          </div>
        </div>); })() : null}
      {draft ? <RuleWizard s={s} init={draft} busy={busy != null} onClose={() => setDraft(null)}
        onSave={async (d) => { const body = { ...d, target: d.target }; const ok = await run('save', d.id ? `/auto-assign/rules/${d.id}` : '/auto-assign/rules', d.id ? 'PUT' : 'POST', body); if (ok) setDraft(null); }} /> : null}
    </div>
  );
}

function RuleWizard({ s, init, busy, onClose, onSave }: { s: AaState; init: Draft; busy: boolean; onClose: () => void; onSave: (d: Draft) => Promise<void> }) {
  const [d, setD] = useState<Draft>(init);
  const [step, setStep] = useState(0);
  const [err, setErr] = useState<string | null>(null);
  const o = s.options;
  const set = (p: Partial<Draft>) => { setD((x) => ({ ...x, ...p })); setErr(null); };
  const check = (i: number): string | null => {
    if (i === 0 && !d.name.trim()) return 'برای قانون یک اسم کوتاه بنویسید.';
    if (i === 0 && !d.events.length) return 'حداقل یک «چه زمانی» را انتخاب کنید.';
    if (i === 3 && !d.target) return 'مقصد را انتخاب کنید.';
    if (i === 3 && d.target?.kind === 'expert' && !d.target.salespersonId) return 'کارشناس مقصد را انتخاب کنید.';
    if (i === 3 && d.target?.kind === 'team' && !d.target.teamId) return 'تیم مقصد را انتخاب کنید.';
    return null;
  };
  const next = () => { const e = check(step); if (e) { setErr(e); return; } setStep((x) => Math.min(STEPS.length - 1, x + 1)); };
  const nameOfSp = (sp: number) => o.experts.find((x) => x.salespersonId === sp)?.name ?? fa(sp);
  const nameOfTeam = (id: number) => o.teams.find((x) => x.id === id)?.name ?? fa(id);
  const lbl = (list: Opt[], v: string) => list.find((x) => x.value === v)?.label ?? v;
  const tgt = d.target;
  const tgtFa = !tgt ? '—' : tgt.kind === 'expert' ? nameOfSp(tgt.salespersonId) : tgt.kind === 'team' ? `${nameOfTeam(tgt.teamId)} (${tgt.mode === 'round_robin' ? 'نوبتی بین همه‌ی اعضا' : 'مسئول همان اولویت در تیم'})` : 'پیش کارشناس فعلی بماند';
  const any = 'همه';
  const covers = (a: string[], b: string[]) => a.length === 0 || (b.length > 0 && b.every((x) => a.includes(x)));
  const coversN = (a: number[], b: number[]) => a.length === 0 || (b.length > 0 && b.every((x) => a.includes(x)));
  const earlier = s.rules.filter((r, i) => r.enabled && r.id !== d.id && (d.id == null || i < s.rules.findIndex((x) => x.id === d.id)));
  const shadow = earlier.map((r) => ({ r, n: s.rules.findIndex((x) => x.id === r.id) + 1 })).find(({ r }) =>
    d.events.every((e) => r.events.includes(e)) && covers(r.priorities, d.priorities) && coversN(r.fromTeamIds, d.fromTeamIds)
    && coversN(r.fromSalespersonIds, d.fromSalespersonIds) && covers(r.regSources, d.regSources) && covers(r.creditRanks, d.creditRanks));
  return (
    <div className={c('scrim')} onClick={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div className={c('dlg aa-wiz')} role="dialog" aria-modal="true" aria-labelledby="aa-wiz-t" data-testid="aa-wizard" data-step={step + 1}>
        <h3 id="aa-wiz-t">{init.id ? 'ویرایش قانون ارسال خودکار' : 'قانون تازه‌ی ارسال خودکار'}</h3>
        <div className={c('aa-prog')} role="progressbar" aria-valuemin={1} aria-valuemax={STEPS.length} aria-valuenow={step + 1} aria-label={`مرحله‌ی ${fa(step + 1)} از ${fa(STEPS.length)}`}>
          {STEPS.map((t, i) => <span key={t} className={c('aa-ps', i === step && 'on', i < step && 'done')}><span className={c('aa-pn')}>{fa(i + 1)}</span><span className={c('aa-pt')}>{t}</span></span>)}
        </div>
        <div className={c('aa-cur')} aria-live="polite" data-testid="aa-cur-step">{STEPS[step]}</div>
        <div className={c('aa-body')}>
          {step === 0 ? <>
            <label className={c('aa-fld')}><span>اسم قانون</span>
              <input className={c('inp')} value={d.name} maxLength={60} placeholder="مثلاً: اولویت ۱ تیم یک به خانم قاسمی" onChange={(e) => set({ name: e.target.value })} data-testid="aa-name" /></label>
            <span className={c('aa-q')}>چه زمانی این قانون بررسی شود؟</span>
            <div className={c('aa-picks')}>{o.events.map((x) => <Pick key={x.value} on={d.events.includes(x.value)} onClick={() => set({ events: tog(d.events, x.value) })}>{x.label}</Pick>)}</div>
          </> : null}
          {step === 1 ? <>
            <span className={c('aa-q')}>اولویت مشتری <span className={c('hint')}>(هیچ‌کدام = {any})</span></span>
            <div className={c('aa-picks')}>{o.priorities.map((x) => <Pick key={x.value} on={d.priorities.includes(x.value)} onClick={() => set({ priorities: tog(d.priorities, x.value) })}>{x.label}</Pick>)}</div>
            <span className={c('aa-q')}>تیم کارشناس فعلی <span className={c('hint')}>(هیچ‌کدام = {any})</span></span>
            <div className={c('aa-picks')}>{o.teams.map((x) => <Pick key={x.id} on={d.fromTeamIds.includes(x.id)} onClick={() => set({ fromTeamIds: tog(d.fromTeamIds, x.id) })}>{x.name}</Pick>)}</div>
          </> : null}
          {step === 2 ? <>
            <p className={c('hint')}>این‌ها اختیاری‌اند؛ اگر چیزی انتخاب نکنید یعنی {any}.</p>
            <span className={c('aa-q')}>کارشناس فعلی</span>
            <div className={c('aa-picks')}>{o.experts.map((x) => <Pick key={x.salespersonId} on={d.fromSalespersonIds.includes(x.salespersonId)} onClick={() => set({ fromSalespersonIds: tog(d.fromSalespersonIds, x.salespersonId) })}>{x.name}</Pick>)}</div>
            <span className={c('aa-q')}>منبع ثبت مشتری</span>
            <div className={c('aa-picks')}>{o.regSources.map((x) => <Pick key={x.value} on={d.regSources.includes(x.value)} onClick={() => set({ regSources: tog(d.regSources, x.value) })}>{x.label}</Pick>)}</div>
            <span className={c('aa-q')}>رتبه‌ی اعتباری</span>
            <div className={c('aa-picks')}>{o.creditRanks.map((x) => <Pick key={x.value} on={d.creditRanks.includes(x.value)} onClick={() => set({ creditRanks: tog(d.creditRanks, x.value) })}>{x.label}</Pick>)}</div>
          </> : null}
          {step === 3 ? <>
            <span className={c('aa-q')}>مشتری به کی برود؟</span>
            <Seg label="نوع مقصد" value={tgt?.kind ?? null} options={[['expert', 'یک کارشناس'], ['team', 'یک تیم'], ['keep', 'پیش کارشناس فعلی بماند']]}
              onChange={(k) => set({ target: k === 'expert' ? { kind: 'expert', salespersonId: 0 } : k === 'team' ? { kind: 'team', teamId: 0, mode: 'priority_owner' } : { kind: 'keep' } })} />
            {tgt?.kind === 'expert' ? <div className={c('aa-picks')}>{o.experts.map((x) => <Pick key={x.salespersonId} on={tgt.salespersonId === x.salespersonId} onClick={() => set({ target: { kind: 'expert', salespersonId: x.salespersonId } })}>{x.name}</Pick>)}</div> : null}
            {tgt?.kind === 'team' ? <>
              <div className={c('aa-picks')}>{o.teams.filter((x) => x.enabled).map((x) => <Pick key={x.id} on={tgt.teamId === x.id} onClick={() => set({ target: { ...tgt, teamId: x.id } })}>{x.name}</Pick>)}</div>
              <span className={c('aa-q')}>داخل تیم به کدام کارشناس؟</span>
              <Seg label="روش تیم" value={tgt.mode} options={[['priority_owner', 'مسئول همان اولویت'], ['round_robin', 'نوبتی بین همه']]} onChange={(m) => set({ target: { ...tgt, mode: m } })} />
              <p className={c('hint')}>«مسئول همان اولویت»: اولویت ۱ بین مسئول‌های اولویت ۱ تیم به نوبت، بقیه پیش مسئول همان اولویت در «تیم‌ها و کارشناس‌ها».</p>
            </> : null}
            {tgt?.kind === 'keep' ? <p className={c('hint')}>برای استثنا: اگر این قانون بالاتر از بقیه باشد، این مشتری‌ها جابه‌جا نمی‌شوند. مشتری جدید هم مثل امروز اولین کارشناسش را می‌گیرد.</p> : null}
          </> : null}
          {step === 4 ? <>
            <div className={c('aa-review')} data-testid="aa-review">
              <div><span>اسم</span><b>{d.name || '—'}</b></div>
              <div><span>چه زمانی</span><b>{d.events.map((e) => lbl(o.events, e)).join(' یا ')}</b></div>
              <div><span>اولویت</span><b>{d.priorities.length ? d.priorities.map((p) => lbl(o.priorities, p)).join('، ') : any}</b></div>
              <div><span>تیم فعلی</span><b>{d.fromTeamIds.length ? d.fromTeamIds.map(nameOfTeam).join('، ') : any}</b></div>
              {d.fromSalespersonIds.length ? <div><span>کارشناس فعلی</span><b>{d.fromSalespersonIds.map(nameOfSp).join('، ')}</b></div> : null}
              {d.regSources.length ? <div><span>منبع ثبت</span><b>{d.regSources.map((x) => lbl(o.regSources, x)).join('، ')}</b></div> : null}
              {d.creditRanks.length ? <div><span>رتبه‌ی اعتباری</span><b>{d.creditRanks.map((x) => lbl(o.creditRanks, x)).join('، ')}</b></div> : null}
              <div className={c('aa-to')}><span>مقصد</span><b>{tgtFa}</b></div>
            </div>
            <Tgl on={d.enabled} onClick={() => set({ enabled: !d.enabled })}>این قانون روشن باشد <Chip k={d.enabled ? 'ok' : 'lock'}>{d.enabled ? 'روشن' : 'خاموش'}</Chip></Tgl>
            {shadow && d.enabled ? <p className={c('aa-warn')} role="note" data-testid="aa-review-shadow">قانون {fa(shadow.n)} قبل از این بررسی می‌شود («{shadow.r.name}»). مشتری‌هایی که آن قانون بگیرد، به این قانون نمی‌رسند.</p> : null}
            {!s.global.enabled ? <p className={c('hint')} data-testid="aa-review-off">کلید اصلی «ارسال خودکار مشتری» خاموش است؛ این قانون تا روشن شدن آن اثری ندارد.</p> : null}
          </> : null}
        </div>
        {err ? <p className={c('err')} role="alert">{err}</p> : null}
        <div className={c('row1 aa-nav')}>
          {step === 0
            ? <button className={c('btn gh')} type="button" disabled={busy} onClick={onClose}>انصراف</button>
            : <button className={c('btn gh')} type="button" disabled={busy} onClick={() => setStep(step - 1)} data-testid="aa-prev">→ قبلی</button>}
          {step < STEPS.length - 1
            ? <button className={c('btn pri')} type="button" onClick={next} data-testid="aa-next">بعدی ←</button>
            : <button className={c('btn pri')} type="button" disabled={busy} onClick={() => { const e = check(0) ?? check(3); if (e) { setErr(e); return; } void onSave(d); }} data-testid="aa-save">ذخیره‌ی قانون</button>}
        </div>
      </div>
    </div>
  );
}
