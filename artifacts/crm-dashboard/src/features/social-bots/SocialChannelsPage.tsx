/* t1154 «انتشار در کانال‌ها» (flag.social_channels_v1) + انتشار تصویری اینستاگرام و زمان‌بندی (flag.social_channels_schedule_v1).
   An expert composes a post (visual photo/reel/carousel for Instagram, text for Bale/Telegram/Rubika/Eitaa), chooses immediate or scheduled
   Jalali+Tehran publishing, previews, and confirms. Nothing is posted without the last-step confirm. */
import { Fragment, useEffect, useMemo, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { AlertTriangle, BarChart3, Bookmark, CalendarClock, Camera, Clock, Edit3, ExternalLink, Eye, Film, Heart, Images, Megaphone, MessageCircle, Play, Plus, RefreshCw, Share2, Trash2, TrendingUp, Upload, Users, Wand2, X } from 'lucide-react';
import { CheckBox, Radio, Wizard, useShToast } from '@/features/social-hub/ui';
import { PersianDatePicker } from '@/components/PersianDatePicker';
import { dateToJalaliValue } from '@/lib/jalali';
import {
  errText,
  fa,
  faDateTime,
  faDuration,
  faFullSchedule,
  faNum,
  faPercent,
  IG_FORMAT_LABEL,
  IG_MEDIA_TYPE_LABEL,
  PlatformDot,
  POST_STATUS,
  sbApi,
  sbUploadMedia,
  TARGET_ERR,
  useSbMe,
  type IgInsightPost,
  type IgInsightsDays,
  type IgInsightsSort,
  type IgInsightsSummaryResponse,
  type IgInsightsSyncResponse,
  type IgPostFormat,
  type SbChannel,
  type SbFooter,
  type SbGrantRow,
  type SbMediaItem,
  type SbPlatformKey,
  type SbPost,
  type SbPreview,
  type SbVar,
} from './api';
import { WhatsAppChannelWizard } from './WhatsAppChannelWizard';
import '@/features/social-hub/social-hub.css';
import { Ltr, LtrLines } from './ltr';
import './social-bots.css';

type Tab = 'posts' | 'scheduled' | 'insights' | 'channels' | 'vars' | 'access';

/** Persian (۰-۹) and Arabic-Indic (٠-٩) digits → ASCII, then keep digits only (typing or pasting Persian digits works). */
const asciiDigitsOnly = (v: string) => v
  .replace(/[۰-۹]/g, (d) => String('۰۱۲۳۴۵۶۷۸۹'.indexOf(d)))
  .replace(/[٠-٩]/g, (d) => String('٠١٢٣٤٥٦٧٨٩'.indexOf(d)))
  .replace(/[^0-9]/g, '');
const HOURS = Array.from({ length: 24 }, (_, i) => String(i).padStart(2, '0'));
const MINUTES = Array.from({ length: 60 }, (_, i) => String(i).padStart(2, '0'));

function todayTehranJalali(): string {
  const tehran = new Date(Date.now() + (3 * 60 + 30) * 60_000);
  return dateToJalaliValue(new Date(Date.UTC(tehran.getUTCFullYear(), tehran.getUTCMonth(), tehran.getUTCDate(), 12, 0, 0)));
}

function faGrouped(n: number): string {
  return fa(Math.max(0, Math.floor(n)).toLocaleString('en-US').replace(/,/g, '٬'));
}

function formatMediaSize(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '۰ کیلوبایت';
  if (bytes >= 1024 * 1024) {
    const mb = (bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, '').replace('.', '٫');
    return fa(mb) + ' مگابایت';
  }
  const kb = Math.max(1, Math.round(bytes / 1024));
  return fa(String(kb)) + ' کیلوبایت';
}

function previewPostTypeBadge(media: SbMediaItem[] | undefined, text: string): string {
  const hasCap = text.trim().length > 0;
  if (!media || !media.length) return 'متن ساده';
  if (media.length > 1) return hasCap ? 'آلبوم + کپشن' : 'فقط آلبوم';
  const isVid = media[0].kind === 'video';
  if (isVid) return hasCap ? 'ویدیو + کپشن' : 'فقط ویدیو';
  return hasCap ? 'عکس + کپشن' : 'فقط عکس';
}

export default function SocialChannelsPage() {
  const me = useSbMe();
  const { toast, node } = useShToast();
  const [tab, setTab] = useState<Tab>(() => (new URLSearchParams(window.location.search).get('tab') as Tab) || 'posts');
  const scheduleOn = !!me.data?.schedule;
  const insightsOn = !!me.data?.insights;
  const whatsappOn = !!me.data?.whatsapp;
  const schedCountQ = useQuery<{ posts: SbPost[] }>({
    queryKey: ['sbc-scheduled'],
    queryFn: () => sbApi('/scheduled'),
    retry: false,
    enabled: scheduleOn && !!me.data?.canPost,
    refetchInterval: 10_000,
  });
  const upcomingCount = useMemo(
    () => (schedCountQ.data?.posts ?? []).filter((p) => p.status === 'scheduled').length,
    [schedCountQ.data?.posts],
  );

  useEffect(() => {
    const upd = () => {
      const dock = [...document.querySelectorAll<HTMLElement>('nav, .gl-tabs, .app-sidebar, [class*=dock]')].find((n) => {
        const cs = getComputedStyle(n);
        const b = n.getBoundingClientRect();
        return cs.position === 'fixed' && cs.display !== 'none' && b.height > 30 && b.width > innerWidth * 0.4 && b.bottom > innerHeight - 60 && b.top > innerHeight * 0.5;
      });
      document.documentElement.style.setProperty('--sbc-dock', dock ? Math.ceil(innerHeight - dock.getBoundingClientRect().top) + 'px' : '0px');
    };
    upd();
    window.addEventListener('resize', upd);
    const t = window.setTimeout(upd, 800);
    return () => {
      window.removeEventListener('resize', upd);
      window.clearTimeout(t);
      document.documentElement.style.removeProperty('--sbc-dock');
    };
  }, []);

  const m = me.data;
  const tabs: Array<[Tab, string, number?]> = [
    ['posts', 'انتشارها'],
    ...(scheduleOn && m?.canPost ? [['scheduled', 'صف زمان‌بندی‌شده', upcomingCount] as [Tab, string, number]] : []),
    ...(insightsOn && (m?.canPost || m?.isSuper) ? [['insights', 'آمار اینستاگرام'] as [Tab, string]] : []),
    ['channels', 'کانال‌ها'],
    ['vars', 'متغیرها و پانویس‌ها'],
    ...(m?.isSuper ? [['access', 'دسترسی‌ها'] as [Tab, string]] : []),
  ];
  const activeTab: Tab = tabs.some(([k]) => k === tab) ? tab : 'posts';
  const tabsRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const bar = tabsRef.current;
    const on = bar?.querySelector<HTMLElement>('.sh-tab.on');
    if (bar && on && bar.scrollWidth > bar.clientWidth) on.scrollIntoView({ inline: 'nearest', block: 'nearest' });
  }, [activeTab, scheduleOn, insightsOn]);

  if (me.isLoading) return null;
  if (!m?.enabled || !m.channels || !(m.canPost || m.canVars || m.isSuper)) {
    return <div className="sh sh-page" dir="rtl"><p className="sh-sub">این بخش در دسترس نیست.</p></div>;
  }

  return (
    <div className="sh sh-page sbc-page-brand" dir="rtl" data-testid="sbc-page">
      <div className="sh-tabs sbc-tabs" role="tablist" ref={tabsRef}>
        {tabs.map(([k, l, badge]) => (
          <button
            key={k}
            type="button"
            role="tab"
            aria-selected={activeTab === k}
            className={'sh-tab' + (activeTab === k ? ' on' : '')}
            onClick={() => setTab(k)}
            data-testid={'sbc-tab-' + k}
          >
            {l}
            {badge ? <span className="sbc-tab-badge">{fa(badge)}</span> : null}
          </button>
        ))}
      </div>
      <div role="tabpanel" style={{ marginTop: 20 }}>
        {activeTab === 'posts' ? (
          <PostsTab canPost={!!m.canPost} scheduleOn={scheduleOn} whatsappOn={whatsappOn} toast={toast} />
        ) : activeTab === 'scheduled' ? (
          <ScheduledTab canPost={!!m.canPost} whatsappOn={whatsappOn} toast={toast} />
        ) : activeTab === 'insights' ? (
          <InstagramInsightsTab toast={toast} />
        ) : activeTab === 'channels' ? (
          <ChannelsTab isSuper={!!m.isSuper} scheduleOn={scheduleOn} whatsappOn={whatsappOn} toast={toast} />
        ) : activeTab === 'vars' ? (
          <VarsTab toast={toast} />
        ) : (
          <AccessTab toast={toast} />
        )}
      </div>
      {node}
    </div>
  );
}

function PostsTab({ canPost, scheduleOn, whatsappOn = false, toast }: { canPost: boolean; scheduleOn: boolean; whatsappOn?: boolean; toast: (t: string) => void }) {
  const qc = useQueryClient();
  const q = useQuery<{ posts: SbPost[] }>({ queryKey: ['sbc-posts'], queryFn: () => sbApi('/posts'), retry: false, enabled: canPost, refetchInterval: 5000 });
  const [wiz, setWiz] = useState(false);
  const retry = async (pid: number, tid: number) => {
    try {
      await sbApi('/posts/' + pid + '/targets/' + tid + '/retry', 'POST');
      await q.refetch();
      toast('دوباره در صف انتشار است.');
    } catch (e) {
      toast(errText(e));
    }
  };
  if (!canPost) return <p className="sh-sub">برای انتشار در کانال‌ها از مدیر سیستم دسترسی بگیرید.</p>;
  return (
    <>
      <div className="sh-sech">
        <div className="sh-sub">
          {scheduleOn
            ? 'انتشار فوری یا زماندار در کانال‌های اینستاگرام (تصویری)، بله، تلگرام، روبیکا و ایتا'
            : 'یک متن، هم‌زمان در کانال‌های بله، تلگرام، روبیکا و ایتا'}
        </div>
        <span className="sh-sp" />
        <button type="button" className="sh-btn pri sm" onClick={() => setWiz(true)} data-testid="sbc-new">
          <Megaphone aria-hidden="true" />
          انتشار تازه
        </button>
      </div>
      {!q.data ? (
        <p className="sh-sub">در حال دریافت…</p>
      ) : !q.data.posts.length ? (
        <div className="sh-empty sh-sub">هنوز چیزی منتشر نشده است.</div>
      ) : (
        <div className="sb-tbl">
          {q.data.posts.map((p) => {
            const [st, cls] = POST_STATUS[p.status] ?? ['نامشخص', 'muted'];
            return (
              <article key={p.id} className="sb-post" data-testid={'sbc-post-' + p.id}>
                <div className="sh-row" style={{ gap: 8, flexWrap: 'wrap' }}>
                  <span className={'sh-chip ' + cls}>{st}</span>
                  {p.igFormat ? <span className="sh-chip gold">{IG_FORMAT_LABEL[p.igFormat]}</span> : null}
                  {p.scheduledAt ? (
                    <span className="sb-sched-time">
                      <CalendarClock size={14} aria-hidden="true" />
                      {faDateTime(p.scheduledAt)} (تهران)
                    </span>
                  ) : null}
                  <span className="sh-sub">{faDateTime(p.createdAt)}{p.by ? ' · ' + p.by : ''}</span>
                </div>
                <div className="sb-sched-body">
                  {p.media?.length ? (
                    <div className="sb-sched-thumb">
                      {p.media[0].kind === 'video' ? (
                        <video src={'/api/social-bots/media/' + p.media[0].token} muted playsInline />
                      ) : (
                        <img src={'/api/social-bots/media/' + p.media[0].token} alt={p.media[0].filename} />
                      )}
                    </div>
                  ) : null}
                  <div className="b" style={{ flex: 1 }}>
                    <LtrLines text={p.body || 'بدون کپشن'} />
                  </div>
                </div>
                <div className="sb-tg">
                  {p.targets.map((t) => (
                    <span
                      key={t.id}
                      className={'x ' + t.status}
                      title={t.errorCode ? (TARGET_ERR[t.errorCode] ?? t.errorCode) : undefined}
                    >
                      <PlatformDot p={t.platform} size={16} />
                      {t.title}
                      {t.status === 'failed'
                        ? ' · ' + (TARGET_ERR[t.errorCode ?? ''] ?? 'ناموفق')
                        : t.status === 'queued'
                          ? ' · در صف'
                          : t.status === 'scheduled'
                            ? ' · زمان‌بندی‌شده'
                            : t.status === 'canceled'
                              ? ' · لغو شده'
                              : ''}
                      {t.status === 'failed' && canPost ? (
                        <button
                          type="button"
                          className="sb-retry"
                          onClick={() => void retry(p.id, t.id)}
                          data-testid={'sbc-retry-' + t.id}
                        >
                          <RefreshCw aria-hidden="true" />
                          انتشار دوباره در {t.platformLabel}
                        </button>
                      ) : null}
                    </span>
                  ))}
                </div>
              </article>
            );
          })}
        </div>
      )}
      {wiz ? (
        <ComposeWizard
          whatsappOn={whatsappOn}
          scheduleOn={scheduleOn}
          onClose={() => setWiz(false)}
          onDone={(n, scheduled) => {
            setWiz(false);
            void q.refetch();
            void qc.invalidateQueries({ queryKey: ['sbc-scheduled'] });
            toast(scheduled ? 'در صف انتشار زماندار برای ' + fa(n) + ' کانال ثبت شد.' : 'در ' + fa(n) + ' کانال در صف انتشار است.');
          }}
        />
      ) : null}
    </>
  );
}

function ScheduledTab({ canPost, whatsappOn = false, toast }: { canPost: boolean; whatsappOn?: boolean; toast: (t: string) => void }) {
  const qc = useQueryClient();
  const q = useQuery<{ posts: SbPost[] }>({
    queryKey: ['sbc-scheduled'],
    queryFn: () => sbApi('/scheduled'),
    retry: false,
    enabled: canPost,
    refetchInterval: 5000,
  });
  const [filter, setFilter] = useState<'all' | 'scheduled' | 'done' | 'failed' | 'canceled'>('all');
  const [wiz, setWiz] = useState(false);
  const [editing, setEditing] = useState<SbPost | null>(null);
  const [canceling, setCanceling] = useState<SbPost | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);

  const posts = useMemo(() => {
    const list = q.data?.posts ?? [];
    if (filter === 'all') return list;
    if (filter === 'failed') return list.filter((p) => p.status === 'failed' || p.status === 'partial');
    return list.filter((p) => p.status === filter);
  }, [q.data?.posts, filter]);

  const cancelPost = async (id: number) => {
    setBusyId(id);
    try {
      await sbApi('/scheduled/' + id + '/cancel', 'POST');
      await q.refetch();
      void qc.invalidateQueries({ queryKey: ['sbc-posts'] });
      toast('پست زمان‌بندی‌شده لغو شد.');
    } catch (e) {
      toast(errText(e));
    } finally {
      setBusyId(null);
    }
  };

  const retryPost = async (id: number) => {
    setBusyId(id);
    try {
      await sbApi('/scheduled/' + id + '/retry', 'POST');
      await q.refetch();
      void qc.invalidateQueries({ queryKey: ['sbc-posts'] });
      toast('تلاش مجدد در صف انتشار قرار گرفت.');
    } catch (e) {
      toast(errText(e));
    } finally {
      setBusyId(null);
    }
  };

  const filters: Array<[typeof filter, string]> = [
    ['all', 'همه'],
    ['scheduled', 'زمان‌بندی‌شده'],
    ['done', 'منتشر شده'],
    ['failed', 'خطا'],
    ['canceled', 'لغو شده'],
  ];

  return (
    <>
      <div className="sh-sech">
        <div>
          <div className="sh-sub">همهٔ زمان‌ها به وقت رسمی تهران نمایش داده می‌شوند</div>
        </div>
        <span className="sh-sp" />
        <button type="button" className="sh-btn pri sm" onClick={() => setWiz(true)} data-testid="sbc-sched-new">
          <CalendarClock aria-hidden="true" />
          زمان‌بندی پست تازه
        </button>
      </div>
      <div className="sb-q-filters" role="group" aria-label="فیلتر وضعیت صف زمان‌بندی">
        {filters.map(([k, l]) => (
          <button
            key={k}
            type="button"
            className={'sb-q-flt' + (filter === k ? ' on' : '')}
            onClick={() => setFilter(k)}
            data-testid={'sbc-q-filter-' + k}
          >
            {l}
          </button>
        ))}
      </div>
      {!q.data ? (
        <p className="sh-sub">در حال دریافت…</p>
      ) : !posts.length ? (
        <div className="sh-empty sh-sub">پستی با این وضعیت در صف زمان‌بندی وجود ندارد.</div>
      ) : (
        <div className="sb-tbl">
          {posts.map((p) => {
            const [st, cls] = POST_STATUS[p.status] ?? ['نامشخص', 'muted'];
            return (
              <article key={p.id} className="sb-sched-card" data-testid={'sbc-sched-post-' + p.id}>
                <div className="sb-sched-top">
                  <span className={'sh-chip ' + cls}>{st}</span>
                  {p.igFormat ? <span className="sh-chip gold">{IG_FORMAT_LABEL[p.igFormat]}</span> : null}
                  {p.scheduledAt ? (
                    <span className="sb-sched-time" data-testid={'sbc-sched-time-' + p.id}>
                      <Clock size={14} aria-hidden="true" />
                      {faFullSchedule(p.scheduledAt)} (تهران)
                    </span>
                  ) : null}
                  {p.by ? <span className="sh-sub" style={{ marginInlineStart: 'auto' }}>ثبت‌شده توسط {p.by}</span> : null}
                </div>
                <div className="sb-sched-body">
                  {p.media?.length ? (
                    <div className="sb-sched-thumb">
                      {p.media[0].kind === 'video' ? (
                        <video src={'/api/social-bots/media/' + p.media[0].token} muted playsInline />
                      ) : (
                        <img src={'/api/social-bots/media/' + p.media[0].token} alt={p.media[0].filename} />
                      )}
                    </div>
                  ) : null}
                  <div className="b" style={{ flex: 1 }}>
                    <LtrLines text={p.body || 'بدون کپشن'} />
                  </div>
                </div>
                <div className="sb-tg">
                  {p.targets.map((t) => (
                    <span
                      key={t.id}
                      className={'x ' + t.status}
                      title={t.errorCode ? (TARGET_ERR[t.errorCode] ?? t.errorCode) : undefined}
                    >
                      <PlatformDot p={t.platform} size={16} />
                      {t.title}
                      {t.status === 'failed' ? ' · ' + (TARGET_ERR[t.errorCode ?? ''] ?? 'خطا') : ''}
                    </span>
                  ))}
                </div>
                <div className="sb-sched-actions">
                  {p.status === 'scheduled' ? (
                    <>
                      <button
                        type="button"
                        className="sh-btn ghost sm"
                        disabled={busyId === p.id}
                        onClick={() => setEditing(p)}
                        data-testid={'sbc-reschedule-' + p.id}
                      >
                        <Edit3 size={15} aria-hidden="true" />
                        تغییر زمان
                      </button>
                      <button
                        type="button"
                        className="sh-btn ghost sm"
                        disabled={busyId === p.id}
                        onClick={() => setCanceling(p)}
                        data-testid={'sbc-cancel-' + p.id}
                      >
                        <X size={15} aria-hidden="true" />
                        لغو انتشار
                      </button>
                    </>
                  ) : null}
                  {p.status === 'failed' || p.status === 'partial' ? (
                    <button
                      type="button"
                      className="sh-btn pri sm"
                      disabled={busyId === p.id}
                      onClick={() => void retryPost(p.id)}
                      data-testid={'sbc-sched-retry-' + p.id}
                    >
                      <RefreshCw size={15} aria-hidden="true" />
                      تلاش مجدد
                    </button>
                  ) : null}
                </div>
              </article>
            );
          })}
        </div>
      )}
      {wiz ? (
        <ComposeWizard
          whatsappOn={whatsappOn}
          scheduleOn
          initial={{ scheduleMode: 'scheduled' }}
          onClose={() => setWiz(false)}
          onDone={(n, scheduled) => {
            setWiz(false);
            void q.refetch();
            void qc.invalidateQueries({ queryKey: ['sbc-posts'] });
            toast(scheduled ? 'در صف انتشار زماندار برای ' + fa(n) + ' کانال ثبت شد.' : 'در ' + fa(n) + ' کانال در صف انتشار است.');
          }}
        />
      ) : null}
      {canceling ? (
        <ConfirmDanger
          title="لغو انتشار زماندار"
          text="با لغو این انتشار، پست از صف زمان‌بندی خارج می‌شود و در زمان تعیین‌شده در هیچ کانالی منتشر نخواهد شد."
          confirmLabel="لغو انتشار"
          busy={busyId === canceling.id}
          testId="sbc-cancel-confirm"
          onClose={() => setCanceling(null)}
          onConfirm={async () => { const id = canceling.id; await cancelPost(id); setCanceling(null); }}
        />
      ) : null}
      {editing ? (
        <RescheduleModal
          post={editing}
          onClose={() => setEditing(null)}
          onDone={() => {
            setEditing(null);
            void q.refetch();
            void qc.invalidateQueries({ queryKey: ['sbc-posts'] });
            toast('زمان انتشار با موفقیت به‌روزرسانی شد.');
          }}
        />
      ) : null}
    </>
  );
}

/** Standard destructive confirmation (Armita v2): red confirm + cancel; nothing is executed before the confirm. */
function ConfirmDanger({ title, text, confirmLabel, busy = false, testId, onClose, onConfirm }: { title: string; text: string; confirmLabel: string; busy?: boolean; testId: string; onClose: () => void; onConfirm: () => Promise<void> | void }) {
  return (
    <Wizard
      title={title}
      short
      onClose={onClose}
      testId={testId}
      foot={
        <>
          <button type="button" className="sh-btn ghost" disabled={busy} onClick={onClose} data-testid={testId + '-cancel'}>انصراف</button>
          <span className="sh-sp" />
          <button type="button" className="sh-btn sb-btn-danger" disabled={busy} onClick={() => void onConfirm()} data-testid={testId + '-ok'}>
            {confirmLabel}
          </button>
        </>
      }
    >
      <div className="sb-confirm" role="alertdialog" aria-label={title}>
        <span className="sb-confirm-ic" aria-hidden="true"><Trash2 size={22} /></span>
        <p>{text}</p>
      </div>
    </Wizard>
  );
}

function RescheduleModal({ post, onClose, onDone }: { post: SbPost; onClose: () => void; onDone: () => void }) {
  const [jDate, setJDate] = useState(post.scheduleDisplay?.jalaliDate ?? todayTehranJalali());
  const [hour, setHour] = useState(post.scheduleDisplay?.tehranTime?.split(':')[0] ?? '10');
  const [minute, setMinute] = useState(post.scheduleDisplay?.tehranTime?.split(':')[1] ?? '00');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const save = async () => {
    setBusy(true);
    setErr('');
    try {
      await sbApi('/scheduled/' + post.id, 'PATCH', { scheduleJalali: jDate, scheduleTime: hour + ':' + minute });
      onDone();
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Wizard
      title="تغییر زمان انتشار"
      short
      onClose={onClose}
      testId="sbc-reschedule-wz"
      foot={
        <>
          <button type="button" className="sh-btn ghost" onClick={onClose}>انصراف</button>
          <span className="sh-sp" />
          <button type="button" className="sh-btn pri" disabled={!jDate || busy} onClick={() => void save()} data-testid="sbc-reschedule-save">
            ذخیرهٔ زمان جدید
          </button>
        </>
      }
    >
      <div className="sh-stack">
        <div className="sb-sched-grid">
          <div className="sh-frow">
            <span className="sh-lbl">تاریخ شمسی</span>
            <PersianDatePicker value={jDate} onChange={setJDate} minValue={todayTehranJalali()} displayDigits testId="sbc-resched-date" />
          </div>
          <label className="sh-frow">
            <span className="sh-lbl">ساعت (تهران)</span>
            <select className="sb-sched-sel" value={hour} onChange={(e) => setHour(e.target.value)} data-testid="sbc-resched-hour">
              {HOURS.map((h) => <option key={h} value={h}>{fa(h)}</option>)}
            </select>
          </label>
          <label className="sh-frow">
            <span className="sh-lbl">دقیقه</span>
            <select className="sb-sched-sel" value={minute} onChange={(e) => setMinute(e.target.value)} data-testid="sbc-resched-min">
              {MINUTES.map((m) => <option key={m} value={m}>{fa(m)}</option>)}
            </select>
          </label>
        </div>
        {jDate ? (
          <div className="sb-sched-summary">
            <CalendarClock size={16} aria-hidden="true" />
            <span>زمان جدید: {fa(jDate)} ساعت {fa(hour)}:{fa(minute)} به وقت تهران</span>
          </div>
        ) : null}
        {err ? <p className="sh-err" role="alert">{err}</p> : null}
      </div>
    </Wizard>
  );
}

/** Variable picker: inserts {{key}} at the caret so nobody types a bot id by hand. */
function VarPicker({ vars, onPick }: { vars: SbVar[]; onPick: (key: string) => void }) {
  return (
    <div className="sh-stack" style={{ gap: 6 }}>
      <span className="sh-lbl">متغیرها (برای افزودن بزنید)</span>
      <div className="sb-vars">
        {vars.map((v) => (
          <button
            key={v.key}
            type="button"
            className="sb-var"
            onClick={() => onPick(v.key)}
            title={v.value || 'هنوز مقدار ندارد'}
            data-testid={'sbc-var-' + v.key}
          >
            {v.label}
            {!v.value ? <small>(خالی)</small> : null}
          </button>
        ))}
      </div>
    </div>
  );
}

function insertAt(el: HTMLTextAreaElement | null, text: string, set: (s: string) => void, cur: string) {
  const tok = '{{' + text + '}}';
  if (!el) {
    set(cur + tok);
    return;
  }
  const a = el.selectionStart ?? cur.length;
  const b = el.selectionEnd ?? cur.length;
  const n = cur.slice(0, a) + tok + cur.slice(b);
  set(n);
  requestAnimationFrame(() => {
    el.focus();
    el.setSelectionRange(a + tok.length, a + tok.length);
  });
}

export function ComposeWizard({
  onClose,
  onDone,
  scheduleOn = false,
  whatsappOn = false,
  initial,
}: {
  onClose: () => void;
  onDone: (n: number, scheduled?: boolean) => void;
  scheduleOn?: boolean;
  whatsappOn?: boolean;
  initial?: {
    step?: number;
    text?: string;
    ids?: number[];
    footer?: number | null;
    scheduleMode?: 'now' | 'scheduled';
    igFormat?: IgPostFormat;
    media?: SbMediaItem[];
    scheduleJalali?: string;
    scheduleHour?: string;
    scheduleMinute?: string;
  };
}) {
  const ch = useQuery<{ channels: SbChannel[] }>({ queryKey: ['sbc-channels'], queryFn: () => sbApi('/channels'), retry: false });
  const vq = useQuery<{ vars: SbVar[]; footers: SbFooter[] }>({ queryKey: ['sbc-vars'], queryFn: () => sbApi('/vars'), retry: false });
  const [step, setStep] = useState(initial?.step ?? 0);
  const [text, setText] = useState(initial?.text ?? '');
  const [ids, setIds] = useState<number[]>(initial?.ids ?? []);
  const [footer, setFooter] = useState<number | null>(initial?.footer ?? null);
  const [igFormat, setIgFormat] = useState<IgPostFormat>(initial?.igFormat ?? 'photo');
  const [media, setMedia] = useState<SbMediaItem[]>(initial?.media ?? []);
  const [uploading, setUploading] = useState(false);
  const [scheduleMode, setScheduleMode] = useState<'now' | 'scheduled'>(initial?.scheduleMode ?? 'now');
  const [scheduleJalali, setScheduleJalali] = useState(initial?.scheduleJalali ?? todayTehranJalali());
  const [scheduleHour, setScheduleHour] = useState(initial?.scheduleHour ?? '10');
  const [scheduleMinute, setScheduleMinute] = useState(initial?.scheduleMinute ?? '00');
  const [pv, setPv] = useState<SbPreview | null>(null);
  const [sure, setSure] = useState(false);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const ta = useRef<HTMLTextAreaElement>(null);
  const fileRef = useRef<HTMLInputElement>(null);

  const channels = ch.data?.channels ?? [];
  const vars = vq.data?.vars ?? [];
  const footers = vq.data?.footers ?? [];
  const selectedChannels = useMemo(() => channels.filter((c) => ids.includes(c.id)), [channels, ids]);
  const hasInstagram = selectedChannels.some((c) => c.platform === 'instagram');
  const hasWhatsApp = whatsappOn && selectedChannels.some((c) => c.platform === 'whatsapp');
  const hasTelegram = selectedChannels.some((c) => c.platform === 'telegram');
  const hasTgOrBale = selectedChannels.some((c) => c.platform === 'telegram' || c.platform === 'bale');
  const hasMedia = media.length > 0;
  const igChannel = selectedChannels.find((c) => c.platform === 'instagram');
  const groups = useMemo(() => {
    const g = new Map<string, SbChannel[]>();
    for (const c of channels) g.set(c.platformLabel, [...(g.get(c.platformLabel) ?? []), c]);
    return [...g.entries()];
  }, [channels]);

  const charCount = [...text].length;
  const charCap = hasMedia && hasTgOrBale ? 1024 : hasInstagram ? 2200 : 4000;
  const overCap = charCount > charCap;
  const nearCap = !overCap && charCount >= Math.ceil(charCap * 0.9);
  const mediaSizeErr = hasMedia && hasTelegram && media.some((m) => m.kind === 'image' && m.size > 10 * 1024 * 1024)
    ? 'حجم عکس برای تلگرام نباید بیش از ۱۰ مگابایت باشد.'
    : hasMedia && hasWhatsApp && media.some((m) => m.size > 16 * 1024 * 1024)
      ? 'حجم فایل برای کانال واتساپ نباید بیش از ۱۶ مگابایت باشد.'
      : '';

  const buildPayload = (confirm?: boolean) => {
    const base: Record<string, unknown> = {
      text,
      footerId: footer,
      channelIds: ids,
      ...(media.length ? { mediaTokens: (hasInstagram && igFormat === 'carousel' ? media : media.slice(0, 1)).map((m) => m.token) } : {}),
      ...(confirm ? { confirm: true } : {}),
    };
    if (scheduleOn) {
      if (hasInstagram) {
        base.igFormat = igFormat;
      }
      if (scheduleMode === 'scheduled') {
        base.scheduleJalali = scheduleJalali;
        base.scheduleTime = scheduleHour + ':' + scheduleMinute;
      }
    }
    return base;
  };

  const handleFiles = async (files: FileList | null) => {
    if (!files || !files.length) return;
    setUploading(true);
    setErr('');
    try {
      const added: SbMediaItem[] = [];
      for (const f of Array.from(files)) {
        const item = await sbUploadMedia(f);
        added.push(item);
      }
      setMedia((prev) => (hasInstagram && igFormat === 'carousel' ? [...prev, ...added].slice(0, 10) : added.slice(0, 1)));
    } catch (e) {
      setErr(errText(e));
    } finally {
      setUploading(false);
      if (fileRef.current) fileRef.current.value = '';
    }
  };

  const acceptAttr = !hasInstagram
    ? 'image/jpeg,image/png,image/webp,video/mp4,video/quicktime'
    : igFormat === 'photo'
      ? 'image/jpeg,image/png,image/webp'
      : igFormat === 'reel'
        ? 'video/mp4,video/quicktime'
        : 'image/jpeg,image/png,image/webp,video/mp4,video/quicktime';

  const isMultiMedia = hasInstagram && igFormat === 'carousel';
  const uploadSubtext = hasInstagram
    ? igFormat === 'photo'
      ? 'یک تصویر با فرمت JPG، PNG یا WebP — حداکثر ۲۵ مگابایت'
      : igFormat === 'reel'
        ? 'یک ویدیو با فرمت MP4 یا MOV — حداکثر ۲۵ مگابایت'
        : '۲ تا ۱۰ تصویر یا ویدیو برای آلبوم — حداکثر ۲۵ مگابایت'
    : hasWhatsApp
      ? 'JPG، PNG، WebP یا MP4/MOV — حداکثر ۱۶ مگابایت (واتساپ)'
      : hasTelegram
        ? 'JPG، PNG، WebP یا MP4/MOV — حداکثر ۲۵ مگابایت (عکس تلگرام تا ۱۰ مگابایت)'
        : 'JPG، PNG، WebP یا MP4/MOV — حداکثر ۲۵ مگابایت';

  const renderUnifiedMediaPicker = () => (
    <div className="sh-stack" style={{ gap: 6 }} data-testid="sbc-media-section">
      <span className="sh-lbl">
        {hasInstagram ? 'تصویر یا ویدیو (الزامی برای اینستاگرام)' : 'عکس یا ویدیو (اختیاری)'}
      </span>
      <input
        ref={fileRef}
        type="file"
        accept={acceptAttr}
        multiple={isMultiMedia}
        style={{ display: 'none' }}
        onChange={(e) => void handleFiles(e.target.files)}
        data-testid="sbc-media-input"
      />
      {!media.length ? (
        <button
          type="button"
          className={'sb-upload-box' + (!hasInstagram ? ' sb-upload-compact' : '')}
          disabled={uploading}
          onClick={() => fileRef.current?.click()}
          data-testid="sbc-media-btn"
        >
          <span className="sb-upload-ic" aria-hidden="true"><Upload size={20} /></span>
          <span className="sb-upload-copy">
            <b>{uploading ? 'در حال بارگذاری…' : 'افزودن عکس یا ویدیو'}</b>
            <small>{uploadSubtext}</small>
          </span>
        </button>
      ) : !isMultiMedia ? (
        <div className="sb-media-card" data-testid="sbc-media-card">
          <div className="sb-media-card-thumb">
            {media[0].kind === 'video' ? (
              <>
                <video src={'/api/social-bots/media/' + media[0].token} muted playsInline preload="metadata" />
                <span className="sb-media-play" aria-hidden="true"><Play size={22} fill="currentColor" /></span>
              </>
            ) : (
              <img src={'/api/social-bots/media/' + media[0].token} alt={media[0].filename} />
            )}
            <span className="sb-media-kind">{media[0].kind === 'video' ? 'ویدیو' : 'تصویر'}</span>
          </div>
          <div className="sb-media-card-info">
            <bdi dir="auto" className="sb-media-name" title={media[0].filename}>{media[0].filename}</bdi>
            <span className="sb-media-meta">
              {media[0].kind === 'video' ? 'ویدیو' : 'تصویر'} · {formatMediaSize(media[0].size)}
            </span>
          </div>
          <div className="sb-media-card-actions">
            <button
              type="button"
              className="sb-media-act sb-media-replace"
              disabled={uploading}
              onClick={() => fileRef.current?.click()}
              data-testid="sbc-media-replace"
            >
              {uploading ? 'بارگذاری…' : 'تعویض'}
            </button>
            <button
              type="button"
              className="sb-media-act sb-media-del"
              disabled={uploading}
              onClick={() => setMedia([])}
              data-testid="sbc-media-del"
            >
              حذف
            </button>
          </div>
        </div>
      ) : (
        <div className="sb-media-grid" data-testid="sbc-media-grid">
          {media.map((m, idx) => (
            <div key={m.token} className="sb-media-thumb">
              {m.kind === 'video' ? (
                <video src={'/api/social-bots/media/' + m.token} muted playsInline />
              ) : (
                <img src={'/api/social-bots/media/' + m.token} alt={m.filename} />
              )}
              <span className="sb-media-kind">{m.kind === 'video' ? 'ویدیو' : 'تصویر'} {fa(idx + 1)}</span>
              <button
                type="button"
                className="sb-media-rm"
                aria-label="حذف فایل"
                onClick={() => setMedia((prev) => prev.filter((x) => x.token !== m.token))}
              >
                <X size={14} aria-hidden="true" />
              </button>
            </div>
          ))}
          {media.length < 10 ? (
            <button
              type="button"
              className="sb-media-add-more"
              disabled={uploading}
              onClick={() => fileRef.current?.click()}
              data-testid="sbc-media-btn"
            >
              <Plus size={18} aria-hidden="true" />
              <span>افزودن</span>
            </button>
          ) : null}
        </div>
      )}
      {mediaSizeErr ? <p className="sh-err" role="alert" style={{ margin: 0 }}>{mediaSizeErr}</p> : null}
    </div>
  );

  const renderFinalPreviewCard = (preview: SbPreview) => {
    const rendered = (preview.display ?? preview.text ?? '').trim();
    const pvMedia = preview.media ?? [];
    return (
      <div className="sb-post-preview" data-testid="sbc-preview">
        <div className="sb-pp-head">
          <div className="sb-tg">
            {preview.channels.map((c) => (
              <span key={c.id} className="x">
                <PlatformDot p={c.platform} size={16} />
                {c.title}
              </span>
            ))}
          </div>
        </div>
        {pvMedia.length ? (
          <div className="sb-pp-media">
            {pvMedia[0].kind === 'video' ? (
              <video src={'/api/social-bots/media/' + pvMedia[0].token} controls preload="metadata" playsInline />
            ) : (
              <img src={'/api/social-bots/media/' + pvMedia[0].token} alt={pvMedia[0].filename} />
            )}
            {pvMedia.length > 1 ? <span className="sb-ig-prev-count">۱ / {fa(pvMedia.length)}</span> : null}
          </div>
        ) : null}
        <div className="sb-pp-body">
          {rendered ? <LtrLines text={preview.display ?? preview.text} /> : <span className="sb-pp-empty">بدون کپشن (فقط ارسال رسانه)</span>}
        </div>
        <div className="sb-pp-foot">
          <span className="sb-pp-badge">{previewPostTypeBadge(pvMedia, rendered)}</span>
          <span>{faGrouped(preview.chars)} نویسه</span>
        </div>
      </div>
    );
  };

  // Legacy 5-step flow when flag.social_channels_schedule_v1 is OFF (now with unified media support on all channels)
  if (!scheduleOn) {
    const legacyMedia = media.length ? { mediaTokens: media.slice(0, 1).map((m) => m.token) } : {};
    const loadPreview = async () => {
      setBusy(true);
      setErr('');
      try {
        setPv(await sbApi<SbPreview>('/posts/preview', 'POST', { text, footerId: footer, channelIds: ids, ...legacyMedia }));
        setStep(3);
      } catch (e) {
        setErr(errText(e));
      } finally {
        setBusy(false);
      }
    };
    const send = async () => {
      setBusy(true);
      setErr('');
      try {
        await sbApi('/posts', 'POST', { text, footerId: footer, channelIds: ids, ...legacyMedia, confirm: true });
        onDone(ids.length, false);
      } catch (e) {
        setErr(errText(e));
      } finally {
        setBusy(false);
      }
    };
    const steps = ['محتوا و رسانه', 'کانال‌ها', 'پانویس', 'پیش‌نمایش', 'تأیید'];
    const back = (
      <>
        <button type="button" className="sh-btn ghost" onClick={() => (step ? setStep(step - 1) : onClose())}>
          {step ? '→ قبلی' : 'انصراف'}
        </button>
        <span className="sh-sp" />
      </>
    );
    const foot =
      step === 0 ? <>{back}<button type="button" className="sh-btn pri" disabled={(!text.trim() && !hasMedia) || overCap || Boolean(mediaSizeErr) || uploading} onClick={() => setStep(1)} data-testid="sbc-next">ادامه ←</button></>
      : step === 1 ? <>{back}<button type="button" className="sh-btn pri" disabled={!ids.length} onClick={() => setStep(2)} data-testid="sbc-next">ادامه ({fa(ids.length)} کانال) ←</button></>
      : step === 2 ? <>{back}<button type="button" className="sh-btn pri" disabled={busy} onClick={() => void loadPreview()} data-testid="sbc-next">پیش‌نمایش ←</button></>
      : step === 3 ? <>{back}<button type="button" className="sh-btn pri" disabled={!pv?.ok} onClick={() => setStep(4)} data-testid="sbc-next">ادامه ←</button></>
      : <>{back}<button type="button" className="sh-btn pri" disabled={!sure || busy} onClick={() => void send()} data-testid="sbc-send"><Megaphone aria-hidden="true" />انتشار در {fa(ids.length)} کانال</button></>;

    return (
      <Wizard title="انتشار تازه" steps={steps} cur={step} onClose={onClose} testId="sbc-wz" foot={foot}>
        {step === 0 ? (
          <div className="sh-stack">
            {renderUnifiedMediaPicker()}
            <label className="sh-frow">
              <span className="sh-lbl">{hasMedia ? 'کپشن زیر عکس/ویدیو (اختیاری)' : 'متن آماده'}</span>
              <TokenArea
                taRef={ta}
                value={text}
                onChange={setText}
                vars={vars}
                placeholder={hasMedia ? 'توضیح یا کپشن زیر رسانه را بنویسید (می‌توانید خالی بگذارید)…' : 'متن اطلاعیه یا تبلیغ را اینجا بچسبانید'}
                testId="sbc-text"
              />
            </label>
            <span className={'sb-char-counter' + (overCap ? ' over' : nearCap ? ' near' : '')} data-testid="sbc-char-counter">
              {faGrouped(charCount)} از {faGrouped(charCap)} نویسه{hasMedia && hasTgOrBale ? ' · سقف کپشن با رسانه' : ' · پانویس در گام سوم اضافه می‌شود'}
            </span>
            {overCap ? <p className="sh-err" role="alert" style={{ margin: 0 }}>متن از سقف مجاز ({faGrouped(charCap)} نویسه) بیشتر است؛ لطفاً کوتاه‌تر کنید.</p> : null}
            <VarPicker vars={vars} onPick={(k) => insertAt(ta.current, k, setText, text)} />
            {err ? <p className="sh-err" role="alert">{err}</p> : null}
          </div>
        ) : step === 1 ? (
          <div className="sh-stack">
            {!channels.length ? (
              <p className="sh-sub">هنوز کانالی اضافه نشده است. مدیر سیستم از تب «کانال‌ها» اضافه می‌کند.</p>
            ) : (
              groups.map(([label, list]) => (
                <div key={label} className="sh-stack" style={{ gap: 8 }}>
                  <span className="sh-lbl">{label}</span>
                  {list.map((c) => {
                    const on = ids.includes(c.id);
                    return (
                      <CheckBox
                        key={c.id}
                        on={on}
                        label={c.title + ' (' + c.chatRef + ')' + (c.platform === 'whatsapp' ? ' — واتساپ' : '') + (!c.ready ? (c.platform === 'whatsapp' ? ' — اکانت واتساپ وصل نیست' : ' — ربات وصل نیست') : c.status === 'err' ? ' — ربات مدیر کانال نیست' : '')}
                        onChange={(v) => setIds(v ? [...ids, c.id] : ids.filter((x) => x !== c.id))}
                        testId={'sbc-ch-' + c.id}
                      />
                    );
                  })}
                </div>
              ))
            )}
          </div>
        ) : step === 2 ? (
          <div className="sh-stack">
            <Radio on={footer === null} title="بدون پانویس" onClick={() => setFooter(null)} testId="sbc-f-none" />
            {footers.map((f) => (
              <Radio key={f.id} on={footer === f.id} title={f.title} sub={f.body.slice(0, 70)} onClick={() => setFooter(f.id)} testId={'sbc-f-' + f.id} />
            ))}
            {err ? <p className="sh-err" role="alert">{err}</p> : null}
          </div>
        ) : step === 3 && pv ? (
          <div className="sh-stack">
            {renderFinalPreviewCard(pv)}
            {pv.problems.length ? <div className="sh-err" role="alert">{pv.problems.map((x) => <div key={x}>{x}</div>)}</div> : null}
          </div>
        ) : (
          <div className="sh-stack">
            <div className="sh-sumbox">
              <div className="sh-sumr"><span className="sh-lbl">تعداد کانال‌ها</span><b>{fa(ids.length)} کانال</b></div>
              <div className="sh-sumr"><span className="sh-lbl">طول متن نهایی</span><b>{faGrouped(pv?.chars ?? 0)} نویسه</b></div>
            </div>
            <CheckBox on={sure} onChange={setSure} label={'مطمئنم؛ همین محتوا در ' + fa(ids.length) + ' کانال منتشر شود.'} testId="sbc-sure" />
            {err ? <p className="sh-err" role="alert">{err}</p> : null}
          </div>
        )}
      </Wizard>
    );
  }

  // Enhanced 4-step wizard (Unified Media for ALL platforms + Visual Instagram + Scheduled Publishing)
  const loadPreview = async () => {
    setBusy(true);
    setErr('');
    try {
      setPv(await sbApi<SbPreview>('/posts/preview', 'POST', buildPayload(false)));
      setStep(3);
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  };
  const send = async () => {
    setBusy(true);
    setErr('');
    try {
      await sbApi('/posts', 'POST', buildPayload(true));
      onDone(ids.length, scheduleMode === 'scheduled');
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const igMediaValid = !hasInstagram || (
    igFormat === 'photo' ? (media.length === 1 && media[0].kind === 'image')
    : igFormat === 'reel' ? (media.length === 1 && media[0].kind === 'video')
    : (media.length >= 2 && media.length <= 10)
  );
  const contentReady = igMediaValid && (text.trim().length > 0 || hasMedia) && !overCap && !mediaSizeErr;
  const scheduleReady = scheduleMode === 'now' || Boolean(scheduleJalali && scheduleHour && scheduleMinute);

  const steps = ['کانال‌ها', 'محتوا و رسانه', 'زمان‌بندی', 'پیش‌نمایش و تأیید'];
  const back = (
    <>
      <button type="button" className="sh-btn ghost" onClick={() => (step ? setStep(step - 1) : onClose())}>
        {step ? '→ قبلی' : 'انصراف'}
      </button>
      <span className="sh-sp" />
    </>
  );
  const foot =
    step === 0 ? (
      <>
        {back}
        <button type="button" className="sh-btn pri" disabled={!ids.length} onClick={() => setStep(1)} data-testid="sbc-next">
          ادامه ({fa(ids.length)} کانال) ←
        </button>
      </>
    ) : step === 1 ? (
      <>
        {back}
        <button type="button" className="sh-btn pri" disabled={!contentReady || uploading} onClick={() => setStep(2)} data-testid="sbc-next">
          تنظیم زمان انتشار ←
        </button>
      </>
    ) : step === 2 ? (
      <>
        {back}
        <button type="button" className="sh-btn pri" disabled={!scheduleReady || busy} onClick={() => void loadPreview()} data-testid="sbc-next">
          پیش‌نمایش و تأیید ←
        </button>
      </>
    ) : (
      <>
        {back}
        <button type="button" className="sh-btn pri" disabled={!pv?.ok || !sure || busy} onClick={() => void send()} data-testid="sbc-send">
          {scheduleMode === 'scheduled' ? <CalendarClock aria-hidden="true" /> : <Megaphone aria-hidden="true" />}
          {scheduleMode === 'scheduled' ? 'ثبت در صف زمان‌بندی' : 'انتشار در ' + fa(ids.length) + ' کانال'}
        </button>
      </>
    );

  return (
    <Wizard title="انتشار تازه" steps={steps} cur={step} onClose={onClose} testId="sbc-wz" foot={foot}>
      {step === 0 ? (
        <div className="sh-stack">
          <p className="sh-sub" style={{ margin: 0 }}>کانال‌های مقصد را انتخاب کنید. در گام بعد می‌توانید متن، عکس یا ویدیو همراه کپشن آماده کنید.</p>
          {!channels.length ? (
            <p className="sh-sub">هنوز کانالی اضافه نشده است. مدیر سیستم از تب «کانال‌ها» اضافه می‌کند.</p>
          ) : (
            groups.map(([label, list]) => (
              <div key={label} className="sh-stack" style={{ gap: 8 }}>
                <div className="sh-row" style={{ gap: 8 }}>
                  <span className="sh-lbl">{label}</span>
                  {list[0]?.platform === 'instagram' ? <span className="sb-ch-badge"><Camera size={12} aria-hidden="true" />کانال تصویری</span> : null}
                  {list[0]?.platform === 'whatsapp' ? <span className="sb-ch-badge sb-wa-badge"><MessageCircle size={12} aria-hidden="true" />کانال واتساپ</span> : null}
                </div>
                {list.map((c) => {
                  const on = ids.includes(c.id);
                  return (
                    <CheckBox
                      key={c.id}
                      on={on}
                      label={c.title + ' (' + c.chatRef + ')' + (!c.ready ? ' — حساب/ربات وصل نیست' : c.status === 'err' ? ' — خطا در دسترسی' : '')}
                      onChange={(v) => setIds(v ? [...ids, c.id] : ids.filter((x) => x !== c.id))}
                      testId={'sbc-ch-' + c.id}
                    />
                  );
                })}
              </div>
            ))
          )}
        </div>
      ) : step === 1 ? (
        <div className="sh-stack">
          {hasWhatsApp && !hasInstagram ? (
            <div className="sb-wa-banner" data-testid="sbc-wa-banner">
              <PlatformDot p="whatsapp" size={32} />
              <div>
                <strong>انتشار در کانال واتساپ</strong>
                <p>متن به‌تنهایی یا همراه یک تصویر/پوستر یا ویدیو منتشر می‌شود. کانال واتساپ فایل PDF یا سند را پشتیبانی نمی‌کند.</p>
              </div>
            </div>
          ) : null}
          {hasInstagram ? (
            <>
              <div className="sb-ig-banner" data-testid="sbc-ig-banner">
                <PlatformDot p="instagram" size={32} />
                <div>
                  <strong>انتشار تصویری اینستاگرام</strong>
                  <p>اینستاگرام یک کانال تصویری است؛ برای انتشار باید تصویر، ویدیو یا آلبوم اسلایدی بارگذاری کنید.</p>
                </div>
              </div>
              <div className="sh-stack" style={{ gap: 6 }}>
                <span className="sh-lbl">قالب پست اینستاگرام</span>
                <div className="sb-ig-formats" role="radiogroup" aria-label="قالب پست اینستاگرام">
                  {([
                    ['photo', 'پست تصویری', '۱ تصویر', Camera],
                    ['reel', 'ریلز ویدیویی', '۱ ویدیو', Film],
                    ['carousel', 'آلبوم اسلایدی', '۲ تا ۱۰ فایل', Images],
                  ] as const).map(([k, title, sub, Icon]) => (
                    <button
                      key={k}
                      type="button"
                      role="radio"
                      aria-checked={igFormat === k}
                      className={'sb-ig-fmt' + (igFormat === k ? ' on' : '')}
                      onClick={() => { setIgFormat(k); setMedia([]); }}
                      data-testid={'sbc-ig-fmt-' + k}
                    >
                      <Icon size={18} aria-hidden="true" />
                      <b>{title}</b>
                      <small>{sub}</small>
                    </button>
                  ))}
                </div>
              </div>
            </>
          ) : null}

          {renderUnifiedMediaPicker()}

          {!igMediaValid && hasInstagram ? (
            <p className="sh-err" role="alert" style={{ margin: 0 }}>
              {igFormat === 'photo'
                ? 'برای پست تصویری یک عکس بارگذاری کنید.'
                : igFormat === 'reel'
                  ? 'برای ریلز یک ویدیو بارگذاری کنید.'
                  : 'برای آلبوم اسلایدی دست‌کم ۲ فایل بارگذاری کنید.'}
            </p>
          ) : null}

          <label className="sh-frow">
            <span className="sh-lbl">
              {hasMedia ? 'کپشن زیر عکس/ویدیو (اختیاری)' : hasInstagram ? 'کپشن و هشتگ‌ها' : 'متن آماده'}
            </span>
            <TokenArea
              taRef={ta}
              value={text}
              onChange={setText}
              vars={vars}
              placeholder={
                hasMedia
                  ? 'توضیح یا کپشن زیر رسانه را بنویسید (می‌توانید خالی بگذارید)…'
                  : hasInstagram
                    ? 'کپشن پست و هشتگ‌ها را اینجا بنویسید…'
                    : 'متن اطلاعیه یا تبلیغ را اینجا بچسبانید'
              }
              testId="sbc-text"
            />
          </label>
          <span className={'sb-char-counter' + (overCap ? ' over' : nearCap ? ' near' : '')} data-testid="sbc-char-counter">
            <span>
              {faGrouped(charCount)} از {faGrouped(charCap)} نویسه{hasMedia && hasTgOrBale ? ' · سقف کپشن با رسانه' : ''}
            </span>
          </span>
          {overCap ? (
            <p className="sh-err" role="alert" style={{ margin: 0 }}>
              متن از سقف مجاز ({faGrouped(charCap)} نویسه) بیشتر است؛ لطفاً کوتاه‌تر کنید.
            </p>
          ) : null}
          <VarPicker vars={vars} onPick={(k) => insertAt(ta.current, k, setText, text)} />

          {footers.length ? (
            <label className="sh-frow">
              <span className="sh-lbl">پانویس (اختیاری)</span>
              <select
                className="sb-sched-sel"
                value={footer ?? ''}
                onChange={(e) => setFooter(e.target.value ? Number(e.target.value) : null)}
                data-testid="sbc-footer-sel"
              >
                <option value="">بدون پانویس</option>
                {footers.map((f) => (
                  <option key={f.id} value={f.id}>{f.title}</option>
                ))}
              </select>
            </label>
          ) : null}

          {hasWhatsApp && hasInstagram ? (
            <p className="sh-sub sb-wa-note" data-testid="sbc-wa-note" style={{ margin: 0 }}>کانال واتساپ فقط متن، تصویر/پوستر و ویدیو را پشتیبانی می‌کند و فایل PDF یا سند را نمی‌پذیرد.</p>
          ) : null}
          {hasInstagram ? (
            <div className="sb-ig-preview" data-testid="sbc-ig-preview">
              <div className="sb-ig-prev-h">
                <PlatformDot p="instagram" size={24} />
                <b><bdi dir="ltr">{igChannel?.chatRef ?? '@nafisvam_official'}</bdi></b>
                <small>{IG_FORMAT_LABEL[igFormat]}</small>
              </div>
              <div className="sb-ig-prev-m">
                {media.length ? (
                  <>
                    {media[0].kind === 'video' ? (
                      <video src={'/api/social-bots/media/' + media[0].token} muted playsInline />
                    ) : (
                      <img src={'/api/social-bots/media/' + media[0].token} alt={media[0].filename} />
                    )}
                    {media.length > 1 ? <span className="sb-ig-prev-count">۱ / {fa(media.length)}</span> : null}
                  </>
                ) : (
                  <span>پیش‌نمایش تصویر یا ویدیو اینجا نمایش داده می‌شود</span>
                )}
              </div>
              <div className="sb-ig-prev-cap">{text.trim() || 'پیش‌نمایش کپشن پست اینستاگرام…'}</div>
            </div>
          ) : null}
          {err ? <p className="sh-err" role="alert">{err}</p> : null}
        </div>
      ) : step === 2 ? (
        <div className="sh-stack">
          <Radio
            on={scheduleMode === 'now'}
            title="انتشار فوری"
            sub="بلافاصله پس از تأیید نهایی در کانال‌های انتخاب‌شده منتشر می‌شود."
            onClick={() => setScheduleMode('now')}
            testId="sbc-mode-now"
          />
          <Radio
            on={scheduleMode === 'scheduled'}
            title="انتشار زماندار"
            sub="تاریخ شمسی و ساعت دقیق (به وقت تهران) را تعیین کنید تا خودکار منتشر شود."
            onClick={() => setScheduleMode('scheduled')}
            testId="sbc-mode-scheduled"
          />
          {scheduleMode === 'scheduled' ? (
            <>
              <div className="sb-sched-grid" data-testid="sbc-sched-picker">
                <div className="sh-frow">
                  <span className="sh-lbl">تاریخ انتشار (شمسی)</span>
                  <PersianDatePicker
                    value={scheduleJalali}
                    onChange={setScheduleJalali}
                    minValue={todayTehranJalali()}
                    displayDigits
                    testId="sbc-sched-date"
                  />
                </div>
                <label className="sh-frow">
                  <span className="sh-lbl">ساعت (تهران)</span>
                  <select className="sb-sched-sel" value={scheduleHour} onChange={(e) => setScheduleHour(e.target.value)} data-testid="sbc-sched-hour">
                    {HOURS.map((h) => <option key={h} value={h}>{fa(h)}</option>)}
                  </select>
                </label>
                <label className="sh-frow">
                  <span className="sh-lbl">دقیقه</span>
                  <select className="sb-sched-sel" value={scheduleMinute} onChange={(e) => setScheduleMinute(e.target.value)} data-testid="sbc-sched-min">
                    {MINUTES.map((m) => <option key={m} value={m}>{fa(m)}</option>)}
                  </select>
                </label>
              </div>
              {scheduleJalali ? (
                <div className="sb-sched-summary" data-testid="sbc-sched-summary">
                  <CalendarClock size={16} aria-hidden="true" />
                  <span>زمان‌بندی انتشار: {fa(scheduleJalali)} · ساعت {fa(scheduleHour)}:{fa(scheduleMinute)} به وقت تهران</span>
                </div>
              ) : null}
            </>
          ) : null}
          {err ? <p className="sh-err" role="alert">{err}</p> : null}
        </div>
      ) : (
        <div className="sh-stack">
          {pv ? (
            <>
              <div className="sh-sumbox">
                <div className="sh-sumr">
                  <span className="sh-lbl">حالت انتشار</span>
                  <b>
                    {pv.scheduledAt
                      ? 'زماندار — ' + faFullSchedule(pv.scheduledAt) + ' (تهران)'
                      : 'انتشار فوری'}
                  </b>
                </div>
                <div className="sh-sumr">
                  <span className="sh-lbl">کانال‌های مقصد</span>
                  <b>{fa(pv.channels.length)} کانال</b>
                </div>
                {pv.igFormat ? (
                  <div className="sh-sumr">
                    <span className="sh-lbl">قالب اینستاگرام</span>
                    <b>{IG_FORMAT_LABEL[pv.igFormat]} ({fa(pv.media?.length ?? 0)} فایل)</b>
                  </div>
                ) : null}
              </div>
              {renderFinalPreviewCard(pv)}
              {pv.problems.length ? (
                <div className="sh-err" role="alert">
                  {pv.problems.map((x) => <div key={x}>{x}</div>)}
                </div>
              ) : null}
              {pv.ok ? (
                <CheckBox
                  on={sure}
                  onChange={setSure}
                  label={
                    scheduleMode === 'scheduled'
                      ? 'مطمئنم؛ این پست در زمان تعیین‌شده در ' + fa(ids.length) + ' کانال منتشر شود.'
                      : 'مطمئنم؛ همین محتوا در ' + fa(ids.length) + ' کانال منتشر شود.'
                  }
                  testId="sbc-sure"
                />
              ) : null}
            </>
          ) : null}
          {err ? <p className="sh-err" role="alert">{err}</p> : null}
        </div>
      )}
    </Wizard>
  );
}

function ChannelsTab({ isSuper, scheduleOn, whatsappOn = false, toast }: { isSuper: boolean; scheduleOn: boolean; whatsappOn?: boolean; toast: (t: string) => void }) {
  const qc = useQueryClient();
  const [deleting, setDeleting] = useState<SbChannel | null>(null);
  const q = useQuery<{ channels: SbChannel[] }>({ queryKey: ['sbc-channels'], queryFn: () => sbApi('/channels'), retry: false });
  const [add, setAdd] = useState(false);
  const [editing, setEditing] = useState<SbChannel | null>(null);
  const [waAdd, setWaAdd] = useState(false);
  const [checking, setChecking] = useState<number | null>(null);
  const check = async (id: number) => {
    setChecking(id);
    try {
      await sbApi('/channels/' + id + '/check', 'POST');
      await qc.invalidateQueries({ queryKey: ['sbc-channels'] });
      toast('وضعیت کانال بررسی شد.');
    } catch (e) {
      toast(errText(e));
    } finally {
      setChecking(null);
    }
  };
  const del = async (id: number) => {
    try {
      await sbApi('/channels/' + id, 'DELETE');
      await qc.invalidateQueries({ queryKey: ['sbc-channels'] });
      toast('کانال برداشته شد.');
    } catch (e) {
      toast(errText(e));
    }
  };
  const list = q.data?.channels ?? [];
  return (
    <>
      <div className="sh-sech">
        <div className="sh-sub">
          {scheduleOn
            ? (whatsappOn
              ? 'کانال‌های متنی (بله، تلگرام، روبیکا، ایتا)، کانال واتساپ و صفحات تصویری اینستاگرام'
              : 'کانال‌های متنی (بله، تلگرام، روبیکا، ایتا) و صفحات تصویری اینستاگرام')
            : (whatsappOn
              ? 'کانال‌هایی که ربات‌های ما در آن‌ها مدیر هستند، به‌همراه کانال واتساپ'
              : 'کانال‌هایی که ربات‌های ما در آن‌ها مدیر هستند و حق ارسال دارند')}
        </div>
        <span className="sh-sp" />
        {isSuper && whatsappOn ? (
          <button type="button" className="sh-btn sec sm sb-wa-connect-btn" onClick={() => setWaAdd(true)} data-testid="sbc-wa-add">
            <MessageCircle aria-hidden="true" />
            اتصال کانال واتساپ
          </button>
        ) : null}
        {isSuper ? (
          <button type="button" className="sh-btn pri sm" onClick={() => setAdd(true)} data-testid="sbc-ch-add">
            <Plus aria-hidden="true" />
            افزودن کانال
          </button>
        ) : null}
      </div>
      {!list.length ? (
        <div className="sh-empty sh-sub">هنوز کانالی ثبت نشده است.</div>
      ) : (
        <div className="sb-tbl">
          {list.map((c) => (
            <div key={c.id} className="sb-row" data-testid={'sbc-crow-' + c.id}>
              <PlatformDot p={c.platform} />
              <div className="sh-sp">
                <div className="sh-row" style={{ gap: 8, flexWrap: 'wrap' }}>
                  <b>{c.title}</b>
                  {c.platform === 'instagram' ? <span className="sb-ch-badge"><Camera size={12} aria-hidden="true" />کانال تصویری</span> : null}
                  {c.platform === 'whatsapp' ? <span className="sb-ch-badge sb-wa-badge"><MessageCircle size={12} aria-hidden="true" />کانال واتساپ</span> : null}
                </div>
                <div className="sh-sub">
                  {c.platformLabel} · <bdi dir="ltr">{c.chatRef}</bdi>
                  {c.platform === 'instagram' && c.igUserId ? <> · شناسه: <bdi dir="ltr">{fa(c.igUserId)}</bdi></> : null}
                  {c.platform === 'instagram' ? (c.hasToken ? ' · کلید ثبت شده' : ' · کلید ثبت نشده') : null}
                  {c.platform === 'whatsapp' && c.subscribers != null ? <> · {fa(c.subscribers)} دنبال‌کننده</> : null}
                </div>
              </div>
              <span className={'sh-chip ' + (!c.ready ? 'amber' : c.status === 'ok' ? 'ok' : c.status === 'err' ? 'bad' : '')}>
                {!c.ready ? (c.platform === 'instagram' ? 'کلید متصل نیست' : c.platform === 'whatsapp' ? 'اکانت واتساپ وصل نیست' : 'ربات وصل نیست') : c.status === 'ok' ? 'آماده' : c.status === 'err' ? (TARGET_ERR[c.lastError ?? ''] ?? 'خطا') : 'بررسی نشده'}
              </span>
              {isSuper ? (
                <>
                  {scheduleOn && c.platform === 'instagram' ? (
                    <button type="button" className="sh-btn ghost sm" onClick={() => setEditing(c)} data-testid={'sbc-cedit-' + c.id}>
                      <Edit3 size={14} aria-hidden="true" />
                      ویرایش
                    </button>
                  ) : null}
                  <button type="button" className="sh-btn ghost sm" disabled={checking === c.id} onClick={() => void check(c.id)} data-testid={'sbc-ccheck-' + c.id}>
                    <RefreshCw aria-hidden="true" />
                    بررسی
                  </button>
                  <button type="button" className="sh-ib" aria-label="حذف کانال" onClick={() => setDeleting(c)} data-testid={'sbc-cdel-' + c.id}>
                    <Trash2 aria-hidden="true" />
                  </button>
                </>
              ) : null}
            </div>
          ))}
        </div>
      )}
      {add ? (
        <AddChannelWizard
          scheduleOn={scheduleOn}
          onClose={() => setAdd(false)}
          onDone={() => {
            setAdd(false);
            void qc.invalidateQueries({ queryKey: ['sbc-channels'] });
            toast('کانال اضافه شد.');
          }}
        />
      ) : null}
      {waAdd ? (
        <WhatsAppChannelWizard
          onClose={() => setWaAdd(false)}
          onDone={() => {
            setWaAdd(false);
            void qc.invalidateQueries({ queryKey: ['sbc-channels'] });
            toast('کانال واتساپ اضافه شد.');
          }}
        />
      ) : null}
      {deleting ? (
        <ConfirmDanger
          title="حذف کانال"
          text={'کانال «' + deleting.title + '» از فهرست کانال‌های انتشار برداشته می‌شود و دیگر نمی‌توان در آن منتشر کرد. انتشارهای قبلی این کانال در تاریخچه باقی می‌مانند.'}
          confirmLabel="حذف کانال"
          testId="sbc-del-confirm"
          onClose={() => setDeleting(null)}
          onConfirm={async () => { const id = deleting.id; await del(id); setDeleting(null); }}
        />
      ) : null}
      {editing ? (
        <EditChannelWizard
          channel={editing}
          onClose={() => setEditing(null)}
          onDone={() => {
            setEditing(null);
            void qc.invalidateQueries({ queryKey: ['sbc-channels'] });
            toast('اطلاعات کانال ذخیره شد.');
          }}
        />
      ) : null}
    </>
  );
}

export function AddChannelWizard({ onClose, onDone, scheduleOn = false }: { onClose: () => void; onDone: () => void; scheduleOn?: boolean }) {
  const [step, setStep] = useState(0);
  const [p, setP] = useState<SbPlatformKey>('bale');
  const [title, setTitle] = useState('');
  const [ref, setRef] = useState('');
  const [igUserId, setIgUserId] = useState('');
  const [accessToken, setAccessToken] = useState('');
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  const opts: Array<{ k: SbPlatformKey; label: string; sub?: string }> = [
    ...(scheduleOn ? [{ k: 'instagram' as const, label: 'اینستاگرام', sub: 'کانال تصویری (پست، ریلز، آلبوم)' }] : []),
    { k: 'bale', label: 'بله' },
    { k: 'telegram', label: 'تلگرام' },
    { k: 'rubika', label: 'روبیکا' },
    { k: 'eitaa', label: 'ایتا' },
  ];
  const cur = opts.find((x) => x.k === p);
  const isIg = p === 'instagram';

  const save = async () => {
    setBusy(true);
    setErr('');
    try {
      await sbApi('/channels', 'POST', {
        platform: p,
        title,
        chatRef: ref,
        ...(isIg ? { igUserId, accessToken } : {}),
      });
      onDone();
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  };

  const step1Valid = title.trim().length > 0 && ref.trim().length > 0 && (!isIg || /^\d{5,30}$/.test(igUserId.trim()));
  const back = (
    <>
      <button type="button" className="sh-btn ghost" onClick={() => (step ? setStep(step - 1) : onClose())}>
        {step ? '→ قبلی' : 'انصراف'}
      </button>
      <span className="sh-sp" />
    </>
  );

  return (
    <Wizard
      title="افزودن کانال"
      steps={['شبکه', 'مشخصات کانال', 'تأیید']}
      cur={step}
      onClose={onClose}
      short
      testId="sbc-addch"
      foot={
        step < 2 ? (
          <>
            {back}
            <button type="button" className="sh-btn pri" disabled={step === 1 && !step1Valid} onClick={() => setStep(step + 1)}>
              ادامه ←
            </button>
          </>
        ) : (
          <>
            {back}
            <button type="button" className="sh-btn pri" disabled={busy} onClick={() => void save()} data-testid="sbc-addch-save">
              افزودن کانال
            </button>
          </>
        )
      }
    >
      {step === 0 ? (
        <div className="sh-stack">
          {opts.map((o) => (
            <Radio
              key={o.k}
              on={p === o.k}
              title={o.label}
              sub={o.sub}
              right={<PlatformDot p={o.k} size={24} />}
              onClick={() => setP(o.k)}
              testId={'sbc-addch-p-' + o.k}
            />
          ))}
        </div>
      ) : step === 1 ? (
        <div className="sh-stack">
          <label className="sh-frow">
            <span className="sh-lbl">نام کانال</span>
            <div className="sh-fld">
              <input value={title} maxLength={60} onChange={(e) => setTitle(e.target.value)} placeholder={isIg ? 'صفحه رسمی نفیس وام' : 'کانال نفیس وام'} />
            </div>
          </label>
          <label className="sh-frow">
            <span className="sh-lbl">{isIg ? 'آیدی صفحه در اینستاگرام' : 'آیدی کانال در ' + (cur?.label ?? '')}</span>
            <div className="sh-fld">
              <input dir="ltr" value={ref} maxLength={64} onChange={(e) => setRef(e.target.value)} placeholder={isIg ? '@nafisvam_official' : p === 'rubika' ? 'c0XXXX (شناسهٔ کانال)' : '@nafisvam'} />
            </div>
          </label>
          {isIg ? (
            <>
              <label className="sh-frow">
                <span className="sh-lbl">شناسهٔ عددی حساب کسب‌وکار اینستاگرام</span>
                <div className="sh-fld">
                  <input dir="ltr" inputMode="numeric" value={igUserId} maxLength={30} onChange={(e) => setIgUserId(asciiDigitsOnly(e.target.value))} placeholder="۱۷۸۴۱۴۰۰۰۰۸۴۶۰۰۵۶" />
                </div>
              </label>
              <label className="sh-frow">
                <span className="sh-lbl">کلید دسترسی اینستاگرام (محرمانه)</span>
                <div className="sh-fld">
                  <input dir="ltr" type="password" autoComplete="new-password" value={accessToken} onChange={(e) => setAccessToken(e.target.value)} placeholder="کلید دسترسی با مجوز انتشار محتوا" />
                </div>
              </label>
              <p className="sh-sub" style={{ margin: 0 }}>کلید دسترسی به‌صورت رمزنگاری‌شده ذخیره می‌شود و پس از ثبت هرگز نمایش داده نمی‌شود.</p>
            </>
          ) : (
            <p className="sh-sub" style={{ margin: 0 }}>
              <Ltr text={p === 'eitaa' ? 'کانال باید در پنل ایتایار ثبت شده باشد و ایتایار مدیر آن باشد.' : 'ربات ' + (cur?.label ?? '') + ' را مدیر این کانال کنید و اجازهٔ ارسال پیام را روشن کنید.'} />
            </p>
          )}
        </div>
      ) : (
        <div className="sh-stack">
          <div className="sh-sumbox">
            <div className="sh-sumr"><span className="sh-lbl">شبکه</span><b>{cur?.label}</b></div>
            <div className="sh-sumr"><span className="sh-lbl">نام</span><b>{title}</b></div>
            <div className="sh-sumr"><span className="sh-lbl">آیدی</span><bdi dir="ltr">{ref}</bdi></div>
            {isIg ? <div className="sh-sumr"><span className="sh-lbl">شناسهٔ حساب کسب‌وکار</span><bdi dir="ltr">{fa(igUserId)}</bdi></div> : null}
            {isIg ? <div className="sh-sumr"><span className="sh-lbl">کلید دسترسی</span><b>{accessToken ? 'وارد شده (محرمانه)' : 'استفاده از کلید پیش‌فرض اینستاگرام'}</b></div> : null}
          </div>
          {err ? <p className="sh-err" role="alert">{err}</p> : null}
        </div>
      )}
    </Wizard>
  );
}

function EditChannelWizard({ channel, onClose, onDone }: { channel: SbChannel; onClose: () => void; onDone: () => void }) {
  const [title, setTitle] = useState(channel.title);
  const [ref, setRef] = useState(channel.chatRef);
  const [igUserId, setIgUserId] = useState(channel.igUserId ?? '');
  const [accessToken, setAccessToken] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');

  const save = async () => {
    setBusy(true);
    setErr('');
    try {
      await sbApi('/channels/' + channel.id, 'PATCH', {
        title,
        chatRef: ref,
        igUserId,
        ...(accessToken.trim() ? { accessToken: accessToken.trim() } : {}),
      });
      onDone();
    } catch (e) {
      setErr(errText(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <Wizard
      title="ویرایش کانال اینستاگرام"
      short
      onClose={onClose}
      testId="sbc-editch"
      foot={
        <>
          <button type="button" className="sh-btn ghost" onClick={onClose}>انصراف</button>
          <span className="sh-sp" />
          <button type="button" className="sh-btn pri" disabled={!title.trim() || !ref.trim() || !/^\d{5,30}$/.test(igUserId.trim()) || busy} onClick={() => void save()} data-testid="sbc-editch-save">
            ذخیرهٔ تغییرات
          </button>
        </>
      }
    >
      <div className="sh-stack">
        <label className="sh-frow"><span className="sh-lbl">نام کانال</span><div className="sh-fld"><input value={title} maxLength={60} onChange={(e) => setTitle(e.target.value)} /></div></label>
        <label className="sh-frow"><span className="sh-lbl">آیدی صفحه</span><div className="sh-fld"><input dir="ltr" value={ref} maxLength={64} onChange={(e) => setRef(e.target.value)} /></div></label>
        <label className="sh-frow"><span className="sh-lbl">شناسهٔ حساب کسب‌وکار</span><div className="sh-fld"><input dir="ltr" inputMode="numeric" value={igUserId} maxLength={30} onChange={(e) => setIgUserId(asciiDigitsOnly(e.target.value))} /></div></label>
        <label className="sh-frow"><span className="sh-lbl">کلید دسترسی جدید (در صورت تغییر)</span><div className="sh-fld"><input dir="ltr" type="password" autoComplete="new-password" value={accessToken} onChange={(e) => setAccessToken(e.target.value)} placeholder="خالی بگذارید تا کلید فعلی حفظ شود" /></div></label>
        {err ? <p className="sh-err" role="alert">{err}</p> : null}
      </div>
    </Wizard>
  );
}

function VarsTab({ toast }: { toast: (t: string) => void }) {
  const qc = useQueryClient();
  const q = useQuery<{ vars: SbVar[]; footers: SbFooter[]; canEdit: boolean }>({ queryKey: ['sbc-vars'], queryFn: () => sbApi('/vars'), retry: false });
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [fw, setFw] = useState<SbFooter | 'new' | null>(null);
  if (!q.data) return <p className="sh-sub">در حال دریافت…</p>;
  const { vars, footers, canEdit } = q.data;
  const dirty = Object.keys(draft).length > 0;
  const save = async () => {
    try {
      await sbApi('/vars', 'PUT', { vars: Object.entries(draft).map(([key, value]) => ({ key, value })) });
      setDraft({});
      await qc.invalidateQueries({ queryKey: ['sbc-vars'] });
      toast('متغیرها ذخیره شد.');
    } catch (e) {
      toast(errText(e));
    }
  };
  const fill = async () => {
    try {
      await sbApi('/vars/autofill', 'POST');
      await qc.invalidateQueries({ queryKey: ['sbc-vars'] });
      toast('آیدی ربات‌های وصل پر شد.');
    } catch (e) {
      toast(errText(e));
    }
  };
  return (
    <>
      <div className="sh-sech">
        <div>
          <h2 className="sh-h2">متغیرها</h2>
          <div className="sh-sub">در متن و پانویس به‌جای تایپ آیدی‌ها از این‌ها استفاده می‌شود</div>
        </div>
        <span className="sh-sp" />
        {canEdit ? (
          <>
            <button type="button" className="sh-btn ghost sm" onClick={() => void fill()} data-testid="sbc-vars-fill">
              <Wand2 aria-hidden="true" />
              پر کردن از ربات‌های وصل
            </button>
            <button type="button" className="sh-btn pri sm" disabled={!dirty} onClick={() => void save()} data-testid="sbc-vars-save">
              ذخیرهٔ تغییرات
            </button>
          </>
        ) : (
          <span className="sh-chip">فقط مشاهده</span>
        )}
      </div>
      <div>
        {vars.map((v) => (
          <div key={v.key} className="sb-vrow">
            <span>
              <b>{v.label}</b>
              <br />
              <code><bdi dir="ltr">{'{{' + v.key + '}}'}</bdi></code>
            </span>
            <div className="sh-fld">
              <input dir="auto" disabled={!canEdit} value={draft[v.key] ?? v.value} placeholder="خالی" onChange={(e) => setDraft({ ...draft, [v.key]: e.target.value })} data-testid={'sbc-varv-' + v.key} />
            </div>
          </div>
        ))}
      </div>
      <div className="sh-sech" style={{ marginTop: 28 }}>
        <div>
          <h2 className="sh-h2">پانویس‌های آماده</h2>
          <div className="sh-sub">زیر هر انتشار می‌آید؛ مثلاً معرفی پیام‌رسان‌های ما</div>
        </div>
        <span className="sh-sp" />
        {canEdit ? (
          <button type="button" className="sh-btn pri sm" onClick={() => setFw('new')} data-testid="sbc-footer-add">
            <Plus aria-hidden="true" />
            پانویس تازه
          </button>
        ) : null}
      </div>
      {!footers.length ? (
        <div className="sh-empty sh-sub">هنوز پانویسی نیست.</div>
      ) : (
        <div className="sb-tbl">
          {footers.map((f) => (
            <article key={f.id} className="sb-post">
              <div className="sh-row">
                <b className="sh-sp">{f.title}</b>
                {canEdit ? <button type="button" className="sh-btn ghost sm" onClick={() => setFw(f)}>ویرایش</button> : null}
              </div>
              <div className="b"><LtrLines text={f.body} /></div>
            </article>
          ))}
        </div>
      )}
      {fw ? (
        <FooterWizard
          footer={fw === 'new' ? null : fw}
          vars={vars}
          onClose={() => setFw(null)}
          onDone={() => {
            setFw(null);
            void qc.invalidateQueries({ queryKey: ['sbc-vars'] });
            toast('پانویس ذخیره شد.');
          }}
        />
      ) : null}
    </>
  );
}

export function FooterWizard({ footer, vars, onClose, onDone }: { footer: SbFooter | null; vars: SbVar[]; onClose: () => void; onDone: () => void }) {
  const [title, setTitle] = useState(footer?.title ?? '');
  const [body, setBody] = useState(footer?.body ?? '');
  const [err, setErr] = useState('');
  const ta = useRef<HTMLTextAreaElement>(null);
  const save = async () => {
    setErr('');
    try {
      await sbApi(footer ? '/footers/' + footer.id : '/footers', footer ? 'PATCH' : 'POST', { title, body });
      onDone();
    } catch (e) {
      setErr(errText(e));
    }
  };
  const rendered = body.replace(/\{\{\s*([a-z0-9_]+)\s*\}\}/g, (_m, k: string) => vars.find((v) => v.key === k)?.value || '«' + (vars.find((v) => v.key === k)?.label ?? k) + '»');
  return (
    <Wizard
      title={footer ? 'ویرایش پانویس' : 'پانویس تازه'}
      onClose={onClose}
      testId="sbc-footer"
      foot={
        <>
          <button type="button" className="sh-btn pri" disabled={!title.trim() || !body.trim()} onClick={() => void save()} data-testid="sbc-footer-save">ذخیره</button>
          {footer ? <button type="button" className="sh-btn ghost" onClick={async () => { try { await sbApi('/footers/' + footer.id, 'DELETE'); onDone(); } catch (e) { setErr(errText(e)); } }}>بایگانی</button> : null}
          <button type="button" className="sh-btn ghost" onClick={onClose}>انصراف</button>
        </>
      }
    >
      <div className="sh-stack">
        <label className="sh-frow"><span className="sh-lbl">عنوان</span><div className="sh-fld"><input value={title} maxLength={60} onChange={(e) => setTitle(e.target.value)} placeholder="پیام‌رسان‌های ما" /></div></label>
        <label className="sh-frow"><span className="sh-lbl">متن پانویس</span><textarea ref={ta} className="sh-ta" rows={4} value={body} onChange={(e) => setBody(e.target.value)} data-testid="sbc-footer-body" /></label>
        <VarPicker vars={vars} onPick={(k) => insertAt(ta.current, k, setBody, body)} />
        {body ? <><span className="sh-lbl">پیش‌نمایش</span><div className="sb-prev"><LtrLines text={rendered} /></div></> : null}
        {err ? <p className="sh-err" role="alert">{err}</p> : null}
      </div>
    </Wizard>
  );
}

function AccessTab({ toast }: { toast: (t: string) => void }) {
  const q = useQuery<{ users: SbGrantRow[] }>({ queryKey: ['sbc-grants'], queryFn: () => sbApi('/grants'), retry: false });
  const [rows, setRows] = useState<SbGrantRow[] | null>(null);
  const list = rows ?? q.data?.users ?? [];
  const set = (id: number, k: 'canPost' | 'canVars', v: boolean) => setRows(list.map((r) => (r.id === id ? { ...r, [k]: v } : r)));
  const save = async () => {
    try {
      const r = await sbApi<{ users: SbGrantRow[] }>('/grants', 'PUT', { users: list });
      setRows(r.users);
      toast('دسترسی‌ها ذخیره شد.');
    } catch (e) {
      toast(errText(e));
    }
  };
  const cell = (r: SbGrantRow, k: 'canPost' | 'canVars', label: string) => {
    const locked = k === 'canPost' ? !!r.alwaysPost : !!r.alwaysVars;
    const on = locked || r[k];
    return (
      <label className={'sb-gc' + (locked ? ' locked' : '')} title={locked ? 'همیشه دسترسی دارد' : undefined}>
        <input type="checkbox" checked={on} disabled={locked} aria-label={r.name + ' — ' + label + (locked ? ' (همیشه دسترسی دارد)' : '')} onChange={(e) => set(r.id, k, e.target.checked)} data-testid={'sbc-g-' + (k === 'canPost' ? 'post' : 'vars') + '-' + r.id} />
        {locked ? (
          <span className="sb-lock" aria-hidden="true" title="همیشه دسترسی دارد">
            <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
              <rect x="5" y="11" width="14" height="9" rx="2.5" />
              <path d="M8 11V8a4 4 0 0 1 8 0v3" />
            </svg>
          </span>
        ) : null}
      </label>
    );
  };
  return (
    <>
      <div className="sh-sech">
        <div>
          <h2 className="sh-h2">دسترسی‌ها</h2>
          <div className="sh-sub">مدیر سیستم، مدیر فروش و هرکس «همهٔ گفتگوها» را می‌بیند همیشه می‌تواند منتشر کند</div>
        </div>
        <span className="sh-sp" />
        <button type="button" className="sh-btn pri sm" disabled={!rows} onClick={() => void save()} data-testid="sbc-grants-save">ذخیرهٔ تغییرات</button>
      </div>
      <div className="sb-gr" style={{ fontWeight: 700 }}><span>کاربر</span><span>انتشار در کانال</span><span>تغییر متغیرها</span></div>
      {list.map((r) => (
        <div key={r.id} className="sb-gr">
          <span>
            {r.name}
            {r.alwaysPost || r.alwaysVars ? <span className="sb-role">({r.role === 'sales_manager' ? 'مدیر فروش' : r.role === 'admin' ? 'مدیر سامانه' : r.role})</span> : null}
          </span>
          {cell(r, 'canPost', 'انتشار در کانال')}
          {cell(r, 'canVars', 'تغییر متغیرها')}
        </div>
      ))}
    </>
  );
}

/** t1154 r2 (Armita, 12): {{key}} tokens typed/inserted in the text are shown as Persian chips («آیدی ربات بله»). The real textarea keeps the raw text;
 *  a mirrored layer behind it draws the same text with chips, and the textarea text itself is transparent (caret stays visible). */
function TokenArea({ taRef, value, onChange, vars, placeholder, testId }: { taRef: React.RefObject<HTMLTextAreaElement | null>; value: string; onChange: (v: string) => void; vars: SbVar[]; placeholder: string; testId: string }) {
  const mirror = useRef<HTMLDivElement>(null);
  const parts = value.split(/(\{\{\s*[a-z0-9_]+\s*\}\})/g);
  const sync = () => {
    if (mirror.current && taRef.current) {
      mirror.current.scrollTop = taRef.current.scrollTop;
      mirror.current.scrollLeft = taRef.current.scrollLeft;
    }
  };
  return (
    <div className="sb-tok">
      <div className="sh-ta sb-tok-m" aria-hidden="true" ref={mirror}>
        {parts.map((p, i) => {
          const m = /^\{\{\s*([a-z0-9_]+)\s*\}\}$/.exec(p);
          if (!m) return <Fragment key={i}>{p}</Fragment>;
          const v = vars.find((x) => x.key === m[1]);
          return <span key={i} className={'sb-tokc' + (v ? '' : ' bad')}>{v?.label ?? m[1]}</span>;
        })}
        {value.endsWith('\n') ? '\n' : null}
      </div>
      <textarea ref={taRef} className="sh-ta sb-tok-t" rows={8} value={value} onChange={(e) => onChange(e.target.value)} onScroll={sync} placeholder={placeholder} data-testid={testId} spellCheck={false} />
    </div>
  );
}


/* ---------------- Instagram Post Insights Tab (flag.social_channels_insights_v1) ---------------- */
const INSIGHTS_DAYS_OPTS: Array<[IgInsightsDays, string]> = [
  ['7', '۷ روز اخیر'],
  ['30', '۳۰ روز اخیر'],
  ['90', '۹۰ روز اخیر'],
  ['all', 'همه'],
];

const INSIGHTS_SORT_OPTS: Array<[IgInsightsSort, string]> = [
  ['recent', 'جدیدترین'],
  ['views', 'بیشترین بازدید'],
  ['reach', 'بیشترین دسترسی'],
  ['interactions', 'بیشترین تعامل'],
];

function InsightThumb({ url, mediaType }: { url: string | null; mediaType: IgInsightPost['mediaType'] }) {
  const [broken, setBroken] = useState(false);
  if (url && !broken) {
    return (
      <div className="sb-ins-thumb">
        <img src={url} alt="" loading="lazy" onError={() => setBroken(true)} />
      </div>
    );
  }
  return (
    <div className="sb-ins-thumb sb-ins-thumb-ph" aria-hidden="true">
      {mediaType === 'REELS' || mediaType === 'VIDEO' ? (
        <Film size={28} strokeWidth={1.8} />
      ) : mediaType === 'CAROUSEL_ALBUM' ? (
        <Images size={28} strokeWidth={1.8} />
      ) : (
        <Camera size={28} strokeWidth={1.8} />
      )}
    </div>
  );
}

function InstagramInsightsTab({ toast }: { toast: (t: string) => void }) {
  const qc = useQueryClient();
  const [channelId, setChannelId] = useState<number | ''>('');
  const [days, setDays] = useState<IgInsightsDays>('30');
  const [sort, setSort] = useState<IgInsightsSort>('recent');
  const [syncingAll, setSyncingAll] = useState(false);
  const [syncingPostId, setSyncingPostId] = useState<string | null>(null);
  const [permissionBanner, setPermissionBanner] = useState<string | null>(null);

  const qs = useMemo(() => {
    const p = new URLSearchParams();
    if (channelId) p.set('channel_id', String(channelId));
    p.set('days', days);
    p.set('sort', sort);
    return p.toString();
  }, [channelId, days, sort]);

  const q = useQuery<IgInsightsSummaryResponse>({
    queryKey: ['sbc-insights', channelId, days, sort],
    queryFn: () => sbApi<IgInsightsSummaryResponse>('/insights?' + qs),
    retry: false,
  });

  const data = q.data;
  const channels = data?.channels ?? [];
  const posts = data?.posts ?? [];
  const summary = data?.summary;

  const syncAll = async () => {
    if (syncingAll) return;
    setSyncingAll(true);
    setPermissionBanner(null);
    try {
      const res = await sbApi<IgInsightsSyncResponse>('/insights/sync', 'POST', channelId ? { channel_id: channelId } : {});
      if (res.permissionError) {
        setPermissionBanner(res.permissionError);
      } else {
        const count = res.syncedCount ?? 0;
        toast(count > 0 ? 'آمار ' + faNum(count) + ' پست اینستاگرام به‌روزرسانی شد.' : 'همگام‌سازی آمار انجام شد.');
      }
      await qc.invalidateQueries({ queryKey: ['sbc-insights'] });
    } catch (e) {
      const msg = errText(e);
      if (msg.includes('instagram_manage_insights')) {
        setPermissionBanner(msg);
      } else {
        toast(msg);
      }
    } finally {
      setSyncingAll(false);
    }
  };

  const syncSingle = async (post: IgInsightPost) => {
    if (syncingPostId) return;
    setSyncingPostId(post.igMediaId);
    setPermissionBanner(null);
    try {
      const res = await sbApi<IgInsightsSyncResponse>('/insights/sync', 'POST', {
        channel_id: post.channelId,
        ig_media_id: post.igMediaId,
      });
      if (res.permissionError) {
        setPermissionBanner(res.permissionError);
      } else {
        toast('آمار پست به‌روزرسانی شد.');
      }
      await qc.invalidateQueries({ queryKey: ['sbc-insights'] });
    } catch (e) {
      const msg = errText(e);
      if (msg.includes('instagram_manage_insights')) {
        setPermissionBanner(msg);
      } else {
        toast(msg);
      }
    } finally {
      setSyncingPostId(null);
    }
  };

  return (
    <div className="sb-ins-wrap" data-testid="sbc-insights-tab">
      <div className="sb-ins-head">
        <div className="sb-ins-head-top">
          <div className="sb-ins-title-group">
            <p className="sh-sub" style={{ margin: 0 }}>
              عملکرد و تعامل پست‌ها و ریلزهای منتشرشده در اینستاگرام
            </p>
            {data?.lastSyncedAt ? (
              <p className="sb-ins-synced-at">
                {'آخرین به‌روزرسانی: '}
                {faFullSchedule(data.lastSyncedAt)} (تهران)
              </p>
            ) : null}
          </div>
          <button
            type="button"
            className="sh-btn pri sb-ins-sync-btn"
            onClick={syncAll}
            disabled={syncingAll || channels.length === 0}
            data-testid="sbc-insights-sync-all"
          >
            <RefreshCw size={16} className={syncingAll ? 'sb-spin' : undefined} />
            {syncingAll ? 'در حال به‌روزرسانی...' : 'به‌روزرسانی آمار'}
          </button>
        </div>

        <div className="sb-ins-controls">
          <div className="sb-ins-chips" role="group" aria-label="بازه زمانی">
            {INSIGHTS_DAYS_OPTS.map(([val, label]) => (
              <button
                key={val}
                type="button"
                className={'sb-ins-chip' + (days === val ? ' on' : '')}
                onClick={() => setDays(val)}
                data-testid={'sbc-ins-days-' + val}
              >
                {label}
              </button>
            ))}
          </div>

          <div className="sb-ins-selects">
            {channels.length > 1 ? (
              <select
                className="sh-in sb-sched-sel sb-ins-sel"
                value={channelId}
                onChange={(e) => setChannelId(e.target.value ? Number(e.target.value) : '')}
                aria-label="انتخاب کانال اینستاگرام"
                data-testid="sbc-ins-channel-select"
              >
                <option value="">همهٔ کانال‌های اینستاگرام ({faNum(channels.length)})</option>
                {channels.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.title} ({c.chatRef})
                  </option>
                ))}
              </select>
            ) : channels.length === 1 ? (
              <span className="sb-ins-ch-pill">
                <PlatformDot p="instagram" size={20} />
                <span>{channels[0].title}</span>
                <span className="sb-ins-ch-ref"><Ltr text={channels[0].chatRef} /></span>
              </span>
            ) : null}

            <select
              className="sh-in sb-sched-sel sb-ins-sel"
              value={sort}
              onChange={(e) => setSort(e.target.value as IgInsightsSort)}
              aria-label="مرتب‌سازی"
              data-testid="sbc-ins-sort-select"
            >
              {INSIGHTS_SORT_OPTS.map(([val, label]) => (
                <option key={val} value={val}>
                  {label}
                </option>
              ))}
            </select>
          </div>
        </div>
      </div>

      {permissionBanner ? (
        <div className="sb-ins-banner" role="alert" data-testid="sbc-ins-permission-banner">
          <AlertTriangle size={20} className="sb-ins-banner-ic" />
          <div className="sb-ins-banner-body">
            <strong>نیاز به تأیید مجوز آمار در متا</strong>
            <p>
              {permissionBanner.split('instagram_manage_insights').map((part, idx, arr) => (
                <Fragment key={idx}>
                  {part}
                  {idx < arr.length - 1 ? <bdi dir="ltr">instagram_manage_insights</bdi> : null}
                </Fragment>
              ))}
            </p>
          </div>
        </div>
      ) : null}

      {q.isLoading ? (
        <div className="sb-ins-loading">در حال بارگذاری آمار اینستاگرام...</div>
      ) : q.isError ? (
        <div className="sb-ins-empty" data-testid="sbc-ins-error">
          <AlertTriangle size={32} />
          <h3>خطا در دریافت آمار</h3>
          <p>{errText(q.error)}</p>
        </div>
      ) : channels.length === 0 ? (
        <div className="sb-ins-empty" data-testid="sbc-ins-empty-no-channel">
          <div className="sb-ins-empty-ic">
            <Camera size={28} />
          </div>
          <h3>هنوز کانال اینستاگرامی متصل نشده است</h3>
          <p>
            برای مشاهدهٔ بازدید، دسترسی و تعامل پست‌ها، ابتدا حساب حرفه‌ای اینستاگرام خود را در تب «کانال‌ها» ثبت و متصل کنید.
          </p>
        </div>
      ) : posts.length === 0 ? (
        <div className="sb-ins-empty" data-testid="sbc-ins-empty-no-posts">
          <div className="sb-ins-empty-ic">
            <BarChart3 size={28} />
          </div>
          <h3>هنوز آماری برای این بازه ثبت نشده است</h3>
          <p>
            با زدن دکمهٔ زیر، آخرین پست‌ها و ریلزهای حساب اینستاگرام همراه با بازدید، دسترسی و تعامل‌ها دریافت می‌شود.
          </p>
          <button
            type="button"
            className="sh-btn pri sb-ins-sync-btn"
            onClick={syncAll}
            disabled={syncingAll}
            data-testid="sbc-ins-empty-sync-btn"
          >
            <RefreshCw size={16} className={syncingAll ? 'sb-spin' : undefined} />
            {syncingAll ? 'در حال دریافت آمار...' : 'دریافت آمار از اینستاگرام'}
          </button>
        </div>
      ) : (
        <>
          <div className="sb-ins-kpis" data-testid="sbc-ins-kpis">
            <div className="sb-ins-kpi">
              <div className="sb-ins-kpi-head">
                <span>بازدید کل</span>
                <span className="sb-ins-kpi-ic navy"><Eye size={16} /></span>
              </div>
              <strong className="sb-ins-kpi-val">{faNum(summary?.views)}</strong>
              <span className="sb-ins-kpi-sub">در {faNum(summary?.postCount)} پست منتشرشده</span>
            </div>

            <div className="sb-ins-kpi">
              <div className="sb-ins-kpi-head">
                <span>دسترسی یکتا</span>
                <span className="sb-ins-kpi-ic navy"><Users size={16} /></span>
              </div>
              <strong className="sb-ins-kpi-val">{faNum(summary?.reach)}</strong>
              <span className="sb-ins-kpi-sub">حساب‌های یکتای بازدیدکننده</span>
            </div>

            <div className="sb-ins-kpi">
              <div className="sb-ins-kpi-head">
                <span>مجموع تعامل‌ها</span>
                <span className="sb-ins-kpi-ic navy"><Heart size={16} /></span>
              </div>
              <strong className="sb-ins-kpi-val">{faNum(summary?.totalInteractions)}</strong>
              <span className="sb-ins-kpi-sub">
                {faNum(summary?.likes)} لایک · {faNum(summary?.comments)} کامنت · {faNum(summary?.saves)} ذخیره · {faNum(summary?.shares)} اشتراک
              </span>
            </div>

            <div className="sb-ins-kpi gold">
              <div className="sb-ins-kpi-head">
                <span>نرخ تعامل</span>
                <span className="sb-ins-kpi-ic gold"><TrendingUp size={16} /></span>
              </div>
              <strong className="sb-ins-kpi-val"><bdi dir="ltr">{faPercent(summary?.engagementRate)}</bdi></strong>
              <span className="sb-ins-kpi-sub">نسبت کل تعامل به دسترسی یکتا</span>
            </div>
          </div>

          <div className="sb-ins-list" data-testid="sbc-ins-list">
            {posts.map((p) => {
              const isRefreshing = syncingPostId === p.igMediaId;
              const isReel = p.mediaType === 'REELS';
              const hasWatchTime = isReel && (p.avgWatchTimeMs != null || p.totalWatchTimeMs != null);
              return (
                <article key={p.channelId + ':' + p.igMediaId} className="sb-ins-card" data-testid={'sbc-ins-post-' + p.igMediaId}>
                  <InsightThumb url={p.thumbnailUrl} mediaType={p.mediaType} />
                  <div className="sb-ins-card-body">
                    <div className="sb-ins-card-top">
                      <div className="sb-ins-badges">
                        <span className={'sb-ins-type-badge ' + p.mediaType.toLowerCase()}>
                          {IG_MEDIA_TYPE_LABEL[p.mediaType] ?? 'پست تصویری'}
                        </span>
                        {p.postId != null ? (
                          <span className="sb-ins-crm-badge">منتشرشده از سامانه</span>
                        ) : null}
                        {p.channelTitle ? (
                          <span className="sb-ins-ch-tag">
                            {p.channelTitle}
                            {p.channelRef ? <> · <Ltr text={p.channelRef} /></> : null}
                          </span>
                        ) : null}
                      </div>
                      {p.publishedAt ? (
                        <time className="sb-ins-date" dateTime={p.publishedAt}>
                          {faFullSchedule(p.publishedAt)} (تهران)
                        </time>
                      ) : null}
                    </div>

                    <p className="sb-ins-caption">
                      {p.caption ? p.caption : 'بدون کپشن'}
                    </p>

                    <div className="sb-ins-metrics">
                      <div className="sb-ins-metric">
                        <span className="sb-ins-m-lbl"><Eye size={13} /> بازدید</span>
                        <strong>{faNum(p.views)}</strong>
                      </div>
                      <div className="sb-ins-metric">
                        <span className="sb-ins-m-lbl"><Users size={13} /> دسترسی</span>
                        <strong>{faNum(p.reach)}</strong>
                      </div>
                      <div className="sb-ins-metric">
                        <span className="sb-ins-m-lbl"><Heart size={13} /> لایک</span>
                        <strong>{faNum(p.likes)}</strong>
                      </div>
                      <div className="sb-ins-metric">
                        <span className="sb-ins-m-lbl"><MessageCircle size={13} /> کامنت</span>
                        <strong>{faNum(p.comments)}</strong>
                      </div>
                      <div className="sb-ins-metric">
                        <span className="sb-ins-m-lbl"><Bookmark size={13} /> ذخیره</span>
                        <strong>{faNum(p.saves)}</strong>
                      </div>
                      <div className="sb-ins-metric">
                        <span className="sb-ins-m-lbl"><Share2 size={13} /> اشتراک</span>
                        <strong>{faNum(p.shares)}</strong>
                      </div>
                    </div>

                    {hasWatchTime ? (
                      <div className="sb-ins-reel-watch">
                        <span>
                          <Clock size={13} /> میانگین زمان تماشا: <strong>{faDuration(p.avgWatchTimeMs)}</strong>
                        </span>
                        <span>
                          <Film size={13} /> مجموع زمان پخش: <strong>{faDuration(p.totalWatchTimeMs)}</strong>
                        </span>
                      </div>
                    ) : null}

                    <div className="sb-ins-card-foot">
                      <span className="sb-ins-eng-pill">
                        نرخ تعامل: <strong><bdi dir="ltr">{faPercent(p.engagementRate)}</bdi></strong>
                      </span>
                      <div className="sb-ins-actions">
                        {p.permalink ? (
                          <a
                            href={p.permalink}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="sh-btn sb-ins-act-btn"
                          >
                            <ExternalLink size={14} />
                            مشاهده در اینستاگرام
                          </a>
                        ) : null}
                        <button
                          type="button"
                          className="sh-btn sb-ins-act-btn"
                          onClick={() => syncSingle(p)}
                          disabled={isRefreshing || syncingAll}
                          data-testid={'sbc-ins-refresh-' + p.igMediaId}
                        >
                          <RefreshCw size={14} className={isRefreshing ? 'sb-spin' : undefined} />
                          {isRefreshing ? 'در حال به‌روزرسانی...' : 'به‌روزرسانی'}
                        </button>
                      </div>
                    </div>
                  </div>
                </article>
              );
            })}
          </div>
        </>
      )}
    </div>
  );
}
