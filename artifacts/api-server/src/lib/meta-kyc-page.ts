/**
 * Self-contained mobile-first RTL Persian 4-step wizard page for /meta-kyc/:token.
 * Follows the standing UX rule: 1–2 fields per step with a clear progress indicator,
 * never one crowded form. Styled with Nafis Vam Navy & Gold palette and self-hosted Vazirmatn.
 * No staff auth required; validated strictly by session token.
 */
import { VAZIRMATN_FONT_FACE_CSS } from "./meta-fonts";

function escAttr(s: string): string {
  return String(s ?? "").replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

// Stored via JSON.stringify-safe raw literal so regex escapes (\d, \D, etc.) are preserved verbatim
// through TypeScript compilation and esbuild bundling.
const META_KYC_CLIENT_JS = "\n    (function () {\n      var TOKEN = document.body.getAttribute(\"data-token\") || \"\";\n      var state = { mobile: \"\", nid: \"\", birth: \"\", platform: \"\", resendSec: 0, timerId: null };\n\n      var FA_DIGITS = [\"\\u06F0\", \"\\u06F1\", \"\\u06F2\", \"\\u06F3\", \"\\u06F4\", \"\\u06F5\", \"\\u06F6\", \"\\u06F7\", \"\\u06F8\", \"\\u06F9\"];\n\n      function toAsciiDigits(s) {\n        return String(s || \"\")\n          .replace(/[\\u06F0-\\u06F9]/g, function (c) { return String(c.charCodeAt(0) - 0x06F0); })\n          .replace(/[\\u0660-\\u0669]/g, function (c) { return String(c.charCodeAt(0) - 0x0660); });\n      }\n\n      function toFaDigits(s) {\n        return String(s || \"\").replace(/[0-9]/g, function (d) { return FA_DIGITS[Number(d)]; });\n      }\n\n      function isValidIranNationalId(code) {\n        if (!/^\\d{10}$/.test(code)) return false;\n        if (/^(\\d)\\1{9}$/.test(code)) return false;\n        var sum = 0;\n        for (var i = 0; i < 9; i++) {\n          sum += Number(code.charAt(i)) * (10 - i);\n        }\n        var rem = sum % 11;\n        var check = Number(code.charAt(9));\n        return rem < 2 ? check === rem : check === 11 - rem;\n      }\n\n      function isValidJalaliBirth(val) {\n        var m = /^(\\d{4})\\/(\\d{2})\\/(\\d{2})$/.exec(val);\n        if (!m) return false;\n        var y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);\n        if (y < 1300 || y > 1405) return false;\n        if (mo < 1 || mo > 12) return false;\n        var maxDay = mo <= 6 ? 31 : 30;\n        if (d < 1 || d > maxDay) return false;\n        return true;\n      }\n\n      function showErr(msg) {\n        var box = document.getElementById(\"alertBox\");\n        if (!msg) {\n          box.classList.remove(\"show\");\n          box.textContent = \"\";\n          return;\n        }\n        box.textContent = msg;\n        box.classList.add(\"show\");\n      }\n\n      function setStatus(msg) {\n        var el = document.getElementById(\"statusBox\");\n        if (!el) return;\n        if (!msg) {\n          el.classList.remove(\"show\");\n          el.textContent = \"\";\n          return;\n        }\n        el.textContent = msg;\n        el.classList.add(\"show\");\n      }\n\n      function showExpiredState(msg) {\n        showErr(\"\");\n        setStatus(\"\");\n        var progress = document.getElementById(\"progressBar\");\n        if (progress) progress.style.display = \"none\";\n        for (var i = 1; i <= 4; i++) {\n          var p = document.getElementById(\"pane\" + i);\n          if (p) p.classList.remove(\"show\");\n        }\n        var expPane = document.getElementById(\"paneExpired\");\n        var expMsg = document.getElementById(\"expiredMsg\");\n        if (expMsg && msg) expMsg.textContent = msg;\n        if (expPane) expPane.classList.add(\"show\");\n      }\n\n      function setOtpHint(maskedMobile) {\n        var hint = document.getElementById(\"otpHint\");\n        if (!hint) return;\n        while (hint.firstChild) hint.removeChild(hint.firstChild);\n        if (!maskedMobile) {\n          hint.textContent = \"کد پیامک‌شده به شماره موبایل شما را وارد کنید.\";\n          return;\n        }\n        hint.appendChild(document.createTextNode(\"کد پیامک‌شده به شماره \"));\n        var bdi = document.createElement(\"bdi\");\n        bdi.setAttribute(\"dir\", \"ltr\");\n        bdi.className = \"ltr-phone\";\n        bdi.textContent = toFaDigits(maskedMobile);\n        hint.appendChild(bdi);\n        hint.appendChild(document.createTextNode(\" را وارد کنید.\"));\n      }\n\n      function updateReturnButton(platform) {\n        var btn = document.getElementById(\"returnChatBtn\");\n        var doneText = document.getElementById(\"doneText\");\n        if (!btn) return;\n        if (platform === \"whatsapp\") {\n          btn.textContent = \"بازگشت به واتساپ\";\n          btn.setAttribute(\"href\", \"https://wa.me/12342017944\");\n          btn.style.display = \"inline-flex\";\n          if (doneText) doneText.textContent = \"اطلاعات هویتی و کد اعتبارسنجی شما ثبت شد. برای ادامهٔ مراحل، به گفتگوی واتساپ برگردید.\";\n        } else if (platform === \"instagram\") {\n          btn.textContent = \"بازگشت به اینستاگرام\";\n          btn.setAttribute(\"href\", \"https://www.instagram.com/nafisvam_official/\");\n          btn.style.display = \"inline-flex\";\n          if (doneText) doneText.textContent = \"اطلاعات هویتی و کد اعتبارسنجی شما ثبت شد. برای ادامهٔ مراحل، به گفتگوی اینستاگرام برگردید.\";\n        } else {\n          btn.textContent = \"بازگشت به گفتگو\";\n          btn.setAttribute(\"href\", \"https://nafisvam.com\");\n          btn.style.display = \"inline-flex\";\n        }\n      }\n\n      function stopResendTimer() {\n        if (state.timerId) {\n          clearInterval(state.timerId);\n          state.timerId = null;\n        }\n      }\n\n      function renderResendBtn() {\n        var btn = document.getElementById(\"btnResend\");\n        if (!btn) return;\n        if (state.resendSec > 0) {\n          btn.disabled = true;\n          btn.textContent = \"ارسال دوباره کد تا \" + toFaDigits(String(state.resendSec)) + \" ثانیه دیگر\";\n        } else {\n          btn.disabled = false;\n          btn.textContent = \"ارسال دوباره کد\";\n        }\n      }\n\n      function startResendTimer(seconds) {\n        stopResendTimer();\n        state.resendSec = typeof seconds === \"number\" ? seconds : 60;\n        renderResendBtn();\n        if (state.resendSec <= 0) return;\n        state.timerId = setInterval(function () {\n          state.resendSec -= 1;\n          if (state.resendSec <= 0) {\n            state.resendSec = 0;\n            stopResendTimer();\n          }\n          renderResendBtn();\n        }, 1000);\n      }\n\n      function goStep(step) {\n        showErr(\"\");\n        setStatus(\"\");\n        var expPane = document.getElementById(\"paneExpired\");\n        if (expPane) expPane.classList.remove(\"show\");\n        var progress = document.getElementById(\"progressBar\");\n        if (progress) progress.style.display = \"\";\n        for (var i = 1; i <= 4; i++) {\n          var p = document.getElementById(\"pane\" + i);\n          if (p) p.classList.toggle(\"show\", i === step);\n          var pill = document.querySelector('.step-pill[data-step=\"' + i + '\"]');\n          if (pill) {\n            pill.classList.toggle(\"active\", i === step);\n            pill.classList.toggle(\"done\", i < step);\n          }\n        }\n        if (step === 3 && !state.timerId && state.resendSec === 0) {\n          startResendTimer(60);\n        }\n        if (step === 4) {\n          stopResendTimer();\n          updateReturnButton(state.platform);\n        }\n      }\n\n      function bindNumericFormat(inputId, maxLen, isBirthDate) {\n        var el = document.getElementById(inputId);\n        if (!el) return;\n        el.addEventListener(\"input\", function () {\n          var digits = toAsciiDigits(el.value).replace(/\\D/g, \"\");\n          if (isBirthDate) {\n            digits = digits.slice(0, 8);\n            var formatted = digits;\n            if (digits.length > 6) {\n              formatted = digits.slice(0, 4) + \"/\" + digits.slice(4, 6) + \"/\" + digits.slice(6, 8);\n            } else if (digits.length > 4) {\n              formatted = digits.slice(0, 4) + \"/\" + digits.slice(4, 6);\n            }\n            el.value = toFaDigits(formatted);\n          } else {\n            digits = digits.slice(0, maxLen);\n            el.value = toFaDigits(digits);\n          }\n        });\n      }\n\n      bindNumericFormat(\"mobileInput\", 11, false);\n      bindNumericFormat(\"nidInput\", 10, false);\n      bindNumericFormat(\"birthInput\", 8, true);\n      bindNumericFormat(\"otpInput\", 8, false);\n\n      // Load initial session state\n      fetch(\"/api/public/meta-kyc/\" + encodeURIComponent(TOKEN))\n        .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })\n        .then(function (res) {\n          if (!res.ok) {\n            showExpiredState(res.j.message || \"این لینک نامعتبر یا منقضی شده است.\");\n            return;\n          }\n          state.platform = res.j.platform || \"\";\n          updateReturnButton(state.platform);\n          if (res.j.platformLabel) {\n            document.getElementById(\"subTitle\").textContent = \"تکمیل امن درخواست برای گفتگوی \" + res.j.platformLabel;\n          }\n          if (res.j.maskedMobile) {\n            setOtpHint(res.j.maskedMobile);\n          }\n          if (res.j.status === \"completed\") {\n            goStep(4);\n          } else if (res.j.otpSent) {\n            goStep(3);\n          } else {\n            goStep(1);\n          }\n        })\n        .catch(function () {\n          showErr(\"خطا در ارتباط با سرور. لطفاً صفحه را دوباره بارگذاری کنید.\");\n        });\n\n      document.getElementById(\"formStep1\").addEventListener(\"submit\", function (e) {\n        e.preventDefault();\n        var raw = toAsciiDigits(document.getElementById(\"mobileInput\").value).replace(/\\D/g, \"\");\n        if (/^989\\d{9}$/.test(raw)) raw = \"0\" + raw.slice(2);\n        else if (/^9\\d{9}$/.test(raw)) raw = \"0\" + raw;\n        if (!/^09\\d{9}$/.test(raw)) {\n          showErr(\"شماره موبایل معتبر نیست. مثال: ۰۹۱۲۳۴۵۶۷۸۹\");\n          return;\n        }\n        state.mobile = raw;\n        document.getElementById(\"mobileInput\").value = toFaDigits(raw);\n        goStep(2);\n      });\n\n      document.getElementById(\"btnBack1\").addEventListener(\"click\", function () {\n        goStep(1);\n      });\n\n      document.getElementById(\"btnBack2\").addEventListener(\"click\", function () {\n        goStep(2);\n      });\n\n      function submitIdentityRequest(isResend) {\n        var btn = isResend ? document.getElementById(\"btnResend\") : document.getElementById(\"btnStep2\");\n        var origText = isResend ? \"ارسال دوباره کد\" : \"ارسال کد اعتبارسنجی ←\";\n        var nid = isResend ? state.nid : toAsciiDigits(document.getElementById(\"nidInput\").value).replace(/\\D/g, \"\");\n        var birth = isResend ? state.birth : toAsciiDigits(document.getElementById(\"birthInput\").value).trim();\n\n        if (!isResend) {\n          if (!/^\\d{10}$/.test(nid) || !isValidIranNationalId(nid)) {\n            showErr(\"کد ملی واردشده معتبر نیست. لطفاً کد ملی ۱۰ رقمی صحیح را وارد کنید.\");\n            return;\n          }\n          if (!isValidJalaliBirth(birth)) {\n            showErr(\"تاریخ تولد شمسی معتبر نیست. مثال: ۱۳۷۰/۰۵/۱۴\");\n            return;\n          }\n          state.nid = nid;\n          state.birth = birth;\n        } else if (!state.mobile || !state.nid || !state.birth) {\n          goStep(2);\n          showErr(\"برای ارسال دوباره کد، اطلاعات مرحله ۲ را تأیید کنید.\");\n          return;\n        }\n\n        btn.disabled = true;\n        btn.textContent = isResend ? \"در حال ارسال مجدد کد...\" : \"در حال بررسی و ارسال کد...\";\n        showErr(\"\");\n        setStatus(isResend ? \"در حال ارسال مجدد کد اعتبارسنجی...\" : \"در حال بررسی اطلاعات هویتی و ارسال کد اعتبارسنجی...\");\n\n        fetch(\"/api/public/meta-kyc/\" + encodeURIComponent(TOKEN) + \"/identity\", {\n          method: \"POST\",\n          headers: { \"Content-Type\": \"application/json\" },\n          body: JSON.stringify({ mobile: state.mobile, nationalId: state.nid, birthDate: state.birth }),\n        })\n          .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })\n          .then(function (res) {\n            btn.disabled = false;\n            btn.textContent = origText;\n            setStatus(\"\");\n            if (!res.ok) {\n              showErr(res.j.message || \"اطلاعات واردشده تأیید نشد.\");\n              if (isResend) renderResendBtn();\n              return;\n            }\n            if (res.j.maskedMobile) {\n              setOtpHint(res.j.maskedMobile);\n            }\n            startResendTimer(60);\n            if (!isResend) {\n              goStep(3);\n            } else {\n              setStatus(\"کد اعتبارسنجی دوباره به شماره شما پیامک شد.\");\n            }\n          })\n          .catch(function () {\n            btn.disabled = false;\n            btn.textContent = origText;\n            setStatus(\"\");\n            showErr(\"خطا در ارسال اطلاعات. لطفاً دوباره تلاش کنید.\");\n            if (isResend) renderResendBtn();\n          });\n      }\n\n      document.getElementById(\"formStep2\").addEventListener(\"submit\", function (e) {\n        e.preventDefault();\n        submitIdentityRequest(false);\n      });\n\n      document.getElementById(\"btnResend\").addEventListener(\"click\", function () {\n        if (state.resendSec > 0) return;\n        submitIdentityRequest(true);\n      });\n\n      document.getElementById(\"formStep3\").addEventListener(\"submit\", function (e) {\n        e.preventDefault();\n        var btn = document.getElementById(\"btnStep3\");\n        var code = toAsciiDigits(document.getElementById(\"otpInput\").value).replace(/\\D/g, \"\");\n        if (code.length < 4 || code.length > 8) {\n          showErr(\"کد تأیید باید عددی (۴ تا ۸ رقم) باشد.\");\n          return;\n        }\n        btn.disabled = true;\n        btn.textContent = \"در حال بررسی کد...\";\n        showErr(\"\");\n        setStatus(\"در حال بررسی کد اعتبارسنجی...\");\n        fetch(\"/api/public/meta-kyc/\" + encodeURIComponent(TOKEN) + \"/verify-otp\", {\n          method: \"POST\",\n          headers: { \"Content-Type\": \"application/json\" },\n          body: JSON.stringify({ code: code }),\n        })\n          .then(function (r) { return r.json().then(function (j) { return { ok: r.ok, j: j }; }); })\n          .then(function (res) {\n            btn.disabled = false;\n            btn.textContent = \"تأیید و ادامه ←\";\n            setStatus(\"\");\n            if (!res.ok) {\n              showErr(res.j.message || \"کد تأیید نادرست است.\");\n              return;\n            }\n            goStep(4);\n          })\n          .catch(function () {\n            btn.disabled = false;\n            btn.textContent = \"تأیید و ادامه ←\";\n            setStatus(\"\");\n            showErr(\"خطا در بررسی کد. لطفاً دوباره تلاش کنید.\");\n          });\n      });\n    })();\n";

export function renderMetaKycWizardHtml(token: string): string {
  const safeToken = escAttr(token);
  return `<!DOCTYPE html>
<html lang="fa" dir="rtl">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>درخواست تسهیلات | گروه مالی نفیس</title>
  <style>
    ${VAZIRMATN_FONT_FACE_CSS}
    :root {
      --bg: #f5f7fb;
      --card: #ffffff;
      --ink: #172950;
      --muted: #44536f;
      --faint: #67748c;
      --navy: #152b6e;
      --navy-hover: #102257;
      --navy-soft: #eef2fb;
      --navy-border: #c2cfee;
      --gold: #bc9252;
      --gold-dark: #8a6a35;
      --gold-soft: #faf4ea;
      --gold-border: #f2e4cc;
      --ring: rgba(41, 54, 155, 0.22);
      --ok: #157a55;
      --ok-bg: #e8f6ef;
      --err-bg: #fdeef0;
      --err: #c0263d;
      --border: #e1e6ef;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      font-family: 'Vazirmatn', Tahoma, system-ui, -apple-system, sans-serif;
      background: var(--bg);
      color: var(--ink);
      min-height: 100vh;
      display: flex;
      flex-direction: column;
      align-items: center;
      padding: 20px 14px 36px;
      -webkit-font-smoothing: antialiased;
    }
    .shell { width: 100%; max-width: 468px; }
    .brand { text-align: center; margin-bottom: 16px; }
    .brand-badge {
      display: inline-block;
      background: var(--gold-soft);
      color: var(--gold-dark);
      border: 1px solid var(--gold-border);
      border-radius: 99px;
      padding: 2px 12px;
      font-size: 0.76rem;
      font-weight: 700;
      margin-bottom: 8px;
    }
    .brand h1 { font-size: 1.22rem; margin: 0 0 4px; color: var(--navy); font-weight: 800; }
    .brand p { font-size: 0.86rem; margin: 0; color: var(--muted); }
    .card {
      background: var(--card);
      border: 1px solid var(--border);
      border-top: 3px solid var(--gold);
      border-radius: 16px;
      padding: 24px 20px;
      box-shadow: 0 8px 24px rgba(23, 41, 80, 0.07);
    }
    .steps {
      display: grid;
      grid-template-columns: repeat(4, 1fr);
      gap: 6px;
      margin-bottom: 22px;
    }
    .step-pill {
      text-align: center;
      font-size: 0.74rem;
      color: var(--faint);
    }
    .step-bar {
      height: 5px;
      border-radius: 99px;
      background: var(--border);
      margin-bottom: 6px;
      transition: background 0.2s;
    }
    .step-pill.active .step-bar { background: linear-gradient(90deg, var(--navy), var(--gold)); }
    .step-pill.done .step-bar { background: var(--ok); }
    .step-pill.active { color: var(--navy); font-weight: 700; }
    .step-pill.done { color: var(--ok); font-weight: 600; }
    h2 { font-size: 1.05rem; margin: 0 0 8px; color: var(--navy); }
    .hint { font-size: 0.86rem; color: var(--muted); margin: 0 0 18px; line-height: 1.7; }
    .ltr-phone { font-weight: 700; color: var(--navy); unicode-bidi: isolate; }
    .field { margin-bottom: 14px; }
    label { display: block; font-size: 0.86rem; font-weight: 600; margin-bottom: 6px; color: var(--ink); }
    input {
      width: 100%;
      min-height: 48px;
      padding: 12px 14px;
      border: 1.5px solid var(--border);
      border-radius: 10px;
      font-size: 1rem;
      font-family: inherit;
      color: var(--ink);
      background: #ffffff;
      direction: ltr;
      text-align: left;
      outline: none;
      transition: border-color 0.15s, box-shadow 0.15s;
    }
    input::placeholder { color: #94a3b8; }
    input:focus {
      border-color: var(--navy);
      box-shadow: 0 0 0 4px var(--ring);
    }
    input.otp-input {
      text-align: center;
      letter-spacing: 0.35em;
      font-size: 1.25rem;
      font-weight: 700;
      padding-left: 18px;
    }
    .resend-row {
      display: flex;
      justify-content: center;
      margin: 6px 0 4px;
    }
    .btn-resend {
      background: transparent;
      color: var(--navy);
      border: none;
      min-height: 44px;
      padding: 0 14px;
      font-family: inherit;
      font-size: 0.84rem;
      font-weight: 600;
      cursor: pointer;
      border-radius: 8px;
      flex: none;
    }
    .btn-resend:hover:not(:disabled) { background: var(--gold-soft); color: var(--gold-dark); }
    .btn-resend:disabled { color: var(--faint); cursor: default; }
    .actions {
      display: flex;
      gap: 10px;
      margin-top: 18px;
    }
    button, .btn-link {
      flex: 1;
      min-height: 48px;
      padding: 12px 16px;
      border: none;
      border-radius: 10px;
      font-family: inherit;
      font-size: 0.94rem;
      font-weight: 700;
      cursor: pointer;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      text-decoration: none;
      transition: background 0.15s, opacity 0.15s;
    }
    .btn-primary {
      background: var(--navy);
      color: #ffffff;
    }
    .btn-primary:hover:not(:disabled) { background: var(--navy-hover); }
    .btn-primary:disabled { opacity: 0.65; cursor: not-allowed; }
    .btn-ghost {
      background: var(--navy-soft);
      color: var(--navy);
      border: 1px solid var(--navy-border);
      flex: 0.48;
    }
    .btn-ghost:hover:not(:disabled) { background: #dfe6f7; }
    @media (max-width: 480px) {
      .actions { flex-direction: column-reverse; }
      .actions button, .actions .btn-link { flex: none; width: 100%; }
    }
    .alert {
      display: none;
      background: var(--err-bg);
      color: var(--err);
      border: 1px solid #f6bcc4;
      border-radius: 10px;
      padding: 10px 12px;
      font-size: 0.85rem;
      margin-bottom: 14px;
      line-height: 1.65;
    }
    .alert.show { display: block; }
    .status-note {
      display: none;
      background: var(--gold-soft);
      color: var(--gold-dark);
      border: 1px solid var(--gold-border);
      border-radius: 10px;
      padding: 10px 12px;
      font-size: 0.84rem;
      margin-bottom: 14px;
      line-height: 1.65;
      font-weight: 600;
    }
    .status-note.show { display: block; }
    .pane { display: none; }
    .pane.show { display: block; }
    .done-box { text-align: center; padding: 12px 4px; }
    .done-icon {
      width: 58px;
      height: 58px;
      border-radius: 50%;
      background: var(--ok-bg);
      color: var(--ok);
      border: 2px solid #b6e3ce;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 1.7rem;
      margin-bottom: 12px;
    }
    .expired-icon {
      width: 56px;
      height: 56px;
      border-radius: 50%;
      background: var(--err-bg);
      color: var(--err);
      border: 2px solid #f6bcc4;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      font-size: 1.5rem;
      font-weight: 800;
      margin-bottom: 12px;
    }
    .done-actions { margin-top: 18px; }
    .done-actions .btn-link { width: 100%; }
    .foot {
      text-align: center;
      margin-top: 16px;
      font-size: 0.8rem;
      color: var(--faint);
      display: flex;
      flex-wrap: wrap;
      align-items: center;
      justify-content: center;
      gap: 4px;
    }
    .foot a {
      color: var(--navy);
      text-decoration: underline;
      text-underline-offset: 4px;
      display: inline-flex;
      align-items: center;
      justify-content: center;
      min-height: 44px;
      padding: 0 10px;
      border-radius: 8px;
      font-weight: 600;
    }
    .foot a:hover { background: var(--gold-soft); color: var(--gold-dark); }
  </style>
</head>
<body data-token="${safeToken}">
  <div class="shell">
    <div class="brand">
      <div class="brand-badge">سامانه امن گروه مالی نفیس</div>
      <h1>درخواست تسهیلات نفیس وام</h1>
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
      <div id="statusBox" class="status-note" role="status" aria-live="polite"></div>

      <!-- Expired / Invalid Token State -->
      <div class="pane" id="paneExpired">
        <div class="done-box">
          <div class="expired-icon" aria-hidden="true">!</div>
          <h2>لینک در دسترس نیست</h2>
          <p class="hint" id="expiredMsg">مهلت این لینک به پایان رسیده یا معتبر نیست. لطفاً در گفتگو دوباره «درخواست تسهیلات» را بزنید.</p>
        </div>
      </div>

      <!-- Step 1: Mobile -->
      <div class="pane show" id="pane1">
        <form id="formStep1" novalidate>
          <h2>مرحله ۱ از ۴: شماره موبایل</h2>
          <p class="hint">شماره موبایلی که به نام خودتان است وارد کنید تا کد اعتبارسنجی برایتان ارسال شود.</p>
          <div class="field">
            <label for="mobileInput">شماره موبایل</label>
            <input id="mobileInput" type="tel" inputmode="numeric" autocomplete="tel" placeholder="۰۹۱۲۳۴۵۶۷۸۹" maxlength="14" />
          </div>
          <div class="actions">
            <button class="btn-primary" id="btnStep1" type="submit">بعدی ←</button>
          </div>
        </form>
      </div>

      <!-- Step 2: National ID & Jalali Birth Date -->
      <div class="pane" id="pane2">
        <form id="formStep2" novalidate>
          <h2>مرحله ۲ از ۴: کد ملی و تاریخ تولد</h2>
          <p class="hint">کد ملی ۱۰ رقمی و تاریخ تولد شمسی خود را وارد کنید تا کد تأیید اعتبارسنجی برایتان پیامک شود.</p>
          <div class="field">
            <label for="nidInput">کد ملی (۱۰ رقم)</label>
            <input id="nidInput" type="text" inputmode="numeric" placeholder="۰۰۱۲۳۴۵۶۷۸" maxlength="10" />
          </div>
          <div class="field">
            <label for="birthInput">تاریخ تولد شمسی (سال/ماه/روز)</label>
            <input id="birthInput" type="text" inputmode="numeric" placeholder="۱۳۷۰/۰۵/۱۴" maxlength="10" />
          </div>
          <div class="actions">
            <button class="btn-ghost" id="btnBack1" type="button">→ قبلی</button>
            <button class="btn-primary" id="btnStep2" type="submit">ارسال کد اعتبارسنجی ←</button>
          </div>
        </form>
      </div>

      <!-- Step 3: OTP -->
      <div class="pane" id="pane3">
        <form id="formStep3" novalidate>
          <h2>مرحله ۳ از ۴: کد تأیید اعتبارسنجی</h2>
          <p class="hint" id="otpHint">کد پیامک‌شده به شماره موبایل شما را وارد کنید.</p>
          <div class="field">
            <label for="otpInput">کد تأیید پیامکی</label>
            <input id="otpInput" class="otp-input" type="text" inputmode="numeric" autocomplete="one-time-code" placeholder="۱۲۳۴۵۶" maxlength="8" />
          </div>
          <div class="resend-row">
            <button class="btn-resend" id="btnResend" type="button" disabled>ارسال دوباره کد تا ۶۰ ثانیه دیگر</button>
          </div>
          <div class="actions">
            <button class="btn-ghost" id="btnBack2" type="button">→ قبلی</button>
            <button class="btn-primary" id="btnStep3" type="submit">تأیید و ادامه ←</button>
          </div>
        </form>
      </div>

      <!-- Step 4: Done -->
      <div class="pane" id="pane4">
        <div class="done-box">
          <div class="done-icon" aria-hidden="true">✓</div>
          <h2>احراز هویت و اعتبارسنجی با موفقیت انجام شد</h2>
          <p class="hint" id="doneText">اطلاعات شما ثبت شد. می‌توانید همین الان به گفتگوی خود برگردید تا ادامهٔ مراحل را دنبال کنید.</p>
          <div class="done-actions">
            <a id="returnChatBtn" class="btn-primary btn-link" href="https://nafisvam.com" rel="noopener noreferrer">بازگشت به گفتگو</a>
          </div>
        </div>
      </div>
    </div>

    <div class="foot">
      <span>شرکت بهینه فام نفیس (گروه مالی نفیس)</span>
      <span aria-hidden="true">•</span>
      <a href="/privacy-policy">حریم خصوصی</a>
    </div>
  </div>

  <script>${META_KYC_CLIENT_JS}</script>
</body>
</html>`;
}
