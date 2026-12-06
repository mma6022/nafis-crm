/* t1022: after= poll merges status of existing queued rows; cursor includes in-flight ids.
   node --experimental-strip-types scripts/t1022-merge-bb-chat-after-fixture.mjs */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { bbChatAfterCursor, hasBbChatPending, mergeBbChatAfter } from "../src/features/bale-bot/merge-bb-chat-after.ts";

const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../src/features/bale-bot/BaleBotInbox.tsx"), "utf8");
let n = 0; const ok = (name, fn) => { fn(); n++; console.log("  ok ", name); };

ok("cursor is last id when every row is settled", () => {
  assert.equal(bbChatAfterCursor([{ id: 10, status: "sent" }, { id: 11, status: "sent" }]), 11);
  assert.equal(bbChatAfterCursor([]), null);
});

ok("cursor drops to pending id-1 so after= returns the same row once it is sent or failed", () => {
  const msgs = [{ id: 10, status: "sent" }, { id: 11, status: "sending" }];
  assert.equal(bbChatAfterCursor(msgs), 10);
  assert.equal(hasBbChatPending(msgs), true);
  assert.equal(hasBbChatPending([{ id: 11, status: "sent" }]), false);
  assert.equal(bbChatAfterCursor([{ id: 11, status: "wait" }]), 10);
});

ok("merge updates status of a queued row and appends new ids", () => {
  const old = { chat: { id: 1, unread: 0 }, messages: [{ id: 10, status: "sent" }, { id: 11, status: "sending" }], hasMore: true };
  const d = { chat: { id: 1, unread: 0 }, messages: [{ id: 11, status: "sent" }, { id: 12, status: "in", text: "hi" }], hasMore: false };
  const m = mergeBbChatAfter(old, d);
  assert.equal(m.hasMore, true); // keep the loaded older page
  assert.deepEqual(m.messages.map((x) => [x.id, x.status]), [[10, "sent"], [11, "sent"], [12, "in"]]);
});

ok("inbox after= poll uses the cursor helper and merge (load-older may still prepend unseen ids)", () => {
  assert.match(src, /bbChatAfterCursor/);
  assert.match(src, /mergeBbChatAfter/);
  const i = src.indexOf("t1022:");
  const j = src.indexOf("const refresh");
  assert.ok(i >= 0 && j > i, "t1022 poll block");
  const poll = src.slice(i, j);
  assert.match(poll, /mergeBbChatAfter/);
  assert.match(poll, /hasBbChatPending/);
  assert.doesNotMatch(poll, /!seen\.has\(m\.id\)/);
});

console.log(`t1022-merge-bb-chat-after: ${n} passed`);
