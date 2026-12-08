/* t1029: optimistic shared-read on the Bale inbox list (white row, no wait for the 5s poll). */
import type { QueryClient } from '@tanstack/react-query';
import type { BbChat, BbChats, BbMe, BbMessage } from './api';

type ChatPage = { chat: BbChat; messages: BbMessage[]; hasMore?: boolean };

function decTagUnread(tags: NonNullable<BbChats['counts']['tags']>, chatTags?: BbChat['tags']): NonNullable<BbChats['counts']['tags']> {
  const ids = (chatTags ?? []).map((t) => t.id);
  if (!ids.length) return { ...tags, untaggedUnread: Math.max(0, (tags.untaggedUnread ?? 0) - 1) };
  const unreadByTag = { ...tags.unreadByTag };
  for (const id of ids) if (unreadByTag[id]) unreadByTag[id] = Math.max(0, unreadByTag[id] - 1);
  return { ...tags, unreadByTag };
}

/** Pure list patch: the opened/replied row goes to unread=0 and the unread counts drop by one. */
export function bbChatsMarkedRead(old: BbChats | undefined, chatId: number): BbChats | undefined {
  if (!old) return old;
  const row = old.chats.find((c) => c.id === chatId || !!c.bots?.some((b) => b.id === chatId));
  if (!row || (!row.unread && !row.markedUnread)) return old;
  chatId = row.id;
  const chats = old.chats.map((c) => (c.id === chatId ? { ...c, unread: 0, markedUnread: false } : c));
  const tags = old.counts.tags ? decTagUnread(old.counts.tags, row.tags) : old.counts.tags;
  return { ...old, chats, counts: { ...old.counts, unread: Math.max(0, (old.counts.unread ?? 0) - 1), ...(tags ? { tags } : {}) } };
}

export function chatWasUnreadInCache(qc: QueryClient, chatId: number): boolean {
  const thread = qc.getQueryData<ChatPage>(['bb-chat', chatId]);
  if ((thread?.chat.unread ?? 0) > 0) return true;
  return qc.getQueriesData<BbChats>({ queryKey: ['bb-chats'] }).some(([, d]) => !!d?.chats.some((c) => c.id === chatId && c.unread > 0));
}

/** Instantly turn the list row white (drop `.un`) for this viewer; other staff pick it up on the next list poll. */
export function markBbChatReadLocal(qc: QueryClient, chatId: number) {
  if (chatId == null || !Number.isFinite(chatId)) return;
  const wasUnread = chatWasUnreadInCache(qc, chatId);
  qc.setQueriesData<BbChats>({ queryKey: ['bb-chats'] }, (old) => bbChatsMarkedRead(old, chatId));
  qc.setQueryData(['bb-chat', chatId], (old: ChatPage | undefined) => (old && old.chat.unread ? { ...old, chat: { ...old.chat, unread: 0 } } : old));
  if (wasUnread) qc.setQueryData(['bale-bot-me'], (old: BbMe | null | undefined) => (old && old.unread > 0 ? { ...old, unread: old.unread - 1 } : old));
}

/** t1068 «علامت خوانده‌نشده»: pure list patch for this viewer (blue dot + red row; counted as unread until they open it again). */
export function bbChatsMarkedUnread(old: BbChats | undefined, chatId: number, on: boolean): BbChats | undefined {
  if (!old) return old;
  const row = old.chats.find((c) => c.id === chatId || !!c.bots?.some((b) => b.id === chatId));
  if (!row || !!row.markedUnread === on) return old;
  const wasCounted = row.unread > 0 || !!row.markedUnread; const nowCounted = row.unread > 0 || on;
  const chats = old.chats.map((c) => (c === row ? { ...c, markedUnread: on } : c));
  const d = (nowCounted ? 1 : 0) - (wasCounted ? 1 : 0);
  return { ...old, chats, counts: { ...old.counts, unread: Math.max(0, (old.counts.unread ?? 0) + d) } };
}
export function markBbChatUnreadLocal(qc: QueryClient, chatId: number, on: boolean) {
  qc.setQueriesData<BbChats>({ queryKey: ['bb-chats'] }, (old) => bbChatsMarkedUnread(old, chatId, on));
}
