/**
 * Meta WhatsApp Cloud API webhook endpoint: /api/whatsapp/webhook
 * Mounted in app.ts BEFORE express.json() with express.raw({ type: "application/json", limit: "1mb" })
 * so X-Hub-Signature-256 is verified against the exact unparsed request bytes.
 */
import { Router, type IRouter } from "express";
import { flowFlagOn } from "../lib/customer-bot-platform";
import {
  handleWaWebhookPayload,
  verifyWaSignature,
  verifyWaWebhookChallenge,
  waOpenConfig,
  waRedact,
  type WaWebhookPayload,
} from "../lib/whatsapp-bot";

const router: IRouter = Router();

router.get("/", (req, res): void => {
  const challenge = verifyWaWebhookChallenge(
    req.query["hub.mode"],
    req.query["hub.verify_token"],
    req.query["hub.challenge"],
  );
  if (challenge !== null) {
    res.status(200).type("text/plain").send(challenge);
    return;
  }
  res.sendStatus(403);
});

router.post("/", (req, res): void => {
  // Feature flag OFF → safely no-op (return 200 so Meta does not retry endlessly, store/send nothing).
  if (!flowFlagOn("whatsapp")) {
    res.sendStatus(200);
    return;
  }
  const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const cfg = waOpenConfig();
  if (!cfg || !verifyWaSignature(body, req.header("x-hub-signature-256"), cfg.appSecret)) {
    res.sendStatus(401);
    return;
  }
  let payload: WaWebhookPayload;
  try {
    payload = JSON.parse(body.toString("utf8")) as WaWebhookPayload;
  } catch {
    res.sendStatus(400);
    return;
  }
  try {
    handleWaWebhookPayload(payload);
  } catch (err) {
    console.error("[whatsapp-webhook]", waRedact((err as Error)?.message, cfg.accessToken, cfg.appSecret, cfg.verifyToken));
    res.sendStatus(500);
    return;
  }
  res.sendStatus(200);
});

export default router;
