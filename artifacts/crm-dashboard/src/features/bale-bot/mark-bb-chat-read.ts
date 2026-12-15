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

/** t1192: chats this viewer has just read here (list row id -> lastAt at that moment). While the «خوانده‌نشده» filter is on they must not
 *  come back from a poll that was already in flight, so the unread list drops them at once and only shows them again when a newer message
 *  arrives or the viewer marks them unread. Per tab, in memory. */
const justRead = new Map<number, string>();
export function noteBbChatRead(rowId: number, lastAt: string | null | undefined) { justRead.set(rowId, lastAt ?? ''); }
export function forgetBbChatRead(rowId: number) { justRead.delete(rowId); }
export function resetBbChatReadNotes() { justRead.clear(); }
/** Pure: the «خوانده‌نشده» list without the rows that were just read here (a newer message or «علامت خوانده‌نشده» brings a row back). Same array when nothing to drop. */
export function dropJustReadFromUnread<T extends { id: number; lastAt: string | null; markedUnread?: boolean }>(chats: T[]): T[] {
  if (!justRead.size) return chats;
  const out = chats.filter((c) => {
    const at = justRead.get(c.id);
    if (at === undefined) return true;
    if (c.markedUnread || (c.lastAt ?? '') > at) { justRead.delete(c.id); return true; }
    return false;
  });
  return out.length === chats.length ? chats : out;
}

/** Pure list patch: a chat got a newer message (incoming in the open thread, or just sent). The row takes the new time / preview and moves up
 *  to its place by last-message time (inside its star level when «فضای کار بله» stars are on), so «همه» is ordered right without waiting for the 5s poll. */
export function bbChatsBumped(old: BbChats | undefined, chatId: number, patch: { lastAt: string; lastPreview?: string | null; lastOut?: boolean }): BbChats | undefined {
  if (!old) return old;
  const i = old.chats.findIndex((c) => c.id === chatId || !!c.bots?.some((b) => b.id === chatId));
  if (i < 0) return old;
  const cur = old.chats[i]!;
  if ((cur.lastAt ?? '') > patch.lastAt) return old; // never move a row back
  const row: BbChat = { ...cur, lastAt: patch.lastAt, ...(patch.lastPreview !== undefined ? { lastPreview: patch.lastPreview } : {}), ...(patch.lastOut !== undefined ? { lastOut: patch.lastOut } : {}) };
  const rest = old.chats.filter((_, k) => k !== i);
  const stars = (c: BbChat) => c.stars ?? 0;
  let at = rest.findIndex((c) => stars(c) < stars(row) || (stars(c) === stars(row) && (c.lastAt ?? '') <= patch.lastAt));
  if (at < 0) at = rest.length;
  return { ...old, chats: [...rest.slice(0, at), row, ...rest.slice(at)] };
}
export function bumpBbChatLocal(qc: QueryClient, chatId: number, patch: { lastAt: string; lastPreview?: string | null; lastOut?: boolean }) {
  for (const [, d] of qc.getQueriesData<BbChats>({ queryKey: ['bb-chats'] })) {
    const row = d?.chats.find((c) => c.id === chatId || !!c.bots?.some((b) => b.id === chatId));
    if (row && justRead.has(row.id) && patch.lastAt > (justRead.get(row.id) ?? '')) justRead.set(row.id, patch.lastAt); // the open (already read) chat stays out of the unread list
  }
  qc.setQueriesData<BbChats>({ queryKey: ['bb-chats'] }, (old) => bbChatsBumped(old, chatId, patch));
}

/** Instantly turn the list row white (drop .un / .mu) for this viewer; other staff pick it up on the next list poll. */
export function markBbChatReadLocal(qc: QueryClient, chatId: number) {
  if (chatId == null || !Number.isFinite(chatId)) return;
  // t1192: remember it before the cache is patched, so the unread filter drops the row in the same render.
  const thread = qc.getQueryData<ChatPage>(['bb-chat', chatId]);
  let noted = false;
  for (const [, d] of qc.getQueriesData<BbChats>({ queryKey: ['bb-chats'] })) {
    const row = d?.chats.find((c) => c.id === chatId || !!c.bots?.some((b) => b.id === chatId));
    if (row) { noteBbChatRead(row.id, row.lastAt); noted = true; }
  }
  if (!noted && thread) noteBbChatRead(chatId, thread.chat.lastAt);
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
  if (on) { forgetBbChatRead(chatId); for (const [, d] of qc.getQueriesData<BbChats>({ queryKey: ['bb-chats'] })) { const row = d?.chats.find((c) => c.id === chatId || !!c.bots?.some((b) => b.id === chatId)); if (row) forgetBbChatRead(row.id); } }
  qc.setQueriesData<BbChats>({ queryKey: ['bb-chats'] }, (old) => bbChatsMarkedUnread(old, chatId, on, qc.getQueryData<{ name?: string }>(['bale-bot-me'])?.name));
  syncMeUnreadFromList(qc);
}
