/**
 * t1069 «تم تیره» — flag only. flag.dark_theme_v1 absent or ≠ '1' = OFF (default).
 * The theme preference itself (روشن / تیره / مطابق سیستم) is kept in the browser, per user; the server only says whether the
 * feature is on. No schema, no writes.
 */
import { queryRow } from "./crm-db";

export const DARK_THEME_FLAG = "flag.dark_theme_v1";

export function darkThemeOn(): boolean {
  try {
    return queryRow<{ value: string }>("SELECT value FROM call_queue_settings WHERE key=?", [DARK_THEME_FLAG])?.value === "1";
  } catch {
    return false;
  }
}
