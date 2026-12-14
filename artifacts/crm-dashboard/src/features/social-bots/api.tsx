/* t1154 «ربات شبکه‌های اجتماعی» + «انتشار در کانال‌ها» — client. Flags flag.social_bots_v1 / flag.social_channels_v1 (OFF → /me enabled:false). */
import { useQuery } from '@tanstack/react-query';
import { bbFetch } from '@/features/bale-bot/api';

export type SbPlatformKey = 'bale' | 'telegram' | 'rubika' | 'eitaa' | 'whatsapp';
export type SbPlatform = { key: SbPlatformKey; label: string; botLabel: string; inbox: boolean; channel: boolean; note: string | null; blocked: string | null; connected: boolean; username: string | null; status: string; canConnect: boolean };
export type SbMe = { enabled: boolean; bots?: boolean; channels?: boolean; isSuper?: boolean; canPost?: boolean; canVars?: boolean; platforms?: SbPlatform[] };
export type SbChannel = { id: number; platform: SbPlatformKey; platformLabel: string; title: string; chatRef: string; status: string; lastCheckAt: string | null; lastError: string | null; ready: boolean };
export type SbVar = { key: string; label: string; value: string; updated_at: string | null };
export type SbFooter = { id: number; title: string; body: string; updated_at: string | null };
export type SbTarget = { id: number; status: 'queued' | 'sent' | 'failed'; errorCode: string | null; sentAt: string | null; title: string; platform: SbPlatformKey; platformLabel: string; chatRef: string };
export type SbPost = { id: number; body: string; status: 'sending' | 'done' | 'partial' | 'failed'; createdAt: string; finishedAt: string | null; by: string | null; targets: SbTarget[] };
export type SbPreview = { text: string; display?: string; missing?: string[]; chars: number; channels: SbChannel[]; problems: string[]; ok: boolean };
export type SbGrantRow = { id: number; name: string; role: string; canPost: boolean; canVars: boolean; alwaysPost?: boolean; alwaysVars?: boolean };

export const sbApi = <T,>(path: string, method = 'GET', body?: unknown) => bbFetch<T>('/social-bots' + path, { method, ...(body !== undefined ? { body } : {}) });
export function useSbMe(enabled = true) {
  return useQuery<SbMe>({ queryKey: ['sb-me'], queryFn: () => sbApi<SbMe>('/me').catch(() => ({ enabled: false })), retry: false, staleTime: 60_000, enabled });
}
export const fa = (n: string | number | null | undefined) => String(n ?? '').replace(/[0-9]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[+d]);
export const faDateTime = (d: string) => { try { return new Intl.DateTimeFormat('fa-IR-u-ca-persian', { timeZone: 'Asia/Tehran', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(d)); } catch { return ''; } };
export const errText = (e: unknown) => (e instanceof Error ? e.message : 'انجام نشد؛ دوباره امتحان کنید.');
export const PLATFORM_LETTER: Record<string, string> = { bale: 'ب', telegram: 'ت', rubika: 'ر', eitaa: 'ا', whatsapp: 'و' };
export const POST_STATUS: Record<SbPost['status'], [string, string]> = { sending: ['در حال انتشار', 'amber'], done: ['منتشر شد', 'ok'], partial: ['بخشی منتشر شد', 'amber'], failed: ['منتشر نشد', 'bad'] };
export const TARGET_ERR: Record<string, string> = { forbidden: 'ربات مدیر کانال نیست', bot_off: 'ربات وصل نیست', channel_gone: 'کانال حذف شده', rate_limited: 'محدودیت ارسال', network: 'خطای شبکه', bad_request: 'آیدی کانال درست نیست', token_rejected: 'کلید ربات پذیرفته نشد' };
export const PlatformDot = ({ p, size = 28 }: { p: string; size?: number }) => <span className={'sb-dot sb-' + p} style={{ width: size, height: size }} aria-hidden="true">{PLATFORM_LETTER[p] ?? '؟'}</span>;
