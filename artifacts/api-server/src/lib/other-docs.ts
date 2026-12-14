/**
 * t1166u «سایر» (Mohammad, 2026-12-15): an expert can keep extra documents of a customer that are not in «تعریف مدارک»
 * (e.g. «عکس کارت بانکی», «عکس چک», «عکس سفته»). «سایر» is a code-level pseudo type (doc_key = OTHER_DOC_KEY), never a
 * document_catalog row, so plan requirements, the catalog admin page and the completeness gates never see it.
 * The expert MUST give a title; the title is kept in the new nullable column customer_catalog_documents.custom_title and is
 * what every screen shows. Several «سایر» documents per customer, each its own row (is_latest=1), never replacing each other.
 * Additive + idempotent migration only. Never sets approval.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { databasePath, execute, executeChanges, queryRow, queryRows, runImmediateTransaction } from "./crm-db";
import { documentStoreDir, isAllowedStoredFile, resolveCrmDataDir } from "./crm-data-dir";
import { ensureDcSchema, sniffFile, DC_FILE_MAX, DC_IMAGE_MAX, type Sniff } from "./document-catalog";

export const OTHER_DOC_KEY = "__other__";
export const OTHER_TITLE_MIN = 2;
export const OTHER_TITLE_MAX = 60;
const dataDir = () => resolveCrmDataDir(databasePath);
const nowIso = () => new Date().toISOString();

let colDone = false;
/** Additive, idempotent: adds customer_catalog_documents.custom_title when missing. Touches no existing row or catalog row. */
export function ensureOtherDocsSchema(): void {
  ensureDcSchema();
  if (colDone) return;
  const cols = queryRows<{ name: string }>("PRAGMA table_info(customer_catalog_documents)").map((c) => c.name);
  if (!cols.includes("custom_title")) {
    try { execute("ALTER TABLE customer_catalog_documents ADD COLUMN custom_title TEXT"); }
    catch (e) { if (!/duplicate column/i.test(String((e as Error).message))) throw e; }
  }
  execute("CREATE INDEX IF NOT EXISTS ix_ccd_other ON customer_catalog_documents(customer_id, doc_key)");
  colDone = true;
}

const FA_DIGITS = "۰۱۲۳۴۵۶۷۸۹";
const AR_DIGITS = "٠١٢٣٤٥٦٧٨٩";
/** Compare key: trim, collapse spaces, Arabic ي/ك → Persian, ZWNJ/space-insensitive, Persian/Arabic digits → latin. */
const fold = (s: string) => s.replace(/[يى]/g, "ی").replace(/ك/g, "ک").replace(/[\u200c\s]+/g, "")
  .replace(/[۰-۹]/g, (d) => String(FA_DIGITS.indexOf(d))).replace(/[٠-٩]/g, (d) => String(AR_DIGITS.indexOf(d))).toLowerCase();

export type TitleCheck = { ok: true; title: string } | { ok: false; code: "other_title_required" | "other_title_length" | "other_title_is_other" };
export const OTHER_TITLE_ERR: Record<string, string> = {
  other_title_required: "عنوان مدرک را بنویسید؛ مدرک «سایر» بدون عنوان ذخیره نمی‌شود.",
  other_title_length: "عنوان مدرک باید بین ۲ تا ۶۰ نویسه باشد.",
  other_title_is_other: "به‌جای «سایر» عنوان واقعی مدرک را بنویسید، مثلاً «عکس چک».",
  other_title_duplicate: "مدرکی با همین عنوان قبلاً برای این مشتری ثبت شده است.",
  other_file_type: "این نوع فایل برای مدرک «سایر» پذیرفته نمی‌شود (عکس JPG/PNG/WEBP یا PDF و فایل‌های اداری).",
  file_required: "فایل را انتخاب کنید.",
  file_too_large: "حجم فایل بیشتر از حد مجاز است.",
};
export function checkOtherTitle(raw: unknown): TitleCheck {
  const title = String(raw ?? "").replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  if (!title) return { ok: false, code: "other_title_required" };
  const n = [...title].length;
  if (n < OTHER_TITLE_MIN || n > OTHER_TITLE_MAX) return { ok: false, code: "other_title_length" };
  const f = fold(title);
  if (/^(مدرک|مدارک)?(سایر|other|sayer)(مدرک|مدارک)?$/.test(f)) return { ok: false, code: "other_title_is_other" };
  return { ok: true, title };
}

const BLOCKED = new Set(["exe", "bat", "cmd", "com", "msi", "js", "mjs", "vbs", "ps1", "sh", "jar", "apk", "html", "htm", "svg", "php", "dll", "scr"]);
const OTHER_FILE_EXT = new Set(["xlsx", "xls", "docx", "doc", "csv", "txt", "zip", "rar"]);
export function otherAccepts(s: Sniff | null): s is Sniff {
  if (!s || BLOCKED.has(s.ext)) return false;
  if (s.image || s.mime === "application/pdf") return true;
  return OTHER_FILE_EXT.has(s.ext) && s.mime !== "application/octet-stream";
}

export type OtherDoc = { id: number; title: string; name: string; mime: string; size: number; at: string; byUserId: number | null; byName: string | null; fromBale: boolean };
export function listOtherDocs(customerId: number): OtherDoc[] {
  ensureOtherDocsSchema();
  const bale = new Set<number>();
  try { for (const r of queryRows<{ document_id: number }>("SELECT document_id FROM bale_doc_tags WHERE customer_id=? AND store='catalog' AND doc_key=? AND untagged_at IS NULL", [customerId, OTHER_DOC_KEY])) bale.add(Number(r.document_id)); } catch { /* tags table absent */ }
  return queryRows<any>("SELECT d.id,d.custom_title,d.original_name,d.mime_type,d.size_bytes,d.created_at,d.created_by_user_id,d.storage_path,u.full_name by_name FROM customer_catalog_documents d LEFT JOIN users u ON u.id=d.created_by_user_id WHERE d.customer_id=? AND d.doc_key=? AND d.is_latest=1 ORDER BY d.id", [customerId, OTHER_DOC_KEY])
    .filter((r) => isAllowedStoredFile(r.storage_path, dataDir(), "profile"))
    .map((r) => ({ id: r.id, title: r.custom_title || "سایر", name: r.original_name, mime: r.mime_type, size: r.size_bytes, at: r.created_at, byUserId: r.created_by_user_id, byName: r.by_name ?? null, fromBale: bale.has(Number(r.id)) }));
}
export function otherTitleTaken(customerId: number, title: string): boolean {
  const f = fold(title);
  return queryRows<{ t: string | null }>("SELECT custom_title t FROM customer_catalog_documents WHERE customer_id=? AND doc_key=? AND is_latest=1", [customerId, OTHER_DOC_KEY]).some((r) => fold(String(r.t ?? "")) === f);
}
function historyAll(customerId: number, action: string, actorId: number, at: string) {
  for (const a of queryRows<{ id: number; stage: string }>("SELECT id,stage FROM loan_applications WHERE customer_id=? AND deleted_at IS NULL", [customerId]))
    execute("INSERT INTO loan_application_stage_history(application_id,from_stage,to_stage,action,reason,actor_id,created_at) VALUES(?,?,?,?,?,?,?)", [a.id, a.stage, a.stage, action, null, actorId, at]);
}
export type StoreOther = { ok: true; id: number; title: string } | { ok: false; status: number; code: string };
/** Store a new «سایر» document for the customer. Never demotes another «سایر» row and never touches catalog keys. */
export function storeOtherDoc(opts: { customerId: number; title: unknown; buf: Buffer; name: string; actorId: number; historyTag: string; inTx?: boolean }): StoreOther {
  ensureOtherDocsSchema();
  const t = checkOtherTitle(opts.title); if (!t.ok) return { ok: false, status: 400, code: t.code };
  if (!opts.buf?.length) return { ok: false, status: 400, code: "file_required" };
  const sniff = sniffFile(opts.buf, opts.name);
  if (!otherAccepts(sniff)) return { ok: false, status: 415, code: "other_file_type" };
  if (opts.buf.length > (sniff.image ? DC_IMAGE_MAX : DC_FILE_MAX)) return { ok: false, status: 413, code: "file_too_large" };
  if (otherTitleTaken(opts.customerId, t.title)) return { ok: false, status: 409, code: "other_title_duplicate" };
  const dir = path.join(documentStoreDir(dataDir(), "profile"), String(opts.customerId), "catalog");
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const target = path.join(dir, [crypto.randomUUID(), sniff.ext].join("."));
  fs.writeFileSync(target, opts.buf, { mode: 0o600 });
  const digest = crypto.createHash("sha256").update(opts.buf).digest("hex");
  const at = nowIso();
  const work = (): StoreOther => {
    if (otherTitleTaken(opts.customerId, t.title)) return { ok: false, status: 409, code: "other_title_duplicate" };
    const id = execute("INSERT INTO customer_catalog_documents(customer_id,doc_key,storage_path,original_name,mime_type,size_bytes,sha256,created_by_user_id,created_at,version,is_latest,custom_title) VALUES(?,?,?,?,?,?,?,?,?,1,1,?)",
      [opts.customerId, OTHER_DOC_KEY, target, opts.name, sniff.mime, opts.buf.length, digest, opts.actorId, at, t.title]);
    historyAll(opts.customerId, "catalog_document_" + opts.historyTag + ":" + OTHER_DOC_KEY + ":" + id, opts.actorId, at);
    return { ok: true, id, title: t.title };
  };
  let out: StoreOther;
  try { out = opts.inTx ? work() : runImmediateTransaction(work); } catch (e) { try { fs.unlinkSync(target); } catch { /* fresh copy */ } throw e; }
  if (!out.ok) { try { fs.unlinkSync(target); } catch { /* fresh copy */ } }
  return out;
}
/** Soft delete (is_latest=0); an approved «سایر» document is never removed. */
export function removeOtherDoc(customerId: number, id: number, actorId: number): { ok: true } | { ok: false; status: number; code: string } {
  ensureOtherDocsSchema();
  const r = queryRow<{ approved_at: string | null }>("SELECT approved_at FROM customer_catalog_documents WHERE id=? AND customer_id=? AND doc_key=? AND is_latest=1", [id, customerId, OTHER_DOC_KEY]);
  if (!r) return { ok: false, status: 404, code: "document_not_found" };
  if (r.approved_at) return { ok: false, status: 409, code: "approved_locked" };
  const at = nowIso();
  runImmediateTransaction(() => {
    executeChanges("UPDATE customer_catalog_documents SET is_latest=0 WHERE id=?", [id]);
    try { executeChanges("UPDATE bale_doc_tags SET untagged_at=?, untagged_by=? WHERE store='catalog' AND document_id=? AND untagged_at IS NULL", [at, actorId, id]); } catch { /* absent */ }
    historyAll(customerId, "catalog_document_other_removed:" + OTHER_DOC_KEY + ":" + id, actorId, at);
  });
  return { ok: true };
}
export function otherDocFile(customerId: number, id: number): { path: string; mime: string; downloadName: string } | null {
  ensureOtherDocsSchema();
  const r = queryRow<any>("SELECT storage_path,mime_type,original_name,custom_title FROM customer_catalog_documents WHERE id=? AND customer_id=? AND doc_key=?", [id, customerId, OTHER_DOC_KEY]);
  if (!r || !isAllowedStoredFile(r.storage_path, dataDir(), "profile")) return null;
  const ext = path.extname(r.storage_path) || path.extname(r.original_name || "");
  const base = String(r.custom_title || "سایر").replace(/[\\/:*?"<>|\r\n]+/g, " ").trim() || "سایر";
  return { path: fs.realpathSync(r.storage_path), mime: r.mime_type, downloadName: base + ext };
}
/** Custom title of a catalog row (for Bale chips), null when not a «سایر» row. */
export function otherTitleOf(documentId: number): string | null {
  ensureOtherDocsSchema();
  return queryRow<{ t: string | null }>("SELECT custom_title t FROM customer_catalog_documents WHERE id=? AND doc_key=?", [documentId, OTHER_DOC_KEY])?.t ?? null;
}
