/** Unit tests for contact-sync remaining-time copy. Honors the daily cap. Never hits live. */
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { etaText } from "../src/features/social-hub/contact-sync-eta.ts";

let failed = 0;
function ok(name, fn) {
  try { fn(); console.log("ok", name); }
  catch (e) { failed += 1; console.error("FAIL", name, e?.message || e); }
}

const cap = { dailyCap: 500, importedToday: 0 };
const rate = [10, 45]; // batch, intervalS

ok("remaining 0 is تمام شده", () => {
  assert.equal(etaText(0, ...rate, cap), "تمام شده");
  assert.equal(etaText(-1, ...rate), "تمام شده");
});

ok("uncapped 1330 numbers is still ۱ ساعت و ۴۰ دقیقه (the old bug, without a cap)", () => {
  assert.equal(etaText(1330, ...rate), "۱ ساعت و ۴۰ دقیقه مانده");
  assert.equal(etaText(1330, ...rate, { prefix: "حدود ", suffix: " طول می‌کشد" }), "حدود ۱ ساعت و ۴۰ دقیقه طول می‌کشد");
});

ok("uncapped 2292 numbers is ۲ ساعت و ۵۳ دقیقه", () => {
  assert.equal(etaText(2292, ...rate, { prefix: "حدود ", suffix: " طول می‌کشد" }), "حدود ۲ ساعت و ۵۳ دقیقه طول می‌کشد");
});

ok("1330 at 500/day is about 3 days, not 1 hour 40 minutes", () => {
  assert.equal(
    etaText(1330, ...rate, cap),
    "حدود ۳ روز؛ امروز تا ۵۰۰ شماره و بقیه از فردا خودکار ادامه پیدا می‌کنه",
  );
});

ok("2292 at 500/day is about 5 days, in both confirm and progress wording", () => {
  const expected = "حدود ۵ روز؛ امروز تا ۵۰۰ شماره و بقیه از فردا خودکار ادامه پیدا می‌کنه";
  assert.equal(etaText(2292, ...rate, cap), expected);
  assert.equal(etaText(2292, ...rate, { prefix: "حدود ", suffix: " طول می‌کشد", ...cap }), expected);
});

ok("today's already-used count shrinks today's room and can add a day", () => {
  // 1330 left, 5 already today → 495 today + 500 + 335 = 3 days
  assert.equal(
    etaText(1330, ...rate, { dailyCap: 500, importedToday: 5 }),
    "حدود ۳ روز؛ امروز تا ۴۹۵ شماره و بقیه از فردا خودکار ادامه پیدا می‌کنه",
  );
  // 1330 left, 200 already today → 300 today + 500 + 500 + 30 = 4 days
  assert.equal(
    etaText(1330, ...rate, { dailyCap: 500, importedToday: 200 }),
    "حدود ۴ روز؛ امروز تا ۳۰۰ شماره و بقیه از فردا خودکار ادامه پیدا می‌کنه",
  );
});

ok("when today's cap is already full, work starts tomorrow", () => {
  assert.equal(
    etaText(1330, ...rate, { dailyCap: 500, importedToday: 500 }),
    "حدود ۳ روز؛ سقف امروز پر شده و بقیه از فردا خودکار ادامه پیدا می‌کنه",
  );
  assert.equal(
    etaText(200, ...rate, { dailyCap: 500, importedToday: 500 }),
    "حدود ۱ روز؛ سقف امروز پر شده و بقیه از فردا خودکار ادامه پیدا می‌کنه",
  );
});

ok("work that fits in today's remaining room stays a duration, not days", () => {
  assert.equal(etaText(20, ...rate, cap), "۲ دقیقه مانده");
  assert.equal(etaText(8, ...rate, { prefix: "حدود ", suffix: " طول می‌کشد", ...cap }), "حدود کمتر از ۱ دقیقه طول می‌کشد");
  // 500 left, nothing used today → finishes today: 50 batches * 45s = 37.5 min → 38
  assert.equal(etaText(500, ...rate, cap), "۳۸ دقیقه مانده");
  // 100 left, 400 already today → still fits
  assert.equal(etaText(100, ...rate, { dailyCap: 500, importedToday: 400 }), "۸ دقیقه مانده");
});

ok("501 numbers needs 2 days; explicit daily cap of 0 is called out", () => {
  assert.equal(
    etaText(501, ...rate, cap),
    "حدود ۲ روز؛ امروز تا ۵۰۰ شماره و بقیه از فردا خودکار ادامه پیدا می‌کنه",
  );
  assert.equal(etaText(100, ...rate, { dailyCap: 0, importedToday: 0 }), "سقف روزانه صفر است");
});

const src = readFileSync(new URL("../src/features/social-hub/ContactSyncWizard.tsx", import.meta.url), "utf8");
ok("wizard confirm and progress pass dailyCap and importedToday into etaText", () => {
  assert.match(src, /import \{ etaText \} from '\.\/contact-sync-eta'/);
  assert.match(src, /etaText\(c\.remaining, s\.batchSize, s\.intervalS, \{ prefix: 'حدود ', suffix: ' طول می‌کشد', dailyCap: s\.dailyCap, importedToday: c\.importedToday \}\)/);
  assert.match(src, /etaText\(c\.remaining, s\.batchSize, s\.intervalS, \{ dailyCap: s\.dailyCap, importedToday: c\.importedToday \}\)/);
});
ok("needs-review «وصل به این پرونده» buttons are outlined (sec), not filled (pri)", () => {
  assert.match(src, /className="sh-btn sec pick"/);
  assert.doesNotMatch(src, /className="sh-btn pri pick"/);
});

const team = src.slice(src.indexOf("function TeamLookupView"));
ok("t1063 sales-manager team view uses the SAME etaText helper (79d56f2) with the FULL remaining count, daily cap 500, today's count", () => {
  assert.ok(team.length > 100, "TeamLookupView not found");
  assert.match(team, /etaText\(c\.remaining, st\.settings\.batchSize, st\.settings\.intervalS, \{ dailyCap: st\.settings\.dailyCap, importedToday: c\.importedToday \}\)/);
  assert.doesNotMatch(team, /Math\.min\(c\.remaining/, "remaining must not be clamped to one batch (that gave «کمتر از ۱ دقیقه مانده»)");
});
ok("t1063 sales-manager ETA for 2282 remaining at 500/day, 0 done today = about 5 days (same as super-admin)", () => {
  const expected = "حدود ۵ روز؛ امروز تا ۵۰۰ شماره و بقیه از فردا خودکار ادامه پیدا می‌کنه";
  assert.equal(etaText(2282, ...rate, cap), expected);
  assert.equal(etaText(2282, ...rate, { dailyCap: 500, importedToday: 0 }), etaText(2282, ...rate, cap));
  assert.notEqual(etaText(2282, ...rate, cap), etaText(Math.min(2282, 10), ...rate, cap));
  assert.equal(etaText(Math.min(2282, 10), ...rate, cap), "کمتر از ۱ دقیقه مانده");
});
ok("t1063 not-connected: status chip is just «وصل نیست»; «سوپرادمین باید وصل کند» only in the paragraph", () => {
  assert.match(team, /data-testid="sh-cs-account">\{connected \? 'حساب بله وصل است' : 'وصل نیست'\}/);
  assert.equal((team.match(/سوپرادمین باید وصل کند/g) || []).length, 1);
});

if (failed) { console.error("\nFAILED", failed); process.exit(1); }
console.log("\nALL OK");
