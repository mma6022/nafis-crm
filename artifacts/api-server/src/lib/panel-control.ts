/**
 * t1000 «کنترل پنل CRM» (Mohammad t1000u / t1001u / t1003u) — the manager owns when «کارهای امروز» closes.
 *
 * What «the panel closes at 18:00» really was (found before this change): the per-minute job `dpTick` in daily-plan.ts closed every expert's
 * «کارهای امروز» plan at DP_CLOSE_MIN = 18:00 Tehran (hard-coded), turned the open items into «انجام‌نشده» and carried them to the next work day.
 * Login, the API and every other page were never locked at 18:00.
 *
 * Storage (additive): one smc_settings row, section='panel_control' (JSON, versioned like every smc section, never in SECTIONS so it has no
 * draft/apply flow) + one smc_audit row per change. Nothing else is written. No table is created here (smc_* exist, ensureSmcSchema).
 *   autoClose      false by default → the clock never closes the day (the whole point of t1000)
 *   closeTime      "HH:MM" Tehran, default "18:00"; only used while autoClose is true
 *   manualClosed   true + manualDay=today → experts see «کارهای امروز» as closed for that Tehran day (virtual: no item is changed, nothing is carried),
 *                  «باز کردن» just clears it. A manual close expires by itself at the end of that Tehran day.
 *   skipAutoDay    set by «باز کردن»: the clock will not close that day (a manager who opens the panel at 17:50 keeps it open tonight).
 * Admin and sales manager are never experts (dpIsExpert), so a manual close can never lock them out of the console that reopens it.
 */
import type { AuthUser } from "./auth";
import { crmDb, execute, queryRow, queryRows, runImmediateTransaction } from "./crm-db";

export const PC_SECTION = "panel_control";
export const PC_MIN_CLOSE_MIN = 9 * 60, PC_MAX_CLOSE_MIN = 23 * 60 + 59;
export type PcDoc = {
  autoClose: boolean; closeTime: string; manualClosed: boolean; manualDay: string | null; skipAutoDay: string | null;
  changedAt: string | null; changedBy: number | null; changedSummary: string | null;
};
export const PC_DEFAULT: PcDoc = { autoClose: false, closeTime: "18:00", manualClosed: false, manualDay: null, skipAutoDay: null, changedAt: null, changedBy: null, changedSummary: null };

const TZ = "Asia/Tehran";
export const pcTehranDay = (d: Date) => new Intl.DateTimeFormat("en-CA", { timeZone: TZ, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);
export function pcTehranMin(d: Date): number {
  const p = new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).formatToParts(d);
  return Number(p.find((x) => x.type === "hour")?.value ?? 0) * 60 + Number(p.find((x) => x.type === "minute")?.value ?? 0);
}
const FA = "۰۱۲۳۴۵۶۷۸۹";
const fa = (v: string | number) => String(v).replace(/[0-9]/g, (d) => FA[Number(d)]!);
const toLatin = (v: unknown) => String(v ?? "").replace(/[۰-۹]/g, (d) => String(FA.indexOf(d))).replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)));
/** "18:00" / "۱۸:۰۰" → minutes of day, null when invalid or outside 09:00–23:59. */
export function pcParseTime(v: unknown): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(toLatin(v).trim()); if (!m) return null;
  const h = Number(m[1]), mi = Number(m[2]); if (h > 23 || mi > 59) return null;
  const t = h * 60 + mi; return t >= PC_MIN_CLOSE_MIN && t <= PC_MAX_CLOSE_MIN ? t : null;
}
export const pcHm = (min: number) => `${String(Math.floor(min / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}`;

function sanitize(raw: unknown): PcDoc {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const day = (x: unknown) => (typeof x === "string" && /^\d{4}-\d{2}-\d{2}$/.test(x) ? x : null);
  const t = pcParseTime(r.closeTime);
  return {
    autoClose: r.autoClose === true, closeTime: t == null ? PC_DEFAULT.closeTime : pcHm(t),
    manualClosed: r.manualClosed === true && day(r.manualDay) != null, manualDay: r.manualClosed === true ? day(r.manualDay) : null, skipAutoDay: day(r.skipAutoDay),
    changedAt: typeof r.changedAt === "string" ? r.changedAt : null, changedBy: Number.isInteger(r.changedBy) ? Number(r.changedBy) : null,
    changedSummary: typeof r.changedSummary === "string" ? r.changedSummary : null,
  };
}
/** Read-only and never throws: a missing table / row / bad JSON is the default (auto-close OFF, panel open). */
export function pcLoad(): PcDoc {
  try {
    const r = queryRow<{ payload_json: string }>("SELECT payload_json FROM smc_settings WHERE section=?", [PC_SECTION]);
    return r ? sanitize(JSON.parse(r.payload_json)) : { ...PC_DEFAULT };
  } catch { return { ...PC_DEFAULT }; }
}
/** Minute of the Tehran day at which the clock closes today's «کارهای امروز», or null = the clock does not close the day (default). */
export function pcAutoCloseMin(now: Date = new Date(), doc: PcDoc = pcLoad()): number | null {
  if (!doc.autoClose) return null;
  if (doc.skipAutoDay === pcTehranDay(now)) return null;
  return pcParseTime(doc.closeTime) ?? 18 * 60;
}
/** True while a manager's manual close applies to today's Tehran date. */
export function pcManualClosed(now: Date = new Date(), doc: PcDoc = pcLoad()): boolean {
  return doc.manualClosed && doc.manualDay === pcTehranDay(now);
}
/** Clock side only (ignores the manual close): has the configured auto-close minute passed today? */
export const pcAfterAutoClose = (now: Date = new Date(), doc: PcDoc = pcLoad()): boolean => { const m = pcAutoCloseMin(now, doc); return m != null && pcTehranMin(now) >= m; };

export type PcState = "open" | "closed_manual" | "closed_auto";
export function pcState(now: Date = new Date(), doc: PcDoc = pcLoad()): PcState {
  return pcManualClosed(now, doc) ? "closed_manual" : pcAfterAutoClose(now, doc) ? "closed_auto" : "open";
}
const STATE_FA: Record<PcState, string> = { open: "پنل باز است", closed_manual: "پنل بسته است", closed_auto: "پنل بسته است" };
const fmtFa = (iso: string | null) => {
  if (!iso) return null; const d = new Date(iso); if (!Number.isFinite(d.getTime())) return null;
  const f = (o: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("fa-IR", { timeZone: TZ, ...o }).format(d);
  return `${f({ day: "numeric" })} ${f({ month: "long" })} ${f({ hour: "2-digit", minute: "2-digit", hour12: false })}`;
};
const roleName = (id: number | null) => {
  if (id == null) return null;
  const u = queryRow<{ role: string }>("SELECT role FROM users WHERE id=?", [id]);
  return u?.role === "sales_manager" ? "مدیر فروش" : "ادمین";
};

/** What the console shows (and the tests read). */
export function pcView(now: Date = new Date()) {
  const doc = pcLoad(); const state = pcState(now, doc);
  const todayPlans = (() => { try { return queryRow<{ n: number }>("SELECT COUNT(*) n FROM dp_plans WHERE day=? AND started_at IS NOT NULL AND closed_at IS NOT NULL", [pcTehranDay(now)])?.n ?? 0; } catch { return 0; } })();
  return {
    state, stateFa: STATE_FA[state], open: state === "open",
    manualClosed: pcManualClosed(now, doc), autoClose: doc.autoClose, closeTime: doc.closeTime, closeTimeFa: fa(doc.closeTime),
    autoSkippedToday: doc.autoClose && doc.skipAutoDay === pcTehranDay(now), closedPlansToday: Number(todayPlans),
    last: doc.changedAt ? { at: doc.changedAt, atFa: fmtFa(doc.changedAt), who: roleName(doc.changedBy), summary: doc.changedSummary } : null,
    noteFa: doc.autoClose
      ? `بستن خودکار روشن است: ساعت ${fa(doc.closeTime)} به وقت تهران «کارهای امروز» همه‌ی کارشناس‌ها بسته می‌شود.`
      : "بستن خودکار خاموش است: «کارهای امروز» با ساعت بسته نمی‌شود، فقط وقتی مدیر دستی ببندد.",
  };
}

export type PcResult = { ok: true; changed: boolean; view: ReturnType<typeof pcView>; auditId: number | null; message: string; closedPlansToday?: number } | { ok: false; status: number; error: string; message: string };
const bad = (status: number, error: string, message: string): PcResult => ({ ok: false, status, error, message });
const guard = (u: AuthUser | null | undefined): PcResult | null => (u && Number(u.id) > 0 ? null : bad(401, "unauthenticated", "وارد شو."));

function save(u: AuthUser, next: PcDoc, summary: string, now: Date): number {
  const before = pcLoad(); const at = now.toISOString();
  const stored: PcDoc = { ...next, changedAt: at, changedBy: Number(u.id), changedSummary: summary };
  return runImmediateTransaction(() => {
    const row = queryRow<{ version: number }>("SELECT version FROM smc_settings WHERE section=?", [PC_SECTION]);
    if (row) execute("UPDATE smc_settings SET payload_json=?, version=?, updated_by=?, updated_at=? WHERE section=?", [JSON.stringify(stored), Number(row.version) + 1, Number(u.id), at, PC_SECTION]);
    else execute("INSERT INTO smc_settings(section,payload_json,version,updated_by,updated_at) VALUES(?,?,1,?,?)", [PC_SECTION, JSON.stringify(stored), Number(u.id), at]);
    const brief = (d: PcDoc) => ({ autoClose: d.autoClose, closeTime: d.closeTime, manualClosed: d.manualClosed && d.manualDay === pcTehranDay(now), manualDay: d.manualDay });
    return execute("INSERT INTO smc_audit(at,user_id,section,summary_fa,before_json,after_json) VALUES(?,?,?,?,?,?)",
      [at, Number(u.id), PC_SECTION, summary, JSON.stringify(brief(before)), JSON.stringify(brief(stored))]);
  });
}
const ensure = () => { crmDb.exec(`CREATE TABLE IF NOT EXISTS smc_settings(section TEXT PRIMARY KEY, payload_json TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 0, updated_by INTEGER, updated_at TEXT NOT NULL);
  CREATE TABLE IF NOT EXISTS smc_audit(id INTEGER PRIMARY KEY AUTOINCREMENT, at TEXT NOT NULL, user_id INTEGER NOT NULL, section TEXT NOT NULL, summary_fa TEXT NOT NULL, before_json TEXT NOT NULL, after_json TEXT NOT NULL, effects_json TEXT, revert_of INTEGER);`); };

/** «بستن دستی پنل CRM» — any hour. Idempotent. */
export function pcManualClose(u: AuthUser, now: Date = new Date()): PcResult {
  const g = guard(u); if (g) return g; ensure();
  const doc = pcLoad();
  if (pcManualClosed(now, doc)) return { ok: true, changed: false, view: pcView(now), auditId: null, message: "پنل از قبل بسته بود." };
  const summary = `پنل CRM دستی بسته شد (${fa(pcTehranDay(now))})`;
  const auditId = save(u, { ...doc, manualClosed: true, manualDay: pcTehranDay(now) }, summary, now);
  return { ok: true, changed: true, view: pcView(now), auditId, message: "پنل برای کارشناس‌ها بسته شد؛ مدیر و ادمین همچنان دسترسی دارند." };
}
/** «باز کردن پنل CRM» — any hour, also after the configured auto-close hour (keeps the day open: the clock skips today). */
export function pcManualOpen(u: AuthUser, now: Date = new Date()): PcResult {
  const g = guard(u); if (g) return g; ensure();
  const doc = pcLoad(); const today = pcTehranDay(now);
  const wasClosed = pcManualClosed(now, doc); const skip = doc.autoClose && doc.skipAutoDay !== today;
  if (!wasClosed && !skip) return { ok: true, changed: false, view: pcView(now), auditId: null, message: "پنل از قبل باز بود." };
  const summary = wasClosed ? "پنل CRM دستی باز شد" : "پنل CRM باز نگه داشته شد؛ امروز با ساعت بسته نمی‌شود";
  const auditId = save(u, { ...doc, manualClosed: false, manualDay: null, skipAutoDay: today }, summary, now);
  const view = pcView(now);
  const stale = view.closedPlansToday;
  return { ok: true, changed: true, view, auditId, closedPlansToday: stale,
    message: stale > 0 ? `پنل باز شد، ولی ${fa(stale)} لیست امروز قبل‌تر با ساعت بسته و به روز کاری بعد منتقل شده بود و دوباره باز نمی‌شود.` : "پنل باز شد." };
}
/** «بستن خودکار پنل» on/off and its hour. Turning it on after the hour has passed closes the day at the next minute tick (said in the message). */
export function pcSetAuto(u: AuthUser, body: { autoClose?: unknown; closeTime?: unknown }, now: Date = new Date()): PcResult {
  const g = guard(u); if (g) return g; ensure();
  const doc = pcLoad();
  if (body.autoClose === undefined && body.closeTime === undefined) return bad(400, "nothing_to_change", "چیزی برای تغییر نفرستادی.");
  if (body.autoClose !== undefined && typeof body.autoClose !== "boolean") return bad(400, "bad_auto_close", "روشن یا خاموش را انتخاب کن.");
  let closeTime = doc.closeTime;
  if (body.closeTime !== undefined) {
    const t = pcParseTime(body.closeTime); if (t == null) return bad(422, "bad_close_time", "ساعت بستن باید بین ۰۹:۰۰ تا ۲۳:۵۹ باشد.");
    closeTime = pcHm(t);
  }
  const autoClose = body.autoClose === undefined ? doc.autoClose : body.autoClose;
  if (autoClose === doc.autoClose && closeTime === doc.closeTime) return { ok: true, changed: false, view: pcView(now), auditId: null, message: "تغییری نبود." };
  const parts: string[] = [];
  if (autoClose !== doc.autoClose) parts.push(`بستن خودکار پنل ${autoClose ? "روشن" : "خاموش"} شد`);
  if (closeTime !== doc.closeTime) parts.push(`ساعت بستن خودکار ${fa(closeTime)}`);
  // a new schedule starts clean: the «باز نگه داشتن امروز» skip belongs to the old one
  const next: PcDoc = { ...doc, autoClose, closeTime, skipAutoDay: autoClose && !doc.autoClose ? null : doc.skipAutoDay };
  const auditId = save(u, next, parts.join("؛ "), now);
  const view = pcView(now);
  const late = autoClose && pcTehranMin(now) >= (pcParseTime(closeTime) ?? 0) && !pcManualClosed(now);
  return { ok: true, changed: true, view, auditId, message: late ? `ذخیره شد. ساعت ${fa(closeTime)} گذشته است؛ لیست امروز تا یک دقیقه‌ی دیگر بسته می‌شود. اگر نمی‌خواهی، «باز کردن پنل» را بزن.` : "ذخیره شد." };
}
export const pcAuditRows = (limit = 20) => queryRows<{ id: number; at: string; user_id: number; summary_fa: string }>("SELECT id,at,user_id,summary_fa FROM smc_audit WHERE section=? ORDER BY id DESC LIMIT ?", [PC_SECTION, limit]);
