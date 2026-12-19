/**
 * t1238 — admin-only Excel export (flag.admin_excel_export_v1, absent = OFF) for
 *   «درخواست‌های تسهیلات» and «مشتریان», plus the per-page «آخرین یادداشت»
 *   (flag.requests_last_note_v1, absent = OFF) for the requests list.
 *
 *   GET /admin-excel-export/me                      → { excel: {enabled, allowed}, lastNote: {enabled} }
 *   GET /admin-excel-export/loan-applications.xlsx  → xlsx of ALL cases matching the list filters (admin only)
 *   GET /admin-excel-export/customers.xlsx          → xlsx of ALL customers matching the list filters (admin only)
 *   The list itself carries «lastNote» per item while flag.requests_last_note_v1 is ON (see routes/loan-applications.ts).
 *
 * The export re-runs the real list handlers (GET /loan-applications, GET /customers) with the same query string,
 * paging through every page, so filters, search, tabs and role scope are exactly the list's. Read-only.
 */
import { Router, type IRouter, type Request, type Response } from "express";
import { queryRow, queryRows } from "../lib/crm-db";
import { requireAdmin, type AuthUser } from "../lib/auth";
import { buildXlsx } from "../lib/customer-segments-xlsx";
import { tehranJalaliFileDay } from "../lib/jalali-file-day";
import { jalaliTehran } from "../lib/assistant-notes";
import { LAST_NOTE_FLAG, lastNoteOn, latestNotes, type LastNote } from "../lib/requests-last-note";
export { LAST_NOTE_FLAG, lastNoteOn };
import loanApplicationsRouter from "./loan-applications";
import crmRouter from "./crm";
import { listDrafts, listLegacyPreRegistrations, listOrphanPaidFees } from "../lib/loan-request-drafts"; // t1312 «در انتظار ثبت»

export const EXCEL_FLAG = "flag.admin_excel_export_v1";

function flagOn(key: string): boolean {
  try {
    return queryRow<{ value: string }>("SELECT value FROM call_queue_settings WHERE key=?", [key])?.value === "1";
  } catch {
    return false;
  }
}
export const excelExportOn = () => flagOn(EXCEL_FLAG);

const router: IRouter = Router();
const user = (res: Response) => res.locals.authUser as AuthUser | undefined;
const isAdmin = (u: AuthUser | undefined) => Boolean(u && u.role === "admin");

router.get("/admin-excel-export/me", (_req, res) => {
  const excel = excelExportOn();
  res.setHeader("Cache-Control", "private, no-store");
  res.json({ excel: { enabled: excel, allowed: excel && isAdmin(user(res)) }, lastNote: { enabled: lastNoteOn() } });
});

/** Runs one GET route of another router in-process and captures its JSON. */
function callList(target: unknown, path: string, query: Record<string, unknown>, authUser: AuthUser): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const stack: any[] = (target as any).stack ?? [];
    const layer = stack.find((l) => l.route?.path === path && l.route.methods?.get);
    if (!layer) return reject(new Error("list route not found: " + path));
    const handlers = layer.route.stack.map((s: any) => s.handle);
    let status = 200;
    let done = false;
    const finish = (body: any) => { if (!done) { done = true; resolve({ status, body }); } };
    const req: any = { method: "GET", url: path, originalUrl: "/api" + path, path, params: {}, query, headers: {}, cookies: {}, body: undefined,
      header: () => undefined, get: () => undefined, on() { return this; } };
    const res: any = {
      locals: { authUser }, headersSent: false,
      setHeader() { return this; }, getHeader() { return undefined; }, removeHeader() {}, vary() { return this; }, type() { return this; },
      status(s: number) { status = s; return this; },
      json(b: any) { this.headersSent = true; finish(b); return this; },
      send(b: any) { this.headersSent = true; finish(typeof b === "string" ? safeParse(b) : b); return this; },
      end() { this.headersSent = true; finish(null); return this; },
    };
    const run = (i: number) => {
      if (done) return;
      if (i >= handlers.length) { finish(null); return; }
      try {
        const out = handlers[i](req, res, (err?: unknown) => { if (err) reject(err); else run(i + 1); });
        if (out && typeof out.then === "function") out.catch(reject);
      } catch (e) { reject(e); }
    };
    run(0);
  });
}
function safeParse(s: string) { try { return JSON.parse(s); } catch { return null; } }

/** Query of the export request minus paging keys, as strings (list handlers read req.query). */
function listQuery(req: Request, drop: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(req.query)) {
    if (drop.includes(k) || v === undefined || v === null) continue;
    out[k] = Array.isArray(v) ? String(v[0]) : String(v);
  }
  return out;
}

async function collectAll(target: unknown, path: string, base: Record<string, string>, authUser: AuthUser,
  pageSize: number, paging: (page: number) => Record<string, string>, res: Response): Promise<any[] | null> {
  const items: any[] = [];
  for (let page = 0; page < 500; page++) {
    const r = await callList(target, path, { ...base, ...paging(page) }, authUser);
    if (r.status !== 200 || !r.body || !Array.isArray(r.body.items)) {
      res.status(r.status === 200 ? 500 : r.status).json(r.body ?? { error: "export_failed" });
      return null;
    }
    items.push(...r.body.items);
    const total = Number(r.body.total ?? items.length);
    if (r.body.items.length < pageSize || items.length >= total) break;
  }
  return items;
}

const JF = new Intl.DateTimeFormat("en-US-u-ca-persian-nu-latn", { timeZone: "Asia/Tehran", year: "numeric", month: "2-digit", day: "2-digit" });
function jalaliDay(v: unknown): string {
  if (!v) return "";
  const s = String(v);
  const d = new Date(/^\d{4}-\d\d-\d\d \d/.test(s) && !/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s.replace(" ", "T") + "Z" : s);
  if (Number.isNaN(d.getTime())) return "";
  const p: Record<string, string> = {};
  for (const x of JF.formatToParts(d)) p[x.type] = x.value;
  return (p.year ?? "") + "/" + (p.month ?? "") + "/" + (p.day ?? "");
}
const txt = (v: unknown) => (v === null || v === undefined ? "" : String(v));
function amount(v: unknown): string {
  const s = txt(v).trim();
  if (!s) return "";
  try { return BigInt(s).toString(); } catch { return s; }
}

function noteCell(n: LastNote | undefined): string {
  if (!n) return "";
  const body = n.text.trim() || (n.attachmentName ? "📎 " + n.attachmentName : "");
  const meta = [n.author, n.createdAtJalali].filter(Boolean).join(" · ");
  return meta ? body + " (" + meta + ")" : body;
}

// ---- labels (same as the list UI) ----
const BUSINESS_STATUS_LABELS: Record<string, string> = {
  waiting_sales: "در انتظار اقدام کارشناس فروش",
  waiting_customer_signature: "در انتظار امضای قرارداد توسط مشتری",
  waiting_registration: "در انتظار اقدام کارشناس ثبت",
  waiting_funder_approval: "در انتظار تایید تامین‌کننده مالی",
  waiting_wallet_charge: "در انتظار تأیید شارژ توسط کارشناس ثبت",
  wallet_charged: "در انتظار تأیید نهایی مدیر",
  canceled: "لغو شده",
  completed: "تکمیل شده",
};
const STATUS_LABELS: Record<string, string> = { requested: "درخواست شده", reviewing: "در حال بررسی", approved: "تأیید شده", rejected: "رد شده" };
const STAGE_LABELS: Record<string, string> = {
  funder_initial_approval: "تصویب مبلغ وام", draft: "پیش‌نویس",
  primary_contract_pending_signature: "در انتظار امضای قرارداد توسط مشتری",
  approved_contract_pending_signature: "امضای قرارداد جایگزین توسط مشتری",
  customer_documents_upload: "بارگذاری مدارک مشتری", customer_documents_review: "بررسی مدارک مشتری",
  guarantor_registration: "ثبت ضامن", guarantor_documents_upload: "بارگذاری مدارک ضامن", guarantor_documents_review: "بررسی مدارک ضامن",
  collateral_upload: "بارگذاری وثیقه", collateral_review: "بررسی وثیقه",
  physical_documents_correction: "رفع نقص مدارک فیزیکی", physical_documents_submission: "ارسال مدارک فیزیکی", physical_documents_review: "بررسی مدارک فیزیکی",
  expert_approval: "ثبت تصمیم تأمین‌کننده مالی", funder_documents_correction: "اصلاح مدارک مردود تأمین‌کننده", funder_result_review: "بررسی نتیجه تامین‌کننده",
  funder_amendment_pending_signature: "در انتظار امضای الحاقیه قرارداد", funder_amendment_review: "بررسی الحاقیه قرارداد",
  admin_approval: "تأیید نهایی مدیر و شارژ اعتبار", wallet_charge_pending: "در انتظار تأیید شارژ توسط کارشناس ثبت",
  final_invoice_pending_signature: "امضای صورت‌حساب نهایی", completed: "تکمیل شده",
};
const ACTION_ROLE_NAMES: Record<string, string> = { salesperson: "کارشناس فروش", registrar: "ثبت‌نام‌کننده", admin: "مدیر سیستم", customer: "مشتری" };
function businessStatus(a: any): string {
  if (a.status === "rejected" || a.cancellationReason) return "canceled";
  return a.businessStatus || "";
}
function planLabel(a: any): string {
  const named = txt(a.planName).trim();
  if (named) return named;
  const snap = txt(a.snapshotPlanName).trim();
  if (snap) return snap;
  return "بدون طرح";
}
function turnLabel(a: any, bs: string): string {
  if (bs === "completed" || bs === "canceled") return "—";
  if (a.actionRequired) return "شما";
  if (bs === "waiting_customer_signature") return "مشتری";
  return a.actionRole ? ACTION_ROLE_NAMES[a.actionRole] ?? a.actionRole : "—";
}
const CUSTOMER_STATUS: Record<string, string> = { in_progress: "در حال انجام", completed: "اتمام", cancelled: "لغو شده" };
const PRIORITY: Record<string, string> = { "1": "اولویت ۱", "2": "اولویت ۲", "3": "اولویت ۳" };

function customerContacts(ids: number[]): Map<number, { phone: string; national: string }> {
  const out = new Map<number, { phone: string; national: string }>();
  const list = [...new Set(ids.filter((n) => Number.isSafeInteger(n) && n > 0))];
  for (let i = 0; i < list.length; i += 500) {
    const chunk = list.slice(i, i + 500);
    for (const r of queryRows<any>("SELECT id, phone, national_code FROM customers WHERE id IN (" + chunk.map(() => "?").join(",") + ")", chunk)) {
      out.set(Number(r.id), { phone: txt(r.phone), national: txt(r.national_code) });
    }
  }
  return out;
}
/** Merged customers: the list shows the surviving customer's data. */
function survivorOf(ids: number[]): Map<number, number> {
  const out = new Map<number, number>();
  const list = [...new Set(ids.filter((n) => Number.isSafeInteger(n) && n > 0))];
  for (let i = 0; i < list.length; i += 500) {
    const chunk = list.slice(i, i + 500);
    for (const r of queryRows<any>(
      "SELECT c.id, COALESCE(m.survivor_customer_id, c.id) sid FROM customers c LEFT JOIN customer_merge_audit m ON m.source_customer_id=c.id WHERE c.id IN (" + chunk.map(() => "?").join(",") + ")", chunk)) {
      out.set(Number(r.id), Number(r.sid));
    }
  }
  return out;
}

function sendXlsx(res: Response, buf: Buffer, base: string) {
  const day = tehranJalaliFileDay();
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", "attachment; filename=\"" + base + "-" + day + ".xlsx\"; filename*=UTF-8''" + encodeURIComponent(base + "-" + day + ".xlsx"));
  res.setHeader("Cache-Control", "private, no-store");
  res.send(buf);
}

const gate = (req: Request, res: Response, next: () => void) => {
  if (!excelExportOn()) { res.status(404).json({ error: "not_found", message: "پیدا نشد." }); return; }
  next();
};

export const LOAN_HEADERS = ["شماره پرونده", "شناسه مشتری", "نام مشتری", "موبایل", "کد ملی", "طرح", "مبلغ درخواستی (تومان)", "مدت (ماه)", "مبلغ مصوب (تومان)",
  "وضعیت", "مرحله", "نوبت اقدام", "کارشناس فروش", "ثبت‌کننده", "تاریخ ثبت", "آخرین یادداشت"];
export const CUSTOMER_HEADERS = ["شناسه مشتری", "نام", "موبایل", "کد ملی", "وضعیت", "اولویت", "طرح‌های پیشنهادی", "کارشناس فروش", "آخرین تماس", "تاریخ ثبت", "شهر"];

router.get("/admin-excel-export/loan-applications.xlsx", gate, requireAdmin, async (req, res) => {
  try {
    const u = user(res)!;
    const q = listQuery(req, ["page", "limit", "mode"]);
    const items = await collectAll(loanApplicationsRouter, "/loan-applications", q, u, 100, (p) => ({ page: String(p + 1), limit: "100" }), res);
    if (!items) return;
    const surv = survivorOf(items.map((a) => Number(a.customerId)));
    const contacts = customerContacts([...surv.values()]);
    const notes = lastNoteOn() ? latestNotes(items.map((a) => Number(a.id))) : null;
    const rows = items.map((a) => {
      const bs = businessStatus(a);
      const c = contacts.get(surv.get(Number(a.customerId)) ?? Number(a.customerId));
      const duration = a.durationMonths ?? a.requestedDurationMonths;
      const fromBaleEmpty = a.fromBale && (!txt(a.requestedAmount).trim() || amount(a.requestedAmount) === "0");
      const statusLabel = bs && BUSINESS_STATUS_LABELS[bs] ? BUSINESS_STATUS_LABELS[bs] : STATUS_LABELS[a.status] || txt(a.status);
      const stage = bs !== "canceled" && bs !== "completed" ? (a.stage ? STAGE_LABELS[a.stage] ?? a.stage : "") : "";
      const row = [txt(a.id), txt(a.customerId), txt(a.customerName), c?.phone ?? "", c?.national ?? "", planLabel(a),
        fromBaleEmpty ? "" : amount(a.requestedAmount), duration ? txt(duration) : "", amount(a.approvedAmount),
        statusLabel, stage, turnLabel(a, bs), txt(a.customerSalespersonName) || "بدون تخصیص",
        a.salespersonNameSnapshot && a.salespersonNameSnapshot !== a.customerSalespersonName ? txt(a.salespersonNameSnapshot) : "",
        jalaliDay(a.createdAt)];
      row.push(notes ? noteCell(notes.get(Number(a.id))) : "");
      return row;
    });
    const headers = notes ? LOAN_HEADERS : LOAN_HEADERS.slice(0, -1);
    sendXlsx(res, buildXlsx(headers, rows, "درخواست‌های تسهیلات"), "darkhast-haye-tashilat");
  } catch (e) {
    if (!res.headersSent) res.status(500).json({ error: "export_failed" });
  }
});

router.get("/admin-excel-export/customers.xlsx", gate, requireAdmin, async (req, res) => {
  try {
    const u = user(res)!;
    const q = listQuery(req, ["limit", "offset"]);
    const items = await collectAll(crmRouter, "/customers", q, u, 1000, (p) => ({ limit: "1000", offset: String(p * 1000) }), res);
    if (!items) return;
    const rows = items.map((c) => {
      const plans = Array.isArray(c.suggestedPlans) ? c.suggestedPlans.map((p: any) => txt(p?.name)).filter(Boolean).join("، ") : "";
      return [txt(c.id), txt(c.name), txt(c.phone), txt(c.nationalCode), CUSTOMER_STATUS[c.status] ?? txt(c.status),
        c.priority ? PRIORITY[String(c.priority)] ?? txt(c.priority) : "بدون اولویت",
        c.noPlanFit ? "بدون طرح مناسب" : plans, txt(c.salespersonName) || "بدون کارشناس",
        c.lastCallAt ? (jalaliTehran(c.lastCallAt) ?? "") : "", jalaliDay(c.createdAt), txt(c.city)];
    });
    sendXlsx(res, buildXlsx(CUSTOMER_HEADERS, rows, "مشتریان"), "list-moshtarian");
  } catch (e) {
    if (!res.headersSent) res.status(500).json({ error: "export_failed" });
  }
});

// ---- t1312: «در انتظار ثبت» (request drafts queue on /loan-applications?tab=pending) ----
// Same gate (flag.admin_excel_export_v1 → 404 when OFF) and same permission (admin only) as the other exports.
// Rows = exactly what the queue shows for the same search / scope: open drafts, then (admin) «هزینه‌ی واریزشده بدون پرونده»,
// then «پیش‌ثبت‌نام قدیمی» cases. Read-only: calls the same lib functions as GET /loan-request-drafts.
export const PENDING_HEADERS = ["نوع ردیف", "شناسه مشتری", "نام مشتری", "موبایل", "کد ملی", "طرح", "مبلغ درخواستی (تومان)", "مدت (ماه)",
  "مرحله", "هزینه‌ی پرونده", "مبلغ هزینه‌ی پرونده (تومان)", "تاریخ واریز هزینه", "کارشناس فروش", "ایجادکننده", "منبع", "وضعیت",
  "مدت انتظار (ساعت)", "تاریخ ایجاد", "آخرین ذخیره", "شماره پرونده"];
const LEGACY_STATUS: Record<string, string> = { requested: "درخواست‌شده", rejected: "ردشده", approved: "تأییدشده", cancelled: "لغوشده" };
const jt = (v: unknown) => (v ? jalaliTehran(v) ?? "" : "");

router.get("/admin-excel-export/pending-registrations.xlsx", gate, requireAdmin, async (req, res) => {
  try {
    const u = user(res)!;
    const scope = req.query.scope === "mine" ? "mine" : "all";
    const search = typeof req.query.search === "string" ? req.query.search.slice(0, 80) : undefined;
    const paidOnly = req.query.paid === "1" || req.query.paid === "true";
    const drafts = listDrafts(u, { scope, paidOnly, search });
    const orphans = listOrphanPaidFees(u, { scope, search });
    const legacy = paidOnly ? [] : listLegacyPreRegistrations(u, { scope, search });
    const ids = [...drafts, ...orphans, ...legacy].map((x: any) => Number(x.customerId));
    const contacts = customerContacts(ids);
    const nat = (id: unknown) => contacts.get(Number(id))?.national ?? "";
    const rows: string[][] = [];
    for (const d of drafts as any[]) {
      const p = d.payload ?? {};
      rows.push(["درخواست نیمه‌کاره", txt(d.customerId), txt(d.customerName), txt(d.customerPhone), nat(d.customerId), txt(d.planName),
        amount(p.amount), txt(p.duration), "مرحله " + d.step + " از " + d.totalSteps + (d.stepLabel ? " · " + d.stepLabel : ""),
        d.paid ? "واریز شده" : "واریز نشده", d.paid ? amount(d.feeAmountToman) : "", jt(d.feePaidAt),
        txt(d.salespersonName) || "بدون کارشناس", txt(d.createdByName), d.source === "portal" ? "پرتال مشتری" : "CRM", "در انتظار ثبت",
        txt(d.waitingHours), jt(d.createdAt), jt(d.updatedAt), ""]);
    }
    for (const o of orphans as any[]) {
      rows.push(["هزینه‌ی واریزشده بدون پرونده", txt(o.customerId), txt(o.customerName), txt(o.customerPhone), nat(o.customerId), txt(o.planName),
        "", "", "", "واریز شده", amount(o.amountToman), jt(o.paidAt), txt(o.salespersonName) || "بدون کارشناس", txt(o.chargedByName),
        o.byCustomer ? "پرتال مشتری" : "کارشناس", "هزینه‌ی واریزشده بدون پرونده", txt(o.waitingHours), "", "", ""]);
    }
    for (const a of legacy as any[]) {
      rows.push(["پیش‌ثبت‌نام قدیمی", txt(a.customerId), txt(a.customerName), txt(a.customerPhone), nat(a.customerId), txt(a.planName),
        amount(a.requestedAmount), a.durationMonths ? txt(a.durationMonths) : "", "پیش‌نویس", "", "", "",
        txt(a.salespersonName) || "بدون کارشناس", txt(a.requestedByName), "", LEGACY_STATUS[a.status] ?? txt(a.status),
        txt(a.waitingHours), jt(a.createdAt), jt(a.updatedAt), txt(a.applicationId)]);
    }
    sendXlsx(res, buildXlsx(PENDING_HEADERS, rows, "در انتظار ثبت"), "dar-entezar-sabt");
  } catch (e) {
    if (!res.headersSent) res.status(500).json({ error: "export_failed" });
  }
});

export default router;
