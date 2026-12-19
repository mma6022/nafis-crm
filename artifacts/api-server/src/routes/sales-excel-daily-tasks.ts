/**
 * t1308 «آپلود اکسل مشتریان و ثبت در لیست کارهای روزانه» routes (flag.sales_excel_daily_tasks_v1, default OFF).
 * OFF -> GET /sales-excel-tasks/me returns enabled:false; all other routes return 404.
 */
import { Router, type IRouter, type NextFunction, type Request, type Response } from "express";
import multer from "multer";
import { getAuthenticatedUser, requireAuth, type AuthUser } from "../lib/auth";
import { buildXlsx } from "../lib/customer-segments-xlsx";
import * as S from "../lib/sales-excel-daily-tasks";

const router: IRouter = Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: S.SED_LIMITS.maxBytes, files: 1, fields: 10 },
});

const U = (res: Response) => res.locals.authUser as AuthUser;
const fail = (res: Response, status: number, error: string, message?: string) => {
  res.status(status).json({ error, ...(message ? { message } : {}) });
};

function requireFlagOn(req: Request, res: Response, next: NextFunction) {
  if (!S.sedFlagOn()) return fail(res, 404, "not_found");
  const u = (res.locals.authUser as AuthUser | undefined) ?? getAuthenticatedUser(req);
  if (!u) return fail(res, 401, "Unauthorized");
  res.locals.authUser = u;
  S.ensureSalesExcelSchema();
  res.setHeader("Cache-Control", "private, no-store");
  next();
}

function requireCanUse(_req: Request, res: Response, next: NextFunction) {
  if (!S.sedCanUse(U(res))) {
    return fail(res, 403, "forbidden", "دسترسی آپلود اکسل و ثبت لیست روزانه برای شما فعال نیست.");
  }
  next();
}

function requireAdmin(_req: Request, res: Response, next: NextFunction) {
  if (!S.sedCanManageAccess(U(res))) {
    return fail(res, 403, "forbidden", "مدیریت دسترسی فقط برای مدیر سیستم مجاز است.");
  }
  next();
}

const wrap = (fn: (req: Request, res: Response) => unknown) => async (req: Request, res: Response) => {
  try {
    const out = await fn(req, res);
    if (out !== undefined && !res.headersSent) res.json(out);
  } catch (e) {
    if (e instanceof S.SedError) return fail(res, e.status, e.code, e.fa);
    if ((e as any)?.code === "LIMIT_FILE_SIZE") return fail(res, 413, "file_too_large", "حجم فایل بیشتر از ۵ مگابایت است.");
    console.error("[sales-excel-daily-tasks]", (e as Error)?.message);
    fail(res, 500, "internal_error", "خطای داخلی سرور رخ داد.");
  }
};

router.get("/sales-excel-tasks/me", requireAuth, (_req, res) => {
  const u = U(res);
  const enabled = S.sedFlagOn();
  res.setHeader("Cache-Control", "private, no-store");
  if (!enabled) {
    res.json({ enabled: false, flag: S.SED_FLAG, canUse: false, canManageAccess: false });
    return;
  }
  S.ensureSalesExcelSchema();
  res.json({
    enabled: true,
    flag: S.SED_FLAG,
    permission: S.SED_PERM,
    canUse: S.sedCanUse(u),
    canManageAccess: S.sedCanManageAccess(u),
    limits: S.SED_LIMITS,
  });
});

router.get("/sales-excel-tasks/meta", requireAuth, requireFlagOn, requireCanUse, wrap(() => {
  const now = new Date();
  return {
    experts: S.listActiveExperts(),
    plans: S.listActivePlans(),
    today: S.formatJalaliNatural(now),
  };
}));

router.get("/sales-excel-tasks/template.xlsx", requireAuth, requireFlagOn, requireCanUse, (_req, res) => {
  const buf = buildXlsx(
    ["شماره موبایل", "شناسه مشتری", "نام مشتری", "توضیحات"],
    [
      ["09123456789", "", "نمونه مشتری با موبایل", "پیگیری فوری طرح ستاره آبی"],
      ["", "1024", "نمونه مشتری با شناسه", "تکمیل مدارک"],
    ],
  );
  res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
  res.setHeader("Content-Disposition", 'attachment; filename="sales-customers-template.xlsx"');
  res.send(buf);
});

router.post("/sales-excel-tasks/parse", requireAuth, requireFlagOn, requireCanUse, upload.single("file"), wrap(async (req, res) => {
  const file = req.file;
  if (!file) throw new S.SedError(400, "no_file", "فایلی انتخاب نشده است.");
  const fileName = Buffer.from(file.originalname || "upload.xlsx", "latin1").toString("utf8");
  const parseOptInt = (v: unknown): number | null | undefined => {
    if (v === undefined || v === "") return undefined;
    if (v === "none" || v === "-1" || v === null) return null;
    const n = Number(v);
    return Number.isSafeInteger(n) && n >= 0 ? n : undefined;
  };
  const planIdRaw = req.body?.planId;
  const planId = planIdRaw && Number.isSafeInteger(Number(planIdRaw)) && Number(planIdRaw) > 0 ? Number(planIdRaw) : null;
  return S.parseAndMatchExcel({
    fileName,
    buffer: file.buffer,
    planId,
    mobileCol: parseOptInt(req.body?.mobileCol),
    crmIdCol: parseOptInt(req.body?.crmIdCol),
  });
}));

router.post("/sales-excel-tasks/apply", requireAuth, requireFlagOn, requireCanUse, wrap((req, res) => {
  return S.applySalesExcelTasks(U(res), req.body ?? {});
}));

router.get("/sales-excel-tasks/access", requireAuth, requireFlagOn, requireAdmin, wrap(() => ({
  users: S.listAccessUsers(),
})));

router.put("/sales-excel-tasks/access/:userId", requireAuth, requireFlagOn, requireAdmin, wrap((req, res) => {
  const targetId = Number(req.params.userId);
  if (!Number.isSafeInteger(targetId) || targetId <= 0) throw new S.SedError(400, "bad_user", "شناسه کاربر نامعتبر است.");
  const granted = Boolean(req.body?.granted);
  return { users: S.setAccessUser(U(res), targetId, granted) };
}));

export default router;
