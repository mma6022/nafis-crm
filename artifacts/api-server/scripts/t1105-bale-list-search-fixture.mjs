/**
 * t1105: Bale inbox list. (1) search is normalised (ی/ي, ک/ك, digits, ZWNJ), evaluated once over every entry and combined with the
 * status chip; (2) GET /bale-bot/chats adds counts.search ({all, unread, pending}) only when a search is active, so the UI can explain
 * an empty list («در «همه» N مورد پیدا شد») while the unfiltered counters stay non-zero.
 * Usage: T1105_FIXTURE_DB=/path/any-copy.db node scripts/run-bundled-fixture.mjs scripts/t1105-bale-list-search-fixture.mjs
 * Throwaway copy only (never the live database; refused). The copy's Bale chats are replaced by synthetic ones. No network, no Bale calls.
 */
import assert from "node:assert/strict";
import fs from "node:fs"; import os from "node:os"; import path from "node:path";
import { DatabaseSync } from "node:sqlite"; globalThis.__DatabaseSync = DatabaseSync;
const LIVE = "/var/lib/nafisvam/customers.db";
const src = process.env.T1105_FIXTURE_DB && path.resolve(process.env.T1105_FIXTURE_DB);
if (!src || !fs.existsSync(src)) { console.log("SKIP (set T1105_FIXTURE_DB to a throwaway DB copy)"); process.exit(0); }
if (fs.realpathSync(src) === LIVE) { console.error("Refusing to use the live database."); process.exit(2); }
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t1105-fx-")); const dbPath = path.join(dir, "customers.db"); fs.copyFileSync(src, dbPath);
process.env.CRM_DATABASE_PATH = dbPath; process.env.NODE_ENV = "production"; process.env.LOG_LEVEL = "warn";
process.env.BALE_BOT_WORKER = "0"; process.env.SAB_FEEDER = "0";
for (const k of Object.keys(process.env)) if (/IPPANEL|TELEGRAM|SMS|RELAY|BALE_/i.test(k) && k !== "BALE_BOT_WORKER") delete process.env[k];
process.env.AI_INTEGRATIONS_OPENAI_BASE_URL ||= "http://127.0.0.1:9"; process.env.AI_INTEGRATIONS_OPENAI_API_KEY ||= "fixture-placeholder";
process.env.SESSION_SECRET ||= `fixture-only-${Math.random().toString(36).slice(2)}-not-a-real-secret-0123456789`;
let passed = 0; const ok = async (n, fn) => { await fn(); passed++; console.log("ok -", n); };

const { crmDb, execute } = await import("../src/lib/crm-db.ts");
const { ensureBaleBotSchema, bbMasterOn } = await import("../src/lib/bale-bot.ts");
const { bbSearchNorm } = await import("../src/lib/bale-inbox-search.ts");
const { createBaleBotRouter } = await import("../src/routes/bale-bot.ts");
const { default: express } = await import("express");
const flag = (k, v) => execute("INSERT INTO call_queue_settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [k, v]);
ensureBaleBotSchema();
flag("flag.bale_bot", "1"); flag("flag.bale_contact_v1", "1");
const admin = crmDb.prepare("SELECT id FROM users WHERE role='admin' AND active=1 ORDER BY id LIMIT 1").get();
assert.ok(admin, "copy needs an active admin"); flag(`flag.bale_bot.user.${admin.id}`, "1");
let bot = crmDb.prepare("SELECT id FROM bale_bots WHERE user_id<>0 ORDER BY id LIMIT 1").get();
assert.ok(bot, "copy needs a Bale bot row");

// Synthetic inbox: 3 awaiting-number chats (one with a typed number), 3 linked chats (one customer saved with ARABIC ي/ك letters).
for (const t of ["bale_bot_messages", "bale_bot_chats"]) { try { crmDb.exec(`DELETE FROM ${t}`); } catch { /* absent */ } }
const cust = (name) => Number(crmDb.prepare("INSERT INTO customers(name,phone,created_at,status,verification_status,is_urgent,verification_version) VALUES(?,?,datetime('now'),'new','unverified',0,1)").run(name, `0900${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`).lastInsertRowid);
const cFaramarz = cust("فرامرز کاری"); const cArabic = cust("علي كريمي"); const cMaryam = cust("مریم رضایی");
let n = 0; const chat = (o) => Number(crmDb.prepare(`INSERT INTO bale_bot_chats(bot_id,chat_id,first_name,last_name,username,customer_id,unread,pending_typed_phone,last_at,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)`)
  .run(bot.id, `fx${++n}`, o.first ?? null, o.last ?? null, o.user ?? null, o.cust ?? null, o.unread ?? 0, o.typed ?? null, `2026-12-0${n}T10:00:00.000Z`, `2026-12-0${n}T10:00:00.000Z`).lastInsertRowid);
const pSara = chat({ first: "سارا", user: "sara_p", unread: 1 });
const pKamran = chat({ first: "كامران" }); // Arabic kaf in the stored profile name
const pNima = chat({ first: "نیما", typed: "09120000000" });
const lFara = chat({ first: "فرامرز کاری", cust: cFaramarz });
const lArab = chat({ first: "kari22", cust: cArabic });
const lMaryam = chat({ first: "مریم", cust: cMaryam, unread: 2 });

const app = express(); app.use((req, res, next) => { res.locals.authUser = { id: admin.id }; next(); }); app.use(createBaleBotRouter());
const srv = app.listen(0); const port = srv.address().port;
const list = async (o = {}) => { const r = await fetch(`http://127.0.0.1:${port}/bale-bot/chats?${new URLSearchParams(o)}`); assert.equal(r.status, 200); return r.json(); };
const ids = (j) => j.chats.map((c) => c.id).sort((a, b) => a - b);
const same = (j, want) => assert.deepEqual(ids(j), want.slice().sort((a, b) => a - b));

await ok("master flag on and admin sees the synthetic inbox", async () => { assert.ok(bbMasterOn()); const j = await list(); assert.equal(j.counts.all, 6); same(j, [pSara, pKamran, pNima, lFara, lArab, lMaryam]); });
await ok("no search: counters and each status chip agree with their lists; counts.search absent", async () => {
  const j = await list(); assert.equal(j.counts.unread, 2); assert.equal(j.counts.pending, 3); assert.equal(j.counts.unlinked, 3); assert.equal(j.counts.search, undefined);
  same(await list({ filter: "unread" }), [pSara, lMaryam]); same(await list({ filter: "pending" }), [pSara, pKamran, pNima]); same(await list({ filter: "unlinked" }), [pSara, pKamran, pNima]);
});
await ok("the reported case: a search that only a linked chat matches + «در انتظار شماره» = empty list under non-zero counters, and counts.search says where it is", async () => {
  const j = await list({ filter: "pending", q: "فرامرز" });
  assert.equal(j.chats.length, 0); assert.equal(j.counts.pending, 3); assert.equal(j.counts.all, 6);
  assert.deepEqual(j.counts.search, { all: 1, unread: 0, pending: 0 });
  same(await list({ filter: "all", q: "فرامرز" }), [lFara]);
});
await ok("search + unread chip, and counts.search is independent of the chip", async () => {
  const a = await list({ filter: "unread", q: "سارا" }); same(a, [pSara]); assert.deepEqual(a.counts.search, { all: 1, unread: 1, pending: 1 });
  const b = await list({ filter: "all", q: "سارا" }); assert.deepEqual(b.counts.search, a.counts.search);
  const c = await list({ filter: "unread", q: "فرامرز" }); assert.equal(c.chats.length, 0); assert.deepEqual(c.counts.search, { all: 1, unread: 0, pending: 0 });
});
await ok("Persian keyboard finds names stored with Arabic letters (ک/ك, ی/ي), both directions", async () => {
  same(await list({ q: "کامران" }), [pKamran]); same(await list({ q: "كامران" }), [pKamran]);
  same(await list({ q: "علی کریمی" }), [lArab]); same(await list({ q: "علي كريمي" }), [lArab]);
  same(await list({ filter: "pending", q: "کامران" }), [pKamran]);
});
await ok("username search still works (with and without @, any case); ZWNJ and extra spaces are ignored", async () => {
  same(await list({ q: "sara_p" }), [pSara]); same(await list({ q: "@SARA_P" }), [pSara]); same(await list({ q: "  فرامرز   کاری " }), [lFara]); same(await list({ q: "فرامرز\u200cکاری" }), [lFara]);
});
await ok("customer id still matches exactly, in Latin, Persian and Arabic-Indic digits", async () => {
  const latin = String(cMaryam); const fa = latin.replace(/\d/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[d]); const ar = latin.replace(/\d/g, (d) => "٠١٢٣٤٥٦٧٨٩"[d]);
  for (const q of [latin, fa, ar, `#${latin}`]) assert.ok(ids(await list({ q })).includes(lMaryam), `id ${q}`);
});
await ok("a search nobody matches: empty list, counts.search all zero, counters untouched", async () => {
  const j = await list({ q: "هیچکس" }); assert.equal(j.chats.length, 0); assert.deepEqual(j.counts.search, { all: 0, unread: 0, pending: 0 }); assert.equal(j.counts.all, 6);
});
await ok("bbSearchNorm: unit", () => {
  assert.equal(bbSearchNorm("  كاظمي\u200c  "), "کاظمی"); assert.equal(bbSearchNorm("١٢۳abc"), "123abc"); assert.equal(bbSearchNorm(null), ""); assert.equal(bbSearchNorm("A\u200fB"), "ab");
});
srv.close();
console.log(`t1105-bale-list-search: ${passed} passed, 0 failed`);
fs.rmSync(dir, { recursive: true, force: true }); process.exit(0);
