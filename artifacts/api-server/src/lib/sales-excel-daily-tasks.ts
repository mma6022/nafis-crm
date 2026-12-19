/**
 * t1308 «آپلود اکسل مشتریان و ثبت در لیست کارهای روزانه» inside «مدیریت فروش».
 *
 * Feature flag (call_queue_settings, absent / !== '1' = OFF):
 *   flag.sales_excel_daily_tasks_v1
 *     OFF -> GET /sales-excel-tasks/me returns enabled:false; all other routes return 404.
 *     ON  -> Admins always allowed (+ can manage per-user access); any active user with
 *            role permission "sales.excel_daily_tasks" OR a row in sales_excel_task_access
 *            can upload Excel, edit assigned plan/customer experts, and add selected customers
 *            to today's (Asia/Tehran) daily task list (dp_plans + dp_items).
 *
 * Safety:
 *   - Additive schema only (CREATE TABLE IF NOT EXISTS).
 *   - Never touches team_sales_config or notification_settings.
 *   - 0900 / 0990 Iranian mobile numbers are valid and accepted.
 */
import path from "node:path";
import type { AuthUser } from "./auth";
import { crmDb, execute, executeChanges, queryRow, queryRows, runTransaction } from "./crm-db";
import { parseCsv, parseXlsx } from "./bale-broadcast";
import { dpToday, ensureDailyPlanSchema } from "./daily-plan";

export const SED_FLAG = "flag.sales_excel_daily_tasks_v1";
export const SED_PERM = "sales.excel_daily_tasks";
export const SED_LIMITS = { maxBytes: 5 * 1024 * 1024, maxRows: 2000 } as const;
const SMC_NEVER_USER = 29;
const TZ = "Asia/Tehran";

export class SedError extends Error {
  status: number;
  code: string;
  fa: string;
  constructor(status: number, code: string, fa: string) {
    super(fa);
    this.status = status;
    this.code = code;
    this.fa = fa;
  }
}

/* ---------------- flag & schema ---------------- */
export function sedFlagOn(): boolean {
  try {
    const row = queryRow<{ value: string }>("SELECT value FROM call_queue_settings WHERE key=?", [SED_FLAG]);
    return row?.value === "1";
  } catch {
    return false;
  }
}

let schemaReady = false;
export function ensureSalesExcelSchema(): void {
  if (schemaReady) return;
  crmDb.exec(`
    CREATE TABLE IF NOT EXISTS sales_excel_task_access (
      user_id INTEGER PRIMARY KEY,
      granted_by INTEGER NOT NULL,
      granted_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS sales_excel_task_batches (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      uploaded_by INTEGER NOT NULL,
      file_name TEXT NOT NULL,
      plan_id INTEGER,
      total_rows INTEGER NOT NULL,
      matched_rows INTEGER NOT NULL,
      experts_updated INTEGER NOT NULL DEFAULT 0,
      tasks_added INTEGER NOT NULL DEFAULT 0,
      tasks_skipped INTEGER NOT NULL DEFAULT 0,
      note TEXT,
      created_at TEXT NOT NULL
    );
  `);
  schemaReady = true;
}

/* ---------------- access control ---------------- */
export function sedCanManageAccess(u: AuthUser | null | undefined): boolean {
  if (!u || !u.active || Number(u.id) === SMC_NEVER_USER) return false;
  const r = queryRow<{ role: string }>("SELECT role FROM users WHERE id=? AND active=1", [u.id]);
  return r?.role === "admin";
}

export function sedCanUse(u: AuthUser | null | undefined): boolean {
  if (!u || !u.active || Number(u.id) === SMC_NEVER_USER) return false;
  const dbUser = queryRow<{ role: string }>("SELECT role FROM users WHERE id=? AND active=1", [u.id]);
  if (!dbUser) return false;
  if (dbUser.role === "admin") return true;
  const rolePerm = queryRow<{ permission: string }>(
    "SELECT permission FROM role_permissions WHERE role_slug=? AND permission=?",
    [dbUser.role, SED_PERM],
  );
  if (rolePerm) return true;
  ensureSalesExcelSchema();
  const grant = queryRow<{ user_id: number }>("SELECT user_id FROM sales_excel_task_access WHERE user_id=?", [u.id]);
  return Boolean(grant);
}

export interface AccessUserRow {
  id: number;
  username: string;
  fullName: string;
  role: string;
  hasRolePermission: boolean;
  hasDirectGrant: boolean;
  canUse: boolean;
}

export function listAccessUsers(): AccessUserRow[] {
  ensureSalesExcelSchema();
  const users = queryRows<{ id: number; username: string; full_name: string; role: string }>(
    "SELECT id, username, full_name, role FROM users WHERE active=1 AND id<>? AND role<>'admin' ORDER BY full_name, id",
    [SMC_NEVER_USER],
  );
  const rolePerms = new Set(
    queryRows<{ role_slug: string }>("SELECT role_slug FROM role_permissions WHERE permission=?", [SED_PERM]).map((r) => r.role_slug),
  );
  const directGrants = new Set(
    queryRows<{ user_id: number }>("SELECT user_id FROM sales_excel_task_access").map((r) => Number(r.user_id)),
  );
  return users.map((u) => {
    const hasRolePermission = rolePerms.has(u.role);
    const hasDirectGrant = directGrants.has(Number(u.id));
    return {
      id: Number(u.id),
      username: u.username,
      fullName: u.full_name || u.username,
      role: u.role,
      hasRolePermission,
      hasDirectGrant,
      canUse: hasRolePermission || hasDirectGrant,
    };
  });
}

export function setAccessUser(actor: AuthUser, targetUserId: number, granted: boolean): AccessUserRow[] {
  ensureSalesExcelSchema();
  const u = queryRow<{ id: number; role: string }>("SELECT id, role FROM users WHERE id=? AND active=1", [targetUserId]);
  if (!u || Number(u.id) === SMC_NEVER_USER) throw new SedError(404, "user_not_found", "کاربر فعال پیدا نشد.");
  if (u.role === "admin") throw new SedError(400, "admin_always_allowed", "مدیر سیستم همیشه دسترسی دارد.");
  if (granted) {
    execute(
      "INSERT OR REPLACE INTO sales_excel_task_access(user_id, granted_by, granted_at) VALUES(?,?,?)",
      [targetUserId, actor.id, new Date().toISOString()],
    );
  } else {
    executeChanges("DELETE FROM sales_excel_task_access WHERE user_id=?", [targetUserId]);
  }
  return listAccessUsers();
}

/* ---------------- Persian/Arabic normalization & Jalali date ---------------- */
const FA_DIGITS = "۰۱۲۳۴۵۶۷۸۹";
const AR_DIGITS = "٠١٢٣٤٥٦٧٨٩";

export function toLatinDigits(raw: unknown): string {
  return String(raw ?? "")
    .replace(/[۰-۹]/g, (d) => String(FA_DIGITS.indexOf(d)))
    .replace(/[٠-٩]/g, (d) => String(AR_DIGITS.indexOf(d)));
}

export function toPersianDigits(raw: string | number): string {
  return String(raw).replace(/[0-9]/g, (d) => FA_DIGITS[Number(d)]!);
}

/** Natural Persian Jalali date using formatToParts: e.g. «یکشنبه ۲۹ آذر ۱۴۰۵». */
export function formatJalaliNatural(d: Date): string {
  const parts = new Intl.DateTimeFormat("fa-IR-u-ca-persian", {
    timeZone: TZ,
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
  }).formatToParts(d);
  const pick = (t: Intl.DateTimeFormatPartTypes) => parts.find((p) => p.type === t)?.value ?? "";
  return `${pick("weekday")} ${pick("day")} ${pick("month")} ${pick("year")}`.replace(/\s+/g, " ").trim();
}

/** Normalize Iranian mobile numbers. 0900 and 0990 numbers are REAL and valid. */
export function normalizeMobile(raw: unknown): string | null {
  const cleaned = toLatinDigits(raw).replace(/[\s\-()._+\u200c\u200e\u200f]/g, "");
  if (!cleaned) return null;
  let s = cleaned;
  if (s.startsWith("0098")) s = "0" + s.slice(4);
  else if (s.startsWith("98") && s.length === 12) s = "0" + s.slice(2);
  else if (s.startsWith("9") && s.length === 10) s = "0" + s;
  return /^09\d{9}$/.test(s) ? s : null;
}

export function normalizeCrmId(raw: unknown): number | null {
  const cleaned = toLatinDigits(raw).trim().replace(/^#/, "").replace(/[,٬\s]/g, "");
  if (!/^\d{1,9}$/.test(cleaned)) return null;
  const n = Number(cleaned);
  return Number.isSafeInteger(n) && n > 0 ? n : null;
}

function normHeader(h: unknown): string {
  return toLatinDigits(h)
    .replace(/ي/g, "ی")
    .replace(/ك/g, "ک")
    .replace(/[\u200c\s_\-]+/g, " ")
    .trim()
    .toLowerCase();
}

/* ---------------- SpreadsheetML (.xls XML) fallback ---------------- */
function decodeXml(s: string): string {
  return s
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => String.fromCharCode(parseInt(h, 16)));
}

function parseSpreadsheetXml(text: string): string[][] {
  const rows: string[][] = [];
  for (const rm of text.matchAll(/<Row\b[^>]*>([\s\S]*?)<\/Row>/gi)) {
    const row: string[] = [];
    for (const cm of rm[1].matchAll(/<Cell\b([^>]*)>([\s\S]*?)<\/Cell>/gi)) {
      const idxAttr = cm[1].match(/Index="(\d+)"/i)?.[1];
      const data = cm[2].match(/<Data\b[^>]*>([\s\S]*?)<\/Data>/i)?.[1] ?? "";
      const val = decodeXml(data).trim();
      if (idxAttr) row[Math.max(0, Number(idxAttr) - 1)] = val;
      else row.push(val);
    }
    if (row.some((x) => x)) rows.push(Array.from(row, (x) => x ?? ""));
    if (rows.length > SED_LIMITS.maxRows + 1) break;
  }
  return rows;
}

export async function parseTabularFile(fileName: string, buf: Buffer): Promise<string[][]> {
  if (!buf || !buf.length) throw new SedError(400, "empty_file", "فایل انتخاب‌شده خالی است.");
  if (buf.length > SED_LIMITS.maxBytes) throw new SedError(413, "file_too_large", "حجم فایل نباید بیشتر از ۵ مگابایت باشد.");
  const ext = path.extname(fileName || "").toLowerCase();
  const isZip = buf.length >= 2 && buf[0] === 0x50 && buf[1] === 0x4b; // PK..
  if (ext === ".xlsx" || (isZip && ext !== ".csv")) {
    try {
      return await parseXlsx(buf);
    } catch {
      throw new SedError(400, "bad_xlsx", "فایل اکسل (.xlsx) معتبر نیست یا خوانده نشد.");
    }
  }
  if (ext === ".csv" || ext === ".txt") {
    return parseCsv(buf);
  }
  if (ext === ".xls") {
    // Check for OLE2 binary BIFF (.xls) magic bytes D0 CF 11 E0
    if (buf.length >= 4 && buf[0] === 0xd0 && buf[1] === 0xcf && buf[2] === 0x11 && buf[3] === 0xe0) {
      throw new SedError(400, "legacy_xls", "فرمت قدیمی اکسل (.xls باینری) پشتیبانی نمی‌شود؛ لطفاً فایل را با فرمت .xlsx یا .csv ذخیره و دوباره بارگذاری کنید.");
    }
    const text = buf.toString("utf8");
    if (/<Workbook\b/i.test(text) && /<Row\b/i.test(text)) {
      const xmlRows = parseSpreadsheetXml(text);
      if (xmlRows.length) return xmlRows;
    }
    return parseCsv(buf);
  }
  throw new SedError(400, "unsupported_ext", "فقط فایل‌های اکسل (.xlsx، .xls) و .csv پشتیبانی می‌شوند.");
}

/* ---------------- column auto-detection ---------------- */
export function detectColumns(
  headers: string[],
  sampleRows: string[][],
  override?: { mobileCol?: number | null; crmIdCol?: number | null },
): { mobileCol: number | null; crmIdCol: number | null } {
  let mobileCol: number | null =
    override?.mobileCol !== undefined ? (override.mobileCol != null && override.mobileCol >= 0 && override.mobileCol < headers.length ? override.mobileCol : null) : null;
  let crmIdCol: number | null =
    override?.crmIdCol !== undefined ? (override.crmIdCol != null && override.crmIdCol >= 0 && override.crmIdCol < headers.length ? override.crmIdCol : null) : null;

  if (override?.mobileCol === undefined) {
    for (let i = 0; i < headers.length; i++) {
      const h = normHeader(headers[i]);
      if (/^(شماره موبایل|موبایل|شماره همراه|همراه|شماره تلفن|تلفن|شماره تماس|mobile|phone|cell|tel)$/.test(h) || /(موبایل|همراه|mobile|phone|تلفن)/.test(h)) {
        mobileCol = i;
        break;
      }
    }
  }

  if (override?.crmIdCol === undefined) {
    for (let i = 0; i < headers.length; i++) {
      if (i === mobileCol) continue;
      const h = normHeader(headers[i]);
      if (/^(شناسه|شناسه crm|شناسه مشتری|شناسه سامانه|کد مشتری|کد|crm id|crmid|customer id|id)$/.test(h) || /(شناسه|crm|کد مشتری|customer id)/.test(h)) {
        crmIdCol = i;
        break;
      }
    }
  }

  // Fallback content sniffing if header names were unusual
  const sample = sampleRows.slice(0, 10);
  if (mobileCol === null && override?.mobileCol === undefined && sample.length) {
    let bestIdx: number | null = null;
    let bestHits = 0;
    for (let i = 0; i < headers.length; i++) {
      if (i === crmIdCol) continue;
      let hits = 0;
      for (const r of sample) if (normalizeMobile(r[i])) hits++;
      if (hits > bestHits) { bestHits = hits; bestIdx = i; }
    }
    if (bestIdx !== null && bestHits > 0) mobileCol = bestIdx;
  }

  if (crmIdCol === null && mobileCol === null && override?.crmIdCol === undefined && sample.length) {
    let bestIdx: number | null = null;
    let bestHits = 0;
    for (let i = 0; i < headers.length; i++) {
      let hits = 0;
      for (const r of sample) if (normalizeCrmId(r[i]) && !normalizeMobile(r[i])) hits++;
      if (hits > bestHits) { bestHits = hits; bestIdx = i; }
    }
    if (bestIdx !== null && bestHits > 0) crmIdCol = bestIdx;
  }

  return { mobileCol, crmIdCol };
}

/* ---------------- reference data ---------------- */
export interface ExpertOption {
  id: number;
  name: string;
  userId: number | null;
}

export interface PlanOption {
  id: number;
  name: string;
  bankName: string | null;
}

export function listActiveExperts(): ExpertOption[] {
  const rows = queryRows<{ id: number; name: string; user_id: number | null }>(`
    SELECT s.id, s.name,
      (SELECT u.id FROM users u WHERE u.salesperson_id = s.id AND u.active = 1 ORDER BY u.id LIMIT 1) AS user_id
    FROM salespersons s
    WHERE s.active = 1
    ORDER BY s.name, s.id
  `);
  return rows.map((r) => ({
    id: Number(r.id),
    name: r.name,
    userId: r.user_id == null ? null : Number(r.user_id),
  }));
}

export function listActivePlans(): PlanOption[] {
  const rows = queryRows<{ id: number; name: string; bank_name: string | null }>(
    "SELECT id, name, bank_name FROM loan_plans WHERE active=1 ORDER BY name, id",
  );
  return rows.map((r) => ({
    id: Number(r.id),
    name: r.name,
    bankName: r.bank_name || null,
  }));
}

function tableExists(name: string): boolean {
  return Boolean(queryRow("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?", [name]));
}

/* ---------------- parse & match ---------------- */
export interface MatchedApplication {
  applicationId: number;
  planId: number | null;
  planName: string;
  bankName: string | null;
  stage: string | null;
  status: string | null;
  salespersonIdSnapshot: number | null;
  salespersonNameSnapshot: string | null;
}

export interface ParsedExcelRow {
  rowIndex: number;
  status: "matched" | "unmatched" | "duplicate";
  matchedBy: "crm_id" | "mobile" | null;
  rawMobile: string | null;
  normalizedMobile: string | null;
  rawCrmId: string | null;
  customerId: number | null;
  customerName: string | null;
  customerPhone: string | null;
  currentSalespersonId: number | null;
  currentSalespersonName: string | null;
  activeApplication: MatchedApplication | null;
  applications: MatchedApplication[];
  alreadyInTodayList: boolean;
  excelData: Record<string, string>;
}

export interface ParseExcelResult {
  fileName: string;
  headers: string[];
  detectedColumns: { mobileCol: number | null; crmIdCol: number | null };
  summary: { total: number; matched: number; unmatched: number; duplicate: number };
  rows: ParsedExcelRow[];
  experts: ExpertOption[];
  plans: PlanOption[];
  selectedPlanId: number | null;
  today: string;
  todayFa: string;
}

export async function parseAndMatchExcel(opts: {
  fileName: string;
  buffer: Buffer;
  planId?: number | null;
  mobileCol?: number | null;
  crmIdCol?: number | null;
  now?: Date;
}): Promise<ParseExcelResult> {
  ensureSalesExcelSchema();
  ensureDailyPlanSchema();
  const now = opts.now ?? new Date();
  const today = dpToday(now);
  const todayFa = formatJalaliNatural(now);

  const rawRows = await parseTabularFile(opts.fileName, opts.buffer);
  const nonEmpty = rawRows.filter((r) => r.some((cell) => String(cell ?? "").trim() !== ""));
  if (nonEmpty.length < 2) {
    throw new SedError(400, "no_data_rows", "فایل باید حداقل یک سطر سرستون و یک سطر اطلاعات مشتری داشته باشد.");
  }

  const rawHeaders = nonEmpty[0]!;
  const maxCols = Math.max(rawHeaders.length, ...nonEmpty.slice(1, 25).map((r) => r.length));
  const headers: string[] = [];
  const usedHeaders = new Map<string, number>();
  for (let i = 0; i < maxCols; i++) {
    const base = String(rawHeaders[i] ?? "").trim() || `ستون ${toPersianDigits(i + 1)}`;
    const count = usedHeaders.get(base) ?? 0;
    usedHeaders.set(base, count + 1);
    headers.push(count === 0 ? base : `${base} (${toPersianDigits(count + 1)})`);
  }

  const dataRows = nonEmpty.slice(1, SED_LIMITS.maxRows + 1);
  const detected = detectColumns(headers, dataRows, {
    mobileCol: opts.mobileCol,
    crmIdCol: opts.crmIdCol,
  });

  if (detected.mobileCol === null && detected.crmIdCol === null) {
    throw new SedError(
      400,
      "columns_not_detected",
      "ستون شماره موبایل یا شناسه مشتری در فایل شناسایی نشد. لطفاً نام ستون را «موبایل» یا «شناسه» بگذارید یا ستون را دستی انتخاب کنید.",
    );
  }

  // Build customer lookup maps (active, non-merged customers)
  const customers = queryRows<{
    id: number;
    name: string;
    phone: string | null;
    salesperson_id: number | null;
    salesperson_name: string | null;
  }>(`
    SELECT c.id, c.name, c.phone, c.salesperson_id, s.name AS salesperson_name
    FROM customers c
    LEFT JOIN salespersons s ON s.id = c.salesperson_id
    WHERE c.merged_into_customer_id IS NULL
  `);

  const byId = new Map<number, (typeof customers)[number]>();
  const byMobile = new Map<string, (typeof customers)[number]>();
  for (const c of customers) {
    byId.set(Number(c.id), c);
    const nm = normalizeMobile(c.phone);
    if (nm && !byMobile.has(nm)) byMobile.set(nm, c);
  }

  // Also index secondary customer phones if customer_phones table exists
  if (tableExists("customer_phones")) {
    try {
      const extras = queryRows<{ customer_id: number; phone: string }>("SELECT customer_id, phone FROM customer_phones");
      for (const ex of extras) {
        const cust = byId.get(Number(ex.customer_id));
        if (!cust) continue;
        const nm = normalizeMobile(ex.phone);
        if (nm && !byMobile.has(nm)) byMobile.set(nm, cust);
      }
    } catch { /* ignore optional table shape differences */ }
  }

  // First pass: match rows
  const seenCustomerIds = new Set<number>();
  const matchedCustomerIds = new Set<number>();
  const provisional = dataRows.map((row, idx) => {
    const excelData: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      const val = String(row[c] ?? "").trim();
      if (val !== "") excelData[headers[c]!] = val;
    }

    const rawCrmId = detected.crmIdCol !== null ? String(row[detected.crmIdCol] ?? "").trim() || null : null;
    const rawMobile = detected.mobileCol !== null ? String(row[detected.mobileCol] ?? "").trim() || null : null;
    const crmId = rawCrmId ? normalizeCrmId(rawCrmId) : null;
    const mobile = rawMobile ? normalizeMobile(rawMobile) : null;

    let cust: (typeof customers)[number] | undefined;
    let matchedBy: "crm_id" | "mobile" | null = null;

    if (crmId !== null && byId.has(crmId)) {
      cust = byId.get(crmId);
      matchedBy = "crm_id";
    } else if (mobile !== null && byMobile.has(mobile)) {
      cust = byMobile.get(mobile);
      matchedBy = "mobile";
    }

    let status: "matched" | "unmatched" | "duplicate" = "unmatched";
    if (cust) {
      const cid = Number(cust.id);
      if (seenCustomerIds.has(cid)) {
        status = "duplicate";
      } else {
        status = "matched";
        seenCustomerIds.add(cid);
        matchedCustomerIds.add(cid);
      }
    }

    return { rowIndex: idx + 1, status, matchedBy, rawMobile, normalizedMobile: mobile, rawCrmId, cust, excelData };
  });

  // Load loan_applications for matched customers
  const appsByCustomer = new Map<number, MatchedApplication[]>();
  const todayCustomerSet = new Set<string>(); // "spId:customerId"

  if (matchedCustomerIds.size > 0) {
    const ids = [...matchedCustomerIds];
    // Chunk SQLite IN queries safely (500 per batch)
    for (let i = 0; i < ids.length; i += 500) {
      const chunk = ids.slice(i, i + 500);
      const ph = chunk.map(() => "?").join(",");
      const appRows = queryRows<{
        id: number;
        customer_id: number;
        plan_id: number | null;
        plan_name: string | null;
        bank_name: string | null;
        stage: string | null;
        status: string | null;
        salesperson_id_snapshot: number | null;
        salesperson_name_snapshot: string | null;
      }>(`
        SELECT a.id, a.customer_id,
          COALESCE(a.plan_id, CASE WHEN json_valid(a.plan_ids) THEN CAST(json_extract(a.plan_ids,'$[0]') AS INTEGER) ELSE CAST(a.plan_ids AS INTEGER) END) AS plan_id,
          p.name AS plan_name, p.bank_name, a.stage, a.status,
          a.salesperson_id_snapshot, a.salesperson_name_snapshot
        FROM loan_applications a
        LEFT JOIN loan_plans p ON p.id = COALESCE(a.plan_id, CASE WHEN json_valid(a.plan_ids) THEN CAST(json_extract(a.plan_ids,'$[0]') AS INTEGER) ELSE CAST(a.plan_ids AS INTEGER) END)
        WHERE a.deleted_at IS NULL AND a.customer_id IN (${ph})
        ORDER BY COALESCE(a.updated_at, a.created_at) DESC, a.id DESC
      `, chunk);
      for (const a of appRows) {
        const cid = Number(a.customer_id);
        const list = appsByCustomer.get(cid) ?? [];
        list.push({
          applicationId: Number(a.id),
          planId: a.plan_id == null ? null : Number(a.plan_id),
          planName: a.plan_name || "طرح نامشخص",
          bankName: a.bank_name || null,
          stage: a.stage || null,
          status: a.status || null,
          salespersonIdSnapshot: a.salesperson_id_snapshot == null ? null : Number(a.salesperson_id_snapshot),
          salespersonNameSnapshot: a.salesperson_name_snapshot || null,
        });
        appsByCustomer.set(cid, list);
      }

      // Check existing today's dp_items for these customers
      const dpRows = queryRows<{ salesperson_id: number; customer_id: number }>(`
        SELECT p.salesperson_id, i.customer_id
        FROM dp_items i
        JOIN dp_plans p ON p.id = i.plan_id
        WHERE p.day = ? AND i.status IN ('pending','current','moved') AND i.customer_id IN (${ph})
      `, [today, ...chunk]);
      for (const d of dpRows) {
        todayCustomerSet.add(`${d.salesperson_id}:${d.customer_id}`);
      }
    }
  }

  const planFilter = opts.planId && Number.isSafeInteger(opts.planId) && opts.planId > 0 ? opts.planId : null;
  let matched = 0, unmatched = 0, duplicate = 0;

  const rows: ParsedExcelRow[] = provisional.map((p) => {
    if (p.status === "matched") matched++;
    else if (p.status === "duplicate") duplicate++;
    else unmatched++;

    if (!p.cust) {
      return {
        rowIndex: p.rowIndex,
        status: p.status,
        matchedBy: null,
        rawMobile: p.rawMobile,
        normalizedMobile: p.normalizedMobile,
        rawCrmId: p.rawCrmId,
        customerId: null,
        customerName: null,
        customerPhone: null,
        currentSalespersonId: null,
        currentSalespersonName: null,
        activeApplication: null,
        applications: [],
        alreadyInTodayList: false,
        excelData: p.excelData,
      };
    }

    const cid = Number(p.cust.id);
    const apps = appsByCustomer.get(cid) ?? [];
    const activeApplication =
      (planFilter ? apps.find((a) => a.planId === planFilter) : null) ?? apps[0] ?? null;
    const spId = p.cust.salesperson_id == null ? null : Number(p.cust.salesperson_id);

    return {
      rowIndex: p.rowIndex,
      status: p.status,
      matchedBy: p.matchedBy,
      rawMobile: p.rawMobile,
      normalizedMobile: p.normalizedMobile,
      rawCrmId: p.rawCrmId,
      customerId: cid,
      customerName: p.cust.name,
      customerPhone: p.cust.phone,
      currentSalespersonId: spId,
      currentSalespersonName: p.cust.salesperson_name || null,
      activeApplication,
      applications: apps,
      alreadyInTodayList: spId != null ? todayCustomerSet.has(`${spId}:${cid}`) : false,
      excelData: p.excelData,
    };
  });

  return {
    fileName: opts.fileName,
    headers,
    detectedColumns: detected,
    summary: { total: rows.length, matched, unmatched, duplicate },
    rows,
    experts: listActiveExperts(),
    plans: listActivePlans(),
    selectedPlanId: planFilter,
    today,
    todayFa,
  };
}

/* ---------------- apply expert edits & add to today's daily task list ---------------- */
export interface ApplyItemInput {
  customerId: number;
  selected: boolean;
  newSalespersonId?: number | null;
  applicationId?: number | null;
  excelNote?: string | null;
}

export interface ApplyRequestInput {
  fileName?: string;
  planId?: number | null;
  addToDailyTasks?: boolean;
  taskNote?: string | null;
  items: ApplyItemInput[];
  now?: Date;
}

export interface ApplyRowResult {
  customerId: number;
  expertUpdated: boolean;
  taskStatus: "added" | "duplicate" | "no_expert" | "not_selected" | "not_found";
  salespersonId: number | null;
  dpItemId: number | null;
}

export interface ApplyResponse {
  batchId: number;
  today: string;
  todayFa: string;
  expertsUpdated: number;
  tasksAdded: number;
  tasksSkippedDuplicate: number;
  tasksSkippedNoExpert: number;
  details: ApplyRowResult[];
}

export function applySalesExcelTasks(actor: AuthUser, input: ApplyRequestInput): ApplyResponse {
  ensureSalesExcelSchema();
  ensureDailyPlanSchema();

  if (!Array.isArray(input.items) || input.items.length === 0) {
    throw new SedError(400, "empty_items", "هیچ مشتری برای اعمال تغییرات ارسال نشده است.");
  }
  if (input.items.length > SED_LIMITS.maxRows) {
    throw new SedError(400, "too_many_items", "تعداد ردیف‌ها بیشتر از حد مجاز است.");
  }

  const now = input.now ?? new Date();
  const nowIso = now.toISOString();
  const today = dpToday(now);
  const todayFa = formatJalaliNatural(now);
  const addToDaily = input.addToDailyTasks !== false;
  const globalNote = String(input.taskNote ?? "").trim().slice(0, 300) || null;
  const planId = input.planId && Number.isSafeInteger(input.planId) && input.planId > 0 ? input.planId : null;
  const fileName = String(input.fileName ?? "excel-upload.xlsx").trim().slice(0, 200) || "excel-upload.xlsx";

  const expertsMap = new Map(listActiveExperts().map((e) => [e.id, e]));

  let expertsUpdated = 0;
  let tasksAdded = 0;
  let tasksSkippedDuplicate = 0;
  let tasksSkippedNoExpert = 0;
  const details: ApplyRowResult[] = [];
  const seenCustomerInBatch = new Set<number>();

  const batchId = runTransaction(() => {
    for (const raw of input.items) {
      const cid = Number(raw.customerId);
      if (!Number.isSafeInteger(cid) || cid <= 0 || seenCustomerInBatch.has(cid)) continue;
      seenCustomerInBatch.add(cid);

      const cust = queryRow<{ id: number; name: string; salesperson_id: number | null }>(
        "SELECT id, name, salesperson_id FROM customers WHERE id=? AND merged_into_customer_id IS NULL",
        [cid],
      );
      if (!cust) {
        details.push({ customerId: cid, expertUpdated: false, taskStatus: "not_found", salespersonId: null, dpItemId: null });
        continue;
      }

      let effectiveSpId = cust.salesperson_id == null ? null : Number(cust.salesperson_id);
      let expertUpdated = false;

      if (raw.newSalespersonId !== undefined && raw.newSalespersonId !== null) {
        const nextSpId = Number(raw.newSalespersonId);
        const expert = expertsMap.get(nextSpId);
        if (!expert) {
          throw new SedError(400, "invalid_expert", `کارشناس انتخاب‌شده (شناسه ${toPersianDigits(nextSpId)}) فعال نیست.`);
        }
        if (nextSpId !== effectiveSpId) {
          executeChanges("UPDATE customers SET salesperson_id=? WHERE id=? AND merged_into_customer_id IS NULL", [nextSpId, cid]);
          effectiveSpId = nextSpId;
          expertUpdated = true;
          expertsUpdated++;

          // Also sync salesperson snapshot on the target loan_application (if specified or matched by planId)
          const targetAppId = raw.applicationId && Number.isSafeInteger(Number(raw.applicationId)) && Number(raw.applicationId) > 0
            ? Number(raw.applicationId)
            : planId
              ? queryRow<{ id: number }>(
                  "SELECT id FROM loan_applications WHERE customer_id=? AND plan_id=? AND deleted_at IS NULL ORDER BY id DESC LIMIT 1",
                  [cid, planId],
                )?.id ?? null
              : null;
          if (targetAppId) {
            executeChanges(
              "UPDATE loan_applications SET salesperson_id_snapshot=?, salesperson_name_snapshot=?, updated_at=? WHERE id=? AND customer_id=? AND deleted_at IS NULL",
              [nextSpId, expert.name, nowIso, targetAppId, cid],
            );
          }
        }
      }

      let taskStatus: ApplyRowResult["taskStatus"] = "not_selected";
      let dpItemId: number | null = null;

      if (addToDaily && raw.selected) {
        if (effectiveSpId == null) {
          taskStatus = "no_expert";
          tasksSkippedNoExpert++;
        } else {
          const expert = expertsMap.get(effectiveSpId);
          const expertUserId = expert?.userId ?? 0;

          // Ensure today's dp_plans row exists for (salesperson_id, day)
          execute(
            "INSERT OR IGNORE INTO dp_plans(salesperson_id, user_id, day, created_at) VALUES(?,?,?,?)",
            [effectiveSpId, expertUserId, today, nowIso],
          );
          const plan = queryRow<{ id: number }>("SELECT id FROM dp_plans WHERE salesperson_id=? AND day=?", [effectiveSpId, today]);
          if (plan) {
            // Duplicate protection for today's active queue
            const existing = queryRow<{ id: number }>(
              "SELECT id FROM dp_items WHERE plan_id=? AND customer_id=? AND status IN ('pending','current','moved') LIMIT 1",
              [plan.id, cid],
            );
            if (existing) {
              taskStatus = "duplicate";
              dpItemId = Number(existing.id);
              tasksSkippedDuplicate++;
            } else {
              const maxPos = queryRow<{ m: number | null }>("SELECT MAX(position) AS m FROM dp_items WHERE plan_id=?", [plan.id])?.m;
              const nextPos = (maxPos != null && Number.isFinite(Number(maxPos)) ? Number(maxPos) : 999) + 1;
              const rowNote = String(raw.excelNote ?? "").trim().slice(0, 300) || null;
              const reason = globalNote || "افزوده‌شده از اکسل مدیریت فروش";
              const insertedId = Number(
                execute(
                  `INSERT INTO dp_items(plan_id, customer_id, type, reason, key_note, source, bucket, position, boost_rank, boost_at, label, status, created_at)
                   VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
                  [plan.id, cid, "due", reason, rowNote, "inserted", "extra", nextPos, 1, nowIso, "اکسل مدیریت فروش", "pending", nowIso],
                ),
              );
              dpItemId = insertedId;
              taskStatus = "added";
              tasksAdded++;
            }
          }
        }
      }

      details.push({
        customerId: cid,
        expertUpdated,
        taskStatus,
        salespersonId: effectiveSpId,
        dpItemId,
      });
    }

    const totalSkipped = tasksSkippedDuplicate + tasksSkippedNoExpert;
    return Number(
      execute(
        `INSERT INTO sales_excel_task_batches(uploaded_by, file_name, plan_id, total_rows, matched_rows, experts_updated, tasks_added, tasks_skipped, note, created_at)
         VALUES(?,?,?,?,?,?,?,?,?,?)`,
        [actor.id, fileName, planId, input.items.length, details.filter((d) => d.taskStatus !== "not_found").length, expertsUpdated, tasksAdded, totalSkipped, globalNote, nowIso],
      ),
    );
  });

  return {
    batchId,
    today,
    todayFa,
    expertsUpdated,
    tasksAdded,
    tasksSkippedDuplicate,
    tasksSkippedNoExpert,
    details,
  };
}
