#!/usr/bin/env node
/** t1038: page-wide «مزاحم نشو» bars/offsets are gone; silent queue + in-panel DND stay. Source/CSS only. */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const src = (...p) => readFileSync(join(root, "src", ...p), "utf8");
const fail = (m) => { console.error("FAIL", m); process.exit(1); };
const ok = (m) => { console.log("ok", m); };

const dock = src("features/assistant/AssistantDock.tsx");
const shell = src("components/CrmShell.tsx");
const baleUi = src("features/bale-bot/ui.tsx");
const asCss = src("features/assistant/assistant.css");
const ssCss = src("features/sales-shell/sales-shell.css");
const hist = src("features/history/history.css");
const car = src("features/daily-plan/carousel.css");
const rmm = src("features/reminder-must/reminder-must.css");
const ts = src("features/team-sales/team-sales.css");

for (const [name, t] of [
  ["AssistantDock", dock],
  ["CrmShell", shell],
  ["bale ui", baleUi],
]) {
  if (/assistant-dnd-bar|assistant-dnd-card|ss-dndchip|nas-dndbar|nas-dndc|className="ss-dnd"/.test(t)) {
    fail(`${name} still renders a page-wide DND bar/chip/card`);
  }
}
if (/function DndBar|مزاحم نشو تا این فرم باز است/.test(baleUi)) fail("Bale forms still render an in-flow «مزاحم نشو» bar");
if (!/data-testid="button-as-dnd"/.test(dock)) fail("in-panel DND bell (button-as-dnd) is missing");
if (!/className="cban dnd"/.test(dock)) fail("in-panel DND banner is missing");
if (!/overlayRef\.current \|\| typingInField\(\)/.test(dock) || !/queueRef\.current\.set/.test(dock)) {
  fail("silent queue-while-form-open behaviour is missing");
}
ok("visible bars gone; in-panel DND and silent queue kept");

for (const [name, t] of [
  ["assistant.css", asCss],
  ["sales-shell.css", ssCss],
  ["history.css", hist],
  ["carousel.css", car],
  ["reminder-must.css", rmm],
  ["team-sales.css", ts],
]) {
  if (/nas-dnd-on/.test(t)) fail(`${name} still has html.nas-dnd-on 44px offsets`);
  if (/nas-dndbar|\.ss-dndchip|\.ss-dnd\b/.test(t)) fail(`${name} still styles a page-wide DND bar`);
}
ok("CSS offsets and bar styles removed");

console.log("t1038-no-dnd-fixture ok");
