// t1042 v2 (Armita review): static checks on «آمار بازدید سایت» + a headless render of the bar scale helper.
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const dir = path.join(root, "src/features/site-analytics");
const tsx = fs.readFileSync(path.join(dir, "SiteAnalyticsPage.tsx"), "utf8");
const css = fs.readFileSync(path.join(dir, "site-analytics.css"), "utf8");
let pass = 0; const ok = (n) => { pass++; console.log("ok", n); };

// 1. thousands separator: faNum uses U+066C; no Latin comma grouping anywhere in the feature
assert.ok(tsx.includes('g, "\u066c")'), "faNum groups with U+066C");
assert.ok(!tsx.split("\n").some((ln) => !/rgba?\(/.test(ln) && /[\u06f0-\u06f9],[\u06f0-\u06f9]/.test(ln)), "no literal Latin comma between Persian digits");
assert.ok(!/toLocaleString\((["'])en/.test(tsx), "no en-US number formatting");
ok("thousands separator is «٬» U+066C");

// 2. no in-page title/subtitle; live chip + site line share the row above the range chips
const board = tsx.slice(tsx.indexOf("function Board("));
assert.ok(!/<h1/.test(board), "no in-page h1 in the board");
const top = board.indexOf('data-testid="sa-toprow"');
assert.ok(top > 0 && top < board.indexOf('className="nvsa-chips"'), "top row sits above the range chips");
assert.ok(board.indexOf('data-testid="sa-siteline"', top) < board.indexOf('data-testid="sa-livepill"', top), "site line first (right in RTL), live chip after");
assert.match(board, /nafisvam\.com · همه‌ی صفحه‌ها، کلیک‌ها و منبع بازدید · ساعت‌ها به وقت تهران/);
ok("title removed; site line + live chip above filters");

// 3. bars: plot area separate from labels, height = value / nice axis max, axis guide lines
assert.match(tsx, /<div className="plot"><i style=\{\{ height: `\$\{\(v \/ top\) \* 100\}%` \}\}/);
assert.match(tsx, /className="nvsa-grid"/);
assert.match(css, /\.nvsa-bars \.plot \{ flex: 1 1 auto;/);
assert.ok(!/\.nvsa-bars \.b i \{[^}]*height/.test(css));
const m = tsx.match(/export function niceMax[\s\S]*?\n}\n/);
assert.ok(m, "niceMax present");
const nice = new Function(`${m[0].replace("export ", "").replace(/\(v: number\): number/, "(v)")}; return niceMax;`)();
assert.equal(nice(128), 200); assert.equal(nice(7), 10); assert.equal(nice(151), 200); assert.equal(nice(0), 1); assert.equal(nice(1000), 1000);
ok("bar heights proportional to a nice axis maximum, with guide lines");

// 4. bottom clearance for floating buttons (desktop + mobile)
assert.match(css, /html\.nvsa-page \.app-shell \.nvsa \{ padding-bottom: 240px; \}/);
assert.ok(!/app-shell:not\(\.ssv2\) \.nvsa \{ padding-bottom/.test(css));
ok("bottom padding clears floating bots / «گزارش خطا» in every shell");

// optional: RTL arrow, mobile range chips wrap
assert.match(tsx, /className="arw" aria-hidden="true">←</);
assert.ok(!tsx.includes("→ {e.target"));
assert.match(css, /\.nvsa \.nvsa-chips \{ flex-wrap: wrap; overflow: visible;/);
ok("RTL «←» link arrow; range chips wrap at 390");

// v2.1: bar labels never clipped by the plot; phone top-bar title is one line with an ellipsis (scoped to this page)
assert.match(css, /\.nvsa-bars \.lb \{[^}]*overflow: visible;/);
assert.match(css, /html\.nvsa-page \.topbar > div:first-child h1 \{ white-space: nowrap; overflow: hidden; text-overflow: ellipsis;/);
assert.match(css, /html\.nvsa-page \.topbar \{ flex-wrap: wrap;/);
ok("bar labels not clipped; phone title single-line + ellipsis");

console.log(`t1042 site-analytics UI: ${pass} checks passed`);
