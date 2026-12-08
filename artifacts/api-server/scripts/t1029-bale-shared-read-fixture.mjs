/**
 * t1029: shared Bale inbox read-state. Opening or replying as any viewer who can see the chat
 * clears bale_bot_chats.unread for everyone; a later inbound increments it again.
 * Usage: node scripts/t1029-bale-shared-read-fixture.mjs
 * Throwaway DB only. No Bale network calls, no live database.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const route = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../src/routes/bale-bot.ts"), "utf8");
let passed = 0;
const ok = (n, fn) => { fn(); passed++; console.log("ok -", n); };

ok("GET /chats/:id no longer clears unread only for the bot owner", () => {
  assert.doesNotMatch(route, /c\.owner_id === u\.id && c\.unread/);
  assert.doesNotMatch(route, /unread: c\.owner_id === u\.id \? 0 : c\.unread/);
  // t1068: the opened conversation can span several bot rows of one person (merged=1); every unread part is cleared, for everyone.
  assert.match(route, /const unreadIds = parts\.filter\(r => r\.unread\)\.map\(r => r\.id\);\s*if \(unreadIds\.length\) executeChanges\(`UPDATE bale_bot_chats SET unread=0 WHERE id IN/);
  assert.match(route, /chatView\(\{ \.\.\.c, unread: 0 \}, u\)/);
});

ok("queueOut sets unread=0 on a reply", () => {
  const i = route.indexOf("const queueOut");
  const fn = route.slice(i, route.indexOf("r.post(\"/bale-bot/chats/:id/messages\"", i));
  assert.match(fn, /last_out=1, unread=0/);
});

ok("mark-read still goes through chatFor (viewer must be allowed to see the chat)", () => {
  const i = route.indexOf("r.get(\"/bale-bot/chats/:id\"");
  const fn = route.slice(i, route.indexOf("const writable", i));
  assert.match(fn, /chatFor\(u,/);
  assert.match(fn, /unread=0/);
});

console.log(`t1029-bale-shared-read: ${passed} passed, 0 failed`);
