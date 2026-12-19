import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import { spawn } from "node:child_process";
import { DatabaseSync } from "node:sqlite";

const SRC_DB = "/workspace/t861/masked.db";
const DIST_ENTRY = path.resolve(import.meta.dirname, "../dist/index.mjs");
assert.ok(fs.existsSync(SRC_DB), "masked.db not found at " + SRC_DB);
assert.ok(fs.existsSync(DIST_ENTRY), "dist/index.mjs not built; run pnpm build first");

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "sales-excel-fixture-"));
const dbPath = path.join(tmpDir, "test.db");
fs.copyFileSync(SRC_DB, dbPath);

const db = new DatabaseSync(dbPath);
db.function("crm_customer_mobile_key", (v) => String(v ?? "").replace(/\D/g, ""));
db.function("crm_customer_national_code_key", (v) => String(v ?? "").replace(/\D/g, ""));
const SECRET = "offline-fixture-secret-32-bytes-minimum-ok";

function tableHash(name) {
  const exists = db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name=?").get(name);
  if (!exists) return "MISSING";
  const rows = db.prepare(`SELECT * FROM ${name}`).all();
  return crypto.createHash("sha256").update(JSON.stringify(rows)).digest("hex");
}

const beforeTeamSalesCfg = tableHash("team_sales_config");
const beforeNotifSettings = tableHash("notification_settings");

// Insert two synthetic customers with real 0900 / 0990 numbers for matching tests
const insCust = db.prepare(
  "INSERT INTO customers(name, phone, salesperson_id, status, created_at) VALUES(?,?,?,'in_progress',?)"
);
const nowIso = new Date().toISOString();
const c0900Id = Number(insCust.run("مشتری تست صفرنهصد", "09001234567", 3, nowIso).lastInsertRowid);
const c0990Id = Number(insCust.run("مشتری تست صفرنهصدونود", "09901234567", 4, nowIso).lastInsertRowid);

// Pick an existing non-merged customer for CRM ID matching
const existingCust = db.prepare(
  "SELECT id, name, phone, salesperson_id FROM customers WHERE merged_into_customer_id IS NULL AND id NOT IN (?,?) AND salesperson_id IS NOT NULL ORDER BY id LIMIT 1"
).get(c0900Id, c0990Id);
assert.ok(existingCust, "Expected at least one existing customer in masked.db");

// Create valid session tokens directly in sessions table (matching auth.ts)
function makeSessionCookie(userId) {
  const token = crypto.randomBytes(32).toString("base64url");
  const hash = crypto.createHmac("sha256", SECRET).update(token).digest("hex");
  const expires = new Date(Date.now() + 3600_000).toISOString();
  db.prepare("INSERT INTO auth_sessions(token_hash, user_id, expires_at, created_at) VALUES(?,?,?,?)").run(
    hash, userId, expires, nowIso
  );
  return `crm_session=${token}`;
}

const adminCookie = makeSessionCookie(1); // admin
const smCookie = makeSessionCookie(5);    // sales_manager (mhmab)
const spCookie = makeSessionCookie(2);    // salesperson (s.hasani, salesperson_id=3)

// Ensure flag is OFF initially
db.prepare("DELETE FROM call_queue_settings WHERE key='flag.sales_excel_daily_tasks_v1'").run();

// Start real server on ephemeral port
const PORT = 34000 + Math.floor(Math.random() * 10000);
const child = spawn(process.execPath, [DIST_ENTRY], {
  env: {
    ...process.env,
    NODE_ENV: "test",
    PORT: String(PORT),
    CRM_DATABASE_PATH: dbPath,
    SESSION_SECRET: SECRET,
    DISABLE_BACKGROUND_JOBS: "1",
    AI_INTEGRATIONS_OPENAI_BASE_URL: "http://127.0.0.1:1",
    AI_INTEGRATIONS_OPENAI_API_KEY: "offline-dummy",
  },
  stdio: ["ignore", "pipe", "pipe"],
});

let logs = "";
child.stdout.on("data", (d) => { logs += d.toString(); });
child.stderr.on("data", (d) => { logs += d.toString(); });

const base = `http://127.0.0.1:${PORT}`;

async function waitReady() {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(`${base}/api/healthz`);
      if (r.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error("Server failed to start:\n" + logs);
}

async function api(p, opts = {}) {
  const r = await fetch(`${base}${p}`, {
    ...opts,
    headers: { ...(opts.headers || {}) },
  });
  const ct = r.headers.get("content-type") || "";
  const body = ct.includes("application/json") ? await r.json() : await r.arrayBuffer();
  return { status: r.status, headers: r.headers, body };
}

let passed = 0;
function ok(label, cond) {
  assert.ok(cond, "FAILED: " + label);
  passed++;
  console.log("PASS:", label);
}

try {
  await waitReady();

  // 1. Flag OFF checks
  {
    const me = await api("/api/sales-excel-tasks/me", { headers: { Cookie: adminCookie } });
    ok("Flag OFF: /me returns 200 with enabled:false", me.status === 200 && me.body.enabled === false && me.body.canUse === false);
    const meta = await api("/api/sales-excel-tasks/meta", { headers: { Cookie: adminCookie } });
    ok("Flag OFF: /meta returns 404", meta.status === 404);
    const acc = await api("/api/sales-excel-tasks/access", { headers: { Cookie: adminCookie } });
    ok("Flag OFF: /access returns 404", acc.status === 404);
  }

  // Enable flag ON
  db.prepare("INSERT OR REPLACE INTO call_queue_settings(key, value, updated_at) VALUES('flag.sales_excel_daily_tasks_v1','1',?)").run(nowIso);

  // 2. Permission model checks
  {
    const adminMe = await api("/api/sales-excel-tasks/me", { headers: { Cookie: adminCookie } });
    ok("Flag ON: admin gets enabled:true, canUse:true, canManageAccess:true",
      adminMe.status === 200 && adminMe.body.enabled === true && adminMe.body.canUse === true && adminMe.body.canManageAccess === true);

    const smMe = await api("/api/sales-excel-tasks/me", { headers: { Cookie: smCookie } });
    ok("Flag ON: ungranted sales_manager gets canUse:false", smMe.status === 200 && smMe.body.canUse === false);

    const smMetaDenied = await api("/api/sales-excel-tasks/meta", { headers: { Cookie: smCookie } });
    ok("Flag ON: ungranted sales_manager gets 403 on /meta", smMetaDenied.status === 403);

    const spMetaDenied = await api("/api/sales-excel-tasks/meta", { headers: { Cookie: spCookie } });
    ok("Flag ON: ungranted salesperson gets 403 on /meta", spMetaDenied.status === 403);

    // Admin grants direct access to user 5 (sales_manager)
    const grantRes = await api("/api/sales-excel-tasks/access/5", {
      method: "PUT",
      headers: { Cookie: adminCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ granted: true }),
    });
    ok("Admin grants direct access to sales_manager (user 5)", grantRes.status === 200 && grantRes.body.users.some((u) => u.id === 5 && u.hasDirectGrant === true));

    const smMeGranted = await api("/api/sales-excel-tasks/me", { headers: { Cookie: smCookie } });
    ok("Granted sales_manager now gets canUse:true, canManageAccess:false", smMeGranted.status === 200 && smMeGranted.body.canUse === true && smMeGranted.body.canManageAccess === false);

    const smMetaOk = await api("/api/sales-excel-tasks/meta", { headers: { Cookie: smCookie } });
    ok("Granted sales_manager gets 200 on /meta with experts & plans", smMetaOk.status === 200 && smMetaOk.body.experts.length > 0 && smMetaOk.body.plans.length > 0);

    const smAccessDenied = await api("/api/sales-excel-tasks/access", { headers: { Cookie: smCookie } });
    ok("Granted non-admin still gets 403 on /access management", smAccessDenied.status === 403);

    // Revoke access
    const revokeRes = await api("/api/sales-excel-tasks/access/5", {
      method: "PUT",
      headers: { Cookie: adminCookie, "Content-Type": "application/json" },
      body: JSON.stringify({ granted: false }),
    });
    ok("Admin revokes direct access from user 5", revokeRes.status === 200 && revokeRes.body.users.some((u) => u.id === 5 && u.hasDirectGrant === false));

    const smAfterRevoke = await api("/api/sales-excel-tasks/meta", { headers: { Cookie: smCookie } });
    ok("Revoked user gets 403 again", smAfterRevoke.status === 403);
  }

  // 3. Template download (.xlsx)
  {
    const tpl = await api("/api/sales-excel-tasks/template.xlsx", { headers: { Cookie: adminCookie } });
    const bytes = new Uint8Array(tpl.body);
    ok("Template .xlsx returns 200 with PK zip magic bytes", tpl.status === 200 && bytes[0] === 0x50 && bytes[1] === 0x4b);
  }

  // 4. Parse .xlsx with Persian digits, 0900, +98990, CRM ID, duplicate, unmatched & extra columns
  const JSZip = (await import("jszip")).default;
  async function makeSimpleXlsx(rows) {
    const zip = new JSZip();
    const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    const colL = (i) => String.fromCharCode(65 + i);
    const sheetRows = rows.map((r, ri) =>
      `<row r="${ri + 1}">${r.map((v, ci) => `<c r="${colL(ci)}${ri + 1}" t="inlineStr"><is><t>${esc(v)}</t></is></c>`).join("")}</row>`
    ).join("");
    zip.file("[Content_Types].xml", `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>`);
    zip.file("_rels/.rels", `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`);
    zip.file("xl/workbook.xml", `<?xml version="1.0" encoding="UTF-8"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`);
    zip.file("xl/_rels/workbook.xml.rels", `<?xml version="1.0" encoding="UTF-8"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`);
    zip.file("xl/worksheets/sheet1.xml", `<?xml version="1.0" encoding="UTF-8"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${sheetRows}</sheetData></worksheet>`);
    return Buffer.from(await zip.generateAsync({ type: "nodebuffer" }));
  }

  const faDigits = (v) => String(v).replace(/[0-9]/g, (d) => "۰۱۲۳۴۵۶۷۸۹"[Number(d)]);
  const xlsxBuf = await makeSimpleXlsx([
    ["شماره موبایل", "شناسه مشتری", "کمپین", "توضیح اکسل"],
    ["۰۹۰۰۱۲۳۴۵۶۷", "", "کمپین پاییز", "مشتری ویژه صفرنهصد"],
    ["+989901234567", "", "کمپین بهار", "مشتری صفرنهصدونود"],
    ["", faDigits(existingCust.id), "کمپین شناسه", "تطبیق با شناسه فارسی"],
    ["09001234567", "", "تکراری", "باید تکراری علامت بخورد"],
    ["09199998877", "", "ناموجود", "در سامانه نیست"],
  ]);

  {
    const fd = new FormData();
    fd.append("file", new Blob([xlsxBuf], { type: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" }), "customers-test.xlsx");
    const parseRes = await api("/api/sales-excel-tasks/parse", { method: "POST", headers: { Cookie: adminCookie }, body: fd });
    ok("Parse .xlsx returns 200", parseRes.status === 200);
    const b = parseRes.body;
    ok("Summary counts exact (total=5, matched=3, unmatched=1, duplicate=1)",
      b.summary.total === 5 && b.summary.matched === 3 && b.summary.unmatched === 1 && b.summary.duplicate === 1);
    ok("0900 Persian-digit customer matched by mobile",
      b.rows[0].status === "matched" && b.rows[0].matchedBy === "mobile" && b.rows[0].customerId === c0900Id);
    ok("+98990 customer matched by mobile",
      b.rows[1].status === "matched" && b.rows[1].matchedBy === "mobile" && b.rows[1].customerId === c0990Id);
    ok("Persian-digit CRM ID matched by crm_id",
      b.rows[2].status === "matched" && b.rows[2].matchedBy === "crm_id" && b.rows[2].customerId === existingCust.id);
    ok("Extra Excel columns preserved in excelData",
      b.rows[0].excelData["کمپین"] === "کمپین پاییز" && b.rows[0].excelData["توضیح اکسل"] === "مشتری ویژه صفرنهصد");
    ok("Duplicate & unmatched rows classified properly",
      b.rows[3].status === "duplicate" && b.rows[4].status === "unmatched");
  }

  // 5. Parse CSV with UTF-8 BOM & semicolon delimiter
  {
    const csvText = "\uFEFFتلفن همراه;یادداشت\n09001234567;پیگیری سی‌اس‌وی\n";
    const fd = new FormData();
    fd.append("file", new Blob([csvText], { type: "text/csv" }), "list.csv");
    const csvRes = await api("/api/sales-excel-tasks/parse", { method: "POST", headers: { Cookie: adminCookie }, body: fd });
    ok("Parse CSV with BOM & semicolon matches 0900 customer",
      csvRes.status === 200 && csvRes.body.summary.matched === 1 && csvRes.body.rows[0].customerId === c0900Id && csvRes.body.rows[0].excelData["یادداشت"] === "پیگیری سی‌اس‌وی");
  }

  // 6. Apply expert edit + add selected customers to today's daily tasks
  {
    const applyRes = await api("/api/sales-excel-tasks/apply", {
      method: "POST",
      headers: { Cookie: adminCookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        fileName: "customers-test.xlsx",
        addToDailyTasks: true,
        taskNote: "پیگیری فوری از اکسل مدیریت فروش",
        items: [
          { customerId: c0900Id, selected: true, newSalespersonId: 5, excelNote: "کمپین پاییز" },
          { customerId: c0990Id, selected: true, excelNote: "کمپین بهار" },
        ],
      }),
    });
    ok("Apply returns 200 with expertsUpdated=1 and tasksAdded=2",
      applyRes.status === 200 && applyRes.body.expertsUpdated === 1 && applyRes.body.tasksAdded === 2 && applyRes.body.tasksSkippedDuplicate === 0);

    const updatedCust = db.prepare("SELECT salesperson_id FROM customers WHERE id=?").get(c0900Id);
    ok("DB customers.salesperson_id updated to 5", updatedCust.salesperson_id === 5);

    const dpItem = db.prepare(
      "SELECT i.id, i.reason, i.key_note, i.source, i.status, p.salesperson_id, p.day FROM dp_items i JOIN dp_plans p ON p.id=i.plan_id WHERE i.customer_id=? ORDER BY i.id DESC LIMIT 1"
    ).get(c0900Id);
    ok("dp_items row created for today for updated expert (salesperson_id=5)",
      dpItem && dpItem.salesperson_id === 5 && dpItem.day === applyRes.body.today && dpItem.status === "pending" && dpItem.reason === "پیگیری فوری از اکسل مدیریت فروش");

    // 7. Duplicate protection: re-applying same customers skips duplicates
    const dupRes = await api("/api/sales-excel-tasks/apply", {
      method: "POST",
      headers: { Cookie: adminCookie, "Content-Type": "application/json" },
      body: JSON.stringify({
        fileName: "customers-test.xlsx",
        addToDailyTasks: true,
        items: [
          { customerId: c0900Id, selected: true },
          { customerId: c0990Id, selected: true },
        ],
      }),
    });
    ok("Duplicate prevention: second apply skips both customers (tasksAdded=0, tasksSkippedDuplicate=2)",
      dupRes.status === 200 && dupRes.body.tasksAdded === 0 && dupRes.body.tasksSkippedDuplicate === 2);
  }

  // 8. Standing safety check: team_sales_config & notification_settings untouched
  ok("team_sales_config untouched", tableHash("team_sales_config") === beforeTeamSalesCfg);
  ok("notification_settings untouched", tableHash("notification_settings") === beforeNotifSettings);

  console.log(`\nALL ${passed}/${passed} OFFLINE FIXTURE TESTS PASSED!`);
} finally {
  child.kill("SIGTERM");
  db.close();
  fs.rmSync(tmpDir, { recursive: true, force: true });
}
