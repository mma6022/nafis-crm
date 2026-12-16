/**
 * t1227 «مانیتورینگ کاربران» — admin live view of what each signed-in CRM user is seeing and doing, VIEW-ONLY.
 * flag.user_monitoring_v1 (absent = OFF): while OFF nothing is recorded or streamed and every route 404/403s.
 * Access: plain system admin by default; sales managers and other roles only if an admin grants users.monitor to their role.
 * No DOM capture is persisted — presence lives in memory, rrweb events are relayed live only. Watch sessions are audited.
 */
import { execute, queryRow, queryRows } from "./crm-db";
import type { AuthUser } from "./auth";

export const MONITORING_FLAG = "flag.user_monitoring_v1";
export const MONITOR_PERMISSION = "users.monitor";

export function monitoringOn(): boolean {
  try {
    return queryRow<{ value: string }>("SELECT value FROM call_queue_settings WHERE key=?", [MONITORING_FLAG])?.value === "1";
  } catch {
    return false;
  }
}

/** Plain system admin (role 'admin' and NOT a sales manager) always may monitor. Anyone else — including a
 *  sales manager (served as role 'admin' with salesManager=true) — only if their base role was granted users.monitor. */
export function canMonitor(user: AuthUser | undefined | null): boolean {
  if (!user) return false;
  if (user.role === "admin" && !user.salesManager) return true;
  const base = user.baseRole ?? user.role;
  try {
    return queryRows<{ hit: number }>("SELECT 1 AS hit FROM role_permissions WHERE role_slug=? AND permission=?", [base, MONITOR_PERMISSION]).length > 0;
  } catch {
    return false;
  }
}

let schemaReady = false;
export function ensureMonitoringSchema(): void {
  if (schemaReady) return;
  execute("CREATE TABLE IF NOT EXISTS monitor_watch_sessions (id INTEGER PRIMARY KEY AUTOINCREMENT, admin_user_id INTEGER NOT NULL, watched_user_id INTEGER NOT NULL, started_at TEXT NOT NULL, ended_at TEXT)");
  execute("CREATE INDEX IF NOT EXISTS idx_monitor_watch_watched ON monitor_watch_sessions(watched_user_id, started_at)");
  schemaReady = true;
}

// ---------------------------------------------------------------------------
// Presence (in-memory only, never persisted)
// ---------------------------------------------------------------------------
type PresenceEntry = {
  userId: number; name: string; username: string; role: string; roleName: string;
  route: string; title: string; deviceType: string; idle: boolean;
  lastActivityAt: number; lastHeartbeatAt: number; connectedAt: number;
};
const presence = new Map<number, PresenceEntry>();
/** Drop a user from the board if no heartbeat within this window (tab closed / navigated away). */
export const PRESENCE_TTL_MS = 45_000;
/** Mark active users idle after this long with no real interaction, even if their client has not said so. */
export const IDLE_MS = 90_000;

export type PresenceInput = { route: string; title: string; deviceType?: string; idle?: boolean };

export function recordPresence(user: AuthUser, input: PresenceInput): void {
  const now = Date.now();
  const prev = presence.get(user.id);
  const idle = Boolean(input.idle);
  presence.set(user.id, {
    userId: user.id,
    name: user.fullName || user.username,
    username: user.username,
    role: user.baseRole ?? user.role,
    roleName: user.roleName,
    route: String(input.route || "/").slice(0, 300),
    title: String(input.title || "").slice(0, 200),
    deviceType: input.deviceType === "mobile" ? "mobile" : "desktop",
    idle,
    lastActivityAt: idle ? prev?.lastActivityAt ?? now : now,
    lastHeartbeatAt: now,
    connectedAt: prev?.connectedAt ?? now,
  });
}

export type PresenceView = {
  userId: number; name: string; username: string; role: string; roleName: string;
  route: string; title: string; deviceType: string; idle: boolean;
  lastActivityAgoMs: number; connectedAtMs: number; watching: boolean;
};

export function listPresence(): PresenceView[] {
  const now = Date.now();
  for (const [id, p] of presence) if (now - p.lastHeartbeatAt > PRESENCE_TTL_MS) presence.delete(id);
  return [...presence.values()]
    .map((p) => ({
      userId: p.userId, name: p.name, username: p.username, role: p.role, roleName: p.roleName,
      route: p.route, title: p.title, deviceType: p.deviceType,
      idle: p.idle || now - p.lastActivityAt > IDLE_MS,
      lastActivityAgoMs: now - p.lastActivityAt,
      connectedAtMs: p.connectedAt,
      watching: watcherCount(p.userId) > 0,
    }))
    .sort((a, b) => a.name.localeCompare(b.name, "fa"));
}

/** Test/maintenance helper: forget all in-memory presence. */
export function resetPresence(): void {
  presence.clear();
}

// ---------------------------------------------------------------------------
// Live relay — rrweb events to watching admins, and a record on/off control signal to the watched client
// ---------------------------------------------------------------------------
type Sink = (data: string) => void;
/** admins currently watching a given user id (they receive rrweb events) */
const watchers = new Map<number, Set<Sink>>();
/** the watched user's own client control channels (told when to start/stop recording) */
const controls = new Map<number, Set<Sink>>();

export function watcherCount(userId: number): number {
  return watchers.get(userId)?.size ?? 0;
}

function controlPayload(userId: number): string {
  return JSON.stringify({ type: "record", watching: watcherCount(userId) > 0 });
}

function signalControl(userId: number): void {
  const payload = controlPayload(userId);
  for (const sink of controls.get(userId) ?? []) {
    try { sink(payload); } catch { /* a dead sink is cleaned up on its own close */ }
  }
}

/** A watched user's client opens its control channel; it is told immediately whether anyone is watching. */
export function addControl(userId: number, sink: Sink): () => void {
  let set = controls.get(userId);
  if (!set) { set = new Set(); controls.set(userId, set); }
  set.add(sink);
  try { sink(controlPayload(userId)); } catch { /* ignore */ }
  return () => {
    set!.delete(sink);
    if (set!.size === 0) controls.delete(userId);
  };
}

/** An admin starts watching a user: audited, registered, and (if first watcher) the client is told to record. */
export function startWatch(adminId: number, userId: number, sink: Sink): { sessionId: number; stop: () => void } {
  ensureMonitoringSchema();
  const sessionId = execute(
    "INSERT INTO monitor_watch_sessions(admin_user_id,watched_user_id,started_at) VALUES(?,?,?)",
    [adminId, userId, new Date().toISOString()],
  );
  let set = watchers.get(userId);
  if (!set) { set = new Set(); watchers.set(userId, set); }
  set.add(sink);
  // Always (re)signal so EVERY watcher join makes the client emit a fresh full snapshot, not only the first.
  signalControl(userId);
  let stopped = false;
  const stop = () => {
    if (stopped) return;
    stopped = true;
    const s = watchers.get(userId);
    if (s) { s.delete(sink); if (s.size === 0) watchers.delete(userId); }
    try { execute("UPDATE monitor_watch_sessions SET ended_at=? WHERE id=? AND ended_at IS NULL", [new Date().toISOString(), sessionId]); } catch { /* ignore */ }
    signalControl(userId);
  };
  return { sessionId, stop };
}

/** Relay one rrweb event to every admin watching this user. Returns how many admins it reached. */
export function relayEvent(userId: number, event: unknown): number {
  const set = watchers.get(userId);
  if (!set || set.size === 0) return 0;
  const payload = JSON.stringify({ type: "rrweb", event });
  let n = 0;
  for (const sink of set) {
    try { sink(payload); n++; } catch { /* ignore */ }
  }
  return n;
}

export type WatchSessionRow = { id: number; adminUserId: number; watchedUserId: number; startedAt: string; endedAt: string | null };
export function recentWatchSessions(limit = 50): WatchSessionRow[] {
  ensureMonitoringSchema();
  return queryRows<WatchSessionRow>(
    "SELECT id, admin_user_id AS adminUserId, watched_user_id AS watchedUserId, started_at AS startedAt, ended_at AS endedAt FROM monitor_watch_sessions ORDER BY id DESC LIMIT ?",
    [Math.max(1, Math.min(limit, 500))],
  );
}

/** Test helper: forget all live watchers/controls without touching the audit table. */
export function resetRelay(): void {
  watchers.clear();
  controls.clear();
}
