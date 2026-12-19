// Offline fixture for Instagram Post Insights (flag.social_channels_insights_v1).
// Runs under `unshare -rn` on a throwaway copy of /workspace/t861/masked.db. Zero real network calls.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const srcDb = process.env.FIXTURE_DB || "/workspace/t861/masked.db";
if (fs.realpathSync(srcDb) === "/var/lib/nafisvam/customers.db") throw new Error("refusing live DB");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sc-ig-insights-"));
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
  SESSION_SECRET: "fixture-ig-ins-" + crypto.randomBytes(8).toString("hex") + "-0123456789abcdef",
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
  const { execute, queryRow, queryRows } = await import("../src/lib/crm-db.ts");
  const auth = await import("../src/lib/auth.ts");
  const S = await import("../src/lib/social-bots.ts");
  const INS = await import("../src/lib/instagram-insights.ts");
  const BB = await import("../src/lib/bale-bot.ts");
  const { default: sbRouter } = await import("../src/routes/social-bots.ts");

  BB.setBaleBotFetch(async () => { throw new Error("no bale fetch"); });
  S.setSbEnv(() => ({ BALE_BOT_KEY_FILE: keyFile }));
  S.setSbIgPollDelayMs(0);

  // Clock fixed at 2026-12-19T10:00:00.000Z
  let currentNow = new Date("2026-12-19T10:00:00.000Z");
  S.setSbClock(() => new Date(currentNow.getTime()));

  const SECRET_TOKEN = "EAAGm0PX4ZCpsBA_SUPER_SECRET_INSIGHTS_TOKEN_987654321";
  const apiCalls = [];
  let mockMode = "normal"; // "normal" | "permission_denied" | "token_leak_error" | "updated_single"

  const mockTransport = async (url, init = {}) => {
    const method = init.method || "GET";
    apiCalls.push({ url, method });

    if (!url.startsWith("https://graph.facebook.com/v21.0/")) {
      return { ok: false, status: 404, json: async () => ({ error: { message: "unexpected url" } }) };
    }
    const pathPart = url.replace("https://graph.facebook.com/v21.0/", "");

    // Account check
    if (method === "GET" && /^17841400008460056\?fields=id,username/.test(pathPart)) {
      return { ok: true, status: 200, json: async () => ({ id: "17841400008460056", username: "nafisvam_official" }) };
    }

    // Publish container + publish for post-publish hook test
    if (method === "POST" && /^17841400008460056\/media_publish($|\?)/.test(pathPart)) {
      return { ok: true, status: 200, json: async () => ({ id: "ig_media_crm_1" }) };
    }
    if (method === "POST" && /^17841400008460056\/media($|\?)/.test(pathPart)) {
      return { ok: true, status: 200, json: async () => ({ id: "container_1" }) };
    }
    if (method === "GET" && /^container_1\?fields=status_code/.test(pathPart)) {
      return { ok: true, status: 200, json: async () => ({ id: "container_1", status_code: "FINISHED" }) };
    }

    // Permission denied mode
    if (mockMode === "permission_denied") {
      return {
        ok: false,
        status: 403,
        json: async () => ({
          error: {
            code: 10,
            message: "Application does not have permission for this action (instagram_manage_insights) token=" + SECRET_TOKEN,
          },
        }),
      };
    }

    // Token leak error mode
    if (mockMode === "token_leak_error") {
      return {
        ok: false,
        status: 500,
        json: async () => ({
          error: {
            code: 500,
            message: "Upstream failure with access_token=" + SECRET_TOKEN + " raw " + SECRET_TOKEN,
          },
        }),
      };
    }

    // GET /{igUserId}/media
    if (method === "GET" && /^17841400008460056\/media\?/.test(pathPart)) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: [
            {
              id: "ig_media_crm_1",
              caption: "تسهیلات فوری نفیس وام با اقساط منعطف",
              media_type: "IMAGE",
              media_product_type: "FEED",
              permalink: "https://www.instagram.com/p/CRM001/",
              media_url: "https://cdn.example.invalid/p1.jpg",
              timestamp: "2026-12-18T09:00:00+0000", // 1 day ago
              like_count: 180,
              comments_count: 24,
            },
            {
              id: "ig_media_reel_2",
              caption: "ریلز آموزش دریافت وام در ۳ مرحله",
              media_type: "VIDEO",
              media_product_type: "REELS",
              permalink: "https://www.instagram.com/reel/REEL002/",
              thumbnail_url: "https://cdn.example.invalid/r2.jpg",
              timestamp: "2026-12-15T12:00:00+0000", // 4 days ago
              like_count: 640,
              comments_count: 85,
            },
            {
              id: "ig_media_carousel_3",
              caption: "آلبوم مقایسه طرح‌های جدید آذرماه",
              media_type: "CAROUSEL_ALBUM",
              media_product_type: "FEED",
              permalink: "https://www.instagram.com/p/CAR003/",
              media_url: "https://cdn.example.invalid/c3.jpg",
              timestamp: "2026-11-29T10:00:00+0000", // 20 days ago
              like_count: 95,
              comments_count: 12,
            },
            {
              id: "ig_media_old_4",
              caption: "پست قدیمی ۶۰ روز پیش",
              media_type: "IMAGE",
              media_product_type: "FEED",
              permalink: "https://www.instagram.com/p/OLD004/",
              media_url: "https://cdn.example.invalid/o4.jpg",
              timestamp: "2026-10-15T10:00:00+0000", // 65 days ago
              like_count: 40,
              comments_count: 5,
            },
          ],
        }),
      };
    }

    // Single media metadata fetch
    if (method === "GET" && /^ig_media_crm_1\?fields=/.test(pathPart)) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          id: "ig_media_crm_1",
          caption: "تسهیلات فوری نفیس وام با اقساط منعطف (به‌روزشده)",
          media_type: "IMAGE",
          media_product_type: "FEED",
          permalink: "https://www.instagram.com/p/CRM001/",
          media_url: "https://cdn.example.invalid/p1.jpg",
          timestamp: "2026-12-18T09:00:00+0000",
          like_count: mockMode === "updated_single" ? 250 : 180,
          comments_count: mockMode === "updated_single" ? 35 : 24,
        }),
      };
    }

    // Insights for ig_media_crm_1
    if (method === "GET" && /^ig_media_crm_1\/insights\?/.test(pathPart)) {
      const updated = mockMode === "updated_single";
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: [
            { name: "views", values: [{ value: updated ? 5100 : 3200 }] },
            { name: "reach", values: [{ value: updated ? 4000 : 2500 }] },
            { name: "saved", values: [{ value: updated ? 95 : 60 }] },
            { name: "shares", values: [{ value: updated ? 45 : 30 }] },
            { name: "total_interactions", values: [{ value: updated ? 425 : 294 }] },
          ],
        }),
      };
    }

    // Insights for ig_media_reel_2 (includes Reels watch time metrics)
    if (method === "GET" && /^ig_media_reel_2\/insights\?/.test(pathPart)) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: [
            { name: "views", values: [{ value: 18400 }] },
            { name: "reach", values: [{ value: 12000 }] },
            { name: "saved", values: [{ value: 310 }] },
            { name: "shares", values: [{ value: 165 }] },
            { name: "total_interactions", values: [{ value: 1200 }] },
            { name: "ig_reels_avg_watch_time", values: [{ value: 18400 }] },
            { name: "ig_reels_video_view_total_time", values: [{ value: 4260000 }] },
          ],
        }),
      };
    }

    // Insights for ig_media_carousel_3: simulate batch failing due to unsupported "views" metric,
    // and individual metrics succeeding except "views" & "shares"!
    if (method === "GET" && /^ig_media_carousel_3\/insights\?/.test(pathPart)) {
      const u = new URL(url);
      const m = u.searchParams.get("metric") || "";
      if (m.includes(",")) {
        return {
          ok: false,
          status: 400,
          json: async () => ({ error: { code: 100, message: "The metric views is not supported for this media type" } }),
        };
      }
      if (m === "views" || m === "shares") {
        return {
          ok: false,
          status: 400,
          json: async () => ({ error: { code: 100, message: "Unsupported metric " + m } }),
        };
      }
      const map = { reach: 1400, saved: 38, total_interactions: 145 };
      return {
        ok: true,
        status: 200,
        json: async () => ({ data: [{ name: m, values: [{ value: map[m] ?? 0 }] }] }),
      };
    }

    // Insights for ig_media_old_4
    if (method === "GET" && /^ig_media_old_4\/insights\?/.test(pathPart)) {
      return {
        ok: true,
        status: 200,
        json: async () => ({
          data: [
            { name: "views", values: [{ value: 900 }] },
            { name: "reach", values: [{ value: 700 }] },
            { name: "saved", values: [{ value: 10 }] },
            { name: "shares", values: [{ value: 5 }] },
            { name: "total_interactions", values: [{ value: 60 }] },
          ],
        }),
      };
    }

    return { ok: false, status: 404, json: async () => ({ error: { message: "unhandled " + pathPart } }) };
  };

  S.setSbFetch(mockTransport);
  INS.setIgInsightsFetch(mockTransport);

  const app = express();
  app.use(cookieParser());
  app.use("/api", sbRouter);
  await new Promise((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
  const port = server.address().port;

  // Create super admin session
  const adminRow = queryRow("SELECT id, username, role FROM users WHERE role='admin' AND active=1 ORDER BY id LIMIT 1");
  assert.ok(adminRow, "admin user must exist in masked.db");
  let cookie = "";
  auth.createSession(adminRow.id, { cookie(name, val) { cookie = name + "=" + val; } });

  // HTTP helper over loopback (not globalThis.fetch which is forbidden)
  const http = await import("node:http");
  const req = (method, p, body) =>
    new Promise((resolve, reject) => {
      const payload = body !== undefined ? JSON.stringify(body) : null;
      const r = http.request(
        {
          hostname: "127.0.0.1",
          port,
          path: "/api" + p,
          method,
          headers: {
            Cookie: cookie,
            ...(payload ? { "Content-Type": "application/json", "Content-Length": Buffer.byteLength(payload) } : {}),
          },
        },
        (res) => {
          let buf = "";
          res.setEncoding("utf8");
          res.on("data", (c) => (buf += c));
          res.on("end", () => {
            let json = null;
            try { json = JSON.parse(buf); } catch {}
            resolve({ status: res.statusCode, json, text: buf });
          });
        }
      );
      r.on("error", reject);
      if (payload) r.write(payload);
      r.end();
    });

  // Enable base channel & schedule flags, keep insights flag OFF initially
  execute("INSERT OR REPLACE INTO call_queue_settings(key, value, updated_at) VALUES('flag.social_channels_v1', '1', datetime('now'))");
  execute("INSERT OR REPLACE INTO call_queue_settings(key, value, updated_at) VALUES('flag.social_channels_schedule_v1', '1', datetime('now'))");
  execute("DELETE FROM call_queue_settings WHERE key='flag.social_channels_insights_v1'");

  console.log("Running Instagram Post Insights offline fixture...");

  await test("Flag OFF: /me returns insights=false and insights endpoints return 404", async () => {
    const meRes = await req("GET", "/social-bots/me");
    assert.equal(meRes.status, 200);
    assert.equal(meRes.json.enabled, true);
    assert.equal(meRes.json.insights, false);

    const gRes = await req("GET", "/social-bots/insights");
    assert.equal(gRes.status, 404);
    const pRes = await req("POST", "/social-bots/insights/sync", {});
    assert.equal(pRes.status, 404);
  });

  // Enable insights flag
  execute("INSERT OR REPLACE INTO call_queue_settings(key, value, updated_at) VALUES('flag.social_channels_insights_v1', '1', datetime('now'))");

  await test("Flag ON: /me exposes insights=true and empty summary returns cleanly", async () => {
    const meRes = await req("GET", "/social-bots/me");
    assert.equal(meRes.status, 200);
    assert.equal(meRes.json.insights, true);

    const gRes = await req("GET", "/social-bots/insights");
    assert.equal(gRes.status, 200);
    assert.equal(gRes.json.summary.postCount, 0);
    assert.equal(gRes.json.summary.engagementRate, 0);
    assert.deepEqual(gRes.json.posts, []);
  });

  // Add an Instagram channel with sealed token
  let igChannelId;
  await test("Create Instagram channel with sealed access token", async () => {
    const chRes = await req("POST", "/social-bots/channels", {
      platform: "instagram",
      title: "پیج رسمی نفیس وام",
      chatRef: "@nafisvam_official",
      igUserId: "17841400008460056",
      accessToken: SECRET_TOKEN,
    });
    assert.equal(chRes.status, 201);
    const igCh = chRes.json.channels.find((c) => c.platform === "instagram");
    assert.ok(igCh, "instagram channel created");
    igChannelId = igCh.id;
    assert.ok(!chRes.text.includes(SECRET_TOKEN), "secret token must never be returned");
  });

  // Test automatic post-publish hook in sbFlushPosts
  let crmPostId;
  await test("Post-publish hook: sbFlushPosts records stub row in sb_instagram_insights linked to post_id", async () => {
    const pngBuf = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
    const mediaItem = S.sbStoreMedia(adminRow.id, { buffer: pngBuf, mimetype: "image/png", originalname: "promo.png", size: pngBuf.length }, currentNow.toISOString());
    const postRes = await req("POST", "/social-bots/posts", {
      text: "تسهیلات فوری نفیس وام با اقساط منعطف",
      channelIds: [igChannelId],
      mediaTokens: [mediaItem.token],
      igFormat: "photo",
      confirm: true,
    });
    assert.equal(postRes.status, 201);
    crmPostId = postRes.json.post.id;

    const flushed = await S.sbFlushPosts(10);
    assert.equal(flushed, 1);

    const stub = queryRow("SELECT * FROM sb_instagram_insights WHERE channel_id=? AND ig_media_id=?", [igChannelId, "ig_media_crm_1"]);
    assert.ok(stub, "stub row should exist right after publish");
    assert.equal(stub.post_id, crmPostId);
    assert.equal(stub.media_type, "IMAGE");
  });

  await test("Channel sync fetches media + Reels watch time + handles partial metric fallback gracefully", async () => {
    const syncRes = await req("POST", "/social-bots/insights/sync", { channel_id: igChannelId });
    assert.equal(syncRes.status, 200);
    assert.equal(syncRes.json.syncedCount, 4);
    assert.equal(syncRes.json.failedCount, 0);
    assert.equal(syncRes.json.permissionError, null);
    assert.ok(!syncRes.text.includes(SECRET_TOKEN), "secret token must never appear in sync response");

    const allRes = await req("GET", "/social-bots/insights?days=all&sort=recent");
    assert.equal(allRes.status, 200);
    assert.equal(allRes.json.posts.length, 4);

    // Verify CRM-linked post
    const crmPost = allRes.json.posts.find((p) => p.igMediaId === "ig_media_crm_1");
    assert.equal(crmPost.postId, crmPostId);
    assert.equal(crmPost.views, 3200);
    assert.equal(crmPost.reach, 2500);
    assert.equal(crmPost.likes, 180);
    assert.equal(crmPost.comments, 24);
    assert.equal(crmPost.saves, 60);
    assert.equal(crmPost.shares, 30);
    assert.equal(crmPost.totalInteractions, 294);

    // Verify Reels watch time
    const reel = allRes.json.posts.find((p) => p.igMediaId === "ig_media_reel_2");
    assert.equal(reel.mediaType, "REELS");
    assert.equal(reel.avgWatchTimeMs, 18400);
    assert.equal(reel.totalWatchTimeMs, 4260000);
    assert.equal(reel.engagementRate, 10); // 1200 / 12000 * 100 = 10%

    // Verify partial metric fallback on carousel_3 (views & shares unsupported, reach & saved & total_interactions saved!)
    const carousel = allRes.json.posts.find((p) => p.igMediaId === "ig_media_carousel_3");
    assert.equal(carousel.mediaType, "CAROUSEL_ALBUM");
    assert.equal(carousel.reach, 1400);
    assert.equal(carousel.saves, 38);
    assert.equal(carousel.totalInteractions, 145);
    assert.equal(carousel.views, 0);
    assert.ok(carousel.lastError && carousel.lastError.includes("views"), "records partial unsupported warning");
  });

  await test("Summary KPI aggregation, engagement rate, days filter, and sorting", async () => {
    // 7-day filter should include only ig_media_crm_1 (1d) and ig_media_reel_2 (4d)
    const d7 = await req("GET", "/social-bots/insights?days=7&sort=views");
    assert.equal(d7.status, 200);
    assert.equal(d7.json.posts.length, 2);
    assert.equal(d7.json.posts[0].igMediaId, "ig_media_reel_2"); // 18400 > 3200
    assert.equal(d7.json.summary.views, 21600);
    assert.equal(d7.json.summary.reach, 14500);
    assert.equal(d7.json.summary.totalInteractions, 1494);
    assert.equal(d7.json.summary.engagementRate, Math.round((1494 / 14500) * 10000) / 100);

    // 30-day filter should include 3 posts (excluding 65d old post)
    const d30 = await req("GET", "/social-bots/insights?days=30&sort=interactions");
    assert.equal(d30.status, 200);
    assert.equal(d30.json.posts.length, 3);
    assert.equal(d30.json.posts[0].igMediaId, "ig_media_reel_2");
    assert.equal(d30.json.posts[1].igMediaId, "ig_media_crm_1");
    assert.equal(d30.json.posts[2].igMediaId, "ig_media_carousel_3");
    assert.equal(d30.json.topPosts.length, 3);
  });

  await test("Single-post refresh updates metrics idempotently with zero duplicates", async () => {
    mockMode = "updated_single";
    const beforeCount = queryRow("SELECT COUNT(*) n FROM sb_instagram_insights").n;

    const r = await req("POST", "/social-bots/insights/sync", {
      channel_id: igChannelId,
      ig_media_id: "ig_media_crm_1",
    });
    assert.equal(r.status, 200);
    assert.equal(r.json.ok, true);
    assert.equal(r.json.post.views, 5100);
    assert.equal(r.json.post.reach, 4000);
    assert.equal(r.json.post.likes, 250);
    assert.equal(r.json.post.totalInteractions, 425);

    const afterCount = queryRow("SELECT COUNT(*) n FROM sb_instagram_insights").n;
    assert.equal(afterCount, beforeCount, "must upsert idempotently without duplicating rows");
    mockMode = "normal";
  });

  await test("Permission error (instagram_manage_insights) returns clear Persian message and redacts token", async () => {
    mockMode = "permission_denied";
    const r = await req("POST", "/social-bots/insights/sync", { channel_id: igChannelId });
    assert.equal(r.status, 200);
    assert.ok(r.json.permissionError && r.json.permissionError.includes("instagram_manage_insights"));
    assert.ok(r.json.permissionError.includes("مجوز دسترسی به آمار اینستاگرام"));
    assert.ok(!r.text.includes(SECRET_TOKEN), "token must be redacted from response");
    mockMode = "normal";
  });

  await test("Graph API error strictly redacts access token from HTTP response and logs", async () => {
    mockMode = "token_leak_error";
    const r = await req("POST", "/social-bots/insights/sync", { channel_id: igChannelId });
    assert.equal(r.status, 502);
    assert.ok(!r.text.includes(SECRET_TOKEN), "token must never appear in error response");
    assert.ok(r.text.includes("<redacted>"), "error should contain redaction marker");
    const logRows = queryRows("SELECT detail FROM sb_log WHERE action LIKE 'insights.%'");
    for (const lr of logRows) {
      assert.ok(!String(lr.detail || "").includes(SECRET_TOKEN), "token must never appear in sb_log");
    }
    mockMode = "normal";
  });

  console.log(`\nAll ${passed}/${passed} Instagram Post Insights offline tests passed!`);
} finally {
  if (server) await new Promise((r) => server.close(r));
  fs.rmSync(dir, { recursive: true, force: true });
}
