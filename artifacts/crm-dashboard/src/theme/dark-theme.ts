/* t1069 «تم تیره» — pure helpers (no React). The preference lives in the browser (instant cache) and, while the flag is ON, on the user's account (GET /dark-theme/me → pref, PUT /dark-theme/pref; the server value wins once loaded), per signed-in user:
 *   localStorage["nafis.theme.pref.<userId>"] = "light" | "dark" | "system"      (default "system")
 *   localStorage["nafis.theme.boot"]          = "<pref>"  while flag.dark_theme_v1 is ON for the last user (read by the inline script in index.html)
 * With the flag OFF nothing is ever written or applied, and a leftover boot marker is removed on the next /dark-theme/me answer. */
export type ThemePref = 'light' | 'dark' | 'system';
export const THEME_PREFS: ThemePref[] = ['light', 'dark', 'system'];
export const THEME_LABELS: Record<ThemePref, string> = { light: 'روشن', dark: 'تیره', system: 'مطابق سیستم' };
export const BOOT_KEY = 'nafis.theme.boot';
export const prefKey = (userId: string | number) => `nafis.theme.pref.${userId}`;
export const DARK_BG = '#0D1224';

type Store = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
const ls = (): Store | null => { try { return typeof localStorage === 'undefined' ? null : localStorage; } catch { return null; } };

export const isPref = (v: unknown): v is ThemePref => v === 'light' || v === 'dark' || v === 'system';
export function readPref(userId: string | number, store: Store | null = ls()): ThemePref {
  try { const v = store?.getItem(prefKey(userId)); return isPref(v) ? v : 'system'; } catch { return 'system'; }
}
export function hasPref(userId: string | number, store: Store | null = ls()): boolean {
  try { return isPref(store?.getItem(prefKey(userId))); } catch { return false; }
}
export function writePref(userId: string | number, pref: ThemePref, store: Store | null = ls()): void {
  try { store?.setItem(prefKey(userId), pref); store?.setItem(BOOT_KEY, pref); } catch { /* private mode: the choice just isn't remembered */ }
}
export function clearBoot(store: Store | null = ls()): void { try { store?.removeItem(BOOT_KEY); } catch { /* ignore */ } }
export function resolveTheme(pref: ThemePref, systemDark: boolean): 'light' | 'dark' { return pref === 'system' ? (systemDark ? 'dark' : 'light') : pref; }
export const systemPrefersDark = () => typeof matchMedia === 'function' && matchMedia('(prefers-color-scheme: dark)').matches;

/** Staff CRM only — the customer portal (/customer) and the login / pay pages never get the attribute. */
export const themeApplies = (pathname: string) => !/\/(customer|login|wallet)(\/|$)|\/~[A-Za-z0-9_-]{14}/.test(pathname);

let cssLoad: Promise<unknown> | null = null;
/** The dark stylesheet is a separate lazy chunk: with the flag OFF it is never even downloaded. */
export function loadDarkCss(): Promise<unknown> {
  return (cssLoad ??= import('./dark.css').catch(() => { cssLoad = null; }).then(() => { dropPreboot(); }));
}
/** The inline script in index.html hides #root behind a dark canvas until the dark stylesheet is in, so there is no light flash on load. */
export function dropPreboot(): void { try { document.getElementById('nfdt-preboot')?.remove(); } catch { /* ignore */ } }

export function applyTheme(mode: 'light' | 'dark', root: HTMLElement = document.documentElement): void {
  if (mode === 'dark') {
    void loadDarkCss();
    root.dataset.theme = 'dark';
    root.classList.add('dark');
    root.style.colorScheme = 'dark';
    root.style.backgroundColor = DARK_BG;
  } else {
    dropPreboot();
    delete root.dataset.theme;
    root.classList.remove('dark');
    root.style.colorScheme = '';
    root.style.backgroundColor = '';
  }
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.setAttribute('content', mode === 'dark' ? DARK_BG : '#29369B');
}
export function resetTheme(root: HTMLElement = document.documentElement): void { applyTheme('light', root); }
