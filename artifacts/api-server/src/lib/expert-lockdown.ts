/**
 * expert_lockdown (assistants54, Mohammad 2026-10-28 09:37 Tehran): while flag.expert_lockdown = '1' (call_queue_settings),
 * the three sales experts Kazemi (user 8 / sp 6), Hasani (user 2 / sp 3) and Ghasemi (user 3 / sp 4) may use ONLY
 * «کارهای امروز من», «پرونده‌های من», «دستور پرداخت», «خرید کالا» and the messengers. Every other staff API returns
 * 403 expert_lockdown. A single customer (page + its APIs, by path /customers/:id…, query or body customerId) is open only if
 *  (a) it is in the expert's own daily plan for today, (b) this expert answered a VoIP/Simotel incoming call for that
 *  customer today (Tehran day) — or a live incoming is still ringing them, (c) the expert's own «تماس ورودی» search found it
 *  (own customer only) in the last EL_GRANT_MINUTES, or (d) it is the expert's own customer with one of their cases
 *  (loan application, goods purchase or payment order); otherwise 403 expert_lockdown_customer.
 * Call report / call result / note saves (POST /calls and sibling report/note paths) are also allowed for any customer
 * the expert owns (t810u «محدودیت مشتریان من رو فعلا بردار», confirmed t830u), even when that customer is not on
 * today's list. That does not open other write families (loan apps, transfers, …). Trainees 27/31 stay locked.
 * Everybody else (admins, trainees, registrars, Milad, user 29, the assistant runner tokens) never reaches any check here:
 * the guard returns next() before touching the DB. Flag OFF (or absent) = old behaviour exactly.
 * «تماس ورودی دارم»: exact full mobile or exact full name only; never a list; rate-limited; every click/search is logged
 * (el_incoming_log — the query is stored only as an HMAC hash, never raw). SEARCH-C: another expert's customer (full number only) → customer name +
 * owner name; the owner gets a CRM bell + a top Today item «تماس با مشتری ارجاعی» only when the caller presses «ارجاع» (no SMS, no Bale, nothing to the customer).
 */
import type { AuthUser } from "./auth";
import { cpOn } from "./credit-panel";
import { crOn } from "./credit-report";
import { paOn } from "./plan-advisor";
import { vcFlagOn } from "./voip-call";
import { s132FlagOn } from "./simotel132";
import { s132bFlagOn } from "./simotel132b";
import { rvLockdownIds } from "./reminder-voip";
import { createHmac, randomBytes } from "node:crypto";
import type { NextFunction, Request, Response } from "express";
import { crmDb, execute, queryRow, queryRows, runTransaction } from "./crm-db";
import { cqRaw } from "./call-queue";
import { dpToday } from "./daily-plan";
import { exactLookupOf } from "./cross-owner-search";
import { MANAGER_TRAINEE_SALESPERSON_IDS } from "./assistant-manager";
import { teamExpertUserMap, isTraineeSalesperson } from "./multi-team";
import { insertCustomerRecord } from "./customer-create";
import { normalizeCustomerMobile } from "./customer-integrity";
import { ssOn } from "./sales-shell";
import { csOn } from "./call-summary-fields-core";
import { sf480OpenLists } from "./sales-fixes-480000";
import { psFlagOn, psIsStatusPriorityOnlyBody } from "./sales-experts-priority-status";
import { bvaCanAccessSalesperson } from "./bale-view-as";
import { smcAccessScope, smcCanViewCustomer, smcCanEditCustomer, smcCanEditLoanFile } from "./smc-access-scope";
const csOnSafe = (id: number) => { try { return csOn(id); } catch { return false; } };

export const EL_FLAG_KEY = "flag.expert_lockdown";
/** users.id → their salespersons.id (checked against the session: a user whose salespersonId differs is not locked). */
export const EL_USERS: Readonly<Record<number, number>> = { 8: 6, 2: 3, 3: 4 };
/** Trainees and user 29 never get the own-customer call-save relaxation (they also never match elTarget). */
const EL_CALL_SAVE_STILL_LOCKED = new Set([27, 29, 31]);
/** Flag OFF: the three original experts. Flag ON: every member of an enabled sales team. */
export function elUsers(): Readonly<Record<number, number>> {
  try { return teamExpertUserMap(EL_USERS); } catch { return EL_USERS; }
}
export const EL_GRANT_MINUTES = 30;
export const EL_SEARCH_LIMIT = 12;           // searches per user per window
export const EL_SEARCH_WINDOW_MS = 10 * 60_000;
export const EL_BELL_WINDOW_MS = 30 * 60_000; // at most one owner bell per caller + customer in this window
export const EL_ADMIN_USER_IDS = [1, 5];
/** Dashboard routes (hrefs) the locked experts keep. */
export const EL_ALLOWED_PAGES = ["/today", "/loan-applications", "/payment-orders", "/goods-purchases", "/messengers", "/internal-chat", "/bale-bot", "/sales-performance", "/customer-segments", "/sales-kpi", "/my-work"];
/** SALES-FIXES 480000 (t810u «محدودیت … مشتریان من رو فعلا بردار»): «مشتریان من» (/customers, own customers only) opens at any step.
 *  Only these pages change; the rest of the lockdown stays. flag.sf480_open_lists = '0' → the old list. */
export const elAllowedPages = (): string[] => sf480OpenLists() ? [...EL_ALLOWED_PAGES, "/customers"] : [...EL_ALLOWED_PAGES];

type U = { id: number; role: string; salespersonId: number | null; fullName?: string | null; customerScope?: string };

export const elFlagOn = (): boolean => { try { return cqRaw(EL_FLAG_KEY) === "1"; } catch { return false; } };
export const elTarget = (u: U | null | undefined): boolean => {
  const map = elUsers();
  return Boolean(u && u.role === "salesperson" && map[Number(u.id)] != null && Number(u.salespersonId) === map[Number(u.id)]);
};
export const elLocked = (u: U | null | undefined): boolean => elTarget(u) && elFlagOn();

let ready = false;
export function ensureElSchema(): void {
  if (ready) return;
  crmDb.exec(`CREATE TABLE IF NOT EXISTS el_incoming_log(id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, salesperson_id INTEGER,
      action TEXT NOT NULL, query_kind TEXT, query_hash TEXT, result TEXT, customer_id INTEGER, owner_salesperson_id INTEGER,
      notified INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS idx_el_incoming_user ON el_incoming_log(user_id, created_at);
    CREATE TABLE IF NOT EXISTS el_grants(id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, customer_id INTEGER NOT NULL,
      source TEXT NOT NULL, granted_at TEXT NOT NULL, expires_at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS idx_el_grants_user ON el_grants(user_id, customer_id, expires_at);
    -- SEARCH-65b: additive plain-column index for «تماس ورودی داشتم» live search (own customers by salesperson, phone stored normalized 09xxxxxxxxx).
    CREATE INDEX IF NOT EXISTS idx_customers_sp_phone ON customers(salesperson_id, phone);
    -- SEARCH-C: «ارجاع» of another expert's customer (full number only) → owner bell + «تماس با مشتری ارجاعی» on top of the owner's Today (daily-plan dpRefresh).
    CREATE TABLE IF NOT EXISTS el_referrals(id INTEGER PRIMARY KEY AUTOINCREMENT, from_user_id INTEGER NOT NULL, from_salesperson_id INTEGER, customer_id INTEGER NOT NULL,
      owner_salesperson_id INTEGER NOT NULL, owner_user_id INTEGER NOT NULL, day TEXT NOT NULL, created_at TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS idx_el_referrals_owner ON el_referrals(owner_salesperson_id, day);
    CREATE INDEX IF NOT EXISTS idx_el_referrals_from ON el_referrals(from_user_id, created_at);`);
  ready = true;
}

/* ---------------- customer access (a)/(b)/(c) ---------------- */
/** Tehran day bounds, same convention as dci-queue (fixed +03:30, no DST). */
function elTehranDayBounds(now: Date): { start: string; end: string } {
  const day = dpToday(now);
  return { start: new Date(`${day}T00:00:00+03:30`).toISOString(), end: new Date(`${day}T23:59:59.999+03:30`).toISOString() };
}
/** Same mobile key as customerMatcher / normalizePhone (0 + 10 or 11 digits). */
function elPhoneKey(raw: unknown): string | null {
  const n = normalizeCustomerMobile(raw);
  return /^0\d{9,10}$/.test(n) ? n : null;
}
/** Incoming call this expert answered today (or a live incoming still on their extension) — in-scope for the rest of the Tehran day.
 *  Matches the event's customer_id, or (t848u) an unlinked event (customer_id IS NULL) whose phone is this customer's number.
 *  No write: a missed ingest link still opens the same customer for this expert. A different number does not. */
function elAnsweredIncomingToday(u: U, customerId: number, now: Date): boolean {
  if (!queryRow("SELECT 1 x FROM sqlite_master WHERE type='table' AND name='voip_after_call_events'")) return false;
  const { start, end } = elTehranDayBounds(now);
  const evs = queryRows<{ customer_id: number | null; phone: string | null }>(
    `SELECT customer_id, phone FROM voip_after_call_events
      WHERE expert_user_id=?
        AND lower(direction) IN ('incoming','inbound')
        AND (upper(trim(status))='ANSWERED' OR is_live=1)
        AND julianday(started_at)>=julianday(?) AND julianday(started_at)<=julianday(?)`,
    [Number(u.id), start, end],
  );
  if (evs.some((e) => e.customer_id != null && Number(e.customer_id) === Number(customerId))) return true;
  const row = queryRow<{ phone: string | null }>("SELECT phone FROM customers WHERE id=? AND merged_into_customer_id IS NULL", [customerId]);
  const keys = new Set<string>();
  const want = elPhoneKey(row?.phone);
  if (want) keys.add(want);
  try {
    const extras = queryRows<{ phone: string }>("SELECT phone FROM customer_phones WHERE customer_id=?", [customerId]);
    for (const x of extras) { const k = elPhoneKey(x.phone); if (k) keys.add(k); }
  } catch { /* table created lazily */ }
  if (!keys.size) return false;
  return evs.some((e) => { const k = elPhoneKey(e.phone); return e.customer_id == null && k != null && keys.has(k); });
}
export function elCustomerAccess(u: U, customerId: number, now = new Date()): "plan" | "incoming" | "registered" | "case" | "delegated" | null {
  const sp = Number(u.salespersonId);
  if (queryRow("SELECT 1 x FROM sqlite_master WHERE type='table' AND name='dp_items'") &&
      queryRow("SELECT 1 x FROM dp_items i JOIN dp_plans p ON p.id=i.plan_id WHERE p.salesperson_id=? AND p.day=? AND i.customer_id=? LIMIT 1", [sp, dpToday(now), customerId])) return "plan";
  if (elAnsweredIncomingToday(u, customerId, now)) return "incoming";
  ensureElSchema();
  const own = queryRow<{ salesperson_id: number | null }>("SELECT salesperson_id FROM customers WHERE id=? AND merged_into_customer_id IS NULL", [customerId]);
  if (!own) return null;
  if (Number(own.salesperson_id) !== sp) {
    // t927: Hasani (etc.) may open Kazemi/Ghasemi files when flag.bale_view_as_v1 is on and the grant lists those owners. Ownership is unchanged.
    if (bvaCanAccessSalesperson(u, own.salesperson_id)) return "delegated";
    return null;
  }
  if (queryRow("SELECT 1 x FROM el_grants WHERE user_id=? AND customer_id=? AND expires_at>? LIMIT 1", [Number(u.id), customerId, now.toISOString()])) return "incoming";
  // NEWCUST-65 (= incoming2-59 (d)): a customer this expert registered through «تماس ورودی داشتم › ثبت مشتری جدید» (still their own).
  if (queryRow("SELECT 1 x FROM el_incoming_log l JOIN customers c ON c.id=l.customer_id WHERE l.user_id=? AND l.customer_id=? AND l.action='new_create' AND l.result='created' AND c.registered_by=? LIMIT 1",
    [Number(u.id), customerId, Number(u.id)])) return "registered";
  if (queryRow("SELECT 1 x FROM loan_applications WHERE customer_id=? AND deleted_at IS NULL LIMIT 1", [customerId])) return "case";
  if (queryRow("SELECT 1 x FROM goods_purchases WHERE customer_id=? LIMIT 1", [customerId])) return "case";
  if (queryRow("SELECT 1 x FROM sqlite_master WHERE type='table' AND name='customer_payment_orders'") &&
      queryRow("SELECT 1 x FROM customer_payment_orders WHERE customer_id=? LIMIT 1", [customerId])) return "case";
  return null;
}

/* ---------------- API guard ---------------- */
/** API families the five allowed areas need (paths are relative to /api). Customer-bearing requests are re-checked below. */
const ALLOW: RegExp[] = [
  // session / profile / shell
  /^\/(session|me|logout|profile)(\/|$)/, /^\/avatars(\/|$)/, /^\/users\/\d+\/avatar$/, /^\/healthz$/, /^\/roles\/me$/,
  /^\/expert-lockdown\//, /^\/files-carousel(\/|$)/, /^\/reminder-must\/(config|feed|snooze|\d+\/(shown|complete))$/, // REMINDER-B (handlers scope to own reminders)
  // shell reads that list no customers (feature switches / telemetry / staff names / form options)
  /^\/(lead-annotator|registrar-view)\/me$/, /^\/page-usage(\/config)?$/, /^\/voip\/config$/, /^\/salespersons$/, /^\/team-sales\/config$/,
  /^\/lead-intake\/options$/, /^\/customer-tags$/, /^\/consult-options$/, /^\/call-queue\/discipline\/me$/,
  // bell
  /^\/site-notifications(\/|$)/,
  // «کارهای امروز من» + the call form (outcome / one-line note) + voice-to-text + after-call
  /^\/daily-plans\/(today|config|calls|items)(\/|$)/, /^\/call-queue\/(config|pre-call|after-save|pending|calls|reminders|suggestions)(\/|$)/,
  /^\/voice-notes(\/|$)/, /^\/voip\/after-call(\/|$)/,
  // FIRSTCALL-62: the first-call form's city autocomplete (city names only; ?customerId= is still checked below).
  /^\/team-sales\/cities$/, /^\/team-sales\/first-call-incomplete\/\d+$/, // incoming2-59 (read-only, own customers only)
  // «پرونده‌های من» + «خرید کالا» + «دستور پرداخت» (+ the reads used inside them)
  /^\/file-detail-v1\/(me|files\/\d+\/link-resends)$/, // file-detail v1.1 (flagged; the route re-checks the customer owner)
  /^\/loan-applications(\/|$)/, /^\/loan-request-drafts(\/|$)/, /^\/applications(\/|$)/, /^\/loan-plans(\/|$)/, /^\/loan-plan-rates(\/|$)/,
  /^\/loan-options(\/|$)/, /^\/plan-quote(\/|$)/, /^\/filing-fee(\/|$)/, /^\/identity-documents(\/|$)/, /^\/credit-checks(\/|$)/, /^\/smart-filing\/eligibility\/\d+$/,
  /^\/goods-purchases(\/|$)/, /^\/goods-documents(\/|$)/, /^\/payment-orders(\/|$)/, /^\/contracts\/[^/]+/, /^\/contract-updates(\/|$)/,
  // messengers + internal chat + the assistant chat drawer
  /^\/bale(\/|$)/, /^\/bale-bot\/(?!admin\/)/, /^\/messengers(\/|$)/, /^\/internal-chat(\/|$)/, /^\/assistant\/(mine|prefs)$/, /^\/assistant\/threads\/\d+\/messages$/,
  // REMINDER-68: the assistant's suggestion buttons (each handler scopes itself to the caller's own thread / proposal / reminder).
  /^\/assistant\/threads\/\d+\/read$/, /^\/assistant\/messages\/\d+\/action$/, /^\/assistant\/reminder-proposals\/\d+\/decide$/,
  /^\/reminders\/\d+\/acknowledge$/,
  // REMINDERS-FOLLOW: own open reminders / read-only hand-off rows / shared labels (handlers scope to the caller).
  /^\/reminders\/(labels|follow-feed|handoffs)$/,
  // SALES-SHELL v2: the shell flag + the dock counts (own reminders / DND end only; no customer rows).
  /^\/sales-shell\/me$/, /^\/nav-badges$/,
  // customers-priority-kanban v1: flag probe only (no customer rows). OFF still 404s from the route.
  /^\/customers-priority-kanban\/me$/,
  /^\/plan-advisor\/me$/,
  // t1113: the popup queue + its «متوجه شدم» (own queue only; both flags OFF → empty list / 404)
  /^\/news\/(pending|ack)$/,
  /^\/plan-advisor\/customers$/,
  // Instant credit check: its per-user flag read only (no customer rows; the check routes are customer routes above).
  /^\/instant-credit-check\/me$/,
  // REMINDER-68: «ارتقا به اولویت ۱» card's closer preview (?customerId= is still checked below, own customers only).
  /^\/sales\/next-closer$/,
  // sales-performance v1: own report only (handlers re-check; other experts stay 403).
  /^\/sales-performance(\/|$)/,
  // customer-segments v1: own customers only (handlers re-check; other owners stay 403). Same pattern as sales-performance.
  /^\/customer-segments(\/|$)/,
  // sales-kpi v1: own + team totals only (handlers re-check; other experts stay 403).
  /^\/sales-kpi(\/|$)/,
  // عملکرد من v1.1: own report only (handlers re-check; no colleague names).
  /^\/my-work(\/|$)/,
  // SALES-FIXES 480000: centred search + «مشتریان من» (handlers scope to the caller's own customers).
  /^\/sales-fixes\/(search|my-customers|cases|me)$/,
  // «فضای کار بله» v1.0 (flag.bale_workspace_v1; OFF → the route 404s): own chats / own customers only, handlers re-check.
  // /bale-workspace/customers/<id>/… also goes through the single-customer rule below (path id). /admin/… is manager-only in the handler.
  // t1006 «برچسب‌های مشاوره» (flag.consult_tags_v1; OFF → 404): handlers re-check the FSD-36 write scope; /consult-tags/customers/<id>/… also goes through the single-customer rule below. Definitions are manager-only in the handler.
  /^\/consult-tags(\/|$)/,
  /^\/bale-workspace\/(me|plans|training|training\/\d+\/file|invites\/\d+|chats\/\d+\/(context|wallet|stars|credit-rank|plan-terms|invite|training\/\d+)|customers\/\d+\/(brief|invite))$/,
];
/** REMINDER-68: the expert's own (not merged) customer — opens READ of the file/history/notes, «ثبت یادآور» and «ارتقا به اولویت ۱»
 *  for every own customer (not only today's list). The customers list/menu stays closed; other experts' customers stay 403/404. */
export function elOwnCustomer(u: U, customerId: number): boolean {
  const r = queryRow<{ salesperson_id: number | null }>("SELECT salesperson_id FROM customers WHERE id=? AND merged_into_customer_id IS NULL", [customerId]);
  return Boolean(r && u.salespersonId != null && Number(r.salesperson_id) === Number(u.salespersonId));
}
/** REMINDER-B (v1.3): while flag.reminder_must = '1', the mandatory popup's call save (POST /calls) is open for the expert's OWN customer
 *  that has one of THEIR open reminders already due in the popup queue (due at/after the flag was switched on). Nothing else opens. */
export function elMustReminderCustomer(u: U, customerId: number, now = new Date()): boolean {
  try {
    const f = queryRow<{ value: string; updated_at: string }>("SELECT value, updated_at FROM call_queue_settings WHERE key='flag.reminder_must'");
    if (!f || f.value !== "1" || !elOwnCustomer(u, customerId)) return false;
    return Boolean(queryRow(`SELECT 1 x FROM reminders WHERE user_id=? AND customer_id=? AND done=0 AND voided_at IS NULL AND closed_at IS NULL
      AND julianday(remind_at) <= julianday(?) AND julianday(remind_at) >= julianday(?) LIMIT 1`, [Number(u.id), customerId, now.toISOString(), f.updated_at]));
  } catch { return false; }
}
/** The single-customer page and its APIs: allowed only for an accessible customer. */
const CUSTOMER_PATH = /(?:^|\/)customers\/(\d+)(?=\/|$)/g;
const idsOf = (req: Request): number[] => {
  const out: number[] = [];
  for (const m of req.path.matchAll(CUSTOMER_PATH)) out.push(Number(m[1]));
  const add = (v: unknown) => { const n = Number(v); if (Number.isSafeInteger(n) && n > 0) out.push(n); };
  const qy = req.query as Record<string, unknown>;
  for (const k of ["customerId", "customer_id"]) if (typeof qy?.[k] === "string") add(qy[k]);
  const b = req.body as Record<string, unknown> | undefined;
  if (b && typeof b === "object" && !Array.isArray(b)) {
    for (const k of ["customerId", "customer_id"]) if (b[k] != null) add(b[k]);
    if (Array.isArray(b.customerIds)) for (const v of b.customerIds) add(v);
  }
  return [...new Set(out)];
};
const deny = (res: Response, error: string, message: string) => void res.status(403).json({ error, message });

function smcWriteAllowed(user: U, customerId: number, path: string): boolean | null {
  const u = user as unknown as AuthUser;
  const viaCust = smcCanEditCustomer(u, customerId, "customers");
  if (viaCust === false) return false;
  if (viaCust === true) return true;
  const mid = path.match(/\/loan-applications\/(\d+)/);
  if (mid) {
    const viaLoan = smcCanEditLoanFile(u, Number(mid[1]));
    if (viaLoan === false) return false;
    if (viaLoan === true) return true;
  }
  return viaCust;
}
export function expertLockdownGuard(req: Request, res: Response, next: NextFunction): void {
  const u = res.locals.authUser as U | undefined;
  if (!elTarget(u)) { next(); return; }            // everybody else: no DB read, no change
  if (!elFlagOn()) { next(); return; }
  if (res.locals.paLockdownBypass) { next(); return; } // t961: a per-user page grant (page-access) opens that page's own endpoints; set by pageAccessLockdownBypass
  const path = req.path.replace(/\/+$/, "") || "/";
  // NEWCUST-65: the first-call mirror scopes itself (call by this expert, customer theirs or just moved by them to Kazemi),
  // so a P2/P3 customer that left them in the same save can still get its «منتقل شد» entry.
  // call-transcripts v1.1 (only while flag.call_transcripts.ui = 1): the customer page's «متن و خلاصه‌ی تماس» follows the same
  // single-customer rule as the customer page itself; nothing else under /call-transcripts opens for a locked expert.
  // VOIP-CALL (flag.voip_call for this user only): «تماس از تلفن ویپ» + the customer's call history follow the same single-customer rule.
  // cs-fields v1 (flag.call_summary_fields_v1[.user.<id>] only): «موارد اجباری» on the call view / file follow the same single-customer rule.
  // REMINDER-VOIP (flag.reminder_voip for this user only): «تماس» on an own reminder = the same single-customer rule as the VoIP click call.
  const isRead = req.method === "GET" || req.method === "HEAD";
  const mcCaseIds = mcLockdownIds(req, path);
  const isMcCaseRead = Boolean(mcCaseIds && /^\/multi-case\/cases\/\d+$/.test(path));
  const ctIds = ctLockdownIds(req, path, Number(u!.id)) ?? vcLockdownIds(req, path, Number(u!.id)) ?? csLockdownIds(req, path, Number(u!.id)) ?? rvLockdownIds(req.method, path, Number(u!.id)) ?? mcCaseIds ?? dciLockdownIds(req, path) ?? shLockdownIds(req, path) ?? crLockdownIds(req, path);
  if (ctIds) {
    for (const id of ctIds) {
      const smcView = isRead && (smcCanViewCustomer(u!, id, "customers") || (isMcCaseRead && smcCanViewCustomer(u!, id, "loan_files")));
      const smcWrite = isRead ? null : smcWriteAllowed(u!, id, path);
      if (!isRead && smcWrite === false)
        return deny(res, "expert_lockdown_customer", "این پرونده برای شما فقط مشاهده است.");
      if (!elCustomerAccess(u!, id) && !elOwnCustomer(u!, id) && !smcView && smcWrite !== true)
        return deny(res, "expert_lockdown_customer", "این مشتری فعلاً برای شما باز نیست (فقط مشتری‌های «کارهای امروز»، پرونده‌های خودت یا «تماس ورودی»).");
    }
    next(); return;
  }
  const ids = path === "/expert-lockdown/incoming/first-call-logged" ? [] : idsOf(req);
  const customerRoute = /^\/(lead-intake\/)?customers\/\d+(\/|$)/.test(path) || /^\/team-sales\/customers\/\d+(\/|$)/.test(path)
    || /^\/instant-credit-check\/customers\/\d+\/checks(\/|$)/.test(path) // instant credit check: same customer checks as /customers/:id/credit-checks
    || (/^\/credit-panel\/customers\/\d+(\/(inquiry|birth-date))?$/.test(path) && cpOn()) // credit-panel v1 (flag ON only): the same single-customer rule
    || (/^\/plan-advisor\/(suggest|quote|conditions)$/.test(path) && paOn()); // plan-advisor v1: same single-customer rule; picker is allowlisted and scoped to the today short list
  // POST /calls (the normal call form, incl. «خارج از لیست») and POST /voip/calls (click-to-call) carry the customer in the body.
  const customerWrite = req.method === "POST" && /^\/(calls|voip\/calls|voip\/click-to-call)$/.test(path);
  const listedCustomerRead = req.method === "GET" && ids.length === 1 && EL_CUSTOMER_SCOPED_READS.some((re) => re.test(path));
  // REMINDER-68: «ثبت یادآور» (POST /reminders: own customer, or no customer = personal) and «done» (PATCH /reminders: the handler scopes to user_id).
  const reminderWrite = (req.method === "POST" || req.method === "PATCH") && path === "/reminders";
  const upgradeWrite = req.method === "POST" && /^\/customers\/\d+\/(upgrade-priority|priority|reactivate)$/.test(path); // + REMINDERS-FOLLOW reactivate (owner)
  // sales-experts-priority-status v1: a status/priority-only PATCH on an OWN customer is allowed
  // while the flag is ON (same ownLevel as upgrade/reactivate). Other fields stay on the today/incoming/case rule.
  const psWrite = req.method === "PATCH" && /^\/customers\/\d+$/.test(path) && psFlagOn(Number(u!.id)) && psIsStatusPriorityOnlyBody(req.body);
  // CS-OWNQ (Mohammad t877s3596 «آره، بتونه ثبت کنه»): ارزیابی + طرح‌ها for the expert's OWN customer even when it is not on
  // today's list: the first-call form (qualify + its preview / plan step), its «ویرایش», «ذخیره‌ی پرونده» (file-card answers) and
  // «اطلاعات مشاوره». Other experts' customers stay 403; every other write keeps the today / incoming / case rule; handlers re-check.
  // Shipped with «موارد اجباری»: only while flag.call_summary_fields_v1 is on for the caller (flag off → the old lockdown, unchanged).
  const ownQualifyWrite = ((req.method === "POST" && EL_OWN_QUALIFY_WRITES.some((re) => re.test(path)))
    || (req.method === "PATCH" && /^\/customers\/\d+\/consult-profile$/.test(path))) && csOnSafe(u!.id);
  // t810u / t830u: call report, call result or note for ANY own customer, not only today's list.
  // Today's answered incoming still opens the same saves via elCustomerAccess "incoming" (even if not the owner).
  // Trainees 27/31 stay locked; user 29 is never a target and is excluded here as well.
  const ownCallWrite = !EL_CALL_SAVE_STILL_LOCKED.has(Number(u!.id)) && (
    (req.method === "POST" && /^\/(calls|voip\/calls|voip\/click-to-call)$/.test(path))
    || (req.method === "POST" && /^\/calls\/\d+\/report$/.test(path))
    || (req.method === "POST" && /^\/voip\/after-call\/\d+\/report$/.test(path))
    || (req.method === "POST" && /^\/daily-customer-inline\/customers\/\d+\/notes$/.test(path))
    || (req.method === "POST" && /^\/daily-customer-inline\/inbounds\/\d+\/note$/.test(path))
  );
  // t853u: «ثبت مشتری جدید» on «مشتریان من» uses the same CustomerForm (duplicate-phone check).
  // POST /customers creates for this expert; GET of the full list stays closed. Phone match is the same
  // duplicate check as the incoming-wizard and the customers page (other experts' records stay masked by the handler).
  const newCustomerWrite = (req.method === "POST" && path === "/customers")
    || ((req.method === "GET" || req.method === "POST") && path === "/customers/phone-match")
    || (req.method === "POST" && path === "/customers/parse-text")
    || (req.method === "GET" && path === "/allocation-programs")
    || (req.method === "POST" && path === "/customers/repeat-requests");
  const ownLevel = req.method === "GET" || req.method === "HEAD" || reminderWrite || upgradeWrite || ownQualifyWrite || psWrite || ownCallWrite;
  // SALES-SHELL v2 (spec §9): «یادآورها» view-only while locked = GET /reminders without a customer (the handler lists only the
  // caller's own rows: r.user_id = caller, assigned scope). Only for users whose sales_shell_v2 flag is ON; writes are unchanged.
  const ownReminderList = req.method === "GET" && path === "/reminders" && ids.length === 0 && ssOn(Number(u!.id));
  const cpMe = path === "/credit-panel/me" && cpOn(); // credit-panel v1: its flag read only (no customer rows); flag OFF → today's deny
  const paMe = (path === "/plan-advisor/me" || path === "/plan-advisor/customers") && paOn();
  const smcCustomersListRead = isRead && path === "/customers" && smcAccessScope(u!, "customers").kind !== "none";
  if (!customerRoute && !customerWrite && !listedCustomerRead && !reminderWrite && !ownReminderList && !cpMe && !paMe && !newCustomerWrite && !smcCustomersListRead && !ALLOW.some((re) => re.test(path))) {
    if (process.env.EL_TRACE === "1") console.warn(`[expert-lockdown] deny ${req.method} ${path}`);
    return deny(res, "expert_lockdown", "این بخش فعلاً برای شما بسته است. از «کارهای امروز من» کار کن.");
  }
  if ((customerRoute || customerWrite) && !ids.length) return deny(res, "expert_lockdown", "این بخش فعلاً برای شما بسته است.");
  for (const id of ids) {
    const smcView = isRead && (smcCanViewCustomer(u!, id, "customers") || (/^\/customers\/\d+\/identity-documents/.test(path) && smcCanViewCustomer(u!, id, "loan_files")));
    const smcWrite = isRead ? null : smcWriteAllowed(u!, id, path);
    if (!isRead && smcWrite === false) {
      if (process.env.EL_TRACE === "1") console.warn(`[expert-lockdown] deny-write ${req.method} ${path}`);
      return deny(res, "expert_lockdown_customer", "این پرونده برای شما فقط مشاهده است.");
    }
    if (!elCustomerAccess(u!, id) && !(ownLevel && elOwnCustomer(u!, id)) && !smcView && smcWrite !== true && !(req.method === "POST" && path === "/calls" && elMustReminderCustomer(u!, id))) {
      if (process.env.EL_TRACE === "1") console.warn(`[expert-lockdown] deny-customer ${req.method} ${path}`);
      return deny(res, "expert_lockdown_customer", "این مشتری فعلاً برای شما باز نیست (فقط مشتری‌های «کارهای امروز»، پرونده‌های خودت یا «تماس ورودی»).");
    }
  }
  next();
}
/** social-hub v1.1: null = not this API. Only while its flags are ON (routes 404 otherwise). The today box / send follow the single-customer
 *  rule; «افزودن این شماره به مشتری ثبت‌شده» is open for any customer (Mohammad t418s1654) and scopes itself; /me and a doc file are flag reads. */
function shLockdownIds(req: Request, path: string): number[] | null {
  if (!path.startsWith("/social-hub/")) return null;
  const m = path.match(/^\/social-hub\/customers\/(\d+)\/(today|send)$/);
  if (m && ((req.method === "GET" && m[2] === "today") || (req.method === "POST" && m[2] === "send"))) return [Number(m[1])];
  if (req.method === "GET" && (path === "/social-hub/me" || path === "/social-hub/phone-attach/search" || /^\/social-hub\/docs\/\d+\/file$/.test(path))) return [];
  if (req.method === "POST" && path === "/social-hub/phone-attach") return [];
  return null;
}
/** daily-customer-inline v1.1: null = not this API. [] = let the DCI handlers enforce owner/manager
 *  access (including the designed 403 not_owner board for another expert's customer). Status/today
 *  carry no customer id. Writes still go through dciAccess in the route. Flag OFF is unchanged. */
function dciLockdownIds(req: Request, path: string): number[] | null {
  if (!path.startsWith("/daily-customer-inline")) return null;
  const method = req.method;
  if ((path === "/daily-customer-inline/status" || path === "/daily-customer-inline/today") && (method === "GET" || method === "HEAD")) return [];
  if ((method === "GET" || method === "HEAD" || method === "POST") && /^\/daily-customer-inline\/customers\/\d+(\/notes)?$/.test(path)) return [];
  if (method === "POST" && /^\/daily-customer-inline\/inbounds\/\d+\/note$/.test(path)) return [];
  // DCI-QUEUE v2.1 (flag.dci_queue_v21): the queue read and its three writes scope themselves to the caller (own customer / own call).
  if ((method === "GET" || method === "HEAD") && path === "/daily-customer-inline/queue") return [];
  if (method === "POST" && /^\/daily-customer-inline\/queue\/(done|outgoing|unknown\/\d+\/name)$/.test(path)) return [];
  return null;
}
/** MULTI-CASE: null = not this API. [] = flag read (any logged-in locked expert). [customerId] = the same single-customer rule as GET /customers/:id. */
function mcLockdownIds(req: Request, path: string): number[] | null {
  if (req.method !== "GET" && req.method !== "HEAD") return null;
  if (path === "/multi-case/status") return [];
  const customer = /^\/multi-case\/customers\/(\d+)$/.exec(path);
  if (customer) return [Number(customer[1])];
  const application = /^\/multi-case\/cases\/(\d+)$/.exec(path);
  if (!application) return null;
  const row = queryRow<{ customer_id: number }>("SELECT customer_id FROM loan_applications WHERE id=? AND deleted_at IS NULL", [Number(application[1])]);
  return row ? [Number(row.customer_id)] : null;
}
/** call-transcripts v1.1: null = not opened (normal lockdown rules apply); [] = feature switch; [customerId] = that customer's check. */
// CT-OWN (Mohammad 2026-11-03): a locked expert opens the transcript, summary, audio and download of THEIR OWN calls (expert_user_id = caller),
// whatever the customer's current list; other experts' calls keep the customer rule here and the handlers' own-call check (403/404).
function ctOwnEvent(where: string, arg: string | number, userId: number): boolean {
  return !!queryRow(`SELECT 1 x FROM voip_after_call_events WHERE ${where} AND is_live=0 AND expert_user_id=? LIMIT 1`, [arg, userId]);
}
/** t1145 «دانلود فایل اعتبارسنجی» (flag ON only): the report routes carry the customer in the check id / query — map it to the single-customer rule. */
function crLockdownIds(req: Request, path: string): number[] | null {
  if (req.method !== "GET") return null;
  const m = /^\/credit-checks\/(report-info|latest\/report|(\d+)\/report)$/.exec(path);
  if (!m || !crOn()) return null;
  if (m[2]) {
    const r = queryRow<{ customer_id: number }>("SELECT customer_id FROM customer_credit_checks WHERE id=?", [Number(m[2])]);
    return r ? [Number(r.customer_id)] : [];
  }
  const id = Number((req.query as Record<string, unknown>)?.customerId);
  return Number.isSafeInteger(id) && id > 0 ? [id] : [];
}
function ctLockdownIds(req: Request, path: string, userId: number): number[] | null {
  const audio = /^\/voip\/recordings\/([A-Za-z0-9_.-]{1,128})\/(audio|download)$/.exec(path);
  if (!audio && !path.startsWith("/call-transcripts/")) return null;
  try { if (queryRow<{ value: string }>("SELECT value FROM call_queue_settings WHERE key='flag.call_transcripts.ui'")?.value !== "1") return null; } catch { return null; }
  if (audio) return req.method === "GET" && ctOwnEvent("COALESCE(recording_provider_id,external_id)=?", audio[1], userId) ? [] : null; // route re-checks own extension
  const own = /^\/call-transcripts\/calls\/(\d+)(\/summary)?$/.exec(path);
  if (own && (req.method === "GET" ? !own[2] : req.method === "PATCH" && !!own[2]) && ctOwnEvent("id=?", Number(own[1]), userId)) return [];
  if (req.method === "GET" && path === "/call-transcripts/config") return [];
  const list = /^\/call-transcripts\/customer\/(\d+)\/calls$/.exec(path);
  if (list && req.method === "GET") return [Number(list[1])];
  const call = /^\/call-transcripts\/calls\/(\d+)(\/summary)?$/.exec(path);
  if (call && (req.method === "GET" ? !call[2] : req.method === "PATCH" && !!call[2])) {
    const r = queryRow<{ cid: number | null }>(`SELECT COALESCE(l.customer_id,e.customer_id) cid FROM voip_after_call_events e
      LEFT JOIN call_logs l ON l.id=e.call_log_id WHERE e.id=?`, [Number(call[1])]);
    return r?.cid ? [Number(r.cid)] : null; // a call without a customer stays closed
  }
  return null;
}
/** cs-fields v1: null = not opened (flag off → normal lockdown = closed); [] = feature switch / own call; [customerId] = that customer's check.
 *  The manager report stays closed for a locked expert. Handlers re-check access (own call / file-edit rule). */
function csLockdownIds(req: Request, path: string, userId: number): number[] | null {
  if (!path.startsWith("/call-summary-fields/")) return null;
  try { if (!csOn(userId)) return null; } catch { return null; }
  if (req.method === "GET" && path === "/call-summary-fields/config") return [];
  const call = /^\/call-summary-fields\/calls\/(\d+)(?:\/items\/[A-Za-z]+|\/confirm|\/proposals\/apply-all)?$/.exec(path);
  if (call) {
    const okMethod = req.method === "GET" ? !/\/(items|confirm|proposals)/.test(path) : req.method === "PUT" ? path.includes("/items/") : req.method === "POST" && !path.includes("/items/");
    if (!okMethod) return null;
    if (req.method === "GET" && ctOwnEvent("id=?", Number(call[1]), userId)) return [];
    const r = queryRow<{ cid: number | null }>(`SELECT COALESCE(l.customer_id,e.customer_id) cid FROM voip_after_call_events e
      LEFT JOIN call_logs l ON l.id=e.call_log_id WHERE e.id=?`, [Number(call[1])]);
    return r?.cid ? [Number(r.cid)] : null;
  }
  const pr = /^\/call-summary-fields\/proposals\/(\d+)\/(apply|reject)$/.exec(path);
  if (pr && req.method === "POST") {
    try {
      const r = queryRow<{ cid: number | null }>("SELECT customer_id cid FROM cs_file_proposals WHERE id=?", [Number(pr[1])]);
      return r?.cid ? [Number(r.cid)] : null;
    } catch { return null; }
  }
  const cu = /^\/call-summary-fields\/customers\/(\d+)\/(items(?:\/[A-Za-z]+)?|prefill)$/.exec(path);
  if (cu && (req.method === "GET" ? !cu[2].includes("/") : req.method === "PUT" && cu[2].startsWith("items/"))) return [Number(cu[1])];
  return null;
}
/** VOIP-CALL: null = not opened (flag off → normal lockdown = closed); [] = own-only endpoint; [customerId] = that customer's check. */
function vcLockdownIds(req: Request, path: string, userId: number): number[] | null {
  if (!path.startsWith("/voip-call/") || !vcFlagOn(userId)) return null;
  if (req.method === "GET" && path === "/voip-call/me") return [];
  if (req.method === "POST" && /^\/voip-call\/\d+\/dismiss$/.test(path)) return [];
  if (req.method === "POST" && path === "/voip-call/start") { const c = Number((req.body as any)?.customerId); return Number.isSafeInteger(c) && c > 0 ? [c] : null; }
  const h = /^\/voip-call\/customers\/(\d+)\/history$/.exec(path);
  if (h && req.method === "GET") return [Number(h[1])];
  if (s132FlagOn(userId)) { // SIMOTEL-132 (flag on only): own-call actions (owner checked in the handler) + the first-call check for one customer
    if (req.method === "POST" && /^\/voip-call\/\d+\/(status|fix|note|close-bar)$/.test(path)) return [];
    const f = /^\/voip-call\/customers\/(\d+)\/s132$/.exec(path);
    if (f && req.method === "GET") return [Number(f[1])];
  }
  // SIMOTEL-132 B (flag on only): own-call endpoints; the handler checks the call / customer is the expert's own
  if (/^\/voip-call\/b\//.test(path) && s132bFlagOn(userId)) return [];
  const a = /^\/voip-call\/calls\/(\d+)\/(audio|download)$/.exec(path);
  if (a && req.method === "GET") {
    const r = queryRow<{ cid: number | null }>(`SELECT COALESCE(l.customer_id,e.customer_id) cid FROM voip_after_call_events e
      LEFT JOIN call_logs l ON l.id=e.call_log_id WHERE e.id=?`, [Number(a[1])]);
    return r?.cid ? [Number(r.cid)] : null;
  }
  return null;
}
/** List endpoints the customer page calls with ?customerId=N (scoped to that one customer). */
/** CS-OWNQ: POST paths opened for the expert's own customer off today's list (qualification + plans saves only). */
export const EL_OWN_QUALIFY_WRITES: RegExp[] = [/^\/customers\/\d+\/team-sales\/qualify(\/(preview|plans))?$/,
  /^\/customers\/\d+\/team-sales\/first-call\/edit$/, /^\/customers\/\d+\/file-card$/];
export const EL_CUSTOMER_SCOPED_READS: RegExp[] = [/^\/calls$/, /^\/consultations$/, /^\/reminders$/, /^\/callback-requests$/, /^\/voip\/calls$/,
  /^\/chat(\/|$)/, /^\/wallet(\/|$)/, /^\/contracts$/, /^\/call-reports(\/|$)/, /^\/mobile-calls$/, /^\/recordings(\/|$)/];

/* ---------------- «تماس ورودی دارم» ---------------- */
const hashQuery = (kind: string, value: string): string =>
  createHmac("sha256", process.env.SESSION_SECRET || "nafis-el-fallback").update(`el:${kind}:${value}`).digest("hex").slice(0, 32);
function log(u: U, row: { action: string; kind?: string | null; hash?: string | null; result?: string | null; customerId?: number | null; ownerSp?: number | null; notified?: boolean }, at: string) {
  ensureElSchema();
  execute(`INSERT INTO el_incoming_log(user_id,salesperson_id,action,query_kind,query_hash,result,customer_id,owner_salesperson_id,notified,created_at)
    VALUES(?,?,?,?,?,?,?,?,?,?)`, [Number(u.id), Number(u.salespersonId), row.action, row.kind ?? null, row.hash ?? null, row.result ?? null,
    row.customerId ?? null, row.ownerSp ?? null, row.notified ? 1 : 0, at]);
}
export function elIncomingOpen(u: U, now = new Date()) { log(u, { action: "open" }, now.toISOString()); return { ok: true }; }
/** incoming2-59: which of the two options was clicked («جزو مشتری‌های منه» = own, «ثبت مشتری جدید» = new). */
export function elIncomingChoose(u: U, option: unknown, now = new Date()) {
  if (option !== "own" && option !== "new") return { ok: false as const };
  log(u, { action: option === "own" ? "choose_own" : "choose_new" }, now.toISOString()); return { ok: true as const };
}

/* SEARCH-C: the automatic owner bell on a search hit (bellOwner) was removed; the owner is told only via «ارجاع» (elIncomingRefer). */

/* ---------------- NEWCUST-65 «ثبت مشتری جدید» (endpoints kept as-is by the incoming2-59 wizard: same create, source inbound_call, owner-name-only dup check, no bells) ---------------- */
const rateLimited = (u: U, now: Date) => Number(queryRow<{ n: number }>("SELECT count(*) n FROM el_incoming_log WHERE user_id=? AND action IN ('search','file_search','new_check','new_create') AND created_at>?",
  [Number(u.id), new Date(now.getTime() - EL_SEARCH_WINDOW_MS).toISOString()])?.n ?? 0) >= EL_SEARCH_LIMIT;
/** Same match as POST /customers' duplicate check (findCustomerByPhone): crm_customer_mobile_key(phone), any status, merged → survivor. */
function phoneOwner(phone: string): { id: number; name: string; sp: number | null; owner_name: string | null } | null {
  const rows = queryRows<{ id: number; merged: number | null }>(`SELECT c.id, c.merged_into_customer_id merged FROM customers c
    WHERE crm_customer_mobile_key(c.phone)=?
       OR EXISTS (SELECT 1 FROM customer_phones xp WHERE xp.customer_id=c.id AND crm_customer_mobile_key(xp.phone)=?)
    ORDER BY CASE WHEN c.merged_into_customer_id IS NULL AND COALESCE(c.status,'in_progress')<>'cancelled' THEN 0 WHEN c.merged_into_customer_id IS NULL THEN 1 ELSE 2 END,
      c.created_at DESC, c.id DESC LIMIT 1`, [phone, phone]);
  if (!rows.length) return null;
  let id = Number(rows[0].id), merged = rows[0].merged;
  for (let i = 0; merged != null && i < 10; i++) {
    const n = queryRow<{ id: number; merged: number | null }>("SELECT id, merged_into_customer_id merged FROM customers WHERE id=?", [Number(merged)]);
    if (!n) break; id = Number(n.id); merged = n.merged;
  }
  return queryRow<{ id: number; name: string; sp: number | null; owner_name: string | null }>(
    "SELECT c.id, c.name, c.salesperson_id sp, s.name owner_name FROM customers c LEFT JOIN salespersons s ON s.id=c.salesperson_id WHERE c.id=?", [id]) ?? null;
}
const mobileOf = (raw: unknown): string | null => { const p = normalizeCustomerMobile(String(raw ?? "").slice(0, 40)); return /^09\d{9}$/.test(p) ? p : null; };
export type ElNewResult =
  | { result: "new" }
  | { result: "duplicate"; ownerName: string; mine: boolean }
  | { result: "created"; customer: { id: number; name: string } }
  | { result: "invalid" | "rate_limited"; message: string; field?: string };
const INVALID_PHONE = { result: "invalid" as const, field: "phone", message: "شماره‌ی موبایل کامل ۱۱ رقمی را بنویس (مثلاً ۰۹۱۲۱۲۳۴۵۶۷)." };
const RATE_LIMITED = { result: "rate_limited" as const, message: "تعداد جست‌وجوها زیاد شد؛ چند دقیقه بعد دوباره امتحان کن." };
/** Duplicate: the owner's (expert's) name only — no customer data. NEWCUST-65: no bell / SMS / notification to anyone. */
const dupResult = (u: U, o: { sp: number | null; owner_name: string | null }): ElNewResult =>
  ({ result: "duplicate", ownerName: o.sp == null ? "بدون کارشناس" : String(o.owner_name ?? "") || "بدون کارشناس", mine: o.sp != null && Number(o.sp) === Number(u.salespersonId) });
/** Step 1: phone only → exact duplicate check. Nothing is created; a duplicate answers the owner's name only. */
export function elNewCheck(u: U, raw: unknown, now = new Date()): ElNewResult {
  ensureElSchema(); const at = now.toISOString();
  if (rateLimited(u, now)) { log(u, { action: "search_limited", result: "rate_limited" }, at); return RATE_LIMITED; }
  const phone = mobileOf(raw);
  if (!phone) { log(u, { action: "new_check", kind: "invalid", result: "invalid" }, at); return INVALID_PHONE; }
  const hash = hashQuery("phone", phone);
  const o = phoneOwner(phone);
  if (o) { log(u, { action: "new_check", kind: "token", hash, result: "duplicate", customerId: Number(o.id), ownerSp: o.sp == null ? null : Number(o.sp) }, at); return dupResult(u, o); }
  log(u, { action: "new_check", kind: "token", hash, result: "new" }, at);
  return { result: "new" };
}
export const EL_NEW_NAME_MAX = 80, EL_NEW_NOTE_MAX = null;
/** Last step: create. Re-checks the duplicate on the server; owner = this expert, registered_by = this expert, lead source «تماس ورودی»,
 *  «قانون ثبت» not applied, no priority (no non-P1 hand-off), not urgent, and NO notifyNewCustomer (no Telegram / SMS / Bale / welcome / intro). */
export function elNewCreate(u: U, body: Record<string, unknown> | undefined, now = new Date()): ElNewResult {
  ensureElSchema(); const at = now.toISOString();
  if (rateLimited(u, now)) { log(u, { action: "search_limited", result: "rate_limited" }, at); return RATE_LIMITED; }
  const phone = mobileOf(body?.phone);
  if (!phone) { log(u, { action: "new_create", kind: "invalid", result: "invalid" }, at); return INVALID_PHONE; }
  const hash = hashQuery("phone", phone);
  const name = String(body?.name ?? "").replace(/\s+/g, " ").trim();
  if ([...name].length < 3 || [...name].length > EL_NEW_NAME_MAX || /[\d۰-۹٠-٩]/.test(name) || !name.includes(" ")) {
    log(u, { action: "new_create", kind: "token", hash, result: "invalid" }, at);
    return { result: "invalid", field: "name", message: "نام و نام خانوادگی مشتری را کامل بنویس (بدون عدد)." };
  }
  const note = typeof body?.description === "string" ? body.description.trim() : "";
  const dupe = phoneOwner(phone);
  if (dupe) { log(u, { action: "new_create", kind: "token", hash, result: "duplicate", customerId: Number(dupe.id), ownerSp: dupe.sp == null ? null : Number(dupe.sp) }, at); return dupResult(u, dupe); }
  let id: number;
  try {
    id = runTransaction(() => {
      const newId = insertCustomerRecord({ name, phone, description: note || null, registeredByUserId: Number(u.id), registrationSource: "staff_form",
        assignedSalespersonId: Number(u.salespersonId), intake: { leadSource: "inbound_call" }, skipDefaultOwnerRule: true });
      log(u, { action: "new_create", kind: "token", hash, result: "created", customerId: newId, ownerSp: Number(u.salespersonId) }, at);
      return newId;
    });
  } catch (error) {
    if (error instanceof Error && /ACTIVE_CUSTOMER_(MOBILE|NATIONAL_CODE)_CONFLICT/.test(error.message)) {
      const o = phoneOwner(phone);
      log(u, { action: "new_create", kind: "token", hash, result: "duplicate", customerId: o ? Number(o.id) : null, ownerSp: o?.sp == null ? null : Number(o.sp) }, at);
      return o ? dupResult(u, o) : { result: "duplicate", ownerName: "بدون کارشناس", mine: false };
    }
    throw error;
  }
  return { result: "created", customer: { id, name } };
}


export type ElSearchResult =
  | { result: "own"; customer: { id: number; name: string }; windowMinutes: number }
  | { result: "other"; name: string; ownerName: string; notified: boolean; referable: boolean; referred: boolean; refToken: string | null }
  | { result: "none" | "ambiguous" | "invalid" | "rate_limited"; message: string };

/** FILES-SEARCH-FIX: «پرونده‌های من › ثبت پرونده جدید» reuses the incoming search (suggest / full-number search / pick / refer);
 *  ctx "new_file" only changes the log action ("file_search"/"file_pick") and the grant source ("new_file") so the daily report stays honest. */
export type ElCtx = "incoming" | "new_file";
export const elCtxOf = (v: unknown): ElCtx => (v === "new_file" ? "new_file" : "incoming");
export function elIncomingSearch(u: U, raw: unknown, now = new Date(), ctx: ElCtx = "incoming"): ElSearchResult {
  ensureElSchema();
  const at = now.toISOString();
  const recent = Number(queryRow<{ n: number }>("SELECT count(*) n FROM el_incoming_log WHERE user_id=? AND action IN ('search','new_check','new_create') AND created_at>?",
    [Number(u.id), new Date(now.getTime() - EL_SEARCH_WINDOW_MS).toISOString()])?.n ?? 0);
  if (recent >= EL_SEARCH_LIMIT) { log(u, { action: "search_limited", result: "rate_limited" }, at);
    return { result: "rate_limited", message: "تعداد جست‌وجوها زیاد شد؛ چند دقیقه بعد دوباره امتحان کن." }; }
  const lk = exactLookupOf(String(raw ?? "").slice(0, 120));
  if (!lk || lk.kind === "id") { log(u, { action: ctx === "new_file" ? "file_search" : "search", kind: lk?.kind ?? "invalid", result: "invalid" }, at);
    return { result: "invalid", message: "شماره‌ی موبایل کامل (۱۱ رقم) یا نام و نام خانوادگی کامل مشتری را بنویس." }; }
  const hash = hashQuery(lk.kind, lk.kind === "phone" ? lk.phone : lk.name);
  const match = lk.kind === "phone"
    ? { sql: "(crm_customer_mobile_key(c.phone)=? OR EXISTS (SELECT 1 FROM customer_phones xp WHERE xp.customer_id=c.id AND crm_customer_mobile_key(xp.phone)=?))", p: [lk.phone, lk.phone] as (string | number)[] }
    : { sql: "trim(replace(replace(replace(replace(crm_persian_search_key(c.name),char(8204),' '),'   ',' '),'  ',' '),'  ',' '))=?", p: [lk.name] as (string | number)[] };
  // SEARCH-C: another expert's customer is reachable ONLY by the full number; an exact name resolves the caller's own customers only.
  const ownOnly = lk.kind === "name" ? " AND c.salesperson_id=?" : "";
  const rows = queryRows<{ id: number; name: string; sp: number | null; owner_name: string | null }>(
    `SELECT c.id, c.name, c.salesperson_id sp, s.name owner_name FROM customers c LEFT JOIN salespersons s ON s.id=c.salesperson_id
      WHERE c.merged_into_customer_id IS NULL AND ${match.sql}${ownOnly} ORDER BY c.id LIMIT 3`, ownOnly ? [...match.p, Number(u.salespersonId)] : [...match.p]);
  if (!rows.length) { log(u, { action: ctx === "new_file" ? "file_search" : "search", kind: lk.kind, hash, result: "none" }, at);
    return { result: "none", message: "مشتری‌ای با این مشخصات پیدا نشد." }; }
  if (rows.length > 1) { log(u, { action: ctx === "new_file" ? "file_search" : "search", kind: lk.kind, hash, result: "ambiguous" }, at);
    return { result: "ambiguous", message: "بیش از یک مشتری با این نام هست؛ با شماره‌ی موبایل کامل جست‌وجو کن." }; }
  const c = rows[0];
  if (Number(c.sp) === Number(u.salespersonId)) {
    execute("INSERT INTO el_grants(user_id,customer_id,source,granted_at,expires_at) VALUES(?,?,?,?,?)",
      [Number(u.id), Number(c.id), ctx === "new_file" ? "new_file" : "incoming_call", at, new Date(now.getTime() + EL_GRANT_MINUTES * 60_000).toISOString()]);
    log(u, { action: ctx === "new_file" ? "file_search" : "search", kind: lk.kind, hash, result: "own", customerId: Number(c.id), ownerSp: Number(c.sp) }, at);
    return { result: "own", customer: { id: Number(c.id), name: String(c.name ?? "") }, windowMinutes: EL_GRANT_MINUTES };
  }
  // SEARCH-C: another expert's (or nobody's) customer, full number only → customer name + owner name; no id, phone, file or history.
  // No automatic bell any more: the owner is told only when the caller presses «ارجاع» (POST …/incoming/refer).
  log(u, { action: ctx === "new_file" ? "file_search" : "search", kind: lk.kind, hash, result: "other", customerId: Number(c.id), ownerSp: c.sp == null ? null : Number(c.sp), notified: false }, at);
  const ow = referralOwner(c.sp == null ? null : Number(c.sp));
  return { result: "other", name: String(c.name ?? "") || "مشتری", ownerName: String(c.owner_name ?? "") || "بدون کارشناس", notified: false,
    referable: Boolean(ow), referred: Boolean(ow && recentReferral(u, Number(c.id), now)), refToken: ow ? issueRefToken(u, Number(c.id), now) : null };
}

/* ---------------- SEARCH-C «ارجاع» ---------------- */
export const EL_REFER_TASK = "تماس با مشتری ارجاعی";  // owner's Today label + bell title (Armita v1.1)
export const EL_REFER_WINDOW_MS = 30 * 60_000;         // one referral per caller+customer per window; the search must be this recent
export const EL_REFER_DAY_MAX = 10;                     // referrals per caller per Tehran day
/** The referral target: an active salesperson user of that salesperson; never user 29, never a trainee (sp 5/19/20), never «بدون کارشناس». */
function referralOwner(sp: number | null): { id: number } | null {
  if (sp == null || isTraineeSalesperson(sp)) return null;
  const o = queryRow<{ id: number }>("SELECT id FROM users WHERE salesperson_id=? AND role='salesperson' AND active=1 AND id<>29 ORDER BY id LIMIT 1", [sp]);
  return o ? { id: Number(o.id) } : null;
}
/** Opaque one-caller refToken (Armita v1.1 server contract `POST …/refer { refToken }`): random, in memory, bound to the caller, EL_REFER_WINDOW_MS. No id inside. */
const refTokens = new Map<string, { userId: number; customerId: number; exp: number }>();
function issueRefToken(u: U, customerId: number, now: Date): string {
  const t = now.getTime(); for (const [k, v] of refTokens) if (v.exp <= t) refTokens.delete(k);
  if (refTokens.size > 5000) refTokens.clear();
  const tok = randomBytes(18).toString("base64url"); refTokens.set(tok, { userId: Number(u.id), customerId, exp: t + EL_REFER_WINDOW_MS }); return tok;
}
const recentReferral = (u: U, cid: number, now: Date) => queryRow<{ created_at: string }>(
  "SELECT created_at FROM el_referrals WHERE from_user_id=? AND customer_id=? AND created_at>? ORDER BY id DESC LIMIT 1",
  [Number(u.id), cid, new Date(now.getTime() - EL_REFER_WINDOW_MS).toISOString()]) ?? null;
export type ElReferResult =
  | { result: "referred"; name: string; ownerName: string; at: string; already: boolean }
  | { result: "invalid" | "not_referable" | "rate_limited"; message: string };
/**
 * POST /expert-lockdown/incoming/refer {refToken}: the opaque token from the caller's own «other» search (no customer id ever leaves the server); also requires that
 * «other» search of this customer in the last EL_REFER_WINDOW_MS, then: one in-CRM bell to the owner + a top «تماس با مشتری ارجاعی» item on the owner's Today
 * (el_referrals → daily-plan dpRefresh). Nothing to the customer, no SMS, no Bale. One per caller+customer per window (a repeat answers already:true and
 * sends nothing), ≤ EL_REFER_DAY_MAX per caller per day, logged (action 'refer'). DP_TEST_NO_BELLS=1 writes the bell to dp_test_bells.
 */
export function elIncomingRefer(u: U, rawToken: unknown, now = new Date()): ElReferResult {
  ensureElSchema();
  const at = now.toISOString();
  const tk = typeof rawToken === "string" && rawToken.length <= 64 ? refTokens.get(rawToken) : undefined;
  if (!tk || tk.userId !== Number(u.id) || tk.exp <= now.getTime()) { log(u, { action: "refer", kind: "token", result: "invalid" }, at);
    return { result: "invalid", message: "مهلت ارجاع گذشته؛ شماره‌ی کامل مشتری را دوباره جست‌وجو کن." }; }
  const hash = null;
  const c = queryRow<{ id: number; name: string; sp: number | null; owner_name: string | null }>(
    `SELECT c.id, c.name, c.salesperson_id sp, s.name owner_name FROM customers c LEFT JOIN salespersons s ON s.id=c.salesperson_id
      WHERE c.merged_into_customer_id IS NULL AND c.id=?`, [tk.customerId]);
  const searched = c && queryRow("SELECT 1 x FROM el_incoming_log WHERE user_id=? AND action IN ('search','file_search') AND result='other' AND customer_id=? AND created_at>? LIMIT 1",
    [Number(u.id), Number(c.id), new Date(now.getTime() - EL_REFER_WINDOW_MS).toISOString()]);
  if (!c || c.sp == null || Number(c.sp) === Number(u.salespersonId) || !searched) {
    log(u, { action: "refer", kind: "token", hash, result: "invalid" }, at);
    return { result: "invalid", message: "اول شماره‌ی کامل مشتری را در «پیدا کردن مشتری» جست‌وجو کن." }; }
  const sp = Number(c.sp); const name = String(c.name ?? "") || "مشتری"; const ownerName = String(c.owner_name ?? "") || "بدون کارشناس";
  const owner = referralOwner(sp);
  if (!owner) { log(u, { action: "refer", kind: "token", hash, result: "not_referable", customerId: Number(c.id), ownerSp: sp }, at);
    return { result: "not_referable", message: "ارجاع برای این کارشناس فعال نیست." }; }
  const prev = recentReferral(u, Number(c.id), now);
  if (prev) { log(u, { action: "refer", kind: "token", hash, result: "already", customerId: Number(c.id), ownerSp: sp }, at);
    return { result: "referred", name, ownerName, at: prev.created_at, already: true }; }
  const today = dpToday(now);
  const dayN = Number(queryRow<{ n: number }>("SELECT count(*) n FROM el_referrals WHERE from_user_id=? AND day=?", [Number(u.id), today])?.n ?? 0);
  if (dayN >= EL_REFER_DAY_MAX) { log(u, { action: "refer_limited", kind: "token", hash, result: "rate_limited", customerId: Number(c.id), ownerSp: sp }, at);
    return { result: "rate_limited", message: "سقف ارجاع امروز پر شد؛ با مدیر هماهنگ کن." }; }
  const caller = String(u.fullName ?? "").trim() || "یکی از همکاران";
  runTransaction(() => {
    execute("INSERT INTO el_referrals(from_user_id,from_salesperson_id,customer_id,owner_salesperson_id,owner_user_id,day,created_at) VALUES(?,?,?,?,?,?,?)",
      [Number(u.id), Number(u.salespersonId), Number(c.id), sp, owner.id, today, at]);
    if (process.env.DP_TEST_NO_BELLS === "1") {
      execute("CREATE TABLE IF NOT EXISTS dp_test_bells(id INTEGER PRIMARY KEY AUTOINCREMENT, kind TEXT, resource_id INTEGER, recipient_user_id INTEGER, title TEXT, created_at TEXT)");
      execute("INSERT INTO dp_test_bells(kind,resource_id,recipient_user_id,title,created_at) VALUES(?,?,?,?,?)", ["incoming-referral", Number(c.id), owner.id, EL_REFER_TASK, at]);
    } else {
      execute(`INSERT INTO site_notification_events(customer_id,customer_name,owner_id,resource_type,resource_id,kind,title,body,permission,created_at,actor_key,recipient_user_id)
        VALUES(?,?,?,'customer',?,'incoming-call',?,?,'customers.view',?,?,?)`,
        [Number(c.id), name, sp, Number(c.id), EL_REFER_TASK, `${caller} مشتری‌ات «${name}» را ارجاع داد (تماس ورودی)؛ با او تماس بگیر. در «کارهای امروز» بالای لیست است.`, at, `expert-lockdown:${Number(u.id)}`, owner.id]);
    }
    log(u, { action: "refer", kind: "token", hash, result: "referred", customerId: Number(c.id), ownerSp: sp, notified: true }, at);
  });
  return { result: "referred", name, ownerName, at, already: false };
}

/* ---------------- SEARCH-65b: live «تماس ورودی داشتم» search (own customers only) ---------------- */
export const EL_SUGGEST_MAX = 8;
export const EL_SUGGEST_PER_MIN = 90;          // keystroke-debounced calls per user per minute (in memory; not logged)
const suggestHits = new Map<number, number[]>();
const toLatin = (v: string) => v.replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d))).replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)));
/** Name key: Persian ي/ى→ی, ك→ک, ZWNJ / tatweel / any whitespace → one space. Same mapping as crm_persian_search_key + ZWNJ folding. */
export function elNameKey(v: unknown): string {
  return toLatin(String(v ?? "").normalize("NFC")).replace(/[يى]/g, "ی").replace(/ك/g, "ک").replace(/[\u200c\u200d\u200e\u200f\u0640]/g, " ").replace(/\s+/g, " ").trim();
}
/** Phone query: Persian/Arabic digits → Latin; spaces, dashes, dots, parentheses dropped; +98 / 0098 / 98 / leading 9 → 09 form. null = not a phone query. */
export function elPhoneQuery(raw: unknown): { digits: string; canon: string } | null {
  const s = toLatin(String(raw ?? "")).replace(/[\s\-–—_.()\[\]\/]/g, "");
  if (!/^\+?\d+$/.test(s)) return null;
  const d = s.replace(/^\+/, "");
  let canon = d;
  if (/^0098/.test(d)) canon = `0${d.slice(4)}`;
  else if (s.startsWith("+98") || /^989/.test(d)) canon = `0${d.slice(2)}`;
  else if (/^9/.test(d)) canon = `0${d}`;
  return { digits: d, canon };
}
const likeEsc = (v: string) => v.replace(/[\\%_]/g, (c) => `\\${c}`);
export type ElSuggestItem = { id: number; name: string; phoneLast4: string; phone: string; priority: number | null; match: "exact" | "phone" | "name" };
export type ElSuggestResult = { result: "ok"; kind: "phone" | "name"; items: ElSuggestItem[]; phone?: string } | { result: "short" | "rate_limited"; message: string };

export function elIncomingSuggest(u: U, raw: unknown, now = Date.now()): ElSuggestResult {
  const uid = Number(u.id), sp = Number(u.salespersonId);
  const hits = (suggestHits.get(uid) ?? []).filter((t) => t > now - 60_000);
  if (hits.length >= EL_SUGGEST_PER_MIN) { suggestHits.set(uid, hits); return { result: "rate_limited", message: "کمی صبر کن و دوباره بنویس." }; }
  hits.push(now); suggestHits.set(uid, hits);
  ensureElSchema();
  const q = String(raw ?? "").slice(0, 60);
  const ph = elPhoneQuery(q);
  type Row = { id: number; name: string; phone: string | null; priority: number | null; rk: number };
  const out = (rows: Row[], kind: "phone" | "name", phone?: string): ElSuggestResult => ({ result: "ok", kind, phone,
    items: rows.map((r) => ({ id: Number(r.id), name: String(r.name ?? ""), phoneLast4: String(r.phone ?? "").slice(-4), phone: String(r.phone ?? "") /* UNMASK-EXPERT t674u: own customers only */,
      priority: r.priority == null ? null : Number(r.priority), match: r.rk === 0 ? "exact" : kind === "phone" ? "phone" : "name" })) });
  if (ph) {
    if (ph.digits.length < 4) return { result: "short", message: "حداقل ۴ رقم بنویس." };
    const d = likeEsc(ph.digits), c = likeEsc(ph.canon);
    // exact (0) → canonical prefix (1) → suffix (2) → anywhere (3); own, not merged; salesperson filter uses idx_customers_sp_phone.
    // Live rows store phones in mixed shapes (+98…, Persian digits, 10-digit 9…): compare on crm_customer_mobile_key (→ 09…).
    const rows = queryRows<Row>(`SELECT id, name, pk AS phone, priority,
        CASE WHEN pk=? THEN 0 WHEN pk LIKE ? ESCAPE '\\' THEN 1 WHEN pk LIKE ? ESCAPE '\\' THEN 2 ELSE 3 END rk
      FROM (
        SELECT c.id, c.name, c.priority, crm_customer_mobile_key(c.phone) pk FROM customers c
          WHERE c.salesperson_id=? AND c.merged_into_customer_id IS NULL AND c.phone IS NOT NULL AND c.phone<>''
        UNION ALL
        SELECT c.id, c.name, c.priority, crm_customer_mobile_key(p.phone) pk
          FROM customer_phones p JOIN customers c ON c.id=p.customer_id
          WHERE c.salesperson_id=? AND c.merged_into_customer_id IS NULL
      )
      WHERE pk LIKE ? ESCAPE '\\' OR pk LIKE ? ESCAPE '\\'
      ORDER BY rk, id DESC LIMIT ${EL_SUGGEST_MAX}`,
      [ph.canon, `${c}%`, `%${d}`, sp, sp, `%${d}%`, `${c}%`]);
    return out(rows, "phone", /^09\d{9}$/.test(ph.canon) ? ph.canon : undefined);
  }
  const key = elNameKey(q);
  if (key.replace(/\s/g, "").length < 2) return { result: "short", message: "حداقل ۲ حرف بنویس." };
  const toks = key.split(" ").filter(Boolean).slice(0, 4);
  // name key in SQL: same folding as elNameKey (ي/ك via crm_persian_search_key, ZWNJ / tatweel → space, Persian/Arabic digits → Latin).
  let nk = "replace(replace(crm_persian_search_key(c.name),char(8204),' '),char(1600),' ')";
  for (const [i, d] of [..."۰۱۲۳۴۵۶۷۸۹"].entries()) nk = `replace(${nk},'${d}','${i}')`;
  for (const [i, d] of [..."٠١٢٣٤٥٦٧٨٩"].entries()) nk = `replace(${nk},'${d}','${i}')`;
  const rows = queryRows<Row>(`SELECT c.id, c.name, crm_customer_mobile_key(c.phone) AS phone, c.priority,
      CASE WHEN ${nk}=? THEN 0 WHEN ${nk} LIKE ? ESCAPE '\\' THEN 1 ELSE 2 END rk
    FROM customers c WHERE c.salesperson_id=? AND c.merged_into_customer_id IS NULL
      AND ${toks.map(() => `${nk} LIKE ? ESCAPE '\\'`).join(" AND ")}
    ORDER BY rk, c.id DESC LIMIT ${EL_SUGGEST_MAX}`,
    [key, `${likeEsc(key)}%`, sp, ...toks.map((t) => `%${likeEsc(t)}%`)]);
  return out(rows, "name");
}

/** SEARCH-65b: tapping one live result = the existing «own» path (30-min window + log), scoped to the expert's own customer. */
export function elIncomingPick(u: U, rawId: unknown, now = new Date(), ctx: ElCtx = "incoming"): ElSearchResult {
  ensureElSchema();
  const at = now.toISOString();
  const id = Number(rawId);
  const c = Number.isSafeInteger(id) && id > 0
    ? queryRow<{ id: number; name: string; sp: number | null }>("SELECT id, name, salesperson_id sp FROM customers WHERE id=? AND merged_into_customer_id IS NULL", [id]) : null;
  if (!c || Number(c.sp) !== Number(u.salespersonId)) { log(u, { action: ctx === "new_file" ? "file_pick" : "pick", kind: "pick", result: "none" }, at);
    return { result: "none", message: "این مشتری در فهرست مشتری‌های تو نیست." }; }
  execute("INSERT INTO el_grants(user_id,customer_id,source,granted_at,expires_at) VALUES(?,?,?,?,?)",
    [Number(u.id), Number(c.id), ctx === "new_file" ? "new_file" : "incoming_call", at, new Date(now.getTime() + EL_GRANT_MINUTES * 60_000).toISOString()]);
  log(u, { action: ctx === "new_file" ? "file_pick" : "pick", kind: "pick", result: "own", customerId: Number(c.id), ownerSp: Number(c.sp) }, at);
  return { result: "own", customer: { id: Number(c.id), name: String(c.name ?? "") }, windowMinutes: EL_GRANT_MINUTES };
}

/** Admin card: per-expert counts for one Tehran day. */
export function elDailyCounts(day: string) {
  ensureElSchema();
  const from = new Date(`${day}T00:00:00+03:30`).toISOString(), to = new Date(new Date(`${day}T00:00:00+03:30`).getTime() + 86_400_000).toISOString();
  const rows = queryRows<any>(`SELECT l.user_id, s.name, SUM(action='open') opens, SUM(action='search') searches, SUM(action='search' AND result='own') own,
      SUM(action='search' AND result='other') other, SUM(action='search' AND result IN ('none','ambiguous','invalid')) none, SUM(action='search_limited') limited, SUM(notified) bells,
      SUM(action='choose_own') choose_own, SUM(action='choose_new') choose_new, SUM(action='new_check') new_checks,
      SUM(action IN ('new_check','new_create') AND result='duplicate') duplicates, SUM(action='new_create' AND result='created') created,
      SUM(action='refer' AND result='referred') referred
    FROM el_incoming_log l LEFT JOIN salespersons s ON s.id=l.salesperson_id WHERE l.created_at>=? AND l.created_at<? GROUP BY l.user_id ORDER BY l.user_id`, [from, to]);
  const logged = (sp: number) => queryRow("SELECT 1 x FROM sqlite_master WHERE type='table' AND name='dp_items'")
    ? Number(queryRow<{ n: number }>("SELECT count(*) n FROM dp_items i JOIN dp_plans p ON p.id=i.plan_id WHERE p.salesperson_id=? AND p.day=? AND i.bucket='outside'", [sp, day])?.n ?? 0) : 0;
  const experts = Object.entries(elUsers()).map(([uid, sp]) => {
    const r = rows.find((x) => Number(x.user_id) === Number(uid));
    const name = r?.name ?? queryRow<{ name: string }>("SELECT name FROM salespersons WHERE id=?", [sp])?.name ?? "";
    return { userId: Number(uid), salespersonId: sp, name, opens: Number(r?.opens ?? 0), searches: Number(r?.searches ?? 0), own: Number(r?.own ?? 0),
      other: Number(r?.other ?? 0), none: Number(r?.none ?? 0), limited: Number(r?.limited ?? 0), bells: Number(r?.bells ?? 0), loggedOutOfList: logged(sp),
      chooseOwn: Number(r?.choose_own ?? 0), chooseNew: Number(r?.choose_new ?? 0), newChecks: Number(r?.new_checks ?? 0), duplicates: Number(r?.duplicates ?? 0), created: Number(r?.created ?? 0), referred: Number(r?.referred ?? 0) };
  });
  return { day, flag: elFlagOn(), experts };
}
