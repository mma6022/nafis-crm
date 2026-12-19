// Meta Instagram Messaging API adapter + Meta-safe KYC web wizard + Privacy Policy / Data Deletion
// Runs 100% offline on a throwaway copy of masked.db under unshare -rn; global fetch throws.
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

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "meta-ig-kyc-fx-"));
const dbPath = path.join(dir, "crm.db");
fs.copyFileSync(src, dbPath);
fs.chmodSync(dbPath, 0o600);
const keyFile = path.join(dir, "bot.key");
fs.writeFileSync(keyFile, crypto.randomBytes(32).toString("hex"), { mode: 0o600 });

for (const k of Object.keys(process.env)) {
  if (/IPPANEL|TELEGRAM|SMS|RELAY|BALE|OPENAI|DEEPSEEK|KAVENEGAR|VOIP|ISSABEL|SAPI|ICS24|SHAHKAR|WHATSAPP|INSTAGRAM/i.test(k)) {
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
      res.on("end", () => resolve({
        status: res.statusCode,
        contentType: res.headers["content-type"] || "",
        text: Buffer.concat(chunks).toString("utf8"),
      }));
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
  const IG = await import("../src/lib/instagram-bot.ts");
  const KYC = await import("../src/lib/meta-kyc.ts");
  const { nidFromNine } = await import("../src/lib/bale-identity-parse.ts");
  const igWebhookRouter = (await import("../src/routes/instagram-webhook.ts")).default;
  const waWebhookRouter = (await import("../src/routes/whatsapp-webhook.ts")).default;
  const { mountMetaKycRoutes } = await import("../src/routes/meta-kyc.ts");
  const { mountMetaLegalRoutes } = await import("../src/routes/meta-legal.ts");
  BB._resetSchemaFlagForTests();

  const flag = (k, v) =>
    v == null
      ? execute("DELETE FROM call_queue_settings WHERE key=?", [k])
      : execute("INSERT OR REPLACE INTO call_queue_settings(key,value,updated_at) VALUES(?,?,?)", [k, String(v), new Date().toISOString()]);

  BB.ensureBaleBotSchema();
  BC.ensureBaleContactSchema();
  CB.ensureCustomerBaleSchema();
  S.ensureSbSchema();
  KYC.ensureMetaKycSchema();
  BB.setPlatformSendHook(S.sbAttemptPlatformSend);
  const env = { BALE_BOT_KEY_FILE: keyFile };
  IG.setIgEnv(() => env);
  WA.setWaEnv(() => env);

  flag("flag.bale_bot", "1");
  flag(BC.BC_FLAG, "1");
  flag("flag.customer_bale_tracking", "1");
  flag("flag.customer_bale_filing", "1");
  flag("flag.customer_bale_identity_steps", "1");

  const IG_ACCOUNT_ID = "17841480812777263";
  const IG_ACCESS_TOKEN = "IGAAFixtureSecretToken0123456789abcdefghijklmnopqrstuvwxyz";
  const IG_APP_SECRET = "ig_fixture_app_secret_9876543210";
  const IG_VERIFY_TOKEN = "ig_fixture_verify_tok_12345";

  const WA_PHONE_ID = "1579072178612153";
  const WA_ACCESS_TOKEN = "EAAFixtureWaToken0123456789abcdefghijklmnopqrstuvwxyz";
  const WA_APP_SECRET = "wa_fixture_app_secret_9876543210";
  const WA_VERIFY_TOKEN = "wa_fixture_verify_tok_12345";

  const igSentPayloads = [];
  const waSentPayloads = [];
  let outSeq = 1;

  IG.setIgFetch(async (url, init = {}) => {
    const auth = init?.headers?.Authorization || init?.headers?.authorization;
    assert.equal(auth, "Bearer " + IG_ACCESS_TOKEN);
    assert.equal(url, `${IG.IG_GRAPH_BASE}/${IG_ACCOUNT_ID}/messages`);
    const body = JSON.parse(init.body);
    igSentPayloads.push(body);
    return {
      ok: true,
      status: 200,
      json: async () => ({ recipient_id: body.recipient?.id, message_id: `mid.ig.out.${outSeq++}` }),
    };
  });

  WA.setWaFetch(async (url, init = {}) => {
    const auth = init?.headers?.Authorization || init?.headers?.authorization;
    assert.equal(auth, "Bearer " + WA_ACCESS_TOKEN);
    assert.equal(url, `${WA.WA_GRAPH_BASE}/${WA_PHONE_ID}/messages`);
    const body = JSON.parse(init.body);
    waSentPayloads.push(body);
    return {
      ok: true,
      status: 200,
      json: async () => ({ messaging_product: "whatsapp", messages: [{ id: `wamid.out.${outSeq++}` }] }),
    };
  });

  // Mount routes on ephemeral Unix socket Express server
  const app = express();
  app.use("/api/instagram/webhook", express.raw({ type: "application/json", limit: "1mb" }), igWebhookRouter);
  app.use("/api/whatsapp/webhook", express.raw({ type: "application/json", limit: "1mb" }), waWebhookRouter);
  mountMetaKycRoutes(app);
  mountMetaLegalRoutes(app);
  const socketPath = path.join(dir, "meta.sock");
  server = http.createServer(app);
  await new Promise((res) => server.listen(socketPath, res));

  const flushAll = async () => {
    await CB.cbDrainInbound();
    const pending = queryRows("SELECT id FROM bale_bot_messages WHERE dir='out' AND status='sending' ORDER BY id");
    for (const r of pending) await BB.attemptSend(r.id);
  };

  /* 1. Instagram config sealing & masking */
  await ok("igSaveConfig seals credentials in bale_bots user_id=-5 and never exposes secrets", async () => {
    assert.equal(P.flowFlagOn("instagram"), false, "flag.instagram_bot_flow_v1 must default OFF");
    const view = IG.igSaveConfig(1, {
      igAccountId: IG_ACCOUNT_ID,
      pageId: "1443764474296718",
      accessToken: IG_ACCESS_TOKEN,
      appSecret: IG_APP_SECRET,
      verifyToken: IG_VERIFY_TOKEN,
      username: "@Nafisvam_official",
    });
    assert.equal(view.connected, true);
    assert.equal(view.flagOn, false);
    assert.equal(view.igAccountId, IG_ACCOUNT_ID);
    assert.equal(view.username, "Nafisvam_official");
    assert.equal(view.hasAccessToken, true);
    assert.equal(view.hasAppSecret, true);
    assert.equal(view.hasVerifyToken, true);
    const jsonView = JSON.stringify(view);
    assert.ok(!jsonView.includes(IG_ACCESS_TOKEN));
    assert.ok(!jsonView.includes(IG_APP_SECRET));
    assert.ok(!jsonView.includes(IG_VERIFY_TOKEN));
    const row = queryRow("SELECT user_id, status, token_ct FROM bale_bots WHERE user_id=?", [IG.IG_SENTINEL]);
    assert.equal(row.status, "platform_on");
    assert.ok(row.token_ct && !row.token_ct.includes(IG_ACCESS_TOKEN));
  });

  /* 2. Instagram webhook GET verify (flag OFF / valid / invalid) */
  await ok("Instagram GET webhook verification: flag OFF -> 403; flag ON valid -> 200 raw challenge; mismatch -> 403", async () => {
    const offRes = await httpReq(
      socketPath,
      "GET",
      `/api/instagram/webhook?hub.mode=subscribe&hub.verify_token=${IG_VERIFY_TOKEN}&hub.challenge=ch_ig_1`,
    );
    assert.equal(offRes.status, 403);

    flag(IG.IG_FLOW_FLAG, "1");
    assert.equal(P.flowFlagOn("instagram"), true);

    const okRes = await httpReq(
      socketPath,
      "GET",
      `/api/instagram/webhook?hub.mode=subscribe&hub.verify_token=${IG_VERIFY_TOKEN}&hub.challenge=ch_ig_999`,
    );
    assert.equal(okRes.status, 200);
    assert.equal(okRes.text, "ch_ig_999");

    const badRes = await httpReq(
      socketPath,
      "GET",
      "/api/instagram/webhook?hub.mode=subscribe&hub.verify_token=wrong_tok&hub.challenge=ch_ig_999",
    );
    assert.equal(badRes.status, 403);
  });

  /* 3. Instagram POST HMAC check & echo/delivery/read ignored */
  await ok("Instagram POST webhook verifies X-Hub-Signature-256 and cleanly ignores echo/delivery/read", async () => {
    const raw = Buffer.from(JSON.stringify({
      object: "instagram",
      entry: [{
        id: IG_ACCOUNT_ID,
        messaging: [
          { sender: { id: "ig_user_1" }, recipient: { id: IG_ACCOUNT_ID }, timestamp: 1734500000000, message: { mid: "mid.echo.1", text: "echo", is_echo: true } },
          { sender: { id: "ig_user_1" }, recipient: { id: IG_ACCOUNT_ID }, timestamp: 1734500001000, delivery: { mids: ["mid.1"] } },
          { sender: { id: "ig_user_1" }, recipient: { id: IG_ACCOUNT_ID }, timestamp: 1734500002000, read: { watermark: 1734500002000 } },
        ],
      }],
    }));

    const noSig = await httpReq(socketPath, "POST", "/api/instagram/webhook", { "Content-Type": "application/json" }, raw);
    assert.equal(noSig.status, 401);

    const badSig = await httpReq(socketPath, "POST", "/api/instagram/webhook", {
      "Content-Type": "application/json",
      "X-Hub-Signature-256": sign(raw, "wrong_secret"),
    }, raw);
    assert.equal(badSig.status, 401);

    const okSig = await httpReq(socketPath, "POST", "/api/instagram/webhook", {
      "Content-Type": "application/json",
      "X-Hub-Signature-256": sign(raw, IG_APP_SECRET),
    }, raw);
    assert.equal(okSig.status, 200);
    assert.equal(queryRow("SELECT COUNT(*) n FROM bale_bot_chats WHERE chat_id='ig_user_1'").n, 0, "echo/delivery/read must not create chats");
  });

  /* 4. Instagram outbound markup mapping (Quick Replies <=13, <=20-char titles, >13 text fallback, Generic Template web_url) */
  await ok("Instagram outbound payload builder maps Quick Replies, >13 fallback, and Generic Template web_url", async () => {
    const qr = IG.buildIgPayloadFromMarkup("ig_u1", "منو", {
      keyboard: [[{ text: "پیگیری پرونده‌ی تسهیلات" }], [{ text: "ثبت درخواست" }, { text: "گفتگو با کارشناس" }]],
    });
    assert.equal(qr.message.quick_replies.length, 3);
    for (const b of qr.message.quick_replies) {
      assert.equal(b.content_type, "text");
      assert.ok(b.title.length <= 20, "quick reply title must be <=20 chars: " + b.title);
    }

    const many = IG.buildIgPayloadFromMarkup("ig_u1", "فهرست", {
      keyboard: Array.from({ length: 14 }, (_, i) => [{ text: `طرح ${i + 1}` }]),
    });
    assert.equal(many.message.quick_replies, undefined);
    assert.ok(many.message.text.includes("14. طرح 14"));

    const cta = IG.buildIgOutboundPayload("ig_u1", "درخواست تسهیلات\nتکمیل در سایت", "meta_kyc_url:abcdef1234567890");
    assert.equal(cta.message.attachment.type, "template");
    assert.equal(cta.message.attachment.payload.template_type, "generic");
    assert.equal(cta.message.attachment.payload.elements[0].buttons[0].type, "web_url");
    assert.equal(cta.message.attachment.payload.elements[0].buttons[0].url, "https://crm.nafisvam.com/meta-kyc/abcdef1234567890");
  });

  /* 5. Instagram inbound text / quick_reply / postback -> «درخواست تسهیلات» mints meta_kyc_sessions & sends Generic Template CTA URL */
  let igKycToken = null;
  await ok("Instagram «درخواست تسهیلات» (postback/quick_reply) mints meta_kyc_sessions token & sends web_url CTA", async () => {
    igSentPayloads.length = 0;
    const raw = Buffer.from(JSON.stringify({
      object: "instagram",
      entry: [{
        id: IG_ACCOUNT_ID,
        messaging: [{
          sender: { id: "ig_cust_1001" },
          recipient: { id: IG_ACCOUNT_ID },
          timestamp: 1734500100000,
          postback: { mid: "mid.pb.1", title: "درخواست تسهیلات", payload: "درخواست تسهیلات" },
        }],
      }],
    }));
    const res = await httpReq(socketPath, "POST", "/api/instagram/webhook", {
      "Content-Type": "application/json",
      "X-Hub-Signature-256": sign(raw, IG_APP_SECRET),
    }, raw);
    assert.equal(res.status, 200);
    await flushAll();

    const sess = queryRow("SELECT * FROM meta_kyc_sessions WHERE platform='instagram' AND chat_id='ig_cust_1001'");
    assert.ok(sess && sess.token, "meta_kyc_sessions row must be created for Instagram");
    assert.equal(sess.status, "pending");
    igKycToken = sess.token;

    assert.ok(igSentPayloads.length >= 1, "Instagram CTA message must be sent");
    const ctaMsg = igSentPayloads[igSentPayloads.length - 1];
    assert.equal(ctaMsg.message.attachment.type, "template");
    assert.equal(ctaMsg.message.attachment.payload.template_type, "generic");
    const btn = ctaMsg.message.attachment.payload.elements[0].buttons[0];
    assert.equal(btn.type, "web_url");
    assert.equal(btn.url, `https://crm.nafisvam.com/meta-kyc/${igKycToken}`);
  });

  /* 6. WhatsApp «درخواست تسهیلات» mints meta_kyc_sessions & sends official WhatsApp cta_url interactive message */
  let waKycToken = null;
  await ok("WhatsApp «درخواست تسهیلات» mints meta_kyc_sessions token & sends official WhatsApp cta_url button", async () => {
    flag(WA.WA_FLOW_FLAG, "1");
    WA.waSaveConfig(1, {
      accessToken: WA_ACCESS_TOKEN,
      appSecret: WA_APP_SECRET,
      verifyToken: WA_VERIFY_TOKEN,
      phoneNumberId: WA_PHONE_ID,
      displayName: "Nafis Financial Group",
    });

    waSentPayloads.length = 0;
    const raw = Buffer.from(JSON.stringify({
      object: "whatsapp_business_account",
      entry: [{
        id: "1950314222445020",
        changes: [{
          field: "messages",
          value: {
            messaging_product: "whatsapp",
            metadata: { phone_number_id: WA_PHONE_ID },
            contacts: [{ wa_id: "989001112233", profile: { name: "مشتری تست" } }],
            messages: [{ from: "989001112233", id: "wamid.kyc.1", timestamp: "1734500200", type: "text", text: { body: "سلام" } }],
          },
        }],
      }],
    }));
    const r1 = await httpReq(socketPath, "POST", "/api/whatsapp/webhook", {
      "Content-Type": "application/json",
      "X-Hub-Signature-256": sign(raw, WA_APP_SECRET),
    }, raw);
    assert.equal(r1.status, 200);
    await flushAll();

    // Now customer taps «ثبت درخواست»
    waSentPayloads.length = 0;
    const raw2 = Buffer.from(JSON.stringify({
      object: "whatsapp_business_account",
      entry: [{
        id: "1950314222445020",
        changes: [{
          field: "messages",
          value: {
            messaging_product: "whatsapp",
            metadata: { phone_number_id: WA_PHONE_ID },
            contacts: [{ wa_id: "989001112233", profile: { name: "مشتری تست" } }],
            messages: [{ from: "989001112233", id: "wamid.kyc.2", timestamp: "1734500210", type: "text", text: { body: "ثبت درخواست" } }],
          },
        }],
      }],
    }));
    const r2 = await httpReq(socketPath, "POST", "/api/whatsapp/webhook", {
      "Content-Type": "application/json",
      "X-Hub-Signature-256": sign(raw2, WA_APP_SECRET),
    }, raw2);
    assert.equal(r2.status, 200);
    await flushAll();

    const sess = queryRow("SELECT * FROM meta_kyc_sessions WHERE platform='whatsapp' AND chat_id='989001112233'");
    assert.ok(sess && sess.token, "meta_kyc_sessions row must be created for WhatsApp");
    waKycToken = sess.token;

    const ctaMsg = waSentPayloads.find((p) => p.type === "interactive" && p.interactive?.type === "cta_url");
    assert.ok(ctaMsg, "WhatsApp must send official interactive cta_url message");
    assert.equal(ctaMsg.interactive.action.name, "cta_url");
    assert.equal(ctaMsg.interactive.action.parameters.url, `https://crm.nafisvam.com/meta-kyc/${waKycToken}`);
  });

  /* 7. Bale & Telegram stay 100% unchanged (in-chat flow, NO meta_kyc_sessions created) */
  await ok("Bale «ثبت درخواست» stays 100% in-chat (no meta_kyc_sessions row, no CTA URL)", async () => {
    const beforeCount = queryRow("SELECT COUNT(*) n FROM meta_kyc_sessions").n;
    const baleBot = queryRow("SELECT * FROM bale_bots WHERE user_id=0") || (() => {
      const id = execute("INSERT INTO bale_bots(user_id,token_ct,token_key_id,bot_name,status,created_at,updated_at) VALUES(0,'t','k','نفیس وام','on',?,?)", [new Date().toISOString(), new Date().toISOString()]);
      return queryRow("SELECT * FROM bale_bots WHERE id=?", [id]);
    })();
    const cust = queryRow("SELECT id, name FROM customers LIMIT 1");
    const chatId = execute("INSERT INTO bale_bot_chats(bot_id,chat_id,bale_user_id,customer_id,created_at) VALUES(?,'bale_unchanged_1','bale_unchanged_1',?,?)", [baleBot.id, cust.id, new Date().toISOString()]);
    const chat = queryRow("SELECT * FROM bale_bot_chats WHERE id=?", [chatId]);

    const reply = await CB.cbHandleInbound({
      chat,
      bot: baleBot,
      customerId: cust.id,
      customerName: cust.name || "مشتری",
      text: CB.CB_TEXTS.menuApply,
    });
    assert.ok(reply && reply.keyboard !== null);
    assert.ok(!String(reply.keyboard).startsWith(KYC.META_KYC_KB_PREFIX), "Bale must NOT receive Meta KYC web link");
    const afterCount = queryRow("SELECT COUNT(*) n FROM meta_kyc_sessions").n;
    assert.equal(afterCount, beforeCount, "Bale must NOT create meta_kyc_sessions");
  });

  /* 8. Full /meta-kyc/:token web wizard flow (0900 mobile, checksum, Jalali, Shahkar, OTP, handback to Instagram chat) */
  await ok("Full /meta-kyc/:token web wizard: HTML page, 0900 mobile accepted, validation, OTP verify, and Instagram handback", async () => {
    // 8a. HTML page
    const pageRes = await httpReq(socketPath, "GET", `/meta-kyc/${igKycToken}`);
    assert.equal(pageRes.status, 200);
    assert.ok(pageRes.contentType.includes("text/html"));
    assert.ok(pageRes.text.includes('dir="rtl"'));
    assert.ok(pageRes.text.includes("مرحله ۱ از ۴"));
    assert.ok(pageRes.text.includes("مرحله ۲ از ۴"));
    assert.ok(pageRes.text.includes("مرحله ۳ از ۴"));
    assert.ok(pageRes.text.includes("/privacy-policy"));

    // 8b. Public state GET (no PII)
    const st1 = await httpReq(socketPath, "GET", `/api/public/meta-kyc/${igKycToken}`);
    assert.equal(st1.status, 200);
    const st1Json = JSON.parse(st1.text);
    assert.equal(st1Json.status, "pending");
    assert.equal(st1Json.step, 1);
    assert.equal(st1Json.platform, "instagram");

    // 8c. Validation errors: bad mobile, bad checksum, bad Jalali date
    const validNid = nidFromNine("001234567");
    const badMob = await httpReq(socketPath, "POST", `/api/public/meta-kyc/${igKycToken}/identity`, { "Content-Type": "application/json" }, JSON.stringify({
      mobile: "08123456789", nationalId: validNid, birthDate: "1370/05/14",
    }));
    assert.equal(badMob.status, 400);

    const badNid = await httpReq(socketPath, "POST", `/api/public/meta-kyc/${igKycToken}/identity`, { "Content-Type": "application/json" }, JSON.stringify({
      mobile: "09001234567", nationalId: "1111111111", birthDate: "1370/05/14",
    }));
    assert.equal(badNid.status, 400);

    const badBirth = await httpReq(socketPath, "POST", `/api/public/meta-kyc/${igKycToken}/identity`, { "Content-Type": "application/json" }, JSON.stringify({
      mobile: "09001234567", nationalId: validNid, birthDate: "not-a-date",
    }));
    assert.equal(badBirth.status, 400);

    // 8d. Mock identity + Shahkar + credit-score OTP provider (0 real calls)
    let shahkarResult = "mismatch";
    let otpCalls = 0;
    KYC.setMetaKycDepsForTests({
      identityFn: () => async () => "ok",
      creditFns: (customerId) => ({
        shahkarFn: async () => shahkarResult,
        creditStartFn: async () => { otpCalls++; return "otp"; },
        creditValidateFn: async (code) => (code === "654321" ? "ok" : "wrong"),
        creditResendFn: async () => "sent",
        creditRefreshFn: async () => {
          execute("UPDATE customers SET credit_rank='A1' WHERE id=?", [customerId]);
          return "ready";
        },
      }),
    });

    // Shahkar mismatch -> 422
    const misRes = await httpReq(socketPath, "POST", `/api/public/meta-kyc/${igKycToken}/identity`, { "Content-Type": "application/json" }, JSON.stringify({
      mobile: "09001234567", nationalId: validNid, birthDate: "1370/05/14",
    }));
    assert.equal(misRes.status, 422);

    // Valid 0900 mobile + valid national ID + valid Jalali birth date -> 200 & OTP sent
    shahkarResult = "match";
    const idOk = await httpReq(socketPath, "POST", `/api/public/meta-kyc/${igKycToken}/identity`, { "Content-Type": "application/json" }, JSON.stringify({
      mobile: "۰۹۰۰۱۲۳۴۵۶۷", nationalId: validNid, birthDate: "۱۳۷۰/۰۵/۱۴",
    }));
    assert.equal(idOk.status, 200, "0900 mobile with Persian digits must be accepted: " + idOk.text);
    const idOkJson = JSON.parse(idOk.text);
    assert.equal(idOkJson.step, 3);
    assert.equal(idOkJson.otpSent, true);
    assert.equal(idOkJson.maskedMobile, "0900***4567");
    assert.equal(otpCalls, 1);

    // Wrong OTP -> 400
    const wrongOtp = await httpReq(socketPath, "POST", `/api/public/meta-kyc/${igKycToken}/verify-otp`, { "Content-Type": "application/json" }, JSON.stringify({ code: "000000" }));
    assert.equal(wrongOtp.status, 400);

    // Right OTP -> 200, completed, linked to Instagram chat, step-3 handback message sent to Instagram!
    igSentPayloads.length = 0;
    const okOtp = await httpReq(socketPath, "POST", `/api/public/meta-kyc/${igKycToken}/verify-otp`, { "Content-Type": "application/json" }, JSON.stringify({ code: "۶۵۴۳۲۱" }));
    assert.equal(okOtp.status, 200, okOtp.text);
    const okOtpJson = JSON.parse(okOtp.text);
    assert.equal(okOtpJson.status, "completed");
    assert.equal(okOtpJson.step, 4);

    await flushAll();
    const igChat = queryRow("SELECT * FROM bale_bot_chats WHERE chat_id='ig_cust_1001'");
    assert.ok(igChat.customer_id, "Instagram chat must be linked to customer after KYC completion");
    const filing = queryRow("SELECT * FROM customer_bale_filings WHERE chat_row=?", [igChat.id]);
    assert.equal(filing.identity_status, "ok");
    assert.equal(filing.credit_status, "ok");
    assert.equal(filing.step, 3);
    assert.ok(igSentPayloads.length >= 1, "Continuation step-3 message must be delivered to Instagram chat");

    // Re-submitting completed token -> 409
    const reuse = await httpReq(socketPath, "POST", `/api/public/meta-kyc/${igKycToken}/verify-otp`, { "Content-Type": "application/json" }, JSON.stringify({ code: "654321" }));
    assert.equal(reuse.status, 409);
  });

  /* 9. Expired & invalid tokens rejected */
  await ok("Expired token returns 410 and unknown token returns 404", async () => {
    const expiredSess = KYC.createMetaKycSession({
      platform: "whatsapp",
      chatId: "989001112233",
      chatRow: 1,
      botId: 1,
      ttlMs: -5000,
    });
    const expRes = await httpReq(socketPath, "GET", `/api/public/meta-kyc/${expiredSess.token}`);
    assert.equal(expRes.status, 410);

    const notFound = await httpReq(socketPath, "GET", "/api/public/meta-kyc/nonexistenttoken123456");
    assert.equal(notFound.status, 404);
  });

  /* 10. Public Privacy Policy & Data Deletion pages (no auth, bilingual Persian + English) */
  await ok("GET /privacy-policy, GET /data-deletion, and POST /api/meta/data-deletion work without auth", async () => {
    const pp = await httpReq(socketPath, "GET", "/privacy-policy");
    assert.equal(pp.status, 200);
    assert.ok(pp.contentType.includes("text/html"));
    assert.ok(pp.text.includes("بهینه فام نفیس"));
    assert.ok(pp.text.includes("Nafis Financial Group"));
    assert.ok(pp.text.includes("Nafisvam_official"));
    assert.ok(pp.text.includes("nafisvam.com"));
    assert.ok(pp.text.includes("info@nafisvam.com"));
    assert.ok(!pp.text.includes("support@nafisvam.com"));
    assert.ok(!pp.text.includes("niroomand360@gmail.com"));
    const fontRes = await httpReq(socketPath, "GET", "/fonts/vazirmatn-arabic-84a382e4.woff2");
    assert.equal(fontRes.status, 200);
    assert.ok(fontRes.contentType.includes("font/woff2"));
    assert.ok(pp.text.includes("/data-deletion"));

    const dd = await httpReq(socketPath, "GET", "/data-deletion?code=nfg_del_test1234");
    assert.equal(dd.status, 200);
    assert.ok(dd.text.includes("حذف اطلاعات کاربری"));
    assert.ok(dd.text.includes("User Data Deletion"));
    assert.ok(dd.text.includes("nfg_del_test1234"));

    const cb = await httpReq(
      socketPath,
      "POST",
      "/api/meta/data-deletion",
      { "Content-Type": "application/x-www-form-urlencoded" },
      "signed_request=dummy_sig.dummy_payload",
    );
    assert.equal(cb.status, 200);
    const cbJson = JSON.parse(cb.text);
    assert.ok(cbJson.confirmation_code && cbJson.confirmation_code.startsWith("nfg_del_"));
    assert.ok(cbJson.url.includes(`/data-deletion?code=${cbJson.confirmation_code}`));
  });

  /* 11. Zero real network calls & zero secrets leaked */
  await ok("zero real network calls and zero secrets leaked in DB or logs", async () => {
    assert.equal(realNet, 0, "global fetch must never be called");
    const logs = JSON.stringify(queryRows("SELECT * FROM bale_bot_log")) + JSON.stringify(queryRows("SELECT * FROM bale_bot_messages ORDER BY id DESC LIMIT 200"));
    assert.ok(!logs.includes(IG_ACCESS_TOKEN));
    assert.ok(!logs.includes(IG_APP_SECRET));
    assert.ok(!logs.includes(IG_VERIFY_TOKEN));
  });
} finally {
  if (server) await new Promise((r) => server.close(r));
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log(`# passed ${passed}${failed ? ` failed ${failed}` : ""}`);
process.exit(failed ? 1 : 0);
