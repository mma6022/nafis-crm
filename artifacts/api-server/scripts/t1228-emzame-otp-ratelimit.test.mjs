import assert from "node:assert/strict";
import { build } from "esbuild";
import { mkdtemp, rm, copyFile } from "node:fs/promises";
import path from "node:path"; import os from "node:os";
import { pathToFileURL } from "node:url";
// t1228: SMS-code request limit — 1 per 60s per user, 10 per hour per user.
const temp = await mkdtemp(path.join(process.cwd(), ".t1228-rl-"));
try {
  await copyFile(process.env.T1213_MASKED_DB || "/workspace/t861/masked.db", path.join(temp, "crm.db"));
  process.env.CRM_DATABASE_PATH = path.join(temp, "crm.db");
  await build({ entryPoints: ["./src/lib/emzame-otp.ts"], outfile: path.join(temp, "t.mjs"), bundle: true, platform: "node", format: "esm", external: ["pino", "pino-pretty", "thread-stream", "pino-http"], banner: { js: "import { createRequire } from 'node:module'; const require = createRequire(import.meta.url); const __dirname = '/tmp'; const __filename = '/tmp/x.js';" } });
  const f = await import(pathToFileURL(path.join(temp, "t.mjs")));
  let t = 5_000_000;
  assert.equal(f.emzameOtpRateLimit(1, t), 0);
  assert.equal(f.emzameOtpRateLimit(1, t + 10_000), 50, "1 per 60s");
  assert.equal(f.emzameOtpRateLimit(2, t + 10_000), 0, "per user");
  for (let i = 1; i < f.EMZAME_OTP_HOURLY_CAP; i++) { t += 61_000; assert.equal(f.emzameOtpRateLimit(1, t), 0, "request " + (i + 1)); }
  t += 61_000;
  assert.ok(f.emzameOtpRateLimit(1, t) > 0, "11th request in the hour is blocked");
  assert.equal(f.emzameOtpRateLimit(1, 5_000_000 + 60 * 60_000 + 1), 0, "allowed again after the hour");
  assert.equal(f.jwtExpMs("x." + Buffer.from(JSON.stringify({ exp: 1700000000 })).toString("base64url") + ".y"), 1700000000000);
  assert.ok(f.looksLikeOtpRequired("OTP_SHULD_BE_ENGLISH_DIGIT") && f.looksLikeOtpRequired(undefined, "رمز یکبار مصرف را به انگلیسی وارد کنید") && !f.looksLikeOtpRequired("REQUIRED_MOBILE", "وارد کردن موبایل اجباری است"));
  console.log("t1228 otp rate limit unit: ok (60s interval, per user, hourly cap " + f.EMZAME_OTP_HOURLY_CAP + ", jwt exp, OTP detection)");
} finally { await rm(temp, { recursive: true, force: true }); }
process.exit(0);
