/**
 * t1247 / t1248u — ONE customer-bot flow for every messenger (Bale, Telegram, WhatsApp, later Rubika …).
 *
 * The customer flow is written once: bale-contact.ts (first ask, «اشتراک شماره», typed number, link / new lead) and customer-bale.ts
 * (menu, identity, Shahkar → OTP → credit, plans, documents, filing, AI, handoff). It runs on bale_bot_chats / bale_bot_messages rows
 * and is entered through ONE inbound pipeline: storeUpdate() in bale-bot.ts, which takes a Bot-API-shaped update
 * ({ update_id, message | edited_message }). Each messenger only adds a thin adapter:
 *   receive → hand its updates to storeUpdate()            Bale: BaleBotWorker.poll        Telegram: social-bots sbPollOnce (flag ON)
 *                                                          WhatsApp: routes/whatsapp-webhook.ts → whatsapp-bot.ts (flag ON)
 *   send    → deliver a queued row; text + reply_markup     Bale: attemptSend               Telegram/WhatsApp: sbAttemptPlatformSend
 *             built by outboundReplyMarkup() (same keyboards for every platform)
 *   files   → Bot API getFile + /file/bot… download         copyInboundFile(bot, token, id, FLOW_API_BASE[platform])
 *             WhatsApp Graph API media GET                  copyWaInboundFile(bot, cfg, id)
 * A change to a text, keyboard or step therefore reaches every connected messenger with no extra code.
 *
 * Flags (call_queue_settings, absent / ≠'1' = OFF):
 *   flag.telegram_bot_flow_v1   OFF → Telegram chats stay inbox-only (t1154).
 *   flag.whatsapp_bot_flow_v1   OFF → WhatsApp webhook no-ops / disabled, nothing stored or sent.
 * Bale bots (user_id ≥ 0) never depend on either flag.
 */
import { queryRow } from "./crm-db";

export const TG_FLOW_FLAG = "flag.telegram_bot_flow_v1";
export const WA_FLOW_FLAG = "flag.whatsapp_bot_flow_v1";
export type FlowPlatform = "bale" | "telegram" | "rubika" | "whatsapp";
/** bale_bots.user_id sentinels of the platform bots (social-bots.ts SB_PLATFORMS). */
const SENTINEL_PLATFORM: Record<string, FlowPlatform> = { "-1": "telegram", "-2": "rubika", "-4": "whatsapp" };
export const FLOW_API_BASE: Record<"bale" | "telegram", string> = { bale: "https://tapi.bale.ai", telegram: "https://api.telegram.org" };
export const PLATFORM_LABEL: Record<FlowPlatform, string> = { bale: "بله", telegram: "تلگرام", rubika: "روبیکا", whatsapp: "واتساپ" };

const setting = (k: string) => { try { return queryRow<{ value: string }>("SELECT value FROM call_queue_settings WHERE key=?", [k])?.value; } catch { return undefined; } };

export function botPlatform(bot: { user_id: number } | null | undefined): FlowPlatform | null {
  if (!bot) return null;
  const n = Number(bot.user_id);
  if (!(n < 0)) return "bale";
  return SENTINEL_PLATFORM[String(n)] ?? null;
}
/** «بله» for every Bale bot (so Bale texts stay byte-identical), «تلگرام» / «واتساپ» for platform bots … */
export const platformLabel = (bot: { user_id: number } | null | undefined) => PLATFORM_LABEL[botPlatform(bot) ?? "bale"];

/** Is the customer flow switched on for this platform? Bale: always (its own flags gate it as before). */
export function flowFlagOn(p: FlowPlatform | null): boolean {
  if (p === "bale") return true;
  if (p === "telegram") return setting(TG_FLOW_FLAG) === "1";
  if (p === "whatsapp") return setting(WA_FLOW_FLAG) === "1";
  return false; // rubika: no adapter yet
}

/** A platform bot (user_id < 0) that runs the customer flow: its flow flag is ON and it is connected
 *  (status platform_on + sealed token). Always false for Bale bots. */
export function isFlowPlatformBot(bot: { user_id: number; status?: string | null; token_ct?: string | null } | null | undefined): boolean {
  if (!bot || !(Number(bot.user_id) < 0)) return false;
  const p = botPlatform(bot);
  if (!p || p === "bale" || !flowFlagOn(p)) return false;
  const row = bot.status !== undefined && bot.token_ct !== undefined
    ? bot : queryRow<{ status: string; token_ct: string | null }>("SELECT status, token_ct FROM bale_bots WHERE user_id=?", [Number(bot.user_id)]);
  if (!row || row.status !== "platform_on" || !row.token_ct) return false;
  return p === "whatsapp" ? true : setting("flag.social_bots_v1") === "1";
}

/** The company customer bot: the shared Bale bot «نفیس وام» (user_id 0) or a platform bot running the flow.
 *  For every Bale bot this equals isSharedCustomerBot(). */
export const isCompanyCustomerBot = (bot: { user_id: number; status?: string | null; token_ct?: string | null } | null | undefined) =>
  !!bot && (Number(bot.user_id) === 0 || isFlowPlatformBot(bot));

/** Label of the messenger a chat row came from (for staff-facing «ثبت از ربات …» notes). */
export function platformLabelOfChat(chatRow: number | null | undefined): string {
  if (!chatRow) return PLATFORM_LABEL.bale;
  const b = queryRow<{ user_id: number }>("SELECT b.user_id FROM bale_bot_chats c JOIN bale_bots b ON b.id=c.bot_id WHERE c.id=?", [chatRow]);
  return platformLabel(b ?? null);
}
