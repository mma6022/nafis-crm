/* t1069 «تم تیره» — flag.dark_theme_v1 (OFF by default). Renders nothing; keeps <html data-theme> in sync with the signed-in user's choice.
 * OFF → resets the theme and removes the boot marker, so the app is byte-for-byte what it was. */
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { DropdownMenuSeparator } from '@/components/ui/dropdown-menu';
import { Check, Monitor, Moon, Sun } from 'lucide-react';
import {
  THEME_LABELS, THEME_PREFS, applyTheme, clearBoot, hasPref, isPref, readPref, resetTheme, resolveTheme, systemPrefersDark, themeApplies, writePref, type ThemePref,
} from './dark-theme';

const base = () => (import.meta.env.BASE_URL || '/').replace(/\/$/, '');
export type DarkThemeMe = { enabled: boolean; flag: string; pref?: ThemePref | null };
const ME_KEY = ['dark-theme-me'];

export function useDarkThemeMe(enabled: boolean) {
  return useQuery<DarkThemeMe>({
    queryKey: ME_KEY, enabled, retry: false, staleTime: 60_000,
    queryFn: async () => {
      const r = await fetch(`${base()}/api/dark-theme/me`, { credentials: 'include' });
      if (!r.ok) return { enabled: false, flag: 'flag.dark_theme_v1' };
      return (await r.json()) as DarkThemeMe;
    },
  });
}

/** Saves the choice on the user's account (additive per-user setting) so it follows them to other devices. localStorage stays the instant cache. */
export function saveThemePref(pref: ThemePref): void {
  void fetch(`${base()}/api/dark-theme/pref`, { method: 'PUT', credentials: 'include', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ pref }) }).catch(() => { /* offline: the local cache keeps it for this device */ });
}

/** Shared by the boot effect and the switcher: one pref state per user, mirrored through a window event. */
const EVT = 'nafis-theme-pref';
export function useThemePref(userId: string | number | undefined): [ThemePref, (p: ThemePref) => void] {
  const [pref, setPref] = useState<ThemePref>(() => (userId == null ? 'system' : readPref(userId)));
  useEffect(() => { if (userId != null) setPref(readPref(userId)); }, [userId]);
  useEffect(() => {
    const on = (e: Event) => setPref((e as CustomEvent<ThemePref>).detail);
    window.addEventListener(EVT, on);
    return () => window.removeEventListener(EVT, on);
  }, []);
  const qc = useQueryClient();
  const set = (p: ThemePref) => {
    if (userId == null) return;
    writePref(userId, p); setPref(p); window.dispatchEvent(new CustomEvent(EVT, { detail: p }));
    saveThemePref(p);
    qc.setQueryData<DarkThemeMe>(ME_KEY, (old) => (old ? { ...old, pref: p } : old)); // so a refetch-in-flight can't bring the old value back
  };
  return [pref, set];
}

export function DarkThemeBoot({ userId }: { userId: string | number | undefined }) {
  const me = useDarkThemeMe(userId != null).data;
  const on = Boolean(me?.enabled);
  const [pref] = useThemePref(userId);
  const serverPref = me?.pref;
  // The account value wins once loaded (adopted without writing it back). First time on this account: an explicit local choice is uploaded instead.
  useEffect(() => {
    if (!on || userId == null || serverPref === undefined) return;
    if (isPref(serverPref)) { if (serverPref !== readPref(userId)) { writePref(userId, serverPref); window.dispatchEvent(new CustomEvent(EVT, { detail: serverPref })); } }
    else if (hasPref(userId)) saveThemePref(readPref(userId));
  }, [on, userId, serverPref]);
  const [sysDark, setSysDark] = useState(systemPrefersDark);
  useEffect(() => {
    if (!on || typeof matchMedia !== 'function') return;
    const mq = matchMedia('(prefers-color-scheme: dark)');
    const h = () => setSysDark(mq.matches);
    h(); mq.addEventListener('change', h);
    return () => mq.removeEventListener('change', h);
  }, [on]);
  useEffect(() => {
    if (me && !me.enabled) { resetTheme(); clearBoot(); return; }
    if (!on || userId == null) return;
    if (!themeApplies(location.pathname)) { resetTheme(); return; }
    writePref(userId, pref); // keeps the boot marker current for the next page load
    applyTheme(resolveTheme(pref, sysDark));
  }, [me, on, userId, pref, sysDark]);
  useEffect(() => () => { /* leaving the shell (logout) → the login page is light */ if (on) resetTheme(); }, [on]);
  return null;
}

const ICONS: Record<ThemePref, typeof Sun> = { light: Sun, dark: Moon, system: Monitor };

/** «نمای برنامه» — three-way switch placed inside the account menu (avatar). Renders nothing while the flag is OFF. */
export function ThemeSwitcher({ userId }: { userId: string | number | undefined }) {
  const me = useDarkThemeMe(userId != null).data;
  const [pref, setPref] = useThemePref(userId);
  if (!me?.enabled || userId == null) return null;
  return (
    <>
    <div className="nfdt-switch" role="radiogroup" aria-label="نمای برنامه" data-testid="theme-switcher">
      <span className="nfdt-title" aria-hidden="true">نمای برنامه</span>
      <div className="nfdt-seg">
        {THEME_PREFS.map((p) => {
          const Icon = ICONS[p]; const active = pref === p;
          return (
            <button key={p} type="button" role="radio" aria-checked={active} className={`nfdt-opt${active ? ' on' : ''}`} data-testid={`theme-${p}`}
              onClick={(e) => { e.preventDefault(); e.stopPropagation(); setPref(p); }}
              onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') e.stopPropagation(); }}>
              <Icon size={15} aria-hidden="true" /><span>{THEME_LABELS[p]}</span>{active ? <Check size={13} className="nfdt-ck" aria-hidden="true" /> : null}
            </button>
          );
        })}
      </div>
    </div>
    <DropdownMenuSeparator />
    </>
  );
}
