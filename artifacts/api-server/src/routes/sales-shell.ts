/** SALES-SHELL v2: the per-user flag read + spec §9 GET /nav-badges. Read-only. */
import { Router, type IRouter, type Response } from "express";
import type { AuthUser } from "../lib/auth";
import { bnv2On } from "../lib/bottom-nav-v2";
import { mpFlagOn } from "../lib/my-performance-v11";
import { ssNavBadges, ssOn } from "../lib/sales-shell";
import { perfCacheGetOrSet } from "../lib/perf-poll-cache";
import { expertDockFor } from "../lib/glass-ui";

const router: IRouter = Router();
const me = (res: Response) => res.locals.authUser as AuthUser | undefined;
router.get("/sales-shell/me", (_req, res) => {
  const u = me(res); if (!u) { res.status(401).json({ error: "unauthorized" }); return; }
  res.setHeader("Cache-Control", "private, no-store");
  res.json(perfCacheGetOrSet(`sales-shell-me:${u.id}`, 5_000, () => ({ v2: ssOn(Number(u.id)), bottomNavV2: bnv2On(), myPerformanceV1: mpFlagOn() })));
});
router.get("/nav-badges", (_req, res) => {
  const u = me(res); if (!u) { res.status(401).json({ error: "unauthorized" }); return; }
  res.setHeader("Cache-Control", "private, no-store");
  // t1105: the glass expert dock (flag.crm_glass_ui_v1 + flag.crm_glass_expert_dock_v1, salesperson) reads the same own-reminder counts.
  if (!ssOn(Number(u.id)) && !expertDockFor(u)) { res.status(404).json({ error: "not_found" }); return; }
  res.json(ssNavBadges(u));
});
export default router;
