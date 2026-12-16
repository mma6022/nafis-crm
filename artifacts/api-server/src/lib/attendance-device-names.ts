/**
 * t1207: «پرسنل و شناسه دستگاه» — read device users (read-only) and, behind flag.attendance_name_push_v1 (absent = OFF),
 * rewrite ONLY the name field (bytes 11..34 of the 72-byte record) of users that already exist on the device.
 * Before any write: full raw user list + fingerprint templates + free sizes are backed up to a 0600 file.
 * After: CMD_REFRESHDATA, read back, verify every other byte of every user is unchanged and the template count is unchanged.
 * Never creates users, never deletes/clears/sets time/reboots/enables/disables.
 */
import fs from "node:fs";
import path from "node:path";
import {
  ATTENDANCE_EXCLUDED_USER_IDS, deviceAudit, deviceBusy, deviceConnection, deviceLock, ensureAttendanceSchema,
  listMap, listStaff, namePushOn,
} from "./attendance";
import { ZkError, readRawUsers, withZkTcpSession, zkErrorCode, type ZkTcpSession } from "./zk-client";
import {
  CMD_ACK_OK, CMD_DB_RRQ, CMD_GET_FREE_SIZES, CMD_REFRESHDATA, CMD_USER_WRQ, FCT_FINGERTMP, USER_NAME_LEN, USER_NAME_OFF,
  countTemplates, encodeDeviceName, parseFreeSizes, rawUserRecords72, replaceUserName,
  userRecordName, userRecordUid, userRecordUserId, type DeviceNameEncoding,
} from "./zk-protocol";

export type DeviceUser = { uid: number; userId: string; name: string };

export function backupDir(): string {
  return process.env.ATTENDANCE_DEVICE_BACKUP_DIR || "/var/backups/nafisvam/attendance-device";
}

function connOpts() {
  const c = deviceConnection();
  return { host: c.host, port: c.port, commKey: c.commKey };
}

/** Read-only: users on the device (uid, user ID/PIN, current name). */
export async function readDeviceUsers(): Promise<DeviceUser[]> {
  if (deviceBusy()) throw new ZkError("busy");
  deviceLock.busy = true;
  try {
    return await withZkTcpSession(connOpts(), async (s) => rawUserRecords72(await readRawUsers(s)).map(toDeviceUser));
  } finally { deviceLock.busy = false; }
}

function toDeviceUser(rec: Buffer): DeviceUser {
  return { uid: userRecordUid(rec), userId: userRecordUserId(rec), name: userRecordName(rec) };
}

export type StaffIdRow = {
  crmUserId: number; name: string; username: string;
  deviceUserId: string | null; devicePushName: string | null;
};

/** Staff list for the page: every active CRM user (user 29 excluded) with its device ID and the name to push. */
export function listStaffIds(): StaffIdRow[] {
  ensureAttendanceSchema();
  const map = listMap();
  return listStaff().map((s) => {
    const m = map.find((x) => x.crmUserId === s.id);
    return {
      crmUserId: s.id, name: s.name, username: s.username,
      deviceUserId: m?.deviceUserId ?? null,
      devicePushName: m?.devicePushName ?? null,
    };
  });
}

export type PushPlanItem = {
  crmUserId: number; staffName: string; deviceUserId: string;
  currentName: string | null; newName: string; status: "will_update" | "unchanged" | "not_on_device" | "bad_name";
  error?: string;
};

function planFor(records: Buffer[], encoding: DeviceNameEncoding, onlyIds?: number[]): { items: PushPlanItem[]; targets: { item: PushPlanItem; rec: Buffer; next: Buffer }[] } {
  const staff = listStaffIds();
  const items: PushPlanItem[] = [];
  const targets: { item: PushPlanItem; rec: Buffer; next: Buffer }[] = [];
  for (const s of staff) {
    if (!s.deviceUserId) continue;
    if (onlyIds && !onlyIds.includes(s.crmUserId)) continue;
    if (ATTENDANCE_EXCLUDED_USER_IDS.includes(s.crmUserId)) continue;
    // r2 (Armita): never fall back to an automatic/transliterated name — only a name saved on this page is sent.
    const newName = (s.devicePushName || "").trim();
    const rec = records.find((r) => userRecordUserId(r) === s.deviceUserId);
    const item: PushPlanItem = { crmUserId: s.crmUserId, staffName: s.name, deviceUserId: s.deviceUserId, currentName: rec ? userRecordName(rec) : null, newName, status: "will_update" };
    if (!rec) { item.status = "not_on_device"; items.push(item); continue; }
    if (!newName) { item.status = "unchanged"; items.push(item); continue; } // empty field = keep the device's name
    let bytes: Buffer;
    try { bytes = encodeDeviceName(newName, encoding); }
    catch (e) { item.status = "bad_name"; item.error = (e as Error).message; items.push(item); continue; }
    const next = replaceUserName(rec, bytes);
    if (next.equals(rec)) { item.status = "unchanged"; items.push(item); continue; }
    items.push(item);
    targets.push({ item, rec, next });
  }
  return { items, targets };
}

/** Read-only preview for the confirm dialog. */
export async function previewNamePush(encoding: DeviceNameEncoding): Promise<{ items: PushPlanItem[]; deviceUsers: DeviceUser[] }> {
  if (deviceBusy()) throw new ZkError("busy");
  deviceLock.busy = true;
  try {
    return await withZkTcpSession(connOpts(), async (s) => {
      const recs = rawUserRecords72(await readRawUsers(s));
      return { items: planFor(recs, encoding).items, deviceUsers: recs.map(toDeviceUser) };
    });
  } finally { deviceLock.busy = false; }
}

async function readFreeSizes(s: ZkTcpSession) {
  const r = await s.request(CMD_GET_FREE_SIZES);
  if (r.command !== CMD_ACK_OK) return null;
  return parseFreeSizes(r.data);
}

export type PushResultItem = PushPlanItem & { result: "updated" | "skipped" | "failed"; detail?: string };
export type PushResult = { ok: boolean; error: string | null; backupFile: string | null; items: PushResultItem[]; templatesBefore: number | null; templatesAfter: number | null };

/**
 * Admin-only name push. Steps: read users + templates + sizes → write backup → CMD_USER_WRQ per target (copy of the
 * original record, name bytes only) → CMD_REFRESHDATA → read back + verify. Stops at the first refused write.
 */
export async function pushNames(opts: { actorUserId: number | null; encoding: DeviceNameEncoding; crmUserIds?: number[] }): Promise<PushResult> {
  ensureAttendanceSchema();
  if (!namePushOn()) throw Object.assign(new Error("flag_off"), { status: 403, publicMessage: "ارسال نام به دستگاه هنوز روشن نشده است." });
  if (deviceBusy()) return { ok: false, error: "busy", backupFile: null, items: [], templatesBefore: null, templatesAfter: null };
  const encoding: DeviceNameEncoding = opts.encoding === "utf8" ? "utf8" : "latin";
  deviceLock.busy = true;
  let backupFile: string | null = null;
  let items: PushResultItem[] = [];
  let templatesBefore: number | null = null;
  let templatesAfter: number | null = null;
  try {
    const result = await withZkTcpSession({ ...connOpts(), overallTimeoutMs: 240000 }, async (s) => {
      // 1) read everything we need to restore
      const usersRaw = await readRawUsers(s);
      const records = rawUserRecords72(usersRaw);
      const sizesBefore = await readFreeSizes(s);
      const templatesRaw = await s.requestBuffered(CMD_DB_RRQ, FCT_FINGERTMP);
      templatesBefore = countTemplates(templatesRaw);
      const plan = planFor(records, encoding, opts.crmUserIds);
      items = plan.items.map((i) => ({ ...i, result: "skipped" as const, detail: i.status }));
      if (!plan.targets.length) return { ok: true, error: null };
      // 2) backup before any write
      const dir = backupDir();
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      const stamp = new Date().toISOString().replace(/[:.]/g, "-");
      backupFile = path.join(dir, `device-users-${stamp}.json`);
      fs.writeFileSync(backupFile, JSON.stringify({
        kind: "attendance-device-backup-v1", at: new Date().toISOString(), reason: "name_push",
        recordSize: 72, users: usersRaw.toString("base64"), templates: templatesRaw.toString("base64"),
        templateCount: templatesBefore, freeSizes: sizesBefore,
      }), { mode: 0o600, flag: "wx" });
      const check = fs.readFileSync(backupFile, "utf8");
      if (!check.includes(usersRaw.toString("base64"))) throw new ZkError("backup_failed");
      // 3) name-only writes
      for (const t of plan.targets) {
        const r = await s.request(CMD_USER_WRQ, t.next);
        const it = items.find((x) => x.crmUserId === t.item.crmUserId)!;
        if (r.command !== CMD_ACK_OK) { it.result = "failed"; it.detail = "write_refused_" + r.command; return { ok: false, error: "write_refused" }; }
        it.result = "updated"; it.detail = "written";
      }
      const rf = await s.request(CMD_REFRESHDATA);
      if (rf.command !== CMD_ACK_OK) return { ok: false, error: "refresh_failed" };
      // 4) verify
      const after = rawUserRecords72(await readRawUsers(s));
      const sizesAfter = await readFreeSizes(s);
      templatesAfter = countTemplates(await s.requestBuffered(CMD_DB_RRQ, FCT_FINGERTMP));
      let ok = after.length === records.length && templatesAfter === templatesBefore
        && (!sizesBefore || !sizesAfter || (sizesAfter.fingers === sizesBefore.fingers && sizesAfter.users === sizesBefore.users));
      for (const rec of records) {
        const uid = userRecordUid(rec);
        const now = after.find((x) => userRecordUid(x) === uid);
        const t = plan.targets.find((x) => userRecordUid(x.rec) === uid);
        const expect = t ? t.next : rec;
        const same = Boolean(now && now.equals(expect));
        if (!same) {
          ok = false;
          if (t) { const it = items.find((x) => x.crmUserId === t.item.crmUserId)!; it.result = "failed"; it.detail = "verify_mismatch"; }
        }
      }
      // name bytes are the only allowed difference
      for (const t of plan.targets) {
        const diff = [...t.next.keys()].filter((i) => t.next[i] !== t.rec[i]);
        if (diff.some((i) => i < USER_NAME_OFF || i >= USER_NAME_OFF + USER_NAME_LEN)) ok = false;
      }
      return { ok, error: ok ? null : "verify_failed" };
    });
    deviceAudit(opts.actorUserId, "name_push", result.ok ? "ok" : (result.error ?? "failed"), {
      encoding, backupFile, templatesBefore, templatesAfter,
      items: items.map((i) => ({ crmUserId: i.crmUserId, deviceUserId: i.deviceUserId, result: i.result, detail: i.detail, newName: i.newName, oldName: i.currentName })),
    });
    return { ok: result.ok, error: result.error, backupFile, items, templatesBefore, templatesAfter };
  } catch (e) {
    const code = zkErrorCode(e);
    deviceAudit(opts.actorUserId, "name_push", code, { encoding, backupFile, items: items.map((i) => ({ crmUserId: i.crmUserId, result: i.result, detail: i.detail })) });
    return { ok: false, error: code, backupFile, items, templatesBefore, templatesAfter };
  } finally { deviceLock.busy = false; }
}
