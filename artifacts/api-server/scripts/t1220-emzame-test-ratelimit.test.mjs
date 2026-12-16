import assert from "node:assert/strict";
import { build } from "esbuild";
import { mkdtemp, rm } from "node:fs/promises";
import path from "node:path"; import os from "node:os";
import { pathToFileURL } from "node:url";
const temp = await mkdtemp(path.join(os.tmpdir(), "t1220-rl-"));
try {
  await build({ entryPoints: ["./src/lib/emzame-login-test.ts"], outfile: path.join(temp, "t.mjs"), bundle: true, platform: "node", format: "esm", banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url); const __dirname = '/tmp'; const __filename = '/tmp/x.js';" } });
  const f = await import(pathToFileURL(path.join(temp, "t.mjs")));
  let t = 1_000_000;
  assert.equal(f.emzameTestRateLimit(1, t), 0);
  assert.equal(f.emzameTestRateLimit(1, t + 5_000), 5, "1 per 10s");
  assert.equal(f.emzameTestRateLimit(2, t + 5_000), 0, "limit is per admin");
  let n = 1;
  for (let i = 1; i < f.EMZAME_TEST_HOURLY_CAP; i++) { t += 11_000; assert.equal(f.emzameTestRateLimit(1, t), 0); n++; }
  t += 11_000;
  const w = f.emzameTestRateLimit(1, t);
  assert.ok(w > 0, "hourly cap blocks test " + (n + 1));
  assert.equal(f.emzameTestRateLimit(1, 1_000_000 + 60 * 60_000 + 1), 0, "allowed again after the hour");
  console.log("t1220 rate limit unit: ok (10s interval, per admin, hourly cap " + f.EMZAME_TEST_HOURLY_CAP + ")");
  process.exit(0);
} finally { await rm(temp, { recursive: true, force: true }); }
process.exit(process.exitCode ?? 0);
