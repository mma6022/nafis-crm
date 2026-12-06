import { useEffect, useRef, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { portalApi, publicPlansApi, type LoanOption } from './api';
import { parseCalculatorAmount } from './plan-calculator-values';
import { faNum } from '@/features/my-performance-v12/format';

const fa = (v: number) => faNum(Math.round(v));

export type CalculatorSummary = { cash: number | null; installment: number | null; months: number };

/** All money math runs on the server (public quote / customer quote); the browser only sends months + cash. */
export function PlanCalculator({ planId, amount, duration, onAmount, onDuration, eligiblePlan, feeToman, onSummary }: {
  planId: number; amount: string; duration: string;
  onAmount: (v: string) => void; onDuration: (v: string) => void; eligiblePlan?: LoanOption;
  /** When given (apply flow), the summary also shows the file fee — amount only (handoff §6.1). */
  feeToman?: string | number | null;
  onSummary?: (summary: CalculatorSummary) => void;
}) {
  const [cash, setCash] = useState<number | null>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const dragTimer = useRef<number | undefined>(undefined);
  const amountRef = useRef(onAmount); amountRef.current = onAmount;
  const durRef = useRef(onDuration); durRef.current = onDuration;
  const typed = Number(duration);
  const reqMonths = Number.isInteger(typed) && typed > 0 && typed <= 600 ? typed : null;
  const eligible = !!eligiblePlan;
  // The saved payout («مبلغ واریزی») only seeds the first quote of the apply flow (cash ?? savedPayout ?? max).
  // LEAKS-46: `amount` carries the payout, never the principal (the server derives the principal on submit).
  const savedPayout = eligible && cash == null ? parseCalculatorAmount(amount) : null;
  const q = useQuery({
    queryKey: ['customer', 'plan-quote', planId, eligible ? 'eligible' : 'public', reqMonths, cash, savedPayout],
    queryFn: () => eligible
      ? portalApi.planQuote({ planId, months: reqMonths, cash: cash ?? savedPayout, eligible: 1 })
      : publicPlansApi.quote(planId, { months: reqMonths, cash }),
    placeholderData: keepPreviousData, staleTime: 60_000, retry: 1,
  });
  const p = q.data;
  const durations = p?.durations ?? [];
  const months = p?.months ?? 0;
  const minCash = p?.minPayout ?? null;
  const maxCash = p?.maxPayout ?? null;
  const rangeOk = maxCash != null && minCash != null && maxCash >= minCash;
  const cashNow = drag ?? (rangeOk ? p?.payout ?? null : null);
  const requestedPayout = p?.requestedPayoutAmount != null ? parseCalculatorAmount(p.requestedPayoutAmount) : null;
  const pmt = drag == null ? p?.installment ?? null : null;

  useEffect(() => () => window.clearTimeout(dragTimer.current), []);
  useEffect(() => {
    if (p && durations.length && !durations.includes(typed)) durRef.current(String(durations[0]));
  }, [p, durations.join(','), typed]);
  useEffect(() => {
    if (!q.isPlaceholderData && rangeOk && p?.payout != null && drag == null && cash !== p.payout) setCash(p.payout);
  }, [q.isPlaceholderData, rangeOk, p?.payout, cash, drag]);
  const summaryRef = useRef(onSummary); summaryRef.current = onSummary;
  const livePmt = p?.installment ?? null;
  const liveCash = rangeOk ? p?.payout ?? null : null;
  useEffect(() => { summaryRef.current?.({ cash: liveCash, installment: livePmt, months }); }, [liveCash, livePmt, months]);
  useEffect(() => {
    if (!eligible || !p || q.isPlaceholderData) return;
    const next = requestedPayout == null ? '' : String(requestedPayout);
    if (next !== amount && (requestedPayout != null || parseCalculatorAmount(amount) != null)) amountRef.current(next);
  }, [eligible, requestedPayout, amount, p, q.isPlaceholderData]);
  const slide = (value: number) => {
    setDrag(value);
    window.clearTimeout(dragTimer.current);
    dragTimer.current = window.setTimeout(() => { setCash(value); setDrag(null); }, 250);
  };

  if (q.isLoading) return <section className="nfp-sk-card" role="status" aria-label="در حال دریافت"><div className="nfp-sk" style={{ height: 20, width: '40%' }} /><div className="nfp-sk" style={{ height: 32 }} /><div className="nfp-sk" style={{ height: 52 }} /></section>;
  if (!p) return <div className="nfp-alert" role="alert"><span>ماشین‌حساب در دسترس نیست.</span> <button type="button" className="nf-btn nf-btn--secondary nf-btn--sm" onClick={() => void q.refetch()}>تلاش دوباره</button></div>;

  // Problems are kept for diagnostics only; the customer sees «بعداً اعلام می‌شود» (handoff §6.1).
  const problem = !durations.length ? 'durations' : !rangeOk ? 'range' : pmt == null && drag == null ? 'pmt' : '';
  const fee = feeToman != null && /^\d+$/.test(String(feeToman)) ? Number(feeToman) : null;
  const unknown = <span className="nfp-none">بعداً اعلام می‌شود</span>;

  return <div className="nfp-stack" data-testid="section-plan-calculator">
    <section className="nfp-card nfp-ap-calc" aria-labelledby={`calc-${planId}`}>
      <h2 id={`calc-${planId}`}>مبلغ واریزی</h2>
      <div className="nfp-ap-val" data-testid="text-calc-cash" aria-live="polite">{cashNow == null ? unknown : <>{fa(cashNow)} <small>تومان</small></>}</div>
      <input id={`cash-${planId}`} className="nfp-ap-range" type="range" dir="ltr" step={1_000_000} aria-label="مبلغ واریزی"
        aria-valuetext={cashNow == null ? undefined : `${fa(cashNow)} تومان`}
        min={rangeOk ? minCash! : 0} max={rangeOk ? maxCash! : 0} value={cashNow ?? 0} disabled={!rangeOk}
        onChange={e => slide(Number(e.target.value))} data-testid="slider-customer-payout" />
      {rangeOk && <div className="nfp-ap-caps"><span>{fa(minCash!)}</span><span>{fa(maxCash!)}</span></div>}
      <h3 id={`months-${planId}`} style={{ marginTop: 16 }}>تعداد اقساط</h3>
      {durations.length ? <div className="nfp-ap-chips" role="radiogroup" aria-labelledby={`months-${planId}`} data-testid="select-calc-duration">
        {durations.map(m => <button type="button" role="radio" aria-checked={m === months} className="nfp-ap-chip" key={m}
          onClick={() => onDuration(String(m))} data-testid={`chip-calc-duration-${m}`}>{fa(m)} قسط</button>)}
      </div> : <p className="nfp-muted">{unknown}</p>}
    </section>
    <section className="nfp-card" aria-labelledby={`sum-${planId}`} role="status" data-testid={problem ? 'status-calc-blocked' : 'status-calc-result'} data-reason={problem || undefined}>
      <h2 id={`sum-${planId}`}>خلاصه‌ی درخواست</h2>
      <div className="nfp-facts" style={{ marginTop: 10 }}>
        <div className="nfp-fact nfp-big"><span>مبلغ واریزی</span>{cashNow == null ? unknown : <b>{fa(cashNow)} <small>تومان</small></b>}</div>
        <div className="nfp-fact"><span>مبلغ قسط</span><b data-testid="text-calc-installment">{pmt == null ? unknown : <>{fa(pmt)} <small>تومان</small></>}</b></div>
        <div className="nfp-fact"><span>تعداد اقساط</span>{months > 0 ? <b>{fa(months)} <small>قسط ماهانه</small></b> : unknown}</div>
        {feeToman !== undefined && <div className="nfp-fact" data-testid="text-calc-fee"><span>هزینه تشکیل پرونده</span>{fee == null ? unknown : <b>{fa(fee)} <small>تومان</small></b>}</div>}
      </div>
    </section>
  </div>;
}
