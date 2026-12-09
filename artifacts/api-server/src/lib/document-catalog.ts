/**
 * t1049/t1050/t1051/t1052 «تعریف مدارک» (Mohammad, 2026-12-08): an admin-defined catalog of documents a customer can submit.
 * Each type has an input kind: typed value (text / number / amount / phone), image only, file only (any document, optional
 * extension list) or image+file. Plans pick from the catalog what the borrower (متقاضی) and guarantor (ضامن) must bring.
 * Documents are kept on the customer (customer-level), so they are reused by every facility request and by the Bale tag sheet.
 *
 * One flag for the whole feature: flag.bale_doc_tagging_v1 ('1' = ON; absent / anything else = OFF → routes 404, nothing created).
 * Additive only: new tables; seeding inserts catalog rows (INSERT OR IGNORE). loan_plans rows, contract text/templates and every
 * file's approval stay untouched. The five identity keys keep living in customer_identity_documents (the store every existing
 * flow already reads); every other catalog file goes to the customer profile store.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { databasePath, execute, executeChanges, queryRow, queryRows, runImmediateTransaction } from "./crm-db";
import { documentStoreDir, isAllowedStoredFile, resolveCrmDataDir } from "./crm-data-dir";

export const DC_FLAG = "flag.bale_doc_tagging_v1";
export function dcOn(): boolean {
  try { return queryRow<{ value: string }>("SELECT value FROM call_queue_settings WHERE key=?", [DC_FLAG])?.value === "1"; }
  catch { return false; }
}

export type DcKind = "typed" | "image" | "file" | "image_file";
export type DcValueType = "text" | "number" | "amount" | "phone";
export const DC_KINDS: DcKind[] = ["typed", "image", "file", "image_file"];
export const DC_VALUE_TYPES: DcValueType[] = ["text", "number", "amount", "phone"];
export const IDENTITY_KEYS = ["national_card_front", "national_card_back", "birth_cert_p1", "birth_cert_p2", "birth_cert_p3"] as const;
const IDENTITY_SET = new Set<string>(IDENTITY_KEYS);
export const isIdentityKey = (k: string) => IDENTITY_SET.has(k);
export const DC_IMAGE_MAX = 10 * 1024 * 1024;
export const DC_FILE_MAX = 20 * 1024 * 1024;
/** Never stored from a customer, whatever the admin allows. */
const BLOCKED_EXT = new Set(["exe", "bat", "cmd", "com", "msi", "js", "mjs", "vbs", "ps1", "sh", "jar", "apk", "html", "htm", "svg", "php", "dll", "scr"]);

export type DcType = { id: number; key: string; name: string; kind: DcKind; valueType: DcValueType | null; allowedExts: string[]; active: boolean; sortOrder: number; system: boolean };
type DcRow = { id: number; key: string; name_fa: string; kind: DcKind; value_type: DcValueType | null; allowed_exts: string | null; active: number; sort_order: number; is_system: number };
const view = (r: DcRow): DcType => ({ id: r.id, key: r.key, name: r.name_fa, kind: r.kind, valueType: r.value_type, allowedExts: r.allowed_exts ? r.allowed_exts.split(",").filter(Boolean) : [],
  active: r.active === 1, sortOrder: r.sort_order, system: r.is_system === 1 });

const SEED: Array<[string, string, DcKind, DcValueType | null, number]> = [
  ["national_card_front", "روی کارت ملی", "image_file", null, 1],
  ["national_card_back", "پشت کارت ملی", "image_file", null, 1],
  ["birth_cert_p1", "شناسنامه - صفحه اول", "image_file", null, 1],
  ["birth_cert_p2", "شناسنامه - صفحه دوم", "image_file", null, 1],
  ["birth_cert_p3", "شناسنامه - صفحه سوم", "image_file", null, 1],
  ["employment_proof", "عکس مدرک شغلی", "image_file", null, 1],
  ["residence_proof", "مدرک محل سکونت", "image_file", null, 1],
  ["business_license", "جواز کسب", "image_file", null, 0],
  ["sana_registration", "برگه‌ی ثبت‌نام ثنا", "image_file", null, 0],
  ["average_balance_3_months", "میانگین موجودی ۳ ماهه", "image_file", null, 0], // Mohammad 2026-12-08: legacy loan-file uploads (jpg/png/pdf) get linked by the t1056 backfill
  ["monthly_salary", "مبلغ حقوق ماهیانه", "typed", "amount", 0],
  ["landline_phone", "تلفن ثابت", "typed", "phone", 0],
];

let schemaDone = false;
export function ensureDcSchema(): void {
  if (schemaDone) return;
  execute(`CREATE TABLE IF NOT EXISTS document_catalog(
    id INTEGER PRIMARY KEY AUTOINCREMENT, key TEXT NOT NULL UNIQUE, name_fa TEXT NOT NULL,
    kind TEXT NOT NULL CHECK(kind IN ('typed','image','file','image_file')),
    value_type TEXT CHECK(value_type IS NULL OR value_type IN ('text','number','amount','phone')),
    allowed_exts TEXT, active INTEGER NOT NULL DEFAULT 1, sort_order INTEGER NOT NULL DEFAULT 0, is_system INTEGER NOT NULL DEFAULT 0,
    created_by_user_id INTEGER, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`);
  execute(`CREATE TABLE IF NOT EXISTS customer_catalog_documents(
    id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id INTEGER NOT NULL, doc_key TEXT NOT NULL, storage_path TEXT NOT NULL, original_name TEXT NOT NULL,
    mime_type TEXT NOT NULL, size_bytes INTEGER NOT NULL, sha256 TEXT NOT NULL, created_by_user_id INTEGER NOT NULL, created_at TEXT NOT NULL,
    version INTEGER NOT NULL DEFAULT 1, is_latest INTEGER NOT NULL DEFAULT 1, approved_at TEXT, approved_by_user_id INTEGER, review_reason TEXT)`);
  execute("CREATE INDEX IF NOT EXISTS ix_ccd_customer ON customer_catalog_documents(customer_id, doc_key, is_latest)");
  execute(`CREATE TABLE IF NOT EXISTS customer_catalog_values(
    id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id INTEGER NOT NULL, doc_key TEXT NOT NULL, value_text TEXT NOT NULL,
    created_by_user_id INTEGER NOT NULL, created_at TEXT NOT NULL, is_latest INTEGER NOT NULL DEFAULT 1)`);
  execute("CREATE INDEX IF NOT EXISTS ix_ccv_customer ON customer_catalog_values(customer_id, doc_key, is_latest)");
  execute(`CREATE TABLE IF NOT EXISTS loan_plan_document_requirements(
    id INTEGER PRIMARY KEY AUTOINCREMENT, plan_id INTEGER NOT NULL, party TEXT NOT NULL CHECK(party IN ('borrower','guarantor')),
    doc_key TEXT NOT NULL, required INTEGER NOT NULL DEFAULT 1, sort_order INTEGER NOT NULL DEFAULT 0,
    created_by_user_id INTEGER, created_at TEXT NOT NULL, UNIQUE(plan_id, party, doc_key))`);
  execute(`CREATE TABLE IF NOT EXISTS loan_application_guarantor_catalog(
    id INTEGER PRIMARY KEY AUTOINCREMENT, application_id INTEGER NOT NULL, doc_key TEXT NOT NULL, storage_path TEXT, original_name TEXT,
    mime_type TEXT, size_bytes INTEGER, sha256 TEXT, value_text TEXT, created_by_user_id INTEGER NOT NULL, created_at TEXT NOT NULL,
    is_latest INTEGER NOT NULL DEFAULT 1)`);
  execute("CREATE INDEX IF NOT EXISTS ix_lagc_app ON loan_application_guarantor_catalog(application_id, doc_key, is_latest)");
  // t1054u: version pins — a finally approved loan file keeps the customer-level version it was approved with
  execute(`CREATE TABLE IF NOT EXISTS loan_application_catalog_pins(
    id INTEGER PRIMARY KEY AUTOINCREMENT, application_id INTEGER NOT NULL, party TEXT NOT NULL DEFAULT 'borrower', doc_key TEXT NOT NULL,
    store TEXT, ref_id INTEGER, value_text TEXT, pinned_at TEXT NOT NULL, reason TEXT NOT NULL DEFAULT 'final_approval',
    UNIQUE(application_id, party, doc_key))`);
  // t1055u: «عودت برای اصلاح» — an expert marks a customer document for replacement (optional reason); a newer version resolves it
  execute(`CREATE TABLE IF NOT EXISTS customer_document_returns(
    id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id INTEGER NOT NULL, doc_key TEXT NOT NULL, party TEXT NOT NULL DEFAULT 'borrower',
    application_id INTEGER, reason TEXT, returned_by_user_id INTEGER NOT NULL, returned_at TEXT NOT NULL,
    resolved_at TEXT, resolved_by_user_id INTEGER)`);
  execute("CREATE INDEX IF NOT EXISTS ix_cdr_customer ON customer_document_returns(customer_id, doc_key, resolved_at)");
  // t1056u: backfill run log (undo)
  execute(`CREATE TABLE IF NOT EXISTS document_catalog_backfill_runs(
    id INTEGER PRIMARY KEY AUTOINCREMENT, started_at TEXT NOT NULL, finished_at TEXT, mode TEXT NOT NULL, summary_json TEXT, undone_at TEXT)`);
  const now = new Date().toISOString();
  SEED.forEach(([key, name, kind, vt, sys], i) =>
    execute("INSERT OR IGNORE INTO document_catalog(key,name_fa,kind,value_type,active,sort_order,is_system,created_at,updated_at) VALUES(?,?,?,?,1,?,?,?,?)",
      [key, name, kind, vt, (i + 1) * 10, sys, now, now]));
  schemaDone = true;
}

export function dcList(opts: { activeOnly?: boolean } = {}): DcType[] {
  ensureDcSchema();
  return queryRows<DcRow>(`SELECT * FROM document_catalog ${opts.activeOnly ? "WHERE active=1" : ""} ORDER BY sort_order, id`).map(view);
}
export function dcGet(key: string): DcType | null {
  ensureDcSchema();
  const r = queryRow<DcRow>("SELECT * FROM document_catalog WHERE key=?", [key]); return r ? view(r) : null;
}
/** Admins and sales managers (users.role='sales_manager' acts as role 'admin'). */
export const dcCanManage = (u: { role?: string } | null | undefined) => u?.role === "admin";

export type DcInput = { name?: unknown; kind?: unknown; valueType?: unknown; allowedExts?: unknown; active?: unknown };
export type DcResult<T> = { ok: true; value: T } | { ok: false; status: number; error: string };
function normExts(v: unknown): string[] | null {
  const raw = Array.isArray(v) ? v : typeof v === "string" ? v.split(/[,\s،]+/) : [];
  const out = [...new Set(raw.map((x) => String(x).trim().toLowerCase().replace(/^\./, "")).filter(Boolean))];
  if (out.some((e) => !/^[a-z0-9]{1,8}$/.test(e) || BLOCKED_EXT.has(e))) return null;
  return out;
}
function checkInput(i: DcInput, partial: boolean): DcResult<{ name?: string; kind?: DcKind; valueType?: DcValueType | null; exts?: string[]; active?: boolean }> {
  const out: { name?: string; kind?: DcKind; valueType?: DcValueType | null; exts?: string[]; active?: boolean } = {};
  if (i.name !== undefined || !partial) {
    const name = String(i.name ?? "").trim().replace(/\s+/g, " ");
    if (name.length < 2 || name.length > 80) return { ok: false, status: 400, error: "bad_name" };
    out.name = name;
  }
  if (i.kind !== undefined || !partial) {
    if (!DC_KINDS.includes(i.kind as DcKind)) return { ok: false, status: 400, error: "bad_kind" };
    out.kind = i.kind as DcKind;
    if (out.kind === "typed") {
      if (!DC_VALUE_TYPES.includes(i.valueType as DcValueType)) return { ok: false, status: 400, error: "bad_value_type" };
      out.valueType = i.valueType as DcValueType;
    } else out.valueType = null;
    if (out.kind === "file" || out.kind === "image_file") { const e = normExts(i.allowedExts); if (!e) return { ok: false, status: 400, error: "bad_exts" }; out.exts = e; }
    else out.exts = [];
  }
  if (i.active !== undefined) out.active = i.active === true;
  return { ok: true, value: out };
}
function slugKey(name: string): string {
  const base = "doc_" + crypto.createHash("sha1").update(name + Date.now() + Math.random()).digest("hex").slice(0, 10);
  return base;
}
export function dcCreate(i: DcInput, actorId: number): DcResult<DcType> {
  ensureDcSchema();
  const c = checkInput(i, false); if (!c.ok) return c;
  if (queryRow("SELECT 1 x FROM document_catalog WHERE name_fa=?", [c.value.name!])) return { ok: false, status: 409, error: "duplicate_name" };
  const now = new Date().toISOString();
  const max = queryRow<{ m: number }>("SELECT COALESCE(MAX(sort_order),0) m FROM document_catalog")!.m;
  const id = execute("INSERT INTO document_catalog(key,name_fa,kind,value_type,allowed_exts,active,sort_order,is_system,created_by_user_id,created_at,updated_at) VALUES(?,?,?,?,?,1,?,0,?,?,?)",
    [slugKey(c.value.name!), c.value.name!, c.value.kind!, c.value.valueType ?? null, c.value.exts?.length ? c.value.exts.join(",") : null, Number(max) + 10, actorId, now, now]);
  return { ok: true, value: view(queryRow<DcRow>("SELECT * FROM document_catalog WHERE id=?", [id])!) };
}
/** Kind of a system type (the five identity documents) stays image+file: the identity store only takes images / PDF. */
export function dcUpdate(id: number, i: DcInput): DcResult<DcType> {
  ensureDcSchema();
  const r = queryRow<DcRow>("SELECT * FROM document_catalog WHERE id=?", [id]); if (!r) return { ok: false, status: 404, error: "not_found" };
  const c = checkInput(i, true); if (!c.ok) return c;
  if (c.value.kind && r.is_system && c.value.kind !== r.kind) return { ok: false, status: 409, error: "system_kind" };
  if (c.value.name && queryRow("SELECT 1 x FROM document_catalog WHERE name_fa=? AND id<>?", [c.value.name, id])) return { ok: false, status: 409, error: "duplicate_name" };
  const kind = c.value.kind ?? r.kind;
  executeChanges("UPDATE document_catalog SET name_fa=?, kind=?, value_type=?, allowed_exts=?, active=?, updated_at=? WHERE id=?", [
    c.value.name ?? r.name_fa, kind, c.value.kind ? (c.value.valueType ?? null) : r.value_type,
    c.value.kind ? (c.value.exts?.length ? c.value.exts.join(",") : null) : r.allowed_exts,
    c.value.active === undefined ? r.active : c.value.active ? 1 : 0, new Date().toISOString(), id]);
  return { ok: true, value: view(queryRow<DcRow>("SELECT * FROM document_catalog WHERE id=?", [id])!) };
}
export function dcReorder(ids: number[]): void {
  ensureDcSchema();
  runImmediateTransaction(() => ids.forEach((id, i) => executeChanges("UPDATE document_catalog SET sort_order=?, updated_at=? WHERE id=?", [(i + 1) * 10, new Date().toISOString(), id])));
}

/* ---------------- file validation ---------------- */
export type Sniff = { mime: string; ext: string; image: boolean };
export function sniffFile(buf: Buffer, name: string | null | undefined): Sniff | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return { mime: "image/jpeg", ext: "jpg", image: true };
  if (buf.length >= 8 && buf.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return { mime: "image/png", ext: "png", image: true };
  if (buf.length >= 12 && buf.subarray(0, 4).toString("latin1") === "RIFF" && buf.subarray(8, 12).toString("latin1") === "WEBP") return { mime: "image/webp", ext: "webp", image: true };
  if (buf.length >= 5 && buf.subarray(0, 5).toString("latin1") === "%PDF-") return { mime: "application/pdf", ext: "pdf", image: false };
  const ext = (path.extname(String(name ?? "")).slice(1) || "").toLowerCase();
  if (!/^[a-z0-9]{1,8}$/.test(ext)) return null;
  const MIME: Record<string, string> = { xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", xls: "application/vnd.ms-excel",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", doc: "application/msword", csv: "text/csv", txt: "text/plain", zip: "application/zip", rar: "application/vnd.rar" };
  return { mime: MIME[ext] ?? "application/octet-stream", ext, image: false };
}
/** Does this catalog type take this file? images → image / image_file; other files → file / image_file (extension list applies to files). */
export function dcAccepts(t: Pick<DcType, "kind" | "allowedExts" | "key">, s: Sniff): boolean {
  if (BLOCKED_EXT.has(s.ext)) return false;
  if (t.kind === "typed") return false;
  if (isIdentityKey(t.key) && !(s.image ? s.mime !== "image/webp" : s.ext === "pdf")) return false; // identity store: JPG / PNG / PDF only
  if (s.image) return t.kind === "image" || t.kind === "image_file";
  if (t.kind !== "file" && t.kind !== "image_file") return false;
  return !t.allowedExts.length || t.allowedExts.includes(s.ext);
}
/** Media class of a Bale message for the sheet filter (before the bytes are read). */
export function mediaClass(kind: string, mime: string | null, name: string | null): "image" | "file" {
  if (kind === "photo") return "image";
  return /^image\/(jpeg|png|webp)$/i.test(mime ?? "") || /\.(jpe?g|png|webp)$/i.test(name ?? "") ? "image" : "file";
}
export function dcTypesForMedia(cls: "image" | "file", ext: string | null): DcType[] {
  return dcList({ activeOnly: true }).filter((t) => t.kind !== "typed" && (cls === "image" ? t.kind !== "file"
    : (t.kind === "file" || t.kind === "image_file") && (!t.allowedExts.length || (ext ? t.allowedExts.includes(ext) : false)) && (!isIdentityKey(t.key) || ext === "pdf")));
}

/* ---------------- typed values ---------------- */
const FA = "۰۱۲۳۴۵۶۷۸۹", AR = "٠١٢٣٤٥٦٧٨٩";
const latin = (s: string) => s.replace(/[۰-۹]/g, (d) => String(FA.indexOf(d))).replace(/[٠-٩]/g, (d) => String(AR.indexOf(d)));
export function normValue(vt: DcValueType | null, raw: unknown): string | null {
  const s = latin(String(raw ?? "")).trim();
  if (!s) return null;
  if (vt === "number") return /^-?\d+(\.\d+)?$/.test(s.replace(/[,٬]/g, "")) ? s.replace(/[,٬]/g, "") : null;
  if (vt === "amount") { const d = s.replace(/[,٬\s]/g, ""); return /^\d{1,15}$/.test(d) ? String(Number(d)) : null; }
  if (vt === "phone") { const d = s.replace(/[\s\-()]/g, "").replace(/^\+98/, "0"); return /^0\d{10}$/.test(d) ? d : null; }
  return s.length <= 500 ? s : null;
}

/* ---------------- customer-level store ---------------- */
const dataDir = () => resolveCrmDataDir(databasePath);
const nowIso = () => new Date().toISOString();
export type CustDoc = { key: string; store: "identity" | "catalog" | "profile" | "loan_document"; id: number; at: string; approved: boolean; needsFix: boolean; name: string; mime: string };
function identityChangedAt(customerId: number) { return queryRow<{ v: string | null }>("SELECT identity_changed_at v FROM customers WHERE id=?", [customerId])?.v ?? null; }
/** The latest on-file document of a key, from whichever store keeps that key. Stale identity docs (before an identity change) are not on file. */
export function customerDoc(customerId: number, key: string): CustDoc | null {
  ensureDcSchema();
  if (isIdentityKey(key)) {
    const r = queryRow<any>("SELECT id,storage_path,created_at,approved_at,review_reason,original_name,mime_type FROM customer_identity_documents WHERE customer_id=? AND document_type=? AND is_latest=1", [customerId, key]);
    if (!r || !isAllowedStoredFile(r.storage_path, dataDir(), "identity")) return null;
    // t1054u: documents stay valid indefinitely until an expert replaces / returns them (identity_changed_at no longer hides them here)
    return { key, store: "identity", id: r.id, at: r.created_at, approved: !!r.approved_at, needsFix: !!r.review_reason, name: r.original_name, mime: r.mime_type };
  }
  const r = queryRow<any>("SELECT id,storage_path,created_at,approved_at,review_reason,original_name,mime_type FROM customer_catalog_documents WHERE customer_id=? AND doc_key=? AND is_latest=1", [customerId, key]);
  if (r && (isAllowedStoredFile(r.storage_path, dataDir(), "profile") || isAllowedStoredFile(r.storage_path, dataDir(), "loan"))) return { key, store: "catalog", id: r.id, at: r.created_at, approved: !!r.approved_at, needsFix: !!r.review_reason, name: r.original_name, mime: r.mime_type };
  // t816 vault (employment / residence proofs approved on an earlier file) also counts as on file
  try {
    const v = queryRow<any>("SELECT id,storage_path,created_at,approved_at,original_name,mime_type FROM customer_profile_documents WHERE customer_id=? AND document_type=? AND is_latest=1 AND approved_at IS NOT NULL", [customerId, key]);
    if (v && isAllowedStoredFile(v.storage_path, dataDir(), "profile")) return { key, store: "profile", id: v.id, at: v.created_at, approved: true, needsFix: false, name: v.original_name, mime: v.mime_type };
  } catch { /* table absent on old copies */ }
  return null;
}
export function customerValue(customerId: number, key: string): { value: string; at: string } | null {
  ensureDcSchema();
  const r = queryRow<any>("SELECT value_text,created_at FROM customer_catalog_values WHERE customer_id=? AND doc_key=? AND is_latest=1", [customerId, key]);
  return r ? { value: r.value_text, at: r.created_at } : null;
}
export function setCustomerValue(customerId: number, key: string, value: string, actorId: number): void {
  ensureDcSchema();
  runImmediateTransaction(() => {
    const cur = customerValue(customerId, key);
    pinApprovedFilesBeforeReplace(customerId, key, cur ? { value: cur.value } : null);
    executeChanges("UPDATE customer_catalog_values SET is_latest=0 WHERE customer_id=? AND doc_key=? AND is_latest=1", [customerId, key]);
    execute("INSERT INTO customer_catalog_values(customer_id,doc_key,value_text,created_by_user_id,created_at,is_latest) VALUES(?,?,?,?,?,1)", [customerId, key, value, actorId, nowIso()]);
  });
}
function historyAll(customerId: number, action: string, actorId: number, at: string) {
  for (const a of queryRows<{ id: number; stage: string }>("SELECT id,stage FROM loan_applications WHERE customer_id=? AND deleted_at IS NULL", [customerId]))
    execute("INSERT INTO loan_application_stage_history(application_id,from_stage,to_stage,action,reason,actor_id,created_at) VALUES(?,?,?,?,?,?,?)", [a.id, a.stage, a.stage, action, null, actorId, at]);
}
/**
 * Store bytes as the customer's latest document of `key` (inside the caller's transaction or its own). Never sets approval.
 * Returns the store and row id. The caller has already checked dcAccepts.
 */
export function storeCustomerDoc(opts: { customerId: number; key: string; buf: Buffer; sniff: Sniff; name: string; actorId: number; historyTag: string; inTx?: boolean }): { store: "identity" | "catalog"; id: number; previousId: number | null } {
  ensureDcSchema();
  const identity = isIdentityKey(opts.key);
  const dir = path.join(documentStoreDir(dataDir(), identity ? "identity" : "profile"), String(opts.customerId), ...(identity ? [] : ["catalog"]));
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const target = path.join(dir, `${crypto.randomUUID()}.${opts.sniff.ext}`);
  fs.writeFileSync(target, opts.buf, { mode: 0o600 });
  const digest = crypto.createHash("sha256").update(opts.buf).digest("hex");
  const at = nowIso();
  const table = identity ? "customer_identity_documents" : "customer_catalog_documents";
  const col = identity ? "document_type" : "doc_key";
  const work = () => {
    const before = queryRow<{ id: number }>(`SELECT id FROM ${table} WHERE customer_id=? AND ${col}=? AND is_latest=1`, [opts.customerId, opts.key]);
    const cur = customerDoc(opts.customerId, opts.key);
    pinApprovedFilesBeforeReplace(opts.customerId, opts.key, cur ? { store: cur.store, id: cur.id } : null);
    executeChanges(`UPDATE ${table} SET is_latest=0 WHERE customer_id=? AND ${col}=? AND is_latest=1`, [opts.customerId, opts.key]);
    const v = queryRow<{ v: number }>(`SELECT COALESCE(MAX(version),0) v FROM ${table} WHERE customer_id=? AND ${col}=?`, [opts.customerId, opts.key])?.v ?? 0;
    const id = execute(`INSERT INTO ${table}(customer_id,${col},storage_path,original_name,mime_type,size_bytes,sha256,created_by_user_id,created_at,version,is_latest) VALUES(?,?,?,?,?,?,?,?,?,?,1)`,
      [opts.customerId, opts.key, target, opts.name, opts.sniff.mime, opts.buf.length, digest, opts.actorId, at, Number(v) + 1]);
    historyAll(opts.customerId, `${identity ? "identity_document" : "catalog_document"}_${opts.historyTag}:${opts.key}:${id}`, opts.actorId, at);
    executeChanges("UPDATE customer_document_returns SET resolved_at=?,resolved_by_user_id=? WHERE customer_id=? AND doc_key=? AND resolved_at IS NULL", [at, opts.actorId, opts.customerId, opts.key]);
    return { store: identity ? "identity" as const : "catalog" as const, id, previousId: before?.id ?? null };
  };
  try { return opts.inTx ? work() : runImmediateTransaction(work); }
  catch (e) { try { fs.unlinkSync(target); } catch { /* our own fresh copy */ } throw e; }
}
export function customerDocFilePath(store: "identity" | "catalog" | "profile" | "loan_document", id: number, customerId: number): { path: string; mime: string; name: string } | null {
  if (store === "loan_document") {
    const r = queryRow<any>(`SELECT d.storage_path,d.mime_type,d.original_name FROM loan_application_documents d JOIN loan_applications a ON a.id=d.application_id WHERE d.id=? AND a.customer_id=?`, [id, customerId]);
    if (!r?.storage_path || !isAllowedStoredFile(r.storage_path, dataDir(), "loan")) return null;
    return { path: fs.realpathSync(r.storage_path), mime: r.mime_type ?? "application/octet-stream", name: r.original_name ?? "document" };
  }
  ensureDcSchema();
  const table = store === "identity" ? "customer_identity_documents" : store === "catalog" ? "customer_catalog_documents" : "customer_profile_documents";
  const r = queryRow<any>(`SELECT storage_path,mime_type,original_name FROM ${table} WHERE id=? AND customer_id=?`, [id, customerId]);
  if (!r || !(isAllowedStoredFile(r.storage_path, dataDir(), store === "identity" ? "identity" : "profile") || (store === "catalog" && isAllowedStoredFile(r.storage_path, dataDir(), "loan")))) return null;
  return { path: fs.realpathSync(r.storage_path), mime: r.mime_type, name: r.original_name };
}

/* ---------------- t1054u pins for finally approved files ---------------- */
/** Finally approved = «تکمیل‌شده» with status approved (admin_approved_at set). */
export const dcFinallyApproved = (a: { stage?: string | null; status?: string | null }) => a.stage === "completed" && a.status === "approved";
type PinRow = { store: string | null; ref_id: number | null; value_text: string | null };
function pinOf(applicationId: number, key: string): PinRow | null {
  return queryRow<PinRow>("SELECT store,ref_id,value_text FROM loan_application_catalog_pins WHERE application_id=? AND party='borrower' AND doc_key=?", [applicationId, key]) ?? null;
}
/** Inside a transaction, BEFORE a new customer-level version becomes latest: every finally approved file of the customer that has
 *  no pin yet for this key is pinned to the version that is latest now (the one it was approved with). */
export function pinApprovedFilesBeforeReplace(customerId: number, key: string, current: { store: string; id: number } | { value: string } | null): void {
  const apps = queryRows<{ id: number; stage: string; status: string }>("SELECT id,stage,status FROM loan_applications WHERE customer_id=? AND deleted_at IS NULL AND stage='completed' AND status='approved'", [customerId]);
  const at = nowIso();
  for (const a of apps) {
    if (pinOf(a.id, key)) continue;
    const store = current && "store" in current ? current.store : null;
    const ref = current && "id" in current ? current.id : null;
    const val = current && "value" in current ? current.value : null;
    execute("INSERT OR IGNORE INTO loan_application_catalog_pins(application_id,party,doc_key,store,ref_id,value_text,pinned_at) VALUES(?, 'borrower', ?,?,?,?,?)", [a.id, key, store, ref, val, at]);
  }
}
/** Called when a file becomes finally approved: pin the current customer-level versions of its plan's borrower catalog docs. */
export function pinCatalogAtFinalApproval(applicationId: number): void {
  if (!dcOn()) return;
  ensureDcSchema();
  const a = queryRow<any>(`SELECT a.id,a.customer_id,COALESCE(a.plan_id, CASE WHEN json_valid(a.plan_ids) THEN CAST(json_extract(a.plan_ids,'$[0]') AS INTEGER) ELSE CAST(a.plan_ids AS INTEGER) END) plan_id FROM loan_applications a WHERE a.id=?`, [applicationId]);
  if (!a?.plan_id) return;
  const at = nowIso();
  for (const r of planRequirements(Number(a.plan_id)).filter((x) => x.party === "borrower")) {
    if (pinOf(a.id, r.key)) continue;
    const t = dcGet(r.key); if (!t) continue;
    if (t.kind === "typed") { const v = customerValue(a.customer_id, r.key); execute("INSERT OR IGNORE INTO loan_application_catalog_pins(application_id,party,doc_key,value_text,pinned_at) VALUES(?, 'borrower', ?,?,?)", [a.id, r.key, v?.value ?? null, at]); continue; }
    const d = customerDoc(a.customer_id, r.key);
    execute("INSERT OR IGNORE INTO loan_application_catalog_pins(application_id,party,doc_key,store,ref_id,pinned_at) VALUES(?, 'borrower', ?,?,?,?)", [a.id, r.key, d?.store ?? null, d?.id ?? null, at]);
  }
}

/* ---------------- t1055u «عودت برای اصلاح» ---------------- */
export type DcReturn = { id: number; reason: string | null; at: string };
export function openReturn(customerId: number, key: string): DcReturn | null {
  ensureDcSchema();
  const r = queryRow<any>("SELECT id,reason,returned_at FROM customer_document_returns WHERE customer_id=? AND doc_key=? AND party='borrower' AND resolved_at IS NULL ORDER BY id DESC LIMIT 1", [customerId, key]);
  return r ? { id: r.id, reason: r.reason, at: r.returned_at } : null;
}
export function returnCustomerDoc(customerId: number, key: string, reason: string | null, actorId: number, applicationId: number | null): DcReturn {
  ensureDcSchema();
  const at = nowIso();
  const ex = openReturn(customerId, key);
  if (ex) { executeChanges("UPDATE customer_document_returns SET reason=?,returned_by_user_id=?,returned_at=? WHERE id=?", [reason, actorId, at, ex.id]); return { id: ex.id, reason, at }; }
  const id = execute("INSERT INTO customer_document_returns(customer_id,doc_key,party,application_id,reason,returned_by_user_id,returned_at) VALUES(?,?,'borrower',?,?,?,?)", [customerId, key, applicationId, reason, actorId, at]);
  historyAll(customerId, `catalog_document_returned:${key}:${id}`, actorId, at);
  return { id, reason, at };
}
export function resolveReturns(customerId: number, key: string, actorId: number | null): void {
  ensureDcSchema();
  executeChanges("UPDATE customer_document_returns SET resolved_at=?,resolved_by_user_id=? WHERE customer_id=? AND doc_key=? AND resolved_at IS NULL", [nowIso(), actorId, customerId, key]);
}

/* ---------------- plan requirements ---------------- */
export type PlanReq = { party: "borrower" | "guarantor"; key: string; required: boolean; sortOrder: number };
export function planRequirements(planId: number): PlanReq[] {
  ensureDcSchema();
  return queryRows<any>("SELECT party,doc_key,required,sort_order FROM loan_plan_document_requirements WHERE plan_id=? ORDER BY party, sort_order, id", [planId])
    .map((r) => ({ party: r.party, key: r.doc_key, required: r.required === 1, sortOrder: r.sort_order }));
}
/** Validate a plan's catalog selection (no writes). */
export function cleanPlanRequirements(items: unknown): DcResult<PlanReq[]> {
  ensureDcSchema();
  if (!Array.isArray(items) || items.length > 80) return { ok: false, status: 400, error: "bad_items" };
  const known = new Set(dcList().map((t) => t.key));
  const seen = new Set<string>(); const clean: PlanReq[] = [];
  for (const [i, it] of (items as any[]).entries()) {
    const party = it?.party, key = String(it?.key ?? "");
    if (!["borrower", "guarantor"].includes(party) || !known.has(key)) return { ok: false, status: 400, error: "bad_items" };
    if (seen.has(party + ":" + key)) continue; seen.add(party + ":" + key);
    clean.push({ party, key, required: it?.required !== false, sortOrder: i + 1 });
  }
  return { ok: true, value: clean };
}
/** Replace the plan's own selection rows (new table only). No transaction of its own: callers wrap it (plan save, or setPlanRequirements). */
export function writePlanRequirements(planId: number, clean: PlanReq[], actorId: number): void {
  executeChanges("DELETE FROM loan_plan_document_requirements WHERE plan_id=?", [planId]);
  const at = nowIso();
  for (const r of clean) execute("INSERT INTO loan_plan_document_requirements(plan_id,party,doc_key,required,sort_order,created_by_user_id,created_at) VALUES(?,?,?,?,?,?,?)",
    [planId, r.party, r.key, r.required ? 1 : 0, r.sortOrder, actorId, at]);
}
export function setPlanRequirements(planId: number, items: unknown, actorId: number): DcResult<PlanReq[]> {
  ensureDcSchema();
  if (!queryRow("SELECT 1 x FROM loan_plans WHERE id=?", [planId])) return { ok: false, status: 404, error: "not_found" };
  const c = cleanPlanRequirements(items); if (!c.ok) return c;
  runImmediateTransaction(() => writePlanRequirements(planId, c.value, actorId)); // the plan's own selection rows only (new table)
  return { ok: true, value: planRequirements(planId) };
}

/* ---------------- loan file checklist ---------------- */
function docByRef(customerId: number, store: string, id: number): CustDoc | null {
  if (store === "loan_document") {
    const r = queryRow<any>(`SELECT d.id,d.created_at,d.reviewed_at,d.status,d.original_name,d.mime_type FROM loan_application_documents d JOIN loan_applications a ON a.id=d.application_id WHERE d.id=? AND a.customer_id=?`, [id, customerId]);
    return r ? { key: "", store: "loan_document", id: r.id, at: r.reviewed_at ?? r.created_at, approved: r.status === "approved", needsFix: false, name: r.original_name ?? "document", mime: r.mime_type ?? "application/octet-stream" } : null;
  }
  const table = store === "identity" ? "customer_identity_documents" : store === "catalog" ? "customer_catalog_documents" : store === "profile" ? "customer_profile_documents" : null;
  if (!table) return null;
  const r = queryRow<any>(`SELECT id,created_at,approved_at,original_name,mime_type FROM ${table} WHERE id=? AND customer_id=?`, [id, customerId]);
  return r ? { key: "", store: store as CustDoc["store"], id: r.id, at: r.created_at, approved: !!r.approved_at, needsFix: false, name: r.original_name, mime: r.mime_type } : null;
}
export type CheckItem = { party: "borrower" | "guarantor"; key: string; name: string; kind: DcKind; valueType: DcValueType | null; allowedExts: string[]; required: boolean;
  state: "missing" | "on_file" | "approved" | "needs_fix"; value: string | null; file: { store: string; id: number; name: string; mime: string } | null; fromBale: boolean; at: string | null;
  pinned?: boolean; returnReason?: string | null };
export function applicationChecklist(app: { id: number; customer_id: number; plan_id: number | null }): { enabled: boolean; hasPlanSelection: boolean; items: CheckItem[] } {
  ensureDcSchema();
  if (!app.plan_id) return { enabled: true, hasPlanSelection: false, items: [] };
  const reqs = planRequirements(app.plan_id);
  const types = new Map(dcList().map((t) => [t.key, t]));
  const baleIds = new Set<string>();
  try { for (const r of queryRows<any>("SELECT store,document_id FROM bale_doc_tags WHERE customer_id=? AND untagged_at IS NULL", [app.customer_id])) baleIds.add(`${r.store}:${r.document_id}`); } catch { /* not created yet */ }
  const items: CheckItem[] = [];
  const appRow = queryRow<{ stage: string; status: string }>("SELECT stage,status FROM loan_applications WHERE id=?", [app.id]);
  const pinnedFile = !!appRow && dcFinallyApproved(appRow);
  for (const r of reqs) {
    const t = types.get(r.key); if (!t) continue;
    const base = { party: r.party, key: t.key, name: t.name, kind: t.kind, valueType: t.valueType, allowedExts: t.allowedExts, required: r.required };
    if (r.party === "borrower") {
      const pin = pinnedFile ? pinOf(app.id, t.key) : null;
      const ret = pinnedFile ? null : openReturn(app.customer_id, t.key);
      if (t.kind === "typed") {
        const v = pin ? (pin.value_text != null ? { value: pin.value_text, at: null as string | null } : null) : customerValue(app.customer_id, t.key);
        items.push({ ...base, state: ret ? "needs_fix" : v ? "on_file" : "missing", value: v?.value ?? null, file: null, fromBale: false, at: v?.at ?? null, pinned: !!pin, returnReason: ret ? ret.reason : undefined }); continue;
      }
      let d = customerDoc(app.customer_id, t.key);
      if (pin) d = pin.store && pin.ref_id ? docByRef(app.customer_id, pin.store, pin.ref_id) : null;
      items.push({ ...base, state: ret ? "needs_fix" : !d ? "missing" : d.needsFix ? "needs_fix" : d.approved ? "approved" : "on_file", value: null,
        file: d ? { store: d.store, id: d.id, name: d.name, mime: d.mime } : null, fromBale: !!d && baleIds.has(`${d.store}:${d.id}`), at: d?.at ?? null, pinned: !!pin, returnReason: ret ? ret.reason : undefined });
    } else {
      const g = queryRow<any>("SELECT id,storage_path,original_name,mime_type,value_text,created_at FROM loan_application_guarantor_catalog WHERE application_id=? AND doc_key=? AND is_latest=1", [app.id, t.key]);
      const fileOk = !!g?.storage_path && isAllowedStoredFile(g.storage_path, dataDir(), "loan");
      const has = t.kind === "typed" ? !!g?.value_text : fileOk;
      items.push({ ...base, state: has ? "on_file" : "missing", value: t.kind === "typed" ? g?.value_text ?? null : null,
        file: fileOk ? { store: "guarantor", id: g.id, name: g.original_name, mime: g.mime_type } : null, fromBale: false, at: has ? g.created_at : null });
    }
  }
  return { enabled: true, hasPlanSelection: reqs.length > 0, items };
}
export function storeGuarantorItem(opts: { applicationId: number; key: string; actorId: number; value?: string; file?: { buf: Buffer; sniff: Sniff; name: string } }): number {
  ensureDcSchema();
  let target: string | null = null, digest: string | null = null;
  if (opts.file) {
    const dir = path.join(documentStoreDir(dataDir(), "loan"), String(opts.applicationId), "guarantor-catalog"); fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    target = path.join(dir, `${crypto.randomUUID()}.${opts.file.sniff.ext}`); fs.writeFileSync(target, opts.file.buf, { mode: 0o600 });
    digest = crypto.createHash("sha256").update(opts.file.buf).digest("hex");
  }
  return runImmediateTransaction(() => {
    executeChanges("UPDATE loan_application_guarantor_catalog SET is_latest=0 WHERE application_id=? AND doc_key=? AND is_latest=1", [opts.applicationId, opts.key]);
    return execute("INSERT INTO loan_application_guarantor_catalog(application_id,doc_key,storage_path,original_name,mime_type,size_bytes,sha256,value_text,created_by_user_id,created_at,is_latest) VALUES(?,?,?,?,?,?,?,?,?,?,1)",
      [opts.applicationId, opts.key, target, opts.file?.name ?? null, opts.file?.sniff.mime ?? null, opts.file?.buf.length ?? null, digest, opts.value ?? null, opts.actorId, nowIso()]);
  });
}
export function guarantorFilePath(applicationId: number, id: number): { path: string; mime: string; name: string } | null {
  ensureDcSchema();
  const r = queryRow<any>("SELECT storage_path,mime_type,original_name FROM loan_application_guarantor_catalog WHERE id=? AND application_id=?", [id, applicationId]);
  if (!r?.storage_path || !isAllowedStoredFile(r.storage_path, dataDir(), "loan")) return null;
  return { path: fs.realpathSync(r.storage_path), mime: r.mime_type, name: r.original_name };
}

/* ---------------- t1052s4130: required catalog docs lock forward stage advances ---------------- */
const DC_STAGE_ORDER = ["funder_initial_approval", "draft", "primary_contract_pending_signature", "approved_contract_pending_signature", "customer_documents_upload", "customer_documents_review",
  "guarantor_registration", "guarantor_documents_upload", "guarantor_documents_review", "collateral_upload", "collateral_review",
  "expert_approval", "funder_amendment_pending_signature", "funder_amendment_review", "funder_result_review", "physical_documents_submission", "physical_documents_review",
  "wallet_charge_pending", "admin_approval", "final_invoice_pending_signature", "completed"];
export type MissingDoc = { party: "borrower" | "guarantor"; key: string; name: string; state: string };
/**
 * Required (الزامی) catalog docs of the file's plan that are not on file (missing or returned for correction).
 * Borrower docs count from customer_documents_upload onward; guarantor docs from the guarantor steps onward.
 * Empty when the flag is OFF, the plan has no selection, or the move is not forward.
 */
export function missingRequiredCatalogDocs(appId: number, from: string, to: string): MissingDoc[] {
  if (!dcOn()) return [];
  const fi = DC_STAGE_ORDER.indexOf(from), ti = DC_STAGE_ORDER.indexOf(to);
  if (fi < 0 || ti < 0 || ti <= fi) return []; // returns / corrections / unknown stages are never gated
  const gu = DC_STAGE_ORDER.indexOf("guarantor_registration");
  // t1113 r2 (Mohammad, «گزینه یک»): a file still being registered («پیش‌نویس» and the steps before «بارگذاری مدارک») is locked too;
  // leaving those steps forward needs the plan's required borrower docs. Files whose plan has no catalog selection are unaffected (list is empty).
  ensureDcSchema();
  const a = queryRow<any>(`SELECT a.id,a.customer_id,COALESCE(a.plan_id, CASE WHEN json_valid(a.plan_ids) THEN CAST(json_extract(a.plan_ids,'$[0]') AS INTEGER) ELSE CAST(a.plan_ids AS INTEGER) END) plan_id FROM loan_applications a WHERE a.id=? AND a.deleted_at IS NULL`, [appId]);
  if (!a?.plan_id) return [];
  const list = applicationChecklist({ id: a.id, customer_id: a.customer_id, plan_id: Number(a.plan_id) });
  return list.items.filter((i) => i.required && (i.state === "missing" || i.state === "needs_fix" || i.returnReason !== undefined) && (i.party === "borrower" || fi >= gu))
    .map((i) => ({ party: i.party, key: i.key, name: i.name, state: i.state }));
}
/** UI mirror of the gate: what would block leaving the file's current stage for the next one (forward). */
export function catalogAdvanceBlock(appId: number): MissingDoc[] {
  ensureDcSchema();
  const a = queryRow<{ stage: string }>("SELECT stage FROM loan_applications WHERE id=?", [appId]);
  const i = a ? DC_STAGE_ORDER.indexOf(a.stage) : -1;
  if (i < 0 || i + 1 >= DC_STAGE_ORDER.length) return [];
  return missingRequiredCatalogDocs(appId, a!.stage, DC_STAGE_ORDER[i + 1]);
}
export class CatalogDocsMissingError extends Error {
  missing: MissingDoc[];
  constructor(missing: MissingDoc[]) { super("catalog_required_documents_missing"); this.missing = missing; }
}
