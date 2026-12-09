/* t1083: is the glass «ورود یا ثبت‌نام» on? Public GET /api/auth/glass/status (flag.crm_glass_ui_v1).
 * Flag OFF (default) → nothing cached → the classic login renders immediately and stays exactly as before.
 * The last answer is cached in localStorage only to avoid a flash of the classic page once the flag is ON. */
import { useEffect, useState } from 'react';
import { useLocation } from 'wouter';

const KEY = 'nafis.glass.auth.on';
const base = () => (import.meta.env.BASE_URL || '/').replace(/\/$/, '');

type SignedIn = 'staff' | 'customer' | null;
/** ready=false only while the flag is (cached) ON and the status answer (with signed_in) has not arrived yet. */
export function useGlassAuthState(): { on: boolean; signedIn: SignedIn; ready: boolean } {
  const cachedOn = (() => { try { return localStorage.getItem(KEY) === '1'; } catch { return false; } })();
  const [st, setSt] = useState<{ on: boolean; signedIn: SignedIn; ready: boolean }>({ on: cachedOn, signedIn: null, ready: !cachedOn });
  useEffect(() => {
    let alive = true;
    fetch(`${base()}/api/auth/glass/status`, { credentials: 'include', cache: 'no-store' })
      .then((r) => (r.ok ? r.json() : { enabled: false }))
      .catch(() => null)
      .then((j: { enabled?: boolean; signed_in?: SignedIn } | null) => {
        if (!alive) return;
        if (j === null) { setSt((p) => ({ ...p, ready: true })); return; }
        const enabled = j.enabled === true;
        const signedIn: SignedIn = enabled && (j.signed_in === 'staff' || j.signed_in === 'customer') ? j.signed_in : null;
        try { if (enabled) localStorage.setItem(KEY, '1'); else localStorage.removeItem(KEY); } catch { /* private mode */ }
        setSt({ on: enabled, signedIn, ready: true });
      });
    return () => { alive = false; };
  }, []);
  return st;
}

/** Login pages: should the glass page render, and (flag ON only) where to send an already signed-in visitor. */
export function useGlassLoginGate(): { glass: boolean; redirect: string | null; waiting: boolean } {
  const { on, signedIn, ready } = useGlassAuthState();
  const [location] = useLocation();
  if (!on) return { glass: false, redirect: null, waiting: false };
  if (!ready) return { glass: true, redirect: null, waiting: true };
  if (signedIn === 'staff') return { glass: true, redirect: '/', waiting: false };
  // «نشست شما پایان یافته است» sends customers to /customer/login?expired=1 → show the login, don't bounce them back
  const expired = typeof window !== 'undefined' && new URLSearchParams(window.location.search).get('expired') === '1';
  if (signedIn === 'customer' && !expired) return { glass: true, redirect: '/customer', waiting: false };
  void location;
  return { glass: true, redirect: null, waiting: false };
}
