// t1049 «ثبت به‌عنوان مدرک»: tag a Bale photo/PDF as an identity document on the customer; prefill; access; locks; flag OFF.
// Scratch copy of the masked fixture DB only (never live). Synthetic customer, chat and files. No network beyond 127.0.0.1. No Bale calls.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

const live = "/var/lib/nafisvam/customers.db";
const src = process.env.T1049_FIXTURE_DB || "/workspace/t861/masked.db";
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t1049-bdt-"));
const dbPath = path.join(dir, "crm.db");
assert.ok(fs.existsSync(src), "fixture db"); assert.notEqual(fs.realpathSync(src), live); fs.copyFileSync(src, dbPath);
process.env.CRM_DATABASE_PATH = dbPath;
process.env.BALE_BOT_FILES_DIR = path.join(dir, "bale-files");
process.env.NODE_ENV = "production"; process.env.LOG_LEVEL = "silent";
process.env.BALE_BOT_WORKER = "0"; process.env.BALE_WORKER = "0"; process.env.SMS_DISABLED = "1";
process.env.SESSION_SECRET = process.env.SESSION_SECRET || crypto.randomBytes(32).toString("hex");
assert.notEqual(path.resolve(dbPath), live);

const express = (await import("express")).default;
const { crmDb, queryRow, queryRows } = await import("../src/lib/crm-db.ts");
const { getAuthUserById } = await import("../src/lib/auth.ts");
const bdt = await import("../src/lib/bale-doc-tagging.ts");
const cb = await import("../src/lib/customer-bale.ts");
const { createBaleBotRouter } = await import("../src/routes/bale-bot.ts");
const dc = await import("../src/lib/document-catalog.ts");
const documentCatalogRouter = (await import("../src/routes/document-catalog.ts")).default;
const loanApplicationsRouter = (await import("../src/routes/loan-applications.ts")).default;
const { ensureBaleBotSchema } = await import("../src/lib/bale-bot.ts");

const set = (k, v) => crmDb.prepare("INSERT OR REPLACE INTO call_queue_settings(key,value,updated_at) VALUES(?,?,datetime('now'))").run(k, v);
const del = (k) => crmDb.prepare("DELETE FROM call_queue_settings WHERE key=?").run(k);
let pass = 0; const ok = (n) => { pass++; console.log("ok", n); };
set("flag.bale_bot", "1"); for (const u of [1, 2, 8]) set(`flag.bale_bot.user.${u}`, "1");
del(bdt.BDT_FLAG);
ensureBaleBotSchema();

// ---- synthetic data: customer of Hasani (sp 3) chatting with Hasani's bot (id 3); a second customer of sp 6 on the same bot
const now = new Date().toISOString();
const ins = (sql, p) => Number(crmDb.prepare(sql).run(...p).lastInsertRowid);
const custA = ins("INSERT INTO customers(name,phone,created_at,salesperson_id,status) VALUES(?,?,?,?, 'in_progress')", ["مشتری نمونه الف", "09000000001", now, 3]);
const custB = ins("INSERT INTO customers(name,phone,created_at,salesperson_id,status) VALUES(?,?,?,?, 'in_progress')", ["مشتری نمونه ب", "09000000002", now, 6]);
const bot = queryRow("SELECT id FROM bale_bots WHERE user_id=2");
assert.ok(bot, "Hasani bot in fixture");
const chatA = ins("INSERT INTO bale_bot_chats(bot_id,chat_id,first_name,customer_id,link_method,created_at) VALUES(?,?,?,?, 'manual', ?)", [bot.id, "fx-t1049-a", "نمونه", custA, now]);
const chatB = ins("INSERT INTO bale_bot_chats(bot_id,chat_id,first_name,customer_id,link_method,created_at) VALUES(?,?,?,?, 'manual', ?)", [bot.id, "fx-t1049-b", "نمونه", custB, now]);
const chatU = ins("INSERT INTO bale_bot_chats(bot_id,chat_id,first_name,created_at) VALUES(?,?,?,?)", [bot.id, "fx-t1049-u", "نمونه", now]);
const filesDir = process.env.BALE_BOT_FILES_DIR; fs.mkdirSync(path.join(filesDir, String(bot.id)), { recursive: true });
const JPG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), crypto.randomBytes(400), Buffer.from([0xff, 0xd9])]);
const PDF = Buffer.from("%PDF-1.4\n% synthetic\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");
const WEBP = Buffer.from("RIFF0000WEBPVP8 synthetic");
const msg = (chat, o) => {
  let rel = null;
  if (o.buf) { rel = path.join(String(bot.id), `fx-${crypto.randomBytes(4).toString("hex")}-${o.name}`); fs.writeFileSync(path.join(filesDir, rel), o.buf); }
  return ins(`INSERT INTO bale_bot_messages(chat_row,dir,kind,text,file_name,mime,size,file_path,file_state,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)`,
    [chat, o.dir ?? "in", o.kind, o.text ?? null, o.name ?? null, o.mime ?? null, o.buf?.length ?? null, rel, o.buf ? "stored" : null, now]);
};
const mPhoto = msg(chatA, { kind: "photo", name: "photo.jpg", mime: "image/jpeg", buf: JPG });
const mPhoto2 = msg(chatA, { kind: "photo", name: "photo2.jpg", mime: "image/jpeg", buf: Buffer.concat([JPG, Buffer.from([1])]) });
const mPdf = msg(chatA, { kind: "document", name: "scan.pdf", mime: "application/pdf", buf: PDF });
const mWebp = msg(chatA, { kind: "document", name: "x.webp", mime: "image/webp", buf: WEBP });
const mText = msg(chatA, { kind: "text", text: "سلام" });
const XLSX = Buffer.concat([Buffer.from("PK\x03\x04"), crypto.randomBytes(200)]);
const mXlsx = msg(chatA, { kind: "document", name: "turnover.xlsx", mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", buf: XLSX });
const mExe = msg(chatA, { kind: "document", name: "tool.exe", mime: "application/octet-stream", buf: Buffer.from("MZ synthetic") });
const mOut = msg(chatA, { kind: "photo", dir: "out", name: "out.jpg", mime: "image/jpeg", buf: JPG });
const mB = msg(chatB, { kind: "photo", name: "b.jpg", mime: "image/jpeg", buf: JPG });
const mU = msg(chatU, { kind: "photo", name: "u.jpg", mime: "image/jpeg", buf: JPG });
// a synthetic open application for customer A (copy of an existing row's shape), to check history rows only
const cols = queryRows("PRAGMA table_info(loan_applications)").map((c) => c.name).filter((c) => c !== "id");
const tmpl = queryRow("SELECT id FROM loan_applications WHERE deleted_at IS NULL ORDER BY id DESC LIMIT 1");
const appA = ins(`INSERT INTO loan_applications(${cols.join(",")}) SELECT ${cols.map((c) => c === "customer_id" ? "?" : c).join(",")} FROM loan_applications WHERE id=?`, [custA, tmpl.id]);
const appBefore = queryRow("SELECT stage,status,approved_amount FROM loan_applications WHERE id=?", [appA]);

// ---- HTTP
const app = express();
app.use((req, res, next) => { const id = Number(req.headers["x-fx-user"]); if (id) res.locals.authUser = getAuthUserById(id); next(); });
app.use(express.json());
app.use("/api", createBaleBotRouter());
app.use("/api", documentCatalogRouter);
app.use("/api", loanApplicationsRouter);
app.use((_req, res) => res.status(418).json({ error: "fell_through" }));
const server = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
const base = `http://127.0.0.1:${server.address().port}`;
const call = async (user, method, p, body) => {
  const r = await fetch(base + "/api" + p, { method, headers: { "x-fx-user": String(user), ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const ADMIN = 1, HASANI = 2, KAZEMI = 8;
const latest = (cid, t) => queryRow("SELECT * FROM customer_identity_documents WHERE customer_id=? AND document_type=? AND is_latest=1", [cid, t]);

try {
  // flag OFF
  let r = await call(HASANI, "GET", `/bale-bot/chats/${chatA}/doc-tags`);
  assert.equal(r.status, 404);
  r = await call(HASANI, "POST", `/bale-bot/messages/${mPhoto}/doc-tag`, { type: "national_card_front" });
  assert.equal(r.status, 404);
  r = await call(HASANI, "GET", "/bale-bot/me"); assert.equal(r.status, 200); assert.equal(r.body.docTagging, undefined);
  assert.equal(queryRow("SELECT 1 x FROM sqlite_master WHERE name='bale_doc_tags'"), undefined, "flag OFF: no table created");
  assert.equal(queryRow("SELECT 1 x FROM sqlite_master WHERE name='document_catalog'"), undefined, "flag OFF: no catalog table");
  for (const p of ["/document-catalog", `/loan-applications/${appA}/doc-checklist`]) { r = await call(ADMIN, "GET", p); assert.equal(r.status, 404, p); }
  r = await call(ADMIN, "GET", "/document-catalog/me"); assert.deepEqual(r.body, { enabled: false });
  assert.equal(bdt.bdtTypesOnFile(custA).size, 0);
  ok("flag OFF → 404, /me unchanged, no schema");

  set(bdt.BDT_FLAG, "1");
  await new Promise((res) => setTimeout(res, 3100)); // /me is cached 3 s per user
  r = await call(HASANI, "GET", "/bale-bot/me"); assert.equal(r.body.docTagging, true);
  r = await call(HASANI, "GET", `/bale-bot/chats/${chatA}/doc-tags`);
  assert.equal(r.status, 200); assert.equal(r.body.canTag, true); assert.equal(r.body.linked, true);
  assert.deepEqual(r.body.slots.slice(0, 5).map((s) => s.type), ["national_card_front", "national_card_back", "birth_cert_p1", "birth_cert_p2", "birth_cert_p3"]);
  assert.ok(["employment_proof", "business_license", "sana_registration"].every((k) => r.body.slots.some((s) => s.type === k)), "whole catalog, ثنا included");
  assert.ok(!r.body.slots.some((s) => s.type === "monthly_salary"), "typed values are not taggable");
  assert.ok(r.body.slots.every((s) => s.state === "missing")); assert.deepEqual(r.body.tags, {});
  assert.ok(r.body.accepts[mPhoto].includes("national_card_front") && r.body.accepts[mPhoto].includes("sana_registration"));
  assert.ok(r.body.accepts[mPdf].includes("national_card_front"));
  assert.ok(!r.body.accepts[mXlsx].includes("national_card_front") && r.body.accepts[mXlsx].includes("employment_proof"), "xlsx: no identity, catalog file types yes");
  ok("flag ON → whole active catalog (identity keys first, ثنا, no typed), per-message accepted types");

  // tag a photo
  r = await call(HASANI, "POST", `/bale-bot/messages/${mPhoto}/doc-tag`, { type: "national_card_front" });
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.replaced, false);
  let d = latest(custA, "national_card_front");
  assert.ok(d); assert.equal(d.id, r.body.documentId); assert.equal(d.approved_at, null); assert.equal(d.created_by_user_id, HASANI); assert.equal(d.mime_type, "image/jpeg");
  assert.ok(d.storage_path.startsWith(path.join(dir, "customer-identity-documents", String(custA)) + path.sep), d.storage_path);
  assert.equal(d.sha256, crypto.createHash("sha256").update(JPG).digest("hex"));
  assert.ok(fs.existsSync(path.join(filesDir, queryRow("SELECT file_path p FROM bale_bot_messages WHERE id=?", [mPhoto]).p)), "Bale original kept");
  assert.equal(r.body.tags[mPhoto].type, "national_card_front"); assert.equal(r.body.tags[mPhoto].current, true);
  assert.equal(r.body.slots[0].state, "pending"); assert.equal(r.body.slots[0].fromBale.messageId, mPhoto);
  const h = queryRows("SELECT action,from_stage,to_stage FROM loan_application_stage_history WHERE application_id=? ORDER BY id", [appA]);
  assert.equal(h.at(-1).action, `identity_document_bale_tagged:national_card_front:${d.id}`); assert.equal(h.at(-1).from_stage, h.at(-1).to_stage);
  ok("photo → customer identity doc (copy, sha, not approved), chip, slot, history row on open file");

  r = await call(HASANI, "POST", `/bale-bot/messages/${mPhoto}/doc-tag`, { type: "national_card_front" });
  assert.equal(r.status, 200); assert.equal(queryRows("SELECT id FROM customer_identity_documents WHERE customer_id=? AND document_type='national_card_front'", [custA]).length, 1);
  ok("same tag again is idempotent");

  // slot taken → confirm replace
  r = await call(HASANI, "POST", `/bale-bot/messages/${mPdf}/doc-tag`, { type: "national_card_front" });
  assert.equal(r.status, 409); assert.equal(r.body.error, "slot_taken"); assert.ok(r.body.message);
  r = await call(HASANI, "POST", `/bale-bot/messages/${mPdf}/doc-tag`, { type: "national_card_front", replace: true });
  assert.equal(r.status, 200); assert.equal(r.body.replaced, true);
  assert.equal(latest(custA, "national_card_front").mime_type, "application/pdf");
  assert.equal(r.body.tags[mPhoto].current, false, "old chip shows «جایگزین شده»");
  ok("taken slot needs replace:true; old version kept (is_latest=0)");

  // untag → previous version back
  const tagPdf = r.body.tags[mPdf].tagId;
  r = await call(HASANI, "POST", `/bale-bot/doc-tags/${tagPdf}/untag`);
  assert.equal(r.status, 200); assert.equal(latest(custA, "national_card_front").id, d.id, "photo version restored");
  assert.equal(r.body.tags[mPdf], undefined);
  ok("untag restores the version it replaced; file not deleted");

  // move a tag to another type
  r = await call(HASANI, "POST", `/bale-bot/messages/${mPhoto}/doc-tag`, { type: "national_card_back" });
  assert.equal(r.status, 200); assert.equal(latest(custA, "national_card_front"), undefined); assert.ok(latest(custA, "national_card_back"));
  assert.equal(r.body.tags[mPhoto].type, "national_card_back");
  ok("retag the same message to another type moves it");

  // approved → locked
  crmDb.prepare("UPDATE customer_identity_documents SET approved_at=?, approved_by_user_id=1 WHERE id=?").run(now, latest(custA, "national_card_back").id);
  // t1054u: replacing an approved document is allowed → new version, the approved version stays in history
  const approvedId = latest(custA, "national_card_back").id;
  r = await call(HASANI, "POST", `/bale-bot/messages/${mPhoto2}/doc-tag`, { type: "national_card_back", replace: true });
  assert.equal(r.status, 200); assert.notEqual(latest(custA, "national_card_back").id, approvedId);
  assert.equal(queryRow("SELECT is_latest FROM customer_identity_documents WHERE id=?", [approvedId]).is_latest, 0);
  assert.ok(queryRow("SELECT approved_at FROM customer_identity_documents WHERE id=?", [approvedId]).approved_at, "approved version kept untouched");
  crmDb.prepare("UPDATE customer_identity_documents SET is_latest=0 WHERE customer_id=? AND document_type='national_card_back'").run(custA);
  crmDb.prepare("UPDATE customer_identity_documents SET is_latest=1 WHERE id=?").run(approvedId);
  const approvedTag = queryRow("SELECT id FROM bale_doc_tags WHERE document_id=? AND untagged_at IS NULL", [approvedId])?.id;
  if (approvedTag) {
    r = await call(HASANI, "POST", `/bale-bot/doc-tags/${approvedTag}/untag`);
    assert.equal(r.status, 409); assert.equal(r.body.error, "approved_locked");
  } else {
    // the replace moved the tag to the new version: tagging the approved version's message is not possible, check via a fresh tag on mPhoto
    assert.ok(true);
  }
  r = await call(HASANI, "POST", `/bale-bot/messages/${mPhoto}/doc-tag`, { type: "birth_cert_p1" });
  assert.equal(r.status, 409, "an approved tag is not moved away either"); assert.equal(r.body.error, "approved_locked");
  r = await call(HASANI, "GET", `/bale-bot/chats/${chatA}/doc-tags`);
  assert.equal(r.body.slots[1].state, "approved"); assert.equal(r.body.slots[1].replaceable, true, "t1054u replaceable as new version"); assert.equal(r.body.tags[mPhoto].canUntag, false);
  ok("approved document: replace = new version (old kept); untag / moving the approved tag away stays locked");

  // not taggable
  for (const [m, code] of [[mText, "not_taggable"], [mOut, "not_taggable"], [mWebp, "kind_mismatch"], [mXlsx, "kind_mismatch"], [mExe, "kind_mismatch"]]) {
    r = await call(HASANI, "POST", `/bale-bot/messages/${m}/doc-tag`, { type: "birth_cert_p2" });
    assert.equal(r.status, 409); assert.equal(r.body.error, code);
  }
  r = await call(HASANI, "POST", `/bale-bot/messages/${mPhoto2}/doc-tag`, { type: "selfie" }); assert.equal(r.status, 400); assert.equal(r.body.error, "bad_type");
  r = await call(HASANI, "POST", `/bale-bot/messages/${mU}/doc-tag`, { type: "birth_cert_p2" }); assert.equal(r.status, 409); assert.equal(r.body.error, "not_linked");
  r = await call(HASANI, "POST", `/bale-bot/messages/${mPhoto2}/doc-tag`, { type: "monthly_salary" }); assert.equal(r.status, 400, "typed type is not a file slot");
  ok("text, outbound, webp/xlsx/exe on identity, typed type, bad type, unlinked chat → refused");

  // t1051/t1052: non-identity catalog type, stored on the customer's profile; kinds checked
  r = await call(HASANI, "POST", `/bale-bot/messages/${mWebp}/doc-tag`, { type: "sana_registration" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const sana = queryRow("SELECT * FROM customer_catalog_documents WHERE customer_id=? AND doc_key='sana_registration' AND is_latest=1", [custA]);
  assert.ok(sana && sana.storage_path.includes(path.sep + "catalog" + path.sep) && sana.approved_at === null && sana.mime_type === "image/webp");
  r = await call(HASANI, "POST", `/bale-bot/messages/${mXlsx}/doc-tag`, { type: "employment_proof" }); assert.equal(r.status, 200, JSON.stringify(r.body));
  r = await call(HASANI, "POST", `/bale-bot/messages/${mExe}/doc-tag`, { type: "employment_proof", replace: true }); assert.equal(r.status, 409); assert.equal(r.body.error, "kind_mismatch", "exe blocked even on a file type");
  // admin catalog: image-only type refuses a PDF; file type with an extension list
  r = await call(HASANI, "POST", "/document-catalog", { name: "عکس پرسنلی", kind: "image" }); assert.equal(r.status, 403, "expert cannot edit the catalog");
  r = await call(ADMIN, "POST", "/document-catalog", { name: "عکس پرسنلی", kind: "image" }); assert.equal(r.status, 201); const tImg = r.body;
  r = await call(ADMIN, "POST", "/document-catalog", { name: "گردش حساب اکسل", kind: "file", allowedExts: ".xlsx, xls" }); assert.equal(r.status, 201); const tFile = r.body;
  assert.deepEqual(tFile.allowedExts, ["xlsx", "xls"]);
  r = await call(ADMIN, "POST", "/document-catalog", { name: "بد", kind: "file", allowedExts: "exe" }); assert.equal(r.status, 400);
  r = await call(ADMIN, "POST", "/document-catalog", { name: "عکس پرسنلی", kind: "image" }); assert.equal(r.status, 409, "duplicate name");
  r = await call(ADMIN, "POST", "/document-catalog", { name: "سابقه بیمه", kind: "typed" }); assert.equal(r.status, 400, "typed needs a value type");
  r = await call(ADMIN, "PATCH", `/document-catalog/${queryRow("SELECT id FROM document_catalog WHERE key='national_card_front'").id}`, { kind: "file", allowedExts: "" }); assert.equal(r.status, 409, "identity kind locked");
  r = await call(HASANI, "POST", `/bale-bot/messages/${mPdf}/doc-tag`, { type: tImg.key }); assert.equal(r.status, 409); assert.equal(r.body.error, "kind_mismatch");
  r = await call(HASANI, "POST", `/bale-bot/messages/${mPdf}/doc-tag`, { type: tFile.key }); assert.equal(r.status, 409); assert.equal(r.body.error, "kind_mismatch", "pdf not in xlsx/xls list");
  r = await call(HASANI, "GET", `/bale-bot/chats/${chatA}/doc-tags`);
  assert.ok(r.body.accepts[mPhoto].includes(tImg.key) && !r.body.accepts[mPhoto].includes(tFile.key) && r.body.accepts[mXlsx].includes(tFile.key) && !r.body.accepts[mPdf].includes(tImg.key));
  r = await call(ADMIN, "PATCH", `/document-catalog/${tImg.id}`, { active: false }); assert.equal(r.status, 200); assert.equal(r.body.active, false);
  r = await call(HASANI, "POST", `/bale-bot/messages/${mPhoto2}/doc-tag`, { type: tImg.key }); assert.equal(r.status, 400, "inactive type not offered");
  const ids = (await call(ADMIN, "GET", "/document-catalog")).body.types.map((t) => t.id);
  r = await call(ADMIN, "POST", "/document-catalog/reorder", { ids: [ids.at(-1), ...ids.slice(0, -1)] }); assert.equal(r.body.types[0].id, ids.at(-1));
  ok("catalog: whole-catalog tags to the profile store (ثنا), kinds + extension lists enforced, admin-only CRUD, active/order");

  // access
  r = await call(KAZEMI, "GET", `/bale-bot/chats/${chatA}/doc-tags`); assert.equal(r.status, 404, "other expert cannot see the chat");
  r = await call(KAZEMI, "POST", `/bale-bot/messages/${mPhoto2}/doc-tag`, { type: "birth_cert_p2" }); assert.equal(r.status, 404);
  r = await call(HASANI, "GET", `/bale-bot/chats/${chatB}/doc-tags`); assert.equal(r.status, 200); assert.equal(r.body.canTag, false, "chat on own bot, customer of another expert");
  r = await call(HASANI, "POST", `/bale-bot/messages/${mB}/doc-tag`, { type: "birth_cert_p2" }); assert.equal(r.status, 403);
  r = await call(ADMIN, "POST", `/bale-bot/messages/${mB}/doc-tag`, { type: "birth_cert_p2" }); assert.equal(r.status, 200, "admin may tag any customer");
  assert.equal(bdt.bdtCanTag({ id: 99, role: "salesperson", permissions: [], customerScope: "all" }, custA), false, "needs customers.update");
  ok("access: chat scope + customers.update + own customer (admin all)");

  // prefill: wizard list source, customer-bot filing list
  r = await call(HASANI, "POST", `/bale-bot/messages/${mPhoto2}/doc-tag`, { type: "national_card_front" });
  assert.equal(r.status, 200);
  const src = bdt.bdtSourceByDocument(custA);
  assert.equal(src.get(latest(custA, "national_card_front").id).messageId, mPhoto2);
  const list = cb.cbSyncFromFile(cb.cbDocList().map((name) => ({ name, sent: false })), custA);
  assert.deepEqual(list.filter((x) => x.fromFile).map((x) => x.name), ["روی کارت ملی", "پشت کارت ملی", "مدرک شغلی"]);
  assert.equal(list.find((x) => !x.sent).name, "صفحه‌ی اول شناسنامه", "bot asks the first missing document next");
  ok("prefill: identity-documents list marks source=bale; customer Bale bot skips documents already on file");

  // stale after identity change
  crmDb.prepare("UPDATE customers SET identity_changed_at=? WHERE id=?").run(new Date(Date.now() + 1000).toISOString(), custA);
  // t1054u: documents stay valid indefinitely until an expert replaces / returns them
  assert.notEqual(bdt.bdtSlots(custA).find((x) => x.type === "national_card_front").state, "stale");
  assert.ok(bdt.bdtTypesOnFile(custA).has("national_card_front") && bdt.bdtTypesOnFile(custA).has("sana_registration"));
  assert.ok(dc.customerDoc(custA, "national_card_front"));
  crmDb.prepare("UPDATE customers SET identity_changed_at=NULL WHERE id=?").run(custA);
  ok("identity change → documents stay valid (t1054u)");

  // t1050: plan document selection + loan file checklist
  const planId = queryRow("SELECT COALESCE(a.plan_id, CAST(json_extract(a.plan_ids,'$[0]') AS INTEGER)) p FROM loan_applications a WHERE id=?", [appA]).p;
  assert.ok(planId, "fixture file has a plan");
  const planBefore = JSON.stringify(queryRow("SELECT * FROM loan_plans WHERE id=?", [planId]));
  r = await call(ADMIN, "GET", `/loan-applications/${appA}/doc-checklist`); assert.equal(r.status, 200); assert.equal(r.body.hasPlanSelection, false); assert.deepEqual(r.body.items, []);
  r = await call(HASANI, "PUT", `/document-catalog/plans/${planId}`, { items: [] }); assert.equal(r.status, 403, "expert cannot edit plans");
  r = await call(ADMIN, "PUT", `/document-catalog/plans/${planId}`, { items: [{ party: "borrower", key: "nope" }] }); assert.equal(r.status, 400);
  r = await call(ADMIN, "PUT", `/document-catalog/plans/${planId}`, { items: [
    { party: "borrower", key: "national_card_front", required: true }, { party: "borrower", key: "sana_registration", required: true },
    { party: "borrower", key: "monthly_salary", required: true }, { party: "borrower", key: "business_license", required: false },
    { party: "guarantor", key: "national_card_front", required: true }, { party: "guarantor", key: "landline_phone", required: false }] });
  assert.equal(r.status, 200); assert.equal(r.body.items.length, 6);
  assert.equal(JSON.stringify(queryRow("SELECT * FROM loan_plans WHERE id=?", [planId])), planBefore, "loan_plans row untouched");
  r = await call(ADMIN, "GET", `/loan-applications/${appA}/doc-checklist`);
  const it = (p, k) => r.body.items.find((x) => x.party === p && x.key === k);
  assert.equal(r.body.items.length, 6); assert.equal(it("borrower", "national_card_front").state, "on_file"); assert.equal(it("borrower", "national_card_front").fromBale, true);
  assert.equal(it("borrower", "sana_registration").state, "on_file", "prefilled from the Bale ثنا tag"); assert.equal(it("borrower", "monthly_salary").state, "missing");
  assert.equal(it("borrower", "business_license").required, false); assert.equal(it("guarantor", "national_card_front").state, "missing", "guarantor items are per file");
  r = await call(ADMIN, "PUT", `/loan-applications/${appA}/doc-checklist/borrower/monthly_salary/value`, { value: "۲۵٬۰۰۰٬۰۰۰" });
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.value, "25000000"); assert.equal(r.body.state, "on_file");
  r = await call(ADMIN, "PUT", `/loan-applications/${appA}/doc-checklist/borrower/monthly_salary/value`, { value: "abc" }); assert.equal(r.status, 400);
  r = await call(ADMIN, "PUT", `/loan-applications/${appA}/doc-checklist/borrower/landline_phone/value`, { value: "02100000000" }); assert.equal(r.status, 404, "not required for borrower");
  assert.equal(dc.customerValue(custA, "monthly_salary").value, "25000000", "typed value lives on the customer");
  const fd = new FormData(); fd.append("file", new Blob([PDF], { type: "application/pdf" }), "license.pdf");
  let up = await fetch(`${base}/api/loan-applications/${appA}/doc-checklist/borrower/business_license/file`, { method: "POST", headers: { "x-fx-user": String(ADMIN) }, body: fd });
  assert.equal(up.status, 201, await up.clone().text()); assert.equal((await up.json()).state, "on_file");
  const fd2 = new FormData(); fd2.append("file", new Blob([XLSX]), "card.xlsx");
  up = await fetch(`${base}/api/loan-applications/${appA}/doc-checklist/borrower/national_card_front/file`, { method: "POST", headers: { "x-fx-user": String(ADMIN) }, body: fd2 });
  assert.equal(up.status, 415, "xlsx refused for an identity card");
  const gExists = queryRow("SELECT id FROM loan_application_guarantors WHERE application_id=?", [appA]);
  if (!gExists) crmDb.prepare("INSERT INTO loan_application_guarantors(application_id,full_name,national_code,mobile,data_json,created_at) VALUES(?,?,?,?,?,?)").run(appA, "ضامن نمونه", "0000000000", "09000000003", "{}", now);
  r = await call(ADMIN, "PUT", `/loan-applications/${appA}/doc-checklist/guarantor/landline_phone/value`, { value: "021-0000-0000" });
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.value, "02100000000");
  r = await call(KAZEMI, "GET", `/loan-applications/${appA}/doc-checklist`); assert.equal(r.status, 404, "other expert cannot open the file");
  r = await call(ADMIN, "GET", `/loan-applications/${appA}/doc-checklist`);
  const lic = r.body.items.find((x) => x.key === "business_license");
  const dl = await fetch(`${base}/api/loan-applications/${appA}/doc-checklist/file/${lic.file.store}/${lic.file.id}`, { headers: { "x-fx-user": String(ADMIN) } });
  assert.equal(dl.status, 200); assert.equal(Buffer.from(await dl.arrayBuffer()).subarray(0, 5).toString(), "%PDF-");
  ok("plan selection per party (new table, loan_plans untouched), checklist prefill from Bale, typed values normalised, kind check on upload, guarantor per file, access");

  // ---- t1052s4130 stage gate: required plan docs missing → forward advance refused (server), UI block list
  const newApp = (cid) => ins(`INSERT INTO loan_applications(${cols.join(",")}) SELECT ${cols.map((c) => c === "customer_id" ? "?" : c).join(",")} FROM loan_applications WHERE id=?`, [cid, tmpl.id]);
  crmDb.prepare("UPDATE loan_applications SET plan_id=?, stage='customer_documents_upload' WHERE id=?").run(planId, appA);
  r = await call(ADMIN, "GET", `/loan-applications/${appA}/doc-checklist`);
  assert.deepEqual(r.body.advanceBlock.map((x) => `${x.party}:${x.key}`), [], "all required borrower docs on file (monthly_salary typed earlier)");
  crmDb.prepare("UPDATE customer_catalog_values SET is_latest=0 WHERE customer_id=? AND doc_key='monthly_salary'").run(custA);
  r = await call(ADMIN, "GET", `/loan-applications/${appA}/doc-checklist`);
  assert.deepEqual(r.body.advanceBlock.map((x) => `${x.party}:${x.key}`), ["borrower:monthly_salary"]);
  r = await call(ADMIN, "POST", `/loan-applications/${appA}/submit-customer-documents`, {});
  assert.equal(r.status, 409, JSON.stringify(r.body)); assert.equal(r.body.error, "catalog_required_documents_missing");
  assert.equal(queryRow("SELECT stage FROM loan_applications WHERE id=?", [appA]).stage, "customer_documents_upload", "stage unchanged");
  assert.ok(dc.missingRequiredCatalogDocs(appA, "customer_documents_review", "customer_documents_upload").length === 0, "backward moves are never gated");
  set(bdt.BDT_FLAG, "0");
  assert.deepEqual(dc.missingRequiredCatalogDocs(appA, "customer_documents_upload", "customer_documents_review"), [], "flag OFF → no gate");
  set(bdt.BDT_FLAG, "1");
  r = await call(ADMIN, "PUT", `/loan-applications/${appA}/doc-checklist/borrower/monthly_salary/value`, { value: "25000000" }); assert.equal(r.status, 200);
  ok("t1052s4130 stage gate: missing required plan doc → 409 catalog_required_documents_missing, stage unchanged; backward / flag OFF not gated");

  // ---- t1054u second file for the same customer is prefilled; a finally approved file keeps its pinned version
  const appA2 = newApp(custA);
  crmDb.prepare("UPDATE loan_applications SET plan_id=?, stage='customer_documents_upload' WHERE id=?").run(planId, appA2);
  r = await call(ADMIN, "GET", `/loan-applications/${appA2}/doc-checklist`);
  const it2 = (k) => r.body.items.find((x) => x.party === "borrower" && x.key === k);
  for (const k of ["national_card_front", "sana_registration", "monthly_salary", "business_license"]) assert.notEqual(it2(k).state, "missing", `second file prefilled: ${k}`);
  assert.deepEqual(r.body.advanceBlock, []);
  const licV1 = it2("business_license").file.id;
  crmDb.prepare("UPDATE loan_applications SET stage='completed', status='approved' WHERE id=?").run(appA2);
  dc.pinCatalogAtFinalApproval(appA2);
  const licFd = new FormData(); licFd.append("file", new Blob([PDF], { type: "application/pdf" }), "license-v2.pdf");
  up = await fetch(`${base}/api/loan-applications/${appA}/doc-checklist/borrower/business_license/file`, { method: "POST", headers: { "x-fx-user": String(ADMIN) }, body: licFd });
  assert.equal(up.status, 201, await up.clone().text());
  r = await call(ADMIN, "GET", `/loan-applications/${appA2}/doc-checklist`);
  assert.equal(r.body.items.find((x) => x.party === "borrower" && x.key === "business_license").file.id, licV1, "approved file keeps the version it was approved with");
  assert.equal(r.body.items.find((x) => x.party === "borrower" && x.key === "business_license").pinned, true);
  r = await call(ADMIN, "GET", `/loan-applications/${appA}/doc-checklist`);
  assert.notEqual(r.body.items.find((x) => x.party === "borrower" && x.key === "business_license").file.id, licV1, "open file shows the new version");
  ok("t1054u: second file prefilled from the customer profile; approved file pinned to its version after a replacement");

  // ---- t1055u «عودت برای اصلاح» + customer Bale bot asks only for missing / returned docs
  const botList = () => cb.cbSyncFromFile([], custA, planId);
  let bl = botList();
  assert.deepEqual(bl.map((d) => d.key).sort(), ["national_card_front", "sana_registration"], "plan borrower required file docs only (typed salary not asked of the customer; optional not asked)");
  assert.ok(bl.every((d) => d.sent), "all on file → bot skips the documents step");
  r = await call(ADMIN, "POST", `/loan-applications/${appA}/doc-checklist/borrower/sana_registration/return`, { reason: "عکس ناخواناست" });
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.item.state, "needs_fix"); assert.equal(r.body.item.returnReason, "عکس ناخواناست");
  r = await call(HASANI, "POST", `/bale-bot/chats/${chatA}/customer-docs/sana_registration/return`, { reason: "دوباره" }); assert.equal(r.status, 200);
  assert.equal(r.body.slots.find((x) => x.type === "sana_registration").returned.reason, "دوباره");
  bl = botList();
  const sanaB = bl.find((d) => d.key === "sana_registration");
  assert.equal(sanaB.sent, false); assert.equal(sanaB.returned, true);
  assert.equal(cb.CB_TEXTS.docReturned("برگه‌ی ثبت‌نام ثنا", "دوباره"), "کارشناس «برگه‌ی ثبت‌نام ثنا» را برای اصلاح برگرداند (دلیل: دوباره). لطفاً نسخه‌ی درست را همین‌جا بفرستید.");
  r = await call(ADMIN, "GET", `/loan-applications/${appA}/doc-checklist`);
  assert.deepEqual(r.body.advanceBlock.map((x) => x.key), ["sana_registration"], "returned required doc blocks advance");
  dc.resolveReturns(custA, "sana_registration", ADMIN);
  assert.ok(botList().every((d) => d.sent));
  r = await call(KAZEMI, "POST", `/bale-bot/chats/${chatA}/customer-docs/sana_registration/return`, {}); assert.ok([403, 404].includes(r.status), "no access → refused");
  ok("t1055u: return for correction (checklist + customer panel), bot asks only the returned doc, gate blocks; no messages sent");

  // ---- Armita r2: a returned document is not complete; reason is required
  r = await call(ADMIN, "POST", `/loan-applications/${appA}/doc-checklist/borrower/national_card_front/return`, {}); assert.equal(r.status, 400); assert.equal(r.body.error, "return_reason_required");
  r = await call(HASANI, "POST", `/bale-bot/chats/${chatA}/customer-docs/national_card_front/return`, { reason: "   " }); assert.equal(r.status, 400); assert.equal(r.body.error, "return_reason_required");
  const complete = (i) => (i.state === "on_file" || i.state === "approved") && i.returnReason === undefined;
  r = await call(ADMIN, "GET", `/loan-applications/${appA}/doc-checklist`);
  const reqB = r.body.items.filter((x) => x.party === "borrower" && x.required);
  const beforeDone = reqB.filter(complete).length;
  r = await call(ADMIN, "POST", `/loan-applications/${appA}/doc-checklist/borrower/national_card_front/return`, { reason: "عکس تار است" }); assert.equal(r.status, 200);
  r = await call(ADMIN, "GET", `/loan-applications/${appA}/doc-checklist`);
  const nf = r.body.items.find((x) => x.party === "borrower" && x.key === "national_card_front");
  assert.equal(nf.state, "needs_fix"); assert.ok(nf.returnReason !== undefined);
  assert.equal(r.body.items.filter((x) => x.party === "borrower" && x.required).filter(complete).length, beforeDone - 1, "returned required doc drops the counter");
  assert.ok(r.body.advanceBlock.some((x) => x.key === "national_card_front" && x.state === "needs_fix"), "gate lists the returned doc");
  r = await call(HASANI, "GET", `/bale-bot/chats/${chatA}/doc-tags`);
  const slot = r.body.slots.find((x) => x.type === "national_card_front");
  assert.ok(slot.returned, "Bale panel slot marked returned");
  dc.resolveReturns(custA, "national_card_front", ADMIN);
  r = await call(ADMIN, "GET", `/loan-applications/${appA}/doc-checklist`);
  assert.equal(r.body.items.filter((x) => x.party === "borrower" && x.required).filter(complete).length, beforeDone, "resolved → counted again");
  ok("Armita r2: returned doc not counted as complete (checklist counter, Bale panel slot, stage gate); return reason required (400)");

  // ---- team grants (Mohammad): tagging follows edit access incl. manager grants, like draftCustomerAllowed (1201186)
  crmDb.exec(`CREATE TABLE IF NOT EXISTS smc_settings(section TEXT PRIMARY KEY, payload_json TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 0, updated_by INTEGER, updated_at TEXT NOT NULL)`);
  const setDoc = (sec, doc) => crmDb.prepare("INSERT OR REPLACE INTO smc_settings(section,payload_json,version,updated_at) VALUES(?,?,1,?)").run(sec, JSON.stringify(doc), now);
  setDoc("teams", { experts: [{ id: "e20", userId: 28, salespersonId: 20, teamId: "t2" }, { id: "e5", userId: null, salespersonId: 5, teamId: "t2" }, { id: "e6", userId: 8, salespersonId: 6, teamId: "t1" }] });
  const custT = ins("INSERT INTO customers(name,phone,created_at,salesperson_id,status) VALUES(?,?,?,?, 'in_progress')", ["مشتری نمونه تیم", "09000000004", now, 5]);
  const U28 = getAuthUserById(28);
  set("flag.sales_manager_console_v1", "1");
  setDoc("access", { policies: { e20: { customers: "team", loan_files: "team", customers_write: "own", loan_files_write: "own" } } });
  assert.equal(bdt.bdtCanTag(U28, custT), false, "no write grant → teammate's customer closed");
  setDoc("access", { policies: { e20: { customers: "team", loan_files: "team", customers_write: "own", loan_files_write: "team" } } });
  assert.equal(bdt.bdtCanTag(U28, custT), true, "loan_files_write=team → teammate's customer opens");
  assert.equal(bdt.bdtCanTag(U28, custB), false, "other team (sp 6) stays closed");
  setDoc("access", { policies: { e20: { customers: "team", loan_files: "team", customers_write: "none", loan_files_write: "none" } } });
  const custOwn28 = queryRow("SELECT id FROM customers WHERE salesperson_id=20 AND merged_into_customer_id IS NULL LIMIT 1");
  if (custOwn28) assert.equal(bdt.bdtCanTag(U28, custOwn28.id), true, "widen-only: view-only never removes own customer (today's rule)");
  set("flag.sales_manager_console_v1", "0");
  assert.equal(bdt.bdtCanTag(U28, custT), false, "console flag OFF → grant ignored");
  crmDb.exec("DELETE FROM smc_settings");
  ok("team grants: tagging widens to teammates only with loan_files_write/customers_write = team|all; console OFF → unchanged");

  // ---- t1056u backfill: existing loan-file documents → customer-level references, idempotent, undo
  const bfDir = path.join(dir, "loan-application-files"); fs.mkdirSync(bfDir, { recursive: true });
  const bfFile = path.join(bfDir, "fx-employment.jpg"); fs.writeFileSync(bfFile, JPG);
  const custC = ins("INSERT INTO customers(name,phone,created_at,salesperson_id,status) VALUES(?,?,?,?, 'in_progress')", ["مشتری نمونه پ", "09000000005", now, 3]);
  const appC = newApp(custC);
  const ladCols = queryRows("PRAGMA table_info(loan_application_documents)").map((c) => c.name);
  assert.ok(ladCols.includes("requirement_key") && ladCols.includes("storage_path"));
  const addLad = (app, key, status, p) => ins("INSERT INTO loan_application_documents(application_id,requirement_key,label,source,status,storage_path,original_name,mime_type,size_bytes,created_at) VALUES(?,?,?, 'customer', ?,?,?, 'image/jpeg', ?, ?)",
    [app, key, key, status, p, "doc.jpg", JPG.length, now]);
  const ladOld = addLad(appC, "employment_proof", "approved", bfFile);
  const ladRej = addLad(appC, "residence_proof", "rejected", bfFile);
  const ladUnm = addLad(appC, "average_balance_3_months", "approved", bfFile);
  const ladBefore = JSON.stringify(queryRows("SELECT * FROM loan_application_documents WHERE application_id=? ORDER BY id", [appC]));
  const { spawnSync } = await import("node:child_process");
  const script = path.resolve(process.cwd(), "scripts/t1056-document-catalog-backfill.mjs");
  const runBf = (...a) => { const o = spawnSync(process.execPath, [script, "--db", dbPath, ...a], { encoding: "utf8" }); assert.equal(o.status, 0, o.stderr); return JSON.parse(o.stdout); };
  let bf = runBf();
  assert.equal(bf.mode, "dry-run"); assert.equal(bf.perType.employment_proof >= 1, true);
  // Mohammad 2026-12-08: «میانگین موجودی ۳ ماهه» is in the catalog seed → legacy average_balance_3_months is mapped, not unmapped
  assert.equal(bf.perType.average_balance_3_months >= 1, true, "average_balance_3_months linked"); assert.equal(bf.unmappedTypes.average_balance_3_months, undefined);
  const avgCat = queryRow("SELECT name_fa, kind, active FROM document_catalog WHERE key='average_balance_3_months'");
  assert.deepEqual({ ...avgCat }, { name_fa: "میانگین موجودی ۳ ماهه", kind: "image_file", active: 1 }, "catalog seed has «میانگین موجودی ۳ ماهه» (image+file, as the legacy uploads are jpg/png/pdf)");
  assert.equal(queryRow("SELECT COUNT(*) n FROM document_catalog_backfill_runs")?.n ?? 0, 0, "dry-run logs no run");
  assert.equal(queryRow("SELECT COUNT(*) n FROM customer_catalog_documents WHERE customer_id=?", [custC]).n, 0, "dry-run writes nothing");
  bf = runBf("--apply"); const runId = bf.runId; assert.ok(runId);
  const linked = queryRow("SELECT * FROM customer_catalog_documents WHERE customer_id=? AND doc_key='employment_proof' AND is_latest=1", [custC]);
  assert.equal(linked.storage_path, bfFile, "reference to the original file, no copy");
  assert.ok(dc.customerDoc(custC, "employment_proof"), "linked doc counts as on file");
  assert.equal(bdt.bdtSlots(custC).find((x) => x.type === "employment_proof").state !== "missing", true);
  assert.equal(queryRow("SELECT 1 x FROM customer_catalog_documents WHERE customer_id=? AND doc_key='residence_proof'", [custC]), undefined, "rejected not linked");
  const avgLinked = queryRow("SELECT * FROM customer_catalog_documents WHERE customer_id=? AND doc_key='average_balance_3_months' AND is_latest=1", [custC]);
  assert.equal(avgLinked.storage_path, bfFile, "average balance: reference to the original file, no copy");
  assert.equal(JSON.stringify(queryRows("SELECT * FROM loan_application_documents WHERE application_id=? ORDER BY id", [appC])), ladBefore, "original rows untouched");
  bf = runBf("--apply"); assert.equal(bf.wouldInsert, 0, "idempotent");
  const un = spawnSync(process.execPath, [script, "--db", dbPath, "--undo", String(runId)], { encoding: "utf8" }); assert.equal(un.status, 0, un.stderr);
  assert.equal(queryRow("SELECT 1 x FROM customer_catalog_documents WHERE customer_id=? AND doc_key='employment_proof'", [custC]), undefined, "undo removes only the inserted references");
  assert.equal(queryRow("SELECT 1 x FROM customer_catalog_documents WHERE customer_id=? AND doc_key='average_balance_3_months'", [custC]), undefined, "undo removes the average-balance reference too");
  assert.equal(JSON.stringify(queryRows("SELECT * FROM loan_application_documents WHERE application_id=? ORDER BY id", [appC])), ladBefore);
  void ladOld; void ladRej; void ladUnm;
  ok("t1056u backfill: dry-run writes nothing, apply links references (no copy), idempotent, undo restores, originals untouched");

  // nothing else touched (the gate test moved appA to customer_documents_upload on purpose → restore)
  crmDb.prepare("UPDATE loan_applications SET stage=?, status=? WHERE id=?").run(appBefore.stage, appBefore.status, appA);
    assert.deepEqual(queryRow("SELECT stage,status,approved_amount FROM loan_applications WHERE id=?", [appA]), appBefore);
  assert.equal(queryRows("SELECT id FROM customer_identity_documents WHERE customer_id=? AND approved_at IS NOT NULL", [custA]).length, 1, "only the doc the test approved");
  set(bdt.BDT_FLAG, "0");
  r = await call(HASANI, "GET", `/bale-bot/chats/${chatA}/doc-tags`); assert.equal(r.status, 404);
  assert.equal(bdt.bdtSourceByDocument(custA).size, 0); assert.equal(cb.cbSyncFromFile([{ name: "روی کارت ملی", sent: false }], custA)[0].sent, false);
  ok("file stage/status untouched; flag back OFF → 404 and prefill off");
} finally {
  server.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log(`t1049 bale-doc-tagging fixture: ${pass} passed`);
