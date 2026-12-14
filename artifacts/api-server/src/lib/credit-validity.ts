/**
 * t1158: ONE place that decides how long a finished credit check (اعتبارسنجی / رتبه‌سنجی) stays valid.
 * Source of truth = the admin setting «اعتبار اعتبارسنجی» (smc_settings section 'valid' → credit: {mode:'hours'|'forever', hours}).
 * Read-only (never seeds or writes). A sane default (24 h) is used ONLY when the setting is missing/unreadable.
 * Validity is always computed as completed_at + the CURRENT setting, never from a value stamped at creation time,
 * so changing 24 h → 48 h makes the reports of the last 48 h valid again without touching any row.
 */
import { queryRow } from "./crm-db";

export const DEFAULT_CREDIT_VALID_HOURS = 24;
const HOUR_MS = 3_600_000;
const EPOCH_ISO = new Date(0).toISOString();

/** Hours a finished credit check stays valid; null = forever (the setting's «همیشه»). */
export function creditValidHours(): number | null {
  try {
    const r = queryRow<{ payload_json: string }>("SELECT payload_json FROM smc_settings WHERE section='valid'");
    if (!r) return DEFAULT_CREDIT_VALID_HOURS;
    const credit = (JSON.parse(r.payload_json) as { credit?: { mode?: string; hours?: unknown } } | null)?.credit;
    if (!credit) return DEFAULT_CREDIT_VALID_HOURS;
    if (credit.mode === "forever") return null;
    const h = Number(credit.hours);
    return Number.isFinite(h) && h > 0 ? h : DEFAULT_CREDIT_VALID_HOURS;
  } catch { return DEFAULT_CREDIT_VALID_HOURS; }
}

/** ISO cutoff: a check completed at or after it is still valid ('forever' → the epoch). */
export function creditFreshCutoffIso(nowMs: number = Date.now(), hours: number | null = creditValidHours()): string {
  return hours == null ? EPOCH_ISO : new Date(nowMs - hours * HOUR_MS).toISOString();
}

/** ISO instant a check completed at `completedAt` stops being valid (null = never expires). */
export function creditFreshUntilIso(completedAt: string, hours: number | null = creditValidHours()): string | null {
  if (hours == null) return null;
  const t = Date.parse(completedAt);
  return Number.isFinite(t) ? new Date(t + hours * HOUR_MS).toISOString() : null;
}

/** True when a check completed at `completedAt` is still inside the validity window. */
export function creditIsFresh(completedAt: string | null | undefined, nowMs: number = Date.now(), hours: number | null = creditValidHours()): boolean {
  if (!completedAt) return false;
  const t = Date.parse(completedAt);
  if (!Number.isFinite(t)) return false;
  return hours == null ? true : t >= nowMs - hours * HOUR_MS;
}
