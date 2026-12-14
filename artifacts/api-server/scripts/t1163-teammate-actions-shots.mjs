// t1163 shots of «کار روی مشتری‌های دیگران» in مدیریت فروش → دسترسی کارشناس‌ها — local build, temp copy of the masked DB, no network, no live login.
// Run: T1163_W=1280|390 T1163_DARK=0|1 node <bundled>  (see /workspace/t1163/run-shots.sh)
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
const { chromium } = require(process.env.PW_CORE || "/usr/local/lib/pnpm/5/.pnpm/playwright-core@1.59.1/node_modules/playwright-core/index.js");
const srcDb = process.env.T1163_FIXTURE_DB || "/workspace/t861/masked.db";
if (fs.realpathSync(srcDb) === "/var/lib/nafisvam/customers.db") throw new Error("refusing live DB");
const uiDist = process.env.T1163_UI || "/workspace/t1163/repo/artifacts/crm-dashboard/dist/public";
const shotsDir = process.env.T1163_SHOTS || "/workspace/t1163/shots"; fs.mkdirSync(shotsDir, { recursive: true });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t1163-shots-"));
const dbPath = path.join(dir, "crm.db"); fs.copyFileSync(srcDb, dbPath); fs.chmodSync(dbPath, 0o600);
for (const k of Object.keys(process.env)) if (/IPPANEL|TELEGRAM|SMS|RELAY|BALE|OPENAI|DEEPSEEK|KAVENEGAR|VOIP|ISSABEL/i.test(k)) delete process.env[k];
Object.assign(process.env, { CRM_DATABASE_PATH: dbPath, NODE_ENV: "production", LOG_LEVEL: "silent", DP_TEST_NO_BELLS: "1", BALE_BOT_WORKER: "0", SOCIAL_BOTS_WORKER: "0", SAB_FEEDER: "0", SMS_DISABLED: "1",
  AI_INTEGRATIONS_OPENAI_BASE_URL: "http://127.0.0.1:9", AI_INTEGRATIONS_OPENAI_API_KEY: "fixture-placeholder", SESSION_SECRET: "shots-local-" + crypto.randomBytes(8).toString("hex") + "-not-real-0123456789abcdef" });
globalThis.fetch = async () => { throw new Error("no network in shots"); };
let server, browser;
try {
  const express = (await import("express")).default;
  const cookieParser = (await import("cookie-parser")).default;
  const db = await import("../src/lib/crm-db.ts");
  const auth = await import("../src/lib/auth.ts");
  const { default: router } = await import("../src/routes/index.ts");
  const { execute, queryRow } = db;
  const flag = (k, v) => execute("INSERT INTO call_queue_settings(key,value,updated_at) VALUES(?,?,datetime('now')) ON CONFLICT(key) DO UPDATE SET value=excluded.value", [k, v]);
  for (const k of ["flag.sales_manager_console_v1", "flag.sales_admin_merge_v12", "flag.multi_team_v1", "flag.dark_theme_v1"]) flag(k, "1");
  flag("flag.expert_lockdown", "0");
  const now = new Date().toISOString();
  const tok = crypto.randomBytes(24).toString("base64url");
  execute("INSERT INTO auth_sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)", [crypto.createHmac("sha256", process.env.SESSION_SECRET).update(tok).digest("hex"), 1, new Date(Date.now() + 864e5).toISOString(), now]);
  const { leadAnnotatorMask } = await import("../src/lib/lead-annotator-mask.ts");
  const { makeRegistrarWriteGuard } = await import("../src/lib/registrar-view.ts");
  const { smcAccessLevelGuard } = await import("../src/lib/smc-access-level-guard.ts");
  const { expertLockdownGuard } = await import("../src/lib/expert-lockdown.ts");
  const { filesCarouselGuard } = await import("../src/lib/files-carousel.ts");
  const { pageAccessGuard } = await import("../src/lib/page-access.ts");
  const { default: authRouter } = await import("../src/routes/auth.ts");
  const app = express(); app.use(cookieParser()); app.use(express.json({ limit: "2mb" }));
  app.use("/api/auth", authRouter);
  app.use("/api", auth.requireAuth, leadAnnotatorMask, makeRegistrarWriteGuard(() => db.crmDb), smcAccessLevelGuard, expertLockdownGuard, filesCarouselGuard, pageAccessGuard, router); app.use(express.static(uiDist)); app.use((_q, res) => res.sendFile(path.join(uiDist, "index.html")));
  server = await new Promise((r) => { const s = app.listen(0, "127.0.0.1", () => r(s)); });
  const base = "http://127.0.0.1:" + server.address().port;
  const api = async (method, p, body) => { const r = await fetchLocal(base + "/api" + p, method, body); return r; };
  async function fetchLocal(url, method, body) {
    const http = await import("node:http");
    return new Promise((resolve, reject) => { const d = body ? Buffer.from(JSON.stringify(body)) : null; const q = http.request(url, { method, headers: { Cookie: "crm_session=" + tok, ...(d ? { "Content-Type": "application/json", "Content-Length": d.length } : {}) } }, (r) => { let s = ""; r.on("data", (c) => (s += c)); r.on("end", () => resolve({ status: r.statusCode, body: JSON.parse(s || "null") })); }); q.on("error", reject); if (d) q.write(d); q.end(); });
  }
  // live-like teams + access (Hasani = all 8 ticks as proposed; Ghasemi 2 ticks; others none)
  let st = await api("GET", "/sales-admin/state");
  const teams = st.body.docs.teams; const names = { e6: "آقای کاظمی", e3: "خانم حسنی", e4: "خانم قاسمی", e20: "خردکار", e5: "اصلانیان" };
  teams.teams = [{ id: "t1", name: "تیم ۱", leadExpertId: null }, { id: "t2", name: "تیم ۲", leadExpertId: null }];
  teams.experts = [["e6", 8, 6, "t1"], ["e3", 2, 3, "t1"], ["e4", 3, 4, "t1"], ["e20", 28, 20, "t2"], ["e5", 6, 5, "t2"]].map(([id, userId, sp, teamId]) => ({ id, userId, salespersonId: sp, teamId, displayName: names[id], extension: null, role: "expert", status: "active", leaveUntil: null }));
  execute("UPDATE smc_settings SET payload_json=? WHERE section='teams'", [JSON.stringify(teams)]);
  const ALL = { stars: true, priority: true, edit_info: true, contract: true, notes_calls: true, reminders: true, messages: true, loan_file: true };
  const access = { policies: {
    e6: { customers: "team", loan_files: "team", customers_write: "team", loan_files_write: "own" },
    e3: { customers: "team", loan_files: "team", customers_write: "team", loan_files_write: "team", actions: ALL },
    e4: { customers: "team", loan_files: "team", customers_write: "team", loan_files_write: "team", actions: { stars: true, notes_calls: true } },
    e20: { customers: "team", loan_files: "team", customers_write: "team", loan_files_write: "team" },
    e5: { customers: "team", loan_files: "team", customers_write: "own", loan_files_write: "own" } } };
  execute("UPDATE smc_settings SET payload_json=? WHERE section='access'", [JSON.stringify(access)]);
  browser = await chromium.launch({ executablePath: "/usr/bin/google-chrome", headless: true, args: ["--no-sandbox"] });
  const VW = Number(process.env.T1163_W || 1280); const DARK = process.env.T1163_DARK === "1";
  const ctx = await browser.newContext({ viewport: { width: VW, height: VW < 600 ? 844 : 900 }, deviceScaleFactor: 1, locale: "fa-IR", timezoneId: "Asia/Tehran", isMobile: VW < 600, hasTouch: VW < 600 });
  await ctx.addInitScript((dark) => { try { localStorage.setItem("nafis.theme.boot", dark ? "dark" : "light"); localStorage.setItem("nafis.theme.pref.1", dark ? "dark" : "light"); } catch {} }, DARK);
  await ctx.addCookies([{ name: "crm_session", value: tok, url: base }]);
  const page = await ctx.newPage(); page.on("pageerror", (e) => console.log("pageerror", String(e).slice(0, 300)));
  await page.goto(base + "/sales-admin?open=access#s-access", { waitUntil: "domcontentloaded" });
  await page.locator('[data-testid="smc-acts"]').first().waitFor({ timeout: 40000 });
  await page.waitForTimeout(1500);
  console.log("theme", await page.evaluate(() => document.documentElement.dataset.theme || "light"));
  const tag = VW + "-" + (DARK ? "dark" : "light");
  if (process.env.T1163_DISABLED === "1") {
    // r2 disabled state: Khordkar (e20) write team; set Aslanian? use e20: set its write to own via raw doc, reload
    const acc = JSON.parse(queryRow("SELECT payload_json p FROM smc_settings WHERE section='access'").p);
    acc.policies.e3 = { ...acc.policies.e3, customers_write: "own", loan_files_write: "own" }; delete acc.policies.e3.customers_level; delete acc.policies.e3.loan_files_level;
    execute("UPDATE smc_settings SET payload_json=? WHERE section='access'", [JSON.stringify(acc)]);
    await page.reload({ waitUntil: "domcontentloaded" });
    await page.locator('[data-testid="smc-acts"]').first().waitFor({ timeout: 40000 }); await page.waitForTimeout(1500);
    const row = page.locator("tr", { hasText: "خانم حسنی" }).last();
    await row.scrollIntoViewIfNeeded(); await page.waitForTimeout(400);
    await page.screenshot({ path: path.join(shotsDir, "t1163-r2-disabled-" + tag + ".png") }); console.log("shot disabled", tag);
    await row.screenshot({ path: path.join(shotsDir, "t1163-r2-disabled-row-" + tag + ".png") });
  } else {
  const sec = page.locator('[data-testid="smc-acts"]').first().locator("xpath=ancestor::table[1]");
  await sec.scrollIntoViewIfNeeded(); await page.waitForTimeout(500);
  await sec.screenshot({ path: path.join(shotsDir, "t1163-r2-access-table-" + tag + ".png") }); console.log("shot table", tag);
  const hasani = page.locator("tr", { hasText: "خانم حسنی" }).last();
  await hasani.scrollIntoViewIfNeeded(); await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(shotsDir, "t1163-r2-access-viewport-" + tag + ".png") }); console.log("shot viewport", tag);
  await hasani.screenshot({ path: path.join(shotsDir, "t1163-r2-access-hasani-row-" + tag + ".png") }); console.log("shot row", tag);
  }
} finally {
  try { await browser?.close(); } catch {}
  try { server?.close(); } catch {}
  try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
}
process.exit(0);
