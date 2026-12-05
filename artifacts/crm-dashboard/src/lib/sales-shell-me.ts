/** perf t1019: one shared GET /api/sales-shell/me for the three flag readers (sales-shell v2, bottom-nav v2, my-performance v1.1).
 *  They used to fire the same request 3× on every page load. Concurrent callers share one in-flight request and its answer
 *  for 5 s; each caller keeps its own query key, interval and error handling. */
export type SalesShellMe = { v2?: boolean; bottomNavV2?: boolean; myPerformanceV1?: boolean; [k: string]: unknown };
let shared: { at: number; p: Promise<SalesShellMe> } | null = null;
export function fetchSalesShellMe(): Promise<SalesShellMe> {
  const now = Date.now();
  if (shared && now - shared.at < 5_000) return shared.p;
  const p = fetch('/api/sales-shell/me', { credentials: 'include' }).then(async (r) => {
    if (!r.ok) throw Object.assign(new Error(`HTTP ${r.status}`), { status: r.status });
    return (await r.json()) as SalesShellMe;
  });
  shared = { at: now, p };
  p.catch(() => { if (shared?.p === p) shared = null; });
  return p;
}
