import { useQuery } from "@tanstack/react-query";

async function req<T>(path: string, init?: RequestInit): Promise<T> {
  const r = await fetch("/api" + path, { credentials: "include", ...init, headers: { "content-type": "application/json", ...(init?.headers || {}) } });
  const body = await r.json().catch(() => null);
  if (!r.ok) throw Object.assign(new Error((body as { message?: string; error?: string } | null)?.message || (body as { error?: string } | null)?.error || ("HTTP " + r.status)), { status: r.status, body });
  return body as T;
}

export type MonMe = { enabled: boolean; canView: boolean };
export type MonPresenceUser = {
  userId: number; name: string; username: string; role: string; roleName: string;
  route: string; title: string; deviceType: "desktop" | "mobile"; idle: boolean;
  lastActivityAgoMs: number; connectedAtMs: number; watching: boolean;
};
export type MonAuditSession = { id: number; adminUserId: number; watchedUserId: number; startedAt: string; endedAt: string | null };

export function useMonitoringMe(enabled: boolean) {
  return useQuery({
    queryKey: ["user-monitoring-me"],
    enabled,
    queryFn: () => req<MonMe>("/user-monitoring/me"),
    retry: false,
    staleTime: 30_000,
  });
}

export function useMonitoringPresence(enabled: boolean) {
  return useQuery({
    queryKey: ["user-monitoring-presence"],
    enabled,
    queryFn: () => req<{ users: MonPresenceUser[] }>("/user-monitoring/presence"),
    retry: false,
    refetchInterval: enabled ? 4000 : false,
    refetchIntervalInBackground: false,
  });
}

export function useMonitoringAudit(enabled: boolean) {
  return useQuery({
    queryKey: ["user-monitoring-audit"],
    enabled,
    queryFn: () => req<{ sessions: MonAuditSession[] }>("/user-monitoring/audit"),
    retry: false,
    staleTime: 10_000,
  });
}

/** Fire-and-forget heartbeat used by the background agent (keepalive so it survives a page unload). */
export function sendPresence(body: { route: string; title: string; deviceType: "desktop" | "mobile"; idle: boolean }): void {
  try {
    void fetch("/api/user-monitoring/presence", {
      method: "POST", credentials: "include", keepalive: true,
      headers: { "content-type": "application/json" }, body: JSON.stringify(body),
    }).catch(() => {});
  } catch { /* ignore */ }
}

/** Post a batch of rrweb events for the caller's own session. */
export async function sendEvents(events: unknown[]): Promise<void> {
  try {
    await fetch("/api/user-monitoring/events", {
      method: "POST", credentials: "include",
      headers: { "content-type": "application/json" }, body: JSON.stringify({ events }),
    });
  } catch { /* ignore */ }
}
