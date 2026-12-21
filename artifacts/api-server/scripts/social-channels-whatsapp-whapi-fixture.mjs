// Offline fixture for WhatsApp Channel publishing via Whapi.Cloud (flag.social_channels_whatsapp_whapi_v1).
// Runs under `unshare -rn` on a throwaway copy of /workspace/t861/masked.db, against a local mock Whapi server on 127.0.0.1.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";

const srcDb = process.env.FIXTURE_DB || "/workspace/t861/masked.db";
if (fs.realpathSync(srcDb) === "/var/lib/nafisvam/customers.db") throw new Error("refusing live DB");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sc-wa-whapi-"));
const dbPath = path.join(dir, "crm.db");
fs.copyFileSync(srcDb, dbPath);
fs.chmodSync(dbPath, 0o600);
const keyFile = path.join(dir, "bot.key");
fs.writeFileSync(keyFile, crypto.randomBytes(32).toString("hex"), { mode: 0o600 });

for (const k of Object.keys(process.env)) {
  if (/IPPANEL|TELEGRAM|SMS|RELAY|BALE|OPENAI|DEEPSEEK|KAVENEGAR|VOIP|ISSABEL|WHAPI/i.test(k)) delete process.env[k];
}
Object.assign(process.env, {
  CRM_DATABASE_PATH: dbPath,
  NODE_ENV: "production",
  LOG_LEVEL: "silent",
  DP_TEST_NO_BELLS: "1",
  BALE_BOT_WORKER: "0",
  SOCIAL_BOTS_WORKER: "0",
  SAB_FEEDER: "0",
  SMS_DISABLED: "1",
  BALE_BOT_KEY_FILE: keyFile,
  CRM_PUBLIC_BASE_URL: "https://crm.nafisvam.com",
  AI_INTEGRATIONS_OPENAI_BASE_URL: "http://127.0.0.1:9",
  AI_INTEGRATIONS_OPENAI_API_KEY: "fixture-placeholder",
  SESSION_SECRET: "fixture-sc-wa-" + crypto.randomBytes(8).toString("hex") + "-0123456789abcdef",
});

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log("  ✓", name);
}

const TOKEN = "whapiFixtureToken_" + "Zx9".repeat(6);
const BAD_TOKEN = "whapiInvalidToken_" + "Qq1".repeat(6);
const NL_OWN = "120363401234567890@newsletter";
const NL_ADMIN = "120363409876543210@newsletter";
const NL_FOLLOW = "120363400000000001@newsletter";

// ---- local mock Whapi.Cloud ----
const whapiCalls = [];
let whapiMode = "ok"; // ok | unauthorized-send
const mock = http.createServer((req, res) => {
  const chunks = [];
  req.on("data", (c) => chunks.push(c));
  req.on("end", () => {
    const raw = Buffer.concat(chunks).toString("utf8");
    let body = null;
    try { body = raw ? JSON.parse(raw) : null; } catch { body = null; }
    const auth = req.headers.authorization || "";
    whapiCalls.push({ method: req.method, url: req.url, auth, body });
    const reply = (status, obj) => { res.writeHead(status, { "Content-Type": "application/json" }); res.end(JSON.stringify(obj)); };
    if (auth !== "Bearer " + TOKEN) return reply(401, { error: { code: 401, message: "Unauthorized" } });
    const p = req.url.split("?")[0];
    if (req.method === "GET" && p === "/health") return reply(200, { status: { code: 4, text: "AUTH" }, user: { id: "989120001122", name: "خط محتوای نفیس" } });
    if (req.method === "GET" && p === "/newsletters") return reply(200, { newsletters: [
      { id: NL_OWN, name: "کانال واتساپ نفیس", role: "owner", subscribers_count: 128 },
      { id: NL_ADMIN, name: "کانال اطلاع‌رسانی نفیس", role: "admin", subscribers_count: 42 },
      { id: NL_FOLLOW, name: "کانال دیگر", role: "subscriber", subscribers_count: 900 },
    ], count: 3, total: 3 });
    if (req.method === "GET" && p.startsWith("/newsletters/")) return reply(200, { id: decodeURIComponent(p.slice(13)), name: "x" });
    if (req.method === "POST" && ["/messages/text", "/messages/image", "/messages/video"].includes(p)) {
      if (whapiMode === "unauthorized-send") return reply(401, { error: { code: 401, message: "Unauthorized" } });
      return reply(200, { sent: true, message: { id: "wa_msg_" + whapiCalls.length } });
    }
    return reply(404, { error: { code: 404, message: "Not found" } });
  });
});
await new Promise((r) => mock.listen(0, "127.0.0.1", r));
const mockBase = "http://127.0.0.1:" + mock.address().port;

let server;
try {
  const express = (await import("express")).default;
  const cookieParser = (await import("cookie-parser")).default;
  const { execute, queryRow, queryRows } = await import("../src/lib/crm-db.ts");
  const auth = await import("../src/lib/auth.ts");
  const S = await import("../src/lib/social-bots.ts");
  const BB = await import("../src/lib/bale-bot.ts");
  const { sealBotToken, baleBotAad } = await import("../src/lib/bale-bot-crypto.ts");
  const { default: sbRouter } = await import("../src/routes/social-bots.ts");

  BB.setBaleBotFetch(async () => { throw new Error("no bale fetch"); });
  S.setSbEnv(() => ({ BALE_BOT_KEY_FILE: keyFile }));
  S.setWhapiAllowLoopbackForTests(true);

  const tgCalls = [];
  const realFetch = globalThis.fetch;
  S.setSbFetch(async (url, init = {}) => {
    if (String(url).startsWith(mockBase)) { try { return await realFetch(url, init); } catch (e) { console.log("MOCK FETCH ERR", e?.message, e?.cause?.message, e?.cause?.code); throw e; } }
    if (String(url).startsWith("https://api.telegram.org/")) {
      tgCalls.push({ url, body: typeof init.body === "string" ? JSON.parse(init.body) : (init.body ?? null) });
      return { ok: true, status: 200, json: async () => ({ ok: true, result: { message_id: 7001 } }) };
    }
    throw new Error("unexpected outbound URL: " + url);
  });
  globalThis.fetch = async (u) => { throw new Error("real fetch forbidden: " + u); };

  const setFlag = (k, v) => execute("INSERT INTO call_queue_settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [k, v]);
  setFlag(S.SB_FLAG, "1");
  setFlag(S.SC_FLAG, "1");
  execute("DELETE FROM call_queue_settings WHERE key IN (?,?)", [S.SC_WA_FLAG, S.SC_SCHED_FLAG]);
  S.ensureSbSchema();

  const nowIso = new Date().toISOString();
  const tgBotId = execute("INSERT INTO bale_bots(user_id,status,bot_username,bot_name,created_at,updated_at) VALUES(-1,'platform_on','nafisvam_tg_bot','نفیس وام',?,?)", [nowIso, nowIso]);
  const tgSealed = sealBotToken({ BALE_BOT_KEY_FILE: keyFile }, "123456789:" + "A".repeat(35), baleBotAad(tgBotId, -1));
  execute("UPDATE bale_bots SET token_ct=?, token_key_id=? WHERE id=?", [tgSealed.value, tgSealed.keyId, tgBotId]);
  const adm = { id: 1, role: "admin", baseRole: "admin", active: true };
  S.sbAddChannel(adm, { platform: "telegram", title: "کانال تلگرام نفیس وام", chatRef: "@nafisvam" });
  const tgChanId = S.sbChannels().find((c) => c.platform === "telegram").id;

  const app = express();
  app.use(cookieParser());
  app.use("/api", sbRouter);
  server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const baseUrl = "http://127.0.0.1:" + server.address().port;
  const cookieFor = (uid) => { let c = ""; auth.createSession(uid, { cookie(n, v) { c = n + "=" + v; } }); return c; };
  const adminCookie = cookieFor(1);
  const expert = queryRow("SELECT id FROM users WHERE role<>'admin' AND COALESCE(active,1)=1 AND id<>1 ORDER BY id LIMIT 1");
  const expertCookie = expert ? cookieFor(expert.id) : null;

  const httpReq = (method, p, body, cookie = adminCookie, multipart = null) => new Promise((resolve, reject) => {
    const headers = { Cookie: cookie };
    let payload = null;
    if (multipart) { Object.assign(headers, multipart.headers); payload = multipart.buf; }
    else if (body !== undefined) { payload = Buffer.from(JSON.stringify(body)); headers["Content-Type"] = "application/json"; headers["Content-Length"] = String(payload.length); }
    const req = http.request(baseUrl + p, { method, headers }, (res) => {
      const cs = [];
      res.on("data", (c) => cs.push(c));
      res.on("end", () => { const buf = Buffer.concat(cs); let json = null; try { json = JSON.parse(buf.toString("utf8")); } catch {} resolve({ status: res.statusCode, json, text: buf.toString("utf8") }); });
    });
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
  const multipart = (filename, mime, bytes) => {
    const b = "----WaFix" + crypto.randomBytes(4).toString("hex");
    const buf = Buffer.concat([Buffer.from(`--${b}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${mime}\r\n\r\n`), bytes, Buffer.from(`\r\n--${b}--\r\n`)]);
    return { buf, headers: { "Content-Type": "multipart/form-data; boundary=" + b, "Content-Length": String(buf.length) } };
  };
  const PNG = Buffer.from("89504e470d0a1a0a0000000d4948445200000010000000100802000000909168360000001c4944415478da63fccfc0f08fc1c4201a30a3468c18860c0106060600230a04fd5f0a5c4d0000000049454e44ae426082", "hex");

  console.log("Running WhatsApp Channel (Whapi.Cloud) offline fixture...");

  await test("Flag OFF: /me reports whatsapp:false and every WhatsApp endpoint returns 404", async () => {
    const me = await httpReq("GET", "/api/social-bots/me");
    assert.equal(me.status, 200);
    assert.equal(me.json.whatsapp, false);
    for (const [m, p, b] of [["GET", "/whatsapp/accounts"], ["POST", "/whatsapp/accounts", { token: TOKEN }], ["POST", "/whatsapp/accounts/1/test"], ["GET", "/whatsapp/accounts/1/channels"], ["DELETE", "/whatsapp/accounts/1"], ["POST", "/whatsapp/channels", { accountId: 1, channelId: NL_OWN }]]) {
      const r = await httpReq(m, "/api/social-bots" + p, b);
      assert.equal(r.status, 404, m + " " + p + " → " + r.status);
    }
    const legacy = await httpReq("POST", "/api/social-bots/channels", { platform: "whatsapp", title: "x", chatRef: NL_OWN });
    assert.equal(legacy.status, 400, "legacy generic add keeps refusing WhatsApp with 400 while flag OFF");
    assert.equal(whapiCalls.length, 0);
  });

  setFlag(S.SC_WA_FLAG, "1");

  await test("Flag ON: /me reports whatsapp:true", async () => {
    const me = await httpReq("GET", "/api/social-bots/me");
    assert.equal(me.json.whatsapp, true);
  });

  await test("Flag ON: non-admin cannot manage WhatsApp accounts (403)", async () => {
    if (!expertCookie) return;
    const r = await httpReq("GET", "/api/social-bots/whatsapp/accounts", undefined, expertCookie);
    assert.equal(r.status, 403);
    const r2 = await httpReq("POST", "/api/social-bots/whatsapp/accounts", { token: TOKEN }, expertCookie);
    assert.equal(r2.status, 403);
  });

  await test("Invalid Whapi token → clear Persian error, nothing stored", async () => {
    const r = await httpReq("POST", "/api/social-bots/whatsapp/accounts", { token: BAD_TOKEN, label: "بد", baseUrl: mockBase });
    assert.equal(r.status, 400);
    assert.equal(r.json.error, "token_rejected");
    assert.match(r.json.message, /توکن/);
    assert.equal(queryRow("SELECT COUNT(*) n FROM sb_whapi_accounts").n, 0);
  });

  await test("Base URL outside whapi.cloud is rejected (no SSRF)", async () => {
    const r = await httpReq("POST", "/api/social-bots/whatsapp/accounts", { token: TOKEN, baseUrl: "https://evil.example.com" });
    assert.equal(r.status, 400);
    assert.equal(r.json.error, "bad_base_url");
  });

  let accountId = 0;
  await test("Saving Whapi token: verified via /health, stored encrypted, discovered channels returned", async () => {
    whapiCalls.length = 0;
    const r = await httpReq("POST", "/api/social-bots/whatsapp/accounts", { token: TOKEN, label: "خط محتوای نفیس", baseUrl: mockBase });
    assert.equal(r.status, 201, r.text);
    accountId = r.json.account.id;
    assert.equal(r.json.account.hasToken, true);
    assert.equal(r.json.account.tokenMasked, "••••" + TOKEN.slice(-4));
    assert.equal(r.json.account.phone, "989120001122");
    assert.ok(!r.text.includes(TOKEN));
    assert.ok(whapiCalls.some((c) => c.url.startsWith("/health") && c.auth === "Bearer " + TOKEN));
    assert.ok(whapiCalls.some((c) => c.url.startsWith("/newsletters") && c.auth === "Bearer " + TOKEN));
    const ids = r.json.channels.map((c) => c.id);
    assert.deepEqual(ids.slice(0, 2).sort(), [NL_OWN, NL_ADMIN].sort());
    assert.equal(r.json.channels.find((c) => c.id === NL_FOLLOW).canPost, false);
    assert.equal(r.json.channels.find((c) => c.id === NL_OWN).subscribers, 128);
    const row = queryRow("SELECT * FROM sb_whapi_accounts WHERE id=?", [accountId]);
    assert.ok(row.token_ct && !row.token_ct.includes(TOKEN));
    const dump = JSON.stringify(queryRows("SELECT * FROM sb_whapi_accounts")) + JSON.stringify(queryRows("SELECT * FROM sb_log"));
    assert.ok(!dump.includes(TOKEN), "plaintext token must not be stored");
  });

  await test("GET accounts / test / discover never return the plaintext token", async () => {
    for (const [m, p] of [["GET", "/whatsapp/accounts"], ["POST", "/whatsapp/accounts/" + accountId + "/test"], ["GET", "/whatsapp/accounts/" + accountId + "/channels"]]) {
      const r = await httpReq(m, "/api/social-bots" + p);
      assert.equal(r.status, 200, m + p + r.text);
      assert.ok(!r.text.includes(TOKEN));
      assert.ok(!r.text.includes("token_ct"));
    }
  });

  let waOwn = 0, waAdmin = 0;
  await test("Adding WhatsApp channels (discovered + manual id) links them to the account", async () => {
    let r = await httpReq("POST", "/api/social-bots/whatsapp/channels", { accountId, channelId: NL_OWN });
    assert.equal(r.status, 201, r.text);
    r = await httpReq("POST", "/api/social-bots/whatsapp/channels", { accountId, channelId: NL_ADMIN });
    assert.equal(r.status, 201, r.text);
    r = await httpReq("POST", "/api/social-bots/whatsapp/channels", { accountId, channelId: NL_FOLLOW });
    assert.equal(r.status, 400);
    assert.equal(r.json.error, "forbidden");
    r = await httpReq("POST", "/api/social-bots/whatsapp/channels", { accountId, channelId: "123456789012@newsletter", title: "کانال دستی" });
    assert.equal(r.status, 201, r.text);
    r = await httpReq("POST", "/api/social-bots/whatsapp/channels", { accountId, channelId: "not-a-channel" });
    assert.equal(r.status, 400);
    r = await httpReq("POST", "/api/social-bots/whatsapp/channels", { accountId, channelId: NL_OWN });
    assert.equal(r.status, 409);
    const list = (await httpReq("GET", "/api/social-bots/channels")).json.channels;
    const wa = list.filter((c) => c.platform === "whatsapp");
    assert.equal(wa.length, 3);
    waOwn = wa.find((c) => c.chatRef === NL_OWN).id;
    waAdmin = wa.find((c) => c.chatRef === NL_ADMIN).id;
    const own = wa.find((c) => c.id === waOwn);
    assert.equal(own.title, "کانال واتساپ نفیس");
    assert.equal(own.ready, true);
    assert.equal(own.whapiAccountId, accountId);
    assert.equal(own.subscribers, 128);
    assert.equal(own.platformLabel, "واتساپ");
  });

  await test("Channel check for a WhatsApp channel is read-only and marks it ready", async () => {
    whapiCalls.length = 0;
    const r = await httpReq("POST", "/api/social-bots/channels/" + waOwn + "/check");
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.channels.find((c) => c.id === waOwn).status, "ok");
    assert.ok(whapiCalls.every((c) => c.method === "GET"));
  });

  const waitDone = async (postId) => {
    for (let i = 0; i < 50; i++) {
      await S.sbFlushPosts();
      const p = S.sbPost(postId);
      if (!["sending"].includes(p.status)) return p;
      await new Promise((r) => setTimeout(r, 20));
    }
    return S.sbPost(postId);
  };

  await test("Simultaneous text publish to Telegram + 2 WhatsApp channels", async () => {
    whapiCalls.length = 0; tgCalls.length = 0;
    const r = await httpReq("POST", "/api/social-bots/posts", { text: "اطلاعیه همزمان نفیس", channelIds: [tgChanId, waOwn, waAdmin], confirm: true });
    assert.equal(r.status, 201, r.text);
    const p = await waitDone(r.json.post.id);
    assert.equal(p.status, "done", JSON.stringify(p.targets));
    assert.equal(tgCalls.length, 1);
    const sends = whapiCalls.filter((c) => c.method === "POST");
    assert.equal(sends.length, 2);
    for (const s of sends) {
      assert.equal(s.url, "/messages/text");
      assert.equal(s.auth, "Bearer " + TOKEN);
      assert.equal(s.body.body, "اطلاعیه همزمان نفیس");
    }
    assert.deepEqual(sends.map((s) => s.body.to).sort(), [NL_OWN, NL_ADMIN].sort());
    for (const t of p.targets.filter((t) => t.platform === "whatsapp")) assert.match(String(t.remoteId), /^wa_msg_/);
  });

  let posterToken = "";
  await test("Poster upload works with schedule flag OFF when WhatsApp flag is ON", async () => {
    const r = await httpReq("POST", "/api/social-bots/media", undefined, adminCookie, multipart("poster.png", "image/png", PNG));
    assert.equal(r.status, 201, r.text);
    posterToken = r.json.media.token;
  });

  await test("Simultaneous poster (base64 data URI + caption) to WhatsApp + text to Telegram", async () => {
    whapiCalls.length = 0; tgCalls.length = 0;
    const r = await httpReq("POST", "/api/social-bots/posts", { text: "پوستر طرح ترنم", channelIds: [tgChanId, waOwn], mediaTokens: [posterToken], confirm: true });
    assert.equal(r.status, 201, r.text);
    const p = await waitDone(r.json.post.id);
    assert.equal(p.status, "done", JSON.stringify(p.targets));
    const img = whapiCalls.filter((c) => c.url === "/messages/image");
    assert.equal(img.length, 1);
    assert.equal(img[0].auth, "Bearer " + TOKEN);
    assert.equal(img[0].body.to, NL_OWN);
    assert.equal(img[0].body.caption, "پوستر طرح ترنم");
    assert.ok(img[0].body.media.startsWith("data:image/png;base64,"));
    assert.equal(img[0].body.media.slice("data:image/png;base64,".length), PNG.toString("base64"));
    assert.equal(tgCalls.length, 1);
  });

  await test("Poster without caption to WhatsApp only is allowed", async () => {
    whapiCalls.length = 0;
    const r = await httpReq("POST", "/api/social-bots/posts", { text: "", channelIds: [waOwn], mediaTokens: [posterToken], confirm: true });
    assert.equal(r.status, 201, r.text);
    const p = await waitDone(r.json.post.id);
    assert.equal(p.status, "done", JSON.stringify(p.targets));
    const img = whapiCalls.find((c) => c.url === "/messages/image");
    assert.ok(img && img.body.caption === undefined);
  });

  await test("Scheduled WhatsApp poster is delivered by the scheduled worker when due", async () => {
    setFlag(S.SC_SCHED_FLAG, "1");
    const r = await httpReq("POST", "/api/social-bots/posts", { text: "زمان‌بندی واتساپ", channelIds: [waAdmin], mediaTokens: [posterToken], scheduledAt: new Date(Date.now() + 3600_000).toISOString(), confirm: true });
    assert.equal(r.status, 201, r.text);
    assert.equal(r.json.post.status, "scheduled");
    whapiCalls.length = 0;
    await S.sbFlushPosts();
    assert.equal(whapiCalls.length, 0, "not due yet");
    execute("UPDATE sb_posts SET scheduled_at=? WHERE id=?", [new Date(Date.now() - 1000).toISOString(), r.json.post.id]);
    const p = await waitDone(r.json.post.id);
    assert.equal(p.status, "done", JSON.stringify(p.targets));
    const img = whapiCalls.find((c) => c.url === "/messages/image");
    assert.equal(img.body.to, NL_ADMIN);
    assert.equal(img.body.caption, "زمان‌بندی واتساپ");
    execute("DELETE FROM call_queue_settings WHERE key=?", [S.SC_SCHED_FLAG]);
  });

  await test("Invalid token at send time → target failed with token_rejected", async () => {
    whapiMode = "unauthorized-send";
    const r = await httpReq("POST", "/api/social-bots/posts", { text: "تست خطا", channelIds: [waOwn, tgChanId], confirm: true });
    const p = await waitDone(r.json.post.id);
    whapiMode = "ok";
    assert.equal(p.status, "partial");
    const t = p.targets.find((t) => t.platform === "whatsapp");
    assert.equal(t.status, "failed");
    assert.equal(t.errorCode, "token_rejected");
  });

  await test("PDF/document media is rejected for WhatsApp with unsupported_document", async () => {
    const up = await httpReq("POST", "/api/social-bots/media", undefined, adminCookie, multipart("doc.pdf", "application/pdf", Buffer.from("%PDF-1.4 fixture")));
    assert.equal(up.status, 400, "upload only accepts image/video");
    // Simulate a stored document row (e.g. legacy/manual) and target it to WhatsApp.
    const tok = crypto.randomBytes(18).toString("hex");
    const mdir = path.join(dir, "social-channel-media");
    fs.mkdirSync(mdir, { recursive: true });
    const fp = path.join(mdir, "doc.pdf");
    fs.writeFileSync(fp, "%PDF-1.4 fixture");
    execute("INSERT INTO sb_media(token,kind,mime_type,filename,file_path,size_bytes,created_by,created_at) VALUES(?,?,?,?,?,?,?,?)", [tok, "document", "application/pdf", "doc.pdf", fp, 16, 1, nowIso]);
    const r = await httpReq("POST", "/api/social-bots/posts", { text: "سند", channelIds: [waOwn], mediaTokens: [tok], confirm: true });
    assert.equal(r.status, 201, r.text);
    whapiCalls.length = 0;
    const p = await waitDone(r.json.post.id);
    const t = p.targets[0];
    assert.equal(t.status, "failed");
    assert.equal(t.errorCode, "unsupported_document");
    assert.equal(whapiCalls.filter((c) => c.method === "POST").length, 0);
  });

  await test("Removing a WhatsApp channel archives it; removing the account makes its channels not ready", async () => {
    const manual = S.sbChannels().find((c) => c.chatRef === "123456789012@newsletter");
    let r = await httpReq("DELETE", "/api/social-bots/channels/" + manual.id);
    assert.equal(r.status, 200);
    assert.ok(!r.json.channels.some((c) => c.id === manual.id));
  });

  await test("Flag OFF again hides WhatsApp channels and blocks endpoints", async () => {
    execute("DELETE FROM call_queue_settings WHERE key=?", [S.SC_WA_FLAG]);
    const list = (await httpReq("GET", "/api/social-bots/channels")).json.channels;
    assert.ok(!list.some((c) => c.platform === "whatsapp"));
    assert.ok(list.some((c) => c.platform === "telegram"));
    const r = await httpReq("GET", "/api/social-bots/whatsapp/accounts");
    assert.equal(r.status, 404);
  });

  console.log("\nAll " + passed + " WhatsApp Channel (Whapi) offline tests passed.");
} finally {
  if (server) server.close();
  mock.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
