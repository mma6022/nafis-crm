// t1207: «پرسنل و شناسه دستگاه» + name push (flag.attendance_name_push_v1). Masked DB COPY + local ZK simulator only.
// Never a real device. Usage: MASKED_DB=/path/masked.db node scripts/run-bundled-fixture.mjs scripts/t1207-staff-ids-fixture.mjs
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";

const src = process.env.T869_FIXTURE_DB || process.env.MASKED_DB;
if (!src) { console.log("SKIP (set MASKED_DB to a masked copy)"); process.exit(0); }
if (path.resolve(src) === "/var/lib/nafisvam/customers.db" || fs.realpathSync(src) === "/var/lib/nafisvam/customers.db") throw new Error("REFUSE_LIVE_DB");
const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t1207-"));
const dbPath = path.join(dir, "crm.db");
fs.copyFileSync(src, dbPath); fs.chmodSync(dbPath, 0o600);
const backupDir = path.join(dir, "attendance-device");
const SESSION_SECRET = `fixture-only-${crypto.randomBytes(16).toString("hex")}-not-a-real-secret-0123456789`;
Object.assign(process.env, {
  CRM_DATABASE_PATH: dbPath, NODE_ENV: "production", LOG_LEVEL: "warn",
  OPENAI_API_KEY: "fixture-placeholder-not-a-key", SESSION_SECRET,
  ATTENDANCE_PULL_MS: "3600000", ATTENDANCE_DEVICE_BACKUP_DIR: backupDir,
  ATTENDANCE_NAME_PUSH_TEMPLATE_READ: "1", // t1237: keep testing the opt-in template-read path here; the default (skip) is covered by t1227
});
process.env.AI_INTEGRATIONS_OPENAI_BASE_URL ||= "http://127.0.0.1:9";
process.env.AI_INTEGRATIONS_OPENAI_API_KEY ||= "fixture-placeholder";
globalThis.fetch = async () => { throw new Error("unexpected network call in t1207 fixture"); };

let passed = 0;
const ok = async (name, fn) => { await fn(); passed++; console.log("ok -", name); };

const { queryRow, execute, executeChanges } = await import("../src/lib/crm-db.ts");
const att = await import("../src/lib/attendance.ts");
const dn = await import("../src/lib/attendance-device-names.ts");
const { startZkSimulator } = await import("../src/lib/zk-simulator.ts");
const zp = await import("../src/lib/zk-protocol.ts");
const attendanceRouter = (await import("../src/routes/attendance.ts")).default;

const sessionToken = (uid) => {
  const token = crypto.randomBytes(24).toString("base64url");
  const th = crypto.createHmac("sha256", SESSION_SECRET).update(token).digest("hex");
  const exp = new Date(Date.now() + 86400000).toISOString();
  execute("INSERT INTO auth_sessions(token_hash,user_id,expires_at,created_at) VALUES (?,?,?,?)", [th, uid, exp, new Date().toISOString()]);
  return token;
};

const adminToken = sessionToken(1);
const expertToken = sessionToken(2);

const call = (method, routePath, { uid = 1, token = adminToken, body = undefined, query = {} } = {}) => new Promise((resolve, reject) => {
  const layer = attendanceRouter.stack.find((l) => l.route?.path === routePath && l.route.methods[method.toLowerCase()]);
  if (!layer) return reject(new Error(`no route ${method} ${routePath}`));
  const handlers = layer.route.stack.map((s) => s.handle);
  let status = 200, json = undefined;
  const req = { method, params: {}, body, query, cookies: { crm_session: token }, log: { warn() {}, info() {}, error() {}, debug() {} }, header() { return undefined; } };
  const res = {
    locals: {},
    status(s) { status = s; return this; },
    json(b) { json = b; resolve({ status, json }); return this; },
    setHeader() { return this; },
  };
  const next = (err) => {
    if (err) return reject(err);
    const i = (res._i || 0);
    // run remaining — actually we'll chain below
  };
  void uid;
  const run = (i) => {
    if (i >= handlers.length) { resolve({ status, json }); return; }
    const r = handlers[i](req, res, (err) => { if (err) reject(err); else run(i + 1); });
    if (r && typeof r.then === "function") r.then(() => { if (json !== undefined || status !== 200) return; }).catch(reject);
  };
  // If a handler calls res.json, promise resolves. Chain via next.
  const rec = (i) => {
    if (json !== undefined) return;
    if (i >= handlers.length) { resolve({ status, json }); return; }
    try {
      const r = handlers[i](req, res, (err) => { if (err) reject(err); else rec(i + 1); });
      if (r && typeof r.then === "function") r.catch(reject);
    } catch (e) { reject(e); }
  };
  rec(0);
});

// raw 72-byte records shaped like the office LX19W: password, card, byte39=1, leftover bytes after the name NUL, PIN ≠ uid for one user
const rawUser = (uid, pin, name, { pwd = "", card = 0, garbage = false } = {}) => {
  const r = Buffer.alloc(72);
  r.writeUInt16LE(uid, 0); r.writeUInt8(0, 2);
  Buffer.from(pwd, "ascii").copy(r, 3);
  Buffer.from(name, "ascii").copy(r, 11);
  if (garbage) Buffer.from("ZZ", "ascii").copy(r, 11 + name.length + 1);
  r.writeUInt32LE(card, 35); r.writeUInt8(1, 39);
  Buffer.from(pin, "ascii").copy(r, 48);
  return r;
};
const RAW = [
  rawUser(1, "1", "Ali Tehrani", { card: 123456, garbage: true }),
  rawUser(2, "2", "Old Name Two", { pwd: "1234" }),
  rawUser(3, "15", "PinNotUid", { card: 99 }),
  rawUser(4, "4", "Untouched Person 24bytes"),
];
const TEMPLATES = [{ uid: 1, fid: 0, data: crypto.randomBytes(500) }, { uid: 2, fid: 1, data: crypto.randomBytes(480) }, { uid: 3, fid: 0, data: crypto.randomBytes(510) }];
const day = "2026-12-14";
const punchAt = new Date(Date.UTC(2026, 11, 14, 8, 40)); // device wall clock 08:40 Tehran
const sim = await startZkSimulator({ rawUsers: RAW, templates: TEMPLATES, sizePrefix: true,
  punches: [{ userId: "15", punchedAtDevice: punchAt, status: 0, punch: 1 }] });
const ORIGINAL = RAW.map((b) => Buffer.from(b));

execute("INSERT OR REPLACE INTO call_queue_settings(key, value, updated_at) VALUES (?, '1', datetime('now'))", [att.ATTENDANCE_FLAG]);
executeChanges("DELETE FROM call_queue_settings WHERE key=?", [att.ATTENDANCE_NAME_PUSH_FLAG]);
att.ensureAttendanceSchema();
att.saveSettings({ host: "127.0.0.1", port: sim.port, updatedBy: 1 });

await ok("CMD_USER_WRQ framing: 50 50 82 7d, length, command 8, 72-byte record", () => {
  const rec = zp.replaceUserName(ORIGINAL[1], Buffer.from("New", "ascii"));
  const w = zp.wrapTcp(zp.encodePayload(zp.CMD_USER_WRQ, 7, 3, rec));
  assert.equal(w.subarray(0, 4).toString("hex"), "5050827d");
  assert.equal(w.readUInt32LE(4), 8 + 72);
  const p = zp.decodePayload(w.subarray(8));
  assert.equal(p.command, 8); assert.equal(p.sessionId, 7); assert.equal(p.replyId, 3);
  assert.equal(p.checksum, zp.checksum(Buffer.concat([Buffer.from([8, 0, 0, 0, 7, 0, 3, 0]), rec])));
  assert.equal(p.data.length, 72);
});

await ok("name-only rewrite keeps every byte outside 11..34 (password, card, group, PIN, uid)", () => {
  for (const r of ORIGINAL) {
    const next = zp.replaceUserName(r, Buffer.from("Mohammad Abolghasemi", "ascii"));
    for (let i = 0; i < 72; i++) if (i < 11 || i > 34) assert.equal(next[i], r[i], "byte " + i);
    assert.equal(zp.userRecordName(next), "Mohammad Abolghasemi");
  }
  assert.throws(() => zp.replaceUserName(ORIGINAL[0], Buffer.alloc(25, 65)), /name_too_long/);
});

await ok("encoding: latin rejects Persian; utf8 cuts on a character boundary; transliteration suggests Latin", () => {
  assert.throws(() => zp.encodeDeviceName("محمد", "latin"), /name_not_latin/);
  assert.equal(zp.encodeDeviceName("Reza Kazemi", "latin").toString("ascii"), "Reza Kazemi");
  const u = zp.encodeDeviceName("محمد ابوالقاسمی نفیس", "utf8");
  assert.ok(u.length <= 24); assert.doesNotThrow(() => new TextDecoder("utf-8", { fatal: true }).decode(u));
  const t = zp.transliterateFa("محمد ابوالقاسمی");
  assert.match(t, /^[\x20-\x7e]+$/); assert.ok(t.length > 4 && t.length <= 24, t);
});

await ok("staff IDs: duplicate ID on two staff is refused; swap works; user 29 is never mapped", () => {
  assert.throws(() => att.saveStaffIds([{ crmUserId: 2, deviceUserId: "2" }, { crmUserId: 3, deviceUserId: "2" }]), /duplicate_device_id/);
  assert.throws(() => att.saveStaffIds([{ crmUserId: 2, deviceUserId: "2a" }]), /bad_device_id/);
  att.saveStaffIds([{ crmUserId: 2, deviceUserId: "2" }, { crmUserId: 3, deviceUserId: "15" }, { crmUserId: 29, deviceUserId: "4" }]);
  att.saveStaffIds([{ crmUserId: 2, deviceUserId: "15" }, { crmUserId: 3, deviceUserId: "2" }]);
  const m = att.listMap();
  assert.equal(m.find((x) => x.deviceUserId === "15")?.crmUserId, 2);
  assert.equal(m.find((x) => x.deviceUserId === "2")?.crmUserId, 3);
  assert.ok(!m.some((x) => x.crmUserId === 29));
  att.saveStaffIds([{ crmUserId: 2, deviceUserId: "2", devicePushName: "Reza Test" }, { crmUserId: 3, deviceUserId: "15", devicePushName: "Sara Test" }, { crmUserId: 6, deviceUserId: "999", devicePushName: "Nobody Here" }]);
  assert.throws(() => att.saveStaffIds([{ crmUserId: 8, deviceUserId: "2" }]), /device_id_taken/);
  const rows = dn.listStaffIds();
  assert.ok(!rows.some((r) => r.crmUserId === 29));
  assert.equal(rows.find((r) => r.crmUserId === 2)?.devicePushName, "Reza Test");
});

await ok("device users read (read-only): uid, PIN and current name; no write commands sent", async () => {
  const users = await dn.readDeviceUsers();
  assert.equal(users.length, 4);
  assert.deepEqual(users.find((u) => u.uid === 3), { uid: 3, userId: "15", name: "PinNotUid" });
  assert.ok(!sim.state.commands.includes(zp.CMD_USER_WRQ));
});

await ok("flag off blocks the push (function + route) and nothing is written", async () => {
  await assert.rejects(dn.pushNames({ actorUserId: 1, encoding: "latin" }), /flag_off/);
  const r = await call("POST", "/attendance/device-names/push", { body: { encoding: "latin" } });
  assert.equal(r.status, 403);
  const me = await call("GET", "/attendance/me");
  assert.equal(me.json.namePushEnabled, false);
  assert.ok(!sim.state.commands.includes(zp.CMD_USER_WRQ));
  assert.equal(sim.state.refreshed, 0);
  assert.ok(!fs.existsSync(backupDir) || fs.readdirSync(backupDir).length === 0);
});

await ok("preview lists will_update / not_on_device without writing", async () => {
  const p = await dn.previewNamePush("latin");
  const byId = Object.fromEntries(p.items.map((i) => [i.deviceUserId, i.status]));
  assert.equal(byId["2"], "will_update"); assert.equal(byId["15"], "will_update"); assert.equal(byId["999"], "not_on_device");
  assert.ok(!sim.state.commands.includes(zp.CMD_USER_WRQ));
});

await ok("flag on: backup first, name-only writes for existing uids, uid-not-found skipped, refresh, verified, audited", async () => {
  execute("INSERT OR REPLACE INTO call_queue_settings(key, value, updated_at) VALUES (?, '1', datetime('now'))", [att.ATTENDANCE_NAME_PUSH_FLAG]);
  const sm = await call("POST", "/attendance/device-names/push", { uid: 5, token: sessionToken(5), body: {} });
  assert.equal(sm.status, 403, "sales manager cannot push");
  const r = await call("POST", "/attendance/device-names/push", { body: { encoding: "latin" } });
  assert.equal(r.status, 200, JSON.stringify(r.json));
  const res = r.json;
  assert.equal(res.ok, true, JSON.stringify(res));
  assert.equal(res.templatesBefore, 3); assert.equal(res.templatesAfter, 3);
  const item = (pin) => res.items.find((i) => i.deviceUserId === pin);
  assert.equal(item("2").result, "updated"); assert.equal(item("15").result, "updated");
  assert.equal(item("999").result, "skipped"); assert.equal(item("999").detail, "not_on_device");
  assert.deepEqual(sim.state.created, [], "never creates users");
  assert.equal(sim.state.writes.length, 2);
  assert.equal(sim.state.refreshed, 1);
  const now = sim.state.usersRaw;
  assert.ok(now[0].equals(ORIGINAL[0]), "uid 1 untouched (incl. bytes after the name NUL)");
  assert.ok(now[3].equals(ORIGINAL[3]), "uid 4 untouched");
  for (const [i, nm] of [[1, "Reza Test"], [2, "Sara Test"]]) {
    assert.equal(zp.userRecordName(now[i]), nm);
    for (let b = 0; b < 72; b++) if (b < 11 || b > 34) assert.equal(now[i][b], ORIGINAL[i][b], "uid " + (i + 1) + " byte " + b);
  }
  // backup written BEFORE the first write, 0600, with raw users + templates
  const files = fs.readdirSync(backupDir);
  assert.equal(files.length, 1);
  const bf = path.join(backupDir, files[0]);
  assert.equal(fs.statSync(bf).mode & 0o777, 0o600);
  const bk = JSON.parse(fs.readFileSync(bf, "utf8"));
  assert.ok(Buffer.from(bk.users, "base64").equals(Buffer.concat(ORIGINAL)));
  assert.equal(zp.countTemplates(Buffer.from(bk.templates, "base64")), 3);
  const wi = sim.state.commands.indexOf(zp.CMD_USER_WRQ);
  const ti = sim.state.commands.indexOf(zp.CMD_PREPARE_BUFFER);
  assert.ok(ti >= 0 && ti < wi, "templates read before any write");
  for (const c of [11, 12, 14, 15, 1004, 1008, 1009, 202, 1999]) assert.ok(!sim.state.commands.includes(c), "forbidden command " + c);
  const a = queryRow("SELECT * FROM attendance_device_audit ORDER BY id DESC LIMIT 1");
  assert.equal(a.action, "name_push"); assert.equal(a.outcome, "ok"); assert.equal(a.actor_user_id, 1);
  assert.ok(JSON.parse(a.detail).items.length === 3);
  // a second push is a no-op (names already set)
  const again = await dn.pushNames({ actorUserId: 1, encoding: "latin" });
  assert.equal(again.ok, true);
  assert.equal(sim.state.writes.length, 2);
});

await ok("a refused write is reported as failed, never creates a user", async () => {
  const sim2 = await startZkSimulator({ rawUsers: ORIGINAL, templates: TEMPLATES, sizePrefix: true, rejectWrites: true });
  att.saveSettings({ host: "127.0.0.1", port: sim2.port, updatedBy: 1 });
  try {
    const r = await dn.pushNames({ actorUserId: 1, encoding: "latin" });
    assert.equal(r.ok, false); assert.equal(r.error, "write_refused");
    assert.ok(r.items.some((i) => i.result === "failed"));
    assert.ok(r.backupFile && fs.existsSync(r.backupFile));
    assert.deepEqual(sim2.state.created, []);
    assert.ok(sim2.state.usersRaw.every((b, i) => b.equals(ORIGINAL[i])));
  } finally { await sim2.close(); att.saveSettings({ host: "127.0.0.1", port: sim.port, updatedBy: 1 }); }
});

await ok("punches map to staff by device ID: board/report show the CRM staff name", async () => {
  const p = await att.pullLogs();
  assert.equal(p.ok, true, p.error);
  const b = att.todayBoard(new Date(Date.UTC(2026, 11, 14, 10, 0)), day);
  const person = b.people.find((x) => x.deviceUserId === "15");
  const crmName = queryRow("SELECT COALESCE(NULLIF(full_name,''), username) n FROM users WHERE id=3").n.trim();
  assert.equal(person?.crmUserId, 3); assert.equal(person?.name, crmName);
  assert.equal(person?.status, "present");
});

await ok("new routes: plain admin only; sales manager and experts get 403", async () => {
  const smToken = sessionToken(5);
  const expTok = sessionToken(2);
  for (const [m, p, body] of [["GET", "/attendance/staff-ids"], ["PUT", "/attendance/staff-ids", { entries: [] }], ["POST", "/attendance/device-users", {}], ["POST", "/attendance/device-names/preview", {}]]) {
    assert.equal((await call(m, p, { uid: 5, token: smToken, body })).status, 403, p);
    assert.equal((await call(m, p, { uid: 2, token: expTok, body })).status, 403, p);
  }
  const g = await call("GET", "/attendance/staff-ids");
  assert.equal(g.status, 200); assert.equal(g.json.namePushEnabled, true);
  const dup = await call("PUT", "/attendance/staff-ids", { body: { entries: [{ crmUserId: 2, deviceUserId: "1" }, { crmUserId: 3, deviceUserId: "1" }] } });
  assert.equal(dup.status, 400);
});

await sim.close();
console.log(`t1207 fixture: ${passed}/${passed} passed (masked copy + simulator only)`);
