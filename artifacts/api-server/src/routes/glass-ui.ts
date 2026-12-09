/**
 * t1082 «ظاهر شیشه‌ای» (flag.crm_glass_ui_v1, OFF by default; signed-in staff only). OFF → /glass-ui/me answers enabled:false, everything else 404, nothing read or written.
 *   GET  /glass-ui/me                 → { enabled, flag, role, menuAdmin, menu|null, revision, expertDock? }   menu = display-only layout for this user's role;
 *                                       expertDock:true only while flag.crm_glass_expert_dock_v1 is ON too and users.role = salesperson (t1105)
 *   GET  /admin/menu-config           → { config|null, revision, updatedAt, defaults }            plain admin only (403 otherwise)
 *   PUT  /admin/menu-config           body { config, revision } → stored; 409 stale revision; 400 invalid
 *   POST /admin/menu-config/reset     → back to the code default (config null), audited
 *   GET|PUT /admin/expert-dock-config, POST …/reset  → t1105 salesperson dock layout (desktop / mobile lists), same revision/409/audit model;
 *                                       404 unless flag.crm_glass_expert_dock_v1 is ON too
 * The layout NEVER grants access: the client applies it after its permission filter and every page/API keeps its own server checks.
 */
import { Router, type IRouter, type Request, type Response } from "express";
import { requireAuth, type AuthUser } from "../lib/auth";
import {
  DEFAULT_GROUPS, GLASS_UI_FLAG, MenuConfigError, expertDockFlagOn, expertDockRole, DOCK_CANDIDATES, DOCK_DEFAULTS, DOCK_MAX, readDockConfig, saveDockConfig, REMOVED_HREFS, glassUiOn, isMenuAdmin, menuConfigFor, menuRoleOf, readMenuConfig, saveMenuConfig,
} from "../lib/glass-ui";

const router: IRouter = Router();
const me = (res: Response) => res.locals.authUser as AuthUser;

router.get("/glass-ui/me", requireAuth, (_req: Request, res: Response) => {
  res.setHeader("Cache-Control", "no-store");
  if (!glassUiOn()) { res.json({ enabled: false, flag: GLASS_UI_FLAG }); return; }
  const u = me(res); const role = menuRoleOf(u); const stored = readMenuConfig();
  // t1105: `expertDock` is added ONLY when it is true (sub-flag ON + salesperson), so the answer is byte-identical while the sub-flag is OFF.
  res.json({ enabled: true, flag: GLASS_UI_FLAG, role, menuAdmin: isMenuAdmin(u), menu: menuConfigFor(stored.config, role), revision: stored.revision,
    ...(expertDockRole(u) && expertDockFlagOn() ? { expertDock: true, dock: readDockConfig().config } : {}),
    ...(isMenuAdmin(u) && expertDockFlagOn() ? { dockAdmin: true } : {}) });
});

const adminGate = (req: Request, res: Response, next: () => void) => {
  if (!glassUiOn()) { res.status(404).json({ error: "not_found" }); return; }
  if (!isMenuAdmin(me(res))) { res.status(403).json({ error: "forbidden", message: "این صفحه فقط برای مدیر است." }); return; }
  res.setHeader("Cache-Control", "no-store");
  next();
};
const fail = (res: Response, e: unknown) => {
  if (e instanceof MenuConfigError) { res.status(e.code === "stale_revision" ? 409 : 400).json({ error: e.code, message: e.message }); return; }
  throw e;
};

router.get("/admin/menu-config", requireAuth, adminGate, (_req: Request, res: Response) => {
  const s = readMenuConfig();
  res.json({ ...s, defaults: { groups: DEFAULT_GROUPS, removed: REMOVED_HREFS } });
});

router.put("/admin/menu-config", requireAuth, adminGate, (req: Request, res: Response) => {
  const body = (req.body ?? {}) as { config?: unknown; revision?: unknown };
  try { res.json(saveMenuConfig(body.config, body.revision, Number(me(res).id), "save")); } catch (e) { fail(res, e); }
});

router.post("/admin/menu-config/reset", requireAuth, adminGate, (_req: Request, res: Response) => {
  try { res.json(saveMenuConfig(null, null, Number(me(res).id), "reset")); } catch (e) { fail(res, e); }
});

/* t1105 «منوی پایین کارشناسان فروش»: 404 unless BOTH flags are ON; plain admin only (403 otherwise). */
const dockGate = (req: Request, res: Response, next: () => void) => {
  if (!glassUiOn() || !expertDockFlagOn()) { res.status(404).json({ error: "not_found" }); return; }
  adminGate(req, res, next);
};
router.get("/admin/expert-dock-config", requireAuth, dockGate, (_req: Request, res: Response) => {
  res.json({ ...readDockConfig(), defaults: DOCK_DEFAULTS, candidates: DOCK_CANDIDATES, max: DOCK_MAX });
});
router.put("/admin/expert-dock-config", requireAuth, dockGate, (req: Request, res: Response) => {
  const body = (req.body ?? {}) as { config?: unknown; revision?: unknown };
  try { res.json(saveDockConfig(body.config, body.revision, Number(me(res).id), "dock_save")); } catch (e) { fail(res, e); }
});
router.post("/admin/expert-dock-config/reset", requireAuth, dockGate, (_req: Request, res: Response) => {
  try { res.json(saveDockConfig(null, null, Number(me(res).id), "dock_reset")); } catch (e) { fail(res, e); }
});

export default router;
