/** t1069 «تم تیره»: GET /dark-theme/me → { enabled } (flag.dark_theme_v1, OFF by default). Signed-in staff only. */
import { Router, type IRouter } from "express";
import { requireAuth } from "../lib/auth";
import { DARK_THEME_FLAG, darkThemeOn } from "../lib/dark-theme";

const router: IRouter = Router();

router.get("/dark-theme/me", requireAuth, (_req, res) => {
  res.setHeader("Cache-Control", "no-store");
  res.json({ enabled: darkThemeOn(), flag: DARK_THEME_FLAG });
});

export default router;
