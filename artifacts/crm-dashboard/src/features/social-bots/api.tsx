/* t1154 «ربات شبکه‌های اجتماعی» + «انتشار در کانال‌ها» + زمان‌بندی و اینستاگرام — client.
   Flags: flag.social_bots_v1 / flag.social_channels_v1 / flag.social_channels_schedule_v1 (OFF → untouched). */
import { useQuery } from '@tanstack/react-query';
import { GLYPHS } from '../link-page/glyphs';
import { bbFetch } from '@/features/bale-bot/api';

export type SbPlatformKey = 'bale' | 'telegram' | 'rubika' | 'eitaa' | 'whatsapp' | 'instagram';
export type IgPostFormat = 'photo' | 'reel' | 'carousel';
export type SbMediaItem = { token: string; kind: 'image' | 'video'; mimeType: string; filename: string; size: number; url: string };
export type SbPlatform = { key: SbPlatformKey; label: string; botLabel: string; inbox: boolean; channel: boolean; note: string | null; blocked: string | null; connected: boolean; username: string | null; status: string; canConnect: boolean };
export type SbMe = { enabled: boolean; bots?: boolean; channels?: boolean; schedule?: boolean; insights?: boolean; whatsapp?: boolean; isSuper?: boolean; canPost?: boolean; canVars?: boolean; platforms?: SbPlatform[] };
export type IgMediaType = 'IMAGE' | 'VIDEO' | 'REELS' | 'CAROUSEL_ALBUM';
export type IgInsightsDays = '7' | '30' | '90' | 'all';
export type IgInsightsSort = 'recent' | 'views' | 'reach' | 'interactions';
export type IgInsightChannelOption = { id: number; title: string; chatRef: string; igUserId: string | null; hasCreds: boolean };
export type IgInsightPost = {
  id: number;
  igMediaId: string;
  channelId: number;
  channelTitle: string;
  channelRef: string;
  postId: number | null;
  mediaType: IgMediaType;
  caption: string;
  permalink: string | null;
  thumbnailUrl: string | null;
  publishedAt: string | null;
  views: number;
  reach: number;
  likes: number;
  comments: number;
  saves: number;
  shares: number;
  totalInteractions: number;
  engagementRate: number;
  avgWatchTimeMs: number | null;
  totalWatchTimeMs: number | null;
  syncedAt: string;
  lastError: string | null;
};
export type IgInsightsSummaryResponse = {
  channels: IgInsightChannelOption[];
  selectedChannelId: number | null;
  days: IgInsightsDays;
  sort: IgInsightsSort;
  lastSyncedAt: string | null;
  summary: {
    postCount: number;
    views: number;
    reach: number;
    likes: number;
    comments: number;
    saves: number;
    shares: number;
    totalInteractions: number;
    engagementRate: number;
  };
  topPosts: IgInsightPost[];
  posts: IgInsightPost[];
};
export type IgInsightsSyncResponse = {
  channelId?: number;
  channelsSynced?: number;
  syncedCount?: number;
  failedCount?: number;
  ok?: boolean;
  post?: IgInsightPost | null;
  permissionError?: string | null;
  syncedAt: string;
};
export type SbChannel = { id: number; platform: SbPlatformKey; platformLabel: string; title: string; chatRef: string; status: string; lastCheckAt: string | null; lastError: string | null; ready: boolean; igUserId?: string | null; hasToken?: boolean; visual?: boolean; whapiAccountId?: number | null; subscribers?: number | null };
export type SbVar = { key: string; label: string; value: string; updated_at: string | null };
export type SbFooter = { id: number; title: string; body: string; updated_at: string | null };
export type SbTarget = { id: number; status: 'scheduled' | 'queued' | 'sent' | 'failed' | 'canceled'; errorCode: string | null; sentAt: string | null; remoteId?: string | null; title: string; platform: SbPlatformKey; platformLabel: string; chatRef: string };
export type SbPost = {
  id: number;
  body: string;
  status: 'scheduled' | 'sending' | 'done' | 'partial' | 'failed' | 'canceled';
  createdAt: string;
  finishedAt: string | null;
  scheduledAt?: string | null;
  scheduleDisplay?: { jalaliDate: string; tehranTime: string } | null;
  canceledAt?: string | null;
  igFormat?: IgPostFormat | null;
  media?: SbMediaItem[];
  by: string | null;
  targets: SbTarget[];
};
export type SbPreview = {
  text: string;
  display?: string;
  missing?: string[];
  chars: number;
  channels: SbChannel[];
  media?: SbMediaItem[];
  igFormat?: IgPostFormat | null;
  scheduledAt?: string | null;
  scheduleDisplay?: { jalaliDate: string; tehranTime: string } | null;
  problems: string[];
  ok: boolean;
};
export type SbGrantRow = { id: number; name: string; role: string; canPost: boolean; canVars: boolean; alwaysPost?: boolean; alwaysVars?: boolean };

export const sbApi = <T,>(path: string, method = 'GET', body?: unknown) => bbFetch<T>('/social-bots' + path, { method, ...(body !== undefined ? { body } : {}) });
export type WaBotConfig = {
  enabled: boolean;
  connected: boolean;
  status: 'on' | 'off' | 'err';
  phoneNumberId: string | null;
  wabaId: string | null;
  displayName: string | null;
  hasAccessToken: boolean;
  hasAppSecret: boolean;
  hasVerifyToken: boolean;
  webhookPath: string;
};
export const waBotApi = <T,>(path: string, method = 'GET', body?: unknown) => bbFetch<T>('/whatsapp-bot' + path, { method, ...(body !== undefined ? { body } : {}) });

export async function sbUploadMedia(file: File): Promise<SbMediaItem> {
  const fd = new FormData();
  fd.append('file', file);
  const res = await fetch('/api/social-bots/media', { method: 'POST', credentials: 'include', body: fd });
  const data = await res.json().catch(() => null);
  if (!res.ok || !data?.media) {
    throw new Error(data?.message || 'بارگذاری فایل ناموفق بود.');
  }
  return data.media as SbMediaItem;
}

export function useSbMe(enabled = true) {
  return useQuery<SbMe>({ queryKey: ['sb-me'], queryFn: () => sbApi<SbMe>('/me').catch(() => ({ enabled: false })), retry: false, staleTime: 60_000, enabled });
}
export const fa = (n: string | number | null | undefined) => String(n ?? '').replace(/[0-9]/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[+d]);
export const faNum = (n: number | null | undefined) => {
  const v = Number(n ?? 0);
  if (!Number.isFinite(v)) return '۰';
  try {
    return new Intl.NumberFormat('fa-IR').format(Math.round(v));
  } catch {
    return fa(Math.round(v));
  }
};
export const faPercent = (rate: number | null | undefined) => {
  const v = Number(rate ?? 0);
  if (!Number.isFinite(v)) return '۰٪';
  try {
    return new Intl.NumberFormat('fa-IR', { minimumFractionDigits: v > 0 && v < 10 ? 1 : 0, maximumFractionDigits: 2 }).format(v) + '٪';
  } catch {
    return fa(v.toFixed(1)) + '٪';
  }
};
export const faDuration = (ms: number | null | undefined) => {
  if (ms == null || !Number.isFinite(ms) || ms <= 0) return '—';
  const totalSec = Math.round(ms / 1000);
  if (totalSec < 60) return faNum(totalSec) + ' ثانیه';
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  if (mins < 60) return secs > 0 ? faNum(mins) + ' دقیقه و ' + faNum(secs) + ' ثانیه' : faNum(mins) + ' دقیقه';
  const hours = Math.floor(mins / 60);
  const remMins = mins % 60;
  return remMins > 0 ? faNum(hours) + ' ساعت و ' + faNum(remMins) + ' دقیقه' : faNum(hours) + ' ساعت';
};
export const faDateTime = (d: string) => {
  try {
    return new Intl.DateTimeFormat('fa-IR-u-ca-persian', { timeZone: 'Asia/Tehran', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).format(new Date(d));
  } catch {
    return '';
  }
};
export const faFullSchedule = (d: string) => {
  try {
    // Natural Persian order (Armita v2): «یکشنبه ۲۹ آذر ۱۴۰۵، ساعت ۰۹:۵۶»
    const parts = new Intl.DateTimeFormat('fa-IR', { calendar: 'persian', timeZone: 'Asia/Tehran', weekday: 'long', year: 'numeric', month: 'long', day: 'numeric', hour: '2-digit', minute: '2-digit', hour12: false }).formatToParts(new Date(d));
    const get = (t: Intl.DateTimeFormatPartTypes) => parts.find((x) => x.type === t)?.value ?? '';
    return get('weekday') + ' ' + get('day') + ' ' + get('month') + ' ' + get('year') + '، ساعت ' + get('hour') + ':' + get('minute');
  } catch {
    return '';
  }
};
export const errText = (e: unknown) => (e instanceof Error ? e.message : 'انجام نشد؛ دوباره امتحان کنید.');
export const PLATFORM_LETTER: Record<string, string> = { bale: 'ب', telegram: 'ت', rubika: 'ر', eitaa: 'ا', whatsapp: 'و', instagram: 'ای' };
export const IG_FORMAT_LABEL: Record<IgPostFormat, string> = { photo: 'پست تصویری', reel: 'ریلز ویدیویی', carousel: 'آلبوم اسلایدی' };
export const IG_MEDIA_TYPE_LABEL: Record<IgMediaType, string> = { IMAGE: 'پست تصویری', VIDEO: 'ویدیو', REELS: 'ریلز', CAROUSEL_ALBUM: 'آلبوم اسلایدی' };
export const POST_STATUS: Record<SbPost['status'], [string, string]> = {
  scheduled: ['زمان‌بندی‌شده', 'navy'],
  sending: ['در حال انتشار', 'amber'],
  done: ['منتشر شده', 'ok'],
  partial: ['بخشی منتشر شد', 'amber'],
  failed: ['خطا', 'bad'],
  canceled: ['لغو شده', 'muted'],
};
export const TARGET_ERR: Record<string, string> = {
  forbidden: 'ربات مدیر کانال نیست',
  bot_off: 'حساب یا ربات وصل نیست',
  channel_gone: 'کانال حذف شده',
  rate_limited: 'محدودیت ارسال',
  network: 'خطای شبکه',
  bad_request: 'شناسه یا پارامتر درست نیست',
  token_rejected: 'کلید دسترسی پذیرفته نشد',
  instagram_media_required: 'تصویر یا ویدیو الزامی است',
  ig_container_error: 'خطای پردازش رسانه در اینستاگرام',
  ig_container_expired: 'انقضای فایل رسانه',
  ig_container_timeout: 'زمان پردازش رسانه تمام شد',
  ig_publish_failed: 'خطای انتشار در اینستاگرام',
  unsupported_document: 'کانال واتساپ فایل PDF یا سند را پشتیبانی نمی‌کند',
  media_too_large: 'حجم فایل برای واتساپ بیش از ۱۶ مگابایت است',
  not_connected: 'اکانت واتساپ به Whapi وصل نیست',
  wa_account_gone: 'اکانت شخصی واتساپ حذف شده',
  wa_flag_off: 'انتشار در کانال واتساپ فعال نیست',
  wa_send_failed: 'واتساپ ارسال را تأیید نکرد',
  wa_empty: 'متن یا تصویر لازم است',
  media_missing: 'فایل رسانه پیدا نشد',
  plan_limit: 'محدودیت پلن Whapi',
  channel_not_found: 'کانال واتساپ پیدا نشد',
  whapi_unavailable: 'سرور Whapi پاسخ نداد',
  token_unreadable: 'توکن اکانت واتساپ خوانده نشد',
};
/* t1339 (Armita): real brand marks from link-page GLYPHS; Persian letter only for unknown keys */
export const PLATFORM_GLYPH: Record<string, string> = { bale: 'bale', telegram: 'tg', rubika: 'rubika', whatsapp: 'wa', eitaa: 'eitaa', instagram: 'ig' };
export const PlatformDot = ({ p, size = 28 }: { p: string; size?: number }) => {
  const g = GLYPHS[PLATFORM_GLYPH[p] ?? ''];
  const s = Math.round(size * 0.66);
  return <span className={'sb-dot sb-' + p} style={{ width: size, height: size }} aria-hidden="true">
    {g ? <svg viewBox="0 0 24 24" width={s} height={s} fill="none" stroke="#fff" strokeLinecap="round" strokeLinejoin="round" strokeWidth={size <= 20 ? 2.2 : 2} aria-hidden="true" style={{ color: '#fff' }} dangerouslySetInnerHTML={{ __html: g }} /> : (PLATFORM_LETTER[p] ?? '؟')}
  </span>;
};
