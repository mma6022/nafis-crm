// Real Chromium Playwright screenshots (1280px desktop & 390px mobile) of the new
// Visual Instagram Channel Publishing & Scheduled Publishing UI (flag.social_channels_schedule_v1).
// Runs completely offline on a throwaway copy of /workspace/t861/masked.db.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
const { chromium } = require(process.env.PW_CORE || "/usr/local/lib/pnpm/5/.pnpm/playwright-core@1.59.1/node_modules/playwright-core/index.js");

const srcDb = process.env.FIXTURE_DB || "/workspace/t861/masked.db";
if (fs.realpathSync(srcDb) === "/var/lib/nafisvam/customers.db") throw new Error("refusing live DB");

const uiDist = process.env.SHOTS_UI || "/workspace/t1247/repo/artifacts/crm-dashboard/dist/public";
const shotsDir = process.env.SHOTS_DIR || "/workspace/social-channels-v2";
fs.mkdirSync(shotsDir, { recursive: true });

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "sc-ig-shots-"));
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
  SESSION_SECRET: "shots-sc-ig-" + crypto.randomBytes(8).toString("hex") + "-0123456789abcdef",
});

globalThis.fetch = async () => { throw new Error("no network in shots"); };

/** Generates a crisp valid PNG (240x240 Navy & Gold branded card) with zero external deps. */
function makeBrandPng(w = 240, h = 240) {
  const raw = Buffer.alloc((w * 3 + 1) * h);
  for (let y = 0; y < h; y++) {
    const rowOff = y * (w * 3 + 1);
    raw[rowOff] = 0;
    for (let x = 0; x < w; x++) {
      const off = rowOff + 1 + x * 3;
      const border = x < 14 || x >= w - 14 || y < 14 || y >= h - 14;
      const goldBand = y >= 96 && y <= 144 && x >= 34 && x <= w - 34;
      if (border || goldBand) {
        raw[off] = 0xbc; raw[off + 1] = 0x92; raw[off + 2] = 0x52; // Gold #bc9252
      } else {
        const t = y / h;
        raw[off] = Math.round(0x15 + t * 18);
        raw[off + 1] = Math.round(0x2b + t * 24);
        raw[off + 2] = Math.round(0x6e + t * 28); // Navy #152b6e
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

  BB.setBaleBotFetch(async () => { throw new Error("no bale fetch"); });
  S.setSbEnv(() => ({ BALE_BOT_KEY_FILE: keyFile }));
  S.setSbFetch(async () => ({ ok: true, status: 200, json: async () => ({ ok: true, result: { id: 1 } }) }));

  const setFlag = (k, v) =>
    execute(
      "INSERT INTO call_queue_settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
      [k, v],
    );
  for (const k of ["flag.bale_bot", "flag.bale_bot.user.1", "flag.social_hub_v1", S.SB_FLAG, S.SC_FLAG, S.SC_SCHED_FLAG]) {
    setFlag(k, "1");
  }
  S.ensureSbSchema();

  const seal = (id, uid, tok) => sealBotToken({ BALE_BOT_KEY_FILE: keyFile }, tok, baleBotAad(id, uid));
  const shared = queryRow("SELECT id FROM bale_bots WHERE user_id=0");
  if (shared) {
    const sv = seal(shared.id, 0, "987654321:" + "B".repeat(32));
    execute("UPDATE bale_bots SET token_ct=?, token_key_id=?, status='on', bot_username='nafis_vam_bot' WHERE id=?", [sv.value, sv.keyId, shared.id]);
  }
  const nowIso = new Date().toISOString();
  const tgId = execute("INSERT INTO bale_bots(user_id,status,bot_username,bot_name,created_at,updated_at) VALUES(-1,'platform_on','nafisvam_tg_bot','نفیس وام',?,?)", [nowIso, nowIso]);
  const ts = seal(tgId, -1, "123456789:" + "A".repeat(35));
  execute("UPDATE bale_bots SET token_ct=?, token_key_id=? WHERE id=?", [ts.value, ts.keyId, tgId]);

  const adm = { id: 1, role: "admin", baseRole: "admin", active: true };
  S.sbAddChannel(adm, {
    platform: "instagram",
    title: "صفحه رسمی اینستاگرام نفیس وام",
    chatRef: "@nafisvam_official",
    igUserId: "17841400008460056",
    accessToken: "EAAGShotsPlaceholderToken1234567890abcdef",
  });
  S.sbAddChannel(adm, { platform: "bale", title: "کانال نفیس وام در بله", chatRef: "@nafisvam" });
  S.sbAddChannel(adm, { platform: "telegram", title: "کانال نفیس وام در تلگرام", chatRef: "@nafisvam" });
  execute("UPDATE sb_channels SET status='ok'");

  const chans = S.sbChannels();
  const igCh = chans.find((c) => c.platform === "instagram");
  const tgCh = chans.find((c) => c.platform === "telegram");
  const baleCh = chans.find((c) => c.platform === "bale");

  // Store a crisp sample poster image
  const pngBuf = makeBrandPng(320, 320);
  const sampleFile = path.join(dir, "nafis-poster.png");
  fs.writeFileSync(sampleFile, pngBuf);
  const mediaItem = S.sbStoreMedia(1, { buffer: pngBuf, mimetype: "image/png", originalname: "nafis-winter-plan.png", size: pngBuf.length }, nowIso);

  // Seed realistic scheduled posts
  const p1 = S.sbCreatePost(adm, {
    text: "طرح ویژهٔ زمستانه نفیس وام با بازپرداخت ۲۴ ماهه و شرایط آسان فعال شد.\nبرای مشاوره رایگان به دایرکت پیام دهید.\n#نفیس_وام #تسهیلات",
    channelIds: [igCh.id, tgCh.id],
    igFormat: "photo",
    mediaTokens: [mediaItem.token],
    scheduledAt: new Date(Date.now() + 26 * 3600_000).toISOString(),
    confirm: true,
  });
  const p2 = S.sbCreatePost(adm, {
    text: "اطلاعیه: ساعت کاری شعب و پشتیبانی نفیس وام در روز پنج‌شنبه از ۹ صبح تا ۱۴ خواهد بود.",
    channelIds: [baleCh.id, tgCh.id],
    scheduledAt: new Date(Date.now() + 50 * 3600_000).toISOString(),
    confirm: true,
  });
  const p3 = S.sbCreatePost(adm, {
    text: "گزارش عملکرد ماهانه نفیس وام — پرداخت بیش از ۴۵۰ پرونده در آذرماه",
    channelIds: [igCh.id],
    igFormat: "photo",
    mediaTokens: [mediaItem.token],
    scheduledAt: new Date(Date.now() + 72 * 3600_000).toISOString(),
    confirm: true,
  });
  execute("UPDATE sb_posts SET status='done', finished_at=? WHERE id=?", [nowIso, p3.id]);
  execute("UPDATE sb_post_targets SET status='sent', sent_at=? WHERE post_id=?", [nowIso, p3.id]);

  // Serve API + built UI
  const { default: authRouter } = await import("../src/routes/auth.ts");
  const app = express();
  mountPublicSocialMediaRoutes(app);
  app.use(cookieParser());
  app.use(express.json({ limit: "2mb" }));
  app.use("/api/auth", authRouter);
  app.use("/api", auth.requireAuth, router);
  app.use(express.static(uiDist));
  app.get(/.*/, (_req, res) => res.sendFile(path.join(uiDist, "index.html")));

  server = app.listen(0, "127.0.0.1");
  await new Promise((r) => server.once("listening", r));
  const port = server.address().port;
  const baseUrl = `http://127.0.0.1:${port}`;

  let cookieVal = "";
  auth.createSession(1, { cookie(_n, v) { cookieVal = v; } });

  browser = await chromium.launch({
    headless: true,
    executablePath: fs.existsSync("/usr/bin/google-chrome") ? "/usr/bin/google-chrome" : undefined,
    args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"],
  });

  const results = [];
  async function captureSet(width, height, suffix) {
    const ctx = await browser.newContext({ viewport: { width, height }, locale: "fa-IR", timezoneId: "Asia/Tehran", isMobile: width < 600, hasTouch: width < 600 });
    await ctx.addCookies([{ name: "crm_session", value: cookieVal, domain: "127.0.0.1", path: "/" }]);
    const page = await ctx.newPage();
    page.on("pageerror", (e) => console.log("pageerror", String(e).slice(0, 300)));
    const shot = async (name) => { await page.waitForTimeout(350); const f = name + "-" + suffix + ".png"; await page.screenshot({ path: path.join(shotsDir, f), fullPage: false }); console.log("shot", f); };
    const overflow = async (label) => {
      const m = await page.evaluate(() => {
        const bar = document.querySelector(".sbc-tabs");
        const tabs = bar ? [...bar.querySelectorAll(".sh-tab")].map((t) => ({ t: t.textContent.trim(), clipped: t.scrollWidth > t.clientWidth + 1, h: Math.round(t.getBoundingClientRect().height) })) : [];
        const doc = document.documentElement;
        return { page: doc.scrollWidth - doc.clientWidth, barScrollable: bar ? bar.scrollWidth > bar.clientWidth : null, tabs };
      });
      results.push({ vp: suffix, label, pageOverflow: m.page, barScrollable: m.barScrollable, clippedTabs: m.tabs.filter((t) => t.clipped).map((t) => t.t), tabHeights: m.tabs.map((t) => t.h) });
    };

    // 1. Scheduled Posts Queue Tab
    await page.goto(`${baseUrl}/social-channels?tab=scheduled`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector('[data-testid="sbc-page"]', { timeout: 15000 });
    await page.waitForSelector(`[data-testid="sbc-sched-post-${p1.id}"]`, { timeout: 15000 });
    await overflow("scheduled-queue");
    const dateText = await page.textContent(`[data-testid="sbc-sched-time-${p1.id}"]`);
    console.log("  [" + suffix + "] queue date text:", dateText.trim());
    await shot("01-scheduled-queue");

    // 2. Cancel confirmation modal
    await page.click(`[data-testid="sbc-cancel-${p1.id}"]`);
    await page.waitForSelector('[data-testid="sbc-cancel-confirm"]', { timeout: 10000 });
    await shot("02-cancel-confirm-modal");
    await page.click('[data-testid="sbc-cancel-confirm-cancel"]');
    await page.waitForSelector('[data-testid="sbc-cancel-confirm"]', { state: "detached", timeout: 10000 });

    // 3. Compose wizard: Instagram visual composer (step 2) then scheduler (step 3)
    await page.click('[data-testid="sbc-tab-posts"]');
    await page.waitForSelector('[data-testid="sbc-new"]', { timeout: 10000 });
    await page.click('[data-testid="sbc-new"]');
    await page.waitForSelector('[data-testid="sbc-wz"]', { timeout: 10000 });
    await page.click(`[data-testid="sbc-ch-${igCh.id}"]`);
    await page.click('[data-testid="sbc-next"]');
    await page.waitForSelector('[data-testid="sbc-ig-banner"]', { timeout: 10000 });
    await page.setInputFiles('[data-testid="sbc-media-input"]', sampleFile);
    await page.waitForSelector('[data-testid="sbc-media-grid"]', { timeout: 10000 });
    await page.fill('[data-testid="sbc-text"]', "طرح تسهیلات فوری نفیس وام بدون ضامن رسمی\nبرای ثبت درخواست به سایت مراجعه کنید.\n#نفیس_وام #وام_فوری");
    const rm = await page.locator(".sb-media-rm").first().boundingBox();
    results.push({ vp: suffix, label: "media-remove", w: Math.round(rm.width), h: Math.round(rm.height) });
    await page.locator('[data-testid="sbc-media-grid"]').scrollIntoViewIfNeeded();
    await shot("04-compose-ig-visual");

    await page.click('[data-testid="sbc-next"]');
    await page.waitForSelector('[data-testid="sbc-mode-scheduled"]', { timeout: 10000 });
    await page.click('[data-testid="sbc-mode-scheduled"]');
    await page.waitForSelector('[data-testid="sbc-sched-picker"]', { timeout: 10000 });
    await page.selectOption('[data-testid="sbc-sched-hour"]', "14");
    await page.selectOption('[data-testid="sbc-sched-min"]', "30");
    const subs = await page.evaluate(() => [...document.querySelectorAll('[data-testid="sbc-mode-now"] .rb span, [data-testid="sbc-mode-scheduled"] .rb span')].map((e) => ({ clipped: e.scrollWidth > e.clientWidth + 1 || e.scrollHeight > e.clientHeight + 1, ws: getComputedStyle(e).whiteSpace })));
    const steps = await page.evaluate(() => { const last = [...document.querySelectorAll('[data-testid="sbc-wz-wrap"] .sh-stp')].pop(); const r = last.getBoundingClientRect(); return { left: Math.round(r.left), right: Math.round(innerWidth - r.right) }; });
    results.push({ vp: suffix, label: "step3-radio-subs", subs, lastStepEdges: steps });
    await page.locator('[data-testid="sbc-wz"] .sh-wz-b').evaluate((e) => { e.scrollTop = 0; });
    await shot("03-compose-schedule");
    await page.locator('[data-testid="sbc-wz"] button[aria-label="بستن"]').click();

    // 5. Channels tab + delete confirmation + Instagram add channel id field
    await page.click('[data-testid="sbc-tab-channels"]');
    await page.waitForSelector(`[data-testid="sbc-crow-${igCh.id}"]`, { timeout: 10000 });
    await overflow("channels");
    await shot("05-channels");
    await page.click(`[data-testid="sbc-cdel-${igCh.id}"]`);
    await page.waitForSelector('[data-testid="sbc-del-confirm"]', { timeout: 10000 });
    await shot("06-delete-channel-confirm");
    await page.click('[data-testid="sbc-del-confirm-cancel"]');
    await page.waitForSelector('[data-testid="sbc-del-confirm"]', { state: "detached", timeout: 10000 });
    await page.click('[data-testid="sbc-ch-add"]');
    await page.waitForSelector('[data-testid="sbc-addch"]', { timeout: 10000 });
    await page.click('[data-testid="sbc-addch-p-instagram"]');
    await page.locator('[data-testid="sbc-addch"] button', { hasText: "ادامه" }).click();
    const igInput = page.locator('[data-testid="sbc-addch"] input[inputmode="numeric"]').first();
    await igInput.waitFor({ timeout: 10000 });
    await igInput.fill("۱۷۸۴۱۴۰۰۰۰۸۴۶۰۰۵۶");
    const igVal = await igInput.inputValue();
    results.push({ vp: suffix, label: "igUserId-persian-input", value: igVal, placeholder: await igInput.getAttribute("placeholder") });
    await shot("07-add-ig-channel-id");
    await ctx.close();
  }

  console.log("Capturing 1280px desktop screenshots...");
  await captureSet(1280, 900, "1280");
  console.log("Capturing 390px mobile screenshots...");
  await captureSet(390, 844, "390");
  console.log(JSON.stringify(results, null, 1));
  console.log("Saved screenshots to", shotsDir);
} finally {
  if (browser) await browser.close();
  if (server) server.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
