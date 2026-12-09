/**
 * t1113 «خبر فوری طرح‌ها» + «اعلام عمومی» — one popup queue for sales experts.
 *
 * Two independent flags, both default OFF (absent / anything but '1' = OFF → routes 404, nothing created, nothing recorded):
 *   flag.crm_plan_news_popup_v1  every new / edited loan plan becomes a change event shown once per expert
 *   flag.crm_announcements_v1    «اعلام عمومی»: an authorised user publishes a popup to chosen users
 * Additive only: new tables (CREATE TABLE IF NOT EXISTS). loan_plans rows, contract text and templates are never written here.
 * A plan event stores a before / after snapshot of display strings and the field-by-field diff, computed on plan save.
 * Contract TEXT is never part of a snapshot (only the template's name).
 */
import { execute, queryRow, queryRows } from "./crm-db";

export const PN_FLAG = "flag.crm_plan_news_popup_v1";
export const AN_FLAG = "flag.crm_announcements_v1";
const flagOn = (key: string): boolean => {
  try { return queryRow<{ value: string }>("SELECT value FROM call_queue_settings WHERE key=?", [key])?.value === "1"; } catch { return false; }
};
export const pnOn = () => flagOn(PN_FLAG);
export const anOn = () => flagOn(AN_FLAG);

/** Plan events stay in an expert's queue this long (days) if never acknowledged. */
export const PN_WINDOW_DAYS = 30;

let schemaDone = false;
export function ensureNewsSchema(): void {
  if (schemaDone) return;
  execute(`CREATE TABLE IF NOT EXISTS plan_news_events(
    id INTEGER PRIMARY KEY AUTOINCREMENT, plan_id INTEGER NOT NULL, kind TEXT NOT NULL CHECK(kind IN ('created','edited')),
    plan_name TEXT NOT NULL, facts_json TEXT NOT NULL DEFAULT '[]', changes_json TEXT NOT NULL DEFAULT '[]',
    before_json TEXT, after_json TEXT NOT NULL, actor_user_id INTEGER, created_at TEXT NOT NULL)`);
  execute("CREATE INDEX IF NOT EXISTS ix_pne_plan ON plan_news_events(plan_id, id)");
  execute(`CREATE TABLE IF NOT EXISTS plan_news_acks(
    event_id INTEGER NOT NULL, user_id INTEGER NOT NULL, acked_at TEXT NOT NULL, PRIMARY KEY(event_id, user_id))`);
  execute(`CREATE TABLE IF NOT EXISTS announcements(
    id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, body TEXT NOT NULL, audience_json TEXT NOT NULL,
    expires_at TEXT, created_by_user_id INTEGER NOT NULL, created_at TEXT NOT NULL, withdrawn_at TEXT, withdrawn_by_user_id INTEGER)`);
  execute(`CREATE TABLE IF NOT EXISTS announcement_recipients(
    announcement_id INTEGER NOT NULL, user_id INTEGER NOT NULL, acked_at TEXT, PRIMARY KEY(announcement_id, user_id))`);
  execute("CREATE INDEX IF NOT EXISTS ix_anr_user ON announcement_recipients(user_id, acked_at)");
  execute("INSERT OR IGNORE INTO schema_migrations(version,applied_at) VALUES ('t1113_plan_news_v1', ?)", [new Date().toISOString()]);
  schemaDone = true;
}

// ---------------------------------------------------------------- plan snapshot + diff
export type PnField = { key: string; label: string; value: string; long?: boolean };
export type PnChange = { key: string; label: string; before: string; after: string; long?: boolean };

const faDigits = (v: string | number) => String(v).replace(/[0-9]/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[+d]);
const money = (v: unknown) => (v == null || v === "" ? "" : /^\d+$/.test(String(v)) ? `${faDigits(Number(v).toLocaleString("en-US").replace(/,/g, "٬"))} تومان` : String(v));
/** Built-in Persian labels for plan enums (used when consult_options has no row for the value). */
const LOAN_TYPE_FA: Record<string, string> = { score: "وام امتیازی (نقدی)", goods: "وام خرید کالا", cash: "نقدی", cash_and_goods: "نقدی و خرید کالا", credit: "اعتباری" };
/** Catalog document names are shown without a hyphen separator: «شناسنامه - صفحه اول» → «شناسنامه، صفحه‌ی اول». Display only; document_catalog rows are not changed. */
export function docDisplayName(name: string): string {
  return faDigits(String(name ?? "").replace(/\s+-\s+/g, "، ").replace(/صفحه (اول|دوم|سوم|چهارم)/g, "صفحه‌ی $1")); // r3: + Persian digits
}

function optLabel(fieldKeys: string[], value: unknown, fallback: Record<string, string> = {}): string {
  const v = String(value ?? "").trim(); if (!v) return "";
  try {
    const r = queryRow<{ l: string }>(`SELECT label_fa l FROM consult_options WHERE field_key IN (${fieldKeys.map(() => "?").join(",")}) AND option_value=? LIMIT 1`, [...fieldKeys, v]);
    return r?.l ?? fallback[v] ?? v;
  } catch { return fallback[v] ?? v; }
}
const listOf = (v: unknown): string[] => {
  if (Array.isArray(v)) return v.map(String);
  if (typeof v === "string" && v.trim()) { try { const j = JSON.parse(v); if (Array.isArray(j)) return j.map(String); } catch { /* comma list */ } return v.split(/[,،]/).map((x) => x.trim()).filter(Boolean); }
  return [];
};
const yn = (b: boolean) => (b ? "بله" : "خیر");

/** Names of the catalog documents (borrower / guarantor selection) plus the legacy plan list, as readable lines. */
function documentLines(planId: number, legacy: string[]): { borrower: string[]; guarantor: string[]; legacy: string[] } {
  const names = new Map<string, string>();
  const out = { borrower: [] as string[], guarantor: [] as string[], legacy: [] as string[] };
  try {
    for (const r of queryRows<{ key: string; name_fa: string }>("SELECT key,name_fa FROM document_catalog")) names.set(r.key, r.name_fa);
    for (const r of queryRows<{ party: string; doc_key: string; required: number }>("SELECT party,doc_key,required FROM loan_plan_document_requirements WHERE plan_id=? ORDER BY party, sort_order, id", [planId]))
      out[r.party === "guarantor" ? "guarantor" : "borrower"].push(`${docDisplayName(names.get(r.doc_key) ?? r.doc_key)} (${r.required ? "الزامی" : "اختیاری"})`);
  } catch { /* catalog tables absent */ }
  out.legacy = legacy.map((k) => optLabel(["required_document"], k));
  return out;
}

function conditionText(c: any, i: number): string {
  const L: string[] = [];
  if (c.maxPrincipal) L.push(`سقف مبلغ: ${money(c.maxPrincipal)}`);
  const opts = (c.installmentOptions ?? []) as number[];
  if (opts.length) L.push(`اقساط مجاز: ${opts.map((o) => `${faDigits(o)} ماهه`).join("، ")}`);
  const ranks = listOf(c.customerRanks); if (ranks.length) L.push(`رتبه متقاضی: ${ranks.join("، ")}`);
  const jobs = listOf(c.customerJobs).map((j) => optLabel(["job_type"], j)); if (jobs.length) L.push(`شغل متقاضی: ${jobs.join("، ")}`);
  if (c.collateralType && c.collateralType !== "none") L.push(`وثیقه متقاضی: ${optLabel(["collateral_type"], c.collateralType)}`);
  const side: string[] = [];
  if (c.needsCustomerCheck) side.push("چک"); if (c.needsCustomerPromissory) side.push("سفته"); if (c.needsCustomerSalaryDeduct) side.push("گواهی کسر از حقوق");
  if (side.length) L.push(`تضمین متقاضی: ${side.join("، ")}`);
  if (c.needsMilitaryService) L.push("وضعیت نظام وظیفه: الزامی");
  if (c.needsGuarantor) {
    L.push("ضامن: لازم است");
    const gr = listOf(c.guarantorRanks); if (gr.length) L.push(`رتبه ضامن: ${gr.join("، ")}`);
    const gj = listOf(c.guarantorJobs).map((j) => optLabel(["guarantor_job_type", "job_type"], j)); if (gj.length) L.push(`شغل ضامن: ${gj.join("، ")}`);
    if (c.guarantorCollateralType && c.guarantorCollateralType !== "none") L.push(`وثیقه ضامن: ${optLabel(["collateral_type"], c.guarantorCollateralType)}`);
    const gs: string[] = [];
    if (c.needsGuarantorCheck) gs.push("چک"); if (c.needsGuarantorPromissory) gs.push("سفته"); if (c.needsGuarantorSalaryDeduct) gs.push("گواهی کسر از حقوق");
    if (gs.length) L.push(`تضمین ضامن: ${gs.join("، ")}`);
  }
  if (c.notes) L.push(`توضیح: ${String(c.notes).trim()}`);
  return `مسیر ${faDigits(i + 1)}\n${L.length ? L.map((l) => `• ${l}`).join("\n") : "• بدون شرط مشخص"}`;
}

/** Display snapshot of a plan (output of crm.ts getPlan). Contract text is NOT included, only the template name. */
export function planSnapshot(plan: any): PnField[] {
  const f: PnField[] = [];
  const put = (key: string, label: string, value: unknown, long = false) => { f.push({ key, label, value: value == null ? "" : String(value).trim(), long }); };
  put("name", "نام طرح", plan.name);
  put("active", "وضعیت", plan.active ? "فعال" : "غیرفعال");
  put("loanType", "نوع طرح", optLabel(["loan_type"], plan.loanType, LOAN_TYPE_FA));
  put("processMode", "روش اجرا", optLabel(["process_mode"], plan.processMode, { in_person: "حضوری", remote: "غیرحضوری", both: "هردو" }));
  put("bankName", "بانک", plan.bankName);
  put("platformName", "پلتفرم", plan.platformName);
  put("principalAmount", "مبلغ طرح", money(plan.principalAmount));
  put("annualInterest", "نرخ سود سالانه", plan.annualInterest ? `${faDigits(plan.annualInterest)}٪` : "");
  put("filingFeeToman", "هزینه ثابت تشکیل پرونده", money(plan.filingFeeToman));
  put("grantDays", "زمان انجام", optLabel([], plan.grantDays, { under_7: "زیر ۷ روز", "7_to_10": "بین ۷ تا ۱۰ روز", "10_to_15": "۱۰ تا ۱۵ روز" }));
  const terms = (plan.installmentTerms ?? []) as Array<{ installments: number; prepaymentPercent: number; deductionPercent: number; depositPercent: number }>;
  put("installmentTerms", "اقساط و درصدها", terms.map((t) => `${faDigits(t.installments)} ماهه: پیش‌پرداخت ${faDigits(t.prepaymentPercent)}٪، کسر ${faDigits(t.deductionPercent)}٪، واریزی ${faDigits(t.depositPercent)}٪`).join("\n"), true);
  let tpl = "";
  if (plan.contractTemplateId) try { tpl = queryRow<{ name: string }>("SELECT name FROM contract_templates WHERE id=?", [plan.contractTemplateId])?.name ?? ""; } catch { /* no templates table */ }
  put("contractTemplate", "قالب قرارداد", tpl);
  const d = documentLines(Number(plan.id), plan.requiredDocuments ?? []);
  put("docsBorrower", "مدارک متقاضی", d.borrower.join("\n"), true);
  put("docsGuarantor", "مدارک ضامن", d.guarantor.join("\n"), true);
  put("docsLegacy", "مدارک (فهرست قدیمی طرح)", d.legacy.join("\n"), true);
  if (plan.loanType === "goods") {
    put("goodsStore", "فروشگاه / شرکت پلتفرم", [plan.goodsStoreName, plan.platformCompanyName].filter(Boolean).join(" / "));
    put("goodsPercents", "درصدهای خرید کالا", [
      ["حق‌العمل", plan.commissionPercent], ["هزینه عملیات", plan.operationCostsPercent], ["تخفیف اعطایی", plan.grantedDiscountPercent],
      ["حق‌العمل خرید", plan.purchaseCommissionPercent], ["حق‌العمل فروش", plan.salesCommissionPercent], ["کارمزد اخذ وام", plan.loanAcquisitionFeePercent],
    ].filter(([, v]) => v != null).map(([l, v]) => `${l}: ${faDigits(String(v))}٪`).join("\n"), true);
    put("goodsPenalty", "وجه التزام", plan.penaltyValue == null ? "" : `${faDigits(String(plan.penaltyValue))}${plan.penaltyMode === "percent" ? "٪" : " تومان"}`);
    put("goodsDuration", "مدت قرارداد", plan.contractDurationDays == null ? "" : `${faDigits(String(plan.contractDurationDays))} روز`);
  }
  put("notes", "توضیحات طرح", plan.notes, true);
  const conds = (plan.conditions ?? []) as any[];
  put("conditions", "شرایط طرح", conds.map((c, i) => conditionText(c, i)).join("\n\n"), true);
  return f;
}

export function diffSnapshots(before: PnField[], after: PnField[]): PnChange[] {
  const b = new Map(before.map((x) => [x.key, x]));
  const out: PnChange[] = [];
  for (const a of after) {
    const o = b.get(a.key);
    const ov = o?.value ?? "";
    if (ov !== a.value) out.push({ key: a.key, label: a.label, before: ov, after: a.value, long: a.long });
  }
  for (const o of before) if (!after.some((a) => a.key === o.key) && o.value) out.push({ key: o.key, label: o.label, before: o.value, after: "", long: o.long });
  return out;
}

const FACT_KEYS = ["loanType", "processMode", "bankName", "platformName", "principalAmount", "annualInterest", "filingFeeToman", "grantDays", "installmentTerms", "docsBorrower", "docsGuarantor", "docsLegacy"];
/** New-plan popup: everything an expert needs — description and conditions in full, plus the key facts that are filled in. */
const factsOf = (snap: PnField[]): PnField[] => snap.filter((x) => FACT_KEYS.includes(x.key) && x.value);

/** Record a plan event. `before` is the snapshot taken before the save (null for a new plan). No-op when the flag is OFF or an edit changed nothing. */
export function recordPlanNews(opts: { planId: number; planName: string; before: PnField[] | null; after: PnField[]; actorId: number | null }): number | null {
  if (!pnOn()) return null;
  ensureNewsSchema();
  const changes = opts.before ? diffSnapshots(opts.before, opts.after) : [];
  if (opts.before && !changes.length) return null;
  const kind = opts.before ? "edited" : "created";
  return execute(
    "INSERT INTO plan_news_events(plan_id,kind,plan_name,facts_json,changes_json,before_json,after_json,actor_user_id,created_at) VALUES(?,?,?,?,?,?,?,?,?)",
    [opts.planId, kind, opts.planName, JSON.stringify(kind === "created" ? factsOf(opts.after) : []), JSON.stringify(changes),
      opts.before ? JSON.stringify(opts.before) : null, JSON.stringify(opts.after), opts.actorId, new Date().toISOString()],
  );
}

// ---------------------------------------------------------------- queue (plan events + announcements)
type UserRow = { id: number; role: string; active: number; created_at: string };
const userRow = (id: number) => queryRow<UserRow>("SELECT id,role,active,created_at FROM users WHERE id=?", [id]);
/** Experts = active users whose own role is «کارشناس فروش» (a sales manager acting as admin is not an expert). Admins never get the plan popup. */
export const isExpertRole = (u: UserRow | null | undefined) => !!u && u.active === 1 && u.role === "salesperson";

export type NewsItem =
  | { type: "plan_new" | "plan_edit"; key: string; id: number; planId: number; title: string; createdAt: string; facts: PnField[]; description: string; conditions: string; changes: PnChange[] }
  | { type: "announcement"; key: string; id: number; title: string; body: string; createdAt: string; expiresAt: string | null; fromName: string | null };

export function pendingNews(userId: number): NewsItem[] {
  const items: NewsItem[] = [];
  const u = userRow(userId); if (!u || u.active !== 1) return items;
  if (pnOn() && isExpertRole(u)) {
    ensureNewsSchema();
    const since = new Date(Date.now() - PN_WINDOW_DAYS * 86400_000).toISOString();
    const from = u.created_at > since ? u.created_at : since;
    for (const e of queryRows<any>(
      `SELECT e.* FROM plan_news_events e WHERE e.created_at >= ? AND NOT EXISTS (SELECT 1 FROM plan_news_acks a WHERE a.event_id=e.id AND a.user_id=?) ORDER BY e.id`, [from, userId])) {
      const after: PnField[] = JSON.parse(e.after_json);
      const get = (k: string) => after.find((x) => x.key === k)?.value ?? "";
      items.push({ type: e.kind === "created" ? "plan_new" : "plan_edit", key: `p${e.id}`, id: e.id, planId: e.plan_id, title: e.plan_name, createdAt: e.created_at,
        facts: JSON.parse(e.facts_json), description: e.kind === "created" ? get("notes") : "", conditions: e.kind === "created" ? get("conditions") : "", changes: JSON.parse(e.changes_json) });
    }
  }
  if (anOn()) {
    ensureNewsSchema();
    const nowIso = new Date().toISOString();
    for (const a of queryRows<any>(
      `SELECT a.*, (SELECT COALESCE(NULLIF(full_name,''),username) FROM users WHERE id=a.created_by_user_id) from_name
         FROM announcements a JOIN announcement_recipients r ON r.announcement_id=a.id AND r.user_id=?
        WHERE r.acked_at IS NULL AND a.withdrawn_at IS NULL AND (a.expires_at IS NULL OR a.expires_at > ?) ORDER BY a.id`, [userId, nowIso]))
      items.push({ type: "announcement", key: `a${a.id}`, id: a.id, title: a.title, body: a.body, createdAt: a.created_at, expiresAt: a.expires_at, fromName: a.from_name ?? null });
  }
  return items.sort((x, y) => (x.createdAt < y.createdAt ? -1 : x.createdAt > y.createdAt ? 1 : x.key < y.key ? -1 : 1));
}

export type AckResult = { ok: true } | { ok: false; status: number; error: string };
export function ackNews(userId: number, type: string, id: number): AckResult {
  if (!Number.isInteger(id) || id <= 0) return { ok: false, status: 400, error: "bad_id" };
  const now = new Date().toISOString();
  if (type === "announcement") {
    if (!anOn()) return { ok: false, status: 404, error: "not_found" };
    ensureNewsSchema();
    const r = queryRow("SELECT 1 x FROM announcement_recipients WHERE announcement_id=? AND user_id=?", [id, userId]);
    if (!r) return { ok: false, status: 404, error: "not_found" };
    execute("UPDATE announcement_recipients SET acked_at=? WHERE announcement_id=? AND user_id=? AND acked_at IS NULL", [now, id, userId]);
    return { ok: true };
  }
  if (type === "plan_new" || type === "plan_edit") {
    if (!pnOn()) return { ok: false, status: 404, error: "not_found" };
    ensureNewsSchema();
    if (!isExpertRole(userRow(userId))) return { ok: false, status: 403, error: "forbidden" };
    if (!queryRow("SELECT 1 x FROM plan_news_events WHERE id=?", [id])) return { ok: false, status: 404, error: "not_found" };
    execute("INSERT OR IGNORE INTO plan_news_acks(event_id,user_id,acked_at) VALUES(?,?,?)", [id, userId, now]);
    return { ok: true };
  }
  return { ok: false, status: 400, error: "bad_type" };
}

// ---------------------------------------------------------------- announcements (composer / list)
export type Audience = { mode: "all" | "roles" | "teams" | "users"; userIds?: number[]; roles?: string[]; teamIds?: number[] };
export type AudUser = { id: number; name: string; role: string; roleName: string; teamId: number | null; teamName: string | null };

export function audienceDirectory(): { users: AudUser[]; roles: Array<{ slug: string; name: string }>; teams: Array<{ id: number; name: string }> } {
  const roles = queryRows<{ slug: string; name: string }>("SELECT slug,name FROM app_roles ORDER BY name");
  const roleName = new Map(roles.map((r) => [r.slug, r.name]));
  let teams: Array<{ id: number; name: string }> = [];
  const teamOf = new Map<number, { id: number; name: string }>();
  try {
    teams = queryRows<{ id: number; name: string }>("SELECT id,name FROM sales_teams ORDER BY id");
    for (const m of queryRows<{ salesperson_id: number; team_id: number }>("SELECT salesperson_id,team_id FROM sales_team_members")) {
      const t = teams.find((x) => x.id === m.team_id); if (t) teamOf.set(m.salesperson_id, t);
    }
  } catch { teams = []; }
  const users = queryRows<{ id: number; name: string; role: string; salesperson_id: number | null }>(
    "SELECT id, COALESCE(NULLIF(full_name,''),username) name, role, salesperson_id FROM users WHERE active=1 ORDER BY name").map((u) => {
    const t = u.salesperson_id != null ? teamOf.get(u.salesperson_id) : undefined;
    return { id: u.id, name: u.name, role: u.role, roleName: roleName.get(u.role) ?? u.role, teamId: t?.id ?? null, teamName: t?.name ?? null };
  });
  return { users, roles: roles.filter((r) => users.some((u) => u.role === r.slug)), teams: teams.filter((t) => users.some((u) => u.teamId === t.id)) };
}

export function resolveAudience(a: Audience): number[] {
  const dir = audienceDirectory().users;
  let pick: AudUser[];
  if (a.mode === "all") pick = dir;
  else if (a.mode === "roles") { const s = new Set(a.roles ?? []); pick = dir.filter((u) => s.has(u.role)); }
  else if (a.mode === "teams") { const s = new Set((a.teamIds ?? []).map(Number)); pick = dir.filter((u) => u.teamId != null && s.has(u.teamId)); }
  else { const s = new Set((a.userIds ?? []).map(Number)); pick = dir.filter((u) => s.has(u.id)); }
  return pick.map((u) => u.id);
}

export type AnnInput = { title?: unknown; body?: unknown; audience?: unknown; expiresAt?: unknown };
export type AnnResult<T> = { ok: true; value: T } | { ok: false; status: number; error: string };
export function createAnnouncement(i: AnnInput, actorId: number): AnnResult<{ id: number; recipients: number }> {
  ensureNewsSchema();
  const title = String(i.title ?? "").trim().replace(/\s+/g, " "); const body = String(i.body ?? "").replace(/\r\n/g, "\n").trim();
  if (title.length < 2 || title.length > 120) return { ok: false, status: 400, error: "bad_title" };
  if (body.length < 1 || body.length > 4000) return { ok: false, status: 400, error: "bad_body" };
  const aud = (i.audience ?? {}) as Audience;
  if (!["all", "roles", "teams", "users"].includes(aud.mode)) return { ok: false, status: 400, error: "bad_audience" };
  let expires: string | null = null;
  if (i.expiresAt != null && i.expiresAt !== "") {
    const t = new Date(String(i.expiresAt)); if (Number.isNaN(t.getTime())) return { ok: false, status: 400, error: "bad_expiry" };
    if (t.getTime() <= Date.now()) return { ok: false, status: 400, error: "expiry_past" };
    expires = t.toISOString();
  }
  const ids = [...new Set(resolveAudience(aud))];
  if (!ids.length) return { ok: false, status: 400, error: "no_recipients" };
  const clean: Audience = { mode: aud.mode, userIds: aud.mode === "users" ? ids : undefined, roles: aud.mode === "roles" ? (aud.roles ?? []).map(String) : undefined, teamIds: aud.mode === "teams" ? (aud.teamIds ?? []).map(Number) : undefined };
  const id = execute("INSERT INTO announcements(title,body,audience_json,expires_at,created_by_user_id,created_at) VALUES(?,?,?,?,?,?)", [title, body, JSON.stringify(clean), expires, actorId, new Date().toISOString()]);
  for (const uid of ids) execute("INSERT OR IGNORE INTO announcement_recipients(announcement_id,user_id) VALUES(?,?)", [id, uid]);
  return { ok: true, value: { id, recipients: ids.length } };
}

export function listAnnouncements(): any[] {
  ensureNewsSchema();
  return queryRows<any>(
    `SELECT a.id,a.title,a.body,a.audience_json,a.expires_at,a.created_at,a.withdrawn_at,
       (SELECT COALESCE(NULLIF(full_name,''),username) FROM users WHERE id=a.created_by_user_id) from_name,
       (SELECT COUNT(*) FROM announcement_recipients r WHERE r.announcement_id=a.id) total,
       (SELECT COUNT(*) FROM announcement_recipients r WHERE r.announcement_id=a.id AND r.acked_at IS NOT NULL) acked
     FROM announcements a ORDER BY a.id DESC LIMIT 200`).map((a) => ({
    id: a.id, title: a.title, body: a.body, audience: JSON.parse(a.audience_json), expiresAt: a.expires_at, createdAt: a.created_at, withdrawnAt: a.withdrawn_at,
    fromName: a.from_name, total: a.total, acked: a.acked, expired: !!a.expires_at && a.expires_at <= new Date().toISOString() }));
}
export function announcementRecipients(id: number): Array<{ userId: number; name: string; roleName: string; ackedAt: string | null }> | null {
  ensureNewsSchema();
  if (!queryRow("SELECT 1 x FROM announcements WHERE id=?", [id])) return null;
  const roleName = new Map(queryRows<{ slug: string; name: string }>("SELECT slug,name FROM app_roles").map((r) => [r.slug, r.name]));
  return queryRows<any>(`SELECT r.user_id, COALESCE(NULLIF(u.full_name,''),u.username) name, u.role, r.acked_at FROM announcement_recipients r JOIN users u ON u.id=r.user_id WHERE r.announcement_id=? ORDER BY (r.acked_at IS NULL) DESC, name`, [id])
    .map((r) => ({ userId: r.user_id, name: r.name, roleName: roleName.get(r.role) ?? r.role, ackedAt: r.acked_at }));
}
export function withdrawAnnouncement(id: number, actorId: number): boolean {
  ensureNewsSchema();
  const r = queryRow<{ withdrawn_at: string | null }>("SELECT withdrawn_at FROM announcements WHERE id=?", [id]); if (!r) return false;
  if (!r.withdrawn_at) execute("UPDATE announcements SET withdrawn_at=?, withdrawn_by_user_id=? WHERE id=?", [new Date().toISOString(), actorId, id]);
  return true;
}
