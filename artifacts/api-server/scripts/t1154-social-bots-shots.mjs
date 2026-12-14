// t1154 1280px shots of «ربات شبکه‌های اجتماعی» + «انتشار در کانال‌ها» — local build, temp copy of the masked DB, no network, no live login.
// Every platform call is mocked (getMe only); nothing is ever sent. Run: /workspace/t1154/run-shots.sh [inbox|hub|channels|all]
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const { chromium } = require(process.env.PW_CORE || "/usr/local/lib/pnpm/5/.pnpm/playwright-core@1.59.1/node_modules/playwright-core/index.js");
const srcDb = process.env.T1154_FIXTURE_DB || "/workspace/t861/masked.db";
if (fs.realpathSync(srcDb) === "/var/lib/nafisvam/customers.db") throw new Error("refusing live DB");
const uiDist = process.env.T1154_UI || "/workspace/t1154/repo/artifacts/crm-dashboard/dist/public";
const shotsDir = process.env.T1154_SHOTS || "/workspace/t1154/shots"; fs.mkdirSync(shotsDir, { recursive: true });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t1154-shots-"));
const dbPath = path.join(dir, "crm.db"); fs.copyFileSync(srcDb, dbPath); fs.chmodSync(dbPath, 0o600);
const keyFile = path.join(dir, "bot.key"); fs.writeFileSync(keyFile, crypto.randomBytes(32).toString("hex"), { mode: 0o600 });
for (const k of Object.keys(process.env)) if (/IPPANEL|TELEGRAM|SMS|RELAY|BALE|OPENAI|DEEPSEEK|KAVENEGAR|VOIP|ISSABEL/i.test(k)) delete process.env[k];
Object.assign(process.env, { CRM_DATABASE_PATH: dbPath, NODE_ENV: "production", LOG_LEVEL: "silent", DP_TEST_NO_BELLS: "1", BALE_BOT_WORKER: "0", SOCIAL_BOTS_WORKER: "0", SAB_FEEDER: "0", SMS_DISABLED: "1", BALE_BOT_KEY_FILE: keyFile,
  AI_INTEGRATIONS_OPENAI_BASE_URL: "http://127.0.0.1:9", AI_INTEGRATIONS_OPENAI_API_KEY: "fixture-placeholder", SESSION_SECRET: "shots-local-" + crypto.randomBytes(8).toString("hex") + "-not-real-0123456789abcdef" });
globalThis.fetch = async () => { throw new Error("no network in shots"); };
let server, browser, page;
try {
  const express = (await import("express")).default;
  const cookieParser = (await import("cookie-parser")).default;
  const db = await import("../src/lib/crm-db.ts");
  const auth = await import("../src/lib/auth.ts");
  const { default: router } = await import("../src/routes/index.ts");
  const S = await import("../src/lib/social-bots.ts");
  const BB = await import("../src/lib/bale-bot.ts");
  const { sealBotToken, baleBotAad } = await import("../src/lib/bale-bot-crypto.ts");
  const { execute, queryRow } = db;
  BB.setBaleBotFetch(async () => { throw new Error("no Bale calls in shots"); });
  S.setSbFetch(async (url) => { const m = String(url).split("/").pop(); if (m === "getMe") return { ok: true, status: 200, json: async () => ({ ok: true, result: { id: 777, first_name: "نفیس وام", username: "nafisvam_tg_bot" } }) }; throw new Error("only getMe is mocked"); });
  const flag = (k, v) => execute("INSERT INTO call_queue_settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [k, v]);
  for (const k of ["flag.bale_bot", "flag.bale_bot.user.1", "flag.social_hub_v1", "flag.social_hub_bot_connect_v1", "flag.dark_theme_v1", S.SB_FLAG, S.SC_FLAG]) flag(k, "1");
  S.ensureSbSchema();
  const seal = (id, uid, tok) => sealBotToken({ BALE_BOT_KEY_FILE: keyFile }, tok, baleBotAad(id, uid));
  const shared = queryRow("SELECT id FROM bale_bots WHERE user_id=0"); const sv = seal(shared.id, 0, "987654321:" + "B".repeat(32));
  execute("UPDATE bale_bots SET token_ct=?, token_key_id=?, status='on', bot_username='nafis_vam_bot' WHERE id=?", [sv.value, sv.keyId, shared.id]);
  const now = new Date().toISOString(); const mk = (uid, user, name) => { const id = execute("INSERT INTO bale_bots(user_id,status,bot_username,bot_name,created_at,updated_at) VALUES(?,'platform_on',?,?,?,?)", [uid, user, name, now, now]); const s = seal(id, uid, "fixture-" + uid + "-" + crypto.randomBytes(10).toString("hex")); execute("UPDATE bale_bots SET token_ct=?, token_key_id=? WHERE id=?", [s.value, s.keyId, id]); return BB.botById(id); };
  const tg = mk(-1, "nafisvam_tg_bot", "نفیس وام"); const rb = mk(-2, "nafisvam_rb_bot", "نفیس وام");
  const ey = sealBotToken({ BALE_BOT_KEY_FILE: keyFile }, "fixture-eitaa-" + crypto.randomBytes(8).toString("hex"), "sb-publisher:eitaa");
  execute("INSERT INTO sb_publishers(platform,token_ct,token_key_id,name,username,status,updated_at) VALUES('eitaa',?,?,'ایتایار','nafis_ey','on',?)", [ey.value, ey.keyId, now]);
  let u = 9000; const inb = (bot, chat, first, last, text, extra = {}) => S.sbStoreInbound(bot, { updateId: u++, chatId: chat, fromId: chat, firstName: first, lastName: last, username: null, messageId: u, text, kind: "text", contactPhone: null, contactUserId: null, ...extra });
  inb(tg, "5101", "مریم", "رضایی", "سلام، برای وام ۵۰ میلیونی چه مدارکی لازم است؟");
  inb(tg, "5102", "علی", "محمدی", "وقت بخیر. اقساط طرح ۲۴ ماهه چقدر می‌شود؟");
  inb(rb, "b0RB1", "نگار", null, "سلام از روبیکا، شرایط ضامن را می‌خواستم");
  inb(rb, "b0RB2", "حسین", null, "آیا بدون چک هم امکان دارد؟");
  const cust = queryRow("SELECT phone FROM customers WHERE salesperson_id=3 AND phone LIKE '09%' LIMIT 1");
  inb(tg, "5103", "زهرا", "کریمی", null, { kind: "contact", contactPhone: cust.phone, contactUserId: "5103" });
  inb(tg, "5103", "زهرا", "کریمی", "شماره‌ام را فرستادم، پرونده‌ام کجاست؟");
  const tgChat = queryRow("SELECT c.id FROM bale_bot_chats c WHERE c.bot_id=? AND c.chat_id='5101'", [tg.id]).id;
  execute("INSERT INTO bale_bot_messages(chat_row,dir,kind,text,status,author_user_id,sent_at,created_at) VALUES(?,'out','text',?,'sent',1,?,?)", [tgChat, "سلام مریم خانم، کارت ملی و سه ماه گردش حساب کافی است.", now, now]);
  const adm = { id: 1, role: "admin", baseRole: "admin", active: true };
  for (const [p, t, r] of [["bale", "کانال نفیس وام در بله", "@nafisvam"], ["telegram", "کانال نفیس وام در تلگرام", "@nafisvam"], ["rubika", "کانال نفیس وام در روبیکا", "c0NafisVam"], ["eitaa", "کانال نفیس وام در ایتا", "nafisvam"]]) S.sbAddChannel(adm, { platform: p, title: t, chatRef: r });
  execute("UPDATE sb_channels SET status='err' WHERE platform='rubika'"); // r2: show «ربات مدیر کانال نیست» in compose step 2
  S.sbAutoFillVars(adm); S.sbSaveVars(adm, [{ key: "site_url", value: "nafisvam.com" }, { key: "support_phone", value: "۰۲۱-۹۱۰۰۰۰۰۰" }, { key: "bale_channel_id", value: "@nafisvam" }, { key: "telegram_channel_id", value: "@nafisvam" }, { key: "eitaa_channel_id", value: "@nafisvam" }]);
  S.sbSaveFooter(adm, null, { title: "پیام‌رسان‌های ما", body: "ما را در پیام‌رسان‌ها دنبال کنید:\nبله {{bale_bot_id}} · تلگرام {{telegram_bot_id}} · روبیکا {{rubika_bot_id}}\n{{site_url}} · {{support_phone}}" });
  S.sbSaveFooter(adm, null, { title: "فقط سایت", body: "اطلاعات بیشتر: {{site_url}}" });
  const post = S.sbCreatePost(adm, { text: "🎉 طرح وام ۲۴ ماههٔ نفیس وام با کارمزد ویژه تا پایان آذر فعال است.", footerId: 1, channelIds: [1, 2, 3, 4], confirm: true });
  execute("UPDATE sb_post_targets SET status='sent', sent_at=? WHERE post_id=? AND channel_id<>3", [now, post.id]); execute("UPDATE sb_post_targets SET status='failed', error_code='forbidden' WHERE post_id=? AND channel_id=3", [post.id]);
  execute("UPDATE sb_posts SET status='partial', finished_at=? WHERE id=?", [now, post.id]);

  const tok = crypto.randomBytes(24).toString("base64url");
  execute("INSERT INTO auth_sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)", [crypto.createHmac("sha256", process.env.SESSION_SECRET).update(tok).digest("hex"), 1, new Date(Date.now() + 864e5).toISOString(), now]);
  const { leadAnnotatorMask } = await import("../src/lib/lead-annotator-mask.ts");
  const { makeRegistrarWriteGuard } = await import("../src/lib/registrar-view.ts");
  const { expertLockdownGuard } = await import("../src/lib/expert-lockdown.ts");
  const { filesCarouselGuard } = await import("../src/lib/files-carousel.ts");
  const { pageAccessGuard } = await import("../src/lib/page-access.ts");
  const { default: authRouter } = await import("../src/routes/auth.ts");
  const app = express(); app.use(cookieParser()); app.use(express.json({ limit: "2mb" }));
  app.use("/api/auth", authRouter);
  app.use("/api", auth.requireAuth, leadAnnotatorMask, makeRegistrarWriteGuard(() => db.crmDb), expertLockdownGuard, filesCarouselGuard, pageAccessGuard, router); app.use(express.static(uiDist)); app.use((_q, res) => res.sendFile(path.join(uiDist, "index.html")));
  server = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
  const base = "http://127.0.0.1:" + server.address().port;
  browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true, args: ["--no-sandbox"] });
  const VW = Number(process.env.T1154_W || 1280);
  const ctx = await browser.newContext({ viewport: { width: VW, height: VW < 600 ? 844 : 900 }, deviceScaleFactor: 1, locale: "fa-IR", timezoneId: "Asia/Tehran", isMobile: VW < 600, hasTouch: VW < 600 });
  if (process.env.T1154_DARK === "1") await ctx.addInitScript(() => { try { localStorage.setItem("nafis.theme.boot", "dark"); localStorage.setItem("nafis.theme.pref.1", "dark"); } catch {} });
  await ctx.addCookies([{ name: "crm_session", value: tok, url: base }]);
  page = await ctx.newPage(); page.on("pageerror", (e) => console.log("pageerror", String(e).slice(0, 300)));
  const go = async (p) => { await page.goto(base + p, { waitUntil: "domcontentloaded" }); };
  const shot = async (name) => { await page.waitForTimeout(600); await page.screenshot({ path: path.join(shotsDir, name) }); console.log("shot", name); };
  const tid = (t) => page.locator('[data-testid="' + t + '"]').first();
  const close = (t) => page.locator('[data-testid="' + t + '"] button[aria-label="بستن"]').first().click();
  const part = process.env.T1154_PART || "all";
  if (part === "all" || part === "inbox") {
    await go("/bale-bot"); await tid("bb-platforms").waitFor({ timeout: 30000 }); await shot("01-inbox-all-platforms.png");
    await tid("bb-pf-telegram").click(); await page.waitForTimeout(800); await shot("02-inbox-filter-telegram.png");
    await go("/bale-bot/" + tgChat); await tid("bb-platforms").waitFor({ timeout: 30000 }); await page.waitForTimeout(1200); await shot("03-inbox-telegram-chat.png");
    await tid("bb-pf-rubika").click(); await page.waitForTimeout(800); await shot("04-inbox-filter-rubika.png");
  }
  if (part === "all" || part === "hub") {
    await go("/social-hub?tab=bots"); await tid("sb-platforms").waitFor({ timeout: 30000 }); await tid("sb-platforms").scrollIntoViewIfNeeded(); await shot("05-hub-messenger-bots.png");
    await tid("sb-off-telegram").click(); await tid("sb-off").waitFor(); await shot("06-hub-disconnect-confirm.png"); await close("sb-off");
    await tid("sb-add").click(); await tid("sb-wz").waitFor(); await shot("07-connect-1-platform.png");
    await tid("sb-wz-telegram").click(); await page.waitForTimeout(400); await shot("08-connect-2-guide.png"); // r2: connected messenger → «عوض کردن کلید» opens the guide directly
    await tid("sb-wz-next").click(); await tid("sb-wz-token").fill("123456789:" + "x".repeat(35)); await shot("09-connect-3-masked-key.png");
    await tid("sb-wz-test").click(); await page.waitForTimeout(800); await shot("10-connect-4-confirm.png");
  }
  if (part === "all" || part === "channels") {
    await go("/social-channels"); await tid("sbc-page").waitFor({ timeout: 30000 }); await shot("11-broadcast-history.png");
    await tid("sbc-new").click(); await tid("sbc-wz").waitFor(); await tid("sbc-text").fill("📢 اطلاعیه: از شنبه ساعت کاری دفتر ۹ تا ۱۸ است. برای مشاوره به ربات ما پیام بدهید.\n"); await tid("sbc-text").click(); await page.keyboard.press("Control+End");
    await tid("sbc-var-bale_bot_id").click(); await shot("12-compose-1-text-variables.png");
    await tid("sbc-next").click(); await page.getByRole("button", { name: "همهٔ کانال‌های آماده" }).click(); await shot("13-compose-2-channels.png");
    await tid("sbc-next").click(); await tid("sbc-footer-1").click(); await shot("14-compose-3-footer.png");
    await tid("sbc-next").click(); await tid("sbc-preview").waitFor(); await shot("15-compose-4-preview.png");
    await tid("sbc-next").click(); await tid("sbc-sure").click(); await shot("16-compose-5-confirm.png");
    await close("sbc-wz");
    await tid("sbc-tab-channels").click(); await page.waitForTimeout(600); await shot("17-channels.png");
    await tid("sbc-ch-add").click(); await tid("sbc-addch").waitFor(); await tid("sbc-addch-telegram").click(); await tid("sbc-addch-next").click(); await shot("18-add-channel.png");
    await close("sbc-addch");
    await tid("sbc-tab-vars").click(); await page.waitForTimeout(600); await page.evaluate(() => { window.scrollTo(0, 1e6); for (const e of document.querySelectorAll("*")) if (e.scrollHeight > e.clientHeight + 20 && /(auto|scroll)/.test(getComputedStyle(e).overflowY)) e.scrollTop = e.scrollHeight; }); await shot("19-variables-footers.png");
    await page.getByRole("button", { name: "ویرایش" }).first().click(); await tid("sbc-footer").waitFor(); await shot("20-footer-editor.png");
    await close("sbc-footer");
    await tid("sbc-tab-access").click(); await page.waitForTimeout(600); await page.evaluate(() => { window.scrollTo(0, 1e6); for (const e of document.querySelectorAll("*")) if (e.scrollHeight > e.clientHeight + 20 && /(auto|scroll)/.test(getComputedStyle(e).overflowY)) e.scrollTop = e.scrollHeight; }); await shot("21-access.png");
  }
  if (part === "extra") {
    if (process.env.T1154_DARK === "1") {
      await go("/bale-bot"); await tid("bb-platforms").waitFor({ timeout: 30000 }); await page.waitForTimeout(1500);
      console.log("theme", await page.evaluate(() => document.documentElement.dataset.theme || "light"));
      await tid("bb-pf-rubika").click(); await page.waitForTimeout(900); await shot("rubika-filter-1280-dark.png");
    } else if (VW < 600) {
      await go("/bale-bot/" + tgChat); await page.waitForTimeout(2500); await shot("inbox-390-light-chat-open.png");
    } else {
      await go("/social-channels"); await tid("sbc-page").waitFor({ timeout: 30000 });
      await tid("sbc-new").click(); await tid("sbc-wz").waitFor(); await tid("sbc-text").fill("📢 اطلاعیه: از شنبه ساعت کاری دفتر ۹ تا ۱۸ است.\n"); await tid("sbc-var-bale_bot_id").click(); await shot("12-compose-1-text-variables-1280.png");
      await tid("sbc-next").click(); await page.getByRole("button", { name: "همهٔ کانال‌های آماده" }).click(); await shot("13-compose-2-channels-1280.png");
      await tid("sbc-next").click(); await tid("sbc-footer-1").click();
      await tid("sbc-next").click(); await tid("sbc-preview").waitFor(); await shot("15-compose-4-preview-1280.png");
      await close("sbc-wz");
      await tid("sbc-tab-access").click(); await page.waitForTimeout(800); await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight)); await shot("21-access-1280.png");
      const m = await page.evaluate(() => ({ w: innerWidth, dpr: devicePixelRatio })); console.log("metrics", JSON.stringify(m));
    }
  }
} catch (e) { console.log("SHOTS FAILED", e?.stack || e); process.exitCode = 1; await page?.screenshot({ path: path.join(shotsDir, "zz-debug.png") }).catch(() => {}); }
finally { await browser?.close(); server?.close(); fs.rmSync(dir, { recursive: true, force: true }); }
