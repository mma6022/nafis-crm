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
let uploads = 0;
const provider = createServer(async (rq, res) => {
  const respond = (status, body) => { res.writeHead(status, { "content-type": "application/json" }); res.end(JSON.stringify(body)); };
  if (rq.url === "/login" && rq.method === "POST") {
    let payload = ""; for await (const c of rq) payload += c;
    const b = JSON.parse(payload || "{}"); loginBodies.push(b);
    if (loginMode === "required_mobile" || typeof b.phoneNumber !== "string")
      return respond(400, { message: "REQUIRED_MOBILE", errorCode: 1084, persianMessage: "وارد کردن موبایل اجباری است" });
    return respond(200, { accessToken: "fixture-token" });
  }
  if (rq.url?.startsWith("/users/checkUserActiveCertificate/")) return respond(200, { active: true });
  if (rq.url === "/files" && rq.method === "POST") { for await (const c of rq) { /* drain */ } uploads++; return respond(200, { fileId: "file-" + uploads }); }
  if (rq.url === "/contracts/sendContract" && rq.method === "POST") { for await (const c of rq) { /* drain */ } return respond(200, { contractId: "pc-" + uploads, status: "pending" }); }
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
    EMZAME_PASSWORD: "fixture-password", EMZAME_BUSINESS_ID: "fixture-business", EMZAME_MOBILE: "",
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
const send = (id) => req("/api/contracts/generations/" + id + "/send", adminCookie, { method: "POST", body: "{}" });
const grow = (id) => db.prepare("SELECT status,error_message,provider_file_id,provider_contract_id FROM contract_generations WHERE id=?").get(id);

try {
  let ready = false;
  for (let i = 0; i < 150; i++) { try { if ((await fetch(apiBase + "/api/healthz")).ok) { ready = true; break; } } catch {} await new Promise((r) => setTimeout(r, 200)); }
  if (!ready) throw new Error("API not ready\n" + apiLogs.slice(-3000));

  // ---- settings access ----
  let r = await req("/api/contracts/emzame-login-settings", staffCookie);
  check(r.status === 403, "non-admin cannot read Emzami login settings", JSON.stringify(r));
  r = await req("/api/contracts/emzame-login-settings", staffCookie, { method: "PUT", body: JSON.stringify({ mobile: "09121111111" }) });
  check(r.status === 403, "non-admin cannot save Emzami login settings", JSON.stringify(r));
  r = await req("/api/contracts/emzame-login-settings", adminCookie);
  check(r.status === 200 && r.body.nationalCode?.source === "env" && r.body.password?.source === "env" && r.body.mobile?.saved === false,
    "admin sees env fallback state before saving", JSON.stringify(r.body));
  check(!JSON.stringify(r.body).includes("0013546789") && !JSON.stringify(r.body).includes("fixture-password"), "GET never returns stored national code or password");

  // ---- missing mobile: clear error, login not called ----
  const caseA = newCase();
  r = await req("/api/contracts/generate", adminCookie, { method: "POST", body: JSON.stringify({ templateId, customerId: Number(customer.id), loanPlanId: planId }) }); console.log("UNBOUND", r.status, JSON.stringify(r.body));
  r = await gen(caseA);
  check(r.status === 201, "case A contract generated", JSON.stringify(r.body) + " LOG:" + apiLogs.slice(-2500));
  const genA = Number(r.body.id);
  const before = loginBodies.length;
  r = await send(genA);
  check(r.status === 503 && r.body.error === "provider_login_mobile_missing" && /موبایل ورود امضامی/.test(r.body.message || ""),
    "missing mobile gives clear Persian admin error", JSON.stringify(r.body));
  check(loginBodies.length === before, "missing mobile does not call Emzami login");
  let g = grow(genA);
  check(g.status === "failed" && g.error_message === "provider_login_mobile_missing" && !g.provider_file_id, "missing mobile stored as provider_login_mobile_missing", JSON.stringify(g));

  // ---- admin saves mobile with Persian digits ----
  r = await req("/api/contracts/emzame-login-settings", adminCookie, { method: "PUT", body: JSON.stringify({ mobile: "۰۹۱۲۳۴۵۶۷۸۹" }) });
  check(r.status === 200 && r.body.mobile?.saved === true && r.body.mobile?.source === "settings" && r.body.mobile?.last2 === "89", "admin saves mobile (Persian digits), status shows last 2", JSON.stringify(r.body));
  const sealed = db.prepare("SELECT value FROM emzame_settings WHERE key='login_mobile'").get();
  check(sealed && String(sealed.value).startsWith("v1:") && !String(sealed.value).includes("09123456789"), "mobile stored sealed, not plaintext");
  r = await req("/api/contracts/emzame-login-settings", adminCookie, { method: "PUT", body: JSON.stringify({ mobile: "12345" }) });
  check(r.status === 400 && r.body.error === "invalid_mobile", "invalid mobile rejected", JSON.stringify(r.body));

  // ---- retry of failed-at-auth version: generate reuses, send succeeds ----
  r = await gen(caseA);
  check(r.status === 200 && Number(r.body.id) === genA, "generate reuses version that failed before upload (no mismatch 409)", JSON.stringify(r));
  r = await send(genA);
  check(r.status === 200, "failed-at-auth version can be resent", JSON.stringify(r.body));
  const lb = loginBodies.at(-1) || {};
  check(lb.phoneNumber === "09123456789" && lb.nationalCode === "0013546789" && lb.password === "fixture-password", "login body includes mobile as phoneNumber 09xxxxxxxxx plus env national code/password", JSON.stringify(Object.keys(lb)));
  g = grow(genA);
  check(g.status === "sent" && g.provider_contract_id, "resent version is sent", JSON.stringify(g));

  // ---- REQUIRED_MOBILE from Emzami: persianMessage logged and stored ----
  loginMode = "required_mobile";
  await req("/api/contracts/emzame-login-settings", adminCookie, { method: "PUT", body: JSON.stringify({ mobile: "09123456789" }) }); // also drops the cached token
  const caseB = newCase();
  r = await gen(caseB);
  check(r.status === 201, "case B contract generated", JSON.stringify(r.body));
  const genB = Number(r.body.id);
  r = await send(genB);
  check(r.status === 502 && r.body.error === "provider_auth_failed", "REQUIRED_MOBILE surfaces as provider_auth_failed", JSON.stringify(r.body));
  g = grow(genB);
  check(String(g.error_message).startsWith("provider_auth_failed") && String(g.error_message).includes("وارد کردن موبایل اجباری است") && String(g.error_message).includes("REQUIRED_MOBILE"),
    "stored error includes Emzami persianMessage", JSON.stringify(g));
  for (let i = 0; i < 30 && !apiLogs.includes("وارد کردن موبایل اجباری است"); i++) await new Promise((res) => setTimeout(res, 100));
  check(apiLogs.includes("وارد کردن موبایل اجباری است"), "log includes Emzami persianMessage");
  r = await gen(caseB);
  check(r.status === 200 && Number(r.body.id) === genB, "generate reuses provider_auth_failed version whose stored error carries the message", JSON.stringify(r));

  // ---- admin overrides all three credentials ----
  r = await req("/api/contracts/emzame-login-settings", adminCookie, { method: "PUT", body: JSON.stringify({ nationalCode: "۰۰۷۹۵۴۲۳۱۶", password: "fixture-db-pass", mobile: "+989351112233" }) });
  check(r.status === 200 && r.body.nationalCode?.source === "settings" && r.body.password?.source === "settings" && r.body.mobile?.source === "settings", "admin saves all three login fields", JSON.stringify(r.body));
  const dump = JSON.stringify(r.body);
  check(!dump.includes("0079542316") && !dump.includes("fixture-db-pass") && !dump.includes("09351112233"), "PUT response never returns stored values");
  const rows = db.prepare("SELECT key,value FROM emzame_settings").all();
  check(rows.length === 3 && rows.every((x) => String(x.value).startsWith("v1:")) && !JSON.stringify(rows).includes("fixture-db-pass"), "all three stored sealed");
  r = await req("/api/contracts/emzame-login-settings", adminCookie, { method: "PUT", body: JSON.stringify({ nationalCode: "123" }) });
  check(r.status === 400 && r.body.error === "invalid_national_code", "invalid national code rejected", JSON.stringify(r.body));
  loginMode = "ok";
  await req("/api/contracts/emzame-login-settings", adminCookie, { method: "PUT", body: JSON.stringify({ mobile: "09351112233" }) });
  r = await send(genB);
  const lb2 = loginBodies.at(-1) || {};
  check(r.status === 200 && lb2.nationalCode === "0079542316" && lb2.password === "fixture-db-pass" && lb2.phoneNumber === "09351112233", "login uses admin-entered values (DB over env), mobile normalized", JSON.stringify({ status: r.status, keys: Object.keys(lb2), nc: lb2.nationalCode === "0079542316", mob: lb2.phoneNumber }));

  // ---- clearing DB value falls back to env ----
  r = await req("/api/contracts/emzame-login-settings", adminCookie, { method: "PUT", body: JSON.stringify({ nationalCode: "", password: "" }) });
  check(r.status === 200 && r.body.nationalCode?.source === "env" && r.body.password?.source === "env" && r.body.mobile?.source === "settings", "cleared DB values fall back to env", JSON.stringify(r.body));

  // ---- real terms mismatch still blocked ----
  const caseC = newCase();
  r = await gen(caseC);
  check(r.status === 201, "case C contract generated", JSON.stringify(r.body));
  const genC = Number(r.body.id);
  db.prepare("UPDATE contract_generations SET template_id=(SELECT id FROM contract_templates WHERE id<>? ORDER BY id LIMIT 1) WHERE id=?").run(templateId, genC); // real scope mismatch
  r = await gen(caseC);
  check(r.status === 409 && r.body.error === "application_primary_generation_mismatch", "real terms mismatch is still blocked with application_primary_generation_mismatch", JSON.stringify(r));
  db.prepare("UPDATE contract_generations SET status='failed',error_message='provider_auth_failed: REQUIRED_MOBILE | وارد کردن موبایل اجباری است' WHERE id=?").run(genC);
  r = await gen(caseC);
  check(r.status === 409 && r.body.error === "application_primary_generation_mismatch", "failed-at-auth version with changed terms is still blocked as mismatch", JSON.stringify(r));
  db.prepare("UPDATE contract_generations SET template_id=? WHERE id=?").run(templateId, genC);
  r = await gen(caseC);
  check(r.status === 200 && Number(r.body.id) === genC, "same failed version reused once terms match again", JSON.stringify(r));

  // ---- a failed version that did reach Emzami (has contract id) is not treated as reusable pre-upload failure ----
  const caseD = newCase();
  r = await gen(caseD);
  const genD = Number(r.body.id);
  db.prepare("UPDATE contract_generations SET status='failed',error_message='provider_auth_failed',provider_contract_id='pc-x' WHERE id=?").run(genD);
  r = await gen(caseD);
  check(r.status === 409, "failed version with an Emzami contract id and changed terms stays blocked", JSON.stringify(r));
} catch (e) {
  failures.push("exception"); console.log("ERR", e, apiLogs.slice(-2000));
} finally {
  api.kill("SIGTERM"); provider.close();
}
console.log("t1213 fixture: " + passed + " passed, " + failures.length + " failed");
process.exit(failures.length ? 1 : 0);
