// Offline Playwright screenshots for Unified Media Upload & Preview across all channels (t1358 / Armita spec).
// Runs completely offline under `unshare -rn` on a throwaway copy of /workspace/t861/masked.db.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
const { chromium } = require(process.env.PW_CORE || "/usr/local/lib/pnpm/5/.pnpm/playwright-core@1.59.1/node_modules/playwright-core/index.js");

const srcDb = process.env.FIXTURE_DB || "/workspace/t861/masked.db";
if (fs.realpathSync(srcDb) === "/var/lib/nafisvam/customers.db") throw new Error("refusing live DB");

const uiDist = process.env.SHOTS_UI || "/workspace/t1358-channel-media/artifacts/crm-dashboard/dist/public";
const shotsDir = process.env.SHOTS_DIR || "/workspace/t1358-shots";
fs.mkdirSync(shotsDir, { recursive: true });

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sc-media-shots-"));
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
  SESSION_SECRET: "shots-sc-media-" + crypto.randomBytes(8).toString("hex") + "-0123456789abcdef",
});

globalThis.fetch = async () => { throw new Error("no network in shots"); };

function makeBrandPng(w = 480, h = 320) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const rowOff = y * (w * 3 + 1);
    raw[rowOff] = 0;
    for (let x = 0; x < w; x++) {
      const off = rowOff + 1 + x * 3;
      const border = x < 16 || x >= w - 16 || y < 16 || y >= h - 16;
      const goldBand = y >= 132 && y <= 188 && x >= 56 && x <= w - 56;
      if (border || goldBand) {
        raw[off] = 0xbc; raw[off + 1] = 0x92; raw[off + 2] = 0x52;
      } else {
        const t = y / h;
        raw[off] = Math.round(0x15 + t * 18);
        raw[off + 1] = Math.round(0x2b + t * 24);
        raw[off + 2] = Math.round(0x6e + t * 28);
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
  const { default: router } = await import("../src/routes/index.ts");
  const { mountPublicSocialMediaRoutes } = await import("../src/routes/social-bots.ts");
  const S = await import("../src/lib/social-bots.ts");
  const BB = await import("../src/lib/bale-bot.ts");
  const { sealBotToken, baleBotAad } = await import("../src/lib/bale-bot-crypto.ts");

  BB.setBaleBotFetch(async () => ({ ok: true, status: 200, json: async () => ({ ok: true, result: { id: 1 } }) }));
  S.setSbEnv(() => ({ BALE_BOT_KEY_FILE: keyFile }));
  S.setSbFetch(async () => ({ ok: true, status: 200, json: async () => ({ ok: true, result: { id: 1 } }) }));

  const setFlag = (k, v) =>
    execute(
      "INSERT INTO call_queue_settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      [k, v],
    );
  for (const k of ["flag.bale_bot", "flag.bale_bot.user.1", "flag.social_hub_v1", "flag.dark_theme_v1", S.SB_FLAG, S.SC_FLAG, S.SC_SCHED_FLAG]) {
    setFlag(k, "1");
  }
  S.ensureSbSchema();

  const nowIso = new Date().toISOString();
  // Seed Bale shared bot + Telegram bot
  const sharedUid = BB.BB_SHARED_BOT_USER_ID ?? 0;
  const existingBale = queryRow("SELECT id, user_id FROM bale_bots WHERE user_id=? LIMIT 1", [sharedUid]);
  if (existingBale) {
    const sealed = sealBotToken({ BALE_BOT_KEY_FILE: keyFile }, "111111111:" + "B".repeat(35), baleBotAad(existingBale.id, existingBale.user_id));
    execute("UPDATE bale_bots SET token_ct=?, token_key_id=?, status='on' WHERE id=?", [sealed.value, sealed.keyId, existingBale.id]);
  } else {
    const bid = execute("INSERT INTO bale_bots(user_id,bot_user_id,bot_username,bot_name,token_ct,token_key_id,status,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)",
      [sharedUid, "999", "nafis_bale_bot", "ربات نفیس وام", "", "k1", "on", nowIso, nowIso]);
    const sealed = sealBotToken({ BALE_BOT_KEY_FILE: keyFile }, "111111111:" + "B".repeat(35), baleBotAad(bid, sharedUid));
    execute("UPDATE bale_bots SET token_ct=?, token_key_id=? WHERE id=?", [sealed.value, sealed.keyId, bid]);
  }

  const tgBotId = execute(
    "INSERT INTO bale_bots(user_id,status,bot_username,bot_name,created_at,updated_at) VALUES(-1,'platform_on','nafisvam_tg_bot','نفیس وام',?,?)",
    [nowIso, nowIso],
  );
  const tgSealed = sealBotToken({ BALE_BOT_KEY_FILE: keyFile }, "123456789:" + "A".repeat(35), baleBotAad(tgBotId, -1));
  execute("UPDATE bale_bots SET token_ct=?, token_key_id=? WHERE id=?", [tgSealed.value, tgSealed.keyId, tgBotId]);

  const adminUser = { id: 1, role: "admin", baseRole: "admin", active: true };
  S.sbAddChannel(adminUser, { platform: "bale", title: "کانال رسمی بله نفیس وام", chatRef: "@nafisvam_bale" });
  S.sbAddChannel(adminUser, { platform: "telegram", title: "کانال تلگرام نفیس وام", chatRef: "@nafisvam" });

  // Populate default variables
  const defaultVars = S.sbVars();
  S.sbAutoFillVars(adminUser);
  const firstVarKey = defaultVars[0]?.key || "";

  const { default: authRouter } = await import("../src/routes/auth.ts");
  const app = express();
  mountPublicSocialMediaRoutes(app);
  app.use(cookieParser());
  app.use(express.json({ limit: "2mb" }));
  app.use("/api/auth", authRouter);
  app.use("/api", auth.requireAuth, router);
  app.use(express.static(uiDist));
  app.get(/^\/(?!api\/).*/, (_req, res) => res.sendFile(path.join(uiDist, "index.html")));
  server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  let sessionCookie = { name: "", value: "" };
  auth.createSession(1, { cookie(name, val) { sessionCookie = { name, value: val }; } });

  const samplePngPath = path.join(dir, "nafis-campaign-poster.png");
  fs.writeFileSync(samplePngPath, makeBrandPng(480, 320));

  browser = await chromium.launch({ headless: true, executablePath: process.env.CHROME_PATH || "/usr/bin/google-chrome", args: ["--no-sandbox"] });

  const openComposerAndAttach = async (page, dark) => {
    if (dark) {
      await page.addInitScript(() => {
        localStorage.setItem("nafis.theme.boot", "dark");
        localStorage.setItem("nafis.theme.u1", "dark");
      });
    } else {
      await page.addInitScript(() => {
        localStorage.setItem("nafis.theme.boot", "light");
        localStorage.setItem("nafis.theme.u1", "light");
      });
    }
    await page.goto(`${baseUrl}/social-channels`, { waitUntil: "domcontentloaded" });
    await page.evaluate((isDark) => {
      document.documentElement.setAttribute("data-theme", isDark ? "dark" : "light");
    }, dark);
    await page.waitForSelector('[data-testid="sbc-page"]', { timeout: 15000 });
    await page.click('[data-testid="sbc-new"]');
    await page.waitForSelector('[data-testid="sbc-wz"]', { timeout: 10000 });

    // Select Bale and Telegram channels
    const chans = await page.locator('[data-testid^="sbc-ch-"]').all();
    for (const ch of chans.slice(0, 2)) await ch.click();
    await page.click('[data-testid="sbc-next"]');

    // Step 1: upload sample PNG via hidden file input
    await page.waitForSelector('[data-testid="sbc-media-input"]', { state: "attached", timeout: 10000 });
    await page.setInputFiles('[data-testid="sbc-media-input"]', samplePngPath);
    await page.waitForSelector('[data-testid="sbc-media-card"]', { timeout: 10000 });

    // Fill caption
    await page.fill('[data-testid="sbc-text"]', "شرایط ویژه دریافت تسهیلات فوری " + (firstVarKey ? `{{${firstVarKey}}}` : "نفیس وام") + " برای متقاضیان جدید\nجهت ثبت‌نام و مشاوره رایگان با کارشناسان ما در ارتباط باشید.");
    if (dark) { await page.evaluate(() => { document.documentElement.setAttribute("data-theme", "dark"); document.documentElement.classList.add("dark"); }); }
    await page.waitForTimeout(350);
  };

  // 1. Desktop 1280 Light — Attached card + editor + 1,024 counter
  const ctx1 = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "fa-IR" });
  await ctx1.addCookies([{ name: sessionCookie.name, value: sessionCookie.value, domain: "127.0.0.1", path: "/" }]);
  const p1 = await ctx1.newPage();
  await openComposerAndAttach(p1, false);
  await p1.screenshot({ path: path.join(shotsDir, "desktop-1280-attached-light.png") });
  console.log("Saved desktop-1280-attached-light.png");

  // 2. Desktop 1280 Light — Step 4 Final Preview Card
  await p1.click('[data-testid="sbc-next"]'); // to Step 2 (Schedule)
  await p1.waitForSelector('[data-testid="sbc-mode-now"]', { timeout: 10000 });
  await p1.click('[data-testid="sbc-next"]'); // to Step 3 (Preview)
  await p1.waitForSelector('[data-testid="sbc-preview"]', { timeout: 10000 });
  await p1.waitForTimeout(300);
  await p1.screenshot({ path: path.join(shotsDir, "desktop-1280-preview-light.png") });
  console.log("Saved desktop-1280-preview-light.png");
  await ctx1.close();

  // 3. Mobile 390 Light — Attached card with 44px buttons + editor
  const ctx2 = await browser.newContext({ viewport: { width: 390, height: 844 }, locale: "fa-IR" });
  await ctx2.addCookies([{ name: sessionCookie.name, value: sessionCookie.value, domain: "127.0.0.1", path: "/" }]);
  const p2 = await ctx2.newPage();
  await openComposerAndAttach(p2, false);
  await p2.screenshot({ path: path.join(shotsDir, "mobile-390-attached-light.png") });
  console.log("Saved mobile-390-attached-light.png");
  await ctx2.close();

  // 4. Desktop 1280 Dark — Attached card + editor + brighter dashed var chips
  const ctx3 = await browser.newContext({ viewport: { width: 1280, height: 800 }, locale: "fa-IR" });
  await ctx3.addCookies([{ name: sessionCookie.name, value: sessionCookie.value, domain: "127.0.0.1", path: "/" }]);
  const p3 = await ctx3.newPage();
  await openComposerAndAttach(p3, true);
  await p3.screenshot({ path: path.join(shotsDir, "desktop-1280-attached-dark.png") });
  console.log("Saved desktop-1280-attached-dark.png");
  await ctx3.close();

  console.log("ALL 4 SCREENSHOTS CAPTURED SUCCESSFULLY!");
} finally {
  if (browser) await browser.close().catch(() => {});
  if (server) server.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
