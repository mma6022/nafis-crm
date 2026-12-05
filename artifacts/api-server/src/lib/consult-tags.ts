/**
 * t1006 «برچسب‌های مشاوره» — backend only. flag.consult_tags_v1 absent / ≠ '1' = OFF (default):
 * every /api/consult-tags route except /me falls through (404), no schema is created, the Bale inbox payload is unchanged.
 *
 * The sales manager (and admin) define free-text tags (label / colour / order / active). After a consult an expert puts one or more of the
 * active tags on a customer; the Bale inbox shows them per conversation and can filter by tag next to «همه» / «خوانده‌نشده».
 *
 * Separate from the older customer_tags / customer_tag_catalog (site-lead markers such as website_lead / repeat_request, text keys, no
 * colour / order / active, business rules on repeat_request, anyone with customers.update may add a label). Those tables are NOT touched.
 * Tables (additive, created lazily while ON): consult_tags, customer_consult_tags.
 * Write rule on a customer (page / consult screen) = the FSD-36 write scope (customerFileAccess: a missing level means «own»).
 * Tagging from the Bale inbox (chat-keyed routes) is allowed for anyone who can *see* that chat under the existing inbox visibility rules, even when FSD-36 would deny a write; it grants no other write. User 29 is never served. Nothing is sent from here;
 * «ارسال پیام بعد از مشاوره» reuses the existing Bale queue (routes/bale-bot.ts → attemptSend).
 */
import { execute, executeChanges, queryRow, queryRows, runTransaction } from "./crm-db";
import type { AuthUser } from "./auth";
import { customerFileAccess, smcCanViewCustomer, SMC_SCOPE_NEVER_USER } from "./smc-access-scope";
import { bbUser, bbView, BB_SHARED_BOT_USER_ID } from "./bale-bot";
import { bvaCanSeeBotOwner } from "./bale-view-as";

export const CONSULT_TAGS_FLAG = "flag.consult_tags_v1";
export const CONSULT_SOURCE = "consult";
export const LABEL_MAX = 40;
export const ACTIVE_TAGS_MAX = 100;
export const PER_CUSTOMER_MAX = 20;
export const DEFAULT_COLOR = "#64748b";

export function consultTagsOn(): boolean {
  try { return queryRow<{ value: string }>("SELECT value FROM call_queue_settings WHERE key=?", [CONSULT_TAGS_FLAG])?.value === "1"; } catch { return false; }
}

let schemaReady = false;
export function _resetConsultTagsSchemaForTests(): void { schemaReady = false; }
export function ensureConsultTagsSchema(): void {
  if (schemaReady) return;
  execute(`CREATE TABLE IF NOT EXISTS consult_tags (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    label TEXT NOT NULL,
    label_key TEXT NOT NULL UNIQUE,
    color TEXT NOT NULL DEFAULT '${DEFAULT_COLOR}',
    active INTEGER NOT NULL DEFAULT 1,
    sort INTEGER NOT NULL DEFAULT 0,
    created_by INTEGER,
    created_at TEXT NOT NULL,
    updated_by INTEGER,
    updated_at TEXT NOT NULL
  )`);
  execute(`CREATE TABLE IF NOT EXISTS customer_consult_tags (
    customer_id INTEGER NOT NULL,
    tag_id INTEGER NOT NULL,
    added_by INTEGER,
    added_at TEXT NOT NULL,
    source TEXT NOT NULL DEFAULT '${CONSULT_SOURCE}',
    PRIMARY KEY(customer_id, tag_id),
    FOREIGN KEY(customer_id) REFERENCES customers(id) ON DELETE CASCADE,
    FOREIGN KEY(tag_id) REFERENCES consult_tags(id) ON DELETE RESTRICT
  )`);
  execute("CREATE INDEX IF NOT EXISTS idx_customer_consult_tags_tag ON customer_consult_tags(tag_id, customer_id)");
  try {
    const cols = new Set(queryRows<{ name: string }>("PRAGMA table_info(consultation_forms)").map((c) => c.name));
    const add = (col: string, def: string) => { if (!cols.has(col)) execute(`ALTER TABLE consultation_forms ADD COLUMN ${col} ${def}`); };
    add("consult_send_channel", "TEXT");
    add("consult_send_status", "TEXT");
    add("consult_send_error", "TEXT");
    add("consult_send_at", "TEXT");
    add("consult_send_msg_id", "INTEGER");
  } catch { /* table may be absent in a bare fixture */ }
  schemaReady = true;
}

export class ConsultTagError extends Error {
  constructor(public status: number, public code: string, public messageFa: string) { super(code); }
}
const E = (status: number, code: string, fa: string) => new ConsultTagError(status, code, fa);
export const ERR_FA: Record<string, string> = {
  flag_off: "برچسب‌های مشاوره روشن نیست.", forbidden: "فقط مدیر فروش و مدیر می‌توانند برچسب بسازند یا تغییر دهند.", not_found: "پیدا نشد.",
  bad_label: `نام برچسب را بنویسید (تا ${LABEL_MAX} نویسه).`, bad_active: "وضعیت فعال باید درست یا نادرست باشد.", duplicate: "برچسبی با همین نام وجود دارد.", bad_color: "رنگ باید مثل #1a2b3c باشد.", bad_sort: "ترتیب باید یک عدد صحیح باشد.",
  too_many_tags: `تعداد برچسب‌های فعال از ${ACTIVE_TAGS_MAX} بیشتر نمی‌شود.`, bad_ids: "شناسه‌ی برچسب درست نیست.", unknown_tag: "برچسب پیدا نشد یا غیرفعال است.",
  customer_forbidden: "اجازه‌ی تغییر برچسب این مشتری را ندارید.", customer_not_found: "مشتری پیدا نشد.", per_customer_max: `برای هر مشتری تا ${PER_CUSTOMER_MAX} برچسب.`,
  no_chat: "این مشتری گفتگوی بله ندارد.", not_linked: "این گفتگو هنوز به پرونده‌ی مشتری وصل نیست.", bad_text: "متن پیام خالی است یا از ۴۰۹۶ نویسه بیشتر است.",
};

/** Normalised unique key: NFKC, Arabic ي/ك → ی/ک, ZWNJ → space, collapsed spaces, lower-case. */
export function labelKey(label: string): string {
  return label.normalize("NFKC").replace(/ي/g, "ی").replace(/ك/g, "ک").replace(/[\u200c\u200f\u200e]/g, " ").replace(/\s+/g, " ").trim().toLocaleLowerCase("fa");
}
export const cleanLabel = (v: unknown): string => String(v ?? "").normalize("NFKC").replace(/[\u200f\u200e]/g, "").replace(/\s+/g, " ").trim();

export type TagView = { id: number; label: string; color: string; active: boolean; sort: number; createdBy?: number | null; createdAt?: string; usage?: number };
type TagRow = { id: number; label: string; color: string; active: number; sort: number; created_by: number | null; created_at: string; usage?: number };
const view = (r: TagRow, full = false): TagView => ({ id: r.id, label: r.label, color: r.color, active: !!r.active, sort: r.sort,
  ...(full ? { createdBy: r.created_by, createdAt: r.created_at, usage: Number(r.usage ?? 0) } : {}) });

export const isManager = (u: Pick<AuthUser, "role"> | null | undefined): boolean => !!u && u.role === "admin"; // sales_manager has effective role admin

/** Active tags (any staff), or every tag with usage counts (manager). Order: sort, then id. */
export function listTags(opts: { includeInactive?: boolean } = {}): TagView[] {
  const rows = queryRows<TagRow>(
    `SELECT t.*, (SELECT COUNT(*) FROM customer_consult_tags l WHERE l.tag_id=t.id) usage FROM consult_tags t ${opts.includeInactive ? "" : "WHERE t.active=1"} ORDER BY t.sort, t.id`);
  return rows.map((r) => view(r, !!opts.includeInactive));
}

function checkColor(v: unknown): string {
  const c = String(v ?? "").trim().toLowerCase();
  if (!/^#[0-9a-f]{6}$/.test(c)) throw E(400, "bad_color", ERR_FA.bad_color);
  return c;
}
function checkSort(v: unknown): number {
  const n = Number(v);
  if (!Number.isSafeInteger(n) || n < -100000 || n > 100000) throw E(400, "bad_sort", ERR_FA.bad_sort);
  return n;
}
const now = () => new Date().toISOString();

export function createTag(u: AuthUser, body: { label?: unknown; color?: unknown; sort?: unknown }): TagView {
  const label = cleanLabel(body.label);
  if (!label || [...label].length > LABEL_MAX) throw E(400, "bad_label", ERR_FA.bad_label);
  const color = body.color == null || body.color === "" ? DEFAULT_COLOR : checkColor(body.color);
  const key = labelKey(label);
  if (queryRow("SELECT 1 x FROM consult_tags WHERE label_key=?", [key])) throw E(409, "duplicate", ERR_FA.duplicate);
  if (Number(queryRow<{ n: number }>("SELECT COUNT(*) n FROM consult_tags WHERE active=1")!.n) >= ACTIVE_TAGS_MAX) throw E(409, "too_many_tags", ERR_FA.too_many_tags);
  const sort = body.sort == null || body.sort === "" ? Number(queryRow<{ m: number | null }>("SELECT MAX(sort) m FROM consult_tags")?.m ?? 0) + 10 : checkSort(body.sort);
  const at = now();
  const id = Number(execute("INSERT INTO consult_tags(label,label_key,color,active,sort,created_by,created_at,updated_by,updated_at) VALUES(?,?,?,1,?,?,?,?,?)",
    [label, key, color, sort, u.id, at, u.id, at]));
  return view(queryRow<TagRow>("SELECT * FROM consult_tags WHERE id=?", [id])!, true);
}

export function updateTag(u: AuthUser, id: number, body: { label?: unknown; color?: unknown; sort?: unknown; active?: unknown }): TagView {
  const cur = queryRow<TagRow>("SELECT * FROM consult_tags WHERE id=?", [id]);
  if (!cur) throw E(404, "not_found", ERR_FA.not_found);
  const sets: string[] = []; const p: Array<string | number | null> = [];
  if (body.label !== undefined) {
    const label = cleanLabel(body.label);
    if (!label || [...label].length > LABEL_MAX) throw E(400, "bad_label", ERR_FA.bad_label);
    const key = labelKey(label);
    if (queryRow("SELECT 1 x FROM consult_tags WHERE label_key=? AND id<>?", [key, id])) throw E(409, "duplicate", ERR_FA.duplicate);
    sets.push("label=?", "label_key=?"); p.push(label, key);
  }
  if (body.color !== undefined) { sets.push("color=?"); p.push(checkColor(body.color)); }
  if (body.sort !== undefined) { sets.push("sort=?"); p.push(checkSort(body.sort)); }
  if (body.active !== undefined) {
    const on = body.active === true || body.active === 1 || body.active === "1";
    if (!(on || body.active === false || body.active === 0 || body.active === "0")) throw E(400, "bad_active", ERR_FA.bad_active);
    if (on && !cur.active && Number(queryRow<{ n: number }>("SELECT COUNT(*) n FROM consult_tags WHERE active=1")!.n) >= ACTIVE_TAGS_MAX) throw E(409, "too_many_tags", ERR_FA.too_many_tags);
    sets.push("active=?"); p.push(on ? 1 : 0);
  }
  if (sets.length) { sets.push("updated_by=?", "updated_at=?"); p.push(u.id, now(), id); executeChanges(`UPDATE consult_tags SET ${sets.join(", ")} WHERE id=?`, p); }
  return view(queryRow<TagRow>("SELECT t.*, (SELECT COUNT(*) FROM customer_consult_tags l WHERE l.tag_id=t.id) usage FROM consult_tags t WHERE t.id=?", [id])!, true);
}

/** Unused tag → deleted. Tag already on customers → only deactivated (hidden from pickers / filters, links kept for history). */
export function deleteTag(id: number): { deleted: boolean; deactivated: boolean; usage: number } {
  const cur = queryRow<TagRow>("SELECT * FROM consult_tags WHERE id=?", [id]);
  if (!cur) throw E(404, "not_found", ERR_FA.not_found);
  const usage = Number(queryRow<{ n: number }>("SELECT COUNT(*) n FROM customer_consult_tags WHERE tag_id=?", [id])!.n);
  if (usage === 0) { executeChanges("DELETE FROM consult_tags WHERE id=?", [id]); return { deleted: true, deactivated: false, usage }; }
  executeChanges("UPDATE consult_tags SET active=0, updated_at=? WHERE id=?", [now(), id]);
  return { deleted: false, deactivated: true, usage };
}

export function reorderTags(u: AuthUser, ids: unknown): TagView[] {
  if (!Array.isArray(ids) || !ids.length || ids.length > 500 || !ids.every((x) => Number.isSafeInteger(Number(x)) && Number(x) > 0)) throw E(400, "bad_ids", ERR_FA.bad_ids);
  const list = [...new Set(ids.map(Number))];
  runTransaction(() => { list.forEach((id, i) => executeChanges("UPDATE consult_tags SET sort=?, updated_by=?, updated_at=? WHERE id=?", [(i + 1) * 10, u.id, now(), id])); });
  return listTags({ includeInactive: true });
}

/* ---------------- customer access ---------------- */
type CustRow = { id: number; salesperson_id: number | null };
const customerRow = (id: number) => queryRow<CustRow>("SELECT id, salesperson_id FROM customers WHERE id=? AND merged_into_customer_id IS NULL", [id]);

/** Write = FSD-36 rule (customerFileAccess.canEdit: admin / sales manager, own customer, widening grant; «فقط مشاهده» closes it). Missing scope = own. */
export function canWriteCustomerTags(u: AuthUser, customerId: number): boolean {
  if (!customerRow(customerId)) return false;
  if (u.role === "admin") return true;
  return customerFileAccess(u, customerId, "customers").canEdit === true;
}
export function canReadCustomerTags(u: AuthUser, customerId: number): boolean {
  const c = customerRow(customerId);
  if (!c) return false;
  if (u.role === "admin" || canWriteCustomerTags(u, customerId)) return true;
  if (smcCanViewCustomer(u, customerId)) return true;
  return u.salespersonId != null && c.salesperson_id != null && Number(u.salespersonId) === Number(c.salesperson_id);
}

/* ---------------- customer ↔ tag links ---------------- */
export type LinkView = { id: number; label: string; color: string; active: boolean; addedBy: number | null; addedAt: string; source: string };
export function customerTags(customerId: number, activeOnly = false): LinkView[] {
  return queryRows<any>(
    `SELECT t.id, t.label, t.color, t.active, l.added_by, l.added_at, l.source FROM customer_consult_tags l JOIN consult_tags t ON t.id=l.tag_id
     WHERE l.customer_id=? ${activeOnly ? "AND t.active=1" : ""} ORDER BY t.sort, t.id`, [customerId])
    .map((r) => ({ id: r.id, label: r.label, color: r.color, active: !!r.active, addedBy: r.added_by, addedAt: r.added_at, source: r.source }));
}

/** Batch for the Bale inbox: active tags only, {id,label,color}, ordered by tag sort. */
export function tagsForCustomers(customerIds: Array<number | null | undefined>): Map<number, Array<{ id: number; label: string; color: string }>> {
  const out = new Map<number, Array<{ id: number; label: string; color: string }>>();
  const ids = [...new Set(customerIds.filter((x): x is number => x != null).map(Number))];
  for (let i = 0; i < ids.length; i += 500) {
    const chunk = ids.slice(i, i + 500);
    for (const r of queryRows<{ customer_id: number; id: number; label: string; color: string }>(
      `SELECT l.customer_id, t.id, t.label, t.color FROM customer_consult_tags l JOIN consult_tags t ON t.id=l.tag_id
       WHERE t.active=1 AND l.customer_id IN (${chunk.map(() => "?").join(",")}) ORDER BY t.sort, t.id`, chunk)) {
      const a = out.get(r.customer_id) ?? []; a.push({ id: r.id, label: r.label, color: r.color }); out.set(r.customer_id, a);
    }
  }
  return out;
}

function parseIds(v: unknown): number[] {
  if (!Array.isArray(v) || v.length > PER_CUSTOMER_MAX * 5) throw E(400, "bad_ids", ERR_FA.bad_ids);
  const ids = v.map((x) => (typeof x === "number" || (typeof x === "string" && /^\d+$/.test(x)) ? Number(x) : NaN));
  if (!ids.every((n) => Number.isSafeInteger(n) && n > 0)) throw E(400, "bad_ids", ERR_FA.bad_ids);
  return [...new Set(ids)];
}
export type TagWriteOpts = { skipWriteCheck?: boolean };
function needWrite(u: AuthUser, customerId: number, opts?: TagWriteOpts): void {
  if (!customerRow(customerId)) throw E(404, "customer_not_found", ERR_FA.customer_not_found);
  if (!opts?.skipWriteCheck && !canWriteCustomerTags(u, customerId)) throw E(403, "customer_forbidden", ERR_FA.customer_forbidden);
}
function activeIdsOnly(ids: number[]): void {
  if (!ids.length) return;
  const n = Number(queryRow<{ n: number }>(`SELECT COUNT(*) n FROM consult_tags WHERE active=1 AND id IN (${ids.map(() => "?").join(",")})`, ids)!.n);
  if (n !== ids.length) throw E(400, "unknown_tag", ERR_FA.unknown_tag);
}

/**
 * Replace the customer's set of ACTIVE tags with `tagIds`. Links to tags that are now inactive are left alone (history), except they are
 * not counted toward the per-customer cap. Added links record added_by / added_at / source='consult'; kept links are not rewritten.
 */
export function setCustomerTags(u: AuthUser, customerId: number, tagIdsRaw: unknown, opts?: TagWriteOpts): LinkView[] {
  const ids = parseIds(tagIdsRaw);
  needWrite(u, customerId, opts);
  if (ids.length > PER_CUSTOMER_MAX) throw E(400, "per_customer_max", ERR_FA.per_customer_max);
  activeIdsOnly(ids);
  runTransaction(() => {
    const cur = queryRows<{ tag_id: number }>("SELECT l.tag_id FROM customer_consult_tags l JOIN consult_tags t ON t.id=l.tag_id WHERE l.customer_id=? AND t.active=1", [customerId]).map((r) => r.tag_id);
    for (const id of cur) if (!ids.includes(id)) executeChanges("DELETE FROM customer_consult_tags WHERE customer_id=? AND tag_id=?", [customerId, id]);
    const at = now();
    for (const id of ids) if (!cur.includes(id)) execute("INSERT OR IGNORE INTO customer_consult_tags(customer_id,tag_id,added_by,added_at,source) VALUES(?,?,?,?,?)", [customerId, id, u.id, at, CONSULT_SOURCE]);
  });
  return customerTags(customerId);
}
export function addCustomerTag(u: AuthUser, customerId: number, tagId: number, opts?: TagWriteOpts): LinkView[] {
  if (!Number.isSafeInteger(tagId) || tagId <= 0) throw E(400, "bad_ids", ERR_FA.bad_ids);
  needWrite(u, customerId, opts);
  activeIdsOnly([tagId]);
  const has = queryRow("SELECT 1 x FROM customer_consult_tags WHERE customer_id=? AND tag_id=?", [customerId, tagId]);
  if (!has) {
    if (Number(queryRow<{ n: number }>("SELECT COUNT(*) n FROM customer_consult_tags l JOIN consult_tags t ON t.id=l.tag_id WHERE l.customer_id=? AND t.active=1", [customerId])!.n) >= PER_CUSTOMER_MAX) throw E(400, "per_customer_max", ERR_FA.per_customer_max);
    execute("INSERT OR IGNORE INTO customer_consult_tags(customer_id,tag_id,added_by,added_at,source) VALUES(?,?,?,?,?)", [customerId, tagId, u.id, now(), CONSULT_SOURCE]);
  }
  return customerTags(customerId);
}
export function removeCustomerTag(u: AuthUser, customerId: number, tagId: number, opts?: TagWriteOpts): LinkView[] {
  if (!Number.isSafeInteger(tagId) || tagId <= 0) throw E(400, "bad_ids", ERR_FA.bad_ids);
  needWrite(u, customerId, opts);
  executeChanges("DELETE FROM customer_consult_tags WHERE customer_id=? AND tag_id=?", [customerId, tagId]);
  return customerTags(customerId);
}

/* ---------------- Bale inbox helpers ---------------- */
export type TagFilter = { ids: number[]; none: boolean; mode: "any" | "all" };
/** tag_ids = "3,5" | "none" (conversations without a tag); tag_mode = any (default) | all. Malformed → ConsultTagError 400. */
export function parseTagFilter(rawIds: unknown, rawMode: unknown): TagFilter | null {
  const s = Array.isArray(rawIds) ? rawIds.join(",") : typeof rawIds === "string" ? rawIds : "";
  if (!s.trim()) return null;
  const parts = s.split(",").map((x) => x.trim()).filter(Boolean);
  const none = parts.length === 1 && parts[0] === "none";
  if (none) return { ids: [], none: true, mode: "any" };
  if (parts.length > 50 || !parts.every((x) => /^\d{1,9}$/.test(x))) throw E(400, "bad_ids", ERR_FA.bad_ids);
  const ids = [...new Set(parts.map(Number))].filter((n) => n > 0);
  if (!ids.length) throw E(400, "bad_ids", ERR_FA.bad_ids);
  return { ids, none: false, mode: String(rawMode ?? "any") === "all" ? "all" : "any" };
}
export function chatMatchesTagFilter(tags: Array<{ id: number }> | undefined, f: TagFilter): boolean {
  const have = new Set((tags ?? []).map((t) => t.id));
  if (f.none) return have.size === 0;
  return f.mode === "all" ? f.ids.every((i) => have.has(i)) : f.ids.some((i) => have.has(i));
}
/** counts for the filter chips over the viewer's whole scope (before all/unread/tag/search filters). */
export function tagCounts(chats: Array<{ customer_id: number | null; unread: number }>, tagMap: Map<number, Array<{ id: number }>>) {
  const byTag: Record<number, number> = {}; const unreadByTag: Record<number, number> = {}; let untagged = 0; let untaggedUnread = 0;
  for (const c of chats) {
    const t = c.customer_id != null ? tagMap.get(c.customer_id) ?? [] : [];
    if (!t.length) { untagged++; if (c.unread > 0) untaggedUnread++; continue; }
    for (const x of t) { byTag[x.id] = (byTag[x.id] ?? 0) + 1; if (c.unread > 0) unreadByTag[x.id] = (unreadByTag[x.id] ?? 0) + 1; }
  }
  return { byTag, unreadByTag, untagged, untaggedUnread };
}

/* ---------------- Bale inbox tagging (t1008: the responder may tag every conversation she can see) ---------------- */
type InboxChat = { id: number; customer_id: number | null; owner_id: number };
function sharedBotAssignedTo(u: { id: number; salesperson_id?: number | null }, c: InboxChat): boolean {
  if (Number(c.owner_id) !== BB_SHARED_BOT_USER_ID || !c.customer_id || u.salesperson_id == null) return false;
  const cust = queryRow<{ salesperson_id: number | null }>("SELECT salesperson_id FROM customers WHERE id=?", [c.customer_id]);
  return !!cust && Number(cust.salesperson_id) === Number(u.salesperson_id);
}
/**
 * Same visibility as GET /bale-bot/chats (bbView all / own bot / assigned shared-bot expert / view-as).
 * User 29 and anyone without an inbox view get null. Does not grant any write other than consult tags.
 */
export function inboxChatForTagging(u: AuthUser, chatId: number): InboxChat | null {
  if (!u || Number(u.id) === SMC_SCOPE_NEVER_USER) return null;
  const bu = bbUser(u.id);
  if (!bu || !bbView(bu)) return null;
  const c = queryRow<InboxChat>("SELECT c.id, c.customer_id, b.user_id owner_id FROM bale_bot_chats c JOIN bale_bots b ON b.id=c.bot_id WHERE c.id=?", [chatId]);
  if (!c) return null;
  const visible = bbView(bu) === "all" || c.owner_id === bu.id || sharedBotAssignedTo(bu, c) || bvaCanSeeBotOwner(bu, c.owner_id);
  return visible ? c : null;
}
/** Linked customer of a visible inbox chat, or a ConsultTagError (404 not_found / not_linked). */
export function customerIdForInboxTagging(u: AuthUser, chatId: number): number {
  const c = inboxChatForTagging(u, chatId);
  if (!c) throw E(404, "not_found", ERR_FA.not_found);
  if (!c.customer_id) throw E(404, "not_linked", ERR_FA.not_linked);
  if (!customerRow(c.customer_id)) throw E(404, "customer_not_found", ERR_FA.customer_not_found);
  return Number(c.customer_id);
}

/* ---------------- consult send helpers (Bale chat vs Safir / «پیامک») ---------------- */
/** A real Bale conversation (not a t1007 paid-phone placeholder). */
export function customerHasBaleChat(customerId: number): boolean {
  try { return !!queryRow("SELECT 1 x FROM bale_bot_chats WHERE customer_id=? AND (chat_id IS NULL OR chat_id NOT LIKE 'tel:%') LIMIT 1", [customerId]); }
  catch { return false; }
}
export const customerSendChannel = (customerId: number): "bale" | "sms" => customerHasBaleChat(customerId) ? "bale" : "sms";

export type ConsultSendRecord = { channel: string; status: string; error: string | null; at: string | null; messageId: number | null };
export function recordConsultSend(customerId: number, o: { channel: string; status: string; error?: string | null; messageId?: number | null }): void {
  try {
    ensureConsultTagsSchema();
    const row = queryRow<{ id: number }>("SELECT id FROM consultation_forms WHERE customer_id=? ORDER BY COALESCE(updated_at, created_at) DESC, id DESC LIMIT 1", [customerId]);
    if (!row) return;
    executeChanges("UPDATE consultation_forms SET consult_send_channel=?, consult_send_status=?, consult_send_error=?, consult_send_at=?, consult_send_msg_id=? WHERE id=?",
      [o.channel, o.status, o.error ?? null, new Date().toISOString(), o.messageId ?? null, row.id]);
  } catch { /* never break the send */ }
}
export function lastConsultSend(customerId: number): ConsultSendRecord | undefined {
  try {
    const r = queryRow<{ consult_send_channel: string | null; consult_send_status: string | null; consult_send_error: string | null; consult_send_at: string | null; consult_send_msg_id: number | null }>(
      "SELECT consult_send_channel, consult_send_status, consult_send_error, consult_send_at, consult_send_msg_id FROM consultation_forms WHERE customer_id=? AND consult_send_status IS NOT NULL ORDER BY id DESC LIMIT 1", [customerId]);
    if (!r?.consult_send_status) return undefined;
    return { channel: r.consult_send_channel ?? "bale", status: r.consult_send_status, error: r.consult_send_error, at: r.consult_send_at, messageId: r.consult_send_msg_id };
  } catch { return undefined; }
}
