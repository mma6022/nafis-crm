import { useEffect, useRef } from "react";
import { useLocation } from "wouter";
import { HREF_LABELS } from "@/features/glass-ui/menu-tree";
import { buildRecordMaskOptions } from "./mask";
import { useMonitoringMe, sendPresence, sendEvents } from "./api";

const IDLE_AFTER_MS = 60_000;
const HEARTBEAT_MS = 15_000;

function titleForRoute(path: string): string {
  const p = path.split("?")[0];
  let best = "";
  for (const href of Object.keys(HREF_LABELS)) {
    if (href === "/") continue;
    if ((p === href || p.startsWith(href + "/")) && href.length > best.length) best = href;
  }
  if (best) return HREF_LABELS[best];
  if (p === "/" || p === "") return "نمای کلی";
  return document.title || p;
}

/**
 * t1227 — mounted once for every signed-in user. While flag.user_monitoring_v1 is OFF the /me query returns
 * enabled:false and this component does nothing (no heartbeat, no recording). While ON it sends a lightweight
 * presence heartbeat, and records its own screen with rrweb ONLY while an admin is watching (learned from the
 * watch-signal SSE channel). A fresh full snapshot is produced each time a watcher joins. The heavy rrweb
 * recorder bundle is dynamically imported, so it stays out of the initial app bundle for users nobody watches.
 */
export function MonitoringAgent() {
  const [location] = useLocation();
  const me = useMonitoringMe(true).data;
  const enabled = Boolean(me?.enabled);
  const lastActivity = useRef(Date.now());
  const locRef = useRef(location); locRef.current = location;

  const deviceType = (): "desktop" | "mobile" =>
    (typeof window !== "undefined" && window.matchMedia && window.matchMedia("(max-width: 640px)").matches) ? "mobile" : "desktop";

  useEffect(() => {
    if (!enabled) return;
    const bump = () => { lastActivity.current = Date.now(); };
    const evs = ["mousemove", "mousedown", "keydown", "scroll", "touchstart", "wheel", "click"] as const;
    for (const e of evs) window.addEventListener(e, bump, { passive: true, capture: true });
    return () => { for (const e of evs) window.removeEventListener(e, bump, { capture: true } as EventListenerOptions); };
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return;
    const beat = () => {
      const idle = document.hidden || Date.now() - lastActivity.current > IDLE_AFTER_MS;
      sendPresence({ route: locRef.current, title: titleForRoute(locRef.current), deviceType: deviceType(), idle });
    };
    beat();
    const id = window.setInterval(beat, HEARTBEAT_MS);
    const onVis = () => beat();
    document.addEventListener("visibilitychange", onVis);
    return () => { window.clearInterval(id); document.removeEventListener("visibilitychange", onVis); };
  }, [enabled]);

  useEffect(() => {
    if (!enabled) return;
    sendPresence({ route: location, title: titleForRoute(location), deviceType: deviceType(), idle: document.hidden });
  }, [enabled, location]);

  useEffect(() => {
    if (!enabled) return;
    let recordMod: { record: (o: Record<string, unknown>) => (() => void) | undefined } | null = null;
    let stopRec: (() => void) | null = null;
    let starting = false;
    let buffer: unknown[] = [];
    let flushTimer: number | null = null;
    let closed = false;
    const flush = () => { if (buffer.length) { const b = buffer; buffer = []; void sendEvents(b); } };
    const startRecording = async () => {
      if (stopRec || starting) return;
      starting = true;
      buffer = [];
      try {
        recordMod = await import("./vendor/rrweb");
        if (closed) { starting = false; return; }
        stopRec = recordMod.record({
          emit(event: unknown) { buffer.push(event); if (buffer.length >= 60) flush(); },
          recordCanvas: false,
          collectFonts: false,
          sampling: { mousemove: 50, scroll: 150, media: 800, input: "last" },
          ...buildRecordMaskOptions(),
        }) ?? null;
        flushTimer = window.setInterval(flush, 1000);
      } catch { stopRec = null; }
      finally { starting = false; }
    };
    // A watcher joined while we are already recording: emit a fresh full snapshot so that new admin sees the current screen.
    const refreshSnapshot = () => {
      try { (recordMod?.record as unknown as { takeFullSnapshot?: (full?: boolean) => void } | undefined)?.takeFullSnapshot?.(true); } catch { /* ignore */ }
    };
    const stopRecording = () => {
      if (flushTimer) { window.clearInterval(flushTimer); flushTimer = null; }
      flush();
      if (stopRec) { try { stopRec(); } catch { /* ignore */ } stopRec = null; }
      buffer = [];
    };
    const es = new EventSource("/api/user-monitoring/watch-signal", { withCredentials: true });
    es.onmessage = (m) => {
      try {
        const data = JSON.parse(m.data) as { type?: string; watching?: boolean };
        if (data && data.type === "record") {
          if (data.watching) { if (stopRec) refreshSnapshot(); else void startRecording(); }
          else stopRecording();
        }
      } catch { /* ignore keepalive */ }
    };
    return () => { closed = true; es.close(); stopRecording(); };
  }, [enabled]);

  return null;
}

export default MonitoringAgent;
