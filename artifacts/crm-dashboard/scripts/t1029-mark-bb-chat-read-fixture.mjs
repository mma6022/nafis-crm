/* t1029: opening/replying marks the list row read immediately (shared unread → white background).
   node --experimental-strip-types scripts/t1029-mark-bb-chat-read-fixture.mjs */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { bbChatsMarkedRead } from "../src/features/bale-bot/mark-bb-chat-read.ts";

const root = dirname(fileURLToPath(import.meta.url));
const inbox = readFileSync(join(root, "../src/features/bale-bot/BaleBotInbox.tsx"), "utf8");
const route = readFileSync(join(root, "../../api-server/src/routes/bale-bot.ts"), "utf8");
let n = 0; const ok = (name, fn) => { fn(); n++; console.log("  ok ", name); };

const list = {
  counts: { all: 2, unread: 2, unlinked: 0, tags: { byTag: { 7: 1 }, unreadByTag: { 7: 1 }, untagged: 1, untaggedUnread: 1 } },
  chats: [
    { id: 11, unread: 3, name: "الف", tags: [{ id: 7, label: "تگ", color: "#000" }] },
    { id: 12, unread: 1, name: "ب", tags: [] },
  ],
  experts: [],
};

ok("marks the opened row read and drops list + tag unread counts", () => {
  const a = bbChatsMarkedRead(list, 11);
  assert.equal(a.chats[0].unread, 0);
  assert.equal(a.chats[1].unread, 1);
  assert.equal(a.counts.unread, 1);
  assert.equal(a.counts.tags.unreadByTag[7], 0);
  assert.equal(a.counts.tags.untaggedUnread, 1);
});

ok("untagged row decrements untaggedUnread; already-read is a no-op", () => {
  const b = bbChatsMarkedRead(list, 12);
  assert.equal(b.chats[1].unread, 0);
  assert.equal(b.counts.unread, 1);
  assert.equal(b.counts.tags.untaggedUnread, 0);
  const read = { ...list, chats: list.chats.map((c) => ({ ...c, unread: 0 })), counts: { ...list.counts, unread: 0 } };
  assert.equal(bbChatsMarkedRead(read, 11), read);
  assert.equal(bbChatsMarkedRead(undefined, 11), undefined);
});

ok("inbox opens and sends call markBbChatReadLocal immediately", () => {
  assert.match(inbox, /markBbChatReadLocal/);
  assert.match(inbox, /useEffect\(\(\) => \{ if \(sel != null\) markBbChatReadLocal\(qc, sel\); \}, \[sel, qc\]\)/);
  assert.match(inbox, /if \(!edit\) markBbChatReadLocal\(qc, chat\.id\)/);
});

ok("API: any viewer who can open the chat clears shared unread; a reply does too; inbound still increments", () => {
  assert.doesNotMatch(route, /c\.owner_id === u\.id && c\.unread/);
  assert.match(route, /t1029: anyone who can open the chat/);
  // t1068: one open conversation may span several bot rows of the same person (merged=1); every unread part is cleared for everyone.
  assert.match(route, /if \(unreadIds\.length\) executeChanges\(`UPDATE bale_bot_chats SET unread=0 WHERE id IN/);
  assert.match(route, /chatView\(\{ \.\.\.c, unread: 0 \}, u\)/);
  assert.match(route, /last_out=1, unread=0/);
  const inbound = readFileSync(join(root, "../../api-server/src/lib/bale-bot.ts"), "utf8");
  assert.match(inbound, /SET unread=unread\+1/);
});

console.log(`t1029-mark-bb-chat-read: ${n} passed`);
