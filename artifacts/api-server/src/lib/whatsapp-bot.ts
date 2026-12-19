/**
 * WhatsApp Cloud API thin adapter wired into the single shared customer-bot pipeline (t1247 / t1248u).
 *
 * - Inbound: Meta webhook POST → verify X-Hub-Signature-256 → normalize messages → storeUpdate() (bale-bot.ts).
 * - Outbound: baleBotWorker.flushOutbox() → attemptSend() → sbAttemptPlatformSend() → waAttemptSend()
 *   using the exact same outboundReplyMarkup() keyboards as Bale & Telegram, mapped cleanly to Meta's
 *   WhatsApp Cloud API limits (1–3 short buttons → reply buttons, 4–10 / long → list message, >10 → numbered text).
 * - Feature flag: flag.whatsapp_bot_flow_v1 (call_queue_settings, default OFF).
 * - Secrets: sealed in bale_bots (user_id = -4) via bale-bot-crypto (AAD = row); never logged or returned.
 */
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { execute, executeChanges, queryRow, runImmediateTransaction } from "./crm-db";
import { baleBotAad, openBotToken, sealBotToken, type BotKeyEnv } from "./bale-bot-crypto";
import {
  BB_LIMITS,
  bbLog,
  ensureBaleBotSchema,
  filesDir,
  normPhone,
  outboundReplyMarkup,
  storeUpdate,
} from "./bale-bot";
import { WA_FLOW_FLAG, flowFlagOn } from "./customer-bot-platform";

export const WA_SENTINEL = -4;
export const WA_GRAPH_VERSION = "v21.0";
export const WA_GRAPH_BASE = `https://graph.facebook.com/${WA_GRAPH_VERSION}`;
export const WA_WEBHOOK_PATH = "/api/whatsapp/webhook";
export { WA_FLOW_FLAG };

export type WaConfig = {
  accessToken: string;
  appSecret: string;
  verifyToken: string;
  phoneNumberId: string;
  wabaId: string | null;
  displayName: string | null;
};

export type WaBotRow = {
  id: number;
  user_id: number;
  token_ct: string | null;
  token_key_id: string | null;
  bot_user_id: string | null;
  bot_username: string | null;
  bot_name: string | null;
  status: string;
  last_error: string | null;
};

type FetchRes = {
  ok: boolean;
  status: number;
  json: () => Promise<any>;
  text?: () => Promise<string>;
  arrayBuffer?: () => Promise<ArrayBuffer>;
  body?: ReadableStream<Uint8Array> | null;
  headers?: { get: (name: string) => string | null };
};
type FetchLike = (url: string, init?: any) => Promise<FetchRes>;

let fetchImpl: FetchLike = (u, i) => fetch(u, i) as unknown as Promise<FetchRes>;
export const setWaFetch = (f: FetchLike | null) => {
  fetchImpl = f ?? ((u, i) => fetch(u, i) as unknown as Promise<FetchRes>);
};

let envImpl: () => BotKeyEnv = () => process.env as BotKeyEnv;
export const setWaEnv = (f: (() => BotKeyEnv) | null) => {
  envImpl = f ?? (() => process.env as BotKeyEnv);
};

let flowKick: (() => void) | null = null;
export const setWaFlowKick = (k: (() => void) | null) => {
  flowKick = k;
};

const now = () => new Date().toISOString();
const safeName = (s: string) =>
  String(s || "file").replace(/[^\p{L}\p{N}._-]+/gu, "_").slice(-80) || "file";

/** Redact Meta EAA... tokens and any explicit secrets from error strings before logging. */
export function waRedact(s: unknown, ...secrets: (string | null | undefined)[]): string {
  let t = String(s ?? "");
  for (const k of secrets) {
    if (k && k.length >= 6) t = t.split(k).join("<redacted>");
  }
  return t.replace(/EAA[A-Za-z0-9_-]{20,}/g, "<redacted>").slice(0, 240);
}

/* ---------------- config storage (sealed in bale_bots user_id=-4) ---------------- */

export function waBotRow(): WaBotRow | undefined {
  try {
    return queryRow<WaBotRow>("SELECT * FROM bale_bots WHERE user_id=?", [WA_SENTINEL]);
  } catch {
    return undefined;
  }
}

export function waOpenConfig(bot?: WaBotRow | null): WaConfig | null {
  const b = bot ?? waBotRow();
  let parsed: Partial<WaConfig> = {};
  if (b?.token_ct && Number(b.user_id) === WA_SENTINEL) {
    try {
      const plain = openBotToken(envImpl(), b.token_ct, baleBotAad(b.id, WA_SENTINEL)).plaintext;
      const obj = JSON.parse(plain);
      if (obj && typeof obj === "object") parsed = obj as Partial<WaConfig>;
    } catch {
      return null;
    }
  }
  const env = process.env;
  const accessToken = String(parsed.accessToken ?? env.WHATSAPP_ACCESS_TOKEN ?? "").trim();
  const appSecret = String(parsed.appSecret ?? env.WHATSAPP_APP_SECRET ?? "").trim();
  const verifyToken = String(parsed.verifyToken ?? env.WHATSAPP_VERIFY_TOKEN ?? "").trim();
  const phoneNumberId = String(parsed.phoneNumberId ?? b?.bot_user_id ?? env.WHATSAPP_PHONE_NUMBER_ID ?? "").trim();
  const wabaId = String(parsed.wabaId ?? b?.bot_username ?? env.WHATSAPP_WABA_ID ?? "").trim() || null;
  const displayName = String(parsed.displayName ?? b?.bot_name ?? "").trim() || null;
  if (!accessToken && !verifyToken && !phoneNumberId) return null;
  return { accessToken, appSecret, verifyToken, phoneNumberId, wabaId, displayName };
}

export class WaConfigError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

export function waSaveConfig(
  actorUserId: number | null,
  input: {
    phoneNumberId?: unknown;
    wabaId?: unknown;
    accessToken?: unknown;
    appSecret?: unknown;
    verifyToken?: unknown;
    displayName?: unknown;
  },
) {
  ensureBaleBotSchema();
  const existing = waBotRow();
  const prev = existing?.token_ct ? waOpenConfig(existing) : null;

  const phoneNumberId = String(input.phoneNumberId ?? prev?.phoneNumberId ?? "").trim();
  const wabaId = String(input.wabaId ?? prev?.wabaId ?? "").trim() || null;
  const accessToken = String(input.accessToken ?? "").trim() || (prev?.accessToken ?? "");
  const appSecret = String(input.appSecret ?? "").trim() || (prev?.appSecret ?? "");
  const verifyToken = String(input.verifyToken ?? "").trim() || (prev?.verifyToken ?? "");
  const displayName = String(input.displayName ?? prev?.displayName ?? "واتساپ نفیس وام").trim() || "واتساپ نفیس وام";

  if (!/^\d{5,30}$/.test(phoneNumberId)) {
    throw new WaConfigError(400, "bad_phone_number_id", "شناسهٔ شماره واتساپ (Phone Number ID) معتبر نیست.");
  }
  if (accessToken.length < 20) {
    throw new WaConfigError(400, "bad_access_token", "توکن دسترسی واتساپ معتبر نیست.");
  }
  if (verifyToken.length < 8) {
    throw new WaConfigError(400, "bad_verify_token", "Verify Token باید حداقل ۸ نویسه باشد.");
  }
  if (appSecret && appSecret.length < 16) {
    throw new WaConfigError(400, "bad_app_secret", "App Secret معتبر نیست.");
  }
  if (wabaId && !/^\d{5,30}$/.test(wabaId)) {
    throw new WaConfigError(400, "bad_waba_id", "شناسهٔ حساب واتساپ (WABA ID) معتبر نیست.");
  }

  const at = now();
  let bot = existing;
  if (!bot) {
    execute(
      "INSERT INTO bale_bots(user_id,status,created_by,created_at,updated_at) VALUES(?,'off',?,?,?)",
      [WA_SENTINEL, actorUserId, at, at],
    );
    bot = waBotRow()!;
  }
  const payload: WaConfig = { accessToken, appSecret, verifyToken, phoneNumberId, wabaId, displayName };
  const sealed = sealBotToken(envImpl(), JSON.stringify(payload), baleBotAad(bot.id, WA_SENTINEL));
  executeChanges(
    "UPDATE bale_bots SET token_ct=?, token_key_id=?, bot_user_id=?, bot_username=?, bot_name=?, status='platform_on', connected_at=?, last_error=NULL, updated_at=? WHERE id=?",
    [sealed.value, sealed.keyId, phoneNumberId, wabaId, displayName, at, at, bot.id],
  );
  bbLog({ userId: actorUserId, botId: bot.id, action: "whatsapp.config", outcome: "ok", detail: { phoneNumberId, wabaId } });
  return waPublicConfigView();
}

export function waDisconnect(actorUserId: number | null) {
  const bot = waBotRow();
  if (bot) {
    executeChanges(
      "UPDATE bale_bots SET token_ct=NULL, token_key_id=NULL, status='off', updated_at=? WHERE id=?",
      [now(), bot.id],
    );
    bbLog({ userId: actorUserId, botId: bot.id, action: "whatsapp.disconnect", outcome: "ok" });
  }
  return waPublicConfigView();
}

export function waPublicConfigView() {
  const bot = waBotRow();
  const cfg = bot?.token_ct ? waOpenConfig(bot) : waOpenConfig(null);
  const connected = !!bot && bot.status === "platform_on" && !!bot.token_ct && !!cfg?.accessToken && !!cfg?.phoneNumberId;
  return {
    enabled: flowFlagOn("whatsapp"),
    connected,
    status: connected ? (bot?.last_error ? "err" : "on") : "off",
    phoneNumberId: cfg?.phoneNumberId ?? null,
    wabaId: cfg?.wabaId ?? null,
    displayName: cfg?.displayName ?? bot?.bot_name ?? null,
    hasAccessToken: !!cfg?.accessToken,
    hasAppSecret: !!cfg?.appSecret,
    hasVerifyToken: !!cfg?.verifyToken,
    webhookPath: WA_WEBHOOK_PATH,
  };
}

/* ---------------- webhook verification & HMAC signature ---------------- */

function timingSafeStringEqual(a: string, b: string): boolean {
  const ha = crypto.createHash("sha256").update(a, "utf8").digest();
  const hb = crypto.createHash("sha256").update(b, "utf8").digest();
  return crypto.timingSafeEqual(ha, hb);
}

/**
 * Meta WhatsApp Cloud API GET webhook challenge verification.
 * Returns the raw challenge string when flag is ON and hub.mode === 'subscribe' + verify_token matches; null otherwise.
 */
export function verifyWaWebhookChallenge(
  mode: unknown,
  token: unknown,
  challenge: unknown,
): string | null {
  if (!flowFlagOn("whatsapp")) return null;
  if (mode !== "subscribe" || typeof token !== "string" || typeof challenge !== "string" || !challenge) {
    return null;
  }
  const cfg = waOpenConfig();
  if (!cfg?.verifyToken) return null;
  return timingSafeStringEqual(token, cfg.verifyToken) ? challenge : null;
}

/**
 * Meta X-Hub-Signature-256 verification (sha256=<hex HMAC-SHA256 of raw request bytes using App Secret>).
 * Fail-closed when appSecret is configured and header is missing/malformed/mismatched.
 */
export function verifyWaSignature(
  rawBody: Buffer,
  signatureHeader: string | undefined,
  appSecret?: string | null,
): boolean {
  const secret = appSecret !== undefined ? appSecret : waOpenConfig()?.appSecret;
  if (!secret) return false;
  if (!signatureHeader || !/^sha256=[0-9a-f]{64}$/i.test(signatureHeader)) return false;
  const expected = crypto.createHmac("sha256", secret).update(rawBody).digest();
  const actual = Buffer.from(signatureHeader.slice(7), "hex");
  return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
}

/* ---------------- inbound normalization → shared storeUpdate() ---------------- */

/** Deterministic positive 52-bit safe integer from WhatsApp string message id (wamid) for bale_bot_updates dedup. */
export function waUpdateId(key: string): number {
  const h = crypto.createHash("sha256").update(key, "utf8").digest();
  const hi = h.readUInt32BE(0) & 0x000fffff; // 20 bits
  const lo = h.readUInt32BE(4);             // 32 bits
  const n = hi * 0x100000000 + lo;          // 52 bits <= Number.MAX_SAFE_INTEGER
  return n === 0 ? 1 : n;
}

const BTN_ID_PREFIX = "btn:";
const WA_GREETING_RE = /^(\/start|start|شروع|سلام|درود|hi|hello|hey)[!.،,\s]*$/i;

function splitName(full: string | null | undefined): { first_name: string | null; last_name: string | null } {
  const s = String(full ?? "").trim();
  if (!s) return { first_name: null, last_name: null };
  const parts = s.split(/\s+/);
  return { first_name: parts[0] ?? null, last_name: parts.length > 1 ? parts.slice(1).join(" ") : null };
}

function interactiveReplyText(interactive: any): string {
  const reply = interactive?.type === "button_reply"
    ? interactive.button_reply
    : interactive?.type === "list_reply"
      ? interactive.list_reply
      : null;
  if (!reply) return "";
  const id = typeof reply.id === "string" ? reply.id : "";
  const title = typeof reply.title === "string" ? reply.title.trim() : "";
  if (id.startsWith(BTN_ID_PREFIX) && id.length > BTN_ID_PREFIX.length) {
    return id.slice(BTN_ID_PREFIX.length);
  }
  return title || id;
}

export type WaWebhookPayload = {
  object?: string;
  entry?: Array<{
    id?: string;
    changes?: Array<{
      field?: string;
      value?: {
        messaging_product?: string;
        metadata?: { display_phone_number?: string; phone_number_id?: string };
        contacts?: Array<{ profile?: { name?: string }; wa_id?: string }>;
        messages?: Array<any>;
        statuses?: Array<any>;
      };
    }>;
  }>;
};

/** Normalize a single WhatsApp Cloud API message object into the Bot-API update shape expected by storeUpdate(). */
export function waMessageToBotUpdate(
  msg: any,
  profileName: string | null | undefined,
): Record<string, any> | null {
  if (!msg || typeof msg !== "object" || !msg.from || !msg.id) return null;
  const fromId = String(msg.from).trim();
  const wamid = String(msg.id).trim();
  if (!fromId || !wamid) return null;
  const { first_name, last_name } = splitName(profileName);
  const date = Number.isFinite(Number(msg.timestamp)) ? Number(msg.timestamp) : Math.floor(Date.now() / 1000);
  const updateId = waUpdateId(wamid);
  const baseMsg: Record<string, any> = {
    message_id: updateId,
    date,
    chat: { id: fromId, type: "private" },
    from: { id: fromId, is_bot: false, first_name, last_name, username: null },
  };

  switch (msg.type) {
    case "text":
      baseMsg.text = typeof msg.text?.body === "string" ? msg.text.body : "";
      break;
    case "interactive":
      baseMsg.text = interactiveReplyText(msg.interactive);
      break;
    case "button":
      baseMsg.text = String(msg.button?.text ?? msg.button?.payload ?? "");
      break;
    case "image":
      if (!msg.image?.id) return null;
      baseMsg.photo = [{ file_id: String(msg.image.id), file_size: undefined, width: 1, height: 1 }];
      if (msg.image.caption) baseMsg.caption = String(msg.image.caption);
      break;
    case "document":
      if (!msg.document?.id) return null;
      baseMsg.document = {
        file_id: String(msg.document.id),
        file_name: msg.document.filename ? String(msg.document.filename) : "document",
        mime_type: msg.document.mime_type ? String(msg.document.mime_type) : "application/octet-stream",
      };
      if (msg.document.caption) baseMsg.caption = String(msg.document.caption);
      break;
    case "audio":
      if (!msg.audio?.id) return null;
      baseMsg.voice = {
        file_id: String(msg.audio.id),
        mime_type: msg.audio.mime_type ? String(msg.audio.mime_type) : "audio/ogg",
      };
      break;
    case "video":
      if (!msg.video?.id) return null;
      baseMsg.video = {
        file_id: String(msg.video.id),
        mime_type: msg.video.mime_type ? String(msg.video.mime_type) : "video/mp4",
      };
      if (msg.video.caption) baseMsg.caption = String(msg.video.caption);
      break;
    case "contacts": {
      const c = Array.isArray(msg.contacts) ? msg.contacts[0] : null;
      const phone = c?.phones?.[0]?.wa_id ?? c?.phones?.[0]?.phone ?? "";
      const cFirst = c?.name?.first_name ?? c?.name?.formatted_name ?? first_name ?? "";
      const cLast = c?.name?.last_name ?? "";
      const isOwn = normPhone(phone) != null && normPhone(phone) === normPhone(fromId);
      baseMsg.contact = {
        phone_number: String(phone),
        first_name: String(cFirst),
        last_name: String(cLast),
        user_id: isOwn ? fromId : "other",
      };
      break;
    }
    case "location":
      if (msg.location?.latitude == null || msg.location?.longitude == null) return null;
      baseMsg.location = {
        latitude: Number(msg.location.latitude),
        longitude: Number(msg.location.longitude),
      };
      break;
    default:
      return null;
  }

  return { update_id: updateId, message: baseMsg };
}

export type WaWebhookHandleResult = {
  processed: number;
  ignoredStatuses: number;
  pendingFiles: number[];
};

/**
 * Process a verified Meta WhatsApp Cloud API webhook payload through the single shared storeUpdate() pipeline.
 * - Status-only payloads are ignored cleanly.
 * - Unlinked chats whose WhatsApp sender number (msg.from) is a valid Iranian mobile are auto-linked via a
 *   verified contact update (Meta already OTP-verified msg.from), so customers jump straight into the shared menu.
 */
export function handleWaWebhookPayload(
  payload: WaWebhookPayload,
  opts?: { autoDownloadMedia?: boolean },
): WaWebhookHandleResult {
  if (!flowFlagOn("whatsapp")) return { processed: 0, ignoredStatuses: 0, pendingFiles: [] };
  const bot = waBotRow();
  if (!bot || bot.status !== "platform_on" || !bot.token_ct) {
    return { processed: 0, ignoredStatuses: 0, pendingFiles: [] };
  }
  const cfg = waOpenConfig(bot);
  if (!cfg) return { processed: 0, ignoredStatuses: 0, pendingFiles: [] };
  if (payload?.object !== "whatsapp_business_account" || !Array.isArray(payload.entry)) {
    return { processed: 0, ignoredStatuses: 0, pendingFiles: [] };
  }

  let processed = 0;
  let ignoredStatuses = 0;
  let pendingFiles: number[] = [];

  runImmediateTransaction(() => {
    for (const entry of payload.entry ?? []) {
      for (const change of entry?.changes ?? []) {
        const val = change?.value;
        if (!val || typeof val !== "object") continue;
        // Ignore webhooks for a different Phone Number ID when configured.
        if (cfg.phoneNumberId && val.metadata?.phone_number_id && String(val.metadata.phone_number_id) !== cfg.phoneNumberId) {
          continue;
        }
        const statuses = Array.isArray(val.statuses) ? val.statuses : [];
        const messages = Array.isArray(val.messages) ? val.messages : [];
        if (!messages.length) {
          ignoredStatuses += statuses.length;
          continue;
        }
        const nameByWaId = new Map<string, string>();
        for (const c of val.contacts ?? []) {
          if (c?.wa_id && c?.profile?.name) nameByWaId.set(String(c.wa_id), String(c.profile.name));
        }

        for (const msg of messages) {
          const fromId = msg?.from ? String(msg.from).trim() : "";
          const wamid = msg?.id ? String(msg.id).trim() : "";
          if (!fromId || !wamid) continue;
          const profileName = nameByWaId.get(fromId) ?? null;
          const normalized = waMessageToBotUpdate(msg, profileName);
          if (!normalized) continue;

          // Check if this wamid was already processed (fast dedup before synthetic contact check).
          const already = queryRow<{ update_id: number }>(
            "SELECT update_id FROM bale_bot_updates WHERE bot_id=? AND update_id=?",
            [bot.id, normalized.update_id],
          );
          if (already) continue;

          // If the chat is not yet linked and WhatsApp's verified sender number is an Iranian mobile,
          // feed a verified contact update first so the shared pipeline links/creates the lead and sends the menu.
          const existingChat = queryRow<{ id: number; customer_id: number | null }>(
            "SELECT id, customer_id FROM bale_bot_chats WHERE bot_id=? AND chat_id=?",
            [bot.id, fromId],
          );
          const verifiedIranPhone = normPhone(fromId);
          if ((!existingChat || !existingChat.customer_id) && msg.type !== "contacts" && verifiedIranPhone) {
            const { first_name, last_name } = splitName(profileName);
            const contactUpdate = {
              update_id: waUpdateId(wamid + ":auto_contact"),
              message: {
                message_id: null,
                date: normalized.message.date,
                chat: { id: fromId, type: "private" },
                from: { id: fromId, is_bot: false, first_name, last_name, username: null },
                contact: {
                  phone_number: fromId,
                  first_name: first_name ?? "",
                  last_name: last_name ?? "",
                  user_id: fromId,
                },
              },
            };
            storeUpdate(bot as any, contactUpdate);
            const isBareGreeting = msg.type === "text" && WA_GREETING_RE.test(String(normalized.message.text ?? "").trim());
            if (isBareGreeting) {
              // Record the original wamid in bale_bot_updates so Meta retries are deduplicated without double-welcoming.
              executeChanges(
                "INSERT OR IGNORE INTO bale_bot_updates(bot_id,update_id,at) VALUES(?,?,?)",
                [bot.id, normalized.update_id, now()],
              );
              processed++;
              continue;
            }
          }

          const files = storeUpdate(bot as any, normalized);
          if (files.length) pendingFiles = pendingFiles.concat(files);
          processed++;
        }
      }
    }
  });

  if (processed > 0) {
    executeChanges("UPDATE bale_bots SET last_ok_at=?, last_error=NULL WHERE id=?", [now(), bot.id]);
    flowKick?.();
  }
  if (pendingFiles.length > 0 && opts?.autoDownloadMedia !== false) {
    for (const msgId of pendingFiles) {
      void copyWaInboundFile(bot, cfg, msgId).catch(() => {
        /* file stays pending; text flow unaffected */
      });
    }
  }
  return { processed, ignoredStatuses, pendingFiles };
}

/* ---------------- inbound media download (Meta Graph API) ---------------- */

export async function copyWaInboundFile(bot: WaBotRow, cfg: WaConfig, msgId: number): Promise<void> {
  const m = queryRow<{ id: number; chat_row: number; file_id: string; file_name: string | null; mime: string | null }>(
    "SELECT id, chat_row, file_id, file_name, mime FROM bale_bot_messages WHERE id=?",
    [msgId],
  );
  if (!m || !m.file_id) return;
  try {
    const metaRes = await fetchImpl(`${WA_GRAPH_BASE}/${encodeURIComponent(m.file_id)}`, {
      method: "GET",
      headers: { Authorization: `Bearer ${cfg.accessToken}` },
      signal: AbortSignal.timeout(20_000),
    });
    if (!metaRes.ok) {
      executeChanges("UPDATE bale_bot_messages SET file_state='error' WHERE id=?", [m.id]);
      return;
    }
    const meta = await metaRes.json();
    if (!meta?.url) {
      executeChanges("UPDATE bale_bot_messages SET file_state='error' WHERE id=?", [m.id]);
      return;
    }
    if (meta.file_size != null && Number(meta.file_size) > BB_LIMITS.inMaxBytes) {
      executeChanges("UPDATE bale_bot_messages SET file_state='too_big', size=COALESCE(size,?) WHERE id=?", [Number(meta.file_size), m.id]);
      return;
    }
    const dlRes = await fetchImpl(String(meta.url), {
      method: "GET",
      headers: { Authorization: `Bearer ${cfg.accessToken}` },
      signal: AbortSignal.timeout(120_000),
    });
    if (!dlRes.ok) {
      executeChanges("UPDATE bale_bot_messages SET file_state='error' WHERE id=?", [m.id]);
      return;
    }
    const rel = path.join(`bot_${bot.id}`, `${m.id}_${safeName(m.file_name || "file")}`);
    const dest = path.join(filesDir(), rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    let buf: Buffer;
    if (dlRes.arrayBuffer) {
      buf = Buffer.from(await dlRes.arrayBuffer());
    } else if (dlRes.body) {
      const chunks: Uint8Array[] = [];
      let total = 0;
      const reader = dlRes.body.getReader();
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > BB_LIMITS.inMaxBytes) {
          executeChanges("UPDATE bale_bot_messages SET file_state='too_big' WHERE id=?", [m.id]);
          return;
        }
        chunks.push(value);
      }
      buf = Buffer.concat(chunks);
    } else {
      executeChanges("UPDATE bale_bot_messages SET file_state='error' WHERE id=?", [m.id]);
      return;
    }
    if (buf.byteLength > BB_LIMITS.inMaxBytes) {
      executeChanges("UPDATE bale_bot_messages SET file_state='too_big', size=? WHERE id=?", [buf.byteLength, m.id]);
      return;
    }
    fs.writeFileSync(dest, buf);
    executeChanges(
      "UPDATE bale_bot_messages SET file_state='stored', file_path=?, size=COALESCE(size,?), mime=COALESCE(mime,?) WHERE id=?",
      [rel, meta.file_size != null ? Number(meta.file_size) : buf.byteLength, meta.mime_type ?? m.mime ?? null, m.id],
    );
  } catch {
    executeChanges("UPDATE bale_bot_messages SET file_state='error' WHERE id=?", [m.id]);
  }
}

/* ---------------- outbound payload builder & Meta Graph API sender ---------------- */

export function truncateWa(s: string, maxLen: number): string {
  const clean = String(s ?? "").trim();
  if (clean.length <= maxLen) return clean;
  return clean.slice(0, Math.max(1, maxLen - 1)).trimEnd() + "…";
}

function waButtonId(label: string, idx: number): string {
  const full = BTN_ID_PREFIX + label;
  if (full.length <= 200) return full;
  return `${BTN_ID_PREFIX}#${idx}:${label.slice(0, 185)}`;
}

/**
 * Convert shared outboundReplyMarkup(keyboard) into a strict Meta WhatsApp Cloud API message payload:
 * - contact keyboard → plain text with graceful Persian instruction to type the mobile number
 * - inline URL buttons → plain text with URLs appended (preview_url: true)
 * - 1–3 buttons all <=20 chars (and body <=1024) → interactive type 'button' (reply buttons)
 * - 1–10 buttons (4–10, or any title >20 chars; body <=1024) → interactive type 'list' (rows <=24 title, <=72 description)
 * - >10 buttons or body >1024 → clean numbered text fallback (never fails Meta schema validation)
 */
export function buildWaOutboundPayload(
  to: string,
  text: string,
  keyboard: string | null | undefined,
): Record<string, unknown> {
  return buildWaPayloadFromMarkup(to, text, outboundReplyMarkup(keyboard), keyboard === "contact");
}

export function buildWaPayloadFromMarkup(
  to: string,
  text: string,
  mk: Record<string, unknown> | null,
  isContactKeyboard = false,
): Record<string, unknown> {
  const base = {
    messaging_product: "whatsapp",
    recipient_type: "individual",
    to: String(to),
  };
  const bodyRaw = String(text ?? "").trim() || " ";

  // 1. Contact-share keyboard (WhatsApp has no request_contact button)
  const hasRequestContact =
    isContactKeyboard ||
    (Array.isArray((mk as any)?.keyboard) &&
      (mk as any).keyboard.some((row: any) => Array.isArray(row) && row.some((b: any) => b?.request_contact)));
  if (hasRequestContact) {
    const note = "\n\nلطفاً شماره موبایل خود را با ۰۹ تایپ و ارسال کنید (مثلاً ۰۹۱۲۳۴۵۶۷۸۹).";
    return {
      ...base,
      type: "text",
      text: { body: truncateWa(bodyRaw + note, 4096) },
    };
  }

  // 2a. Official Meta CTA URL button (e.g. Meta-safe KYC web wizard link)
  const metaCta = (mk as any)?.meta_cta_url;
  if (metaCta?.url && bodyRaw.length <= 1024) {
    return {
      ...base,
      type: "interactive",
      interactive: {
        type: "cta_url",
        body: { text: bodyRaw },
        action: {
          name: "cta_url",
          parameters: {
            display_text: truncateWa(String(metaCta.text || "ادامه"), 20),
            url: String(metaCta.url),
          },
        },
      },
    };
  }

  // 2b. Inline keyboard (e.g. sign-reminder URL button)
  if (Array.isArray((mk as any)?.inline_keyboard)) {
    const links: string[] = [];
    for (const row of (mk as any).inline_keyboard) {
      if (!Array.isArray(row)) continue;
      for (const btn of row) {
        if (btn?.url) links.push(`${btn.text ? btn.text + ": " : ""}${btn.url}`);
      }
    }
    const combined = links.length ? `${bodyRaw}\n\n${links.join("\n")}` : bodyRaw;
    return {
      ...base,
      type: "text",
      text: { body: truncateWa(combined, 4096), preview_url: links.length > 0 },
    };
  }

  // 3. Reply keyboard rows
  if (Array.isArray((mk as any)?.keyboard)) {
    const seen = new Set<string>();
    const buttons: string[] = [];
    for (const row of (mk as any).keyboard) {
      if (!Array.isArray(row)) continue;
      for (const cell of row) {
        const label = typeof cell?.text === "string" ? cell.text.trim() : "";
        if (label && !seen.has(label)) {
          seen.add(label);
          buttons.push(label);
        }
      }
    }

    if (buttons.length >= 1 && buttons.length <= 3 && buttons.every((b) => b.length <= 20) && bodyRaw.length <= 1024) {
      return {
        ...base,
        type: "interactive",
        interactive: {
          type: "button",
          body: { text: bodyRaw },
          action: {
            buttons: buttons.map((label, i) => ({
              type: "reply",
              reply: { id: waButtonId(label, i), title: label },
            })),
          },
        },
      };
    }

    if (buttons.length >= 1 && buttons.length <= 10 && bodyRaw.length <= 1024) {
      return {
        ...base,
        type: "interactive",
        interactive: {
          type: "list",
          body: { text: bodyRaw },
          action: {
            button: "انتخاب گزینه",
            sections: [
              {
                title: "گزینه‌ها",
                rows: buttons.map((label, i) => {
                  const title = truncateWa(label, 24);
                  const row: Record<string, string> = { id: waButtonId(label, i), title };
                  if (label.length > 24) row.description = truncateWa(label, 72);
                  return row;
                }),
              },
            ],
          },
        },
      };
    }

    if (buttons.length > 0) {
      const numbered = buttons.map((b, i) => `${i + 1}. ${b}`).join("\n");
      const fallback = `${bodyRaw}\n\n${numbered}\n\nلطفاً متن گزینهٔ موردنظر را ارسال کنید.`;
      return {
        ...base,
        type: "text",
        text: { body: truncateWa(fallback, 4096) },
      };
    }
  }

  // 4. Plain text
  return {
    ...base,
    type: "text",
    text: { body: truncateWa(bodyRaw, 4096) },
  };
}

export type WaSendResult =
  | { ok: true; messageId: string | null }
  | { ok: false; code: string; retryAfter: number | null; network?: boolean };

export async function waSendMessage(
  cfg: WaConfig,
  payload: Record<string, unknown>,
  timeoutMs = 20_000,
): Promise<WaSendResult> {
  const url = `${WA_GRAPH_BASE}/${encodeURIComponent(cfg.phoneNumberId)}/messages`;
  try {
    const res = await fetchImpl(url, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${cfg.accessToken}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(timeoutMs),
    });
    const json = await res.json().catch(() => ({}));
    if (res.ok) {
      const mid = json?.messages?.[0]?.id != null ? String(json.messages[0].id) : null;
      return { ok: true, messageId: mid };
    }
    const errCode = Number(json?.error?.code ?? 0);
    if (res.status === 429 || errCode === 130429 || errCode === 131048 || errCode === 80007) {
      const ra = Number(res.headers?.get?.("retry-after") ?? 0);
      return { ok: false, code: "rate_limited", retryAfter: Number.isFinite(ra) && ra > 0 ? ra : 30 };
    }
    if (res.status === 401 || errCode === 190) {
      return { ok: false, code: "token_rejected", retryAfter: null };
    }
    if (res.status === 400) {
      return { ok: false, code: "bad_request", retryAfter: null };
    }
    return { ok: false, code: `http_${res.status}`, retryAfter: null };
  } catch {
    return { ok: false, code: "network", retryAfter: null, network: true };
  }
}

/** Called from sbAttemptPlatformSend for a queued row belonging to the WhatsApp platform bot (user_id = -4). */
export async function waAttemptSend(m: any, bot: WaBotRow): Promise<void> {
  const settle = (status: "sent" | "failed", code: string | null, remoteId: number | null = null) => {
    if (status === "sent") {
      executeChanges(
        "UPDATE bale_bot_messages SET status='sent', bale_message_id=?, sent_at=?, error_code=NULL, retry_at=NULL WHERE id=?",
        [remoteId, now(), m.id],
      );
    } else {
      executeChanges(
        "UPDATE bale_bot_messages SET status='failed', error_code=?, retry_at=NULL WHERE id=?",
        [code, m.id],
      );
    }
    bbLog({
      userId: m.author_user_id ?? null,
      botId: bot.id,
      chatRow: m.chat_row,
      action: "send",
      outcome: status,
      detail: { via: "whatsapp", ...(code ? { code } : {}) },
    });
  };

  if (!flowFlagOn("whatsapp") || bot.status !== "platform_on" || !bot.token_ct) {
    return settle("failed", "bot_off");
  }
  if (m.kind !== "text" || !m.text) {
    return settle("failed", "platform_text_only");
  }
  const cfg = waOpenConfig(bot);
  if (!cfg?.accessToken || !cfg.phoneNumberId) {
    return settle("failed", "no_token");
  }

  executeChanges("UPDATE bale_bot_messages SET tries=tries+1 WHERE id=?", [m.id]);
  const payload = buildWaOutboundPayload(m.chat_id, m.text, m.keyboard);
  const r = await waSendMessage(cfg, payload);
  if (r.ok) {
    const numId = r.messageId ? waUpdateId(r.messageId) : null;
    return settle("sent", null, numId);
  }
  if ((r.code === "rate_limited" || r.network) && Number(m.tries ?? 0) < 5) {
    const waitSec = Math.max(5, r.retryAfter ?? 30);
    executeChanges(
      "UPDATE bale_bot_messages SET error_code=?, retry_at=? WHERE id=?",
      [r.code, new Date(Date.now() + waitSec * 1000).toISOString(), m.id],
    );
    return;
  }
  settle("failed", r.code);
}
