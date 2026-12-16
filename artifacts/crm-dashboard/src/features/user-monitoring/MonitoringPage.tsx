import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { Info } from "lucide-react";
import { useGetAuthSession, getGetAuthSessionQueryKey } from "@workspace/api-client-react";
import { toPersianDigits } from "@/lib/customer-id";
import rrweb from "./vendor/rrweb";
import "./vendor/rrweb.css";
import "./monitoring.css";
import { MONITOR_BLOCK_CLASS } from "./mask";
import { useMonitoringMe, useMonitoringPresence, type MonPresenceUser } from "./api";

const fa = (v: unknown) => toPersianDigits(v);

function ago(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  if (s < 10) return "همین حالا";
  if (s < 60) return fa(s) + " ثانیه پیش";
  const m = Math.round(s / 60);
  if (m < 60) return fa(m) + " دقیقه پیش";
  const h = Math.round(m / 60);
  return fa(h) + " ساعت پیش";
}

/** Read-only live mirror of one user's CRM screen via an rrweb Replayer in live mode. */
function LiveViewer({ user, self, onClose }: { user: MonPresenceUser; self: boolean; onClose: () => void }) {
  const hostRef = useRef<HTMLDivElement | null>(null);
  const [status, setStatus] = useState<"connecting" | "waiting" | "live" | "ended">("connecting");

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return;
    host.innerHTML = "";
    let replayer: any = null;
    const pre: any[] = [];
    let haveSnapshot = false;

    // Scale the mirror to fit the stage in both directions (contain), anchored to the top-right (RTL).
    const fit = () => {
      if (!replayer || !host) return;
      // Read the replay iframe from the DOM: rrweb sets its width/height attributes only once the
      // first snapshot is rebuilt, which can be after the replayer is constructed.
      const iframe = (host.querySelector(".replayer-wrapper iframe") as HTMLIFrameElement | null) || (replayer.iframe as HTMLIFrameElement | undefined);
      const wrapper = (host.querySelector(".replayer-wrapper") as HTMLElement | null) || (replayer.wrapper as HTMLElement | undefined);
      if (!iframe || !wrapper) return;
      const w = Number(iframe.getAttribute("width")) || 0;
      const h = Number(iframe.getAttribute("height")) || 0;
      // Not sized yet: wait for the attribute change instead of scaling by a bogus 1x1.
      if (w < 2 || h < 2) return;
      // Mobile: shape the stage like the recorded screen so a phone recording fills it.
      const stage = host.parentElement;
      if (stage && window.innerWidth <= 860) stage.style.aspectRatio = w + " / " + h;
      const availH = host.clientHeight || h;
      const scale = Math.min(host.clientWidth / w, availH / h, 1.4);
      wrapper.style.transformOrigin = "top right";
      wrapper.style.transform = "scale(" + scale + ")";
      wrapper.style.right = "0";
      wrapper.style.left = "auto";
      wrapper.style.position = "absolute";
      wrapper.style.top = "0";
    };

    const build = () => {
      replayer = new rrweb.Replayer(pre, {
        liveMode: true,
        root: host,
        showWarning: false,
        showDebug: false,
        mouseTail: { lineWidth: 3, strokeStyle: "#16a34a", duration: 800 },
        blockClass: MONITOR_BLOCK_CLASS,
        UNSAFE_replayCanvas: false,
        insertStyleRules: ["*{caret-color:transparent!important}"],
      });
      replayer.startLive(pre[0] && pre[0].timestamp ? pre[0].timestamp - 50 : undefined);
      setStatus("live");
      if (replayer.iframe) replayer.iframe.setAttribute("tabindex", "-1");
      requestAnimationFrame(fit);
    };

    const resetForSnapshot = () => {
      try { replayer?.pause?.(); } catch { /* ignore */ }
      replayer = null; haveSnapshot = false; pre.length = 0;
      if (host) host.innerHTML = "";
    };
    const feed = (ev: any) => {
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
    // Refit when rrweb resizes the replay iframe (snapshot rebuilt, watched user resized the window).
    const mo = new MutationObserver(() => fit());
    mo.observe(host, { subtree: true, childList: true, attributes: true, attributeFilter: ["width", "height"] });

    return () => {
      es.close();
      ro.disconnect();
      mo.disconnect();
      try { replayer?.pause?.(); } catch { /* ignore */ }
      if (host) host.innerHTML = "";
      setStatus("ended");
    };
  }, [user.userId]);

  return (
    <div className="mon-viewer">
      <div className="mon-viewer-head">
        <div>
          <b>{user.name}</b>{self ? <span className="mon-pill you">شما</span> : null}
          <span className="mon-sub">{user.roleName} · {user.title || user.route}</span>
        </div>
        <div className="mon-viewer-actions">
          <span className={"mon-live-dot " + (status === "live" ? "on" : "")} aria-hidden="true" />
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

function PresenceRow({ u, active, self, onPick }: { u: MonPresenceUser; active: boolean; self: boolean; onPick: () => void }) {
  return (
    <button type="button" className={"mon-item" + (active ? " is-on" : "")} aria-pressed={active} onClick={onPick}>
      <span className="mon-item-main">
        <b>{u.name}</b>
        {self ? <span className="mon-pill you">شما</span> : null}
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

const INTRO_SHORT = "کاربران آنلاین و صفحهٔ فعلی‌شان را زنده و فقط‌خواندنی ببینید.";
const INTRO_FULL = "روی هر کاربر بزنید تا صفحهٔ او را زنده و فقط‌خواندنی ببینید. این نمایش بدون نیاز به اجازهٔ کاربر است و فقط برای نظارت مدیریتی به کار می‌رود. مدیر فقط می‌بیند و نمی‌تواند روی صفحهٔ کاربر کلیک کند یا چیزی تایپ کند.";

export default function MonitoringPage() {
  const me = useMonitoringMe(true);
  const canView = Boolean(me.data?.canView);
  const presence = useMonitoringPresence(canView);
  const { data: session } = useGetAuthSession({ query: { queryKey: getGetAuthSessionQueryKey(), retry: false } });
  const myId = session?.user?.id != null ? Number(session.user.id) : null;
  const [picked, setPicked] = useState<number | null>(null);
  const [tipOpen, setTipOpen] = useState(false);
  const users = useMemo(() => {
    const list = [...(presence.data?.users ?? [])];
    // the admin's own session is labelled «شما» and listed last (never hidden)
    return list.sort((a, b) => Number(a.userId === myId) - Number(b.userId === myId));
  }, [presence.data, myId]);
  const selected = useMemo(() => users.find((u) => u.userId === picked) ?? null, [users, picked]);

  // Desktop: the grid runs from its top down to the bottom of the viewport, minus the bottom dock clearance.
  const gridRef = useRef<HTMLDivElement | null>(null);
  useLayoutEffect(() => {
    const el = gridRef.current;
    if (!el) return;
    const apply = () => {
      if (window.innerWidth <= 860) { el.style.removeProperty("--mon-grid-h"); return; }
      const top = el.getBoundingClientRect().top + window.scrollY;
      const page = el.closest(".mon-page") as HTMLElement | null;
      const padBottom = page ? parseFloat(getComputedStyle(page).paddingBottom) || 0 : 24;
      const h = Math.max(420, Math.floor(window.innerHeight - top - Math.max(padBottom, 16)));
      el.style.setProperty("--mon-grid-h", h + "px");
    };
    apply();
    window.addEventListener("resize", apply);
    const ro = new ResizeObserver(apply);
    if (el.parentElement) ro.observe(el.parentElement);
    return () => { window.removeEventListener("resize", apply); ro.disconnect(); };
  }, [me.data, canView]);

  if (me.isLoading) return <div className="mon-page"><p className="mon-lead">در حال بارگذاری…</p></div>;
  if (!me.data?.enabled) return <div className="mon-page"><div className="mon-note muted">این بخش هنوز فعال نشده است.</div></div>;
  if (!canView) return <div className="mon-page"><div className="mon-note bad">شما به این بخش دسترسی ندارید.</div></div>;

  return (
    <div className="mon-page">
      <p className="mon-lead mon-intro">
        <span>{INTRO_SHORT}</span>
        <span className={"mon-info" + (tipOpen ? " open" : "")}>
          <button type="button" className="mon-info-btn" aria-label="توضیح بیشتر" aria-expanded={tipOpen} aria-describedby="mon-intro-tip"
            onClick={() => setTipOpen((v) => !v)} onBlur={() => setTipOpen(false)}>
            <Info size={16} aria-hidden="true" />
          </button>
          <span role="tooltip" id="mon-intro-tip" className="mon-tip">{INTRO_FULL}</span>
        </span>
      </p>
      <div className="mon-grid" ref={gridRef}>
        <div className="mon-list" aria-label="کاربران فعال">
          <div className="mon-list-head">
            <span>{fa(users.length)} کاربر فعال</span>
            {presence.isFetching ? <span className="mon-sub">در حال به‌روزرسانی…</span> : null}
          </div>
          {users.length === 0 ? (
            <div className="mon-note muted">هیچ کاربری همین حالا آنلاین نیست.</div>
          ) : (
            users.map((u) => <PresenceRow key={u.userId} u={u} active={u.userId === picked} self={u.userId === myId} onPick={() => setPicked(u.userId)} />)
          )}
        </div>
        <div className="mon-stage-col">
          {selected ? (
            <LiveViewer key={selected.userId} user={selected} self={selected.userId === myId} onClose={() => setPicked(null)} />
          ) : (
            <div className="mon-empty">
              <p className="mon-empty-desktop">برای دیدن صفحهٔ زندهٔ یک کاربر، از فهرست سمت راست یکی را انتخاب کنید.</p>
              <p className="mon-empty-mobile">از فهرست بالا یکی را انتخاب کنید.</p>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
