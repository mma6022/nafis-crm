// t1171u «ثبت مدرک برای دیگران»: a document sent in customer A's Bale chat is filed on ANOTHER existing customer (A's son).
// Scratch copy of the masked fixture DB only (never live). Synthetic customers, chats, files. No network beyond 127.0.0.1. No Bale calls, no sends.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

const live = "/var/lib/nafisvam/customers.db";
const src = process.env.T1171_FIXTURE_DB || "/workspace/t861/masked.db";
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t1171-bdt-"));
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
const { createBaleBotRouter } = await import("../src/routes/bale-bot.ts");
const dc = await import("../src/lib/document-catalog.ts");
const { ensureBaleBotSchema } = await import("../src/lib/bale-bot.ts");

const set = (k, v) => crmDb.prepare("INSERT OR REPLACE INTO call_queue_settings(key,value,updated_at) VALUES(?,?,datetime('now'))").run(k, v);
const del = (k) => crmDb.prepare("DELETE FROM call_queue_settings WHERE key=?").run(k);
let pass = 0; const ok = (n) => { pass++; console.log("ok", n); };
set("flag.bale_bot", "1"); for (const u of [1, 2, 8]) set("flag.bale_bot.user." + u, "1");
del(bdt.BDT_FLAG);
ensureBaleBotSchema();

const now = new Date().toISOString();
const ins = (sql, p) => Number(crmDb.prepare(sql).run(...p).lastInsertRowid);
const mk = (name, phone, sp, nc) => ins("INSERT INTO customers(name,phone,created_at,salesperson_id,status,national_code) VALUES(?,?,?,?, 'in_progress', ?)", [name, phone, now, sp, nc]);
const mother = mk("مادرِ یازدهمین", "09077700001", 3, "0911223344");   // Hasani's customer, the chat's customer
const son = mk("پسرِ یازدهمین", "09077700002", 3, "0987654321");       // Hasani's customer, another person
const son2 = mk("برادرِ یازدهمین", "09077700003", 3, "0955550001");
const other = mk("مشتری کاظمیِ یازدهمین", "09077700004", 6, "0999887766");    // another expert's customer
const merged = mk("ادغام‌شده", "09077700005", 3, "0911112222"); crmDb.prepare("UPDATE customers SET merged_into_customer_id=? WHERE id=?").run(son, merged);
const bot = queryRow("SELECT id FROM bale_bots WHERE user_id=2"); assert.ok(bot);
const chat = ins("INSERT INTO bale_bot_chats(bot_id,chat_id,first_name,customer_id,link_method,created_at) VALUES(?,?,?,?, 'manual', ?)", [bot.id, "fx-t1171-a", "مادر", mother, now]);
const filesDir = process.env.BALE_BOT_FILES_DIR; fs.mkdirSync(path.join(filesDir, String(bot.id)), { recursive: true });
const JPG = () => Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), crypto.randomBytes(400), Buffer.from([0xff, 0xd9])]);
const PDF = Buffer.from("%PDF-1.4\n% synthetic\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n");
const msg = (o) => {
  const rel = path.join(String(bot.id), "fx-" + crypto.randomBytes(4).toString("hex") + "-" + o.name); fs.writeFileSync(path.join(filesDir, rel), o.buf);
  return ins("INSERT INTO bale_bot_messages(chat_row,dir,kind,text,file_name,mime,size,file_path,file_state,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)", [chat, "in", o.kind, null, o.name, o.mime, o.buf.length, rel, "stored", now]);
};
const m1 = msg({ kind: "photo", name: "p1.jpg", mime: "image/jpeg", buf: JPG() });
const m2 = msg({ kind: "photo", name: "p2.jpg", mime: "image/jpeg", buf: JPG() });
const m3 = msg({ kind: "photo", name: "p3.jpg", mime: "image/jpeg", buf: JPG() });
const m4 = msg({ kind: "photo", name: "p4.jpg", mime: "image/jpeg", buf: JPG() });
const mPdf = msg({ kind: "document", name: "job.pdf", mime: "application/pdf", buf: PDF });
const mSelf = msg({ kind: "photo", name: "self.jpg", mime: "image/jpeg", buf: JPG() });
const cols = queryRows("PRAGMA table_info(loan_applications)").map((c) => c.name).filter((c) => c !== "id");
const tmpl = queryRow("SELECT id FROM loan_applications WHERE deleted_at IS NULL ORDER BY id DESC LIMIT 1");
const mkApp = (cid) => ins("INSERT INTO loan_applications(" + cols.join(",") + ") SELECT " + cols.map((c) => c === "customer_id" ? "?" : c).join(",") + " FROM loan_applications WHERE id=?", [cid, tmpl.id]);
const appMother = mkApp(mother), appSon = mkApp(son);
const appState = (id) => JSON.stringify(queryRow("SELECT stage,status,approved_amount,customer_id FROM loan_applications WHERE id=?", [id]));
const before = { m: appState(appMother), s: appState(appSon) };
const owner = (id) => queryRow("SELECT salesperson_id FROM customers WHERE id=?", [id]).salesperson_id;
const owners0 = [mother, son, son2, other].map(owner);

const app = express();
app.use((req, res, next) => { const id = Number(req.headers["x-fx-user"]); if (id) res.locals.authUser = getAuthUserById(id); next(); });
app.use(express.json());
app.use("/api", createBaleBotRouter());
app.use((_req, res) => res.status(418).json({ error: "fell_through" }));
const server = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
const base = "http://127.0.0.1:" + server.address().port;
const call = async (user, method, p, body) => {
  const r = await fetch(base + "/api" + p, { method, headers: { "x-fx-user": String(user), ...(body ? { "content-type": "application/json" } : {}) }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json().catch(() => ({})) };
};
const ADMIN = 1, HASANI = 2, KAZEMI = 8;
const idDocs = (cid) => queryRows("SELECT document_type t,is_latest l,approved_at a FROM customer_identity_documents WHERE customer_id=? ORDER BY id", [cid]);
const tags = (cid) => queryRows("SELECT * FROM bale_doc_tags WHERE customer_id=? AND untagged_at IS NULL", [cid]);

try {
  // flag OFF → nothing
  let r = await call(HASANI, "GET", "/bale-bot/chats/" + chat + "/doc-tags/targets?q=" + encodeURIComponent("پسر"));
  assert.equal(r.status, 404); ok("flag OFF: targets 404");
  set(bdt.BDT_FLAG, "1");

  // ---- search
  const q = async (user, term) => (await call(user, "GET", "/bale-bot/chats/" + chat + "/doc-tags/targets?q=" + encodeURIComponent(term)));
  r = await q(HASANI, "پسرِ یازدهمین"); assert.equal(r.status, 200); assert.deepEqual(r.body.results.map((x) => x.id), [son]); ok("search by name");
  assert.equal(r.body.results[0].phone, "09077700002"); assert.equal(r.body.results[0].phoneMasked, false); assert.equal(r.body.results[0].nationalTail, "4321"); assert.ok(!JSON.stringify(r.body).includes("0987654321")); ok("Armita r2: full phone for a customer the expert may open; national code only as its tail");
  { const fo = await import("../src/lib/bale-doc-for-other.ts");
    assert.equal(fo.bdtCanOpenCustomer(getAuthUserById(HASANI), son), true); assert.equal(fo.bdtCanOpenCustomer(getAuthUserById(HASANI), other), false); assert.equal(fo.bdtCanOpenCustomer(getAuthUserById(ADMIN), other), true);
    ok("open check: own customer openable, another expert's not, admin any"); }
  r = await q(HASANI, "۰۹۰۷۷۷۰۰۰۰۲"); assert.deepEqual(r.body.results.map((x) => x.id), [son]); ok("search by full mobile (Persian digits)");
  r = await q(HASANI, "7700002"); assert.deepEqual(r.body.results.map((x) => x.id), [son]); ok("search by mobile part");
  r = await q(HASANI, "87654321"); assert.deepEqual(r.body.results.map((x) => x.id), [son]); ok("search by national-code tail");
  r = await q(HASANI, "یازدهمین"); assert.ok(!r.body.results.some((x) => x.id === mother), "chat customer never offered"); assert.ok(!r.body.results.some((x) => x.id === other), "other expert's customer hidden"); assert.ok(!r.body.results.some((x) => x.id === merged), "merged hidden");
  assert.deepEqual(r.body.results.map((x) => x.id).sort(), [son, son2].sort()); ok("scope: own customers only; not the chat customer, not merged");
  r = await q(HASANI, "مشتری کاظمیِ یازدهمین"); assert.deepEqual(r.body.results, []); ok("another expert's customer is not found by name");
  r = await q(HASANI, "0999887766"); assert.deepEqual(r.body.results, []); r = await q(HASANI, "887766"); assert.deepEqual(r.body.results, []); ok("…nor by code tail / mobile");
  r = await q(HASANI, "%"); assert.deepEqual(r.body.results, []); r = await q(HASANI, "_"); assert.deepEqual(r.body.results, []); r = await q(HASANI, "پ"); assert.deepEqual(r.body.results, []); ok("wildcards / 1 char match nothing");
  r = await q(ADMIN, "مشتری کاظمیِ یازدهمین"); assert.equal(r.status, 200); assert.deepEqual(r.body.results.map((x) => x.id), [other]); ok("admin (scope all) finds any customer");
  r = await q(KAZEMI, "پسرِ یازدهمین"); assert.equal(r.status, 404); ok("an expert without access to the chat gets 404");
  r = await q(HASANI, "ab").catch(() => null); assert.equal(r.status, 200);

  // ---- target slots
  r = await call(HASANI, "GET", "/bale-bot/chats/" + chat + "/doc-tags/for/" + son); assert.equal(r.status, 200); assert.equal(r.body.customer.id, son); assert.ok(r.body.slots.every((s) => s.state === "missing")); ok("GET for/:cid → target's own slots");
  for (const bad of [other, mother, merged, 99999999]) { r = await call(HASANI, "GET", "/bale-bot/chats/" + chat + "/doc-tags/for/" + bad); assert.equal(r.status, 404, "for " + bad); }
  ok("GET for/:cid refuses another expert's / the chat's own / merged / missing customer");

  // ---- tag for another customer (identity slot)
  const tagUrl = (m) => "/bale-bot/messages/" + m + "/doc-tag";
  r = await call(HASANI, "POST", tagUrl(m1), { type: "national_card_front", forCustomerId: other }); assert.equal(r.status, 404); assert.equal(r.body.error, "target_not_found");
  r = await call(HASANI, "POST", tagUrl(m1), { type: "national_card_front", forCustomerId: mother }); assert.equal(r.status, 400); assert.equal(r.body.error, "same_customer");
  r = await call(HASANI, "POST", tagUrl(m1), { type: "national_card_front", forCustomerId: merged }); assert.equal(r.status, 404);
  r = await call(HASANI, "POST", tagUrl(m1), { type: "national_card_front", forCustomerId: "abc" }); assert.equal(r.status, 400); assert.equal(r.body.error, "bad_target");
  assert.equal(idDocs(other).length + idDocs(mother).length + idDocs(son).length, 0); assert.equal(queryRow("SELECT COUNT(*) n FROM bale_doc_tags").n, 0); ok("refused targets store nothing");
  r = await call(HASANI, "POST", tagUrl(m1), { type: "national_card_front", forCustomerId: son });
  assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.targetCustomerId, son); assert.equal(r.body.forCustomer.id, son);
  assert.deepEqual(idDocs(son).map((d) => d.t), ["national_card_front"]); assert.equal(idDocs(mother).length, 0); ok("document stored on the TARGET only");
  assert.ok(r.body.slots.every((s) => s.state === "missing"), "the chat customer's own slots unchanged");
  const mSlots = bdt.bdtSlots(mother), sSlots = bdt.bdtSlots(son);
  assert.equal(mSlots.find((s) => s.type === "national_card_front").state, "missing"); assert.equal(sSlots.find((s) => s.type === "national_card_front").state, "pending");
  assert.ok(!bdt.bdtTypesOnFile(mother).has("national_card_front")); assert.ok(bdt.bdtTypesOnFile(son).has("national_card_front")); ok("completeness: only the target's required docs change");
  assert.deepEqual([mother, son, son2, other].map(owner), owners0); ok("ownership unchanged");
  assert.equal(appState(appMother), before.m); assert.equal(appState(appSon), before.s); ok("no stage / status / approval changed on either file");
  const src1 = queryRow("SELECT * FROM bale_doc_tag_sources WHERE target_customer_id=?", [son]);
  assert.equal(src1.source_customer_id, mother); assert.equal(src1.message_id, m1); assert.equal(src1.actor_id, 2); assert.ok(src1.note.includes("#" + mother) && src1.note.includes("#" + son)); ok("audit row names the source customer");
  const h = (app_) => queryRows("SELECT action,actor_id FROM loan_application_stage_history WHERE application_id=? ORDER BY id", [app_]).map((x) => x.action);
  assert.ok(h(appSon).some((a) => a.startsWith("bale_doc_from_other_chat:" + mother + ":")), "target history"); assert.ok(h(appSon).some((a) => a.startsWith("identity_document_bale_tagged:national_card_front:")));
  assert.ok(h(appMother).some((a) => a.startsWith("bale_doc_sent_for_other:" + son + ":")), "source history"); assert.ok(!h(appMother).some((a) => a.startsWith("identity_document_bale_tagged"))); ok("history on both files");
  r = await call(HASANI, "GET", "/bale-bot/chats/" + chat + "/doc-tags"); assert.equal(r.status, 200);
  assert.equal(r.body.tags[String(m1)].forCustomer.id, son); assert.equal(r.body.tags[String(m1)].forCustomer.name, "پسرِ یازدهمین"); assert.equal(r.body.slots.find((s) => s.type === "national_card_front").fromBale, null); ok("chat shows the chip data (forCustomer) and the mother's slot has no fromBale");

  // ---- the same message again
  r = await call(HASANI, "POST", tagUrl(m1), { type: "national_card_front" }); assert.equal(r.status, 409); assert.equal(r.body.error, "tagged_for_other");
  r = await call(HASANI, "POST", tagUrl(m1), { type: "national_card_front", forCustomerId: son2 }); assert.equal(r.status, 409); assert.equal(r.body.error, "tagged_for_other");
  r = await call(HASANI, "POST", tagUrl(m1), { type: "national_card_front", forCustomerId: son }); assert.equal(r.status, 200); assert.equal(idDocs(son).length, 1, "idempotent"); ok("a message tagged for one customer cannot silently move; same target is idempotent");
  assert.equal(idDocs(mother).length + idDocs(son2).length, 0);

  // ---- slot rules apply to the TARGET's slot
  r = await call(HASANI, "POST", tagUrl(m2), { type: "national_card_front", forCustomerId: son }); assert.equal(r.status, 409); assert.equal(r.body.error, "slot_taken");
  r = await call(HASANI, "POST", tagUrl(m2), { type: "national_card_front", forCustomerId: son, replace: true }); assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.replaced, true);
  assert.deepEqual(idDocs(son).map((d) => d.l), [0, 1]); ok("replace flag needed when the target's slot is taken; old version kept");
  // an approved target document is not un-approved; a new version is added (existing t1054u rule), file stage untouched
  const lat = queryRow("SELECT id FROM customer_identity_documents WHERE customer_id=? AND document_type='national_card_front' AND is_latest=1", [son]).id;
  crmDb.prepare("UPDATE customer_identity_documents SET approved_at=?, approved_by_user_id=1 WHERE id=?").run(now, lat);
  r = await call(HASANI, "POST", tagUrl(m3), { type: "national_card_front", forCustomerId: son, replace: true }); assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(queryRow("SELECT approved_at a FROM customer_identity_documents WHERE id=?", [lat]).a, now, "approved row untouched"); assert.equal(appState(appSon), before.s); ok("approved version keeps its approval; no stage change");
  // catalog (non-identity) type with a PDF
  r = await call(HASANI, "POST", tagUrl(mPdf), { type: "employment_proof", forCustomerId: son2 }); assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(queryRow("SELECT COUNT(*) n FROM customer_catalog_documents WHERE customer_id=? AND doc_key='employment_proof'", [son2]).n, 1); assert.equal(queryRow("SELECT COUNT(*) n FROM customer_catalog_documents WHERE customer_id=?", [mother]).n, 0); ok("catalog document type goes to the target too");
  r = await call(HASANI, "POST", tagUrl(m4), { type: "selfie", forCustomerId: son }); assert.equal(r.status, 400); ok("bad type still refused");

  // ---- the ordinary own-customer path is unchanged
  r = await call(HASANI, "POST", tagUrl(mSelf), { type: "birth_cert_p1" }); assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.deepEqual(idDocs(mother).map((d) => d.t), ["birth_cert_p1"]); assert.equal(r.body.tags[String(mSelf)].forCustomer, undefined); assert.equal(queryRow("SELECT COUNT(*) n FROM bale_doc_tag_sources WHERE message_id=?", [mSelf]).n, 0); ok("own-customer tagging unchanged (no forCustomer, no source row)");

  // ---- untag: judged on the tag's customer
  const tagSon2 = tags(son2)[0];
  r = await call(KAZEMI, "POST", "/bale-bot/doc-tags/" + tagSon2.id + "/untag"); assert.equal(r.status, 404); ok("expert without chat access cannot untag");
  const tagSon = tags(son).find((t) => t.message_id === m3);
  r = await call(HASANI, "POST", "/bale-bot/doc-tags/" + tagSon.id + "/untag"); assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(tags(son).filter((t) => t.message_id === m3).length, 0); ok("untag of a for-other tag works for an expert with access to the target");
  // admin can tag for any customer
  r = await call(ADMIN, "POST", tagUrl(m4), { type: "birth_cert_p1", forCustomerId: other }); assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(idDocs(other).length, 1); ok("admin may file for any customer");
  // Hasani cannot untag a tag filed for a customer she cannot access
  const tagOther = tags(other)[0];
  r = await call(HASANI, "POST", "/bale-bot/doc-tags/" + tagOther.id + "/untag"); assert.equal(r.status, 403); assert.equal(tags(other).length, 1); ok("no untag of a tag on a customer outside the expert's scope");
  r = await call(HASANI, "GET", "/bale-bot/chats/" + chat + "/doc-tags"); assert.equal(r.body.tags[String(m4)].forCustomer.name, null, "name hidden when the viewer cannot access the target"); ok("other customer's name hidden from a viewer without access");
  assert.deepEqual([mother, son, son2, other].map(owner), owners0); ok("ownership still unchanged at the end");

  // ---- t1166 «سایر» (only when that branch is merged): works in the «دیگران» tab too
  if (fs.existsSync(path.resolve("src/lib/other-docs.ts"))) {
    const od = await import(path.resolve("src/lib/other-docs.ts"));
    const mO1 = msg({ kind: "photo", name: "o1.jpg", mime: "image/jpeg", buf: JPG() }), mO2 = msg({ kind: "photo", name: "o2.jpg", mime: "image/jpeg", buf: JPG() }), mO3 = msg({ kind: "photo", name: "o3.jpg", mime: "image/jpeg", buf: JPG() });
    r = await call(HASANI, "POST", tagUrl(mO1), { type: od.OTHER_DOC_KEY, forCustomerId: son }); assert.equal(r.status, 400, "title required"); ok("«سایر» for another customer still needs a title");
    r = await call(HASANI, "POST", tagUrl(mO1), { type: od.OTHER_DOC_KEY, title: "عکس چک", forCustomerId: son }); assert.equal(r.status, 200, JSON.stringify(r.body));
    r = await call(HASANI, "POST", tagUrl(mO2), { type: od.OTHER_DOC_KEY, title: "عکس سفته", forCustomerId: son }); assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.deepEqual(od.listOtherDocs(son).map((x) => x.title).sort(), ["عکس سفته", "عکس چک"].sort()); assert.equal(od.listOtherDocs(mother).length, 0); ok("two «سایر» with different titles land on the TARGET only");
    r = await call(HASANI, "GET", "/bale-bot/chats/" + chat + "/doc-tags"); assert.equal(r.body.tags[String(mO1)].label, "عکس چک"); assert.equal(r.body.tags[String(mO1)].forCustomer.id, son); ok("chat chip shows the custom title + the target");
    r = await call(HASANI, "POST", tagUrl(mO1), { type: od.OTHER_DOC_KEY, title: "عکس چک", forCustomerId: other }); assert.equal(r.status, 404); r = await call(HASANI, "POST", tagUrl(mO1), { type: od.OTHER_DOC_KEY, title: "x یکی", forCustomerId: son2 }); assert.equal(r.status, 409); assert.equal(r.body.error, "tagged_for_other"); ok("«سایر»: scope + no silent move between customers");
    r = await call(HASANI, "POST", tagUrl(mO3), { type: od.OTHER_DOC_KEY, title: "عکس کارت بانکی" }); assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(od.listOtherDocs(mother).length, 1); assert.equal(od.listOtherDocs(son).length, 2); ok("«سایر» for the chat's own customer unchanged");
    const tOther = tags(son).find((t) => t.message_id === mO2); r = await call(HASANI, "POST", "/bale-bot/doc-tags/" + tOther.id + "/untag"); assert.equal(r.status, 200); assert.equal(od.listOtherDocs(son).length, 1); ok("untag hides only that «سایر»");
  }
} finally { server.close(); }
console.log("t1171 docs-for-other fixture: " + pass + " passed");
fs.rmSync(dir, { recursive: true, force: true });
process.exit(0);
