/** t1238 «آخرین یادداشت» در سطر درخواست تسهیلات (flag.requests_last_note_v1, absent = OFF). Read-only, one query per page. */
import { queryRow, queryRows } from "./crm-db";
import { jalaliTehran } from "./assistant-notes";

export const LAST_NOTE_FLAG = "flag.requests_last_note_v1";
export function lastNoteOn(): boolean {
  try {
    return queryRow<{ value: string }>("SELECT value FROM call_queue_settings WHERE key=?", [LAST_NOTE_FLAG])?.value === "1";
  } catch {
    return false;
  }
}
export type LastNote = { text: string; author: string; createdAt: string; createdAtJalali: string; attachmentName: string | null };

/** Latest note (highest id) per application, in one query per 500 ids. */
export function latestNotes(ids: number[]): Map<number, LastNote> {
  const out = new Map<number, LastNote>();
  const list = [...new Set(ids.filter((n) => Number.isSafeInteger(n) && n > 0))];
  for (let i = 0; i < list.length; i += 500) {
    const chunk = list.slice(i, i + 500);
    let rows: any[] = [];
    try {
      rows = queryRows<any>(
        "SELECT n.application_id, n.text, n.author_name, n.created_at, n.file_name, n.object_path FROM loan_application_notes n " +
        "WHERE n.id IN (SELECT MAX(id) FROM loan_application_notes WHERE application_id IN (" + chunk.map(() => "?").join(",") + ") GROUP BY application_id)",
        chunk);
    } catch { rows = []; }
    for (const r of rows) {
      out.set(Number(r.application_id), {
        text: String(r.text ?? ""), author: String(r.author_name ?? ""), createdAt: String(r.created_at ?? ""),
        createdAtJalali: jalaliTehran(r.created_at) ?? "", attachmentName: r.object_path ? String(r.file_name || "پیوست") : null,
      });
    }
  }
  return out;
}
