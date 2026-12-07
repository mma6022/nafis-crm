/* t1042 «آمار بازدید سایت» client. flag.site_analytics_v1 off → enabled:false / 404. */
import { useQuery } from "@tanstack/react-query";

const base = () => (import.meta.env.BASE_URL || "/").replace(/\/$/, "");

export type SaMe = { enabled: boolean; flag: string; canView: boolean };
export type SaKpis = {
  visits: number; visitors: number; pageviews: number; clicks: number;
  avgVisitSeconds: number | null; avgPageSeconds: number | null; bounceRate: number | null; pagesPerVisit: number | null; beaconVisits: number;
};
export type SaLive = { visitors: number; windowSeconds: number; pages: { path: string; title: string | null; visitors: number }[]; devices: Record<string, number> };
export type SaPage = {
  path: string; title: string | null; pageviews: number; previousPageviews: number; visitors: number; entries: number; exits: number;
  exitRate: number | null; avgSeconds: number | null; avgScroll: number | null; clicks: number;
};
export type SaReport = {
  range: { from: string; to: string; days: number }; previous: { from: string; to: string }; generatedAt: string;
  live: SaLive; kpis: SaKpis; previousKpis: SaKpis; peak: { value: number; atTs: number | null };
  hourly: { hour: number; pageviews: number; visits: number }[]; heatmap: number[][];
  daily: { day: string; visits: number; visitors: number; pageviews: number }[];
  pages: SaPage[];
  clickMap: null | {
    path: string; pageviews: number;
    sections: { key: string | null; label: string; clicks: number; share: number }[];
    elements: { label: string; section: string | null; target: string | null; kind: string; clicks: number; ctr: number | null; mobile: number }[];
  };
  channels: { key: string; visits: number }[]; referrers: { host: string; visits: number }[];
  utm: { source: string | null; medium: string | null; campaign: string | null; visits: number; pageviews: number }[];
  entryPages: { path: string; visits: number }[];
  devices: { key: string; visits: number }[]; os: { key: string; visits: number }[]; browsers: { key: string; visits: number }[];
  dataSources: { beaconVisits: number; nginxVisits: number; firstBeaconDay: string | null; firstNginxDay: string | null };
};

async function get<T>(path: string): Promise<T> {
  const r = await fetch(`${base()}/api${path}`, { credentials: "include" });
  if (!r.ok) {
    let msg = "بارگذاری گزارش ممکن نشد.";
    try { const j = await r.json(); msg = j.message || (typeof j.error === "string" && /[\u0600-\u06FF]/.test(j.error) ? j.error : msg); } catch { /* keep */ }
    throw Object.assign(new Error(msg), { status: r.status });
  }
  return r.json() as Promise<T>;
}

export function useSiteAnalyticsMe(enabled: boolean) {
  return useQuery({ queryKey: ["site-analytics-me"], queryFn: () => get<SaMe>("/site-analytics/me"), enabled, staleTime: 60_000, retry: false });
}
export function useSiteAnalyticsReport(from: string, to: string, page: string | null, enabled: boolean) {
  const q = new URLSearchParams({ from, to, ...(page ? { page } : {}) });
  return useQuery({
    queryKey: ["site-analytics-report", from, to, page], queryFn: () => get<SaReport>(`/site-analytics/report?${q}`),
    enabled, refetchInterval: 60_000, placeholderData: (prev) => prev, retry: false,
  });
}
export function useSiteAnalyticsLive(enabled: boolean) {
  return useQuery({ queryKey: ["site-analytics-live"], queryFn: () => get<SaLive>("/site-analytics/live"), enabled, refetchInterval: 15_000, retry: false });
}
