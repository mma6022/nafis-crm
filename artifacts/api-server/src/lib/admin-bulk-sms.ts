/**
 * Admin-only Bulk SMS («ارسال پیامک گروهی») core library behind flag.admin_bulk_sms_v1.
 * Default OFF ('0'). All tables are additive (CREATE TABLE IF NOT EXISTS) and lazily created
 * when the flag is ON. Never modifies journal_mode or any existing CRM table.
 */
import { crmDb, execute, executeChanges, queryRow, queryRows, runTransaction } from "./crm-db";
import { getNotificationSettings } from "./customer-notifications";
import { parseXlsx } from "./bale-broadcast";
import { logger } from "./logger";
import type { AuthUser } from "./auth";
import {
  calculateSmsParts,
  formatSenderNumber,
  normalizeBulkSmsMobile,
  sendFreeTextSms,
  sendPatternSms,
  toAsciiDigits,
  type SmsPartsInfo,
} from "./admin-bulk-sms-transport";

export const ADMIN_BULK_SMS_FLAG = "flag.admin_bulk_sms_v1";
export const ADMIN_BULK_SMS_MAX_RECIPIENTS = 5000;
export const ADMIN_BULK_SMS_MAX_FILE_BYTES = 5 * 1024 * 1024;

export type SmsMode = "webservice" | "pattern";
export type CampaignStatus = "draft" | "running" | "paused" | "completed" | "canceled" | "failed";
export type RecipientStatus = "pending" | "sending" | "sent" | "failed" | "skipped";

export type PatternVarMapping = {
  key: string;
  source: "full_name" | "first_name" | "last_name" | "plan_name" | "salesperson_name" | "mobile" | "static";
  staticValue?: string;
};

export type AudienceFilter = {
  status?: string;
  stage?: string;
  plan_id?: number | string;
  team_id?: number | string;
  salesperson_id?: number | string;
  city?: string;
  q?: string;
  page?: number;
  pageSize?: number;
};

export type AudienceCustomer = {
  id: number;
  name: string;
  firstName: string;
  lastName: string;
  phone: string;
  status: string | null;
  stage: string | null;
  planId: number | null;
  planName: string | null;
  salespersonId: number | null;
  salespersonName: string | null;
  teamId: number | null;
  teamName: string | null;
  city: string | null;
};

export type ManualRecipientInput = {
  mobile: string;
  name?: string;
};

export type AudienceSelection = {
  selectAllFiltered?: boolean;
  filter?: AudienceFilter;
  selectedCustomerIds?: number[];
  manualRecipients?: ManualRecipientInput[];
};

export type MessageConfig = {
  mode: SmsMode;
  body?: string;
  patternCode?: string;
  patternVars?: PatternVarMapping[];
  senderNumber?: string;
};

export class BulkSmsError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
  ) {
    super(message);
  }
}

export function adminBulkSmsFlagOn(): boolean {
  try {
    return (
      queryRow<{ value: string }>(
        "SELECT value FROM call_queue_settings WHERE key = ?",
        [ADMIN_BULK_SMS_FLAG],
      )?.value === "1"
    );
  } catch {
    return false;
  }
}

function tableOk(name: string): boolean {
  try {
    return Boolean(
      queryRow<{ name: string }>(
        "SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?",
        [name],
      )?.name,
    );
  } catch {
    return false;
  }
}

let schemaInitialized = false;
export function ensureAdminBulkSmsSchema(): void {
  if (schemaInitialized && tableOk("admin_sms_campaigns")) return;
  crmDb.exec(`
    CREATE TABLE IF NOT EXISTS admin_sms_templates (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      mode TEXT NOT NULL CHECK(mode IN ('webservice', 'pattern')),
      body TEXT NOT NULL DEFAULT '',
      pattern_code TEXT NOT NULL DEFAULT '',
      pattern_vars_json TEXT NOT NULL DEFAULT '[]',
      created_by INTEGER,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS admin_sms_campaigns (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      mode TEXT NOT NULL CHECK(mode IN ('webservice', 'pattern')),
      body TEXT NOT NULL DEFAULT '',
      pattern_code TEXT NOT NULL DEFAULT '',
      pattern_vars_json TEXT NOT NULL DEFAULT '[]',
      sender_number TEXT NOT NULL DEFAULT '',
      status TEXT NOT NULL DEFAULT 'draft' CHECK(status IN ('draft', 'running', 'paused', 'completed', 'canceled', 'failed')),
      total_count INTEGER NOT NULL DEFAULT 0,
      valid_count INTEGER NOT NULL DEFAULT 0,
      duplicate_count INTEGER NOT NULL DEFAULT 0,
      excluded_count INTEGER NOT NULL DEFAULT 0,
      sms_pages INTEGER NOT NULL DEFAULT 1,
      sent_count INTEGER NOT NULL DEFAULT 0,
      failed_count INTEGER NOT NULL DEFAULT 0,
      created_by INTEGER,
      created_at TEXT NOT NULL,
      started_at TEXT,
      completed_at TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS admin_sms_campaign_recipients (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      campaign_id INTEGER NOT NULL REFERENCES admin_sms_campaigns(id) ON DELETE CASCADE,
      customer_id INTEGER,
      mobile TEXT NOT NULL,
      display_name TEXT NOT NULL DEFAULT '',
      rendered_message TEXT NOT NULL DEFAULT '',
      rendered_params_json TEXT NOT NULL DEFAULT '{}',
      status TEXT NOT NULL DEFAULT 'pending' CHECK(status IN ('pending', 'sending', 'sent', 'failed', 'skipped')),
      provider_message_id TEXT,
      error_message TEXT,
      attempts INTEGER NOT NULL DEFAULT 0,
      sent_at TEXT,
      updated_at TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_admin_sms_recipients_campaign_status
      ON admin_sms_campaign_recipients(campaign_id, status, id);

    CREATE TABLE IF NOT EXISTS admin_sms_optouts (
      mobile_key TEXT PRIMARY KEY,
      mobile TEXT NOT NULL,
      reason TEXT NOT NULL DEFAULT '',
      created_by INTEGER,
      created_at TEXT NOT NULL
    );
  `);
  schemaInitialized = true;
}

export function __resetAdminBulkSmsSchemaCache(): void {
  schemaInitialized = false;
}

/* ---------------- Name & Variable Rendering ---------------- */

export function splitPersianName(fullName: string | null | undefined): {
  fullName: string;
  firstName: string;
  lastName: string;
} {
  const clean = String(fullName ?? "").trim().replace(/\s+/g, " ");
  if (!clean) return { fullName: "مشتری گرامی", firstName: "مشتری گرامی", lastName: "" };
  const parts = clean.split(" ");
  if (parts.length === 1) return { fullName: clean, firstName: parts[0], lastName: "" };
  return {
    fullName: clean,
    firstName: parts[0],
    lastName: parts.slice(1).join(" "),
  };
}

export type RecipientRenderContext = {
  fullName: string;
  firstName: string;
  lastName: string;
  planName: string;
  salespersonName: string;
  mobile: string;
};

export function renderFreeTextTemplate(template: string, ctx: RecipientRenderContext): string {
  const map: Record<string, string> = {
    full_name: ctx.fullName || "مشتری گرامی",
    first_name: ctx.firstName || ctx.fullName || "مشتری گرامی",
    last_name: ctx.lastName || "",
    plan_name: ctx.planName || "طرح وام",
    salesperson_name: ctx.salespersonName || "کارشناس نفیس وام",
    mobile: ctx.mobile || "",
    // Persian aliases
    "نام_مشتری": ctx.fullName || "مشتری گرامی",
    "نام": ctx.firstName || ctx.fullName || "مشتری گرامی",
    "نام_خانوادگی": ctx.lastName || "",
    "طرح_وام": ctx.planName || "طرح وام",
    "کارشناس": ctx.salespersonName || "کارشناس نفیس وام",
  };
  return String(template ?? "")
    .replace(/\{\{\s*([^}]+?)\s*\}\}|\{\s*([a-z_]+)\s*\}/gi, (match, k1, k2) => {
      const key = String(k1 ?? k2 ?? "").trim();
      if (key in map) return map[key];
      const lower = key.toLowerCase();
      if (lower in map) return map[lower];
      return match;
    })
    .replace(/[ \t]{2,}/g, " ")
    .trim();
}

export function renderPatternParams(
  vars: PatternVarMapping[],
  ctx: RecipientRenderContext,
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const v of vars ?? []) {
    const key = String(v.key ?? "").trim();
    if (!key) continue;
    switch (v.source) {
      case "full_name":
        out[key] = ctx.fullName || "مشتری گرامی";
        break;
      case "first_name":
        out[key] = ctx.firstName || ctx.fullName || "مشتری گرامی";
        break;
      case "last_name":
        out[key] = ctx.lastName || "";
        break;
      case "plan_name":
        out[key] = ctx.planName || "طرح وام";
        break;
      case "salesperson_name":
        out[key] = ctx.salespersonName || "کارشناس نفیس وام";
        break;
      case "mobile":
        out[key] = ctx.mobile || "";
        break;
      case "static":
      default:
        out[key] = String(v.staticValue ?? "").trim();
        break;
    }
  }
  return out;
}

/* ---------------- Audience Query ---------------- */

function loadAllAudienceRows(): AudienceCustomer[] {
  const hasLoanApps = tableOk("loan_applications");
  const hasLoanPlans = tableOk("loan_plans");
  const hasSalespersons = tableOk("salespersons");
  const hasTeams = tableOk("sales_teams") && tableOk("sales_team_members");

  const customers = queryRows<{
    id: number;
    name: string | null;
    phone: string | null;
    status: string | null;
    city: string | null;
    salesperson_id: number | null;
    salesperson_name: string | null;
  }>(`
    SELECT c.id, c.name, c.phone, c.status, c.city, c.salesperson_id,
      ${hasSalespersons ? "s.name" : "NULL"} AS salesperson_name
    FROM customers c
    ${hasSalespersons ? "LEFT JOIN salespersons s ON s.id = c.salesperson_id" : ""}
    WHERE c.merged_into_customer_id IS NULL
    ORDER BY c.id DESC
  `);

  const latestLoanByCustomer = new Map<
    number,
    { stage: string | null; planId: number | null; planName: string | null }
  >();
  if (hasLoanApps) {
    const loans = queryRows<{
      customer_id: number;
      stage: string | null;
      plan_id: number | null;
      plan_name: string | null;
    }>(`
      SELECT a.customer_id, a.stage,
        COALESCE(a.plan_id, CASE WHEN json_valid(a.plan_ids) THEN CAST(json_extract(a.plan_ids, '$[0]') AS INTEGER) ELSE CAST(a.plan_ids AS INTEGER) END) AS plan_id,
        ${hasLoanPlans ? "p.name" : "NULL"} AS plan_name
      FROM loan_applications a
      ${hasLoanPlans ? "LEFT JOIN loan_plans p ON p.id = COALESCE(a.plan_id, CASE WHEN json_valid(a.plan_ids) THEN CAST(json_extract(a.plan_ids, '$[0]') AS INTEGER) ELSE CAST(a.plan_ids AS INTEGER) END)" : ""}
      WHERE a.deleted_at IS NULL
        AND a.id IN (SELECT MAX(id) FROM loan_applications WHERE deleted_at IS NULL GROUP BY customer_id)
    `);
    for (const r of loans) {
      latestLoanByCustomer.set(Number(r.customer_id), {
        stage: r.stage ?? null,
        planId: r.plan_id != null && Number.isFinite(Number(r.plan_id)) ? Number(r.plan_id) : null,
        planName: r.plan_name ?? null,
      });
    }
  }

  const teamBySalesperson = new Map<number, { teamId: number; teamName: string }>();
  if (hasTeams) {
    const members = queryRows<{ salesperson_id: number; team_id: number; team_name: string }>(`
      SELECT m.salesperson_id, t.id AS team_id, t.name AS team_name
      FROM sales_team_members m
      JOIN sales_teams t ON t.id = m.team_id
    `);
    for (const m of members) {
      teamBySalesperson.set(Number(m.salesperson_id), {
        teamId: Number(m.team_id),
        teamName: m.team_name,
      });
    }
  }

  return customers.map((c) => {
    const sp = splitPersianName(c.name);
    const loan = latestLoanByCustomer.get(Number(c.id));
    const spId = c.salesperson_id != null ? Number(c.salesperson_id) : null;
    const team = spId != null ? teamBySalesperson.get(spId) : undefined;
    return {
      id: Number(c.id),
      name: sp.fullName,
      firstName: sp.firstName,
      lastName: sp.lastName,
      phone: String(c.phone ?? "").trim(),
      status: c.status ?? null,
      stage: loan?.stage ?? null,
      planId: loan?.planId ?? null,
      planName: loan?.planName ?? null,
      salespersonId: spId,
      salespersonName: c.salesperson_name ?? null,
      teamId: team?.teamId ?? null,
      teamName: team?.teamName ?? null,
      city: c.city ? c.city.trim() : null,
    };
  });
}

function applyAudienceFilter(rows: AudienceCustomer[], filter: AudienceFilter): AudienceCustomer[] {
  const status = (filter.status ?? "").trim();
  const stage = (filter.stage ?? "").trim();
  const planId = filter.plan_id != null && String(filter.plan_id).trim() !== "" ? Number(filter.plan_id) : null;
  const teamId = filter.team_id != null && String(filter.team_id).trim() !== "" ? Number(filter.team_id) : null;
  const salespersonId =
    filter.salesperson_id != null && String(filter.salesperson_id).trim() !== ""
      ? Number(filter.salesperson_id)
      : null;
  const city = (filter.city ?? "").trim();
  const q = toAsciiDigits((filter.q ?? "").trim()).toLowerCase();

  return rows.filter((r) => {
    if (status && r.status !== status) return false;
    if (stage && r.stage !== stage) return false;
    if (planId != null && Number.isFinite(planId) && r.planId !== planId) return false;
    if (teamId != null && Number.isFinite(teamId) && r.teamId !== teamId) return false;
    if (salespersonId != null && Number.isFinite(salespersonId) && r.salespersonId !== salespersonId) return false;
    if (city && (r.city ?? "") !== city) return false;
    if (q) {
      const hay = `${r.id} ${r.name} ${toAsciiDigits(r.phone)} ${r.planName ?? ""} ${r.salespersonName ?? ""} ${r.city ?? ""}`.toLowerCase();
      if (!hay.includes(q)) return false;
    }
    return true;
  });
}

export function queryAudience(filter: AudienceFilter) {
  const all = loadAllAudienceRows();
  const filtered = applyAudienceFilter(all, filter);
  const pageSize = Math.min(100, Math.max(5, Number(filter.pageSize) || 25));
  const page = Math.max(1, Number(filter.page) || 1);
  const start = (page - 1) * pageSize;
  const items = filtered.slice(start, start + pageSize);

  const statuses = Array.from(new Set(all.map((r) => r.status).filter((v): v is string => Boolean(v)))).sort();
  const stages = Array.from(new Set(all.map((r) => r.stage).filter((v): v is string => Boolean(v)))).sort();
  const cities = Array.from(new Set(all.map((r) => r.city).filter((v): v is string => Boolean(v)))).sort();

  const planMap = new Map<number, string>();
  if (tableOk("loan_plans")) {
    for (const p of queryRows<{ id: number; name: string }>("SELECT id, name FROM loan_plans ORDER BY name, id")) {
      planMap.set(Number(p.id), p.name);
    }
  } else {
    for (const r of all) if (r.planId != null && r.planName) planMap.set(r.planId, r.planName);
  }

  const spMap = new Map<number, string>();
  if (tableOk("salespersons")) {
    for (const s of queryRows<{ id: number; name: string }>("SELECT id, name FROM salespersons ORDER BY name, id")) {
      spMap.set(Number(s.id), s.name);
    }
  } else {
    for (const r of all) if (r.salespersonId != null && r.salespersonName) spMap.set(r.salespersonId, r.salespersonName);
  }

  const teamMap = new Map<number, string>();
  if (tableOk("sales_teams")) {
    for (const t of queryRows<{ id: number; name: string }>("SELECT id, name FROM sales_teams ORDER BY name, id")) {
      teamMap.set(Number(t.id), t.name);
    }
  }

  return {
    items,
    total: filtered.length,
    page,
    pageSize,
    options: {
      statuses: statuses.map((v) => ({ value: v, label: v })),
      stages: stages.map((v) => ({ value: v, label: v })),
      plans: Array.from(planMap.entries()).map(([id, name]) => ({ value: String(id), label: name })),
      teams: Array.from(teamMap.entries()).map(([id, name]) => ({ value: String(id), label: name })),
      salespersons: Array.from(spMap.entries()).map(([id, name]) => ({ value: String(id), label: name })),
      cities: cities.map((v) => ({ value: v, label: v })),
    },
  };
}

/* ---------------- Manual / CSV / XLSX Parser ---------------- */

export type ParseManualResult = {
  valid: Array<{ key: string; mobile: string; name?: string }>;
  duplicates: Array<{ raw: string; key: string }>;
  invalid: Array<{ raw: string; reason: string }>;
};

export function parseManualEntries(entries: Array<{ rawMobile: string; name?: string }>): ParseManualResult {
  const seen = new Set<string>();
  const valid: ParseManualResult["valid"] = [];
  const duplicates: ParseManualResult["duplicates"] = [];
  const invalid: ParseManualResult["invalid"] = [];

  for (const entry of entries) {
    const raw = String(entry.rawMobile ?? "").trim();
    if (!raw) continue;
    const norm = normalizeBulkSmsMobile(raw);
    if (!norm) {
      invalid.push({ raw, reason: "فرمت شماره موبایل معتبر نیست" });
      continue;
    }
    if (seen.has(norm.key)) {
      duplicates.push({ raw, key: norm.key });
      continue;
    }
    seen.add(norm.key);
    valid.push({
      key: norm.key,
      mobile: norm.display,
      ...(entry.name?.trim() ? { name: entry.name.trim() } : {}),
    });
  }
  return { valid, duplicates, invalid };
}

export function parseManualText(text: string): ParseManualResult {
  const tokens = String(text ?? "")
    .split(/[\r\n,،;\t ]+/)
    .map((s) => s.trim())
    .filter(Boolean);
  return parseManualEntries(tokens.map((rawMobile) => ({ rawMobile })));
}

function parseCsvLines(content: string): string[][] {
  const clean = content.replace(/^\uFEFF/, "");
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let inQuotes = false;
  for (let i = 0; i < clean.length; i++) {
    const ch = clean[i];
    if (inQuotes) {
      if (ch === '"' && clean[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        cell += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === "," || ch === ";" || ch === "\t") {
      row.push(cell.trim());
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && clean[i + 1] === "\n") i++;
      row.push(cell.trim());
      if (row.some((c) => c !== "")) rows.push(row);
      row = [];
      cell = "";
    } else {
      cell += ch;
    }
  }
  row.push(cell.trim());
  if (row.some((c) => c !== "")) rows.push(row);
  return rows;
}

function rowsToEntries(rows: string[][]): Array<{ rawMobile: string; name?: string }> {
  if (rows.length === 0) return [];
  const first = rows[0].map((c) => c.trim().toLowerCase());
  const looksLikeHeader = first.some((c) =>
    /^(mobile|phone|tel|شماره|موبایل|شماره موبایل|تلفن|نام|نام مشتری|name)$/i.test(c),
  );
  let mobileIdx = 0;
  let nameIdx = -1;
  if (looksLikeHeader) {
    const mIdx = first.findIndex((c) => /(mobile|phone|tel|شماره|موبایل|تلفن)/i.test(c));
    if (mIdx >= 0) mobileIdx = mIdx;
    const nIdx = first.findIndex((c) => /(name|نام)/i.test(c) && !/(شماره|موبایل)/i.test(c));
    if (nIdx >= 0) nameIdx = nIdx;
  } else if (rows[0].length >= 2) {
    // Auto-detect which column looks like mobile
    const c0 = normalizeBulkSmsMobile(rows[0][0] ?? "");
    const c1 = normalizeBulkSmsMobile(rows[0][1] ?? "");
    if (!c0 && c1) {
      mobileIdx = 1;
      nameIdx = 0;
    } else {
      mobileIdx = 0;
      nameIdx = 1;
    }
  }

  const start = looksLikeHeader ? 1 : 0;
  const entries: Array<{ rawMobile: string; name?: string }> = [];
  for (let i = start; i < rows.length; i++) {
    const r = rows[i];
    const rawMobile = String(r[mobileIdx] ?? "").trim();
    if (!rawMobile) continue;
    const name = nameIdx >= 0 ? String(r[nameIdx] ?? "").trim() : undefined;
    entries.push({ rawMobile, name });
  }
  return entries;
}

export async function parseUploadedManualFile(
  filename: string,
  buf: Buffer,
): Promise<ParseManualResult> {
  const lower = filename.toLowerCase();
  if (lower.endsWith(".xlsx")) {
    const rows = await parseXlsx(buf);
    return parseManualEntries(rowsToEntries(rows));
  }
  const text = buf.toString("utf8");
  const rows = parseCsvLines(text);
  return parseManualEntries(rowsToEntries(rows));
}

export function getSampleCsv(): string {
  return (
    "\uFEFF" +
    [
      "شماره موبایل,نام مشتری",
      "09123456789,علی محمدی",
      "09001234567,مریم رضایی",
      "09901234567,حسین کریمی",
    ].join("\r\n") +
    "\r\n"
  );
}

/* ---------------- Preview & Audience Resolution ---------------- */

export type ResolvedRecipient = {
  customerId: number | null;
  mobileKey: string;
  mobile: string;
  displayName: string;
  planName: string;
  salespersonName: string;
  renderedMessage: string;
  renderedParams: Record<string, string>;
  smsPages: number;
};

export type PreviewResult = {
  totalInput: number;
  validCount: number;
  duplicateCount: number;
  excludedCount: number;
  invalidCount: number;
  optedOutCount: number;
  smsPages: number;
  totalSmsParts: number;
  partsInfo: SmsPartsInfo;
  samples: Array<{
    customerId: number | null;
    displayName: string;
    mobile: string;
    planName: string;
    salespersonName: string;
    renderedMessage: string;
    renderedParams: Record<string, string>;
    smsPages: number;
  }>;
  resolvedRecipients: ResolvedRecipient[];
};

function validateMessageConfig(cfg: MessageConfig): void {
  if (cfg.mode !== "webservice" && cfg.mode !== "pattern") {
    throw new BulkSmsError(400, "invalid_mode", "نوع ارسال پیامک نامعتبر است.");
  }
  if (cfg.mode === "webservice") {
    if (!String(cfg.body ?? "").trim()) {
      throw new BulkSmsError(400, "empty_body", "متن پیامک نمی‌تواند خالی باشد.");
    }
  } else {
    if (!String(cfg.patternCode ?? "").trim()) {
      throw new BulkSmsError(400, "empty_pattern_code", "کد الگو الزامی است.");
    }
  }
}

export function previewBulkSms(
  selection: AudienceSelection,
  message: MessageConfig,
): PreviewResult {
  ensureAdminBulkSmsSchema();
  validateMessageConfig(message);

  const optouts = new Set(
    queryRows<{ mobile_key: string }>("SELECT mobile_key FROM admin_sms_optouts").map(
      (r) => r.mobile_key,
    ),
  );

  // 1. Gather raw CRM customers
  const allCustomers = loadAllAudienceRows();
  let selectedCrm: AudienceCustomer[] = [];
  if (selection.selectAllFiltered) {
    selectedCrm = applyAudienceFilter(allCustomers, selection.filter ?? {});
  } else if (Array.isArray(selection.selectedCustomerIds) && selection.selectedCustomerIds.length > 0) {
    const idSet = new Set(selection.selectedCustomerIds.map((x) => Number(x)).filter(Number.isFinite));
    selectedCrm = allCustomers.filter((c) => idSet.has(c.id));
  }

  const manual = Array.isArray(selection.manualRecipients) ? selection.manualRecipients : [];

  let totalInput = 0;
  let duplicateCount = 0;
  let invalidCount = 0;
  let optedOutCount = 0;

  const seenKeys = new Set<string>();
  const resolved: ResolvedRecipient[] = [];

  const pushCandidate = (cand: {
    customerId: number | null;
    rawMobile: string;
    fullName: string;
    firstName: string;
    lastName: string;
    planName: string;
    salespersonName: string;
  }) => {
    totalInput++;
    const norm = normalizeBulkSmsMobile(cand.rawMobile);
    if (!norm) {
      invalidCount++;
      return;
    }
    if (seenKeys.has(norm.key)) {
      duplicateCount++;
      return;
    }
    seenKeys.add(norm.key);
    if (optouts.has(norm.key)) {
      optedOutCount++;
      return;
    }
    const ctx: RecipientRenderContext = {
      fullName: cand.fullName,
      firstName: cand.firstName,
      lastName: cand.lastName,
      planName: cand.planName,
      salespersonName: cand.salespersonName,
      mobile: norm.display,
    };
    const renderedMessage =
      message.mode === "webservice" ? renderFreeTextTemplate(message.body ?? "", ctx) : "";
    const renderedParams =
      message.mode === "pattern" ? renderPatternParams(message.patternVars ?? [], ctx) : {};
    const smsPages =
      message.mode === "webservice" ? Math.max(1, calculateSmsParts(renderedMessage).pages) : 1;

    resolved.push({
      customerId: cand.customerId,
      mobileKey: norm.key,
      mobile: norm.display,
      displayName: cand.fullName,
      planName: cand.planName,
      salespersonName: cand.salespersonName,
      renderedMessage,
      renderedParams,
      smsPages,
    });
  };

  for (const c of selectedCrm) {
    pushCandidate({
      customerId: c.id,
      rawMobile: c.phone,
      fullName: c.name,
      firstName: c.firstName,
      lastName: c.lastName,
      planName: c.planName ?? "",
      salespersonName: c.salespersonName ?? "",
    });
  }

  for (const m of manual) {
    const sp = splitPersianName(m.name);
    pushCandidate({
      customerId: null,
      rawMobile: m.mobile,
      fullName: m.name?.trim() ? sp.fullName : "مشتری گرامی",
      firstName: m.name?.trim() ? sp.firstName : "مشتری گرامی",
      lastName: m.name?.trim() ? sp.lastName : "",
      planName: "",
      salespersonName: "",
    });
  }

  const basePartsInfo =
    message.mode === "webservice"
      ? calculateSmsParts(message.body ?? "")
      : { chars: 0, pages: 1, isUnicode: true, singleLimit: 70, multiLimit: 67 };

  const smsPages =
    message.mode === "webservice"
      ? resolved.length > 0
        ? resolved[0].smsPages
        : Math.max(1, basePartsInfo.pages)
      : 1;

  const totalSmsParts =
    message.mode === "webservice"
      ? resolved.reduce((acc, r) => acc + r.smsPages, 0)
      : resolved.length;

  return {
    totalInput,
    validCount: resolved.length,
    duplicateCount,
    excludedCount: invalidCount + optedOutCount,
    invalidCount,
    optedOutCount,
    smsPages,
    totalSmsParts,
    partsInfo: basePartsInfo,
    samples: resolved.slice(0, 10).map((r) => ({
      customerId: r.customerId,
      displayName: r.displayName,
      mobile: r.mobile,
      planName: r.planName,
      salespersonName: r.salespersonName,
      renderedMessage: r.renderedMessage,
      renderedParams: r.renderedParams,
      smsPages: r.smsPages,
    })),
    resolvedRecipients: resolved,
  };
}

/* ---------------- Test Send ---------------- */

export async function sendTestBulkSms(
  actor: AuthUser,
  input: {
    targetMobile?: string;
    message: MessageConfig;
    sampleRecipient?: {
      displayName?: string;
      planName?: string;
      salespersonName?: string;
    };
  },
) {
  ensureAdminBulkSmsSchema();
  validateMessageConfig(input.message);

  const rawTarget = (input.targetMobile ?? "").trim() || (actor.mobile ?? "").trim();
  const norm = normalizeBulkSmsMobile(rawTarget);
  if (!norm) {
    throw new BulkSmsError(400, "invalid_mobile", "شماره موبایل مقصد برای ارسال تستی معتبر نیست.");
  }

  const sp = splitPersianName(input.sampleRecipient?.displayName || actor.fullName || "ادمین نفیس وام");
  const ctx: RecipientRenderContext = {
    fullName: sp.fullName,
    firstName: sp.firstName,
    lastName: sp.lastName,
    planName: input.sampleRecipient?.planName || "طرح ویژه نفیس وام",
    salespersonName: input.sampleRecipient?.salespersonName || "کارشناس نفیس وام",
    mobile: norm.display,
  };

  if (input.message.mode === "webservice") {
    const rendered = renderFreeTextTemplate(input.message.body ?? "", ctx);
    const res = await sendFreeTextSms({
      mobile: norm.display,
      message: rendered,
      senderNumber: input.message.senderNumber,
    });
    return { ...res, mobile: norm.display, renderedMessage: rendered };
  } else {
    const params = renderPatternParams(input.message.patternVars ?? [], ctx);
    const res = await sendPatternSms({
      mobile: norm.display,
      patternCode: input.message.patternCode ?? "",
      params,
      senderNumber: input.message.senderNumber,
    });
    return { ...res, mobile: norm.display, renderedParams: params };
  }
}

/* ---------------- Campaigns ---------------- */

export type CampaignRow = {
  id: number;
  title: string;
  mode: SmsMode;
  body: string;
  pattern_code: string;
  pattern_vars_json: string;
  sender_number: string;
  status: CampaignStatus;
  total_count: number;
  valid_count: number;
  duplicate_count: number;
  excluded_count: number;
  sms_pages: number;
  sent_count: number;
  failed_count: number;
  created_by: number | null;
  created_at: string;
  started_at: string | null;
  completed_at: string | null;
  updated_at: string;
};

function mapCampaign(r: CampaignRow) {
  let patternVars: PatternVarMapping[] = [];
  try {
    const parsed = JSON.parse(r.pattern_vars_json || "[]");
    if (Array.isArray(parsed)) patternVars = parsed;
  } catch {
    patternVars = [];
  }
  const pendingCount = Math.max(0, Number(r.valid_count) - Number(r.sent_count) - Number(r.failed_count));
  return {
    id: Number(r.id),
    title: r.title,
    mode: r.mode,
    body: r.body,
    patternCode: r.pattern_code,
    patternVars,
    senderNumber: r.sender_number,
    status: r.status,
    totalCount: Number(r.total_count),
    validCount: Number(r.valid_count),
    duplicateCount: Number(r.duplicate_count),
    excludedCount: Number(r.excluded_count),
    smsPages: Number(r.sms_pages),
    sentCount: Number(r.sent_count),
    failedCount: Number(r.failed_count),
    pendingCount,
    createdBy: r.created_by != null ? Number(r.created_by) : null,
    createdAt: r.created_at,
    startedAt: r.started_at,
    completedAt: r.completed_at,
    updatedAt: r.updated_at,
  };
}

export function createAndStartCampaign(
  actor: AuthUser,
  input: {
    title?: string;
    confirmed?: boolean;
    selection: AudienceSelection;
    message: MessageConfig;
  },
) {
  ensureAdminBulkSmsSchema();
  if (input.confirmed !== true) {
    throw new BulkSmsError(400, "confirmation_required", "تأیید نهایی قبل از شروع ارسال الزامی است.");
  }

  const preview = previewBulkSms(input.selection, input.message);
  if (preview.validCount === 0) {
    throw new BulkSmsError(400, "no_valid_recipients", "هیچ مخاطب معتبری برای ارسال وجود ندارد.");
  }
  if (preview.validCount > ADMIN_BULK_SMS_MAX_RECIPIENTS) {
    throw new BulkSmsError(
      400,
      "too_many_recipients",
      `حداکثر تعداد مخاطبان هر کمپین ${ADMIN_BULK_SMS_MAX_RECIPIENTS} نفر است.`,
    );
  }

  const now = new Date().toISOString();
  const settings = getNotificationSettings();
  const senderNumber = formatSenderNumber(input.message.senderNumber || settings.ippanelFromNumber);
  const title =
    String(input.title ?? "").trim() ||
    (input.message.mode === "pattern"
      ? `کمپین الگو (${input.message.patternCode})`
      : "کمپین پیامک گروهی");

  const campaignId = runTransaction(() => {
    const info = crmDb
      .prepare(
        `INSERT INTO admin_sms_campaigns (
          title, mode, body, pattern_code, pattern_vars_json, sender_number,
          status, total_count, valid_count, duplicate_count, excluded_count,
          sms_pages, sent_count, failed_count, created_by, created_at, started_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, 'running', ?, ?, ?, ?, ?, 0, 0, ?, ?, ?, ?)`,
      )
      .run(
        title,
        input.message.mode,
        input.message.body ?? "",
        input.message.patternCode ?? "",
        JSON.stringify(input.message.patternVars ?? []),
        senderNumber,
        preview.totalInput,
        preview.validCount,
        preview.duplicateCount,
        preview.excludedCount,
        preview.smsPages,
        actor.id,
        now,
        now,
        now,
      );
    const id = Number(info.lastInsertRowid);
    const insertRec = crmDb.prepare(
      `INSERT INTO admin_sms_campaign_recipients (
        campaign_id, customer_id, mobile, display_name, rendered_message,
        rendered_params_json, status, attempts, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, 'pending', 0, ?)`,
    );
    for (const r of preview.resolvedRecipients) {
      insertRec.run(
        id,
        r.customerId,
        r.mobile,
        r.displayName,
        r.renderedMessage,
        JSON.stringify(r.renderedParams),
        now,
      );
    }
    return id;
  });

  adminBulkSmsWorker.kick();
  return getCampaignDetail(campaignId);
}

export function listCampaigns(limit = 50) {
  ensureAdminBulkSmsSchema();
  const rows = queryRows<CampaignRow>(
    "SELECT * FROM admin_sms_campaigns ORDER BY id DESC LIMIT ?",
    [Math.min(200, Math.max(1, limit))],
  );
  return rows.map(mapCampaign);
}

export function getCampaignDetail(id: number) {
  ensureAdminBulkSmsSchema();
  const row = queryRow<CampaignRow>("SELECT * FROM admin_sms_campaigns WHERE id = ?", [id]);
  if (!row) throw new BulkSmsError(404, "campaign_not_found", "کمپین مورد نظر پیدا نشد.");
  const recipients = queryRows<{
    id: number;
    customer_id: number | null;
    mobile: string;
    display_name: string;
    rendered_message: string;
    rendered_params_json: string;
    status: RecipientStatus;
    provider_message_id: string | null;
    error_message: string | null;
    attempts: number;
    sent_at: string | null;
  }>(
    "SELECT id, customer_id, mobile, display_name, rendered_message, rendered_params_json, status, provider_message_id, error_message, attempts, sent_at FROM admin_sms_campaign_recipients WHERE campaign_id = ? ORDER BY id ASC LIMIT 200",
    [id],
  );
  return {
    ...mapCampaign(row),
    recipients: recipients.map((r) => ({
      id: Number(r.id),
      customerId: r.customer_id != null ? Number(r.customer_id) : null,
      mobile: r.mobile,
      displayName: r.display_name,
      renderedMessage: r.rendered_message,
      renderedParams: (() => {
        try { return JSON.parse(r.rendered_params_json || "{}"); } catch { return {}; }
      })(),
      status: r.status,
      providerMessageId: r.provider_message_id,
      errorMessage: r.error_message,
      attempts: Number(r.attempts),
      sentAt: r.sent_at,
    })),
  };
}

export function pauseCampaign(id: number) {
  ensureAdminBulkSmsSchema();
  const now = new Date().toISOString();
  const changed = executeChanges(
    "UPDATE admin_sms_campaigns SET status = 'paused', updated_at = ? WHERE id = ? AND status = 'running'",
    [now, id],
  );
  if (changed === 0) {
    const row = queryRow<CampaignRow>("SELECT * FROM admin_sms_campaigns WHERE id = ?", [id]);
    if (!row) throw new BulkSmsError(404, "campaign_not_found", "کمپین پیدا نشد.");
    throw new BulkSmsError(409, "invalid_state", "فقط کمپین در حال ارسال قابل توقف است.");
  }
  return getCampaignDetail(id);
}

export function resumeCampaign(id: number) {
  ensureAdminBulkSmsSchema();
  const now = new Date().toISOString();
  const changed = executeChanges(
    "UPDATE admin_sms_campaigns SET status = 'running', updated_at = ? WHERE id = ? AND status = 'paused'",
    [now, id],
  );
  if (changed === 0) {
    const row = queryRow<CampaignRow>("SELECT * FROM admin_sms_campaigns WHERE id = ?", [id]);
    if (!row) throw new BulkSmsError(404, "campaign_not_found", "کمپین پیدا نشد.");
    throw new BulkSmsError(409, "invalid_state", "فقط کمپین متوقف‌شده قابل ادامه است.");
  }
  adminBulkSmsWorker.kick();
  return getCampaignDetail(id);
}

export function cancelCampaign(id: number) {
  ensureAdminBulkSmsSchema();
  const now = new Date().toISOString();
  const row = queryRow<CampaignRow>("SELECT * FROM admin_sms_campaigns WHERE id = ?", [id]);
  if (!row) throw new BulkSmsError(404, "campaign_not_found", "کمپین پیدا نشد.");
  if (row.status !== "running" && row.status !== "paused" && row.status !== "draft") {
    throw new BulkSmsError(409, "invalid_state", "این کمپین قبلاً به پایان رسیده است.");
  }
  runTransaction(() => {
    execute(
      "UPDATE admin_sms_campaigns SET status = 'canceled', completed_at = ?, updated_at = ? WHERE id = ?",
      [now, now, id],
    );
    execute(
      "UPDATE admin_sms_campaign_recipients SET status = 'skipped', error_message = 'لغو کمپین', updated_at = ? WHERE campaign_id = ? AND status = 'pending'",
      [now, id],
    );
  });
  return getCampaignDetail(id);
}

function formatJalaliDateTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "";
  return new Intl.DateTimeFormat("fa-IR-u-ca-persian", {
    timeZone: "Asia/Tehran",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(d);
}

function csvCell(val: unknown): string {
  const s = String(val ?? "");
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

const STATUS_FA: Record<RecipientStatus, string> = {
  pending: "در صف",
  sending: "در حال ارسال",
  sent: "ارسال‌شده",
  failed: "ناموفق",
  skipped: "ردشده",
};

export function exportCampaignCsv(id: number): { filename: string; csv: string } {
  ensureAdminBulkSmsSchema();
  const camp = queryRow<CampaignRow>("SELECT * FROM admin_sms_campaigns WHERE id = ?", [id]);
  if (!camp) throw new BulkSmsError(404, "campaign_not_found", "کمپین پیدا نشد.");
  const rows = queryRows<{
    id: number;
    customer_id: number | null;
    mobile: string;
    display_name: string;
    rendered_message: string;
    rendered_params_json: string;
    status: RecipientStatus;
    provider_message_id: string | null;
    error_message: string | null;
    sent_at: string | null;
  }>(
    "SELECT id, customer_id, mobile, display_name, rendered_message, rendered_params_json, status, provider_message_id, error_message, sent_at FROM admin_sms_campaign_recipients WHERE campaign_id = ? ORDER BY id ASC",
    [id],
  );

  const header = [
    "ردیف",
    "شناسه مشتری",
    "نام مخاطب",
    "شماره موبایل",
    "وضعیت",
    "متن / پارامترها",
    "شناسه درگاه",
    "خطا",
    "زمان ارسال (شمسی)",
  ];
  const lines = [header.map(csvCell).join(",")];
  rows.forEach((r, idx) => {
    const content = camp.mode === "webservice" ? r.rendered_message : r.rendered_params_json;
    lines.push(
      [
        idx + 1,
        r.customer_id ?? "",
        r.display_name,
        r.mobile,
        STATUS_FA[r.status] ?? r.status,
        content,
        r.provider_message_id ?? "",
        r.error_message ?? "",
        formatJalaliDateTime(r.sent_at),
      ]
        .map(csvCell)
        .join(","),
    );
  });

  return {
    filename: `bulk-sms-campaign-${id}.csv`,
    csv: "\uFEFF" + lines.join("\r\n") + "\r\n",
  };
}

/* ---------------- Templates ---------------- */

type TemplateRow = {
  id: number;
  title: string;
  mode: SmsMode;
  body: string;
  pattern_code: string;
  pattern_vars_json: string;
  created_by: number | null;
  created_at: string;
  updated_at: string;
};

function mapTemplate(r: TemplateRow) {
  let patternVars: PatternVarMapping[] = [];
  try {
    const parsed = JSON.parse(r.pattern_vars_json || "[]");
    if (Array.isArray(parsed)) patternVars = parsed;
  } catch {
    patternVars = [];
  }
  return {
    id: Number(r.id),
    title: r.title,
    mode: r.mode,
    body: r.body,
    patternCode: r.pattern_code,
    patternVars,
    createdBy: r.created_by != null ? Number(r.created_by) : null,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  };
}

export function listTemplates() {
  ensureAdminBulkSmsSchema();
  return queryRows<TemplateRow>("SELECT * FROM admin_sms_templates ORDER BY updated_at DESC, id DESC").map(
    mapTemplate,
  );
}

export function createTemplate(
  actor: AuthUser,
  input: {
    title: string;
    mode: SmsMode;
    body?: string;
    patternCode?: string;
    patternVars?: PatternVarMapping[];
  },
) {
  ensureAdminBulkSmsSchema();
  const title = String(input.title ?? "").trim();
  if (!title) throw new BulkSmsError(400, "empty_title", "عنوان قالب الزامی است.");
  validateMessageConfig(input);
  const now = new Date().toISOString();
  const info = crmDb
    .prepare(
      `INSERT INTO admin_sms_templates (title, mode, body, pattern_code, pattern_vars_json, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      title,
      input.mode,
      input.body ?? "",
      input.patternCode ?? "",
      JSON.stringify(input.patternVars ?? []),
      actor.id,
      now,
      now,
    );
  const row = queryRow<TemplateRow>("SELECT * FROM admin_sms_templates WHERE id = ?", [
    Number(info.lastInsertRowid),
  ]);
  return mapTemplate(row!);
}

export function updateTemplate(
  id: number,
  input: {
    title: string;
    mode: SmsMode;
    body?: string;
    patternCode?: string;
    patternVars?: PatternVarMapping[];
  },
) {
  ensureAdminBulkSmsSchema();
  const title = String(input.title ?? "").trim();
  if (!title) throw new BulkSmsError(400, "empty_title", "عنوان قالب الزامی است.");
  validateMessageConfig(input);
  const now = new Date().toISOString();
  const changed = executeChanges(
    `UPDATE admin_sms_templates
     SET title = ?, mode = ?, body = ?, pattern_code = ?, pattern_vars_json = ?, updated_at = ?
     WHERE id = ?`,
    [
      title,
      input.mode,
      input.body ?? "",
      input.patternCode ?? "",
      JSON.stringify(input.patternVars ?? []),
      now,
      id,
    ],
  );
  if (changed === 0) throw new BulkSmsError(404, "template_not_found", "قالب مورد نظر پیدا نشد.");
  const row = queryRow<TemplateRow>("SELECT * FROM admin_sms_templates WHERE id = ?", [id]);
  return mapTemplate(row!);
}

export function deleteTemplate(id: number): void {
  ensureAdminBulkSmsSchema();
  const changed = executeChanges("DELETE FROM admin_sms_templates WHERE id = ?", [id]);
  if (changed === 0) throw new BulkSmsError(404, "template_not_found", "قالب مورد نظر پیدا نشد.");
}

/* ---------------- Opt-outs ---------------- */

export function listOptouts() {
  ensureAdminBulkSmsSchema();
  return queryRows<{
    mobile_key: string;
    mobile: string;
    reason: string;
    created_by: number | null;
    created_at: string;
  }>("SELECT * FROM admin_sms_optouts ORDER BY created_at DESC").map((r) => ({
    mobileKey: r.mobile_key,
    mobile: r.mobile,
    reason: r.reason,
    createdBy: r.created_by != null ? Number(r.created_by) : null,
    createdAt: r.created_at,
  }));
}

export function addOptout(actor: AuthUser, mobile: string, reason = "") {
  ensureAdminBulkSmsSchema();
  const norm = normalizeBulkSmsMobile(mobile);
  if (!norm) throw new BulkSmsError(400, "invalid_mobile", "شماره موبایل معتبر نیست.");
  const now = new Date().toISOString();
  execute(
    `INSERT INTO admin_sms_optouts (mobile_key, mobile, reason, created_by, created_at)
     VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(mobile_key) DO UPDATE SET reason = excluded.reason, created_by = excluded.created_by`,
    [norm.key, norm.display, String(reason ?? "").trim(), actor.id, now],
  );
  return { mobileKey: norm.key, mobile: norm.display, reason: String(reason ?? "").trim(), createdAt: now };
}

export function removeOptout(mobileKey: string): void {
  ensureAdminBulkSmsSchema();
  const norm = normalizeBulkSmsMobile(mobileKey);
  const key = norm?.key ?? mobileKey.trim();
  const changed = executeChanges("DELETE FROM admin_sms_optouts WHERE mobile_key = ?", [key]);
  if (changed === 0) throw new BulkSmsError(404, "optout_not_found", "شماره در لیست لغو اشتراک پیدا نشد.");
}

/* ---------------- Background Worker ---------------- */

export class AdminBulkSmsWorker {
  private timer: ReturnType<typeof setTimeout> | null = null;
  private running = false;
  private active = false;
  private intervalMs = 350;

  start(intervalMs = 350): void {
    this.intervalMs = Math.max(20, intervalMs);
    if (this.running) return;
    this.running = true;
    this.schedule(this.intervalMs);
  }

  stop(): void {
    this.running = false;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  kick(): void {
    if (!this.running) return;
    if (this.timer) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.schedule(10);
  }

  private schedule(delayMs: number): void {
    if (!this.running) return;
    this.timer = setTimeout(async () => {
      this.timer = null;
      if (!this.running) return;
      try {
        const processed = await this.processOneTick();
        this.schedule(processed ? this.intervalMs : Math.max(this.intervalMs * 6, 2000));
      } catch (err) {
        logger.warn(
          { err: err instanceof Error ? err.message : String(err) },
          "admin bulk sms worker tick error",
        );
        this.schedule(2500);
      }
    }, delayMs);
  }

  /** Processes at most one pending recipient from one running campaign. Exposed for deterministic tests. */
  async processOneTick(): Promise<boolean> {
    if (this.active) return false;
    if (!adminBulkSmsFlagOn()) return false;
    if (!tableOk("admin_sms_campaigns")) return false;
    this.active = true;
    try {
      const campaign = queryRow<CampaignRow>(
        "SELECT * FROM admin_sms_campaigns WHERE status = 'running' ORDER BY id ASC LIMIT 1",
      );
      if (!campaign) return false;

      // Claim one pending recipient atomically
      const next = queryRow<{
        id: number;
        mobile: string;
        rendered_message: string;
        rendered_params_json: string;
      }>(
        "SELECT id, mobile, rendered_message, rendered_params_json FROM admin_sms_campaign_recipients WHERE campaign_id = ? AND status = 'pending' ORDER BY id ASC LIMIT 1",
        [campaign.id],
      );

      if (!next) {
        const now = new Date().toISOString();
        execute(
          "UPDATE admin_sms_campaigns SET status = 'completed', completed_at = ?, updated_at = ? WHERE id = ? AND status = 'running'",
          [now, now, campaign.id],
        );
        return true;
      }

      const nowClaim = new Date().toISOString();
      const claimed = executeChanges(
        "UPDATE admin_sms_campaign_recipients SET status = 'sending', attempts = attempts + 1, updated_at = ? WHERE id = ? AND status = 'pending'",
        [nowClaim, next.id],
      );
      if (claimed === 0) return false;

      // Re-check opt-out right before sending
      const norm = normalizeBulkSmsMobile(next.mobile);
      const isOptedOut = norm
        ? Boolean(
            queryRow<{ mobile_key: string }>(
              "SELECT mobile_key FROM admin_sms_optouts WHERE mobile_key = ?",
              [norm.key],
            ),
          )
        : true;

      if (isOptedOut) {
        const nowSkip = new Date().toISOString();
        execute(
          "UPDATE admin_sms_campaign_recipients SET status = 'skipped', error_message = 'لغو اشتراک', updated_at = ? WHERE id = ?",
          [nowSkip, next.id],
        );
        return true;
      }

      // Send via dual-mode transport
      let result;
      if (campaign.mode === "webservice") {
        result = await sendFreeTextSms({
          mobile: next.mobile,
          message: next.rendered_message,
          senderNumber: campaign.sender_number,
        });
      } else {
        let params: Record<string, string> = {};
        try {
          const parsed = JSON.parse(next.rendered_params_json || "{}");
          if (parsed && typeof parsed === "object") params = parsed as Record<string, string>;
        } catch {
          params = {};
        }
        result = await sendPatternSms({
          mobile: next.mobile,
          patternCode: campaign.pattern_code,
          params,
          senderNumber: campaign.sender_number,
        });
      }

      const nowDone = new Date().toISOString();
      runTransaction(() => {
        if (result.ok) {
          execute(
            "UPDATE admin_sms_campaign_recipients SET status = 'sent', provider_message_id = ?, error_message = NULL, sent_at = ?, updated_at = ? WHERE id = ?",
            [result.providerMessageId ?? null, nowDone, nowDone, next.id],
          );
          execute(
            "UPDATE admin_sms_campaigns SET sent_count = sent_count + 1, updated_at = ? WHERE id = ?",
            [nowDone, campaign.id],
          );
        } else {
          execute(
            "UPDATE admin_sms_campaign_recipients SET status = 'failed', error_message = ?, updated_at = ? WHERE id = ?",
            [result.error ?? result.errorCode ?? "خطای ارسال", nowDone, next.id],
          );
          execute(
            "UPDATE admin_sms_campaigns SET failed_count = failed_count + 1, updated_at = ? WHERE id = ?",
            [nowDone, campaign.id],
          );
        }
      });

      // Check if campaign finished
      const remaining = queryRow<{ c: number }>(
        "SELECT COUNT(*) AS c FROM admin_sms_campaign_recipients WHERE campaign_id = ? AND status IN ('pending', 'sending')",
        [campaign.id],
      );
      if (Number(remaining?.c ?? 0) === 0) {
        execute(
          "UPDATE admin_sms_campaigns SET status = 'completed', completed_at = ?, updated_at = ? WHERE id = ? AND status = 'running'",
          [nowDone, nowDone, campaign.id],
        );
      }
      return true;
    } finally {
      this.active = false;
    }
  }
}

export const adminBulkSmsWorker = new AdminBulkSmsWorker();
