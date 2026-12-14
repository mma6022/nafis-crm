/**
 * t1138 «ایموجی در گفتگوی بله»: emoji picker in the composer of «گفتگوهای بله».
 * Flag: flag.bale_chat_emoji_v1 (call_queue_settings; only '1' is ON; absent = OFF). OFF → GET /api/bale-bot/me carries no
 * `chatEmoji`, so the inbox renders exactly as before. The picker itself is client-side only; nothing is sent or stored here.
 */
import { queryRow } from "./crm-db";

export const BALE_CHAT_EMOJI_FLAG = "flag.bale_chat_emoji_v1";
export const baleChatEmojiOn = (): boolean => {
  try { return queryRow<{ value: string }>("SELECT value FROM call_queue_settings WHERE key=?", [BALE_CHAT_EMOJI_FLAG])?.value === "1"; } catch { return false; }
};
