/**
 * t1068 (Mohammad, Dec 8): the Bale inbox across several bots (Kazemi's, Hasani's, «نفیس وام» shared bot, …).
 *
 * 1) One entry per customer: a person who wrote to two or three bots used to show 2–3 rows. Rows are grouped by an identity key:
 *      - linked row            → `c:<customer_id>`
 *      - unlinked row          → the customer of the linked rows that share its Bale chat_id, when exactly one such customer exists;
 *                                otherwise `h:<chat_id>` (for private chats Bale's chat_id is the person's Bale user id and is the
 *                                same across bots; bale_user_id, when present, always equals chat_id).
 *    A Bale user linked to two DIFFERENT customers stays as two entries (never merge two CRM files on a guess).
 *    Grouping only ever joins rows the viewer may already see (chatFor scope); nothing new becomes visible.
 *
 * 2) «علامت خوانده‌نشده» per user: bale_bot_chat_marks(user_id, chat_row). The shared unread counter is untouched; the mark is the
 *    viewer's own reminder and is cleared when that viewer opens the conversation again (a full GET, not the after= poll).
 */
import { crmDb, execute, executeChanges, queryRows } from "./crm-db";

type KeyRow = { id: number; chat_id: string; customer_id: number | null };

let marksReady = false;
/** t1068: the «خوانده‌نشده» mark is SHARED per chat row (everyone who can see the chat sees it); we keep who set it and when. */
export function ensureBbMarksSchema(): void {
  if (marksReady) return;
  const cols = queryRows<{ name: string }>("PRAGMA table_info(bale_bot_chat_marks)").map(c => c.name);
  // The first (never released) draft was per user: user_id + chat_row. Only scratch data was ever in it; rebuild it as per-chat.
  if (cols.includes("user_id")) crmDb.exec("DROP TABLE bale_bot_chat_marks");
  crmDb.exec(`CREATE TABLE IF NOT EXISTS bale_bot_chat_marks(
    chat_row INTEGER NOT NULL PRIMARY KEY, marked_by INTEGER, marked_at TEXT NOT NULL)`);
  marksReady = true;
}

/** Identity key per chat row, computed over the given rows (pass every row that could share a person). */
export function bbMergeKeys(rows: KeyRow[]): Map<number, string> {
  const custByChat = new Map<string, Set<number>>();
  for (const r of rows) if (r.customer_id != null) {
    const s = custByChat.get(String(r.chat_id)) ?? new Set<number>(); s.add(Number(r.customer_id)); custByChat.set(String(r.chat_id), s);
  }
  const out = new Map<number, string>();
  for (const r of rows) {
    if (r.customer_id != null) { out.set(r.id, `c:${Number(r.customer_id)}`); continue; }
    const s = custByChat.get(String(r.chat_id));
    out.set(r.id, s && s.size === 1 ? `c:${[...s][0]}` : `h:${r.chat_id}`);
  }
  return out;
}

/** Every chat row in the table (id, chat_id, customer_id): a few hundred rows; one indexed scan per list request. */
export function bbAllKeyRows(): KeyRow[] {
  return queryRows<KeyRow>("SELECT id, chat_id, customer_id FROM bale_bot_chats");
}

/** Rows that may share a person with `c`: closure over «same chat_id» and «same customer» (a few rows; stops when stable). */
export function bbSiblingCandidates(c: { id: number; chat_id: string; customer_id: number | null }): KeyRow[] {
  const chats = new Set<string>([String(c.chat_id)]); const custs = new Set<number>(c.customer_id != null ? [Number(c.customer_id)] : []);
  let rows: KeyRow[] = [];
  for (let i = 0; i < 4; i++) {
    const ch = [...chats]; const cu = [...custs];
    rows = queryRows<KeyRow>(`SELECT id, chat_id, customer_id FROM bale_bot_chats WHERE chat_id IN (${ch.map(() => "?").join(",")})${cu.length ? ` OR customer_id IN (${cu.map(() => "?").join(",")})` : ""}`, [...ch, ...cu]);
    const n0 = chats.size + custs.size;
    for (const r of rows) { chats.add(String(r.chat_id)); if (r.customer_id != null) custs.add(Number(r.customer_id)); }
    if (chats.size + custs.size === n0) break;
  }
  return rows;
}

/** Group already-ordered rows; the first row of each group (the newest, or the list's sort order) is the head. */
export function bbGroupRows<T extends { id: number }>(ordered: T[], keys: Map<number, string>): Array<{ head: T; rows: T[] }> {
  const by = new Map<string, { head: T; rows: T[] }>(); const out: Array<{ head: T; rows: T[] }> = [];
  for (const r of ordered) {
    const k = keys.get(r.id) ?? `r:${r.id}`;
    const g = by.get(k);
    if (g) g.rows.push(r); else { const ng = { head: r, rows: [r] }; by.set(k, ng); out.push(ng); }
  }
  return out;
}

export type BbMark = { by: number | null; at: string };
export function bbMarksOf(rowIds: number[]): Map<number, BbMark> {
  ensureBbMarksSchema();
  const out = new Map<number, BbMark>();
  for (let i = 0; i < rowIds.length; i += 400) {
    const part = rowIds.slice(i, i + 400);
    for (const r of queryRows<{ chat_row: number; marked_by: number | null; marked_at: string }>(`SELECT chat_row, marked_by, marked_at FROM bale_bot_chat_marks WHERE chat_row IN (${part.map(() => "?").join(",")})`, part)) out.set(Number(r.chat_row), { by: r.marked_by, at: r.marked_at });
  }
  return out;
}
export function bbMark(userId: number, rowIds: number[]): void {
  ensureBbMarksSchema();
  const at = new Date().toISOString();
  for (const id of rowIds) execute("INSERT OR REPLACE INTO bale_bot_chat_marks(chat_row, marked_by, marked_at) VALUES(?,?,?)", [id, userId, at]);
}
export function bbUnmark(rowIds: number[]): number {
  ensureBbMarksSchema();
  if (!rowIds.length) return 0;
  return executeChanges(`DELETE FROM bale_bot_chat_marks WHERE chat_row IN (${rowIds.map(() => "?").join(",")})`, rowIds);
}

/** Label of the bot a part of the thread came through: «ربات نفیس وام» for the shared bot, else «ربات <owner name>». */
export function bbBotLabel(shared: boolean, ownerName: string | null | undefined, botName: string | null | undefined): string {
  if (shared) return "ربات نفیس وام";
  if (ownerName && ownerName.trim()) return `ربات ${ownerName.trim()}`;
  return botName ? `ربات ${botName}` : "ربات";
}
