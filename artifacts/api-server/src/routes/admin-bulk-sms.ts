/**
 * Admin-only Bulk SMS routes (/api/admin/bulk-sms/*) behind flag.admin_bulk_sms_v1.
 * Default OFF: GET /admin/bulk-sms/me returns { enabled: false, canUse: false } without creating tables;
 * all other routes return 403 for non-admin users and 404 when the flag is OFF.
 */
import { Router, type IRouter, type Request, type Response, type NextFunction } from "express";
import multer from "multer";
import { requireAuth, type AuthUser } from "../lib/auth";
import { getNotificationSettings } from "../lib/customer-notifications";
import * as S from "../lib/admin-bulk-sms";

const router: IRouter = Router();
const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: S.ADMIN_BULK_SMS_MAX_FILE_BYTES, files: 1, fields: 4 },
});

const getUser = (res: Response) => res.locals.authUser as AuthUser;

function requireAdminAndFlag(req: Request, res: Response, next: NextFunction) {
  const user = getUser(res);
  if (!user || user.role !== "admin") {
    res.status(403).json({ error: "forbidden", message: "دسترسی فقط برای ادمین مجاز است." });
    return;
  }
  if (!S.adminBulkSmsFlagOn()) {
    res.status(404).json({ error: "not_found", message: "این قابلیت فعال نیست." });
    return;
  }
  next();
}

function handleError(res: Response, err: unknown) {
  if (err instanceof S.BulkSmsError) {
    res.status(err.status).json({ error: err.code, message: err.message });
    return;
  }
  res.status(500).json({
    error: "internal_error",
    message: err instanceof Error ? err.message : "خطای غیرمنتظره رخ داد.",
  });
}

router.get("/admin/bulk-sms/me", requireAuth, (_req, res) => {
  const user = getUser(res);
  const isAdmin = Boolean(user && user.role === "admin");
  const enabled = isAdmin && S.adminBulkSmsFlagOn();
  const settings = enabled ? getNotificationSettings() : null;
  res.json({
    enabled,
    canUse: enabled,
    defaultFromNumber: settings?.ippanelFromNumber ?? "+983000505",
    adminMobile: enabled ? (user.mobile ?? null) : null,
  });
});

router.get("/admin/bulk-sms/audience", requireAuth, requireAdminAndFlag, (req, res) => {
  try {
    const q = req.query as Record<string, string | undefined>;
    const result = S.queryAudience({
      status: q.status,
      stage: q.stage,
      plan_id: q.plan_id,
      team_id: q.team_id,
      salesperson_id: q.salesperson_id,
      city: q.city,
      q: q.q,
      page: q.page ? Number(q.page) : 1,
      pageSize: q.pageSize ? Number(q.pageSize) : 25,
    });
    res.json(result);
  } catch (err) {
    handleError(res, err);
  }
});

router.post(
  "/admin/bulk-sms/parse-manual",
  requireAuth,
  requireAdminAndFlag,
  upload.single("file"),
  async (req, res) => {
    try {
      if (req.file) {
        const parsed = await S.parseUploadedManualFile(req.file.originalname || "upload.csv", req.file.buffer);
        res.json(parsed);
        return;
      }
      const text = typeof req.body?.text === "string" ? req.body.text : "";
      res.json(S.parseManualText(text));
    } catch (err) {
      handleError(res, err);
    }
  },
);

router.get("/admin/bulk-sms/sample-csv", requireAuth, requireAdminAndFlag, (_req, res) => {
  res.setHeader("Content-Type", "text/csv; charset=utf-8");
  res.setHeader("Content-Disposition", 'attachment; filename="bulk-sms-sample.csv"');
  res.send(S.getSampleCsv());
});

router.post("/admin/bulk-sms/preview", requireAuth, requireAdminAndFlag, (req, res) => {
  try {
    const body = req.body ?? {};
    const preview = S.previewBulkSms(body.selection ?? {}, body.message ?? {});
    res.json({
      totalInput: preview.totalInput,
      validCount: preview.validCount,
      duplicateCount: preview.duplicateCount,
      excludedCount: preview.excludedCount,
      invalidCount: preview.invalidCount,
      optedOutCount: preview.optedOutCount,
      smsPages: preview.smsPages,
      totalSmsParts: preview.totalSmsParts,
      partsInfo: preview.partsInfo,
      samples: preview.samples,
    });
  } catch (err) {
    handleError(res, err);
  }
});

router.post("/admin/bulk-sms/test-send", requireAuth, requireAdminAndFlag, async (req, res) => {
  try {
    const body = req.body ?? {};
    const result = await S.sendTestBulkSms(getUser(res), {
      targetMobile: body.targetMobile,
      message: body.message ?? {},
      sampleRecipient: body.sampleRecipient,
    });
    res.status(result.ok ? 200 : 400).json(result);
  } catch (err) {
    handleError(res, err);
  }
});

router.post("/admin/bulk-sms/campaigns", requireAuth, requireAdminAndFlag, (req, res) => {
  try {
    const body = req.body ?? {};
    const detail = S.createAndStartCampaign(getUser(res), {
      title: body.title,
      confirmed: body.confirmed === true,
      selection: body.selection ?? {},
      message: body.message ?? {},
    });
    res.status(201).json(detail);
  } catch (err) {
    handleError(res, err);
  }
});

router.get("/admin/bulk-sms/campaigns", requireAuth, requireAdminAndFlag, (_req, res) => {
  try {
    res.json({ items: S.listCampaigns() });
  } catch (err) {
    handleError(res, err);
  }
});

router.get("/admin/bulk-sms/campaigns/:id", requireAuth, requireAdminAndFlag, (req, res) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isInteger(id) || id <= 0) {
      res.status(400).json({ error: "invalid_id", message: "شناسه کمپین معتبر نیست." });
      return;
    }
    res.json(S.getCampaignDetail(id));
  } catch (err) {
    handleError(res, err);
  }
});

router.post("/admin/bulk-sms/campaigns/:id/pause", requireAuth, requireAdminAndFlag, (req, res) => {
  try {
    res.json(S.pauseCampaign(Number(req.params.id)));
  } catch (err) {
    handleError(res, err);
  }
});

router.post("/admin/bulk-sms/campaigns/:id/resume", requireAuth, requireAdminAndFlag, (req, res) => {
  try {
    res.json(S.resumeCampaign(Number(req.params.id)));
  } catch (err) {
    handleError(res, err);
  }
});

router.post("/admin/bulk-sms/campaigns/:id/cancel", requireAuth, requireAdminAndFlag, (req, res) => {
  try {
    res.json(S.cancelCampaign(Number(req.params.id)));
  } catch (err) {
    handleError(res, err);
  }
});

router.get("/admin/bulk-sms/campaigns/:id/export.csv", requireAuth, requireAdminAndFlag, (req, res) => {
  try {
    const { filename, csv } = S.exportCampaignCsv(Number(req.params.id));
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.send(csv);
  } catch (err) {
    handleError(res, err);
  }
});

router.get("/admin/bulk-sms/templates", requireAuth, requireAdminAndFlag, (_req, res) => {
  try {
    res.json({ items: S.listTemplates() });
  } catch (err) {
    handleError(res, err);
  }
});

router.post("/admin/bulk-sms/templates", requireAuth, requireAdminAndFlag, (req, res) => {
  try {
    res.status(201).json(S.createTemplate(getUser(res), req.body ?? {}));
  } catch (err) {
    handleError(res, err);
  }
});

router.put("/admin/bulk-sms/templates/:id", requireAuth, requireAdminAndFlag, (req, res) => {
  try {
    res.json(S.updateTemplate(Number(req.params.id), req.body ?? {}));
  } catch (err) {
    handleError(res, err);
  }
});

router.delete("/admin/bulk-sms/templates/:id", requireAuth, requireAdminAndFlag, (req, res) => {
  try {
    S.deleteTemplate(Number(req.params.id));
    res.json({ ok: true });
  } catch (err) {
    handleError(res, err);
  }
});

router.get("/admin/bulk-sms/optouts", requireAuth, requireAdminAndFlag, (_req, res) => {
  try {
    res.json({ items: S.listOptouts() });
  } catch (err) {
    handleError(res, err);
  }
});

router.post("/admin/bulk-sms/optouts", requireAuth, requireAdminAndFlag, (req, res) => {
  try {
    const body = req.body ?? {};
    res.status(201).json(S.addOptout(getUser(res), String(body.mobile ?? ""), String(body.reason ?? "")));
  } catch (err) {
    handleError(res, err);
  }
});

router.delete("/admin/bulk-sms/optouts/:mobileKey", requireAuth, requireAdminAndFlag, (req, res) => {
  try {
    S.removeOptout(String(req.params.mobileKey ?? ""));
    res.json({ ok: true });
  } catch (err) {
    handleError(res, err);
  }
});

export default router;
