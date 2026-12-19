/**
 * Public, no-auth Privacy Policy (/privacy-policy), User Data Deletion (/data-deletion),
 * and Meta Data Deletion Callback (POST /api/meta/data-deletion) for Meta App Review.
 * Bilingual Persian (RTL) + English (LTR), styled with Nafis Vam Navy & Gold palette
 * and self-hosted Vazirmatn typography.
 */
import crypto from "node:crypto";
import express, { type Express } from "express";
import { metaKycPublicBaseUrl } from "../lib/meta-kyc";
import { VAZIRMATN_FONT_FACE_CSS, mountMetaFontRoutes } from "../lib/meta-fonts";

export const NAFIS_SUPPORT_EMAIL = "info@nafisvam.com";

function escHtml(s: string): string {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

function layout(title: string, body: string): string {
  return `<!DOCTYPE html>
<html lang="fa" dir="rtl">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escHtml(title)} | گروه مالی نفیس</title>
  <style>
    ${VAZIRMATN_FONT_FACE_CSS}
    :root {
      --bg: #f5f7fb;
      --card: #ffffff;
      --ink: #172950;
      --muted: #44536f;
      --navy: #152b6e;
      --navy-dark: #102257;
      --navy-soft: #eef2fb;
      --gold: #bc9252;
      --gold-dark: #8a6a35;
      --gold-soft: #faf4ea;
      --gold-border: #f2e4cc;
      --border: #e1e6ef;
      --ok: #157a55;
      --ok-bg: #e8f6ef;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: 'Vazirmatn', Tahoma, system-ui, -apple-system, sans-serif;
      background: var(--bg);
      color: var(--ink);
      line-height: 1.85;
      padding: 24px 16px 48px;
      -webkit-font-smoothing: antialiased;
    }
    .wrap { max-width: 820px; margin: 0 auto; }
    .card {
      background: var(--card);
      border: 1px solid var(--border);
      border-top: 3px solid var(--gold);
      border-radius: 16px;
      padding: 28px 26px;
      margin-bottom: 20px;
      box-shadow: 0 4px 18px rgba(23, 41, 80, 0.06);
    }
    h1 { font-size: 1.4rem; color: var(--navy); margin: 0 0 10px; line-height: 1.5; }
    h2 { font-size: 1.06rem; margin: 22px 0 8px; color: var(--navy-dark); }
    p, li { font-size: 0.94rem; color: var(--muted); }
    ul { padding-inline-start: 22px; }
    li { margin-bottom: 6px; }
    .en { direction: ltr; text-align: left; }
    .badge {
      display: inline-block;
      background: var(--gold-soft);
      color: var(--gold-dark);
      border: 1px solid var(--gold-border);
      border-radius: 99px;
      padding: 2px 14px;
      font-size: 0.8rem;
      font-weight: 700;
      margin-bottom: 12px;
    }
    a {
      color: var(--navy);
      text-decoration: underline;
      text-underline-offset: 4px;
      display: inline-flex;
      align-items: center;
      min-height: 44px;
      padding: 0 4px;
      border-radius: 6px;
      font-weight: 600;
    }
    a:hover { color: var(--gold-dark); background: var(--gold-soft); }
    .nav-link {
      background: var(--navy-soft);
      padding: 0 14px;
      text-decoration: none;
      border: 1px solid #c2cfee;
    }
    .nav-link:hover { background: var(--gold-soft); border-color: var(--gold-border); }
    .code-box {
      background: var(--ok-bg);
      border: 1px solid #b6e3ce;
      color: var(--ok);
      padding: 12px 16px;
      border-radius: 10px;
      margin: 14px 0;
      font-weight: 700;
    }
    .code-box code { font-family: ui-monospace, SFMono-Regular, Menlo, monospace; }
    bdi { unicode-bidi: isolate; }
    .scope {
      background: var(--navy-soft);
      border: 1px solid #c2cfee;
      border-inline-start: 4px solid var(--gold);
      border-radius: 10px;
      padding: 12px 16px;
      margin: 14px 0 6px;
    }
    .scope strong.title { display: block; color: var(--navy); margin-bottom: 4px; font-size: 0.98rem; }
    .scope p { margin: 0; }
    .scope.brief { padding: 10px 14px; }
    @media (max-width: 480px) {
      .card { padding: 22px 18px; }
      h1 { font-size: 1.22rem; }
    }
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
      <span class="badge">فارسی</span>
      <h1>سیاست حفظ حریم خصوصی — گروه مالی نفیس (شرکت بهینه فام نفیس)</h1>
      <div class="scope" id="service-scope-fa">
        <strong class="title">ماهیت خدمات ما</strong>
        <p><strong>گروه مالی نفیس (نفیس وام)</strong> خدمات <strong>مشاوره مالی و راهنمایی دریافت تسهیلات را به‌صورت حق‌العملکاری</strong> ارائه می‌دهد و مشتریان را با انواع طرح‌ها و تسهیلات بانکی متناسب با شرایطشان آشنا می‌کند. گروه مالی نفیس <strong>وام‌دهنده مستقیم، بانک یا مؤسسه مالی اعتباری نیست</strong> و هیچ وامی را خود پرداخت یا به فروش نمی‌رساند؛ تسهیلات صرفاً توسط بانک‌ها و مؤسسات مالی مجاز بررسی و پرداخت می‌شود.</p>
      </div>
      <p>آخرین به‌روزرسانی: آذر ۱۴۰۵ • وب‌سایت: <a href="https://nafisvam.com"><bdi dir="ltr">nafisvam.com</bdi></a> و <a href="https://crm.nafisvam.com"><bdi dir="ltr">crm.nafisvam.com</bdi></a></p>

      <h2>۱. معرفی و کانال‌های رسمی</h2>
      <p>این سیاست حریم خصوصی نحوهٔ جمع‌آوری، استفاده و حفاظت از اطلاعات کاربران توسط <strong>شرکت بهینه فام نفیس (گروه مالی نفیس)</strong> به شناسه ملی ۱۴۰۱۳۷۰۸۶۸۹ را در کانال‌های رسمی پیام‌رسانی زیر توضیح می‌دهد:</p>
      <ul>
        <li>حساب رسمی واتساپ بیزنس: <strong><bdi dir="ltr">Nafis Financial Group</bdi></strong></li>
        <li>صفحهٔ رسمی اینستاگرام: <strong><bdi dir="ltr">@Nafisvam_official</bdi></strong></li>
        <li>وب‌سایت و سامانهٔ امن ثبت درخواست: <strong><bdi dir="ltr">nafisvam.com</bdi></strong> و <strong><bdi dir="ltr">crm.nafisvam.com</bdi></strong></li>
      </ul>

      <h2>۲. اطلاعاتی که جمع‌آوری می‌کنیم</h2>
      <ul>
        <li><strong>در گفتگوی واتساپ و اینستاگرام:</strong> پیام‌های ارسالی شما، نام پروفایل یا نام کاربری، و ترجیحات شما دربارهٔ طرح‌های تسهیلات و پشتیبانی.</li>
        <li><strong>فقط در صفحهٔ امن وب‌سایت ما (<bdi dir="ltr">crm.nafisvam.com</bdi>):</strong> برای تکمیل درخواست تسهیلات، اطلاعات حساس احراز هویت شامل شماره موبایل، کد ملی، تاریخ تولد و کد تأیید اعتبارسنجی صرفاً از طریق لینک اختصاصی امن در سایت ما دریافت می‌شود و داخل دایرکت اینستاگرام یا چت واتساپ درخواست نمی‌شود.</li>
      </ul>

      <h2>۳. نحوهٔ استفاده، نگهداری و امنیت اطلاعات</h2>
      <p>اطلاعات شما صرفاً برای پاسخگویی به پرسش‌ها، بررسی شرایط تسهیلات، انجام استعلام هویت و اعتبارسنجی قانونی، و پیگیری پروندهٔ شما نزد کارشناسان گروه مالی نفیس استفاده می‌شود. ما اطلاعات کاربران را به اشخاص ثالث نمی‌فروشیم. تمامی ارتباطات تحت ارتباط امن رمزنگاری‌شده انجام شده و کلیدها و اطلاعات حساس به‌صورت رمزنگاری‌شده با کنترل دسترسی محدود نگهداری می‌شوند.</p>

      <h2>۴. حقوق شما و حذف اطلاعات</h2>
      <p>شما هر زمان می‌توانید درخواست مشاهده، اصلاح یا حذف کامل اطلاعات خود را ثبت کنید. راهنمای کامل حذف اطلاعات در صفحهٔ <a href="/data-deletion">حذف اطلاعات کاربری</a> در دسترس است.</p>

      <h2>۵. اطلاعات تماس</h2>
      <p>ایمیل پشتیبانی و حریم خصوصی: <a href="mailto:${NAFIS_SUPPORT_EMAIL}"><bdi dir="ltr">${NAFIS_SUPPORT_EMAIL}</bdi></a><br />
      نشانی دفتر: تهران، پونک، بلوار عدل جنوبی، پلاک ۲۴، واحد ۲ • وب‌سایت: <a href="https://nafisvam.com"><bdi dir="ltr">nafisvam.com</bdi></a></p>
    </div>

    <div class="card en" lang="en" dir="ltr">
      <span class="badge">English</span>
      <h1>Privacy Policy — Nafis Financial Group (Behineh Fam Nafis)</h1>
      <div class="scope" id="service-scope-en">
        <strong class="title">Nature of Our Services</strong>
        <p><strong>Nafis Financial Group (Nafis Vam)</strong> provides <strong>commission-based financial advisory and facility-guidance services</strong>, helping clients understand the financing plans and bank facilities that may suit their situation. Nafis Financial Group <strong>is not a direct lender, bank, or credit-issuing financial institution</strong>, and it does not grant or sell loans itself; all facilities are reviewed and disbursed solely by licensed banks and authorized financial institutions.</p>
      </div>
      <p>Last updated: December 2026 • Websites: <a href="https://nafisvam.com">nafisvam.com</a> &amp; <a href="https://crm.nafisvam.com">crm.nafisvam.com</a></p>

      <h2>1. Who We Are &amp; Official Channels</h2>
      <p>This Privacy Policy explains how <strong>Nafis Financial Group (Behineh Fam Nafis Co.)</strong> collects, uses, and protects personal data across our official Meta messaging channels — WhatsApp Business (<strong>Nafis Financial Group</strong>) and Instagram (<strong>@Nafisvam_official</strong>) — and our secure web portal.</p>

      <h2>2. Data We Collect</h2>
      <ul>
        <li><strong>Via WhatsApp &amp; Instagram Messaging:</strong> Messages you send to us, your public profile name/handle, and your loan plan or support preferences.</li>
        <li><strong>Via Our Secure HTTPS Website Only (crm.nafisvam.com):</strong> When you choose to apply for financing, sensitive verification details (mobile number, national ID, date of birth, and credit-score OTP verification) are collected exclusively through a short-lived HTTPS link on our own domain — never inside Instagram DMs or WhatsApp chat.</li>
      </ul>

      <h2>3. How We Use &amp; Protect Data</h2>
      <p>We use your data strictly to respond to your inquiries, evaluate financing eligibility, complete authorized identity and credit-score checks, and manage your loan application in our CRM. We never sell personal data to third parties. All data is transmitted over HTTPS/TLS, credentials are encrypted at rest, and access is restricted to authorized staff.</p>

      <h2>4. Data Retention &amp; User Data Deletion</h2>
      <p>We retain messaging and application records only as long as necessary to provide our services and meet legal obligations. You may request deletion of your personal data at any time by following our <a href="/data-deletion">User Data Deletion Instructions</a> or emailing <a href="mailto:${NAFIS_SUPPORT_EMAIL}">${NAFIS_SUPPORT_EMAIL}</a>.</p>

      <h2>5. Contact Us</h2>
      <p>Nafis Financial Group (Behineh Fam Nafis) • Tehran, Punak, South Adl Blvd, No. 24, Unit 2<br />
      Email: <a href="mailto:${NAFIS_SUPPORT_EMAIL}">${NAFIS_SUPPORT_EMAIL}</a> • Website: <a href="https://nafisvam.com">nafisvam.com</a></p>
    </div>
    `,
  );
}

export function renderDataDeletionHtml(confirmationCode?: string | null): string {
  const faCodeBlock = confirmationCode
    ? `<div class="code-box">کد پیگیری حذف داده: <bdi dir="ltr"><code>${escHtml(confirmationCode)}</code></bdi></div>`
    : "";
  const enCodeBlock = confirmationCode
    ? `<div class="code-box">Deletion Confirmation Code: <code>${escHtml(confirmationCode)}</code></div>`
    : "";
  return layout(
    "حذف اطلاعات کاربری — User Data Deletion",
    `
    <div class="card">
      <span class="badge">فارسی</span>
      <h1>راهنمای حذف اطلاعات کاربری — گروه مالی نفیس</h1>
      ${faCodeBlock}
      <div class="scope brief" id="service-scope-fa">
        <p><strong>گروه مالی نفیس (نفیس وام)</strong> ارائه‌دهندهٔ خدمات مشاوره مالی و راهنمایی دریافت تسهیلات به‌صورت حق‌العملکاری است و وام‌دهنده مستقیم، بانک یا مؤسسه مالی اعتباری نیست.</p>
      </div>
      <p>کاربران گرامی کانال‌های واتساپ بیزنس (<strong><bdi dir="ltr">Nafis Financial Group</bdi></strong>) و اینستاگرام (<strong><bdi dir="ltr">@Nafisvam_official</bdi></strong>) می‌توانند در هر زمان درخواست حذف کامل داده‌های پیام‌رسانی و اطلاعات ثبت‌شدهٔ خود را ارسال کنند:</p>
      <ul>
        <li>ارسال ایمیل به <a href="mailto:${NAFIS_SUPPORT_EMAIL}"><bdi dir="ltr">${NAFIS_SUPPORT_EMAIL}</bdi></a> با موضوع <strong>«درخواست حذف اطلاعات کاربری»</strong> و ذکر شماره موبایل یا نام کاربری اینستاگرام.</li>
        <li>یا ارسال پیام «درخواست حذف اطلاعات» در گفتگوی رسمی واتساپ یا اینستاگرام ما.</li>
      </ul>
      <p>پس از احراز مالکیت حساب، تمامی سوابق پیام‌ها و داده‌های غیرالزامی شما حداکثر ظرف <strong>۳۰ روز تقویمی</strong> به‌صورت کامل حذف شده و تأییدیهٔ آن برایتان ارسال می‌شود.</p>
      <p><a class="nav-link" href="/privacy-policy">مشاهدهٔ سیاست حریم خصوصی</a></p>
    </div>

    <div class="card en" lang="en" dir="ltr">
      <span class="badge">English</span>
      <h1>User Data Deletion — Nafis Financial Group</h1>
      ${enCodeBlock}
      <div class="scope brief" id="service-scope-en">
        <p><strong>Nafis Financial Group (Nafis Vam)</strong> provides commission-based financial advisory and facility-guidance services and is not a direct lender, bank, or credit-issuing financial institution.</p>
      </div>
      <p>If you have interacted with <strong>Nafis Financial Group</strong> on WhatsApp Business or <strong>@Nafisvam_official</strong> on Instagram and wish to delete your personal data, you can request deletion at any time:</p>
      <ul>
        <li>Email <a href="mailto:${NAFIS_SUPPORT_EMAIL}">${NAFIS_SUPPORT_EMAIL}</a> with the subject <strong>"User Data Deletion Request"</strong> and include your Instagram handle or phone number.</li>
        <li>Or message <strong>"Delete my data"</strong> directly in our official WhatsApp or Instagram conversation.</li>
      </ul>
      <p>Once we verify your identity, we will permanently delete your messaging data and associated records within <strong>30 calendar days</strong> (except where retention is required by law) and send you confirmation.</p>
      <p><a class="nav-link" href="/privacy-policy">Read our Privacy Policy</a></p>
    </div>
    `,
  );
}

export function mountMetaLegalRoutes(app: Express): void {
  mountMetaFontRoutes(app);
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
