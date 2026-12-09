/* t1122 «پیام انبوه از ربات اصلی بله» (flag.bale_broadcast_v1) + «تیک وضعیت پیام» (flag.bale_seen_ticks_v1). Both default OFF:
   the server answers /me enabled:false and every other route 404, so nothing here renders while a flag is OFF. */
import { useQuery } from '@tanstack/react-query';

const base = () => (import.meta.env.BASE_URL || '/').replace(/\/$/, '');
export class BcErr extends Error { constructor(public status: number, public code: string, msg: string) { super(msg); } }

export async function bc<T = any>(path: string, init?: { method?: string; body?: unknown; form?: FormData }): Promise<T> {
  const r = await fetch(`${base()}/api/bale${path}`, {
    method: init?.method ?? (init?.body !== undefined || init?.form ? 'POST' : 'GET'), credentials: 'include',
    headers: init?.form ? undefined : init?.body !== undefined ? { 'Content-Type': 'application/json' } : undefined,
    body: init?.form ?? (init?.body !== undefined ? JSON.stringify(init.body) : undefined),
  });
  if (!r.ok) {
    let j: any = null; try { j = await r.json(); } catch { /* not json */ }
    throw new BcErr(r.status, j?.error ?? 'error', j?.message ?? (r.status === 403 ? 'دسترسی ندارید.' : r.status === 404 ? 'پیدا نشد.' : 'انجام نشد. دوباره تلاش کنید.'));
  }
  const ct = r.headers.get('content-type') ?? '';
  return (ct.includes('json') ? r.json() : r.blob()) as Promise<T>;
}
export async function download(path: string, name: string, body?: unknown) {
  const blob = await bc<Blob>(path, body !== undefined ? { body } : undefined);
  const a = document.createElement('a'); a.href = URL.createObjectURL(blob); a.download = name; a.click(); setTimeout(() => URL.revokeObjectURL(a.href), 4000);
}

export type BcMe = { enabled: boolean; canSend: boolean; canView: boolean; isMainAdmin: boolean; rate?: number; ticks?: 'basic'; testSendAvailable?: boolean;
  limits?: { textMax: number; captionMax: number; buttons: number; buttonLabel: number; excelRows: number }; optOutLine?: string };
export function useBroadcastMe(enabled = true) {
  return useQuery<BcMe>({ queryKey: ['bale-broadcast-me'], enabled, retry: false, staleTime: 60_000,
    queryFn: async () => { try { return await bc<BcMe>('/broadcast/me'); } catch { return { enabled: false, canSend: false, canView: false, isMainAdmin: false }; } } });
}
export type TicksMe = { enabled: boolean; mode: 'basic' };
export function useTicksMe() {
  return useQuery<TicksMe>({ queryKey: ['bale-ticks-me'], retry: false, staleTime: 60_000,
    queryFn: async () => { try { return await bc<TicksMe>('/ticks/me'); } catch { return { enabled: false, mode: 'basic' }; } } });
}
export type ChatTick = { status: 'queued' | 'sent' | 'failed'; lastIsOut: boolean; campaign: boolean };
export function useChatTicks(on: boolean, ids: number[]) {
  const key = ids.slice(0, 300).join(',');
  return useQuery<Record<number, ChatTick>>({ queryKey: ['bale-ticks-chats', key], enabled: on && !!key, staleTime: 10_000, refetchInterval: 20_000,
    queryFn: async () => (await bc<{ chats: Record<number, ChatTick> }>(`/ticks/chats?ids=${key}`)).chats });
}

export type AudCounts = { total: number; ok: number; nobale: number; opt: number; dup: number; bad: number };
export type AudRow = { rowNo: number; phone: string; status: 'ok' | 'nobale' | 'opt' | 'dup' | 'bad'; dupOf: number | null; customerId: number | null; name: string | null };
export type Audience = { counts: AudCounts; sample: AudRow[]; problems: AudRow[] };
export type FilterSpec = { loanStatus?: string[]; owners?: string[]; team?: number | null; purpose?: string[]; tags?: string[]; from?: string | null; to?: string | null };
export type SourceRef = { fileName?: string; size?: number; rows?: string[][]; filter?: FilterSpec; reportId?: number };
export type Opt = { value: string; label: string };
export type FilterOptions = { loanStatus: Opt[]; owners: Opt[]; teams: Opt[]; purpose: Opt[]; tags: Opt[] };
export type Report = { id: number; name: string; by: string; updatedAt: string; count: number };
export type Upload = { uploadId: string; fileName: string; size: number; rowsTotal: number; columns: Array<{ index: number; title: string; sample: string; guess: 'phone' | 'first' | 'last' | 'code' | 'ignore' }>; headerRow: boolean };
export type Btn = { label: string; url: string };
export type Counts = { clicked?: number; recipients: number; queued: number; sent: number; failed: number; cancelled: number; optedOut: number; skippedNoBale: number };
export type Campaign = { id: number; name: string; sourceType: 'excel' | 'filter' | 'report'; source: { fileName: string | null; size: number | null; rowsTotal: number | null; filter: FilterSpec | null; reportId: number | null };
  text: string; buttons: Btn[]; attachment: { kind: 'image' | 'file'; name: string; size: number } | null; status: 'draft' | 'scheduled' | 'sending' | 'paused' | 'completed' | 'cancelled' | 'failed';
  sendMode: 'now' | 'scheduled'; scheduledAt: string | null; startedAt: string | null; finishedAt: string | null; rate: number; audience: AudCounts | null; pausedReason: string | null;
  confirmedAt: string | null; createdAt: string; revision: number; createdBy: { id: number; name: string; role: string | null }; counts: Counts | null };
export type Overview = { bot: { id: number; username: string | null; name: string; status: 'on' | 'off' | 'err' } | null; ready: boolean; reason: string | null;
  stats: { started: number; reachable: number; optedOut: number; lastBroadcastAt: string | null }; recent: Campaign[]; rate: number; ticks: 'basic' };

/* formatting */
export const fa = (v: string | number | null | undefined) => String(v ?? '').replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[Number(d)]);
export const faN = (n: number | null | undefined) => fa(String(Math.round(Number(n) || 0)).replace(/\B(?=(\d{3})+(?!\d))/g, '٬'));
const TZ = 'Asia/Tehran';
export const faDate = (iso: string | null | undefined, withTime = true) => {
  if (!iso) return '';
  const d = new Date(iso); if (Number.isNaN(+d)) return '';
  const day = new Intl.DateTimeFormat('fa-IR-u-ca-persian', { timeZone: TZ, day: 'numeric', month: 'long' }).format(d);
  const t = new Intl.DateTimeFormat('fa-IR', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date()), that = new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(d);
  const tom = new Intl.DateTimeFormat('en-CA', { timeZone: TZ }).format(new Date(Date.now() + 864e5));
  const lbl = that === today ? 'امروز' : that === tom ? `فردا ${day}` : day;
  return withTime ? `${lbl}، ${t}` : lbl;
};
/** r2: «بدون نام · ۱۸ آذر» — always the Jalali day + month (no «امروز»/«فردا» label). */
export const faDayMonth = (iso: string | null | undefined) => { const d = iso ? new Date(iso) : new Date(); return new Intl.DateTimeFormat('fa-IR-u-ca-persian', { timeZone: TZ, day: 'numeric', month: 'long' }).format(Number.isNaN(+d) ? new Date() : d); };
export const campaignName = (c: { name: string | null | undefined; createdAt?: string | null }) => (c.name && c.name.trim()) ? c.name : `بدون نام · ${faDayMonth(c.createdAt)}`;
export const faTime = (iso: string | null | undefined) => iso ? new Intl.DateTimeFormat('fa-IR', { timeZone: TZ, hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(iso)) : '';
export const faSize = (b: number | null | undefined) => { const n = Number(b) || 0; return n >= 1048576 ? `${fa((n / 1048576).toFixed(1))} مگابایت` : `${faN(Math.max(1, Math.round(n / 1024)))} کیلوبایت`; };
export const durationFa = (count: number, rate: number) => {
  const s = Math.ceil(count / Math.max(1, rate)); if (s < 60) return `کمتر از یک دقیقه`;
  const m = Math.ceil(s / 60); return m < 60 ? `حدود ${faN(m)} دقیقه` : `حدود ${faN(Math.round(m / 6) / 10)} ساعت`;
};
export const SOURCE_FA: Record<string, string> = { excel: 'فایل اکسل', filter: 'فیلتر مشتریان', report: 'گزارش مشتریان' };
export const STATUS_FA: Record<string, { t: string; c: string }> = {
  draft: { t: 'پیش‌نویس', c: 'p-gray' }, scheduled: { t: 'زمان‌بندی‌شده', c: 'p-blue' }, sending: { t: 'در حال ارسال', c: 'p-gold sending' }, paused: { t: 'متوقف', c: 'p-red' },
  completed: { t: 'ارسال‌شده', c: 'p-green' }, cancelled: { t: 'لغو شد', c: 'p-gray' }, failed: { t: 'ناموفق', c: 'p-red' },
};
export const PAUSE_FA: Record<string, string> = { manual: 'توقف دستی', rate_limited: 'بله سرعت را محدود کرد؛ چند دقیقه بعد ادامه دهید.', bot_off: 'ربات اصلی قطع است.' };
export const VARS = ['{نام}', '{نام خانوادگی}', '{کد مشتری}'];
export const OPTOUT = 'لغو دریافت: /stop';
export const renderPreview = (tpl: string, v: { first?: string | null; last?: string | null; code?: string | null }) =>
  tpl.replace(/\{نام\}/g, (v.first ?? '').trim() || 'مشتری گرامی').replace(/\{نام خانوادگی\}/g, (v.last ?? '').trim()).replace(/\{کد مشتری\}/g, v.code ? fa(v.code) : '').replace(/[ \t]{2,}/g, ' ').trim();
