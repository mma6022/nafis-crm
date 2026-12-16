/**
 * t1207: «پرسنل و شناسه دستگاه» — read device users (read-only) and, behind flag.attendance_name_push_v1 (absent = OFF),
 * rewrite ONLY the name field (bytes 11..34 of the 72-byte record) of users that already exist on the device.
 * Before any write: full raw user list + fingerprint templates + free sizes are backed up to a 0600 file.
 * After: CMD_REFRESHDATA, read back, verify every other byte of every user is unchanged and the template count is unchanged.
 * Never creates users, never deletes/clears/sets time/reboots.
 * t1250 (Mohammad 2026-12-16 15:11 Tehran «مجاز است، اصلاح را منتشر کن و یک بار تست کن»): the office LX19W only answers
 * CMD_USER_WRQ while the device is disabled, so the write is wrapped in CMD_DISABLEDEVICE → CMD_USER_WRQ →
 * CMD_REFRESHDATA → CMD_ENABLEDEVICE. The enable is guaranteed: always attempted (finally), on a fresh connection when the
 * write session timed out or was dropped, with bounded attempts; the audit row records whether the re-enable succeeded.
 */
import fs from "node:fs";
import path from "node:path";
import {
  ATTENDANCE_EXCLUDED_USER_IDS, deviceAudit, deviceBusy, deviceConnection, deviceLock, ensureAttendanceSchema,
  listMap, listStaff, namePushOn,
} from "./attendance";
import { ZkError, readRawUsers, withZkTcpSession, zkErrorCode, type ZkTcpSession } from "./zk-client";
import {
  CMD_ACK_OK, CMD_DB_RRQ, CMD_DISABLEDEVICE, CMD_ENABLEDEVICE, CMD_GET_FREE_SIZES, CMD_REFRESHDATA, CMD_USER_WRQ, FCT_FINGERTMP, USER_NAME_LEN, USER_NAME_OFF,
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
/** t1227: "ok" = templates read and counted; "skipped_timeout" = the LX19W did not answer the template read in time. */
export type TemplateBackupStatus = "ok" | "skipped_timeout" | "skipped_error" | "skipped";
export type PushResult = {
  ok: boolean; error: string | null; backupFile: string | null; items: PushResultItem[];
  templatesBefore: number | null; templatesAfter: number | null; templateBackup?: TemplateBackupStatus;
  /** t1250: null = the device was never disabled (nothing to re-enable); true/false = re-enable confirmed or not. */
  deviceReenabled?: boolean | null;
};

/** t1250: short bounds for the disable / refresh / enable replies and for the name write (the disabled window). */
const envMs = (name: string, dflt: number) => (Number(process.env[name]) > 0 ? Number(process.env[name]) : dflt);
export const deviceCmdTimeoutMs = () => envMs("ATTENDANCE_DEVICE_CMD_TIMEOUT_MS", 3000);
export const nameWriteTimeoutMs = () => envMs("ATTENDANCE_NAME_WRITE_TIMEOUT_MS", 5000);
export const REENABLE_ATTEMPTS = 3;
const sleepMs = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** t1250: what happened to the device's enabled state during one push. */
export type DeviceGuard = {
  disableSent: boolean; disableReply: number | string | null;
  enabled: boolean; enableAttempts: { how: "same_session" | "fresh_session"; result: number | string }[];
  disabledMs: number | null;
};

/** t1227: bound for the optional fingerprint-template read (the LX19W never answers it; ≈60 s before). */
/** t1237: the template read is skipped unless ATTENDANCE_NAME_PUSH_TEMPLATE_READ=1 (diagnostic opt-in only). */
export const skipTemplateRead = () => process.env.ATTENDANCE_NAME_PUSH_TEMPLATE_READ !== "1";

export const TEMPLATE_READ_TIMEOUT_MS = Number(process.env.ATTENDANCE_TEMPLATE_READ_TIMEOUT_MS) > 0
  ? Number(process.env.ATTENDANCE_TEMPLATE_READ_TIMEOUT_MS) : 20000;

/**
 * t1227: true when "next" is "rec" with ONLY the 24 name bytes (11..34) possibly changed, i.e. uid@0, privilege@2,
 * password@3..10, card@35..38, group@40..46, user_id@48..71 and the reserved bytes are byte-identical.
 */
export function isNameOnlyChange(rec: Buffer, next: Buffer): boolean {
  if (rec.length !== 72 || next.length !== 72) return false;
  for (let i = 0; i < 72; i++) {
    if (i >= USER_NAME_OFF && i < USER_NAME_OFF + USER_NAME_LEN) continue;
    if (rec[i] !== next[i]) return false;
  }
  return true;
}

type TemplateRead = { raw: Buffer | null; count: number | null; status: TemplateBackupStatus };

/** Optional: read fingerprint templates with a bounded timeout. Never throws. */
async function readTemplatesOptional(s: ZkTcpSession): Promise<TemplateRead> {
  try {
    const raw = await s.requestBuffered(CMD_DB_RRQ, FCT_FINGERTMP, 0, { timeoutMs: TEMPLATE_READ_TIMEOUT_MS });
    return { raw, count: countTemplates(raw), status: "ok" };
  } catch (e) {
    return { raw: null, count: null, status: zkErrorCode(e) === "timeout" ? "skipped_timeout" : "skipped_error" };
  }
}

const sameRecords = (a: Buffer[], b: Buffer[]) =>
  a.length === b.length && a.every((r) => { const o = b.find((x) => userRecordUid(x) === userRecordUid(r)); return Boolean(o && o.equals(r)); });

type Outcome = { ok: boolean; error: string | null };
type Snapshot = { usersRaw: Buffer; records: Buffer[]; sizesBefore: Awaited<ReturnType<typeof readFreeSizes>>; tpl: TemplateRead };

/**
 * Admin-only name push. Steps: read users + sizes → optional bounded template read → plan → check every target is a
 * name-only change → write backup (raw user table always; templates when readable) → CMD_USER_WRQ per target (byte copy
 * of the original record, name bytes only) → CMD_REFRESHDATA → read back + verify only names changed.
 * Stops at the first refused write.
 *
 * t1227: the fingerprint templates are only a safety backup/consistency check; a name-only CMD_USER_WRQ re-sends the
 * original record with the name bytes replaced, so templates are never needed to perform the write. If the template
 * read fails or times out, that session is closed (TCP close, no CMD_EXIT wait) and the push continues in a fresh
 * session, after re-reading the users and confirming they are unchanged since the backup snapshot.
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
  let templateBackup: TemplateBackupStatus | undefined;
  let templateAfterStatus: TemplateBackupStatus | undefined;
  const guard: DeviceGuard = { disableSent: false, disableReply: null, enabled: false, enableAttempts: [], disabledMs: null };
  let disabledAt = 0;
  try {
    let result: Outcome;
    try {
    // Phase A: snapshot + optional template read (+ write + verify when templates answered normally).
    const phaseA = await withZkTcpSession({ ...connOpts(), overallTimeoutMs: 240000 }, async (s) => {
      const usersRaw = await readRawUsers(s);
      const records = rawUserRecords72(usersRaw);
      const sizesBefore = await readFreeSizes(s);
      // t1237: do NOT send the fingerprint-template read at all. On the office LX19W it is never answered, and after it
      // the device stopped answering CMD_USER_WRQ on the fresh session (live 2026-12-16 13:39/13:45 Tehran: backup written,
      // then timeout 8.0 s later = the write reply timeout, item still "skipped"). Name-only writes never need templates.
      const tpl: TemplateRead = skipTemplateRead()
        ? { raw: null, count: null, status: "skipped" }
        : await readTemplatesOptional(s);
      if ((tpl.status !== "ok" && tpl.status !== "skipped") || s.timedOut()) {
        // Do not send anything else on a session whose replies may be out of step.
        return { usersRaw, records, sizesBefore, tpl, done: null as Outcome | null };
      }
      const done = await writeAndVerify(s, { usersRaw, records, sizesBefore, tpl });
      return { usersRaw, records, sizesBefore, tpl, done };
    });
    if (phaseA.done) {
      result = phaseA.done;
    } else {
      // Phase B: fresh session after the template read failed. Users must still equal the snapshot.
      result = await withZkTcpSession({ ...connOpts(), overallTimeoutMs: 240000 }, async (s) => {
        const again = rawUserRecords72(await readRawUsers(s));
        if (!sameRecords(phaseA.records, again)) return { ok: false, error: "device_changed" };
        return writeAndVerify(s, { usersRaw: phaseA.usersRaw, records: phaseA.records, sizesBefore: phaseA.sizesBefore, tpl: phaseA.tpl });
      });
    }
    } catch (e) {
      result = { ok: false, error: zkErrorCode(e) };
    }
    // t1250: guaranteed re-enable. The write session is closed by now; if the device was (possibly) disabled and the
    // enable was not confirmed on that session, send CMD_ENABLEDEVICE on a fresh connection, bounded attempts.
    if (guard.disableSent && !guard.enabled) {
      for (let attempt = 1; attempt <= REENABLE_ATTEMPTS && !guard.enabled; attempt++) {
        await sleepMs(500 * attempt);
        try {
          const t = deviceCmdTimeoutMs();
          const en = await withZkTcpSession({ ...connOpts(), timeoutMs: t, dataTimeoutMs: t, overallTimeoutMs: 4 * t }, (s) =>
            s.request(CMD_ENABLEDEVICE, undefined, { timeoutMs: t }));
          guard.enableAttempts.push({ how: "fresh_session", result: en.command });
          if (en.command === CMD_ACK_OK) guard.enabled = true;
        } catch (e) {
          guard.enableAttempts.push({ how: "fresh_session", result: zkErrorCode(e) });
        }
      }
      if (guard.disabledMs == null || guard.enabled) guard.disabledMs = Date.now() - disabledAt;
      if (!guard.enabled && result.ok) result = { ok: false, error: "enable_unconfirmed" };
    }
    const deviceReenabled = guard.disableSent ? guard.enabled : null;
    deviceAudit(opts.actorUserId, "name_push", result.ok ? "ok" : (result.error ?? "failed"), {
      encoding, backupFile, templatesBefore, templatesAfter, templateBackup, templateAfter: templateAfterStatus,
      device: { ...guard, reenabled: deviceReenabled },
      items: items.map((i) => ({ crmUserId: i.crmUserId, deviceUserId: i.deviceUserId, result: i.result, detail: i.detail, newName: i.newName, oldName: i.currentName })),
    });
    return { ok: result.ok, error: result.error, backupFile, items, templatesBefore, templatesAfter, templateBackup, deviceReenabled };
  } finally { deviceLock.busy = false; }

  async function writeAndVerify(s: ZkTcpSession, snap: Snapshot): Promise<Outcome> {
    const { usersRaw, records, sizesBefore, tpl } = snap;
    templatesBefore = tpl.count;
    templateBackup = tpl.status;
    const plan = planFor(records, encoding, opts.crmUserIds);
    items = plan.items.map((i) => ({ ...i, result: "skipped" as const, detail: i.status }));
    if (!plan.targets.length) return { ok: true, error: null };
    // Every write must be a name-only change of an existing record; otherwise refuse before any write.
    for (const t of plan.targets) {
      if (!isNameOnlyChange(t.rec, t.next) || !records.some((r) => userRecordUid(r) === userRecordUid(t.rec))) {
        return { ok: false, error: "not_name_only" };
      }
    }
    // Backup before any write: the raw user table is always saved (it is what a name-only write touches).
    const dir = backupDir();
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const stamp = new Date().toISOString().replace(/[:.]/g, "-");
    backupFile = path.join(dir, "device-users-" + stamp + ".json");
    fs.writeFileSync(backupFile, JSON.stringify({
      kind: "attendance-device-backup-v1", at: new Date().toISOString(), reason: "name_push",
      recordSize: 72, users: usersRaw.toString("base64"), templates: tpl.raw ? tpl.raw.toString("base64") : null,
      templateCount: tpl.count, templateBackup: tpl.status, freeSizes: sizesBefore,
    }), { mode: 0o600, flag: "wx" });
    const check = fs.readFileSync(backupFile, "utf8");
    if (!check.includes(usersRaw.toString("base64"))) throw new ZkError("backup_failed");
    // t1250: disable → name-only writes → refresh → enable (finally). Short reply bounds keep the disabled window minimal.
    let stop: Outcome | null = null;
    guard.disableSent = true;
    disabledAt = Date.now();
    try {
      const d = await s.request(CMD_DISABLEDEVICE, undefined, { timeoutMs: deviceCmdTimeoutMs() });
      guard.disableReply = d.command;
      if (d.command !== CMD_ACK_OK) stop = { ok: false, error: "disable_refused" };
      if (!stop) {
        for (const t of plan.targets) {
          const it = items.find((x) => x.crmUserId === t.item.crmUserId)!;
          it.detail = "write_sent";
          const r = await s.request(CMD_USER_WRQ, t.next, { timeoutMs: nameWriteTimeoutMs() });
          if (r.command !== CMD_ACK_OK) { it.result = "failed"; it.detail = "write_refused_" + r.command; stop = { ok: false, error: "write_refused" }; break; }
          it.result = "updated"; it.detail = "written";
        }
      }
      if (!stop) {
        const rf = await s.request(CMD_REFRESHDATA, undefined, { timeoutMs: deviceCmdTimeoutMs() });
        if (rf.command !== CMD_ACK_OK) stop = { ok: false, error: "refresh_failed" };
      }
    } catch (e) {
      if (guard.disableReply == null) guard.disableReply = zkErrorCode(e);
      throw e;
    } finally {
      // Same session first when it can still answer; otherwise pushNames re-enables on a fresh connection.
      if (!s.timedOut()) {
        try {
          const en = await s.request(CMD_ENABLEDEVICE, undefined, { timeoutMs: deviceCmdTimeoutMs() });
          guard.enableAttempts.push({ how: "same_session", result: en.command });
          if (en.command === CMD_ACK_OK) guard.enabled = true;
        } catch (e) {
          guard.enableAttempts.push({ how: "same_session", result: zkErrorCode(e) });
        }
      }
      if (guard.enabled) guard.disabledMs = Date.now() - disabledAt;
    }
    if (stop) return stop;
    if (!guard.enabled) return { ok: false, error: "enable_unconfirmed" };
    // Verify: same users, every record byte-identical except the name bytes of the targets.
    const after = rawUserRecords72(await readRawUsers(s));
    const sizesAfter = await readFreeSizes(s);
    let ok = after.length === records.length
      && (!sizesBefore || !sizesAfter || (sizesAfter.users === sizesBefore.users
        && (tpl.status !== "ok" || sizesAfter.fingers === sizesBefore.fingers)));
    for (const rec of records) {
      const uid = userRecordUid(rec);
      const now = after.find((x) => userRecordUid(x) === uid);
      const t = plan.targets.find((x) => userRecordUid(x.rec) === uid);
      const expect = t ? t.next : rec;
      if (!(now && now.equals(expect))) {
        ok = false;
        if (t) { const it = items.find((x) => x.crmUserId === t.item.crmUserId)!; it.result = "failed"; it.detail = "verify_mismatch"; }
      }
      if (now && t && !isNameOnlyChange(rec, now)) {
        ok = false;
        const it = items.find((x) => x.crmUserId === t.item.crmUserId)!; it.result = "failed"; it.detail = "non_name_change";
      }
    }
    for (const now of after) if (!records.some((r) => userRecordUid(r) === userRecordUid(now))) ok = false;
    // Templates after: optional as well; compared only when both reads succeeded.
    if (tpl.status === "ok" && !s.timedOut()) {
      const ta = await readTemplatesOptional(s);
      templateAfterStatus = ta.status;
      templatesAfter = ta.count;
      if (ta.status === "ok" && ta.count !== tpl.count) ok = false;
    } else {
      templateAfterStatus = tpl.status;
    }
    return { ok, error: ok ? null : "verify_failed" };
  }
}
