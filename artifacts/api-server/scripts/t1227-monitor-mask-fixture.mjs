// t1227 r2 security check: every admin secret / credential / OTP input in the dashboard must be type=password
// or carry .mon-mask / data-mon-mask, and the vendored rrweb must route every input value through maskInputFn
// with the element, so masked values never enter the relayed stream. Source-level; no DB, no network.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const SRC = fs.existsSync(path.resolve(here, "../../crm-dashboard/src")) ? path.resolve(here, "../../crm-dashboard/src") : path.resolve(process.cwd(), "../crm-dashboard/src"); // bundled fixture runs from a temp dir
const read = (rel) => fs.readFileSync(path.join(SRC, rel), "utf8");
let passed = 0;
const ok = (name, fn) => { fn(); passed++; console.log("ok -", name); };

const FIELDS = [
  ["components/contracts/EmzameLoginMobileSetting.tsx", "input-emzame-login-", "کارت ورود امضامی: کد ملی / رمز / موبایل"],
  ["pages/BaleSettings.tsx", 'id="bale-code"', "کد ورود بله (OTP)"],
  ["pages/BaleSettings.tsx", 'id="bale-pass"', "رمز دومرحله‌ای بله"],
  ["features/bale/BaleTestPanel.tsx", 'className="ltr', "پنل تست بله: کد ورود / رمز / شماره (قابل نمایش)"],
  ["features/sales-manager-console/sections/Bale.tsx", 'data-testid="sab-secret"', "مدیریت تیم: توکن ربات / کلید OpenAI (فیلد CSS-masked)"],
  ["features/sales-manager-console/sections/BotsEdit.tsx", "inp mask", "ویرایش ربات: توکن ربات (فیلد CSS-masked)"],
  ["pages/ManychatConnectionForm.tsx", 'data-testid="input-manychat-token"', "توکن ManyChat"],
  ["pages/ManychatConnectionForm.tsx", 'data-testid="input-manychat-bridge"', "کلید ارتباط ManyChat با CRM (قابل نمایش)"],
  ["features/social-hub/Bots.tsx", "کلید سفیر", "کلید سفیر"],
  ["features/social-hub/Bots.tsx", "کلید اتصال", "کلید اتصال ربات شبکه‌های اجتماعی"],
  ["features/social-bots/PlatformBots.tsx", "کلید اتصال", "کلید اتصال پلتفرم"],
  ["features/social-hub/ContactSyncWizard.tsx", "data-testid={testId}", "همگام‌سازی مخاطبین بله: شماره / کد ورود / رمز"],
  ["features/customer-bale/CustomerBotKbAdmin.tsx", 'id="shared-tok"', "توکن ربات نفیس وام"],
  ["features/customer-bale/CustomerBotKbAdmin.tsx", "id={`k-", "کلیدهای AI پایگاه دانش"],
  ["features/bale-bot/BaleBotAdmin.tsx", 'id="tk"', "توکن ربات بله"],
  ["features/smart-filing/SmartFilingJob.tsx", 'data-testid="sf-code-input"', "کد ثبت هوشمند (OTP)"],
  ["features/smart-filing/SmartFilingJobs.tsx", "رمز عبور", "رمز پنل ثبت هوشمند"],
  ["features/attendance/AttendancePages.tsx", 'data-testid="att-comm-key"', "رمز ارتباط دستگاه حضور و غیاب"],
  ["pages/Phone.tsx", 'data-testid="voip-test-password"', "رمز داخلی تلفن (VoIP)"],
  ["features/team-sales/InstantCreditCheck.tsx", 'id="cvO"', "کد تأیید اعتبارسنجی"],
  ["pages/CustomerDetail.tsx", 'id="credit-otp"', "رمز یک‌بارمصرف اعتبارسنجی (پرونده مشتری)"],
  ["components/loan-applications/CreateWizard.tsx", 'id="wz-credit-otp"', "کد تأیید اعتبارسنجی (ویزارد)"],
  ["customer-portal/Portal.tsx", 'id="credit-otp"', "کد تأیید اعتبارسنجی (پورتال مشتری)"],
  ["customer-portal/CustomerLogin.tsx", "input-customer-otp", "کد ورود پیامکی پورتال مشتری"],
  ["features/glass-auth/controller.ts", "b.className = 'ob num", "کد ورود پیامکی (ورود شیشه‌ای)"],
  ["pages/Login.tsx", 'autoComplete="current-password"', "رمز ورود کارکنان"],
  ["features/glass-auth/GlassAuth.tsx", 'data-ga="pass"', "رمز ورود (ورود شیشه‌ای)"],
  ["pages/Users.tsx", 'id="user-password"', "رمز کاربر جدید"],
  ["pages/Users.tsx", 'id="user-password-edit"', "رمز جدید کاربر"],
  ["pages/Users.tsx", 'id="user-password-confirm"', "تکرار رمز کاربر"],
  ["components/CrmShell.tsx", 'id="profile-password"', "رمز جدید پروفایل"],
  ["components/CrmShell.tsx", 'id="profile-confirm-password"', "تکرار رمز پروفایل"],
];

function elementAround(src, marker) {
  const at = src.indexOf(marker);
  if (at < 0) return null;
  const labelLike = marker.startsWith("کلید") || marker === "رمز عبور";
  if (labelLike) {
    const next = src.indexOf("<input", at);
    if (next < 0) return null;
    const end = src.indexOf(">", next);
    return src.slice(next, end + 1);
  }
  let start = src.lastIndexOf("<input", at);
  const ce = src.lastIndexOf("createElement('input')", at);
  if (ce >= 0 && at - ce < 400 && ce > start) {
    const end = src.indexOf("otp.appendChild", ce);
    return src.slice(ce, end > 0 ? end : ce + 400);
  }
  if (start < 0) return null;
  const end = src.indexOf(">", Math.max(at, start));
  return src.slice(start, end + 1);
}

function isProtected(el) {
  const pwd = /password/.test((el.match(/\btype=(\{[^}]*\}|"[^"]*"|'[^']*')/) || [])[1] || "");
  const masked = /\bmon-mask\b/.test(el) || /data-mon-mask/.test(el);
  return { pwd, masked, ok: pwd || masked };
}

const report = [];
for (const [file, marker, desc] of FIELDS) {
  ok("masked or password: " + desc + " (" + file + ")", () => {
    const src = read(file);
    const el = elementAround(src, marker);
    assert.ok(el, "input not found for marker " + marker + " in " + file);
    const r = isProtected(el);
    report.push({ desc, file, how: r.masked ? "mon-mask" : r.pwd ? "type=password" : "NONE" });
    assert.ok(r.ok, desc + " is neither type=password nor .mon-mask/data-mon-mask:\n" + el);
  });
}

const walk = (d, out = []) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walk(p, out); else if (/\.tsx?$/.test(e.name)) out.push(p); } return out; };

ok("inputs that can be revealed as text (password <-> text toggle) carry mon-mask", () => {
  const bad = [];
  for (const f of walk(SRC)) {
    const s = fs.readFileSync(f, "utf8");
    for (const m of s.matchAll(/<input\b[\s\S]*?>/g)) {
      const tag = m[0];
      if (/type=\{[^}]*'text'[^}]*'password'[^}]*\}/.test(tag) && !/mon-mask|data-mon-mask/.test(tag)) bad.push(path.relative(SRC, f));
    }
  }
  assert.deepEqual(bad, []);
});

ok("every one-time-code input is password or mon-mask", () => {
  const bad = [];
  for (const f of walk(SRC)) {
    const s = fs.readFileSync(f, "utf8");
    for (const m of s.matchAll(/<input\b[\s\S]*?>/g)) {
      const tag = m[0];
      if (/one-time-code/.test(tag) && !/mon-mask|data-mon-mask|password/.test(tag)) bad.push(path.relative(SRC, f));
    }
    if (/autocomplete = i === 0 \? 'one-time-code'/.test(s) && !/mon-mask/.test(s)) bad.push(path.relative(SRC, f));
  }
  assert.deepEqual(bad, []);
});

ok("CSS-masked secret inputs (-webkit-text-security) carry mon-mask, since CSS masking does not hide the value from rrweb", () => {
  const bad = [];
  for (const f of walk(SRC)) {
    if (!/\.tsx$/.test(f)) continue;
    const s = fs.readFileSync(f, "utf8");
    for (const m of s.matchAll(/<input\b[\s\S]*?>/g)) {
      const tag = m[0];
      if (/c\('inp mask'\)|inp mask/.test(tag) && !/mon-mask|data-mon-mask/.test(tag)) bad.push(path.relative(SRC, f));
    }
  }
  assert.deepEqual(bad, []);
});

ok("vendored rrweb passes the element to maskInputFn for snapshots and input events", () => {
  const rr = read("features/user-monitoring/vendor/rrweb.js");
  assert.ok(rr.includes("a&&t.el?s=a(s,t.el)"), "mask helper patched");
  assert.ok(rr.includes("maskInputFn:l,el:t}"), "snapshot passes element");
  assert.ok(rr.includes("maskInputFn:i,el:f}"), "input observer passes element");
  assert.ok(!rr.includes("(s[f.tagName.toLowerCase()]||s[g])&&(E=et("), "input observer no longer limited to password types");
});

const mask = await import("../../crm-dashboard/src/features/user-monitoring/mask.ts");
ok("maskInputFn fails closed without an element and masks .mon-mask / data-mon-mask / password", () => {
  const fn = mask.buildRecordMaskOptions().maskInputFn;
  assert.notEqual(fn("SECRET", undefined), "SECRET");
  const el = (o) => ({ getAttribute: (n) => (n === "class" ? o.className ?? null : n === "data-mon-mask" ? o.dm ?? null : n === "type" ? o.type ?? null : null), hasAttribute: (n) => n === "data-mon-mask" && o.dm !== undefined, classList: { contains: (c) => String(o.className ?? "").split(/\s+/).includes(c) }, ...o });
  assert.ok(!fn("SECRET", el({ type: "text", className: "inp mask mon-mask" })).includes("SECRET"));
  assert.notEqual(fn("SECRET", el({ type: "text", dm: "" })), "SECRET");
  assert.ok(!fn("SECRET", el({ type: "password" })).includes("SECRET"));
  assert.equal(fn("hello", el({ type: "text", name: "subject" })), "hello");
});

console.log("\nmasked fields:");
for (const r of report) console.log("  - " + r.desc + " → " + r.how);
console.log("\nT1227 MASK OK — " + passed + " checks passed");
