/**
 * t1105 «منوی پایین کارشناس فروش» — glass bottom dock (HANDOFF §8), rendered ONLY while flag.crm_glass_ui_v1 AND
 * flag.crm_glass_expert_dock_v1 are ON and the user is a salesperson (server: GET /glass-ui/me → expertDock:true).
 * Items come from expert-dock-model.ts over CrmShell's already-permission-filtered hrefs; nothing here adds an item.
 * Collapse → 44×72 handle on the right edge (state per breakpoint in localStorage). Assistant + chat stay in the top bar.
 */
import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type KeyboardEvent as RKeyboardEvent, type ReactNode } from 'react';
import { Link } from 'wouter';
import { useSsOverlay } from '@/features/sales-shell/SalesShellNav';
import {
  DOCK_BP_QUERY, badgeText, dockLayout, faDigits, readDockState, writeDockState,
  type Badge, type DockBp, type DockInput, type DockSlot, type DockState, type MoreTile,
} from './expert-dock-model';
import './expert-dock.css';

const P: Record<string, ReactNode> = {
  today: <><rect x="4" y="4" width="16" height="16" rx="4" /><path d="M8.5 12l2.5 2.5 4.5-5" /></>,
  pay: <><path d="M6 3h12v18l-3-2-3 2-3-2-3 2z" /><path d="M9 8h6M9 12h6" /></>,
  files: <><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z" /><path d="M14 3v5h5M9 13h6M9 17h4" /></>,
  rem: <path d="M18 8a6 6 0 1 0-12 0c0 7-3 9-3 9h18s-3-2-3-9M13.7 21a2 2 0 0 1-3.4 0" />,
  bale: <><path d="M4 6h13a3 3 0 0 1 3 3v6a3 3 0 0 1-3 3h-5l-4 3.2V18H7a3 3 0 0 1-3-3V9a3 3 0 0 1 3-3z" /><circle cx="9" cy="12" r="1.15" /><circle cx="13" cy="12" r="1.15" /><circle cx="17" cy="12" r="1.15" /></>,
  perf: <path d="M4 20V10M10 20V4M16 20v-7M22 20H2" />,
  more: <><rect x="4" y="4" width="7" height="7" rx="2" /><rect x="13" y="4" width="7" height="7" rx="2" /><rect x="4" y="13" width="7" height="7" rx="2" /><rect x="13" y="13" width="7" height="7" rx="2" /></>,
  chevr: <path d="M9 6l6 6-6 6" />,
  chevl: <path d="M15 6l-6 6 6 6" />,
  users: <><circle cx="9" cy="8" r="3.5" /><path d="M2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6" /><path d="M16 4.6a3.5 3.5 0 0 1 0 6.8M18 14.3c2.2.7 3.5 2.8 3.5 5.7" /></>,
  cart: <><path d="M3 4h2.5l2 11h10l2-8H7" /><circle cx="9" cy="19.5" r="1.4" /><circle cx="17" cy="19.5" r="1.4" /></>,
  phone: <path d="M22 16.9v3a2 2 0 0 1-2.2 2 19.8 19.8 0 0 1-8.6-3.1 19.5 19.5 0 0 1-6-6A19.8 19.8 0 0 1 2.1 4.2 2 2 0 0 1 4.1 2h3a2 2 0 0 1 2 1.7l.7 2.7a2 2 0 0 1-.5 2.1L8 9.8a16 16 0 0 0 6 6l1.3-1.3a2 2 0 0 1 2.1-.4l2.7.7a2 2 0 0 1 1.7 2z" />,
  wallet: <><path d="M3 7a2 2 0 0 1 2-2h13v4" /><rect x="3" y="7" width="18" height="13" rx="2" /><path d="M16 13h2" /></>,
  chat: <path d="M20 12a8 8 0 0 1-11.6 7.1L4 20l1-4.1A8 8 0 1 1 20 12z" />,
  logout: <path d="M15 4h4a1 1 0 0 1 1 1v14a1 1 0 0 1-1 1h-4M10 8l-4 4 4 4M6 12h10" />,
  // t1105 r3 (designer): real Lucide icons (same 1.8 stroke) for items that fell back to the dot
  contract: <><path d="m18 5-2.414-2.414A2 2 0 0 0 14.172 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2" /><path d="M21.378 12.626a1 1 0 0 0-3.004-3.004l-4.01 4.012a2 2 0 0 0-.506.854l-.837 2.87a.5.5 0 0 0 .62.62l2.87-.837a2 2 0 0 0 .854-.506z" /><path d="M8 18h1" /></>,
  bank: <><path d="M10 18v-7" /><path d="M11.12 2.198a2 2 0 0 1 1.76.006l7.866 3.847c.476.233.31.949-.22.949H3.474c-.53 0-.695-.716-.22-.949z" /><path d="M14 18v-7" /><path d="M18 18v-7" /><path d="M3 22h18" /><path d="M6 18v-7" /></>,
  pct: <><line x1="19" x2="5" y1="5" y2="19" /><circle cx="6.5" cy="6.5" r="2.5" /><circle cx="17.5" cy="17.5" r="2.5" /></>,
  link: <><path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" /><path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" /></>,
  bot: <><path d="M12 8V4H8" /><rect width="16" height="12" x="4" y="8" rx="2" /><path d="M2 14h2" /><path d="M20 14h2" /><path d="M15 13v2" /><path d="M9 13v2" /></>,
  phonecall: <><path d="M13 2a9 9 0 0 1 9 9" /><path d="M13 6a5 5 0 0 1 5 5" /><path d="M13.832 16.568a1 1 0 0 0 1.213-.303l.355-.465A2 2 0 0 1 17 15h3a2 2 0 0 1 2 2v3a2 2 0 0 1-2 2A18 18 0 0 1 2 4a2 2 0 0 1 2-2h3a2 2 0 0 1 2 2v3a2 2 0 0 1-.8 1.6l-.468.351a1 1 0 0 0-.292 1.233 14 14 0 0 0 6.392 6.384" /></>,
  team: <><path d="M18 21a8 8 0 0 0-16 0" /><circle cx="10" cy="8" r="5" /><path d="M22 20c0-3.37-2-6.5-4-8a5 5 0 0 0-.45-8.3" /></>,
  dot: <circle cx="12" cy="12" r="3" />,
};
export const DockIc = ({ n }: { n: string }) => <svg className="xd-svg" viewBox="0 0 24 24" aria-hidden="true" focusable="false">{P[n] ?? P.dot}</svg>;
export const TILE_ICON: Record<string, string> = { '/today': 'today', '/': 'today', '/payment-orders': 'pay', '/loan-applications': 'files', '/reminders': 'rem', '/my-work': 'perf', '/bale-bot': 'bale',
  '/customers': 'users', '/goods-purchases': 'cart', '/my-queue': 'phone', '/calls': 'phone', '/callback-requests': 'phone', '/my-wallet': 'wallet', '/my-performance': 'perf', '/sales-performance': 'perf', '/sales-kpi': 'perf', '/customer-segments': 'users', '/contracts': 'contract', '/bank-accounts': 'bank', '/wallet-management': 'wallet', '/sales-commissions': 'pct', '/settings/bale': 'link', '/bale/autoreply': 'bot', '/phone': 'phonecall', '/sales-teams': 'team', '/smart-filing': 'files', '/loan-plans': 'files', '/consultations': 'chat', '/internal-chat': 'chat' };
const Bd = ({ b, cls = '' }: { b: Badge; cls?: string }) => (b ? <b className={`xd-bd ${b.tone}${cls ? ` ${cls}` : ''}`} aria-hidden="true">{badgeText(b.n)}</b> : null);
const aria = (label: string, b: Badge) => (b ? `${label}، ${faDigits(b.n)} ${b.what}` : label);

function useBp(): DockBp {
  const get = () => (typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia(DOCK_BP_QUERY).matches ? 'mobile' : 'desktop');
  const [bp, setBp] = useState<DockBp>(get);
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(DOCK_BP_QUERY); const h = () => setBp(mq.matches ? 'mobile' : 'desktop');
    mq.addEventListener('change', h); return () => mq.removeEventListener('change', h);
  }, []);
  return bp;
}
const store = () => { try { return window.localStorage; } catch { return null; } };

export type ExpertDockProps = {
  input: DockInput;
  isActive: (href: string) => boolean;
  location: string;
  mainEl: HTMLElement | null;
  healthOk: boolean;
  onLogout: () => void;
  logoutPending: boolean;
  /** phone «بیشتر» row (the top bar keeps them too): assistant opens the existing drawer, chat goes to the existing page */
  assistant?: { name: string; open: () => void } | null;
  chat?: { href: string; n: number } | null;
};

export function ExpertDock(p: ExpertDockProps) {
  const bp = useBp();
  const [state, setState] = useState<DockState>(() => readDockState(bp, store()));
  const [moreOpen, setMoreOpen] = useState(false);
  const [ready, setReady] = useState(false);
  const dockRef = useRef<HTMLElement>(null), handleRef = useRef<HTMLButtonElement>(null), moreRef = useRef<HTMLButtonElement>(null), panelRef = useRef<HTMLElement>(null);
  const ov = useSsOverlay(p.mainEl);
  const layout = useMemo(() => dockLayout(p.input, bp), [p.input, bp]);
  const collapsed = state === 'collapsed';

  // §8.7: crossing 1024 reads that size's own key; before paint so there is no jump.
  useLayoutEffect(() => { setState(readDockState(bp, store())); setMoreOpen(false); }, [bp]);
  useLayoutEffect(() => {
    const r = document.documentElement; r.setAttribute('data-xdock', state);
    return () => r.removeAttribute('data-xdock');
  }, [state]);
  useEffect(() => { const t = window.setTimeout(() => setReady(true), 900); return () => window.clearTimeout(t); }, []);
  useEffect(() => { setMoreOpen(false); }, [p.location]);

  /** §8.6: collapse target = from the dock's centre (expanded) to the handle's centre. */
  const measure = useCallback(() => {
    const d = dockRef.current; if (!d) return;
    const prev = d.style.transform; d.style.transform = 'none';
    const r = d.getBoundingClientRect(); d.style.transform = prev;
    const cx = r.left + r.width / 2, cy = r.top + r.height / 2;
    const tx = window.innerWidth - 22, ty = window.innerHeight - 14 - 36;
    d.style.setProperty('--dx', `${Math.round(tx - cx)}px`); d.style.setProperty('--dy', `${Math.round(ty - cy)}px`);
    // --ss-dock-h: what floating UI must clear (dock when open, the 72px handle when collapsed) — same contract as useDockHeight.
    document.documentElement.style.setProperty('--ss-dock-h', `${collapsed ? 72 : Math.round(r.height)}px`);
  }, [collapsed]);
  useLayoutEffect(() => {
    measure(); const ro = new ResizeObserver(measure); if (dockRef.current) ro.observe(dockRef.current);
    window.addEventListener('resize', measure);
    return () => { ro.disconnect(); window.removeEventListener('resize', measure); };
  }, [measure, bp, layout.slots.length]);
  useEffect(() => () => { document.documentElement.style.removeProperty('--ss-dock-h'); }, []);

  const apply = (s: DockState) => {
    measure(); if (s === 'collapsed') setMoreOpen(false);
    setState(s); writeDockState(bp, s, store());
    window.setTimeout(() => {
      if (s === 'collapsed') handleRef.current?.focus();
      else (dockRef.current?.querySelector<HTMLElement>('[aria-current="page"]') ?? dockRef.current?.querySelector<HTMLElement>('.xd-i'))?.focus();
    }, s === 'collapsed' ? 200 : 320);
  };

  // Escape closes «بیشتر» and returns focus to it.
  useEffect(() => {
    if (!moreOpen) return;
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); setMoreOpen(false); moreRef.current?.focus(); } };
    window.addEventListener('keydown', k, true); return () => window.removeEventListener('keydown', k, true);
  }, [moreOpen]);

  // One Tab stop (roving): ← next, → previous (RTL), Home / End.
  const activeIdx = Math.max(0, layout.slots.findIndex((s) => s.href && p.isActive(s.href)));
  const onKey = (e: RKeyboardEvent<HTMLElement>) => {
    if (!['ArrowLeft', 'ArrowRight', 'Home', 'End'].includes(e.key)) return;
    const L = Array.from(dockRef.current?.querySelectorAll<HTMLElement>('[data-xd-roving]') ?? []);
    const i = L.indexOf(document.activeElement as HTMLElement); if (i < 0) return;
    const n = e.key === 'Home' ? 0 : e.key === 'End' ? L.length - 1 : e.key === 'ArrowLeft' ? (i + 1) % L.length : (i - 1 + L.length) % L.length;
    e.preventDefault(); L[n].focus();
  };

  const n = layout.slots.length + 1; // + the collapse button
  const item = (s: DockSlot, k: number) => {
    const style = { ['--k' as string]: k + 1 } as CSSProperties;
    const tab = k === activeIdx ? 0 : -1;
    if (s.key === 'more') return (
      <button key="more" ref={moreRef} type="button" className="xd-i xd-mo" style={style} data-xd-roving="" tabIndex={tab} data-testid="expert-dock-more"
        aria-expanded={moreOpen} aria-controls="xd-more" aria-label={aria('بیشتر', s.badge)} onClick={() => setMoreOpen((o) => !o)}>
        <span className="xd-ic"><DockIc n="more" /><Bd b={s.badge} /></span><span className="xd-lb">بیشتر</span>
      </button>);
    const on = Boolean(s.href && p.isActive(s.href));
    return (
      <Link key={s.key} href={s.href!} className={`xd-i${s.key === 'pay' ? ' two' : ''}`} style={style} data-xd-roving="" tabIndex={tab} data-testid={`expert-dock-${s.key}`}
        aria-current={on ? 'page' : undefined} aria-label={aria(s.label, s.badge)}>
        <span className="xd-ic"><DockIc n={TILE_ICON[s.href!] ?? s.key} /><Bd b={s.badge} /></span><span className="xd-lb">{s.label}</span>
      </Link>);
  };
  // desktop separators around «عملکرد من» like the old dock's middle slot
  const kids: ReactNode[] = [];
  layout.slots.forEach((s, k) => {
    if (bp === 'desktop' && s.key === 'perf') kids.push(<span key="sep1" className="xd-sep" aria-hidden="true" />);
    kids.push(item(s, k));
    if (bp === 'desktop' && s.key === 'perf') kids.push(<span key="sep2" className="xd-sep" aria-hidden="true" />);
  });
  const tile = (t: MoreTile) => (
    <Link key={t.key} href={t.href!} className="xd-mt" aria-label={aria(t.label, t.badge)} onClick={() => setMoreOpen(false)} data-testid={`expert-dock-more-${t.key.replace(/^\//, '').replace(/\//g, '-')}`}>
      <span className="xd-ic"><DockIc n={TILE_ICON[t.key] ?? 'dot'} /><Bd b={t.badge} /></span>{t.label}
    </Link>);
  const blocked = ov.any;

  return (
    <>
      <div className={`xd-scrim${moreOpen ? ' on' : ''}`} onClick={() => setMoreOpen(false)} aria-hidden="true" />
      <section ref={panelRef} id="xd-more" className={`xd-more ${bp === 'mobile' ? 'sheet' : 'pop'}${moreOpen ? ' on' : ''}`} aria-label="بیشتر" inert={!moreOpen || undefined} data-testid="expert-dock-more-panel">
        {bp === 'mobile' && (p.assistant || p.chat) ? (
          <div className="xd-mrow">
            {p.assistant ? <button type="button" className="xd-mt" onClick={() => { setMoreOpen(false); p.assistant!.open(); }}><span className="xd-ic xd-av">{p.assistant.name.slice(0, 1)}</span>دستیار</button> : null}
            {p.chat ? <Link href={p.chat.href} className="xd-mt" onClick={() => setMoreOpen(false)} aria-label={p.chat.n ? `گفتگو، ${faDigits(p.chat.n)} پیام خوانده‌نشده` : 'گفتگو'}><span className="xd-ic"><DockIc n="chat" /></span>گفتگو{p.chat.n ? <b className="xd-bd r xd-inl" aria-hidden="true">{badgeText(p.chat.n)}</b> : null}</Link> : null}
          </div>) : null}
        {layout.more.map((g) => (
          <div key={g.id} data-testid={`expert-dock-more-group-${g.id}`}><h3>{g.title}</h3><div className="xd-mg">{g.items.map(tile)}</div></div>
        ))}
        <div className="xd-mfoot">
          <span className={p.healthOk ? 'ok' : 'chk'}>پشتیبانی تیم: {p.healthOk ? 'سامانه در دسترس است' : 'در حال بررسی سامانه'}</span>
          <button type="button" onClick={p.onLogout} disabled={p.logoutPending}><DockIc n="logout" /> {p.logoutPending ? 'در حال خروج…' : 'خروج'}</button>
        </div>
      </section>
      <div className="xd-wrap" inert={blocked || undefined}>
        <nav ref={dockRef} id="xd-dock" className={`xd-dock ${bp}${ready ? ' ready' : ''}`} aria-label="ناوبری اصلی" data-testid="expert-dock" data-bp={bp}
          style={{ ['--n' as string]: n, ['--xd-cols' as string]: layout.slots.length } as CSSProperties} inert={collapsed || undefined} onKeyDown={onKey}>
          <button type="button" className="xd-c" style={{ ['--k' as string]: 0 } as CSSProperties} aria-expanded={!collapsed} aria-controls="xd-dock"
            aria-label="جمع کردن منوی پایین" data-testid="expert-dock-collapse" onClick={() => apply('collapsed')}><DockIc n="chevr" /></button>
          {kids}
        </nav>
      </div>
      <button ref={handleRef} type="button" className="xd-hd" aria-expanded={collapsed} aria-controls="xd-dock" inert={!collapsed || blocked || undefined}
        aria-label={`باز کردن منوی پایین${layout.total ? `، ${faDigits(layout.total)} مورد تازه` : ''}`} data-testid="expert-dock-handle" data-total={layout.total} onClick={() => apply('expanded')}>
        {layout.total ? <b className="xd-bd g" aria-hidden="true" data-testid="expert-dock-handle-badge">{badgeText(layout.total)}</b> : null}
        <DockIc n="chevl" /><span className="xd-grip" />
      </button>
    </>
  );
}
