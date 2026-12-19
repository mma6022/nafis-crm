/**
 * Meta Instagram Messaging API webhook endpoint: /api/instagram/webhook
 * Mounted in app.ts BEFORE express.json() with express.raw({ type: "application/json", limit: "1mb" })
 * so X-Hub-Signature-256 is verified against the exact unparsed request bytes.
 */
import { Router, type IRouter } from "express";
import { flowFlagOn } from "../lib/customer-bot-platform";
import {
  handleIgWebhookPayload,
  igOpenConfig,
  igRedact,
  verifyIgSignature,
  verifyIgWebhookChallenge,
  type IgWebhookPayload,
} from "../lib/instagram-bot";

const router: IRouter = Router();

router.get("/", (req, res): void => {
  const challenge = verifyIgWebhookChallenge(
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
  if (!flowFlagOn("instagram")) {
    res.sendStatus(200);
    return;
  }
  const body = Buffer.isBuffer(req.body) ? req.body : Buffer.alloc(0);
  const cfg = igOpenConfig();
  if (!cfg || !verifyIgSignature(body, req.header("x-hub-signature-256"), cfg.appSecret)) {
    res.sendStatus(401);
    return;
  }
  let payload: IgWebhookPayload;
  try {
    payload = JSON.parse(body.toString("utf8")) as IgWebhookPayload;
  } catch {
    res.sendStatus(400);
    return;
  }
  try {
    handleIgWebhookPayload(payload);
  } catch (err) {
    console.error("[instagram-webhook]", igRedact((err as Error)?.message, cfg.accessToken, cfg.appSecret, cfg.verifyToken));
    res.sendStatus(500);
    return;
  }
  res.sendStatus(200);
});

export default router;
