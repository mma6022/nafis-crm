/**
 * «دانلود فایل اعتبارسنجی» (t1145, flag.credit_report_download_v1) — one button, used everywhere the credit result is shown.
 * Flag OFF (or no permission / customer out of scope) → GET /credit-checks/report-info is 404/403 → nothing is rendered and nothing else is called.
 * No result yet → the button stays but is disabled with a tooltip (title) and, for touch, a short tap message.
 * Download = authenticated fetch (session cookie, no token in the URL) → blob → file; the server names the file and writes the audit row.
 */
import "./credit-report.css";
import { useQuery } from "@tanstack/react-query";
import { Download, Loader2 } from "lucide-react";
import { useRef, useState } from "react";

export type CreditReportInfo = { enabled: true; customerId: number; checkId: number | null; completedAt: string | null; available: boolean };
export const CR_INFO_KEY = (customerId: number | null | undefined) => ["credit-report", "info", customerId ?? null] as const;
export function useCreditReportInfo(customerId: number | null | undefined) {
  return useQuery<CreditReportInfo | null>({
    queryKey: CR_INFO_KEY(customerId), enabled: Number.isInteger(customerId) && Number(customerId) > 0, retry: false, staleTime: 20_000,
    queryFn: async () => {
      try {
        const res = await fetch(`/api/credit-checks/report-info?customerId=${customerId}`, { credentials: "include", headers: { Accept: "application/json" } });
        return res.ok ? await res.json() as CreditReportInfo : null;
      } catch { return null; }
    },
  });
}
const NO_RESULT = "هنوز نتیجه‌ی اعتبارسنجی‌ای برای دانلود نیست.";
function fileNameOf(header: string | null, fallback: string): string {
  const star = /filename\*=UTF-8''([^;]+)/i.exec(header ?? "");
  if (star) { try { return decodeURIComponent(star[1]); } catch { /* fall through */ } }
  return /filename="?([^";]+)"?/i.exec(header ?? "")?.[1] ?? fallback;
}

export function CreditReportButton({ customerId, checkId, className, testId = "credit-report-btn", label = "دانلود فایل اعتبارسنجی" }:
  { customerId: number; checkId?: number | null; className?: string; testId?: string; label?: string }) {
  const info = useCreditReportInfo(customerId);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "tip" | "err"; text: string } | null>(null);
  const timer = useRef<number | undefined>(undefined);
  if (!info.data) return null; // flag OFF / no access / still loading
  const target = checkId ?? info.data.checkId;
  const available = checkId != null ? true : info.data.available;
  const say = (m: { kind: "tip" | "err"; text: string }) => { setMsg(m); window.clearTimeout(timer.current); timer.current = window.setTimeout(() => setMsg(null), 6000); };

  const download = async () => {
    if (!available || busy) return;
    setBusy(true); setMsg(null);
    try {
      const url = target != null ? `/api/credit-checks/${target}/report` : `/api/credit-checks/latest/report?customerId=${customerId}`;
      const res = await fetch(url, { credentials: "include", headers: { Accept: "application/pdf" } });
      if (!res.ok) {
        let text = "دانلود فایل انجام نشد. دوباره امتحان کن.";
        try { const j = await res.json(); if (typeof j?.error === "string" && /[\u0600-\u06FF]/.test(j.error)) text = j.error; } catch { /* keep default */ }
        if (res.status === 404 || res.status === 403) text = "این فایل برای شما در دسترس نیست.";
        say({ kind: "err", text }); return;
      }
      const blob = await res.blob();
      const name = fileNameOf(res.headers.get("Content-Disposition"), `credit-report-${customerId}.pdf`);
      const href = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = href; a.download = name; a.rel = "noopener"; document.body.appendChild(a); a.click(); a.remove();
      window.setTimeout(() => URL.revokeObjectURL(href), 30_000);
    } catch { say({ kind: "err", text: "اتصال برقرار نشد؛ دوباره امتحان کن." }); }
    finally { setBusy(false); }
  };

  return <span className={`crd${className ? ` ${className}` : ""}`} data-testid={`${testId}-wrap`}>
    <span className="crd-tip" title={available ? "دانلود فایل PDF نتیجه‌ی اعتبارسنجی" : NO_RESULT} onClick={() => { if (!available) say({ kind: "tip", text: NO_RESULT }); }}>
      <button type="button" className="crd-btn" disabled={!available || busy} aria-busy={busy || undefined} onClick={() => void download()} data-testid={testId}
        aria-describedby={!available ? `${testId}-hint` : undefined}>
        {busy ? <Loader2 size={18} className="crd-spin" aria-hidden="true" /> : <Download size={18} aria-hidden="true" />}
        <span>{busy ? "در حال آماده‌سازی…" : label}</span>
      </button>
    </span>
    {!available ? <span id={`${testId}-hint`} className="crd-sr">{NO_RESULT}</span> : null}
    {msg ? <span className={`crd-msg ${msg.kind}`} role={msg.kind === "err" ? "alert" : "status"} data-testid={`${testId}-msg`}>{msg.text}</span> : null}
  </span>;
}
