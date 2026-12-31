/** customer call-status filter v1: flag probe only. OFF (absent/≠'1') → 404. No writes. */
import { Router, type IRouter } from "express";
import { requireAuth } from "../lib/auth";
import { customerCallStatusFilterOn } from "../lib/customer-call-status-filter";

const router: IRouter = Router();

router.get("/customer-call-status-filter/me", requireAuth, (_req, res): void => {
  if (!customerCallStatusFilterOn()) { res.status(404).json({ error: "not_found" }); return; }
  res.setHeader("Cache-Control", "private, no-store");
  res.json({ enabled: true });
});

export default router;
