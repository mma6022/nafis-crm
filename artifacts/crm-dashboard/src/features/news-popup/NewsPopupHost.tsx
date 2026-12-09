/* t1113 big «خبر فوری» / «اعلام عمومی» popup on top of any page. Shown once per user per change until «متوجه شدم» (acknowledgement is recorded).
   Several pending items form one queue (oldest first, stepper «۲ از ۴»). No close button, no Escape, no backdrop click: only the acknowledge button. */
import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Megaphone, Siren } from 'lucide-react';
import { errText } from '@/lib/goods-api';
import { ackNews, fetchPending, lineDiff, NEWS_PENDING, type NewsItem, type PnChange } from './api';
import './news-popup.css';

/* r3: was the last input a key press? Programmatic focus after a tap would otherwise light the :focus-visible ring on «متوجه شدم». */
let kbd = false;
if (typeof window !== 'undefined') {
  window.addEventListener('keydown', (e) => { if (e.key === 'Tab' || e.key === 'Enter' || e.key.startsWith('Arrow')) kbd = true; }, true);
  window.addEventListener('pointerdown', () => { kbd = false; }, true);
  window.addEventListener('touchstart', () => { kbd = false; }, true);
}

const fa = (n: number | string) => String(n).replace(/[0-9]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[+d]);
const when = (iso: string) => { const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : new Intl.DateTimeFormat('fa-IR-u-ca-persian', { month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Tehran' }).format(d); };

function Block({ label, text }: { label: string; text: string }) {
  if (!text.trim()) return null;
  return <section className="nws-sec"><h4>{label}</h4><div className="nws-txt">{text}</div></section>;
}
function Conditions({ text }: { text: string }) {
  const routes = text.split(/\n\n+/).filter(Boolean);
  if (!routes.length) return null;
  return <section className="nws-sec"><h4>شرایط طرح</h4><div className="nws-routes">{routes.map((r, i) => { const [head, ...rest] = r.split('\n'); return <div className="nws-route" key={i}><b>{head}</b><ul>{rest.map((l, j) => <li key={j}>{l.replace(/^•\s*/, '')}</li>)}</ul></div>; })}</div></section>;
}
function Change({ c }: { c: PnChange }) {
  const d = lineDiff(c.before, c.after);
  const side = (lines: Array<{ t: string; kind: string }>, empty: string) => lines.every((l) => !l.t.trim()) ? <em className="nws-none">{empty}</em> : lines.map((l, i) => <div key={i} className={`nws-ln ${l.kind}`}>{l.t || ' '}</div>);
  return <div className="nws-chg" data-testid={`news-change-${c.key}`}>
    <h4>{c.label}</h4>
    <div className="nws-cmp">
      <div className="nws-was"><span className="nws-tag">قبلی</span>{side(d.before, 'خالی بود')}</div>
      <div className="nws-now"><span className="nws-tag">جدید</span>{side(d.after, 'خالی شد')}</div>
    </div>
  </div>;
}

export function NewsPopupHost() {
  const qc = useQueryClient();
  const q = useQuery({ queryKey: NEWS_PENDING, queryFn: fetchPending, refetchInterval: 60_000, refetchOnWindowFocus: true, retry: false, staleTime: 15_000 });
  const items: NewsItem[] = q.data?.items ?? [];
  const [done, setDone] = useState(0);        // acknowledged in this visit (for «۲ از ۴»)
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const btn = useRef<HTMLButtonElement>(null);
  const card = useRef<HTMLDivElement>(null);
  const main = useRef<HTMLDivElement>(null);
  const [more, setMore] = useState(false); // r3: content continues below the fold → fade above the footer
  const cur = items[0];
  const curKey = cur?.key;
  useEffect(() => { setErr(null); if (curKey) requestAnimationFrame(() => (kbd ? btn.current : card.current)?.focus({ preventScroll: true })); }, [curKey]);
  useEffect(() => {
    const el = main.current; if (!el) return;
    const upd = () => setMore(el.scrollHeight - el.scrollTop - el.clientHeight > 6);
    upd(); el.addEventListener('scroll', upd, { passive: true });
    const ro = typeof ResizeObserver !== 'undefined' ? new ResizeObserver(upd) : null; ro?.observe(el);
    return () => { el.removeEventListener('scroll', upd); ro?.disconnect(); };
  }, [curKey]);
  useEffect(() => { if (!cur) setDone(0); }, [cur]);
  if (!cur) return null;
  const total = done + items.length;
  const ack = async () => {
    setBusy(true); setErr(null);
    try {
      await ackNews(cur);
      qc.setQueryData(NEWS_PENDING, { items: items.filter((i) => i.key !== cur.key) });
      setDone((n) => n + 1);
      void qc.invalidateQueries({ queryKey: NEWS_PENDING });
    } catch (e) { setErr(errText(e)); } finally { setBusy(false); }
  };
  const isAnn = cur.type === 'announcement';
  const badge = isAnn ? 'اعلام عمومی' : 'خبر فوری';
  const headline = cur.type === 'plan_new' ? `طرح جدید: ${cur.title}` : cur.type === 'plan_edit' ? `ویرایش طرح: ${cur.title}` : cur.title;
  return <div className="nws-x" role="presentation" data-testid="news-popup-overlay">
    <div ref={card} tabIndex={-1} className={`nws-card ${isAnn ? 'is-ann' : 'is-plan'}`} role="alertdialog" aria-modal="true" aria-labelledby="nws-h" data-testid={`news-popup-${cur.type}`} dir="rtl">
      <header className="nws-hd">
        <span className="nws-badge">{isAnn ? <Megaphone size={16} /> : <Siren size={16} />}{badge}</span>
        {total > 1 ? <span className="nws-step" data-testid="news-stepper" aria-label={`خبر ${fa(done + 1)} از ${fa(total)}`}>
          <span className="nws-dots" aria-hidden="true">{Array.from({ length: Math.min(total, 8) }).map((_, i) => <i key={i} className={i < done ? 'ok' : i === done ? 'cur' : ''} />)}</span>
          {fa(done + 1)} از {fa(total)}</span> : null}
      </header>
      <div className="nws-main" ref={main}>
        <h2 id="nws-h">{headline}</h2>
        <p className="nws-meta">{cur.type === 'plan_new' ? 'یک طرح تسهیلاتی تازه تعریف شد' : cur.type === 'plan_edit' ? 'این طرح ویرایش شد؛ تغییرات را با دقت بخوانید' : cur.type === 'announcement' && cur.fromName ? `از طرف ${cur.fromName}` : ''}{when(cur.createdAt) ? ` · ${when(cur.createdAt)}` : ''}</p>
        {cur.type === 'plan_new' ? <>
          {cur.facts.length ? <dl className="nws-facts">{cur.facts.filter((f) => !f.long).map((f) => <div key={f.key}><dt>{f.label}</dt><dd>{f.value}</dd></div>)}</dl> : null}
          {cur.facts.filter((f) => f.long).map((f) => <Block key={f.key} label={f.label} text={f.value} />)}
          <Block label="توضیحات طرح" text={cur.description} />
          <Conditions text={cur.conditions} />
        </> : null}
        {cur.type === 'plan_edit' ? <div className="nws-chgs">{cur.changes.map((c) => <Change key={c.key} c={c} />)}</div> : null}
        {cur.type === 'announcement' ? <div className="nws-txt nws-body" data-testid="news-announcement-body">{cur.body}</div> : null}
      </div>
      <footer className={`nws-ft${more ? ' has-more' : ''}`} data-more={more ? '1' : '0'}>
        {err ? <div className="nws-err" role="alert">{err}</div> : null}
        <button ref={btn} type="button" className="nws-ok" disabled={busy} onClick={() => void ack()} data-testid="button-news-ack">{busy ? 'در حال ثبت…' : 'متوجه شدم'}</button>
      </footer>
    </div>
  </div>;
}
