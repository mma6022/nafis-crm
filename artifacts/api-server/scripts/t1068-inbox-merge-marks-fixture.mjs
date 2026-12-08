// t1068: Bale inbox — one entry per person across bots, merged thread with per-bot labels, and the viewer's own «علامت خوانده‌نشده».
// Real router on a scratch copy of a masked DB, in-process on a unix socket. No worker, no network, no message is queued or sent.
// Usage: T1068_FIXTURE_DB=/workspace/t861/masked.db NODE_ENV=production node scripts/run-bundled-fixture.mjs scripts/t1068-inbox-merge-marks-fixture.mjs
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

const src = process.env.T1068_FIXTURE_DB || "/workspace/t861/masked.db";
if (!fs.existsSync(src)) { console.log("SKIP (missing T1068_FIXTURE_DB)"); process.exit(0); }
assert.notEqual(fs.realpathSync(src), "/var/lib/nafisvam/customers.db", "refusing live DB");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t1068-fx-"));
const dbPath = path.join(dir, "crm.db");
fs.copyFileSync(src, dbPath); fs.chmodSync(dbPath, 0o600);
for (const k of Object.keys(process.env)) if (/IPPANEL|TELEGRAM|SMS|RELAY|BALE|OPENAI|DEEPSEEK|KAVENEGAR|VOIP|ISSABEL/i.test(k)) delete process.env[k];
const SECRET = `fixture-only-${crypto.randomBytes(8).toString("hex")}-not-a-real-secret-0123456789`;
const keyFile = path.join(dir, "bot.key"); fs.writeFileSync(keyFile, "ab".repeat(32), { mode: 0o600 });
Object.assign(process.env, { CRM_DATABASE_PATH: dbPath, NODE_ENV: "production", LOG_LEVEL: "warn", SESSION_SECRET: SECRET, SMS_DISABLED: "1", BALE_BOT_WORKER: "0",
  BALE_BOT_KEY_FILE: keyFile, AI_INTEGRATIONS_OPENAI_BASE_URL: "http://127.0.0.1:9", AI_INTEGRATIONS_OPENAI_API_KEY: "fixture-placeholder" });

let passed = 0, failed = 0;
const ok = async (name, fn) => { try { await fn(); passed++; console.log("ok -", name); } catch (e) { failed++; console.log("not ok -", name, "::", String(e?.message || e)); } };

let server;
try {
  const { bbMergeKeys, bbGroupRows } = await import("../src/lib/bale-inbox-merge.ts");
  await ok("keys: linked → customer; unlinked joins the one customer on its chat_id; two customers on one chat_id never merge", () => {
    const k = bbMergeKeys([
      { id: 1, chat_id: "100", customer_id: 7 }, { id: 2, chat_id: "100", customer_id: null }, { id: 3, chat_id: "200", customer_id: 7 },
      { id: 4, chat_id: "300", customer_id: 8 }, { id: 5, chat_id: "300", customer_id: 9 }, { id: 6, chat_id: "300", customer_id: null }, { id: 7, chat_id: "400", customer_id: null }, { id: 8, chat_id: "400", customer_id: null },
    ]);
    assert.equal(k.get(1), "c:7"); assert.equal(k.get(2), "c:7"); assert.equal(k.get(3), "c:7");
    assert.equal(k.get(4), "c:8"); assert.equal(k.get(5), "c:9"); assert.equal(k.get(6), "h:300");
    assert.equal(k.get(7), "h:400"); assert.equal(k.get(8), "h:400");
    const g = bbGroupRows([{ id: 3 }, { id: 4 }, { id: 1 }, { id: 2 }], k);
    assert.deepEqual(g.map(x => x.rows.map(r => r.id)), [[3, 1, 2], [4]]);
  });

  const db = await import("../src/lib/crm-db.ts");
  const { queryRow, queryRows, execute } = db;
  const express = (await import("express")).default;
  const cookieParser = (await import("cookie-parser")).default;
  const { requireAuth } = await import("../src/lib/auth.ts");
  const router = (await import("../src/routes/index.ts")).default;
  const app = express(); app.use(cookieParser()); app.use("/api", requireAuth, router);
  const sock = path.join(dir, "api.sock"); server = app.listen(sock); await once(server, "listening");
  const call = (method, p, tok, body) => new Promise((resolve, reject) => {
    const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
    const rq = http.request({ socketPath: sock, path: "/api" + p, method, headers: { Cookie: `crm_session=${tok}`, ...(data ? { "Content-Type": "application/json", "Content-Length": data.length } : {}) } }, (r) => {
      let s = ""; r.on("data", (c) => (s += c)); r.on("end", () => { let j = null; try { j = JSON.parse(s); } catch { j = s; } resolve({ status: r.statusCode, body: j }); });
    });
    rq.on("error", reject); if (data) rq.write(data); rq.end();
  });
  const session = (uid) => {
    const t = crypto.randomBytes(24).toString("base64url");
    const h = crypto.createHmac("sha256", SECRET).update(t).digest("hex"); const now = new Date();
    execute("INSERT INTO auth_sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)", [h, uid, new Date(+now + 864e5).toISOString(), now.toISOString()]);
    return t;
  };
  const flag = (k, v) => execute("INSERT INTO call_queue_settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [k, v]);
  for (const k of ["flag.bale_bot", "flag.bale_bot.user.1", "flag.bale_bot.user.8", "flag.bale_contact_v1"]) flag(k, "1");
  execute("UPDATE bale_bots SET status='on'");
  const outBefore = queryRow("SELECT COUNT(*) n FROM bale_bot_messages WHERE dir='out'").n;

  // a person: Kazemi bot (bot 1, linked), shared «نفیس وام» bot (bot 5) and Hasani's bot (bot 3), same Bale chat_id
  const base = queryRow("SELECT id, chat_id, customer_id FROM bale_bot_chats WHERE bot_id=1 AND customer_id IS NOT NULL ORDER BY last_at DESC LIMIT 1");
  const cust = Number(base.customer_id);
  execute("UPDATE customers SET salesperson_id=(SELECT salesperson_id FROM users WHERE id=8) WHERE id=?", [cust]); // Kazemi's customer → the shared-bot row is his too
  const t0 = Date.now();
  const add = (bot, mins, unread, linked) => {
    const r = execute("INSERT INTO bale_bot_chats(bot_id,chat_id,bale_user_id,first_name,customer_id,link_method,unread,last_at,last_preview,created_at) VALUES(?,?,?,?,?,?,?,?,?,?)",
      [bot, base.chat_id, base.chat_id, "fx", linked ? cust : null, linked ? "contact" : null, unread, new Date(t0 + mins * 6e4).toISOString(), "fx", new Date(t0).toISOString()]);
    const id = Number(r.lastInsertRowid ?? r);
    execute("INSERT INTO bale_bot_messages(chat_row,dir,kind,text,created_at) VALUES(?,?,?,?,?)", [id, "in", "text", `fx-${bot}`, new Date(t0 + mins * 6e4).toISOString()]);
    return id;
  };
  const shared = add(5, 1, 0, true); const hasani = add(3, 2, 1, true);
  execute("UPDATE bale_bot_chats SET last_at=? WHERE id=?", [new Date(t0).toISOString(), base.id]);
  const ADMIN = session(1); const KAZEMI = session(8);

  await ok("admin list: the person is ONE entry, newest first, with three bot labels and summed unread", async () => {
    const r = await call("GET", "/bale-bot/chats?filter=all", ADMIN); assert.equal(r.status, 200);
    const hits = r.body.chats.filter(c => c.id === base.id || c.id === shared || c.id === hasani || c.bots?.some(b => [base.id, shared, hasani].includes(b.id)));
    assert.equal(hits.length, 1, "one entry");
    const e = hits[0]; assert.deepEqual(e.bots.map(b => b.id), [hasani, shared, base.id]);
    assert.ok(e.bots.some(b => b.label === "ربات نفیس وام")); assert.ok(e.bots.some(b => b.label.startsWith("ربات ") && b.label.includes("کاظمی")));
    assert.ok(e.unread >= 1);
  });
  await ok("search finds the merged entry once", async () => {
    const name = queryRow("SELECT name FROM customers WHERE id=?", [cust]).name;
    const r = await call("GET", `/bale-bot/chats?filter=all&q=${encodeURIComponent(name.split(" ")[0])}`, ADMIN);
    assert.equal(r.body.chats.filter(c => c.bots?.some(b => b.id === base.id) || c.id === base.id).length, 1);
  });
  await ok("expert scope: Kazemi sees his bot + the shared bot row (his customer), never Hasani's bot", async () => {
    const r = await call("GET", "/bale-bot/chats?filter=all", KAZEMI); assert.equal(r.status, 200);
    const e = r.body.chats.find(c => c.id === base.id || c.bots?.some(b => b.id === base.id));
    assert.ok(e); assert.deepEqual(e.bots.map(b => b.id).sort(), [base.id, shared].sort());
    assert.ok(!r.body.chats.some(c => c.id === hasani || c.bots?.some(b => b.id === hasani)));
    const t = await call("GET", `/bale-bot/chats/${base.id}?merged=1`, KAZEMI);
    assert.equal(t.status, 200); assert.ok(!t.body.messages.some(m => m.chatRow === hasani), "no Hasani-bot message leaks");
    assert.ok(t.body.messages.some(m => m.src === "ربات نفیس وام"));
  });
  await ok("merged thread: messages of every bot, each labelled; opening marks every part read", async () => {
    const t = await call("GET", `/bale-bot/chats/${base.id}?merged=1`, ADMIN); assert.equal(t.status, 200);
    const srcs = new Set(t.body.messages.map(m => m.src)); assert.equal(srcs.size, 3);
    assert.equal(t.body.chat.bots.length, 3);
    assert.equal(queryRow("SELECT unread FROM bale_bot_chats WHERE id=?", [hasani]).unread, 0);
    const plain = await call("GET", `/bale-bot/chats/${base.id}`, ADMIN);
    assert.ok(!plain.body.chat.bots && plain.body.messages.every(m => m.src === undefined), "without merged=1 the old single-bot answer is unchanged");
  });
  await ok("mark unread is SHARED per chat: everyone who sees the chat sees it (with who set it), poll keeps it, anyone opening or «علامت خوانده‌شده» clears it", async () => {
    const find = async (who) => (await call("GET", "/bale-bot/chats?filter=all", who)).body.chats.find(c => c.bots?.some(b => b.id === shared));
    let r = await call("POST", `/bale-bot/chats/${shared}/mark-unread`, KAZEMI, {}); assert.equal(r.status, 200);
    const mine = (await call("GET", "/bale-bot/chats?filter=unread", KAZEMI)).body.chats.find(c => c.bots?.some(b => b.id === shared));
    assert.ok(mine && mine.markedUnread === true, "in the unread filter with the mark");
    assert.ok(mine.markedBy && typeof mine.markedBy === "string" && mine.markedAt, "carries who marked it and when");
    const other = await find(ADMIN);
    assert.ok(other.markedUnread === true && other.markedBy === mine.markedBy, "admin (who can see the chat) sees Kazemi's mark and his name");
    const cols = queryRows("PRAGMA table_info(bale_bot_chat_marks)").map(c => c.name);
    assert.ok(cols.includes("chat_row") && cols.includes("marked_by") && cols.includes("marked_at") && !cols.includes("user_id"), "per-chat table: " + cols);
    const n = queryRows("SELECT 1 FROM bale_bot_chat_marks").length; assert.ok(n >= 1);
    await call("GET", `/bale-bot/chats/${base.id}?merged=1&after=1`, KAZEMI);
    assert.equal(queryRows("SELECT 1 FROM bale_bot_chat_marks").length, n, "poll keeps the mark");
    await call("GET", `/bale-bot/chats/${base.id}?merged=1`, ADMIN); // someone ELSE opens it
    assert.equal(queryRows("SELECT 1 FROM bale_bot_chat_marks").length, 0, "anyone opening the chat clears it for everyone");
    assert.ok(!(await find(KAZEMI)).markedUnread, "Kazemi no longer sees it");
    r = await call("POST", `/bale-bot/chats/${hasani}/mark-unread`, KAZEMI, {}); assert.equal(r.status, 404, "cannot mark a chat outside scope");
    await call("POST", `/bale-bot/chats/${base.id}/mark-unread`, KAZEMI, {}); r = await call("POST", `/bale-bot/chats/${shared}/mark-read`, ADMIN, {});
    assert.ok(r.body.cleared >= 1 && !(await find(KAZEMI)).markedUnread, "«علامت خوانده‌شده» by another viewer clears it on every bot row of the person");
  });
  await ok("one source for the counters: /bale-bot/me.unread equals the list's counts.unread, before and after a mark / mark-read", async () => {
    const same = async (who, label) => {
      const l = await call("GET", "/bale-bot/chats?filter=all", who), m = await call("GET", "/bale-bot/me", who);
      assert.equal(m.body.unread, l.body.counts.unread, label + `: bar ${m.body.unread} vs chip ${l.body.counts.unread}`);
    };
    for (const [who, name] of [[KAZEMI, "kazemi"], [ADMIN, "admin"]]) await same(who, name);
    await call("POST", `/bale-bot/chats/${base.id}/mark-unread`, KAZEMI, {}); await same(KAZEMI, "after mark-unread");
    const before = (await call("GET", "/bale-bot/me", KAZEMI)).body.unread;
    await call("POST", `/bale-bot/chats/${base.id}/mark-read`, KAZEMI, {}); await same(KAZEMI, "after mark-read");
    assert.ok((await call("GET", "/bale-bot/me", KAZEMI)).body.unread <= before, "«علامت خوانده‌شده» never raises the count");
    const mine = (await call("GET", "/bale-bot/chats?filter=all", KAZEMI)).body.chats.find(c => c.bots?.some(b => b.id === base.id));
    assert.ok(!mine.markedUnread && !(mine.unread > 0), "row is read after mark-read");
  });
  await ok("nothing was queued or sent", () => { assert.equal(queryRow("SELECT COUNT(*) n FROM bale_bot_messages WHERE dir='out'").n, outBefore); });
} catch (e) { failed++; console.log("not ok - setup ::", e?.stack || e); }
finally { server?.close(); fs.rmSync(dir, { recursive: true, force: true }); }
console.log(`${passed} passed, ${failed} failed`); process.exit(failed ? 1 : 0);
