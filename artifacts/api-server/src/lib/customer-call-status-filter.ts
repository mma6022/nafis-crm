/**
 * Customer call-status filters on «مشتریان» (flag.customer_call_status_filter_v1, stored in call_queue_settings; absent = OFF).
 * GET /customers?callStatus=no_contact | no_answer | result:<answered|no_answer|off_or_busy> — ignored while the flag is OFF.
 *
 * Every call record of a customer is classified as one of:
 *   attempt_answered  — we called (outgoing / manually logged call) and the customer answered
 *   attempt_no        — we called and the customer did not answer (no answer, busy, off, failed, barred)
 *   inbound_answered  — the customer called us and the call was answered (contact happened)
 *   inbound_missed    — the customer called us and nobody answered (NOT an attempt by us)
 *   none              — not a call (P1 hand-off note, first-call accuracy review, «کارهای امروز ·» move rows, SMS-only notes,
 *                       click-to-call where the customer leg was never dialled)
 *
 * «بدون تماس» (no_contact): zero call records of any kind — no incoming call, no outgoing call, no call log or call report
 *                          (owner, final). Rows that are not calls (class «none») do not count.
 * «جواب داد» / «جواب نداد» / «خاموش یا اشغال» (result:<key>): the result of the customer's latest call record equals that
 *                          option of «نتیجه‌ی تماس» (release 81 MANUAL_OUTCOMES, the choices on the call-log form).
 * «بی‌پاسخ»  (no_answer):  at least one attempt by us AND no answered call in either direction.
 *
 * Sources: call_logs (manual results call_result / legacy outcome, first-call form team_sales_qualifications.call_result),
 * voip_after_call_events (Simotel / mobile phone-system calls, linked by call_log_id or directly by customer_id),
 * voip_click_calls not linked to an event.
 */
import { crmDb, queryRow } from "./crm-db";

export const CUSTOMER_CALL_STATUS_FILTER_FLAG = "flag.customer_call_status_filter_v1";
export const CALL_RESULT_OPTIONS = ["answered", "no_answer", "off_or_busy"] as const;
export type CallResultOption = (typeof CALL_RESULT_OPTIONS)[number];
export type CustomerCallStatus = "no_contact" | "no_answer" | `result:${CallResultOption}`;

export function customerCallStatusFilterOn(): boolean {
  try {
    return queryRow<{ value: string }>("SELECT value FROM call_queue_settings WHERE key = ?", [CUSTOMER_CALL_STATUS_FILTER_FLAG])?.value === "1";
  } catch {
    return false;
  }
}

export function parseCustomerCallStatus(raw: unknown): CustomerCallStatus | null {
  const v = Array.isArray(raw) ? raw[0] : raw;
  if (v === "no_contact" || v === "no_answer") return v;
  if (typeof v === "string" && v.startsWith("result:") && (CALL_RESULT_OPTIONS as readonly string[]).includes(v.slice(7))) return v as CustomerCallStatus;
  return null;
}

const tableCache = new Map<string, boolean>();
function hasTable(name: string): boolean {
  const hit = tableCache.get(name);
  if (hit) return true; // tables are never dropped at runtime; re-check misses (lazy creation)
  const ok = crmDb.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name) != null;
  if (ok) tableCache.set(name, true);
  return ok;
}
function hasColumn(table: string, column: string): boolean {
  if (!hasTable(table)) return false;
  return (crmDb.prepare(`SELECT 1 FROM pragma_table_info('${table}') WHERE name=?`).get(column) ?? null) != null;
}

let indexReady = false;
/** voip_after_call_events had no customer_id index; the filter looks events up per customer. Additive, idempotent. */
export function ensureCustomerCallStatusIndex(): void {
  if (indexReady) return;
  try {
    if (hasColumn("voip_after_call_events", "customer_id")) {
      crmDb.exec("CREATE INDEX IF NOT EXISTS idx_after_call_customer ON voip_after_call_events(customer_id)");
    }
    indexReady = true;
  } catch {
    /* read-only or missing table: queries still work without the index */
  }
}

const NOT_A_CALL = (l: string) =>
  `(COALESCE(${l}.subject,'') LIKE 'ارتقا به اولویت ۱ توسط%' OR COALESCE(${l}.subject,'') IN ('اطلاعات تماس اول درست بود','اطلاعات تماس اول درست نبود') OR COALESCE(${l}.source,'')='daily_plan')`;

/** Legacy manual logs (before release 81 results) whose text says the customer did not answer. */
const NO_ANSWER_TEXT = (l: string) => {
  const t = `(COALESCE(${l}.subject,'')||' '||COALESCE(${l}.expert_notes,'')||' '||COALESCE(${l}.one_line_note,'')||' '||COALESCE(${l}.customer_request,''))`;
  const pats = ["جواب نداد", "ج نداد", "پاسخ نداد", "بی‌پاسخ", "بی\u200cپاسخ", "عدم پاسخ", "برنداشت", "بر نداشت", "خاموش", "اشغال", "در دسترس نبود", "در دسترس نیست", "جواب نمیده", "جواب نمی‌ده"];
  return `(${pats.map((p) => `${t} LIKE '%${p.replace("\\u200c", "'||char(8204)||'").replace(/'/g, "''")}%'`).join(" OR ")})`;
};
const SMS_ONLY = (l: string) =>
  `(trim(COALESCE(${l}.subject,'')) IN ('پیامک','مسیج') OR COALESCE(${l}.subject,'') LIKE '%/ پیامک' OR COALESCE(${l}.subject,'') LIKE '%/پیامک')`;

const NOT_ANSWERED_PROVIDER = ["NO_ANSWER", "NOANSWER", "MISSED", "BUSY", "FAILED", "BARRED", "REJECTED", "CANCEL", "CANCELLED", "CANCELED"];
const provNo = (e: string) => `upper(replace(replace(COALESCE(${e}.status,''),' ','_'),'-','_')) IN (${NOT_ANSWERED_PROVIDER.map((s) => `'${s}'`).join(",")})`;

/** Classification of one call_logs row (alias l) optionally linked to its phone-system event (alias e, NULL when unlinked). */
function logClassSql(): string {
  const ev = hasColumn("voip_after_call_events", "call_log_id");
  const cr = hasColumn("call_logs", "call_result") ? "l.call_result" : "NULL";
  const oc = hasColumn("call_logs", "outcome") ? "l.outcome" : "NULL";
  const src = hasColumn("call_logs", "source") ? "" : "";
  void src;
  const linked = ev ? "e.id IS NOT NULL" : "0";
  const inbound = ev
    ? `((${linked} AND e.direction='incoming') OR (NOT (${linked}) AND COALESCE(l.subject,'') LIKE 'تماس ورودی%'))`
    : `(COALESCE(l.subject,'') LIKE 'تماس ورودی%')`;
  const provAns = ev ? `(${linked} AND (e.status='ANSWERED'${hasColumn("voip_after_call_events", "mobile_answered_at") ? " OR e.mobile_answered_at IS NOT NULL" : ""}))` : "0";
  const provNot = ev ? `(${linked} AND ${provNo("e")})` : "0";
  const qual = hasTable("team_sales_qualifications")
    ? "(SELECT tq.call_result FROM team_sales_qualifications tq WHERE tq.call_log_id=l.id ORDER BY tq.id DESC LIMIT 1)"
    : "NULL";
  const notCall = hasColumn("call_logs", "source") ? NOT_A_CALL("l") : NOT_A_CALL("l").replace(/ OR COALESCE\(l\.source,''\)='daily_plan'/, "");
  return `(CASE
    WHEN ${notCall} THEN 'none'
    WHEN ${inbound} THEN (CASE WHEN ${cr}='answered' OR (${cr} IS NULL AND ${oc} IN ('answered','connected')) OR ${provAns} THEN 'inbound_answered' ELSE 'inbound_missed' END)
    WHEN ${cr}='answered' OR (${cr} IS NULL AND ${oc} IN ('answered','follow_up','connected')) THEN 'attempt_answered'
    WHEN ${cr} IN ('no_answer','off_or_busy') OR (${cr} IS NULL AND ${oc}='no_answer') THEN 'attempt_no'
    WHEN ${provAns} THEN 'attempt_answered'
    WHEN ${provNot} THEN 'attempt_no'
    WHEN ${qual}='answered' THEN 'attempt_answered'
    WHEN ${qual} IN ('no_answer','wrong_number') THEN 'attempt_no'
    WHEN ${qual}='callback' THEN 'attempt_answered'
    WHEN ${NO_ANSWER_TEXT("l")} THEN 'attempt_no'
    WHEN ${SMS_ONLY("l")} THEN 'none'
    ELSE 'attempt_answered'
  END)`;
}

/** Classified call records of every customer as (cid, k). Computed once per statement (not per customer row). */
function recordsSql(): string {
  const ev = hasColumn("voip_after_call_events", "call_log_id");
  const out: string[] = [];
  if (hasTable("call_logs")) {
    out.push(`SELECT l.customer_id cid, ${logClassSql()} k FROM call_logs l ${ev ? "LEFT JOIN voip_after_call_events e ON e.call_log_id=l.id" : ""}`);
  }
  if (ev && hasColumn("voip_after_call_events", "customer_id")) {
    const mob = hasColumn("voip_after_call_events", "mobile_answered_at") ? " OR e.mobile_answered_at IS NOT NULL" : "";
    out.push(`SELECT e.customer_id cid, (CASE
        WHEN e.direction='incoming' THEN (CASE WHEN e.status='ANSWERED'${mob} THEN 'inbound_answered' ELSE 'inbound_missed' END)
        WHEN e.status='ANSWERED'${mob} THEN 'attempt_answered'
        WHEN e.status='RINGING' THEN 'none'
        ELSE 'attempt_no' END) k
      FROM voip_after_call_events e WHERE e.call_log_id IS NULL AND e.customer_id IS NOT NULL${hasColumn("voip_after_call_events", "is_live") ? " AND COALESCE(e.is_live,0)=0" : ""}`);
  }
  if (hasColumn("voip_click_calls", "customer_id")) {
    const linkCond = ev && hasColumn("voip_click_calls", "event_id") ? " WHERE NOT EXISTS (SELECT 1 FROM voip_after_call_events le WHERE le.id=v.event_id)" : "";
    out.push(`SELECT v.customer_id cid, (CASE
        WHEN v.outcome='answered' OR v.cust_status='ANSWERED' THEN 'attempt_answered'
        WHEN v.cust_status='NOT_DIALED' OR v.state IN ('me_timeout','error') THEN 'none'
        ELSE 'attempt_no' END) k
      FROM voip_click_calls v${linkCond}`);
  }
  return out.length ? out.join(" UNION ALL ") : "SELECT NULL cid, 'none' k WHERE 0";
}

function inClassSet(alias: string, classes: string[]): string {
  const list = classes.map((k) => `'${k}'`).join(",");
  return `${alias}.id IN (SELECT cs.cid FROM (${recordsSql()}) cs WHERE cs.cid IS NOT NULL AND cs.k IN (${list}))`;
}


const provBusy = (e: string) => `upper(replace(replace(COALESCE(${e}.status,''),' ','_'),'-','_')) = 'BUSY'`;

/**
 * Call records of every customer as (cid, k, ts, res): k = class, ts = record time, res = the «نتیجه‌ی تماس» option the record
 * stands for (answered | no_answer | off_or_busy | NULL when it cannot be told).
 * res priority for a call_logs row: expert's call_result → legacy outcome → phone-system status → first-call form result →
 * legacy no-answer wording; any other manually logged call counts as «جواب داد» (same default as the class logic).
 */
function resultRecordsSql(): string {
  const ev = hasColumn("voip_after_call_events", "call_log_id");
  const out: string[] = [];
  if (hasTable("call_logs")) {
    const cr = hasColumn("call_logs", "call_result") ? "l.call_result" : "NULL";
    const oc = hasColumn("call_logs", "outcome") ? "l.outcome" : "NULL";
    const ts = hasColumn("call_logs", "started_at") ? "COALESCE(l.started_at, l.created_at)" : "l.created_at";
    const linked = ev ? "e.id IS NOT NULL" : "0";
    const mob = ev && hasColumn("voip_after_call_events", "mobile_answered_at") ? " OR e.mobile_answered_at IS NOT NULL" : "";
    const qual = hasTable("team_sales_qualifications")
      ? "(SELECT tq.call_result FROM team_sales_qualifications tq WHERE tq.call_log_id=l.id ORDER BY tq.id DESC LIMIT 1)"
      : "NULL";
    const res = `(CASE
      WHEN ${cr} IN ('answered','no_answer','off_or_busy') THEN ${cr}
      WHEN ${oc} IN ('answered','follow_up','connected') THEN 'answered'
      WHEN ${oc}='no_answer' THEN 'no_answer'
      WHEN ${linked} AND (e.status='ANSWERED'${mob}) THEN 'answered'
      WHEN ${linked} AND ${provBusy("e")} THEN 'off_or_busy'
      WHEN ${linked} AND ${provNo("e")} THEN 'no_answer'
      WHEN ${qual} IN ('answered','callback','wrong_number') THEN 'answered'
      WHEN ${qual}='no_answer' THEN 'no_answer'
      WHEN ${NO_ANSWER_TEXT("l")} THEN 'no_answer'
      WHEN ${SMS_ONLY("l")} THEN NULL
      ELSE 'answered' END)`;
    out.push(`SELECT l.customer_id cid, ${logClassSql()} k, ${ts} ts, ${res} res FROM call_logs l ${ev ? "LEFT JOIN voip_after_call_events e ON e.call_log_id=l.id" : ""}`);
  }
  if (ev && hasColumn("voip_after_call_events", "customer_id")) {
    const mob = hasColumn("voip_after_call_events", "mobile_answered_at") ? " OR e.mobile_answered_at IS NOT NULL" : "";
    out.push(`SELECT e.customer_id cid, (CASE
        WHEN e.direction='incoming' THEN (CASE WHEN e.status='ANSWERED'${mob} THEN 'inbound_answered' ELSE 'inbound_missed' END)
        WHEN e.status='ANSWERED'${mob} THEN 'attempt_answered'
        WHEN e.status='RINGING' THEN 'none'
        ELSE 'attempt_no' END) k, e.started_at ts,
      (CASE WHEN e.status='ANSWERED'${mob} THEN 'answered' WHEN e.status='RINGING' THEN NULL WHEN ${provBusy("e")} THEN 'off_or_busy' ELSE 'no_answer' END) res
      FROM voip_after_call_events e WHERE e.call_log_id IS NULL AND e.customer_id IS NOT NULL${hasColumn("voip_after_call_events", "is_live") ? " AND COALESCE(e.is_live,0)=0" : ""}`);
  }
  if (hasColumn("voip_click_calls", "customer_id")) {
    const linkCond = ev && hasColumn("voip_click_calls", "event_id") ? " WHERE NOT EXISTS (SELECT 1 FROM voip_after_call_events le WHERE le.id=v.event_id)" : "";
    out.push(`SELECT v.customer_id cid, (CASE
        WHEN v.outcome='answered' OR v.cust_status='ANSWERED' THEN 'attempt_answered'
        WHEN v.cust_status='NOT_DIALED' OR v.state IN ('me_timeout','error') THEN 'none'
        ELSE 'attempt_no' END) k, v.created_at ts,
      (CASE
        WHEN v.outcome='answered' OR v.cust_status='ANSWERED' THEN 'answered'
        WHEN v.cust_status='NOT_DIALED' OR v.state IN ('me_timeout','error') THEN NULL
        WHEN upper(COALESCE(v.cust_status,''))='BUSY' THEN 'off_or_busy'
        ELSE 'no_answer' END) res
      FROM voip_click_calls v${linkCond}`);
  }
  return out.length ? out.join(" UNION ALL ") : "SELECT NULL cid, 'none' k, NULL ts, NULL res WHERE 0";
}

/** WHERE fragment (no leading AND) for alias of customers. */
export function customerCallStatusSql(status: CustomerCallStatus, alias = "c"): string {
  ensureCustomerCallStatusIndex();
  if (status === "no_contact") {
    // Final owner rule: zero call records of any kind (incoming, outgoing, logs, reports).
    return `(${alias}.id NOT IN (SELECT cs.cid FROM (${recordsSql()}) cs WHERE cs.cid IS NOT NULL AND cs.k <> 'none'))`;
  }
  if (status.startsWith("result:")) {
    const key = status.slice(7) as CallResultOption;
    if (!(CALL_RESULT_OPTIONS as readonly string[]).includes(key)) return "0";
    return `(${alias}.id IN (SELECT lr.cid FROM (
        SELECT rr.cid cid, rr.res res, ROW_NUMBER() OVER (PARTITION BY rr.cid ORDER BY rr.ts DESC, rr.rid DESC) rn
        FROM (SELECT r0.*, ROW_NUMBER() OVER () rid FROM (${resultRecordsSql()}) r0) rr
        WHERE rr.cid IS NOT NULL AND rr.k <> 'none'
      ) lr WHERE lr.rn = 1 AND lr.res = '${key}'))`;
  }
  const attempt = inClassSet(alias, ["attempt_answered", "attempt_no"]);
  const answered = inClassSet(alias, ["attempt_answered", "inbound_answered"]);
  return `((${attempt}) AND NOT (${answered}))`;
}
