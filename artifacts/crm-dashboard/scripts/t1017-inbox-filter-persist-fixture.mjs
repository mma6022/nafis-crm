/* t1017: Bale inbox filters persist across chat open / back, and a just-read chat stays in the unread list.
   node --experimental-strip-types scripts/t1017-inbox-filter-persist-fixture.mjs */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import {
  DEFAULT_PREFS, INBOX_PREFS_KEY, inboxPath, mergeStickyChats, prefsSearch, readInboxPrefs, stickyBag, writeInboxPrefs,
} from "../src/features/bale-bot/inbox-prefs.ts";

const root = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
const src = (p) => readFileSync(join(root, p), "utf8");
let n = 0; const ok = (name, fn) => { fn(); n++; console.log("  ok ", name); };

function memStore(init = {}) {
  const m = new Map(Object.entries(init));
  return {
    getItem: (k) => (m.has(k) ? m.get(k) : null),
    setItem: (k, v) => { m.set(k, String(v)); },
    data: m,
  };
}

ok("defaults when URL and storage are empty", () => {
  assert.deepEqual(readInboxPrefs("", memStore()), DEFAULT_PREFS);
});

ok("URL wins over sessionStorage", () => {
  const st = memStore({ [INBOX_PREFS_KEY]: JSON.stringify({ filter: "unread", q: "foo", expert: 8, star: "3", tags: { ids: [1], none: false, mode: "any" } }) });
  const p = readInboxPrefs("?filter=pending&q=bar", st);
  assert.equal(p.filter, "pending");
  assert.equal(p.q, "bar");
  assert.equal(p.expert, 8); // not in URL, falls back to storage
  assert.equal(p.star, "3");
});

ok("sessionStorage is used when the URL has no filter params", () => {
  const st = memStore({ [INBOX_PREFS_KEY]: JSON.stringify({ filter: "unread", q: "کاظم", expert: 8, star: "", tags: { ids: [4, 5], none: false, mode: "all" } }) });
  const p = readInboxPrefs("", st);
  assert.equal(p.filter, "unread");
  assert.equal(p.q, "کاظم");
  assert.equal(p.expert, 8);
  assert.deepEqual(p.tags, { ids: [4, 5], none: false, mode: "all" });
});

ok("tag_ids=none and tag_mode from the URL", () => {
  const p = readInboxPrefs("?tag_ids=none", memStore());
  assert.deepEqual(p.tags, { ids: [], none: true, mode: "any" });
  const p2 = readInboxPrefs("?tag_ids=1,2,9&tag_mode=all", memStore());
  assert.deepEqual(p2.tags, { ids: [1, 2, 9], none: false, mode: "all" });
});

ok("prefsSearch omits defaults and keeps bws", () => {
  assert.equal(prefsSearch(DEFAULT_PREFS, "bws=plans"), "bws=plans");
  assert.equal(prefsSearch({ ...DEFAULT_PREFS, filter: "unread" }, "bws=plans"), "bws=plans&filter=unread");
  const s = prefsSearch({ ...DEFAULT_PREFS, filter: "unread", q: "  x  ", expert: 2, star: "0", tags: { ids: [7], none: false, mode: "all" } });
  const u = new URLSearchParams(s);
  assert.equal(u.get("filter"), "unread");
  assert.equal(u.get("q"), "x");
  assert.equal(u.get("expert"), "2");
  assert.equal(u.get("star"), "0");
  assert.equal(u.get("tag_ids"), "7");
  assert.equal(u.get("tag_mode"), "all");
});

ok("inboxPath keeps the filter on both the list and a chat URL", () => {
  const prefs = { ...DEFAULT_PREFS, filter: "unread", q: "a" };
  assert.equal(inboxPath(null, prefs, ""), "/bale-bot?filter=unread&q=a");
  assert.equal(inboxPath(57, prefs, "bws=plans"), "/bale-bot/57?bws=plans&filter=unread&q=a");
});

ok("writeInboxPrefs stores JSON and replace()s the URL only on /bale-bot, not admin", () => {
  const st = memStore();
  const calls = [];
  const loc = { path: "/bale-bot/12", search: "", replace: (h) => calls.push(h) };
  writeInboxPrefs({ ...DEFAULT_PREFS, filter: "unread" }, st, loc);
  assert.equal(JSON.parse(st.getItem(INBOX_PREFS_KEY)).filter, "unread");
  assert.deepEqual(calls, ["/bale-bot/12?filter=unread"]);
  const admin = { path: "/bale-bot/admin", search: "", replace: (h) => calls.push(h) };
  writeInboxPrefs({ ...DEFAULT_PREFS, filter: "unread" }, st, admin);
  assert.equal(calls.length, 1);
});


ok("stickyBag keeps rows across remounts until the filter key changes", () => {
  const a = stickyBag("unread");
  a.set(57, { id: 57, unread: 0 });
  assert.equal(stickyBag("unread").get(57).id, 57);
  const b = stickyBag("all");
  assert.equal(b.size, 0);
  assert.equal(stickyBag("unread").size, 0); // new key clears
});
ok("mergeStickyChats keeps a just-read chat in the unread list and prefers the live row", () => {
  const a = { id: 1, lastAt: "2026-12-05T10:00:00Z", unread: 0, name: "read" };
  const b = { id: 2, lastAt: "2026-12-05T11:00:00Z", unread: 3, name: "still" };
  const live = [b];
  const sticky = [a, { id: 2, lastAt: "2026-12-05T11:00:00Z", unread: 4, name: "stale" }];
  const merged = mergeStickyChats(live, sticky);
  assert.deepEqual(merged.map((c) => c.id), [2, 1]);
  assert.equal(merged[0].unread, 3); // live wins
  assert.equal(merged[1].unread, 0);
  assert.equal(mergeStickyChats(live, []), live); // same reference when nothing to add
});

const inbox = src("features/bale-bot/BaleBotInbox.tsx");
const app = src("App.tsx");
ok("Inbox reads prefs on mount, writes on change, and navigates through inboxPath", () => {
  assert.match(inbox, /readInboxPrefs\(\)/);
  assert.match(inbox, /writeInboxPrefs\(n\)/);
  assert.match(inbox, /nav\(inboxPath\(c\.id\)\)/);
  assert.match(inbox, /nav\(inboxPath\(null, prefs\)\)/);
  // t1192: a just-read chat now LEAVES the unread list at once (the filter itself still persists) - see t1192-inbox-read-order-fixture.mjs
  assert.doesNotMatch(inbox, /mergeStickyChats|stickyBag/);
  assert.match(inbox, /dropJustReadFromUnread/);
  assert.match(inbox, /filter !== 'unread'/);
  assert.doesNotMatch(inbox, /useState<'all' \| 'unread' \| 'unlinked' \| 'pending'>\('all'\)/);
});
ok("a single optional /bale-bot/:id? route owns the inbox so opening a chat does not remount it", () => {
  assert.match(app, /path="\/bale-bot\/:id\?"/);
  assert.doesNotMatch(app, /path="\/bale-bot\/:id"><BaleBotInbox/);
  assert.match(app, /path="\/bale-bot\/admin"/); // more-specific admin route stays first
});

console.log(`t1017 inbox-filter-persist: ${n} ok`);
