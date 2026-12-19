/**
 * Meta Instagram Messaging API thin adapter wired into the single shared customer-bot pipeline (t1247 / t1248u).
 *
 * - Inbound: Meta webhook POST → verify X-Hub-Signature-256 → ignore echoes/delivery/read → normalize
 *   entry[].messaging[] (text, quick_reply.payload, postback, attachments) → storeUpdate() (bale-bot.ts).
 * - Outbound: baleBotWorker.flushOutbox() → attemptSend() → sbAttemptPlatformSend() → igAttemptSend()
 *   using the exact same outboundReplyMarkup() keyboards as Bale/Telegram/WhatsApp:
 *   - CTA URL button (meta_cta_url / inline_keyboard URL) → Generic Template with web_url button
 *   - 1–13 reply buttons → Instagram Quick Replies (<=20-char titles)
 *   - >13 buttons or long text → clean plain-text fallback
 * - Feature flag: flag.instagram_bot_flow_v1 (call_queue_settings, default OFF).
 * - Secrets: sealed in bale_bots (user_id = -5) via bale-bot-crypto (AAD = row); never logged or returned.
 */
import crypto from "node:crypto";
import { execute, executeChanges, queryRow, runImmediateTransaction } from "./crm-db";
import { baleBotAad, openBotToken, sealBotToken, type BotKeyEnv } from "./bale-bot-crypto";
import {
  bbLog,
  ensureBaleBotSchema,
  outboundReplyMarkup,
  storeUpdate,
} from "./bale-bot";
import { IG_FLOW_FLAG, flowFlagOn } from "./customer-bot-platform";

export const IG_SENTINEL = -5;
export const IG_GRAPH_VERSION = "v21.0";
export const IG_GRAPH_BASE = `https://graph.facebook.com/${IG_GRAPH_VERSION}`;
export const IG_WEBHOOK_PATH = "/api/instagram/webhook";
export { IG_FLOW_FLAG };

export type IgConfig = {
  igAccountId: string;
  pageId: string | null;
  accessToken: string;
  appSecret: string;
  verifyToken: string;
  username: string | null;
};

export type IgBotRow = {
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
  headers?: { get: (name: string) => string | null };
};
type FetchLike = (url: string, init?: any) => Promise<FetchRes>;

let fetchImpl: FetchLike = (u, i) => fetch(u, i) as unknown as Promise<FetchRes>;
export const setIgFetch = (f: FetchLike | null) => {
  fetchImpl = f ?? ((u, i) => fetch(u, i) as unknown as Promise<FetchRes>);
};

let envImpl: () => BotKeyEnv = () => process.env as BotKeyEnv;
export const setIgEnv = (f: (() => BotKeyEnv) | null) => {
  envImpl = f ?? (() => process.env as BotKeyEnv);
};

let flowKick: (() => void) | null = null;
export const setIgFlowKick = (k: (() => void) | null) => {
  flowKick = k;
};

const now = () => new Date().toISOString();

/** Redact Meta EAA.../IGAA... tokens and explicit secrets from error strings before logging. */
export function igRedact(s: unknown, ...secrets: (string | null | undefined)[]): string {
  let t = String(s ?? "");
  for (const k of secrets) {
    if (k && k.length >= 6) t = t.split(k).join("<redacted>");
  }
  return t.replace(/(?:EAA|IGAA)[A-Za-z0-9_-]{20,}/g, "<redacted>").slice(0, 240);
}

/* ---------------- config storage (sealed in bale_bots user_id=-5) ---------------- */

export function igBotRow(): IgBotRow | undefined {
  try {
    return queryRow<IgBotRow>("SELECT * FROM bale_bots WHERE user_id=?", [IG_SENTINEL]);
  } catch {
    return undefined;
  }
}

export function igOpenConfig(bot?: IgBotRow | null): IgConfig | null {
  const b = bot ?? igBotRow();
  let parsed: Partial<IgConfig> = {};
  if (b?.token_ct && Number(b.user_id) === IG_SENTINEL) {
    try {
      const plain = openBotToken(envImpl(), b.token_ct, baleBotAad(b.id, IG_SENTINEL)).plaintext;
      const obj = JSON.parse(plain);
      if (obj && typeof obj === "object") parsed = obj as Partial<IgConfig>;
    } catch {
      return null;
    }
  }
  const igAccountId = String(parsed.igAccountId || b?.bot_user_id || "").trim();
  const accessToken = String(parsed.accessToken || "").trim();
  const appSecret = String(parsed.appSecret || "").trim();
  const verifyToken = String(parsed.verifyToken || "").trim();
  if (!igAccountId && !accessToken && !appSecret && !verifyToken) return null;
  return {
    igAccountId,
    pageId: parsed.pageId ? String(parsed.pageId).trim() : null,
    accessToken,
    appSecret,
    verifyToken,
    username: parsed.username ? String(parsed.username).trim() : (b?.bot_username ?? null),
  };
}

export class IgConfigError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export function igSaveConfig(
  actorUserId: number,
  input: {
    igAccountId?: unknown;
    pageId?: unknown;
    accessToken?: unknown;
    appSecret?: unknown;
    verifyToken?: unknown;
    username?: unknown;
  },
) {
  ensureBaleBotSchema();
  const existingRow = igBotRow();
  const existing = igOpenConfig(existingRow);

  const igAccountId = String(input.igAccountId ?? existing?.igAccountId ?? "").trim();
  const pageId = input.pageId !== undefined
    ? (String(input.pageId || "").trim() || null)
    : (existing?.pageId ?? null);
  const accessToken = String(input.accessToken ?? existing?.accessToken ?? "").trim();
  const appSecret = String(input.appSecret ?? existing?.appSecret ?? "").trim();
  const verifyToken = String(input.verifyToken ?? existing?.verifyToken ?? "").trim();
  const username = input.username !== undefined
    ? (String(input.username || "").trim().replace(/^@+/, "") || null)
    : (existing?.username ?? null);

  if (!igAccountId || !/^\d{5,32}$/.test(igAccountId)) {
    throw new IgConfigError(400, "invalid_ig_account_id", "شناسهٔ حساب اینستاگرام (IG Account ID) معتبر نیست.");
  }
  if (!accessToken || accessToken.length < 10) {
    throw new IgConfigError(400, "invalid_access_token", "توکن دسترسی اینستاگرام الزامی است.");
  }
  if (!appSecret || appSecret.length < 8) {
    throw new IgConfigError(400, "invalid_app_secret", "کلید App Secret متا الزامی است.");
  }
  if (!verifyToken || verifyToken.length < 6) {
    throw new IgConfigError(400, "invalid_verify_token", "کلید Verify Token وب‌هوک الزامی است (حداقل ۶ کاراکتر).");
  }

  const t = now();
  const payload = JSON.stringify({ igAccountId, pageId, accessToken, appSecret, verifyToken, username });
  let botId = existingRow?.id ?? 0;
  runImmediateTransaction(() => {
    if (!botId) {
      botId = execute(
        "INSERT INTO bale_bots(user_id,token_ct,token_key_id,bot_user_id,bot_username,bot_name,status,created_at,updated_at) VALUES(?,'','pending',?,?,?,'off',?,?)",
        [IG_SENTINEL, igAccountId, username, username ? `@${username}` : "ربات اینستاگرام", t, t],
      );
    }
    const sealed = sealBotToken(envImpl(), payload, baleBotAad(botId, IG_SENTINEL));
    executeChanges(
      "UPDATE bale_bots SET token_ct=?, token_key_id=?, bot_user_id=?, bot_username=?, bot_name=?, status='platform_on', last_error=NULL, updated_at=? WHERE id=?",
      [sealed.value, sealed.keyId, igAccountId, username, username ? `@${username}` : "ربات اینستاگرام", t, botId],
    );
  });
  bbLog({ userId: actorUserId, botId, action: "instagram.config.save", outcome: "ok", detail: { igAccountId } });
  return igPublicConfigView();
}

export function igDisconnect(actorUserId: number) {
  ensureBaleBotSchema();
  const row = igBotRow();
  if (row) {
    executeChanges(
      "UPDATE bale_bots SET token_ct=NULL, token_key_id=NULL, status='off', last_error=NULL, updated_at=? WHERE id=?",
      [now(), row.id],
    );
    bbLog({ userId: actorUserId, botId: row.id, action: "instagram.config.disconnect", outcome: "ok" });
  }
  return igPublicConfigView();
}

export function igPublicConfigView() {
  const row = igBotRow();
  const cfg = igOpenConfig(row);
  return {
    connected: !!row && row.status === "platform_on" && !!row.token_ct && !!cfg?.accessToken && !!cfg?.igAccountId,
    flagOn: flowFlagOn("instagram"),
    flagKey: IG_FLOW_FLAG,
    webhookPath: IG_WEBHOOK_PATH,
    igAccountId: cfg?.igAccountId || row?.bot_user_id || null,
    pageId: cfg?.pageId ?? null,
    username: cfg?.username || row?.bot_username || null,
    hasAccessToken: !!cfg?.accessToken,
    hasAppSecret: !!cfg?.appSecret,
    hasVerifyToken: !!cfg?.verifyToken,
    status: row?.status ?? "off",
    lastError: row?.last_error ?? null,
  };
}

/* ---------------- webhook verification (GET challenge + POST HMAC-SHA256) ---------------- */

function timingSafeStrEqual(a: string, b: string): boolean {
  const ba = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ba.length !== bb.length || ba.length === 0) return false;
  return crypto.timingSafeEqual(ba, bb);
}

export function verifyIgWebhookChallenge(
  mode: unknown,
  token: unknown,
  challenge: unknown,
): string | null {
  if (!flowFlagOn("instagram")) return null;
  if (mode !== "subscribe" || typeof token !== "string" || typeof challenge !== "string" || !challenge) {
    return null;
  }
  const cfg = igOpenConfig();
  if (!cfg?.verifyToken) return null;
  return timingSafeStrEqual(token, cfg.verifyToken) ? challenge : null;
}

export function verifyIgSignature(
  rawBody: Buffer,
  signatureHeader: string | undefined,
  appSecret?: string | null,
): boolean {
  const secret = appSecret ?? igOpenConfig()?.appSecret ?? "";
  if (!secret || !signatureHeader) return false;
  const trimmed = signatureHeader.trim();
  if (!trimmed.startsWith("sha256=")) return false;
  const gotHex = trimmed.slice(7);
  if (!/^[0-9a-fA-F]{64}$/.test(gotHex)) return false;
  const expected = crypto.createHmac("sha256", secret).update(rawBody).digest();
  const got = Buffer.from(gotHex, "hex");
  return got.length === expected.length && crypto.timingSafeEqual(got, expected);
}

/* ---------------- inbound webhook normalization → shared storeUpdate() ---------------- */

export type IgMessagingEvent = {
  sender?: { id?: string };
  recipient?: { id?: string };
  timestamp?: number;
  message?: {
    mid?: string;
    text?: string;
    is_echo?: boolean;
    quick_reply?: { payload?: string };
    attachments?: Array<{
      type?: string;
      payload?: { url?: string };
    }>;
  };
  postback?: {
    mid?: string;
    title?: string;
    payload?: string;
  };
  delivery?: Record<string, unknown>;
  read?: Record<string, unknown>;
  reaction?: Record<string, unknown>;
};

export type IgWebhookPayload = {
  object?: string;
  entry?: Array<{
    id?: string;
    time?: number;
    messaging?: IgMessagingEvent[];
  }>;
};

/** Deterministic safe integer (52-bit positive) for bale_bot_updates deduplication. */
export function igUpdateId(seed: string): number {
  const h = crypto.createHash("sha256").update("ig:" + seed).digest();
  const hi = h.readUInt32BE(0) & 0x000fffff; // 20 bits
  const lo = h.readUInt32BE(4);             // 32 bits
  const n = hi * 0x100000000 + lo;          // <= 2^52 - 1 (always safe integer)
  return n > 0 ? n : 1;
}

export function igEventToBotUpdate(event: IgMessagingEvent): { update_id: number; message: any } | null {
  if (!event || typeof event !== "object") return null;
  if (event.delivery || event.read || event.reaction) return null;

  const senderId = event.sender?.id ? String(event.sender.id).trim() : "";
  if (!senderId) return null;

  const tsMs = typeof event.timestamp === "number" && Number.isFinite(event.timestamp) ? event.timestamp : Date.now();
  const dateSec = Math.floor(tsMs > 1e12 ? tsMs / 1000 : tsMs);

  const baseMessage = {
    date: dateSec,
    chat: { id: senderId, type: "private" },
    from: {
      id: senderId,
      is_bot: false,
      first_name: null,
      last_name: null,
      username: null,
    },
  };

  // 1. Postback (tap on template button / Get Started)
  if (event.postback) {
    const pbText = String(event.postback.payload || event.postback.title || "").trim();
    if (!pbText) return null;
    const seed = event.postback.mid || `pb:${senderId}:${tsMs}:${pbText}`;
    const uid = igUpdateId(seed);
    return {
      update_id: uid,
      message: {
        ...baseMessage,
        message_id: uid,
        text: pbText,
      },
    };
  }

  // 2. Standard message (text / quick_reply / attachments)
  const msg = event.message;
  if (!msg || msg.is_echo === true) return null;
  const mid = msg.mid ? String(msg.mid).trim() : "";
  if (!mid) return null;
  const uid = igUpdateId(mid);

  // Quick reply payload takes precedence if present (maps cleanly to button label)
  const qrPayload = msg.quick_reply?.payload ? String(msg.quick_reply.payload).trim() : "";
  const rawText = typeof msg.text === "string" ? msg.text.trim() : "";
  const text = qrPayload || rawText;

  if (text) {
    return {
      update_id: uid,
      message: {
        ...baseMessage,
        message_id: uid,
        text,
      },
    };
  }

  // Attachments (image / audio / video / file)
  const att = Array.isArray(msg.attachments) ? msg.attachments[0] : null;
  if (att?.type) {
    const url = att.payload?.url ? String(att.payload.url) : "";
    if (att.type === "image") {
      return {
        update_id: uid,
        message: {
          ...baseMessage,
          message_id: uid,
          photo: [{ file_id: url || `ig_img_${mid}`, file_size: null }],
        },
      };
    }
    if (att.type === "audio") {
      return {
        update_id: uid,
        message: {
          ...baseMessage,
          message_id: uid,
          voice: { file_id: url || `ig_aud_${mid}`, mime_type: "audio/mpeg" },
        },
      };
    }
    if (att.type === "video") {
      return {
        update_id: uid,
        message: {
          ...baseMessage,
          message_id: uid,
          video: { file_id: url || `ig_vid_${mid}`, mime_type: "video/mp4" },
        },
      };
    }
    if (att.type === "file") {
      return {
        update_id: uid,
        message: {
          ...baseMessage,
          message_id: uid,
          document: { file_id: url || `ig_doc_${mid}`, file_name: "attachment" },
        },
      };
    }
  }

  return null;
}

export function handleIgWebhookPayload(payload: IgWebhookPayload): {
  processed: number;
  ignoredEvents: number;
} {
  if (!flowFlagOn("instagram")) return { processed: 0, ignoredEvents: 0 };
  const bot = igBotRow();
  if (!bot || bot.status !== "platform_on" || !bot.token_ct) return { processed: 0, ignoredEvents: 0 };
  const cfg = igOpenConfig(bot);
  if (!cfg) return { processed: 0, ignoredEvents: 0 };
  if (payload?.object !== "instagram" && payload?.object !== "page") return { processed: 0, ignoredEvents: 0 };

  let processed = 0;
  let ignoredEvents = 0;

  runImmediateTransaction(() => {
    for (const entry of payload.entry ?? []) {
      const events = Array.isArray(entry?.messaging) ? entry.messaging : [];
      for (const ev of events) {
        if (!ev || typeof ev !== "object") continue;
        if (ev.delivery || ev.read || ev.reaction || ev.message?.is_echo === true) {
          ignoredEvents++;
          continue;
        }
        // Skip self-sent events where sender is our own IG account / page
        const senderId = ev.sender?.id ? String(ev.sender.id).trim() : "";
        if (!senderId || senderId === cfg.igAccountId || (cfg.pageId && senderId === cfg.pageId)) {
          ignoredEvents++;
          continue;
        }
        const normalized = igEventToBotUpdate(ev);
        if (!normalized) {
          ignoredEvents++;
          continue;
        }
        storeUpdate(bot as any, normalized);
        processed++;
      }
    }
  });

  if (processed > 0) {
    executeChanges("UPDATE bale_bots SET last_ok_at=?, last_error=NULL WHERE id=?", [now(), bot.id]);
    flowKick?.();
  }
  return { processed, ignoredEvents };
}

/* ---------------- outbound payload builder (shared outboundReplyMarkup → Instagram Messaging API) ---------------- */

function truncateIg(s: string, max: number): string {
  const clean = String(s ?? "").trim();
  if (clean.length <= max) return clean;
  return clean.slice(0, Math.max(1, max - 1)).trimEnd() + "…";
}

/**
 * Maps the shared Bot-API reply_markup from outboundReplyMarkup(keyboard) into a valid Meta Instagram Messaging API payload:
 * - Meta CTA URL / inline_keyboard URL → Generic Template with web_url button
 * - contact keyboard → plain text asking for mobile number (Instagram has no request_contact button)
 * - 1–13 reply buttons → Instagram Quick Replies (<=20-char titles, full label in payload)
 * - >13 buttons or long text → clean numbered plain-text fallback
 */
export function buildIgOutboundPayload(
  to: string,
  text: string,
  keyboard: string | null | undefined,
): Record<string, unknown> {
  return buildIgPayloadFromMarkup(to, text, outboundReplyMarkup(keyboard), keyboard === "contact");
}

export function buildIgPayloadFromMarkup(
  to: string,
  text: string,
  mk: Record<string, unknown> | null,
  isContactKeyboard = false,
): Record<string, unknown> {
  const base = {
    recipient: { id: String(to) },
    messaging_type: "RESPONSE",
  };
  const bodyRaw = String(text ?? "").trim() || " ";

  // 1. Official Meta CTA URL button (Generic Template web_url)
  const cta = (mk as any)?.meta_cta_url;
  const firstInlineUrl = (() => {
    if (cta?.url) return { text: String(cta.text || "ادامه"), url: String(cta.url) };
    if (Array.isArray((mk as any)?.inline_keyboard)) {
      for (const row of (mk as any).inline_keyboard) {
        if (!Array.isArray(row)) continue;
        for (const btn of row) {
          if (btn?.url) return { text: String(btn.text || "مشاهده"), url: String(btn.url) };
        }
      }
    }
    return null;
  })();

  if (firstInlineUrl) {
    const lines = bodyRaw.split(/\n+/).map((l) => l.trim()).filter(Boolean);
    const title = truncateIg(lines[0] || "تکمیل درخواست تسهیلات", 80);
    const subtitle = lines.length > 1 ? truncateIg(lines.slice(1).join(" "), 80) : undefined;
    const element: Record<string, unknown> = {
      title,
      ...(subtitle ? { subtitle } : {}),
      buttons: [
        {
          type: "web_url",
          url: firstInlineUrl.url,
          title: truncateIg(firstInlineUrl.text, 20),
        },
      ],
    };
    return {
      ...base,
      message: {
        attachment: {
          type: "template",
          payload: {
            template_type: "generic",
            elements: [element],
          },
        },
      },
    };
  }

  // 2. Contact-share keyboard (Instagram has no request_contact button)
  const hasRequestContact =
    isContactKeyboard ||
    (Array.isArray((mk as any)?.keyboard) &&
      (mk as any).keyboard.some((row: any) => Array.isArray(row) && row.some((b: any) => b?.request_contact)));
  if (hasRequestContact) {
    const note = "\n\nلطفاً شماره موبایل خود را با ۰۹ تایپ و ارسال کنید (مثلاً ۰۹۱۲۳۴۵۶۷۸۹) یا برای شروع، عبارت «درخواست تسهیلات» را بفرستید.";
    return {
      ...base,
      message: { text: truncateIg(bodyRaw + note, 1000) },
    };
  }

  // 3. Reply keyboard rows → Instagram Quick Replies (<=13 items, <=20-char titles)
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

    if (buttons.length >= 1 && buttons.length <= 13 && bodyRaw.length <= 1000) {
      return {
        ...base,
        message: {
          text: bodyRaw,
          quick_replies: buttons.map((label) => ({
            content_type: "text",
            title: truncateIg(label, 20),
            payload: label,
          })),
        },
      };
    }

    if (buttons.length > 0) {
      const numbered = buttons.map((b, i) => `${i + 1}. ${b}`).join("\n");
      return {
        ...base,
        message: { text: truncateIg(`${bodyRaw}\n\n${numbered}`, 1000) },
      };
    }
  }

  // 4. Plain text
  return {
    ...base,
    message: { text: truncateIg(bodyRaw, 1000) },
  };
}

export type IgSendResult =
  | { ok: true; messageId: string | null }
  | { ok: false; code: string; retryAfter: number | null; network?: boolean };

export async function igSendMessage(
  cfg: IgConfig,
  payload: Record<string, unknown>,
  timeoutMs = 20_000,
): Promise<IgSendResult> {
  const url = `${IG_GRAPH_BASE}/${encodeURIComponent(cfg.igAccountId)}/messages`;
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
      const mid = json?.message_id != null ? String(json.message_id) : null;
      return { ok: true, messageId: mid };
    }
    const errCode = Number(json?.error?.code ?? 0);
    if (res.status === 429 || errCode === 4 || errCode === 32 || errCode === 613) {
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

/** Called from sbAttemptPlatformSend for a queued row belonging to the Instagram platform bot (user_id = -5). */
export async function igAttemptSend(m: any, bot: IgBotRow): Promise<void> {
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
      detail: { via: "instagram", ...(code ? { code } : {}) },
    });
  };

  if (!flowFlagOn("instagram") || bot.status !== "platform_on" || !bot.token_ct) {
    return settle("failed", "bot_off");
  }
  if (m.kind !== "text" || !m.text) {
    return settle("failed", "platform_text_only");
  }
  const cfg = igOpenConfig(bot);
  if (!cfg?.accessToken || !cfg.igAccountId) {
    return settle("failed", "no_token");
  }

  executeChanges("UPDATE bale_bot_messages SET tries=tries+1 WHERE id=?", [m.id]);
  const payload = buildIgOutboundPayload(m.chat_id, m.text, m.keyboard);
  const r = await igSendMessage(cfg, payload);
  if (r.ok) {
    const numId = r.messageId ? igUpdateId(r.messageId) : null;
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
