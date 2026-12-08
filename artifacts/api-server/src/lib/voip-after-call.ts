import { callNoteError } from "./call-note-rule";
import { crmDb, execute, executeChanges, queryRow, queryRows, runTransaction } from "./crm-db";
import { callExtensions, callStartedAt, getSimotelCalls, isFailedOriginateMarker, SimotelError, type SimotelCall } from "./simotel";
import type { AuthUser } from "./auth";
import "./call-display-exclusions";
import { CALL_LIST_START, callIsInDisplayPeriod } from "./call-list-cutoff";
import { notifyCallReport } from "./voip-call-notifications";
import { vcClickEventFilterSql, vcFastAny, vcFinalizeLiveSubject } from "./voip-call";
import { s132bPendingFilterSql } from "./simotel132b";
import { s132CdrTarget, s132TagCdr } from "./simotel132";
import { perfCacheGetOrSet, perfCacheInvalidate, perfPollCacheOn } from "./perf-poll-cache";
import { storedCallSummaries } from "./recording-summary-jobs";
import { extraPhoneIndexRows } from "./customer-phones";

export function ensureAfterCallSchema() {
  crmDb.exec(`
    CREATE TABLE IF NOT EXISTS voip_after_call_state(
      id INTEGER PRIMARY KEY CHECK(id=1),activated_at TEXT NOT NULL,last_checked_at TEXT,sync_error TEXT);
    CREATE TABLE IF NOT EXISTS voip_after_call_events(
      id INTEGER PRIMARY KEY,external_id TEXT NOT NULL UNIQUE,phone TEXT NOT NULL,
      direction TEXT NOT NULL,status TEXT NOT NULL,started_at TEXT NOT NULL,ended_at TEXT NOT NULL,
      extension TEXT,extensions_json TEXT NOT NULL,expert_user_id INTEGER,expert_name TEXT,
      salesperson_id INTEGER,customer_id INTEGER,call_log_id INTEGER UNIQUE,has_recording INTEGER NOT NULL,
      expert_notes TEXT NOT NULL DEFAULT '',completed_at TEXT,completed_by_user_id INTEGER,completed_payload TEXT);
    CREATE INDEX IF NOT EXISTS idx_after_call_pending ON voip_after_call_events(completed_at,expert_user_id,id);
  `);
  const existing = new Set(queryRows<{name:string}>("PRAGMA table_info(voip_after_call_events)").map(x=>x.name));
  const additions: Record<string,string> = {
    is_live:"INTEGER NOT NULL DEFAULT 0", live_cuid:"TEXT", report_subject:"TEXT",
    report_revision:"INTEGER NOT NULL DEFAULT 0", report_saved_at:"TEXT", report_edited_by:"INTEGER",
    recording_file:"TEXT", recording_provider_id:"TEXT", auto_capture:"INTEGER NOT NULL DEFAULT 0",
    auto_queued:"INTEGER NOT NULL DEFAULT 0", capture_error:"TEXT",
    mobile_device_id:"INTEGER", mobile_call_id:"TEXT", caller_number:"TEXT", callee_number:"TEXT",
    contact_name:"TEXT", duration_seconds:"INTEGER", mobile_answered_at:"TEXT",
    // t861: where the stored number came from when the CDR had none («click_call» = the expert's own click-to-call record).
    peer_source:"TEXT",
  };
  for(const [name,definition] of Object.entries(additions)) if(!existing.has(name)) crmDb.exec(`ALTER TABLE voip_after_call_events ADD COLUMN ${name} ${definition}`);
  crmDb.exec(`CREATE INDEX IF NOT EXISTS idx_after_call_live ON voip_after_call_events(live_cuid,extension);
    CREATE INDEX IF NOT EXISTS idx_after_call_live_started ON voip_after_call_events(is_live, started_at) WHERE is_live=1;
    CREATE INDEX IF NOT EXISTS idx_after_call_missed_started ON voip_after_call_events(direction, is_live, started_at) WHERE direction='incoming' AND is_live=0;
    CREATE TABLE IF NOT EXISTS voip_call_reporting_state(id INTEGER PRIMARY KEY CHECK(id=1),activated_at TEXT NOT NULL,live_event_seen_at TEXT);
    CREATE TABLE IF NOT EXISTS call_report_edits(id INTEGER PRIMARY KEY,call_log_id INTEGER,event_id INTEGER,revision INTEGER NOT NULL,
      subject TEXT,expert_notes TEXT NOT NULL,edited_by INTEGER NOT NULL,edited_at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS idx_call_report_edits ON call_report_edits(call_log_id,revision);`);
  executeChanges("INSERT OR IGNORE INTO voip_call_reporting_state(id,activated_at) VALUES(1,?)",[new Date().toISOString()]);
  executeChanges("INSERT OR IGNORE INTO voip_after_call_state(id,activated_at) VALUES(1,?)", [new Date().toISOString()]);
}
export type AfterCallEvent = {
  id: number; external_id: string; phone: string; direction: string; status: string;
  started_at: string; ended_at: string; extension: string | null; extensions_json: string;
  expert_user_id: number | null; expert_name: string | null; salesperson_id: number | null;
  customer_id: number | null; call_log_id: number | null; has_recording: number;
  expert_notes: string; completed_at: string | null; completed_payload: string | null;
  is_live:number; live_cuid:string|null; report_subject:string|null; report_revision:number;
  report_saved_at:string|null; report_edited_by:number|null; recording_file:string|null; recording_provider_id:string|null;
  auto_capture:number; auto_queued:number; capture_error:string|null;
  mobile_device_id:number|null; mobile_call_id:string|null; caller_number:string|null; callee_number:string|null;
  contact_name:string|null; duration_seconds:number|null; mobile_answered_at:string|null;
  actual_customer_id: number | null; customer_name: string | null; customer_owner: number | null; priority: number | null;
  call_log_subject: string | null;
};
const select = `SELECT e.*,l.subject call_log_subject,c.id actual_customer_id,c.name customer_name,c.salesperson_id customer_owner,c.priority
  FROM voip_after_call_events e LEFT JOIN call_logs l ON l.id=e.call_log_id
  LEFT JOIN customers c ON c.id=COALESCE(l.customer_id,e.customer_id) AND c.merged_into_customer_id IS NULL`;
export function eventFor(id: number) { return queryRow<AfterCallEvent>(`${select} WHERE e.id=?`, [id]); }
export function canSeeAfterCall(event: AfterCallEvent, actor: AuthUser) {
  if (!callIsInDisplayPeriod(event.started_at)) return false;
  if (actor.role === "admin") return true;
  if (event.expert_user_id !== actor.id) return false;
  if (event.mobile_device_id != null) return true;
  if (queryRow<{ extension: string | null }>("SELECT extension FROM voip_extensions WHERE user_id=?", [actor.id])?.extension !== event.extension) return false;
  return true;
}
export function canAccessAfterCallCustomer(event: AfterCallEvent, actor: AuthUser) {
  return actor.role === "admin" || actor.customerScope === "all"
    || (actor.salespersonId != null && event.customer_owner === actor.salespersonId);
}
/** NOOUTPOP (Mohammad t759u, 2026-11-03): the big outgoing-call popup («تماس در جریان» / «نتیجه تماس» · تماس خروجی) must not open.
 *  call_queue_settings flag.outgoing_call_popup: absent or anything but '1' → outgoing events are left out of the popup queue
 *  (GET /voip/after-call/pending, read only by AfterCallPopup). Call logging (call_logs, call lists, transcripts, VoIP-button
 *  result box) and incoming popups are untouched; '1' restores the old behaviour at once, no deploy. */
export function outgoingCallPopupOn(): boolean {
  try { return queryRow<{ value: string }>("SELECT value FROM call_queue_settings WHERE key='flag.outgoing_call_popup'")?.value === "1"; }
  catch { return false; }
}

/** INCALL-FIX (Mohammad t943s3926): three independent flags, absent or anything but '1' = OFF (shipped default). */
export const AFTER_CALL_STALE_LIVE_FLAG = "flag.after_call_stale_live";
export const AFTER_CALL_AUTOCLOSE_FLAG = "flag.after_call_autoclose_answered";
export const AFTER_CALL_SKIP_MISSED_FLAG = "flag.after_call_skip_missed";
/** Stuck «تماس در جریان» rows older than this are swept. 60 min keeps a long consult live; the stuck rows were hours or a day old. */
export const STALE_LIVE_MS = 60 * 60_000;
const MISSED_STATUSES = ["NO ANSWER", "BUSY", "FAILED", "CANCEL", "CANCELLED", "CONGESTION"] as const;
function afterCallSetting(key: string): string | null {
  try { return queryRow<{ value: string }>("SELECT value FROM call_queue_settings WHERE key=?", [key])?.value ?? null; }
  catch { return null; }
}
export function staleLiveFlagOn(): boolean { return afterCallSetting(AFTER_CALL_STALE_LIVE_FLAG) === "1"; }
export function autocloseAnsweredFlagOn(): boolean { return afterCallSetting(AFTER_CALL_AUTOCLOSE_FLAG) === "1"; }
export function skipMissedFlagOn(): boolean { return afterCallSetting(AFTER_CALL_SKIP_MISSED_FLAG) === "1"; }
let afterCallFixNowMs: () => number = () => Date.now();
/** Test hook: fixtures pin «now» so stale/auto-close/missed-today windows are deterministic. */
export function __setAfterCallFixNow(ms: number | null): void {
  afterCallFixNowMs = ms == null ? () => Date.now() : () => ms;
}
function afterCallFixNow(): Date { return new Date(afterCallFixNowMs()); }
export function isMissedIncomingStatus(status: string, isLive: number | boolean): boolean {
  if (isLive) return false;
  return (MISSED_STATUSES as readonly string[]).includes(String(status ?? "").trim().toUpperCase());
}
export function missedPendingFilterSql(): string {
  if (!skipMissedFlagOn()) return "";
  const list = MISSED_STATUSES.map(s => `'${s.replace(/'/g, "''")}'`).join(",");
  return ` AND NOT (e.direction='incoming' AND e.is_live=0 AND upper(e.status) IN (${list}))`;
}
/** Step 1: clear is_live on rows that started more than STALE_LIVE_MS ago. Does not complete the row. Flag off → 0. */
export function sweepStaleLive(now = afterCallFixNow()): number {
  if (!staleLiveFlagOn()) return 0;
  const cutoff = new Date(now.getTime() - STALE_LIVE_MS).toISOString();
  const rows = queryRows<{ id: number; status: string; call_log_id: number | null }>(
    "SELECT id,status,call_log_id FROM voip_after_call_events WHERE is_live=1 AND julianday(started_at)<julianday(?)",
    [cutoff],
  );
  if (!rows.length) return 0;
  const ended = now.toISOString();
  for (const row of rows) {
    const final = row.status === "ACTIVE" || row.status === "ANSWERED" ? "ANSWERED"
      : (MISSED_STATUSES as readonly string[]).includes(String(row.status ?? "").trim().toUpperCase()) ? row.status
      : "NO ANSWER";
    executeChanges(
      "UPDATE voip_after_call_events SET is_live=0,ended_at=CASE WHEN ended_at IS NULL OR ended_at<=started_at THEN ? ELSE ended_at END,status=? WHERE id=? AND is_live=1",
      [ended, final, row.id],
    );
    vcFinalizeLiveSubject(row.call_log_id, final, false);
    finishSavedLiveReport(row.id);
  }
  notifyCallReport(null);
  return rows.length;
}
/** Step 2: incoming ANSWERED with a landed recording leaves the mandatory popup and never reopens. Flag off → 0. Outgoing untouched. */
export function autocloseAnsweredRecorded(now = afterCallFixNow()): number {
  if (!autocloseAnsweredFlagOn()) return 0;
  const payload = JSON.stringify({ source: "auto_answered_recorded" });
  const at = now.toISOString();
  const ids = queryRows<{ id: number }>(
    `SELECT id FROM voip_after_call_events WHERE completed_at IS NULL AND is_live=0 AND direction='incoming'
      AND upper(status)='ANSWERED' AND has_recording=1 AND recording_file IS NOT NULL AND trim(recording_file)<>''`,
  );
  if (!ids.length) return 0;
  for (const row of ids) {
    executeChanges(
      "UPDATE voip_after_call_events SET completed_at=?,completed_by_user_id=NULL,completed_payload=? WHERE id=? AND completed_at IS NULL",
      [at, payload, row.id],
    );
  }
  notifyCallReport(null);
  return ids.length;
}
/** Run step 1 then 2 when their flags are on. No-op when both are off. */
let lastAfterCallFixAt = 0;
export function applyAfterCallFixes(now = afterCallFixNow()): { swept: number; closed: number } {
  const swept = sweepStaleLive(now);
  const closed = autocloseAnsweredRecorded(now);
  lastAfterCallFixAt = Date.now();
  if (swept || closed) perfCacheInvalidate("after-call-pending:");
  return { swept, closed };
}
/** Pending polls share this with the 20s sync so a GET is not a write path every few seconds. */
export function applyAfterCallFixesThrottled(minMs = 10_000, now = afterCallFixNow()): { swept: number; closed: number } {
  if (perfPollCacheOn() && Date.now() - lastAfterCallFixAt < minMs) return { swept: 0, closed: 0 };
  return applyAfterCallFixes(now);
}
export type MissedIncomingTodayItem = {
  id: number; startedAt: string; status: string; statusLabel: string;
  customerId: number; customerName: string; phone: string | null;
};
function tehranDayBounds(now: Date): { start: string; end: string } {
  const parts = new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Tehran", year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now);
  const ymd = ["year", "month", "day"].map((k) => parts.find((p) => p.type === k)!.value).join("-");
  return { start: new Date(`${ymd}T00:00:00+03:30`).toISOString(), end: new Date(`${ymd}T23:59:59.999+03:30`).toISOString() };
}
function missedStatusLabel(_status: string): string { return "بی‌پاسخ"; }
/** Step 3: today's missed incoming for the expert's own customers only. Flag off → enabled:false, no rows. */
export function listTodayMissedIncoming(actor: AuthUser, now = afterCallFixNow()): { enabled: boolean; items: MissedIncomingTodayItem[] } {
  if (!skipMissedFlagOn()) return { enabled: false, items: [] };
  const { start, end } = tehranDayBounds(now);
  const list = MISSED_STATUSES.map(s => `'${s.replace(/'/g, "''")}'`).join(",");
  const params: Array<string | number> = [start, end];
  let own = " AND c.id IS NOT NULL AND c.merged_into_customer_id IS NULL";
  if (actor.role !== "admin") {
    if (actor.salespersonId == null) return { enabled: true, items: [] };
    own += " AND e.expert_user_id=? AND c.salesperson_id=?";
    params.push(actor.id, actor.salespersonId);
  } else if (actor.salespersonId != null) {
    own += " AND c.salesperson_id=?";
    params.push(actor.salespersonId);
  } else {
    return { enabled: true, items: [] };
  }
  const rows = queryRows<AfterCallEvent>(
    `${select} WHERE e.direction='incoming' AND e.is_live=0 AND upper(e.status) IN (${list})
      AND julianday(e.started_at)>=julianday(?) AND julianday(e.started_at)<=julianday(?)${own}
      ORDER BY e.started_at DESC, e.id DESC LIMIT 100`,
    params,
  );
  return {
    enabled: true,
    items: rows.map((e) => ({
      id: e.id,
      startedAt: e.started_at,
      status: e.status,
      statusLabel: missedStatusLabel(e.status),
      customerId: e.actual_customer_id ?? e.customer_id!,
      customerName: e.customer_name ?? "مشتری",
      phone: e.phone ?? null,
    })),
  };
}
export function pendingAfterCalls(actor: AuthUser) {
  applyAfterCallFixesThrottled();
  const params: Array<string | number> = [CALL_LIST_START];
  let scope = " AND julianday(e.started_at)>=julianday(?)";
  if (actor.role !== "admin") {
    scope += " AND e.expert_user_id=? AND (e.mobile_device_id IS NOT NULL OR EXISTS (SELECT 1 FROM voip_extensions own WHERE own.user_id=? AND own.extension=e.extension))"; params.push(actor.id,actor.id);
  }
  scope += " AND NOT EXISTS (SELECT 1 FROM voip_call_display_exclusions hidden WHERE hidden.phone=e.phone)";
  scope += vcClickEventFilterSql(); // VOIP-CALL: a click call asks for its result once (files-carousel form); flag off → ""
  if (!outgoingCallPopupOn()) scope += " AND e.direction<>'outgoing'"; // NOOUTPOP: outgoing calls never open the big popup
  scope += missedPendingFilterSql(); // INCALL-FIX step 3: missed incoming leave the mandatory popup (flag off → "")
  scope += s132bPendingFilterSql(); // SIMOTEL-132 B: a flagged expert's calls are saved by themselves (no B key → "")
  const rows = queryRows<AfterCallEvent>(`${select} WHERE e.completed_at IS NULL${scope} ORDER BY e.is_live DESC,e.id LIMIT 100`, params);
  const total = rows.length < 100
    ? rows.length
    : queryRow<{ count: number }>(`SELECT COUNT(*) count FROM voip_after_call_events e LEFT JOIN call_logs l ON l.id=e.call_log_id LEFT JOIN customers c ON c.id=COALESCE(l.customer_id,e.customer_id) AND c.merged_into_customer_id IS NULL WHERE e.completed_at IS NULL${scope}`, params)?.count ?? rows.length;
  return { rows, total };
}

/** HTTP payload for GET /voip/after-call/pending: no per-row subject/summary queries. */
export function pendingAfterCallPayload(actor: AuthUser) {
  const key = `after-call-pending:${actor.id}:${actor.role}:${actor.salespersonId ?? ""}:${actor.customerScope}`;
  return perfCacheGetOrSet(key, 1500, () => {
    const state = afterCallState();
    const { rows, total } = pendingAfterCalls(actor);
    const ids = [...new Set(rows.filter(e => e.has_recording).map(e => e.recording_provider_id ?? e.external_id).filter(Boolean))];
    const summaries = storedCallSummaries(ids);
    return {
      items: rows.map(e => {
        const access = canAccessAfterCallCustomer(e, actor);
        const sid = e.recording_provider_id ?? e.external_id;
        const sum = e.has_recording ? summaries.get(sid) : undefined;
        return {
          id: e.id, externalId: sid, phone: e.phone, direction: e.direction, status: e.status,
          startedAt: e.started_at, endedAt: e.ended_at, extension: e.extension,
          expertUserId: e.expert_user_id, expertName: e.expert_name,
          customerId: access ? e.actual_customer_id : null,
          customerName: access ? e.customer_name : null,
          priority: access ? e.priority : null,
          callLogId: access ? e.call_log_id : null,
          expertNotes: e.expert_notes, hasRecording: !!e.has_recording,
          subject: e.report_saved_at || e.auto_capture || e.live_cuid ? e.report_subject : (e.call_log_subject ?? null),
          customerRequest: sum?.customerRequestSummary ?? null,
          isLive: !!e.is_live,
          systemSummary: sum?.customerRequestSummary ?? null,
          recordingFrom: null as string | null, recordingTo: null as string | null,
          _startedAt: e.started_at, _endedAt: e.ended_at,
        };
      }),
      total, activatedAt: state.activated_at, lastCheckedAt: state.last_checked_at, syncError: state.sync_error,
      liveEventSeenAt: queryRow<{ live_event_seen_at: string | null }>("SELECT live_event_seen_at FROM voip_call_reporting_state WHERE id=1")?.live_event_seen_at ?? null,
    };
  });
}
// Called inside the history/profile/reminder transaction. A manual history
// completes one corresponding queue entry, not other experts' or later calls.
/** Align with rmComplete's 1h call_mismatch window: never hand a stale VoIP call_log to a
 *  manual history / reminder-must save. Older incomplete after-call rows stay for AfterCallPopup
 *  (its own complete API); a later manual save inserts a fresh call_log instead. */
const PENDING_REUSE_MS = 60 * 60_000;
/** Test hook: fixtures pin «now» so historical seed rows stay within the reuse window. */
let pendingReuseNowMs: () => number = () => Date.now();
export function __setPendingReuseNow(ms: number | null): void {
  pendingReuseNowMs = ms == null ? () => Date.now() : () => ms;
}
function pendingReuseCutoffIso(): string {
  return new Date(pendingReuseNowMs() - PENDING_REUSE_MS).toISOString();
}
/** Release 81: the call_logs id a manual save would complete (an automatic VoIP / mobile call), or null for a plain manual log. Read-only. */
export function pendingAfterCallLogId(customerId: number, actor: AuthUser): number | null {
  const event = queryRows<AfterCallEvent>(
    `${select} WHERE e.completed_at IS NULL AND c.id=? AND l.id IS NOT NULL AND l.created_at>=? ORDER BY e.id`,
    [customerId, pendingReuseCutoffIso()],
  ).find(e => canSeeAfterCall(e, actor) && canAccessAfterCallCustomer(e, actor));
  return event?.call_log_id ?? null;
}
export function savePendingAfterCallHistory(customerId: number, actor: AuthUser, fields: {
  subject: string | null; customerRequest: string | null; expertNotes: string | null;
}): number | null {
  const event = queryRows<AfterCallEvent>(
    `${select} WHERE e.completed_at IS NULL AND c.id=? AND l.id IS NOT NULL AND l.created_at>=? ORDER BY e.id`,
    [customerId, pendingReuseCutoffIso()],
  ).find(e => canSeeAfterCall(e, actor) && canAccessAfterCallCustomer(e, actor));
  if (!event || event.call_log_id == null) return null;
  const notes = fields.expertNotes ?? "";
  executeChanges("UPDATE call_logs SET subject=?,customer_request=?,expert_notes=? WHERE id=?",
    [fields.subject, fields.customerRequest, notes, event.call_log_id]);
  executeChanges(
    "UPDATE voip_after_call_events SET expert_notes=?,report_subject=?,report_saved_at=?,report_edited_by=?,report_revision=report_revision+1,completed_at=?,completed_by_user_id=?,completed_payload=? WHERE id=? AND completed_at IS NULL",
    [notes,fields.subject,new Date().toISOString(),actor.id,new Date().toISOString(),actor.id,JSON.stringify({expertNotes:notes}),event.id],
  );
  perfCacheInvalidate("after-call-pending:");
  return event.call_log_id;
}
export function afterCallState() {
  return queryRow<{ activated_at: string; last_checked_at: string | null; sync_error: string | null }>("SELECT * FROM voip_after_call_state WHERE id=1")!;
}
export function normalizePhone(value: string) {
  let digits = value.replace(/[۰-۹]/g, x => String("۰۱۲۳۴۵۶۷۸۹".indexOf(x)))
    .replace(/[٠-٩]/g, x => String("٠١٢٣٤٥٦٧٨٩".indexOf(x))).replace(/\D/g, "");
  if (digits.startsWith("0098")) digits = "0" + digits.slice(4);
  else if (digits.startsWith("98")) digits = "0" + digits.slice(2);
  else if (digits.length === 10 && digits.startsWith("9")) digits = "0" + digits;
  return /^0\d{9,10}$/.test(digits) ? digits : null;
}
type Expert = { id: number; name: string; salesperson_id: number | null; extension: string };
export function customerMatcher() {
  type Customer = { id: number; phone: string; status: string | null };
  const exact = queryRows<Customer>("SELECT id,phone,status FROM customers WHERE merged_into_customer_id IS NULL");
  const aliases = queryRows<Customer>(`SELECT survivor.id,source.phone,survivor.status FROM customers source
    JOIN customers survivor ON survivor.id=source.merged_into_customer_id
    WHERE source.merged_into_customer_id IS NOT NULL AND survivor.merged_into_customer_id IS NULL`);
  const extras = extraPhoneIndexRows();
  const groups = [
    exact.filter(c => c.status !== "cancelled"),
    extras.filter(c => c.status !== "cancelled"),
    aliases.filter(c => c.status !== "cancelled"),
    exact.filter(c => c.status === "cancelled"),
    extras.filter(c => c.status === "cancelled"),
    aliases.filter(c => c.status === "cancelled"),
  ].map(rows => {
      const index = new Map<string, Set<number>>();
      for (const row of rows) {
        const phone = normalizePhone(row.phone);
        if (phone) index.set(phone, (index.get(phone) ?? new Set()).add(row.id));
      }
      return index;
    });
  return (phone: string) => {
    const normalized = normalizePhone(phone);
    if (!normalized) return null;
    for (const group of groups) {
      const matches = group.get(normalized);
      if (matches?.size) return matches.size === 1 ? { id: [...matches][0] } : null;
    }
    return null;
  };
}
export function experts() {
  return queryRows<Expert>(`SELECT u.id,COALESCE(NULLIF(TRIM(u.full_name),''),u.username) name,u.salesperson_id,e.extension
    FROM voip_extensions e JOIN users u ON u.id=e.user_id WHERE e.extension IS NOT NULL`);
}
export function resolveEvent(id: number, available: Expert[], lookupCustomer: (phone: string) => { id: number } | null) {
  const event = eventFor(id);
  if (!event || event.completed_at) return;
  let changed = false; // t1068 perf: re-read the row only when this call wrote to it
  if (event.expert_user_id == null) {
    const extensions = JSON.parse(event.extensions_json) as string[];
    const matches = available.filter(x => extensions.includes(x.extension));
    // Do not guess a single expert for an ambiguous transfer involving several users.
    if (matches.length === 1) { executeChanges(
      "UPDATE voip_after_call_events SET expert_user_id=?,expert_name=?,salesperson_id=?,extension=? WHERE id=?",
      [matches[0].id, matches[0].name, matches[0].salesperson_id, matches[0].extension, id],
    ); changed = true; }
  }
  if (event.customer_id == null) {
    const customer = lookupCustomer(event.phone);
    if (customer) { executeChanges("UPDATE voip_after_call_events SET customer_id=? WHERE id=?", [customer.id, id]); changed = true; }
  }
  const resolved = changed ? eventFor(id)! : event;
  // t861: a failed click-to-call originate never dialed the customer → it is shown with the number but never logged as a call to them.
  const neverDialed = (resolved as AfterCallEvent & { peer_source?: string | null }).peer_source === "click_call";
  if (resolved.customer_id != null && resolved.call_log_id == null && !neverDialed) {
    const callId = execute(
      `INSERT INTO call_logs(customer_id,salesperson_id,salesperson_name_snapshot,subject,customer_request,expert_notes,created_at)
       VALUES(?,?,?,?,NULL,?,?)`,
      [resolved.customer_id, resolved.salesperson_id, resolved.expert_name,
        `${resolved.direction === "incoming" ? "تماس ورودی" : "تماس خروجی"} مرکز تماس (${resolved.status})`,
        resolved.expert_notes, resolved.started_at],
    );
    executeChanges("UPDATE voip_after_call_events SET call_log_id=? WHERE id=?", [callId, id]);
  } else if (resolved.call_log_id != null && event.expert_user_id == null && resolved.expert_user_id != null) {
    executeChanges("UPDATE call_logs SET salesperson_id=?,salesperson_name_snapshot=? WHERE id=?",
      [resolved.salesperson_id, resolved.expert_name, resolved.call_log_id]);
  }
}
/** t861: a dialed number for display/storage: a valid Iranian phone (normalized), else a plain digit string (e.g. an
 *  international or short number as dialed), else null — never a word such as «failed» or a feature code such as «*». */
export function dialedNumber(value: unknown): string | null {
  const raw = String(value ?? "").trim();
  return normalizePhone(raw) ?? (/^\+?\d{3,18}$/.test(raw) ? raw : null);
}
/** t861: the counterpart number of a CDR row (see dialedNumber). */
export function cdrPeerPhone(row: SimotelCall): string | null {
  return dialedNumber(row.type === "incoming" ? row.src : row.dst);
}
/** t861: the expert's click-to-call record behind a failed-originate CDR (dst «failed»). Exact by originated_call_id when the PBX sent it;
 *  otherwise the one click call of the same extension created up to 45 s before the CDR start (or 1 s after) and not already over 2 s before
 *  it. Ambiguous or none → null (the number then stays empty; never guessed). Never throws. */
export function failedOriginateClickCall(row: SimotelCall, extension: string | null, startedAt: string): { id: number; phone: string; customer_id: number | null } | null {
  try {
    if (!queryRow<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' AND name='voip_click_calls'")) return null;
    type K = { id: number; phone: string | null; customer_id: number | null };
    const pick = (ks: K[]) => {
      const ok = ks.filter(k => normalizePhone(String(k.phone ?? "")) != null);
      return ok.length === 1 ? { id: ok[0].id, phone: normalizePhone(String(ok[0].phone))!, customer_id: ok[0].customer_id } : null;
    };
    const orig = typeof row.originated_call_id === "string" ? row.originated_call_id.trim() : "";
    if (orig) {
      const exact = queryRows<K>("SELECT id,phone,customer_id FROM voip_click_calls WHERE originate_id=?", [orig]);
      if (exact.length) return pick(exact);
    }
    if (!extension) return null;
    return pick(queryRows<K>(`SELECT id,phone,customer_id FROM voip_click_calls WHERE extension=?
      AND julianday(created_at) BETWEEN julianday(?)-45.0/86400 AND julianday(?)+1.0/86400
      AND (ended_at IS NULL OR julianday(ended_at)>=julianday(?)-2.0/86400)`, [extension, startedAt, startedAt, startedAt]));
  } catch { return null; }
}
export function ingestAfterCalls(rows: SimotelCall[], now = new Date()) {
  const state = afterCallState(), available = experts(), known = available.map(x => x.extension), lookupCustomer = customerMatcher();
  let inserted = 0;
  // SIMOTEL-FAST (any flag.simotel_fast key on): the live row is adopted by its own CDR when the PBX conversation id, direction, extension
  // and number all match and the live row started up to 10 min after the CDR start (it was only bounded to 5 s before) — otherwise the CDR
  // adds a second row and the live one stays «… (RINGING)» in the customer timeline. OFF → the 5 s window, unchanged.
  const fastLive = vcFastAny(), liveEarly = fastLive ? 600 : 5;
  // SIMOTEL-FAST: the adopted live row's «… مرکز تماس (RINGING)» log gets the CDR's final status (click calls: vcIngestOriginate decides).
  const finLiveLog = (id: number, st: string) => { if (!fastLive) return;
    vcFinalizeLiveSubject(queryRow<{ call_log_id: number | null }>(`SELECT e.call_log_id FROM voip_after_call_events e WHERE e.id=?${vcClickEventFilterSql()}`, [id])?.call_log_id, st, true); };
  runTransaction(() => {
    for (const row of rows) {
      if (!["incoming", "outgoing"].includes(row.type)) continue;
      const ended = Number(row.endtime?.$date?.$numberLong);
      if (!Number.isFinite(ended) || ended > now.getTime() || ended <= 0) continue;
      const startedAt = callStartedAt(row);
      if (startedAt < state.activated_at || !callIsInDisplayPeriod(startedAt)) continue; // Never backfill old calls.
      const extensions = callExtensions(row, known);
      const endpoint = row.type === "incoming" ? row.dst : row.src;
      const extension = extensions.length === 1 ? extensions[0] : /^[A-Za-z0-9*#_.-]{1,6}$/.test(endpoint) ? endpoint : null;
      // t861: only a valid phone is ever stored. A failed originate («failed» in dst) takes the number from the expert's click-to-call record.
      const failedOrig = row.type === "outgoing" && isFailedOriginateMarker(row.dst) && !cdrPeerPhone(row);
      const clickCall = failedOrig ? failedOriginateClickCall(row, extension, startedAt) : null;
      const phone = cdrPeerPhone(row) ?? clickCall?.phone ?? "";
      const cdrStatus = failedOrig ? "FAILED" : row.disposition;
      // A PBX conversation identifier alone is not sufficient: it can be shared
      // by transfer legs. Require the actual expert leg, peer and time interval.
      const matches = queryRows<AfterCallEvent>(`${select} WHERE e.live_cuid=? AND e.direction=?
        AND (e.recording_provider_id IS NULL OR e.recording_provider_id=?)
        AND e.extension IN (SELECT value FROM json_each(?))
        AND julianday(e.started_at)>=julianday(?)-${liveEarly}.0/86400
        AND julianday(e.started_at)<=julianday(?)+10.0/86400`,
        [row.cuid?.replace(/\s+/g,"")??"",row.type,row._id,JSON.stringify(extensions),startedAt,new Date(ended).toISOString()])
        .filter(e=>normalizePhone(e.phone)===normalizePhone(phone) && normalizePhone(phone)!=null);
      const real = queryRow<{id:number}>("SELECT id FROM voip_after_call_events WHERE external_id=?",[row._id]);
      // SIMOTEL-132 c2/d: a flagged expert's click call already has its event (expert pick or an earlier report) → this report updates that same row only.
      const s132Ev = real ? null : s132CdrTarget(row.cuid, row.type, phone);
      if (s132Ev != null) {
        executeChanges(`UPDATE voip_after_call_events SET recording_provider_id=COALESCE(recording_provider_id,?),status=?,is_live=0,ended_at=?,
          has_recording=MAX(has_recording,?),recording_file=COALESCE(?,recording_file) WHERE id=?`,[row._id,row.disposition,new Date(ended).toISOString(),row.record?1:0,row.record??null,s132Ev]);
        continue;
      }
      if (!real && matches.length>0 && new Set(matches.map(e=>e.extension)).size===matches.length) {
        for(const [index,live] of matches.entries()){
          // Transfer participants retain separate expert reports, but share the
          // verified provider recording. Never insert a third CDR-only history.
          executeChanges(`UPDATE voip_after_call_events SET external_id=?,recording_provider_id=?,started_at=?,ended_at=?,status=?,is_live=0,
            has_recording=?,recording_file=? WHERE id=?`,
            [index===0?row._id:live.external_id,row._id,startedAt,new Date(ended).toISOString(),row.disposition,row.record?1:0,row.record??null,live.id]);
          if(live.call_log_id!=null) executeChanges("UPDATE call_logs SET created_at=? WHERE id=?",[startedAt,live.call_log_id]);
          finLiveLog(live.id,row.disposition);
          if(live.report_saved_at && !live.completed_at) finishSavedLiveReport(live.id);
        }
        continue;
      }
      const reportingStart=queryRow<{activated_at:string}>("SELECT activated_at FROM voip_call_reporting_state WHERE id=1")!.activated_at;
      const change = executeChanges(
        `INSERT OR IGNORE INTO voip_after_call_events(external_id,phone,direction,status,started_at,ended_at,extension,extensions_json,has_recording,recording_file,auto_capture)
         VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
        [row._id, phone, row.type, cdrStatus,
          startedAt, new Date(ended).toISOString(), extension, JSON.stringify(extensions), row.record ? 1 : 0,row.record??null,startedAt>=reportingStart?1:0],
      );
      if (change && failedOrig) executeChanges("UPDATE voip_after_call_events SET peer_source=?,customer_id=COALESCE(customer_id,?) WHERE external_id=?",
        [clickCall ? "click_call" : "none", clickCall?.customer_id ?? null, row._id]);
      if (change) { inserted++; s132TagCdr(row.cuid, row.type, phone, row._id); }
      else executeChanges(`UPDATE voip_after_call_events SET has_recording=?,recording_file=COALESCE(?,recording_file),
        status=?,is_live=0,ended_at=? WHERE external_id=? OR recording_provider_id=?`,
        [row.record?1:0,row.record??null,cdrStatus,new Date(ended).toISOString(),row._id,row._id]);
      if (!change && fastLive) for (const r of queryRows<{id:number}>("SELECT id FROM voip_after_call_events WHERE external_id=? OR recording_provider_id=?",[row._id,row._id])) finLiveLog(r.id,row.disposition);
    }
    // t1068 perf: skip rows resolveEvent would leave untouched (expert, customer and call log already set, or a
    // never-dialed click call that already has expert and customer). Live had ~4,150 pending rows re-read every 20 s.
    for (const pending of queryRows<{ id: number }>(`SELECT id FROM voip_after_call_events WHERE completed_at IS NULL
      AND NOT (expert_user_id IS NOT NULL AND customer_id IS NOT NULL AND (call_log_id IS NOT NULL OR COALESCE(peer_source,'')='click_call'))`)) {
      resolveEvent(pending.id, available, lookupCustomer);
    }
  });
  applyAfterCallFixes();
  notifyCallReport(null);
  return inserted;
}
export function finishSavedLiveReport(id:number) {
  const e=eventFor(id);
  if(!e || !e.report_saved_at || e.is_live || e.completed_at)return;
  // crm-call-note-min: a live draft shorter than the minimum stays in the queue for the expert to finish.
  if(callNoteError(e.expert_notes))return;
  executeChanges("UPDATE voip_after_call_events SET completed_at=?,completed_by_user_id=?,completed_payload=? WHERE id=? AND completed_at IS NULL",
    [new Date().toISOString(),e.report_edited_by,JSON.stringify({expertNotes:e.expert_notes,subject:e.report_subject}),id]);
}
let running: Promise<void> | null = null;
function tehranDay(date: Date) {
  return new Date(date.getTime() + 3.5 * 3600000).toISOString().slice(0,10);
}
export function syncAfterCalls() {
  if (running) return running;
  running = (async () => {
    try {
      applyAfterCallFixes();
      const state = afterCallState(), now = new Date();
      const baseline = state.last_checked_at ?? state.activated_at;
      // One-day overlap catches delayed CDR delivery and midnight-spanning calls.
      let day = tehranDay(new Date(Date.parse(baseline) - 86400000));
      const today = tehranDay(now);
      while (day <= today) {
        const result = await getSimotelCalls(day, day, true);
        ingestAfterCalls(result.rows, now);
        perfCacheInvalidate("after-call-pending:");
        // R2 VC-CDR: click-to-call originates arrive as type "local" legs keyed by originated_call_id; the customer's own leg decides.
        try {
          const { vcIngestOriginate } = await import("./voip-call");
          const decisions = vcIngestOriginate(result.rows, now);
          // R3 VNA: customer SMS for a dialed-but-not-answered click call (own flag, default OFF; serialized, never throws).
          if (decisions.some((d) => d.notAnswered)) {
            const [{ vnaAfterDecisions }, { sendExpertIntroPattern }, { getNotificationSettings }] =
              await Promise.all([import("./voip-noanswer-sms"), import("./expert-intro-sms"), import("./customer-notifications")]);
            void vnaAfterDecisions(decisions, { send: sendExpertIntroPattern, ippanelEnabled: () => getNotificationSettings().ippanelEnabled });
          }
          // VNA-DESK: the same no-answer SMS for a call dialed directly from the desk phone (own flag, default OFF → one settings read; never throws).
          try {
            const { vnaDeskOnSince, vnaDeskAfterIngest } = await import("./voip-noanswer-desk");
            if (vnaDeskOnSince()) {
              const [{ sendExpertIntroPattern }, { getNotificationSettings }] = await Promise.all([import("./expert-intro-sms"), import("./customer-notifications")]);
              void vnaDeskAfterIngest(result.rows, { send: sendExpertIntroPattern, ippanelEnabled: () => getNotificationSettings().ippanelEnabled }, now);
            }
          } catch (e) { const { logger } = await import("./logger"); logger.error({ err: e instanceof Error ? e.message.slice(0, 120) : "error" }, "voip_noanswer_desk_failed"); }
          // SIMOTEL-132: auto-save of flagged experts' click calls (returns at once while s132_calls does not exist; never throws).
          const { s132AfterIngest } = await import("./simotel132");
          s132AfterIngest(now);
          // SIMOTEL-132 B: flagged experts' non-click calls (one settings read and return while no flag.simotel132b key is on; never throws).
          const { s132bAfterIngest } = await import("./simotel132b");
          s132bAfterIngest(now);
        }
        catch (e) { const { logger } = await import("./logger"); logger.error({ err: e instanceof Error ? e.message.slice(0, 200) : "error" }, "vc_cdr_ingest_failed"); }
        executeChanges("UPDATE voip_after_call_state SET last_checked_at=?,sync_error=NULL WHERE id=1",
          [day === today ? now.toISOString() : new Date(`${day}T23:59:59+03:30`).toISOString()]);
        day = new Date(Date.parse(`${day}T00:00:00Z`) + 86400000).toISOString().slice(0,10);
      }
      const {queueAutomaticCallReports}=await import("./automatic-call-reports");
      await queueAutomaticCallReports();
    } catch (error) {
      executeChanges("UPDATE voip_after_call_state SET sync_error=? WHERE id=1", [
        error instanceof SimotelError ? error.message : "بررسی تماس‌های جدید ناموفق بود؛ دوباره تلاش می‌شود.",
      ]);
    }
  })().finally(() => { running = null; });
  return running;
}
export function startAfterCallMonitor() {
  ensureAfterCallSchema();
  void syncAfterCalls();
  setInterval(() => { void syncAfterCalls(); }, 20000).unref();
  setInterval(() => { void ctfFastTick(); }, 3000).unref(); // CT-FASTNOTE: one settings read per tick while the flag is off
}
/** CT-FASTNOTE: queue flagged experts' recordings ~12 s after hang-up and write their summary notes without waiting for the 20 s poll. */
let ctfRunning = false;
export async function ctfFastTick(now = new Date()) {
  if (ctfRunning) return; ctfRunning = true;
  try {
    const { ctfAny, ctfUserIds } = await import("./ct-fastnote");
    if (!ctfAny()) return;
    const { ctFlag } = await import("./call-transcripts");
    if (ctFlag("auto")) { const { queueAutomaticCallReports } = await import("./automatic-call-reports"); await queueAutomaticCallReports(); }
    const [{ s132CtfTick }, { s132bCtfTick }, { runImmediateTransaction }] = await Promise.all([import("./simotel132"), import("./simotel132b"), import("./crm-db")]);
    for (const id of ctfUserIds()) { try { runImmediateTransaction(() => { s132CtfTick(now, id); s132bCtfTick(now, id); }); } catch { /* next tick */ } }
  } catch (e) { const { logger } = await import("./logger"); logger.error({ err: e instanceof Error ? e.message.slice(0, 200) : "error" }, "ct_fastnote_tick_failed"); }
  finally { ctfRunning = false; }
}