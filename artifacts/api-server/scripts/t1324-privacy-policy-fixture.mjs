// t1324: public Privacy Policy & Data Deletion pages — support email + bilingual advisory / non-lender disclosure.
// Runs 100% offline (no DB, ephemeral 127.0.0.1/unix socket only) under unshare -rn; global fetch throws.
import assert from "node:assert/strict";
import http from "node:http";
import os from "node:os";
import fs from "node:fs";
import path from "node:path";

let realNet = 0;
globalThis.fetch = async () => { realNet++; throw new Error("no real network allowed in fixture"); };

let passed = 0, failed = 0;
const ok = async (name, fn) => {
  try { await fn(); passed++; console.log("ok -", name); }
  catch (e) { failed++; console.log("not ok -", name, "::", String(e?.message || e)); }
};

function httpReq(socketPath, method, urlPath, headers = {}, body = null) {
  return new Promise((resolve, reject) => {
    const req = http.request({ socketPath, method, path: urlPath, headers }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve({ status: res.statusCode, contentType: res.headers["content-type"] || "", text: Buffer.concat(chunks).toString("utf8") }));
    });
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

const stripTags = (h) => h.replace(/<[^>]+>/g, "").replace(/\s+/g, " ");

const src = process.env.T1247_FIXTURE_DB || process.env.MASKED_DB || "/workspace/t861/masked.db";
if (!fs.existsSync(src)) { console.log("SKIP (missing MASKED_DB)"); process.exit(0); }
assert.notEqual(fs.realpathSync(src), "/var/lib/nafisvam/customers.db", "refusing live DB");

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t1324-legal-fx-"));
// meta-legal.ts imports meta-kyc.ts, which opens the CRM DB at import time: use a throwaway copy.
const dbPath = path.join(dir, "crm.db");
fs.copyFileSync(src, dbPath);
fs.chmodSync(dbPath, 0o600);
process.env.CRM_DATABASE_PATH = dbPath;
process.env.NODE_ENV = "production";
process.env.LOG_LEVEL = "warn";
process.env.SESSION_SECRET = "fixture-only-not-a-secret";
process.env.SMS_DISABLED = "1";
const socketPath = path.join(dir, "app.sock");
let server = null;
try {
  const express = (await import("express")).default;
  const L = await import("../src/routes/meta-legal.ts");
  const app = express();
  L.mountMetaLegalRoutes(app);
  server = app.listen(socketPath);
  await new Promise((r) => server.once("listening", r));

  const pp = await httpReq(socketPath, "GET", "/privacy-policy");
  const dd = await httpReq(socketPath, "GET", "/data-deletion");
  const ddc = await httpReq(socketPath, "GET", "/data-deletion?code=nfg_del_test1234");

  await ok("NAFIS_SUPPORT_EMAIL default is info@nafisvam.com", async () => {
    assert.equal(L.NAFIS_SUPPORT_EMAIL, "info@nafisvam.com");
  });

  await ok("GET /privacy-policy returns 200 HTML without auth", async () => {
    assert.equal(pp.status, 200);
    assert.ok(pp.contentType.includes("text/html"));
    assert.ok(pp.text.includes('<html lang="fa" dir="rtl">'));
  });

  await ok("GET /data-deletion returns 200 HTML without auth (with and without code)", async () => {
    assert.equal(dd.status, 200);
    assert.ok(dd.contentType.includes("text/html"));
    assert.equal(ddc.status, 200);
    assert.ok(ddc.text.includes("nfg_del_test1234"));
  });

  await ok("/privacy-policy shows info@nafisvam.com and no support@nafisvam.com", async () => {
    assert.ok(pp.text.includes("info@nafisvam.com"));
    assert.ok(pp.text.includes('href="mailto:info@nafisvam.com"'));
    assert.ok(!pp.text.includes("support@nafisvam.com"));
    assert.equal((pp.text.match(/info@nafisvam\.com/g) || []).length >= 3, true, "email in FA contact + EN deletion + EN contact");
  });

  await ok("/data-deletion shows info@nafisvam.com and no support@nafisvam.com", async () => {
    for (const r of [dd, ddc]) {
      assert.ok(r.text.includes("info@nafisvam.com"));
      assert.ok(r.text.includes('href="mailto:info@nafisvam.com"'));
      assert.ok(!r.text.includes("support@nafisvam.com"));
    }
  });

  await ok("/privacy-policy has prominent Persian advisory / non-lender disclosure", async () => {
    const t = stripTags(pp.text);
    assert.ok(pp.text.includes('id="service-scope-fa"'));
    assert.ok(t.includes("ماهیت خدمات ما"));
    assert.ok(t.includes("مشاوره مالی و راهنمایی دریافت تسهیلات را به‌صورت حق‌العملکاری"));
    assert.ok(t.includes("وام‌دهنده مستقیم، بانک یا مؤسسه مالی اعتباری نیست"));
    assert.ok(t.includes("تسهیلات صرفاً توسط بانک‌ها و مؤسسات مالی مجاز بررسی و پرداخت می‌شود"));
    // prominent: placed right after the Persian H1, before the "last updated" line
    const iH1 = pp.text.indexOf("<h1>سیاست حفظ حریم خصوصی");
    const iScope = pp.text.indexOf('id="service-scope-fa"');
    const iUpd = pp.text.indexOf("آخرین به‌روزرسانی");
    assert.ok(iH1 < iScope && iScope < iUpd);
  });

  await ok("/privacy-policy has prominent English advisory / non-lender disclosure", async () => {
    const t = stripTags(pp.text);
    assert.ok(pp.text.includes('id="service-scope-en"'));
    assert.ok(t.includes("Nature of Our Services"));
    assert.ok(t.includes("commission-based financial advisory and facility-guidance services"));
    assert.ok(t.includes("is not a direct lender, bank, or credit-issuing financial institution"));
    assert.ok(t.includes("solely by licensed banks and authorized financial institutions"));
    const iH1 = pp.text.indexOf("<h1>Privacy Policy");
    const iScope = pp.text.indexOf('id="service-scope-en"');
    const iUpd = pp.text.indexOf("Last updated");
    assert.ok(iH1 < iScope && iScope < iUpd);
    assert.ok(pp.text.includes('class="card en" lang="en" dir="ltr"'));
  });

  await ok("/data-deletion briefly reflects the advisory / non-lender role in Persian and English", async () => {
    for (const r of [dd, ddc]) {
      const t = stripTags(r.text);
      assert.ok(t.includes("ارائه‌دهندهٔ خدمات مشاوره مالی و راهنمایی دریافت تسهیلات به‌صورت حق‌العملکاری است و وام‌دهنده مستقیم، بانک یا مؤسسه مالی اعتباری نیست"));
      assert.ok(t.includes("provides commission-based financial advisory and facility-guidance services and is not a direct lender, bank, or credit-issuing financial institution"));
    }
  });

  await ok("existing legal content preserved (company, channels, deletion steps, cross-links)", async () => {
    assert.ok(pp.text.includes("گروه مالی نفیس"));
    assert.ok(pp.text.includes("Nafisvam_official"));
    assert.ok(pp.text.includes('href="/data-deletion"'));
    assert.ok(dd.text.includes("حذف اطلاعات کاربری"));
    assert.ok(dd.text.includes("User Data Deletion"));
    assert.ok(dd.text.includes('href="/privacy-policy"'));
  });

  await ok("POST /api/meta/data-deletion callback still works", async () => {
    const cb = await httpReq(socketPath, "POST", "/api/meta/data-deletion", { "Content-Type": "application/x-www-form-urlencoded" }, "signed_request=dummy_sig.dummy_payload");
    assert.equal(cb.status, 200);
    const j = JSON.parse(cb.text);
    assert.ok(j.confirmation_code?.startsWith("nfg_del_"));
    assert.ok(j.url.includes("/data-deletion?code=" + j.confirmation_code));
  });

  await ok("no Iranian national ID (Persian or Latin digits) on /privacy-policy or /data-deletion", async () => {
    for (const [name, r] of [["privacy", pp], ["deletion", dd], ["deletion+code", ddc]]) {
      assert.ok(!r.text.includes("۱۴۰۱۳۷۰۸۶۸۹"), name + " contains Persian national ID");
      assert.ok(!r.text.includes("14013708689"), name + " contains Latin national ID");
      assert.ok(!r.text.includes("شناسه ملی"), name + " mentions national ID");
    }
    assert.ok(pp.text.includes("<strong>گروه مالی نفیس (نفیس وام)</strong> را در کانال‌های رسمی"));
  });

  await ok("disclosure adds no Iranian national ID and no external network calls", async () => {
    const scopes = [...pp.text.matchAll(/<div class="scope[^"]*"[^>]*>([\s\S]*?)<\/div>/g)].map((m) => m[1]).join(" ");
    const ddScopes = [...dd.text.matchAll(/<div class="scope[^"]*"[^>]*>([\s\S]*?)<\/div>/g)].map((m) => m[1]).join(" ");
    assert.ok(!/[۰-۹0-9]{10,}/.test(scopes + ddScopes), "no national ID inside disclosure");
    assert.ok(!/https?:\/\//.test(scopes + ddScopes));
    assert.equal(realNet, 0);
  });
} finally {
  if (server) await new Promise((r) => server.close(r));
  fs.rmSync(dir, { recursive: true, force: true });
}

console.log("# passed " + passed + (failed ? " failed " + failed : ""));
process.exit(failed ? 1 : 0);
