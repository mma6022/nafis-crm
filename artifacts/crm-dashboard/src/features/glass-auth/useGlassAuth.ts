/* t1083: is the glass «ورود یا ثبت‌نام» on? Public GET /api/auth/glass/status (flag.crm_glass_ui_v1).
 * Flag OFF (default) → nothing cached → the classic login renders immediately and stays exactly as before.
 * The last answer is cached in localStorage only to avoid a flash of the classic page once the flag is ON. */
import { useEffect, useState } from 'react';

const KEY = 'nafis.glass.auth.on';
const base = () => (import.meta.env.BASE_URL || '/').replace(/\/$/, '');

export function useGlassAuthEnabled(): boolean {
  const [on, setOn] = useState<boolean>(() => { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } });
  useEffect(() => {
    let alive = true;
    fetch(`${base()}/api/auth/glass/status`, { credentials: 'include', cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : { enabled: false }))
      .catch(() => null)
      .then((j: { enabled?: boolean } | null) => {
        if (!alive || j === null) return;
        const enabled = j.enabled === true;
        try { if (enabled) localStorage.setItem(KEY, '1'); else localStorage.removeItem(KEY); } catch { /* private mode */ }
        setOn(enabled);
      });
    return () => { alive = false; };
  }, []);
  return on;
}
