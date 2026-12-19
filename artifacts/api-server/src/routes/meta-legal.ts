/**
 * Public, no-auth Privacy Policy (/privacy-policy), User Data Deletion (/data-deletion),
 * and Meta Data Deletion Callback (POST /api/meta/data-deletion) for Meta App Review.
 * Bilingual Persian (RTL) + English (LTR).
 */
import crypto from "node:crypto";
import express, { type Express } from "express";
import { metaKycPublicBaseUrl } from "../lib/meta-kyc";

function escHtml(s: string): string {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function layout(title: string, body: string): string {
  return `<!DOCTYPE html>
<html lang="fa" dir="rtl">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escHtml(title)} | Nafis Financial Group</title>
  <style>
    :root { --bg: #f8fafc; --card: #ffffff; --ink: #0f172a; --muted: #475569; --primary: #1d4ed8; --border: #e2e8f0; }
    * { box-sizing: border-box; }
    body { margin: 0; font-family: Vazirmatn, Tahoma, system-ui, -apple-system, sans-serif; background: var(--bg); color: var(--ink); line-height: 1.8; padding: 24px 16px 48px; }
    .wrap { max-width: 820px; margin: 0 auto; }
    .card { background: var(--card); border: 1px solid var(--border); border-radius: 16px; padding: 28px 26px; margin-bottom: 20px; box-shadow: 0 4px 18px rgba(15,23,42,0.04); }
    h1 { font-size: 1.45rem; color: var(--primary); margin: 0 0 8px; }
    h2 { font-size: 1.08rem; margin: 22px 0 8px; color: var(--ink); }
    p, li { font-size: 0.94rem; color: var(--muted); }
    ul { padding-inline-start: 22px; }
    .en { direction: ltr; text-align: left; }
    .badge { display: inline-block; background: #eff6ff; color: var(--primary); border-radius: 99px; padding: 2px 12px; font-size: 0.78rem; font-weight: 700; margin-bottom: 10px; }
    a { color: var(--primary); }
    .code-box { background: #f0fdf4; border: 1px solid #bbf7d0; color: #166534; padding: 12px 14px; border-radius: 10px; margin: 14px 0; font-weight: 600; }
  </style>
</head>
<body>
  <div class="wrap">${body}</div>
</body>
</html>`;
}

export function renderPrivacyPolicyHtml(): string {
  return layout(
    "سیاست حریم خصوصی — Privacy Policy",
    `
    <div class="card">
      <span class="badge">فارسی (Persian)</span>
      <h1>سیاست حفظ حریم خصوصی — گروه مالی نفیس (شرکت بهینه فام نفیس)</h1>
      <p>آخرین به‌روزرسانی: دسامبر ۲۰۲۶ • وب‌سایت: <a href="https://nafisvam.com">nafisvam.com</a> و <a href="https://crm.nafisvam.com">crm.nafisvam.com</a></p>

      <h2>۱. معرفی و کانال‌های رسمی</h2>
      <p>این سیاست حریم خصوصی نحوهٔ جمع‌آوری، استفاده و حفاظت از اطلاعات کاربران توسط <strong>شرکت بهینه فام نفیس (گروه مالی نفیس)</strong> به شناسه ملی ۱۴۰۱۳۷۰۸۶۸۹ را در کانال‌های رسمی پیام‌رسانی زیر توضیح می‌دهد:</p>
      <ul>
        <li>حساب رسمی واتساپ بیزنس: <strong>Nafis Financial Group</strong></li>
        <li>صفحهٔ رسمی اینستاگرام: <strong>@Nafisvam_official</strong></li>
        <li>وب‌سایت و سامانهٔ امن ثبت درخواست: <strong>nafisvam.com</strong> و <strong>crm.nafisvam.com</strong></li>
      </ul>

      <h2>۲. اطلاعاتی که جمع‌آوری می‌کنیم</h2>
      <ul>
        <li><strong>در گفتگوی واتساپ و اینستاگرام:</strong> پیام‌های ارسالی شما، نام پروفایل یا نام کاربری، و ترجیحات شما دربارهٔ طرح‌های تسهیلات و پشتیبانی.</li>
        <li><strong>فقط در صفحهٔ امن HTTPS وب‌سایت ما (crm.nafisvam.com):</strong> برای تکمیل درخواست تسهیلات، اطلاعات حساس احراز هویت شامل شماره موبایل، کد ملی، تاریخ تولد و کد تأیید اعتبارسنجی صرفاً از طریق لینک اختصاصی امن در سایت ما دریافت می‌شود و داخل دایرکت اینستاگرام یا چت واتساپ درخواست نمی‌شود.</li>
      </ul>

      <h2>۳. نحوهٔ استفاده، نگهداری و امنیت اطلاعات</h2>
      <p>اطلاعات شما صرفاً برای پاسخگویی به پرسش‌ها، بررسی شرایط تسهیلات، انجام استعلام هویت و اعتبارسنجی قانونی، و پیگیری پروندهٔ شما نزد کارشناسان گروه مالی نفیس استفاده می‌شود. ما اطلاعات کاربران را به اشخاص ثالث نمی‌فروشیم. تمامی ارتباطات تحت پروتکل امن HTTPS/TLS انجام شده و کلیدها و اطلاعات حساس به‌صورت رمزنگاری‌شده با کنترل دسترسی محدود نگهداری می‌شوند.</p>

      <h2>۴. حقوق شما و حذف اطلاعات</h2>
      <p>شما هر زمان می‌توانید درخواست مشاهده، اصلاح یا حذف کامل اطلاعات خود را ثبت کنید. راهنمای کامل حذف اطلاعات در صفحهٔ <a href="/data-deletion">حذف اطلاعات کاربری (/data-deletion)</a> در دسترس است.</p>

      <h2>۵. اطلاعات تماس</h2>
      <p>ایمیل پشتیبانی و حریم خصوصی: <a href="mailto:niroomand360@gmail.com">niroomand360@gmail.com</a><br />
      نشانی دفتر: تهران، پونک، بلوار عدل جنوبی، پلاک ۲۴، واحد ۲ • وب‌سایت: <a href="https://nafisvam.com">nafisvam.com</a></p>
    </div>

    <div class="card en">
      <span class="badge">English Summary (For Meta App Review)</span>
      <h1>Privacy Policy — Nafis Financial Group (Behineh Fam Nafis)</h1>
      <p>Last updated: December 2026 • Websites: <a href="https://nafisvam.com">nafisvam.com</a> &amp; <a href="https://crm.nafisvam.com">crm.nafisvam.com</a></p>

      <h2>1. Who We Are &amp; Official Channels</h2>
      <p>This Privacy Policy explains how <strong>Nafis Financial Group (Behineh Fam Nafis Co.)</strong> collects, uses, and protects personal data across our official Meta messaging channels — WhatsApp Business (<strong>Nafis Financial Group</strong>) and Instagram (<strong>Nafisvam_official</strong>) — and our secure web portal.</p>

      <h2>2. Data We Collect</h2>
      <ul>
        <li><strong>Via WhatsApp &amp; Instagram Messaging:</strong> Messages you send to us, your public profile name/handle, and your loan plan or support preferences.</li>
        <li><strong>Via Our Secure HTTPS Website Only (crm.nafisvam.com):</strong> When you choose to apply for financing, sensitive verification details (mobile number, national ID, date of birth, and credit-score OTP verification) are collected exclusively through a short-lived HTTPS link on our own domain — never inside Instagram DMs or WhatsApp chat.</li>
      </ul>

      <h2>3. How We Use &amp; Protect Data</h2>
      <p>We use your data strictly to respond to your inquiries, evaluate financing eligibility, complete authorized identity and credit-score checks, and manage your loan application in our CRM. We never sell personal data to third parties. All data is transmitted over HTTPS/TLS, credentials are encrypted at rest, and access is restricted to authorized staff.</p>

      <h2>4. Data Retention &amp; User Data Deletion</h2>
      <p>We retain messaging and application records only as long as necessary to provide our services and meet legal obligations. You may request deletion of your personal data at any time by following our <a href="/data-deletion">User Data Deletion Instructions (/data-deletion)</a> or emailing <a href="mailto:niroomand360@gmail.com">niroomand360@gmail.com</a>.</p>

      <h2>5. Contact Us</h2>
      <p>Nafis Financial Group (Behineh Fam Nafis) • Tehran, Punak, South Adl Blvd, No. 24, Unit 2<br />
      Email: <a href="mailto:niroomand360@gmail.com">niroomand360@gmail.com</a> • Website: <a href="https://nafisvam.com">nafisvam.com</a></p>
    </div>
    `,
  );
}

export function renderDataDeletionHtml(confirmationCode?: string | null): string {
  const codeBlock = confirmationCode
    ? `<div class="code-box">کد پیگیری درخواست حذف اطلاعات / Deletion Confirmation Code: <code>${escHtml(confirmationCode)}</code></div>`
    : "";
  return layout(
    "حذف اطلاعات کاربری — User Data Deletion",
    `
    <div class="card">
      <span class="badge">فارسی (Persian)</span>
      <h1>راهنمای حذف اطلاعات کاربری — گروه مالی نفیس</h1>
      ${codeBlock}
      <p>کاربران گرامی کانال‌های واتساپ بیزنس (<strong>Nafis Financial Group</strong>) و اینستاگرام (<strong>@Nafisvam_official</strong>) می‌توانند در هر زمان درخواست حذف کامل داده‌های پیام‌رسانی و اطلاعات ثبت‌شدهٔ خود را ارسال کنند:</p>
      <ul>
        <li>ارسال ایمیل به <a href="mailto:niroomand360@gmail.com">niroomand360@gmail.com</a> با موضوع <strong>«درخواست حذف اطلاعات کاربری»</strong> و ذکر شماره موبایل یا نام کاربری اینستاگرام.</li>
        <li>یا ارسال پیام «درخواست حذف اطلاعات» در گفتگوی رسمی واتساپ یا اینستاگرام ما.</li>
      </ul>
      <p>پس از احراز مالکیت حساب، تمامی سوابق پیام‌ها و داده‌های غیرالزامی شما حداکثر ظرف <strong>۳۰ روز کاری</strong> به‌صورت کامل حذف شده و تأییدیهٔ آن برایتان ارسال می‌شود.</p>
      <p><a href="/privacy-policy">مشاهدهٔ سیاست حریم خصوصی</a></p>
    </div>

    <div class="card en">
      <span class="badge">English Instructions</span>
      <h1>User Data Deletion — Nafis Financial Group</h1>
      ${codeBlock}
      <p>If you have interacted with <strong>Nafis Financial Group</strong> on WhatsApp Business or <strong>@Nafisvam_official</strong> on Instagram and wish to delete your personal data, you can request deletion at any time:</p>
      <ul>
        <li>Email <a href="mailto:niroomand360@gmail.com">niroomand360@gmail.com</a> with the subject <strong>"User Data Deletion Request"</strong> and include your Instagram handle or phone number.</li>
        <li>Or message <strong>"Delete my data"</strong> directly in our official WhatsApp or Instagram conversation.</li>
      </ul>
      <p>Once we verify your identity, we will permanently delete your messaging data and associated records within <strong>30 days</strong> (except where retention is required by law) and send you confirmation.</p>
      <p><a href="/privacy-policy">Read our Privacy Policy</a></p>
    </div>
    `,
  );
}

export function mountMetaLegalRoutes(app: Express): void {
  const urlEncoded = express.urlencoded({ extended: false, limit: "32kb" });
  const json = express.json({ limit: "32kb" });

  app.get("/privacy-policy", (_req, res) => {
    res.status(200).type("text/html; charset=utf-8").send(renderPrivacyPolicyHtml());
  });

  app.get("/data-deletion", (req, res) => {
    const code = typeof req.query.code === "string" && /^[A-Za-z0-9_-]{4,64}$/.test(req.query.code)
      ? req.query.code
      : null;
    res.status(200).type("text/html; charset=utf-8").send(renderDataDeletionHtml(code));
  });

  // Meta Data Deletion Request Callback (App Settings → Data Deletion Callback URL)
  app.post("/api/meta/data-deletion", urlEncoded, json, (req, res) => {
    const signedRequest = typeof req.body?.signed_request === "string" ? req.body.signed_request : "";
    const seed = signedRequest || crypto.randomBytes(12).toString("hex");
    const confirmationCode = "nfg_del_" + crypto.createHash("sha256").update(seed).digest("hex").slice(0, 16);
    const url = `${metaKycPublicBaseUrl()}/data-deletion?code=${confirmationCode}`;
    res.status(200).json({ url, confirmation_code: confirmationCode });
  });
}
