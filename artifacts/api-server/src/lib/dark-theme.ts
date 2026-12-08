/**
 * t1069 «تم تیره» — flag.dark_theme_v1 absent or ≠ '1' = OFF (default).
 * The preference (روشن / تیره / مطابق سیستم) is cached in the browser (localStorage, instant) and, while the flag is ON, also saved per user
 * in an additive table so it follows the person across devices; once loaded, the server value wins. Table is created lazily, only while ON.
 */
import { execute, queryRow } from "./crm-db";

export const DARK_THEME_FLAG = "flag.dark_theme_v1";
export const THEME_PREFS = ["light", "dark", "system"] as const;
export type ThemePref = (typeof THEME_PREFS)[number];
export const isThemePref = (v: unknown): v is ThemePref => typeof v === "string" && (THEME_PREFS as readonly string[]).includes(v);

export function darkThemeOn(): boolean {
  try {
    return queryRow<{ value: string }>("SELECT value FROM call_queue_settings WHERE key=?", [DARK_THEME_FLAG])?.value === "1";
  } catch {
    return false;
  }
}

function ensureTable(): void {
  execute(`CREATE TABLE IF NOT EXISTS user_theme_prefs (
    user_id INTEGER PRIMARY KEY,
    pref TEXT NOT NULL CHECK (pref IN ('light','dark','system')),
    updated_at TEXT NOT NULL
  )`);
}

/** Reading never creates the table. */
export function getThemePref(userId: number): { pref: ThemePref; updatedAt: string } | null {
  try {
    const r = queryRow<{ pref: string; updated_at: string }>("SELECT pref, updated_at FROM user_theme_prefs WHERE user_id=?", [userId]);
    return r && isThemePref(r.pref) ? { pref: r.pref, updatedAt: r.updated_at } : null;
  } catch {
    return null;
  }
}

export function setThemePref(userId: number, pref: ThemePref): { pref: ThemePref; updatedAt: string } {
  ensureTable();
  const updatedAt = new Date().toISOString();
  execute("INSERT INTO user_theme_prefs(user_id, pref, updated_at) VALUES(?,?,?) ON CONFLICT(user_id) DO UPDATE SET pref=excluded.pref, updated_at=excluded.updated_at", [userId, pref, updatedAt]);
  return { pref, updatedAt };
}
