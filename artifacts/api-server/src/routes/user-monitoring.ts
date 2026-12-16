/**
 * t1227 «مانیتورینگ کاربران» (flag.user_monitoring_v1, absent = OFF).
 *   GET  /user-monitoring/me               → { enabled, canView }  (any signed-in user)
 *   POST /user-monitoring/presence         → heartbeat {route,title,deviceType,idle}; 404 while OFF
 *   GET  /user-monitoring/watch-signal     → SSE control channel for the caller's own client (told when an admin is watching)
 *   POST /user-monitoring/events           → the caller's client posts its own rrweb events; relayed live to watching admins only
 *   GET  /user-monitoring/presence         → live board of active users           (monitor only)
 *   GET  /user-monitoring/stream/:userId   → SSE live rrweb relay of that user     (monitor only; audited start/stop)
 *   GET  /user-monitoring/audit            → recent watch sessions                 (monitor only)
 * VIEW-ONLY: the admin side never sends anything back into a watched session. Nothing is persisted except the watch audit.
 */
import express, { Router, type IRouter } from "express";
import type { AuthUser } from "../lib/auth";
import {
  addControl, canMonitor, ensureMonitoringSchema, listPresence, monitoringOn,
  recentWatchSessions, recordPresence, relayEvent, startWatch,
} from "../lib/user-monitoring";

const user = (res: any) => res.locals.authUser as AuthUser;
const notFound = (res: any) => res.status(404).json({ error: "not_found", message: "پیدا نشد." });
const forbidden = (res: any) => res.status(403).json({ error: "forbidden", message: "دسترسی ندارید." });

/** flag gate shared by every route except /me. */
const flagOn = (res: any): boolean => {
  if (!monitoringOn()) { notFound(res); return false; }
  return true;
};
/** admin-monitor gate (flag + permission). */
const monitorOnly = (res: any): boolean => {
  if (!flagOn(res)) return false;
  if (!canMonitor(user(res))) { forbidden(res); return false; }
  return true;
};

const sseHeaders = (res: any) => {
  res.setHeader("Content-Type", "text/event-stream");
  res.setHeader("Cache-Control", "private, no-store");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  res.flushHeaders?.();
};

const r: IRouter = Router();

r.get("/user-monitoring/me", (_req, res) => {
  const on = monitoringOn();
  res.setHeader("Cache-Control", "private, no-store");
  res.json({ enabled: on, canView: on && canMonitor(user(res)) });
});

r.post("/user-monitoring/presence", express.json({ limit: "16kb" }), (req, res) => {
  if (!flagOn(res)) return;
  const b = (req.body ?? {}) as Record<string, unknown>;
  recordPresence(user(res), {
    route: String(b.route ?? "/"),
    title: String(b.title ?? ""),
    deviceType: b.deviceType === "mobile" ? "mobile" : "desktop",
    idle: Boolean(b.idle),
  });
  res.json({ ok: true });
});

// The caller's own client posts the rrweb events it recorded; they are relayed only to admins watching THIS caller.
r.post("/user-monitoring/events", express.json({ limit: "12mb" }), (req, res) => {
  if (!flagOn(res)) return;
  const b = (req.body ?? {}) as { events?: unknown };
  const events = Array.isArray(b.events) ? b.events : [];
  let delivered = 0;
  for (const ev of events) delivered += relayEvent(user(res).id, ev);
  res.json({ ok: true, watching: delivered > 0 });
});

// Control channel for the caller's own client: emits { type:"record", watching } whenever an admin starts/stops watching it.
r.get("/user-monitoring/watch-signal", (req, res) => {
  if (!flagOn(res)) return;
  sseHeaders(res);
  const me = user(res).id;
  const unsubscribe = addControl(me, (data) => res.write("data: " + data + "\n\n"));
  const heartbeat = setInterval(() => res.write(": hb\n\n"), 15000);
  req.on("close", () => { clearInterval(heartbeat); unsubscribe(); });
});

r.get("/user-monitoring/presence", (_req, res) => {
  if (!monitorOnly(res)) return;
  res.setHeader("Cache-Control", "private, no-store");
  res.json({ users: listPresence() });
});

r.get("/user-monitoring/audit", (_req, res) => {
  if (!monitorOnly(res)) return;
  res.setHeader("Cache-Control", "private, no-store");
  res.json({ sessions: recentWatchSessions(100) });
});

// Live, read-only rrweb relay of one user to the watching admin. Start/stop is audited via startWatch().
r.get("/user-monitoring/stream/:userId", (req, res) => {
  if (!monitorOnly(res)) return;
  const userId = Number(req.params.userId);
  if (!Number.isInteger(userId) || userId <= 0) { res.status(400).json({ error: "bad_user" }); return; }
  ensureMonitoringSchema();
  sseHeaders(res);
  res.write("data: " + JSON.stringify({ type: "hello", userId }) + "\n\n");
  const { stop } = startWatch(user(res).id, userId, (data) => res.write("data: " + data + "\n\n"));
  const heartbeat = setInterval(() => res.write(": hb\n\n"), 15000);
  req.on("close", () => { clearInterval(heartbeat); stop(); });
});

export default r;
