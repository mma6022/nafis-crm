/**
 * Helpers for «مدیریت فروش» → «دسترسی کارشناس‌ها» (smc_settings section='access').
 * View: applies `team` / `all` read/list/search/open grants on top of assigned scope
 * while flag.sales_manager_console_v1 = '1'. Flag OFF → view helpers return { kind: "none" }.
 * Write (t997): customers_write / loan_files_write = none | own | team | all, default "own"
 * when missing (backward compatible), always capped by the view level. User 29 is never widened.
 * t1068: on top of the write REACH, a per-expert, per-resource ACCESS LEVEL on cases the expert does not own:
 * customers_level / loan_files_level = read | write | edit (read = see only; write = add entries: notes, call logs, reminders, messages;
 * edit = also change fields / stage / documents). Missing level = legacy grant → «edit» when the reach is team|all (exactly today's behaviour), else read.
 * Every request is classified write-class vs edit-class (smcNeedFor); anything not listed as write-class needs «edit» (fail closed).
 */
import { AsyncLocalStorage } from "node:async_hooks";
import type { AuthUser } from "./auth";
import { bvaSalespersonIds } from "./bale-view-as";
import { queryRow, queryRows } from "./crm-db";
import { isSalesManagerUser } from "./sales-manager";

export const SMC_SCOPE_FLAG = "flag.sales_manager_console_v1";
export const SMC_SCOPE_NEVER_USER = 29;
export type SmcResource = "customers" | "loan_files";
export type SmcScope =
  | { kind: "none" }
  | { kind: "team"; salespersonIds: Set<number> }
  | { kind: "all" };

export type ScopeActor = Pick<AuthUser, "id" | "role" | "salespersonId" | "customerScope"> & {
  salesManager?: boolean;
  baseRole?: string;
};

type AccessPolicy = {
  customers?: string; loan_files?: string; customers_write?: string; loan_files_write?: string;
  customers_level?: string; loan_files_level?: string;
  /** t1163: separate per-action ticks on customers the expert may SEE but does not own (see SMC_ACTIONS). */
  actions?: Record<string, unknown>;
};
type TeamExpert = { id: string; userId: number | null; salespersonId: number | null; teamId: string | null };
type TeamsPayload = { experts?: TeamExpert[] };
type AccessPayload = { policies?: Record<string, AccessPolicy> };

function smcFlagEnabled(): boolean {
  try {
    return queryRow<{ value: string }>("SELECT value FROM call_queue_settings WHERE key=?", [SMC_SCOPE_FLAG])?.value === "1";
  } catch {
    return false;
  }
}

let smcTableSeen = false; // perf t1019: once the table exists it stays; sqlite_master is unindexed and this ran per request
function readSmcDoc<T>(section: string): T | null {
  try {
    if (!smcTableSeen) {
      if (!queryRow("SELECT 1 x FROM sqlite_master WHERE type='table' AND name='smc_settings'")) return null;
      smcTableSeen = true;
    }
    const r = queryRow<{ payload_json: string }>("SELECT payload_json FROM smc_settings WHERE section=?", [section]);
    if (!r) return null;
    return JSON.parse(r.payload_json) as T;
  } catch {
    return null;
  }
}

function readFallbackTeams(): TeamExpert[] {
  try {
    const rows = queryRows<{ user_id: number; salesperson_id: number | null; team_id: number | null }>(
      `SELECT u.id AS user_id, u.salesperson_id, m.team_id
       FROM users u
       LEFT JOIN sales_team_members m ON m.salesperson_id = u.salesperson_id
       WHERE u.active = 1 AND u.role = 'salesperson' AND u.id <> ?`,
      [SMC_SCOPE_NEVER_USER],
    );
    return rows.map((r) => ({
      id: r.salesperson_id != null ? `e${r.salesperson_id}` : `u${r.user_id}`,
      userId: Number(r.user_id),
      salespersonId: r.salesperson_id == null ? null : Number(r.salesperson_id),
      teamId: r.team_id == null ? null : `t${r.team_id}`,
    }));
  } catch {
    return [];
  }
}

export function smcAccessScope(u: ScopeActor | null | undefined, resource: SmcResource): SmcScope {
  if (!u || !u.id || Number(u.id) === SMC_SCOPE_NEVER_USER) return { kind: "none" };
  if (u.role !== "salesperson" || (u.customerScope != null && u.customerScope !== "assigned") || isSalesManagerUser(u)) return { kind: "none" };
  if (!smcFlagEnabled()) return { kind: "none" };
  const access = readSmcDoc<AccessPayload>("access");
  if (!access?.policies) return { kind: "none" };
  const teams = readSmcDoc<TeamsPayload>("teams");
  const experts = Array.isArray(teams?.experts) ? teams!.experts : readFallbackTeams();
  const me = experts.find((e) => e.userId != null && Number(e.userId) === Number(u.id));
  if (!me) return { kind: "none" };
  const level = access.policies[me.id]?.[resource] ?? "own";
  if (level === "all") return { kind: "all" };
  if (level === "team") {
    const ids = new Set<number>();
    if (u.salespersonId != null && Number.isSafeInteger(Number(u.salespersonId)) && Number(u.salespersonId) > 0) {
      ids.add(Number(u.salespersonId));
    }
    if (me.teamId) {
      for (const x of experts) {
        const sp = Number(x.salespersonId);
        if (x.teamId === me.teamId && Number.isSafeInteger(sp) && sp > 0) ids.add(sp);
      }
    }
    return { kind: "team", salespersonIds: ids };
  }
  return { kind: "none" };
}

export function smcCanViewSalesperson(
  u: ScopeActor | null | undefined,
  salespersonId: number | null | undefined,
  resource: SmcResource = "customers",
): boolean {
  const sc = smcAccessScope(u, resource);
  if (sc.kind === "all") return true;
  if (sc.kind === "team") return salespersonId != null && sc.salespersonIds.has(Number(salespersonId));
  return false;
}

export function smcCanViewCustomer(
  u: ScopeActor | null | undefined,
  customerId: number,
  resource: SmcResource = "customers",
): boolean {
  const sc = smcAccessScope(u, resource);
  if (sc.kind === "none") return false;
  const row = queryRow<{ salesperson_id: number | null }>(
    "SELECT salesperson_id FROM customers WHERE id=? AND merged_into_customer_id IS NULL",
    [customerId],
  );
  if (!row) return false;
  if (sc.kind === "all") return true;
  return row.salesperson_id != null && sc.salespersonIds.has(Number(row.salesperson_id));
}

export function smcCanViewLoanFile(u: ScopeActor | null | undefined, applicationId: number): boolean {
  const sc = smcAccessScope(u, "loan_files");
  if (sc.kind === "none") return false;
  const row = queryRow<{ salesperson_id: number | null }>(
    `SELECT current_customer.salesperson_id
     FROM loan_applications a
     JOIN customers c ON c.id = a.customer_id
     LEFT JOIN customer_merge_audit merge_audit ON merge_audit.source_customer_id = c.id AND merge_audit.survivor_customer_id = c.merged_into_customer_id
     JOIN customers current_customer ON current_customer.id = CASE WHEN c.merged_into_customer_id IS NULL THEN c.id ELSE merge_audit.survivor_customer_id END AND current_customer.merged_into_customer_id IS NULL
     WHERE a.id = ? AND a.deleted_at IS NULL`,
    [applicationId],
  );
  if (!row) return false;
  if (sc.kind === "all") return true;
  return row.salesperson_id != null && sc.salespersonIds.has(Number(row.salesperson_id));
}

/**
 * Returns null when smc access does NOT widen (own / locked / flag OFF).
 * When widened (`team` or `all`), returns `{ kind, sql, params }` starting with ` AND ...` (or `""` for `all`).
 * Optionally unions extra salesperson ids (e.g. `bvaSalespersonIds(u)`).
 */
export function smcAssignedOwnerClause(
  u: ScopeActor | null | undefined,
  column: string,
  resource: SmcResource = "customers",
  includeBva = false,
): { kind: "team" | "all"; sql: string; params: number[]; salespersonIds: number[] | null } | null {
  const sc = smcAccessScope(u, resource);
  if (sc.kind === "none") return null;
  if (sc.kind === "all") return { kind: "all", sql: "", params: [], salespersonIds: null };
  const extra = includeBva && u ? bvaSalespersonIds(u) : [];
  const ids = [...new Set([...sc.salespersonIds, ...extra])].filter((n) => Number.isSafeInteger(n) && n > 0);
  if (!ids.length) return { kind: "team", sql: " AND 1=0", params: [], salespersonIds: [] };
  return {
    kind: "team",
    sql: ids.length === 1 ? ` AND ${column} = ?` : ` AND ${column} IN (${ids.map(() => "?").join(",")})`,
    params: ids,
    salespersonIds: ids,
  };
}


/* ---------------- t1068 access levels (read | write | edit) ---------------- */
export type SmcAccessLevel = "read" | "write" | "edit";
export const SMC_ACCESS_LEVELS: SmcAccessLevel[] = ["read", "write", "edit"];
const LEVEL_RANK: Record<SmcAccessLevel, number> = { read: 0, write: 1, edit: 2 };
export const isAccessLevel = (v: unknown): v is SmcAccessLevel => v === "read" || v === "write" || v === "edit";
/**
 * Level that applies to cases the expert does not own. Only meaningful while the write REACH covers others (team | all);
 * reach none|own is always «read» for others. A missing/invalid stored level on a team|all reach is a LEGACY grant made before levels existed;
 * those behaved as full edit, so they stay «edit» (nothing changes for anyone on release day).
 */
export function effectiveAccessLevel(reach: SmcWriteLevel, raw: unknown): SmcAccessLevel {
  if (reach !== "team" && reach !== "all") return "read";
  return isAccessLevel(raw) ? raw : "edit";
}
export const accessLevelAtLeast = (have: SmcAccessLevel, need: SmcAccessLevel): boolean => LEVEL_RANK[have] >= LEVEL_RANK[need];

/** What the request in flight needs on a teammate's case. Set per request by smcAccessLevelClassifier; no store → «edit» (fail closed). */
const needStore = new AsyncLocalStorage<{ need: SmcAccessLevel }>();
export const smcRunWithNeed = <T>(need: SmcAccessLevel, fn: () => T): T => needStore.run({ need }, fn);
export const smcCurrentNeed = (): SmcAccessLevel => needStore.getStore()?.need ?? "edit";

/**
 * Write-class requests = «add an entry» (a note, a call log / call report, a reminder, a Bale/SMS message, a tag, an AI-consult message).
 * They are satisfied by level «write». Every other non-GET request (PATCH/PUT/DELETE, status, files, documents, loan stages, credit, wallet…) is edit-class.
 */
const WRITE_CLASS: { method: string; re: RegExp }[] = [
  { method: "POST", re: /^\/(calls|voip\/calls|voip\/click-to-call)$/ },
  { method: "POST", re: /^\/calls\/\d+\/report$/ },
  { method: "POST", re: /^\/voip\/after-call\/\d+\/report$/ },
  { method: "POST", re: /^\/reminders$/ },
  { method: "PATCH", re: /^\/reminders$/ },
  { method: "POST", re: /^\/daily-customer-inline\/customers\/\d+\/notes$/ },
  { method: "POST", re: /^\/daily-customer-inline\/inbounds\/\d+\/note$/ },
  { method: "POST", re: /^\/lead-annotator\/customers\/\d+\/notes$/ },
  { method: "POST", re: /^\/consult-tags\/customers\/\d+\/tags$/ },
  { method: "POST", re: /^\/consultation-ai\/(conversations|conversations\/\d+\/messages)$/ },
  { method: "POST", re: /^\/social-hub\/customers\/\d+\/send$/ },
  { method: "POST", re: /^\/loan-applications\/\d+\/notes$/ },
];
export function smcNeedFor(method: string, path: string): SmcAccessLevel | null {
  const m = method.toUpperCase();
  if (m === "GET" || m === "HEAD" || m === "OPTIONS") return null;
  const p = path.replace(/\/+$/, "") || "/";
  return WRITE_CLASS.some((w) => w.method === m && w.re.test(p)) ? "write" : "edit";
}

/* ---------------- t997 write scope ---------------- */
export type SmcWriteLevel = "none" | "own" | "team" | "all";
/** canEdit = the expert may do at least write-class actions here (notes, calls, reminders, messages); `level` = what they may do on a case they do not own;
 *  canEditFields = may also change fields / stage / documents. Owners, admins and the sales manager: level "edit". */
export type CustomerFileAccess = { canView: boolean; canEdit: boolean; access: "own" | "view" | "edit" | null; isOwner: boolean; level: SmcAccessLevel | null; canEditFields: boolean; ticks?: string[] };

const WRITE_RANK: Record<string, number> = { none: 0, own: 1, team: 2, all: 3 };

export function capWriteLevel(view: string | undefined, write: string | null | undefined): SmcWriteLevel {
  const v = view === "locked" || view === "own" || view === "team" || view === "all" ? view : "own";
  const requested: SmcWriteLevel = write === "none" || write === "own" || write === "team" || write === "all" ? write : "own";
  const max: SmcWriteLevel = v === "locked" ? "own" : v;
  if (requested === "none") return "none";
  return (WRITE_RANK[requested] ?? 1) <= (WRITE_RANK[max] ?? 1) ? requested : max;
}

function expertPolicy(u: ScopeActor | null | undefined): { view: AccessPolicy; expert: TeamExpert } | null {
  if (!u || !u.id || Number(u.id) === SMC_SCOPE_NEVER_USER) return null;
  if (u.role !== "salesperson" || (u.customerScope != null && u.customerScope !== "assigned") || isSalesManagerUser(u)) return null;
  if (!smcFlagEnabled()) return null;
  const access = readSmcDoc<AccessPayload>("access");
  if (!access?.policies) return null;
  const teams = readSmcDoc<TeamsPayload>("teams");
  const experts = Array.isArray(teams?.experts) ? teams!.experts : readFallbackTeams();
  const me = experts.find((e) => e.userId != null && Number(e.userId) === Number(u.id));
  if (!me) return null;
  const pol = access.policies[me.id] ?? {};
  return { view: pol, expert: me };
}

function teamIdsFor(u: ScopeActor, me: TeamExpert, experts: TeamExpert[]): Set<number> {
  const ids = new Set<number>();
  if (u.salespersonId != null && Number.isSafeInteger(Number(u.salespersonId)) && Number(u.salespersonId) > 0) ids.add(Number(u.salespersonId));
  if (me.teamId) {
    for (const x of experts) {
      const sp = Number(x.salespersonId);
      if (x.teamId === me.teamId && Number.isSafeInteger(sp) && sp > 0) ids.add(sp);
    }
  }
  return ids;
}

/**
 * Effective write level for an expert while the console flag is ON.
 * null = helper does not apply (flag off / not an expert) — callers keep today's own-only writes.
 * "none" = view-only even on the expert's own customers.
 */
export function smcWriteLevel(u: ScopeActor | null | undefined, resource: SmcResource = "customers"): SmcWriteLevel | null {
  const ctx = expertPolicy(u);
  if (!ctx) return null;
  const view = ctx.view[resource] ?? "own";
  const writeKey = resource === "customers" ? "customers_write" : "loan_files_write";
  return capWriteLevel(view, ctx.view[writeKey]);
}

function ownerOfCustomer(customerId: number): number | null | undefined {
  const row = queryRow<{ salesperson_id: number | null }>(
    "SELECT salesperson_id FROM customers WHERE id=? AND merged_into_customer_id IS NULL",
    [customerId],
  );
  if (!row) return undefined;
  return row.salesperson_id == null ? null : Number(row.salesperson_id);
}

/** Effective level (read | write | edit) the manager gave this expert on OTHER people's cases for the resource. null = helper does not apply. */
export function smcAccessLevel(u: ScopeActor | null | undefined, resource: SmcResource = "customers"): SmcAccessLevel | null {
  const ctx = expertPolicy(u);
  if (!ctx) return null;
  const reach = smcWriteLevel(u, resource);
  if (reach == null) return null;
  return effectiveAccessLevel(reach, ctx.view[resource === "customers" ? "customers_level" : "loan_files_level"]);
}

/** Does the write REACH (team | all) cover a case owned by `ownerId`? Own cases are not «covered» (the expert's own rules apply). */
function reachCovers(u: ScopeActor, write: SmcWriteLevel, ownerId: number | null, me: TeamExpert): boolean {
  if (write !== "team" && write !== "all") return false;
  if (ownerId == null) return write === "all";
  if (write === "all") return true;
  const teams = readSmcDoc<TeamsPayload>("teams");
  const experts = Array.isArray(teams?.experts) ? teams!.experts : readFallbackTeams();
  return teamIdsFor(u, me, experts).has(Number(ownerId));
}

/**
 * Tri-state write decision (t997, levels t1068). Backward compatible on purpose:
 *  - false only when the manager set «فقط مشاهده» (write = none): every customer/file write is closed for this expert;
 *  - true only when the grant WIDENS today's rule (reach covers the owner AND the expert's level satisfies what this request needs:
 *    write-class = «write» or «edit», everything else = «edit»);
 *  - null in every other case (flag off, not a console expert, reach = own, an owner outside the reach, or a level too low for this request):
 *    callers keep today's checks exactly (own customer, Bale view-as delegation, incoming-call rules, registrar, …).
 */
function writeDecision(u: ScopeActor, write: SmcWriteLevel, ownerId: number | null, me: TeamExpert, level: SmcAccessLevel): boolean | null {
  if (write === "none") return false;
  if (write === "own") return null;
  if (!reachCovers(u, write, ownerId, me)) return null;
  return accessLevelAtLeast(level, smcCurrentNeed()) ? true : null;
}

/**
 * For the 403 guard: the grant COVERS this case (view + write reach) but the level is too low for what the request needs.
 * Returns the facts for the message, or null when the guard has nothing to say (own case, not covered, level is enough, no policy).
 */
export function smcLevelShortfall(
  u: ScopeActor | null | undefined,
  target: { customerId: number } | { applicationId: number },
  resource: SmcResource,
  need: SmcAccessLevel,
): { level: SmcAccessLevel; need: SmcAccessLevel } | null {
  const ctx = expertPolicy(u);
  if (!ctx || !u) return null;
  const reach = smcWriteLevel(u, resource);
  if (reach == null || (reach !== "team" && reach !== "all")) return null;
  let owner: number | null | undefined;
  if ("customerId" in target) owner = ownerOfCustomer(target.customerId);
  else {
    const row = queryRow<{ salesperson_id: number | null }>(
      `SELECT current_customer.salesperson_id
       FROM loan_applications a
       JOIN customers c ON c.id = a.customer_id
       LEFT JOIN customer_merge_audit merge_audit ON merge_audit.source_customer_id = c.id AND merge_audit.survivor_customer_id = c.merged_into_customer_id
       JOIN customers current_customer ON current_customer.id = CASE WHEN c.merged_into_customer_id IS NULL THEN c.id ELSE merge_audit.survivor_customer_id END AND current_customer.merged_into_customer_id IS NULL
       WHERE a.id = ? AND a.deleted_at IS NULL`,
      [target.applicationId],
    );
    owner = row ? (row.salesperson_id == null ? null : Number(row.salesperson_id)) : undefined;
  }
  if (owner === undefined) return null;
  if (owner != null && u.salespersonId != null && Number(owner) === Number(u.salespersonId)) return null; // own case: the levels only govern other people's cases
  if (!reachCovers(u, reach, owner, ctx.expert)) return null;
  const level = effectiveAccessLevel(reach, ctx.view[resource === "customers" ? "customers_level" : "loan_files_level"]);
  return accessLevelAtLeast(level, need) ? null : { level, need };
}

/**
 * true = granted write widens access; false = view-only («فقط مشاهده»); null = keep today's own-only write check.
 */
export function smcCanEditCustomer(
  u: ScopeActor | null | undefined,
  customerId: number,
  resource: SmcResource = "customers",
): boolean | null {
  const ctx = expertPolicy(u);
  if (!ctx || !u) return null;
  const write = smcWriteLevel(u, resource);
  if (write == null) return null;
  if (write === "none") return smcTicksCoverCustomer(u, customerId, smcCurrentActions()) ? true : false;
  const owner = ownerOfCustomer(customerId);
  if (owner === undefined) return null;
  const base = writeDecision(u, write, owner, ctx.expert, smcAccessLevel(u, resource) ?? "read");
  if (base !== true && smcTicksCoverCustomer(u, customerId, smcCurrentActions())) return true; // t1163: the manager ticked exactly this action
  return base;
}

export function smcCanEditLoanFile(u: ScopeActor | null | undefined, applicationId: number): boolean | null {
  const ctx = expertPolicy(u);
  if (!ctx || !u) return null;
  const write = smcWriteLevel(u, "loan_files");
  if (write == null) return null;
  if (write === "none") return smcTicksCoverApplication(u, applicationId, smcCurrentActions()) ? true : false;
  const row = queryRow<{ salesperson_id: number | null }>(
    `SELECT current_customer.salesperson_id
     FROM loan_applications a
     JOIN customers c ON c.id = a.customer_id
     LEFT JOIN customer_merge_audit merge_audit ON merge_audit.source_customer_id = c.id AND merge_audit.survivor_customer_id = c.merged_into_customer_id
     JOIN customers current_customer ON current_customer.id = CASE WHEN c.merged_into_customer_id IS NULL THEN c.id ELSE merge_audit.survivor_customer_id END AND current_customer.merged_into_customer_id IS NULL
     WHERE a.id = ? AND a.deleted_at IS NULL`,
    [applicationId],
  );
  if (!row) return null;
  const base = writeDecision(u, write, row.salesperson_id == null ? null : Number(row.salesperson_id), ctx.expert, smcAccessLevel(u, "loan_files") ?? "read");
  if (base !== true && smcTicksCoverApplication(u, applicationId, smcCurrentActions())) return true; // t1163
  return base;
}

/**
 * Display hint for the customer / file pages («فقط مشاهده» badge, hidden write controls). The server re-checks every write.
 * canEdit = admin-like, or a widening grant, or (no explicit view-only) the customer is the expert's own / the user has «همه» role scope.
 */
export function customerFileAccess(
  u: (ScopeActor & { permissions?: string[] }) | null | undefined,
  customerId: number,
  resource: SmcResource = "customers",
): CustomerFileAccess {
  const none: CustomerFileAccess = { canView: false, canEdit: false, access: null, isOwner: false, level: null, canEditFields: false };
  if (!u || !u.id) return none;
  const owner = ownerOfCustomer(customerId);
  if (owner === undefined) return none;
  const isOwner = u.salespersonId != null && owner != null && Number(owner) === Number(u.salespersonId);
  const isAdminLike = u.role === "admin" || u.role === "sales_manager" || u.salesManager === true || u.baseRole === "sales_manager";
  if (isAdminLike) return { canView: true, canEdit: true, access: "edit", isOwner, level: "edit", canEditFields: true };
  const edit = smcRunWithNeed("write", () => smcCanEditCustomer(u, customerId, resource));
  const fieldsOk = smcRunWithNeed("edit", () => smcCanEditCustomer(u, customerId, resource));
  const delegated = !isOwner && owner != null && (() => { try { return bvaSalespersonIds(u).map(Number).includes(Number(owner)); } catch { return false; } })();
  const canEdit = edit === true ? true : edit === false ? false : (isOwner || delegated || u.customerScope === "all");
  const viaGrant = edit === true; // the manager's grant (not ownership / delegation) is what opens this case
  const level: SmcAccessLevel | null = isOwner || delegated || u.customerScope === "all" ? "edit" : viaGrant ? (fieldsOk === true ? "edit" : "write") : canEdit ? "edit" : "read";
  // t1163: the manager's per-action ticks on a customer the expert sees but does not own. The server re-checks each action;
  // these only open the matching controls (notes/calls/reminders → write controls, edit_info → field controls).
  const ticks = isOwner ? [] : smcTicksForCustomer(u, customerId);
  const tickWrite = ticks.some((t) => t === "notes_calls" || t === "reminders" || t === "messages");
  const tickFields = ticks.includes("edit_info");
  const canEdit2 = canEdit || tickWrite || tickFields;
  return { canView: true, canEdit: canEdit2, access: canEdit2 ? (isOwner ? "own" : "edit") : "view", isOwner, level, canEditFields: (canEdit && level === "edit") || tickFields, ticks };
}


/* ---------------- t1163 per-action ticks on teammates' customers ----------------
 * Mohammad t1163u: next to «دیدن مشتری‌های هم‌تیمی/همدیگر», separate ticks so an expert can act on a customer they SEE but do not own:
 * stars, priority, edit info, contract, notes & calls, reminders, messages, loan file (register / stages / documents).
 * Stored as policies[expertId].actions = { <key>: true }. Missing / false = off (default for everyone).
 * A tick only ever WIDENS: owners, admins, the sales manager and the existing write reach / level keep exactly today's rights.
 * A tick needs the view grant (customers or loan_files = team|all covering the owner). User 29 is never widened.
 */
export const SMC_ACTIONS = ["stars", "priority", "edit_info", "contract", "notes_calls", "reminders", "messages", "loan_file"] as const;
export type SmcAction = (typeof SMC_ACTIONS)[number];
export const isSmcAction = (v: unknown): v is SmcAction => typeof v === "string" && (SMC_ACTIONS as readonly string[]).includes(v);
export const SMC_ACTION_FA: Record<SmcAction, string> = {
  stars: "ستاره دادن",
  priority: "تعیین اولویت",
  edit_info: "ویرایش اطلاعات مشتری",
  contract: "ارسال قرارداد",
  notes_calls: "یادداشت و ثبت تماس",
  reminders: "یادآور و پیگیری",
  messages: "پیام به مشتری",
  loan_file: "پرونده‌ی تسهیلات (ثبت، مرحله، مدارک)",
};
/** Keeps only known keys set to true; undefined when nothing is ticked (so untouched policies keep their exact shape). */
export function normalizeSmcActions(raw: unknown): Partial<Record<SmcAction, true>> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Partial<Record<SmcAction, true>> = {};
  for (const k of SMC_ACTIONS) if ((raw as Record<string, unknown>)[k] === true) out[k] = true;
  return Object.keys(out).length ? out : undefined;
}

const PATCH_PRIORITY_KEYS = new Set(["priority", "priorityReason", "priority_reason", "reason"]);
/**
 * Which tick(s) a request needs (all of them must be ticked). [] = not a per-customer action a tick can open (stays on today's rules).
 * Reads never need a tick.
 */
export function smcActionsFor(method: string, path: string, body?: unknown): SmcAction[] {
  const m = method.toUpperCase();
  if (m === "GET" || m === "HEAD" || m === "OPTIONS") return [];
  const p = path.replace(/\/+$/, "") || "/";
  const is = (meth: string | string[], re: RegExp) => (Array.isArray(meth) ? meth.includes(m) : meth === m) && re.test(p);
  if (is("POST", /^\/bale-workspace\/chats\/\d+\/stars$/)) return ["stars"];
  if (is("POST", /^\/customers\/\d+\/(upgrade-priority|priority|team-sales\/promote)$/) || is("PATCH", /^\/customers\/\d+\/urgent$/)) return ["priority"];
  if (is("PATCH", /^\/customers\/\d+$/)) {
    const keys = body && typeof body === "object" && !Array.isArray(body) ? Object.keys(body as object) : [];
    const hasPriority = keys.includes("priority");
    const other = keys.some((k) => !PATCH_PRIORITY_KEYS.has(k));
    if (hasPriority && !other) return ["priority"];
    return hasPriority ? ["edit_info", "priority"] : ["edit_info"];
  }
  if (is(["PATCH", "PUT"], /^\/customers\/\d+\/(name|tags|consult-profile)$/) || is("POST", /^\/customers\/\d+\/phones$/) || is("DELETE", /^\/customers\/\d+\/phones\/\d+$/)
    || is("POST", /^\/customers\/\d+\/(team-sales\/first-call\/edit|file-card)$/) || is(["POST", "PUT", "DELETE"], /^\/consult-tags\/customers\/\d+(\/.*)?$/)) return ["edit_info"];
  if (is("POST", /^\/contracts\/(generate|generations\/\d+\/(send|prepare-resend|check-status))$/)) return ["contract"];
  if (is("POST", /^\/(calls|voip\/calls|voip\/click-to-call)$/) || is("POST", /^\/calls\/\d+\/report$/) || is("POST", /^\/voip\/after-call\/\d+\/report$/)
    || is("POST", /^\/daily-customer-inline\/customers\/\d+\/notes$/) || is("POST", /^\/daily-customer-inline\/inbounds\/\d+\/note$/)
    || is("POST", /^\/lead-annotator\/customers\/\d+\/notes$/) || is("POST", /^\/loan-applications\/\d+\/notes$/)
    || is("POST", /^\/consultation-ai\/(conversations|conversations\/\d+\/messages)$/)) return ["notes_calls"];
  if (is(["POST", "PATCH"], /^\/reminders$/)) return ["reminders"];
  if (is("POST", /^\/social-hub\/customers\/\d+\/send$/)) return ["messages"];
  if (is("POST", /^\/loan-applications$/) || is(["POST", "PATCH", "PUT", "DELETE"], /^\/loan-applications\/\d+(\/.*)?$/) || is(["POST", "PATCH", "PUT", "DELETE"], /^\/loan-request-drafts(\/.*)?$/)
    || is("POST", /^\/customers\/\d+\/identity-documents$/)) return ["loan_file"];
  return [];
}

const actionStore = new AsyncLocalStorage<{ actions: SmcAction[] }>();
export const smcRunWithActions = <T>(actions: SmcAction[], fn: () => T): T => actionStore.run({ actions }, fn);
export const smcCurrentActions = (): SmcAction[] => actionStore.getStore()?.actions ?? [];

/** The expert's ticks (empty when the helper does not apply: flag off, not a console expert, admin, sales manager, user 29). */
export function smcTicks(u: ScopeActor | null | undefined): SmcAction[] {
  const ctx = expertPolicy(u);
  if (!ctx) return [];
  const t = normalizeSmcActions(ctx.view.actions);
  return t ? SMC_ACTIONS.filter((k) => t[k]) : [];
}

/** true = every action in the list is ticked AND the expert may SEE this customer AND does not own it. */
export function smcTicksCoverCustomer(u: ScopeActor | null | undefined, customerId: number, actions: SmcAction[]): boolean {
  if (!u || !actions.length) return false;
  const ticks = smcTicks(u);
  if (!actions.every((a) => ticks.includes(a))) return false;
  const owner = ownerOfCustomer(customerId);
  if (owner === undefined) return false;
  if (owner != null && u.salespersonId != null && Number(owner) === Number(u.salespersonId)) return false; // own customer: the expert's own rules apply
  // r2 (Armita review): a tick works only on customers inside the expert's «نوشتن روی» reach (team|all) of customers or loan files.
  // «نوشتن روی» = «فقط خودش» (shown as level «فقط خواندن») or «هیچ‌کدام» → ticks do nothing; the UI dims them.
  if (!smcWriteReachCoversOwner(u, owner)) return false;
  return smcCanViewCustomer(u, customerId, "customers") || smcCanViewCustomer(u, customerId, "loan_files");
}
/** r2: is `ownerId` inside the expert's write reach (team|all) for customers or loan_files? */
export function smcWriteReachCoversOwner(u: ScopeActor | null | undefined, ownerId: number | null): boolean {
  const ctx = expertPolicy(u);
  if (!ctx || !u) return false;
  for (const res of ["customers", "loan_files"] as SmcResource[]) {
    const w = smcWriteLevel(u, res);
    if (w != null && reachCovers(u, w, ownerId, ctx.expert)) return true;
  }
  return false;
}
/** r2 UI/normalize: may this expert's ticks ever apply (write reach covers others on customers or loan_files)? */
export function smcTicksUsable(u: ScopeActor | null | undefined): boolean {
  const cw = smcWriteLevel(u, "customers"), lw = smcWriteLevel(u, "loan_files");
  return cw === "team" || cw === "all" || lw === "team" || lw === "all";
}
export function smcTicksCoverApplication(u: ScopeActor | null | undefined, applicationId: number, actions: SmcAction[]): boolean {
  if (!u || !actions.length) return false;
  const row = queryRow<{ customer_id: number }>(
    "SELECT CASE WHEN c.merged_into_customer_id IS NULL THEN c.id ELSE COALESCE(ma.survivor_customer_id, c.id) END AS customer_id" +
    " FROM loan_applications a JOIN customers c ON c.id = a.customer_id" +
    " LEFT JOIN customer_merge_audit ma ON ma.source_customer_id = c.id AND ma.survivor_customer_id = c.merged_into_customer_id" +
    " WHERE a.id = ? AND a.deleted_at IS NULL",
    [applicationId],
  );
  return !!row && smcTicksCoverCustomer(u, Number(row.customer_id), actions);
}
/** Single-action convenience for handlers whose own check is owner-only (stars, priority upgrade, phones, name). */
export const smcTickAllows = (u: ScopeActor | null | undefined, customerId: number, action: SmcAction): boolean => smcTicksCoverCustomer(u, customerId, [action]);
/** Display hint: the ticks that apply to THIS customer for this viewer ([] for own customers / no view / no ticks). */
export function smcTicksForCustomer(u: ScopeActor | null | undefined, customerId: number): SmcAction[] {
  const ticks = smcTicks(u);
  if (!ticks.length) return [];
  return smcTicksCoverCustomer(u, customerId, [ticks[0]!]) ? ticks : [];
}
