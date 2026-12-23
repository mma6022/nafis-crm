// t1363 (FSD-132) offline Playwright screenshots: Bale «زمینهٔ مشتری» credit rank + scrollable notes timeline.
// Run: unshare -rn node scripts/run-bundled-fixture.mjs scripts/t1363-chat-sidebar-credit-shots.mjs
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const { chromium } = require(process.env.PW_CORE || "/usr/local/lib/pnpm/5/.pnpm/playwright-core@1.59.1/node_modules/playwright-core/index.js");
const srcDb = process.env.FIXTURE_DB || "/workspace/t861/masked.db";
if (fs.realpathSync(srcDb) === "/var/lib/nafisvam/customers.db") throw new Error("refusing live DB");
const uiDist = process.env.SHOTS_UI || "/workspace/t1363-chat-sidebar-credit/artifacts/crm-dashboard/dist/public";
const shotsDir = process.env.SHOTS_DIR || "/workspace/t1363-shots";
fs.mkdirSync(shotsDir, { recursive: true });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t1363-shots-"));
const dbPath = path.join(dir, "crm.db"); fs.copyFileSync(srcDb, dbPath); fs.chmodSync(dbPath, 0o600);
for (const k of Object.keys(process.env)) if (/IPPANEL|TELEGRAM|SMS|RELAY|BALE|OPENAI|DEEPSEEK|KAVENEGAR|VOIP|ISSABEL|WHAPI/i.test(k)) delete process.env[k];
const SECRET = "shots-t1363-" + crypto.randomBytes(8).toString("hex") + "-0123456789abcdef";
Object.assign(process.env, { CRM_DATABASE_PATH: dbPath, NODE_ENV: "production", LOG_LEVEL: "silent", DP_TEST_NO_BELLS: "1", BALE_BOT_WORKER: "0", SOCIAL_BOTS_WORKER: "0", SAB_FEEDER: "0", SMS_DISABLED: "1",
  AI_INTEGRATIONS_OPENAI_BASE_URL: "http://127.0.0.1:9", AI_INTEGRATIONS_OPENAI_API_KEY: "fixture-placeholder", SESSION_SECRET: SECRET });
globalThis.fetch = async () => { throw new Error("no network in shots"); };
let server, browser;
const metrics = {};
try {
  const express = (await import("express")).default;
  const cookieParser = (await import("cookie-parser")).default;
  const db = await import("../src/lib/crm-db.ts");
  const auth = await import("../src/lib/auth.ts");
  const { default: router } = await import("../src/routes/index.ts");
  const { execute, queryRow, queryRows } = db;
  const flag = (k, v) => execute("INSERT INTO call_queue_settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [k, v]);
  for (const k of ["flag.bale_bot", "flag.bale_bot.user.1", "flag.bale_workspace_v1", "flag.bale_fullheight_v1", "flag.credit_panel_v1", "flag.dark_theme_v1"]) flag(k, "1");
  const chat = queryRows("SELECT c.id, c.customer_id FROM bale_bot_chats c JOIN bale_bots b ON b.id=c.bot_id WHERE c.customer_id=401 ORDER BY c.id").pop();
  console.log("chat", JSON.stringify(chat), "credit_panel", queryRow("SELECT value FROM call_queue_settings WHERE key='flag.credit_panel_v1'")?.value);
  // screenshot fixture only (throwaway copy): give some of the newest call-centre logs a full multi-line expert note so lower notes are visible when scrolled
  const seedNotes = [[6611, "مشتری گفت حقوقش آخر ماه واریز می‌شود\nقرار شد بعد از واریز برای تکمیل مدارک تماس بگیرد"], [6192, "چک برگشتی ندارد؛ رتبه از استعلام قبلی B3"], [6139, "مدارک شناسایی ارسال شد\nمنتظر گواهی کسر از حقوق"], [5961, "جواب نداد — پیامک پیگیری ارسال شد"], [5854, "ضامن کارمند رسمی معرفی کرد"], [5784, "درخواست تماس در ساعت اداری بعد"]];
  for (const [id, t] of seedNotes) execute("UPDATE call_logs SET expert_notes=? WHERE id=? AND customer_id=401", [t, id]);
  // staff-entered rank so the saved quick-picker button is highlighted; official B3 stays the displayed rank
  execute("UPDATE customers SET intake_credit_rank='C1' WHERE id=401");
  const { leadAnnotatorMask } = await import("../src/lib/lead-annotator-mask.ts");
  const { makeRegistrarWriteGuard } = await import("../src/lib/registrar-view.ts");
  const { smcAccessLevelGuard } = await import("../src/lib/smc-access-level-guard.ts");
  const { expertLockdownGuard } = await import("../src/lib/expert-lockdown.ts");
  const { filesCarouselGuard } = await import("../src/lib/files-carousel.ts");
  const app = express(); app.use(cookieParser()); app.use(express.json({ limit: "2mb" }));
  const { default: authRouter } = await import("../src/routes/auth.ts"); app.use("/api/auth", authRouter); app.use("/api", auth.requireAuth, leadAnnotatorMask, makeRegistrarWriteGuard(() => db.crmDb), smcAccessLevelGuard, expertLockdownGuard, filesCarouselGuard, router);
  app.use(express.static(uiDist)); app.use((_q, res) => res.sendFile(path.join(uiDist, "index.html")));
  server = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
  const base = "http://127.0.0.1:" + server.address().port;
  const tok = crypto.randomBytes(24).toString("base64url");
  execute("INSERT INTO auth_sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)", [crypto.createHmac("sha256", SECRET).update(tok).digest("hex"), 1, new Date(Date.now() + 864e5).toISOString(), new Date().toISOString()]);
  browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true, args: ["--no-sandbox"] });
  const open = async (w, h, dark, mobile) => {
    const ctx = await browser.newContext({ viewport: { width: w, height: h }, deviceScaleFactor: 1, locale: "fa-IR", timezoneId: "Asia/Tehran", isMobile: !!mobile, hasTouch: !!mobile });
    await ctx.addInitScript((d) => { try { localStorage.setItem("nafis.theme.boot", d ? "dark" : "light"); localStorage.setItem("nafis.theme.u1", d ? "dark" : "light"); localStorage.setItem("nafis.theme.pref.1", d ? "dark" : "light"); } catch {} }, dark);
    await ctx.addCookies([{ name: "crm_session", value: tok, url: base }]);
    try { const DT = await import('../src/lib/dark-theme.ts'); DT.setThemePref(1, dark ? 'dark' : 'light'); } catch (e) { console.log('theme pref', String(e)); }
    const page = await ctx.newPage(); page.on("response", async (r) => { if (r.url().includes("/auth/session")) console.log("sess", await r.text().catch(()=>""), JSON.stringify(await r.request().allHeaders().then(h=>h.cookie||null))); }); page.on("response", (r) => { if (r.url().includes("/api/") && true) console.log("api", r.status(), r.url().slice(0, 120)); }); page.on("pageerror", (e) => console.log("pageerror", String(e).slice(0, 300)));
    await page.goto(base + "/bale-bot/" + chat.id, { waitUntil: "domcontentloaded" });
    return { ctx, page };
  };
  const asideMetrics = (page, sel) => page.evaluate((sel) => { const a = document.querySelector(sel); if (!a) return null; const cs = getComputedStyle(a);
    return { overflowY: cs.overflowY, scrollTop: a.scrollTop, scrollHeight: a.scrollHeight, clientHeight: a.clientHeight, scrollbarWidth: cs.scrollbarWidth, padBottom: cs.paddingBottom }; }, sel);

  // 1. desktop dark top
  {
    const { ctx, page } = await open(1280, 800, true, false);
    try { await page.locator('[data-testid="bws-ctx"] [data-testid="bws-rank"]').waitFor({ timeout: 40000 }); } catch (e) { await page.screenshot({ path: '/workspace/t1363-shots/debug.png' }); console.log('url', page.url(), (await page.locator('body').innerText()).slice(0, 800)); throw e; }
    await page.waitForTimeout(1200);
    metrics.darkTop = { theme: await page.evaluate(() => document.documentElement.dataset.theme), ...(await asideMetrics(page, '[data-testid="bws-ctx"]')),
      badge: await page.locator('[data-testid="bws-rank-badge"]').innerText(), src: await page.locator('[data-testid="bws-rank-src"]').innerText(),
      pressed: await page.locator('.bws-cr-btn[aria-pressed="true"]').allInnerTexts() };
    await page.screenshot({ path: path.join(shotsDir, "desktop-1280-dark-top.png") });
    // scroll the left sidebar with the mouse wheel over it
    const box = await page.locator('[data-testid="bws-ctx"]').boundingBox();
    await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
    await page.mouse.wheel(0, 4000); await page.waitForTimeout(600);
    metrics.darkScrolled = await asideMetrics(page, '[data-testid="bws-ctx"]');
    metrics.darkScrolled.assetsVisible = await page.evaluate(() => { const a = document.querySelector('[data-testid="bws-ctx"]'); const s = [...a.querySelectorAll('section')].find((x) => x.getAttribute('aria-label') === 'داشته‌های من');
      if (!s) return null; const r = s.getBoundingClientRect(); const dock = document.querySelector('.ss-dock'); const db = dock ? dock.getBoundingClientRect().top : innerHeight; return { top: Math.round(r.top), bottom: Math.round(r.bottom), dockTop: Math.round(db), visibleAboveDock: r.bottom <= db && r.top >= 0 }; });
    metrics.darkScrolled.items = await page.locator('[data-testid="bws-ctx"] .bws-hist li').count();
    await page.screenshot({ path: path.join(shotsDir, "desktop-1280-dark-scrolled.png") });
    metrics.darkScrolled.more = await page.locator('[data-testid="bws-hist-more"]').allInnerTexts();
    if (await page.locator('[data-testid="bws-hist-more"]').count()) { await page.locator('[data-testid="bws-hist-more"]').click(); await page.waitForTimeout(300); await page.mouse.wheel(0, 6000); await page.waitForTimeout(500);
      metrics.darkScrolled.afterMore = { items: await page.locator('[data-testid="bws-ctx"] .bws-hist li').count(), ...(await asideMetrics(page, '[data-testid="bws-ctx"]')) };
      metrics.darkScrolled.assetsVisibleAfterMore = await page.evaluate(() => { const a = document.querySelector('[data-testid="bws-ctx"]'); const s = [...a.querySelectorAll('section')].find((x) => x.getAttribute('aria-label') === 'داشته‌های من');
        const r = s.getBoundingClientRect(); const dock = document.querySelector('.ss-dock'); const db = dock ? dock.getBoundingClientRect().top : innerHeight; return { top: Math.round(r.top), bottom: Math.round(r.bottom), dockTop: Math.round(db), visibleAboveDock: r.bottom <= db && r.top >= 0 }; });
    }
    await page.screenshot({ path: path.join(shotsDir, "desktop-1280-dark-scrolled-all.png") });
    await ctx.close();
  }
  // 2. desktop light top
  {
    const { ctx, page } = await open(1280, 800, false, false);
    await page.locator('[data-testid="bws-ctx"] [data-testid="bws-rank"]').waitFor({ timeout: 40000 });
    await page.waitForTimeout(1200);
    metrics.lightTop = { theme: await page.evaluate(() => document.documentElement.dataset.theme || "light"), ...(await asideMetrics(page, '[data-testid="bws-ctx"]')) };
    await page.screenshot({ path: path.join(shotsDir, "desktop-1280-light-top.png") });
    await ctx.close();
  }
  // 3. mobile 390 dark — «اعتبار» tab
  {
    const { ctx, page } = await open(390, 844, true, true);
    await page.locator('[data-testid="bws-tabs"]').waitFor({ timeout: 40000 });
    const tabs = await page.locator('[data-testid="bws-tabs"] button').allInnerTexts(); console.log("tabs", JSON.stringify(tabs));
    await page.locator('[data-testid="bws-tabs"] button', { hasText: 'اعتبار' }).first().click();
    await page.locator('.bws-mpane [data-testid="bws-rank"]').waitFor({ timeout: 20000 });
    await page.waitForTimeout(1000);
    metrics.mobile = { theme: await page.evaluate(() => document.documentElement.dataset.theme),
      btns: await page.locator('.bws-mpane .bws-cr-btn').evaluateAll((els) => els.map((e) => { const r = e.getBoundingClientRect(); return { t: e.innerText, h: Math.round(r.height), x: Math.round(r.x), y: Math.round(r.y) }; })),
      hOverflow: await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth),
      paneOverflow: await page.evaluate(() => { const p = document.querySelector('.bws-mpane'); return p ? p.scrollWidth - p.clientWidth : null; }) };
    await page.screenshot({ path: path.join(shotsDir, "mobile-390-dark-context.png") });
    await ctx.close();
  }
  console.log(JSON.stringify(metrics, null, 1));
} finally {
  try { await browser?.close(); } catch {}
  try { server?.close(); } catch {}
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
}
process.exit(0);
