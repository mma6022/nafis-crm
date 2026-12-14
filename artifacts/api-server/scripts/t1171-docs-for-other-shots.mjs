// t1171u shots of «ثبت مدرک برای دیگران» — local build, temp copy of the masked DB, no network, no live login, nothing is sent.
// Run: /workspace/t1171/run-shots.sh   (T1171_W=1280|390, T1171_DARK=1)
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const { chromium } = require(process.env.PW_CORE || "/usr/local/lib/pnpm/5/.pnpm/playwright-core@1.59.1/node_modules/playwright-core/index.js");
const srcDb = "/workspace/t861/masked.db";
if (fs.realpathSync(srcDb) === "/var/lib/nafisvam/customers.db") throw new Error("refusing live DB");
const uiDist = "/workspace/t1171/repo/artifacts/crm-dashboard/dist/public";
const shotsDir = process.env.T1171_SHOTS || "/workspace/t1171/shots"; fs.mkdirSync(shotsDir, { recursive: true });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t1171-shots-"));
const dbPath = path.join(dir, "crm.db"); fs.copyFileSync(srcDb, dbPath); fs.chmodSync(dbPath, 0o600);
const filesRoot = path.join(dir, "bale-files");
for (const k of Object.keys(process.env)) if (/IPPANEL|TELEGRAM|SMS|RELAY|BALE|OPENAI|DEEPSEEK|KAVENEGAR|VOIP|ISSABEL/i.test(k)) delete process.env[k];
Object.assign(process.env, { CRM_DATABASE_PATH: dbPath, NODE_ENV: "production", LOG_LEVEL: "silent", DP_TEST_NO_BELLS: "1", BALE_BOT_WORKER: "0", SOCIAL_BOTS_WORKER: "0", SAB_FEEDER: "0", SMS_DISABLED: "1", BALE_BOT_FILES_DIR: filesRoot,
  AI_INTEGRATIONS_OPENAI_BASE_URL: "http://127.0.0.1:9", AI_INTEGRATIONS_OPENAI_API_KEY: "fixture-placeholder", SESSION_SECRET: "shots-local-" + crypto.randomBytes(8).toString("hex") + "-not-real-0123456789abcdef" });
globalThis.fetch = async () => { throw new Error("no network in shots"); };
let server, browser, page;
try {
  const express = (await import("express")).default;
  const cookieParser = (await import("cookie-parser")).default;
  const db = await import("../src/lib/crm-db.ts");
  const auth = await import("../src/lib/auth.ts");
  const { default: router } = await import("../src/routes/index.ts");
  const BB = await import("../src/lib/bale-bot.ts");
  const bdt = await import("../src/lib/bale-doc-tagging.ts");
  const { execute, queryRow } = db;
  BB.setBaleBotFetch(async () => { throw new Error("no Bale calls in shots"); });
  const flag = (k, v) => execute("INSERT INTO call_queue_settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [k, v]);
  for (const k of ["flag.bale_bot", "flag.bale_bot.user.2", "flag.dark_theme_v1", bdt.BDT_FLAG]) flag(k, "1");
  BB.ensureBaleBotSchema();
  flag("flag.expert_lockdown", "0"); // live has it OFF; the masked copy has it ON
  if (process.env.T1171_DARK === "1") (await import("../src/lib/dark-theme.ts")).setThemePref(2, "dark");
  const now = new Date().toISOString();
  const mk = (name, phone, sp, nc) => execute("INSERT INTO customers(name,phone,created_at,salesperson_id,status,national_code) VALUES(?,?,?,?, 'in_progress', ?)", [name, phone, now, sp, nc]);
  const mother = mk("سمیه ستایش‌فر", "09127700001", 3, "0911223344");
  mk("امیرعلی ستایش‌فر", "09127700002", 3, "0987654321");
  mk("محمدرضا ستایش‌فر", "09127700003", 3, "0955550001");
  mk("سارا ستایش‌فر", "09127700004", 6, "0999887766");
  const bot = queryRow("SELECT id FROM bale_bots WHERE user_id=2");
  const chat = execute("INSERT INTO bale_bot_chats(bot_id,chat_id,first_name,last_name,customer_id,link_method,created_at,last_at,last_preview) VALUES(?,?,?,?,?, 'manual', ?, ?, 'مدارک پسرم')", [bot.id, "fx-t1171", "سمیه", "ستایش‌فر", mother, now, now]);
  fs.mkdirSync(path.join(filesRoot, String(bot.id)), { recursive: true });
  const put = (name, src) => { const rel = path.join(String(bot.id), "fx-" + name); fs.copyFileSync(src, path.join(filesRoot, rel)); return rel; };
  const jpg1 = put("card1.jpg", "/workspace/t1171/sample-card.jpg"), jpg2 = put("card2.jpg", "/workspace/t1171/sample-letter.jpg");
  const at = (m) => new Date(Date.now() - m * 60000).toISOString();
  const text = (dir_, t, ago) => execute("INSERT INTO bale_bot_messages(chat_row,dir,kind,text,status,created_at,sent_at,author_user_id) VALUES(?,?,'text',?,?,?,?,?)", [chat, dir_, t, dir_ === "out" ? "sent" : null, at(ago), at(ago), dir_ === "out" ? 2 : null]);
  const photo = (rel, name, ago) => execute("INSERT INTO bale_bot_messages(chat_row,dir,kind,text,file_name,mime,size,file_path,file_state,created_at) VALUES(?,'in','photo',NULL,?,?,?,?, 'stored', ?)", [chat, name, "image/jpeg", fs.statSync(path.join(filesRoot, rel)).size, rel, at(ago)]);
  text("in", "سلام وقت بخیر. برای پسرم امیرعلی درخواست وام داده بودم، مدارکش رو الان می‌فرستم.", 30);
  text("out", "سلام خانم ستایش‌فر، بله بفرمایید؛ کارت ملی و فیش حقوقی ایشان را بفرستید.", 28);
  const m1 = photo(jpg1, "photo_1.jpg", 25); const m2 = photo(jpg2, "photo_2.jpg", 24);
  text("in", "این هم کارت ملی و فیش حقوقی امیرعلی.", 23);
  const tok = crypto.randomBytes(24).toString("base64url");
  execute("INSERT INTO auth_sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)", [crypto.createHmac("sha256", process.env.SESSION_SECRET).update(tok).digest("hex"), 2, new Date(Date.now() + 864e5).toISOString(), now]);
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
  const VW = Number(process.env.T1171_W || 1280); const DARK = process.env.T1171_DARK === "1";
  const tag = VW + "-" + (DARK ? "dark" : "light");
  const ctx = await browser.newContext({ viewport: { width: VW, height: VW < 600 ? 844 : 900 }, deviceScaleFactor: 1, locale: "fa-IR", timezoneId: "Asia/Tehran", isMobile: VW < 600, hasTouch: VW < 600 });
  if (DARK) await ctx.addInitScript(() => { try { localStorage.setItem("nafis.theme.boot", "dark"); localStorage.setItem("nafis.theme.pref.2", "dark"); } catch {} });
  await ctx.addCookies([{ name: "crm_session", value: tok, url: base }]);
  page = await ctx.newPage(); page.on("pageerror", (e) => console.log("pageerror", String(e).slice(0, 300)));
  const shot = async (name) => { await page.waitForTimeout(500); await page.screenshot({ path: path.join(shotsDir, tag + "-" + name + ".png") }); console.log("shot", tag, name); };
  const tid = (t) => page.locator('[data-testid="' + t + '"]').first();
  await page.goto(base + "/bale-bot/" + chat, { waitUntil: "domcontentloaded" });
  await tid("bdt-btn-" + m1).waitFor({ timeout: 30000 });
  await page.waitForTimeout(1500);
  console.log("dbg", JSON.stringify(await page.evaluate(async () => ({ me: await (await fetch("/api/dark-theme/me")).json(), ls: Object.fromEntries(Object.entries(localStorage).filter(([k]) => /theme/.test(k))), attrs: document.documentElement.className + "|" + document.documentElement.getAttribute("data-theme") }))));
  console.log("theme", await page.evaluate(() => document.documentElement.dataset.theme || "light"));
  await tid("bdt-btn-" + m1).click(); await tid("bdt-sheet").waitFor();
  await shot("01-tab-self-default");
  await tid("bdo-tab-other").click(); await tid("bdo-search").waitFor(); await shot("02-other-step1-search");
  await tid("bdo-search").fill("ستایش"); await tid("bdo-results").waitFor({ timeout: 10000 }); await shot("03-other-step1-results");
  await tid("bdo-search").fill("چیزی که نیست"); await tid("bdo-none").waitFor({ timeout: 10000 }); await shot("04-other-step1-no-result");
  await tid("bdo-search").fill("امیرعلی"); await tid("bdo-results").waitFor({ timeout: 10000 });
  await page.locator('[data-testid^="bdo-res-"]').first().click(); await tid("bdo-picked").waitFor(); await tid("bdt-opt-national_card_front").waitFor({ timeout: 10000 }); await shot("05-other-step2-types");
  await tid("bdt-opt-national_card_front").click(); await shot("06-other-step2-selected");
  await tid("bdt-save").click(); await page.waitForTimeout(1200);
  await page.evaluate((id) => document.getElementById("bbm-" + id)?.scrollIntoView({ block: "center" }), m1); await shot("07-after-save-chip-in-chat");
  { const bell = page.locator('.ss-i', { hasText: 'یادآورها' }).first(); if (await bell.count()) await bell.hover({ force: true }).catch(() => {}); await shot("13-r2-toast-vs-reminders-tooltip"); }
  const bundle = await page.evaluate(async (c) => (await (await fetch("/api/bale-bot/chats/" + c + "/doc-tags")).json()).tags, chat); console.log("tags", JSON.stringify(bundle));
  await tid("bdt-change").click(); await tid("bdt-sheet").waitFor(); await shot("08-reopen-other-prefilled");
  await tid("bdo-tab-self").click(); await shot("09-self-tab-on-tagged-for-other");
  // r2: the second photo, filed for the same target: step 2 shows the target's states («ثبت شده») and the replacement warning
  await page.keyboard.press("Escape"); await page.waitForTimeout(500);
  await tid("bdt-btn-" + m2).click(); await tid("bdt-sheet").waitFor();
  await tid("bdo-tab-other").click(); await tid("bdo-search").fill("ستایش"); await tid("bdo-results").waitFor({ timeout: 10000 }); await shot("10-r2-results-id-badges");
  await page.locator('[data-testid^="bdo-res-"]').filter({ hasText: "امیرعلی" }).first().click(); await tid("bdo-picked").waitFor(); await tid("bdt-opt-national_card_front").waitFor({ timeout: 10000 }); await shot("11-r2-step2-states");
  await tid("bdt-opt-national_card_front").click(); await tid("bdt-replace-note").waitFor(); await shot("12-r2-step2-filed-warning");
  // r3: «سایر» (t1166) inside the «دیگران» tab, scrolled into view
  await page.locator('[data-testid="bdt-other-grp"]').first().scrollIntoViewIfNeeded().catch(() => {}); await shot("14-r3-other-tab-sayer");
  await page.locator('[data-testid="bdt-opt-other"]').first().click().catch(() => {}); await page.waitForTimeout(300); await page.locator('[data-testid="bdt-other-title-box"]').first().scrollIntoViewIfNeeded().catch(() => {}); await shot("15-r3-other-tab-sayer-title");
  const ownerRows = queryRow("SELECT COUNT(*) n FROM customers WHERE salesperson_id=3 AND name LIKE '%ستایش‌فر%'"); console.log("owner rows (unchanged, 3):", JSON.stringify(ownerRows));
} catch (e) { console.log("SHOTS FAILED", e?.stack || e); process.exitCode = 1; await page?.screenshot({ path: path.join(shotsDir, "zz-debug.png") }).catch(() => {}); }
finally { await browser?.close(); server?.close(); fs.rmSync(dir, { recursive: true, force: true }); }
