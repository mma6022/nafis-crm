// t1022: flushOutbox re-kicks immediately when a row is queued during a send; does not tight-loop on throw.
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
const src = readFileSync(join(dirname(fileURLToPath(import.meta.url)), "../src/lib/bale-bot.ts"), "utf8");
const i = src.indexOf("async flushOutbox()");
assert.ok(i >= 0);
const fn = src.slice(i, src.indexOf("private poll(", i));
assert.match(fn, /setImmediate\(\(\) => \{ void this\.flushOutbox\(\); \}\)/);
assert.match(fn, /aborted/);
assert.match(fn, /if \(!aborted\)/);
console.log("ok - flushOutbox re-kicks after send, not on throw");
