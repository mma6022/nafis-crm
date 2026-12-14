import { noteText } from "./note-text";
/**
 * Team-sales model (qualifier Kazemi -> closers Hasani/Ghasemi), server side.
 * Inert unless notification_settings.team_sales_config has {"enabled":true}.
 * Priority-history logging (customer_priority_history) is always on: it is additive and invisible.
 * Never sends SMS (customers or staff): closer reminders are in-app only (reminder_sms_deliveries pre-marked).
 */
import { rfTagHandoff } from "./reminder-follow";
import { ensureManualOutcomeSchema, type ManualOutcome } from "./call-outcome";
import { cqAutoCloseOnly } from "./call-queue";
import { callNoteError } from "./call-note-rule";
import { crmDb, execute, executeChanges, queryRow, queryRows, runImmediateTransaction } from "./crm-db";
import {
  addWorkingHours, computeLeadPriority, evaluatePlans, isFirstCallForm, matchesFromEvaluation, matchPlans, mergeTeamSalesConfig,
  normalizeFirstCallAnswers, planReasonText, plansFromRows, validateAnswers, type LegacyRankRef,
  type LeadOutcome, type PlanEvaluation, type PlanMatch, type QualifierAnswers, type TeamSalesConfig,
} from "./team-sales-rules";
import { cleanProfile, type ApplicantProfile } from "./plan-profile-match";
import { noteSalespersonChange } from "./expert-intro-sms";
import { applyNonP1TransferInTx } from "./nonp1-transfer";
import {
  mtFlagOn, resolveTeam, resolveTeamSalesConfig, nextP1Owner, peekP1Owner, type ResolveHint,
} from "./multi-team";
import { chooseCloserFor, type CloserChoice } from "./closer-return";
import { aaCustomerFacts, aaDecide, aaFlagOn, aaLog, type AaContext } from "./auto-assign-rules";
import { cqTransferGate } from "./call-queue-r3";
import { csCheckView, csLegacyTolerate, csMarked, csMetaOf, csOn, csPrepare, csRecordForm, csRulesView, csValuesOfAnswers, type CsKey, type CsMeta } from "./call-summary-fields-core";
import { consultProfile, dataFromAnswers, latestConsultApplicantProfile, officialGrade, recordFirstCallVersion, recordFirstCallEditVersion } from "./consult-profile";

export const TEAM_SALES_CONFIG_KEY = "team_sales_config";
export const TEAM_SALES_CURSOR_KEY = "team_sales_closer_cursor";

let schemaReady = false;
export function ensureTeamSalesSchema(): void {
  if (schemaReady) return;
  crmDb.exec(`
    CREATE TABLE IF NOT EXISTS customer_priority_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL,
      old_priority INTEGER,
      new_priority INTEGER,
      old_salesperson_id INTEGER,
      new_salesperson_id INTEGER,
      actor_user_id INTEGER,
      source TEXT NOT NULL,
      reason TEXT,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_customer_priority_history_customer
      ON customer_priority_history(customer_id, id DESC);
    CREATE TABLE IF NOT EXISTS team_sales_qualifications (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL,
      actor_user_id INTEGER NOT NULL,
      call_log_id INTEGER,
      call_result TEXT NOT NULL,
      answers_json TEXT NOT NULL,
      matches_json TEXT NOT NULL,
      priority INTEGER NOT NULL,
      outcome TEXT NOT NULL,
      score INTEGER,
      reasons_json TEXT NOT NULL,
      next_action_at TEXT,
      note TEXT NOT NULL,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_team_sales_qualifications_customer
      ON team_sales_qualifications(customer_id, id DESC);
  `);
  ensureSelectedPlansColumn();
  ensureNoPlanColumns();
  schemaReady = true;
}

/**
 * crm-call-form-plans (additive): plans Kazemi picked in the first-call form, snapshotted at submit time
 * ([{id,name,bank,max,status,conditionId,reasons}]). NULL for older rows / forms. Rollback: scripts/call-form-plans-rollback.mjs.
 */
export function ensureSelectedPlansColumn(): void {
  const cols = queryRows<{ name: string }>("SELECT name FROM pragma_table_info('team_sales_qualifications')");
  if (cols.length && !cols.some((c) => c.name === "selected_plans_json"))
    crmDb.exec("ALTER TABLE team_sales_qualifications ADD COLUMN selected_plans_json TEXT");
}

/** Release 81 (additive): 1 = the first-call questions were skipped because «جواب نداد» / «خاموش یا اشغال» was chosen; 0 = «جواب داد»; NULL = older rows. */
export function ensureQuestionsSkippedColumn(): void {
  const cols = queryRows<{ name: string }>("SELECT name FROM pragma_table_info('team_sales_qualifications')");
  if (cols.length && !cols.some((c) => c.name === "questions_skipped"))
    crmDb.exec("ALTER TABLE team_sales_qualifications ADD COLUMN questions_skipped INTEGER");
}

/**
 * crm-no-plan-option (additive): «هیچ طرحی به این مشتری نمی‌خوره» on the first-call form (1 = chosen, NULL otherwise)
 * and its optional short «چرا؟» note. Rollback: scripts/no-plan-option-rollback.mjs.
 */
export function ensureNoPlanColumns(): void {
  const cols = queryRows<{ name: string }>("SELECT name FROM pragma_table_info('team_sales_qualifications')");
  if (!cols.length) return;
  if (!cols.some((c) => c.name === "no_plan_fit")) crmDb.exec("ALTER TABLE team_sales_qualifications ADD COLUMN no_plan_fit INTEGER");
  if (!cols.some((c) => c.name === "no_plan_note")) crmDb.exec("ALTER TABLE team_sales_qualifications ADD COLUMN no_plan_note TEXT");
}
export const NO_PLAN_NOTE_MAX = null;

export function getTeamSalesConfig(): TeamSalesConfig {
  const row = queryRow<{ value: string }>("SELECT value FROM notification_settings WHERE key=?", [TEAM_SALES_CONFIG_KEY]);
  if (!row) return mergeTeamSalesConfig(null);
  try { return mergeTeamSalesConfig(JSON.parse(row.value)); } catch { return mergeTeamSalesConfig(null); }
}

/** Legacy config when flag.multi_team_v1 is OFF; the customer's (or actor's) team config when it is ON. */
export function teamConfigFor(hint: ResolveHint = {}): TeamSalesConfig {
  return mtFlagOn() ? resolveTeamSalesConfig(hint) : getTeamSalesConfig();
}

export type PriorityChange = {
  customerId: number; oldPriority: number | null; newPriority: number | null;
  oldSalespersonId: number | null; newSalespersonId: number | null;
  actorUserId: number | null; source: "customer_update" | "promote" | "qualifier_form" | "no_answer_archive" | "first_call_edit" | "nonp1_auto_transfer" | "inbound_first_call" | "expert_upgrade" | "site_apply_form";
  reason?: string | null; at?: string; always?: boolean;
};
export function logPriorityChange(c: PriorityChange): void {
  ensureTeamSalesSchema();
  if (!c.always && c.oldPriority === c.newPriority && c.oldSalespersonId === c.newSalespersonId) return;
  execute(
    `INSERT INTO customer_priority_history
     (customer_id, old_priority, new_priority, old_salesperson_id, new_salesperson_id, actor_user_id, source, reason, created_at)
     VALUES (?,?,?,?,?,?,?,?,?)`,
    [c.customerId, c.oldPriority, c.newPriority, c.oldSalespersonId, c.newSalespersonId, c.actorUserId,
      c.source, c.reason ?? null, c.at ?? new Date().toISOString()],
  );
  // crm-expert-intro-sms: queue the customer SMS on a qualifier → expert hand-off (inert while its switch is OFF; never throws).
  if (c.oldSalespersonId !== c.newSalespersonId) noteSalespersonChange({ customerId: c.customerId, oldSalespersonId: c.oldSalespersonId,
    newSalespersonId: c.newSalespersonId, source: c.source, qualifierId: teamConfigFor({ customerId: c.customerId, salespersonId: c.newSalespersonId }).qualifierSalespersonId ?? null });
}

export function priorityHistory(customerId: number) {
  ensureTeamSalesSchema();
  return queryRows<Record<string, unknown>>(
    `SELECT h.id, h.old_priority AS oldPriority, h.new_priority AS newPriority,
            h.old_salesperson_id AS oldSalespersonId, h.new_salesperson_id AS newSalespersonId,
            h.actor_user_id AS actorUserId, u.full_name AS actorName, h.source, h.reason, h.created_at AS createdAt
     FROM customer_priority_history h LEFT JOIN users u ON u.id = h.actor_user_id
     WHERE h.customer_id = ? ORDER BY h.id DESC LIMIT 200`, [customerId]);
}

/** Round-robin over active closers. Must run inside a write transaction. */
export function nextCloserSalespersonId(cfg: TeamSalesConfig, hint: ResolveHint = {}): number {
  if (mtFlagOn()) {
    const team = resolveTeam(hint);
    if (!team) throw new TeamSalesError(409, "هیچ کارشناس پیگیری فعالی تعریف نشده است.");
    try { return nextP1Owner(team); }
    catch { throw new TeamSalesError(409, "هیچ کارشناس پیگیری فعالی تعریف نشده است."); }
  }
  const active = new Set(queryRows<{ id: number }>(
    `SELECT id FROM salespersons WHERE active=1 AND id IN (${cfg.closerSalespersonIds.map(() => "?").join(",")})`,
    cfg.closerSalespersonIds).map((r) => Number(r.id)));
  const order = cfg.closerSalespersonIds.filter((id) => active.has(id));
  if (!order.length) throw new TeamSalesError(409, "هیچ کارشناس پیگیری فعالی تعریف نشده است.");
  const raw = queryRow<{ value: string }>("SELECT value FROM notification_settings WHERE key=?", [TEAM_SALES_CURSOR_KEY]);
  const counter = Math.max(0, Number.parseInt(raw?.value ?? "0", 10) || 0);
  const chosen = order[counter % order.length];
  execute(
    `INSERT INTO notification_settings (key, value, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at`,
    [TEAM_SALES_CURSOR_KEY, String(counter + 1), new Date().toISOString()]);
  return chosen;
}

export class TeamSalesError extends Error {
  constructor(public status: number, message: string) { super(message); }
}

export type Actor = { id: number; role: string; salespersonId: number | null; fullName: string | null };

type CustomerState = { id: number; name: string; salesperson_id: number | null; priority: number | null;
  status: string; merged_into_customer_id: number | null };

function loadCustomer(id: number): CustomerState {
  const c = queryRow<CustomerState>(
    "SELECT id, name, salesperson_id, priority, status, merged_into_customer_id FROM customers WHERE id=?", [id]);
  if (!c || c.merged_into_customer_id != null) throw new TeamSalesError(404, "Customer not found");
  return c;
}

function assertQualifierAccess(actor: Actor, c: CustomerState, cfg: TeamSalesConfig) {
  if (!cfg.enabled) throw new TeamSalesError(404, "Team sales is not enabled");
  const isAdmin = actor.role === "admin";
  if (!isAdmin && actor.salespersonId !== cfg.qualifierSalespersonId)
    throw new TeamSalesError(403, "فقط کارشناس تماس اول یا مدیر می‌تواند این کار را انجام دهد.");
  if (!isAdmin && Number(c.salesperson_id) !== cfg.qualifierSalespersonId)
    throw new TeamSalesError(404, "Customer not found");
  if (c.status !== "in_progress") throw new TeamSalesError(409, "فقط پرونده‌های در جریان قابل ارتقا هستند.");
}

/**
 * NEWCUST-65 (Mohammad 2026-10-28 11:36): a closer (Hasani / Ghasemi) may submit the first-call form ONLY on a customer they
 * registered themselves through «تماس ورودی داشتم › ثبت مشتری جدید» (el_incoming_log new_create/created by this user,
 * registered_by = this user, lead_source inbound_call) and that is still their own. Not for trainees, not for the qualifier
 * (Kazemi keeps assertQualifierAccess unchanged), never for any other customer.
 */
export const INBOUND_FIRST_CALL_SOURCE = "inbound_first_call" as const;
export function isInboundSelfRegistered(actor: Actor, customerId: number, cfg: TeamSalesConfig = teamConfigFor({ customerId, salespersonId: actor.salespersonId })): boolean {
  if (!cfg.enabled || actor.salespersonId == null) return false;
  const sp = Number(actor.salespersonId);
  if (sp === Number(cfg.qualifierSalespersonId) || !cfg.closerSalespersonIds.map(Number).includes(sp)) return false;
  if (!queryRow("SELECT 1 x FROM sqlite_master WHERE type='table' AND name='el_incoming_log'")) return false;
  return Boolean(queryRow(
    `SELECT 1 x FROM customers c JOIN el_incoming_log l ON l.customer_id=c.id AND l.user_id=? AND l.action='new_create' AND l.result='created'
     WHERE c.id=? AND c.salesperson_id=? AND c.registered_by=? AND c.lead_source='inbound_call' AND c.merged_into_customer_id IS NULL LIMIT 1`,
    [actor.id, customerId, sp, actor.id]));
}

const FA_DIGITS = "۰۱۲۳۴۵۶۷۸۹";
const fa = (v: string | number) => String(v).replace(/[0-9]/g, (d) => FA_DIGITS[Number(d)]);
const WEEKDAYS = ["یکشنبه", "دوشنبه", "سه‌شنبه", "چهارشنبه", "پنجشنبه", "جمعه", "شنبه"];
const TEHRAN_OFFSET_MS = 210 * 60 * 1000;
/** "امروز ۱۳:۱۵" / "فردا ۹:۳۰" / "شنبه ۱۱:۰۰" in Tehran wall-clock. */
export function formatDue(due: Date, now: Date): string {
  const d = new Date(due.getTime() + TEHRAN_OFFSET_MS), n = new Date(now.getTime() + TEHRAN_OFFSET_MS);
  const day = (x: Date) => Math.floor(x.getTime() / 86400000);
  const hm = `${fa(d.getUTCHours())}:${fa(String(d.getUTCMinutes()).padStart(2, "0"))}`;
  const diff = day(d) - day(n);
  return `${diff === 0 ? "امروز" : diff === 1 ? "فردا" : WEEKDAYS[d.getUTCDay()]} ${hm}`;
}
/** "آقای کاظمی" -> "کاظمی" for short labels. */
export const shortName = (name: string) => name.replace(/^(آقای|خانم)\s+/, "").trim();

function ensureReminderSmsTable() {
  // Same DDL as reminder-sms-core (idempotent); lets us mark a reminder as in-app only.
  crmDb.exec(`CREATE TABLE IF NOT EXISTS reminder_sms_deliveries (
      reminder_id INTEGER PRIMARY KEY REFERENCES reminders(id) ON DELETE CASCADE,
      status TEXT NOT NULL, claim_token TEXT, attempted_at TEXT,
      next_attempt_at TEXT, sent_at TEXT, provider_id TEXT, error_code TEXT
    )`);
}

export type PromoteResult = {
  customerId: number; closerSalespersonId: number; closerName: string; dueAt: string; dueLabel: string;
  reminderId: number | null; callLogId: number; notificationId: number | null; message: string;
  /** crm-kz-return: how the closer was chosen — back to the previous expert, or the fair split (round-robin).
   *  t1172 (flag.auto_assign_rules_v1): «auto_rule» = an admin rule chose the expert; «kept» = nobody moved (switch OFF / no rule). */
  assignment: CloserChoice["kind"] | "auto_rule" | "kept"; assignmentLabel: string;
};

/**
 * Inside ONE write transaction: priority=1 + closer (crm-kz-return: the customer's previous main expert when there is one,
 * otherwise the next closer by round-robin — a return never advances the cursor) + history call_log
 * «ارتقا به اولویت ۱ توسط …» + one p1_assigned bell event for the closer + in-app reminder (no SMS) + history row.
 */
function promoteInTx(c: CustomerState, actor: Actor, cfg: TeamSalesConfig, source: PriorityChange["source"],
  reason: string | null, now: Date, note: string | null = null): PromoteResult {
  // t1172 «ارسال خودکار مشتری» (flag.auto_assign_rules_v1 ON): an enabled matching rule (switch ON) decides instead of the closer hand-off.
  // «legacy» (switch OFF, no rule, target unavailable) → the closer hand-off below runs exactly as today.
  // Only a «پیش کارشناس فعلی بماند» rule (or a rule whose target is the current owner) keeps the customer (keepP1InTx).
  let aaTo: number | null = null; let aaLabel = "";
  if (aaFlagOn()) {
    const ctx: AaContext = { event: "priority_1", customerId: c.id, priority: 1, ownerSalespersonId: c.salesperson_id, ...aaCustomerFacts(c.id) };
    const d = aaDecide(ctx, { commit: true });
    if (d.kind !== "legacy") aaLog({ ctx, decision: d, via: String(source), actorUserId: actor.id, now });
    if (d.kind === "keep") return keepP1InTx(c, actor, source, reason, now, note, d.reasonFa);
    if (d.kind === "assign") { aaTo = d.toSalespersonId; aaLabel = `ارسال خودکار: ${d.rule.name}`; }
  }
  const choice: { kind: PromoteResult["assignment"]; label: string } = aaTo != null ? { kind: "auto_rule", label: aaLabel } : chooseCloserFor(c.id, c.salesperson_id, cfg);
  const closer = aaTo != null ? aaTo : choice.kind === "previous_expert" ? (choice as Extract<CloserChoice, { kind: "previous_expert" }>).salespersonId
    : nextCloserSalespersonId(cfg, { customerId: c.id, salespersonId: c.salesperson_id });
  // crm-call-queue R3 «بررسی سپردن» (flag.transfer_check, OFF = no-op): may throw before any write of this hand-off → whole transaction (cursor too) rolls back.
  const tcOverride = cqTransferGate({ customerId: c.id, customerName: c.name, fromSp: c.salesperson_id, toSp: closer, actor, source, now });
  const nowIso = now.toISOString();
  const preMax = Number(queryRow<{ m: number | null }>("SELECT MAX(id) AS m FROM site_notification_events")?.m ?? 0);
  const changed = executeChanges(
    "UPDATE customers SET priority=1, salesperson_id=? WHERE id=? AND salesperson_id IS ? AND status='in_progress'",
    [closer, c.id, c.salesperson_id]);
  if (changed !== 1) throw new TeamSalesError(409, "پرونده همزمان تغییر کرد؛ دوباره تلاش کنید.");
  rfTagHandoff(c.id, String(source)); // REMINDERS-FOLLOW: open reminders already followed the customer (trigger); label the hand-off row.
  const nameOf = (id: number | null) => id == null ? null : queryRow<{ name: string }>("SELECT name FROM salespersons WHERE id=?", [id])?.name ?? null;
  const qualifierName = nameOf(cfg.qualifierSalespersonId) ?? "کارشناس تماس اول";
  const actorName = (actor.salespersonId != null ? nameOf(actor.salespersonId) : null) ?? actor.fullName ?? qualifierName;
  const closerName = nameOf(closer) ?? "کارشناس پیگیری";
  const due = addWorkingHours(now, cfg.closerFirstCallWorkingHours, cfg);
  const dueAt = due.toISOString();
  const dueLabel = formatDue(due, now);
  const prev = c.priority == null ? "بدون اولویت" : `اولویت ${fa(c.priority)}`;
  const fromForm = source === "qualifier_form";

  // Timeline row (shows in «خط زمانی ارتباط»).
  const callLogId = execute(
    `INSERT INTO call_logs (customer_id, salesperson_id, subject, customer_request, expert_notes, created_at, salesperson_name_snapshot)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [c.id, actor.salespersonId ?? null, `ارتقا به اولویت ۱ توسط ${shortName(actorName)}`, null,
      [`واگذاری به ${closerName} (${choice.label}) — قبلاً ${prev}${fromForm ? " — از فرم تماس اول" : ""}`,
        `مهلت تماس ${closerName}: ${fa(cfg.closerFirstCallWorkingHours)} ساعت کاری (تا ${dueLabel})`,
        note ? `یادداشت: ${note}` : null,
        // crm-call-queue R3: an override (admin or warn mode) stays in the customer's history with its reason.
        tcOverride ? `انتقال با نادیده گرفتن شرط${tcOverride.actorRole === "admin" ? " (مدیر)" : ""} — دلیل: ${tcOverride.reason}` : null].filter(Boolean).join("\n"),
      nowIso, actorName]);

  // Exactly one bell event for the closer: reuse the customers-UPDATE trigger row, drop the call_logs one.
  const title = `مشتری اولویت ۱ جدید: ${c.name}`;
  const body = `${fromForm ? `از فرم تماس اول ${actorName}` : `ارتقا توسط ${actorName}`} — مهلت تماس تا ${dueLabel}`;
  const triggered = queryRows<{ id: number; resource_type: string }>(
    "SELECT id, resource_type FROM site_notification_events WHERE id>? AND customer_id=? ORDER BY id", [preMax, c.id]);
  const keep = triggered.find((e) => e.resource_type === "customer");
  const drop = triggered.filter((e) => e !== keep).map((e) => Number(e.id));
  if (drop.length) executeChanges(`DELETE FROM site_notification_events WHERE id IN (${drop.map(() => "?").join(",")})`, drop);
  let notificationId: number | null = null;
  if (keep) {
    executeChanges("UPDATE site_notification_events SET kind='p1_assigned', title=?, body=?, owner_id=? WHERE id=?",
      [title, body, closer, keep.id]);
    notificationId = Number(keep.id);
  } else {
    notificationId = execute(
      `INSERT INTO site_notification_events(customer_id,customer_name,owner_id,resource_type,resource_id,kind,title,body,permission,created_at)
       VALUES (?,?,?,'customer',?,'p1_assigned',?,?,'customers.view',?)`,
      [c.id, c.name, closer, c.id, title, body, nowIso]);
  }

  // Older events of this customer become visible to the closer (scope = current owner): mark them read for them.
  const closerUser = queryRow<{ id: number }>(
    `SELECT id FROM users WHERE salesperson_id=? AND active=1 ORDER BY (role='salesperson') DESC, id LIMIT 1`, [closer]);
  if (closerUser && queryRow("SELECT 1 FROM sqlite_master WHERE type='table' AND name='site_notification_reads'")) {
    executeChanges(
      `INSERT OR IGNORE INTO site_notification_reads(user_id,event_id,read_at)
       SELECT ?, id, ? FROM site_notification_events WHERE customer_id=? AND id<=?`,
      [closerUser.id, nowIso, c.id, preMax]);
  }

  // In-app reminder at the deadline. SMS is explicitly disabled for it (delivery row pre-marked; worker skips it).
  let reminderId: number | null = null;
  if (closerUser) {
    reminderId = execute(
      `INSERT INTO reminders (user_id, salesperson_id, customer_id, subject, message, remind_at, sent_sms, done, created_at, call_id)
       VALUES (?, ?, ?, ?, ?, ?, 0, 0, ?, ?)`,
      [closerUser.id, closer, c.id, "تماس با مشتری اولویت ۱",
        `${c.name}: ارتقا به اولویت ۱ توسط ${actorName}. مهلت اولین تماس: ${fa(cfg.closerFirstCallWorkingHours)} ساعت کاری.${note ? `\n${note}` : ""}`,
        dueAt, nowIso, callLogId]);
    ensureReminderSmsTable();
    execute(
      `INSERT INTO reminder_sms_deliveries (reminder_id, status, error_code) VALUES (?, 'rejected', 'in_app_only')
       ON CONFLICT(reminder_id) DO UPDATE SET status='rejected', error_code='in_app_only'`, [reminderId]);
  }
  logPriorityChange({ customerId: c.id, oldPriority: c.priority, newPriority: 1, oldSalespersonId: c.salesperson_id,
    newSalespersonId: closer, actorUserId: actor.id, source, reason: [choice.label, reason, note].filter(Boolean).join(" — "), at: nowIso });
  return { customerId: c.id, closerSalespersonId: closer, closerName, dueAt, dueLabel, reminderId, callLogId, notificationId,
    message: `به ${closerName} واگذار شد`, assignment: choice.kind, assignmentLabel: choice.label };
}

/**
 * t1172: P1 without a hand-off (a «پیش کارشناس فعلی بماند» rule, or a rule whose target is the current owner; switch ON). Same shape as closerSelfUpgrade:
 * priority=1 only, one timeline row, no bell / reminder / SMS, one history row (source expert_upgrade, owner unchanged — so the
 * qualifier P1 commission event, which reads source qualifier_form / promote, is not created for a customer nobody was handed).
 */
function keepP1InTx(c: CustomerState, actor: Actor, source: PriorityChange["source"], reason: string | null, now: Date, note: string | null, why: string): PromoteResult {
  const nowIso = now.toISOString();
  const preMax = Number(queryRow<{ m: number | null }>("SELECT MAX(id) AS m FROM site_notification_events")?.m ?? 0);
  const changed = executeChanges("UPDATE customers SET priority=1 WHERE id=? AND salesperson_id IS ? AND status='in_progress'", [c.id, c.salesperson_id]);
  if (changed !== 1) throw new TeamSalesError(409, "پرونده همزمان تغییر کرد؛ دوباره تلاش کنید.");
  const nameOf = (id: number | null) => id == null ? null : queryRow<{ name: string }>("SELECT name FROM salespersons WHERE id=?", [id])?.name ?? null;
  const ownerName = nameOf(c.salesperson_id) ?? "کارشناس فعلی";
  const actorName = (actor.salespersonId != null ? nameOf(actor.salespersonId) : null) ?? actor.fullName ?? "کارشناس";
  const prev = c.priority == null ? "بدون اولویت" : `اولویت ${fa(c.priority)}`;
  const callLogId = execute(
    `INSERT INTO call_logs (customer_id, salesperson_id, subject, customer_request, expert_notes, created_at, salesperson_name_snapshot)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
    [c.id, actor.salespersonId ?? null, `ارتقا به اولویت ۱ توسط ${shortName(actorName)}`, null,
      [`پرونده نزد ${ownerName} ماند — قبلاً ${prev}${source === "qualifier_form" ? " — از فرم تماس اول" : ""}`, why, note ? `یادداشت: ${note}` : null].filter(Boolean).join("\n"),
      nowIso, actorName]);
  executeChanges("DELETE FROM site_notification_events WHERE id>? AND customer_id=?", [preMax, c.id]);
  logPriorityChange({ customerId: c.id, oldPriority: c.priority, newPriority: 1, oldSalespersonId: c.salesperson_id, newSalespersonId: c.salesperson_id,
    actorUserId: actor.id, source: "expert_upgrade", reason: [why, reason, note].filter(Boolean).join(" — "), at: nowIso, always: true });
  return { customerId: c.id, closerSalespersonId: Number(c.salesperson_id ?? 0), closerName: ownerName, dueAt: "", dueLabel: "", reminderId: null, callLogId,
    notificationId: null, message: `اولویت ۱ شد و نزد ${ownerName} ماند`, assignment: "kept", assignmentLabel: why };
}

/** crm-kz-return: who a hand-off of THIS customer would go to (previous expert or fair-split turn), without reserving it. */
export function peekCloserFor(customerId: number): { salespersonId: number; name: string; assignment: CloserChoice["kind"]; assignmentLabel: string } | null {
  const hint: ResolveHint = { customerId };
  const cfg = teamConfigFor(hint);
  const c = queryRow<{ salesperson_id: number | null }>("SELECT salesperson_id FROM customers WHERE id=?", [customerId]);
  if (!c) return null;
  hint.salespersonId = c.salesperson_id == null ? null : Number(c.salesperson_id);
  const choice = chooseCloserFor(customerId, hint.salespersonId, cfg);
  if (choice.kind === "previous_expert") {
    const name = queryRow<{ name: string }>("SELECT name FROM salespersons WHERE id=?", [choice.salespersonId])?.name ?? "";
    return { salespersonId: choice.salespersonId, name, assignment: choice.kind, assignmentLabel: choice.label };
  }
  const next = peekNextCloser(hint);
  return next ? { ...next, assignment: choice.kind, assignmentLabel: choice.label } : null;
}

/** Name of the closer whose turn is next, without reserving it. */
export function peekNextCloser(hint: ResolveHint = {}): { salespersonId: number; name: string } | null {
  if (mtFlagOn()) {
    const team = resolveTeam(hint);
    return team ? peekP1Owner(team) : null;
  }
  const cfg = getTeamSalesConfig();
  const active = new Set(queryRows<{ id: number }>(
    `SELECT id FROM salespersons WHERE active=1 AND id IN (${cfg.closerSalespersonIds.map(() => "?").join(",")})`,
    cfg.closerSalespersonIds).map((r) => Number(r.id)));
  const order = cfg.closerSalespersonIds.filter((id) => active.has(id));
  if (!order.length) return null;
  const raw = queryRow<{ value: string }>("SELECT value FROM notification_settings WHERE key=?", [TEAM_SALES_CURSOR_KEY]);
  const id = order[(Math.max(0, Number.parseInt(raw?.value ?? "0", 10) || 0)) % order.length];
  return { salespersonId: id, name: queryRow<{ name: string }>("SELECT name FROM salespersons WHERE id=?", [id])?.name ?? "" };
}

export function promoteToPriorityOne(customerId: number, actor: Actor, note: string | null = null, now = new Date()) {
  ensureTeamSalesSchema();
  const cfg = teamConfigFor({ customerId, salespersonId: actor.salespersonId });
  return runImmediateTransaction(() => {
    const c = loadCustomer(customerId);
    assertQualifierAccess(actor, c, cfg);
    if (c.priority === 1) throw new TeamSalesError(409, "این مشتری از قبل اولویت ۱ است.");
    return promoteInTx(c, actor, cfg, "promote", null, now, note);
  });
}

function activePlans(): ReturnType<typeof plansFromRows> {
  const plans = queryRows<Record<string, unknown>>("SELECT * FROM loan_plans WHERE active=1 ORDER BY id");
  const conds = queryRows<Record<string, unknown>>("SELECT * FROM loan_plan_conditions ORDER BY plan_id, sort_order, id");
  return plansFromRows(plans, conds);
}

function consecutiveNoAnswers(customerId: number): number {
  const rows = queryRows<{ call_result: string }>(
    "SELECT call_result FROM team_sales_qualifications WHERE customer_id=? ORDER BY id DESC LIMIT 20", [customerId]);
  let n = 0;
  for (const r of rows) { if (r.call_result !== "no_answer") break; n++; }
  return n;
}

/** The customer's latest recorded grades: a retired A–E letter is accepted only when it repeats one of these unchanged. */
function legacyRanks(customerId: number): LegacyRankRef {
  const rows = queryRows<{ answers_json: string }>(
    "SELECT answers_json FROM team_sales_qualifications WHERE customer_id=? ORDER BY id DESC LIMIT 20", [customerId]);
  const out: LegacyRankRef = {};
  for (const row of rows) {
    let a: Record<string, unknown> = {};
    try { a = JSON.parse(row.answers_json) ?? {}; } catch { continue; }
    if (out.creditRank === undefined && typeof a.creditRank === "string" && a.creditRank) out.creditRank = a.creditRank;
    if (out.gRank === undefined && typeof a.gRank === "string" && a.gRank) out.gRank = a.gRank;
  }
  return out;
}

/** Automatic matching that drives the priority: the first-call form uses the evaluator (fit + depends), older forms matchPlans. */
function autoMatches(answers: QualifierAnswers, plans: ReturnType<typeof plansFromRows>): { matches: PlanMatch[]; evals: PlanEvaluation[] } {
  if (answers.callResult !== "answered") return { matches: [], evals: [] };
  if (!isFirstCallForm(answers)) return { matches: matchPlans(answers, plans), evals: [] };
  const evals = evaluatePlans(answers, plans);
  return { matches: matchesFromEvaluation(evals), evals };
}

/**
 * «موارد اجباری خلاصه‌ی تماس» (flag.call_summary_fields_v1, OFF = this returns null and every path below is unchanged).
 * Flag-on answered first-call answers marked csFields:1: empty items allowed, docs[] → derived docsReady, letter ranks accepted.
 */
function csIn(raw: QualifierAnswers, actorId: number | null | undefined): { stored: QualifierAnswers; check: QualifierAnswers; err: string | null; meta: Partial<Record<CsKey, CsMeta>> } | null {
  if (!csMarked(raw) || !isFirstCallForm(raw) || raw.callResult !== "answered" || !csOn(actorId ?? null)) return null;
  const { csItems, ...rest } = raw as QualifierAnswers & { csItems?: unknown };
  const p = csPrepare(rest as Record<string, unknown>);
  return { stored: p.answers as QualifierAnswers, check: csCheckView(p.answers) as QualifierAnswers, err: p.err, meta: csMetaOf(csItems) };
}
/** CS-OFFTOL (flag off): see csLegacyTolerate. `base` = the answers being edited (null for a new form). */
function csOff(raw: QualifierAnswers, base: Record<string, unknown> | null) {
  return csLegacyTolerate(raw as unknown as Record<string, unknown>, base) as { stored: QualifierAnswers; check: QualifierAnswers; err: string | null; ssoEmptyOk: boolean } | null;
}
function lastAnsweredAnswers(customerId: number): Record<string, unknown> | null {
  const r = queryRow<{ answers_json: string }>("SELECT answers_json FROM team_sales_qualifications WHERE customer_id=? AND call_result='answered' ORDER BY id DESC LIMIT 1", [customerId]);
  try { return r ? JSON.parse(r.answers_json) ?? null : null; } catch { return null; }
}
const csR = (cs: unknown, a: QualifierAnswers): QualifierAnswers => (cs ? (csRulesView(a as Record<string, unknown>) as QualifierAnswers) : a);

/**
 * crm-no-plan-option (14:51): plan matching uses the OFFICIAL grade when an inquiry report exists (not invalidated by an
 * identity change); the customer's declared grade stays in the stored answers («اظهار مشتری»).
 */
function withOfficialGrade(customerId: number, answers: QualifierAnswers): QualifierAnswers {
  if (!isFirstCallForm(answers) || answers.callResult !== "answered") return answers;
  const official = officialGrade(customerId);
  return official ? { ...answers, creditRank: official.rank } : answers;
}

/** Step 5 of the first-call form: every active plan with status fit|depends|no and structured reasons. No writes. */
export function planOptions(customerId: number, answers: QualifierAnswers, now = new Date(), actorId?: number) {
  ensureTeamSalesSchema();
  const cs = actorId != null ? csIn(answers, actorId) : null;
  const lg = cs ? null : csOff(answers, lastAnsweredAnswers(customerId)); // edit's plan step: the record being edited
  const cx = cs ?? lg;
  const err = cx ? cx.err ?? validateAnswers(cx.check, now, legacyRanks(customerId), { forPlans: true }) : validateAnswers(answers, now, legacyRanks(customerId), { forPlans: true });
  if (err) throw new TeamSalesError(400, err);
  const plans = evaluatePlans(withOfficialGrade(customerId, cx ? csR(cx, normalizeFirstCallAnswers(cx.stored)) : answers), activePlans());
  // crm-no-plan-option: the form pre-checks «هیچ طرحی نمی‌خوره» when no plan is fit or depends.
  return { plans, noPlanDefault: !plans.some((p) => p.status !== "no") };
}

export type SelectedPlanSnapshot = {
  id: number; name: string; bank: string; max: number; status: "fit" | "depends";
  conditionId: number | string; reasons: string[];
};
function selectedSnapshot(selected: unknown, evals: PlanEvaluation[]): SelectedPlanSnapshot[] {
  if (selected == null) return [];
  if (!Array.isArray(selected)) throw new TeamSalesError(400, "فهرست طرح‌های انتخاب‌شده نامعتبر است.");
  const ids = [...new Set(selected.map((v) => Number(v)))];
  if (ids.some((id) => !Number.isInteger(id) || id <= 0)) throw new TeamSalesError(400, "فهرست طرح‌های انتخاب‌شده نامعتبر است.");
  if (ids.length > 50) throw new TeamSalesError(400, "تعداد طرح‌های انتخاب‌شده زیاد است.");
  return ids.map((id) => {
    const e = evals.find((x) => x.planId === id);
    if (!e) throw new TeamSalesError(400, "طرح انتخاب‌شده فعال نیست یا وجود ندارد.");
    if (e.status === "no") throw new TeamSalesError(400, `طرح «${e.planName}» با جواب‌های این تماس مناسب نیست و قابل انتخاب نیست.`);
    return { id: e.planId, name: e.planName, bank: e.bankName, max: e.max, status: e.status, conditionId: e.conditionId,
      reasons: e.reasons.filter((r) => r.kind === "unknown").map(planReasonText) };
  });
}

/** crm-no-plan-option: customers whose latest answered first-call form chose «هیچ طرحی نمی‌خوره» (grey list chip). */
export function latestNoPlanFit(customerIds: number[]): Set<number> {
  const out = new Set<number>();
  const ids = [...new Set(customerIds.filter((id) => Number.isInteger(id) && id > 0))];
  if (!ids.length) return out;
  ensureTeamSalesSchema();
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    const rows = queryRows<{ customer_id: number }>(
      `SELECT q.customer_id FROM team_sales_qualifications q
       WHERE q.no_plan_fit=1 AND q.id IN (SELECT MAX(id) FROM team_sales_qualifications
                      WHERE call_result='answered' AND customer_id IN (${chunk.map(() => "?").join(",")}) GROUP BY customer_id)`, chunk);
    for (const r of rows) out.add(Number(r.customer_id));
  }
  return out;
}

/**
 * crm-no-plan-option: applicant job / guarantor job / military answers of the latest answered first-call form, used by the
 * request wizard and the portal so they rule plans out exactly like the form. null = nothing known (no change at all).
 * Read-only: does not create the table when it does not exist.
 */
type ApplicantFallback = (customerId: number, current: ApplicantProfile | null) => ApplicantProfile | null;
let applicantFallback: ApplicantFallback | null = null;
/** Registered by customer-dossier so plan matching can read dossier answers without an import cycle. */
export function setApplicantProfileFallback(fn: ApplicantFallback) { applicantFallback = fn; }

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type FirstCallOverlay = (customerId: number, current: any) => any;
let firstCallOverlay: FirstCallOverlay | null = null;
export function setFirstCallOverlay(fn: FirstCallOverlay) { firstCallOverlay = fn; }

export function latestApplicantProfile(customerId: number): ApplicantProfile | null {
  try {
    // 14:51: the «اطلاعات مشاوره» history (incl. later edits) wins when it exists.
    const stored = latestConsultApplicantProfile(customerId);
    let current: ApplicantProfile | null = null;
    if (stored !== undefined) {
      const known = (v: unknown) => v != null && v !== "unknown";
      current = stored && (known(stored.jobType) || known(stored.gJobType) || known(stored.military)) ? stored : null;
    } else {
      const row = queryRow<{ answers_json: string }>(
        `SELECT answers_json FROM team_sales_qualifications WHERE customer_id=? AND call_result='answered' ORDER BY id DESC LIMIT 1`, [customerId]);
      if (row) {
        const a = JSON.parse(row.answers_json) ?? {};
        if (a.formVersion === 2) {
          const p = cleanProfile(a);
          const known = (v: unknown) => v != null && v !== "unknown";
          current = known(p.jobType) || known(p.gJobType) || known(p.military) ? p : null;
        }
      }
    }
    return applicantFallback ? applicantFallback(customerId, current) : current;
  } catch {
    try { return applicantFallback ? applicantFallback(customerId, null) : null; } catch { return null; }
  }
}

/** City autocomplete for the first-call form: existing customer city values (no province/city list exists in the CRM). */
export function citySuggestions(query: string, limit = 12): string[] {
  const q = String(query ?? "").trim().slice(0, 40);
  try {
    return queryRows<{ city: string }>(
      `SELECT city, COUNT(*) AS n FROM customers WHERE city IS NOT NULL AND trim(city)<>'' ${q ? "AND city LIKE ? ESCAPE '\\'" : ""}
       GROUP BY city ORDER BY n DESC, city LIMIT ?`,
      q ? [`%${q.replace(/[\\%_]/g, (m) => `\\${m}`)}%`, limit] : [limit]).map((r) => r.city);
  } catch { return []; }
}

/** Latest first-call selection per customer (for the list column / case box). */
export function latestSelectedPlans(customerIds: number[]): Map<number, SelectedPlanSnapshot[]> {
  const out = new Map<number, SelectedPlanSnapshot[]>();
  const ids = [...new Set(customerIds.filter((id) => Number.isInteger(id) && id > 0))];
  if (!ids.length) return out;
  ensureTeamSalesSchema();
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    const rows = queryRows<{ customer_id: number; selected_plans_json: string | null }>(
      `SELECT q.customer_id, q.selected_plans_json FROM team_sales_qualifications q
       WHERE q.id IN (SELECT MAX(id) FROM team_sales_qualifications
                      WHERE call_result='answered' AND customer_id IN (${chunk.map(() => "?").join(",")}) GROUP BY customer_id)`, chunk);
    for (const r of rows) {
      const list = parseSelected(r.selected_plans_json);
      if (list.length) out.set(Number(r.customer_id), list);
    }
  }
  return out;
}
function parseSelected(raw: string | null): SelectedPlanSnapshot[] {
  if (!raw) return [];
  try { const v = JSON.parse(raw); return Array.isArray(v) ? v : []; } catch { return []; }
}

/** The latest answered first-call form of a customer (case page: selected plans + «خلاصه‌ی تماس اول»). */
export function latestFirstCall(customerId: number) {
  ensureTeamSalesSchema();
  const row = queryRow<{ id: number; answers_json: string; selected_plans_json: string | null; note: string; created_at: string;
    priority: number; actor_name: string | null; sp_name: string | null; no_plan_fit: number | null; no_plan_note: string | null }>(
    `SELECT q.id, q.answers_json, q.selected_plans_json, q.note, q.created_at, q.priority, q.no_plan_fit, q.no_plan_note,
            u.full_name AS actor_name, s.name AS sp_name
     FROM team_sales_qualifications q LEFT JOIN users u ON u.id=q.actor_user_id LEFT JOIN salespersons s ON s.id=u.salesperson_id
     WHERE q.customer_id=? AND q.call_result='answered' ORDER BY q.id DESC LIMIT 1`, [customerId]);
  if (!row) return firstCallOverlay ? firstCallOverlay(customerId, null) : null;
  let a: Record<string, unknown> = {};
  try { a = JSON.parse(row.answers_json) ?? {}; } catch { /* keep empty */ }
  if (a.formVersion !== 2) return firstCallOverlay ? firstCallOverlay(customerId, null) : null;
  const pick = (k: string) => (a[k] == null ? null : a[k]);
  const out = {
    id: Number(row.id), createdAt: row.created_at, priority: Number(row.priority) || null, note: row.note,
    actorName: row.sp_name ?? row.actor_name ?? null, selectedPlans: parseSelected(row.selected_plans_json),
    noPlanFit: Number(row.no_plan_fit) === 1, noPlanNote: row.no_plan_note ?? null,
    answers: {
      amountMillion: pick("amountMillion"), docsReady: pick("docsReady"), urgency: pick("urgency"), creditRank: pick("creditRank"),
      checkStatus: pick("checkStatus"), canPromissory: pick("canPromissory"), bouncedCheque: pick("bouncedCheque"),
      guarantorAvailable: pick("guarantorAvailable"), guarantorCheque: pick("guarantorCheque"), gRank: pick("gRank"),
      military: pick("military"), jobType: pick("jobType"), gJobType: pick("gJobType"), city: pick("city"),
      ssoRetiree: pick("ssoRetiree"), ssoRetireeRelation: pick("ssoRetireeRelation"),
      // «موارد اجباری» (flag-on forms only carry csFields:1 → older records keep the exact same object)
      ...(a.csFields === 1 ? { csFields: 1, arrears: pick("arrears"), docs: pick("docs"), docsNone: a.docsNone === true } : {}),
    },
  };
  return firstCallOverlay ? firstCallOverlay(customerId, out) : out;
}

/** Preview only: no writes. */
export function previewQualification(customerId: number, answers: QualifierAnswers, now = new Date(), actorId?: number) {
  ensureTeamSalesSchema();
  const cfg = teamConfigFor({ customerId });
  const cs = actorId != null ? csIn(answers, actorId) : null;
  const cx = cs ?? csOff(answers, lastAnsweredAnswers(customerId));
  const err = cx ? cx.err ?? validateAnswers(cx.check, now, legacyRanks(customerId)) : validateAnswers(answers, now, legacyRanks(customerId));
  if (err) throw new TeamSalesError(400, err);
  if (cx) answers = csR(cx, normalizeFirstCallAnswers(cx.stored));
  const { matches } = autoMatches(withOfficialGrade(customerId, isFirstCallForm(answers) ? normalizeFirstCallAnswers(answers) : answers), activePlans());
  return { result: computeLeadPriority(answers, matches, consecutiveNoAnswers(customerId), now, cfg), matches: matches.slice(0, 5) };
}

const CALL_SUBJECT: Record<string, string> = {
  answered: "تماس اولیه", no_answer: "تماس اولیه — بی‌پاسخ", callback: "تماس اولیه — تماس بعدی", wrong_number: "تماس اولیه — شماره اشتباه",
};

/**
 * Kazemi's form submit. Server recomputes priority; note is required (>= noteMinLength chars).
 * Writes: call_logs (a real call), team_sales_qualifications, priority (+history).
 * P1 -> handoff to next closer (round-robin) with reminder. No-answer 1..2 -> no priority, counter only
 * (team_sales_qualifications.priority stores 0 = "none" because the column is NOT NULL). 3x no-answer -> status cancelled.
 */
export function submitQualification(customerId: number, actor: Actor, rawAnswers: QualifierAnswers, note: string, now = new Date(),
  selectedPlans: unknown = null, noPlanNote: unknown = null, manualOutcome: ManualOutcome | null = null) {
  ensureTeamSalesSchema();
  const cfg = teamConfigFor({ customerId, salespersonId: actor.salespersonId });
  const cs = csIn(rawAnswers, actor.id);
  const lg = cs ? null : csOff(rawAnswers, null);
  const cx = cs ?? lg;
  const err = cx ? cx.err ?? validateAnswers(cx.check, now, legacyRanks(customerId)) : validateAnswers(rawAnswers, now, legacyRanks(customerId));
  if (err) throw new TeamSalesError(400, err);
  if (cx) rawAnswers = cx.stored;
  // Release 81: «جواب نداد» / «خاموش یا اشغال» is a no-answer form (only step 1 + note); «جواب داد» can't be a no-answer result.
  if (manualOutcome && (manualOutcome === "answered") === (rawAnswers.callResult === "no_answer"))
    throw new TeamSalesError(422, manualOutcome === "answered"
      ? "نتیجه‌ی تماس «جواب داد» است ولی نتیجه‌ی فرم «جواب نداد» است؛ یکی را درست کن."
      : "نتیجه‌ی تماس «جواب نداد / خاموش یا اشغال» است ولی فرم برای تماس جواب‌داده پر شده؛ یکی را درست کن.");
  const firstCall = isFirstCallForm(rawAnswers);
  const answers = firstCall ? normalizeFirstCallAnswers(rawAnswers) : rawAnswers;
  if (selectedPlans != null && (!firstCall || answers.callResult !== "answered") && !(Array.isArray(selectedPlans) && !selectedPlans.length))
    throw new TeamSalesError(400, "انتخاب طرح فقط در فرم تماس اول و برای تماس پاسخ‌داده‌شده ممکن است.");
  // crm-no-plan-option: only on an answered first-call form; exclusive with selected plans; optional short note.
  const noPlanFit = firstCall && answers.callResult === "answered" && answers.noPlanFit === true;
  if (noPlanNote != null && typeof noPlanNote !== "string") throw new TeamSalesError(400, "توضیح «چرا؟» معتبر نیست.");
  const cleanNoPlanNote = noPlanFit ? noteText(noPlanNote) || null : null;
  if (!noPlanFit && String(noPlanNote ?? "").trim()) throw new TeamSalesError(400, "توضیح «چرا؟» فقط با گزینه‌ی «هیچ طرحی نمی‌خوره» ثبت می‌شود.");
  if (noPlanFit && Array.isArray(selectedPlans) && selectedPlans.length)
    throw new TeamSalesError(400, "«هیچ طرحی به این مشتری نمی‌خوره» با انتخاب طرح هم‌زمان ممکن نیست؛ یکی را بردارید.");
  const cleanNote = String(note ?? "").trim();
  const noteErr = callNoteError(cleanNote, cfg.noteMinLength);
  if (noteErr) throw new TeamSalesError(400, noteErr);
  const plans = answers.callResult === "answered" ? activePlans() : [];
  return runImmediateTransaction(() => {
    const c = loadCustomer(customerId);
    // NEWCUST-65: a closer's own «ثبت مشتری جدید» customer → P1 stays with them, P2/P3 → Kazemi (crm-nonp1-to-kazemi), no hand-off.
    const inbound = isInboundSelfRegistered(actor, c.id, cfg);
    if (inbound) { if (c.status !== "in_progress") throw new TeamSalesError(409, "فقط پرونده‌های در جریان قابل ارتقا هستند."); }
    else assertQualifierAccess(actor, c, cfg);
    // The first-call form decides the priority, so it is only for customers that have none yet (P1/P2/P3 use the normal call form).
    if (c.priority != null)
      throw new TeamSalesError(409, "فرم تماس اول فقط برای مشتریان بدون اولویت است؛ برای این مشتری از فرم ثبت تماس معمولی استفاده کنید.");
    const { matches, evals } = autoMatches(withOfficialGrade(c.id, csR(cx, answers)), plans);
    const selected = firstCall && answers.callResult === "answered" ? selectedSnapshot(selectedPlans, evals) : [];
    const result: LeadOutcome = computeLeadPriority(csR(cx, answers), matches, consecutiveNoAnswers(customerId), now, cfg);
    // Defence in depth: the rules never return P1 for «هیچ طرحی نمی‌خوره»; never hand off automatically if they ever did.
    if (noPlanFit && result.priority === 1) throw new TeamSalesError(500, "no_plan_fit_auto_p1_blocked");
    const spName = queryRow<{ name: string }>("SELECT name FROM salespersons WHERE id=?", [c.salesperson_id])?.name ?? null;
    const callLogId = execute(
      `INSERT INTO call_logs (customer_id, salesperson_id, subject, customer_request, expert_notes, created_at, salesperson_name_snapshot)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [c.id, c.salesperson_id, CALL_SUBJECT[answers.callResult], null,
        `${cleanNote}\n\n— نتیجهٔ فرم: ${result.priority == null ? `بدون اولویت، بی‌پاسخ ${result.attempts} از ${cfg.maxNoAnswerAttempts}` : `اولویت ${result.priority}`} (${result.reasons.join("؛ ")})${
          selected.length ? `\n— طرح‌های انتخاب‌شده: ${selected.map((p) => `${p.name}${p.status === "depends" ? " (مشروط)" : ""}`).join("، ")}` : ""}${
          noPlanFit ? `\n— هیچ طرحی به این مشتری نمی‌خوره${cleanNoPlanNote ? `: ${cleanNoPlanNote}` : ""}` : ""}`,
        now.toISOString(), spName]);
    if (manualOutcome) { ensureManualOutcomeSchema(); executeChanges("UPDATE call_logs SET call_result=? WHERE id=?", [manualOutcome, callLogId]); }
    // crm-call-queue R1 (flag OFF = no-op): the first-call form also closes the expert's own due reminders for this customer.
    cqAutoCloseOnly(callLogId, actor, c.id, answers.callResult, now.toISOString());
    const qualificationId = execute(
      `INSERT INTO team_sales_qualifications (customer_id, actor_user_id, call_log_id, call_result, answers_json, matches_json,
        priority, outcome, score, reasons_json, next_action_at, note, created_at, selected_plans_json, no_plan_fit, no_plan_note)
        VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [c.id, actor.id, callLogId, answers.callResult, JSON.stringify(answers), JSON.stringify(matches.slice(0, 5)),
        result.priority ?? 0, result.outcome, result.score, JSON.stringify(result.reasons), result.nextActionAt, cleanNote, now.toISOString(),
        firstCall && answers.callResult === "answered" ? JSON.stringify(selected) : null, noPlanFit ? 1 : null, cleanNoPlanNote]);
    const questionsSkipped = manualOutcome ? manualOutcome !== "answered" : null;
    if (questionsSkipped != null) { ensureQuestionsSkippedColumn(); executeChanges("UPDATE team_sales_qualifications SET questions_skipped=? WHERE id=?", [questionsSkipped ? 1 : 0, qualificationId]); }
    if (cs) csRecordForm({ customerId: c.id, qualificationId, actorId: actor.id, actorName: queryRow<{ name: string }>("SELECT name FROM salespersons WHERE id=?", [actor.salespersonId ?? -1])?.name ?? actor.fullName ?? null,
      answers: answers as Record<string, unknown>, plan: selected.length ? selected.map((p) => p.name).join("، ") : null, meta: cs.meta, at: now.toISOString() });
    // crm-no-plan-option (14:51): the answers also go to the customer's «اطلاعات مشاوره» history (append-only).
    if (firstCall && answers.callResult === "answered") {
      const submitter = queryRow<{ name: string }>("SELECT name FROM salespersons WHERE id=?", [actor.salespersonId ?? -1])?.name
        ?? actor.fullName ?? null;
      recordFirstCallVersion(c.id, qualificationId, actor, dataFromAnswers(answers as Record<string, unknown>, {
        selectedPlans: selected, noPlanFit, noPlanNote: cleanNoPlanNote, createdAt: now.toISOString(), submitterName: submitter }), now.toISOString());
    }
    // crm-no-plan-option: city of residence goes to the customer's city only when that is still empty (never overwritten).
    const cityWritten = firstCall && answers.callResult === "answered" && answers.city
      ? executeChanges("UPDATE customers SET city=? WHERE id=? AND (city IS NULL OR trim(city)='')", [answers.city, c.id]) > 0 : false;
    const reasonText = result.reasons.join("؛ ");
    let handoff: ReturnType<typeof promoteInTx> | null = null;
    let transferredToQualifier = false;
    if (result.priority === 1 && inbound) {
      // NEWCUST-65: P1 stays with the expert who registered the customer (no closer hand-off, no reminders, no SMS).
      executeChanges("UPDATE customers SET priority=1 WHERE id=?", [c.id]);
      logPriorityChange({ customerId: c.id, oldPriority: c.priority, newPriority: 1,
        oldSalespersonId: c.salesperson_id, newSalespersonId: c.salesperson_id, actorUserId: actor.id,
        source: INBOUND_FIRST_CALL_SOURCE, reason: reasonText, at: now.toISOString() });
    } else if (result.priority === 1) {
      handoff = promoteInTx(c, actor, cfg, "qualifier_form", reasonText, now);
    } else if (result.outcome === "cold_archive" || result.outcome === "invalid") {
      executeChanges("UPDATE customers SET priority=?, status='cancelled' WHERE id=?", [result.priority, c.id]);
      logPriorityChange({ customerId: c.id, oldPriority: c.priority, newPriority: result.priority,
        oldSalespersonId: c.salesperson_id, newSalespersonId: c.salesperson_id, actorUserId: actor.id,
        source: "no_answer_archive", reason: `لغو: ${reasonText}`, at: now.toISOString(), always: true });
    } else if (result.priority == null) {
      // No-answer 1..(max-1): the customer keeps NO priority (so the first-call form opens again);
      // the qualification row above is the no-answer counter. Nothing else changes.
    } else {
      executeChanges("UPDATE customers SET priority=? WHERE id=?", [result.priority, c.id]);
      // crm-nonp1-to-kazemi: only reachable for an admin on a closer's customer (Kazemi's own form never transfers).
      transferredToQualifier = applyNonP1TransferInTx({ customerId: c.id, oldPriority: c.priority, oldSalespersonId: c.salesperson_id,
        actor, via: "فرم تماس اول", now }).transferred;
      if (!transferredToQualifier) logPriorityChange({ customerId: c.id, oldPriority: c.priority, newPriority: result.priority,
        oldSalespersonId: c.salesperson_id, newSalespersonId: c.salesperson_id, actorUserId: actor.id,
        source: inbound ? INBOUND_FIRST_CALL_SOURCE : "qualifier_form", reason: reasonText, at: now.toISOString() });
    }
    return { callLogId, result, matches: matches.slice(0, 5), handoff, selectedPlans: selected, noPlanFit, noPlanNote: cleanNoPlanNote, cityWritten, transferredToQualifier, questionsSkipped };
  });
}

/* ------------------------------------------------------------------ first-call edit (crm-first-call-edit) */
/**
 * «ویرایش» on «خلاصه‌ی تماس اول»: the same wizard, prefilled. Saving is NOT a call:
 * - no call_logs row, no new team_sales_qualifications row (Kazemi's first-call P1 share is untouched: it only reads
 *   customer_priority_history rows with source qualifier_form / promote);
 * - the latest answered first-call row is updated in place and the full previous version (answers, plans, note) is kept
 *   in team_sales_first_call_edits with who / when / changed fields (old → new); «اطلاعات مشاوره» gets one 'edit' version;
 * - plans and the suggested priority are recomputed with the existing rules; the priority is only ever RAISED
 *   (P3 → P2), never lowered, never P1 automatically, never a transfer;
 * - «ذخیره و ارسال به کارشناس فروش» = the existing «ارتقا به اولویت ۱» path (promoteInTx, source 'promote').
 * Access: admin, the qualifier (team_sales_config, read only) or the customer's current owner.
 */
export const FIRST_CALL_EDIT_TABLE = "team_sales_first_call_edits";
let editSchemaReady = false;
export function ensureFirstCallEditSchema(): void {
  if (editSchemaReady) return;
  crmDb.exec(`
    CREATE TABLE IF NOT EXISTS ${FIRST_CALL_EDIT_TABLE} (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      customer_id INTEGER NOT NULL,
      qualification_id INTEGER NOT NULL,
      actor_user_id INTEGER NOT NULL,
      actor_name TEXT,
      before_json TEXT NOT NULL,
      after_json TEXT NOT NULL,
      changed_json TEXT NOT NULL,
      priority_before INTEGER,
      priority_suggested INTEGER,
      priority_after INTEGER,
      sent_to_closer INTEGER NOT NULL DEFAULT 0,
      promote_call_log_id INTEGER,
      created_at TEXT NOT NULL
    );
    CREATE INDEX IF NOT EXISTS idx_first_call_edits_customer ON ${FIRST_CALL_EDIT_TABLE}(customer_id, id DESC);
  `);
  editSchemaReady = true;
}

type FirstCallVersion = { answers: Record<string, unknown>; note: string; selectedPlanIds: number[]; selectedPlanNames: string[];
  noPlanFit: boolean; noPlanNote: string | null };
const EDIT_FIELDS = ["amountMillion", "docsReady", "creditRank", "cheque", "bouncedCheque", "military", "jobType", "city",
  "guarantorAvailable", "guarantorCheque", "gRank", "gJobType", "selectedPlans", "noPlanFit", "noPlanNote", "urgency", "note",
  "ssoRetiree", "ssoRetireeRelation"] as const;
export type FirstCallEditField = (typeof EDIT_FIELDS)[number];
const chequeOf = (a: Record<string, unknown>) =>
  a.checkStatus && a.checkStatus !== "none" ? "check" : a.canPromissory === "yes" ? "promissory" : a.checkStatus ? "none" : null;
function fieldValue(v: FirstCallVersion, f: FirstCallEditField): unknown {
  switch (f) {
    case "cheque": return chequeOf(v.answers);
    case "selectedPlans": return v.selectedPlanNames.length ? v.selectedPlanNames : null;
    case "noPlanFit": return v.noPlanFit;
    case "noPlanNote": return v.noPlanNote;
    case "note": return v.note;
    case "amountMillion": return v.answers.amountMillion == null ? null : Number(v.answers.amountMillion);
    default: return v.answers[f] ?? null;
  }
}
function diffVersions(before: FirstCallVersion, after: FirstCallVersion) {
  const out: Array<{ field: FirstCallEditField; old: unknown; new: unknown }> = [];
  for (const f of EDIT_FIELDS) {
    const o = fieldValue(before, f), n = fieldValue(after, f);
    if (f === "selectedPlans") {
      const same = JSON.stringify([...before.selectedPlanIds].sort()) === JSON.stringify([...after.selectedPlanIds].sort());
      if (!same) out.push({ field: f, old: o, new: n });
      continue;
    }
    if (JSON.stringify(o ?? null) !== JSON.stringify(n ?? null)) out.push({ field: f, old: o ?? null, new: n ?? null });
  }
  return out;
}

export type FirstCallEditAccess = { canEdit: boolean; canSend: boolean; sendBlockedReason: string | null; ownerIsCloser: boolean };
/** Who may edit / send (the route also applies the existing getCustomer visibility scoping). */
export function firstCallEditAccess(actor: Actor, c: { salesperson_id: number | null; status: string; priority: number | null },
  cfg: TeamSalesConfig = getTeamSalesConfig()): FirstCallEditAccess {
  const isAdmin = actor.role === "admin";
  const isQualifier = actor.salespersonId != null && actor.salespersonId === cfg.qualifierSalespersonId;
  const isOwner = actor.salespersonId != null && c.salesperson_id != null && Number(actor.salespersonId) === Number(c.salesperson_id);
  const canEdit = cfg.enabled && (isAdmin || isQualifier || isOwner);
  const ownerIsCloser = c.salesperson_id != null && cfg.closerSalespersonIds.includes(Number(c.salesperson_id));
  const ownerName = c.salesperson_id == null ? null
    : queryRow<{ name: string }>("SELECT name FROM salespersons WHERE id=?", [c.salesperson_id])?.name ?? null;
  let reason: string | null = null;
  if (!canEdit) reason = "اجازه‌ی ویرایش ندارید.";
  else if (ownerIsCloser) reason = `این مشتری از قبل دست کارشناس فروش${ownerName ? ` (${ownerName})` : ""} است؛ ارسال دوباره لازم نیست.`;
  else if (!isAdmin && !isQualifier) reason = "ارسال به کارشناس فروش فقط برای کارشناس تماس اول یا مدیر است.";
  else if (Number(c.salesperson_id) !== cfg.qualifierSalespersonId)
    reason = `این مشتری دست ${ownerName ?? "کارشناس دیگری"} است، نه کارشناس تماس اول؛ ارسال از این‌جا ممکن نیست.`;
  else if (c.status !== "in_progress") reason = "فقط پرونده‌های در جریان را می‌شود به کارشناس فروش فرستاد.";
  else if (c.priority === 1) reason = "این مشتری از قبل اولویت ۱ است.";
  return { canEdit, canSend: canEdit && reason == null, sendBlockedReason: reason, ownerIsCloser };
}

export function firstCallEditHistory(customerId: number) {
  ensureFirstCallEditSchema();
  return queryRows<{ id: number; actor_name: string | null; changed_json: string; priority_before: number | null; priority_suggested: number | null;
    priority_after: number | null; sent_to_closer: number; created_at: string }>(
    `SELECT id, actor_name, changed_json, priority_before, priority_suggested, priority_after, sent_to_closer, created_at
     FROM ${FIRST_CALL_EDIT_TABLE} WHERE customer_id=? ORDER BY id DESC LIMIT 100`, [customerId]).map((r) => {
    let changed: unknown[] = [];
    try { changed = JSON.parse(r.changed_json) ?? []; } catch { changed = []; }
    return { id: Number(r.id), actorName: r.actor_name, changed, priorityBefore: r.priority_before, suggestedPriority: r.priority_suggested,
      priorityAfter: r.priority_after, sentToCloser: Number(r.sent_to_closer) === 1, createdAt: r.created_at };
  });
}

export function firstCallEditInfo(customerId: number, actor: Actor) {
  ensureTeamSalesSchema();
  const c = loadCustomer(customerId);
  const cfg = teamConfigFor({ customerId, salespersonId: actor.salespersonId ?? c.salesperson_id });
  return { ...firstCallEditAccess(actor, c, cfg), edits: firstCallEditHistory(customerId) };
}

export function editFirstCall(customerId: number, actor: Actor, rawAnswers: QualifierAnswers, note: string, opts: {
  selectedPlans?: unknown; noPlanNote?: unknown; send?: boolean; baseId?: unknown; noteMin?: number; now?: Date;
} = {}) {
  ensureTeamSalesSchema();
  ensureFirstCallEditSchema();
  const now = opts.now ?? new Date();
  const cfg = teamConfigFor({ customerId, salespersonId: actor.salespersonId });
  if (!cfg.enabled) throw new TeamSalesError(404, "Team sales is not enabled");
  if (!rawAnswers || !isFirstCallForm(rawAnswers) || rawAnswers.callResult !== "answered")
    throw new TeamSalesError(400, "ویرایش فقط برای فرم تماس اولِ پاسخ‌داده‌شده است.");
  const cs = csIn(rawAnswers, actor.id);
  const lg = cs ? null : csOff(rawAnswers, lastAnsweredAnswers(customerId));
  const cx = cs ?? lg;
  const err = cx ? cx.err ?? validateAnswers(cx.check, now, legacyRanks(customerId)) : validateAnswers(rawAnswers, now, legacyRanks(customerId));
  if (err) throw new TeamSalesError(400, err);
  const answers = normalizeFirstCallAnswers(cx ? cx.stored : rawAnswers);
  const noPlanFit = answers.noPlanFit === true;
  const { selectedPlans, noPlanNote } = opts;
  if (noPlanNote != null && typeof noPlanNote !== "string") throw new TeamSalesError(400, "توضیح «چرا؟» معتبر نیست.");
  const cleanNoPlanNote = noPlanFit ? noteText(noPlanNote) || null : null;
  if (!noPlanFit && String(noPlanNote ?? "").trim()) throw new TeamSalesError(400, "توضیح «چرا؟» فقط با گزینه‌ی «هیچ طرحی نمی‌خوره» ثبت می‌شود.");
  if (noPlanFit && Array.isArray(selectedPlans) && selectedPlans.length)
    throw new TeamSalesError(400, "«هیچ طرحی به این مشتری نمی‌خوره» با انتخاب طرح هم‌زمان ممکن نیست؛ یکی را بردارید.");
  const noteMin = opts.noteMin ?? cfg.noteMinLength;
  const cleanNote = String(note ?? "").trim();
  const noteErr = callNoteError(cleanNote, noteMin);
  if (noteErr) throw new TeamSalesError(400, noteErr);
  const plans = activePlans();
  return runImmediateTransaction(() => {
    const c = loadCustomer(customerId);
    const access = firstCallEditAccess(actor, c, cfg);
    if (!access.canEdit) throw new TeamSalesError(403, "ویرایش خلاصه‌ی تماس اول فقط برای مدیر، کارشناس تماس اول و کارشناس همین مشتری است.");
    if (opts.send && !access.canSend) throw new TeamSalesError(409, access.sendBlockedReason ?? "ارسال به کارشناس فروش ممکن نیست.");
    const base = queryRow<{ id: number; answers_json: string; selected_plans_json: string | null; note: string; no_plan_fit: number | null;
      no_plan_note: string | null; created_at: string }>(
      `SELECT id, answers_json, selected_plans_json, note, no_plan_fit, no_plan_note, created_at FROM team_sales_qualifications
       WHERE customer_id=? AND call_result='answered' ORDER BY id DESC LIMIT 1`, [c.id]);
    let baseAnswers: Record<string, unknown> = {};
    try { baseAnswers = base ? JSON.parse(base.answers_json) ?? {} : {}; } catch { baseAnswers = {}; }
    if (!base || baseAnswers.formVersion !== 2) throw new TeamSalesError(404, "فرم تماس اولی برای ویرایش پیدا نشد.");
    if (opts.baseId != null && Number(opts.baseId) !== Number(base.id))
      throw new TeamSalesError(409, "خلاصه‌ی تماس اول در این فاصله عوض شد؛ صفحه را تازه کنید و دوباره ویرایش کنید.");
    const { matches, evals } = autoMatches(withOfficialGrade(c.id, csR(cx, answers)), plans);
    const selected = selectedSnapshot(selectedPlans ?? null, evals);
    const result = computeLeadPriority(csR(cx, answers), matches, 0, now, cfg);
    if (noPlanFit && result.priority === 1) throw new TeamSalesError(500, "no_plan_fit_auto_p1_blocked");
    const baseSelected = parseSelected(base.selected_plans_json);
    const before: FirstCallVersion = { answers: baseAnswers, note: base.note, selectedPlanIds: baseSelected.map((p) => Number(p.id)),
      selectedPlanNames: baseSelected.map((p) => p.name), noPlanFit: Number(base.no_plan_fit) === 1, noPlanNote: base.no_plan_note ?? null };
    const storedAnswers = { ...answers } as Record<string, unknown>;
    const after: FirstCallVersion = { answers: storedAnswers, note: cleanNote, selectedPlanIds: selected.map((p) => p.id),
      selectedPlanNames: selected.map((p) => p.name), noPlanFit, noPlanNote: cleanNoPlanNote };
    const changed = diffVersions(before, after);
    if (cs) for (const f of ["arrears", "docs"]) {
      const o = (baseAnswers as Record<string, unknown>)[f] ?? null, n = storedAnswers[f] ?? null;
      if (JSON.stringify(o) !== JSON.stringify(n)) changed.push({ field: f as FirstCallEditField, old: o, new: n });
    }
    if (!changed.length && !opts.send) throw new TeamSalesError(400, "تغییری ثبت نشد.");
    const nowIso = now.toISOString();
    const actorName = queryRow<{ name: string }>("SELECT name FROM salespersons WHERE id=?", [actor.salespersonId ?? -1])?.name ?? actor.fullName ?? null;
    let cityWritten = false;
    if (changed.length) {
      executeChanges(
        `UPDATE team_sales_qualifications SET answers_json=?, matches_json=?, selected_plans_json=?, no_plan_fit=?, no_plan_note=?, note=? WHERE id=?`,
        [JSON.stringify(storedAnswers), JSON.stringify(matches.slice(0, 5)), JSON.stringify(selected), noPlanFit ? 1 : null, cleanNoPlanNote, cleanNote, base.id]);
      // «اطلاعات مشاوره»: one more 'edit' version (append-only), keeping the original form date / submitter.
      const latest = consultProfile(c.id).latest?.data ?? null;
      const data = dataFromAnswers(storedAnswers, { selectedPlans: selected, noPlanFit, noPlanNote: cleanNoPlanNote,
        createdAt: latest?.formDate ?? base.created_at, submitterName: latest?.submitterName ?? null });
      recordFirstCallEditVersion(c.id, { id: actor.id, fullName: actorName }, data, latest, nowIso);
      cityWritten = answers.city
        ? executeChanges("UPDATE customers SET city=? WHERE id=? AND (city IS NULL OR trim(city)='')", [answers.city, c.id]) > 0 : false;
    }
    // Priority: recomputed with the existing rules; only raised (P3 → P2), never lowered, never P1 / transfer automatically.
    let priorityAfter = c.priority;
    let transferredToQualifier = false;
    const suggested = result.priority;
    if (!opts.send && suggested === 2 && c.priority === 3 && c.status === "in_progress") {
      executeChanges("UPDATE customers SET priority=2 WHERE id=? AND priority=3", [c.id]);
      // crm-nonp1-to-kazemi: an admin raising a closer's customer to P2 here also hands it to Kazemi.
      transferredToQualifier = applyNonP1TransferInTx({ customerId: c.id, oldPriority: 3, oldSalespersonId: c.salesperson_id,
        actor, via: "ویرایش خلاصه‌ی تماس اول", now }).transferred;
      if (!transferredToQualifier) logPriorityChange({ customerId: c.id, oldPriority: 3, newPriority: 2, oldSalespersonId: c.salesperson_id, newSalespersonId: c.salesperson_id,
        actorUserId: actor.id, source: "first_call_edit", reason: `ویرایش خلاصه‌ی تماس اول: ${result.reasons.join("؛ ")}`, at: nowIso });
      priorityAfter = 2;
    }
    let handoff: PromoteResult | null = null;
    if (opts.send) {
      handoff = promoteInTx(c, actor, cfg, "promote", "ارسال پس از ویرایش خلاصه‌ی تماس اول", now, null);
      priorityAfter = 1;
    }
    const editId = changed.length || handoff ? execute(
      `INSERT INTO ${FIRST_CALL_EDIT_TABLE} (customer_id, qualification_id, actor_user_id, actor_name, before_json, after_json, changed_json,
        priority_before, priority_suggested, priority_after, sent_to_closer, promote_call_log_id, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [c.id, base.id, actor.id, actorName, JSON.stringify(before), JSON.stringify(after), JSON.stringify(changed),
        c.priority, suggested, priorityAfter, handoff ? 1 : 0, handoff?.callLogId ?? null, nowIso]) : null;
    if (cs && changed.length) csRecordForm({ customerId: c.id, qualificationId: base.id, actorId: actor.id, actorName, answers: storedAnswers,
      plan: selected.length ? selected.map((p) => p.name).join("، ") : null, meta: cs.meta, at: nowIso, edit: true,
      before: csValuesOfAnswers(baseAnswers, baseSelected.length ? baseSelected.map((p) => p.name).join("، ") : null) });
    return { editId, changed, suggestedPriority: suggested, reasons: result.reasons, priorityBefore: c.priority, priorityAfter,
      priorityRaised: priorityAfter !== c.priority && !handoff, handoff, selectedPlans: selected, noPlanFit, noPlanNote: cleanNoPlanNote,
      noSuitablePlan: !evals.some((e) => e.status !== "no"), cityWritten, transferredToQualifier };
  });
}
