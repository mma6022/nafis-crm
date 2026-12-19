// Real Chromium Playwright screenshots (1280px desktop & 390px mobile) of the new
// WhatsApp Channel wizard & composer (flag.social_channels_whatsapp_whapi_v1).
// Runs completely offline on a throwaway copy of /workspace/t861/masked.db.
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import zlib from "node:zlib";
import http from "node:http";
const { chromium } = createRequire(import.meta.url)(process.env.PW_CORE || "/usr/local/lib/pnpm/5/.pnpm/playwright-core@1.59.1/node_modules/playwright-core/index.js");

const srcDb = process.env.FIXTURE_DB || "/workspace/t861/masked.db";
if (fs.realpathSync(srcDb) === "/var/lib/nafisvam/customers.db") throw new Error("refusing live DB");

const uiDist = process.env.SHOTS_UI || "/workspace/t1334-whatsapp-whapi/artifacts/crm-dashboard/dist/public";
const shotsDir = process.env.SHOTS_DIR || "/workspace/t1334-shots";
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

const __origFetch = globalThis.fetch;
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


let server, browser, mock;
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

  const TOKEN = "whapiShotsToken_" + "Zx9".repeat(6);
  mock = http.createServer((req, res) => {
    const cs = []; req.on("data", (c) => cs.push(c));
    req.on("end", () => {
      const reply = (st, o) => { res.writeHead(st, { "Content-Type": "application/json" }); res.end(JSON.stringify(o)); };
      if ((req.headers.authorization || "") !== "Bearer " + TOKEN) return reply(401, { error: { message: "Unauthorized" } });
      const p = req.url.split("?")[0];
      if (p === "/health") return reply(200, { status: { text: "AUTH" }, user: { id: "989120001122" } });
      if (p === "/newsletters") return reply(200, { newsletters: [
        { id: "120363401234567890@newsletter", name: "کانال واتساپ نفیس", role: "owner", subscribers_count: 128 },
        { id: "120363409876543210@newsletter", name: "اطلاع‌رسانی گروه مالی نفیس", role: "admin", subscribers_count: 42 },
        { id: "120363400000000001@newsletter", name: "کانال دنبال‌شده", role: "subscriber", subscribers_count: 900 },
      ] });
      if (p.startsWith("/newsletters/")) return reply(200, { id: "x" });
      if (p.startsWith("/messages/")) return reply(200, { sent: true, message: { id: "wa_1" } });
      reply(404, {});
    });
  });
  await new Promise((r) => mock.listen(0, "127.0.0.1", r));
  const mockBase = "http://127.0.0.1:" + mock.address().port;

  BB.setBaleBotFetch(async () => { throw new Error("no bale fetch"); });
  S.setSbEnv(() => ({ BALE_BOT_KEY_FILE: keyFile }));
  S.setWhapiAllowLoopbackForTests(true);
  const realFetch = __origFetch;
  S.setSbFetch(async (url, init) => { const u = String(url); if (u.startsWith("https://gate.whapi.cloud")) { try { return await realFetch(mockBase + u.slice("https://gate.whapi.cloud".length), init); } catch (e) { console.log("MOCKERR", e.message, e.cause?.message, mockBase); throw e; } } if (u.startsWith(mockBase)) return realFetch(u, init); return { ok: true, status: 200, json: async () => ({ ok: true, result: { id: 1 } }) }; });

  const setFlag = (k, v) => execute("INSERT INTO call_queue_settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [k, v]);
  for (const k of ["flag.bale_bot", "flag.bale_bot.user.1", "flag.social_hub_v1", S.SB_FLAG, S.SC_FLAG, S.SC_SCHED_FLAG, S.SC_WA_FLAG]) setFlag(k, "1");
  S.ensureSbSchema();
  const seal = (id, uid, tok) => sealBotToken({ BALE_BOT_KEY_FILE: keyFile }, tok, baleBotAad(id, uid));
  const shared = queryRow("SELECT id FROM bale_bots WHERE user_id=0");
  if (shared) { const sv = seal(shared.id, 0, "987654321:" + "B".repeat(32)); execute("UPDATE bale_bots SET token_ct=?, token_key_id=?, status='on', bot_username='nafis_vam_bot' WHERE id=?", [sv.value, sv.keyId, shared.id]); }
  const nowIso = new Date().toISOString();
  const tgId = execute("INSERT INTO bale_bots(user_id,status,bot_username,bot_name,created_at,updated_at) VALUES(-1,'platform_on','nafisvam_tg_bot','نفیس وام',?,?)", [nowIso, nowIso]);
  const ts = seal(tgId, -1, "123456789:" + "A".repeat(35));
  execute("UPDATE bale_bots SET token_ct=?, token_key_id=? WHERE id=?", [ts.value, ts.keyId, tgId]);
  const adm = { id: 1, role: "admin", baseRole: "admin", active: true };
  S.sbAddChannel(adm, { platform: "bale", title: "کانال نفیس وام در بله", chatRef: "@nafisvam" });
  S.sbAddChannel(adm, { platform: "telegram", title: "کانال نفیس وام در تلگرام", chatRef: "@nafisvam" });
  execute("UPDATE sb_channels SET status='ok'");

  const pngBuf = makeBrandPng(320, 320);
  const sampleFile = path.join(dir, "nafis-poster.png");
  fs.writeFileSync(sampleFile, pngBuf);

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
  const baseUrl = "http://127.0.0.1:" + server.address().port;
  let cookieVal = "";
  auth.createSession(1, { cookie(_n, v) { cookieVal = v; } });

  browser = await chromium.launch({ headless: true, executablePath: fs.existsSync("/usr/bin/google-chrome") ? "/usr/bin/google-chrome" : undefined, args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage"] });
  const results = [];
  async function captureSet(width, height, suffix) {
    const ctx = await browser.newContext({ viewport: { width, height }, locale: "fa-IR", timezoneId: "Asia/Tehran", isMobile: width < 600, hasTouch: width < 600 });
    await ctx.addCookies([{ name: "crm_session", value: cookieVal, domain: "127.0.0.1", path: "/" }]);
    const page = await ctx.newPage();
    page.on("pageerror", (e) => console.log("pageerror", String(e).slice(0, 300)));
    const shot = async (name) => { await page.waitForTimeout(400); const f = name + "-" + suffix + ".png"; await page.screenshot({ path: path.join(shotsDir, f), fullPage: false }); console.log("shot", f); };
    const overflow = async (label) => { const m = await page.evaluate(() => { const d = document.documentElement; const wz = document.querySelector(".sh-wz"); return { page: d.scrollWidth - d.clientWidth, wizard: wz ? wz.scrollWidth - wz.clientWidth : null }; }); results.push({ vp: suffix, label, ...m }); };

    await page.goto(baseUrl + "/social-channels?tab=channels", { waitUntil: "domcontentloaded" });
    await page.waitForSelector('[data-testid="sbc-wa-add"]', { timeout: 15000 });
    await overflow("channels-tab");
    await shot("01-channels-tab");
    await page.click('[data-testid="sbc-wa-add"]');
    await page.waitForSelector('[data-testid="sbc-wa-step1"]', { timeout: 10000 });
    await page.fill('[data-testid="sbc-wa-token"]', TOKEN);
    await page.fill('[data-testid="sbc-wa-label"]', "خط محتوای نفیس");
    // route the saved account to the local mock Whapi by calling the API with baseUrl via page fetch is not possible from UI;
    // instead set base afterwards is not needed: UI sends no baseUrl, so intercept is done server-side below.
    await overflow("wizard-step1");
    await shot("02-wizard-step1-account");
    console.log("token len", (await page.inputValue('[data-testid="sbc-wa-token"]')).length, "disabled", await page.isDisabled('[data-testid="sbc-wa-connect"]'));
    page.on("response", (r) => { if (r.url().includes("/whatsapp/")) console.log("resp", r.status(), r.url()); });
    await page.click('[data-testid="sbc-wa-connect"]');
    await page.waitForTimeout(1500);
    console.log("err", await page.locator('[data-testid="sbc-wa-err"]').allTextContents());
    await page.waitForSelector('[data-testid="sbc-wa-step2"]', { timeout: 15000 });
    await page.click('[data-testid="sbc-wa-nl-120363401234567890@newsletter"]');
    await overflow("wizard-step2");
    await shot("03-wizard-step2-channels");
    await page.click('[data-testid="sbc-wa-manual-open"]');
    await page.fill('[data-testid="sbc-wa-manual"]', "120363405555555555@newsletter");
    await shot("04-wizard-step2-manual");
    await page.fill('[data-testid="sbc-wa-manual"]', "");
    await page.click('[data-testid="sbc-wa-nl-120363401234567890@newsletter"]');
    await page.click('[data-testid="sbc-wa-next"]');
    await page.waitForSelector('[data-testid="sbc-wa-step3"]', { timeout: 10000 });
    await overflow("wizard-step3");
    await shot("05-wizard-step3-confirm");
    await page.click('[data-testid="sbc-wa-save"]');
    await page.waitForSelector('[data-testid="sh-toast"]', { timeout: 10000 });
    if (suffix === "390") {
      await page.waitForTimeout(250);
      const tb = await page.locator('[data-testid="sh-toast"]').boundingBox();
      console.log("toast box 390:", JSON.stringify(tb));
      console.log("toast css:", JSON.stringify(await page.evaluate(() => { const t = document.querySelector('.sh-toast'); const cs = getComputedStyle(t); return { cls: t.className, parent: t.parentElement.tagName, page: !!document.querySelector('.sbc-page'), has: document.body.matches(':has(.sbc-page)'), top: cs.top, bottom: cs.bottom, sheets: [...document.styleSheets].flatMap(s => { try { return [...s.cssRules].filter(r => r.cssText.includes('sh-toast')).map(r => r.cssText.slice(0,160)); } catch { return []; } }) }; })));
      await page.screenshot({ path: path.join(shotsDir, "09-mobile-toast-top-390.png") });
      console.log("shot 09-mobile-toast-top-390.png");
    }
    await page.waitForSelector('[data-testid="sbc-wawz"]', { state: "detached", timeout: 10000 });
    await page.waitForTimeout(500);
    await overflow("channels-with-whatsapp");
    if (suffix === "1280") {
      await page.waitForSelector('[data-testid="sh-toast"]', { state: "detached", timeout: 10000 }).catch(() => {});
      await page.screenshot({ path: path.join(shotsDir, "10-channels-tab-subtitle-1280.png") });
      console.log("shot 10-channels-tab-subtitle-1280.png", (await page.locator('.sh-sech .sh-sub').first().textContent()).trim());
    }
    await shot("06-channels-with-whatsapp");

    const wa = S.sbChannels().find((c) => c.platform === "whatsapp");
    const bale = S.sbChannels().find((c) => c.platform === "bale");
    const tg = S.sbChannels().find((c) => c.platform === "telegram");
    await page.click('[data-testid="sbc-tab-posts"]');
    await page.waitForSelector('[data-testid="sbc-new"]', { timeout: 10000 });
    await page.click('[data-testid="sbc-new"]');
    await page.waitForSelector('[data-testid="sbc-wz"]', { timeout: 10000 });
    await page.click('[data-testid="sbc-ch-' + wa.id + '"]');
    await page.click('[data-testid="sbc-ch-' + bale.id + '"]');
    await page.click('[data-testid="sbc-ch-' + tg.id + '"]');
    await overflow("composer-channels");
    await shot("07-composer-channels");
    await page.click('[data-testid="sbc-next"]');
    await page.waitForSelector('[data-testid="sbc-wa-banner"]', { timeout: 10000 });
    await page.setInputFiles('[data-testid="sbc-media-input"]', sampleFile);
    await page.waitForSelector('[data-testid="sbc-media-grid"]', { timeout: 10000 });
    await page.fill('[data-testid="sbc-text"]', "آشنایی با طرح بانکی ترنم\nاین طرح بر پایهٔ اعتبارسنجی بانکی است و برای بررسی شرایط خود از لینک بایو درخواست مشاوره ثبت کنید.");
    await overflow("composer-content");
    await page.locator('[data-testid="sbc-wa-banner"]').scrollIntoViewIfNeeded();
    await shot("08-composer-whatsapp-poster");
    await ctx.close();
  }

  // The UI never sends baseUrl; point the default Whapi base at the local mock for shots only.
  const mod = await import("../src/lib/whatsapp-channel-whapi.ts");
  void mod;

  console.log("Capturing 1280px desktop screenshots...");
  await captureSet(1280, 900, "1280");
  // reset whatsapp channel/account between viewports so the wizard starts clean
  execute("DELETE FROM sb_channels WHERE platform='whatsapp'");
  execute("DELETE FROM sb_whapi_accounts");
  console.log("Capturing 390px mobile screenshots...");
  await captureSet(390, 844, "390");
  console.log(JSON.stringify(results));
  console.log("Saved screenshots to", shotsDir);
} finally {
  if (browser) await browser.close();
  if (server) server.close();
  if (mock) mock.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
