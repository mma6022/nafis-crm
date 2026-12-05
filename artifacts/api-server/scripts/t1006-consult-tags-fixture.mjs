// t1006 «برچسب‌های مشاوره» (backend, flag.consult_tags_v1 default OFF). Full middleware chain on a TEMP copy of a masked DB (never the live DB);
// Bale HTTP is mocked (no network, no real message). Usage:
//   T1006_FIXTURE_DB=/workspace/social-hub-send/run/sh.db NODE_ENV=production node scripts/run-bundled-fixture.mjs scripts/t1006-consult-tags-fixture.mjs
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";

globalThis.__DatabaseSync = DatabaseSync;
globalThis.fetch = async () => { throw new Error("no network in fixture"); };

const src = process.env.T1006_FIXTURE_DB || "/workspace/social-hub-send/run/sh.db";
if (!fs.existsSync(src)) { console.log("SKIP (missing T1006_FIXTURE_DB)"); process.exit(0); }
assert.notEqual(fs.realpathSync(src), "/var/lib/nafisvam/customers.db", "refusing live DB");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t1006-fx-"));
const dbPath = path.join(dir, "crm.db");
fs.copyFileSync(src, dbPath);
fs.chmodSync(dbPath, 0o600);
for (const k of Object.keys(process.env)) if (/IPPANEL|TELEGRAM|SMS|RELAY|BALE|OPENAI|DEEPSEEK|KAVENEGAR|VOIP|ISSABEL/i.test(k)) delete process.env[k];
const SECRET = `fixture-only-${crypto.randomBytes(8).toString("hex")}-not-a-real-secret-0123456789`;
const keyf = path.join(dir, "k"); fs.writeFileSync(keyf, crypto.randomBytes(32).toString("base64"), { mode: 0o600 });
Object.assign(process.env, {
  CRM_DATABASE_PATH: dbPath, NODE_ENV: "production", LOG_LEVEL: "warn", SESSION_SECRET: SECRET, SMS_DISABLED: "1",
  AI_INTEGRATIONS_OPENAI_BASE_URL: "http://127.0.0.1:9", AI_INTEGRATIONS_OPENAI_API_KEY: "fixture-placeholder",
});

let passed = 0, failed = 0;
const ok = async (name, fn) => {
  try { await fn(); passed++; console.log("ok -", name); }
  catch (e) { failed++; console.log("not ok -", name, "::", String(e?.message || e), "\n   ", String(e?.stack || "").split("\n").slice(1, 4).join(" | ")); }
};

let server;
try {
  const db = await import("../src/lib/crm-db.ts");
  const { queryRow, queryRows, execute } = db;
  const express = (await import("express")).default;
  const cookieParser = (await import("cookie-parser")).default;
  const { requireAuth } = await import("../src/lib/auth.ts");
  const { leadAnnotatorMask } = await import("../src/lib/lead-annotator-mask.ts");
  const { makeRegistrarWriteGuard } = await import("../src/lib/registrar-view.ts");
  const { expertLockdownGuard } = await import("../src/lib/expert-lockdown.ts");
  const { filesCarouselGuard } = await import("../src/lib/files-carousel.ts");
  const bale = await import("../src/lib/bale-bot.ts");
  const { sealBotToken, baleBotAad } = await import("../src/lib/bale-bot-crypto.ts");
  const router = (await import("../src/routes/index.ts")).default;

  const ENV = { BALE_BOT_KEY_FILE: keyf, BALE_BOT_FILES_DIR: path.join(dir, "files") };
  bale.setBaleBotEnv(() => ENV);
  const baleCalls = [];
  let safirBeh = "ok";
  bale.setBaleBotFetch(async (url, init) => {
    const u = String(url);
    if (u.startsWith("https://safir.bale.ai/")) {
      baleCalls.push({ who: "safir", method: "send_message" });
      if (safirBeh === "ok") return new Response(JSON.stringify({ message_id: "uuid-safir", error_data: null, cost: 2500 }), { headers: { "content-type": "application/json" } });
      return new Response(JSON.stringify({ message_id: null, error_data: [{ phone_number: "x", code: Number(safirBeh), description: "e" }] }), { headers: { "content-type": "application/json" } });
    }
    if (!u.includes("tapi.bale.ai")) throw new Error("unexpected network " + u);
    baleCalls.push({ who: u.includes("FAKE-SHARED") ? "shared" : u.includes("FAKE-OWN") ? "own" : "?", method: u.split("/").pop() });
    return new Response(JSON.stringify({ ok: true, result: { message_id: 9000 + baleCalls.length } }), { headers: { "content-type": "application/json" } });
  });

  const app = express();
  app.use(express.json({ limit: "2mb" }));
  app.use(cookieParser());
  app.use("/api", requireAuth, leadAnnotatorMask, makeRegistrarWriteGuard(() => db.crmDb), expertLockdownGuard, filesCarouselGuard, router);
  const sock = path.join(dir, "api.sock");
  server = app.listen(sock);
  await once(server, "listening");

  const call = (method, p, tok, body) => new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const rq = http.request({ socketPath: sock, path: "/api" + p, method, headers: { Cookie: `crm_session=${tok}`, ...(data ? { "Content-Type": "application/json", "Content-Length": data.length } : {}) } }, (r) => {
      let s = ""; r.on("data", (c) => (s += c));
      r.on("end", () => { let j = null; try { j = JSON.parse(s); } catch { j = s; } resolve({ status: r.statusCode, body: j }); });
    });
    rq.on("error", reject); if (data) rq.write(data); rq.end();
  });
  const session = (uid) => {
    const t = crypto.randomBytes(24).toString("base64url");
    const h = crypto.createHmac("sha256", SECRET).update(t).digest("hex"); const now = new Date();
    execute("INSERT INTO auth_sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)", [h, uid, new Date(+now + 864e5).toISOString(), now.toISOString()]);
    return t;
  };
  const flag = (k, v) => v == null ? execute("DELETE FROM call_queue_settings WHERE key=?", [k])
    : execute("INSERT INTO call_queue_settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [k, v]);
  const tableExists = (n) => !!queryRow("SELECT 1 x FROM sqlite_master WHERE type='table' AND name=?", [n]);
  const hash = (sql) => { try { return crypto.createHash("sha256").update(JSON.stringify(queryRows(sql))).digest("hex"); } catch { return "absent"; } };
  const guarded = ["team_sales_config", "notification_settings", "contracts", "loan_plans", "contract_templates", "users", "sales_teams", "sales_team_members", "customer_tag_catalog"]; // customer_tags is moved by the (pre-existing) merge itself, so only the catalog is compared
  const before = Object.fromEntries(guarded.map((t) => [t, hash(`SELECT * FROM ${t} ORDER BY rowid`)]));
  const customersBefore = hash("SELECT id,name,salesperson_id FROM customers ORDER BY id");

  const ADMIN = session(1), SM = session(5) /* sales_manager */, KAZEMI = session(8) /* sp 6, own bot */, U28 = session(28) /* sp 20, team 2 */, U29 = session(29);
  const cust = (sp, off = 0) => Number(queryRow("SELECT id FROM customers WHERE salesperson_id=? AND merged_into_customer_id IS NULL ORDER BY id DESC LIMIT 1 OFFSET ?", [sp, off])?.id);
  const cK1 = 2117, cK2 = 1983; // sp 6, both have a chat on Kazemi's own bot in the masked copy
  assert.equal(Number(queryRow("SELECT salesperson_id sp FROM customers WHERE id=?", [cK1]).sp), 6);
  assert.equal(Number(queryRow("SELECT salesperson_id sp FROM customers WHERE id=?", [cK2]).sp), 6);
  const cK3 = cust(6, 0); // sp 6, no Bale chat (checked below)
  const cOther = 54; // sp 3 (chat on Kazemi's bot, other owner) — not Kazemi's customer
  const cOwn20 = cust(20, 0), cTeam2 = cust(5, 0), cTeam1 = cust(6, 3);
  assert.ok(cOwn20 && cTeam2 && cK3 && cTeam1);
  assert.equal(queryRow("SELECT 1 x FROM bale_bot_chats WHERE customer_id=?", [cK3]), undefined, "cK3 must have no chat");

  flag("flag.expert_lockdown", "0"); flag("flag.multi_team_v1", "1"); flag("flag.bale_view_as_v1", "0"); flag("flag.bale_bot", "1");
  flag("flag.consult_tags_v1", null);
  flag("flag.sales_manager_console_v1", "0");
  const nameOfTag = "پرونده‌اش سریعه"; // ZWNJ

  /* ================= flag OFF (default) ================= */
  const chatsOff = await call("GET", "/bale-bot/chats", ADMIN);
  await ok("flag OFF: /me enabled:false; every other route 404; no table created", async () => {
    const me = await call("GET", "/consult-tags/me", ADMIN);
    assert.equal(me.status, 200); assert.equal(me.body.enabled, false); assert.equal(me.body.canManage, false);
    for (const [m, p, b] of [["GET", "/consult-tags"], ["POST", "/consult-tags", { label: "x" }], ["GET", `/consult-tags/customers/${cK1}`], ["PUT", `/consult-tags/customers/${cK1}`, { tagIds: [] }], ["GET", "/consult-tags/chats/5"], ["PUT", "/consult-tags/chats/5", { tagIds: [] }]]) {
      const r = await call(m, p, ADMIN, b); assert.equal(r.status, 404, `${m} ${p} -> ${r.status}`);
    }
    assert.equal((await call("POST", `/bale-bot/customers/${cK1}/consult-message`, ADMIN, { text: "x" })).status, 404);
    assert.equal(tableExists("consult_tags"), false); assert.equal(tableExists("customer_consult_tags"), false);
  });
  await ok("flag OFF: Bale inbox payload unchanged (no `tags` key anywhere, tag_ids ignored)", async () => {
    assert.equal(chatsOff.status, 200); assert.ok(chatsOff.body.chats.length > 10);
    assert.ok(chatsOff.body.chats.every((c) => !("tags" in c) && !("canEditTags" in c))); assert.equal("tags" in chatsOff.body.counts, false);
    const r = await call("GET", "/bale-bot/chats?tag_ids=1,2", ADMIN);
    assert.equal(r.body.chats.length, chatsOff.body.chats.length);
    assert.equal(tableExists("consult_tags"), false);
  });

  /* ================= flag ON ================= */
  flag("flag.consult_tags_v1", "1");
  let tFast, tQuick, tLater;
  await ok("flag ON: /me; schema created lazily (tables + columns as specified)", async () => {
    const me = await call("GET", "/consult-tags/me", SM); assert.equal(me.body.enabled, true); assert.equal(me.body.canManage, true);
    assert.equal((await call("GET", "/consult-tags/me", KAZEMI)).body.canManage, false);
    assert.equal((await call("GET", "/consult-tags", KAZEMI)).status, 200);
    const cols = (t) => queryRows(`PRAGMA table_info(${t})`).map((r) => r.name);
    for (const c of ["id", "label", "color", "active", "sort", "created_by", "created_at", "updated_at"]) assert.ok(cols("consult_tags").includes(c), c);
    for (const c of ["customer_id", "tag_id", "added_by", "added_at", "source"]) assert.ok(cols("customer_consult_tags").includes(c), c);
  });
  await ok("user 29 is never served", async () => { assert.equal((await call("GET", "/consult-tags", U29)).status === 200, false); });
  await ok("tag definitions: sales manager and admin create (free text, colour default / custom); experts cannot", async () => {
    let r = await call("POST", "/consult-tags", SM, { label: "  فوری " }); assert.equal(r.status, 201, JSON.stringify(r.body));
    tFast = r.body.tag; assert.equal(tFast.label, "فوری"); assert.match(tFast.color, /^#[0-9a-f]{6}$/); assert.equal(tFast.active, true);
    r = await call("POST", "/consult-tags", ADMIN, { label: nameOfTag, color: "#EF4444" }); assert.equal(r.status, 201, JSON.stringify(r.body));
    tQuick = r.body.tag; assert.equal(tQuick.label, nameOfTag); assert.equal(tQuick.color, "#ef4444"); assert.ok(tQuick.sort > tFast.sort);
    r = await call("POST", "/consult-tags", SM, { label: "بعداً تماس بگیریم", sort: 5 }); assert.equal(r.status, 201); tLater = r.body.tag;
    for (const tok of [KAZEMI, U28]) assert.equal((await call("POST", "/consult-tags", tok, { label: "هکی" })).status, 403);
    assert.equal((await call("PATCH", `/consult-tags/${tFast.id}`, KAZEMI, { label: "x" })).status, 403);
    assert.equal((await call("DELETE", `/consult-tags/${tFast.id}`, KAZEMI)).status, 403);
    assert.equal((await call("POST", "/consult-tags/reorder", KAZEMI, { ids: [tFast.id] })).status, 403);
    const row = queryRow("SELECT created_by FROM consult_tags WHERE id=?", [tFast.id]); assert.equal(row.created_by, 5);
  });
  await ok("validation: blank / too long label, bad colour, duplicates (space vs ZWNJ, Arabic ي/ك, case)", async () => {
    assert.equal((await call("POST", "/consult-tags", SM, { label: "   " })).status, 400);
    assert.equal((await call("POST", "/consult-tags", SM, { label: "ا".repeat(41) })).status, 400);
    assert.equal((await call("POST", "/consult-tags", SM, { label: "x", color: "red" })).status, 400);
    assert.equal((await call("POST", "/consult-tags", SM, { label: "پرونده اش سریعه" })).status, 409);
    assert.equal((await call("POST", "/consult-tags", SM, { label: "فوري" })).status, 409);
    assert.equal((await call("POST", "/consult-tags", SM, { label: "ﻓﻮری" })).status, 409, "NFKC presentation form");
    assert.equal((await call("PATCH", `/consult-tags/${tLater.id}`, SM, { label: "فوری" })).status, 409);
    assert.equal((await call("PATCH", `/consult-tags/999999`, SM, { label: "z" })).status, 404);
  });
  await ok("list: any staff sees ACTIVE tags ordered by sort; inactive + usage only for the manager", async () => {
    let r = await call("GET", "/consult-tags", KAZEMI); assert.deepEqual(r.body.tags.map((t) => t.id), [tLater.id, tFast.id, tQuick.id]); assert.equal(r.body.canManage, false);
    assert.equal(r.body.tags[0].usage, undefined);
    assert.equal((await call("GET", "/consult-tags?includeInactive=1", KAZEMI)).status, 403);
    r = await call("PATCH", `/consult-tags/${tLater.id}`, SM, { active: false, color: "#0ea5e9" }); assert.equal(r.status, 200); assert.equal(r.body.tag.active, false);
    r = await call("GET", "/consult-tags", KAZEMI); assert.deepEqual(r.body.tags.map((t) => t.id), [tFast.id, tQuick.id]);
    r = await call("GET", "/consult-tags?includeInactive=1", SM); assert.equal(r.body.tags.length, 3); assert.equal(r.body.tags[0].usage, 0);
    r = await call("POST", "/consult-tags/reorder", SM, { ids: [tQuick.id, tFast.id, tLater.id] }); assert.deepEqual(r.body.tags.map((t) => t.id), [tQuick.id, tFast.id, tLater.id]);
    r = await call("GET", "/consult-tags", KAZEMI); assert.deepEqual(r.body.tags.map((t) => t.id), [tQuick.id, tFast.id]);
    await call("POST", "/consult-tags/reorder", SM, { ids: [tFast.id, tQuick.id, tLater.id] });
  });

  await ok("expert tags own customers: add / replace / remove, added_by + source='consult'; GET shows them", async () => {
    let r = await call("PUT", `/consult-tags/customers/${cK1}`, KAZEMI, { tagIds: [tFast.id, tQuick.id] });
    assert.equal(r.status, 200, JSON.stringify(r.body)); assert.deepEqual(r.body.tags.map((t) => t.id), [tFast.id, tQuick.id]);
    const l = queryRow("SELECT added_by, source, added_at FROM customer_consult_tags WHERE customer_id=? AND tag_id=?", [cK1, tFast.id]);
    assert.equal(l.added_by, 8); assert.equal(l.source, "consult"); assert.ok(l.added_at);
    r = await call("PUT", `/consult-tags/customers/${cK1}`, KAZEMI, { tagIds: [tFast.id] }); assert.deepEqual(r.body.tags.map((t) => t.id), [tFast.id]);
    r = await call("POST", `/consult-tags/customers/${cK1}/tags`, KAZEMI, { tagId: tQuick.id }); assert.deepEqual(r.body.tags.map((t) => t.id), [tFast.id, tQuick.id]);
    r = await call("POST", `/consult-tags/customers/${cK1}/tags`, KAZEMI, { tagId: tQuick.id }); assert.equal(r.status, 200); assert.equal(r.body.tags.length, 2, "idempotent");
    r = await call("DELETE", `/consult-tags/customers/${cK1}/tags/${tQuick.id}`, KAZEMI); assert.deepEqual(r.body.tags.map((t) => t.id), [tFast.id]);
    r = await call("GET", `/consult-tags/customers/${cK1}`, KAZEMI); assert.equal(r.body.canEdit, true); assert.equal(r.body.tags.length, 1);
    assert.equal((await call("PUT", `/consult-tags/customers/${cK1}`, KAZEMI, { tagIds: [tFast.id, tFast.id, tQuick.id] })).status, 200, "duplicates collapse");
    assert.equal((await call("PUT", `/consult-tags/customers/${cK1}`, KAZEMI, { tagIds: [tLater.id] })).status, 400, "inactive tag cannot be added");
    assert.equal((await call("PUT", `/consult-tags/customers/${cK1}`, KAZEMI, { tagIds: [999999] })).status, 400);
    assert.equal((await call("PUT", `/consult-tags/customers/${cK1}`, KAZEMI, { tagIds: ["x"] })).status, 400);
    assert.equal((await call("PUT", `/consult-tags/customers/${cK1}`, KAZEMI, {})).status, 400);
    assert.equal((await call("PUT", `/consult-tags/customers/999999999`, KAZEMI, { tagIds: [] })).status, 404);
  });
  await ok("an expert cannot tag another expert's customer (404/403) and cannot read its tags", async () => {
    for (const r of [await call("PUT", `/consult-tags/customers/${cOther}`, KAZEMI, { tagIds: [tFast.id] }), await call("POST", `/consult-tags/customers/${cOther}/tags`, KAZEMI, { tagId: tFast.id }),
      await call("DELETE", `/consult-tags/customers/${cOther}/tags/${tFast.id}`, KAZEMI)]) assert.ok([403, 404].includes(r.status), String(r.status));
    assert.ok([403, 404].includes((await call("GET", `/consult-tags/customers/${cOther}`, KAZEMI)).status));
    assert.equal(queryRow("SELECT 1 x FROM customer_consult_tags WHERE customer_id=?", [cOther]), undefined);
    assert.equal((await call("PUT", `/consult-tags/customers/${cOther}`, SM, { tagIds: [tFast.id] })).status, 200, "sales manager can tag anyone");
    await call("PUT", `/consult-tags/customers/${cOther}`, SM, { tagIds: [] });
  });

  /* ---- FSD-36 write scope ---- */
  const setPolicy = async (p) => {
    const st = await call("GET", "/sales-admin/state", ADMIN); assert.equal(st.status, 200);
    const d = structuredClone(st.body.docs.access); d.policies.e20 = p;
    let r = await call("PUT", "/sales-admin/drafts/access", ADMIN, { doc: d, baseVersion: st.body.meta.access.version, changes: 1 }); assert.equal(r.status, 200, JSON.stringify(r.body));
    r = await call("POST", "/sales-admin/apply", ADMIN, { sections: ["access"] }); assert.equal(r.status, 200, JSON.stringify(r.body));
  };
  const denied = (r) => [403, 404].includes(r.status);
  flag("flag.sales_manager_console_v1", "1"); flag("flag.sales_admin_merge_v12", "1");
  await ok("write scope: view=team + no write key (missing = own): own customer taggable, teammate readable but write refused", async () => {
    const st = await call("GET", "/sales-admin/state", ADMIN);
    const d = structuredClone(st.body.docs.access); d.policies.e20 = { customers: "team", loan_files: "team" };
    execute("UPDATE smc_settings SET payload_json=? WHERE section='access'", [JSON.stringify(d)]);
    assert.equal((await call("PUT", `/consult-tags/customers/${cOwn20}`, U28, { tagIds: [tFast.id] })).status, 200);
    assert.ok(denied(await call("PUT", `/consult-tags/customers/${cTeam2}`, U28, { tagIds: [tFast.id] })));
    assert.ok(denied(await call("POST", `/consult-tags/customers/${cTeam2}/tags`, U28, { tagId: tFast.id })));
    const g = await call("GET", `/consult-tags/customers/${cTeam2}`, U28); assert.equal(g.status, 200); assert.equal(g.body.canEdit, false);
    assert.ok(denied(await call("PUT", `/consult-tags/customers/${cTeam1}`, U28, { tagIds: [tFast.id] })));
    assert.ok(denied(await call("GET", `/consult-tags/customers/${cTeam1}`, U28)));
  });
  await ok("write scope: write=team lets her tag a teammate's customer; other teams stay closed", async () => {
    await setPolicy({ customers: "team", loan_files: "team", customers_write: "team", loan_files_write: "team" });
    assert.equal((await call("PUT", `/consult-tags/customers/${cTeam2}`, U28, { tagIds: [tQuick.id] })).status, 200);
    assert.equal(Number(queryRow("SELECT salesperson_id sp FROM customers WHERE id=?", [cTeam2]).sp), 5, "owner unchanged");
    assert.ok(denied(await call("PUT", `/consult-tags/customers/${cTeam1}`, U28, { tagIds: [tQuick.id] })));
    assert.equal((await call("DELETE", `/consult-tags/customers/${cTeam2}/tags/${tQuick.id}`, U28)).status, 200);
  });
  await ok("write scope: write=none («فقط مشاهده») closes even her own customers", async () => {
    await setPolicy({ customers: "team", loan_files: "team", customers_write: "none", loan_files_write: "own" });
    assert.ok(denied(await call("PUT", `/consult-tags/customers/${cOwn20}`, U28, { tagIds: [] })));
    assert.ok(denied(await call("DELETE", `/consult-tags/customers/${cOwn20}/tags/${tFast.id}`, U28)));
    assert.equal((await call("GET", `/consult-tags/customers/${cOwn20}`, U28)).body.canEdit, false);
    assert.equal((await call("POST", `/bale-bot/customers/${cOwn20}/consult-message`, U28, { text: "x" })).status === 200, false);
    assert.equal(queryRow("SELECT COUNT(*) n FROM customer_consult_tags WHERE customer_id=? AND tag_id=?", [cOwn20, tFast.id]).n, 1, "link untouched");
    await setPolicy({ customers: "own", loan_files: "own" });
    await call("PUT", `/consult-tags/customers/${cOwn20}`, ADMIN, { tagIds: [] });
  });
  flag("flag.sales_manager_console_v1", "0");

  /* ---- Bale inbox ---- */
  const idsOf = (r) => r.body.chats.map((c) => c.id);
  const chatOf = (cid, botUser = 8) => queryRow("SELECT c.id FROM bale_bot_chats c JOIN bale_bots b ON b.id=c.bot_id WHERE c.customer_id=? AND b.user_id=?", [cid, botUser])?.id;
  const chatOther = chatOf(cOther); // on Kazemi's own bot, customer owned by sp 3
  const chatForeign = queryRow("SELECT c.id FROM bale_bot_chats c JOIN bale_bots b ON b.id=c.bot_id WHERE c.customer_id=89 AND b.user_id<>8")?.id;
  await ok("inbox tagging: expert can tag a chat she can see whose customer isn't hers; the customer-page write stays refused", async () => {
    assert.ok(chatOther, "cOther must have a chat on Kazemi's bot");
    const seen = await call("GET", "/bale-bot/chats", KAZEMI);
    assert.ok(idsOf(seen).includes(chatOther), "she can see this conversation in the inbox");
    const row = seen.body.chats.find((c) => c.id === chatOther);
    assert.equal(row.canEditTags, true);
    let r = await call("GET", `/consult-tags/chats/${chatOther}`, KAZEMI);
    assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.customerId, cOther); assert.equal(r.body.via, "inbox"); assert.equal(r.body.canEdit, true);
    r = await call("PUT", `/consult-tags/chats/${chatOther}`, KAZEMI, { tagIds: [tFast.id] });
    assert.equal(r.status, 200, JSON.stringify(r.body)); assert.deepEqual(r.body.tags.map((t) => t.id), [tFast.id]);
    const l = queryRow("SELECT added_by, source FROM customer_consult_tags WHERE customer_id=? AND tag_id=?", [cOther, tFast.id]);
    assert.equal(l.added_by, 8); assert.equal(l.source, "consult");
    r = await call("POST", `/consult-tags/chats/${chatOther}/tags`, KAZEMI, { tagId: tQuick.id });
    assert.equal(r.status, 200); assert.deepEqual(r.body.tags.map((t) => t.id), [tFast.id, tQuick.id]);
    r = await call("DELETE", `/consult-tags/chats/${chatOther}/tags/${tQuick.id}`, KAZEMI);
    assert.equal(r.status, 200); assert.deepEqual(r.body.tags.map((t) => t.id), [tFast.id]);
    assert.ok(denied(await call("PUT", `/consult-tags/customers/${cOther}`, KAZEMI, { tagIds: [] })));
    assert.ok(denied(await call("POST", `/consult-tags/customers/${cOther}/tags`, KAZEMI, { tagId: tQuick.id })));
    assert.ok(denied(await call("DELETE", `/consult-tags/customers/${cOther}/tags/${tFast.id}`, KAZEMI)));
    assert.equal(queryRow("SELECT COUNT(*) n FROM customer_consult_tags WHERE customer_id=? AND tag_id=?", [cOther, tFast.id]).n, 1, "inbox tag kept; customer-page delete refused");
    await call("DELETE", `/consult-tags/chats/${chatOther}/tags/${tFast.id}`, KAZEMI);
  });
  await ok("inbox tagging: a chat she cannot see is 404 and nothing is written", async () => {
    assert.ok(chatForeign, "customer 89 must have a chat on another expert's bot");
    const seen = await call("GET", "/bale-bot/chats", KAZEMI);
    assert.ok(!idsOf(seen).includes(chatForeign), "this conversation is not in her inbox");
    const before = queryRow("SELECT COUNT(*) n FROM customer_consult_tags WHERE customer_id=89").n;
    for (const [m, pth, b] of [["GET", `/consult-tags/chats/${chatForeign}`], ["PUT", `/consult-tags/chats/${chatForeign}`, { tagIds: [tFast.id] }], ["POST", `/consult-tags/chats/${chatForeign}/tags`, { tagId: tFast.id }], ["DELETE", `/consult-tags/chats/${chatForeign}/tags/${tFast.id}`]]) {
      const r = await call(m, pth, KAZEMI, b); assert.equal(r.status, 404, `${m} ${pth} -> ${r.status}`);
    }
    assert.equal(queryRow("SELECT COUNT(*) n FROM customer_consult_tags WHERE customer_id=89").n, before);
    assert.equal((await call("GET", `/consult-tags/chats/${chatForeign}`, ADMIN)).status, 200, "admin can see it");
  });
  await ok("inbox tagging: unlinked chat 404 not_linked; missing chat 404; user 29 refused; no other write granted", async () => {
    const unlinked = queryRow("SELECT c.id FROM bale_bot_chats c JOIN bale_bots b ON b.id=c.bot_id WHERE c.customer_id IS NULL AND b.user_id=8 LIMIT 1")?.id;
    assert.ok(unlinked);
    let r = await call("PUT", `/consult-tags/chats/${unlinked}`, KAZEMI, { tagIds: [tFast.id] });
    assert.equal(r.status, 404); assert.equal(r.body.error, "not_linked");
    assert.equal((await call("GET", "/consult-tags/chats/999999999", KAZEMI)).status, 404);
    const r29 = await call("PUT", `/consult-tags/chats/${chatOther}`, U29, { tagIds: [tFast.id] }); assert.ok([401, 403, 404].includes(r29.status), String(r29.status)); assert.notEqual(r29.status, 200);
    assert.ok(denied(await call("PATCH", `/customers/${cOther}`, KAZEMI, { description: "t1008 must not widen" })));
  });
  await ok("Bale inbox: tags on each conversation (id/label/color), tag_ids filter any / all / none, combined with unread", async () => {
    assert.equal((await call("PUT", `/consult-tags/customers/${cK1}`, SM, { tagIds: [tFast.id, tQuick.id] })).status, 200);
    assert.equal((await call("PUT", `/consult-tags/customers/${cK2}`, SM, { tagIds: [tFast.id] })).status, 200);
    const full = await call("GET", "/bale-bot/chats", ADMIN); assert.equal(full.status, 200);
    assert.equal(full.body.chats.length, chatsOff.body.chats.length, "no filter: same list as flag OFF");
    const c1 = full.body.chats.find((c) => c.id === chatOf(cK1)); assert.deepEqual(c1.tags.map((t) => t.label), ["فوری", nameOfTag]);
    assert.deepEqual(Object.keys(c1.tags[0]).sort(), ["color", "id", "label"]);
    assert.ok(full.body.chats.filter((c) => !c.customer || c.customer.id == null).every((c) => Array.isArray(c.tags) && c.tags.length === 0));
    let r = await call("GET", `/bale-bot/chats?tag_ids=${tFast.id}`, ADMIN); assert.deepEqual(new Set(idsOf(r)), new Set([chatOf(cK1), chatOf(cK2)]));
    r = await call("GET", `/bale-bot/chats?tag_ids=${tQuick.id}`, ADMIN); assert.deepEqual(idsOf(r), [chatOf(cK1)]);
    r = await call("GET", `/bale-bot/chats?tag_ids=${tFast.id},${tQuick.id}`, ADMIN); assert.equal(idsOf(r).length, 2, "any");
    r = await call("GET", `/bale-bot/chats?tag_ids=${tFast.id},${tQuick.id}&tag_mode=all`, ADMIN); assert.deepEqual(idsOf(r), [chatOf(cK1)]);
    r = await call("GET", "/bale-bot/chats?tag_ids=none", ADMIN); assert.equal(idsOf(r).length, full.body.chats.length - 2);
    assert.ok(r.body.chats.every((c) => c.tags.length === 0));
    assert.equal((await call("GET", "/bale-bot/chats?tag_ids=abc", ADMIN)).status, 400);
    assert.equal((await call("GET", "/bale-bot/chats?tag_ids=1;drop", ADMIN)).status, 400);
    // combine with unread: make one tagged chat unread
    execute("UPDATE bale_bot_chats SET unread=2 WHERE id=?", [chatOf(cK2)]);
    r = await call("GET", `/bale-bot/chats?filter=unread&tag_ids=${tFast.id}`, ADMIN); assert.deepEqual(idsOf(r), [chatOf(cK2)]);
    r = await call("GET", `/bale-bot/chats?filter=unread&tag_ids=${tQuick.id}`, ADMIN); assert.deepEqual(idsOf(r), []);
    r = await call("GET", `/bale-bot/chats?filter=all&tag_ids=${tFast.id}`, ADMIN); assert.equal(idsOf(r).length, 2);
    const cnt = r.body.counts; assert.equal(cnt.tags.byTag[tFast.id], 2); assert.equal(cnt.tags.byTag[tQuick.id], 1); assert.equal(cnt.tags.unreadByTag[tFast.id], 1);
    assert.equal(cnt.tags.untagged, full.body.chats.length - 2); assert.equal(cnt.all, full.body.counts.all, "counts.all unaffected by the tag filter");
    // search box still combines
    const nm = (full.body.chats.find((c) => c.id === chatOf(cK1)).name || "").slice(0, 2);
    if (nm) { r = await call("GET", `/bale-bot/chats?tag_ids=${tFast.id}&q=${encodeURIComponent(nm)}`, ADMIN); assert.ok(idsOf(r).includes(chatOf(cK1))); }
    execute("UPDATE bale_bot_chats SET unread=0 WHERE id=?", [chatOf(cK2)]);
  });
  await ok("Bale inbox: an expert (own view) filters inside her own scope only; other experts' conversations never appear", async () => {
    const all = await call("GET", "/bale-bot/chats", KAZEMI); assert.equal(all.status, 200);
    const r = await call("GET", `/bale-bot/chats?tag_ids=${tFast.id}`, KAZEMI); assert.deepEqual(new Set(idsOf(r)), new Set([chatOf(cK1), chatOf(cK2)]));
    assert.ok(idsOf(r).every((id) => idsOf(all).includes(id)));
    execute("INSERT INTO customer_consult_tags(customer_id,tag_id,added_by,added_at,source) VALUES(?,?,1,?,'consult')", [89, tFast.id, new Date().toISOString()]); // chat on another expert's bot (user 3)
    const r2 = await call("GET", `/bale-bot/chats?tag_ids=${tFast.id}`, KAZEMI); assert.equal(idsOf(r2).length, 2, "customer 89's conversation is not hers");
    const r3 = await call("GET", `/bale-bot/chats?tag_ids=${tFast.id}`, ADMIN); assert.equal(idsOf(r3).length, 3);
    execute("DELETE FROM customer_consult_tags WHERE customer_id=89");
  });
  await ok("Bale inbox: single conversation + customer «بله» tab carry tags; inactive tags drop out of the payload and the filter", async () => {
    const one = await call("GET", `/bale-bot/chats/${chatOf(cK1)}`, KAZEMI); assert.equal(one.body.chat.tags.length, 2);
    const tab = await call("GET", `/bale-bot/customers/${cK1}`, KAZEMI); assert.ok(tab.body.chats.every((c) => Array.isArray(c.tags)));
    await call("PATCH", `/consult-tags/${tQuick.id}`, SM, { active: false });
    const one2 = await call("GET", `/bale-bot/chats/${chatOf(cK1)}`, KAZEMI); assert.deepEqual(one2.body.chat.tags.map((t) => t.id), [tFast.id]);
    assert.deepEqual(idsOf(await call("GET", `/bale-bot/chats?tag_ids=${tQuick.id}`, ADMIN)), []);
    assert.equal(queryRow("SELECT COUNT(*) n FROM customer_consult_tags WHERE tag_id=?", [tQuick.id]).n, 1, "history kept");
    // an inactive link can still be removed by the owner of the customer; replace-set leaves inactive links alone
    assert.equal((await call("PUT", `/consult-tags/customers/${cK1}`, KAZEMI, { tagIds: [tFast.id] })).status, 200);
    assert.equal(queryRow("SELECT COUNT(*) n FROM customer_consult_tags WHERE tag_id=?", [tQuick.id]).n, 1);
    assert.equal((await call("DELETE", `/consult-tags/customers/${cK1}/tags/${tQuick.id}`, KAZEMI)).status, 200);
    assert.equal(queryRow("SELECT COUNT(*) n FROM customer_consult_tags WHERE tag_id=?", [tQuick.id]).n, 0);
  });
  await ok("delete: used tag is deactivated (links kept), unused tag is removed", async () => {
    let r = await call("DELETE", `/consult-tags/${tFast.id}`, SM); assert.equal(r.status, 200); assert.equal(r.body.deactivated, true); assert.ok(r.body.usage >= 2);
    assert.equal(queryRow("SELECT active a FROM consult_tags WHERE id=?", [tFast.id]).a, 0);
    await call("PATCH", `/consult-tags/${tFast.id}`, SM, { active: true });
    r = await call("DELETE", `/consult-tags/${tLater.id}`, SM); assert.equal(r.body.deleted, true);
    assert.equal(queryRow("SELECT 1 x FROM consult_tags WHERE id=?", [tLater.id]), undefined);
    assert.throws(() => execute("DELETE FROM consult_tags WHERE id=?", [tFast.id]), /FOREIGN KEY/i, "RESTRICT while linked");
  });

  /* ---- send after consult: existing Bale queue, mocked HTTP ---- */
  const seal = (userId, tok) => { const b = queryRow("SELECT id FROM bale_bots WHERE user_id=?", [userId]); const s = sealBotToken(ENV, tok, baleBotAad(b.id, userId)); execute("UPDATE bale_bots SET token_ct=?, token_key_id=?, status='on' WHERE id=?", [s.value, s.keyId, b.id]); return b.id; };
  seal(0, "FAKE-SHARED"); seal(8, "FAKE-OWN");
  execute("DELETE FROM call_queue_settings WHERE key LIKE 'bale_bot.no_send%'");
  const waitSent = async (id) => { for (let i = 0; i < 100; i++) { const m = queryRow("SELECT status,error_code FROM bale_bot_messages WHERE id=?", [id]); if (m.status !== "sending") return m; await new Promise((r) => setTimeout(r, 20)); } return queryRow("SELECT status FROM bale_bot_messages WHERE id=?", [id]); };
  const TXT = "سلام، این یک پیام آزمایشی fixture است (mock).";
  await ok("send after consult (shared route OFF): queued through the normal Bale queue, author = the expert, leaves from her own bot (mock)", async () => {
    flag("flag.bale_send_via_shared_v1", null); baleCalls.length = 0;
    const r = await call("POST", `/bale-bot/customers/${cK1}/consult-message`, KAZEMI, { text: TXT }); assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.chatId, chatOf(cK1));
    const row = queryRow("SELECT * FROM bale_bot_messages WHERE id=?", [r.body.message.id]); assert.equal(row.dir, "out"); assert.equal(row.author_user_id, 8); assert.equal(row.text, TXT);
    const m = await waitSent(row.id); assert.equal(m.status, "sent", JSON.stringify(m)); assert.deepEqual(baleCalls.map((c) => c.who), ["own"]);
  });
  await ok("send after consult (flag.bale_send_via_shared_v1 ON): leaves from the shared Nafis Vam bot (mock)", async () => {
    flag("flag.bale_send_via_shared_v1", "1"); baleCalls.length = 0;
    const r = await call("POST", `/bale-bot/customers/${cK2}/consult-message`, KAZEMI, { text: TXT }); assert.equal(r.status, 200, JSON.stringify(r.body));
    const m = await waitSent(r.body.message.id); assert.equal(m.status, "sent"); assert.deepEqual(baleCalls.map((c) => c.who), ["shared"]);
    assert.match(queryRow("SELECT detail FROM bale_bot_log WHERE action='send' AND outcome='sent' ORDER BY id DESC LIMIT 1").detail, /"via":"shared"/);
  });
  await ok("send after consult: prefers the customer's shared-bot conversation when she has one", async () => {
    const sharedBot = queryRow("SELECT id FROM bale_bots WHERE user_id=0").id;
    const sid = execute("INSERT INTO bale_bot_chats(bot_id,chat_id,customer_id,unread,created_at,last_at) VALUES(?,?,?,0,?,?)", [sharedBot, "fixture-shared-1", cK1, new Date().toISOString(), "2020-01-01T00:00:00Z"]);
    const r = await call("POST", `/bale-bot/customers/${cK1}/consult-message`, KAZEMI, { text: TXT });
    // Kazemi (sp 6) owns cK1 → she is the assigned expert of the shared-bot conversation too
    assert.equal(r.status, 200, JSON.stringify(r.body)); assert.equal(r.body.chatId, sid);
    await waitSent(r.body.message.id);
    execute("DELETE FROM bale_bot_messages WHERE chat_row=?", [sid]); execute("DELETE FROM bale_bot_chats WHERE id=?", [sid]);
  });
  await ok("send after consult: guards — no conversation 404 no_chat, empty / huge text 400, not-her customer refused, bad id 404, write scope enforced", async () => {
    const n0 = queryRow("SELECT COUNT(*) n FROM bale_bot_messages").n;
    let r = await call("POST", `/bale-bot/customers/${cK3}/consult-message`, KAZEMI, { text: TXT }); assert.equal(r.status, 404); assert.equal(r.body.error, "no_chat");
    assert.equal((await call("POST", `/bale-bot/customers/${cK1}/consult-message`, KAZEMI, { text: "  " })).status, 400);
    assert.equal((await call("POST", `/bale-bot/customers/${cK1}/consult-message`, KAZEMI, { text: "ا".repeat(5000) })).status, 400);
    assert.ok(denied(await call("POST", `/bale-bot/customers/${cOther}/consult-message`, KAZEMI, { text: TXT })));
    assert.equal((await call("POST", `/bale-bot/customers/999999999/consult-message`, KAZEMI, { text: TXT })).status, 404);
    assert.equal(queryRow("SELECT COUNT(*) n FROM bale_bot_messages").n, n0, "nothing queued by any refused call");
  });

  /* ---- customer merge keeps the tags ---- */

  await ok("ready templates: channel bale|sms|both; sms hides bale-only and uses body_sms; default both", async () => {
    const { ensureSocialHubSchema, shCreateMessage, shUpdateMessage } = await import("../src/lib/social-hub.ts");
    ensureSocialHubSchema();
    flag("flag.bale_sh_messages_v1", "1");
    const adminUser = { id: 1, role: "admin", active: true, username: "admin", permissions: ["customers.view"] };
    const both = shCreateMessage(adminUser, { title: "هر دو", body: "متن بله هر دو", channel: "both", bodySms: "متن پیامک بدون ارجاع به گفتگو", kind: "free" });
    const onlyBale = shCreateMessage(adminUser, { title: "فقط بله", body: "در همین گفتگو بفرستید", channel: "bale", kind: "free" });
    const onlySms = shCreateMessage(adminUser, { title: "فقط پیامک", body: "متن بله پنهان", bodySms: "سلام پیامکی", channel: "sms", kind: "free" });
    assert.equal(both.channel, "both"); assert.equal(both.bodySms, "متن پیامک بدون ارجاع به گفتگو");
    let r = await call("GET", "/consult-tags/templates?channel=bale", KAZEMI);
    assert.equal(r.status, 200, JSON.stringify(r.body));
    const titles = (x) => x.body.items.map((i) => i.title);
    assert.ok(titles(r).includes("هر دو")); assert.ok(titles(r).includes("فقط بله")); assert.ok(!titles(r).includes("فقط پیامک"));
    r = await call("GET", "/consult-tags/templates?channel=sms", KAZEMI);
    assert.ok(titles(r).includes("هر دو")); assert.ok(titles(r).includes("فقط پیامک")); assert.ok(!titles(r).includes("فقط بله"));
    assert.equal(r.body.hiddenBaleOnly >= 1, true);
    const bothItem = r.body.items.find((i) => i.title === "هر دو");
    assert.equal(bothItem.body, "متن پیامک بدون ارجاع به گفتگو");
    const smsItem = r.body.items.find((i) => i.title === "فقط پیامک");
    assert.equal(smsItem.body, "سلام پیامکی");
    shUpdateMessage(adminUser, onlyBale.id, { title: onlyBale.title, body: onlyBale.body, kind: "free", channel: "both" });
  });

  await ok("send after consult, no Bale chat: Safir (mocked) when paid flag+key are on; Persian reason + retryable on failure; no IPPanel", async () => {
    const { savePaidKey, paidRouteAvailable } = bale;
    execute("UPDATE bale_bots SET bot_user_id='111222333' WHERE user_id=0");
    savePaidKey("FAKE-SAFIR-KEY-fixture", 1);
    flag("flag.bale_business_paid_send_v1", "1");
    flag("flag.bale_send_via_shared_v1", "1");
    assert.equal(paidRouteAvailable(), true);
    // give cK3 a synthetic mobile unused elsewhere
    const P = "09129" + String(Math.floor(Math.random() * 1e6)).padStart(6, "0");
    execute("UPDATE customers SET phone=? WHERE id=?", [P, cK3]);
    baleCalls.length = 0; safirBeh = "ok";
    let r = await call("POST", `/bale-bot/customers/${cK3}/consult-message`, KAZEMI, { text: TXT });
    assert.equal(r.status, 200, JSON.stringify(r.body));
    assert.equal(r.body.channel, "sms");
    assert.equal(r.body.message.status, "sent");
    assert.deepEqual(baleCalls.map((c) => c.who), ["safir"]);
    const last = queryRow("SELECT consult_send_channel ch, consult_send_status st FROM consultation_forms WHERE customer_id=? ORDER BY id DESC LIMIT 1", [cK3]);
    // may be absent if this customer has no consultation form — that's fine
    baleCalls.length = 0; safirBeh = "17";
    r = await call("POST", `/bale-bot/customers/${cK3}/consult-message`, KAZEMI, { text: TXT });
    assert.equal(r.status, 409, JSON.stringify(r.body));
    assert.match(String(r.body.message || ""), /بله/);
    assert.equal(r.body.error, "not_bale_user");
    safirBeh = "ok";
    flag("flag.bale_business_paid_send_v1", null);
  });

  await ok("customer merge (real mergeCustomerRecords on the scratch DB): tags of the merged-away customer move to the survivor, no duplicates", async () => {
    const { mergeCustomerRecords } = await import("../src/lib/customer-merge.ts");
    const pick = (excl) => queryRows("SELECT id, salesperson_id FROM customers WHERE merged_into_customer_id IS NULL AND salesperson_id IS NOT NULL AND id NOT IN (SELECT customer_id FROM customer_consult_tags) AND id<>? ORDER BY id DESC LIMIT 2", [excl]);
    const [a, b] = pick(0); const src = a.id, dst = b.id;
    execute("INSERT INTO customer_consult_tags(customer_id,tag_id,added_by,added_at,source) VALUES(?,?,1,?,'consult')", [src, tFast.id, "2026-12-04T00:00:00Z"]);
    execute("INSERT INTO customer_consult_tags(customer_id,tag_id,added_by,added_at,source) VALUES(?,?,1,?,'consult')", [src, tQuick.id, "2026-12-04T00:00:00Z"]);
    execute("INSERT INTO customer_consult_tags(customer_id,tag_id,added_by,added_at,source) VALUES(?,?,1,?,'consult')", [dst, tFast.id, "2026-12-04T00:00:00Z"]);
    mergeCustomerRecords(db.crmDb, src, dst, 1, Number(b.salesperson_id), "2026-12-04T00:00:00Z", () => ({ isDuplicate: true, nationalCodeMatches: false, conflictingNationalCodes: false }));
    assert.ok(queryRow("SELECT merged_into_customer_id m FROM customers WHERE id=?", [src]).m === dst, "merge happened");
    assert.equal(queryRow("SELECT COUNT(*) n FROM customer_consult_tags WHERE customer_id=?", [src]).n, 0);
    assert.deepEqual(queryRows("SELECT tag_id FROM customer_consult_tags WHERE customer_id=? ORDER BY tag_id", [dst]).map((r) => r.tag_id), [tFast.id, tQuick.id].sort((x, y) => x - y));
  });

  /* ---- lockdown allow-list + red lines ---- */
  await ok("expert lockdown ON: a locked expert still reaches her own customer's tags; another customer stays refused", async () => {
    flag("flag.expert_lockdown", "1");
    try {
      const own = await call("GET", `/consult-tags/customers/${cK1}`, KAZEMI);
      const other = await call("GET", `/consult-tags/customers/${cOther}`, KAZEMI);
      const list = await call("GET", "/consult-tags", KAZEMI);
      console.log("   lockdown probe:", own.status, other.status, list.status);
      assert.equal(list.status, 200); assert.equal(own.status, 200); assert.ok(denied(other));
    } finally { flag("flag.expert_lockdown", "0"); }
  });
  await ok("red lines: guarded tables, old tag catalog and customers untouched; no real network used", async () => {
    for (const t of guarded) assert.equal(hash(`SELECT * FROM ${t} ORDER BY rowid`), before[t], `${t} changed`);
    assert.equal(hash("SELECT id,name,salesperson_id FROM customers ORDER BY id"), customersBefore, "no customer renamed / moved (only the merge test archives one)");
    assert.ok(baleCalls.every((c) => c.who !== "?"));
  });
} finally {
  server?.close();
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch { /* ignore */ }
}
console.log(`\n${failed ? "FAILED" : "ALL OK"}: passed ${passed}, failed ${failed}`);
process.exit(failed ? 1 : 0);
