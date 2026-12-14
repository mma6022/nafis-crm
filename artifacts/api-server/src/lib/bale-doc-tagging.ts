/**
 * t1049 «ثبت به‌عنوان مدرک» (Mohammad, 2026-12-08): an operator tags a photo / file a customer sent in a Bale chat as one
 * of the active «تعریف مدارک» catalog types (t1050/t1051: the whole catalog, related to a facility or not — مدرک شغلی، ثنا…).
 * The file is copied to the customer's profile: the five identity keys into the existing customer_identity_documents store
 * (which the new-request wizard, open files, the portal and the customer Bale bot already read), every other key into
 * customer_catalog_documents. So any later facility request finds it on file.
 *
 * Same flag as the catalog (flag.bale_doc_tagging_v1). Additive only. Never sets approval; an approved document is never
 * replaced or removed from here. Files are copied, never moved or deleted (the Bale original stays in the chat).
 * t1052: a type only takes media its input kind accepts (images → image / image+file; other files → file / image+file,
 * within the admin's extension list); the bytes are sniffed, the Bale mime is not trusted.
 */
import fs from "node:fs";
import path from "node:path";
import { databasePath, execute, executeChanges, queryRow, queryRows, runImmediateTransaction } from "./crm-db";
import { isAllowedStoredFile, resolveCrmDataDir } from "./crm-data-dir";
import { smcCanEditCustomer } from "./smc-access-scope";
import { ensureOtherDocsSchema, storeOtherDoc, checkOtherTitle, otherTitleOf, otherAccepts, OTHER_DOC_KEY, OTHER_TITLE_ERR } from "./other-docs";
import { DC_FILE_MAX, DC_FLAG, DC_IMAGE_MAX, dcAccepts, dcList, dcOn, ensureDcSchema, isIdentityKey, openReturn, sniffFile, storeCustomerDoc, type DcType } from "./document-catalog";

export const BDT_FLAG = DC_FLAG;
export const bdtOn = dcOn;

let schemaDone = false;
export function ensureBdtSchema(): void {
  ensureDcSchema();
  if (schemaDone) return;
  execute(`CREATE TABLE IF NOT EXISTS bale_doc_tags(
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    message_id INTEGER NOT NULL,
    chat_row INTEGER NOT NULL,
    customer_id INTEGER NOT NULL,
    doc_key TEXT NOT NULL,
    store TEXT NOT NULL CHECK(store IN ('identity','catalog')),
    document_id INTEGER NOT NULL,
    previous_document_id INTEGER,
    tagged_by INTEGER NOT NULL,
    tagged_at TEXT NOT NULL,
    untagged_by INTEGER,
    untagged_at TEXT)`);
  execute("CREATE INDEX IF NOT EXISTS ix_bdt_message ON bale_doc_tags(message_id, untagged_at)");
  execute("CREATE INDEX IF NOT EXISTS ix_bdt_customer ON bale_doc_tags(customer_id, untagged_at)");
  execute("CREATE INDEX IF NOT EXISTS ix_bdt_document ON bale_doc_tags(store, document_id)");
  schemaDone = true;
}

const nowIso = () => new Date().toISOString();
const dataDir = () => resolveCrmDataDir(databasePath);
const storeOf = (key: string): "identity" | "catalog" => (isIdentityKey(key) ? "identity" : "catalog");
const T = (s: "identity" | "catalog") => s === "identity"
  ? { table: "customer_identity_documents", col: "document_type", kind: "identity" as const }
  : { table: "customer_catalog_documents", col: "doc_key", kind: "profile" as const };
// t1056u: a backfill reference points at the original loan-file document (not copied) → accept the loan store for catalog rows too
const fileOk = (s: "identity" | "catalog", p: unknown) => isAllowedStoredFile(p, dataDir(), T(s).kind) || (s === "catalog" && isAllowedStoredFile(p, dataDir(), "loan"));

/** Who may tag: the same rule as POST /customers/:id/identity-documents (customers.update + own customer when scope is «assigned»). */
export type BdtActor = { id: number; role: string; permissions?: string[]; customerScope?: "all" | "assigned"; salespersonId?: number | null };
export function bdtCanTag(a: BdtActor | null | undefined, customerId: number | null | undefined): boolean {
  if (!a || !customerId) return false;
  const c = queryRow<{ salesperson_id: number | null }>("SELECT salesperson_id FROM customers WHERE id=? AND merged_into_customer_id IS NULL", [customerId]);
  if (!c) return false;
  if (a.role !== "admin" && !(a.permissions ?? []).includes("customers.update")) return false;
  if (a.role === "admin" || a.customerScope === "all") return true;
  if (a.salespersonId != null && Number(c.salesperson_id) === Number(a.salespersonId)) return true;
  // t1052s: anyone with edit access to the customer through the manager's grants (loan_files_write / customers_write = team|all),
  // the same widening as draftCustomerAllowed (fix/t1047 1201186). Widen-only: «فقط مشاهده» never removes an own customer.
  return smcCanEditCustomer(a as any, Number(customerId), "loan_files") === true || smcCanEditCustomer(a as any, Number(customerId), "customers") === true;
}

export type BdtSlotState = "missing" | "pending" | "approved" | "needs_fix" | "stale";
export type BdtSlot = {
  type: string; label: string; kind: DcType["kind"]; allowedExts: string[]; identity: boolean; state: BdtSlotState; documentId: number | null; at: string | null;
  fromBale: { tagId: number; messageId: number; chatRow: number } | null; replaceable: boolean;
  returned?: { reason: string | null; at: string } | null;
};
type DocRow = { id: number; storage_path: string; created_at: string; approved_at: string | null; review_reason: string | null };
function latestDoc(customerId: number, key: string): DocRow | null {
  const s = storeOf(key), t = T(s);
  const r = queryRow<DocRow>(`SELECT id,storage_path,created_at,approved_at,review_reason FROM ${t.table} WHERE customer_id=? AND ${t.col}=? AND is_latest=1`, [customerId, key]);
  return r && fileOk(s, r.storage_path) ? r : null;
}
/** t816 vault: an approved employment / residence proof kept from an earlier file also counts (and locks the slot). */
function vaultApproved(customerId: number, key: string): { id: number; created_at: string } | null {
  try {
    const v = queryRow<any>("SELECT id,storage_path,created_at FROM customer_profile_documents WHERE customer_id=? AND document_type=? AND is_latest=1 AND approved_at IS NOT NULL", [customerId, key]);
    return v && isAllowedStoredFile(v.storage_path, dataDir(), "profile") ? v : null;
  } catch { return null; }
}
const identityChangedAt = (customerId: number) =>
  queryRow<{ v: string | null }>("SELECT identity_changed_at v FROM customers WHERE id=?", [customerId])?.v ?? null;

/** One slot per active file-type catalog entry (typed values are not taggable), with where each one came from. Read-only. */
export function bdtSlots(customerId: number): BdtSlot[] {
  ensureBdtSchema();
  const changed = identityChangedAt(customerId);
  const tags = new Map<string, { id: number; message_id: number; chat_row: number }>();
  for (const t of queryRows<any>("SELECT id,message_id,chat_row,store,document_id FROM bale_doc_tags WHERE customer_id=? AND untagged_at IS NULL", [customerId]))
    tags.set(`${t.store}:${t.document_id}`, t);
  return dcList({ activeOnly: true }).filter((d) => d.kind !== "typed").map((d) => {
    const r = latestDoc(customerId, d.key); const identity = isIdentityKey(d.key);
    void changed; // t1054u: documents stay valid indefinitely until an expert replaces / returns them
    let state: BdtSlotState = !r ? "missing" : r.review_reason ? "needs_fix" : r.approved_at ? "approved" : "pending";
    let at = r?.created_at ?? null, documentId = r?.id ?? null;
    if (!r) { const v = vaultApproved(customerId, d.key); if (v) { state = "approved"; at = v.created_at; } }
    const tg = r ? tags.get(`${storeOf(d.key)}:${r.id}`) : undefined;
    return { type: d.key, label: d.name, kind: d.kind, allowedExts: d.allowedExts, identity, state, documentId, at,
      fromBale: tg ? { tagId: tg.id, messageId: tg.message_id, chatRow: tg.chat_row } : null, replaceable: true,
      returned: (() => { const rt = openReturn(customerId, d.key); return rt ? { reason: rt.reason, at: rt.at } : null; })() };
  });
}

/** Catalog keys on file and current for the customer (the customer Bale bot skips asking for these). */
export function bdtTypesOnFile(customerId: number): Set<string> {
  if (!bdtOn()) return new Set();
  return new Set(bdtSlots(customerId).filter((s) => s.state === "pending" || s.state === "approved").map((s) => s.type));
}

export type BdtMessageTag = { tagId: number; type: string; label: string; current: boolean; approved: boolean; canUntag: boolean };
/** Active tags on a chat's messages, keyed by message id. */
export function bdtChatTags(chatRow: number): Record<number, BdtMessageTag> {
  ensureBdtSchema();
  const names = new Map(dcList().map((d) => [d.key, d.name]));
  const out: Record<number, BdtMessageTag> = {};
  for (const r of queryRows<any>("SELECT id,message_id,doc_key,store,document_id FROM bale_doc_tags WHERE chat_row=? AND untagged_at IS NULL ORDER BY id", [chatRow])) {
    const d = queryRow<{ is_latest: number; approved_at: string | null }>(`SELECT is_latest,approved_at FROM ${T(r.store).table} WHERE id=?`, [r.document_id]);
    out[Number(r.message_id)] = { tagId: r.id, type: r.doc_key, label: r.doc_key === OTHER_DOC_KEY ? (otherTitleOf(Number(r.document_id)) ?? "سایر") : names.get(r.doc_key) ?? r.doc_key, current: d?.is_latest === 1, approved: !!d?.approved_at, canUntag: d?.is_latest === 1 && !d?.approved_at };
  }
  return out;
}

export type BdtResult<T> = { ok: true; value: T } | { ok: false; status: number; error: string; extra?: Record<string, unknown> };
type Msg = { id: number; chat_row: number; dir: string; kind: string; file_state: string | null; file_path: string | null; file_name: string | null; deleted_at: string | null };

export function bdtTaggable(m: Pick<Msg, "dir" | "kind" | "file_state" | "deleted_at" | "file_path">): boolean {
  return m.dir === "in" && !m.deleted_at && m.file_state === "stored" && !!m.file_path && (m.kind === "photo" || m.kind === "document");
}

function historyAll(customerId: number, action: string, actorId: number, at: string) {
  for (const a of queryRows<{ id: number; stage: string }>("SELECT id,stage FROM loan_applications WHERE customer_id=? AND deleted_at IS NULL", [customerId]))
    execute("INSERT INTO loan_application_stage_history(application_id,from_stage,to_stage,action,reason,actor_id,created_at) VALUES(?,?,?,?,?,?,?)",
      [a.id, a.stage, a.stage, action, null, actorId, at]);
}
const histPrefix = (key: string) => (isIdentityKey(key) ? "identity_document" : "catalog_document");

/**
 * Tag message → catalog document of the customer. `replace` must be true when the slot already holds a (not approved) document.
 * An approved slot is locked here (409 approved_locked). Retagging the same message to another type moves the tag.
 */
export function bdtTag(opts: { actorId: number; chatRow: number; customerId: number; message: Msg; type: string; replace?: boolean; filesRoot: string; title?: unknown }): BdtResult<{ tagId: number; documentId: number; replaced: boolean }> {
  ensureBdtSchema();
  const { actorId, chatRow, customerId, message: m } = opts;
  if (opts.type === OTHER_DOC_KEY) return bdtTagOther(opts);
  const type = dcList({ activeOnly: true }).find((d) => d.key === opts.type && d.kind !== "typed");
  if (!type) return { ok: false, status: 400, error: "bad_type" };
  if (m.chat_row !== chatRow || !bdtTaggable(m)) return { ok: false, status: 409, error: "not_taggable" };
  const full = path.resolve(opts.filesRoot, m.file_path!);
  if (!full.startsWith(path.resolve(opts.filesRoot) + path.sep) || !fs.existsSync(full)) return { ok: false, status: 404, error: "file_missing" };
  const size = fs.statSync(full).size;
  if (size <= 0) return { ok: false, status: 409, error: "unsupported_file" };
  if (size > DC_FILE_MAX) return { ok: false, status: 413, error: "too_big" };
  const buf = fs.readFileSync(full);
  const sniff = sniffFile(buf, m.file_name || m.file_path);
  if (!sniff) return { ok: false, status: 409, error: "unsupported_file" };
  if (sniff.image && size > DC_IMAGE_MAX) return { ok: false, status: 413, error: "too_big" };
  if (!dcAccepts(type, sniff)) return { ok: false, status: 409, error: "kind_mismatch", extra: { type: type.key } };
  const slot = bdtSlots(customerId).find((s) => s.type === type.key)!;
  const store = storeOf(type.key);
  const prevTag = queryRow<{ id: number; doc_key: string; store: "identity" | "catalog"; document_id: number }>("SELECT id,doc_key,store,document_id FROM bale_doc_tags WHERE message_id=? AND untagged_at IS NULL", [m.id]);
  if (prevTag && prevTag.doc_key === type.key && slot.documentId === prevTag.document_id) return { ok: true, value: { tagId: prevTag.id, documentId: prevTag.document_id, replaced: false } };
  // t1054u: an approved document may be replaced (new version; approved files keep their pinned version). Moving this message's own
  // approved tag to another type would silently drop the approved document, so that stays locked.
  if (prevTag) {
    const pd = queryRow<{ approved_at: string | null; is_latest: number }>(`SELECT approved_at,is_latest FROM ${T(prevTag.store).table} WHERE id=?`, [prevTag.document_id]);
    if (pd?.is_latest === 1 && pd.approved_at) return { ok: false, status: 409, error: "approved_locked", extra: { type: prevTag.doc_key } };
  }
  if (slot.documentId && !opts.replace) return { ok: false, status: 409, error: "slot_taken", extra: { type: type.key, state: slot.state, fromBale: !!slot.fromBale } };
  const name = (m.file_name && m.file_name.trim()) || `bale-${m.id}.${sniff.ext}`;
  const at = nowIso();
  const res = runImmediateTransaction(() => {
    if (prevTag) untagRows(prevTag.id, actorId, at, customerId);
    const d = storeCustomerDoc({ customerId, key: type.key, buf, sniff, name, actorId, historyTag: "bale_tagged", inTx: true });
    const tagId = execute("INSERT INTO bale_doc_tags(message_id,chat_row,customer_id,doc_key,store,document_id,previous_document_id,tagged_by,tagged_at) VALUES(?,?,?,?,?,?,?,?,?)",
      [m.id, chatRow, customerId, type.key, store, d.id, d.previousId, actorId, at]);
    return { tagId, documentId: d.id, replaced: d.previousId != null };
  });
  return { ok: true, value: res };
}


/** t1166u «سایر»: tag a Bale photo / file as an extra customer document with the expert's own title. Always a NEW row
 *  (several «سایر» per customer); never replaces a catalog slot, never touches returns or approvals. */
function bdtTagOther(opts: { actorId: number; chatRow: number; customerId: number; message: Msg; replace?: boolean; filesRoot: string; title?: unknown }): BdtResult<{ tagId: number; documentId: number; replaced: boolean }> {
  ensureBdtSchema(); ensureOtherDocsSchema();
  const { actorId, chatRow, customerId, message: m } = opts;
  const t = checkOtherTitle(opts.title); if (!t.ok) return { ok: false, status: 400, error: t.code, extra: { message: OTHER_TITLE_ERR[t.code] } };
  if (m.chat_row !== chatRow || !bdtTaggable(m)) return { ok: false, status: 409, error: "not_taggable" };
  const full = path.resolve(opts.filesRoot, m.file_path!);
  if (!full.startsWith(path.resolve(opts.filesRoot) + path.sep) || !fs.existsSync(full)) return { ok: false, status: 404, error: "file_missing" };
  const size = fs.statSync(full).size;
  if (size <= 0) return { ok: false, status: 409, error: "unsupported_file" };
  if (size > DC_FILE_MAX) return { ok: false, status: 413, error: "too_big" };
  const buf = fs.readFileSync(full);
  const sniff = sniffFile(buf, m.file_name || m.file_path);
  if (!sniff || !otherAccepts(sniff)) return { ok: false, status: 409, error: "kind_mismatch", extra: { type: OTHER_DOC_KEY } };
  if (sniff.image && size > DC_IMAGE_MAX) return { ok: false, status: 413, error: "too_big" };
  const prevTag = queryRow<{ id: number; doc_key: string; store: "identity" | "catalog"; document_id: number }>("SELECT id,doc_key,store,document_id FROM bale_doc_tags WHERE message_id=? AND untagged_at IS NULL", [m.id]);
  if (prevTag) {
    const pd = queryRow<{ approved_at: string | null; is_latest: number }>(`SELECT approved_at,is_latest FROM ${T(prevTag.store).table} WHERE id=?`, [prevTag.document_id]);
    if (pd?.is_latest === 1 && pd.approved_at) return { ok: false, status: 409, error: "approved_locked", extra: { type: prevTag.doc_key } };
  }
  const name = (m.file_name && m.file_name.trim()) || `bale-${m.id}.${sniff.ext}`;
  const at = nowIso();
  let fail: BdtResult<{ tagId: number; documentId: number; replaced: boolean }> | null = null;
  try { return bdtTagOtherTx(); } catch (e) { if (fail) return fail; throw e; }
  function bdtTagOtherTx(): BdtResult<{ tagId: number; documentId: number; replaced: boolean }> {
  const res = runImmediateTransaction(() => {
    if (prevTag && prevTag.doc_key !== OTHER_DOC_KEY) untagRows(prevTag.id, actorId, at, customerId);
    else if (prevTag) executeChanges("UPDATE bale_doc_tags SET untagged_at=?, untagged_by=? WHERE id=?", [at, actorId, prevTag.id]); // an earlier «سایر» of this message stays on file
    const d = storeOtherDoc({ customerId, title: t.ok ? t.title : "", buf, name, actorId, historyTag: "bale_tagged", inTx: true });
    if (!d.ok) { fail = { ok: false, status: d.status, error: d.code, extra: { message: OTHER_TITLE_ERR[d.code] } }; throw new Error("t1166_rollback"); }
    const tagId = execute("INSERT INTO bale_doc_tags(message_id,chat_row,customer_id,doc_key,store,document_id,previous_document_id,tagged_by,tagged_at) VALUES(?,?,?,?,'catalog',?,NULL,?,?)",
      [m.id, chatRow, customerId, OTHER_DOC_KEY, d.id, actorId, at]);
    return { tagId, documentId: d.id, replaced: false };
  });
  return { ok: true, value: res };
  }
}

/** Inside a transaction: drop the tagged version from «latest» and bring back the version it replaced (if still on disk). */
function untagRows(tagId: number, actorId: number, at: string, customerId: number) {
  const t = queryRow<any>("SELECT * FROM bale_doc_tags WHERE id=? AND untagged_at IS NULL", [tagId]); if (!t) return;
  const tb = T(t.store);
  const d = queryRow<any>(`SELECT id,is_latest FROM ${tb.table} WHERE id=?`, [t.document_id]);
  if (t.doc_key === OTHER_DOC_KEY) { // t1166u: untagging a «سایر» only hides that one extra document; no version chain
    executeChanges("UPDATE customer_catalog_documents SET is_latest=0 WHERE id=? AND doc_key=?", [t.document_id, OTHER_DOC_KEY]);
    executeChanges("UPDATE bale_doc_tags SET untagged_at=?, untagged_by=? WHERE id=?", [at, actorId, tagId]);
    historyAll(customerId, `catalog_document_bale_untagged:${OTHER_DOC_KEY}:${t.document_id}`, actorId, at);
    return;
  }
  if (d?.is_latest === 1) {
    executeChanges(`UPDATE ${tb.table} SET is_latest=0 WHERE id=?`, [d.id]);
    const prev = t.previous_document_id ? queryRow<any>(`SELECT id,storage_path FROM ${tb.table} WHERE id=? AND customer_id=? AND ${tb.col}=?`, [t.previous_document_id, customerId, t.doc_key]) : null;
    if (prev && fileOk(t.store, prev.storage_path)) executeChanges(`UPDATE ${tb.table} SET is_latest=1 WHERE id=?`, [prev.id]);
  }
  executeChanges("UPDATE bale_doc_tags SET untagged_at=?, untagged_by=? WHERE id=?", [at, actorId, tagId]);
  historyAll(customerId, `${histPrefix(t.doc_key)}_bale_untagged:${t.doc_key}:${t.document_id}`, actorId, at);
}

/** Remove a tag. Only while the tagged version is still the latest and not approved. The copied file is kept. */
export function bdtUntag(opts: { actorId: number; tagId: number }): BdtResult<{ customerId: number; chatRow: number }> {
  ensureBdtSchema();
  const t = queryRow<any>("SELECT * FROM bale_doc_tags WHERE id=? AND untagged_at IS NULL", [opts.tagId]);
  if (!t) return { ok: false, status: 404, error: "not_found" };
  const d = queryRow<any>(`SELECT is_latest,approved_at FROM ${T(t.store).table} WHERE id=?`, [t.document_id]);
  if (d?.approved_at && d.is_latest === 1) return { ok: false, status: 409, error: "approved_locked" };
  runImmediateTransaction(() => untagRows(t.id, opts.actorId, nowIso(), Number(t.customer_id)));
  return { ok: true, value: { customerId: Number(t.customer_id), chatRow: Number(t.chat_row) } };
}

/** For GET /customers/:id/identity-documents: which latest identity document came from a Bale tag. */
export function bdtSourceByDocument(customerId: number): Map<number, { messageId: number; chatRow: number }> {
  const m = new Map<number, { messageId: number; chatRow: number }>();
  if (!bdtOn()) return m;
  ensureBdtSchema();
  for (const r of queryRows<any>("SELECT document_id,message_id,chat_row FROM bale_doc_tags WHERE customer_id=? AND store='identity' AND untagged_at IS NULL", [customerId]))
    m.set(Number(r.document_id), { messageId: Number(r.message_id), chatRow: Number(r.chat_row) });
  return m;
}

/** customer Bale bot «مدارک» list: the names it asks, mapped to catalog keys. */
export const BDT_CB_NAME_TO_TYPE: Record<string, string> = {
  "روی کارت ملی": "national_card_front",
  "پشت کارت ملی": "national_card_back",
  "صفحه‌ی اول شناسنامه": "birth_cert_p1",
  "مدرک شغلی": "employment_proof",
  "مدرک محل سکونت": "residence_proof",
};
