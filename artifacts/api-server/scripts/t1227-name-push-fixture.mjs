// t1227: name push when the LX19W does not answer the fingerprint-template read. Masked DB COPY + local ZK simulator only.
// Never a real device. Usage: MASKED_DB=/path/masked.db node scripts/run-bundled-fixture.mjs scripts/t1227-name-push-fixture.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

const src = process.env.T869_FIXTURE_DB || process.env.MASKED_DB;
if (!src) { console.log("SKIP (set MASKED_DB to a masked copy)"); process.exit(0); }
if (path.resolve(src) === "/var/lib/nafisvam/customers.db" || fs.realpathSync(src) === "/var/lib/nafisvam/customers.db") throw new Error("REFUSE_LIVE_DB");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t1227np-"));
const dbPath = path.join(dir, "crm.db");
fs.copyFileSync(src, dbPath); fs.chmodSync(dbPath, 0o600);
const backupDir = path.join(dir, "attendance-device");
Object.assign(process.env, {
  CRM_DATABASE_PATH: dbPath, NODE_ENV: "production", LOG_LEVEL: "warn",
  OPENAI_API_KEY: "fixture-placeholder-not-a-key", SESSION_SECRET: "fixture-only-" + crypto.randomBytes(16).toString("hex"),
  ATTENDANCE_PULL_MS: "3600000", ATTENDANCE_DEVICE_BACKUP_DIR: backupDir,
  ATTENDANCE_TEMPLATE_READ_TIMEOUT_MS: "1500",
});
process.env.AI_INTEGRATIONS_OPENAI_BASE_URL ||= "http://127.0.0.1:9";
process.env.AI_INTEGRATIONS_OPENAI_API_KEY ||= "fixture-placeholder";
globalThis.fetch = async () => { throw new Error("unexpected network call in t1227 fixture"); };

let passed = 0;
const ok = async (name, fn) => { await fn(); passed++; console.log("ok -", name); };

const { queryRow, execute } = await import("../src/lib/crm-db.ts");
const att = await import("../src/lib/attendance.ts");
const dn = await import("../src/lib/attendance-device-names.ts");
const { startZkSimulator } = await import("../src/lib/zk-simulator.ts");
const zp = await import("../src/lib/zk-protocol.ts");
const attendanceRouter = (await import("../src/routes/attendance.ts")).default;
void attendanceRouter;

const rawUser = (uid, pin, name, { pwd = "", card = 0, priv = 0 } = {}) => {
  const r = Buffer.alloc(72);
  r.writeUInt16LE(uid, 0); r.writeUInt8(priv, 2);
  Buffer.from(pwd, "ascii").copy(r, 3);
  Buffer.from(name, "ascii").copy(r, 11);
  r.writeUInt32LE(card, 35); r.writeUInt8(1, 39);
  Buffer.from("grp", "ascii").copy(r, 40);
  Buffer.from(pin, "ascii").copy(r, 48);
  return r;
};
const RAW = [
  rawUser(1, "1", "Ali Tehrani", { card: 123456 }),
  rawUser(2, "2", "Mohammad Mahdi Abolghase", { pwd: "1234", priv: 14 }),
  rawUser(3, "15", "PinNotUid", { card: 99 }),
  rawUser(4, "4", "Untouched Person"),
];
const ORIGINAL = RAW.map((b) => Buffer.from(b));
const TEMPLATES = [{ uid: 1, fid: 0, data: crypto.randomBytes(300) }, { uid: 2, fid: 1, data: crypto.randomBytes(280) }];

execute("INSERT OR REPLACE INTO call_queue_settings(key, value, updated_at) VALUES (?, '1', datetime('now'))", [att.ATTENDANCE_FLAG]);
execute("INSERT OR REPLACE INTO call_queue_settings(key, value, updated_at) VALUES (?, '1', datetime('now'))", [att.ATTENDANCE_NAME_PUSH_FLAG]);
att.ensureAttendanceSchema();
// admin (crm 1) -> device 2, push name "mma"; another staff -> device 15
att.saveStaffIds([{ crmUserId: 1, deviceUserId: "2", devicePushName: "mma" }, { crmUserId: 3, deviceUserId: "15", devicePushName: "Sara Test" }]);

const lastAudit = () => { const a = queryRow("SELECT * FROM attendance_device_audit ORDER BY id DESC LIMIT 1"); return { ...a, d: JSON.parse(a.detail || "{}") }; };
const outsideNameEqual = (a, b) => { for (let i = 0; i < 72; i++) if ((i < 11 || i > 34) && a[i] !== b[i]) return false; return true; };
const backups = () => (fs.existsSync(backupDir) ? fs.readdirSync(backupDir).sort() : []);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

await ok("isNameOnlyChange: only bytes 11..34 may differ (uid, privilege, password, card, group, PIN identical)", () => {
  const r = ORIGINAL[1];
  assert.equal(dn.isNameOnlyChange(r, zp.replaceUserName(r, Buffer.from("mma"))), true);
  for (const byte of [0, 1, 2, 3, 10, 35, 38, 39, 40, 46, 47, 48, 71]) {
    const bad = zp.replaceUserName(r, Buffer.from("mma")); bad[byte] ^= 0x01;
    assert.equal(dn.isNameOnlyChange(r, bad), false, "byte " + byte);
  }
  assert.equal(dn.isNameOnlyChange(r, r.subarray(0, 28)), false);
});

await ok("template read timeout: name-only single-user push proceeds, raw user table backed up, audit says skipped_timeout", async () => {
  process.env.ATTENDANCE_NAME_PUSH_TEMPLATE_READ = "1"; // opt-in: the old bounded template read + fresh session path
  const sim = await startZkSimulator({ rawUsers: ORIGINAL, templates: TEMPLATES, sizePrefix: true, hangTemplates: true });
  att.saveSettings({ host: "127.0.0.1", port: sim.port, updatedBy: 1 });
  try {
    const before = backups().length;
    const t0 = Date.now();
    const r = await dn.pushNames({ actorUserId: 1, encoding: "latin", crmUserIds: [1] });
    const ms = Date.now() - t0;
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.templateBackup, "skipped_timeout");
    assert.equal(r.templatesBefore, null);
    assert.ok(ms < 1500 + 8000, "bounded: " + ms + " ms");
    // only device user 2 changed, and only its name bytes
    const now = sim.state.usersRaw;
    assert.equal(sim.state.writes.length, 1);
    assert.equal(zp.userRecordUserId(sim.state.writes[0]), "2");
    assert.equal(zp.userRecordName(now[1]), "mma");
    for (let i = 0; i < 4; i++) assert.ok(outsideNameEqual(now[i], ORIGINAL[i]), "non-name bytes uid " + (i + 1));
    for (const i of [0, 2, 3]) assert.ok(now[i].equals(ORIGINAL[i]), "other user " + (i + 1) + " untouched");
    assert.deepEqual(sim.state.created, []);
    // backup holds the raw user table from before the write
    const files = backups(); assert.equal(files.length, before + 1);
    const bk = JSON.parse(fs.readFileSync(path.join(backupDir, files[files.length - 1]), "utf8"));
    assert.ok(Buffer.from(bk.users, "base64").equals(Buffer.concat(ORIGINAL)));
    assert.equal(bk.templates, null); assert.equal(bk.templateBackup, "skipped_timeout");
    assert.equal(fs.statSync(path.join(backupDir, files[files.length - 1])).mode & 0o777, 0o600);
    const wi = sim.state.commands.indexOf(zp.CMD_USER_WRQ);
    assert.ok(wi > 0);
    for (const c of [11, 12, 14, 15, 1004, 1008, 1009, 202, 1999]) assert.ok(!sim.state.commands.includes(c), "forbidden command " + c);
    const a = lastAudit();
    assert.equal(a.outcome, "ok"); assert.equal(a.d.templateBackup, "skipped_timeout");
    assert.equal(a.d.items.filter((i) => i.result === "updated").length, 1);
    // sessions end cleanly: every connection is closed, and no CMD_EXIT was waited on after the timeout
    await sleep(200);
    assert.equal(sim.state.closed, sim.state.connections, "all sessions closed");
    assert.equal(sim.state.connections, 2, "one session for the snapshot, one fresh session for the write");
    // the next read (like the 3-minute sync) works right away
    const users = await dn.readDeviceUsers();
    assert.equal(users.find((u) => u.userId === "2").name, "mma");
  } finally { await sim.close(); delete process.env.ATTENDANCE_NAME_PUSH_TEMPLATE_READ; }
});

await ok("t1237 default: template read is never sent; device that stops answering writes after an unanswered template read still gets the name (single session)", async () => {
  delete process.env.ATTENDANCE_NAME_PUSH_TEMPLATE_READ;
  const sim = await startZkSimulator({ rawUsers: ORIGINAL, templates: TEMPLATES, sizePrefix: true, hangTemplates: true, writesHangAfterTemplateHang: true });
  att.saveSettings({ host: "127.0.0.1", port: sim.port, updatedBy: 1 });
  try {
    sim.state.usersRaw = ORIGINAL.map((b) => Buffer.from(b));
    att.saveStaffIds([{ crmUserId: 1, deviceUserId: "2", devicePushName: "Abolghasemi" }, { crmUserId: 3, deviceUserId: "15", devicePushName: "Sara Test" }]);
    const t0 = Date.now();
    const r = await dn.pushNames({ actorUserId: 1, encoding: "latin", crmUserIds: [1] });
    const ms = Date.now() - t0;
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.templateBackup, "skipped");
    assert.ok(ms < 5000, "no template wait: " + ms + " ms");
    assert.ok(!sim.state.commands.includes(zp.CMD_PREPARE_BUFFER), "template read not sent");
    assert.equal(sim.state.connections, 1, "single session");
    assert.equal(sim.state.writes.length, 1);
    assert.equal(zp.userRecordUserId(sim.state.writes[0]), "2");
    assert.equal(zp.userRecordName(sim.state.usersRaw[1]), "Abolghasemi");
    for (let i = 0; i < 4; i++) assert.ok(outsideNameEqual(sim.state.usersRaw[i], ORIGINAL[i]), "non-name bytes uid " + (i + 1));
    for (const c of [11, 12, 14, 15, 1004, 1008, 1009, 202, 1999]) assert.ok(!sim.state.commands.includes(c), "forbidden command " + c);
    const a = lastAudit(); assert.equal(a.outcome, "ok"); assert.equal(a.d.templateBackup, "skipped");
    await sleep(200);
    assert.equal(sim.state.closed, sim.state.connections, "all sessions closed");
    att.saveStaffIds([{ crmUserId: 1, deviceUserId: "2", devicePushName: "mma" }, { crmUserId: 3, deviceUserId: "15", devicePushName: "Sara Test" }]);
  } finally { await sim.close(); }
});

await ok("template read success path: templates backed up and counted, unchanged behaviour", async () => {
  process.env.ATTENDANCE_NAME_PUSH_TEMPLATE_READ = "1";
  const sim = await startZkSimulator({ rawUsers: ORIGINAL, templates: TEMPLATES, sizePrefix: true });
  att.saveSettings({ host: "127.0.0.1", port: sim.port, updatedBy: 1 });
  try {
    const r = await dn.pushNames({ actorUserId: 1, encoding: "latin" });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.templateBackup, "ok");
    assert.equal(r.templatesBefore, 2); assert.equal(r.templatesAfter, 2);
    assert.equal(sim.state.writes.length, 2, "all mapped users");
    const files = backups();
    const bk = JSON.parse(fs.readFileSync(path.join(backupDir, files[files.length - 1]), "utf8"));
    assert.equal(zp.countTemplates(Buffer.from(bk.templates, "base64")), 2);
    assert.equal(bk.templateBackup, "ok");
    assert.equal(sim.state.connections, 1, "single session when templates answer");
    const a = lastAudit(); assert.equal(a.outcome, "ok"); assert.equal(a.d.templateBackup, "ok");
    await sleep(200);
    assert.equal(sim.state.closed, sim.state.connections);
  } finally { await sim.close(); }
});

await ok("a non-name difference after the write is reported as a failure in the result and the audit", async () => {
  const sim = await startZkSimulator({ rawUsers: ORIGINAL, templates: TEMPLATES, sizePrefix: true, hangTemplates: true,
    afterWrite: (rec) => { const b = Buffer.from(rec); b[2] = b[2] ^ 0x0e; return b; } });
  att.saveSettings({ host: "127.0.0.1", port: sim.port, updatedBy: 1 });
  try {
    const r = await dn.pushNames({ actorUserId: 1, encoding: "latin", crmUserIds: [3] });
    assert.equal(r.ok, false); assert.equal(r.error, "verify_failed");
    const it = r.items.find((i) => i.crmUserId === 3);
    assert.equal(it.result, "failed"); assert.equal(it.detail, "non_name_change");
    const a = lastAudit(); assert.equal(a.outcome, "verify_failed");
    assert.ok(a.d.items.some((i) => i.detail === "non_name_change"));
  } finally { await sim.close(); }
});

await ok("single-user route push: crmUserIds limits the write to that staff member", async () => {
  const sim = await startZkSimulator({ rawUsers: ORIGINAL, templates: TEMPLATES, sizePrefix: true });
  att.saveSettings({ host: "127.0.0.1", port: sim.port, updatedBy: 1 });
  try {
    const r = await dn.pushNames({ actorUserId: 1, encoding: "latin", crmUserIds: [1] });
    assert.equal(r.ok, true);
    assert.equal(sim.state.writes.length, 1);
    assert.equal(zp.userRecordUserId(sim.state.writes[0]), "2");
    assert.equal(zp.userRecordName(sim.state.usersRaw[2]), "PinNotUid", "device 15 untouched");
  } finally { await sim.close(); }
});

console.log("t1227 name-push fixture: " + passed + "/" + passed + " passed (masked copy + simulator only)");
