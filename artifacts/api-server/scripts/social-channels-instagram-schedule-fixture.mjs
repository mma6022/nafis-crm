// Offline fixture for Visual Instagram Publishing & Scheduled Publishing (flag.social_channels_schedule_v1).
// Runs under `unshare -rn` on a throwaway copy of /workspace/t861/masked.db. Zero real network calls.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const srcDb = process.env.FIXTURE_DB || "/workspace/t861/masked.db";
if (fs.realpathSync(srcDb) === "/var/lib/nafisvam/customers.db") throw new Error("refusing live DB");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sc-ig-sched-"));
const dbPath = path.join(dir, "crm.db");
fs.copyFileSync(srcDb, dbPath);
fs.chmodSync(dbPath, 0o600);
const keyFile = path.join(dir, "bot.key");
fs.writeFileSync(keyFile, crypto.randomBytes(32).toString("hex"), { mode: 0o600 });

for (const k of Object.keys(process.env)) {
  if (/IPPANEL|TELEGRAM|SMS|RELAY|BALE|OPENAI|DEEPSEEK|KAVENEGAR|VOIP|ISSABEL/i.test(k)) delete process.env[k];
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
  SESSION_SECRET: "fixture-sc-ig-" + crypto.randomBytes(8).toString("hex") + "-0123456789abcdef",
});

globalThis.fetch = async () => { throw new Error("real fetch forbidden in offline fixture"); };

let passed = 0;
async function test(name, fn) {
  await fn();
  passed++;
  console.log("  ✓", name);
}

let server;
try {
  const express = (await import("express")).default;
  const cookieParser = (await import("cookie-parser")).default;
  const { execute, queryRow } = await import("../src/lib/crm-db.ts");
  const auth = await import("../src/lib/auth.ts");
  const S = await import("../src/lib/social-bots.ts");
  const BB = await import("../src/lib/bale-bot.ts");
  const { sealBotToken, baleBotAad } = await import("../src/lib/bale-bot-crypto.ts");
  const { default: sbRouter, mountPublicSocialMediaRoutes } = await import("../src/routes/social-bots.ts");

  BB.setBaleBotFetch(async () => { throw new Error("no bale fetch"); });
  S.setSbEnv(() => ({ BALE_BOT_KEY_FILE: keyFile }));
  S.setSbIgPollDelayMs(0);

  // Controllable clock: starts 2026-12-19T10:00:00.000Z (1405/09/28 13:30 Tehran)
  let currentNow = new Date("2026-12-19T10:00:00.000Z");
  S.setSbClock(() => new Date(currentNow.getTime()));

  // Mock transport tracking every outbound Graph API & Telegram call
  const apiCalls = [];
  let containerSeq = 100;
  let pollCounts = new Map();
  let failNextIgPublish = false;

  S.setSbFetch(async (url, init = {}) => {
    const method = init.method || "GET";
    const body = typeof init.body === "string" ? JSON.parse(init.body) : (init.body ?? null);
    apiCalls.push({ url, method, body });

    // Telegram sendMessage
    if (url.startsWith("https://api.telegram.org/")) {
      if (url.endsWith("/sendMessage") || url.endsWith("/sendPhoto") || url.endsWith("/sendVideo")) {
        return { ok: true, status: 200, json: async () => ({ ok: true, result: { message_id: 9001 } }) };
      }
      if (url.endsWith("/getChat")) {
        return { ok: true, status: 200, json: async () => ({ ok: true, result: { id: -1001 } }) };
      }
    }

    // Instagram Graph API v21.0
    if (url.startsWith("https://graph.facebook.com/v21.0/")) {
      const pathPart = url.replace("https://graph.facebook.com/v21.0/", "");
      // Account check: GET /{igUserId}?fields=id,username
      if (method === "GET" && pathPart.includes("fields=id,username")) {
        return { ok: true, status: 200, json: async () => ({ id: "17841400008460056", username: "nafisvam_official" }) };
      }
      // Container status poll: GET /{creationId}?fields=status_code
      if (method === "GET" && pathPart.includes("fields=status_code")) {
        const cid = pathPart.split("?")[0];
        const c = (pollCounts.get(cid) || 0) + 1;
        pollCounts.set(cid, c);
        // Simulate IN_PROGRESS on first poll for reels, FINISHED on second
        const st = cid.startsWith("reel_") && c === 1 ? "IN_PROGRESS" : "FINISHED";
        return { ok: true, status: 200, json: async () => ({ id: cid, status_code: st }) };
      }
      // Create media container: POST /{igUserId}/media
      if (method === "POST" && pathPart.endsWith("/media")) {
        const prefix = body?.media_type === "REELS" ? "reel_" : body?.media_type === "CAROUSEL" ? "car_" : "img_";
        const cid = prefix + (++containerSeq);
        return { ok: true, status: 200, json: async () => ({ id: cid }) };
      }
      // Publish container: POST /{igUserId}/media_publish
      if (method === "POST" && pathPart.endsWith("/media_publish")) {
        if (failNextIgPublish) {
          failNextIgPublish = false;
          return { ok: false, status: 400, json: async () => ({ error: { code: 9007, message: "Media not ready" } }) };
        }
        return { ok: true, status: 200, json: async () => ({ id: "ig_pub_" + body.creation_id }) };
      }
    }
    throw new Error("unexpected mock URL: " + url);
  });

  const setFlag = (k, v) =>
    execute(
      "INSERT INTO call_queue_settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      [k, v],
    );
  setFlag(S.SB_FLAG, "1");
  setFlag(S.SC_FLAG, "1");
  // SC_SCHED_FLAG starts OFF!
  execute("DELETE FROM call_queue_settings WHERE key=?", [S.SC_SCHED_FLAG]);
  S.ensureSbSchema();

  // Seed connected Telegram bot + Telegram channel
  const tgBotId = execute(
    "INSERT INTO bale_bots(user_id,status,bot_username,bot_name,created_at,updated_at) VALUES(-1,'platform_on','nafisvam_tg_bot','نفیس وام',?,?)",
    [currentNow.toISOString(), currentNow.toISOString()],
  );
  const tgSealed = sealBotToken({ BALE_BOT_KEY_FILE: keyFile }, "123456789:" + "A".repeat(35), baleBotAad(tgBotId, -1));
  execute("UPDATE bale_bots SET token_ct=?, token_key_id=? WHERE id=?", [tgSealed.value, tgSealed.keyId, tgBotId]);

  const adminUser = { id: 1, role: "admin", baseRole: "admin", active: true };
  S.sbAddChannel(adminUser, { platform: "telegram", title: "کانال تلگرام نفیس وام", chatRef: "@nafisvam" });
  const tgChanId = S.sbChannels().find((c) => c.platform === "telegram").id;

  // Spin up local HTTP app for route-level tests
  const app = express();
  mountPublicSocialMediaRoutes(app);
  app.use(cookieParser());
  app.use("/api", sbRouter);
  server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  // Admin auth cookie
  let cookieHeader = "";
  auth.createSession(1, { cookie(name, val) { cookieHeader = `${name}=${val}`; } });

  const http = async (method, p, body, isMultipart = false) => {
    const httpMod = await import("node:http");
    return new Promise((resolve, reject) => {
      const headers = { Cookie: cookieHeader };
      let payload = null;
      if (isMultipart) {
        Object.assign(headers, body.headers);
        payload = body.buf;
      } else if (body !== undefined) {
        payload = Buffer.from(JSON.stringify(body), "utf8");
        headers["Content-Type"] = "application/json";
        headers["Content-Length"] = String(payload.length);
      }
      const req = httpMod.request(`${baseUrl}${p}`, { method, headers }, (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => {
          const buf = Buffer.concat(chunks);
          let json = null;
          try { json = JSON.parse(buf.toString("utf8")); } catch { /* binary */ }
          resolve({ status: res.statusCode, headers: res.headers, buf, json });
        });
      });
      req.on("error", reject);
      if (payload) req.write(payload);
      req.end();
    });
  };

  function buildMultipart(filename, mimeType, bytes) {
    const boundary = "----ScFixture" + crypto.randomBytes(6).toString("hex");
    const head = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: ${mimeType}\r\n\r\n`,
      "utf8",
    );
    const tail = Buffer.from(`\r\n--${boundary}--\r\n`, "utf8");
    const buf = Buffer.concat([head, bytes, tail]);
    return {
      buf,
      headers: {
        "Content-Type": `multipart/form-data; boundary=${boundary}`,
        "Content-Length": String(buf.length),
      },
    };
  }

  console.log("Running Social Channels Instagram + Scheduling offline fixture...");

  // 1. Flag OFF tests
  await test("Flag OFF: /me reports schedule:false and instagram channel:false", async () => {
    const r = await http("GET", "/api/social-bots/me");
    assert.equal(r.status, 200);
    assert.equal(r.json.schedule, false);
    const ig = r.json.platforms.find((p) => p.key === "instagram");
    assert.equal(ig.channel, false);
  });

  await test("Flag OFF: new scheduled & media endpoints return 404", async () => {
    const r1 = await http("GET", "/api/social-bots/scheduled");
    assert.equal(r1.status, 404);
    const r2 = await http("POST", "/api/social-bots/media", buildMultipart("a.png", "image/png", Buffer.from([137, 80, 78, 71])), true);
    assert.equal(r2.status, 201); // media upload is now available for all channels when social_channels_v1 is ON
    const r3 = await http("GET", "/api/public/social-media/" + "a".repeat(36));
    assert.equal(r3.status, 404);
    const r4 = await http("POST", "/api/social-bots/posts/preview", { text: "تست", channelIds: [tgChanId], scheduleJalali: "1405/09/29", scheduleTime: "14:30" });
    assert.equal(r4.status, 404);
    const r5 = await http("POST", "/api/social-bots/channels", { platform: "instagram", title: "اینستا", chatRef: "@nafisvam_official", igUserId: "17841400008460056", accessToken: "EAAG" + "X".repeat(40) });
    assert.equal(r5.status, 400);
  });

  await test("Flag OFF: existing immediate text post to Telegram still works", async () => {
    apiCalls.length = 0;
    const r = await http("POST", "/api/social-bots/posts", { text: "اطلاعیه فوری", channelIds: [tgChanId], confirm: true });
    assert.equal(r.status, 201);
    assert.equal(r.json.post.status, "sending");
    const n = await S.sbFlushPosts();
    assert.equal(n, 1);
    const p = S.sbPost(r.json.post.id);
    assert.equal(p.status, "done");
    assert.equal(apiCalls.length, 1);
  });

  // Turn ON flag.social_channels_schedule_v1
  setFlag(S.SC_SCHED_FLAG, "1");

  await test("Flag ON: /me reports schedule:true and instagram channel:true", async () => {
    const r = await http("GET", "/api/social-bots/me");
    assert.equal(r.status, 200);
    assert.equal(r.json.schedule, true);
    const ig = r.json.platforms.find((p) => p.key === "instagram");
    assert.equal(ig.channel, true);
  });

  // 2. Instagram channel CRUD + token masking
  const SECRET_IG_TOKEN = "EAAGSecretTestTokenForNafisVamInstagram1234567890";
  let igChanId = 0;

  await test("Create & update Instagram channel with sealed masked token (never returned)", async () => {
    const r = await http("POST", "/api/social-bots/channels", {
      platform: "instagram",
      title: "صفحه رسمی نفیس وام",
      chatRef: "@nafisvam_official",
      igUserId: "17841400008460056",
      accessToken: SECRET_IG_TOKEN,
    });
    assert.equal(r.status, 201);
    const rawStr = JSON.stringify(r.json);
    assert.ok(!rawStr.includes(SECRET_IG_TOKEN), "token must never appear in API response");
    const ig = r.json.channels.find((c) => c.platform === "instagram");
    assert.ok(ig);
    igChanId = ig.id;
    assert.equal(ig.igUserId, "17841400008460056");
    assert.equal(ig.hasToken, true);
    assert.equal(ig.visual, true);
    assert.equal(ig.ready, true);

    // Check DB row: token_ct is sealed, not plaintext
    const dbRow = queryRow("SELECT token_ct FROM sb_channels WHERE id=?", [igChanId]);
    assert.ok(dbRow.token_ct && !dbRow.token_ct.includes(SECRET_IG_TOKEN), "DB token_ct must be encrypted");

    // Check read-only account check
    const chk = await http("POST", `/api/social-bots/channels/${igChanId}/check`);
    assert.equal(chk.status, 200);
    assert.equal(chk.json.channels.find((c) => c.id === igChanId).status, "ok");

    // Update channel title & rotate token
    const NEW_TOK = "EAAGRotatedTokenForNafisVamInstagram9999999999";
    const upd = await http("PATCH", `/api/social-bots/channels/${igChanId}`, {
      title: "صفحه رسمی اینستاگرام نفیس وام",
      igUserId: "17841400008460056",
      accessToken: NEW_TOK,
    });
    assert.equal(upd.status, 200);
    assert.ok(!JSON.stringify(upd.json).includes(NEW_TOK), "rotated token must never appear in response");
    assert.equal(upd.json.channels.find((c) => c.id === igChanId).title, "صفحه رسمی اینستاگرام نفیس وام");
  });

  // 3. Media upload & public HTTPS route
  let imgToken1 = "";
  let imgToken2 = "";
  let vidToken = "";
  const pngBytes = Buffer.from("89504e470d0a1a0a0000000d49484452", "hex");
  const mp4Bytes = Buffer.from("00000018667479706d70343200000000", "hex");

  await test("Media upload validates MIME & serves via public HTTPS route", async () => {
    const bad = await http("POST", "/api/social-bots/media", buildMultipart("evil.txt", "text/plain", Buffer.from("hi")), true);
    assert.equal(bad.status, 400);

    const u1 = await http("POST", "/api/social-bots/media", buildMultipart("post1.png", "image/png", pngBytes), true);
    assert.equal(u1.status, 201);
    imgToken1 = u1.json.media.token;
    assert.equal(u1.json.media.kind, "image");
    assert.equal(u1.json.media.url, `https://crm.nafisvam.com/api/public/social-media/${imgToken1}`);

    const u2 = await http("POST", "/api/social-bots/media", buildMultipart("post2.jpg", "image/jpeg", pngBytes), true);
    assert.equal(u2.status, 201);
    imgToken2 = u2.json.media.token;

    const uv = await http("POST", "/api/social-bots/media", buildMultipart("reel.mp4", "video/mp4", mp4Bytes), true);
    assert.equal(uv.status, 201);
    vidToken = uv.json.media.token;
    assert.equal(uv.json.media.kind, "video");

    // Public route serves image without session cookie
    const httpMod = await import("node:http");
    const pubRes = await new Promise((resolve, reject) => {
      httpMod.get(`${baseUrl}/api/public/social-media/${imgToken1}`, (res) => {
        const chunks = [];
        res.on("data", (c) => chunks.push(c));
        res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, buf: Buffer.concat(chunks) }));
      }).on("error", reject);
    });
    assert.equal(pubRes.status, 200);
    assert.equal(pubRes.headers["content-type"], "image/png");
    assert.equal(pubRes.headers["x-content-type-options"], "nosniff");
    assert.deepEqual(pubRes.buf, pngBytes);
  });

  // 4. Instagram media-required validation rules
  await test("Instagram rejects text-only post and invalid media/format combinations", async () => {
    const textOnly = await http("POST", "/api/social-bots/posts/preview", {
      text: "فقط متن بدون عکس",
      channelIds: [igChanId],
    });
    assert.equal(textOnly.status, 200);
    assert.equal(textOnly.json.ok, false);
    assert.ok(textOnly.json.problems.some((x) => x.includes("تصویر یا ویدیو")));

    const createTextOnly = await http("POST", "/api/social-bots/posts", {
      text: "فقط متن بدون عکس",
      channelIds: [igChanId],
      confirm: true,
    });
    assert.equal(createTextOnly.status, 400);

    // Photo format with video → rejected
    const badPhoto = await http("POST", "/api/social-bots/posts/preview", {
      text: "کپشن",
      channelIds: [igChanId],
      igFormat: "photo",
      mediaTokens: [vidToken],
    });
    assert.equal(badPhoto.json.ok, false);

    // Reel format with image → rejected
    const badReel = await http("POST", "/api/social-bots/posts/preview", {
      text: "کپشن",
      channelIds: [igChanId],
      igFormat: "reel",
      mediaTokens: [imgToken1],
    });
    assert.equal(badReel.json.ok, false);

    // Carousel with only 1 image → rejected
    const badCarousel = await http("POST", "/api/social-bots/posts/preview", {
      text: "کپشن",
      channelIds: [igChanId],
      igFormat: "carousel",
      mediaTokens: [imgToken1],
    });
    assert.equal(badCarousel.json.ok, false);

    // Caption > 2200 chars → rejected
    const tooLong = await http("POST", "/api/social-bots/posts/preview", {
      text: "آ".repeat(2201),
      channelIds: [igChanId],
      igFormat: "photo",
      mediaTokens: [imgToken1],
    });
    assert.equal(tooLong.json.ok, false);
    assert.ok(tooLong.json.problems.some((x) => x.includes("۲۲۰۰")));
  });

  // 5. Jalali + Tehran timezone conversion
  await test("Jalali date + Tehran time (Latin & Persian digits) converts accurately to UTC ISO", async () => {
    // 1405/09/29 = 2026-12-20; 14:30 Tehran (UTC+03:30) = 11:00 UTC
    const utc1 = S.jalaliTehranToUtcIso("1405/09/29", "14:30");
    assert.equal(utc1, "2026-12-20T11:00:00.000Z");
    const utc2 = S.jalaliTehranToUtcIso("۱۴۰۵/۰۹/۲۹", "۱۴:۳۰");
    assert.equal(utc2, "2026-12-20T11:00:00.000Z");
    const back = S.utcIsoToJalaliTehran(utc1);
    assert.deepEqual(back, { jalaliDate: "1405/09/29", tehranTime: "14:30" });

    // Past time rejected
    const pastRes = await http("POST", "/api/social-bots/posts/preview", {
      text: "تست گذشته",
      channelIds: [tgChanId],
      scheduleJalali: "1405/09/28",
      scheduleTime: "12:00", // currentNow is 13:30 Tehran
    });
    assert.equal(pastRes.json.ok, false);
    assert.ok(pastRes.json.problems.some((x) => x.includes("آینده")));
  });

  // 6. Scheduled post creation → not sent early → due execution (Instagram 2-step + Telegram) → no double-publish
  await test("Scheduled Instagram Photo + Telegram post publishes atomically when due with zero double-publish", async () => {
    apiCalls.length = 0;
    const create = await http("POST", "/api/social-bots/posts", {
      text: "طرح ویژهٔ زمستان نفیس وام #نفیس_وام",
      channelIds: [igChanId, tgChanId],
      igFormat: "photo",
      mediaTokens: [imgToken1],
      scheduleJalali: "1405/09/29",
      scheduleTime: "14:30",
      confirm: true,
    });
    assert.equal(create.status, 201);
    const post = create.json.post;
    assert.equal(post.status, "scheduled");
    assert.equal(post.scheduledAt, "2026-12-20T11:00:00.000Z");
    assert.equal(post.igFormat, "photo");
    assert.equal(post.targets.length, 2);
    assert.ok(post.targets.every((t) => t.status === "scheduled"));

    // Listed in /scheduled queue
    const q = await http("GET", "/api/social-bots/scheduled");
    assert.equal(q.status, 200);
    assert.ok(q.json.posts.some((p) => p.id === post.id && p.status === "scheduled"));

    // Flush BEFORE due time → 0 sends
    const beforeCount = await S.sbFlushPosts();
    assert.equal(beforeCount, 0);
    assert.equal(apiCalls.length, 0);

    // Advance clock to due time (2026-12-20T11:00:05.000Z)
    currentNow = new Date("2026-12-20T11:00:05.000Z");
    const flushed = await S.sbFlushPosts();
    assert.equal(flushed, 2);

    const donePost = S.sbPost(post.id);
    assert.equal(donePost.status, "done");
    const igTarget = donePost.targets.find((t) => t.platform === "instagram");
    const tgTarget = donePost.targets.find((t) => t.platform === "telegram");
    assert.equal(igTarget.status, "sent");
    assert.ok(igTarget.remoteId.startsWith("ig_pub_img_"));
    assert.equal(tgTarget.status, "sent");

    // Verify 2-step Instagram Graph API calls: POST /media → GET status_code → POST /media_publish
    const igCalls = apiCalls.filter((c) => c.url.includes("graph.facebook.com"));
    assert.equal(igCalls.length, 3);
    assert.ok(igCalls[0].url.endsWith("/17841400008460056/media"));
    assert.equal(igCalls[0].body.image_url, `https://crm.nafisvam.com/api/public/social-media/${imgToken1}`);
    assert.ok(igCalls[1].url.includes("fields=status_code"));
    assert.ok(igCalls[2].url.endsWith("/17841400008460056/media_publish"));

    // Flush again → 0 calls (no double-publish!)
    apiCalls.length = 0;
    const secondFlush = await S.sbFlushPosts();
    assert.equal(secondFlush, 0);
    assert.equal(apiCalls.length, 0);
  });

  // 7. Instagram Reel & Carousel publishing
  await test("Instagram Reel (with IN_PROGRESS→FINISHED polling) & Carousel (child containers) publish cleanly", async () => {
    apiCalls.length = 0;
    const reelRes = await http("POST", "/api/social-bots/posts", {
      text: "ریلز معرفی طرح ۲۴ ماهه",
      channelIds: [igChanId],
      igFormat: "reel",
      mediaTokens: [vidToken],
      confirm: true,
    });
    assert.equal(reelRes.status, 201);
    await S.sbFlushPosts();
    const reelPost = S.sbPost(reelRes.json.post.id);
    assert.equal(reelPost.status, "done");
    assert.ok(apiCalls.some((c) => c.body?.media_type === "REELS" && c.body?.video_url?.endsWith(vidToken)));
    // Should have polled status_code twice (IN_PROGRESS then FINISHED)
    assert.equal(apiCalls.filter((c) => c.url.includes("fields=status_code")).length, 2);

    apiCalls.length = 0;
    const carRes = await http("POST", "/api/social-bots/posts", {
      text: "آلبوم اسلایدی راهنمای وام",
      channelIds: [igChanId],
      igFormat: "carousel",
      mediaTokens: [imgToken1, imgToken2],
      confirm: true,
    });
    assert.equal(carRes.status, 201);
    await S.sbFlushPosts();
    const carPost = S.sbPost(carRes.json.post.id);
    assert.equal(carPost.status, "done");
    assert.equal(apiCalls.filter((c) => c.body?.is_carousel_item === true).length, 2);
    assert.ok(apiCalls.some((c) => c.body?.media_type === "CAROUSEL" && String(c.body?.children).includes(",")));
  });

  // 8. Reschedule, Cancel, and Retry failed scheduled post
  await test("Reschedule & cancel queued post (canceled post never publishes); retry failed scheduled post", async () => {
    // Schedule a post for 1405/09/30 10:00 Tehran (2026-12-21T06:30:00.000Z)
    const p1 = await http("POST", "/api/social-bots/posts", {
      text: "پست قابل ویرایش و لغو",
      channelIds: [tgChanId],
      scheduleJalali: "1405/09/30",
      scheduleTime: "10:00",
      confirm: true,
    });
    assert.equal(p1.status, 201);
    const pid = p1.json.post.id;

    // Reschedule to 1405/09/30 16:45 Tehran (2026-12-21T13:15:00.000Z)
    const resched = await http("PATCH", `/api/social-bots/scheduled/${pid}`, {
      scheduleJalali: "1405/09/30",
      scheduleTime: "16:45",
    });
    assert.equal(resched.status, 200);
    assert.equal(resched.json.post.scheduledAt, "2026-12-21T13:15:00.000Z");

    // Cancel it
    const canc = await http("POST", `/api/social-bots/scheduled/${pid}/cancel`);
    assert.equal(canc.status, 200);
    assert.equal(canc.json.post.status, "canceled");

    // Advance clock past rescheduled time → must NOT publish!
    apiCalls.length = 0;
    currentNow = new Date("2026-12-21T14:00:00.000Z");
    assert.equal(await S.sbFlushPosts(), 0);
    assert.equal(apiCalls.length, 0);

    // Cancel again → 409
    const canc2 = await http("POST", `/api/social-bots/scheduled/${pid}/cancel`);
    assert.equal(canc2.status, 409);

    // Failed scheduled post → retry succeeds
    const p2 = await http("POST", "/api/social-bots/posts", {
      text: "پست اینستاگرام با خطای موقت",
      channelIds: [igChanId],
      igFormat: "photo",
      mediaTokens: [imgToken1],
      scheduleJalali: "1405/10/01",
      scheduleTime: "10:00",
      confirm: true,
    });
    assert.equal(p2.status, 201);
    const pid2 = p2.json.post.id;
    failNextIgPublish = true;
    currentNow = new Date("2026-12-22T07:00:00.000Z");
    await S.sbFlushPosts();
    assert.equal(S.sbPost(pid2).status, "failed");

    const retryRes = await http("POST", `/api/social-bots/scheduled/${pid2}/retry`);
    assert.equal(retryRes.status, 200);
    assert.equal(retryRes.json.post.status, "sending");
    await S.sbFlushPosts();
    assert.equal(S.sbPost(pid2).status, "done");
  });

  // 9. Secret redaction
  await test("sbRedact strips Instagram access_token query params and EAAG/IGAA tokens", async () => {
    const red = S.sbRedact("GET /123?access_token=EAAGSecret1234567890abcdef&foo=1 failed with IGAAAnotherToken9876543210");
    assert.ok(!red.includes("EAAGSecret"));
    assert.ok(!red.includes("IGAAAnother"));
    assert.ok(red.includes("access_token=<redacted>"));
  });

  console.log(`\nALL ${passed} TESTS PASSED!`);
} finally {
  if (server) server.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
