/**
 * t1171u «ثبت مدرک برای دیگران»: in a Bale chat a person (e.g. a mother) may send documents that belong to ANOTHER customer who is
 * already in the system (her son). The expert tags the file as usual, but picks that other customer; the document is stored on the
 * TARGET customer's file through the very same bdtTag() path (same sniffing, slot rules, approved-file pinning, history rows),
 * so everything that reads a customer's documents (wizard, open files, bot, checklist) sees it for the target only.
 *
 * Rules: server-side the actor must be allowed to tag the target (bdtCanTag: customers.update + own / granted scope); the target must
 * exist, not be merged, and differ from the chat's own customer. Ownership is never changed, no approval is touched, the source
 * customer's required-document completeness is unaffected (tags are keyed by the target's customer_id). A message already tagged for
 * one customer cannot be re-tagged for another until the first tag is removed. Audit: bale_doc_tag_sources + one history row on the
 * target's applications («از گفتگوی بله‌ی مشتری دیگر») and one on the source's. Additive; same flag as tagging (flag.bale_doc_tagging_v1).
 */
import { execute, queryRow, queryRows } from "./crm-db";
import { bdtCanTag, bdtTag, bdtUntag, ensureBdtSchema, type BdtActor, type BdtResult } from "./bale-doc-tagging";
import { smcAssignedOwnerClause, smcCanViewCustomer } from "./smc-access-scope";
import { bvaSalespersonIds } from "./bale-view-as";

let schemaDone = false;
export function ensureBdtOtherSchema(): void {
  ensureBdtSchema();
  if (schemaDone) return;
  execute(`CREATE TABLE IF NOT EXISTS bale_doc_tag_sources(
    tag_id INTEGER PRIMARY KEY,
    source_customer_id INTEGER NOT NULL,
    source_chat_row INTEGER NOT NULL,
    message_id INTEGER NOT NULL,
    target_customer_id INTEGER NOT NULL,
    doc_key TEXT NOT NULL,
    document_id INTEGER NOT NULL,
    actor_id INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    note TEXT NOT NULL)`);
  execute("CREATE INDEX IF NOT EXISTS ix_bdts_target ON bale_doc_tag_sources(target_customer_id)");
  execute("CREATE INDEX IF NOT EXISTS ix_bdts_source ON bale_doc_tag_sources(source_customer_id)");
  schemaDone = true;
}

const FA = "۰۱۲۳۴۵۶۷۸۹", AR = "٠١٢٣٤٥٦٧٨٩";
export const latinDigits = (s: string) => s.replace(/[۰-۹]/g, (d) => String(FA.indexOf(d))).replace(/[٠-٩]/g, (d) => String(AR.indexOf(d)));
const persianLetters = (s: string) => s.replace(/ي/g, "ی").replace(/ك/g, "ک");

/** Armita r2: the CRM shows phone numbers in full to staff who may open the customer; the masked form is only for a file the actor cannot open. */
export type BdtTarget = { id: number; name: string; phone: string; phoneMasked: boolean; nationalTail: string | null; status: string | null; expert: string | null };
const maskPhone = (p: string | null) => { const d = String(p ?? ""); return d.length >= 8 ? `${d.slice(0, 4)}•••${d.slice(-4)}` : d ? "•••" : ""; };

/**
 * Search customers the actor may tag (same rule as bdtCanTag, re-checked row by row): name, mobile (any part), national code TAIL
 * (≥ 3 digits), or customer id. The SQL pre-filter narrows to the actor's own + granted salespersons; bdtCanTag is the authority.
 */
export function bdtSearchTargets(actor: BdtActor & { customerScope?: "all" | "assigned" }, opts: { q: string; excludeCustomerId: number | null; limit?: number }): BdtTarget[] {
  ensureBdtOtherSchema();
  const q = latinDigits(String(opts.q ?? "")).replace(/\s+/g, " ").trim().replace(/^#/, "").slice(0, 60);
  if (q.length < 2) return [];
  const limit = Math.min(Math.max(opts.limit ?? 12, 1), 30);
  const where: string[] = ["c.merged_into_customer_id IS NULL"]; const params: (string | number)[] = [];
  if (opts.excludeCustomerId) { where.push("c.id<>?"); params.push(opts.excludeCustomerId); }
  const esc = (s: string) => s.replace(/[%_\\]/g, (m) => "\\" + m);
  if (/^\d+$/.test(q)) {
    const conds: string[] = [];
    if (q.length >= 3) { conds.push("c.phone LIKE ? ESCAPE '\\'"); params.push("%" + esc(q.replace(/^0+/, "") || q) + "%"); }
    if (q.length >= 3) { conds.push("c.national_code LIKE ? ESCAPE '\\'"); params.push("%" + esc(q)); }
    if (q.length <= 9) { conds.push("c.id=?"); params.push(Number(q)); }
    where.push("(" + conds.join(" OR ") + ")");
  } else {
    where.push("REPLACE(REPLACE(c.name,'ي','ی'),'ك','ک') LIKE ? ESCAPE '\\'"); params.push("%" + esc(persianLetters(q)) + "%");
  }
  // scope pre-filter (the final say is bdtCanTag below)
  if (actor.role !== "admin" && actor.customerScope !== "all") {
    const ids = new Set<number>(); if (actor.salespersonId != null) ids.add(Number(actor.salespersonId));
    for (const res of ["customers", "loan_files"] as const) { const cl = smcAssignedOwnerClause(actor as any, "x", res, false); if (cl?.kind === "all") { ids.clear(); ids.add(-1); break; } for (const n of cl?.salespersonIds ?? []) ids.add(n); }
    if (!ids.has(-1)) {
      if (!ids.size) return [];
      where.push("c.salesperson_id IN (" + [...ids].map(() => "?").join(",") + ")"); params.push(...ids);
    }
  }
  const rows = queryRows<any>(
    `SELECT c.id,c.name,c.phone,c.national_code,c.status,s.name spn FROM customers c LEFT JOIN salespersons s ON s.id=c.salesperson_id
     WHERE ${where.join(" AND ")} ORDER BY c.id DESC LIMIT 120`, params);
  const out: BdtTarget[] = [];
  for (const r of rows) {
    if (!bdtCanTag(actor, Number(r.id))) continue;
    const nc = latinDigits(String(r.national_code ?? "")).replace(/\D/g, "");
    const canOpen = bdtCanOpenCustomer(actor, Number(r.id));
    out.push({ id: Number(r.id), name: String(r.name ?? ""), phone: canOpen ? String(r.phone ?? "") : maskPhone(r.phone), phoneMasked: !canOpen, nationalTail: nc.length >= 4 ? nc.slice(-4) : null, status: r.status ?? null, expert: r.spn ?? null });
    if (out.length >= limit) break;
  }
  return out;
}

/** May the actor open this customer's file (read)? Admin / sales manager / scope all, own customer, delegated bot views, or a manager's view grant (team | all). */
export function bdtCanOpenCustomer(actor: BdtActor & { customerScope?: "all" | "assigned"; salesManager?: boolean; baseRole?: string }, customerId: number): boolean {
  if (actor.role === "admin" || actor.role === "sales_manager" || actor.salesManager === true || actor.baseRole === "sales_manager" || actor.customerScope === "all") return true;
  const c = queryRow<{ salesperson_id: number | null }>("SELECT salesperson_id FROM customers WHERE id=? AND merged_into_customer_id IS NULL", [customerId]);
  if (!c) return false;
  if (actor.salespersonId != null && c.salesperson_id != null && Number(c.salesperson_id) === Number(actor.salespersonId)) return true;
  try { if (c.salesperson_id != null && bvaSalespersonIds(actor as any).map(Number).includes(Number(c.salesperson_id))) return true; } catch { /* no delegated views */ }
  try { if (smcCanViewCustomer(actor as any, customerId, "customers")) return true; } catch { /* console off */ }
  return false;
}

/** The customer an active tag on this message belongs to (null when untagged). */
export function bdtActiveTagCustomer(messageId: number): number | null {
  ensureBdtSchema();
  const t = queryRow<{ customer_id: number }>("SELECT customer_id FROM bale_doc_tags WHERE message_id=? AND untagged_at IS NULL", [messageId]);
  return t ? Number(t.customer_id) : null;
}

type TagOpts = Parameters<typeof bdtTag>[0];
const hist = (customerId: number, action: string, actorId: number, at: string) => {
  for (const a of queryRows<{ id: number; stage: string }>("SELECT id,stage FROM loan_applications WHERE customer_id=? AND deleted_at IS NULL", [customerId]))
    execute("INSERT INTO loan_application_stage_history(application_id,from_stage,to_stage,action,reason,actor_id,created_at) VALUES(?,?,?,?,?,?,?)", [a.id, a.stage, a.stage, action, null, actorId, at]);
};

/** Guard for the ordinary (own customer) path too: a message tagged for another customer is untagged there first. */
export function bdtTagOwnerMismatch(messageId: number, customerId: number): boolean {
  const c = bdtActiveTagCustomer(messageId);
  return c != null && c !== customerId;
}

export function bdtTagForOther(opts: Omit<TagOpts, "customerId"> & { actor: BdtActor; sourceCustomerId: number; targetCustomerId: number }): BdtResult<{ tagId: number; documentId: number; replaced: boolean; targetCustomerId: number }> {
  ensureBdtOtherSchema();
  const { actor, sourceCustomerId, targetCustomerId, ...rest } = opts;
  if (!Number.isSafeInteger(targetCustomerId) || targetCustomerId <= 0) return { ok: false, status: 400, error: "bad_target" };
  if (targetCustomerId === sourceCustomerId) return { ok: false, status: 400, error: "same_customer" };
  // one answer for «no such customer», «merged» and «not yours», so nothing leaks about files the expert cannot reach
  if (!bdtCanTag(actor, targetCustomerId)) return { ok: false, status: 404, error: "target_not_found" };
  if (bdtTagOwnerMismatch(rest.message.id, targetCustomerId)) return { ok: false, status: 409, error: "tagged_for_other" };
  const out = bdtTag({ ...rest, customerId: targetCustomerId });
  if (!out.ok) return out;
  const at = new Date().toISOString();
  const note = `ثبت از گفتگوی بله‌ی مشتری #${sourceCustomerId} برای مشتری #${targetCustomerId}`;
  try {
    execute("INSERT OR REPLACE INTO bale_doc_tag_sources(tag_id,source_customer_id,source_chat_row,message_id,target_customer_id,doc_key,document_id,actor_id,created_at,note) VALUES(?,?,?,?,?,?,?,?,?,?)",
      [out.value.tagId, sourceCustomerId, rest.chatRow, rest.message.id, targetCustomerId, rest.type, out.value.documentId, actor.id, at, note]);
    hist(targetCustomerId, `bale_doc_from_other_chat:${sourceCustomerId}:${out.value.documentId}`, actor.id, at);
    hist(sourceCustomerId, `bale_doc_sent_for_other:${targetCustomerId}:${out.value.documentId}`, actor.id, at);
  } catch (e) { // never leave a document without its audit row
    try { bdtUntag({ actorId: actor.id, tagId: out.value.tagId }); } catch { /* best effort */ }
    throw e;
  }
  return { ok: true, value: { ...out.value, targetCustomerId } };
}

/** tag id → who the document was filed for / came from (for the chat bubble chip). */
export function bdtOtherInfoByChat(chatRow: number): Map<number, { targetCustomerId: number; sourceCustomerId: number }> {
  ensureBdtOtherSchema();
  const m = new Map<number, { targetCustomerId: number; sourceCustomerId: number }>();
  for (const r of queryRows<any>("SELECT t.message_id,t.customer_id FROM bale_doc_tags t WHERE t.chat_row=? AND t.untagged_at IS NULL", [chatRow])) {
    const s = queryRow<{ source_customer_id: number }>("SELECT source_customer_id FROM bale_doc_tag_sources WHERE message_id=? AND target_customer_id=? ORDER BY tag_id DESC LIMIT 1", [r.message_id, r.customer_id]);
    const chatCust = queryRow<{ customer_id: number | null }>("SELECT customer_id FROM bale_bot_chats WHERE id=?", [chatRow])?.customer_id;
    if (s && Number(r.customer_id) !== Number(s.source_customer_id)) m.set(Number(r.message_id), { targetCustomerId: Number(r.customer_id), sourceCustomerId: Number(s.source_customer_id) });
    else if (chatCust && Number(r.customer_id) !== Number(chatCust)) m.set(Number(r.message_id), { targetCustomerId: Number(r.customer_id), sourceCustomerId: Number(chatCust) });
  }
  return m;
}
