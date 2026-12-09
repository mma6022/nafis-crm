/* t1122 «ربات اصلی نفیس وام» card on «ربات‌های بله» (BotsTab). Renders nothing unless flag.bale_broadcast_v1 is ON and the user has
   bale.broadcast.view (the «ارسال پیام انبوه» button needs bale.broadcast.send). Mockup: bale-broadcast/index.html?view=bots. */
import { useQuery } from '@tanstack/react-query';
import { useLocation } from 'wouter';
import { bc, faDate, faN, faTime, fa, campaignName, STATUS_FA, useBroadcastMe, type Overview, type Campaign } from './api';
import { I, Lt } from './ui';

export function campLine(c: Campaign) {
  const n = c.counts;
  if (c.status === 'sending' || c.status === 'paused') return <><b>{faN(n?.sent ?? 0)}</b> از {faN((n?.recipients ?? 0) - (n?.optedOut ?? 0))} ارسال شد</>;
  if (c.status === 'completed') return <><b>{faN(n?.sent ?? 0)}</b> ارسال‌شده</>;
  return <><b>{faN(c.audience?.ok ?? n?.recipients ?? 0)}</b> نفر</>;
}
export const campWhen = (c: Campaign) => c.startedAt ? `شروع ${faTime(c.startedAt)}` : faDate(c.scheduledAt ?? c.createdAt);

export default function MainBotCard() {
  const me = useBroadcastMe().data;
  const [, nav] = useLocation();
  const on = !!me?.enabled && !!me.canView;
  const ov = useQuery<Overview>({ queryKey: ['bale-broadcast-overview'], enabled: on, refetchInterval: 15_000, queryFn: () => bc<Overview>('/broadcast/overview') });
  if (!on) return null;
  const o = ov.data; const st = o?.bot?.status ?? 'off';
  return <div className="bbx" data-testid="bbx-main-bot">
    <section className="card botmain"><div className="bm-top"><div className="bm-av">ن</div>
      <div className="bm-id"><h2>ربات اصلی {o?.bot?.name ?? 'نفیس وام'} <span className="chip gold">مشترک</span>
        {st === 'on' ? <span className="pill p-green">وصل</span> : st === 'err' ? <span className="pill p-red">خطای توکن</span> : <span className="pill p-gray">قطع</span>}</h2>
        {o?.bot?.username ? <button type="button" className="uname" aria-label="کپی نام کاربری ربات" onClick={() => void navigator.clipboard?.writeText(`@${o.bot!.username}`).catch(() => undefined)}><Lt>@{o.bot.username}</Lt><I n="copy" /></button> : null}</div>
      <div className="bm-actions">
        {me.canSend ? <button type="button" className="btn gold lg" disabled={!o?.ready} title={o?.ready ? undefined : o?.reason ?? undefined} onClick={() => nav('/bale-broadcast/new')} data-testid="bbx-send-btn"><I n="mega" />ارسال پیام انبوه</button> : null}
        <button type="button" className="btn ghost" onClick={() => nav('/bale-broadcast')}><I n="shield" />{me.isMainAdmin ? 'تنظیمات' : 'کمپین‌ها'}</button></div></div>
      {o && !o.ready ? <div className="perm" style={{ margin: '0 0 12px' }}><I n="alert" /><span>{o.reason}</span></div> : null}
      <div className="bm-stats">
        <div><div className="v">{faN(o?.stats.started)}<small>نفر</small></div><div className="l">ربات را شروع کرده‌اند</div></div>
        <div><div className="v">{faN(o?.stats.reachable)}<small>نفر</small></div><div className="l">قابل دریافت پیام تبلیغاتی</div></div>
        <div><div className="v">{faN(o?.stats.optedOut)}<small>نفر</small></div><div className="l">لغو دریافت کرده‌اند</div></div>
        <div><div className="v">{o?.stats.lastBroadcastAt ? <>{faDate(o.stats.lastBroadcastAt, false)}<small>{faTime(o.stats.lastBroadcastAt)}</small></> : '—'}</div><div className="l">آخرین ارسال انبوه</div></div></div>
      <div className="bm-camps"><div className="hd"><b>کمپین‌های اخیر</b><span className="sp" /><button type="button" className="lnk" onClick={() => nav('/bale-broadcast')}>همه‌ی کمپین‌ها <I n="chevl" /></button></div>
        {(o?.recent ?? []).length ? o!.recent.map((c) => {
          const s = STATUS_FA[c.status]; const tot = Math.max(1, (c.counts?.recipients ?? 0) - (c.counts?.optedOut ?? 0)); const pct = Math.round(((c.counts?.sent ?? 0) / tot) * 100);
          return <div key={c.id} className="mini"><div><div className="nm2">{campaignName(c)}</div><div className="sub2">{campWhen(c)}، {c.createdBy.name}</div></div>
            <span className={`pill ${s.c}`}>{s.t}</span>
            {c.status === 'sending' || c.status === 'paused' ? <div className="minibar" aria-label={`${fa(pct)}٪ ارسال شد`}><i style={{ width: `${pct}%` }} /></div> : <div />}
            <div className="c4">{campLine(c)}</div></div>;
        }) : <div className="mute sm" style={{ padding: '10px 0' }}>هنوز کمپینی ارسال نشده است.</div>}
      </div></section>
    <div className="h3">ربات‌های کارشناسان</div>
  </div>;
}
