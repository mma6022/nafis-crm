/* t1113 «اعلام عمومی»: composer (title, text, audience, optional expiry) + list of what was sent with who has / has not acknowledged.
   Reachable for announcements.publish (admin / sales manager by default; an admin can grant it to a role in «کاربران»).
   The audience picker is new: the app had no reusable user picker (the page-access one is inline) — all / role / team / specific users. */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Megaphone, Send } from 'lucide-react';
import { api, errText } from '@/lib/goods-api';
import { ErrorState, SkeletonPanel } from '@/components/CrmShell';
import { useAnnMe, type AnnRecipient, type AnnRow, type AudDir, type Audience } from './api';
import './news-popup.css';

const fa = (n: number | string) => String(n).replace(/[0-9]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[+d]);
const when = (iso: string | null) => { if (!iso) return ''; const d = new Date(iso); return Number.isNaN(d.getTime()) ? '' : new Intl.DateTimeFormat('fa-IR-u-ca-persian', { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Tehran' }).format(d); };
const EXPIRY = [['', 'بدون انقضا'], ['1', '۱ ساعت'], ['8', '۸ ساعت'], ['24', '۱ روز'], ['72', '۳ روز'], ['168', '۷ روز']] as const;
const MODES: Array<[Audience['mode'], string]> = [['users', 'افراد مشخص'], ['roles', 'نقش'], ['teams', 'تیم'], ['all', 'همه']];
const LIST = ['ann-list'] as const, DIR = ['ann-dir'] as const;

function Chips<T extends string | number>({ items, sel, onSel }: { items: Array<{ id: T; name: string; sub?: string }>; sel: T[]; onSel: (v: T[]) => void }) {
  return <ul className="ann-list">{items.map((i) => { const on = sel.includes(i.id); return <li key={String(i.id)}><button type="button" className={on ? 'on' : ''} aria-pressed={on} onClick={() => onSel(on ? sel.filter((x) => x !== i.id) : [...sel, i.id])}>
    <span className="ck">{on ? <Check size={12} /> : null}</span><span><b>{i.name}</b>{i.sub ? <small>{i.sub}</small> : null}</span></button></li>; })}</ul>;
}

function Composer({ dir }: { dir: AudDir }) {
  const qc = useQueryClient();
  const [title, setTitle] = useState(''); const [body, setBody] = useState(''); const [mode, setMode] = useState<Audience['mode']>('users');
  const [userIds, setUserIds] = useState<number[]>([]); const [roles, setRoles] = useState<string[]>([]); const [teamIds, setTeamIds] = useState<number[]>([]);
  const [q, setQ] = useState(''); const [exp, setExp] = useState(''); const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const count = mode === 'all' ? dir.users.length : mode === 'users' ? userIds.length
    : dir.users.filter((u) => (mode === 'roles' ? roles.includes(u.role) : u.teamId != null && teamIds.includes(u.teamId))).length;
  const users = dir.users.filter((u) => !q.trim() || u.name.includes(q.trim()) || u.roleName.includes(q.trim()) || (u.teamName ?? '').includes(q.trim()));
  const send = useMutation({
    mutationFn: () => api.post<{ id: number; recipients: number }>('/announcements', {
      title, body, audience: mode === 'all' ? { mode } : mode === 'users' ? { mode, userIds } : mode === 'roles' ? { mode, roles } : { mode, teamIds },
      expiresAt: exp ? new Date(Date.now() + Number(exp) * 3600_000).toISOString() : null }),
    onSuccess: (r) => { setMsg({ ok: true, text: `برای ${fa(r.recipients)} نفر ارسال شد؛ هنگام ورود یا کار با سیستم می‌بینند.` }); setTitle(''); setBody(''); setUserIds([]); setRoles([]); setTeamIds([]); void qc.invalidateQueries({ queryKey: LIST }); },
    onError: (e) => setMsg({ ok: false, text: errText(e) }),
  });
  const can = title.trim().length >= 2 && body.trim().length > 0 && count > 0 && !send.isPending;
  return <form className="panel ann-f" onSubmit={(e) => { e.preventDefault(); setMsg(null); send.mutate(); }} data-testid="announcement-composer">
    <h3><Megaphone size={16} style={{ verticalAlign: '-3px', marginInlineEnd: 6 }} />اعلام عمومی تازه</h3>
    <div><label htmlFor="ann-title">عنوان</label><input id="ann-title" type="text" maxLength={120} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="مثال: جلسه‌ی فوری فردا" data-testid="input-ann-title" /></div>
    <div><label htmlFor="ann-body">متن اعلام</label><textarea id="ann-body" maxLength={4000} value={body} onChange={(e) => setBody(e.target.value)} placeholder="متن کامل را بنویسید؛ خط‌های جدید حفظ می‌شوند." data-testid="textarea-ann-body" /><div className="ann-cnt">{fa(body.length)} / ۴٬۰۰۰</div></div>
    <div><label>مخاطبان</label>
      <div className="ann-modes" role="tablist">{MODES.map(([m, l]) => <button type="button" key={m} role="tab" aria-selected={mode === m} className={mode === m ? 'is-on' : ''} onClick={() => setMode(m)} data-testid={`ann-mode-${m}`}>{l}</button>)}</div>
    </div>
    {mode === 'users' ? <div className="ann-pick"><div className="ann-pick-tools"><input value={q} onChange={(e) => setQ(e.target.value)} placeholder="جست‌وجوی نام، نقش یا تیم" aria-label="جست‌وجوی کاربر" />
      <button type="button" onClick={() => setUserIds([...new Set([...userIds, ...users.map((u) => u.id)])])}>انتخاب همه‌ی نتیجه‌ها</button><button type="button" onClick={() => setUserIds([])}>پاک کردن</button></div>
      <Chips items={users.map((u) => ({ id: u.id, name: u.name, sub: [u.roleName, u.teamName].filter(Boolean).join(' · ') }))} sel={userIds} onSel={setUserIds} /></div> : null}
    {mode === 'roles' ? <div className="ann-pick"><Chips items={dir.roles.map((r) => ({ id: r.slug, name: r.name, sub: `${fa(dir.users.filter((u) => u.role === r.slug).length)} نفر` }))} sel={roles} onSel={setRoles} /></div> : null}
    {mode === 'teams' ? <div className="ann-pick">{dir.teams.length ? <Chips items={dir.teams.map((t) => ({ id: t.id, name: t.name, sub: `${fa(dir.users.filter((u) => u.teamId === t.id).length)} نفر` }))} sel={teamIds} onSel={setTeamIds} /> : <p className="ann-sum">تیمی تعریف نشده است.</p>}</div> : null}
    <div><label htmlFor="ann-exp">انقضا (اختیاری)</label><select id="ann-exp" value={exp} onChange={(e) => setExp(e.target.value)} data-testid="select-ann-expiry">{EXPIRY.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select></div>
    <p className="ann-sum" data-testid="ann-count">{count ? `برای ${fa(count)} نفر ارسال می‌شود. مخاطبان همین حالا ثبت می‌شوند.` : 'هنوز مخاطبی انتخاب نشده است.'}</p>
    {msg ? <div className={msg.ok ? 'subtle-note' : 'gp-alert'} role={msg.ok ? 'status' : 'alert'}>{msg.text}</div> : null}
    <div className="ann-acts"><button className="btn btn-primary" type="submit" disabled={!can} data-testid="button-ann-send"><Send size={15} />{send.isPending ? 'در حال ارسال…' : 'ارسال اعلام'}</button></div>
  </form>;
}

function Row({ a }: { a: AnnRow }) {
  const qc = useQueryClient();
  const [open, setOpen] = useState(false);
  const rec = useQuery({ queryKey: ['ann-rec', a.id], enabled: open, queryFn: () => api.get<{ recipients: AnnRecipient[] }>(`/announcements/${a.id}/recipients`) });
  const wd = useMutation({ mutationFn: () => api.post(`/announcements/${a.id}/withdraw`, {}), onSuccess: () => qc.invalidateQueries({ queryKey: LIST }) });
  const pct = a.total ? Math.round((a.acked / a.total) * 100) : 0;
  const state = a.withdrawnAt ? 'پس‌گرفته شد' : a.expired ? 'منقضی شد' : null;
  return <article className="ann-row" data-testid={`ann-row-${a.id}`}>
    <header><b>{a.title}</b>{state ? <span className="ann-tag warn">{state}</span> : <span className="ann-tag">فعال</span>}</header>
    <small>{a.fromName ?? ''} · {when(a.createdAt)}{a.expiresAt ? ` · انقضا ${when(a.expiresAt)}` : ''}</small>
    <div className="ann-bar" aria-hidden="true"><i style={{ width: `${pct}%` }} /></div>
    <small data-testid={`ann-ack-${a.id}`}>{fa(a.acked)} از {fa(a.total)} نفر «متوجه شدم» زده‌اند</small>
    <div className="ann-acts"><button type="button" className="ann-link" onClick={() => setOpen(!open)} data-testid={`button-ann-open-${a.id}`}>{open ? 'بستن فهرست' : 'چه کسانی دیده‌اند؟'}</button>
      {!a.withdrawnAt && !a.expired ? <button type="button" className="ann-link" disabled={wd.isPending} onClick={() => { if (window.confirm('این اعلام برای کسانی که هنوز ندیده‌اند پس گرفته شود؟')) wd.mutate(); }}>پس‌گرفتن</button> : null}</div>
    {open ? rec.isLoading ? <small>در حال خواندن…</small> : <ul className="ann-rec">{(rec.data?.recipients ?? []).map((r) => <li key={r.userId}><span>{r.name} <small>{r.roleName}</small></span>{r.ackedAt ? <span className="y">دیده · {when(r.ackedAt)}</span> : <span className="n">هنوز ندیده</span>}</li>)}</ul> : null}
  </article>;
}

export default function AnnouncementsPage() {
  const me = useAnnMe();
  const dir = useQuery({ queryKey: DIR, enabled: !!me.data?.canPublish, queryFn: () => api.get<AudDir>('/announcements/audience') });
  const list = useQuery({ queryKey: LIST, enabled: !!me.data?.canPublish, queryFn: () => api.get<{ items: AnnRow[] }>('/announcements') });
  if (me.isLoading) return <SkeletonPanel rows={4} />;
  if (!me.data?.enabled || !me.data.canPublish) return <section className="data-page"><div className="panel"><div className="empty-state"><strong>{me.data?.enabled ? 'دسترسی انتشار اعلام را ندارید' : 'این بخش فعال نیست'}</strong></div></div></section>;
  return <section className="data-page ann" data-testid="page-announcements">
    {dir.isLoading ? <SkeletonPanel rows={6} /> : dir.isError || !dir.data ? <ErrorState onRetry={() => dir.refetch()} /> : <Composer dir={dir.data} />}
    <div className="panel"><h3>اعلام‌های ارسال‌شده</h3>
      {list.isLoading ? <SkeletonPanel rows={3} /> : list.isError ? <ErrorState onRetry={() => list.refetch()} />
        : (list.data?.items ?? []).length ? <div className="ann-items">{list.data!.items.map((a) => <Row key={a.id} a={a} />)}</div> : <p className="ann-sum">هنوز اعلامی فرستاده نشده است.</p>}
    </div>
  </section>;
}
