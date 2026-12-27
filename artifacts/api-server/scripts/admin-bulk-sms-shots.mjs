// Admin Bulk SMS Playwright screenshots + Mobile 390 zero-overflow check.
// Uses temp copy of masked DB, ADMIN_BULK_SMS_MOCK=1, ZERO real SMS sent.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";

globalThis.__DatabaseSync = DatabaseSync;
const pwPath = process.env.PW_CORE || "/usr/local/lib/pnpm/5/.pnpm/playwright-core@1.59.1/node_modules/playwright-core/index.js";
const { chromium } = require(pwPath);

const srcDb = process.env.BULK_SMS_SHOTS_DB || "/workspace/t861/masked.db";
if (fs.realpathSync(srcDb) === "/var/lib/nafisvam/customers.db") throw new Error("refusing live DB");

const uiDist = "/workspace/t1407-admin-bulk-sms/artifacts/crm-dashboard/dist/public";
const shotsDir = "/workspace/t1407-admin-bulk-sms/shots";
fs.mkdirSync(shotsDir, { recursive: true });

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "bulk-sms-shots-"));
const dbPath = path.join(dir, "crm.db");
fs.copyFileSync(srcDb, dbPath);
fs.chmodSync(dbPath, 0o600);

for (const k of Object.keys(process.env)) {
  if (/IPPANEL|TELEGRAM|SMS|RELAY|BALE|OPENAI|DEEPSEEK|KAVENEGAR|VOIP|ISSABEL/i.test(k)) {
    delete process.env[k];
  }
}
const SECRET = `shots-local-${crypto.randomBytes(8).toString("hex")}-not-real-0123456789abcdef`;
Object.assign(process.env, {
  CRM_DATABASE_PATH: dbPath,
  NODE_ENV: "production",
  LOG_LEVEL: "silent",
  SESSION_SECRET: SECRET,
  ADMIN_BULK_SMS_MOCK: "1",
  BALE_BOT_WORKER: "0",
  BALE_WORKER: "0",
  CRM_FILES_DIR: path.join(dir, "files"),
  AI_INTEGRATIONS_OPENAI_BASE_URL: "http://127.0.0.1:9",
  AI_INTEGRATIONS_OPENAI_API_KEY: "fixture-placeholder",
});

let server;
let browser;
try {
  const express = (await import("express")).default;
  const cookieParser = (await import("cookie-parser")).default;
  const { crmDb, execute, queryRow } = await import("../src/lib/crm-db.ts");
  const authRouter = (await import("../src/routes/auth.ts")).default;
  const auth = await import("../src/lib/auth.ts");
  const router = (await import("../src/routes/index.ts")).default;
  const { ADMIN_BULK_SMS_FLAG, ensureAdminBulkSmsSchema } = await import("../src/lib/admin-bulk-sms.ts");

  const now = new Date().toISOString();
  execute(
    "INSERT INTO call_queue_settings(key,value,updated_at) VALUES(?,?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    [ADMIN_BULK_SMS_FLAG, "1", now],
  );
  execute(
    "INSERT INTO call_queue_settings(key,value,updated_at) VALUES('flag.dark_theme_v1','1',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value",
    [now],
  );
  ensureAdminBulkSmsSchema();

  const adminUser = queryRow("SELECT id FROM users WHERE role='admin' AND active=1 ORDER BY id ASC LIMIT 1");
  assert.ok(adminUser, "admin user required");
  execute("UPDATE users SET mobile='09123456789' WHERE id=?", [adminUser.id]);

  const token = crypto.randomBytes(24).toString("base64url");
  const hash = crypto.createHmac("sha256", SECRET).update(token).digest("hex");
  execute(
    "INSERT INTO auth_sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)",
    [hash, adminUser.id, new Date(Date.now() + 864e5).toISOString(), now],
  );

  // Seed realistic Persian customers with 0900 & 0990 numbers
  for (const [name, phone, city] of [
    ["علی محمدی", "09001234567", "تهران"],
    ["مریم رضایی", "09901234567", "تهران"],
    ["حسین کریمی", "09124567890", "اصفهان"],
    ["زهرا احمدی", "09351112233", "شیراز"],
    ["محمدحسین نوری", "09009876543", "مشهد"],
  ]) {
    crmDb
      .prepare("INSERT INTO customers (name, phone, status, city, created_at) VALUES (?, ?, 'active', ?, ?)")
      .run(name, phone, city, now);
  }

  // Seed realistic templates
  crmDb
    .prepare(
      "INSERT INTO admin_sms_templates (title, mode, body, pattern_code, pattern_vars_json, created_by, created_at, updated_at) VALUES (?, 'webservice', ?, '', '[]', ?, ?, ?)",
    )
    .run(
      "اطلاع‌رسانی جشنواره زمستانه",
      "سلام {{full_name}} عزیز، طرح ویژه زمستانه نفیس وام با شرایط آسان فعال شد. برای مشاوره رایگان با {{salesperson_name}} در تماس باشید.",
      adminUser.id,
      now,
      now,
    );
  crmDb
    .prepare(
      "INSERT INTO admin_sms_templates (title, mode, body, pattern_code, pattern_vars_json, created_by, created_at, updated_at) VALUES (?, 'pattern', '', ?, ?, ?, ?, ?)",
    )
    .run(
      "الگوی یادآوری تکمیل مدارک",
      "wuk6lgtho227bxc",
      JSON.stringify([{ key: "name", source: "full_name" }, { key: "plan", source: "plan_name" }]),
      adminUser.id,
      now,
      now,
    );
  crmDb
    .prepare(
      "INSERT INTO admin_sms_templates (title, mode, body, pattern_code, pattern_vars_json, created_by, created_at, updated_at) VALUES (?, 'webservice', ?, '', '[]', ?, ?, ?)",
    )
    .run(
      "تبریک و پیشنهاد تمدید وام",
      "با سلام خدمت {{full_name}} گرامی، امکان دریافت تسهیلات جدید در طرح {{plan_name}} برای شما فراهم شده است.",
      adminUser.id,
      now,
      now,
    );

  // Seed realistic campaigns (completed, running, paused)
  crmDb
    .prepare(
      `INSERT INTO admin_sms_campaigns
        (title, mode, body, pattern_code, pattern_vars_json, sender_number, status, total_count, valid_count, duplicate_count, excluded_count, sms_pages, sent_count, failed_count, created_by, created_at, started_at, completed_at, updated_at)
       VALUES (?, 'webservice', ?, '', '[]', '+983000505', 'completed', 260, 248, 8, 4, 2, 245, 3, ?, ?, ?, ?, ?)`,
    )
    .run("جشنواره زمستانه نفیس وام", "سلام {{full_name}} عزیز...", adminUser.id, now, now, now, now);

  crmDb
    .prepare(
      `INSERT INTO admin_sms_campaigns
        (title, mode, body, pattern_code, pattern_vars_json, sender_number, status, total_count, valid_count, duplicate_count, excluded_count, sms_pages, sent_count, failed_count, created_by, created_at, started_at, updated_at)
       VALUES (?, 'pattern', '', 'wuk6lgtho227bxc', '[]', '+983000505', 'paused', 120, 115, 3, 2, 1, 64, 2, ?, ?, ?, ?)`,
    )
    .run("یادآوری ارسال مدارک پرونده‌های باز", adminUser.id, now, now, now);

  const app = express();
  app.use(cookieParser());
  app.use(express.json({ limit: "2mb" }));
  app.use("/api/auth", authRouter);
  app.use("/api", auth.requireAuth, router);
  app.use(express.static(uiDist));
  app.get("/{*splat}", (_req, res) => {
    res.sendFile(path.join(uiDist, "index.html"));
  });

  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const { port } = server.address();
  const baseUrl = `http://127.0.0.1:${port}`;

  browser = await chromium.launch({ headless: true, executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });

  async function openPage(viewport, dark) {
    const context = await browser.newContext({ viewport });
    await context.addCookies([
      { name: "crm_session", value: token, domain: "127.0.0.1", path: "/", httpOnly: true },
    ]);
    const page = await context.newPage();
    await page.goto(`${baseUrl}/admin/bulk-sms`, { waitUntil: "domcontentloaded" });
    if (dark) {
      await page.evaluate(() => document.documentElement.setAttribute("data-theme", "dark"));
    } else {
      await page.evaluate(() => document.documentElement.removeAttribute("data-theme"));
    }
    await page.waitForSelector(".absms-tabs", { timeout: 15000 });
    await page.waitForTimeout(400);
    return { context, page };
  }

  async function checkNoOverflow(page, label) {
    const metrics = await page.evaluate(() => ({
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    }));
    console.log(`overflow-check [${label}]: scrollWidth=${metrics.scrollWidth} innerWidth=${metrics.innerWidth}`);
    assert.ok(
      metrics.scrollWidth <= metrics.innerWidth,
      `Horizontal overflow on ${label}: scrollWidth=${metrics.scrollWidth} > innerWidth=${metrics.innerWidth}`,
    );
  }

  async function snap(page, filename, dark) {
    await page.evaluate((isDark) => {
      window.scrollTo(0, 0);
      if (isDark) document.documentElement.setAttribute("data-theme", "dark");
      else document.documentElement.removeAttribute("data-theme");
    }, dark);
    await page.waitForTimeout(150);
    await page.screenshot({ path: path.join(shotsDir, filename), fullPage: true });
  }

  async function walkWizard(page, prefix, checkMobileOverflow, dark) {
    // Step 1: Select 3 customers
    await page.waitForSelector(".absms-cust-row", { timeout: 10000 });
    const checks = page.locator(".absms-cust-row .absms-checkbox");
    const count = Math.min(3, await checks.count());
    for (let i = 0; i < count; i++) await checks.nth(i).check();
    await page.waitForTimeout(250);
    if (checkMobileOverflow) await checkNoOverflow(page, `${prefix}-step1`);
    await snap(page, `${prefix}-step1.png`, dark);

    // Go to Step 2
    await page.getByRole("button", { name: "بعدی", exact: true }).click();
    await page.waitForSelector(".absms-mode-grid", { timeout: 10000 });
    await page.fill('input[placeholder*="جشنواره"]', "اطلاع‌رسانی طرح ویژه بهمن‌ماه");
    await page.fill("textarea.absms-textarea", "سلام {{full_name}} عزیز، طرح ویژه {{plan_name}} در نفیس وام فعال شد. برای مشاوره رایگان پاسخ دهید.");
    await page.waitForTimeout(250);

    if (prefix === "desktop-light") {
      await snap(page, "desktop-light-step2-free.png", dark);
      // Also capture pattern mode on desktop-light
      await page.getByRole("button", { name: /ارسال با الگو/ }).click();
      await page.fill('input[placeholder="wuk6lgtho227bxc"]', "wuk6lgtho227bxc");
      await page.waitForTimeout(250);
      await snap(page, "desktop-light-step2-pattern.png", dark);
      // Switch back to free text for Step 3
      await page.getByRole("button", { name: /متن آزاد/ }).click();
      await page.waitForTimeout(200);
    } else if (prefix === "desktop-dark") {
      await snap(page, "desktop-dark-step2-free.png", dark);
    } else {
      if (checkMobileOverflow) await checkNoOverflow(page, `${prefix}-step2`);
      await snap(page, `${prefix}-step2.png`, dark);
    }

    // Go to Step 3 (Preview & Test)
    await page.getByRole("button", { name: "بعدی", exact: true }).click();
    await page.waitForSelector(".absms-sms-bubble", { timeout: 10000 });
    await page.waitForTimeout(300);
    if (checkMobileOverflow) await checkNoOverflow(page, `${prefix}-step3`);
    await snap(page, `${prefix}-step3.png`, dark);

    // Go to Step 4 (Confirm & Send) for desktop-light and mobile-390
    if (prefix !== "desktop-dark") {
      await page.getByRole("button", { name: "بعدی", exact: true }).click();
      await page.waitForSelector(".absms-warn-box", { timeout: 10000 });
      await page.waitForTimeout(250);
      if (checkMobileOverflow) await checkNoOverflow(page, `${prefix}-step4`);
      await snap(page, `${prefix}-step4.png`, dark);
    }

    // Campaigns tab
    await page.getByRole("tab", { name: "کمپین‌ها" }).click();
    await page.waitForSelector(".absms-campaign-card", { timeout: 10000 });
    await page.waitForTimeout(250);
    if (checkMobileOverflow) await checkNoOverflow(page, `${prefix}-campaigns`);
    await snap(page, `${prefix}-campaigns.png`, dark);

    // Templates tab (desktop-light)
    if (prefix === "desktop-light") {
      await page.getByRole("tab", { name: "قالب‌های آماده" }).click();
      await page.waitForSelector(".absms-tpl-card", { timeout: 10000 });
      await page.waitForTimeout(250);
      await snap(page, "desktop-light-templates.png", dark);
    }
  }

  // 1. Desktop Light
  {
    const { context, page } = await openPage({ width: 1440, height: 900 }, false);
    await walkWizard(page, "desktop-light", false, false);
    await context.close();
  }
  // 2. Desktop Dark
  {
    const { context, page } = await openPage({ width: 1440, height: 900 }, true);
    await walkWizard(page, "desktop-dark", false, true);
    await context.close();
  }
  // 3. Mobile 390
  {
    const { context, page } = await openPage({ width: 390, height: 844 }, false);
    await walkWizard(page, "mobile-390", true, false);
    await context.close();
  }

  const files = fs.readdirSync(shotsDir).filter((f) => f.endsWith(".png")).sort();
  console.log(`Captured ${files.length} screenshots in ${shotsDir}:`, files);
} finally {
  if (browser) await browser.close();
  if (server) server.close();
  fs.rmSync(dir, { recursive: true, force: true });
}
