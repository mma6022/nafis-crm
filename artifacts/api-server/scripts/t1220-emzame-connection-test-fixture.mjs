import JSZip from "jszip";
import PizZip from "pizzip";
import Docxtemplater from "docxtemplater";
import { createHash, createHmac, randomBytes } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { mkdtemp, copyFile, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { spawn } from "node:child_process";
import path from "node:path";
import os from "node:os";

const zip = new JSZip();
const xml = (body) => `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${body}<w:sectPr><w:headerReference w:type="default" r:id="rIdHeader"/><w:footerReference w:type="default" r:id="rIdFooter"/></w:sectPr></w:body></w:document>`;
const p = (text) => `<w:p><w:r><w:rPr><w:rFonts w:ascii="Arial"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
const split = `<w:p><w:r><w:rPr><w:rFonts w:ascii="Arial"/></w:rPr><w:t>سلام %%na</w:t></w:r><w:r><w:rPr><w:rFonts w:ascii="Arial"/></w:rPr><w:t>me%% و کارمزد 25%</w:t></w:r></w:p>`;
zip.file("[Content_Types].xml", `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/><Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/><Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/></Types>`);
zip.file("_rels/.rels", `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>`);
zip.file("word/_rels/document.xml.rels", `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdHeader" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/header" Target="header1.xml"/><Relationship Id="rIdFooter" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/footer" Target="footer1.xml"/></Relationships>`);
zip.file("word/document.xml", xml(`${split}<w:tbl><w:tr><w:tc><w:p><w:r><w:t>%customer.phone%</w:t></w:r></w:p></w:tc></w:tr></w:tbl>`));
zip.file("word/header1.xml", `<w:hdr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>%%header%%</w:t></w:r></w:p></w:hdr>`);
zip.file("word/footer1.xml", `<w:ftr xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:p><w:r><w:t>%%footer%%</w:t></w:r></w:p></w:ftr>`);
const input = await zip.generateAsync({ type: "nodebuffer" });
const normalizeTemplatePercentDelimiters = (xml, variables) => {
  let value = xml.replaceAll("%%", "%");
  const markers = [];
  for (const [index, variable] of [...new Set(variables)].entries()) {
    const open = `__NAFIS_CONTRACT_OPEN_${index}__`;
    const close = `__NAFIS_CONTRACT_CLOSE_${index}__`;
    const escape = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const pattern = new RegExp([...`%${variable}%`].map(escape).join("(?:<[^>]+>)*"), "g");
    value = value.replace(pattern, (match) => {
      const first = match.indexOf("%");
      const last = match.lastIndexOf("%");
      return `${match.slice(0, first)}${open}${match.slice(first + 1, last)}${close}${match.slice(last + 1)}`;
    });
    markers.push({ open, close });
  }
  value = value.replaceAll("%", "&#37;");
  for (const marker of markers) value = value.replaceAll(marker.open, "%").replaceAll(marker.close, "%");
  return value;
};
const normalized = await JSZip.loadAsync(input);
const variables = ["name", "customer.phone", "header", "footer"];
for (const name of Object.keys(normalized.files)) if (/^word\/(document|header\d*|footer\d*)\.xml$/.test(name)) normalized.file(name, normalizeTemplatePercentDelimiters(await normalized.file(name).async("string"), variables));
const templater = new Docxtemplater(new PizZip(await normalized.generateAsync({ type: "nodebuffer" })), { delimiters: { start: "%", end: "%" }, paragraphLoop: true, linebreaks: true });
templater.render({ name: "رضایی", "customer.phone": "۰۹۱۲", header: "سربرگ", footer: "پابرگ" });
const output = templater.getZip().generate({ type: "nodebuffer" });


let passed = 0; const failures = [];
function check(cond, name, extra = "") { if (cond) { passed++; console.log("ok -", name); } else { failures.push(name); console.log("FAIL -", name, extra); } }

const MASKED = process.env.T1213_MASKED_DB || "/workspace/t861/masked.db";
const tempRoot = await mkdtemp(path.join(os.tmpdir(), "t1213-"));
const testDbPath = path.join(tempRoot, "crm.db");
await copyFile(MASKED, testDbPath);
const contractsRoot = path.join(tempRoot, "contracts");
const templateRoot = path.join(contractsRoot, "templates");
await mkdir(templateRoot, { recursive: true });
const keyFile = path.join(tempRoot, "settings.key");
await writeFile(keyFile, randomBytes(32).toString("base64"), { mode: 0o600 });

const digits = (v) => String(v ?? "").replace(/[۰-۹]/g, (d) => String("۰۱۲۳۴۵۶۷۸۹".indexOf(d))).replace(/[٠-٩]/g, (d) => String("٠١٢٣٤٥٦٧٨٩".indexOf(d)));
const db = new DatabaseSync(testDbPath);
for (const n of ["crm_customer_mobile_key", "crm_customer_national_code_key", "crm_persian_search_key"]) db.function(n, (v) => digits(v).replace(/\D/g, ""));
const ts = new Date().toISOString();
const admin = db.prepare("SELECT id FROM users WHERE role='admin' AND active=1 ORDER BY id LIMIT 1").get();
const staff = db.prepare("SELECT id FROM users WHERE role='salesperson' AND active=1 ORDER BY id LIMIT 1").get()
  ?? db.prepare("SELECT id FROM users WHERE role<>'admin' AND active=1 ORDER BY id LIMIT 1").get();
const sessionSecret = "fixture-session-secret";
function session(userId) {
  const tok = randomBytes(24).toString("base64url");
  db.prepare("INSERT INTO auth_sessions(token_hash,user_id,expires_at,created_at) VALUES(?,?,?,?)")
    .run(createHmac("sha256", sessionSecret).update(tok).digest("hex"), userId, new Date(Date.now() + 3600_000).toISOString(), ts);
  return "crm_session=" + tok;
}
const adminCookie = session(admin.id);
const staffCookie = session(staff.id);

const templatePath = path.join(templateRoot, randomBytes(16).toString("hex") + ".docx");
await writeFile(templatePath, output);
const templateId = Number(db.prepare("INSERT INTO contract_templates (name,original_filename,storage_path,sha256,variables_json,mappings_json,created_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?)").run(
  "قالب تست t1213", "t1213.docx", templatePath, "fixture", JSON.stringify(variables),
  JSON.stringify([
    { variable: "name", sourceType: "customer", customerField: "customer.name", label: "نام" },
    { variable: "customer.phone", sourceType: "customer", customerField: "customer.phone", label: "تلفن" },
    { variable: "header", sourceType: "constant", constantValue: "سربرگ", label: "سربرگ" },
    { variable: "footer", sourceType: "constant", constantValue: "پابرگ", label: "پابرگ" },
    { variable: "header", sourceType: "loanPlan", loanPlanField: "loanPlan.principalAmount", label: "مبلغ" },
  ]), admin.id, ts, ts).lastInsertRowid);
  db.prepare("UPDATE contract_templates SET mappings_json=? WHERE id=?").run(JSON.stringify([
    { variable: "name", sourceType: "customer", customerField: "customer.name", label: "نام" },
    { variable: "customer.phone", sourceType: "customer", customerField: "customer.phone", label: "تلفن" },
    { variable: "footer", sourceType: "constant", constantValue: "پابرگ", label: "پابرگ" },
    { variable: "header", sourceType: "loanPlan", loanPlanField: "loanPlan.principalAmount", label: "مبلغ" },
  ]), templateId);
const planId = Number(db.prepare("INSERT INTO loan_plans(name,contract_template_id,active,created_at) VALUES(?,?,1,?)").run("طرح تست t1213", templateId, ts).lastInsertRowid);
const customer = db.prepare("SELECT id FROM customers ORDER BY id LIMIT 1").get();
db.prepare("UPDATE customers SET name=?,national_code=?,phone=? WHERE id=?").run("مشتری تست قرارداد", "0013546789", "09121234567", customer.id);

function newCase() {
  const consultationId = Number(db.prepare("INSERT INTO consultation_forms(customer_id,requested_amount,updated_at) VALUES(?,?,?)").run(customer.id, "1000000", ts).lastInsertRowid);
  const id = Number(db.prepare("INSERT INTO loan_applications (consultation_id,customer_id,requested_by_user_id,plan_ids,requested_amount,duration_months,stage,status,condition_snapshot_json,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)")
    .run(consultationId, customer.id, admin.id, "[]", "1000000", 12, "draft", "requested", "{}", ts, ts).lastInsertRowid);
  db.prepare("UPDATE loan_applications SET plan_id=?, new_case_workflow=1, plan_snapshot_json=?, requested_duration_months=12 WHERE id=?")
    .run(planId, JSON.stringify({ id: planId, name: "طرح تست t1213", contract_template_id: templateId }), id);
  return id;
}

// ---- mock Emzami ----
const loginBodies = [];
let loginMode = "ok";
let uploads = 0; let sends = 0; let certChecks = 0; const calls = [];
const provider = createServer(async (rq, res) => {
  calls.push(rq.method + " " + rq.url);
  const respond = (status, body) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
  if (rq.url === "/login" && rq.method === "POST") {
    let payload = ""; for await (const c of rq) payload += c;
    const b = JSON.parse(payload || "{}"); loginBodies.push(b);
    if (loginMode === "wrong_password") return respond(401, { message: "INVALID_CREDENTIALS", errorCode: 1001, persianMessage: "نام کاربری یا رمز عبور اشتباه است" });
    if (loginMode === "otp") return respond(200, { otpRequired: true, message: "OTP_REQUIRED" });
    if (loginMode === "required_mobile" || typeof b.phoneNumber !== "string")
      return respond(400, { message: "REQUIRED_MOBILE", errorCode: 1084, persianMessage: "وارد کردن موبایل اجباری است" });
    return respond(200, { accessToken: "fixture-token" });
  }
  if (rq.url?.startsWith("/users/checkUserActiveCertificate/")) { certChecks++; return respond(200, { active: true }); }
  if (rq.url === "/files" && rq.method === "POST") { for await (const c of rq) { /* drain */ } uploads++; return respond(200, { fileId: "file-" + uploads }); }
  if (rq.url === "/contracts/sendContract" && rq.method === "POST") { for await (const c of rq) { /* drain */ } sends++; return respond(200, { contractId: "pc-" + uploads, status: "pending" }); }
  if (rq.url?.startsWith("/contracts/") && rq.method === "GET") return respond(200, { status: "readyForSign" });
  return respond(404, {});
});
await new Promise((r) => provider.listen(0, "127.0.0.1", r));
const providerPort = provider.address().port;
const apiPort = 26000 + Math.floor(Math.random() * 900);
const apiBase = "http://127.0.0.1:" + apiPort;
const api = spawn(process.execPath, ["--enable-source-maps", "./dist/index.mjs"], {
  cwd: process.cwd(),
  env: {
    ...process.env, PORT: String(apiPort), CRM_DATABASE_PATH: testDbPath, CONTRACTS_STORAGE_DIR: contractsRoot,
    SESSION_SECRET: sessionSecret, SMART_FILING_KEY_FILE: keyFile,
    EMZAME_BASE_URL: "http://127.0.0.1:" + providerPort, EMZAME_NATIONAL_CODE: "0013546789",
    EMZAME_PASSWORD: "fixture-password", EMZAME_BUSINESS_ID: "fixture-business", EMZAME_MOBILE: "09120000000",
    AI_INTEGRATIONS_OPENAI_BASE_URL: "http://127.0.0.1:9/disabled", AI_INTEGRATIONS_OPENAI_API_KEY: "disabled",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
let apiLogs = ""; api.stdout.on("data", (c) => { apiLogs += c; }); api.stderr.on("data", (c) => { apiLogs += c; });
async function req(p, cookie, init = {}) {
  const r = await fetch(apiBase + p, { ...init, headers: { cookie, "content-type": "application/json", ...(init.headers || {}) } });
  return { status: r.status, body: await r.json().catch(() => ({})) };
}
const genRaw = (appId) => req("/api/contracts/generate", adminCookie, { method: "POST", body: JSON.stringify({ loanApplicationId: appId }) });
const gen = async (appId) => { const x = await genRaw(appId); if (x.status !== 201 && x.status !== 200) console.log("GENFAIL", appId, x.status, JSON.stringify(x.body), apiLogs.slice(-1500)); return x; };

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const test = async (cookie) => { const res = await fetch(apiBase + "/api/contracts/emzame-login-settings/test", { method: "POST", headers: { cookie } }); return { status: res.status, body: await res.json().catch(() => ({})), retryAfter: res.headers.get("retry-after") }; };
const snapshot = () => JSON.stringify({
  gens: db.prepare("SELECT count(*) n, max(updated_at) u FROM contract_generations").get(),
  apps: db.prepare("SELECT count(*) n, max(updated_at) u FROM loan_applications").get(),
  settings: db.prepare("SELECT name FROM sqlite_master WHERE name='emzame_settings'").get() ? db.prepare("SELECT * FROM emzame_settings").all() : [],
});
const secretsAbsent = (obj) => { const s = JSON.stringify(obj); return !["fixture-token", "fixture-password", "0013546789", "09120000000", "accessToken", "shot-only"].some((x) => s.includes(x)); };
try {
  let ready = false;
  for (let i = 0; i < 100 && !ready; i++) { try { ready = (await fetch(apiBase + "/api/health")).status < 500; } catch { await sleep(200); } }
  if (!ready) throw new Error("API not ready\n" + apiLogs.slice(-3000));
  const before = snapshot();
  let r = await test("");
  check(r.status === 401 || r.status === 403, "anonymous cannot run connection test", JSON.stringify(r));
  r = await test(staffCookie);
  check(r.status === 403, "non-admin cannot run connection test", JSON.stringify(r));
  check(loginBodies.length === 0, "rejected callers never reach Emzami");

  // success with env credentials (nothing saved yet)
  r = await test(adminCookie);
  check(r.status === 200 && r.body.ok === true && r.body.message === "اتصال به امضامی برقرار است", "admin test succeeds with env credentials", JSON.stringify(r));
  check(secretsAbsent(r.body), "success response has no token or credential", JSON.stringify(r.body));
  check(loginBodies.length === 1 && loginBodies[0].phoneNumber === "09120000000" && Object.keys(loginBodies[0]).sort().join() === "nationalCode,password,phoneNumber", "test logs in once with nationalCode, password, phoneNumber", JSON.stringify(Object.keys(loginBodies[0] || {})));

  // rate limit: immediate second test
  r = await test(adminCookie);
  check(r.status === 429 && r.body.error === "rate_limited" && Number(r.retryAfter) > 0 && Number(r.retryAfter) <= 10, "second test within 10s is rate limited (429 + retry-after)", JSON.stringify(r));
  check(loginBodies.length === 1, "rate-limited test does not call Emzami");
  check(typeof r.body.message === "string" && r.body.message.includes("قفل"), "rate-limit message is Persian");

  // saved credentials override env
  await sleep(10_200);
  let s = await req("/api/contracts/emzame-login-settings", adminCookie, { method: "PUT", body: JSON.stringify({ mobile: "۰۹۳۵۱۱۱۲۲۳۳", password: "saved-pass-xyz" }) });
  check(s.status === 200, "admin saves mobile + password", JSON.stringify(s.body));
  r = await test(adminCookie);
  const lb = loginBodies.at(-1);
  check(r.status === 200 && r.body.ok === true && lb.phoneNumber === "09351112233" && lb.password === "saved-pass-xyz", "test uses saved credentials over env", JSON.stringify({ status: r.status, ok: r.body.ok }));

  // failures
  await sleep(10_200); loginMode = "required_mobile";
  r = await test(adminCookie);
  check(r.status === 200 && r.body.ok === false && r.body.providerCode === "REQUIRED_MOBILE" && r.body.persianMessage === "وارد کردن موبایل اجباری است" && r.body.providerStatus === 400, "REQUIRED_MOBILE maps to failure with code and persianMessage", JSON.stringify(r));
  check(!r.body.otpRequired, "REQUIRED_MOBILE is not flagged as OTP");
  await sleep(10_200); loginMode = "wrong_password";
  r = await test(adminCookie);
  check(r.status === 200 && r.body.ok === false && r.body.providerCode === "INVALID_CREDENTIALS" && r.body.persianMessage === "نام کاربری یا رمز عبور اشتباه است" && r.body.providerStatus === 401, "wrong password maps to failure with code and persianMessage", JSON.stringify(r));
  check(secretsAbsent(r.body) && !JSON.stringify(r.body).includes("saved-pass-xyz"), "failure response has no credential", JSON.stringify(r.body));
  await sleep(10_200); loginMode = "otp";
  r = await test(adminCookie);
  check(r.status === 200 && r.body.ok === false && r.body.otpRequired === true, "login asking for OTP is reported as failure with otpRequired", JSON.stringify(r));

  // missing mobile
  await sleep(10_200); loginMode = "ok";
  await req("/api/contracts/emzame-login-settings", adminCookie, { method: "PUT", body: JSON.stringify({ mobile: "" }) });
  const n = loginBodies.length;
  r = await test(adminCookie);
  check(r.body.ok === true && loginBodies.length === n + 1 && loginBodies.at(-1).phoneNumber === "09120000000", "cleared saved mobile falls back to env mobile", JSON.stringify(r));

  check(uploads === 0 && sends === 0, "test never uploads a file or sends a contract", JSON.stringify({ uploads, sends }));
  const other = [...new Set(calls.filter((c) => c !== "POST /login"))];
  check(other.every((c) => /^GET \/contracts\/[^/]+$/.test(c)), "no upload/send/certificate call from the tests (only background signature-status GETs besides login)", JSON.stringify(other));
  check(snapshot() === before || JSON.parse(snapshot()).gens.n === JSON.parse(before).gens.n && JSON.parse(snapshot()).apps.n === JSON.parse(before).apps.n, "test never touches cases or generations");
  await sleep(300);
  const testLogs = apiLogs.split("\n").filter((l, i, a) => a.slice(Math.max(0, i - 0)).length && l.includes("emzame connection test"));
  check(testLogs.length >= 5, "each test is logged", String(testLogs.length));
  check(!/fixture-password|saved-pass-xyz|fixture-token|09351112233|0013546789/.test(apiLogs.split("emzame connection test").length > 1 ? apiLogs : ""), "logs contain no secrets");
} catch (e) {
  failures.push("exception"); console.log("ERR", e, apiLogs.slice(-2000));
} finally {
  api.kill("SIGTERM"); provider.close();
}
console.log("t1220 connection-test fixture: " + passed + " passed, " + failures.length + " failed");
process.exit(failures.length ? 1 : 0);
