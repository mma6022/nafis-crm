/* t1169 «ارسال دوباره»: outgoing text / voice / files whose request never got an answer from the CRM (internet dropped, page
   closed mid-send, gateway error). They stay in the thread as «ارسال نشد» with «ارسال دوباره» and «حذف».
   The voice blob is kept in IndexedDB, so a reload or a short offline spell does not lose the recording.
   Nothing here sends by itself: a resend happens only when the expert presses «ارسال دوباره».
   Every item carries a client key; the server stores it with the queued row, so a resend of a request that DID reach the
   server returns that same row instead of queueing the message twice. */
import { useSyncExternalStore } from 'react';

export type OutboxItem = {
  key: string; chatId: number; who: string;
  kind: 'text' | 'voice' | 'photo' | 'video' | 'document' | 'audio';
  text: string; replyTo: number | null;
  fileKind: string | null; fileName: string | null; mime: string | null; blob: Blob | null; duration: number | null;
  at: string; state: 'sending' | 'failed'; reason: string | null;
};

const DB = 'nafis-bb-outbox'; const STORE = 'items';
function open(): Promise<IDBDatabase | null> {
  return new Promise((res) => {
    try {
      if (typeof indexedDB === 'undefined') return res(null);
      const rq = indexedDB.open(DB, 1);
      rq.onupgradeneeded = () => { const db = rq.result; if (!db.objectStoreNames.contains(STORE)) db.createObjectStore(STORE, { keyPath: 'key' }); };
      rq.onsuccess = () => res(rq.result); rq.onerror = () => res(null); rq.onblocked = () => res(null);
    } catch { res(null); }
  });
}
async function tx<T>(mode: IDBTransactionMode, fn: (s: IDBObjectStore) => IDBRequest<T>): Promise<T | undefined> {
  const db = await open(); if (!db) return undefined;
  return new Promise((res) => {
    try {
      const t = db.transaction(STORE, mode); const rq = fn(t.objectStore(STORE));
      t.oncomplete = () => { res(rq.result); db.close(); }; t.onerror = () => { res(undefined); db.close(); }; t.onabort = () => { res(undefined); db.close(); };
    } catch { res(undefined); db.close(); }
  });
}

// in-memory mirror (also the fallback when IndexedDB is unavailable, e.g. private mode: survives navigation, not reload)
let mem = new Map<string, OutboxItem>();
let loaded: Promise<void> | null = null;
const subs = new Set<() => void>();
let snap: OutboxItem[] = [];
const emit = () => { snap = [...mem.values()].sort((a, b) => a.at.localeCompare(b.at)); subs.forEach((f) => f()); };

export function newClientKey(): string {
  try { if (crypto?.randomUUID) return crypto.randomUUID().replace(/-/g, ''); } catch { /* fallthrough */ }
  const a = new Uint8Array(16); crypto.getRandomValues(a); return [...a].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** Load what an earlier page left behind. An item still «sending» when the page went away is shown as failed (never resent automatically). */
export function loadOutbox(): Promise<void> {
  if (!loaded) loaded = (async () => {
    const all = (await tx<OutboxItem[]>('readonly', (s) => s.getAll() as IDBRequest<OutboxItem[]>)) ?? [];
    const cutoff = Date.now() - 7 * 86_400_000;
    for (const it of all) {
      if (Date.parse(it.at) < cutoff) { void tx('readwrite', (s) => s.delete(it.key)); continue; }
      if (!mem.has(it.key)) mem.set(it.key, it.state === 'sending' ? { ...it, state: 'failed', reason: it.reason ?? 'ارسال کامل نشد' } : it);
      if (it.state === 'sending') void tx('readwrite', (s) => s.put(mem.get(it.key)));
    }
    emit();
  })();
  return loaded;
}

export async function putOutbox(it: OutboxItem): Promise<void> {
  mem.set(it.key, it); emit();
  await tx('readwrite', (s) => s.put(it));
}
export async function dropOutbox(key: string): Promise<void> {
  mem.delete(key); emit();
  await tx('readwrite', (s) => s.delete(key));
}
export const getOutbox = (key: string) => mem.get(key);

const subscribe = (f: () => void) => { subs.add(f); return () => { subs.delete(f); }; };
const getSnap = () => snap;
/** Items of one conversation written by this viewer (me.name), oldest first. */
export function useOutbox(chatId: number, who: string): OutboxItem[] {
  const all = useSyncExternalStore(subscribe, getSnap, getSnap);
  return useMemoItems(all, chatId, who);
}
function useMemoItems(all: OutboxItem[], chatId: number, who: string) { return all.filter((it) => it.chatId === chatId && it.who === who); }
