// t1139: Bale customer bot «اعتبارسنجی» (step 2 of 7) — masked mobile must read left-to-right «۰۹۲۳***۷۶۹» in RTL text.
// Pure text test: no DB, no network, no Bale / SMS sends.
import assert from "node:assert/strict";
import { ltrNumber, stripBidiMarks, LRM } from "../src/lib/ltr-number.ts";
import { CB_TEXTS, faDigits } from "../src/lib/customer-bale.ts";

const failures = [];
const check = (name, fn) => { try { fn(); console.log("  ok ", name); } catch (e) { failures.push(name); console.error("  FAIL", name, e?.message ?? e); } };
const cps = (s) => [...s].map((c) => "U+" + c.codePointAt(0).toString(16).toUpperCase().padStart(4, "0")).join(" ");

const MASKED_LATIN = "0923***769";
const MASKED_FA = faDigits(MASKED_LATIN); // «۰۹۲۳***۷۶۹» as stored in bale_bot_messages (cbQueueText applies faDigits)

console.log("\n== t1139 ltrNumber ==\n");

check("LRM is U+200E", () => { assert.equal(LRM.codePointAt(0), 0x200e); });

check("ltrNumber wraps once: U+200E … U+200E, exact codepoints", () => {
  const out = ltrNumber(MASKED_FA);
  assert.equal(cps(out), "U+200E U+06F0 U+06F9 U+06F2 U+06F3 U+002A U+002A U+002A U+06F7 U+06F6 U+06F9 U+200E");
});

check("ltrNumber is idempotent (never double-wraps)", () => {
  const once = ltrNumber(MASKED_FA);
  assert.equal(ltrNumber(once), once);
  assert.equal(ltrNumber(ltrNumber(once)), once);
  assert.equal([...once].filter((c) => c === LRM).length, 2);
});

check("ltrNumber tolerates a half-wrapped value", () => {
  assert.equal(ltrNumber(LRM + MASKED_FA), LRM + MASKED_FA + LRM);
  assert.equal(ltrNumber(MASKED_FA + LRM), LRM + MASKED_FA + LRM);
});

check("ltrNumber on empty stays empty", () => { assert.equal(ltrNumber(""), ""); assert.equal(ltrNumber(null), ""); });

console.log("\n== t1139 step-2 bot texts (as queued: faDigits applied) ==\n");

const wrappedFa = LRM + MASKED_FA + LRM;
const cases = [
  ["creditConsentTo (consent screen extra)", CB_TEXTS.creditConsentTo(MASKED_LATIN), "کد به شماره‌ی " + wrappedFa + " پیامک می‌شود."],
  ["creditOtpTo (OTP sent / resent extra)", CB_TEXTS.creditOtpTo(MASKED_LATIN), "کد به شماره‌ی " + wrappedFa + " فرستاده شد."],
  ["creditMismatch (Shahkar mismatch)", CB_TEXTS.creditMismatch(MASKED_LATIN), "کد ملی با شماره‌ی موبایل " + wrappedFa + " تطابق ندارد"],
];
for (const [name, raw, expectStart] of cases) {
  check(`${name}: masked number wrapped with LRM on both sides`, () => {
    const queued = faDigits(raw); // what cbQueueText stores / sends
    assert.ok(queued.includes(expectStart), `missing wrapped number in: ${cps(queued)}`);
    assert.equal([...queued].filter((c) => c === LRM).length, 2, "exactly two LRM");
    const i = queued.indexOf(MASKED_FA);
    assert.equal(queued[i - 1], LRM); assert.equal(queued[i + MASKED_FA.length], LRM);
  });
}

check("templates are idempotent when handed an already wrapped mask", () => {
  assert.equal(CB_TEXTS.creditConsentTo(ltrNumber(MASKED_LATIN)), CB_TEXTS.creditConsentTo(MASKED_LATIN));
});

check("masked national ID with asterisks can use the same helper", () => {
  const nid = "******1234";
  assert.equal(cps(ltrNumber(nid)), "U+200E U+002A U+002A U+002A U+002A U+002A U+002A U+0031 U+0032 U+0033 U+0034 U+200E");
});

console.log("\n== t1139 inbound: bidi marks never break OTP / mobile parsing ==\n");

check("stripBidiMarks removes LRM/RLM/isolates but keeps ZWNJ", () => {
  assert.equal(stripBidiMarks(LRM + "1234" + LRM), "1234");
  assert.equal(stripBidiMarks("\u2066۱۲۳۴\u2069\u200f"), "۱۲۳۴");
  assert.equal(stripBidiMarks("شماره‌ی"), "شماره‌ی");
});

check("OTP typed with pasted LRM still passes the digits-only check", () => {
  const t = stripBidiMarks(LRM + "۱۲۳۴۵" + LRM).trim();
  const code = t.replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d))).replace(/\s+/g, "");
  assert.match(code, /^\d{4,8}$/);
});

console.log(failures.length ? `\nFAILED: ${failures.length}\n - ${failures.join("\n - ")}` : "\nALL PASS");
process.exitCode = failures.length ? 1 : 0;
