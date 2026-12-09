/* t1083 glass «ورود یا ثبت‌نام» (flag.crm_glass_ui_v1, OFF by default). Local DB copy only (FIXTURE_DB, read-only + VACUUM INTO).
 * The SMS sender is REPLACED at bundle time by an in-memory stub (no IPPanel, no relay, no network); any non-loopback fetch throws.
 * Checks: flag OFF = 404 + nothing written; identical /otp/request answers; staff never created; dual role; code never in
 * responses or logs; lockout / expiry / cooldown are the portal's own; portal routes unchanged; no mock code in sources. */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import { createRequire } from "node:module";

const realFetch = globalThis.fetch;
globalThis.fetch = (url, init) => {
  const u = new URL(typeof url === "string" ? url : url.url ?? String(url));
  if (u.hostname !== "127.0.0.1") throw new Error(`fixture: blocked network call to ${u.hostname}`);
  return realFetch(url, init);
};
// Capture everything written to stdout/stderr/console during the run, to prove no code is ever logged.
const logged = [];
for (const s of [process.stdout, process.stderr]) { const w = s.write.bind(s); s.write = (c, ...a) => { logged.push(String(c)); return w(c, ...a); }; }
for (const k of ["log", "info", "warn", "error", "debug"]) { const f = console[k].bind(console); console[k] = (...a) => { logged.push(a.map(String).join(" ")); f(...a); }; }

const dir = fs.mkdtempSync(path.join(process.env.FIXTURE_TMP ?? os.tmpdir(), "t1083-"));
const sourceDb = process.env.FIXTURE_DB ?? "/workspace/t861/masked.db";
assert.notEqual(fs.realpathSync(sourceDb), "/var/lib/nafisvam/customers.db", "never the live DB");
const copy = path.join(dir, "t.db");
const { DatabaseSync } = await import("node:sqlite");
const src = new DatabaseSync(sourceDb, { readOnly: true }); src.exec(`VACUUM INTO '${copy}'`); src.close();
process.env.CRM_DATABASE_PATH = copy;
process.env.SESSION_SECRET = "fixture-secret-fixture-secret-123457";
process.env.SMS_DISABLED = "1";
delete process.env.IR_RELAY_SHARED_SECRET;
const require = createRequire(import.meta.url);
const { build } = require("esbuild");
const out = path.join(process.cwd(), `.t1083-fixture-${process.pid}.mjs`);
const smsStub = {
  name: "sms-stub",
  setup(b) {
    b.onResolve({ filter: /customer-portal-sms$/ }, () => ({ path: "sms-stub", namespace: "stub" }));
    b.onLoad({ filter: /.*/, namespace: "stub" }, () => ({
      contents: "export async function sendCustomerPortalOtp(mobile, code) { (globalThis.__t1083Sms ??= []).push({ mobile, code }); if (globalThis.__t1083SmsFail) throw new Error(globalThis.__t1083SmsFail); }",
      loader: "js",
    }));
  },
};
await build({
  stdin: { contents: `export { default as glassAuthRouter } from './src/routes/glass-auth'; export { default as portalAuthRouter } from './src/routes/customer-portal-auth'; export { default as authRouter } from './src/routes/auth'; export * from './src/lib/glass-auth'; export * from './src/lib/portal-otp'; export { execute, queryRow, queryRows } from './src/lib/crm-db'; `, resolveDir: process.cwd(), loader: "ts" },
  bundle: true, platform: "node", format: "esm", outfile: out, external: ["express", "node:*", "pino", "pino-http", "pino-pretty"], logLevel: "error",
  plugins: [smsStub],
  banner: { js: "import {createRequire as __cr} from 'node:module'; const require = __cr(import.meta.url); import {fileURLToPath as __f} from 'node:url'; const __filename=__f(import.meta.url); const __dirname=__filename.slice(0,__filename.lastIndexOf('/'));" },
});
let m; try { m = await import(out); } finally { fs.rmSync(out, { force: true }); }
const { default: express } = await import(require.resolve("express"));
const { default: cookieParser } = await import(require.resolve("cookie-parser"));
const { execute, queryRow, queryRows, GLASS_UI_FLAG, MAX_OTP_ATTEMPTS } = m;
assert.equal(GLASS_UI_FLAG, "flag.crm_glass_ui_v1");

const app = express(); app.use(express.json()); app.use(cookieParser());
app.use("/api/auth/glass", m.glassAuthRouter); app.use("/api/auth", m.authRouter); app.use("/api/customer-portal/auth", m.portalAuthRouter);
const server = app.listen(0); const base = `http://127.0.0.1:${server.address().port}`;
const bodies = []; // every response body text, to prove the code never appears
let ipN = 1; const freshIp = () => `10.83.${Math.floor(ipN / 250)}.${(ipN++ % 250) + 1}`;
async function call(method, p, body, { cookie, ip } = {}) {
  const r = await fetch(`${base}${p}`, { method, headers: { "content-type": "application/json", "x-real-ip": ip ?? freshIp(), ...(cookie ? { cookie } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const text = await r.text(); bodies.push(text + "\n" + JSON.stringify([...r.headers]));
  let json = null; try { json = JSON.parse(text); } catch {}
  const cookies = (r.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).filter((c) => !/=$/.test(c));
  return { status: r.status, json, text, cookies };
}
const setFlag = (v) => v === null ? execute("DELETE FROM call_queue_settings WHERE key=?", [GLASS_UI_FLAG]) : execute("INSERT OR REPLACE INTO call_queue_settings(key,value,updated_at) VALUES(?,?,datetime('now'))", [GLASS_UI_FLAG, v]);
const count = (t, w = "1=1", a = []) => Number(queryRow(`SELECT COUNT(*) AS n FROM ${t} WHERE ${w}`, a).n);
const tableExists = (t) => Boolean(queryRow("SELECT 1 AS x FROM sqlite_master WHERE type='table' AND name=?", [t]));
const sms = () => (globalThis.__t1083Sms ??= []);
const lastCode = (local) => { const plus = "+98" + local.slice(1); const c = [...sms()].reverse().find((s) => s.mobile === plus); assert.ok(c, "stub got an SMS"); return c.code; };
const wrongOf = (c) => String((Number(c) + 1) % 1_000_000).padStart(6, "0");
let n = 0; const ok = (c, msg) => { assert.ok(c, msg); n++; };
const now = new Date().toISOString();
const pid = String(process.pid).padStart(7, "0").slice(-7);
const mob = (k) => `0919${k}${pid}`.slice(0, 11); // fixture-only numbers 0919k…
const STAFF = mob(1), DUAL = mob(2), CUST = mob(3), NEW1 = mob(4), NEW2 = mob(5), INACTIVE = mob(6), LOCK = mob(7), EXP = mob(8);
for (const x of [STAFF, DUAL, CUST, NEW1, NEW2, INACTIVE, LOCK, EXP]) assert.equal(count("customers", "crm_customer_mobile_key(phone)=crm_customer_mobile_key(?)", [x]), 0, "fixture numbers are unused");
const mkUser = (tag, mobile, active = 1) => Number(execute("INSERT INTO users(username,password_hash,full_name,role,active,created_at,mobile) VALUES(?,?,?,?,?,?,?)", [`fx-t1083-${tag}-${process.pid}`, "x", "fx", "salesperson", active, now, mobile]));
const mkCustomer = (mobile) => Number(execute("INSERT INTO customers(name,phone,verification_status,is_urgent,created_at,status) VALUES(?,?,'unverified',0,?,'in_progress')", ["مشتری نمونه", mobile, now]));
const staffId = mkUser("staff", STAFF), dualStaffId = mkUser("dual", DUAL.replace(/^0/, "+98")), inactiveId = mkUser("inactive", INACTIVE, 0);
const dualCustomerId = mkCustomer(DUAL), custId = mkCustomer(CUST);

// ---------------- flag OFF (default) ----------------
setFlag(null);
const chal0 = count("customer_portal_otp_challenges"), sms0 = sms().length;
ok((await call("GET", "/api/auth/glass/status")).json.enabled === false, "OFF → status enabled:false");
for (const v of ["0", "", "true", "on"]) { setFlag(v); ok((await call("GET", "/api/auth/glass/status")).json.enabled === false, `value ${JSON.stringify(v)} is OFF`); }
setFlag(null);
for (const [p, b] of [["/otp/request", { mobile: NEW1 }], ["/otp/verify", { mobile: NEW1, code: "000000" }], ["/signup/complete", { signup_token: "x".repeat(43), first_name: "سارا", last_name: "رضایی" }], ["/customer-panel", { panel_token: "x".repeat(43) }]]) {
  const r = await call("POST", `/api/auth/glass${p}`, b); ok(r.status === 404 && r.cookies.length === 0, `OFF → ${p} 404, no cookie`);
}
ok(count("customer_portal_otp_challenges") === chal0 && sms().length === sms0, "OFF → no challenge written, no SMS");
ok(!tableExists("glass_auth_tokens"), "OFF → glass_auth_tokens not created");

// ---------------- portal routes unchanged (engine moved verbatim) ----------------
{
  const r = await call("POST", "/api/customer-portal/auth/otp/request", { mobile: NEW2 });
  ok(r.status === 202 && r.json.ok === true && r.json.message === "If the mobile number is eligible, a verification code will be sent.", "portal request: same generic 202");
  const bad = await call("POST", "/api/customer-portal/auth/otp/verify", { mobile: NEW2, code: wrongOf(lastCode(NEW2)) });
  ok(bad.status === 401 && bad.json.error === "The mobile or verification code is invalid or expired.", "portal wrong code: same 401");
  const good = await call("POST", "/api/customer-portal/auth/otp/verify", { mobile: NEW2, code: lastCode(NEW2) });
  ok(good.status === 200 && good.json.authenticated === true && good.json.customerId === null && good.cookies.some((c) => c.startsWith("customer_portal_session=")), "portal verify: unchanged (unbound onboarding session)");
  ok((await call("POST", "/api/customer-portal/auth/otp/verify", { mobile: NEW2, code: "12a456" })).status === 400, "portal format check unchanged");
}

// ---------------- flag ON ----------------
setFlag("1");
ok((await call("GET", "/api/auth/glass/status")).json.enabled === true, "ON → status enabled:true");

// same /otp/request answer for staff / dual / customer / new / inactive-staff / invalid / throttled
{
  const answers = [];
  for (const x of [STAFF, DUAL, CUST, NEW1, INACTIVE, "12345", "۰۹۱"]) answers.push(await call("POST", "/api/auth/glass/otp/request", { mobile: x }));
  const ip = freshIp(); answers.push(await call("POST", "/api/auth/glass/otp/request", { mobile: LOCK }, { ip })); answers.push(await call("POST", "/api/auth/glass/otp/request", { mobile: EXP }, { ip })); // 2nd = IP cooldown
  answers.push(await call("POST", "/api/auth/glass/otp/request", { mobile: STAFF })); // mobile cooldown (throttled, no SMS)
  const ref = answers[0];
  const generic = (a) => { const { resend_in, too_many, ...rest } = a.json; return JSON.stringify(rest); };
  ok(answers.every((a) => a.status === ref.status && generic(a) === generic(ref) && a.cookies.length === 0), "identical status+generic body, no cookie, for every kind of number (incl. invalid + throttled)");
  // t1083 r2: resend_in / too_many are always present; a fresh request → 60 s / false for EVERY number (staff, dual, customer, new, inactive, invalid)
  ok(answers.every((a) => typeof a.json.resend_in === "number" && typeof a.json.too_many === "boolean"), "resend_in + too_many present");
  ok(answers.slice(0, 8).every((a) => a.json.resend_in === 60 && a.json.too_many === false), "fresh request: same 60 s countdown, too_many=false, for every kind of number");
  ok(answers[8].json.too_many === true && answers[9].json.too_many === true && answers[8].json.resend_in > 0 && answers[8].json.resend_in <= 60, "cooldown (same IP / same mobile within 60 s) → too_many with the real remaining seconds");
  ok(ref.status === 202 && ref.json.ok === true, "generic 202");
  ok(sms().filter((s) => s.mobile === "+98" + STAFF.slice(1)).length === 1, "cooldown is the portal's: 2nd request within 60s sends nothing");
  ok(!sms().some((s) => s.mobile === "+98" + EXP.slice(1)), "per-IP cooldown is the portal's");
  globalThis.__t1083SmsFail = "sms_delivery_failed";
  const f1 = await call("POST", "/api/auth/glass/otp/request", { mobile: mob(9) }); const f2 = await call("POST", "/api/auth/glass/otp/request", { mobile: mob(0) });
  globalThis.__t1083SmsFail = undefined;
  ok(f1.status === 502 && f1.text === f2.text, "sender failure answers the same for any number");
}

// staff only
{
  const r = await call("POST", "/api/auth/glass/otp/verify", { mobile: STAFF, code: lastCode(STAFF) });
  ok(r.status === 200 && r.json.is_new_user === false && r.json.kind === "staff" && r.json.has_customer_panel === false && !("panel_token" in r.json), "staff → staff session, no customer panel");
  ok(r.cookies.some((c) => c.startsWith("crm_session=")) && !r.cookies.some((c) => c.startsWith("customer_portal_session=")), "staff gets only the staff cookie");
  const s = await call("GET", "/api/auth/session", null, { cookie: r.cookies.join("; ") });
  ok(s.status === 200 && s.json.user.id === staffId && s.json.user.role === "salesperson", "staff session = the registered user with its own role");
  ok((await call("POST", "/api/auth/glass/otp/verify", { mobile: STAFF, code: lastCode(STAFF) })).status === 401, "a code works once");
}

// dual role
{
  const r = await call("POST", "/api/auth/glass/otp/verify", { mobile: DUAL, code: lastCode(DUAL) });
  ok(r.status === 200 && r.json.kind === "staff" && r.json.has_customer_panel === true && typeof r.json.panel_token === "string", "staff+customer → logs in as STAFF with has_customer_panel");
  ok(r.cookies.some((c) => c.startsWith("crm_session=")) && !r.cookies.some((c) => c.startsWith("customer_portal_session=")), "dual: no customer session until the user picks «ورود به پنل مشتری»");
  ok((await call("POST", "/api/auth/glass/customer-panel", { panel_token: r.json.panel_token })).status === 401, "panel switch needs the staff session");
  const otherStaff = await call("POST", "/api/auth/glass/customer-panel", { panel_token: "A".repeat(43) }, { cookie: r.cookies.join("; ") });
  ok(otherStaff.status === 401, "forged panel token refused");
  const p = await call("POST", "/api/auth/glass/customer-panel", { panel_token: r.json.panel_token }, { cookie: r.cookies.join("; ") });
  ok(p.status === 200 && p.cookies.some((c) => c.startsWith("customer_portal_session=")) && !p.cookies.some((c) => c.startsWith("crm_session=")), "switch → separate customer session");
  const row = queryRow("SELECT customer_id FROM customer_portal_sessions ORDER BY rowid DESC LIMIT 1");
  ok(Number(row.customer_id) === dualCustomerId, "customer session is bound to the same verified customer");
  ok((await call("POST", "/api/auth/glass/customer-panel", { panel_token: r.json.panel_token }, { cookie: r.cookies.join("; ") })).status === 401, "panel token is single use");
  ok(queryRow("SELECT role FROM users WHERE id=?", [dualStaffId]).role === "salesperson", "dual: staff role untouched");
}

// customer only
{
  const r = await call("POST", "/api/auth/glass/otp/verify", { mobile: CUST, code: lastCode(CUST) });
  ok(r.status === 200 && r.json.kind === "customer" && r.json.is_new_user === false && r.json.redirect === "/customer", "customer → customer panel");
  ok(r.cookies.some((c) => c.startsWith("customer_portal_session=")) && !r.cookies.some((c) => c.startsWith("crm_session=")), "customer gets only the customer cookie");
}

// new number → signup; staff is never created
{
  const users0 = count("users"), cust0 = count("customers");
  const r = await call("POST", "/api/auth/glass/otp/verify", { mobile: NEW1, code: lastCode(NEW1) });
  ok(r.status === 200 && r.json.is_new_user === true && r.json.authenticated === false && /^[A-Za-z0-9_-]{43}$/.test(r.json.signup_token), "new → is_new_user + signup token");
  ok(r.cookies.length === 0, "new → no session before «تکمیل ثبت‌نام»");
  ok((await call("POST", "/api/auth/glass/signup/complete", { signup_token: r.json.signup_token, first_name: "س", last_name: "رضایی" })).status === 400, "name validation (2+ letters)");
  ok((await call("POST", "/api/auth/glass/signup/complete", { signup_token: r.json.signup_token, first_name: "سارا۱", last_name: "رضایی" })).status === 400, "no digits in names");
  ok((await call("POST", "/api/auth/glass/signup/complete", { signup_token: "B".repeat(43), first_name: "سارا", last_name: "رضایی" })).status === 401, "forged signup token refused");
  const d = await call("POST", "/api/auth/glass/signup/complete", { signup_token: r.json.signup_token, first_name: " سارا ", last_name: "رضایی" });
  ok(d.status === 200 && d.json.kind === "customer" && d.cookies.some((c) => c.startsWith("customer_portal_session=")) && !d.cookies.some((c) => c.startsWith("crm_session=")), "signup → customer session only");
  ok(count("users") === users0, "signup never creates a staff user");
  ok(count("customers") === cust0 + 1, "exactly one customers row");
  const c = queryRow("SELECT * FROM customers WHERE phone=?", [NEW1]);
  ok(c.name === "سارا رضایی" && c.first_name === "سارا" && c.last_name === "رضایی" && c.registration_source === "portal" && c.verification_status === "unverified", "customer row: name, portal registration, unverified (identity still required by the portal)");
  ok((await call("POST", "/api/auth/glass/signup/complete", { signup_token: r.json.signup_token, first_name: "سارا", last_name: "رضایی" })).status === 401, "signup token is single use");
  // the same number again now logs in as the customer
  await call("POST", "/api/auth/glass/otp/request", { mobile: NEW1 }); // cooldown → no new SMS within 60s; age the challenge instead
  execute("UPDATE customer_portal_otp_challenges SET created_at=? WHERE mobile=?", [new Date(Date.now() - 120_000).toISOString(), "+98" + NEW1.slice(1)]);
  await call("POST", "/api/auth/glass/otp/request", { mobile: NEW1 });
  const again = await call("POST", "/api/auth/glass/otp/verify", { mobile: NEW1, code: lastCode(NEW1) });
  ok(again.json.kind === "customer" && again.json.is_new_user === false, "registered number is no longer new");
  // expired signup token
  const t = m.issueGlassToken("signup", "+98" + NEW2.slice(1), null);
  execute("UPDATE glass_auth_tokens SET expires_at=? WHERE consumed_at IS NULL", [new Date(Date.now() - 1000).toISOString()]);
  ok((await call("POST", "/api/auth/glass/signup/complete", { signup_token: t, first_name: "سارا", last_name: "رضایی" })).status === 401, "expired signup token refused");
}

// inactive staff number is NOT staff, and is never re-activated or upgraded
{
  const users0 = count("users");
  const r = await call("POST", "/api/auth/glass/otp/verify", { mobile: INACTIVE, code: lastCode(INACTIVE) });
  ok(r.json.is_new_user === true && !r.cookies.length, "inactive staff → treated as a new customer, no staff session");
  const d = await call("POST", "/api/auth/glass/signup/complete", { signup_token: r.json.signup_token, first_name: "علی", last_name: "کاظمی" });
  ok(d.status === 200 && count("users") === users0 && Number(queryRow("SELECT active FROM users WHERE id=?", [inactiveId]).active) === 0, "no user created or re-activated");
}

// lockout after MAX_OTP_ATTEMPTS, shared with the portal
{
  execute("UPDATE customer_portal_otp_challenges SET created_at=? WHERE mobile=?", [new Date(Date.now() - 120_000).toISOString(), "+98" + LOCK.slice(1)]);
  if (!sms().some((s) => s.mobile === "+98" + LOCK.slice(1))) await call("POST", "/api/auth/glass/otp/request", { mobile: LOCK });
  const code = lastCode(LOCK); const statuses = [];
  for (let i = 0; i < MAX_OTP_ATTEMPTS; i++) statuses.push((await call("POST", "/api/auth/glass/otp/verify", { mobile: LOCK, code: wrongOf(code) })).status);
  ok(MAX_OTP_ATTEMPTS === 5 && statuses.slice(0, 4).every((s) => s === 401) && statuses[4] === 429, `wrong ×5 → 401,401,401,401,429 (${statuses})`);
  const after = await call("POST", "/api/auth/glass/otp/verify", { mobile: LOCK, code });
  ok(after.status === 429 && after.json.locked === true && after.cookies.length === 0, "locked: even the right code is refused");
  ok(after.json.too_many === true && after.json.resend_in === 0, "lockout, cooldown already over → too_many, 0 s (a new code may be requested now)");
  // lockout while still inside the 60 s cooldown → remaining seconds of that cooldown
  execute("UPDATE customer_portal_otp_challenges SET created_at=? WHERE mobile=?", [new Date(Date.now() - 20_000).toISOString(), "+98" + LOCK.slice(1)]);
  const again = await call("POST", "/api/auth/glass/otp/verify", { mobile: LOCK, code: wrongOf(code) });
  ok(again.status === 429 && again.json.too_many === true && again.json.resend_in >= 38 && again.json.resend_in <= 41, `lockout 20 s after the send → ~40 s (${again.json.resend_in})`);
  ok((await call("POST", "/api/customer-portal/auth/otp/verify", { mobile: LOCK, code })).status === 401, "the portal sees the same exhausted challenge (one engine)");
}

// expiry (5 min), shared engine
{
  execute("UPDATE customer_portal_otp_challenges SET created_at=? WHERE mobile=?", [new Date(Date.now() - 120_000).toISOString(), "+98" + EXP.slice(1)]);
  await call("POST", "/api/auth/glass/otp/request", { mobile: EXP });
  execute("UPDATE customer_portal_otp_challenges SET expires_at=? WHERE mobile=?", [new Date(Date.now() - 1000).toISOString(), "+98" + EXP.slice(1)]);
  const r = await call("POST", "/api/auth/glass/otp/verify", { mobile: EXP, code: lastCode(EXP) });
  ok(r.status === 401 && r.cookies.length === 0, "expired code refused");
  const ch = queryRow("SELECT expires_at, created_at FROM customer_portal_otp_challenges WHERE mobile=? ORDER BY id DESC LIMIT 1", ["+98" + STAFF.slice(1)]);
  ok(Math.abs(Date.parse(ch.expires_at) - Date.parse(ch.created_at) - 5 * 60_000) < 2000, "TTL = the portal's 5 minutes");
  ok((await call("POST", "/api/auth/glass/otp/verify", { mobile: EXP, code: "12345" })).status === 400, "format check");
}

// the code never leaves the server
{
  const codes = sms().map((s) => s.code);
  ok(codes.length >= 8 && codes.every((c) => /^\d{6}$/.test(c)), "stub received 6-digit codes");
  const secret = process.env.SESSION_SECRET;
  for (const s of sms()) {
    const row = queryRow("SELECT otp_hash FROM customer_portal_otp_challenges WHERE mobile=? AND otp_hash=?", [s.mobile, createHmac("sha256", secret).update(`customer-portal-otp:${s.mobile}:${s.code}`).digest("hex")]);
    assert.ok(row, "stored only as HMAC");
  }
  n++;
  const leaks = codes.filter((c) => bodies.some((b) => b.includes(c)));
  ok(leaks.length === 0, `no code in any response body or header (${leaks.length})`);
  const logLeaks = codes.filter((c) => logged.some((l) => l.includes(c)));
  ok(logLeaks.length === 0, `no code in stdout/stderr/console (${logLeaks.length})`);
  const tok = queryRows("SELECT token_hash FROM glass_auth_tokens"); ok(tok.every((t) => /^[0-9a-f]{64}$/.test(t.token_hash)), "tokens stored only as HMAC");
}

// no mockup code / backdoor in the real sources
{
  const files = ["src/routes/glass-auth.ts", "src/lib/glass-auth.ts", "src/lib/portal-otp.ts", "src/routes/customer-portal-auth.ts",
    "../crm-dashboard/src/features/glass-auth/GlassAuth.tsx", "../crm-dashboard/src/features/glass-auth/glass-auth.css", "../crm-dashboard/src/pages/Login.tsx"];
  for (const f of files) {
    if (!fs.existsSync(f)) continue;
    const t = fs.readFileSync(f, "utf8");
    // the mockup accepted only the literal code 123456 and treated 09120000000 as «new»; neither may exist as a literal here
    assert.ok(!/(?<![0-9۰-۹])(?:123456|۱۲۳۴۵۶)(?![0-9۰-۹])|09120000000|۰۹۱۲۰۰۰۰۰۰۰|DEMO_OK|DEMO_NEW/.test(t), `no mockup code/number in ${f}`);
    assert.ok(!/console\.(log|info|debug)\([^)]*code/i.test(t), `no code logging in ${f}`);
  }
  n++;
}

// ---------------- t1083 r2: resend deadline = real server deadline; identical for existing and new numbers ----------------
{
  const A = mob(1).replace("0919", "0918"), B = mob(2).replace("0919", "0918"); // A existing customer, B new
  mkCustomer(A);
  const ip = freshIp();
  // 5 sends today for each (daily mobile send limit), spaced > 60 s apart
  for (const m of [A, B]) {
    for (let k = 0; k < 5; k++) {
      await call("POST", "/api/auth/glass/otp/request", { mobile: m }, { ip: freshIp() });
      execute("UPDATE customer_portal_otp_challenges SET created_at=? WHERE mobile=?", [new Date(Date.now() - (k + 2) * 120_000).toISOString(), "+98" + m.slice(1)]);
    }
  }
  const before = sms().length;
  const ra = await call("POST", "/api/auth/glass/otp/request", { mobile: A }, { ip });
  const rb = await call("POST", "/api/auth/glass/otp/request", { mobile: B }, { ip: freshIp() });
  ok(sms().length === before, "daily send limit: nothing sent");
  const midnight = Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate()) + 86_400_000;
  const expect = Math.ceil((midnight - Date.now()) / 1000);
  ok(ra.json.too_many === true && rb.json.too_many === true, "daily limit → too_many");
  ok(Math.abs(ra.json.resend_in - expect) <= 3 && Math.abs(rb.json.resend_in - expect) <= 3, `daily limit → seconds until UTC midnight (${ra.json.resend_in} ≈ ${expect})`);
  ok(ra.status === rb.status && ra.text === rb.text, "daily limit: identical answer for an existing customer and a new number");
  // cooldown remaining reflects the real last request time
  const C = mob(3).replace("0919", "0918");
  await call("POST", "/api/auth/glass/otp/request", { mobile: C }, { ip: freshIp() });
  execute("UPDATE customer_portal_otp_challenges SET created_at=? WHERE mobile=?", [new Date(Date.now() - 15_000).toISOString(), "+98" + C.slice(1)]);
  const rc = await call("POST", "/api/auth/glass/otp/request", { mobile: C }, { ip: freshIp() });
  ok(rc.json.too_many === true && rc.json.resend_in >= 43 && rc.json.resend_in <= 46, `cooldown 15 s after a send → ~45 s left (${rc.json.resend_in})`);
}

// ---------------- t1083 r2: /status signed_in (flag ON only) ----------------
{
  setFlag(null);
  ok(!("signed_in" in (await call("GET", "/api/auth/glass/status")).json), "OFF → status has no signed_in");
  setFlag("1");
  ok((await call("GET", "/api/auth/glass/status")).json.signed_in === null, "ON, anonymous → signed_in null");
  // staff session
  // customer session via the portal OTP
  execute("UPDATE customer_portal_otp_challenges SET created_at=? WHERE mobile=?", [new Date(Date.now() - 120_000).toISOString(), "+98" + CUST.slice(1)]);
  const ip = freshIp();
  await call("POST", "/api/customer-portal/auth/otp/request", { mobile: CUST }, { ip });
  const cv = await call("POST", "/api/customer-portal/auth/otp/verify", { mobile: CUST, code: lastCode(CUST) }, { ip });
  const cc = cv.cookies.find((c) => c.startsWith("customer_portal_session="));
  ok(Boolean(cc), "customer session cookie issued");
  ok((await call("GET", "/api/auth/glass/status", null, { cookie: cc })).json.signed_in === "customer", "customer session → signed_in customer");
}

server.close();
fs.rmSync(dir, { recursive: true, force: true });
process.stdout.write(`t1083 glass auth fixture: ${n} checks OK\n`);
