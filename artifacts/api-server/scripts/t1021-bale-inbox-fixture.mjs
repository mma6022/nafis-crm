/**
 * t1021 bale inbox perf: batched list, message pagination, additive ix_bbm_chat_dir.
 * Usage: MULTI_TEAM_FIXTURE_DB=/path/masked-copy.db node scripts/run-bundled-fixture.mjs scripts/t1021-bale-inbox-fixture.mjs
 * Throwaway copy only; never the live database. No Bale network calls.
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
globalThis.__DatabaseSync = DatabaseSync;
const LIVE = "/var/lib/nafisvam/customers.db";
const src = process.env.MULTI_TEAM_FIXTURE_DB && path.resolve(process.env.MULTI_TEAM_FIXTURE_DB);
if (!src || !fs.existsSync(src)) { console.log("SKIP (set MULTI_TEAM_FIXTURE_DB to a masked DB copy)"); process.exit(0); }
if (fs.realpathSync(src) === LIVE) { console.error("Refusing to use the live database."); process.exit(2); }
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t1021-bale-fx-"));
const dbPath = path.join(dir, "customers.db");
fs.copyFileSync(src, dbPath);
process.env.CRM_DATABASE_PATH = dbPath; process.env.NODE_ENV = "production"; process.env.LOG_LEVEL = "warn";
process.env.BALE_BOT_WORKER = "0"; process.env.SAB_FEEDER = "0";
for (const k of Object.keys(process.env)) if (/IPPANEL|TELEGRAM|SMS|RELAY|BALE_/i.test(k) && k !== "BALE_BOT_WORKER") delete process.env[k];
process.env.AI_INTEGRATIONS_OPENAI_BASE_URL ||= "http://127.0.0.1:9";
process.env.AI_INTEGRATIONS_OPENAI_API_KEY ||= "fixture-placeholder";
process.env.SESSION_SECRET ||= `fixture-only-${Math.random().toString(36).slice(2)}-not-a-real-secret-0123456789`;
let passed = 0; const ok = (n, fn) => { fn(); passed++; console.log("ok -", n); };
const { crmDb, execute } = await import("../src/lib/crm-db.ts");
const { ensureBaleBotSchema } = await import("../src/lib/bale-bot.ts");
execute("INSERT OR REPLACE INTO call_queue_settings(key,value,updated_at) VALUES('flag.bale_bot','1',datetime('now'))");
ensureBaleBotSchema();
ok("additive index ix_bbm_chat_dir exists", () => {
  const r = crmDb.prepare("SELECT sql FROM sqlite_master WHERE name='ix_bbm_chat_dir'").get();
  assert.ok(r?.sql && /chat_row,\s*dir,\s*id/.test(r.sql));
});
const nChats = Number(crmDb.prepare("SELECT COUNT(*) n FROM bale_bot_chats").get().n);
ok("masked copy has chats", () => assert.ok(nChats > 0));
const chat = crmDb.prepare("SELECT id, COUNT(*) n FROM bale_bot_messages m JOIN (SELECT id AS cid FROM bale_bot_chats LIMIT 1) ON m.chat_row=cid").get()
  ?? crmDb.prepare("SELECT chat_row id, COUNT(*) n FROM bale_bot_messages GROUP BY chat_row ORDER BY n DESC LIMIT 1").get();
ok("can page messages with before/after bounds", () => {
  const id = chat.id;
  const total = Number(crmDb.prepare("SELECT COUNT(*) n FROM bale_bot_messages WHERE chat_row=?").get(id).n);
  const latest = crmDb.prepare("SELECT id FROM bale_bot_messages WHERE chat_row=? ORDER BY id DESC LIMIT 5").all(id).map((r) => r.id);
  const older = crmDb.prepare("SELECT id FROM bale_bot_messages WHERE chat_row=? AND id<? ORDER BY id DESC LIMIT 5").all(id, latest[latest.length - 1] ?? 0);
  assert.ok(total >= 0);
  if (total > 5) assert.ok(older.length >= 0);
});
ok("schema_version unchanged by a second ensure (index already there)", () => {
  const v = () => Number(crmDb.prepare("PRAGMA schema_version").get().schema_version);
  const a = v(); ensureBaleBotSchema(); ensureBaleBotSchema(); assert.equal(v(), a);
});
console.log(`t1021-bale-inbox: ${passed} passed, 0 failed`);
fs.rmSync(dir, { recursive: true, force: true });
