/* t1192: Bale inbox list - a chat that is read (opened) under «خوانده‌نشده» leaves that list at once; in «همه» a chat that gets a new message
   (incoming in the open thread, or a reply just sent) moves to its place by last-message time at once. The filter still persists (t1017 / FSD-41),
   the row still turns white / the counters still drop at once (t1029 / FSD-47).
   node --experimental-strip-types scripts/t1192-inbox-read-order-fixture.mjs */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { QueryClient } from "@tanstack/react-query";
import {
  bbChatsBumped, bbChatsMarkedRead, bumpBbChatLocal, dropJustReadFromUnread, markBbChatReadLocal, markBbChatUnreadLocal, resetBbChatReadNotes,
} from "../src/features/bale-bot/mark-bb-chat-read.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
const inbox = readFileSync(join(root, "features/bale-bot/BaleBotInbox.tsx"), "utf8");
const css = readFileSync(join(root, "features/glass-ui/expert-dock.css"), "utf8");
const css2 = readFileSync(join(root, "features/bale-bot/inbox-t1170.css"), "utf8");
let n = 0; const ok = (name, fn) => { fn(); n++; console.log("  ok ", name); };

const row = (id, lastAt, unread = 0, extra = {}) => ({ id, name: "c" + id, unread, lastAt, lastPreview: "p" + id, lastOut: false, tags: [], ...extra });
const mk = (chats) => ({ counts: { all: chats.length, unread: chats.filter((c) => c.unread > 0).length, unlinked: 0 }, chats, experts: [] });
const ids = (d) => d.chats.map((c) => c.id);
const T = (m) => "2026-12-14T10:" + String(m).padStart(2, "0") + ":00Z";

function setup() {
  resetBbChatReadNotes();
  const qc = new QueryClient();
  const all = mk([row(1, T(50), 2), row(2, T(40), 1), row(3, T(30)), row(4, T(20), 3)]);
  qc.setQueryData(["bb-chats", "filter=all"], all);
  qc.setQueryData(["bb-chats", "filter=unread"], mk(all.chats.filter((c) => c.unread > 0)));
  qc.setQueryData(["bale-bot-me"], { unread: 3 });
  return qc;
}
const unreadView = (qc) => { const d = qc.getQueryData(["bb-chats", "filter=unread"]); return { ...d, chats: dropJustReadFromUnread(d.chats) }; };

ok("opening an unread chat under «خوانده‌نشده» removes the row at once and drops the counter", () => {
  const qc = setup();
  assert.deepEqual(ids(unreadView(qc)), [1, 2, 4]);
  markBbChatReadLocal(qc, 2);
  assert.deepEqual(ids(unreadView(qc)), [1, 4]);
  assert.equal(qc.getQueryData(["bb-chats", "filter=unread"]).counts.unread, 2);
  assert.equal(qc.getQueryData(["bale-bot-me"]).unread, 2);
});

ok("a poll answer that was already in flight (still lists the chat as unread) does not bring it back", () => {
  const qc = setup();
  markBbChatReadLocal(qc, 2);
  const stale = mk([row(1, T(50), 2), row(2, T(40), 1), row(4, T(20), 3)]); // fetched before the server marked it read
  qc.setQueryData(["bb-chats", "filter=unread"], stale);
  assert.deepEqual(ids(unreadView(qc)), [1, 4]);
});

ok("«همه»: the same chat stays in place, only white (t1029 / FSD-47 behaviour kept)", () => {
  const qc = setup();
  markBbChatReadLocal(qc, 2);
  const a = qc.getQueryData(["bb-chats", "filter=all"]);
  assert.deepEqual(ids(a), [1, 2, 3, 4]);
  assert.equal(a.chats[1].unread, 0);
  assert.equal(a.counts.unread, 2);
  assert.equal(bbChatsMarkedRead(a, 2), a); // idempotent
});

ok("a newer message brings the chat back to the unread list; «علامت خوانده‌نشده» too", () => {
  const qc = setup();
  markBbChatReadLocal(qc, 2);
  const d = qc.getQueryData(["bb-chats", "filter=unread"]);
  qc.setQueryData(["bb-chats", "filter=unread"], mk([row(2, T(55), 1), ...d.chats]));
  assert.ok(ids(unreadView(qc)).includes(2));
  const qc2 = setup(); markBbChatReadLocal(qc2, 4);
  qc2.setQueryData(["bb-chats", "filter=unread"], mk([row(4, T(20), 0, { markedUnread: true })]));
  assert.deepEqual(ids(unreadView(qc2)), [4]);
  const qc3 = setup(); markBbChatReadLocal(qc3, 1); markBbChatUnreadLocal(qc3, 1, true);
  qc3.setQueryData(["bb-chats", "filter=unread"], mk([row(1, T(50), 0, { markedUnread: true })]));
  assert.deepEqual(ids(unreadView(qc3)), [1]);
});

ok("«همه»: a chat with a new message moves to the top by last-message time, preview and direction updated", () => {
  const qc = setup();
  bumpBbChatLocal(qc, 3, { lastAt: T(59), lastPreview: "سلام", lastOut: true });
  const a = qc.getQueryData(["bb-chats", "filter=all"]);
  assert.deepEqual(ids(a), [3, 1, 2, 4]);
  assert.equal(a.chats[0].lastPreview, "سلام"); assert.equal(a.chats[0].lastOut, true);
});

ok("a bump lands in the right middle position, never moves a row back, and is a no-op for unknown ids", () => {
  const a = mk([row(1, T(50)), row(2, T(40)), row(3, T(30)), row(4, T(20))]);
  assert.deepEqual(ids(bbChatsBumped(a, 4, { lastAt: T(45) })), [1, 4, 2, 3]);
  assert.equal(bbChatsBumped(a, 1, { lastAt: T(10) }), a);
  assert.equal(bbChatsBumped(a, 99, { lastAt: T(59) }), a);
  assert.equal(bbChatsBumped(undefined, 1, { lastAt: T(59) }), undefined);
});

ok("workspace stars: a bump stays inside its star level", () => {
  const a = mk([row(1, T(10), 0, { stars: 3 }), row(2, T(50), 0, { stars: 1 }), row(3, T(40), 0, { stars: 1 }), row(4, T(5), 0, { stars: 0 })]);
  assert.deepEqual(ids(bbChatsBumped(a, 3, { lastAt: T(59) })), [1, 3, 2, 4]);
  assert.deepEqual(ids(bbChatsBumped(a, 4, { lastAt: T(59) })), [1, 2, 3, 4].slice(0, 3).concat([4]));
});

ok("an incoming message in the open (already read) chat does not put it back in the unread list", () => {
  const qc = setup();
  markBbChatReadLocal(qc, 2);
  bumpBbChatLocal(qc, 2, { lastAt: T(58), lastPreview: "x", lastOut: false });
  const d = qc.getQueryData(["bb-chats", "filter=unread"]);
  qc.setQueryData(["bb-chats", "filter=unread"], mk([row(2, T(58), 0), ...d.chats.filter((c) => c.id !== 2)]));
  assert.ok(!ids(unreadView(qc)).includes(2));
});

ok("Inbox wiring: no sticky rows, drop on read, bump on poll merge and on send, filter prefs untouched", () => {
  assert.doesNotMatch(inbox, /mergeStickyChats|stickyBag|stickyMap/);
  assert.match(inbox, /dropJustReadFromUnread\(listQ\.data\.chats\)/);
  assert.match(inbox, /useEffect\(\(\) => \{ if \(sel != null\) markBbChatReadLocal\(qc, sel\); \}, \[sel, qc\]\)/);
  assert.match(inbox, /bumpBbChatLocal\(qc, sel,/);
  assert.match(inbox, /bumpBbChatLocal\(qc, chat\.id,/);
  assert.match(inbox, /readInboxPrefs\(\)/); assert.match(inbox, /writeInboxPrefs\(n\)/);
});

ok("layout: the workbench is exempt from the 1240 dock frame; collapsed dock gives the space back", () => {
  assert.match(css, /\.glass-ui\.gl-dock \.app-main > \.bbt\.bw-on \{ max-width: none; margin-inline: 0; \}/);
  assert.match(css, /html\[data-xdock='collapsed'\] \{ --xd-pad-b: 24px; \}/);
  assert.match(css, /html\[data-xdock='collapsed'\] \.bbt\.bw-on \{ --bws-dock-clear: 12px !important; \}/);
  assert.match(css, /html\[data-xdock='collapsed'\] \.dci, html\[data-xdock='collapsed'\] \.dci-page \{ --dci-end-pad: 24px; \}/);
  assert.match(css2, /html\[data-xdock='collapsed'\] \.app-shell\.glass-ui\.gl-dock \.bbt\.bw-on\.bw-fh \.bx>\.pane\{|html\[data-xdock='collapsed'\] \.app-shell\.glass-ui\.gl-dock \.bbt\.bw-on\.bw-fh \.bx>\.lst\.pane\{margin-bottom:0;height:100%\}/);
  assert.match(css, /--xd-pad-b: calc\(var\(--xd-gap\) \+ var\(--xd-h\) \+ 12px\)/); // open state unchanged
});

console.log("t1192 inbox-read-order + layout: " + n + " ok");
