/**
 * t1069 «تم تیره» (flag.dark_theme_v1, OFF by default; signed-in staff only)
 *   GET /dark-theme/me    → { enabled, flag, pref|null }   (OFF → { enabled:false }, no pref, nothing read)
 *   PUT /dark-theme/pref  → { pref }  body { pref: "light"|"dark"|"system" }   (OFF → 404, nothing written)
 */
import { Router, type IRouter, type Request, type Response } from "express";
import { requireAuth, type AuthUser } from "../lib/auth";
import { DARK_THEME_FLAG, darkThemeOn as darkFlagOn, getThemePref, isThemePref, setThemePref } from "../lib/dark-theme";
import { glassUiOn } from "../lib/glass-ui";

// t1082: the glass UI (flag.crm_glass_ui_v1) carries the theme switch in its avatar menu with the same dark palette, so either flag enables it. Both OFF → unchanged.
const darkThemeOn = () => darkFlagOn() || glassUiOn();

const router: IRouter = Router();
const uid = (res: Response) => Number((res.locals.authUser as AuthUser).id);

router.get("/dark-theme/me", requireAuth, (_req: Request, res: Response) => {
  res.setHeader("Cache-Control", "no-store");
  const enabled = darkThemeOn();
  res.json(enabled ? { enabled, flag: DARK_THEME_FLAG, pref: getThemePref(uid(res))?.pref ?? null } : { enabled, flag: DARK_THEME_FLAG });
});

router.put("/dark-theme/pref", requireAuth, (req: Request, res: Response) => {
  if (!darkThemeOn()) { res.status(404).json({ error: "not_found" }); return; }
  const pref = (req.body as { pref?: unknown } | undefined)?.pref;
  if (!isThemePref(pref)) { res.status(400).json({ error: "bad_pref", message: "مقدار نمای برنامه درست نیست." }); return; }
  res.json(setThemePref(uid(res), pref));
});

export default router;
