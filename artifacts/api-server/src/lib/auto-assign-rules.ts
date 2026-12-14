/**
 * t1172 «ارسال خودکار مشتری» (Mohammad t1172u): the admin decides, rule by rule, which customers are sent automatically to which
 * expert or team, and can switch all automatic forwarding off. flag.auto_assign_rules_v1 (call_queue_settings, absent = OFF).
 *
 * Flag OFF: every hook returns before reading anything else → the existing paths decide exactly as before.
 * Flag ON:
 *   global switch (auto_assign_settings key 'global_enabled', absent = OFF):
 *     OFF → NO customer is moved automatically away from its current owner:
 *           · «ارتقا به اولویت ۱» / first-call form / edit-first-call hand-off (promoteInTx): priority becomes 1, owner kept;
 *           · priority 2 / 3 / none on an expert's customer (applyNonP1TransferInTx): owner kept;
 *           · site «درخواست چندباره» → P1: owner kept (as today).
 *           New customers still get their first owner from today's intake rules (a lead is never left without an owner).
 *     ON  → enabled rules in order; the FIRST matching rule wins:
 *           target expert → that expert; target team → P1: the team's P1 owners in turn (the rule's own counter), other
 *           priorities: the team's owner of that priority; «round_robin» → every member in turn; target «keep» → nobody moves.
 *           No rule matches → nobody moves (new customers: today's intake rules).
 * Never written: team_sales_config / notification_settings, sales_teams / sales_team_members (no cursor either), default_owner rules,
 * smc_settings. Every automatic decision at a hook is written to auto_assign_log; every admin change to auto_assign_admin_log.
 * User 29 is never listed as a target.
 */
import { crmDb, execute, queryRow, queryRows } from "./crm-db";
import { loadAllTeams, loadTeam, ownerForPriority, p1OwnerIds, teamOfSalesperson, type SalesTeam } from "./multi-team";
import { REGISTRATION_SOURCES, isRegistrationSource } from "./registration-sources";

export const AA_FLAG = "flag.auto_assign_rules_v1";
export const AA_NEVER_USER = 29;
export const AA_HISTORY_SOURCE = "auto_assign_rule" as const;
export const AA_EVENTS = ["new_customer", "priority_1", "priority_down"] as const;
export type AaEvent = (typeof AA_EVENTS)[number];
export const AA_EVENT_FA: Record<AaEvent, string> = {
  new_customer: "ثبت مشتری جدید",
  priority_1: "ارتقا به اولویت ۱",
  priority_down: "اولویت ۲، ۳ یا بدون اولویت",
};
/** the same events as a «وقتی …» clause for the rule sentence */
const AA_EVENT_WHEN: Record<AaEvent, string> = {
  new_customer: "مشتری جدید ثبت شود",
  priority_1: "مشتری اولویت ۱ شود",
  priority_down: "اولویت مشتری ۲، ۳ یا «بدون اولویت» شود",
};
export const AA_PRIORITIES = ["none", "1", "2", "3"] as const;
export const AA_PRIORITY_FA: Record<string, string> = { none: "بدون اولویت", 1: "اولویت ۱", 2: "اولویت ۲", 3: "اولویت ۳" };
export const AA_CREDIT = ["A", "B", "C", "D", "E", "unknown"] as const;
export const AA_CREDIT_FA: Record<string, string> = { A: "A", B: "B", C: "C", D: "D", E: "E", unknown: "نامشخص" };
export type AaTarget =
  | { kind: "expert"; salespersonId: number }
  | { kind: "team"; teamId: number; mode: "priority_owner" | "round_robin" }
  | { kind: "keep" };
export type AaRule = {
  id: number; name: string; enabled: boolean; sortOrder: number;
  events: AaEvent[]; priorities: string[]; fromTeamIds: number[]; fromSalespersonIds: number[]; regSources: string[]; creditRanks: string[];
  target: AaTarget; createdAt: string; updatedAt: string;
};
export type AaContext = {
  event: AaEvent; customerId?: number | null;
  /** priority AFTER the change (null = none) */
  priority: number | null;
  /** current owner (new customer: the registrar's salesperson, if any) */
  ownerSalespersonId: number | null;
  registrationSource?: string | null;
  creditRank?: string | null;
};
export type AaKeepWhy = "rule_keep" | "same_owner";
/** «legacy» = the rules engine does not decide (main switch OFF, no enabled rule matches, or the rule's target is unavailable)
 *  → the caller runs today's path unchanged (t1172 r2: flag ON + switch OFF must be identical to today). */
export type AaLegacyWhy = "global_off" | "no_rule" | "target_unavailable";
export type AaDecision =
  | { kind: "assign"; toSalespersonId: number; rule: AaRule; reasonFa: string }
  | { kind: "keep"; why: AaKeepWhy; rule: AaRule; reasonFa: string }
  | { kind: "legacy"; why: AaLegacyWhy; rule: AaRule | null; reasonFa: string };

const fa = (v: string | number) => String(v).replace(/[0-9]/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[Number(d)]!);

export function aaFlagOn(): boolean {
  try { return queryRow<{ value: string }>("SELECT value FROM call_queue_settings WHERE key=?", [AA_FLAG])?.value === "1"; }
  catch { return false; }
}

let ready = false;
export function ensureAutoAssignSchema(): void {
  if (ready) return;
  crmDb.exec(`
    CREATE TABLE IF NOT EXISTS auto_assign_rules (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL,
      enabled INTEGER NOT NULL DEFAULT 0,
      sort_order INTEGER NOT NULL DEFAULT 0,
      events_json TEXT NOT NULL DEFAULT '[]',
      priorities_json TEXT NOT NULL DEFAULT '[]',
      from_team_ids_json TEXT NOT NULL DEFAULT '[]',
      from_salesperson_ids_json TEXT NOT NULL DEFAULT '[]',
      reg_sources_json TEXT NOT NULL DEFAULT '[]',
      credit_ranks_json TEXT NOT NULL DEFAULT '[]',
      target_kind TEXT NOT NULL CHECK (target_kind IN ('expert','team','keep')),
      target_salesperson_id INTEGER,
      target_team_id INTEGER,
      target_mode TEXT NOT NULL DEFAULT 'priority_owner',
      rr_cursor INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL,
      created_by_user_id INTEGER,
      updated_by_user_id INTEGER,
      deleted_at TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_auto_assign_rules_order ON auto_assign_rules(deleted_at, sort_order, id);
    CREATE TABLE IF NOT EXISTS auto_assign_settings (
      key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at TEXT NOT NULL, updated_by_user_id INTEGER
    );
    CREATE TABLE IF NOT EXISTS auto_assign_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      at TEXT NOT NULL,
      customer_id INTEGER,
      event TEXT NOT NULL,
      via TEXT,
      rule_id INTEGER,
      rule_name TEXT,
      outcome TEXT NOT NULL,
      priority INTEGER,
      from_salesperson_id INTEGER,
      to_salesperson_id INTEGER,
      actor_user_id INTEGER,
      reason_fa TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_auto_assign_log_customer ON auto_assign_log(customer_id, id DESC);
    CREATE TABLE IF NOT EXISTS auto_assign_admin_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      at TEXT NOT NULL,
      actor_user_id INTEGER NOT NULL,
      action TEXT NOT NULL,
      rule_id INTEGER,
      before_json TEXT,
      after_json TEXT,
      summary_fa TEXT NOT NULL
    );
  `);
  ready = true;
}

/* ---------------- settings ---------------- */
export function aaGlobalOn(): boolean {
  ensureAutoAssignSchema();
  return queryRow<{ value: string }>("SELECT value FROM auto_assign_settings WHERE key='global_enabled'")?.value === "1";
}
export function aaGlobalMeta(): { enabled: boolean; updatedAt: string | null; updatedByUserId: number | null } {
  ensureAutoAssignSchema();
  const r = queryRow<{ value: string; updated_at: string; updated_by_user_id: number | null }>("SELECT value, updated_at, updated_by_user_id FROM auto_assign_settings WHERE key='global_enabled'");
  return { enabled: r?.value === "1", updatedAt: r?.updated_at ?? null, updatedByUserId: r?.updated_by_user_id ?? null };
}

/* ---------------- rules ---------------- */
const arr = (raw: string | null | undefined): unknown[] => { try { const v = JSON.parse(raw || "[]"); return Array.isArray(v) ? v : []; } catch { return []; } };
type RuleRow = {
  id: number; name: string; enabled: number; sort_order: number; events_json: string; priorities_json: string; from_team_ids_json: string;
  from_salesperson_ids_json: string; reg_sources_json: string; credit_ranks_json: string; target_kind: string; target_salesperson_id: number | null;
  target_team_id: number | null; target_mode: string; rr_cursor: number; created_at: string; updated_at: string;
};
function rowToRule(r: RuleRow): AaRule {
  const target: AaTarget = r.target_kind === "expert" ? { kind: "expert", salespersonId: Number(r.target_salesperson_id) }
    : r.target_kind === "team" ? { kind: "team", teamId: Number(r.target_team_id), mode: r.target_mode === "round_robin" ? "round_robin" : "priority_owner" }
    : { kind: "keep" };
  return {
    id: Number(r.id), name: r.name, enabled: Number(r.enabled) === 1, sortOrder: Number(r.sort_order),
    events: arr(r.events_json).filter((x): x is AaEvent => (AA_EVENTS as readonly string[]).includes(String(x))) as AaEvent[],
    priorities: arr(r.priorities_json).map(String), fromTeamIds: arr(r.from_team_ids_json).map(Number),
    fromSalespersonIds: arr(r.from_salesperson_ids_json).map(Number), regSources: arr(r.reg_sources_json).map(String),
    creditRanks: arr(r.credit_ranks_json).map(String), target, createdAt: r.created_at, updatedAt: r.updated_at,
  };
}
export function aaListRules(): AaRule[] {
  ensureAutoAssignSchema();
  return queryRows<RuleRow>("SELECT * FROM auto_assign_rules WHERE deleted_at IS NULL ORDER BY sort_order, id").map(rowToRule);
}
export function aaGetRule(id: number): AaRule | null {
  ensureAutoAssignSchema();
  const r = queryRow<RuleRow>("SELECT * FROM auto_assign_rules WHERE id=? AND deleted_at IS NULL", [id]);
  return r ? rowToRule(r) : null;
}

/* ---------------- options (who / which team may be a target) ---------------- */
export type AaExpert = { salespersonId: number; name: string; teamId: number | null };
function safeTeamOf(sp: number | null | undefined): SalesTeam | null { try { return teamOfSalesperson(sp ?? null); } catch { return null; } }
function safeTeams(): SalesTeam[] { try { return loadAllTeams(); } catch { return []; } }
export function aaExperts(): AaExpert[] {
  // Active salespersons with an active login; the salesperson of user 29 is never listed.
  const rows = queryRows<{ id: number; name: string }>(
    `SELECT s.id, s.name FROM salespersons s
     WHERE s.active=1 AND EXISTS (SELECT 1 FROM users u WHERE u.salesperson_id=s.id AND u.active=1 AND u.id<>?)
       AND NOT EXISTS (SELECT 1 FROM users u2 WHERE u2.salesperson_id=s.id AND u2.id=?)
     ORDER BY s.id`, [AA_NEVER_USER, AA_NEVER_USER]);
  return rows.map((r) => ({ salespersonId: Number(r.id), name: String(r.name ?? "").trim() || `کارشناس ${fa(r.id)}`, teamId: safeTeamOf(Number(r.id))?.id ?? null }));
}
export function aaTeams(): { id: number; name: string; enabled: boolean; memberIds: number[] }[] {
  return safeTeams().map((t) => ({ id: t.id, name: t.name, enabled: t.enabled, memberIds: t.members.map((m) => m.salespersonId) }));
}
export function aaOptions() {
  return {
    events: AA_EVENTS.map((v) => ({ value: v, label: AA_EVENT_FA[v] })),
    priorities: AA_PRIORITIES.map((v) => ({ value: v, label: AA_PRIORITY_FA[v]! })),
    creditRanks: AA_CREDIT.map((v) => ({ value: v, label: AA_CREDIT_FA[v]! })),
    regSources: Object.entries(REGISTRATION_SOURCES).map(([value, label]) => ({ value, label })),
    experts: aaExperts(), teams: aaTeams(),
  };
}

/* ---------------- validation ---------------- */
export type AaRuleInput = {
  name: string; enabled: boolean; events: AaEvent[]; priorities: string[]; fromTeamIds: number[]; fromSalespersonIds: number[];
  regSources: string[]; creditRanks: string[]; target: AaTarget;
};
const uniq = <T,>(a: T[]) => [...new Set(a)];
const ints = (v: unknown): number[] => Array.isArray(v) ? uniq(v.map(Number).filter((n) => Number.isInteger(n) && n > 0)) : [];
const strs = (v: unknown, allowed: readonly string[]): string[] => Array.isArray(v) ? uniq(v.map(String).filter((x) => allowed.includes(x))) : [];
export function aaValidateRule(raw: unknown): { ok: true; rule: AaRuleInput } | { ok: false; field: string; message: string } {
  const b = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const name = typeof b.name === "string" ? b.name.replace(/\s+/g, " ").trim() : "";
  if (!name) return { ok: false, field: "name", message: "برای قانون یک اسم کوتاه بنویسید." };
  if (name.length > 60) return { ok: false, field: "name", message: "اسم قانون حداکثر ۶۰ حرف است." };
  const events = strs(b.events, AA_EVENTS) as AaEvent[];
  if (!events.length) return { ok: false, field: "events", message: "حداقل یک «چه زمانی» را انتخاب کنید." };
  const priorities = strs(b.priorities, AA_PRIORITIES);
  const creditRanks = strs(b.creditRanks, AA_CREDIT);
  const regSources = Array.isArray(b.regSources) ? uniq(b.regSources.map(String).filter((x) => isRegistrationSource(x))) : [];
  const teams = safeTeams(); const teamIds = new Set(teams.map((t) => t.id));
  const fromTeamIds = ints(b.fromTeamIds);
  if (fromTeamIds.some((id) => !teamIds.has(id))) return { ok: false, field: "fromTeamIds", message: "یکی از تیم‌های انتخاب‌شده پیدا نشد." };
  const experts = aaExperts(); const expIds = new Set(experts.map((e) => e.salespersonId));
  const fromSalespersonIds = ints(b.fromSalespersonIds);
  if (fromSalespersonIds.some((id) => !expIds.has(id))) return { ok: false, field: "fromSalespersonIds", message: "یکی از کارشناس‌های انتخاب‌شده پیدا نشد یا غیرفعال است." };
  const t = (b.target && typeof b.target === "object" ? b.target : {}) as Record<string, unknown>;
  let target: AaTarget;
  if (t.kind === "expert") {
    const sp = Number(t.salespersonId);
    if (!expIds.has(sp)) return { ok: false, field: "target", message: "کارشناس مقصد را انتخاب کنید (فقط کارشناس فعال)." };
    target = { kind: "expert", salespersonId: sp };
  } else if (t.kind === "team") {
    const id = Number(t.teamId); const team = teams.find((x) => x.id === id);
    if (!team) return { ok: false, field: "target", message: "تیم مقصد را انتخاب کنید." };
    if (!team.enabled) return { ok: false, field: "target", message: "تیم مقصد غیرفعال است." };
    if (!team.members.length) return { ok: false, field: "target", message: "تیم مقصد عضوی ندارد." };
    target = { kind: "team", teamId: id, mode: t.mode === "round_robin" ? "round_robin" : "priority_owner" };
  } else if (t.kind === "keep") {
    target = { kind: "keep" };
  } else return { ok: false, field: "target", message: "مقصد را انتخاب کنید: یک کارشناس، یک تیم یا «پیش کارشناس فعلی بماند»." };
  return { ok: true, rule: { name, enabled: b.enabled === true, events, priorities, fromTeamIds, fromSalespersonIds, regSources, creditRanks, target } };
}

/* ---------------- human sentence ---------------- */
const spName = (sp: number | null | undefined) => sp == null ? "—" : String(queryRow<{ name: string }>("SELECT name FROM salespersons WHERE id=?", [sp])?.name ?? `کارشناس ${fa(sp)}`).trim();
const teamName = (id: number) => safeTeams().find((t) => t.id === id)?.name ?? `تیم ${fa(id)}`;
export function aaTargetFa(t: AaTarget): string {
  if (t.kind === "expert") return spName(t.salespersonId);
  if (t.kind === "team") return `${teamName(t.teamId)} (${t.mode === "round_robin" ? "نوبتی بین همه‌ی اعضا" : "مسئول همان اولویت در تیم"})`;
  return "پیش کارشناس فعلی بماند";
}
export function aaRuleSentence(r: Pick<AaRule, "events" | "priorities" | "fromTeamIds" | "fromSalespersonIds" | "regSources" | "creditRanks" | "target">): string {
  const parts: string[] = [];
  parts.push(`وقتی ${r.events.map((e) => AA_EVENT_WHEN[e]).join(" یا ")}`);
  if (r.priorities.length) parts.push(`فقط ${r.priorities.map((p) => AA_PRIORITY_FA[p] ?? p).join("، ")}`);
  if (r.fromTeamIds.length) parts.push(`از ${r.fromTeamIds.map(teamName).join("، ")}`);
  if (r.fromSalespersonIds.length) parts.push(`کارشناس فعلی: ${r.fromSalespersonIds.map(spName).join("، ")}`);
  if (r.regSources.length) parts.push(`منبع: ${r.regSources.map((s) => (REGISTRATION_SOURCES as Record<string, string>)[s] ?? s).join("، ")}`);
  if (r.creditRanks.length) parts.push(`رتبه‌ی اعتباری: ${r.creditRanks.map((c) => AA_CREDIT_FA[c] ?? c).join("، ")}`);
  return `${parts.join("؛ ")} ← ${aaTargetFa(r.target)}`;
}

/* ---------------- admin writes (each one audited) ---------------- */
function adminLog(actorUserId: number, action: string, ruleId: number | null, before: unknown, after: unknown, summary: string): number {
  return execute("INSERT INTO auto_assign_admin_log(at,actor_user_id,action,rule_id,before_json,after_json,summary_fa) VALUES(?,?,?,?,?,?,?)",
    [new Date().toISOString(), actorUserId, action, ruleId, before == null ? null : JSON.stringify(before), after == null ? null : JSON.stringify(after), summary]);
}
export function aaSetGlobal(actorUserId: number, enabled: boolean): { changed: boolean } {
  ensureAutoAssignSchema();
  const before = aaGlobalOn();
  if (before === enabled) return { changed: false };
  execute(`INSERT INTO auto_assign_settings(key,value,updated_at,updated_by_user_id) VALUES('global_enabled',?,?,?)
    ON CONFLICT(key) DO UPDATE SET value=excluded.value, updated_at=excluded.updated_at, updated_by_user_id=excluded.updated_by_user_id`,
    [enabled ? "1" : "0", new Date().toISOString(), actorUserId]);
  adminLog(actorUserId, "global", null, { enabled: before }, { enabled }, enabled ? "ارسال خودکار مشتری روشن شد" : "ارسال خودکار مشتری خاموش شد");
  return { changed: true };
}
function targetCols(t: AaTarget): [string, number | null, number | null, string] {
  return t.kind === "expert" ? ["expert", t.salespersonId, null, "priority_owner"] : t.kind === "team" ? ["team", null, t.teamId, t.mode] : ["keep", null, null, "priority_owner"];
}
export function aaCreateRule(actorUserId: number, r: AaRuleInput): AaRule {
  ensureAutoAssignSchema();
  const at = new Date().toISOString();
  const max = Number(queryRow<{ m: number | null }>("SELECT MAX(sort_order) m FROM auto_assign_rules WHERE deleted_at IS NULL")?.m ?? 0);
  const [kind, sp, team, mode] = targetCols(r.target);
  const id = execute(
    `INSERT INTO auto_assign_rules(name,enabled,sort_order,events_json,priorities_json,from_team_ids_json,from_salesperson_ids_json,reg_sources_json,
      credit_ranks_json,target_kind,target_salesperson_id,target_team_id,target_mode,rr_cursor,created_at,updated_at,created_by_user_id,updated_by_user_id)
     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,0,?,?,?,?)`,
    [r.name, r.enabled ? 1 : 0, max + 1, JSON.stringify(r.events), JSON.stringify(r.priorities), JSON.stringify(r.fromTeamIds), JSON.stringify(r.fromSalespersonIds),
      JSON.stringify(r.regSources), JSON.stringify(r.creditRanks), kind, sp, team, mode, at, at, actorUserId, actorUserId]);
  const rule = aaGetRule(id)!;
  adminLog(actorUserId, "create", id, null, rule, `قانون «${r.name}» ساخته شد${r.enabled ? " (روشن)" : " (خاموش)"}`);
  return rule;
}
export function aaUpdateRule(actorUserId: number, id: number, r: AaRuleInput): AaRule | null {
  const before = aaGetRule(id); if (!before) return null;
  const [kind, sp, team, mode] = targetCols(r.target);
  execute(
    `UPDATE auto_assign_rules SET name=?, enabled=?, events_json=?, priorities_json=?, from_team_ids_json=?, from_salesperson_ids_json=?, reg_sources_json=?,
      credit_ranks_json=?, target_kind=?, target_salesperson_id=?, target_team_id=?, target_mode=?, updated_at=?, updated_by_user_id=? WHERE id=? AND deleted_at IS NULL`,
    [r.name, r.enabled ? 1 : 0, JSON.stringify(r.events), JSON.stringify(r.priorities), JSON.stringify(r.fromTeamIds), JSON.stringify(r.fromSalespersonIds),
      JSON.stringify(r.regSources), JSON.stringify(r.creditRanks), kind, sp, team, mode, new Date().toISOString(), actorUserId, id]);
  const after = aaGetRule(id)!;
  adminLog(actorUserId, "update", id, before, after, `قانون «${after.name}» ویرایش شد`);
  return after;
}
export function aaSetRuleEnabled(actorUserId: number, id: number, enabled: boolean): AaRule | null {
  const before = aaGetRule(id); if (!before) return null;
  if (before.enabled === enabled) return before;
  execute("UPDATE auto_assign_rules SET enabled=?, updated_at=?, updated_by_user_id=? WHERE id=?", [enabled ? 1 : 0, new Date().toISOString(), actorUserId, id]);
  adminLog(actorUserId, enabled ? "enable" : "disable", id, { enabled: before.enabled }, { enabled }, `قانون «${before.name}» ${enabled ? "روشن" : "خاموش"} شد`);
  return aaGetRule(id);
}
export function aaDeleteRule(actorUserId: number, id: number): boolean {
  const before = aaGetRule(id); if (!before) return false;
  execute("UPDATE auto_assign_rules SET deleted_at=?, enabled=0, updated_by_user_id=? WHERE id=?", [new Date().toISOString(), actorUserId, id]);
  adminLog(actorUserId, "delete", id, before, null, `قانون «${before.name}» حذف شد`);
  return true;
}
/** ids = every live rule id in the new order (top = checked first). */
export function aaReorder(actorUserId: number, ids: unknown): { ok: true } | { ok: false; message: string } {
  const liveIds = aaListRules().map((r) => r.id);
  const clean = ints(ids);
  if (clean.length !== liveIds.length || clean.some((id) => !liveIds.includes(id))) return { ok: false, message: "ترتیب قانون‌ها عوض شده؛ صفحه را تازه کنید." };
  clean.forEach((id, i) => execute("UPDATE auto_assign_rules SET sort_order=? WHERE id=?", [i + 1, id]));
  adminLog(actorUserId, "reorder", null, liveIds, clean, "ترتیب قانون‌های ارسال خودکار عوض شد");
  return { ok: true };
}

/* ---------------- evaluation ---------------- */
function creditLetter(raw: string | null | undefined): string {
  const l = String(raw ?? "").trim().toUpperCase().slice(0, 1);
  return ["A", "B", "C", "D", "E"].includes(l) ? l : "unknown";
}
function ruleMatches(r: AaRule, ctx: AaContext): boolean {
  if (!r.events.includes(ctx.event)) return false;
  const pri = ctx.priority == null ? "none" : String(ctx.priority);
  if (r.priorities.length && !r.priorities.includes(pri)) return false;
  if (r.fromSalespersonIds.length && (ctx.ownerSalespersonId == null || !r.fromSalespersonIds.includes(Number(ctx.ownerSalespersonId)))) return false;
  if (r.fromTeamIds.length) {
    const t = safeTeamOf(ctx.ownerSalespersonId);
    if (!t || !r.fromTeamIds.includes(t.id)) return false;
  }
  if (r.regSources.length && (!ctx.registrationSource || !r.regSources.includes(String(ctx.registrationSource)))) return false;
  if (r.creditRanks.length && !r.creditRanks.includes(creditLetter(ctx.creditRank))) return false;
  return true;
}
const isActiveSp = (sp: number) => Number(queryRow<{ a: number }>("SELECT active a FROM salespersons WHERE id=?", [sp])?.a ?? 0) === 1;
const activeOnly = (ids: number[]) => ids.filter(isActiveSp);
/** Picks the expert for a team target. commit=true advances the rule's own counter (rr_cursor) — never sales_teams. */
function pickFromTeam(rule: AaRule, t: Extract<AaTarget, { kind: "team" }>, ctx: AaContext, commit: boolean): number | null {
  let team: SalesTeam | null = null;
  try { team = loadTeam(t.teamId); } catch { team = null; }
  if (!team || !team.enabled) return null;
  let pool: number[];
  if (t.mode === "round_robin") pool = activeOnly([...team.members].sort((a, b) => a.sortOrder - b.sortOrder || a.salespersonId - b.salespersonId).map((m) => m.salespersonId));
  else if (ctx.priority === 1) pool = activeOnly(p1OwnerIds(team));
  else {
    const one = ownerForPriority(team, (ctx.priority === 2 || ctx.priority === 3 ? ctx.priority : null) as 1 | 2 | 3 | null);
    pool = one != null && isActiveSp(one) ? [one] : [];
  }
  if (!pool.length) return null;
  if (pool.length === 1) return pool[0]!;
  const n = Math.max(0, Number(queryRow<{ c: number }>("SELECT rr_cursor c FROM auto_assign_rules WHERE id=?", [rule.id])?.c ?? 0) || 0);
  const chosen = pool[n % pool.length]!;
  if (commit) execute("UPDATE auto_assign_rules SET rr_cursor=? WHERE id=?", [n + 1, rule.id]);
  return chosen;
}
/**
 * Decision for a hook (the caller checks aaFlagOn() first). commit=false is a pure read (peek / «آزمایش»).
 * commit=true may advance the rule's own counter; the caller writes the move and calls aaLog().
 */
export function aaDecide(ctx: AaContext, opts: { commit: boolean; rules?: AaRule[]; globalOn?: boolean } = { commit: false }): AaDecision {
  ensureAutoAssignSchema();
  const on = opts.globalOn ?? aaGlobalOn();
  if (!on) return { kind: "legacy", why: "global_off", rule: null, reasonFa: "ارسال خودکار مشتری خاموش است؛ مثل امروز" };
  const rules = (opts.rules ?? aaListRules()).filter((r) => r.enabled);
  const rule = rules.find((r) => ruleMatches(r, ctx));
  if (!rule) return { kind: "legacy", why: "no_rule", rule: null, reasonFa: "هیچ قانون ارسال خودکاری به این مشتری نخورد؛ مثل امروز" };
  if (rule.target.kind === "keep") return { kind: "keep", why: "rule_keep", rule, reasonFa: `قانون «${rule.name}»: پیش کارشناس فعلی بماند` };
  const to = rule.target.kind === "expert" ? (isActiveSp(rule.target.salespersonId) ? rule.target.salespersonId : null) : pickFromTeam(rule, rule.target, ctx, opts.commit);
  if (to == null) return { kind: "legacy", why: "target_unavailable", rule, reasonFa: `قانون «${rule.name}» خورد ولی مقصدش کارشناس فعالی ندارد؛ مثل امروز` };
  if (ctx.ownerSalespersonId != null && Number(ctx.ownerSalespersonId) === to && ctx.event !== "new_customer")
    return { kind: "keep", why: "same_owner", rule, reasonFa: `قانون «${rule.name}»: مقصد همان کارشناس فعلی است` };
  return { kind: "assign", toSalespersonId: to, rule, reasonFa: `قانون ارسال خودکار «${rule.name}» ← ${spName(to)}` };
}
export function aaLog(input: { ctx: AaContext; decision: AaDecision; via: string; actorUserId?: number | null; customerId?: number | null; now?: Date }): void {
  ensureAutoAssignSchema();
  const d = input.decision;
  const outcome = d.kind === "assign" ? "assigned" : `kept_${d.why}`;
  execute(`INSERT INTO auto_assign_log(at,customer_id,event,via,rule_id,rule_name,outcome,priority,from_salesperson_id,to_salesperson_id,actor_user_id,reason_fa)
    VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
    [(input.now ?? new Date()).toISOString(), input.customerId ?? input.ctx.customerId ?? null, input.ctx.event, input.via, d.rule?.id ?? null, d.rule?.name ?? null,
      outcome, input.ctx.priority, input.ctx.ownerSalespersonId, d.kind === "assign" ? d.toSalespersonId : input.ctx.ownerSalespersonId, input.actorUserId ?? null, d.reasonFa]);
}
/** Customer facts for the context (registration source, credit rank). Pure read. */
export function aaCustomerFacts(customerId: number): { registrationSource: string | null; creditRank: string | null } {
  const c = queryRow<{ registration_source: string | null; credit_rank: string | null; intake_credit_rank: string | null }>(
    "SELECT registration_source, credit_rank, intake_credit_rank FROM customers WHERE id=?", [customerId]);
  return { registrationSource: c?.registration_source ?? null, creditRank: c?.credit_rank || c?.intake_credit_rank || null };
}
/** One history row for a move made by a rule outside the existing hand-off paths (new customer / site repeat request). */
export function aaHistoryRow(input: { customerId: number; oldPriority: number | null; newPriority: number | null; from: number | null; to: number;
  actorUserId: number | null; reason: string; at: string }): void {
  execute(`INSERT INTO customer_priority_history
    (customer_id, old_priority, new_priority, old_salesperson_id, new_salesperson_id, actor_user_id, source, reason, created_at)
    VALUES (?,?,?,?,?,?,?,?,?)`,
    [input.customerId, input.oldPriority, input.newPriority, input.from, input.to, input.actorUserId, AA_HISTORY_SOURCE, input.reason, input.at]);
}

/* ---------------- reads for the admin page ---------------- */
const OUTCOME_FA: Record<string, string> = {
  assigned: "ارسال شد", kept_global_off: "ماند (ارسال خودکار خاموش)", kept_no_rule: "ماند (قانونی نخورد)",
  kept_rule_keep: "ماند (طبق قانون)", kept_same_owner: "ماند (مقصد همان کارشناس بود)", kept_target_unavailable: "ماند (مقصد کارشناس فعال نداشت)",
};
export function aaRecentLog(limit = 30) {
  ensureAutoAssignSchema();
  return queryRows<{ id: number; at: string; customer_id: number | null; event: string; outcome: string; rule_name: string | null; priority: number | null;
    from_salesperson_id: number | null; to_salesperson_id: number | null; name: string | null }>(
    `SELECT l.id, l.at, l.customer_id, l.event, l.outcome, l.rule_name, l.priority, l.from_salesperson_id, l.to_salesperson_id, c.name
     FROM auto_assign_log l LEFT JOIN customers c ON c.id=l.customer_id ORDER BY l.id DESC LIMIT ?`, [Math.min(200, Math.max(1, limit))])
    .map((r) => ({
      id: Number(r.id), at: r.at, customerId: r.customer_id, customerName: r.name ?? "مشتری", event: r.event, eventFa: AA_EVENT_FA[r.event as AaEvent] ?? r.event,
      outcome: r.outcome, outcomeFa: OUTCOME_FA[r.outcome] ?? r.outcome, ruleName: r.rule_name, priority: r.priority,
      from: r.from_salesperson_id == null ? null : spName(r.from_salesperson_id), to: r.to_salesperson_id == null ? null : spName(r.to_salesperson_id),
    }));
}
export function aaAdminLog(limit = 20) {
  ensureAutoAssignSchema();
  return queryRows<{ id: number; at: string; summary_fa: string; full_name: string | null }>(
    "SELECT a.id, a.at, a.summary_fa, u.full_name FROM auto_assign_admin_log a LEFT JOIN users u ON u.id=a.actor_user_id ORDER BY a.id DESC LIMIT ?",
    [Math.min(100, Math.max(1, limit))]).map((r) => ({ id: Number(r.id), at: r.at, who: r.full_name ?? "", summary: r.summary_fa }));
}
export function aaState() {
  const rules = aaListRules();
  return {
    flag: true, global: aaGlobalMeta(),
    rules: rules.map((r) => ({ ...r, sentence: aaRuleSentence(r), targetFa: aaTargetFa(r.target) })),
    options: aaOptions(), log: aaRecentLog(30), adminLog: aaAdminLog(10),
  };
}
