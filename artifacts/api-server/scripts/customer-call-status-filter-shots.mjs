// customer call-status filter v1 screenshots: local server, temp copy of masked DB + synthetic customers. Never live.
import assert from "node:assert/strict";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { once } from "node:events";
import { DatabaseSync } from "node:sqlite";

const require = createRequire(import.meta.url);
globalThis.__DatabaseSync = DatabaseSync;
const pwPath = process.env.PW_CORE || "/usr/local/lib/pnpm/5/.pnpm/playwright-core@1.59.1/node_modules/playwright-core/index.js";
const { chromium } = require(pwPath);
const srcDb = "/workspace/t861/masked.db";
assert.notEqual(fs.realpathSync(srcDb), "/var/lib/nafisvam/customers.db");
const uiDist = "/workspace/t1449-call-status-filter/artifacts/crm-dashboard/dist/public";
const shotsDir = "/workspace/t1449-call-status-filter-shots";
fs.mkdirSync(shotsDir, { recursive: true });
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "csf-shots-"));
const dbPath = path.join(dir, "crm.db");
fs.copyFileSync(srcDb, dbPath);
for (const k of Object.keys(process.env)) if (/IPPANEL|TELEGRAM|SMS|RELAY|BALE|OPENAI|DEEPSEEK|KAVENEGAR|VOIP|ISSABEL/i.test(k)) delete process.env[k];
const SECRET = `shots-local-${crypto.randomBytes(8).toString("hex")}-not-real-0123456789abcdef`;
Object.assign(process.env, { CRM_DATABASE_PATH: dbPath, NODE_ENV: "production", LOG_LEVEL: "silent", SESSION_SECRET: SECRET,
  BALE_BOT_WORKER: "0", BALE_WORKER: "0", CRM_FILES_DIR: path.join(dir, "files"),
  AI_INTEGRATIONS_OPENAI_BASE_URL: "http://127.0.0.1:9", AI_INTEGRATIONS_OPENAI_API_KEY: "fixture-placeholder" });

let server, browser;
try {
  const express = (await import("express")).default;
  const cookieParser = (await import("cookie-parser")).default;
  const { crmDb, execute, queryRow } = await import("../src/lib/crm-db.ts");
  const authRouter = (await import("../src/routes/auth.ts")).default;
  const auth = await import("../src/lib/auth.ts");
  const router = (await import("../src/routes/index.ts")).default;
  const now = new Date().toISOString();
  execute("INSERT INTO call_queue_settings(key,value,updated_at) VALUES('flag.customer_call_status_filter_v1','1',?) ON CONFLICT(key) DO UPDATE SET value='1'", [now]);
  const admin = queryRow("SELECT id FROM users WHERE role='admin' AND active=1 ORDER BY id LIMIT 1");
  const token = crypto.randomBytes(24).toString("base64url");
  execute("INSERT INTO auth_sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)", [crypto.createHmac("sha256", SECRET).update(token).digest("hex"), admin.id, new Date(Date.now() + 864e5).toISOString(), now]);
  const sp = queryRow("SELECT id FROM salespersons ORDER BY id LIMIT 1")?.id ?? null;

  // Synthetic customers only (the masked DB's own rows are hidden from the shots by searching «نمونه»).
  const names = [
    ["نمونه — سارا محمدی", "never"], ["نمونه — رضا کریمی", "noanswer"], ["نمونه — زهرا احمدی", "answered"],
    ["نمونه — علی رضایی", "noanswer"], ["نمونه — مریم حسینی", "never"], ["نمونه — حسین مرادی", "answered"],
    ["نمونه — فاطمه نوری", "noanswer"], ["نمونه — امیر صادقی", "never"], ["نمونه — نرگس کاظمی", "answered"],
    ["نمونه — مهدی جعفری", "noanswer"], ["نمونه — الهام رحیمی", "never"], ["نمونه — سعید قاسمی", "inbound"],
  ];
  let seq = 0, ev = 0;
  for (const [name, kind] of names) {
    seq++;
    const created = new Date(Date.now() - seq * 36e5 * 5).toISOString();
    const id = Number(crmDb.prepare("INSERT INTO customers(name,phone,status,salesperson_id,created_at,priority) VALUES(?,?,'in_progress',?,?,?)")
      .run(name, `0900${String(1000000 + seq * 7919).slice(0, 7)}`, sp, created, seq % 3 === 0 ? null : (seq % 3)).lastInsertRowid);
    const log = (cols) => { const keys = ["customer_id", "created_at", ...Object.keys(cols)]; return Number(crmDb.prepare(`INSERT INTO call_logs(${keys.join(",")}) VALUES(${keys.map(() => "?").join(",")})`).run(id, created, ...Object.values(cols)).lastInsertRowid); };
    const event = (direction, status, lid) => { ev++; crmDb.prepare("INSERT INTO voip_after_call_events(external_id,phone,direction,status,started_at,ended_at,extensions_json,customer_id,call_log_id,has_recording) VALUES(?,?,?,?,?,?,?,?,?,0)").run(`csf-shot-${ev}`, "09000000000", direction, status, created, created, "[]", id, lid); };
    if (kind === "noanswer") { const lid = log({ subject: "تماس خروجی مرکز تماس (NO ANSWER)" }); event("outgoing", "NO ANSWER", lid); if (seq % 2) log({ subject: "پیگیری", call_result: "no_answer" }); }
    if (kind === "answered") { log({ subject: "پیگیری", call_result: "no_answer" }); const lid = log({ subject: "تماس خروجی مرکز تماس (ANSWERED)" }); event("outgoing", "ANSWERED", lid); }
    if (kind === "inbound") { const lid = log({ subject: "تماس ورودی مرکز تماس (ANSWERED)" }); event("incoming", "ANSWERED", lid); }
  }

  const app = express();
  app.use(cookieParser());
  app.use(express.json({ limit: "2mb" }));
  app.use("/api/auth", authRouter);
  app.use("/api", auth.requireAuth, router);
  app.use(express.static(uiDist));
  app.get("/{*splat}", (_req, res) => res.sendFile(path.join(uiDist, "index.html")));
  server = app.listen(0, "127.0.0.1");
  await once(server, "listening");
  const baseUrl = `http://127.0.0.1:${server.address().port}`;
  browser = await chromium.launch({ headless: true, executablePath: "/usr/bin/google-chrome", args: ["--no-sandbox"] });

  for (const [label, viewport] of [["desktop", { width: 1440, height: 960 }], ["mobile", { width: 390, height: 844 }]]) {
    const context = await browser.newContext({ viewport, deviceScaleFactor: label === "mobile" ? 2 : 1, locale: "fa-IR" });
    await context.addCookies([{ name: "crm_session", value: token, domain: "127.0.0.1", path: "/", httpOnly: true }]);
    const page = await context.newPage();
    await page.goto(`${baseUrl}/customers`, { waitUntil: "domcontentloaded" });
    await page.waitForSelector('[data-testid="select-filter-call-status"]', { timeout: 20000 });
    const listBtn = page.locator('[data-testid="btn-view-table"]');
    if (await listBtn.count() && await listBtn.isVisible()) await listBtn.click();
    await page.fill('[data-testid="input-search-customers"]', "نمونه");
    await page.waitForTimeout(1200);
    for (const f of ["no_contact", "no_answer"]) {
      await page.click(`[data-testid="filter-call-status-${f}"]`);
      await page.waitForTimeout(1500);
      const cnt = await page.locator(".csx-cnt").first().textContent().catch(() => "");
      const m = await page.evaluate(() => ({ sw: document.documentElement.scrollWidth, iw: window.innerWidth }));
      console.log(label, f, "count:", (cnt || "").trim(), "overflow:", m.sw > m.iw, JSON.stringify(m));
      await page.evaluate(() => window.scrollTo(0, 0));
      await page.screenshot({ path: path.join(shotsDir, `${label}-${f}.png`), fullPage: label === "desktop" });
    }
    await context.close();
  }
} catch (e) {
  console.error("shots failed", e); process.exitCode = 1;
} finally {
  await browser?.close(); server?.close(); fs.rmSync(dir, { recursive: true, force: true });
}
