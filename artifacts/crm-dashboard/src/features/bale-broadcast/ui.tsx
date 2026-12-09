/* t1122 shared pieces, ported 1:1 from crm-redesign/bale-broadcast/bb.js (markup + classes); styles in bale-broadcast.css under .bbx. */
import { useState, type ReactNode, useLayoutEffect, useRef } from 'react';
import { ICONS } from './icons';
import { fa, faN, type AudCounts, type Btn, OPTOUT, renderPreview } from './api';
import './bale-broadcast.css';

export function I({ n, c }: { n: string; c?: string }) {
  return <svg className={`i ${c ?? ''}`} viewBox="0 0 24 24" aria-hidden="true" dangerouslySetInnerHTML={{ __html: ICONS[n] ?? '' }} />;
}
export function Idb({ id }: { id: number | string }) {
  const [ok, setOk] = useState(false);
  return <button type="button" className={`idb${ok ? ' copied' : ''}`} aria-label={`کپی شناسه ${id}`} onClick={() => { void navigator.clipboard?.writeText(String(id)).catch(() => undefined); setOk(true); setTimeout(() => setOk(false), 1200); }}>
    <I n="copy" />#{fa(id)}</button>;
}
export const Lt = ({ children }: { children: ReactNode }) => <span className="lt">{children}</span>;
export const Ph = ({ p }: { p: string }) => <span className="ph">{fa(p)}</span>;

/* ---------- ticks: basic mode only (queued / sent / failed). Bale's Bot API has no delivered/read updates. ---------- */
export const TICK_FA = { q: 'در صف ارسال', s: 'ارسال شد', f: 'ارسال ناموفق' } as const;
export type TickSt = keyof typeof TICK_FA;
export function TickSvg({ st }: { st: TickSt }) {
  if (st === 'q') return <svg className="tk tk-q" viewBox="0 0 30 18" role="img" aria-label={TICK_FA.q}><circle className="s" cx="15" cy="9" r="6.5" strokeWidth="1.8" /><path className="s" d="M15 5.6V9l2.3 1.5" strokeWidth="1.8" /></svg>;
  if (st === 's') return <svg className="tk tk-s" viewBox="0 0 30 18" role="img" aria-label={TICK_FA.s}><path className="s" d="M9 9.5l4 4L21 5" strokeWidth="2.1" /></svg>;
  return <svg className="tk tk-f" viewBox="0 0 30 18" role="img" aria-label={TICK_FA.f}><circle className="ring" cx="15" cy="9" r="8.5" /><path className="s" d="M15 5v5M15 12.6v.1" strokeWidth="2.2" /></svg>;
}
export function Tick({ st, tm }: { st: TickSt; tm?: string }) {
  return <span className="tkw" tabIndex={0} aria-label={`${TICK_FA[st]}${tm ? `، ${tm}` : ''}`} title={TICK_FA[st]}><TickSvg st={st} /></span>;
}
export const tickOf = (s: string | null | undefined): TickSt => (s === 'failed' ? 'f' : s === 'sent' ? 's' : 'q');

/* ---------- wizard chrome ---------- */
const STEPS = ['مخاطبین', 'پیام', 'زمان ارسال', 'تأیید'];
export function Stepper({ n, go }: { n: number; go?: (i: number) => void }) {
  return <div className="card stepper" role="list">{STEPS.map((t, i) => {
    const c = i + 1 < n ? 'done' : i + 1 === n ? 'on' : '';
    return <div key={t} className={`stp ${c}`} role="listitem" onClick={() => c === 'done' && go?.(i + 1)} style={c === 'done' ? { cursor: 'pointer' } : undefined}>
      <span className="n">{c === 'done' ? <I n="check" /> : fa(i + 1)}</span><span className="tt">{t}</span><span className="ln" /></div>;
  })}</div>;
}
export function ActBar({ prev, onPrev, onCancel, next, onNext, sumd, gold, disabled, busy, hint }: { prev?: string; onPrev?: () => void; onCancel?: () => void; next: string; onNext: () => void; sumd?: [string, string]; gold?: boolean; disabled?: boolean; busy?: boolean; hint?: string | null }) {
  // r2: publish the footer's height (and the phone tab bar's) so the wizard body can pad its bottom by footer + 24px.
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const el = ref.current, host = el?.closest<HTMLElement>('.bbx-wiz'); if (!el || !host) return;
    const upd = () => {
      host.style.setProperty('--bbx-actbar-h', `${Math.ceil(el.getBoundingClientRect().height)}px`);
      const dock = [...document.querySelectorAll<HTMLElement>('.gl-tabs, nav, .app-sidebar')].find((n) => {
        const cs = getComputedStyle(n); const b = n.getBoundingClientRect();
        return cs.position === 'fixed' && cs.display !== 'none' && cs.visibility !== 'hidden' && b.height > 30 && b.width > innerWidth * 0.6 && b.bottom > innerHeight - 40;
      });
      host.style.setProperty('--bbx-dock-h', dock ? `${Math.ceil(dock.getBoundingClientRect().height)}px` : '0px');
    };
    upd(); const ro = new ResizeObserver(upd); ro.observe(el); window.addEventListener('resize', upd);
    return () => { ro.disconnect(); window.removeEventListener('resize', upd); };
  }, []);
  return <div className="card actbar" ref={ref}>
    {prev ? <button type="button" className="btn ghost" onClick={onPrev}>→ {prev}</button> : <button type="button" className="btn ghost" onClick={onCancel}>انصراف</button>}
    <span className="sp" />
    {sumd ? <span className="sumd"><b>{sumd[0]}</b><small>{sumd[1]}</small></span> : null}
    <span className="nextw"><button type="button" className={`btn ${gold ? 'gold lg' : ''}`} disabled={disabled || busy} onClick={onNext} data-testid="bbx-next">{busy ? 'صبر کنید…' : next}</button>{hint && disabled && !busy ? <small className="acthint" data-testid="bbx-send-hint">{hint}</small> : null}</span>
  </div>;
}
export function AudPanel({ c, onInvite }: { c: AudCounts | null | undefined; onInvite?: () => void }) {
  const s = c ?? { total: 0, ok: 0, nobale: 0, opt: 0, dup: 0, bad: 0 };
  const tot = Math.max(1, s.total); const w = (n: number) => `${((n / tot) * 100).toFixed(1)}%`;
  const rows: Array<[string, string, string, string, number]> = [
    ['a', '#3CCB8E', 'قابل ارسال در بله', 'ربات را شروع کرده‌اند', s.ok],
    ['b', '#8F9BB9', 'بدون بله', 'ربات را شروع نکرده‌اند؛ پیام نمی‌رسد', s.nobale],
    ['c', '#F2B84B', 'لغو دریافت کرده', 'همیشه کنار گذاشته می‌شوند', s.opt],
  ];
  if (s.dup + s.bad) rows.push(['d', '#FF6B8E', 'تکراری و نامعتبر', 'از فهرست حذف شدند', s.dup + s.bad]);
  return <div className="card aud sticky" data-testid="bbx-aud"><div className="lbl">مخاطب نهایی</div>
    <div className="big"><b>{faN(s.ok)}</b><span>نفر قابل ارسال در بله</span></div>
    <div className="sbar" aria-hidden="true"><i className="a" style={{ width: w(s.ok) }} /><i className="b" style={{ width: w(s.nobale) }} /><i className="c" style={{ width: w(s.opt) }} />{s.dup + s.bad ? <i className="d" style={{ width: w(s.dup + s.bad) }} /> : null}</div>
    {rows.map((r) => <div key={r[0]} className="al"><i className={`sw2 ${r[0]}`} style={{ background: r[1] }} /><div className="t"><b>{r[2]}</b><small>{r[3]}</small></div><div className="n">{faN(r[4])}</div></div>)}
    {onInvite && s.nobale > 0 ? <div style={{ marginTop: 6 }}><button type="button" className="lnk" onClick={onInvite}>دعوت به بله برای {faN(s.nobale)} نفر <I n="chevl" /></button></div> : null}
  </div>;
}

/* ---------- Bale preview ---------- */
export function BaleView({ text, buttons, image, name, code, time }: { text: string; buttons: Btn[]; image?: string | null; name?: string | null; code?: string | null; time?: string }) {
  const body = renderPreview(text || '', { first: name, code });
  return <div className="bale-view"><div className="bv-h"><div className="a">ن</div><div><b>نفیس وام</b><small>ربات</small></div></div>
    <div className="bv-b"><div className="bub">
      {image !== undefined && image !== null ? (image ? <div className="pic" style={{ backgroundImage: `url(${image})`, backgroundSize: 'cover', backgroundPosition: 'center' }} aria-label="تصویر پیوست" /> : <div className="pic" aria-label="تصویر پیوست" />) : null}
      <p style={{ whiteSpace: 'pre-wrap' }}>{body || <span className="mute">متن پیام اینجا دیده می‌شود</span>}</p>
      <p className="oo" style={{ marginTop: 6 }}>لغو دریافت: <Lt>/stop</Lt></p><div className="tm">{time ?? fa('10:30')}</div></div>
      {buttons.filter((b) => b.label.trim()).length ? <div className="ikb">{buttons.filter((b) => b.label.trim()).map((b, i) => <div key={i}><I n="link" />{b.label}</div>)}</div> : null}
    </div></div>;
}
export const optOutLen = OPTOUT.length + 2;
