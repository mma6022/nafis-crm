/* t1105: the Bale inbox empty list explains itself (search / status chip / expert / tags / stars persist between visits).
   node --experimental-strip-types scripts/t1105-inbox-empty-hint-fixture.mjs */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { emptyHint, filterLabel } from "../src/features/bale-bot/empty-hint.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "src", "features", "bale-bot");
const src = (f) => readFileSync(join(root, f), "utf8");
let n = 0; const ok = (name, fn) => { fn(); n++; console.log("  ok ", name); };
const base = { q: "", filter: "all", expert: "", tagsActive: false, star: "", contactFeature: true };

ok("nothing narrowing: not «narrowed» (the genuinely-empty inbox keeps the plain message)", () => {
  const h = emptyHint(base); assert.equal(h.narrowed, false); assert.deepEqual(h.parts, []); assert.equal(h.searchInAll, 0);
});
ok("the reported screen: search «فرامرز» + «در انتظار شماره» + all experts", () => {
  const h = emptyHint({ ...base, q: " فرامرز ", filter: "pending", search: { all: 1, unread: 0, pending: 0 } });
  assert.equal(h.narrowed, true); assert.deepEqual(h.parts, ["جستجوی «فرامرز»", "وضعیت «در انتظار شماره»"]); assert.equal(h.searchInAll, 1);
});
ok("«unlinked» is the same chip when contact feature is on; named «وصل‌نشده به مشتری» when it is off", () => {
  assert.equal(filterLabel("unlinked", true), "در انتظار شماره"); assert.equal(filterLabel("pending", true), "در انتظار شماره");
  assert.equal(filterLabel("unlinked", false), "وصل‌نشده به مشتری"); assert.equal(filterLabel("unread", true), "خوانده‌نشده"); assert.equal(filterLabel("all", true), null);
});
ok("«show in all» is offered only when a status chip hides matches (not for a search that finds nothing anywhere, not with chip=all)", () => {
  assert.equal(emptyHint({ ...base, q: "x", filter: "unread", search: { all: 0, unread: 0, pending: 0 } }).searchInAll, 0);
  assert.equal(emptyHint({ ...base, q: "x", filter: "all", search: { all: 3, unread: 0, pending: 0 } }).searchInAll, 0);
  assert.equal(emptyHint({ ...base, q: "", filter: "unread", search: { all: 3, unread: 0, pending: 0 } }).searchInAll, 0);
  assert.equal(emptyHint({ ...base, q: "x", filter: "unread" }).searchInAll, 0); // older server: no counts.search → no claim
});
ok("expert / tags / stars are named too; an unknown expert name falls back", () => {
  const h = emptyHint({ ...base, expert: 8, expertName: "کاظمی", tagsActive: true, star: "0" });
  assert.deepEqual(h.parts, ["کارشناس «کاظمی»", "فیلتر برچسب", "فیلتر ستاره"]);
  assert.deepEqual(emptyHint({ ...base, expert: 9 }).parts, ["کارشناس «انتخاب‌شده»"]);
});
ok("wiring: ListPane renders EmptyList (not the bare message); the clear button resets q, chip, expert, tags and star; counts.search typed", () => {
  const ui = src("BaleBotInbox.tsx");
  assert.match(ui, /<EmptyList data=\{data\} q=\{q\} filter=\{filter\} expert=\{expert\} tagFilter=\{tagFilter\} star=\{bw\.star\}/);
  assert.doesNotMatch(ui, /: <div className="lempty"><b>گفتگویی پیدا نشد<\/b><\/div>\}/);
  assert.match(ui, /onClear=\{\(\) => \{ setQ\(''\); setFilter\('all'\); setExpert\(''\); setTagFilter\(\{ ids: \[\], none: false, mode: 'any' \}\); bw\.setStar\(''\); \}\}/);
  assert.match(ui, /data-testid="bb-empty-all"/); assert.match(ui, /data-testid="bb-empty-clear"/);
  assert.match(src("api.ts"), /search\?: \{ all: number; unread: number; pending: number \}/);
});

const uiSrc = src("BaleBotInbox.tsx");
ok("r2 wording: «فیلترهای فعال: ….» without the counters sentence; «پاک کردن فیلترها»; «نمایش N مورد در همه‌ی گفتگوها» with the real count", () => {
  assert.match(uiSrc, /className="leh-why">فیلترهای فعال: \{h\.parts\.join\('، '\)\}\.<\/span>/);
  assert.doesNotMatch(uiSrc, /شمارنده‌ها کل گفتگوها را نشان می‌دهند/);
  assert.match(uiSrc, /data-testid="bb-empty-clear">پاک کردن فیلترها<\/button>/);
  assert.match(uiSrc, /data-testid="bb-empty-all">نمایش \{fa\(h\.searchInAll\)\} مورد در همه‌ی گفتگوها<\/button>/);
});
ok("r2: the repeated «گفتگوهای بله» above the list column is removed (only «ربات‌ها» stays); the top-bar title and the subtitle are untouched", () => {
  assert.doesNotMatch(uiSrc, /<h2>گفتگوهای بله<\/h2>/);
  assert.match(uiSrc, /href="\/bale-bot\/admin"><I n="shield" \/>ربات‌ها<\/Link>/);
});
ok("r2: the chip row brings the active status chip into view horizontally (manual scrollLeft on the row, no scrollIntoView → no vertical page scroll)", () => {
  const lh = readFileSync(join(root, "..", "bale-fullheight", "ListHead.tsx"), "utf8");
  const i = lh.indexOf("export function ChipRow"); const body = lh.slice(i, lh.indexOf("export function Stars", i));
  assert.match(body, /querySelector<HTMLElement>\('\.bfh-chip\.on\[role="radio"\]'\)/);
  assert.match(body, /el\.scrollLeft \+= d/);
  assert.doesNotMatch(body, /\.scrollIntoView\(/);
});
ok("r2: desktop glass shell — columns have no dock-clearance margin (≥1024 only); 390 title may wrap instead of ellipsis", () => {
  const fh = readFileSync(join(root, "..", "bale-fullheight", "bale-fullheight.css"), "utf8");
  assert.match(fh, /@media \(min-width:1024px\)\{\s*\.app-shell\.glass-ui \.bbt\.bw-on\.bw-fh \.bx\{align-items:stretch\}/);
  assert.match(fh, /\.app-shell\.glass-ui \.bbt\.bw-on\.bw-fh \.bx>\.lst\.pane\{margin-bottom:0;height:100%\}/);
  assert.match(src("bale-bot.css"), /body:has\(\.bbt\.bw-fh\) \.topbar h1\{white-space:normal/);
});
console.log(`t1105-inbox-empty-hint: ${n} passed, 0 failed`);
