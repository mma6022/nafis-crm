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
const tempRoot = await mkdtemp(path.join(os.tmpdir(), "t1228-"));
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
const manager = db.prepare("SELECT id FROM users WHERE role='sales_manager' AND active=1 ORDER BY id LIMIT 1").get();
const managerCookie = session(manager.id);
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

// ---- mock Emzami (backoffice + /users on the same mock base) ----
const OTP = "4821";
let otpMode = false;          // login without otpThatUserSend → 400 OTP_SHULD_BE_ENGLISH_DIGIT
let accessTtlSec = 3600;
let refreshOk = true;
let failSendFor = new Set();  // customer national codes whose sendContract fails
const loginBodies = []; const otpRequests = []; const refreshCalls = []; const tokensUsedForSend = [];
let uploads = 0; let sends = 0; const calls = [];
const b64 = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
const jwt = (exp, tag) => b64({ alg: "HS256", typ: "JWT" }) + "." + b64({ isBackofficeToken: true, tag, exp, iat: Math.floor(Date.now() / 1000) }) + ".sig";
let issued = 0;
const provider = createServer(async (rq, res) => {
  calls.push(rq.method + " " + rq.url);
  const respond = (status, body) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
  let payload = ""; if (rq.method === "POST" && !rq.url.startsWith("/files")) { for await (const c of rq) payload += c; }
  const b = (() => { try { return JSON.parse(payload || "{}"); } catch { return {}; } })();
  if (rq.url === "/login" && rq.method === "POST") {
    loginBodies.push(b);
    if (b.otpThatUserSend !== undefined) {
      if (b.otpThatUserSend !== OTP) return respond(400, { message: "WRONG_OTP", persianMessage: "رمز یکبار مصرف اشتباه است" });
      issued++;
      return respond(200, { accessToken: jwt(Math.floor(Date.now() / 1000) + accessTtlSec, "otp" + issued), refreshToken: jwt(Math.floor(Date.now() / 1000) + 7200, "refresh" + issued), userInfo: { role: "admin" } });
    }
    if (otpMode) return respond(400, { message: "OTP_SHULD_BE_ENGLISH_DIGIT", persianMessage: "رمز یکبار مصرف را به انگلیسی وارد کنید" });
    return respond(200, { accessToken: "fixture-token" });
  }
  if (rq.url === "/users/sendOtp" && rq.method === "POST") { otpRequests.push(b); return respond(200, { message: "OK" }); }
  if (rq.url === "/users/accessToken" && rq.method === "POST") {
    refreshCalls.push(Object.keys(b));
    if (!refreshOk) return respond(401, { message: "INVALID_REFRESH_TOKEN" });
    issued++;
    return respond(200, { accessToken: jwt(Math.floor(Date.now() / 1000) + accessTtlSec, "refreshed" + issued), refreshToken: jwt(Math.floor(Date.now() / 1000) + 7200, "refresh" + issued) });
  }
  if (rq.url?.startsWith("/users/checkUserActiveCertificate/")) return respond(200, { active: true });
  if (rq.url === "/files" && rq.method === "POST") { for await (const c of rq) { /* drain */ } uploads++; return respond(200, { fileId: "file-" + uploads }); }
  if (rq.url === "/contracts/sendContract" && rq.method === "POST") {
    tokensUsedForSend.push(String(rq.headers.authorization || ""));
    if (failSendFor.size) return respond(400, { message: "COLLABORATOR_NOT_FOUND", persianMessage: "خطای تست امضامی: همکار یافت نشد" });
    sends++; return respond(200, { contractId: "pc-" + sends + "-" + uploads, status: "pending" });
  }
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
    EMZAME_PASSWORD: "fixture-password", EMZAME_BUSINESS_ID: "fixture-business", EMZAME_MOBILE: "09120000045",
    AI_INTEGRATIONS_OPENAI_BASE_URL: "http://127.0.0.1:9/disabled", AI_INTEGRATIONS_OPENAI_API_KEY: "disabled",
  },
  stdio: ["ignore", "pipe", "pipe"],
});
let apiLogs = ""; api.stdout.on("data", (c) => { apiLogs += c; }); api.stderr.on("data", (c) => { apiLogs += c; });
async function req(p, cookie, init = {}) {
  const r = await fetch(apiBase + p, { ...init, headers: { cookie, "content-type": "application/json", ...(init.headers || {}) } });
  return { status: r.status, body: await r.json().catch(() => ({})), retryAfter: r.headers.get("retry-after") };
}
const gen = async (appId) => { const x = await req("/api/contracts/generate", adminCookie, { method: "POST", body: JSON.stringify({ loanApplicationId: appId }) }); if (x.status !== 201 && x.status !== 200) console.log("GENFAIL", appId, x.status, JSON.stringify(x.body)); return x; };
const send = (id, cookie = adminCookie) => req("/api/contracts/generations/" + id + "/send", cookie, { method: "POST", body: "{}" });
const grow = (id) => db.prepare("SELECT status,error_message,provider_contract_id FROM contract_generations WHERE id=?").get(id);
const qrows = () => db.prepare("SELECT * FROM emzame_final_send_queue ORDER BY id").all();
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const setFlag = (on) => { if (on) db.prepare("INSERT INTO call_queue_settings(key,value,updated_at) VALUES('flag.emzame_otp_queue_v1','1',?) ON CONFLICT(key) DO UPDATE SET value='1'").run(new Date().toISOString()); else db.prepare("DELETE FROM call_queue_settings WHERE key='flag.emzame_otp_queue_v1'").run(); };
async function newGen() { const id = newCase(); const r = await gen(id); return Number(r.body.id); }
const dumpAll = () => JSON.stringify(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().flatMap(({ name }) => { try { return db.prepare("SELECT * FROM \"" + name + "\"").all(); } catch { return []; } }));
const baselineOtpHits = dumpAll().split(OTP).length - 1;
try {
  let ready = false;
  for (let i = 0; i < 100 && !ready; i++) { try { ready = (await fetch(apiBase + "/api/health")).status < 500; } catch { await sleep(200); } }
  if (!ready) throw new Error("API not ready\n" + apiLogs.slice(-3000));

  // 1) flag OFF, Emzami without OTP → unchanged: sent directly, nothing queued, no SMS
  const g1 = await newGen();
  let r = await send(g1);
  check(r.status === 200 && r.body.status === "sent" && grow(g1).status === "sent", "flag off + no OTP: contract is sent directly (unchanged)", JSON.stringify(r.body));
  check(!db.prepare("SELECT name FROM sqlite_master WHERE name='emzame_final_send_queue'").get() || qrows().length === 0, "flag off: nothing queued");
  check(otpRequests.length === 0, "flag off: no SMS code requested");
  r = await req("/api/contracts/final-send/me", managerCookie);
  check(r.status === 200 && r.body.canUse === true && r.body.enabled === false, "flag off + empty queue: menu item hidden for the manager", JSON.stringify(r.body));

  // 2) Emzami asks for OTP → the send is queued, not failed
  otpMode = true;
  r = await req("/api/contracts/emzame-login-settings", adminCookie, { method: "PUT", body: JSON.stringify({ mobile: "09120000045" }) }); // drops the cached password-login token
  check(r.status === 200, "admin re-saves the login mobile (token cache reset)");
  const g2 = await newGen();
  const loginsBefore = loginBodies.length;
  r = await send(g2);
  check(r.status === 202 && r.body.queued === true && r.body.statusLabel === "در انتظار ارسال نهایی", "OTP required → 202 queued «در انتظار ارسال نهایی»", JSON.stringify(r.body));
  check(loginBodies.length === loginsBefore + 1, "one password login attempt detected the OTP requirement");
  check(grow(g2).status === "generated" && !grow(g2).provider_contract_id, "queued generation is not marked failed", JSON.stringify(grow(g2)));
  check(qrows().length === 1 && qrows()[0].reason === "otp_required" && qrows()[0].status === "queued", "queue row reason otp_required", JSON.stringify(qrows()));
  r = await req("/api/contracts/generations/" + g2, adminCookie);
  check(r.body.finalSendQueue?.label === "در انتظار ارسال نهایی", "generation detail shows «در انتظار ارسال نهایی» to its expert", JSON.stringify(r.body.finalSendQueue));
  r = await req("/api/contracts/generations", adminCookie);
  check((r.body || []).find((x) => x.id === g2)?.finalSendQueue?.status === "queued", "generation list carries the queue state");
  const g3 = await newGen();
  const l2 = loginBodies.length;
  r = await send(g3);
  check(r.status === 202 && loginBodies.length === l2, "while OTP is required, the next send queues without another Emzami login (backoff)", JSON.stringify({ s: r.status, logins: loginBodies.length - l2 }));
  r = await send(g3);
  check(r.status === 202 && qrows().filter((q) => q.generation_id === g3).length === 1, "sending a queued contract again does not duplicate it");

  // 3) role gate
  r = await req("/api/contracts/final-send/queue", staffCookie);
  check(r.status === 403, "expert cannot open the final-send queue (403)", String(r.status));
  r = await req("/api/contracts/final-send/otp/request", staffCookie, { method: "POST" });
  check(r.status === 403 && otpRequests.length === 0, "expert cannot request an SMS code (403)");
  r = await req("/api/contracts/final-send/send", staffCookie, { method: "POST", body: JSON.stringify({ queueIds: [1] }) });
  check(r.status === 403, "expert cannot final-send (403)");
  r = await req("/api/contracts/final-send/queue", managerCookie);
  check(r.status === 200 && r.body.items.length === 2 && r.body.mobileLast2 === "45" && r.body.session.valid === false, "sales manager sees the queue (2), mobile last 2 only, no session", JSON.stringify({ n: r.body.items?.length, m: r.body.mobileLast2, s: r.body.session }));
  const it = r.body.items[0];
  check(it.caseId && it.expert && it.plan === "طرح تست t1213" && it.customer && !/09121234567|0013546789/.test(JSON.stringify(r.body)), "queue rows: case, masked customer, expert, plan; no full phone/national code", JSON.stringify(it));
  check(JSON.stringify(r.body).indexOf("09120000045") === -1, "queue never returns the Emzami account mobile");
  r = await req("/api/contracts/final-send/queue", adminCookie);
  check(r.status === 200 && r.body.items.length === 2, "system admin sees the queue");
  r = await req("/api/contracts/final-send/me", managerCookie);
  check(r.body.enabled === true && r.body.count === 2, "menu item appears for the manager while contracts wait", JSON.stringify(r.body));
  r = await req("/api/contracts/final-send/me", staffCookie);
  check(r.body.canUse === false && r.body.enabled === false, "menu item never shows for an expert");

  // 4) final send without a session → asks for the code
  const queueIds = qrows().filter((q) => q.status === "queued").map((q) => q.id);
  r = await req("/api/contracts/final-send/send", managerCookie, { method: "POST", body: JSON.stringify({ queueIds }) });
  check(r.status === 409 && r.body.error === "otp_required" && sends === 1, "final send without a valid token → 409 otp_required, nothing sent", JSON.stringify(r.body));

  // 5) SMS code request + rate limit
  r = await req("/api/contracts/final-send/otp/request", managerCookie, { method: "POST" });
  check(r.status === 200 && r.body.ok === true && r.body.mobileLast2 === "45", "manager requests the SMS code; UI gets last 2 digits", JSON.stringify(r.body));
  check(otpRequests.length === 1 && Object.keys(otpRequests[0]).sort().join() === "nationalCode,phoneNumber" && otpRequests[0].phoneNumber === "09120000045", "sendOtp gets nationalCode + phoneNumber only", JSON.stringify(Object.keys(otpRequests[0] || {})));
  r = await req("/api/contracts/final-send/otp/request", managerCookie, { method: "POST" });
  check(r.status === 429 && r.body.error === "rate_limited" && Number(r.retryAfter) > 0 && Number(r.retryAfter) <= 60 && otpRequests.length === 1, "second code request within 60s → 429, no SMS", JSON.stringify(r));

  // 6) wrong code, then right code → token; send N contracts with one token
  r = await req("/api/contracts/final-send/otp/verify", managerCookie, { method: "POST", body: JSON.stringify({ code: "۱۱۱۱" }) });
  check(r.status === 400 && r.body.error === "otp_rejected" && r.body.message === "رمز یکبار مصرف اشتباه است", "wrong code → Emzami's Persian message", JSON.stringify(r.body));
  r = await req("/api/contracts/final-send/otp/verify", managerCookie, { method: "POST", body: JSON.stringify({ code: "12" }) });
  check(r.status === 400 && r.body.error === "otp_invalid_format", "malformed code rejected without calling Emzami");
  r = await req("/api/contracts/final-send/otp/verify", managerCookie, { method: "POST", body: JSON.stringify({ code: "۴۸۲۱" }) });
  check(r.status === 200 && r.body.ok === true && r.body.expiresAt, "right code (Persian digits) opens the session", JSON.stringify(r.body));
  check(loginBodies.at(-1).otpThatUserSend === OTP && /^[0-9]{4}$/.test(loginBodies.at(-1).otpThatUserSend), "Persian-digit code is sent to backoffice/login as Latin digits", JSON.stringify(loginBodies.at(-1).otpThatUserSend));
  const otpLogin = loginBodies.at(-1);
  check(Object.keys(otpLogin).sort().join() === "nationalCode,otpThatUserSend,password,phoneNumber", "OTP login sends nationalCode, password, phoneNumber, otpThatUserSend", JSON.stringify(Object.keys(otpLogin)));
  const sess = db.prepare("SELECT value FROM emzame_session").get();
  check(sess && String(sess.value).startsWith("v1:") && !String(sess.value).includes("eyJ"), "session tokens stored sealed (AES-GCM), not plaintext");
  const g4 = await newGen(); // a third contract queued while OTP mode is on
  r = await send(g4);
  check(r.status === 200 && r.body.status === "sent", "with a valid session and flag off, an expert send goes straight through (token reused)", JSON.stringify(r.body));
  const loginsAtSend = loginBodies.length;
  r = await req("/api/contracts/final-send/send", managerCookie, { method: "POST", body: JSON.stringify({ queueIds }) });
  check(r.status === 200 && r.body.results.length === 2 && r.body.results.every((x) => x.ok), "final send of 2 contracts succeeds", JSON.stringify(r.body));
  check(loginBodies.length === loginsAtSend && otpRequests.length === 1, "N contracts sent with one token (no new login, no new SMS)");
  check(tokensUsedForSend.slice(-2).every((t) => t.includes(".") && t === tokensUsedForSend.at(-1)), "sends used the OTP session token");
  check(qrows().filter((q) => queueIds.includes(q.id)).every((q) => q.status === "sent" && q.sent_by === manager.id), "queue rows marked sent by the manager");
  check([g2, g3].every((id) => grow(id).status === "sent"), "generations are sent");

  // 7) flag ON → queue even with a valid session; failure returns to queue with message
  setFlag(true);
  const g5 = await newGen();
  r = await send(g5);
  check(r.status === 202 && qrows().at(-1).reason === "flag", "flag on: expert send is queued even with a valid session", JSON.stringify(r.body));
  failSendFor.add("x");
  const q5 = qrows().at(-1).id;
  r = await req("/api/contracts/final-send/send", managerCookie, { method: "POST", body: JSON.stringify({ queueIds: [q5] }) });
  check(r.status === 200 && r.body.results[0].ok === false && /همکار یافت نشد/.test(r.body.results[0].message || ""), "failure → per-contract result with Emzami's persianMessage", JSON.stringify(r.body));
  const row5 = qrows().find((q) => q.id === q5);
  check(row5.status === "queued" && /همکار یافت نشد/.test(row5.last_message || "") && row5.attempts === 1, "failed contract returns to the queue with the message", JSON.stringify(row5));
  r = await req("/api/contracts/final-send/queue", managerCookie);
  check(r.body.items.find((x) => x.queueId === q5)?.lastMessage?.includes("همکار یافت نشد"), "queue shows the last Emzami message");
  failSendFor.clear();

  // 8) token expiry: refresh first (no SMS); refresh refused → new code needed
  db.prepare("DELETE FROM emzame_session").run(); // force reload path to be from memory only
  accessTtlSec = 20; // next tokens expire within the 30s safety margin
  await sleep(61_000);
  r = await req("/api/contracts/final-send/otp/request", managerCookie, { method: "POST" });
  check(r.status === 200 && otpRequests.length === 2, "after 60s a new code can be requested");
  r = await req("/api/contracts/final-send/otp/verify", managerCookie, { method: "POST", body: JSON.stringify({ code: OTP }) });
  check(r.status === 200, "new code verified (short-lived token)");
  const refreshBefore = refreshCalls.length;
  r = await req("/api/contracts/final-send/send", managerCookie, { method: "POST", body: JSON.stringify({ queueIds: [q5] }) });
  check(refreshCalls.length > refreshBefore && refreshCalls.at(-1).join() === "refreshToken", "expired access token → refresh with refreshToken (no SMS)", JSON.stringify(refreshCalls));
  refreshOk = false;
  const g6 = await newGen(); r = await send(g6);
  const q6 = qrows().at(-1).id;
  r = await req("/api/contracts/final-send/send", managerCookie, { method: "POST", body: JSON.stringify({ queueIds: [q6] }) });
  check(r.status === 409 && r.body.error === "otp_required", "token expired and refresh refused → asks for a new code", JSON.stringify(r.body));
  check(qrows().find((q) => q.id === q6).status === "queued", "contract stays queued when a new code is needed");

  // 9) connection-test code step (admin only), no contract sent
  const sendsBefore = sends;
  r = await req("/api/contracts/emzame-login-settings/test/otp/request", staffCookie, { method: "POST" });
  check(r.status === 403, "test code step is closed to experts (same gate as the login card)", JSON.stringify(r));
  r = await req("/api/contracts/emzame-login-settings/test/otp/request", adminCookie, { method: "POST" });
  check(r.status === 200 && r.body.mobileLast2 === "45", "admin test: SMS code requested", JSON.stringify(r.body));
  r = await req("/api/contracts/emzame-login-settings/test/otp/verify", adminCookie, { method: "POST", body: JSON.stringify({ code: "\u0664\u0668\u0662\u0661" }) }); // Arabic-Indic digits
  check(r.status === 200 && r.body.ok === true && /اتصال به امضامی برقرار است/.test(r.body.message), "admin test: code login succeeds with an Arabic-digit code", JSON.stringify(r.body));
  check(loginBodies.at(-1).otpThatUserSend === OTP, "Arabic-digit code is sent to backoffice/login as Latin digits", JSON.stringify(loginBodies.at(-1).otpThatUserSend));
  check(loginBodies.filter((b) => b.otpThatUserSend !== undefined).every((b) => /^[0-9]+$/.test(String(b.otpThatUserSend))), "no OTP login ever carried non-Latin digits");
  check(sends === sendsBefore, "test code step sends no contract");

  // 10) audit, and the code never in logs / DB
  const audit = db.prepare("SELECT user_id,action,outcome,provider_code,detail FROM emzame_otp_audit ORDER BY id").all();
  check(audit.some((a) => a.action === "otp_request" && a.outcome === "sent" && a.user_id === manager.id) && audit.some((a) => a.action === "otp_verify" && a.outcome === "ok" && a.user_id === manager.id) && audit.some((a) => a.action === "otp_verify" && a.outcome === "provider_failed") && audit.some((a) => a.action === "final_send"), "audit records who requested / entered codes and final sends", JSON.stringify(audit.slice(0, 4)));
  db.exec("PRAGMA wal_checkpoint(FULL)");
  const dump = JSON.stringify(db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all().flatMap(({ name }) => { try { return db.prepare("SELECT * FROM \"" + name + "\"").all(); } catch { return []; } }));
  await sleep(300);
  const hits = dump.split(OTP).length - 1;
  check(hits === baselineOtpHits && !dump.includes("۴۸۲۱"), "the SMS code is nowhere in the DB (no new occurrence vs. the masked copy)", JSON.stringify({ hits, baselineOtpHits }));
  check(!apiLogs.includes(OTP) && !apiLogs.includes("۴۸۲۱") && !apiLogs.includes("1111"), "the SMS code is nowhere in the logs");
  check(!/eyJ[\w-]+\.eyJ/.test(apiLogs) && !apiLogs.includes("fixture-password"), "no token or password in the logs");
} catch (e) {
  failures.push("exception"); console.log("ERR", e, apiLogs.slice(-3000));
} finally {
  api.kill("SIGTERM"); provider.close();
}
console.log("t1228 otp-queue fixture: " + passed + " passed, " + failures.length + " failed");
process.exit(failures.length ? 1 : 0);
