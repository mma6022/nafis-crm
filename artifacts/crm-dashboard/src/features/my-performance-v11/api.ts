import { fetchSalesShellMe } from '@/lib/sales-shell-me';
import { useQuery } from '@tanstack/react-query';

async function get<T>(path: string): Promise<T> {
  const r = await fetch(`/api${path}`, { credentials: 'include' });
  const body = await r.json().catch(() => null);
  if (r.status === 404) throw Object.assign(new Error('not_found'), { status: 404, body });
  if (r.status === 403) throw Object.assign(new Error('forbidden'), { status: 403, body });
  if (!r.ok) throw Object.assign(new Error((body as { error?: string } | null)?.error || `HTTP ${r.status}`), { status: r.status, body });
  return body as T;
}

export type MpDelta = { kind: 'up' | 'down' | 'flat' | 'none' | 'unit'; pct: number };
export type MpMetric = { value: number; delta: MpDelta };
export type MpMe = {
  enabled: boolean;
  access: 'manager' | 'expert' | 'trainee' | 'none';
  v12?: boolean;
  canView: boolean;
  self: { salespersonId: number; name: string; trainee: boolean; teamName: string | null } | null;
};
export type MpReport = {
  access: MpMe['access'];
  period: 'day' | 'week' | 'month' | 'custom';
  range: { from: string; to: string; fromIso: string; toIso: string; label: string; previousLabel: string; complete: boolean };
  incomplete: boolean;
  self: {
    salespersonId: number; name: string; teamName: string | null; trainee: boolean;
    calls: MpMetric; outbound: MpMetric; inbound: MpMetric; answered: MpMetric; noAnswer: MpMetric;
    durationSec: MpMetric; newCustomers: MpMetric; filed: MpMetric; signed: MpMetric;
    baleChats: MpMetric; baleMessages: MpMetric; followups: { done: number; due: number };
  };
  team: {
    name: string | null; rank: number | null; of: number;
    averages: { calls: number; newCustomers: number; filed: number; signed: number; baleMessages: number };
  } | null;
  trend: { kind: 'hour' | 'day'; columns: { key: string; label: string; value: number; current: boolean }[] };
};

export function useMyWorkFlags(uid: number | null | undefined, enabled: boolean) {
  return useQuery({
    queryKey: ['sales-shell-me-mp', uid ?? 0],
    enabled: Boolean(uid) && enabled,
    queryFn: async () => {
      let b: { myPerformanceV1?: boolean };
      try { b = await fetchSalesShellMe(); }
      catch (e) { if ((e as { status?: number }).status) return { on: false }; throw e; }
      return { on: b.myPerformanceV1 === true };
    },
    staleTime: 60_000,
    refetchInterval: 5 * 60_000,
    retry: false,
  });
}

export function useMyWorkMe(enabled: boolean) {
  return useQuery({
    queryKey: ['my-work-me'],
    enabled,
    queryFn: () => get<MpMe>('/my-work/me'),
    retry: false,
    staleTime: 30_000,
  });
}

export function useMyWorkReport(enabled: boolean, q: { period?: string; from?: string; to?: string }) {
  const p = new URLSearchParams();
  if (q.period) p.set('period', q.period);
  if (q.from) p.set('from', q.from);
  if (q.to) p.set('to', q.to);
  const path = `/my-work${p.toString() ? `?${p}` : ''}`;
  // t1068: «بازهٔ دلخواه» waits for both dates (the API answers 400 without them); a 4xx is never retried.
  const rangeReady = q.period !== 'custom' || Boolean(q.from && q.to);
  return useQuery({
    queryKey: ['my-work', path],
    enabled: enabled && rangeReady,
    queryFn: () => get<MpReport>(path),
    retry: (n, e) => { const st = (e as { status?: number })?.status; return !(st != null && st >= 400 && st < 500) && n < 1; },
    staleTime: 30_000,
  });
}
