// t1056u: link documents already in the system (past loan files, customer vaults) to the customer's profile-level catalog store,
// so new loan files / the Bale bot don't ask again. DRY-RUN by default; --apply writes. --undo <runId> reverts one applied run.
// Never copies, moves or alters original files or rows: it only inserts reference rows into customer_catalog_documents
// (storage_path points at the existing file) and logs them under a run id. Output is counts only (no names, phones, ids of people).
import fs from "node:fs";
import path from "node:path";

const args = process.argv.slice(2);
const APPLY = args.includes("--apply");
const undoIx = args.indexOf("--undo");
const UNDO = undoIx >= 0 ? Number(args[undoIx + 1]) : null;
const dbArg = args.indexOf("--db");
const dryFiles = args.includes("--assume-files-present"); // masked copies only lack the old release folders; live runs must not use this
if (dbArg >= 0) process.env.CRM_DATABASE_PATH = path.resolve(args[dbArg + 1]);
const dbPath = process.env.CRM_DATABASE_PATH;
if (!dbPath || !fs.existsSync(dbPath)) { console.error("set CRM_DATABASE_PATH or --db <path>"); process.exit(2); }
const IS_LIVE = fs.realpathSync(dbPath) === "/var/lib/nafisvam/customers.db";
if (IS_LIVE && (APPLY || UNDO !== null) && !args.includes("--i-have-mohammads-approval")) {
  console.error("refusing to write the live DB without --i-have-mohammads-approval"); process.exit(3);
}
process.env.NODE_ENV ||= "production"; process.env.LOG_LEVEL ||= "silent";
import { DatabaseSync } from "node:sqlite";
const crmDb = new DatabaseSync(dbPath);
const tExists = (t) => !!crmDb.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(t);
const IDENTITY = new Set(["national_card_front", "national_card_back", "birth_cert_p1", "birth_cert_p2", "birth_cert_p3"]);
const SEED = ["national_card_front", "national_card_back", "birth_cert_p1", "birth_cert_p2", "birth_cert_p3", "employment_proof", "residence_proof", "business_license", "sana_registration", "average_balance_3_months"];
const catalog = new Set([...SEED, ...(tExists("document_catalog") ? crmDb.prepare("SELECT key FROM document_catalog WHERE kind<>'typed'").all().map((r) => r.key) : [])]);


if (UNDO) {
  const run = crmDb.prepare("SELECT * FROM document_catalog_backfill_runs WHERE id=?").get(UNDO);
  if (!run || run.mode !== "apply" || run.undone_at) { console.error("no applied run", UNDO); process.exit(4); }
  const items = crmDb.prepare("SELECT * FROM document_catalog_backfill_items WHERE run_id=? ORDER BY id DESC").all(UNDO);
  let removed = 0, restored = 0;
  crmDb.exec("BEGIN IMMEDIATE");
  try {
    for (const it of items) {
      const row = crmDb.prepare("SELECT id,is_latest,customer_id,doc_key FROM customer_catalog_documents WHERE id=?").get(it.catalog_document_id);
      if (!row) continue;
      // only rows this run inserted; a newer version added later by an expert stays latest
      crmDb.prepare("DELETE FROM customer_catalog_documents WHERE id=?").run(row.id); removed++;
      if (row.is_latest === 1 && it.prev_latest_id) { crmDb.prepare("UPDATE customer_catalog_documents SET is_latest=1 WHERE id=?").run(it.prev_latest_id); restored++; }
      else if (row.is_latest === 1) {
        const nx = crmDb.prepare("SELECT id FROM customer_catalog_documents WHERE customer_id=? AND doc_key=? ORDER BY version DESC, id DESC LIMIT 1").get(row.customer_id, row.doc_key);
        if (nx) { crmDb.prepare("UPDATE customer_catalog_documents SET is_latest=1 WHERE id=?").run(nx.id); restored++; }
      }
    }
    crmDb.prepare("UPDATE document_catalog_backfill_runs SET undone_at=? WHERE id=?").run(new Date().toISOString(), UNDO);
    crmDb.exec("COMMIT");
  } catch (e) { crmDb.exec("ROLLBACK"); throw e; }
  console.log(JSON.stringify({ undo: UNDO, removedReferences: removed, restoredPreviousLatest: restored }));
  process.exit(0);
}

// ---- sources (borrower side only; guarantor documents stay per loan file)
if (dryFiles && IS_LIVE) { console.error("--assume-files-present is only for masked copies"); process.exit(3); }
const exists = (p) => { if (dryFiles) return typeof p === "string" && /attached_assets\/(loan-application-files|customer-profile-documents)\//.test(p); try { return fs.statSync(fs.realpathSync(p)).isFile(); } catch { return false; } };
const lad = crmDb.prepare(`SELECT d.id, a.customer_id, d.requirement_key k, d.status, d.storage_path, d.original_name, d.mime_type, d.size_bytes,
    COALESCE(d.reviewed_at, d.created_at) at, c.merged_into_customer_id merged
  FROM loan_application_documents d JOIN loan_applications a ON a.id=d.application_id JOIN customers c ON c.id=a.customer_id
  WHERE d.storage_path IS NOT NULL AND a.deleted_at IS NULL`).all();
const vault = (() => { if (!tExists("customer_profile_documents")) return []; try { return crmDb.prepare(`SELECT v.id, v.customer_id, v.document_type k, 'approved' status, v.storage_path, v.original_name, v.mime_type, v.size_bytes, v.created_at at, c.merged_into_customer_id merged
  FROM customer_profile_documents v JOIN customers c ON c.id=v.customer_id WHERE v.is_latest=1`).all(); } catch { return []; } })();
const ident = tExists("customer_identity_documents") ? crmDb.prepare(`SELECT COUNT(*) n, COUNT(DISTINCT customer_id) c FROM customer_identity_documents WHERE is_latest=1`).get() : { n: 0, c: 0 };

const survivor = (cid, merged) => (merged ? Number(merged) : Number(cid));
const stats = { scanned: 0, alreadyCustomerLevel: { identityDocuments: ident.n, customers: ident.c }, perType: {}, unmapped: {}, missingFile: 0, rejectedSkipped: 0, alreadyLinked: 0, customersAffected: new Set() };
const best = new Map(); // customer|key → candidate
for (const r of [...vault.map((v) => ({ ...v, src: "customer_profile_documents" })), ...lad.map((v) => ({ ...v, src: "loan_application_documents" }))]) {
  stats.scanned++;
  const key = String(r.k || "");
  if (IDENTITY.has(key)) continue; // identity docs are already customer-level
  if (!catalog.has(key)) { stats.unmapped[key.length > 40 || /^[0-9a-f-]{36}$/.test(key) ? "(manual/uuid label)" : key] = (stats.unmapped[key.length > 40 || /^[0-9a-f-]{36}$/.test(key) ? "(manual/uuid label)" : key] || 0) + 1; continue; }
  if (["rejected", "incomplete"].includes(String(r.status))) { stats.rejectedSkipped++; continue; }
  if (!exists(r.storage_path)) { stats.missingFile++; continue; }
  const cid = survivor(r.customer_id, r.merged);
  const k = `${cid}|${key}`;
  const rank = (x) => (x.status === "approved" ? 2 : 1);
  const prev = best.get(k);
  if (!prev || rank(r) > rank(prev) || (rank(r) === rank(prev) && String(r.at) > String(prev.at))) best.set(k, { ...r, cid });
}
const plan = [];
for (const c of best.values()) {
  const cur = tExists("customer_catalog_documents") ? crmDb.prepare("SELECT id,created_at FROM customer_catalog_documents WHERE customer_id=? AND doc_key=? AND is_latest=1").get(c.cid, c.k) : null;
  const linked = tExists("document_catalog_backfill_items") && tExists("customer_catalog_documents") && crmDb.prepare("SELECT 1 x FROM document_catalog_backfill_items i JOIN customer_catalog_documents d ON d.id=i.catalog_document_id WHERE i.source_table=? AND i.source_id=?").get(c.src, c.id);
  if (linked) { stats.alreadyLinked++; continue; }
  if (cur && String(cur.created_at) >= String(c.at)) { stats.alreadyLinked++; continue; } // a newer customer-level version exists
  plan.push({ ...c, prevLatest: cur?.id ?? null });
  stats.perType[c.k] = (stats.perType[c.k] || 0) + 1;
  stats.customersAffected.add(c.cid);
}
let runId = null;
if (APPLY && plan.length) {
  crmDb.exec(`CREATE TABLE IF NOT EXISTS document_catalog_backfill_runs(id INTEGER PRIMARY KEY AUTOINCREMENT, started_at TEXT NOT NULL, finished_at TEXT, mode TEXT, summary_json TEXT, undone_at TEXT)`);
  crmDb.exec(`CREATE TABLE IF NOT EXISTS document_catalog_backfill_items(id INTEGER PRIMARY KEY AUTOINCREMENT, run_id INTEGER NOT NULL, catalog_document_id INTEGER NOT NULL, source_table TEXT NOT NULL, source_id INTEGER NOT NULL, prev_latest_id INTEGER)`);
  crmDb.exec(`CREATE TABLE IF NOT EXISTS customer_catalog_documents(id INTEGER PRIMARY KEY AUTOINCREMENT, customer_id INTEGER NOT NULL, doc_key TEXT NOT NULL, storage_path TEXT NOT NULL, original_name TEXT NOT NULL,
  mime_type TEXT NOT NULL, size_bytes INTEGER NOT NULL, sha256 TEXT NOT NULL, created_by_user_id INTEGER NOT NULL, created_at TEXT NOT NULL,
  version INTEGER NOT NULL DEFAULT 1, is_latest INTEGER NOT NULL DEFAULT 1, approved_at TEXT, approved_by_user_id INTEGER, review_reason TEXT)`);
  const now = new Date().toISOString();
  crmDb.exec("BEGIN IMMEDIATE");
  try {
    runId = Number(crmDb.prepare("INSERT INTO document_catalog_backfill_runs(started_at,mode) VALUES(?, 'apply')").run(now).lastInsertRowid);
    for (const c of plan) {
      const v = crmDb.prepare("SELECT COALESCE(MAX(version),0) v FROM customer_catalog_documents WHERE customer_id=? AND doc_key=?").get(c.cid, c.k).v;
      crmDb.prepare("UPDATE customer_catalog_documents SET is_latest=0 WHERE customer_id=? AND doc_key=? AND is_latest=1").run(c.cid, c.k);
      const id = Number(crmDb.prepare(`INSERT INTO customer_catalog_documents(customer_id,doc_key,storage_path,original_name,mime_type,size_bytes,sha256,created_by_user_id,created_at,version,is_latest,approved_at)
        VALUES(?,?,?,?,?,?, '', 0, ?, ?, 1, ?)`).run(c.cid, c.k, c.storage_path, c.original_name || "document", c.mime_type || "application/octet-stream", c.size_bytes || 0, c.at || now, Number(v) + 1,
        c.status === "approved" ? (c.at || now) : null).lastInsertRowid);
      crmDb.prepare("INSERT INTO document_catalog_backfill_items(run_id,catalog_document_id,source_table,source_id,prev_latest_id) VALUES(?,?,?,?,?)").run(runId, id, c.src, c.id, c.prevLatest);
    }
    crmDb.prepare("UPDATE document_catalog_backfill_runs SET finished_at=?,summary_json=? WHERE id=?").run(new Date().toISOString(), JSON.stringify({ inserted: plan.length, perType: stats.perType }), runId);
    crmDb.exec("COMMIT");
  } catch (e) { crmDb.exec("ROLLBACK"); throw e; }
}
console.log(JSON.stringify({ mode: APPLY ? "apply" : "dry-run", runId, scannedLoanAndVaultRecords: stats.scanned, wouldInsert: plan.length,
  customersAffected: stats.customersAffected.size, perType: stats.perType, unmappedTypes: stats.unmapped, rejectedOrIncompleteSkipped: stats.rejectedSkipped,
  fileMissingOnDisk: stats.missingFile, alreadyLinkedOrNewerOnProfile: stats.alreadyLinked, identityDocsAlreadyCustomerLevel: stats.alreadyCustomerLevel }, null, 1));
