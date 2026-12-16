import { useEffect, useMemo, useRef, useState } from "react";
import rrweb from "./vendor/rrweb";
import "./vendor/rrweb.css";
import "./monitoring.css";
import { MONITOR_BLOCK_CLASS } from "./mask";
import { useMonitoringMe, useMonitoringPresence, type MonPresenceUser } from "./api";

function ago(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 10) return "همین حالا";
  if (s < 60) return s + " ثانیه پیش";
  const m = Math.round(s / 60);
  if (m < 60) return m + " دقیقه پیش";
  const h = Math.round(m / 60);
  return h + " ساعت پیش";
}

/** Read-only live mirror of one user's CRM screen via an rrweb Replayer in live mode. */
function LiveViewer({ user, onClose }: { user: MonPresenceUser; onClose: () => void }) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [status, setStatus] = useState<"connecting" | "waiting" | "live" | "ended">("connecting");

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    host.innerHTML = "";
    let replayer: any = null;
    const pre: any[] = [];
    let haveSnapshot = false;

    const fit = () => {
      if (!replayer || !host) return;
      const iframe: HTMLIFrameElement | undefined = replayer.iframe;
      const wrapper: HTMLElement | undefined = replayer.wrapper;
      if (!iframe || !wrapper) return;
      const w = Number(iframe.getAttribute("width")) || iframe.offsetWidth || 1;
      const h = Number(iframe.getAttribute("height")) || iframe.offsetHeight || 1;
      const scale = Math.min(host.clientWidth / w, 1.4);
      wrapper.style.transformOrigin = "top right";
      wrapper.style.transform = "scale(" + scale + ")";
      host.style.height = Math.round(h * scale) + "px";
    };

    const build = () => {
      replayer = new rrweb.Replayer(pre, {
        liveMode: true,
        root: host,
        showWarning: false,
        showDebug: false,
        mouseTail: { lineWidth: 3, strokeStyle: "#ef4444", duration: 800 },
        blockClass: MONITOR_BLOCK_CLASS,
        UNSAFE_replayCanvas: false,
        insertStyleRules: ["*{caret-color:transparent!important}"],
      });
      replayer.startLive(pre[0] && pre[0].timestamp ? pre[0].timestamp - 50 : undefined);
      setStatus("live");
      // make the mirror strictly non-interactive
      if (replayer.iframe) replayer.iframe.setAttribute("tabindex", "-1");
      requestAnimationFrame(fit);
    };

    const resetForSnapshot = () => {
      try { replayer?.pause?.(); } catch { /* ignore */ }
      replayer = null; haveSnapshot = false; pre.length = 0;
      if (host) host.innerHTML = "";
    };
    const feed = (ev: any) => {
      // A fresh full snapshot (type 2) begins a clean mirror: rebuild from it (covers first view and any watcher re-join).
      if (ev && ev.type === 2 && replayer) resetForSnapshot();
      if (!replayer) {
        pre.push(ev);
        if (ev && ev.type === 2) haveSnapshot = true;
        if (haveSnapshot) build();
      } else {
        try { replayer.addEvent(ev); } catch { /* ignore malformed */ }
        fit();
      }
    };

    const es = new EventSource("/api/user-monitoring/stream/" + user.userId, { withCredentials: true });
    es.onopen = () => setStatus((s) => (s === "connecting" ? "waiting" : s));
    es.onmessage = (m) => {
      try {
        const data = JSON.parse(m.data) as { type?: string; event?: unknown };
        if (data.type === "rrweb") feed(data.event);
        else if (data.type === "hello") setStatus((s) => (s === "connecting" ? "waiting" : s));
      } catch { /* ignore keepalive */ }
    };
    es.onerror = () => { /* EventSource auto-reconnects */ };

    const ro = new ResizeObserver(() => fit());
    ro.observe(host);

    return () => {
      es.close();
      ro.disconnect();
      try { replayer?.pause?.(); } catch { /* ignore */ }
      if (host) host.innerHTML = "";
      setStatus("ended");
    };
  }, [user.userId]);

  return (
    <div className="mon-viewer">
      <div className="mon-viewer-head">
        <div>
          <b>{user.name}</b>
          <span className="mon-sub">{user.roleName} · {user.title || user.route}</span>
        </div>
        <div className="mon-viewer-actions">
          <span className={"mon-live-dot " + (status === "live" ? "on" : "")} />
          <span className="mon-sub">{status === "live" ? "در حال نمایش زنده" : status === "waiting" ? "در انتظار تصویر کاربر…" : status === "connecting" ? "در حال اتصال…" : "پایان"}</span>
          <button type="button" className="mon-btn" onClick={onClose}>بستن</button>
        </div>
      </div>
      <div className="mon-viewer-stage">
        <div className="mon-viewer-host" ref={hostRef} />
        <div className="mon-viewer-shield" aria-hidden="true" title="فقط مشاهده — امکان تغییر وجود ندارد" />
      </div>
      <p className="mon-readonly-note">این نمایش فقط‌خواندنی است؛ هیچ کلیک یا تایپی به صفحهٔ کاربر ارسال نمی‌شود.</p>
    </div>
  );
}

function PresenceRow({ u, active, onPick }: { u: MonPresenceUser; active: boolean; onPick: () => void }) {
  return (
    <button type="button" className={"mon-item" + (active ? " is-on" : "")} onClick={onPick}>
      <span className="mon-item-main">
        <b>{u.name}</b>
        <span className="mon-sub">{u.roleName}</span>
      </span>
      <span className="mon-item-page" title={u.route}>{u.title || u.route}</span>
      <span className="mon-item-meta">
        <span className={"mon-pill " + (u.idle ? "idle" : "active")}>{u.idle ? "بی‌کار" : "فعال"}</span>
        <span className="mon-pill device">{u.deviceType === "mobile" ? "موبایل" : "دسکتاپ"}</span>
        <span className="mon-sub">{ago(u.lastActivityAgoMs)}</span>
        {u.watching ? <span className="mon-pill watching">در حال نمایش</span> : null}
      </span>
    </button>
  );
}

export default function MonitoringPage() {
  const me = useMonitoringMe(true);
  const canView = Boolean(me.data?.canView);
  const presence = useMonitoringPresence(canView);
  const [picked, setPicked] = useState<number | null>(null);
  const users = presence.data?.users ?? [];
  const selected = useMemo(() => users.find((u) => u.userId === picked) ?? null, [users, picked]);

  if (me.isLoading) return <div className="mon-page"><p className="mon-lead">در حال بارگذاری…</p></div>;
  if (!me.data?.enabled) return <div className="mon-page"><div className="mon-note muted">این بخش هنوز فعال نشده است.</div></div>;
  if (!canView) return <div className="mon-page"><div className="mon-note bad">شما به این بخش دسترسی ندارید.</div></div>;

  return (
    <div className="mon-page">
      <p className="mon-lead">کاربرانی که همین حالا وارد سیستم هستند. روی هر کاربر بزنید تا صفحهٔ او را زنده و فقط‌خواندنی ببینید. این نمایش بدون نیاز به اجازهٔ کاربر است و فقط برای نظارت مدیریتی به کار می‌رود.</p>
      <div className="mon-grid">
        <div className="mon-list" aria-label="کاربران فعال">
          <div className="mon-list-head">
            <span>{users.length} کاربر فعال</span>
            {presence.isFetching ? <span className="mon-sub">در حال به‌روزرسانی…</span> : null}
          </div>
          {users.length === 0 ? (
            <div className="mon-note muted">هیچ کاربری همین حالا آنلاین نیست.</div>
          ) : (
            users.map((u) => <PresenceRow key={u.userId} u={u} active={u.userId === picked} onPick={() => setPicked(u.userId)} />)
          )}
        </div>
        <div className="mon-stage-col">
          {selected ? (
            <LiveViewer key={selected.userId} user={selected} onClose={() => setPicked(null)} />
          ) : (
            <div className="mon-empty">
              <p>برای دیدن صفحهٔ زندهٔ یک کاربر، از فهرست سمت راست یکی را انتخاب کنید.</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
