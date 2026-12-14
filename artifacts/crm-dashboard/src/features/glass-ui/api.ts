/* t1082 «ظاهر شیشه‌ای» (flag.crm_glass_ui_v1, OFF by default). GET /glass-ui/me answers enabled:false while OFF → the shell renders exactly the old UI. */
import { useQuery } from '@tanstack/react-query';

const base = () => (import.meta.env.BASE_URL || '/').replace(/\/$/, '');
export type MenuRole = 'expert' | 'sales_manager' | 'admin';
export type UserMenu = { version: 1; groups: Array<{ id: string; label: string; icon: string; order: number; items: Array<{ href: string; label: string | null }> }>; hide: string[] };
export type GlassMe = { enabled: boolean; flag: string; role?: MenuRole; menuAdmin?: boolean; menu?: UserMenu | null; revision?: number; /** t1105: present (true) only while flag.crm_glass_expert_dock_v1 is ON too and the user is a salesperson */ expertDock?: boolean; /** t1105: plain admin + sub-flag ON → «منوی پایین کارشناسان فروش» section */ dockAdmin?: boolean; /** t1105: admin dock layout (null = code default) */ dock?: { version: 1; desktop: string[]; mobile: string[] } | null };
export const GLASS_ME_KEY = ['glass-ui-me'];

export function useGlassMe(enabled: boolean) {
  return useQuery<GlassMe>({
    queryKey: GLASS_ME_KEY, enabled, retry: false, staleTime: 60_000, refetchOnWindowFocus: true,
    queryFn: async () => {
      const r = await fetch(`${base()}/api/glass-ui/me`, { credentials: 'include' });
      if (!r.ok) return { enabled: false, flag: 'flag.crm_glass_ui_v1' };
      return (await r.json()) as GlassMe;
    },
  });
}
/** Pages outside the shell (e.g. «تماس‌ها» tabs) read the cached answer; never fetches on its own. */
export function useGlassOn(): boolean {
  return useQuery<GlassMe>({ queryKey: GLASS_ME_KEY, enabled: false, queryFn: async () => ({ enabled: false, flag: '' }) }).data?.enabled === true;
}

export type MenuItemCfg = { href: string; label: string | null; order?: number; hidden: boolean; roles: MenuRole[]; removed: boolean };
export type MenuGroupCfg = { id: string; label: string; icon: string; order?: number; hidden: boolean; roles: MenuRole[]; items: MenuItemCfg[] };
export type MenuConfig = { version: 1; groups: MenuGroupCfg[] };
export type AdminMenuConfig = { config: MenuConfig | null; revision: number; updatedAt: string | null; updatedBy: number | null; defaults: { groups: Array<{ id: string; label: string; icon: string; hrefs: string[] }>; removed: string[] } };

export class MenuApiError extends Error { constructor(public status: number, message: string) { super(message); } }
async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
  const r = await fetch(`${base()}/api${path}`, { method, credentials: 'include', headers: body ? { 'Content-Type': 'application/json' } : undefined, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new MenuApiError(r.status, (j as { message?: string }).message ?? (r.status === 403 ? 'این صفحه فقط برای مدیر است.' : 'ذخیره انجام نشد.'));
  return j as T;
}
export const menuAdminApi = {
  get: () => call<AdminMenuConfig>('GET', '/admin/menu-config'),
  save: (config: MenuConfig, revision: number) => call<{ revision: number }>('PUT', '/admin/menu-config', { config, revision }),
  reset: () => call<{ revision: number }>('POST', '/admin/menu-config/reset'),
};

/* t1105 «منوی پایین کارشناسان فروش» (flag.crm_glass_expert_dock_v1): GET 404 while the sub-flag is OFF → the section is not shown. */
export type DockConfig = { version: 1; desktop: string[]; mobile: string[] };
export type AdminDockConfig = { config: DockConfig | null; revision: number; updatedAt: string | null; updatedBy: number | null; defaults: { desktop: string[]; mobile: string[] }; candidates: string[]; max: { desktop: number; mobile: number } };
export const dockAdminApi = {
  get: async (): Promise<AdminDockConfig | null> => { try { return await call<AdminDockConfig>('GET', '/admin/expert-dock-config'); } catch (e) { if (e instanceof MenuApiError && e.status === 404) return null; throw e; } },
  save: (config: DockConfig, revision: number) => call<{ revision: number }>('PUT', '/admin/expert-dock-config', { config, revision }),
  reset: () => call<{ revision: number }>('POST', '/admin/expert-dock-config/reset'),
};
