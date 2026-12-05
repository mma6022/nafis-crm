/**
 * Helpers for «مدیریت فروش» → «دسترسی کارشناس‌ها» (smc_settings section='access').
 * View: applies `team` / `all` read/list/search/open grants on top of assigned scope
 * while flag.sales_manager_console_v1 = '1'. Flag OFF → view helpers return { kind: "none" }.
 * Write (t997): customers_write / loan_files_write = none | own | team | all, default "own"
 * when missing (backward compatible), always capped by the view level. User 29 is never widened.
 */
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

type AccessPolicy = { customers?: string; loan_files?: string; customers_write?: string; loan_files_write?: string };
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

/* ---------------- t997 write scope ---------------- */
export type SmcWriteLevel = "none" | "own" | "team" | "all";
export type CustomerFileAccess = { canView: boolean; canEdit: boolean; access: "own" | "view" | "edit" | null; isOwner: boolean };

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

/**
 * Tri-state write decision (t997). Backward compatible on purpose:
 *  - false only when the manager set «فقط مشاهده» (write = none): every customer/file write is closed for this expert;
 *  - true only when the grant WIDENS today's rule (write = team on a teammate's customer, write = all on anyone's);
 *  - null in every other case (flag off, not a console expert, write = own, or an owner outside the grant):
 *    callers keep today's checks exactly (own customer, Bale view-as delegation, incoming-call rules, registrar, …).
 */
function writeDecision(u: ScopeActor, write: SmcWriteLevel, ownerId: number | null, me: TeamExpert): boolean | null {
  if (write === "none") return false;
  if (write === "own") return null;
  if (ownerId == null) return write === "all" ? true : null;
  if (write === "all") return true;
  const teams = readSmcDoc<TeamsPayload>("teams");
  const experts = Array.isArray(teams?.experts) ? teams!.experts : readFallbackTeams();
  return teamIdsFor(u, me, experts).has(Number(ownerId)) ? true : null;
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
  if (write === "none") return false;
  const owner = ownerOfCustomer(customerId);
  if (owner === undefined) return null;
  return writeDecision(u, write, owner, ctx.expert);
}

export function smcCanEditLoanFile(u: ScopeActor | null | undefined, applicationId: number): boolean | null {
  const ctx = expertPolicy(u);
  if (!ctx || !u) return null;
  const write = smcWriteLevel(u, "loan_files");
  if (write == null) return null;
  if (write === "none") return false;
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
  return writeDecision(u, write, row.salesperson_id == null ? null : Number(row.salesperson_id), ctx.expert);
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
  const none: CustomerFileAccess = { canView: false, canEdit: false, access: null, isOwner: false };
  if (!u || !u.id) return none;
  const owner = ownerOfCustomer(customerId);
  if (owner === undefined) return none;
  const isOwner = u.salespersonId != null && owner != null && Number(owner) === Number(u.salespersonId);
  const isAdminLike = u.role === "admin" || u.role === "sales_manager" || u.salesManager === true || u.baseRole === "sales_manager";
  if (isAdminLike) return { canView: true, canEdit: true, access: "edit", isOwner };
  const edit = smcCanEditCustomer(u, customerId, resource);
  const delegated = !isOwner && owner != null && (() => { try { return bvaSalespersonIds(u).map(Number).includes(Number(owner)); } catch { return false; } })();
  const canEdit = edit === true ? true : edit === false ? false : (isOwner || delegated || u.customerScope === "all");
  return { canView: true, canEdit, access: canEdit ? (isOwner ? "own" : "edit") : "view", isOwner };
}
