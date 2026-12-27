// Admin-only Bulk SMS (flag.admin_bulk_sms_v1) comprehensive backend fixture.
// Runs on a temp copy of the masked DB (never live DB). Global fetch throws so ZERO real SMS or external requests can happen.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";

globalThis.__DatabaseSync = DatabaseSync;
globalThis.fetch = async () => {
  throw new Error("no network allowed in admin-bulk-sms-fixture");
};

const src = process.env.BULK_SMS_FIXTURE_DB || "/workspace/t861/masked.db";
assert.equal(fs.existsSync(src), true, `Missing masked fixture DB at ${src}`);
assert.notEqual(fs.realpathSync(src), "/var/lib/nafisvam/customers.db", "refusing live DB");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "admin-bulk-sms-fx-"));
const dbPath = path.join(dir, "crm.db");
fs.copyFileSync(src, dbPath);
fs.chmodSync(dbPath, 0o600);

for (const k of Object.keys(process.env)) {
  if (/IPPANEL|TELEGRAM|SMS|RELAY|BALE|OPENAI|DEEPSEEK|KAVENEGAR|VOIP|ISSABEL/i.test(k)) {
    delete process.env[k];
  }
}
const SECRET = `fixture-only-${crypto.randomBytes(8).toString("hex")}-not-a-real-secret-0123456789`;
Object.assign(process.env, {
  CRM_DATABASE_PATH: dbPath,
  NODE_ENV: "production",
  LOG_LEVEL: "warn",
  SESSION_SECRET: SECRET,
  IR_RELAY_SHARED_SECRET: "fixture-relay-secret",
  BALE_BOT_WORKER: "0",
  BALE_WORKER: "0",
  CRM_FILES_DIR: path.join(dir, "files"),
  AI_INTEGRATIONS_OPENAI_BASE_URL: "http://127.0.0.1:9",
  AI_INTEGRATIONS_OPENAI_API_KEY: "fixture-placeholder",
});

let passed = 0;
let failed = 0;
const test = async (name, fn) => {
  const t0 = Date.now();
  try {
    await fn();
    passed++;
    console.log(`ok - ${name} (${Date.now() - t0}ms)`);
  } catch (e) {
    failed++;
    console.log(`not ok - ${name} :: ${String(e?.message || e)}`);
  }
};

let server;
try {
  const { crmDb, execute, queryRow } = await import("../src/lib/crm-db.ts");
  const express = (await import("express")).default;
  const cookieParser = (await import("cookie-parser")).default;
  const router = (await import("../src/routes/index.ts")).default;
  const {
    normalizeBulkSmsMobile,
    calculateSmsParts,
    sendFreeTextSms,
    sendPatternSms,
    __setBulkSmsSenderForTests,
  } = await import("../src/lib/admin-bulk-sms-transport.ts");
  const {
    ADMIN_BULK_SMS_FLAG,
    adminBulkSmsWorker,
    __resetAdminBulkSmsSchemaCache,
  } = await import("../src/lib/admin-bulk-sms.ts");

  const app = express();
  app.use(express.json({ limit: "2mb" }));
  app.use(cookieParser());
  app.use("/api", router);

  const sock = path.join(dir, "api.sock");
  server = app.listen(sock);
  await once(server, "listening");

  const call = (method, p, tok, body) =>
    new Promise((resolve, reject) => {
      const data = body === undefined ? null : Buffer.from(JSON.stringify(body));
      const rq = http.request(
        {
          socketPath: sock,
          path: "/api" + p,
          method,
          headers: {
            Cookie: `crm_session=${tok}`,
            ...(data ? { "Content-Type": "application/json", "Content-Length": data.length } : {}),
          },
        },
        (r) => {
          let s = "";
          r.on("data", (c) => (s += c));
          r.on("end", () => {
            let j = null;
            try { j = JSON.parse(s); } catch { /* raw text */ }
            resolve({ status: r.statusCode, text: s, json: j });
          });
        },
      );
      rq.on("error", reject);
      if (data) rq.write(data);
      rq.end();
    });

  const makeSession = (uid) => {
    const t = crypto.randomBytes(24).toString("base64url");
    const h = crypto.createHmac("sha256", SECRET).update(t).digest("hex");
    const n = new Date();
    execute(
      "INSERT INTO auth_sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)",
      [h, uid, new Date(+n + 864e5).toISOString(), n.toISOString()],
    );
    return t;
  };

  // Pick one admin and one non-admin from masked DB
  const adminUser = queryRow("SELECT id FROM users WHERE role='admin' AND active=1 ORDER BY id ASC LIMIT 1");
  const expertUser = queryRow("SELECT id FROM users WHERE role!='admin' AND active=1 ORDER BY id ASC LIMIT 1");
  assert.ok(adminUser, "masked DB must have an active admin");
  assert.ok(expertUser, "masked DB must have an active non-admin");
  const adminTok = makeSession(adminUser.id);
  const expertTok = makeSession(expertUser.id);

  // Seed 4 dedicated test customers (with 0900, 0990, merged, invalid)
  const now = new Date().toISOString();
  const c0900Id = Number(
    crmDb
      .prepare("INSERT INTO customers (name, phone, status, city, created_at) VALUES (?, ?, 'active', 'تهران', ?)")
      .run("علی محمدی تست", "09001234567", now).lastInsertRowid,
  );
  const c0990Id = Number(
    crmDb
      .prepare("INSERT INTO customers (name, phone, status, city, created_at) VALUES (?, ?, 'active', 'اصفهان', ?)")
      .run("مریم کریمی تست", "09901234567", now).lastInsertRowid,
  );
  const cMergedId = Number(
    crmDb
      .prepare("INSERT INTO customers (name, phone, status, city, merged_into_customer_id, created_at) VALUES (?, ?, 'active', 'تهران', ?, ?)")
      .run("ادغام‌شده تست", "09121112233", c0900Id, now).lastInsertRowid,
  );
  const cInvalidId = Number(
    crmDb
      .prepare("INSERT INTO customers (name, phone, status, city, created_at) VALUES (?, ?, 'active', 'تهران', ?)")
      .run("شماره نامعتبر تست", "12345", now).lastInsertRowid,
  );

  // Ensure flag is OFF initially
  execute("DELETE FROM call_queue_settings WHERE key=?", [ADMIN_BULK_SMS_FLAG]);

  await test("normalizeBulkSmsMobile accepts 0900, 0990, Persian digits, +98, 98, 10-digit Excel", async () => {
    assert.equal(normalizeBulkSmsMobile("09001234567")?.key, "09001234567");
    assert.equal(normalizeBulkSmsMobile("09001234567")?.e164, "+989001234567");
    assert.equal(normalizeBulkSmsMobile("۰۹۹۰۱۲۳۴۵۶۷")?.key, "09901234567");
    assert.equal(normalizeBulkSmsMobile("+989001234567")?.key, "09001234567");
    assert.equal(normalizeBulkSmsMobile("989901234567")?.key, "09901234567");
    assert.equal(normalizeBulkSmsMobile("9001234567")?.key, "09001234567");
    assert.equal(normalizeBulkSmsMobile("02188776655"), null);
    assert.equal(normalizeBulkSmsMobile("12345"), null);
  });

  await test("calculateSmsParts handles Persian (70/67) and English (160/153)", async () => {
    const fa1 = calculateSmsParts("سلام".repeat(17)); // 68 chars
    assert.equal(fa1.isUnicode, true);
    assert.equal(fa1.pages, 1);
    const fa2 = calculateSmsParts("سلام".repeat(18)); // 72 chars
    assert.equal(fa2.pages, 2);
    const en1 = calculateSmsParts("a".repeat(160));
    assert.equal(en1.isUnicode, false);
    assert.equal(en1.pages, 1);
    const en2 = calculateSmsParts("a".repeat(161));
    assert.equal(en2.pages, 2);
  });

  await test("Dual-mode IPPanel Edge payloads (webservice & pattern) via mocked fetch", async () => {
    const captured = [];
    const mockFetch = async (_url, init) => {
      captured.push(JSON.parse(String(init.body)));
      return new Response(
        JSON.stringify({ ok: true, data: { meta: { status: true }, data: { message_outbox_ids: [987654] } } }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    };

    const r1 = await sendFreeTextSms({ mobile: "09001234567", message: "تست تبلیغاتی" }, mockFetch);
    assert.equal(r1.ok, true);
    assert.equal(r1.providerMessageId, "987654");
    assert.equal(captured[0].sending_type, "webservice");
    assert.equal(captured[0].from_number, "+983000505");
    assert.equal(captured[0].message, "تست تبلیغاتی");
    assert.deepEqual(captured[0].params, { recipients: ["+989001234567"] });

    const r2 = await sendPatternSms(
      { mobile: "09901234567", patternCode: "pat_abc", params: { name: "علی" } },
      mockFetch,
    );
    assert.equal(r2.ok, true);
    assert.equal(captured[1].sending_type, "pattern");
    assert.equal(captured[1].code, "pat_abc");
    assert.deepEqual(captured[1].recipients, ["+989901234567"]);
    assert.deepEqual(captured[1].params, { name: "علی" });
  });

  await test("Flag OFF by default: /me returns enabled:false, other endpoints 404, no tables created", async () => {
    const me = await call("GET", "/admin/bulk-sms/me", adminTok);
    assert.equal(me.status, 200);
    assert.equal(me.json.enabled, false);
    assert.equal(me.json.canUse, false);

    const aud = await call("GET", "/admin/bulk-sms/audience", adminTok);
    assert.equal(aud.status, 404);

    const tbl = queryRow("SELECT name FROM sqlite_master WHERE type='table' AND name='admin_sms_campaigns'");
    assert.equal(tbl, undefined);
  });

  // Enable flag for remaining tests
  execute(
    "INSERT OR REPLACE INTO call_queue_settings (key, value, updated_at) VALUES (?, '1', ?)",
    [ADMIN_BULK_SMS_FLAG, now],
  );
  __resetAdminBulkSmsSchemaCache();

  const sentCalls = [];
  __setBulkSmsSenderForTests({
    async sendFreeText(args) {
      sentCalls.push({ mode: "webservice", ...args });
      return { ok: true, providerMessageId: `mock-ws-${sentCalls.length}` };
    },
    async sendPattern(args) {
      sentCalls.push({ mode: "pattern", ...args });
      return { ok: true, providerMessageId: `mock-pt-${sentCalls.length}` };
    },
  });

  await test("Non-admin user gets 403 and /me enabled:false even when flag is ON", async () => {
    const me = await call("GET", "/admin/bulk-sms/me", expertTok);
    assert.equal(me.status, 200);
    assert.equal(me.json.enabled, false);

    const aud = await call("GET", "/admin/bulk-sms/audience", expertTok);
    assert.equal(aud.status, 403);
  });

  await test("GET /audience excludes merged customers, returns unmasked 0900/0990 phones and filter options", async () => {
    const res = await call("GET", "/admin/bulk-sms/audience?q=%D8%AA%D8%B3%D8%AA&pageSize=50", adminTok);
    assert.equal(res.status, 200);
    const ids = res.json.items.map((x) => x.id);
    assert.equal(ids.includes(c0900Id), true);
    assert.equal(ids.includes(c0990Id), true);
    assert.equal(ids.includes(cMergedId), false, "merged customer must be excluded");
    const c1 = res.json.items.find((x) => x.id === c0900Id);
    assert.equal(c1.phone, "09001234567");
  });

  await test("POST /parse-manual & GET /sample-csv handle 0900, 0990, duplicates, invalid", async () => {
    const r = await call("POST", "/admin/bulk-sms/parse-manual", adminTok, {
      text: "09001234567, ۰۹۹۰۱۲۳۴۵۶۷\n+989001234567 badphone 09123456789",
    });
    assert.equal(r.status, 200);
    assert.equal(r.json.valid.length, 3);
    assert.equal(r.json.duplicates.length, 1);
    assert.equal(r.json.invalid.length, 1);

    const csv = await call("GET", "/admin/bulk-sms/sample-csv", adminTok);
    assert.equal(csv.status, 200);
    assert.equal(csv.text.includes("09001234567"), true);
    assert.equal(csv.text.includes("09901234567"), true);
  });

  await test("Opt-outs CRUD + POST /preview deduplicates and excludes opted-out & invalid numbers", async () => {
    const add = await call("POST", "/admin/bulk-sms/optouts", adminTok, {
      mobile: "09901234567",
      reason: "درخواست مشتری",
    });
    assert.equal(add.status, 201);

    const prev = await call("POST", "/admin/bulk-sms/preview", adminTok, {
      selection: {
        selectedCustomerIds: [c0900Id, c0990Id, cInvalidId],
        manualRecipients: [
          { mobile: "09001234567", name: "تکراری" },
          { mobile: "09129998877", name: "رضا نوری" },
        ],
      },
      message: {
        mode: "webservice",
        body: "سلام {{full_name}} عزیز، پیام تستی نفیس وام.",
      },
    });
    assert.equal(prev.status, 200);
    assert.equal(prev.json.validCount, 2);
    assert.equal(prev.json.duplicateCount, 1);
    assert.equal(prev.json.optedOutCount, 1);
    assert.equal(prev.json.invalidCount, 1);
    assert.equal(prev.json.excludedCount, 2);
    assert.equal(prev.json.samples[0].renderedMessage.includes("علی محمدی تست"), true);
  });

  await test("POST /test-send works in both webservice and pattern modes (mocked)", async () => {
    const t1 = await call("POST", "/admin/bulk-sms/test-send", adminTok, {
      targetMobile: "09120000001",
      message: { mode: "webservice", body: "سلام {{full_name}}" },
      sampleRecipient: { displayName: "علی محمدی" },
    });
    assert.equal(t1.status, 200);
    assert.equal(t1.json.ok, true);

    const t2 = await call("POST", "/admin/bulk-sms/test-send", adminTok, {
      targetMobile: "09120000001",
      message: {
        mode: "pattern",
        patternCode: "pat_xyz",
        patternVars: [{ key: "name", source: "full_name" }],
      },
      sampleRecipient: { displayName: "علی محمدی" },
    });
    assert.equal(t2.status, 200);
    assert.equal(t2.json.ok, true);
  });

  await test("Campaign lifecycle: confirmed:true guard, worker ticks, pause/resume/cancel, UTF-8 BOM CSV export", async () => {
    const unconf = await call("POST", "/admin/bulk-sms/campaigns", adminTok, {
      title: "تست بدون تایید",
      confirmed: false,
      selection: { selectedCustomerIds: [c0900Id] },
      message: { mode: "webservice", body: "سلام" },
    });
    assert.equal(unconf.status, 400);

    const created = await call("POST", "/admin/bulk-sms/campaigns", adminTok, {
      title: "کمپین جشنواره",
      confirmed: true,
      selection: {
        selectedCustomerIds: [c0900Id],
        manualRecipients: [{ mobile: "09129998877", name: "رضا نوری" }],
      },
      message: { mode: "webservice", body: "سلام {{full_name}}" },
    });
    assert.equal(created.status, 201);
    const campId = created.json.id;
    assert.equal(created.json.status, "running");
    assert.equal(created.json.validCount, 2);

    const paused = await call("POST", `/admin/bulk-sms/campaigns/${campId}/pause`, adminTok);
    assert.equal(paused.status, 200);
    assert.equal(paused.json.status, "paused");

    assert.equal(await adminBulkSmsWorker.processOneTick(), false);

    const resumed = await call("POST", `/admin/bulk-sms/campaigns/${campId}/resume`, adminTok);
    assert.equal(resumed.status, 200);
    assert.equal(resumed.json.status, "running");

    assert.equal(await adminBulkSmsWorker.processOneTick(), true);
    const mid = await call("GET", `/admin/bulk-sms/campaigns/${campId}`, adminTok);
    assert.equal(mid.json.sentCount, 1);

    assert.equal(await adminBulkSmsWorker.processOneTick(), true);
    const done = await call("GET", `/admin/bulk-sms/campaigns/${campId}`, adminTok);
    assert.equal(done.json.status, "completed");
    assert.equal(done.json.sentCount, 2);

    const exp = await call("GET", `/admin/bulk-sms/campaigns/${campId}/export.csv`, adminTok);
    assert.equal(exp.status, 200);
    assert.equal(exp.text.startsWith("\uFEFF"), true);
    assert.equal(exp.text.includes("09001234567"), true);
    assert.equal(exp.text.includes("ارسال‌شده"), true);

    const c2 = await call("POST", "/admin/bulk-sms/campaigns", adminTok, {
      title: "کمپین لغوشونده",
      confirmed: true,
      selection: { selectedCustomerIds: [c0900Id] },
      message: { mode: "pattern", patternCode: "pat_1", patternVars: [{ key: "name", source: "full_name" }] },
    });
    const canceled = await call("POST", `/admin/bulk-sms/campaigns/${c2.json.id}/cancel`, adminTok);
    assert.equal(canceled.status, 200);
    assert.equal(canceled.json.status, "canceled");
  });

  await test("Templates CRUD (create, list, update, delete)", async () => {
    const c = await call("POST", "/admin/bulk-sms/templates", adminTok, {
      title: "قالب اول",
      mode: "webservice",
      body: "سلام {{full_name}}",
    });
    assert.equal(c.status, 201);
    const id = c.json.id;

    const list = await call("GET", "/admin/bulk-sms/templates", adminTok);
    assert.equal(list.json.items.length >= 1, true);

    const u = await call("PUT", `/admin/bulk-sms/templates/${id}`, adminTok, {
      title: "قالب ویرایش‌شده",
      mode: "pattern",
      patternCode: "pat_99",
      patternVars: [],
    });
    assert.equal(u.status, 200);
    assert.equal(u.json.title, "قالب ویرایش‌شده");

    const d = await call("DELETE", `/admin/bulk-sms/templates/${id}`, adminTok);
    assert.equal(d.status, 200);
  });

  __setBulkSmsSenderForTests(null);
  console.log(`\nadmin-bulk-sms-fixture: ${passed} passed, ${failed} failed (ZERO real SMS sent)`);
  if (failed > 0) process.exitCode = 1;
} finally {
  if (server) server.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
