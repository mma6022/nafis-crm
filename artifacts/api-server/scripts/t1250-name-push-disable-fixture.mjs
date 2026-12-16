// t1250: name push wrapped in CMD_DISABLEDEVICE → CMD_USER_WRQ → CMD_REFRESHDATA → CMD_ENABLEDEVICE with a guaranteed re-enable. Masked DB COPY + local ZK simulator only.
// Never a real device. Usage: MASKED_DB=/path/masked.db node scripts/run-bundled-fixture.mjs scripts/t1250-name-push-disable-fixture.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

const src = process.env.T869_FIXTURE_DB || process.env.MASKED_DB;
if (!src) { console.log("SKIP (set MASKED_DB to a masked copy)"); process.exit(0); }
if (path.resolve(src) === "/var/lib/nafisvam/customers.db" || fs.realpathSync(src) === "/var/lib/nafisvam/customers.db") throw new Error("REFUSE_LIVE_DB");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t1250np-"));
const dbPath = path.join(dir, "crm.db");
fs.copyFileSync(src, dbPath); fs.chmodSync(dbPath, 0o600);
const backupDir = path.join(dir, "attendance-device");
Object.assign(process.env, {
  CRM_DATABASE_PATH: dbPath, NODE_ENV: "production", LOG_LEVEL: "warn",
  OPENAI_API_KEY: "fixture-placeholder-not-a-key", SESSION_SECRET: "fixture-only-" + crypto.randomBytes(16).toString("hex"),
  ATTENDANCE_PULL_MS: "3600000", ATTENDANCE_DEVICE_BACKUP_DIR: backupDir,
  ATTENDANCE_TEMPLATE_READ_TIMEOUT_MS: "1500", ATTENDANCE_NAME_WRITE_TIMEOUT_MS: "800", ATTENDANCE_DEVICE_CMD_TIMEOUT_MS: "500",
});
process.env.AI_INTEGRATIONS_OPENAI_BASE_URL ||= "http://127.0.0.1:9";
process.env.AI_INTEGRATIONS_OPENAI_API_KEY ||= "fixture-placeholder";
globalThis.fetch = async () => { throw new Error("unexpected network call in t1250 fixture"); };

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

const FORBIDDEN = [11, 12, 14, 15, 1004, 1008, 1009, 202, 1999, 1500 /* never upload */, 1503 /* no template read */];
const DIS = zp.CMD_DISABLEDEVICE, EN = zp.CMD_ENABLEDEVICE, WRQ = zp.CMD_USER_WRQ, RF = zp.CMD_REFRESHDATA;
assert.equal(DIS, 1003); assert.equal(EN, 1002); assert.equal(WRQ, 8); assert.equal(RF, 1013);
const usersUnchanged = (sim) => { for (let i = 0; i < 4; i++) assert.ok(sim.state.usersRaw[i].equals(ORIGINAL[i]), "user " + (i + 1) + " unchanged"); };
const noForbidden = (sim) => { for (const c of FORBIDDEN) assert.ok(!sim.state.commands.includes(c), "forbidden command " + c); };
const order = (cmds, seq) => { let k = 0; for (const c of cmds) if (c === seq[k]) k++; return k === seq.length; };
const setup = async (cfg) => {
  const sim = await startZkSimulator({ rawUsers: ORIGINAL, templates: TEMPLATES, sizePrefix: true, ...cfg });
  att.saveSettings({ host: "127.0.0.1", port: sim.port, updatedBy: 1 });
  att.saveStaffIds([{ crmUserId: 1, deviceUserId: "2", devicePushName: "Abolghasemi" }, { crmUserId: 3, deviceUserId: "15", devicePushName: "Sara Test" }]);
  return sim;
};

await ok("success: disable → write → refresh → enable on one session; only user 2's name changed; device enabled; audit says reenabled", async () => {
  const sim = await setup({ writesNeedDisabled: true });
  try {
    const before = backups().length;
    const r = await dn.pushNames({ actorUserId: 1, encoding: "latin", crmUserIds: [1] });
    assert.equal(r.ok, true, JSON.stringify(r));
    assert.equal(r.deviceReenabled, true);
    assert.equal(sim.state.disabled, false);
    assert.equal(sim.state.disables, 1); assert.equal(sim.state.enables, 1);
    assert.equal(sim.state.connections, 1, "single session");
    const cmds = sim.state.sessionCommands[0];
    assert.ok(order(cmds, [zp.CMD_USERTEMP_RRQ, DIS, WRQ, RF, EN, zp.CMD_USERTEMP_RRQ]), "order " + cmds.join(","));
    // nothing else is sent while the device is disabled
    assert.deepEqual(cmds.slice(cmds.indexOf(DIS), cmds.indexOf(EN) + 1), [DIS, WRQ, RF, EN]);
    assert.equal(sim.state.writes.length, 1);
    assert.equal(zp.userRecordUserId(sim.state.writes[0]), "2");
    assert.equal(zp.userRecordName(sim.state.usersRaw[1]), "Abolghasemi");
    for (let i = 0; i < 4; i++) assert.ok(outsideNameEqual(sim.state.usersRaw[i], ORIGINAL[i]), "non-name bytes uid " + (i + 1));
    for (const i of [0, 2, 3]) assert.ok(sim.state.usersRaw[i].equals(ORIGINAL[i]), "other user untouched " + (i + 1));
    assert.equal(sim.state.created.length, 0);
    noForbidden(sim);
    assert.equal(backups().length, before + 1, "user table backed up before the write");
    const a = lastAudit(); assert.equal(a.outcome, "ok"); assert.equal(a.d.device.reenabled, true); assert.equal(a.d.device.disableSent, true);
    assert.deepEqual(a.d.device.enableAttempts, [{ how: "same_session", result: zp.CMD_ACK_OK }]);
    assert.ok(a.d.device.disabledMs < 2000, "short disabled window " + a.d.device.disabledMs);
  } finally { await sim.close(); }
});

await ok("write timeout: bounded, session closed, CMD_ENABLEDEVICE sent on a fresh connection, device enabled, audit records it", async () => {
  const sim = await setup({ writesHang: true });
  try {
    const t0 = Date.now();
    const r = await dn.pushNames({ actorUserId: 1, encoding: "latin", crmUserIds: [1] });
    const ms = Date.now() - t0;
    assert.equal(r.ok, false); assert.equal(r.error, "timeout");
    assert.equal(r.deviceReenabled, true);
    assert.ok(ms < 5000, "bounded: " + ms);
    assert.equal(sim.state.disabled, false, "device re-enabled");
    assert.equal(sim.state.connections, 2, "write session + one fresh enable session");
    assert.ok(!sim.state.sessionCommands[0].includes(EN), "no enable on the timed-out session (replies out of step)");
    assert.ok(sim.state.sessionCommands[1].includes(EN), "enable on the fresh session");
    assert.ok(!sim.state.sessionCommands[1].includes(WRQ), "no write retry");
    assert.equal(sim.state.commands.filter((c) => c === WRQ).length, 1, "exactly one write attempt");
    usersUnchanged(sim); noForbidden(sim);
    const a = lastAudit(); assert.equal(a.outcome, "timeout"); assert.equal(a.d.device.reenabled, true);
    assert.deepEqual(a.d.device.enableAttempts, [{ how: "fresh_session", result: zp.CMD_ACK_OK }]);
    assert.equal(a.d.items[0].detail, "write_sent");
  } finally { await sim.close(); }
});

await ok("dropped connection during the write: fails fast, enable attempted on a fresh connection, device enabled", async () => {
  const sim = await setup({ dropOnWrite: true });
  try {
    const t0 = Date.now();
    const r = await dn.pushNames({ actorUserId: 1, encoding: "latin", crmUserIds: [1] });
    const ms = Date.now() - t0;
    assert.equal(r.ok, false); assert.equal(r.error, "connection_closed");
    assert.equal(r.deviceReenabled, true);
    assert.ok(ms < 3000, "no write-timeout wait: " + ms);
    assert.equal(sim.state.disabled, false);
    assert.equal(sim.state.connections, 2);
    assert.equal(sim.state.commands.filter((c) => c === WRQ).length, 1, "exactly one write attempt");
    usersUnchanged(sim); noForbidden(sim);
    const a = lastAudit(); assert.equal(a.outcome, "connection_closed"); assert.equal(a.d.device.reenabled, true);
    assert.equal(a.d.device.enableAttempts[0].how, "fresh_session");
  } finally { await sim.close(); }
});

await ok("enable never answered: bounded attempts (1 same-session + " + dn.REENABLE_ATTEMPTS + " fresh), result not ok, audit says reenabled=false", async () => {
  const sim = await setup({ hangEnable: true });
  try {
    const t0 = Date.now();
    const r = await dn.pushNames({ actorUserId: 1, encoding: "latin", crmUserIds: [1] });
    const ms = Date.now() - t0;
    assert.equal(r.ok, false); assert.equal(r.deviceReenabled, false);
    assert.ok(ms < 10000, "bounded: " + ms);
    assert.equal(sim.state.commands.filter((c) => c === EN).length, 1 + dn.REENABLE_ATTEMPTS);
    assert.equal(sim.state.commands.filter((c) => c === WRQ).length, 1);
    const a = lastAudit(); assert.equal(a.d.device.reenabled, false); assert.equal(a.d.device.enableAttempts.length, 1 + dn.REENABLE_ATTEMPTS);
    assert.notEqual(a.outcome, "ok");
  } finally { await sim.close(); }
});

await ok("disable refused: no write is sent, enable still attempted, nothing changed", async () => {
  const sim = await setup({ rejectDisable: true });
  try {
    const r = await dn.pushNames({ actorUserId: 1, encoding: "latin", crmUserIds: [1] });
    assert.equal(r.ok, false); assert.equal(r.error, "disable_refused");
    assert.ok(!sim.state.commands.includes(WRQ));
    assert.ok(sim.state.commands.includes(EN));
    assert.equal(sim.state.disabled, false);
    usersUnchanged(sim);
  } finally { await sim.close(); }
});

await ok("read-only paths (preview / readDeviceUsers) never disable or enable the device", async () => {
  const sim = await setup({});
  try {
    await dn.readDeviceUsers(); await dn.previewNamePush("latin");
    assert.ok(!sim.state.commands.includes(DIS) && !sim.state.commands.includes(EN) && !sim.state.commands.includes(WRQ));
  } finally { await sim.close(); }
});

console.log("t1250 name-push disable/enable fixture: " + passed + "/6 passed (masked copy + simulator only)");
process.exit(passed === 6 ? 0 : 1);
