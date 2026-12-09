/* t1122 «کمپین‌های پیام انبوه» (history) + /bale-broadcast/new (wizard). Mockup view=history (basic ticks: no delivered / seen columns).
   flag.bale_broadcast_v1 OFF or no bale.broadcast.view → a short «not available» card; the nav item is hidden as well. */
import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useLocation, useRoute, useSearch } from 'wouter';
import { jalaliToIso, tehranPersianParts } from '@/lib/jalali';
import { bc, BcErr, download, fa, faN, faDate, campaignName, STATUS_FA, PAUSE_FA, SOURCE_FA, useBroadcastMe, type Campaign } from './api';
import { I } from './ui';
import Wizard from './Wizard';

type List = { tabs: Record<string, number>; campaigns: Campaign[] };
const TABS: Array<[string, string]> = [['all', 'همه'], ['sending', 'در حال ارسال'], ['scheduled', 'زمان‌بندی‌شده'], ['sent', 'ارسال‌شده'], ['paused', 'متوقف']];
const errMsg = (e: unknown) => (e instanceof BcErr ? e.message : 'انجام نشد.');

function Cells({ c }: { c: Campaign }) {
  const n = c.counts;
  const reach = (n?.recipients ?? 0) - (n?.skippedNoBale ?? 0);
  if (!n || (!n.sent && !n.failed && c.status === 'scheduled')) return <div className="cnts"><div className="cn2"><div className="v">{faN(c.audience?.ok ?? reach)}</div><div className="l">مخاطب</div></div></div>;
  const a: Array<[string, number, string]> = [['مخاطب', reach, ''], ['ارسال‌شده', n.sent, ''], ['ناموفق', n.failed, 'f'], ['لغو دریافت', n.optedOut, '']];
  if (n.cancelled) a.push(['لغو شده', n.cancelled, '']);
  if (c.status !== 'scheduled') a.push(['کلیک', n.clicked ?? 0, '']); // r3: recipients who clicked a tracked link/button (mockup «کلیک روی دکمه»)
  return <div className="cnts">{a.map(([l, v, k]) => <div key={l} className={`cn2 ${k === 'f' && v > 0 ? 'f' : ''}`}><div className="v">{faN(v)}</div><div className="l">{l}</div></div>)}</div>;
}
function Modal({ title, children, onClose }: { title: string; children: React.ReactNode; onClose: () => void }) {
  return <div className="bbx-modal" role="dialog" aria-modal="true" aria-label={title} onClick={onClose}><div className="card" onClick={(e) => e.stopPropagation()}><div className="ch"><h2>{title}</h2><div className="end"><button type="button" className="ib sm44" aria-label="بستن" onClick={onClose}><I n="x" /></button></div></div>{children}</div></div>;
}
function Reschedule({ c, onDone }: { c: Campaign; onDone: (msg?: string) => void }) {
  const p = tehranPersianParts(new Date(c.scheduledAt ?? Date.now()));
  const [v, setV] = useState(`${fa(p.year)}/${fa(String(p.month).padStart(2, '0'))}/${fa(String(p.day).padStart(2, '0'))}`);
  const hm = new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Tehran', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(c.scheduledAt ?? Date.now()));
  const [t, setT] = useState(fa(hm));
  const [err, setErr] = useState<string | null>(null);
  const en = (s: string) => s.replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)));
  const go = async () => {
    const [y, m, d] = en(v).split(/[/-]/).map(Number); const [h, mi] = en(t).split(':').map(Number);
    const iso = jalaliToIso(y, m, d, h, mi); if (!iso) { setErr('تاریخ یا ساعت درست نیست.'); return; }
    try { await bc(`/broadcast/campaigns/${c.id}/reschedule`, { body: { scheduled_at: iso } }); onDone('زمان ارسال عوض شد'); } catch (e) { setErr(errMsg(e)); }
  };
  return <><div className="fgrid"><div className="fld"><label>تاریخ</label><div className="inp"><I n="cal" /><input aria-label="تاریخ" value={v} onChange={(e) => setV(e.target.value)} style={{ background: 'none', border: 0, outline: 0, flex: 1 }} /></div></div>
    <div className="fld"><label>ساعت</label><div className="inp"><I n="clock" /><input aria-label="ساعت" value={t} onChange={(e) => setT(e.target.value)} style={{ background: 'none', border: 0, outline: 0, flex: 1 }} /></div></div></div>
    {err ? <div className="perm" style={{ marginTop: 10, color: 'var(--red)' }}><I n="alert" /><span>{err}</span></div> : null}
    <div className="row" style={{ marginTop: 14 }}><span className="sp" /><button type="button" className="btn ghost" onClick={() => onDone()}>انصراف</button><button type="button" className="btn" onClick={() => void go()}>ذخیره</button></div></>;
}
function CampCard({ c, can, act }: { c: Campaign; can: boolean; act: (c: Campaign, a: string) => void }) {
  const s = STATUS_FA[c.status];
  const tot = Math.max(1, (c.counts?.recipients ?? 0) - (c.counts?.optedOut ?? 0) - (c.counts?.skippedNoBale ?? 0));
  const pct = Math.round(((c.counts?.sent ?? 0) + (c.counts?.failed ?? 0)) / tot * 100);
  const B = (a: string, ic: string, t: string, cls = 'ghost') => <button type="button" key={a} className={`btn ${cls} sm`} onClick={() => act(c, a)} data-testid={`bbx-${a}-${c.id}`}><I n={ic} />{t}</button>;
  const acts = !can ? [] : c.status === 'sending' ? [B('pause', 'pause', 'توقف موقت'), B('cancel', 'stop', 'لغو ارسال', 'danger')]
    : c.status === 'scheduled' ? [B('reschedule', 'clock', 'ویرایش زمان'), B('cancel', 'x', 'لغو کمپین', 'danger')]
    : c.status === 'paused' ? [B('resume', 'play', 'ادامه‌ی ارسال', ''), B('cancel', 'stop', 'لغو ارسال', 'danger')]
    : c.status === 'completed' && c.counts?.failed ? [B('retry', 'retry', 'ارسال دوباره‌ی ناموفق‌های موقت')] : [];
  return <article className="card camp" data-testid={`bbx-camp-${c.id}`}><div className="ct"><div style={{ flex: 1, minWidth: 0 }}><h3>{campaignName(c)}</h3><div className="ex">{c.text.replace(/\s+/g, ' ').slice(0, 110)}{c.text.length > 110 ? '…' : ''}</div></div><span className={`pill ${s.c}`}>{s.t}</span></div>
    <div className="mt2"><span><I n="cal" />{faDate(c.startedAt ?? c.scheduledAt ?? c.createdAt)}</span><span><I n="user" />{c.createdBy.name}</span><span><I n="users" />{SOURCE_FA[c.sourceType]}</span></div>
    {c.status === 'paused' && c.pausedReason ? <div className="perm" style={{ margin: '4px 0 10px' }}><I n="alert" /><span>{PAUSE_FA[c.pausedReason] ?? c.pausedReason}</span></div> : null}
    <Cells c={c} />
    {c.status === 'sending' || c.status === 'paused' ? <div className="prog"><div className={`bar ${c.status === 'paused' ? 'paused' : ''}`}><i style={{ width: `${pct}%` }} /></div><b>{faN(c.counts?.sent ?? 0)} از {faN(tot)}</b></div> : null}
    <div className="cacts">{acts}{c.status !== 'scheduled' ? B('csv', 'download', 'فهرست مخاطبین') : null}</div></article>;
}
function AdminPanel() {
  const qc = useQueryClient();
  const g = useQuery<{ roles: Array<{ slug: string; name: string; send: boolean; view: boolean; fixed: boolean }>; rate: number }>({ queryKey: ['bbx-grants'], queryFn: () => bc('/broadcast/grants') });
  const [err, setErr] = useState<string | null>(null);
  const set = async (role: string, permission: string, on: boolean) => { setErr(null); try { await bc('/broadcast/grants', { method: 'PUT', body: { role, permission, on } }); await g.refetch(); } catch (e) { setErr(errMsg(e)); } };
  const rate = async (n: number) => { try { await bc('/broadcast/rate', { method: 'PUT', body: { rate: n } }); await g.refetch(); await qc.invalidateQueries({ queryKey: ['bale-broadcast-me'] }); } catch (e) { setErr(errMsg(e)); } };
  if (!g.data) return null;
  return <section className="card" style={{ marginTop: 16 }} data-testid="bbx-admin"><div className="ch"><h2>دسترسی و سرعت ارسال</h2><span className="chip">فقط مدیر اصلی</span></div>
    <div className="rt"><div className="rr hd2"><span>نقش</span><span>دیدن کمپین‌ها</span><span>ارسال پیام انبوه</span></div>
      {g.data.roles.map((r) => <div key={r.slug} className="rr"><div className="nm"><span className="name">{r.name}</span>{r.fixed ? <span className="lockic" title="ادمین همیشه دسترسی دارد" aria-label="ادمین همیشه دسترسی دارد" role="img" data-testid="bbx-admin-lock"><I n="lock" /></span> : null}</div>
        {(['view', 'send'] as const).map((k) => { const on = r[k]; const perm = k === 'send' ? 'bale.broadcast.send' : 'bale.broadcast.view';
          return <button type="button" key={k} className={`tag ${on ? 'on' : ''}`} disabled={r.fixed || (k === 'view' && r.send)} aria-pressed={on} onClick={() => void set(r.slug, perm, !on)}>{on ? <I n="check" /> : null}{on ? 'دارد' : 'ندارد'}</button>; })}</div>)}</div>
    <div className="row" style={{ marginTop: 14, gap: 10 }}><b>سرعت ارسال</b><div className="segs" style={{ margin: 0 }}>{[1, 2, 3, 4, 5].map((n) => <button type="button" key={n} className={`sg ${g.data.rate === n ? 'on' : ''}`} onClick={() => void rate(n)}>{fa(n)} در ثانیه</button>)}</div></div>
    <div className="mute sm" style={{ marginTop: 8 }}>پیام‌های گفتگو همیشه در اولویت‌اند؛ هر ربات در هر لحظه فقط یک کمپین در حال ارسال دارد.</div>
    {err ? <div className="perm" style={{ marginTop: 10, color: 'var(--red)' }}><I n="alert" /><span>{err}</span></div> : null}</section>;
}
function History() {
  const me = useBroadcastMe().data;
  const [, nav] = useLocation();
  const done = new URLSearchParams(useSearch()).get('done') === '1';
  const [tab, setTab] = useState('all');
  const [modal, setModal] = useState<null | { c: Campaign; a: string }>(null);
  const [toast, setToast] = useState<string | null>(done ? 'کمپین ثبت شد و طبق زمان انتخاب‌شده ارسال می‌شود' : null);
  const q = useQuery<List>({ queryKey: ['bbx-campaigns', tab], enabled: !!me?.canView, refetchInterval: 5000, queryFn: () => bc<List>(`/broadcast/campaigns?status=${tab}`) });
  const say = (t?: string) => { if (t) { setToast(t); setTimeout(() => setToast(null), 3000); } };
  const run = async (c: Campaign, a: string) => {
    try {
      if (a === 'csv') { await download(`/broadcast/campaigns/${c.id}/recipients.csv`, `campaign-${c.id}.csv`); return; }
      if (a === 'pause') await bc(`/broadcast/campaigns/${c.id}/pause`, { body: {} });
      if (a === 'resume') await bc(`/broadcast/campaigns/${c.id}/resume`, { body: {} });
      if (a === 'cancel') await bc(`/broadcast/campaigns/${c.id}/cancel`, { body: {} });
      if (a === 'retry') { const r = await bc<{ retried: number }>(`/broadcast/campaigns/${c.id}/retry-failed`, { body: {} }); say(r.retried ? `${faN(r.retried)} پیام دوباره در صف رفت` : 'پیام ناموفق موقتی نبود'); }
      setModal(null); await q.refetch();
    } catch (e) { say(errMsg(e)); }
  };
  const act = (c: Campaign, a: string) => (a === 'cancel' || a === 'reschedule' ? setModal({ c, a }) : void run(c, a));
  if (me && (!me.enabled || !me.canView)) return <div className="bbx"><section className="card"><h2>کمپین‌های پیام انبوه</h2><p className="mute">این بخش برای شما فعال نیست.</p></section></div>;
  const tabs = q.data?.tabs ?? {};
  return <div className="bbx" data-testid="bbx-history">
    <div className="row histtop" style={{ marginBottom: 14 }}><div className="segs" style={{ margin: 0, flex: 1 }}>{TABS.map(([k, t]) => <button type="button" key={k} className={`sg ${tab === k ? 'on' : ''}`} onClick={() => setTab(k)}>{t} {tabs[k] ? <b>{faN(tabs[k])}</b> : null}</button>)}</div>
      {me?.canSend ? <button type="button" className="btn gold" onClick={() => nav('/bale-broadcast/new')} data-testid="bbx-new"><I n="mega" />ارسال پیام انبوه</button> : null}</div>
    {(q.data?.campaigns ?? []).map((c) => <CampCard key={c.id} c={c} can={!!me?.canSend} act={act} />)}
    {q.data && !q.data.campaigns.length ? <section className="card"><p className="mute" style={{ margin: 0 }}>کمپینی در این بخش نیست.</p></section> : null}
    {me?.isMainAdmin ? <AdminPanel /> : null}
    {modal?.a === 'cancel' ? <Modal title="این کمپین لغو شود؟" onClose={() => setModal(null)}><p className="mute" style={{ marginTop: 0 }}>پیام‌های ارسال‌نشده‌ی «{modal.c.name}» دیگر ارسال نمی‌شوند. پیام‌های ارسال‌شده پس گرفته نمی‌شوند.</p>
      <div className="row"><span className="sp" /><button type="button" className="btn ghost" onClick={() => setModal(null)}>انصراف</button><button type="button" className="btn danger" onClick={() => void run(modal.c, 'cancel')} data-testid="bbx-cancel-ok">لغو کمپین</button></div></Modal> : null}
    {modal?.a === 'reschedule' ? <Modal title="ویرایش زمان ارسال" onClose={() => setModal(null)}><Reschedule c={modal.c} onDone={(m) => { setModal(null); say(m); void q.refetch(); }} /></Modal> : null}
    {toast ? <div className="bbx-toast" role="status">{toast}</div> : null}
  </div>;
}
export default function BroadcastPage() {
  const [isNew] = useRoute('/bale-broadcast/new');
  return isNew ? <Wizard /> : <History />;
}
