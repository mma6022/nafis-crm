/** t1068: list stays mounted across chat clicks (page key), «علامت خوانده‌نشده» list patches, merged rows, composer never wipes newer typing. Pure / source checks; no network. */
import { strict as assert } from "node:assert";
import { readFileSync } from "node:fs";
import { pageKey } from "../src/lib/page-key.ts";
import { bbChatsMarkedRead, bbChatsMarkedUnread } from "../src/features/bale-bot/mark-bb-chat-read.ts";

let n = 0; const ok = (name, fn) => { fn(); n++; console.log("  ok ", name); };
const src = (p) => readFileSync(new URL(p, import.meta.url), "utf8");

ok("page key: /bale-bot and /bale-bot/<id> are one page (no remount, no scroll reset); others unchanged", () => {
  assert.equal(pageKey("/bale-bot"), "/bale-bot"); assert.equal(pageKey("/bale-bot/57"), "/bale-bot"); assert.equal(pageKey("/bale-bot/57/"), "/bale-bot");
  assert.equal(pageKey("/bale-bot/admin"), "/bale-bot/admin"); assert.equal(pageKey("/customers/5"), "/customers/5");
  const shell = src("../src/components/CrmShell.tsx");
  assert.doesNotMatch(shell, /DiagnosticPageBoundary key=\{location\}/);
  assert.equal((shell.match(/DiagnosticPageBoundary key=\{pageKey\(location\)\}/g) || []).length, 3);
  assert.match(shell, /\}, \[pageKey\(location\)\]\);/);
});

const list = () => ({ counts: { all: 3, unread: 1, unlinked: 0 }, experts: [], chats: [
  { id: 1, unread: 2, markedUnread: false, bots: [{ id: 1, label: "a", unread: 2, lastAt: null }, { id: 9, label: "b", unread: 0, lastAt: null }] },
  { id: 2, unread: 0 }, { id: 3, unread: 0 } ] });

ok("mark unread: blue-dot flag on, counted once; unmark reverses; already-unread rows are not double counted", () => {
  let d = bbChatsMarkedUnread(list(), 2, true); assert.equal(d.chats[1].markedUnread, true); assert.equal(d.counts.unread, 2);
  d = bbChatsMarkedUnread(d, 2, false); assert.equal(d.chats[1].markedUnread, false); assert.equal(d.counts.unread, 1);
  d = bbChatsMarkedUnread(list(), 1, true); assert.equal(d.counts.unread, 1);
});
ok("shared mark: carries who set it (name for the tooltip); clearing drops it", () => {
  const l = bbChatsMarkedUnread(list(), 1, true, "کاظمی"); const r = l.chats.find((c) => c.id === 1);
  assert.equal(r.markedUnread, true); assert.equal(r.markedBy, "کاظمی");
  const off = bbChatsMarkedUnread(l, 1, false); assert.equal(off.chats.find((c) => c.id === 1).markedBy, null);
  const ib = src("../src/features/bale-bot/BaleBotInbox.tsx"); assert.match(ib, /علامت خوانده‌نشده\$\{c\.markedBy \? ` توسط \$\{c\.markedBy\}`/);
});

ok("merged entry: opening any of its bot rows clears the entry (unread + mark)", () => {
  const d = bbChatsMarkedRead(bbChatsMarkedUnread(list(), 1, true), 9);
  assert.equal(d.chats[0].unread, 0); assert.equal(d.chats[0].markedUnread, false); assert.equal(d.counts.unread, 0);
});
ok("composer: text leaves the box when «ارسال» is pressed, never after the send completes", () => {
  const inbox = src("../src/features/bale-bot/BaleBotInbox.tsx");
  const i = inbox.indexOf("const send = async () => {"); const fn = inbox.slice(i, inbox.indexOf("const startRec", i));
  assert.match(fn, /const sentText = text; const sentFile = file;\s*if \(!edit\) \{ setText\(''\); setFile\(null\); clear\(\); \}/);
  assert.doesNotMatch(fn.slice(fn.indexOf("try {")), /setText\(''\)/, "no unconditional wipe after the await");
  assert.match(fn, /body: \{ text: sentText,/);
});
ok("thread + list ask for the merged conversation", () => {
  const inbox = src("../src/features/bale-bot/BaleBotInbox.tsx");
  assert.equal((inbox.match(/\?merged=1/g) || []).length, 3);
});
console.log(`t1068-inbox-keep-scroll-marks: ${n} ok`);
