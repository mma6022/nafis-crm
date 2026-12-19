// WhatsApp Cloud API adapter — wired into the single shared customer-bot pipeline (t1247 / t1248u).
// Runs 100% offline on a throwaway copy of masked.db; global fetch throws; Meta Graph API is mocked via setWaFetch.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

globalThis.__DatabaseSync = DatabaseSync;
let realNet = 0;
globalThis.fetch = async () => { realNet++; throw new Error("no real network allowed in fixture"); };

const src = process.env.T1247_FIXTURE_DB || process.env.MASKED_DB || "/workspace/t861/masked.db";
if (!fs.existsSync(src)) { console.log("SKIP (missing MASKED_DB)"); process.exit(0); }
assert.notEqual(fs.realpathSync(src), "/var/lib/nafisvam/customers.db", "refusing live DB");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "wa-bot-fx-"));
const dbPath = path.join(dir, "crm.db");
fs.copyFileSync(src, dbPath);
fs.chmodSync(dbPath, 0o600);
const keyFile = path.join(dir, "bot.key");
fs.writeFileSync(keyFile, crypto.randomBytes(32).toString("hex"), { mode: 0o600 });

for (const k of Object.keys(process.env)) {
  if (/IPPANEL|TELEGRAM|SMS|RELAY|BALE|OPENAI|DEEPSEEK|KAVENEGAR|VOIP|ISSABEL|SAPI|ICS24|SHAHKAR|WHATSAPP/i.test(k)) {
    delete process.env[k];
  }
}
Object.assign(process.env, {
  CRM_DATABASE_PATH: dbPath,
  NODE_ENV: "production",
  LOG_LEVEL: "warn",
  SESSION_SECRET: "fixture-only-not-a-secret",
  SMS_DISABLED: "1",
  BALE_BOT_KEY_FILE: keyFile,
  BALE_BOT_FILES_DIR: path.join(dir, "files"),
  BALE_BOT_WORKER: "0",
  BALE_WORKER: "0",
  SOCIAL_BOTS_WORKER: "0",
  AI_INTEGRATIONS_OPENAI_BASE_URL: "http://127.0.0.1:9",
  AI_INTEGRATIONS_OPENAI_API_KEY: "fixture-placeholder",
});

let passed = 0, failed = 0;
const ok = async (name, fn) => {
  try {
    await fn();
    passed++;
    console.log("ok -", name);
  } catch (e) {
    failed++;
    console.log("not ok -", name, "::", String(e?.message || e), "\n   ", String(e?.stack || "").split("\n").slice(1, 4).join(" | "));
  }
};

function sign(raw, secret) {
  return "sha256=" + crypto.createHmac("sha256", secret).update(raw).digest("hex");
}

function httpReq(socketPath, method, urlPath, headers = {}, body = null) {
  return new Promise((resolve, reject) => {
    const req = http.request({ socketPath, method, path: urlPath, headers }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

let server = null;
try {
  const express = (await import("express")).default;
  const { execute, queryRow, queryRows } = await import("../src/lib/crm-db.ts");
  const BB = await import("../src/lib/bale-bot.ts");
  const S = await import("../src/lib/social-bots.ts");
  const BC = await import("../src/lib/bale-contact.ts");
  const CB = await import("../src/lib/customer-bale.ts");
  const P = await import("../src/lib/customer-bot-platform.ts");
  const WA = await import("../src/lib/whatsapp-bot.ts");
  const waWebhookRouter = (await import("../src/routes/whatsapp-webhook.ts")).default;
  await import("../src/lib/social-hub-send.ts");

  const flag = (k, v) =>
    v == null
      ? execute("DELETE FROM call_queue_settings WHERE key=?", [k])
      : execute(
          "INSERT INTO call_queue_settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
          [k, v],
        );

  BB._resetSchemaFlagForTests();
  BB.ensureBaleBotSchema();
  BC.ensureBaleContactSchema();
  CB.ensureCustomerBaleSchema();
  S.ensureSbSchema();

  for (const k of [
    "flag.bale_bot",
    BC.BC_FLAG,
    "flag.customer_bale_tracking",
    "flag.customer_bale_filing",
    "flag.customer_bale_admin",
    "flag.customer_bale_identity_steps_v1",
  ]) {
    flag(k, "1");
  }
  flag(P.WA_FLOW_FLAG, null);

  BB.setPlatformSendHook(S.sbAttemptPlatformSend);
  const W = new BB.BaleBotWorker();
  const env = { BALE_BOT_KEY_FILE: keyFile };
  WA.setWaEnv(() => env);

  const WA_ACCESS_TOKEN = "EAAFixtureToken" + crypto.randomBytes(24).toString("hex");
  const WA_APP_SECRET = "wa-fixture-app-secret-" + crypto.randomBytes(12).toString("hex");
  const WA_VERIFY_TOKEN = "wa-fixture-verify-" + crypto.randomBytes(8).toString("hex");
  const WA_PHONE_ID = "1579072178612153";
  const WA_WABA_ID = "1950314222445020";

  // Mock Meta Graph API
  const sentPayloads = [];
  const mediaFetches = [];
  let outSeq = 1;
  WA.setWaFetch(async (url, init = {}) => {
    const auth = init?.headers?.Authorization || init?.headers?.authorization;
    assert.equal(auth, "Bearer " + WA_ACCESS_TOKEN, "Meta Graph API must receive Bearer token");
    if (url === `${WA.WA_GRAPH_BASE}/${WA_PHONE_ID}/messages`) {
      const body = JSON.parse(init.body);
      sentPayloads.push(body);
      return {
        ok: true,
        status: 200,
        json: async () => ({ messaging_product: "whatsapp", messages: [{ id: `wamid.out.${outSeq++}` }] }),
      };
    }
    if (url === `${WA.WA_GRAPH_BASE}/media_img_1`) {
      mediaFetches.push(url);
      return {
        ok: true,
        status: 200,
        json: async () => ({ url: "https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=media_img_1", file_size: 12, mime_type: "image/jpeg" }),
      };
    }
    if (url === "https://lookaside.fbsbx.com/whatsapp_business/attachments/?mid=media_img_1") {
      mediaFetches.push(url);
      const bytes = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 4, 5, 6, 0xff, 0xd9]);
      return {
        ok: true,
        status: 200,
        json: async () => ({}),
        arrayBuffer: async () => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength),
      };
    }
    throw new Error("unexpected URL: " + url);
  });

  // Mount webhook router on ephemeral loopback Express server
  const app = express();
  app.use("/api/whatsapp/webhook", express.raw({ type: "application/json", limit: "1mb" }), waWebhookRouter);
  const port = path.join(dir, "wa.sock");
  await new Promise((resolve) => { server = app.listen(port, resolve); });

  // Fake identity + credit deps (same pattern as t1247)
  const fakeEvents = [];
  BB.setCustomerFlowDepsForTests({
    identityFn: () => async () => {
      fakeEvents.push("identity");
      return { ok: true, firstName: "علی", lastName: "رضایی", fatherName: "حسن" };
    },
    creditFns: () => ({
      shahkarFn: async () => { fakeEvents.push("shahkar"); return { ok: true, matched: true }; },
      otpSendFn: async () => { fakeEvents.push("otp_send"); return { ok: true, code: "12345" }; },
      otpVerifyFn: async (_cid, code) => { fakeEvents.push("otp_verify:" + code); return code === "12345" ? { ok: true } : { ok: false, reason: "wrong" }; },
    }),
  });

  // Configure WhatsApp credentials (sealed in bale_bots user_id=-4)
  await ok("waSaveConfig seals credentials in bale_bots user_id=-4 and never exposes secrets", async () => {
    const view = WA.waSaveConfig(1, {
      phoneNumberId: WA_PHONE_ID,
      wabaId: WA_WABA_ID,
      accessToken: WA_ACCESS_TOKEN,
      appSecret: WA_APP_SECRET,
      verifyToken: WA_VERIFY_TOKEN,
      displayName: "Nafis Financial Group",
    });
    assert.equal(view.enabled, false, "flag is still OFF");
    assert.equal(view.connected, true);
    assert.equal(view.phoneNumberId, WA_PHONE_ID);
    assert.equal(view.wabaId, WA_WABA_ID);
    assert.equal(view.hasAccessToken, true);
    assert.equal(view.hasAppSecret, true);
    assert.equal(view.hasVerifyToken, true);
    assert.equal(view.webhookPath, "/api/whatsapp/webhook");
    const row = queryRow("SELECT * FROM bale_bots WHERE user_id=-4");
    assert.equal(row.status, "platform_on");
    assert.ok(row.token_ct.startsWith("v1:"));
    assert.equal(BB.botToken(row), null, "Bale token reader must never open platform bot secrets");
    const dump = JSON.stringify(view) + JSON.stringify(row);
    for (const secret of [WA_ACCESS_TOKEN, WA_APP_SECRET, WA_VERIFY_TOKEN]) {
      assert.ok(!dump.includes(secret), "secret leaked in view or DB row");
    }
  });

  await ok("feature flag OFF: GET verification returns 403 and POST webhook safely no-ops", async () => {
    assert.equal(P.flowFlagOn("whatsapp"), false);
    const g = await httpReq(port, "GET", `/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=${WA_VERIFY_TOKEN}&hub.challenge=ch_123`);
    assert.equal(g.status, 403);
    const body = Buffer.from(JSON.stringify({
      object: "whatsapp_business_account",
      entry: [{ id: WA_WABA_ID, changes: [{ field: "messages", value: { metadata: { phone_number_id: WA_PHONE_ID }, messages: [{ from: "989121112233", id: "wamid.off.1", timestamp: "1734567890", type: "text", text: { body: "سلام" } }] } }] }],
    }));
    const p = await httpReq(port, "POST", "/api/whatsapp/webhook", { "Content-Type": "application/json", "X-Hub-Signature-256": sign(body, WA_APP_SECRET) }, body);
    assert.equal(p.status, 200);
    await W.flushOutbox();
    assert.equal(sentPayloads.length, 0);
    const waBot = WA.waBotRow();
    assert.equal(queryRow("SELECT COUNT(*) n FROM bale_bot_chats WHERE bot_id=?", [waBot.id]).n, 0);
  });

  // Turn feature flag ON
  flag(P.WA_FLOW_FLAG, "1");

  await ok("GET webhook verification: valid token -> 200 raw challenge; invalid token / mode -> 403", async () => {
    const okRes = await httpReq(port, "GET", `/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=${WA_VERIFY_TOKEN}&hub.challenge=challenge_xyz_99`);
    assert.equal(okRes.status, 200);
    assert.equal(okRes.text, "challenge_xyz_99");
    const badTok = await httpReq(port, "GET", "/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=wrong_token&hub.challenge=ch");
    assert.equal(badTok.status, 403);
    const badMode = await httpReq(port, "GET", `/api/whatsapp/webhook?hub.mode=unsubscribe&hub.verify_token=${WA_VERIFY_TOKEN}&hub.challenge=ch`);
    assert.equal(badMode.status, 403);
  });

  await ok("POST webhook signature check: missing / invalid -> 401; malformed JSON -> 400", async () => {
    const raw = Buffer.from(JSON.stringify({ object: "whatsapp_business_account", entry: [] }));
    const noSig = await httpReq(port, "POST", "/api/whatsapp/webhook", { "Content-Type": "application/json" }, raw);
    assert.equal(noSig.status, 401);
    const badSig = await httpReq(port, "POST", "/api/whatsapp/webhook", { "Content-Type": "application/json", "X-Hub-Signature-256": sign(raw, "wrong-secret") }, raw);
    assert.equal(badSig.status, 401);
    const badJson = Buffer.from("{not-valid-json");
    const r400 = await httpReq(port, "POST", "/api/whatsapp/webhook", { "Content-Type": "application/json", "X-Hub-Signature-256": sign(badJson, WA_APP_SECRET) }, badJson);
    assert.equal(r400.status, 400);
  });

  await ok("status-only webhook and mismatched phone_number_id are ignored cleanly with 200 OK", async () => {
    const statusBody = Buffer.from(JSON.stringify({
      object: "whatsapp_business_account",
      entry: [{ id: WA_WABA_ID, changes: [{ field: "messages", value: { metadata: { phone_number_id: WA_PHONE_ID }, statuses: [{ id: "wamid.out.1", status: "delivered", timestamp: "1734567900" }] } }] }],
    }));
    const r1 = await httpReq(port, "POST", "/api/whatsapp/webhook", { "Content-Type": "application/json", "X-Hub-Signature-256": sign(statusBody, WA_APP_SECRET) }, statusBody);
    assert.equal(r1.status, 200);
    const otherNum = Buffer.from(JSON.stringify({
      object: "whatsapp_business_account",
      entry: [{ id: WA_WABA_ID, changes: [{ field: "messages", value: { metadata: { phone_number_id: "999999999999" }, messages: [{ from: "989121112233", id: "wamid.other.1", timestamp: "1734567901", type: "text", text: { body: "سلام" } }] } }] }],
    }));
    const r2 = await httpReq(port, "POST", "/api/whatsapp/webhook", { "Content-Type": "application/json", "X-Hub-Signature-256": sign(otherNum, WA_APP_SECRET) }, otherNum);
    assert.equal(r2.status, 200);
    await W.flushOutbox();
    assert.equal(sentPayloads.length, 0);
  });

  // Pick a real unique customer phone from masked.db
  const cust = queryRow("SELECT id, phone, name FROM customers WHERE phone LIKE '09%' AND phone NOT IN (SELECT phone FROM customers GROUP BY phone HAVING COUNT(*)>1) LIMIT 1");
  assert.ok(cust, "need a unique customer in masked.db");
  const waFrom = "98" + cust.phone.slice(1);

  const postWaMsg = async (msg, profileName = "علی رضایی") => {
    const raw = Buffer.from(JSON.stringify({
      object: "whatsapp_business_account",
      entry: [{
        id: WA_WABA_ID,
        changes: [{
          field: "messages",
          value: {
            messaging_product: "whatsapp",
            metadata: { phone_number_id: WA_PHONE_ID },
            contacts: [{ profile: { name: profileName }, wa_id: msg.from }],
            messages: [msg],
          },
        }],
      }],
    }));
    const r = await httpReq(port, "POST", "/api/whatsapp/webhook", { "Content-Type": "application/json", "X-Hub-Signature-256": sign(raw, WA_APP_SECRET) }, raw);
    assert.equal(r.status, 200);
    await W.flushOutbox();
  };

  await ok("inbound text from Iranian WhatsApp number auto-links existing customer via shared pipeline and sends menu", async () => {
    await postWaMsg({ from: waFrom, id: "wamid.in.1", timestamp: "1734568000", type: "text", text: { body: "سلام" } });
    const waBot = WA.waBotRow();
    const chat = queryRow("SELECT * FROM bale_bot_chats WHERE bot_id=? AND chat_id=?", [waBot.id, waFrom]);
    assert.equal(chat.customer_id, cust.id, "WhatsApp chat linked to existing customer");
    assert.ok(sentPayloads.length >= 1, "welcome + menu sent");
    const menuMsg = sentPayloads.at(-1);
    assert.equal(menuMsg.to, waFrom);
    assert.equal(menuMsg.type, "interactive", "4-button cb_menu mapped to interactive list");
    assert.equal(menuMsg.interactive.type, "list");
    const rows = menuMsg.interactive.action.sections[0].rows;
    assert.equal(rows.length, 4);
    assert.ok(rows.every((r) => r.title.length <= 24 && r.id.startsWith("btn:")));

    // Duplicate delivery of same wamid is idempotently ignored
    const countBefore = sentPayloads.length;
    await postWaMsg({ from: waFrom, id: "wamid.in.1", timestamp: "1734568000", type: "text", text: { body: "سلام" } });
    assert.equal(sentPayloads.length, countBefore, "duplicate wamid must not trigger duplicate replies");
  });

  await ok("interactive list_reply and button_reply route through shared customer-bale flow (tracking -> back to menu)", async () => {
    const before = sentPayloads.length;
    // Tap menuTrack via list_reply carrying btn:<fullLabel>
    await postWaMsg({
      from: waFrom,
      id: "wamid.in.2",
      timestamp: "1734568010",
      type: "interactive",
      interactive: { type: "list_reply", list_reply: { id: "btn:" + CB.CB_TEXTS.menuTrack, title: WA.truncateWa(CB.CB_TEXTS.menuTrack, 24) } },
    });
    assert.ok(sentPayloads.length > before, "tracking reply sent");
    const trackReply = sentPayloads.at(-1);
    // cb_back has 1 button ("بازگشت به منوی اصلی" = 19 chars <= 20) → interactive reply button!
    assert.equal(trackReply.type, "interactive");
    assert.equal(trackReply.interactive.type, "button");
    assert.equal(trackReply.interactive.action.buttons[0].reply.title.length <= 20, true);

    const beforeBack = sentPayloads.length;
    await postWaMsg({
      from: waFrom,
      id: "wamid.in.3",
      timestamp: "1734568020",
      type: "interactive",
      interactive: { type: "button_reply", button_reply: { id: "btn:" + CB.CB_TEXTS.backMenu, title: CB.CB_TEXTS.backMenu } },
    });
    assert.ok(sentPayloads.length > beforeBack, "back to menu sent");
    assert.equal(sentPayloads.at(-1).interactive.type, "list");
  });

  await ok("unknown Iranian WhatsApp number creates a new lead with source «واتساپ»", async () => {
    const freshPhone = "09398765432";
    const freshWa = "989398765432";
    assert.equal(queryRow("SELECT id FROM customers WHERE phone=?", [freshPhone]), undefined);
    await postWaMsg({ from: freshWa, id: "wamid.lead.1", timestamp: "1734568100", type: "text", text: { body: "سلام" } }, "سارا احمدی");
    const lead = queryRow("SELECT * FROM customers WHERE phone=?", [freshPhone]);
    assert.ok(lead, "new lead created");
    assert.ok(String(lead.description || "").includes("واتساپ"), "lead source mentions واتساپ: " + lead.description);
  });

  await ok("non-Iranian WhatsApp number receives graceful text fallback for contact keyboard (no request_contact button)", async () => {
    const intlWa = "12345550199";
    const before = sentPayloads.length;
    await postWaMsg({ from: intlWa, id: "wamid.intl.1", timestamp: "1734568200", type: "text", text: { body: "سلام" } }, "Intl User");
    assert.ok(sentPayloads.length > before);
    const reply = sentPayloads.at(-1);
    assert.equal(reply.type, "text");
    assert.ok(reply.text.body.includes("۰۹"), "prompts user to type Iranian mobile number");
  });

  await ok("inbound WhatsApp image downloads via Graph API GET /v21.0/{media_id} + Bearer token and stores in filesDir", async () => {
    const res = WA.handleWaWebhookPayload({
      object: "whatsapp_business_account",
      entry: [{
        id: WA_WABA_ID,
        changes: [{
          field: "messages",
          value: {
            messaging_product: "whatsapp",
            metadata: { phone_number_id: WA_PHONE_ID },
            contacts: [{ profile: { name: "علی رضایی" }, wa_id: waFrom }],
            messages: [{ from: waFrom, id: "wamid.img.1", timestamp: "1734568300", type: "image", image: { id: "media_img_1", mime_type: "image/jpeg", caption: "کارت ملی" } }],
          },
        }],
      }],
    }, { autoDownloadMedia: false });
    assert.equal(res.pendingFiles.length, 1);
    await WA.copyWaInboundFile(WA.waBotRow(), WA.waOpenConfig(), res.pendingFiles[0]);
    const msgRow = queryRow("SELECT * FROM bale_bot_messages WHERE id=?", [res.pendingFiles[0]]);
    assert.equal(msgRow.file_state, "stored");
    assert.ok(fs.existsSync(path.join(process.env.BALE_BOT_FILES_DIR, msgRow.file_path)));
    assert.equal(mediaFetches.length, 2);
  });

  await ok("outbound markup conversion enforces every Meta Cloud API limit (1-3 reply buttons, 4-10 list, >10 numbered text, long titles, long body, contact, URL)", async () => {
    // 1. 1-3 short buttons -> reply buttons (cb_identity_confirm: بله / خیر)
    const pShort = WA.buildWaOutboundPayload(waFrom, "آیا اطلاعات درست است؟", "cb_identity_confirm");
    assert.equal(pShort.type, "interactive");
    assert.equal(pShort.interactive.type, "button");
    assert.equal(pShort.interactive.action.buttons.length, 2);
    assert.ok(pShort.interactive.action.buttons.every((b) => b.reply.title.length <= 20));

    // 2. 4 buttons -> list (cb_menu)
    const pList = WA.buildWaOutboundPayload(waFrom, "منوی اصلی", "cb_menu");
    assert.equal(pList.type, "interactive");
    assert.equal(pList.interactive.type, "list");
    assert.equal(pList.interactive.action.sections[0].rows.length, 4);
    assert.ok(pList.interactive.action.sections[0].rows.every((r) => r.title.length <= 24));

    // 3. >10 buttons -> numbered text fallback
    const manyRows = Array.from({ length: 12 }, (_, i) => [{ text: `طرح تسهیلاتی شماره ${i + 1}` }]);
    const pMany = WA.buildWaPayloadFromMarkup(waFrom, "طرح‌ها:", { keyboard: manyRows });
    assert.equal(pMany.type, "text");
    assert.ok(pMany.text.body.includes("1. ") && pMany.text.body.includes("12. "));
    assert.ok(pMany.text.body.length <= 4096);

    // 3b. <=3 buttons with a title >20 chars -> list (never violates 20-char reply button cap)
    const pLongTitle = WA.buildWaPayloadFromMarkup(waFrom, "انتخاب کنید", {
      keyboard: [[{ text: "یک عنوان طولانی بیش از بیست کاراکتر برای تست" }, { text: "گزینه دوم" }]],
    });
    assert.equal(pLongTitle.type, "interactive");
    assert.equal(pLongTitle.interactive.type, "list");
    assert.ok(pLongTitle.interactive.action.sections[0].rows[0].title.length <= 24);
    assert.ok(pLongTitle.interactive.action.sections[0].rows[0].description.length <= 72);

    // 4. Long body (>1024 chars) with buttons -> numbered text fallback (never exceeds Meta's 1024 interactive body cap)
    const pLongBody = WA.buildWaOutboundPayload(waFrom, "الف".repeat(1200), "cb_menu");
    assert.equal(pLongBody.type, "text");
    assert.ok(pLongBody.text.body.length <= 4096);

    // 5. Contact keyboard -> text with mobile prompt
    const pContact = WA.buildWaOutboundPayload(waFrom, "سلام", "contact");
    assert.equal(pContact.type, "text");
    assert.ok(pContact.text.body.includes("۰۹"));

    // 6. Sign reminder inline URL keyboard -> text with preview_url: true
    const pUrl = WA.buildWaPayloadFromMarkup(waFrom, "لطفاً قرارداد را امضا کنید", {
      inline_keyboard: [[{ text: "امضای قرارداد", url: "https://nafisvam.com/sign/abc" }]],
    });
    assert.equal(pUrl.type, "text");
    assert.equal(pUrl.text.preview_url, true);
    assert.ok(pUrl.text.body.includes("https://nafisvam.com/sign/abc"));
  });

  await ok("flag back OFF: immediately disables webhook without restart", async () => {
    flag(P.WA_FLOW_FLAG, "0");
    const before = sentPayloads.length;
    const g = await httpReq(port, "GET", `/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=${WA_VERIFY_TOKEN}&hub.challenge=ch_off`);
    assert.equal(g.status, 403);
    await postWaMsg({ from: waFrom, id: "wamid.after.off", timestamp: "1734568400", type: "text", text: { body: "سلام" } });
    assert.equal(sentPayloads.length, before);
  });

  await ok("zero real network calls and zero secrets leaked in DB or logs", async () => {
    assert.equal(realNet, 0, "global fetch was never called");
    const blob = JSON.stringify(queryRows("SELECT * FROM bale_bot_log")) +
      JSON.stringify(queryRows("SELECT * FROM bale_bot_messages ORDER BY id DESC LIMIT 200"));
    for (const secret of [WA_ACCESS_TOKEN, WA_APP_SECRET, WA_VERIFY_TOKEN]) {
      assert.ok(!blob.includes(secret), "secret found in DB/logs");
    }
  });
} catch (e) {
  failed++;
  console.log("not ok - fixture crashed ::", String(e?.stack || e));
} finally {
  if (server) await new Promise((r) => server.close(r));
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
}
console.log("# passed " + passed + (failed ? " failed " + failed : ""));
process.exit(failed ? 1 : 0);
