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

/** t1068 one source: the menu/bottom-bar badge is the SAME number as the list chip. Copies counts.unread of the freshest list that has no expert filter. */
export function syncMeUnreadFromList(qc: QueryClient) {
  let best: { n: number; at: number } | null = null;
  for (const [key, d] of qc.getQueriesData<BbChats>({ queryKey: ['bb-chats'] })) {
    if (!d || String(key[1] ?? '').includes('expert=')) continue;
    const at = qc.getQueryState(key)?.dataUpdatedAt ?? 0;
    if (!best || at >= best.at) best = { n: d.counts.unread ?? 0, at };
  }
  if (best) qc.setQueryData(['bale-bot-me'], (old: BbMe | null | undefined) => (old && old.unread !== best!.n ? { ...old, unread: best!.n } : old));
}

/** Instantly turn the list row white (drop `.un`/`.mu`) for this viewer; other staff pick it up on the next list poll. */
export function markBbChatReadLocal(qc: QueryClient, chatId: number) {
  if (chatId == null || !Number.isFinite(chatId)) return;
  qc.setQueriesData<BbChats>({ queryKey: ['bb-chats'] }, (old) => bbChatsMarkedRead(old, chatId));
  qc.setQueryData(['bb-chat', chatId], (old: ChatPage | undefined) => (old && old.chat.unread ? { ...old, chat: { ...old.chat, unread: 0 } } : old));
  syncMeUnreadFromList(qc);
}
/** t1068 «علامت خوانده‌نشده»: pure list patch for this viewer (blue dot + red row; SHARED with everyone who can see the chat; counted as unread until anyone opens it). */
export function bbChatsMarkedUnread(old: BbChats | undefined, chatId: number, on: boolean, by?: string | null): BbChats | undefined {
  if (!old) return old;
  const row = old.chats.find((c) => c.id === chatId || !!c.bots?.some((b) => b.id === chatId));
  if (!row || !!row.markedUnread === on) return old;
  const wasCounted = row.unread > 0 || !!row.markedUnread; const nowCounted = row.unread > 0 || on;
  const chats = old.chats.map((c) => (c === row ? { ...c, markedUnread: on, markedBy: on ? (by ?? null) : null, markedAt: on ? new Date().toISOString() : undefined } : c));
  const d = (nowCounted ? 1 : 0) - (wasCounted ? 1 : 0);
  return { ...old, chats, counts: { ...old.counts, unread: Math.max(0, (old.counts.unread ?? 0) + d) } };
}
export function markBbChatUnreadLocal(qc: QueryClient, chatId: number, on: boolean) {
  qc.setQueriesData<BbChats>({ queryKey: ['bb-chats'] }, (old) => bbChatsMarkedUnread(old, chatId, on, qc.getQueryData<{ name?: string }>(['bale-bot-me'])?.name));
  syncMeUnreadFromList(qc);
}
