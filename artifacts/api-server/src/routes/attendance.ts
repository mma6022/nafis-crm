/**
 * Attendance routes (t869). flag.attendance_v1 absent/≠'1' → /me returns enabled:false, other routes 404.
 * Board and monthly report: admin + sales_manager (view). Device settings/test/map/pull: plain admin only.
 * Comm key never returned or logged. sales_manager is users.role='sales_manager' (AuthUser.salesManager / baseRole);
 * requireAdmin would also allow them because effectiveRole remaps to admin — settings must use requireAttendanceAdmin.
 */
import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import { requireAuth, getAuthenticatedUser, type AuthUser } from "../lib/auth";
import { isSalesManagerUser } from "../lib/sales-manager";
import {
  ATTENDANCE_FLAG, attendanceOn, attendanceTick, ensureAttendanceSchema, getSettings,
  listMap, listStaff, monthlyReport, pullLogs, saveMap, saveSettings, testConnection, todayBoard,
  jalaliParts, namePushOn, saveStaffIds, ATTENDANCE_NAME_PUSH_FLAG,
} from "../lib/attendance";
import { listStaffIds, previewNamePush, pushNames, readDeviceUsers } from "../lib/attendance-device-names";
import { zkErrorCode } from "../lib/zk-client";

const router: IRouter = Router();

function fail(res: Response, status: number, error: string, message?: string) {
  res.status(status).json({ error, ...(message ? { message } : {}) });
}

function guarded(req: Request, res: Response, next: NextFunction): void {
  if (!attendanceOn()) { fail(res, 404, "not_found"); return; }
  ensureAttendanceSchema();
  next();
}

function publicErr(e: unknown, res: Response) {
  const err = e as { status?: number; publicMessage?: string; message?: string };
  const status = err.status && err.status >= 400 && err.status < 600 ? err.status : 400;
  fail(res, status, "bad_request", err.publicMessage || "درخواست نامعتبر است.");
}

/** Plain سامانه admin, not «مدیر فروش» (whose effective role is also admin). */
function isAttendanceAdmin(u: AuthUser): boolean {
  return u.role === "admin" && !isSalesManagerUser(u);
}

/** Admin or sales manager may view the board and monthly report. */
function isAttendanceViewer(u: AuthUser): boolean {
  return isAttendanceAdmin(u) || isSalesManagerUser(u);
}

function requireAttendanceViewer(req: Request, res: Response, next: NextFunction): void {
  const user = (res.locals.authUser as AuthUser | undefined) ?? getAuthenticatedUser(req);
  if (!user) { res.status(401).json({ error: "Unauthorized" }); return; }
  if (!isAttendanceViewer(user)) { res.status(403).json({ error: "Forbidden" }); return; }
  res.locals.authUser = user;
  next();
}

function requireAttendanceAdmin(req: Request, res: Response, next: NextFunction): void {
  const user = (res.locals.authUser as AuthUser | undefined) ?? getAuthenticatedUser(req);
  if (!user) { res.status(401).json({ error: "Unauthorized" }); return; }
  if (!isAttendanceAdmin(user)) { res.status(403).json({ error: "Forbidden" }); return; }
  res.locals.authUser = user;
  next();
}

router.get("/attendance/me", requireAuth, (req, res) => {
  const u = res.locals.authUser as AuthUser;
  const enabled = attendanceOn();
  const isAdmin = isAttendanceAdmin(u);
  res.json({
    enabled,
    flag: ATTENDANCE_FLAG,
    isAdmin,
    canView: enabled && isAttendanceViewer(u),
    canManage: enabled && isAdmin,
    namePushFlag: ATTENDANCE_NAME_PUSH_FLAG,
    namePushEnabled: enabled && isAdmin && namePushOn(),
  });
});

router.get("/attendance/settings", requireAuth, requireAttendanceAdmin, guarded, (_req, res) => {
  res.json(getSettings());
});

router.put("/attendance/settings", requireAuth, requireAttendanceAdmin, guarded, (req, res) => {
  try {
    const b = (req.body || {}) as Record<string, unknown>;
    const u = res.locals.authUser as AuthUser;
    const weeklyOff = Array.isArray(b.weeklyOff) ? (b.weeklyOff as unknown[]).map(Number) : undefined;
    const settings = saveSettings({
      host: String(b.host ?? ""),
      port: b.port != null ? Number(b.port) : undefined,
      commKey: typeof b.commKey === "string" ? b.commKey : undefined,
      clearCommKey: b.clearCommKey === true,
      shiftStart: typeof b.shiftStart === "string" ? b.shiftStart : undefined,
      shiftEnd: typeof b.shiftEnd === "string" ? b.shiftEnd : undefined,
      graceMinutes: b.graceMinutes != null ? Number(b.graceMinutes) : undefined,
      weeklyOff,
      updatedBy: u.id,
    });
    res.json(settings);
  } catch (e) { publicErr(e, res); }
});

router.post("/attendance/test", requireAuth, requireAttendanceAdmin, guarded, async (req, res) => {
  try {
    const b = (req.body || {}) as Record<string, unknown>;
    const result = await testConnection({
      host: typeof b.host === "string" ? b.host : undefined,
      port: b.port != null ? Number(b.port) : undefined,
      commKey: typeof b.commKey === "string" ? b.commKey : undefined,
    });
    res.json(result);
  } catch (e) { publicErr(e, res); }
});

router.post("/attendance/pull", requireAuth, requireAttendanceAdmin, guarded, async (_req, res) => {
  try { res.json(await pullLogs()); }
  catch (e) { publicErr(e, res); }
});

router.get("/attendance/staff", requireAuth, requireAttendanceAdmin, guarded, (req, res) => {
  const deviceUsers = Array.isArray(req.query.hint) ? [] : undefined;
  // Optional device users come from the last test (client sends them in POST body via /attendance/map-preview)
  res.json({ staff: listStaff(), map: listMap() });
  void deviceUsers;
});

router.post("/attendance/staff", requireAuth, requireAttendanceAdmin, guarded, (req, res) => {
  const b = (req.body || {}) as { deviceUsers?: { userId: string; name: string }[] };
  const deviceUsers = Array.isArray(b.deviceUsers) ? b.deviceUsers.map((d) => ({ userId: String(d.userId || ""), name: String(d.name || "") })) : [];
  res.json({ staff: listStaff(deviceUsers), map: listMap() });
});

router.put("/attendance/map", requireAuth, requireAttendanceAdmin, guarded, (req, res) => {
  try {
    const b = (req.body || {}) as { entries?: { deviceUserId: string; deviceUserName?: string | null; crmUserId: number | null }[] };
    saveMap(Array.isArray(b.entries) ? b.entries : []);
    res.json({ map: listMap(), staff: listStaff() });
  } catch (e) { publicErr(e, res); }
});

// ---- t1207: «پرسنل و شناسه دستگاه» (plain admin only) ----
router.get("/attendance/staff-ids", requireAuth, requireAttendanceAdmin, guarded, (_req, res) => {
  res.json({ staff: listStaffIds(), namePushEnabled: namePushOn() });
});

router.put("/attendance/staff-ids", requireAuth, requireAttendanceAdmin, guarded, (req, res) => {
  try {
    const b = (req.body || {}) as { entries?: { crmUserId: number; deviceUserId: string | null; deviceUserName?: string | null; devicePushName?: string | null }[] };
    saveStaffIds(Array.isArray(b.entries) ? b.entries : []);
    res.json({ staff: listStaffIds(), namePushEnabled: namePushOn() });
  } catch (e) { publicErr(e, res); }
});

router.post("/attendance/device-users", requireAuth, requireAttendanceAdmin, guarded, async (_req, res) => {
  try { res.json({ ok: true, error: null, users: await readDeviceUsers() }); }
  catch (e) { res.json({ ok: false, error: zkErrorCode(e), users: [] }); }
});

router.post("/attendance/device-names/preview", requireAuth, requireAttendanceAdmin, guarded, async (req, res) => {
  const enc = (req.body as { encoding?: string } | undefined)?.encoding === "utf8" ? "utf8" : "latin";
  try { res.json({ ok: true, error: null, ...(await previewNamePush(enc)) }); }
  catch (e) { res.json({ ok: false, error: zkErrorCode(e), items: [], deviceUsers: [] }); }
});

router.post("/attendance/device-names/push", requireAuth, requireAttendanceAdmin, guarded, async (req, res) => {
  if (!namePushOn()) { fail(res, 403, "flag_off", "ارسال نام به دستگاه هنوز روشن نشده است."); return; }
  try {
    const u = res.locals.authUser as AuthUser;
    const b = (req.body || {}) as { encoding?: string; crmUserIds?: number[] };
    const result = await pushNames({
      actorUserId: u.id, encoding: b.encoding === "utf8" ? "utf8" : "latin",
      crmUserIds: Array.isArray(b.crmUserIds) ? b.crmUserIds.map(Number).filter(Number.isInteger) : undefined,
    });
    res.json(result);
  } catch (e) { publicErr(e, res); }
});

router.get("/attendance/board", requireAuth, requireAttendanceViewer, guarded, (req, res) => {
  try {
    const date = typeof req.query.date === "string" && /^\d{4}-\d{2}-\d{2}$/.test(req.query.date) ? req.query.date : undefined;
    res.json(todayBoard(new Date(), date));
  } catch (e) { publicErr(e, res); }
});

router.get("/attendance/report", requireAuth, requireAttendanceViewer, guarded, (req, res) => {
  try {
    const nowJ = jalaliParts();
    const year = req.query.year != null ? Number(req.query.year) : nowJ.year;
    const month = req.query.month != null ? Number(req.query.month) : nowJ.month;
    res.json(monthlyReport(year, month));
  } catch (e) { publicErr(e, res); }
});

export { attendanceTick };
export default router;
