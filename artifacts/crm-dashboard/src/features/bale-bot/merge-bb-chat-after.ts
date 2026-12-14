/* t1022: after= poll must refresh status of in-flight outbound rows («در صف» → «ارسال شد»),
   not only append messages with a new id. */
export type BbChatAfterPage<M extends { id: number; status?: string | null }> = {
  chat: unknown;
  messages: M[];
  hasMore?: boolean;
};

const PENDING = new Set(['sending', 'wait']);

/** after= cursor: when a loaded row is still sending/wait, include that id so its status can update. */
export function bbChatAfterCursor(messages: { id: number; status?: string | null }[]): number | null {
  if (!messages.length) return null;
  const last = messages[messages.length - 1]!.id;
  const pending = messages.filter((m) => PENDING.has(String(m.status ?? '')));
  if (!pending.length) return last;
  const minPending = Math.min(...pending.map((m) => m.id));
  const minLoaded = messages[0]!.id;
  return Math.max(minLoaded - 1, minPending - 1);
}

export function hasBbChatPending(messages: { status?: string | null }[] | undefined): boolean {
  return (messages ?? []).some((m) => PENDING.has(String(m.status ?? '')));
}

export function mergeBbChatAfter<M extends { id: number }>(
  old: BbChatAfterPage<M> | undefined,
  d: BbChatAfterPage<M>,
): BbChatAfterPage<M> {
  if (!old) return d;
  const byId = new Map(old.messages.map((m) => [m.id, m]));
  const extras: M[] = [];
  for (const m of d.messages) {
    if (byId.has(m.id)) byId.set(m.id, m);
    else extras.push(m);
  }
  return {
    chat: d.chat,
    messages: old.messages.map((m) => byId.get(m.id)!).concat(extras),
    hasMore: old.hasMore,
  };
}

/* t1167: rows edited / deleted after they were loaded come back as `changed` on the after= poll (no new id).
   Replace them in place; a changed row that is not loaded (older than the window) is ignored, never appended. */
export function mergeBbChatChanged<M extends { id: number }>(
  old: BbChatAfterPage<M> | undefined,
  changed: M[] | undefined,
): BbChatAfterPage<M> | undefined {
  if (!old || !changed?.length) return old;
  const byId = new Map(changed.map((m) => [m.id, m]));
  if (!old.messages.some((m) => byId.has(m.id))) return old;
  return { ...old, messages: old.messages.map((m) => byId.get(m.id) ?? m) };
}

/** t1167: put the edited (or deleted) message the server returned into the cached thread right away. */
export function replaceBbChatMessage<M extends { id: number }>(
  old: BbChatAfterPage<M> | undefined,
  m: M | undefined | null,
): BbChatAfterPage<M> | undefined {
  if (!old || !m) return old;
  return { ...old, messages: old.messages.map((x) => (x.id === m.id ? { ...x, ...m } : x)) };
}
