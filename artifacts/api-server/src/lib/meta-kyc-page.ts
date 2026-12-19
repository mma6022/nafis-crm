/**
 * Self-contained mobile-first RTL Persian 4-step wizard page for /meta-kyc/:token.
 * Follows the standing UX rule: 1–2 fields per step with a clear progress indicator,
 * never one crowded form. No staff auth required; validated strictly by session token.
 */
function escAttr(s: string): string {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

export function renderMetaKycWizardHtml(token: string): string {
  const safeToken = escAttr(token);
  return `<!DOCTYPE html>
<html lang="fa" dir="rtl">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>درخواست تسهیلات | گروه مالی نفیس</title>
  <style>
    :root {
      --bg: #f4f6fb;
      --card: #ffffff;
      --ink: #0f172a;
      --muted: #64748b;
      --primary: #1d4ed8;
      --primary-hover: #1e40af;
      --ok: #15803d;
      --err-bg: #fef2f2;
      --err: #b91c1c;
      --border: #e2e8f0;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: Vazirmatn, "IRANSans", Tahoma, system-ui, -apple-system, sans-serif;
      background: var(--bg);
      color: var(--ink);
      min-height: 100vh;
      display: flex;
      flex-direction: column;
      align-items: center;
      padding: 20px 14px 36px;
    }
    .shell { width: 100%; max-width: 460px; }
    .brand { text-align: center; margin-bottom: 16px; }
    .brand h1 { font-size: 1.25rem; margin: 0 0 4px; color: var(--primary); }
    .brand p { font-size: 0.85rem; margin: 0; color: var(--muted); }
    .card {
      background: var(--card);
      border: 1px solid var(--border);
      border-radius: 16px;
      padding: 22px 20px;
      box-shadow: 0 8px 24px rgba(15, 23, 42, 0.06);
    }
    .steps {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 6px;
      margin-bottom: 22px;
    }
    .step-pill {
      text-align: center;
      font-size: 0.72rem;
      color: var(--muted);
    }
    .step-bar {
      height: 5px;
      border-radius: 99px;
      background: var(--border);
      margin-bottom: 6px;
      transition: background 0.2s;
    }
    .step-pill.active .step-bar { background: var(--primary); }
    .step-pill.done .step-bar { background: var(--ok); }
    .step-pill.active { color: var(--primary); font-weight: 700; }
    .step-pill.done { color: var(--ok); }
    h2 { font-size: 1.05rem; margin: 0 0 8px; }
    .hint { font-size: 0.85rem; color: var(--muted); margin: 0 0 18px; line-height: 1.6; }
    .field { margin-bottom: 14px; }
    label { display: block; font-size: 0.85rem; font-weight: 600; margin-bottom: 6px; }
    input {
      width: 100%;
      padding: 12px 14px;
      border: 1.5px solid var(--border);
      border-radius: 10px;
      font-size: 1rem;
      font-family: inherit;
      direction: ltr;
      text-align: left;
      outline: none;
    }
    input:focus { border-color: var(--primary); }
    .actions { display: flex; gap: 10px; margin-top: 18px; }
    button {
      flex: 1;
      padding: 12px 16px;
      border: none;
      border-radius: 10px;
      font-family: inherit;
      font-size: 0.95rem;
      font-weight: 700;
      cursor: pointer;
    }
    .btn-primary { background: var(--primary); color: #fff; }
    .btn-primary:hover { background: var(--primary-hover); }
    .btn-primary:disabled { opacity: 0.6; cursor: not-allowed; }
    .btn-ghost { background: #eef2ff; color: var(--primary); flex: 0.45; }
    .alert {
      display: none;
      background: var(--err-bg);
      color: var(--err);
      border: 1px solid #fecaca;
      border-radius: 10px;
      padding: 10px 12px;
      font-size: 0.85rem;
      margin-bottom: 14px;
      line-height: 1.6;
    }
    .alert.show { display: block; }
    .pane { display: none; }
    .pane.show { display: block; }
    .done-box { text-align: center; padding: 12px 4px; }
    .done-icon {
      width: 56px; height: 56px; border-radius: 50%;
      background: #dcfce7; color: var(--ok);
      display: inline-flex; align-items: center; justify-content: center;
      font-size: 1.8rem; margin-bottom: 12px;
    }
    .foot {
      text-align: center;
      margin-top: 18px;
      font-size: 0.78rem;
      color: var(--muted);
    }
    .foot a { color: var(--primary); text-decoration: none; }
  </style>
</head>
<body>
  <div class="shell">
    <div class="brand">
      <h1>گروه مالی نفیس — درخواست تسهیلات</h1>
      <p id="subTitle">احراز هویت و اعتبارسنجی امن</p>
    </div>
    <div class="card">
      <div class="steps" id="progressBar" aria-label="پیشرفت مراحل">
        <div class="step-pill active" data-step="1"><div class="step-bar"></div>۱. موبایل</div>
        <div class="step-pill" data-step="2"><div class="step-bar"></div>۲. هویت</div>
        <div class="step-pill" data-step="3"><div class="step-bar"></div>۳. کد تأیید</div>
        <div class="step-pill" data-step="4"><div class="step-bar"></div>۴. پایان</div>
      </div>

      <div id="alertBox" class="alert" role="alert"></div>

      <!-- Step 1: Mobile -->
      <div class="pane show" id="pane1">
        <h2>مرحله ۱ از ۴: شماره موبایل</h2>
        <p class="hint">شماره موبایلی که به نام خودتان است وارد کنید تا کد اعتبارسنجی برایتان ارسال شود.</p>
        <div class="field">
          <label for="mobileInput">شماره موبایل</label>
          <input id="mobileInput" type="tel" inputmode="numeric" autocomplete="tel" placeholder="09123456789" maxlength="14" />
        </div>
        <div class="actions">
          <button class="btn-primary" id="btnStep1" type="button">مرحله بعد</button>
        </div>
      </div>

      <!-- Step 2: National ID & Jalali Birth Date -->
      <div class="pane" id="pane2">
        <h2>مرحله ۲ از ۴: کد ملی و تاریخ تولد</h2>
        <p class="hint">کد ملی ۱۰ رقمی و تاریخ تولد شمسی خود را وارد کنید تا کد تأیید اعتبارسنجی برایتان پیامک شود.</p>
        <div class="field">
          <label for="nidInput">کد ملی (۱۰ رقم)</label>
          <input id="nidInput" type="text" inputmode="numeric" placeholder="0012345678" maxlength="12" />
        </div>
        <div class="field">
          <label for="birthInput">تاریخ تولد شمسی (سال/ماه/روز)</label>
          <input id="birthInput" type="text" inputmode="numeric" placeholder="1370/05/14" maxlength="12" />
        </div>
        <div class="actions">
          <button class="btn-ghost" id="btnBack1" type="button">بازگشت</button>
          <button class="btn-primary" id="btnStep2" type="button">ارسال کد اعتبارسنجی</button>
        </div>
      </div>

      <!-- Step 3: OTP -->
      <div class="pane" id="pane3">
        <h2>مرحله ۳ از ۴: کد تأیید اعتبارسنجی</h2>
        <p class="hint" id="otpHint">کد پیامک‌شده به شماره موبایل شما را وارد کنید.</p>
        <div class="field">
          <label for="otpInput">کد تأیید پیامکی</label>
          <input id="otpInput" type="text" inputmode="numeric" autocomplete="one-time-code" placeholder="123456" maxlength="8" />
        </div>
        <div class="actions">
          <button class="btn-primary" id="btnStep3" type="button">تأیید و ادامه</button>
        </div>
      </div>

      <!-- Step 4: Done -->
      <div class="pane" id="pane4">
        <div class="done-box">
          <div class="done-icon">✓</div>
          <h2>اطلاعات با موفقیت ثبت شد</h2>
          <p class="hint" id="doneHint">اعتبارسنجی شما انجام شد و مرحلهٔ بعدی (انتخاب طرح) همین الان در گفتگوی شما ارسال شد. می‌توانید به چت برگردید.</p>
        </div>
      </div>
    </div>

    <div class="foot">
      اطلاعات شما به‌صورت رمزنگاری‌شده در سامانهٔ نفیس وام پردازش می‌شود •
      <a href="/privacy-policy">حریم خصوصی</a>
    </div>
  </div>

  <script>
    (function () {
      var TOKEN = "${safeToken}";
      var state = { step: 1, mobile: "", platformLabel: "چت" };
      var alertBox = document.getElementById("alertBox");

      function normDigits(s) {
        return String(s || "")
          .replace(/[۰-۹]/g, function (d) { return String("۰۱۲۳۴۵۶۷۸۹".indexOf(d)); })
          .replace(/[٠-٩]/g, function (d) { return String("٠١٢٣٤٥٦٧٨٩".indexOf(d)); });
      }
      function showErr(msg) {
        alertBox.textContent = msg || "";
        alertBox.classList.toggle("show", !!msg);
      }
      function goStep(n) {
        state.step = n;
        showErr("");
        for (var i = 1; i <= 4; i++) {
          document.getElementById("pane" + i).classList.toggle("show", i === n);
          var pill = document.querySelector('.step-pill[data-step="' + i + '"]');
          if (pill) {
            pill.classList.toggle("active", i === n);
            pill.classList.toggle("done", i < n);
          }
        }
      }

      fetch("/api/public/meta-kyc/" + encodeURIComponent(TOKEN))
        .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
        .then(function (res) {
          if (!res.ok) {
            showErr(res.j.message || "لینک معتبر نیست یا منقضی شده است.");
            document.getElementById("btnStep1").disabled = true;
            return;
          }
          if (res.j.platformLabel) {
            state.platformLabel = res.j.platformLabel;
            document.getElementById("subTitle").textContent = "ادامهٔ درخواست از " + res.j.platformLabel;
            document.getElementById("doneHint").textContent =
              "اعتبارسنجی شما انجام شد و مرحلهٔ بعدی (انتخاب طرح) همین الان در گفتگوی " + res.j.platformLabel + " ارسال شد. می‌توانید به چت برگردید.";
          }
          if (res.j.status === "completed" || res.j.step === 4) {
            goStep(4);
          } else if (res.j.otpSent || res.j.step === 3) {
            if (res.j.maskedMobile) {
              document.getElementById("otpHint").textContent = "کد پیامک‌شده به شماره " + res.j.maskedMobile + " را وارد کنید.";
            }
            goStep(3);
          }
        })
        .catch(function () { showErr("خطا در برقراری ارتباط با سرور."); });

      document.getElementById("btnStep1").addEventListener("click", function () {
        var m = normDigits(document.getElementById("mobileInput").value).replace(/\D/g, "");
        if (!/^09\d{9}$/.test(m)) {
          showErr("شماره موبایل باید ۱۱ رقمی و با ۰۹ شروع شود (مثلاً 09123456789).");
          return;
        }
        state.mobile = m;
        goStep(2);
      });

      document.getElementById("btnBack1").addEventListener("click", function () { goStep(1); });

      document.getElementById("btnStep2").addEventListener("click", function () {
        var btn = document.getElementById("btnStep2");
        var nid = normDigits(document.getElementById("nidInput").value).replace(/\D/g, "");
        var birth = normDigits(document.getElementById("birthInput").value).trim();
        if (nid.length < 8 || nid.length > 10) {
          showErr("لطفاً کد ملی ۱۰ رقمی معتبر وارد کنید.");
          return;
        }
        if (!birth) {
          showErr("لطفاً تاریخ تولد شمسی را وارد کنید (مثال: 1370/05/14).");
          return;
        }
        btn.disabled = true;
        showErr("");
        fetch("/api/public/meta-kyc/" + encodeURIComponent(TOKEN) + "/identity", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ mobile: state.mobile, nationalId: nid, birthDate: birth }),
        })
          .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
          .then(function (res) {
            btn.disabled = false;
            if (!res.ok) {
              showErr(res.j.message || "اطلاعات واردشده تأیید نشد.");
              return;
            }
            if (res.j.maskedMobile) {
              document.getElementById("otpHint").textContent = "کد پیامک‌شده به شماره " + res.j.maskedMobile + " را وارد کنید.";
            }
            goStep(3);
          })
          .catch(function () {
            btn.disabled = false;
            showErr("خطا در ارسال اطلاعات. لطفاً دوباره تلاش کنید.");
          });
      });

      document.getElementById("btnStep3").addEventListener("click", function () {
        var btn = document.getElementById("btnStep3");
        var code = normDigits(document.getElementById("otpInput").value).replace(/\D/g, "");
        if (code.length < 4 || code.length > 8) {
          showErr("کد تأیید باید عددی (۴ تا ۸ رقم) باشد.");
          return;
        }
        btn.disabled = true;
        showErr("");
        fetch("/api/public/meta-kyc/" + encodeURIComponent(TOKEN) + "/verify-otp", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ code: code }),
        })
          .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })
          .then(function (res) {
            btn.disabled = false;
            if (!res.ok) {
              showErr(res.j.message || "کد تأیید نادرست است.");
              return;
            }
            goStep(4);
          })
          .catch(function () {
            btn.disabled = false;
            showErr("خطا در بررسی کد. لطفاً دوباره تلاش کنید.");
          });
      });
    })();
  </script>
</body>
</html>`;
}
