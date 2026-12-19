// Real Chromium Playwright screenshots (1280x900 desktop & 390x844 mobile) of the
// Instagram Post Insights tab (flag.social_channels_insights_v1).
// Runs completely offline on a throwaway copy of /workspace/t861/masked.db.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
const { chromium } = require(process.env.PW_CORE || "/usr/local/lib/pnpm/5/.pnpm/playwright-core@1.59.1/node_modules/playwright-core/index.js");

const srcDb = process.env.FIXTURE_DB || "/workspace/t861/masked.db";
if (fs.realpathSync(srcDb) === "/var/lib/nafisvam/customers.db") throw new Error("refusing live DB");

const uiDist = process.env.SHOTS_UI || "/workspace/t1305-ig-insights/artifacts/crm-dashboard/dist/public";
const shotsDir = process.env.SHOTS_DIR || "/workspace/ig-insights-v2";
fs.mkdirSync(shotsDir, { recursive: true });

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sc-ig-ins-shots-"));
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
  SESSION_SECRET: "shots-ig-ins-" + crypto.randomBytes(8).toString("hex") + "-0123456789abcdef",
});

globalThis.fetch = async () => { throw new Error("no network in shots"); };

/** Generates a crisp valid PNG (264x264 Navy & Gold branded card) with zero external deps. */
function makeBrandPng(variant = 0, w = 264, h = 264) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const rowOff = y * (w * 3 + 1);
    raw[rowOff] = 0;
    for (let x = 0; x < w; x++) {
      const off = rowOff + 1 + x * 3;
      const border = x < 14 || x >= w - 14 || y < 14 || y >= h - 14;
      const band = variant === 1
        ? (Math.abs((x - w / 2) * 0.7 - (y - h / 2)) < 20)
        : (y >= 106 && y <= 156 && x >= 36 && x <= w - 36);
      if (border || band) {
        raw[off] = 0xbc; raw[off + 1] = 0x92; raw[off + 2] = 0x52;
      } else {
        const t = y / h;
        const shift = variant * 14;
        raw[off] = Math.min(255, Math.round(0x15 + t * 20 + shift));
        raw[off + 1] = Math.min(255, Math.round(0x2b + t * 26 + shift));
        raw[off + 2] = Math.min(255, Math.round(0x6e + t * 28));
      }
    }
  }
  const crc32 = (buf) => {
    let c = 0xffffffff;
    for (let i = 0; i < buf.length; i++) {
      c ^= buf[i];
      for (let k = 0; k < 8; k++) c = (c >>> 1) ^ (0xedb88320 & -(c & 1));
    }
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type, data) => {
    const len = Buffer.alloc(4); len.writeUInt32BE(data.length, 0);
    const t = Buffer.from(type, "ascii");
    const c = Buffer.alloc(4); c.writeUInt32BE(crc32(Buffer.concat([t, data])), 0);
    return Buffer.concat([len, t, data, c]);
  };
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(w, 0); ihdr.writeUInt32BE(h, 4);
  ihdr[8] = 8; ihdr[9] = 2; ihdr[10] = 0; ihdr[11] = 0; ihdr[12] = 0;
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([sig, chunk("IHDR", ihdr), chunk("IDAT", zlib.deflateSync(raw)), chunk("IEND", Buffer.alloc(0))]);
}

let server, browser;
try {
  const express = (await import("express")).default;
  const cookieParser = (await import("cookie-parser")).default;
  const { execute, queryRow } = await import("../src/lib/crm-db.ts");
  const auth = await import("../src/lib/auth.ts");
  const S = await import("../src/lib/social-bots.ts");
  const { default: sbRouter } = await import("../src/routes/social-bots.ts");
  const { default: authRouter } = await import("../src/routes/auth.ts");

  S.setSbEnv(() => ({ BALE_BOT_KEY_FILE: keyFile }));
  S.setSbClock(() => new Date("2026-12-19T10:00:00.000Z"));

  // Enable flags
  execute("INSERT OR REPLACE INTO call_queue_settings(key, value, updated_at) VALUES('flag.social_channels_v1', '1', datetime('now'))");
  execute("INSERT OR REPLACE INTO call_queue_settings(key, value, updated_at) VALUES('flag.social_channels_schedule_v1', '1', datetime('now'))");
  execute("INSERT OR REPLACE INTO call_queue_settings(key, value, updated_at) VALUES('flag.social_channels_insights_v1', '1', datetime('now'))");
  S.ensureSbSchema();

  const adminRow = queryRow("SELECT id, username, full_name, role FROM users WHERE id=1") || queryRow("SELECT id, username, full_name, role FROM users WHERE role='admin' AND active=1 ORDER BY id LIMIT 1");
  const adminUser = { id: adminRow.id, role: "admin", baseRole: "admin", active: 1 };

  // Seed an Instagram channel
  const chs = S.sbAddChannel(adminUser, {
    platform: "instagram",
    title: "صفحهٔ رسمی نفیس وام",
    chatRef: "@nafisvam_official",
    igUserId: "17841400008460056",
    accessToken: "EAAGm0PX4ZCpsBA_SHOTS_TEST_TOKEN_1234567890",
  });
  const igCh = chs.find((c) => c.platform === "instagram");

  const png0 = makeBrandPng(0);
  const png1 = makeBrandPng(1);
  const png2 = makeBrandPng(2);

  const app = express();
  app.use(cookieParser());
  app.use(express.json({ limit: "2mb" }));
  app.use("/api/auth", authRouter);
  app.get("/api/page-access/me", (_req, res) => res.json({ allowed: ["*"], hidden: [] }));
  app.get("/api/site-notifications/unread-count", (_req, res) => res.json({ count: 0 }));
  app.get("/api/reminders/due", (_req, res) => res.json({ reminders: [] }));
  app.get("/api/reminders", (_req, res) => res.json({ reminders: [] }));
  app.get("/api/chat/presence", (_req, res) => res.json({ online: [] }));
  app.get("/api/dark-theme/me", (_req, res) => res.json({ enabled: false }));
  app.get("/api/glass-ui/me", (_req, res) => res.json({ enabled: false }));
  app.get("/api/sales-shell/me", (_req, res) => res.json({ enabled: false }));
  app.get("/api/shot-thumb/:idx.png", (req, res) => {
    res.setHeader("Content-Type", "image/png");
    const i = Number(req.params.idx);
    res.send(i === 1 ? png1 : i === 2 ? png2 : png0);
  });
  app.use("/api", sbRouter);
  app.use(express.static(uiDist));
  app.get(/.*/, (_req, res) => res.sendFile(path.join(uiDist, "index.html")));

  await new Promise((resolve) => { server = app.listen(0, "127.0.0.1", resolve); });
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;
  let sessionCookieName = "crm_session";
  let sessionToken = "";
  auth.createSession(adminRow.id, { cookie(name, val) { sessionCookieName = name; sessionToken = val; } });

  browser = await chromium.launch({ headless: true, executablePath: fs.existsSync("/usr/bin/google-chrome") ? "/usr/bin/google-chrome" : undefined, args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"] });

  const openPage = async (viewport) => {
    const ctx = await browser.newContext({ viewport, locale: "fa-IR", timezoneId: "Asia/Tehran" });
    await ctx.addCookies([{ name: sessionCookieName, value: sessionToken, domain: "127.0.0.1", path: "/" }]);
    const page = await ctx.newPage();
    page.on("pageerror", (e) => console.log("PAGEERROR:", String(e)));
    page.on("console", (m) => { if (m.type() === "error") console.log("CONSOLE ERR:", m.text()); });
    page.on("response", (r) => { if (r.url().includes("/api/") && r.status() >= 400) console.log("API ERR:", r.status(), r.url()); });
    await page.goto(`${baseUrl}/social-channels?tab=insights`, { waitUntil: "domcontentloaded" });
    try {
      await page.waitForSelector('[data-testid="sbc-insights-tab"]', { timeout: 10000 });
    } catch (e) {
      console.log("URL:", page.url(), "BODY:", (await page.evaluate(() => document.body.innerText)).slice(0, 300));
      throw e;
    }
    await page.evaluate(() => document.fonts && document.fonts.ready);
    await page.waitForTimeout(300);
    return { ctx, page };
  };

  // 1. Empty state screenshot on 390x844 mobile (before any synced posts exist)
  {
    const { ctx, page } = await openPage({ width: 390, height: 844 });
    await page.waitForSelector('[data-testid="sbc-ins-empty-no-posts"]');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    console.log("02-ig-insights-empty-390 overflow:", overflow, "px");
    await page.screenshot({ path: path.join(shotsDir, "03-ig-insights-empty-390.png"), fullPage: true });
    await ctx.close();
  }

  // 2. Seed rich realistic insights rows for desktop & mobile screenshots
  const seedRows = [
    {
      ig_media_id: "18012345678900001",
      post_id: 101,
      media_type: "REELS",
      caption: "آموزش سریع دریافت تسهیلات خرید کالا بدون ضامن در نفیس وام — همین الان ثبت‌نام کنید و ظرف ۴۸ ساعت اعتبار بگیرید.",
      permalink: "https://www.instagram.com/reel/NAFIS001/",
      thumbnail_url: "/api/shot-thumb/1.png",
      published_at: "2026-12-18T06:31:00.000Z",
      views: 24850,
      reach: 16420,
      likes: 1120,
      comments: 148,
      saves: 412,
      shares: 235,
      total_interactions: 1915,
      avg_watch_time_ms: 21500,
      total_watch_time_ms: 5340000,
    },
    {
      ig_media_id: "18012345678900002",
      post_id: 102,
      media_type: "CAROUSEL_ALBUM",
      caption: "مقایسه کامل طرح‌های وام آذر ۱۴۰۵؛ کدام طرح بیشترین سقف و کمترین سود را دارد؟ ورق بزنید و جدول اقساط را ببینید.",
      permalink: "https://www.instagram.com/p/NAFIS002/",
      thumbnail_url: "/api/shot-thumb/0.png",
      published_at: "2026-12-15T11:15:00.000Z",
      views: 11240,
      reach: 8650,
      likes: 645,
      comments: 79,
      saves: 288,
      shares: 94,
      total_interactions: 1106,
      avg_watch_time_ms: null,
      total_watch_time_ms: null,
    },
    {
      ig_media_id: "18012345678900003",
      post_id: null,
      media_type: "IMAGE",
      caption: "اطلاعیه شروع ثبت‌نام مرحله جدید وام فوری نفیس وام ویژه مشتریان خوش‌حساب.",
      permalink: "https://www.instagram.com/p/NAFIS003/",
      thumbnail_url: "/api/shot-thumb/2.png",
      published_at: "2026-12-11T08:45:00.000Z",
      views: 6820,
      reach: 5190,
      likes: 342,
      comments: 41,
      saves: 96,
      shares: 38,
      total_interactions: 517,
      avg_watch_time_ms: null,
      total_watch_time_ms: null,
    },
  ];
  for (const r of seedRows) {
    execute(
      `INSERT INTO sb_instagram_insights(
        ig_media_id, channel_id, post_id, media_type, caption, permalink, thumbnail_url,
        published_at, views, reach, likes, comments, saves, shares, total_interactions,
        avg_watch_time_ms, total_watch_time_ms, synced_at
      ) VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      [
        r.ig_media_id, igCh.id, r.post_id, r.media_type, r.caption, r.permalink, r.thumbnail_url,
        r.published_at, r.views, r.reach, r.likes, r.comments, r.saves, r.shares, r.total_interactions,
        r.avg_watch_time_ms, r.total_watch_time_ms, "2026-12-19T06:31:00.000Z",
      ]
    );
  }

  // 3. Desktop 1280x900
  {
    const { ctx, page } = await openPage({ width: 1280, height: 900 });
    await page.waitForSelector('[data-testid="sbc-ins-kpis"]');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    console.log("01-ig-insights-1280 overflow:", overflow, "px");
    await page.screenshot({ path: path.join(shotsDir, "01-ig-insights-1280.png"), fullPage: true });
    await ctx.close();
  }

  // 4. Mobile 390x844
  {
    const { ctx, page } = await openPage({ width: 390, height: 844 });
    await page.waitForSelector('[data-testid="sbc-ins-kpis"]');
    const metrics = await page.evaluate(() => {
      const overflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;
      const btns = [...document.querySelectorAll('.sb-ins-wrap button, .sb-ins-wrap a.sb-ins-act-btn')].map((el) => ({
        text: el.textContent?.trim().slice(0, 24),
        h: Math.round(el.getBoundingClientRect().height),
      }));
      return { overflow, minBtnH: Math.min(...btns.map((b) => b.h)), btns };
    });
    console.log("01-ig-insights-390 overflow:", metrics.overflow, "px | min touch target height:", metrics.minBtnH, "px");
    const chips = await page.evaluate(() => { const tops = [...document.querySelectorAll('.sb-ins-chip')].map((e) => Math.round(e.getBoundingClientRect().top)); return { count: tops.length, rows: new Set(tops).size }; });
    console.log("01-ig-insights-390 chips:", JSON.stringify(chips));
    await page.screenshot({ path: path.join(shotsDir, "01-ig-insights-390.png"), fullPage: true });
    const card = page.locator('[data-testid^="sbc-ins-post-"]').first();
    await card.evaluate((el) => { const dock = parseFloat(getComputedStyle(document.documentElement).getPropertyValue('--sbc-dock')) || 0; const r = el.getBoundingClientRect(); window.scrollBy(0, r.bottom - (innerHeight - dock - 16)); });
    await page.waitForTimeout(400);
    const box = await card.boundingBox();
    const dbg = await card.evaluate((el) => { const f = el.querySelector('.sb-ins-card-foot'); const acts = [...el.querySelectorAll('.sb-ins-act-btn')].map((b) => { const r = b.getBoundingClientRect(); const cs = getComputedStyle(b); return { t: b.textContent.trim(), y: Math.round(r.y), h: Math.round(r.height), w: Math.round(r.width), d: cs.display, v: cs.visibility, o: cs.opacity, c: cs.color }; }); return { cardH: Math.round(el.getBoundingClientRect().height), footH: f ? Math.round(f.getBoundingClientRect().height) : null, acts, scrollY }; }); console.log("CARD DBG", JSON.stringify(dbg));
    await page.addStyleTag({ content: "body *{}" });
    await page.evaluate(() => { for (const el of document.querySelectorAll("body *")) { const cs = getComputedStyle(el); if (cs.position === "fixed" && !el.closest('[data-testid="sbc-insights-tab"]')) el.style.setProperty("visibility", "hidden", "important"); } });
    await page.waitForTimeout(200);
    await card.screenshot({ path: path.join(shotsDir, "02-ig-insights-post-card-390.png") });
    await ctx.close();
  }

  console.log("Saved screenshots to:", shotsDir);
} finally {
  if (browser) await browser.close();
  if (server) await new Promise((r) => server.close(r));
  fs.rmSync(dir, { recursive: true, force: true });
}
