import { ReminderMustHost } from '@/features/reminder-must/ReminderMust';
import { pageKey } from '@/lib/page-key';
import { VcHeaderBadge } from '@/features/voip-call/VoipCall';
import { VoipAnywhereFirstFormHost } from '@/features/voip-call/VoipAnywhere';
import { useRmConfig } from '@/features/reminder-must/api';
import { CustomerName } from '@/components/customer/CustomerName';
import { Activity, Moon, Lock, AudioLines, BarChart3, Bot, Banknote, Bell, BellRing, ChevronDown, ClipboardList, Contact, FileSignature, Filter, HandCoins, Headset, Landmark, Layers, LayoutDashboard, Link2, LifeBuoy, LogOut, Menu, MessageCircle, MoreHorizontal, Sparkles, MessagesSquare, MessageSquare, Pencil, Phone, PhoneCall, PhoneIncoming, PieChart, Radar, Receipt, Rocket, Save, Send, Settings, ShieldAlert, ShieldCheck, ShoppingBag, SlidersHorizontal, Smartphone, Store, UserCog, UserPlus, UsersRound, Wallet, Building2, Coins, Instagram, Calculator, X, ListChecks, Share2, Search, Bug, Megaphone, MessageSquareText, Fingerprint, MonitorPlay, FileSpreadsheet, type LucideIcon } from 'lucide-react';
import { UserAvatar, AvatarPicker } from '@/components/UserAvatar';
import { useHealthCheck, getHealthCheckQueryKey, useGetAuthSession, useLogout, useUpdateAuthProfile, useListReminders, useAcknowledgeReminder, getListRemindersQueryKey, getGetAuthSessionQueryKey, type CrmUser, type Reminder } from '@workspace/api-client-react';
import { Link, useLocation } from 'wouter';
import { useQueryClient } from '@tanstack/react-query';
import { useQuery } from '@tanstack/react-query';
import { usePresence } from '@/chat/Presence';
import { fetchStaffUnread, staffChatPresence } from '@/chat/StaffChatPage';
import { useTeamInbox } from '@/internal-chat/hooks';
import { FloatingChat } from '@/chat/FloatingChat';
import { AssistantDock } from '@/features/assistant/AssistantDock';
import { usePaOn } from '@/features/plan-advisor/api';
import { useSegmentsMe } from '@/features/customer-segments/api';
import { useBroadcastMe } from '@/features/bale-broadcast/api';
import { useBulkSmsMe } from '@/features/admin-bulk-sms/api';
import { PlanAdvisorHost } from '@/features/plan-advisor/PlanAdvisorHost';
import { usePlanAdvisorOptional } from '@/features/plan-advisor/PlanAdvisorContext';
import { pa390DockTabs } from '@/features/plan-advisor/dock-tabs';
import { useBwsDockHint } from '@/features/bale-workspace/dock-hint';
import { useFloatingGuard } from './useFloatingGuard';
import { usePageUsage } from '@/lib/page-usage';
import { toast } from '@/hooks/use-toast';
import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { NotificationBell, NotificationProvider, NavNotificationBadge } from '@/site-notifications/NotificationBell';
import { PageAccessButton, PageAccessChip } from '@/features/page-access/PageAccess';
import { usePageAccessMe, paDecide } from '@/features/page-access/api';
import { DiagnosticsProvider, DiagnosticsButton } from '@/diagnostics/DiagnosticsProvider';
import { DiagnosticPageBoundary } from '@/diagnostics/DiagnosticPageBoundary';
import { Modal } from './DataTools';
import { callbacksApi } from '@/lib/callbacks-api';
import { usePaymentOrderCount } from '@/lib/payment-order-queries';
import { usePendingCounts } from '@/lib/pending-create';
import { canUseDrafts, useDraftCounts } from '@/lib/request-drafts';
import { useHeaderReminder } from '@/components/multi-case/HeaderReminder';
import { useMultiCaseStatus } from '@/lib/multi-case';
import { sfScope } from '@/features/smart-filing/access';
import { baleNavVisible } from '@/features/bale/api';
import { layoutFor, menuKindFor } from './nav-layout';
import { isTraineeUi } from '../lib/trainees.ts';
import { EL_UIDS, elPageAllowed, useLockdownMe } from '@/features/expert-lockdown/api';
import { navHrefAllowedWhenLocked } from '@/features/expert-lockdown/guard';
import { LockdownNotice } from '@/features/expert-lockdown/LockdownNotice';
import { asFetch, asVisibleTo } from '@/features/assistant/api';
import { cqOn, faNum, useCqConfig } from '@/features/call-queue/api';
import { useFilesLockHint } from '@/features/today-split/api';
import { CallQueueHost } from '@/features/call-queue/CallQueueHost';
import { dpActive, dpManager, useDpConfig } from '@/features/daily-plan/api';
import { useLeadAnnotatorMe } from '@/features/lead-annotator/api';
import { useCtConfig } from '@/features/call-transcripts/api';
import { useLinkPageMe } from '@/features/link-page/api';
import { useSalesTeamsMe } from '@/features/sales-teams/api';
import { useSmcMe } from '@/features/sales-manager-console/api';
import { useSalesExcelMe } from '@/features/sales-excel-tasks/api';
import { useSalesPerformanceMe } from '@/features/sales-performance/api';
import { useSalesKpiMe } from '@/features/sales-kpi/api';
import { useSiteAnalyticsMe } from '@/features/site-analytics/api';
import { useMyWorkFlags, useMyWorkMe } from '@/features/my-performance-v11/api';
import { applyMyWorkDock, MY_WORK_HREF } from '@/features/my-performance-v11/dock';
import { useShMe } from '@/features/social-hub/api';
import { useSbMe } from '@/features/social-bots/api';
import { applySocialInboxTabLabel } from '@/features/social-bots/tab-label';
import { useDcMe } from '@/features/document-catalog/api';
import { useAnnMe } from '@/features/news-popup/api';
import { useFinalSendMe } from '@/features/emzame-final-send/otp';
import { ShDrawerTools, shMobileTitle } from '@/features/social-hub/ShellTools';
import { openSfSearch } from '@/features/sales-fixes/api';
import { useDiagnostics } from '@/diagnostics/DiagnosticsProvider';
import { useAttendanceMe } from '@/features/attendance/api';
import { useMonitoringMe } from '@/features/user-monitoring/api'; // t1227 «مانیتورینگ کاربران»
import { useBaleBotMe } from '@/features/bale-bot/api';
import { useSalesShellV2, useNavBadges, ssRequestIncoming } from '@/features/sales-shell/api';
import { useBottomNavV2 } from '@/features/bottom-nav-v2/api';
import { BaleIcon } from '@/features/bottom-nav-v2/BaleIcon';
import { bnv2Slots, bnv2Rest } from '@/features/bottom-nav-v2/layout';
import { useGlassMe } from '@/features/glass-ui/api';
import { buildGlassMenu, glassRedirect, registrarMenu, MENU_ADMIN_HREF } from '@/features/glass-ui/menu-tree';
import { GlassNav } from '@/features/glass-ui/GlassNav';
import { ExpertDock } from '@/features/glass-ui/ExpertDock';
import { expertDockOn, type Badge as XdBadge } from '@/features/glass-ui/expert-dock-model';
import '@/features/bottom-nav-v2/bottom-nav-v2.css';
import '@/components/topbar-title.css'; // t1105 r3 (Armita): top-bar title never truncates — after ShellTools' social-hub.css (compact ellipsis)
import { SalesShellNav, useDockHeight, useSsOverlay, type SsItem, type SsGroup } from '@/features/sales-shell/SalesShellNav';
import { CustLocked, RemLocked } from '@/features/sales-shell/LockedPages';
import { useSf480 } from '@/features/sales-fixes/api';
import { MyCustomersPage } from '@/features/sales-fixes/MyCustomers';
import { SfSearchButton, SfSearchHost } from '@/features/sales-fixes/SearchOverlay';
import { useSiteNotifications } from '@/site-notifications/NotificationBell';
import { DarkThemeBoot, ThemeSwitcher } from '@/theme/DarkThemeBoot';
import { DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuItem } from './ui/dropdown-menu';
import { useTabState } from '@/lib/tab-coordinator';

const nafissLogoUrl = `${import.meta.env.BASE_URL}nafiss-financial-logo.png`;

type NavItem = { href: string; label: string; icon: LucideIcon; efs?: boolean; permission?: string | string[]; staffOnly?: boolean; adminOnly?: boolean; smartFiling?: boolean; bale?: boolean; walletOwner?: boolean; adminLabel?: string; perf?: boolean; cq?: 'queue' | 'admin' | 'discipline'; dp?: 'today' | 'admin'; leadAnnotator?: boolean; ct?: boolean; lp?: boolean; mt?: boolean; smc?: boolean; sam?: boolean; spPerf?: boolean; bb?: 'inbox' | 'admin'; segments?: boolean; bbc?: boolean; bulkSms?: boolean; salesKpi?: boolean; siteAnalytics?: boolean; mpWork?: boolean; sh?: boolean; dc?: boolean; ann?: boolean; att?: boolean; sbc?: boolean; um?: boolean; sed?: boolean };

// Routes and permission rules are unchanged; only grouping, order, labels of groups and icons are new.
const allNavItems: NavItem[] = [
  { href: '/', label: 'نمای کلی', icon: LayoutDashboard, permission: 'dashboard.view' },
  { href: '/today', label: 'کارهای امروز', icon: ListChecks, dp: 'today' }, // crm-daily-plan: replaces «صف تماس من» while flag.daily_plan is ON
  { href: '/my-queue', label: 'صف تماس من', icon: PhoneCall, cq: 'queue' },
  { href: '/reminders', label: 'یادآورها', icon: Bell, permission: 'reminders.view' },
  { href: '/customers', label: 'مشتریان', icon: UsersRound, permission: 'customers.view' },
  { href: '/consultations', label: 'مشاوره‌ها', icon: ClipboardList, permission: 'consultations.view' },
  { href: '/callback-requests', label: 'درخواست‌های تماس', icon: PhoneIncoming, permission: 'callbacks.view' },
  { href: '/manual-verifications', label: 'بررسی دستی هویت', icon: ShieldCheck, adminOnly: true },
  { href: '/loan-applications', label: 'درخواست‌های تسهیلات', icon: Landmark, permission: 'loan_applications.view' },
  { href: '/loan-plans', label: 'طرح‌های تسهیلاتی', icon: Layers, permission: 'loan_plans.view' },
  { href: '/announcements', label: 'اعلام عمومی', icon: Megaphone, ann: true }, // t1113: announcements.publish while flag.crm_announcements_v1 is ON
  { href: '/user-monitoring', label: 'مانیتورینگ کاربران', icon: MonitorPlay, um: true }, // t1227: users.monitor while flag.user_monitoring_v1 is ON
  { href: '/document-catalog', label: 'تعریف مدارک', icon: ClipboardList, dc: true }, // t1050: admins + sales managers while flag.bale_doc_tagging_v1 is ON
  { href: '/contracts', label: 'قراردادها', icon: FileSignature, permission: 'contracts.view' },
  { href: '/contracts/final-send', label: 'ارسال نهایی قراردادها', icon: Send, efs: true }, // t1228: admin + sales manager, while flag.emzame_otp_queue_v1 is ON or contracts wait for the SMS code
  { href: '/credit-rank-overrides', label: 'نادیده گرفتن رتبه', icon: ShieldAlert, adminOnly: true },
  { href: '/goods-purchases', label: 'خرید کالا', icon: ShoppingBag, permission: 'goods_purchases.view' },
  { href: '/sales-commissions', label: 'پورسانت فروش', icon: Coins, permission: 'goods_finance.view' },
  // «عملکرد و پورسانت من» (Task D): non-trainee experts see their own, admin sees all; same rule as the /api/my-performance check.
  { href: '/my-performance', label: 'عملکرد و پورسانت من', icon: BarChart3, permission: 'customers.view', perf: true },
  // «کیف پول من»: own wallet for salespeople with goods_finance.view; admin sees every salesperson («کیف پول کارشناس‌ها»).
  { href: '/my-wallet', label: 'کیف پول من', adminLabel: 'کیف پول کارشناس‌ها', icon: Wallet, permission: 'goods_finance.view', walletOwner: true },
  { href: '/payment-orders', label: 'دستورهای پرداخت', icon: Receipt, permission: 'payment_orders.view' },
  { href: '/wallet-management', label: 'مدیریت کیف پول', icon: Wallet, permission: ['wallets.view', 'payment_orders.pay'] },
  { href: '/bank-accounts', label: 'حساب‌های بانکی', icon: Building2, permission: ['bank_accounts.view', 'bank_accounts.manage'] },
  { href: '/accounting', label: 'حسابداری', icon: Calculator, permission: 'accounting.view' },
  { href: '/chat', label: 'گفتگو با مشتریان', icon: MessagesSquare, permission: 'customers.view' },
  { href: '/internal-chat', label: 'گفتگوی داخلی', icon: MessageCircle, permission: 'internal_chat.use' },
  { href: '/messengers', label: 'پیام‌رسان‌ها', icon: Send, permission: 'internal_chat.use' },
  { href: '/settings/bale', label: 'اتصال بله', icon: Link2, bale: true },
  { href: '/bale/autoreply', label: 'پاسخ خودکار بله', icon: Bot, bale: true },
  { href: '/instagram-inbox', label: 'سرنخ‌های دایرکت اینستاگرام', icon: Instagram, staffOnly: true },
  { href: '/social-hub', label: 'مدیریت فروش شبکه‌های اجتماعی', icon: Share2, sh: true },
  { href: '/social-channels', label: 'انتشار در کانال‌ها', icon: Megaphone, sbc: true }, // t1154: only while flag.social_channels_v1 is ON and the user may post / edit variables // social-hub v1.1: managers only while flag.social_hub_v1 is ON
  { href: '/calls', label: 'تماس‌ها', icon: PhoneCall, permission: 'calls.view' },
  { href: '/mobile-calls', label: 'تماس‌های موبایل', icon: Smartphone, permission: 'calls.view' },
  { href: '/phone', label: 'تلفن شرکت', icon: Phone, permission: 'calls.view' },
  { href: '/sales-reports', label: 'گزارش فروش', icon: BarChart3, adminOnly: true },
  { href: '/customer-segments', label: 'گزارش مشتریان', icon: Filter, segments: true },
  { href: '/sales-performance', label: 'گزارش عملکرد فروش', icon: BarChart3, spPerf: true },
  { href: '/sales-kpi', label: 'شاخص‌های فروش', icon: BarChart3, salesKpi: true },
  { href: '/site-analytics', label: 'آمار بازدید سایت', icon: Activity, siteAnalytics: true },
  { href: '/my-work', label: 'عملکرد من', icon: BarChart3, mpWork: true },
  { href: '/attendance', label: 'حضور و غیاب', icon: Fingerprint, att: true },
  { href: '/social-monitor-reports', label: 'گزارش پیام‌رسان‌ها', icon: Radar, adminOnly: true },
  { href: '/voice-notes-usage', label: 'مصرف تبدیل صدا به متن', icon: AudioLines, adminOnly: true },
  { href: '/smart-filing', label: 'ثبت هوشمند', icon: Bot, smartFiling: true },
  { href: '/settings/assistants', label: 'دستیارهای هوشمند', icon: Bot, adminOnly: true },
  { href: '/settings/default-owner', label: 'قانون ثبت مشتری', icon: UserCog, adminOnly: true },
  { href: '/bale-bot', label: 'گفتگوهای بله', icon: Send, bb: 'inbox' }, // bale v1.1: only while flag.bale_bot (+ per-user flag) is ON
  { href: '/bale-bot/admin', label: 'ربات‌های بله', icon: Bot, bb: 'admin' },
  { href: '/bale-broadcast', label: 'کمپین‌های پیام انبوه', icon: Megaphone, bbc: true },
  { href: '/admin/bulk-sms', label: 'ارسال پیامک گروهی', icon: MessageSquareText, bulkSms: true }, // t1122: flag.bale_broadcast_v1 + bale.broadcast.view
  { href: '/settings/links', label: 'صفحه‌ی لینک‌ها', icon: Link2, lp: true }, // links v1.0: only while flag.links_page is ON, admin + sales_manager (server decides)
  { href: '/sales-teams', label: 'تیم‌های فروش', icon: UsersRound, mt: true },
  { href: '/sales-team-admin', label: 'مدیریت تیم', icon: UsersRound, smc: true }, // «مدیریت تیم فروش» v1.1 (flag.sales_manager_console_v1)
  { href: '/sales-admin', label: 'مدیریت فروش', icon: UsersRound, sam: true },
  { href: '/sales-excel-tasks', label: 'اکسل لیست روزانه', icon: FileSpreadsheet, sed: true }, // «مدیریت فروش» v1.2 (flag.sales_admin_merge_v12): replaces the item above and the five merged pages
  { href: '/call-center', label: 'گزارش مرکز تماس', icon: Headset, ct: true },
  { href: '/lead-annotator', label: 'یادداشت سرنخ (اینستاگرام)', icon: Instagram, leadAnnotator: true },
  { href: '/users', label: 'کاربران CRM', icon: UserCog, permission: 'users.view' },
  { href: '/settings/notifications', label: 'تنظیمات', icon: Settings, permission: 'notifications.view' },
  { href: '/settings/releases', label: 'نسخه‌های سایت', icon: Rocket, adminOnly: true },
  { href: '/call-queue-events', label: 'گزارش مدیر · صف تماس', icon: PieChart, cq: 'admin' },
  { href: '/settings/call-queue', label: 'تنظیمات صف تماس', icon: SlidersHorizontal, cq: 'admin' },
  { href: '/call-queue-discipline', label: 'نظم پیگیری تیم', icon: PieChart, cq: 'discipline' },
  { href: '/daily-plans', label: 'لیست‌های روزانه', icon: ListChecks, dp: 'admin' },
];

const mobilePrimaryNavHrefs = ['/', '/customers', '/chat', '/internal-chat'];
const compactLabels: Record<string, string> = { '/': 'خانه', '/chat': 'گفتگو', '/internal-chat': 'داخلی', '/messengers': 'پیام‌رسان', '/customers': 'مشتری‌ها', '/loan-applications': 'پرونده‌ها', '/smart-filing': 'ثبت هوشمند' };
type NavGroup = { id: string; label: string; icon: LucideIcon; hrefs: string[]; pinned?: boolean };
const navGroups: NavGroup[] = [
  { id: 'dashboard', label: 'داشبورد', icon: LayoutDashboard, hrefs: ['/', '/today', '/my-queue', '/reminders'], pinned: true },
  { id: 'customers', label: 'مشتریان و مشاوره', icon: Contact, hrefs: ['/customers', '/lead-annotator', '/calls', '/consultations', '/callback-requests', '/manual-verifications'] },
  { id: 'loans', label: 'وام و قرارداد', icon: HandCoins, hrefs: ['/loan-applications', '/smart-filing', '/loan-plans', '/document-catalog', '/contracts', '/contracts/final-send', '/credit-rank-overrides'] },
  { id: 'goods', label: 'خرید کالا', icon: Store, hrefs: ['/goods-purchases', '/sales-commissions', '/my-performance', '/my-wallet'] },
  { id: 'finance', label: 'مالی و پرداخت', icon: Banknote, hrefs: ['/payment-orders', '/wallet-management', '/bank-accounts', '/accounting'] },
  { id: 'comms', label: 'پیام‌ها و تلفن', icon: Headset, hrefs: ['/chat', '/internal-chat', '/messengers', '/bale-broadcast', '/admin/bulk-sms', '/settings/bale', '/bale/autoreply', '/instagram-inbox', '/social-hub', '/social-channels', '/announcements', '/mobile-calls', '/phone', '/call-center'] },
  { id: 'reports', label: 'گزارش‌ها', icon: PieChart, hrefs: ['/sales-reports', '/customer-segments', '/sales-performance', '/attendance', '/sales-kpi', '/site-analytics', '/social-monitor-reports', '/voice-notes-usage', '/call-queue-events', '/call-queue-discipline', '/daily-plans'] },
  { id: 'admin', label: 'مدیریت و تنظیمات', icon: SlidersHorizontal, hrefs: ['/users', '/sales-teams', '/sales-team-admin', '/sales-admin', '/sales-excel-tasks', '/settings/notifications', '/settings/assistants', '/settings/default-owner', '/settings/links', '/call-queue-events', '/settings/call-queue', '/settings/releases'] },
];

const OPEN_GROUPS_KEY = 'nafis.nav.openGroups';
const readOpenGroups = (): string[] | null => {
  try { const raw = window.localStorage.getItem(OPEN_GROUPS_KEY); const v = raw ? JSON.parse(raw) : null; return Array.isArray(v) ? v.filter(x => typeof x === 'string') : null; } catch { return null; }
};

/** Page title = label of the longest nav route matching the current path (fixes e.g. /mobile-calls showing «نمای کلی»). */
const titleFor = (location: string) => {
  const path = location.split("?")[0];
  if (path === "/today" || path.startsWith("/today/")) return "کارهای امروز من";
  if (/^\/social-hub\/bots\/\d+\/access/.test(path)) return "دسترسی ربات"; // social-hub v1.1 (Armita build-r1 §1)
  const match = allNavItems
    .filter(item => item.href !== '/' && (location === item.href || location.startsWith(`${item.href}/`)))
    .sort((a, b) => b.href.length - a.href.length)[0];
  if (match) return match.label;
  if (location.startsWith('/settings')) return 'تنظیمات';
  const loose = allNavItems.filter(item => item.href !== '/' && location.startsWith(item.href)).sort((a, b) => b.href.length - a.href.length)[0];
  return loose?.label ?? 'نمای کلی';
};

function useMediaQuery(query: string) {
  const [matches, setMatches] = useState(() => typeof window !== 'undefined' && window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setMatches(mq.matches);
    on(); mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [query]);
  return matches;
}

function ShellDate() {
  const now = new Date();
  const tz = "Asia/Tehran";
  const parts = new Intl.DateTimeFormat("fa-IR-u-ca-persian", { timeZone: tz, weekday: "long", day: "numeric", month: "long", year: "numeric" }).formatToParts(now);
  const g = (k: string) => parts.find((p) => p.type === k)?.value ?? "";
  const iso = new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(now);
  const full = `${g("weekday")} ${g("day")} ${g("month")} ${g("year")}`.replace(/\s+/g, " ").trim();
  const short = `${g("day")} ${g("month")}`.trim();
  return <time className="ss-date" dateTime={iso} data-testid="ss-date"><span className="ss-date-full">{full}</span><span className="ss-date-short">{short}</span></time>;
}

export function CrmShell({ children }: { children: ReactNode }) {
  const [location, setLocation] = useLocation();
  // On the chat pages themselves the floating «گفتگو» bubble is redundant and sat on top of the composer's send button.
  const onChatPage = /^\/(chat|internal-chat)(\/|$)/.test(location);
  const queryClient = useQueryClient();
  const [profileOpen, setProfileOpen] = useState(false);
  const headerReminder = useHeaderReminder();
  const [dueReminder, setDueReminder] = useState<Reminder | null>(null);
  const [openGroups, setOpenGroups] = useState<string[]>(() => readOpenGroups() ?? []);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  useFloatingGuard();
  const { data: session } = useGetAuthSession({
    query: { queryKey: getGetAuthSessionQueryKey(), retry: false },
  });
  const user = session?.user;
  // SALES-FIXES 480000 (t810u): sales experts get no screen-blocking popups and open «مشتریان من» / «پرونده‌های من» at any step.
  const sf = useSf480(user?.role);
  // expert_lockdown (assistants54): users 2 / 3 / 8 only, while flag.expert_lockdown is ON (server decides; everyone else → locked:false, never fetched).
  // Ask /expert-lockdown/me for every signed-in user; the server decides who is locked
  // (EL_USERS + team members via flag.multi_team_v1). Trainee exclusion is unchanged on the server.
  const elMe = useLockdownMe(Boolean(user)).data;
  const elLocked = elMe?.locked === true;
  const { visible, leader } = useTabState();
  const mayPoll = visible || leader;
  const elPending = Boolean(user && EL_UIDS.includes(Number(user.id))) && elMe === undefined; // hold customer-list polls until we know (original three; team members rely on 403→/today)
  useEffect(() => { if (elLocked && location === '/') setLocation('/today'); }, [elLocked, location, setLocation]);
  usePageUsage(user?.id, location); // v10: page-usage tracker (route patterns + visible dwell only; silent on any failure)
  const cqCfg = useCqConfig(Boolean(user)).data;
  const dpCfg = useDpConfig(Boolean(user)).data;
  const dpOnForMe = dpActive(dpCfg);
  const [cqModalActive, setCqModalActive] = useState(false);
  const cqRestricted = Boolean(cqCfg?.restriction?.restricted);
  const cqAllowed = (loc: string) => loc === '/my-queue' || loc === '/today' || loc.startsWith('/reminders') || loc === '/profile'
    || (/^\/customers\/(\d+)/.test(loc) && (cqCfg?.restriction?.customerIds ?? []).includes(Number(loc.split('/')[2])));
  // HISTORY-A «دیدن پرونده»: inside the side-panel iframe (?panel=1) the shell shows only the page — no nav, polls, popups, chat or queue.
  const [panelMode] = useState(() => typeof window !== 'undefined' && window.self !== window.top && new URLSearchParams(window.location.search).get('panel') === '1');
  // REMINDER-B: while the mandatory popup is on for this user (8/2/3 + flag.reminder_must), it replaces the «متوجه شدم» popup.
  const rmOnForMe = useRmConfig(user ? Number(user.id) : null).data?.enabled === true;
  const dueParams = { done: false, due: true };
  const dueReminders = useListReminders(dueParams, {
    query: {
      queryKey: getListRemindersQueryKey(dueParams),
      enabled: Boolean(user?.role === 'admin' || user?.permissions?.includes('reminders.manage')) && !elLocked && !elPending && !panelMode && !rmOnForMe,
      refetchInterval: mayPoll && visible ? 15_000 : (mayPoll ? 30_000 : false),
      refetchIntervalInBackground: false,
      refetchOnWindowFocus: true,
      retry: (n: number, err: { status?: number }) => err?.status !== 401 && err?.status !== 403 && n < 2,
    },
  });
  const acknowledgeReminder = useAcknowledgeReminder();
  const canChat = Boolean(user && (user.role === 'admin' || user.permissions?.includes('customers.view'))) && !elLocked && !elPending && !panelMode;
  const canTeam = Boolean(user && (user.role === 'admin' || user.permissions?.includes('internal_chat.use')));
  const team = useTeamInbox(canTeam);
  usePresence(staffChatPresence, canChat);
  const unread = useQuery({ queryKey: ['chat', 'unread'], queryFn: fetchStaffUnread, enabled: canChat && mayPoll, refetchInterval: visible ? 10_000 : 30_000, refetchIntervalInBackground: false, retry: false });
  const canCallbacks = Boolean(user && (user.role === 'admin' || user.permissions?.includes('callbacks.view'))) && !elLocked && !elPending;
  const callbacksBadge = useQuery({ queryKey: ['callbacks', 'badge'], queryFn: callbacksApi.badge, enabled: canCallbacks, refetchInterval: 30_000, retry: false });
  const canMarkPaid = Boolean(user && (user.role === 'admin' || (user.permissions?.includes('payment_orders.pay') && user.permissions?.includes('payment_orders.view'))));
  const awaitingMark = usePaymentOrderCount({ stage: 'awaiting_payment' }, canMarkPaid);
  // «در انتظار ایجاد» badge: only for users who can create (server returns null otherwise); locked rows are not counted.
  const canCreateQueue = Boolean(user && (user.role === 'admin' || user.permissions?.includes('goods_purchases.manage') || user.permissions?.includes('payment_orders.create')));
  const pendingCounts = usePendingCounts(canCreateQueue);
  const pendingGoods = pendingCounts.data?.goods ?? 0, pendingPayments = pendingCounts.data?.payments ?? 0;
  // «در انتظار ثبت» badge on درخواست‌های تسهیلات: server-side request drafts visible to this user.
  const draftCounts = useDraftCounts(canUseDrafts(user));
  const pendingDrafts = draftCounts.data?.total ?? 0;

  useEffect(() => {
    const next = dueReminders.data?.[0];
    // crm-call-queue: the blocking modal (flag.modal) replaces this popup; it neither shows nor acknowledges while active.
    // SALES-FIXES 480000: no «زمان یادآور رسیده است» popup for sales experts (and no auto-acknowledge); reminders are done in order inside «کارهای امروز من».
    if (!next || dueReminder || cqModalActive || panelMode || sf.noPopups) return;
    setDueReminder(next);
    acknowledgeReminder.mutate(
      { id: next.id },
      { onSuccess: () => queryClient.invalidateQueries({ queryKey: getListRemindersQueryKey(dueParams) }) },
    );
  }, [dueReminders.data, dueReminder, acknowledgeReminder, queryClient, cqModalActive, sf.noPopups]);
  const logoutMutation = useLogout({
    mutation: {
      onSuccess: () => {
        queryClient.setQueryData(getGetAuthSessionQueryKey(), null);
        queryClient.clear();
        setLocation('/login');
      }
    }
  });

  const { data: health } = useHealthCheck({
    query: { queryKey: getHealthCheckQueryKey(), staleTime: 60_000 },
  });

  const isAdminUser = user?.role === 'admin';
  const leadAnnotatorMe = useLeadAnnotatorMe(Boolean(user) && !isAdminUser);
  // call-transcripts v1.1: «گزارش مرکز تماس» only while flag.call_transcripts.ui is ON, for admins except user 29 (server decides «manager»).
  const ctCfg = useCtConfig(Boolean(user) && isAdminUser).data;
  const bbMe = useBaleBotMe().data; // bale v1.1
  const lpMe = useLinkPageMe(Boolean(user) && isAdminUser).data; // links v1.0
  const bbcMe = useBroadcastMe(Boolean(user)).data;
  const bulkSmsMe = useBulkSmsMe(Boolean(user) && user?.role === 'admin').data; // t1122 پیام انبوه: OFF / no permission → item hidden
  const segMe = useSegmentsMe(Boolean(user)).data; // t878 گزارش مشتریان: admin/SM all, expert/trainee own-only while flag on
  // v1.1 (t815s2681): the server answers 200 only for plain admins; sales managers get 403 → no item. v1.2 merge ON: admins + sales managers (t356s1307).
  const smcMe = useSmcMe(Boolean(user && user.role === 'admin') && !elLocked).data;
  const sedMe = useSalesExcelMe(Boolean(user)).data;
  const samOn = Boolean(smcMe?.merged && smcMe.canManage);
  /** v1.2: pages folded into «مدیریت فروش» leave the menu (merge-v1.2.md §5). «گزارش مدیر · صف تماس» and the daily-list report stay (t355s1298 §6-23). */
  const SAM_FOLDED = ['/sales-teams', '/settings/default-owner', '/settings/call-queue', '/call-queue-discipline', '/daily-plans'];
  const mtMe = useSalesTeamsMe(Boolean(user) && !elLocked).data; // multi-team v1 — skip for locked experts (not an allowed shell endpoint)
  const spMe = useSalesPerformanceMe(Boolean(user)).data; // sales-performance v1
  const paMe = usePageAccessMe(Boolean(user)).data; // «دسترسی این صفحه» v1 (flag OFF → {enabled:false})
  // phase 2: a «بستن» on any page (bespoke routes have no PermissionRoute) sends the person home; flag OFF / admins → paDecide is null.
  useEffect(() => { if (paDecide(paMe, location, [], true) === false) { setLocation('/'); toast({ description: 'به این صفحه دسترسی ندارید' }); } }, [paMe, location, setLocation]);
  const skMe = useSalesKpiMe(Boolean(user)).data; // t886 sales KPI
  const saMe = useSiteAnalyticsMe(Boolean(user)).data; // t1042 site analytics
  const mpFlags = useMyWorkFlags(user ? Number(user.id) : null, Boolean(user) && !panelMode);
  const mpOn = Boolean(mpFlags.data?.on);
  const mpMe = useMyWorkMe(Boolean(user) && mpOn).data;
  const shMeNav = useShMe(Boolean(user)).data; // social-hub v1.1
  const sbMeNav = useSbMe(Boolean(user)).data; // t1154 «انتشار در کانال‌ها»
  const dcMeNav = useDcMe(user?.role === 'admin').data; // t1050 «تعریف مدارک»
  const annMeNav = useAnnMe(Boolean(user)).data; // t1113 «اعلام عمومی»
  const efsMeNav = useFinalSendMe(user?.role === 'admin' || user?.role === 'sales_manager').data; // t1228 «ارسال نهایی قراردادها»
  const attMe = useAttendanceMe(Boolean(user) && isAdminUser).data; // attendance v1: admin + sales_manager (canView); wizard is canManage / plain admin
  const monMe = useMonitoringMe(Boolean(user)).data; // t1227 «مانیتورینگ کاربران»: admin-only (server decides; sales managers excluded unless granted)
  const basePageTitle = isAdminUser && (location === '/my-wallet' || location.startsWith('/my-wallet/')) ? 'کیف پول کارشناس‌ها' : location === '/settings/links' && !lpMe?.enabled ? 'تنظیمات' /* links v1.0 off: same title as before */ : location === '/sales-teams' && mtMe?.readonly ? 'تیم من' : titleFor(location);
  
  // SALES-SHELL v2 (per-user flag.sales_shell_v2.user.<id>; ALL OFF by default): no sidebar, bottom dock / tab bar.
  const ssV2 = useSalesShellV2(user ? Number(user.id) : null, Boolean(user) && !panelMode);
  // t1082 «ظاهر شیشه‌ای» (flag.crm_glass_ui_v1, OFF by default → enabled:false → every glassOn branch below is skipped and the old UI renders unchanged).
  const glassMe = useGlassMe(Boolean(user) && !panelMode).data;
  const glassFlag = Boolean(glassMe?.enabled);
  const bnv2 = useBottomNavV2(user ? Number(user.id) : null, Boolean(user) && !panelMode && ssV2 && !glassFlag);
  useEffect(() => {
    if (!bnv2 || glassFlag) return;
    const today = location === '/today' || location === '/';
    document.documentElement.toggleAttribute('data-ss-page-today', today);
    return () => document.documentElement.removeAttribute('data-ss-page-today');
  }, [bnv2, glassFlag, location]);
  const mcOn = useMultiCaseStatus(Boolean(user) && !panelMode).data?.enabled === true;
  const mcSurface = mcOn && (/^\/customers\/\d+(?:\/|$)/.test(location) || (location === '/loan-applications' && /(?:^|[?&])new=1(?:&|$)/.test(typeof window !== 'undefined' ? window.location.search : '')));
  // Multi-case customer and wizard pages use the sales-shell header and dock. Other pages stay on the admin sidebar unless sales_shell_v2 is on.
  // t1082: while the glass flag is ON the glass shell replaces the sales-shell v2 dock too; the multi-case customer / wizard surfaces keep the sales shell (phase 2).
  const glassOn = glassFlag && !mcSurface;
  const shellOn = (ssV2 && !glassOn) || mcSurface;
  // t1105 «منوی پایین کارشناس فروش»: only while glass is ON and the server sends expertDock:true (flag.crm_glass_expert_dock_v1 ON + salesperson).
  // Sub-flag OFF → expertDock absent → xdOn false → the glass sidebar renders exactly as before.
  const xdOn = expertDockOn({ glassOn, serverDock: glassMe?.expertDock, menuKind: menuKindFor(user as { role?: string | null; salespersonId?: number | null } | undefined) });
  const ssMobile = useMediaQuery('(max-width: 1023px)');
  const efsPhone = useMediaQuery('(max-width: 480px)'); // t1228 r2 (Armita): short title «ارسال نهایی» on phones
  const ssBadges = useNavBadges(shellOn || xdOn).data;
  useEffect(() => { if (!shellOn) return; document.documentElement.classList.add('ssv2-on'); return () => document.documentElement.classList.remove('ssv2-on'); }, [shellOn]);
  useEffect(() => {
    document.documentElement.toggleAttribute('data-mc-on', mcOn);
    return () => document.documentElement.removeAttribute('data-mc-on');
  }, [mcOn]);
  const navToday = (item: NavItem): boolean => {
    // Locked dock / «بیشتر»: hide any tab that is not in EL_ALLOWED_PAGES (no exception for /customers or /reminders, no «نمای کلی»).
    if (elLocked && elMe?.locked && !navHrefAllowedWhenLocked(item.href, elMe.allowedPages)) return false; // lockdown only removes items; the normal checks below still apply
    if (samOn && SAM_FOLDED.includes(item.href)) return false;
    // crm-call-queue: hidden while its flags are OFF (and for user 29 / trainees, enforced by the server config).
    if (item.dp === 'today') return dpOnForMe;
    if (item.dp === 'admin') return dpManager(dpCfg);
    if (item.cq === 'queue') return cqOn(cqCfg, 'queue') && !dpOnForMe;
    if (item.cq === 'admin') return Boolean(cqCfg?.manager && Object.values(cqCfg.flags).some(Boolean));
    if (item.leadAnnotator) return Boolean(leadAnnotatorMe.data?.enabled);
    if (item.sbc) return Boolean(sbMeNav?.enabled && sbMeNav.channels && (sbMeNav.canPost || sbMeNav.canVars || sbMeNav.isSuper));
    if (item.bb === 'inbox') return Boolean(bbMe?.enabled && bbMe.bot?.hasToken || bbMe?.view === 'all');
    if (item.bb === 'admin') return Boolean(bbMe?.enabled && bbMe.canManage);
    if (item.lp) return Boolean(lpMe?.enabled && lpMe.canManage);
    if (item.mt) return Boolean(mtMe?.enabled && (mtMe.canManage || mtMe.canView));
    if (item.smc) return Boolean(smcMe?.enabled && smcMe.canManage && !smcMe.merged);
    if (item.sam) return samOn;
    if (item.sed) return Boolean(sedMe?.enabled && sedMe.canUse);
    if (item.spPerf) return Boolean(spMe?.canView);
    if (item.salesKpi) return Boolean(skMe?.canView);
    if (item.siteAnalytics) return Boolean(saMe?.canView);
    if (item.mpWork) return Boolean(mpOn && mpMe?.canView);
    if (item.sh) return Boolean(shMeNav?.enabled && shMeNav.manager);
    if (item.dc) return Boolean(dcMeNav?.enabled && dcMeNav.canManage);
    if (item.ann) return Boolean(annMeNav?.enabled && annMeNav.canPublish);
    if (item.efs) return Boolean(efsMeNav?.enabled && efsMeNav.canUse);
    if (item.att) return Boolean(attMe?.enabled && attMe.canView);
    if (item.um) return Boolean(monMe?.enabled && monMe.canView);
    if (item.ct) return Boolean(ctCfg?.enabled && (ctCfg.manager || ctCfg.viewer)); // t742s2933: plain admin keeps the report (read-only)
    if (item.cq === 'discipline') return Boolean(cqCfg?.manager && cqCfg.flags.discipline);
    // R2 «پنل محدود»: only «صف تماس من» and «یادآورها» stay in the menu.
    if (cqRestricted && item.href !== '/my-queue' && item.href !== '/today' && item.href !== '/reminders') return false;
    if (item.walletOwner && !isAdminUser && !(user as { salespersonId?: number | null } | undefined)?.salespersonId) return false;
    if ('staffOnly' in item && item.staffOnly) return user?.role === 'admin' || user?.role === 'registrar';
    if ('adminOnly' in item && item.adminOnly) return user?.role === 'admin';
    if (item.segments) return Boolean(segMe?.canView);
    if (item.bbc) return Boolean(bbcMe?.enabled && bbcMe.canView);
    if (item.bulkSms) return Boolean(bulkSmsMe?.enabled && bulkSmsMe.canUse);
    if (item.perf) { const u = user as { id?: number; role?: string; salespersonId?: number | null; isTrainee?: boolean | null } | undefined;
      return (u?.role === 'admin' && u?.id !== 29) || (u?.role === 'salesperson' && !!u?.salespersonId && !isTraineeUi(u)); }
    if (item.bale) return baleNavVisible(user as { id?: number; role?: string; salespersonId?: number | null } | undefined);
    if ('smartFiling' in item && item.smartFiling) return sfScope(user as { role?: string; salespersonId?: number | null } | undefined) !== null;
    const needed = ([] as string[]).concat((item as { permission?: string | string[] }).permission ?? []);
    return user?.role === 'admin' || needed.some((p) => user?.permissions?.includes(p));
  };
  // «دسترسی این صفحه» v1 (flag.page_access_v1, non-admins only): «بستن» hides the item, a grant shows it. OFF / admin → navToday unchanged.
  const navItems = allNavItems.filter(item => {
    const today = navToday(item);
    if (isAdminUser || !paMe?.enabled) return today;
    if ((elLocked && elMe?.locked) || cqRestricted || (samOn && SAM_FOLDED.includes(item.href))) return today && paDecide(paMe, item.href, [], today) !== false;
    return paDecide(paMe, item.href, ([] as string[]).concat((item as { permission?: string | string[] }).permission ?? []), today) ?? today;
  }).map(item => (isAdminUser && item.adminLabel ? { ...item, label: item.adminLabel } : item))
    .map(item => (item.href === '/bale-bot' && bbMe?.social ? { ...item, label: bbMe.social.title } : item)); // t1154 (flag.social_bots_v1): «ربات شبکه‌های اجتماعی»
  applySocialInboxTabLabel(Boolean(bbMe?.social));
  // Role layout (display only, AFTER the permission filter above): main items + collapsed «بیشتر». null = old grouped menu.
  const menuKind = menuKindFor(user as { role?: string | null; salespersonId?: number | null } | undefined);
  const roleLayout0 = menuKind ? layoutFor(elLocked && elMe?.locked ? 'expertLocked' : menuKind, navItems) : null;
  // crm-daily-plan: once the real «کارهای امروز» page exists for this user, «/» goes back to its own name.
  const roleLayout = roleLayout0 && dpOnForMe ? { ...roleLayout0, main: roleLayout0.main.map((m) => (m.kind === 'link' && m.item.href === '/' && m.item.label === 'کارهای امروز من' ? { ...m, item: { ...m.item, label: 'نمای کلی' } } : m)) } : roleLayout0;
  // t1082 «ظاهر شیشه‌ای» (flag.crm_glass_ui_v1, OFF by default → glassMe.enabled false → everything below is skipped and the old UI renders).
  // Display only, AFTER the permission filter above: buildGlassMenu can only drop / re-order / re-group / re-label navItems.
  const glassRoleLabels: Record<string, string> = Object.fromEntries((roleLayout?.main ?? []).flatMap((m) => (m.kind === 'link' ? [[m.item.href, m.item.label] as [string, string]] : [])));
  const glassGroups = glassOn ? buildGlassMenu([...navItems, ...(glassMe?.menuAdmin ? [{ href: MENU_ADMIN_HREF, label: 'مدیریت منوها', icon: SlidersHorizontal } as NavItem] : [])], registrarMenu(glassMe?.menu, user?.role === 'registrar', navItems.map((i) => i.href)), glassRoleLabels) : [];
  // t1082 r2: phone tab bar = the bottom-nav-v2 phone tabs per role (admin: امروز · دستور پرداخت · پرونده‌ها · ربات بله; expert: امروز · دستور پرداخت · پرونده‌ها), display only. Editing them is phase 2.
  const glassPhoneTabs: string[][] | undefined = glassOn ? (() => { const sl = bnv2Slots({ flagOn: true, role: user?.role ?? null, visible: navItems.map((i) => i.href), hasOwnBaleInbox: Boolean(bbMe?.enabled && (bbMe.view === 'own' || bbMe.view === 'all')) }); return sl.tabs.map((h) => (h === '/' || h === '/today' ? ['/today', '/'] : [h])); })() : undefined;
  useEffect(() => {
    if (!glassFlag) return;
    if (location.startsWith('/messengers') && bbMe === undefined) return; // wait for the Bale answer before choosing /bale-bot or /
    const to = glassRedirect(location, typeof window !== 'undefined' ? window.location.search : '', (h) => navItems.some((i) => i.href === h) || (h === '/bale-bot' && Boolean(bbMe?.enabled && (bbMe.view === 'own' || bbMe.view === 'all'))));
    if (to) setLocation(to, { replace: true });
  }, [glassFlag, location, bbMe]); // eslint-disable-line react-hooks/exhaustive-deps
  // «چت دستیار»: only when the dock already lists an assistant for this user (reads the dock's cached query; never fetches itself).
  type AsMineLite = { assistants?: { threadId: number; unread?: number; name?: string }[]; prefs?: { dnd?: boolean } };
  const asMine = useQuery<AsMineLite>({ queryKey: ['assistant-mine', user?.id], enabled: false, queryFn: () => asFetch<AsMineLite>('/assistant/mine') }); // same key + same fetch as the dock, so a refetch through either observer is identical
  const hasAssistant = Boolean(asVisibleTo(user as { id: number; role?: string | null; salespersonId?: number | null } | undefined) && (asMine.data?.assistants?.length ?? 0) > 0);
  const roleTitle = roleLayout?.main.flatMap(m => (m.kind === 'link' ? [m.item] : [])).find(item => item.href !== '/' ? (location === item.href || location.startsWith(`${item.href}/`)) : location === '/')?.label;
  const mobileQuickNavItems = roleLayout ? roleLayout.shortcuts : navItems.filter(item => mobilePrimaryNavHrefs.includes(item.href));
  const visibleNavGroups = navGroups
    .map(group => ({ ...group, items: group.hrefs.map(href => navItems.find(item => item.href === href)).filter((item): item is NavItem => Boolean(item)) }))
    .filter(group => group.items.length > 0);
  const isNavItemActive = (href: string) =>
    location === href || (href !== '/' && location.startsWith(href) && !(href === '/chat' && location.startsWith('/internal-chat')));

  const phone = useMediaQuery('(max-width: 640px)');
  // social-hub v1.1 (Armita build-r1 §1): ONLY while flag.social_hub_v1 is ON, the 390 top bar keeps title + date + bell + avatar;
  // search, «پنل محدود» and «گزارش خطا» move into «بیشتر» / «منو». Flag OFF → live bar unchanged.
  const shCompact = Boolean(shMeNav?.enabled) && phone;
  const shPage = location.startsWith('/social-hub');
  const [asSideSlot, setAsSideSlot] = useState<HTMLDivElement | null>(null);
  const [asTopSlot, setAsTopSlot] = useState<HTMLDivElement | null>(null);
  const [chatTopSlot, setChatTopSlot] = useState<HTMLDivElement | null>(null); // t1082 r3
  const [asSheetSlot, setAsSheetSlot] = useState<HTMLDivElement | null>(null); // t1082 r3: phone «بیشتر» sheet
  const [chatSheetSlot, setChatSheetSlot] = useState<HTMLDivElement | null>(null);
  const moreButton = useRef<HTMLButtonElement>(null);
  const drawer = useRef<HTMLElement>(null);
  const closeButton = useRef<HTMLButtonElement>(null);
  const activeGroupId = visibleNavGroups.find(group => group.items.some(item => isNavItemActive(item.href)))?.id;
  // FILE-DETAIL v1 (Armita r1 §8): the flagged file page names itself in the MOBILE sales-shell top bar; desktop keeps the shell title.
  const [pageTitleOv, setPageTitleOv] = useState<string | null>(null);
  useEffect(() => { const on = (e: Event) => setPageTitleOv((e as CustomEvent<{ title?: string | null }>).detail?.title ?? null);
    window.addEventListener('nafis:page-title', on); return () => window.removeEventListener('nafis:page-title', on); }, []);
  const pageTitle = glassFlag && location === '/settings/menus' ? 'مدیریت منوها' // t1082: the page exists only while flag.crm_glass_ui_v1 is ON
    : mcSurface && /^\/customers\/\d+/.test(location) ? 'پرونده‌ی مشتری'
    : mcSurface && location === '/loan-applications' ? 'ثبت درخواست تسهیلات'
    : (location === '/today' || location.startsWith('/today/')) ? 'کارهای امروز من'
    : location === '/bale-broadcast/new' ? 'ارسال پیام انبوه'
    : bbMe?.social && (location === '/bale-bot' || location.startsWith('/bale-bot/')) ? bbMe.social.title // t1154 (flag.social_bots_v1)
    : (ssV2 && ssMobile && pageTitleOv) || (shCompact && shMobileTitle(location)) || (roleTitle ?? basePageTitle);
  // t1228 r2 (Armita): route-only short title on phones; full title stays in the h1 title attribute.
  const efsShortTitle = location === '/contracts/final-send' && efsPhone;
  const topTitle = efsShortTitle ? 'ارسال نهایی' : pageTitle;
  const topTitleAttr = location === '/contracts/final-send' ? 'ارسال نهایی قراردادها' : undefined;
  // t1228 r2 (Armita): route-only subtitle; the global default text is unchanged for every other page.
  const topSubtitle = location === '/contracts/final-send' ? 'قراردادهای منتظر ارسال به امضامی' : location === '/user-monitoring' ? 'کاربران آنلاین و صفحه‌ی فعلی‌شان' : 'امروز، تمرکز روی قدم بعدی مشتری است.'; // t1227: route-only subtitle for «مانیتورینگ کاربران»
  // «بیشتر» starts collapsed on every load (not persisted); it opens by itself only when the current page lives inside it.
  const moreActive = Boolean(roleLayout?.more.some(g => g.items.some(item => isNavItemActive(item.href))));
  const [moreOpen, setMoreOpen] = useState(false);

  const toggleGroup = useCallback((id: string) => setOpenGroups(current => {
    const next = current.includes(id) ? current.filter(x => x !== id) : [...current, id];
    try { window.localStorage.setItem(OPEN_GROUPS_KEY, JSON.stringify(next)); } catch { /* ignore */ }
    return next;
  }), []);

  // «بیشتر» can turn active after load (e.g. the bale items appear once /bale-bot/me answers), so watch it too.
  useEffect(() => { if (moreActive) setMoreOpen(true); }, [moreActive, location]);

  useEffect(() => {
    // Open the active page's group without closing the others the user opened.
    if (activeGroupId) setOpenGroups(current => {
      if (current.includes(activeGroupId)) return current;
      const next = [...current, activeGroupId];
      try { window.localStorage.setItem(OPEN_GROUPS_KEY, JSON.stringify(next)); } catch { /* ignore */ }
      return next;
    });
    setMobileMenuOpen(false);
    const main = document.querySelector<HTMLElement>('.app-main');
    if (main) main.scrollTop = 0;
  }, [pageKey(location)]); // eslint-disable-line react-hooks/exhaustive-deps -- t1068: same page (e.g. another Bale chat) keeps its scroll

  useEffect(() => { if (!phone) setMobileMenuOpen(false); }, [phone]);
  // v3: on phone customer / job pages the top bar (avatars + bell) is sticky; its height feeds the page's own sticky section nav.
  const stickyTop = phone && /^\/(customers|smart-filing\/jobs)\/\d+/.test(location);
  const [mainEl, setMainEl] = useState<HTMLElement | null>(null);
  const [topEl, setTopEl] = useState<HTMLElement | null>(null);
  useEffect(() => {
    if (!stickyTop || !mainEl || !topEl) return;
    const m = () => mainEl.style.setProperty('--nf-topbar-h', `${Math.round(topEl.getBoundingClientRect().height)}px`);
    m(); const ro = new ResizeObserver(m); ro.observe(topEl);
    return () => { ro.disconnect(); mainEl.style.removeProperty('--nf-topbar-h'); };
  }, [stickyTop, mainEl, topEl]);
  // t1155: «کارهای روزانه» layout. Pages that pin their own sticky strip under the shell's top bar (مدیریت فروش: chip row at ≤1023, side index at ≥1280, anchor scroll-margin)
  // had a hardcoded --top-h of 0 / 56 / 64 px, but the real glass top bar is 71 px on a phone and ~102 px on desktop (the access chip adds a line) and it is
  // sticky: the white chip row slid OVER the top bar (hamburger / title hidden) and anchored sections landed under it. Publish the REAL stuck height on <main>
  // (0 when the bar is not sticky / fixed in this shell, so a non-sticky header never leaves a gap). Pure CSS variable; nothing reads it unless a page asks.
  useEffect(() => {
    if (!mainEl || !topEl) return;
    const m = () => {
      const pos = getComputedStyle(topEl).position;
      const h = pos === 'sticky' || pos === 'fixed' ? Math.round(topEl.getBoundingClientRect().height) : 0;
      mainEl.style.setProperty('--nf-topbar-stuck-h', `${h}px`);
    };
    m(); const ro = new ResizeObserver(m); ro.observe(topEl); window.addEventListener('resize', m);
    return () => { ro.disconnect(); window.removeEventListener('resize', m); mainEl.style.removeProperty('--nf-topbar-stuck-h'); };
  }, [mainEl, topEl]);

  useEffect(() => {
    if (!mobileMenuOpen) return;
    const opener = moreButton.current;
    document.body.classList.add('nf-drawer-open');
    closeButton.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') { setMobileMenuOpen(false); return; }
      if (event.key !== 'Tab' || !drawer.current) return;
      const focusables = Array.from(drawer.current.querySelectorAll<HTMLElement>('a[href], button:not([disabled])'));
      if (!focusables.length) return;
      const first = focusables[0], last = focusables[focusables.length - 1];
      if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first.focus(); }
    };
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('keydown', onKey); document.body.classList.remove('nf-drawer-open'); opener?.focus({ preventScroll: true }); };
  }, [mobileMenuOpen]);

  const renderNavLink = (item: NavItem, mobile = false, compact = false) => {
    const { href, label, icon: Icon } = item;
    return (
      <Link
        key={href}
        href={href}
        className={`side-link ${isNavItemActive(href) ? 'active' : ''}`}
        onClick={mobile ? () => setMobileMenuOpen(false) : undefined}
        data-testid={`${mobile ? (compact ? 'link-mobile-shortcut' : 'link-mobile-nav') : 'link-nav'}-${label}`}
        aria-label={label}
        aria-current={isNavItemActive(href) ? 'page' : undefined}
        title={label}
      >
        <Icon aria-hidden="true" />
        <span>{compact ? (compactLabels[href] ?? label) : label}</span>
        {href === '/chat' && (unread.data?.count ?? 0) > 0 ? <b className="side-badge" aria-label={`${unread.data!.count} پیام خوانده‌نشده`} data-testid={`${mobile ? (compact ? 'badge-mobile-shortcut-chat-unread' : 'badge-mobile-chat-unread') : 'badge-chat-unread'}`}>{unread.data!.count.toLocaleString('fa-IR')}</b> : null}
        {href === '/internal-chat' && (team.data?.unreadCount ?? 0) > 0 ? <b className="side-badge" aria-label={`${team.data!.unreadCount} پیام خوانده‌نشده`} data-testid={`${mobile ? (compact ? 'badge-mobile-shortcut-internal-unread' : 'badge-mobile-internal-unread') : 'badge-internal-unread'}`}>{team.data!.unreadCount.toLocaleString('fa-IR')}</b> : null}
        {href === '/callback-requests' && (callbacksBadge.data?.new ?? 0) > 0 ? <b className="side-badge" aria-label={`${callbacksBadge.data!.new} درخواست تماس جدید`} data-testid={`${mobile ? 'badge-mobile-callbacks-new' : 'badge-callbacks-new'}`}>{callbacksBadge.data!.new.toLocaleString('fa-IR')}</b> : null}
        {href === '/loan-applications' && pendingDrafts > 0 ? <b className={`side-badge ${(draftCounts.data?.paidOver24h ?? 0) > 0 ? 'pending' : 'gold'}`} aria-label={`${pendingDrafts} درخواست در انتظار ثبت`} data-testid={`${mobile ? 'badge-mobile-pending-drafts' : 'badge-pending-drafts'}`}>{pendingDrafts.toLocaleString('fa-IR')}</b> : null}
        {href === '/goods-purchases' && pendingGoods > 0 ? <b className="side-badge pending" aria-label={`${pendingGoods} مشتری در انتظار ایجاد خرید کالا`} data-testid={`${mobile ? 'badge-mobile-pending-goods' : 'badge-pending-goods'}`}>{pendingGoods.toLocaleString('fa-IR')}</b> : null}
        {href === '/payment-orders' && pendingPayments > 0 ? <b className="side-badge pending" aria-label={`${pendingPayments} خرید در انتظار ایجاد دستور پرداخت`} data-testid={`${mobile ? 'badge-mobile-pending-payments' : 'badge-pending-payments'}`}>{pendingPayments.toLocaleString('fa-IR')}</b> : null}
        {href === '/payment-orders' && pendingPayments === 0 && (awaitingMark.data ?? 0) > 0 ? <b className="side-badge gold" aria-label={`${awaitingMark.data} دستور در انتظار علامت پرداخت`} data-testid={`${mobile ? 'badge-mobile-awaiting-mark' : 'badge-awaiting-mark'}`}>{awaitingMark.data!.toLocaleString('fa-IR')}</b> : null}
        {item.bb === 'inbox' && (bbMe?.unread ?? 0) > 0 ? <b className="side-badge" aria-label={`${bbMe!.unread} پیام بله‌ی خوانده‌نشده`} data-testid={`${mobile ? 'badge-mobile-bale-unread' : 'badge-bale-unread'}`}>{bbMe!.unread.toLocaleString('fa-IR')}</b> : null}
        {item.lp ? <b className="side-badge gold" aria-label="تازه" data-testid={`${mobile ? 'badge-mobile-links-new' : 'badge-links-new'}`}>تازه</b> : null}
        <NavNotificationBadge href={href} />
      </Link>
    );
  };
  
  const renderRoleMenu = (mobile: boolean) => {
    if (!roleLayout) return null;
    const p = mobile ? 'mobile-' : '';
    return (
      <>
        <section className="side-nav-group is-pinned side-main" key="main" data-testid={`${p}nav-main`}>
          <div className="side-group-items" role="list">
            {roleLayout.main.map(m => m.kind === 'link' ? renderNavLink(m.item, mobile) : hasAssistant ? (
              <button key="assistant" type="button" className="side-link side-assistant-link" title={m.label} aria-label={m.label} data-testid={`${p}button-nav-assistant-chat`}
                onClick={() => { if (mobile) setMobileMenuOpen(false); window.dispatchEvent(new CustomEvent('nafis:assistant-open', { detail: { first: true } })); }}>
                <Sparkles aria-hidden="true" /><span>{m.label}</span>
              </button>
            ) : null)}
          </div>
        </section>
        {roleLayout.more.length ? (
          <section className={`side-nav-group side-more${moreActive ? ' has-active' : ''}`} key="more" data-testid={`${p}nav-more`}>
            <button className="side-group-toggle" type="button" aria-expanded={moreOpen} aria-controls={`${p}side-more-items`} title="بیشتر" onClick={() => setMoreOpen(o => !o)} data-testid={`button-${p}nav-more`}>
              <MoreHorizontal className="side-group-icon" aria-hidden="true" />
              <span>بیشتر</span>
              {moreActive && !moreOpen ? <i className="side-group-dot" aria-label="صفحهٔ فعلی در «بیشتر» است" /> : null}
              <ChevronDown className="side-group-chevron" aria-hidden="true" />
            </button>
            {moreOpen && <div id={`${p}side-more-items`} className="side-more-items">
              {roleLayout.more.map(g => (
                <div key={g.id} className="side-more-group" data-testid={`${p}nav-more-group-${g.id}`}>
                  {g.label ? <div className="side-group-label side-more-label">{g.label}</div> : null}
                  <div className="side-group-items" role="list">{g.items.map(item => renderNavLink(item, mobile))}</div>
                </div>
              ))}
            </div>}
          </section>
        ) : null}
      </>
    );
  };

  const renderGroups = (mobile: boolean) => roleLayout ? renderRoleMenu(mobile) : visibleNavGroups.map(({ id, label, icon: Icon, items, pinned }) => {
    const expanded = pinned || openGroups.includes(id);
    const hasActive = id === activeGroupId;
    const listId = `${mobile ? 'mobile-' : ''}side-group-${id}`;
    return (
      <section className={`side-nav-group${pinned ? ' is-pinned' : ''}${hasActive ? ' has-active' : ''}`} key={id}>
        {pinned
          ? <div className="side-group-label" id={`${listId}-label`}>{label}</div>
          : <button
            className="side-group-toggle"
            type="button"
            aria-expanded={expanded}
            aria-controls={listId}
            title={label}
            onClick={() => toggleGroup(id)}
            data-testid={`button-${mobile ? 'mobile-' : ''}nav-group-${id}`}
          >
            <Icon className="side-group-icon" aria-hidden="true" />
            <span>{label}</span>
            {hasActive && !expanded ? <i className="side-group-dot" aria-label="صفحهٔ فعلی در این گروه است" /> : null}
            <ChevronDown className="side-group-chevron" aria-hidden="true" />
          </button>}
        {expanded && <div id={listId} className="side-group-items" role="list" aria-labelledby={pinned ? `${listId}-label` : undefined}>{items.map(item => renderNavLink(item, mobile))}</div>}
      </section>
    );
  });

  // SALES-FIXES 480000 (t810u «محدودیت مشتریان من و پرونده‌های من رو فعلا بردار»): with flag.sf480_open_lists on, a locked expert's /customers
  // is «مشتریان من» (own customers only, server-scoped GET /sales-fixes/my-customers) at any step. Other locked pages are unchanged.
  const sfMyCustomers = elLocked && sf.openLists && location === '/customers' ? <MyCustomersPage /> : null;
  const ssLockedPage = sfMyCustomers ?? (ssV2 && elLocked ? (location === '/customers' ? <CustLocked /> : location === '/reminders' ? <RemLocked /> : null) : null);
  if (panelMode) return (
    <DiagnosticsProvider actorId={user?.id ?? 'anon'} isAdmin={user?.role === 'admin'}>
    <NotificationProvider user={user}>
    <DarkThemeBoot userId={user?.id} />
    <main className="app-main hx-panel-main" data-testid="hx-panel-main">
      <DiagnosticPageBoundary key={pageKey(location)}>{elPending ? <div className="el-page" role="status" aria-busy="true" data-testid="el-pending" /> : elLocked && !elPageAllowed(elMe, location) ? <LockdownNotice /> : cqRestricted && !cqAllowed(location) ? <div className="cq-page" data-testid="cq-restricted-guard"><div className="cq-restricted" role="alert"><b>پنل محدود شد</b> · تا وقتی یادآورهای عقب‌افتاده کم نشود این پرونده باز نمی‌شود.</div></div> : children}</DiagnosticPageBoundary>
    </main>
    </NotificationProvider>
    </DiagnosticsProvider>
  );
  if (shellOn) {
    const canRem = user?.role === 'admin' || user?.permissions?.includes('reminders.manage');
    const dndUntil = ssBadges?.dndUntil && Date.parse(ssBadges.dndUntil) > Date.now() ? ssBadges.dndUntil : null;
    const astName = asMine.data?.assistants?.[0]?.name ?? 'دستیار';
    const astUnread = (asMine.data?.assistants ?? []).reduce((a, x) => a + (x.unread ?? 0), 0);
    const astDnd = Boolean(asMine.data?.prefs?.dnd || dndUntil);
    const openAst = () => window.dispatchEvent(new CustomEvent('nafis:assistant-open', { detail: { first: true } }));
    const guard = elPending ? <div className="el-page" role="status" aria-busy="true" data-testid="el-pending" />
      : ssLockedPage ?? (elLocked && !elPageAllowed(elMe, location) ? <LockdownNotice />
      : cqRestricted && !cqAllowed(location) ? <div className="cq-page" data-testid="cq-restricted-guard"><div className="cq-restricted" role="alert"><b>پنل محدود شد</b> · {faNum(cqCfg?.restriction?.overdue ?? 0)} یادآور عقب‌افتاده داری. تا وقتی به {faNum(cqCfg?.restriction?.threshold ?? 0)} یا کمتر برسد فقط یادآورهای عقب‌افتاده باز است.</div><Link className="btn btn-primary" href={dpOnForMe ? '/today' : '/my-queue'}>{dpOnForMe ? 'رفتن به کارهای امروز' : 'رفتن به صف تماس من'}</Link></div>
      : children);
    return (
    <DiagnosticsProvider actorId={user?.id ?? 'anon'} isAdmin={user?.role === 'admin'}>
    <NotificationProvider user={user}>
    <DarkThemeBoot userId={user?.id} />
    <PlanAdvisorHost>
    <div className={`app-shell ssv2${bnv2 ? ' bnv2' : ''}`} data-testid="ss-shell" data-bnv2={bnv2 ? 'on' : 'off'}>
      <SsMain setMainEl={setMainEl} mainEl={mainEl} stickyTop={stickyTop}>
        <header className={`topbar ss-top${shCompact ? ' sh-compact' : ''}`} ref={setTopEl}>
          <Link href={navItems.some(i => i.href === '/today') ? '/today' : '/'} className="ss-brand" aria-label="گروه مالی نفیس — خانه"><img src={nafissLogoUrl} alt="" aria-hidden="true" /><small>پنل مشتریان</small></Link>
          <div className="ss-ttl"><h1 title={topTitleAttr}>{topTitle}</h1>{shPage ? null : <p className={location === '/contracts/final-send' ? 'efs-route-sub' : undefined}>{topSubtitle}</p>}<PageAccessChip location={location} enabled={isAdminUser} /></div>
          <ShellDate />
          <div className="top-actions">
            {sf.openLists && !shCompact ? <SfSearchButton /> : null}
            <VcHeaderBadge />
            <VoipAnywhereFirstFormHost />
            {elLocked && !shCompact ? <span className="ss-lkchip" role="note" aria-label="پنل محدود" data-testid="ss-lkchip"><Lock size={16} aria-hidden="true" /><span className="lt" aria-hidden="true">پنل محدود</span></span> : null}
            <span className={`ss-stx${health?.status === 'ok' ? '' : ' chk'}`} title="پشتیبانی تیم" data-testid="ss-health">{health?.status === 'ok' ? 'در دسترس' : 'در حال بررسی'}</span>
            {shCompact ? null : <DiagnosticsButton />}
            {canRem ? <button type="button" className="icon-button ss-rembtn" aria-label="ثبت یادآور" title="ثبت یادآور" onClick={headerReminder.open} data-testid="button-header-reminder"><Bell size={20} /></button> : null}
            <PageAccessButton location={location} enabled={isAdminUser} />
            <NotificationBell user={user} />
            {hasAssistant && ssMobile ? <button type="button" className="icon-button ss-asttop" data-ss-ast="" aria-label={`چت دستیار (${astName})${astUnread ? `، ${faNum(astUnread)} پیام تازه` : ''}${astDnd ? '، مزاحم نشو روشن' : ''}`} onClick={openAst} data-testid="ss-ast-top">
              <span className="ss-ic ss-avx" aria-hidden="true">{astName.slice(0, 1)}{astUnread ? <b className="ss-bdg n">{faNum(astUnread)}</b> : null}{astDnd ? <span className="ss-moon"><Moon size={13} /></span> : null}</span></button> : null}
            <DropdownMenu dir="rtl">
              <DropdownMenuTrigger asChild>
                <button type="button" className="avatar account-menu-trigger" aria-label="منوی حساب کاربری" title="حساب کاربری" data-testid="avatar-current-user">
                  <UserAvatar userId={user?.id} name={user?.fullName || user?.username || 'کاربر'} size={36} />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" sideOffset={8} className="account-menu-content" data-testid="account-menu">
                <DropdownMenuLabel>
                  <strong className="account-menu-name">{user?.fullName || user?.username || 'کاربر'}</strong>
                  <span className="account-menu-role">{user?.roleName || 'کاربر'}</span>
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                {glassOn ? null : <ThemeSwitcher userId={user?.id} />}{/* t1082 r2: under glass the only theme control is the one in the glass avatar menu */}
                <DropdownMenuItem onSelect={() => setProfileOpen(true)} disabled={logoutMutation.isPending} data-testid="button-open-profile" className="account-menu-item">
                  <Pencil size={16} /> ویرایش کاربر
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={(event) => { event.preventDefault(); logoutMutation.mutate(); }} disabled={logoutMutation.isPending} data-testid="button-logout" className="account-menu-item account-menu-logout">
                  <LogOut size={16} /> {logoutMutation.isPending ? 'در حال خروج…' : 'خروج'}
                </DropdownMenuItem>
                {logoutMutation.isError && <p className="account-menu-error" role="alert">خروج انجام نشد؛ دوباره تلاش کنید.</p>}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </header>
        <DiagnosticPageBoundary key={pageKey(location)}>{guard}</DiagnosticPageBoundary>
      </SsMain>
      <SsNavHost mainEl={mainEl} navItems={navItems} isActive={isNavItemActive} location={location} mobile={ssMobile} locked={elLocked} healthOk={health?.status === 'ok'}
        onLogout={() => logoutMutation.mutate()} logoutPending={logoutMutation.isPending} canRem={Boolean(canRem)} onRemind={headerReminder.open} onProfile={() => setProfileOpen(true)}
        overdue={ssBadges?.reminders.overdue ?? 0} drafts={pendingDrafts} draftsLate={(draftCounts.data?.paidOver24h ?? 0) > 0} team={team.data?.unreadCount ?? 0}
        pendingGoods={pendingGoods} pendingPayments={pendingPayments} callbacks={callbacksBadge.data?.new ?? 0}
        ast={hasAssistant ? { name: astName, unread: astUnread, dnd: astDnd, open: openAst } : null}
        bnv2={bnv2} role={user?.role ?? null} baleUnread={bbMe?.unread ?? 0} hasOwnBaleInbox={Boolean(bbMe?.enabled && (bbMe.view === 'own' || bbMe.view === 'all'))} userId={user ? Number(user.id) : undefined} myWork={mpOn && Boolean(mpMe?.canView)}
        shTools={shCompact ? { search: Boolean(sf.openLists), locked: Boolean(elLocked) } : null} />
      {user ? <AssistantDock user={user as { id: number; role?: string | null; salespersonId?: number | null }} phone={ssMobile} shellV2 slot={null} bottomOffset={0} /> : null}
      {profileOpen && user ? <ProfileModal user={user} onClose={() => setProfileOpen(false)} /> : null}
      {headerReminder.node}
      {sf.openLists ? <SfSearchHost /> : null}
      {user ? <CallQueueHost onModalActive={setCqModalActive} dailyPlan={dpOnForMe} /> : null}
      {user && !sf.noPopups && EL_UIDS.includes(Number(user.id)) && !(location === '/today' || location.startsWith('/today/')) ? <ReminderMustHost userId={Number(user.id)} /> : null}
      {dueReminder && !cqModalActive && !(location === '/today' || location.startsWith('/today/')) ? (
        <Modal title={dueReminder.subject} eyebrow="زمان یادآور رسیده است" onClose={() => setDueReminder(null)} testId="due-reminder">
          <div className="due-reminder">
            <div className="due-reminder-icon"><BellRing size={22} /></div>
            {dueReminder.customerName ? <><div className="due-reminder-customer">مشتری: <CustomerName id={dueReminder.customerId} name={dueReminder.customerName} /></div><div className="due-reminder-customer">کارشناس پرونده: {dueReminder.customerSalespersonName || 'بدون تخصیص'}</div></> : null}
            <p style={{ whiteSpace: 'pre-line' }}>{dueReminder.message}</p>
            <div className="form-footer">
              <button className="btn btn-primary" type="button" onClick={() => setDueReminder(null)} data-testid="button-close-due-reminder">متوجه شدم</button>
              <Link className="btn btn-ghost" href="/reminders" onClick={() => setDueReminder(null)}>مشاهده یادآورها</Link>
            </div>
          </div>
        </Modal>
      ) : null}
    </div>
    </PlanAdvisorHost>
    </NotificationProvider>
    </DiagnosticsProvider>
    );
  }
  return (
    <DiagnosticsProvider actorId={user?.id ?? 'anon'} isAdmin={user?.role === 'admin'}>
    <NotificationProvider user={user}>
    <DarkThemeBoot userId={user?.id} />
    <div className={`app-shell${glassOn ? ' glass-ui' : ''}${xdOn ? ' gl-dock' : ''}`} data-glass={glassOn ? 'on' : undefined} data-xd={xdOn ? 'on' : undefined}>
      {glassOn && xdOn ? (
        <ExpertDock location={location} isActive={isNavItemActive} mainEl={mainEl} healthOk={health?.status === 'ok'}
          onLogout={() => logoutMutation.mutate()} logoutPending={logoutMutation.isPending}
          input={{
            visible: navItems.map((i) => i.href),
            order: glassMe?.dock ?? null,
            hasOwnBaleInbox: Boolean(bbMe?.enabled && (bbMe.view === 'own' || bbMe.view === 'all')),
            labels: Object.fromEntries(navItems.map((i) => [i.href, i.label])),
            badges: {
              '/payment-orders': pendingPayments > 0 ? { n: pendingPayments, tone: 'g', what: 'خرید در انتظار ایجاد دستور پرداخت' } : (awaitingMark.data ?? 0) > 0 ? { n: awaitingMark.data!, tone: 'g', what: 'دستور در انتظار علامت پرداخت' } : null,
              '/loan-applications': pendingDrafts > 0 ? { n: pendingDrafts, tone: (draftCounts.data?.paidOver24h ?? 0) > 0 ? 'r' : 'g', what: 'درخواست در انتظار ثبت' } : null,
              '/reminders': (ssBadges?.reminders.overdue ?? 0) > 0 ? { n: ssBadges!.reminders.overdue, tone: 'r', what: 'یادآور سررسیده' } : null,
              '/bale-bot': (bbMe?.unread ?? 0) > 0 ? { n: bbMe!.unread, tone: 'n', what: 'پیام خوانده‌نشده' } : null,
              '/goods-purchases': pendingGoods > 0 ? { n: pendingGoods, tone: 'r', what: 'مشتری در انتظار ایجاد خرید کالا' } : null,
              '/callback-requests': (callbacksBadge.data?.new ?? 0) > 0 ? { n: callbacksBadge.data!.new, tone: 'r', what: 'درخواست تماس جدید' } : null,
            } satisfies Record<string, XdBadge>,
            chatUnread: (canChat ? unread.data?.count ?? 0 : 0) + (canTeam ? team.data?.unreadCount ?? 0 : 0),
          }}
          assistant={hasAssistant ? { name: asMine.data?.assistants?.[0]?.name ?? 'دستیار', open: () => window.dispatchEvent(new CustomEvent('nafis:assistant-open', { detail: { first: true } })) } : null}
          chat={canChat ? { href: '/chat', n: (unread.data?.count ?? 0) + (canTeam ? team.data?.unreadCount ?? 0 : 0) } : canTeam ? { href: '/internal-chat', n: team.data?.unreadCount ?? 0 } : null} />
      ) : glassOn ? (
        <GlassNav groups={glassGroups} location={location} isActive={isNavItemActive} renderLink={renderNavLink} phone={phone} phoneTabs={glassPhoneTabs}
          user={user ? { id: user.id, name: user.fullName || user.username || 'کاربر', roleName: user.roleName || 'کاربر' } : null} menuAdmin={Boolean(glassMe?.menuAdmin)}
          onProfile={() => setProfileOpen(true)} onLogout={() => logoutMutation.mutate()} logoutPending={logoutMutation.isPending} logoUrl={nafissLogoUrl}
          extra={<div className="nas-slot nas-slot-side" ref={setAsSideSlot} />}
          sheetExtra={<div className="gl-sheet-tools" data-testid="glass-sheet-tools">
            <div className="gl-sheet-tool"><div className="nas-slot nas-slot-sheet" ref={setAsSheetSlot} /><span>دستیار</span></div>
            <div className="gl-sheet-tool"><div className="gl-chat-slot" ref={setChatSheetSlot} /><span>گفتگو</span></div>
          </div>} />
      ) : <aside className="app-sidebar">
        <div className="brand-lockup">
          <img src={nafissLogoUrl} alt="گروه مالی نفیس" />
          <div>
            <strong>گروه مالی نفیس</strong>
            <span>پنل مدیریت مشتریان</span>
          </div>
        </div>
        <nav className="side-nav" aria-label="ناوبری اصلی">
          <div className="side-nav-groups">{renderGroups(false)}</div>
          <div className="mobile-nav-items">
            {mobileQuickNavItems.map(item => renderNavLink(item, true, true))}
            <button ref={moreButton} type="button" className="side-link mobile-nav-more" onClick={() => setMobileMenuOpen(true)} aria-label="بازکردن منوی همهٔ بخش‌ها" aria-haspopup="dialog" aria-expanded={mobileMenuOpen} data-testid="button-mobile-more">
              <Menu aria-hidden="true" /><span>منو</span>
            </button>
          </div>
        </nav>
        <div className="nas-slot nas-slot-side" ref={setAsSideSlot} />
        <div className="side-foot">
          <LifeBuoy size={18} aria-hidden="true" />
          <div>
            <b>پشتیبانی تیم</b>
            <span className={health?.status === 'ok' ? 'is-ok' : ''}>{health?.status === 'ok' ? 'سامانه در دسترس است' : 'در حال بررسی سامانه'}</span>
          </div>
        </div>
      </aside>}
      {!glassOn && mobileMenuOpen && (
        <div className="mobile-nav-overlay">
          <button type="button" className="mobile-nav-backdrop" tabIndex={-1} aria-hidden="true" onClick={() => setMobileMenuOpen(false)} />
          <section ref={drawer} className="mobile-nav-drawer" role="dialog" aria-modal="true" aria-labelledby="mobile-nav-title" data-testid="mobile-nav-drawer">
            <header>
              <img src={nafissLogoUrl} alt="" aria-hidden="true" />
              <strong id="mobile-nav-title">همهٔ بخش‌ها</strong>
              <button ref={closeButton} type="button" className="mobile-nav-close" onClick={() => setMobileMenuOpen(false)} aria-label="بستن منو" data-testid="button-mobile-nav-close"><X size={22} aria-hidden="true" /></button>
            </header>
            {shCompact ? <ShDrawerTools search={Boolean(sf.openLists)} onPick={() => setMobileMenuOpen(false)} /> : null}
            <nav className="mobile-nav-groups" aria-label="همهٔ بخش‌های پنل">{renderGroups(true)}</nav>
          </section>
        </div>
      )}
      <main className={`app-main${stickyTop ? ' sticky-top' : ''}`} ref={setMainEl}>
        <header className={`topbar${shCompact ? ' sh-compact' : ''}`} ref={setTopEl}>
          <div>
            <h1 title={topTitleAttr}>{topTitle}</h1>
            {shPage ? null : <p className={location === '/contracts/final-send' ? 'efs-route-sub' : undefined}>{topSubtitle}</p>}
            <PageAccessChip location={location} enabled={isAdminUser} />
          </div>
          <ShellDate />
          <div className="top-actions">
            {sf.openLists && !shCompact ? <SfSearchButton /> : null}
            <VcHeaderBadge />
            <VoipAnywhereFirstFormHost />
            {shCompact ? null : <DiagnosticsButton />}
            <div className="nas-slot nas-slot-top" ref={setAsTopSlot} />
            <PageAccessButton location={location} enabled={isAdminUser} />
            <NotificationBell user={user} />
            {glassOn ? <div className="gl-chat-slot" ref={setChatTopSlot} /> : null}{/* t1082 r3: chat launcher, right next to «صندوق» */}
            {user?.role === 'admin' || user?.permissions?.includes('reminders.manage') ? <button type="button" className="icon-button" aria-label="ثبت یادآور" title="ثبت یادآور" onClick={headerReminder.open} data-testid="button-header-reminder"><Bell size={20} /></button> : null}
            <DropdownMenu dir="rtl">
              <DropdownMenuTrigger asChild>
                <button type="button" className="avatar account-menu-trigger" aria-label="منوی حساب کاربری" title="حساب کاربری" data-testid="avatar-current-user">
                  <UserAvatar userId={user?.id} name={user?.fullName || user?.username || 'کاربر'} size={36} />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="start" sideOffset={8} className="account-menu-content" data-testid="account-menu">
                <DropdownMenuLabel>
                  <strong className="account-menu-name">{user?.fullName || user?.username || 'کاربر'}</strong>
                  <span className="account-menu-role">{user?.roleName || 'کاربر'}</span>
                </DropdownMenuLabel>
                <DropdownMenuSeparator />
                {glassOn && !xdOn ? null : <ThemeSwitcher userId={user?.id} />}{/* t1082 r2: under glass the only theme control is the one in the glass avatar menu; t1105: the dock has no avatar menu → back here */}
                <DropdownMenuItem onSelect={() => setProfileOpen(true)} disabled={logoutMutation.isPending} data-testid="button-open-profile" className="account-menu-item">
                  <Pencil size={16} /> ویرایش کاربر
                </DropdownMenuItem>
                <DropdownMenuItem onSelect={(event) => { event.preventDefault(); logoutMutation.mutate(); }} disabled={logoutMutation.isPending} data-testid="button-logout" className="account-menu-item account-menu-logout">
                  <LogOut size={16} /> {logoutMutation.isPending ? 'در حال خروج…' : 'خروج'}
                </DropdownMenuItem>
                {logoutMutation.isError && <p className="account-menu-error" role="alert">خروج انجام نشد؛ دوباره تلاش کنید.</p>}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </header>
        <DiagnosticPageBoundary key={pageKey(location)}>{elPending ? <div className="el-page" role="status" aria-busy="true" data-testid="el-pending" /> : sfMyCustomers ?? (elLocked && !elPageAllowed(elMe, location)) ? (sfMyCustomers ?? <LockdownNotice />) : cqRestricted && !cqAllowed(location) ? <div className="cq-page" data-testid="cq-restricted-guard"><div className="cq-restricted" role="alert"><b>پنل محدود شد</b> · {faNum(cqCfg?.restriction?.overdue ?? 0)} یادآور عقب‌افتاده داری. تا وقتی به {faNum(cqCfg?.restriction?.threshold ?? 0)} یا کمتر برسد فقط یادآورهای عقب‌افتاده باز است.</div><Link className="btn btn-primary" href={dpOnForMe ? '/today' : '/my-queue'}>{dpOnForMe ? 'رفتن به کارهای امروز' : 'رفتن به صف تماس من'}</Link></div> : children}</DiagnosticPageBoundary>
      </main>
      {user && (canChat || canTeam) && !onChatPage ? <FloatingChat key={phone ? 'phone' : 'wide'} bottomOffset={phone ? 84 : 20} slot={glassOn ? (phone && !xdOn ? chatSheetSlot : chatTopSlot) : undefined} actor={`staff:${user.id}`} items={[...(canChat ? [{ href: '/chat', label: 'گفتگو با مشتریان', count: unread.data?.count ?? 0 }] : []), ...(canTeam ? [{ href: '/internal-chat', label: 'گفتگوی داخلی', count: team.data?.unreadCount ?? 0 }] : [])]} /> : null}
      {/* «دستیار هوشمند» (HANDOFF §1): avatars portal into the sidebar-bottom slot (desktop) or the top-bar slot next to the bell (phone); renders nothing unless the server lists an assistant for this user. */}
      {user ? <AssistantDock user={user as { id: number; role?: string | null; salespersonId?: number | null }} phone={phone} slot={glassOn ? (xdOn ? asTopSlot : phone ? asSheetSlot : asSideSlot) : undefined} bottomOffset={(phone ? 84 : 20) + 66} /> : null}
      {profileOpen && user ? <ProfileModal user={user} onClose={() => setProfileOpen(false)} /> : null}
      {headerReminder.node}
      {sf.openLists ? <SfSearchHost /> : null}
      {user ? <CallQueueHost onModalActive={setCqModalActive} dailyPlan={dpOnForMe} /> : null}
      {user && !sf.noPopups && EL_UIDS.includes(Number(user.id)) && !(location === '/today' || location.startsWith('/today/')) ? <ReminderMustHost userId={Number(user.id)} /> : null}
      {dueReminder && !cqModalActive && !(location === '/today' || location.startsWith('/today/')) ? (
        <Modal title={dueReminder.subject} eyebrow="زمان یادآور رسیده است" onClose={() => setDueReminder(null)} testId="due-reminder">
          <div className="due-reminder">
            <div className="due-reminder-icon"><BellRing size={22} /></div>
            {dueReminder.customerName ? <><div className="due-reminder-customer">مشتری: <CustomerName id={dueReminder.customerId} name={dueReminder.customerName} /></div><div className="due-reminder-customer">کارشناس پرونده: {dueReminder.customerSalespersonName || 'بدون تخصیص'}</div></> : null}
            <p style={{ whiteSpace: 'pre-line' }}>{dueReminder.message}</p>
            <div className="form-footer">
              <button className="btn btn-primary" type="button" onClick={() => setDueReminder(null)} data-testid="button-close-due-reminder">متوجه شدم</button>
              <Link className="btn btn-ghost" href="/reminders" onClick={() => setDueReminder(null)}>مشاهده یادآورها</Link>
            </div>
          </div>
        </Modal>
      ) : null}
    </div>
    </NotificationProvider>
    </DiagnosticsProvider>
  );
}

/* ---------------- SALES-SHELL v2 (flag.sales_shell_v2.user.<id>) ---------------- */
function SsMain({ children, setMainEl, mainEl, stickyTop }: { children: ReactNode; setMainEl: (el: HTMLElement | null) => void; mainEl: HTMLElement | null; stickyTop: boolean }) {
  const ov = useSsOverlay(mainEl);
  // spec §5: a modal outside <main> makes the page inert (focus can't wander behind it); modals inside main keep working.
  return <main className={`app-main${stickyTop ? ' sticky-top' : ''}`} ref={setMainEl} inert={ov.outsideMain || undefined}>{children}</main>;
}

type SsHostProps = {
  mainEl: HTMLElement | null; navItems: NavItem[]; isActive: (href: string) => boolean; location: string; mobile: boolean; locked: boolean; healthOk: boolean;
  onLogout: () => void; logoutPending: boolean; canRem: boolean; onRemind: () => void; onProfile: () => void;
  overdue: number; drafts: number; draftsLate: boolean; team: number; pendingGoods: number; pendingPayments: number; callbacks: number;
  ast: { name: string; unread: number; dnd: boolean; open: () => void } | null;
  bnv2: boolean; role: string | null; baleUnread: number; hasOwnBaleInbox: boolean;
  userId?: number;
  myWork?: boolean;
  /** social-hub v1.1 compact 390 bar (flag.social_hub_v1 only): tools that left the top bar. null → live behaviour. */
  shTools?: { search: boolean; locked: boolean } | null;
};
const SS_MAIN: Record<string, { key: string; label: string; full: string; testId: string }> = {
  '/today': { key: 'today', label: 'امروز', full: 'کارهای امروز من', testId: 'today' },
  '/customers': { key: 'cust', label: 'مشتریان', full: 'مشتری‌های من', testId: 'cust' },
  '/loan-applications': { key: 'files', label: 'پرونده‌ها', full: 'پرونده‌های وام من', testId: 'files' },
  '/reminders': { key: 'rem', label: 'یادآورها', full: 'یادآورهای من', testId: 'rem' },
  '/messengers': { key: 'msg', label: 'پیام‌رسان‌ها', full: 'گفتگو در پیام‌رسان‌ها', testId: 'msg' },
  '/internal-chat': { key: 'team', label: 'داخلی', full: 'گفتگوی داخلی', testId: 'team' },
};
const SS_ACCOUNT = ['/my-wallet', '/my-performance'];
function SsNavHost(p: SsHostProps) {
  const { pageCounts } = useSiteNotifications();
  const [, setLocation] = useLocation();
  const ov = useSsOverlay(p.mainEl);
  useDockHeight(p.mobile);
  const has = (href: string) => p.navItems.find(i => i.href === href);
  const ic = (I: LucideIcon) => <I size={24} aria-hidden="true" />;
  const n = (href: string) => pageCounts[href] ?? 0;
  // FILES-LOCK (stage 2): cache-only hint; null unless that user's flag.files_lock is on and «بالفعل» tasks remain.
  const { data: ssSession } = useGetAuthSession({ query: { queryKey: getGetAuthSessionQueryKey(), retry: false } });
  const fl = useFilesLockHint(ssSession?.user?.id != null ? Number(ssSession.user.id) : null);
  const slots = applyMyWorkDock(bnv2Slots({ flagOn: p.bnv2, role: p.role, visible: p.navItems.map(i => i.href), hasOwnBaleInbox: p.hasOwnBaleInbox }), Boolean(p.myWork), p.navItems.map(i => i.href));
  const badgeFor = (href: string): SsItem['badge'] => {
    if (fl && (href === '/today' || href === '/')) return { n: fl.remaining, tone: 'r', what: 'تسک بالفعل مانده' };
    if (p.bnv2 && href === '/customers') return null; // §6.3: customers count badge is removed with the dock item
    if (href === '/reminders') return p.overdue ? { n: p.overdue, tone: 'r', what: 'یادآور سررسیده' } : null;
    if (href === '/loan-applications') return p.drafts ? { n: p.drafts, tone: p.draftsLate ? 'r' : 'g', what: 'درخواست در انتظار ثبت' } : null;
    if (href === '/messengers') return n(href) ? { n: n(href), tone: 'n', what: 'پیام تازه' } : null;
    if (href === '/bale-bot') {
      const u = p.baleUnread || n(href) || n('/messengers');
      return u ? { n: u, tone: 'n', what: 'پیام خوانده‌نشده' } : null;
    }
    if (href === '/internal-chat') return p.team ? { n: p.team, tone: 'n', what: 'پیام خوانده‌نشده' } : null;
    if (href === '/goods-purchases') return p.pendingGoods ? { n: p.pendingGoods, tone: 'r', what: 'مشتری در انتظار ایجاد خرید کالا' } : null;
    if (href === '/payment-orders') return p.pendingPayments ? { n: p.pendingPayments, tone: 'r', what: 'خرید در انتظار ایجاد دستور پرداخت' } : null;
    if (href === '/callback-requests') return p.callbacks ? { n: p.callbacks, tone: 'r', what: 'درخواست تماس جدید' } : null;
    return n(href) ? { n: n(href), tone: 'n', what: 'مورد تازه' } : null;
  };
  const metaOf = (href: string) => slots.labels[href] ?? SS_MAIN[href] ?? (href === '/' ? slots.labels['/today'] ?? SS_MAIN['/today'] : null);
  const iconOf = (href: string, fallback: LucideIcon | undefined) => {
    if (p.bnv2 && href === '/bale-bot') return <BaleIcon size={24} />;
    return fallback ? ic(fallback) : <BaleIcon size={24} />;
  };
  const itemOf = (href: string | null): SsItem | null => {
    if (!href) return null;
    const it = has(href);
    if (!it && !(href === '/bale-bot' && p.bnv2 && p.hasOwnBaleInbox)) return null;
    const m = metaOf(href); if (!m) return null;
    const base: SsItem = { ...m, href, icon: iconOf(href, it?.icon), badge: badgeFor(href) };
    return fl && href === '/loan-applications' ? { ...base, lock: true, full: `${m.full}، بسته تا پایان ${faNum(fl.remaining)} تسک بالفعل` } : base;
  };
  const toItems = (hrefs: string[]) => hrefs.map(itemOf).filter((x): x is SsItem => x !== null);
  const astItem: SsItem | null = p.ast && !(p.bnv2 && slots.kind === 'admin') ? { key: 'ast', label: 'دستیار', full: `چت دستیار (${p.ast.name})`, icon: <>{p.ast.name.slice(0, 1)}</>, avatar: true, testId: 'ast', onSelect: p.ast.open, moon: p.ast.dnd,
    badge: p.ast.unread ? { n: p.ast.unread, tone: 'n', what: 'پیام تازه از دستیار' } : null } : null;
  // plan-advisor v1: dock «دستیار» opens the advisor sheet (no FAB). If AI chat is also present, it is «چت هوش مصنوعی» in بیشتر (including admin, who has no AI dock item).
  const paCtl = usePlanAdvisorOptional();
  const paOn = usePaOn();
  const paItem: SsItem | null = paOn && paCtl ? { key: 'pa', label: 'دستیار', full: 'دستیار مشاوره', icon: ic(MessageSquare), testId: 'pa-dock', onSelect: () => paCtl.openSheet() } : null;
  const astOnDock: SsItem | null = paItem ? null : astItem;
  const astInMore: SsItem | null = paItem && p.ast ? { key: 'ast', label: 'چت هوش مصنوعی', full: `چت هوش مصنوعی (${p.ast.name})`, icon: <>{p.ast.name.slice(0, 1)}</>, avatar: true, testId: 'ast', onSelect: p.ast.open, moon: p.ast.dnd,
    badge: p.ast.unread ? { n: p.ast.unread, tone: 'n', what: 'پیام تازه از دستیار' } : null } : null;
  const todayHref = slots.before[0] === '/' || slots.before[0] === '/today' ? slots.before[0] : (itemOf('/today') ? '/today' : itemOf('/') ? '/' : null);
  const lists: SsItem[] = [
    ...toItems(slots.listsFirst),
    ...bnv2Rest(p.navItems.map(i => i.href), slots.used, slots.listsFirst).map(itemOf).filter((x): x is SsItem => x !== null),
  ];
  // flag off: keep the previous «پرونده و پرداخت» bag (everything not on the dock / account).
  const rest: SsItem[] = p.bnv2 ? lists : p.navItems.filter(i => !slots.used.includes(i.href) || (i.href === '/' && todayHref !== '/')).map(i => ({ key: i.href, href: i.href, label: i.label, full: i.label, icon: ic(i.icon), badge: badgeFor(i.href), testId: i.href.replace(/^\//, '').replace(/\//g, '-') || 'home' }));
  const account: SsItem[] = [
    ...SS_ACCOUNT.filter(h => has(h) && !(p.locked && h === '/my-wallet')).map(h => { const i = has(h)!; return { key: h, href: h, label: i.label, full: i.label, icon: ic(i.icon), badge: badgeFor(h), testId: h.slice(1) }; }),
    ...(p.canRem && p.mobile ? [{ key: 'remind', label: 'ثبت یادآور', full: 'ثبت یادآور', icon: ic(Bell), testId: 'remind', onSelect: p.onRemind }] : []),
    { key: 'profile', label: 'ویرایش کاربر', full: 'ویرایش کاربر', icon: ic(Pencil), testId: 'profile', onSelect: p.onProfile },
  ];
  const showAst = Boolean(astOnDock) && slots.kind !== 'admin';
  // t378s1460: while flag.plan_advisor_v1 is ON, 390 tabs are امروز، پرونده‌ها، ربات بله، دستیار، بیشتر. «دستور پرداخت» goes to بیشتر. Flag OFF keeps the live tabs.
  const rawTabs = toItems(slots.tabs);
  const arranged = pa390DockTabs(Boolean(paItem) && p.mobile, rawTabs, [...toItems(slots.daily), ...toItems(slots.after), ...toItems(slots.before)], paItem);
  const tabItems = arranged.tabs;
  const bwsHint = useBwsDockHint(); // «فضای کار بله» (flag.bale_workspace_v1 only): the 390 button that opened Bale shows it
  const movedToMore = arranged.movedToMore;
  const incomingItem: SsItem | null = p.myWork && slots.kind !== 'admin' ? {
    key: 'incoming', label: 'الان مشتری جدید دارم', full: 'الان مشتری جدید دارم: تماس ورودی؛ مشتری قبلی یا جدید، کار جاری عوض نمی‌شود',
    icon: ic(UserPlus), testId: 'incoming',
    onSelect: () => { ssRequestIncoming(); if (p.location !== '/today') setLocation('/today'); },
  } : null;
  const moreRest = [
    ...(incomingItem ? [incomingItem] : []),
    ...movedToMore.filter((t) => !rest.some((r) => r.href && r.href === t.href)),
    ...rest,
    ...(astInMore ? [astInMore] : []),
  ];
  const diag = useDiagnostics();
  const shToolItems: SsItem[] = p.shTools ? [
    ...(p.shTools.search ? [{ key: 'sh-search', label: 'جست‌وجو', full: 'جست‌وجوی مشتری یا پرونده', icon: ic(Search), testId: 'sh-search', onSelect: openSfSearch }] : []),
    ...(diag ? [{ key: 'sh-diag', label: 'گزارش خطا', full: 'گزارش خطا', icon: ic(Bug), testId: 'sh-diag', onSelect: diag.open }] : []),
    ...(p.shTools.locked ? [{ key: 'sh-lock', label: 'پنل محدود', full: 'پنل محدود است', icon: ic(Lock), testId: 'sh-lock', onSelect: () => undefined }] : []),
  ] : [];
  const groupsLive: SsGroup[] = p.bnv2
    ? [ ...(moreRest.length ? [{ title: 'فهرست‌ها', items: moreRest }] : []), { title: 'حساب من', items: account } ]
    : [{ title: 'پرونده و پرداخت', items: moreRest }, { title: 'حساب من', items: account }];
  const groups: SsGroup[] = shToolItems.length ? [...groupsLive, { title: 'ابزارها', items: shToolItems }] : groupsLive;
  const primary = slots.primary ? () => { ssRequestIncoming(); if (p.location !== '/today') setLocation('/today'); } : null;
  const afterItems = [...toItems(slots.after), ...(paItem ? [paItem] : []), ...(showAst && astOnDock ? [astOnDock] : [])];
  const dailyItems = [
    ...toItems(slots.daily).filter((d) => !tabItems.some((t) => t.href && t.href === d.href) && !movedToMore.some((t) => t.href && t.href === d.href)),
    ...(showAst && astOnDock ? [astOnDock] : []),
  ];
  return <SalesShellNav
    before={toItems(slots.before)} after={afterItems} midSep={slots.midSep}
    tabs={tabItems} daily={dailyItems} groups={groups}
    primary={(p.mobile && paItem && tabItems.length >= 4) ? null : primary} isActive={p.isActive} healthOk={p.healthOk} onLogout={p.onLogout} logoutPending={p.logoutPending}
    location={p.location} mobile={p.mobile} blocked={ov.any} userId={p.userId}
    activeHint={bwsHint && p.mobile && p.isActive('/bale-bot') ? { href: '/bale-bot', label: metaOf('/bale-bot')?.label ?? 'ربات بله', icon: <BaleIcon size={24} /> } : null} />;
}

function ProfileModal({ user, onClose }: { user: CrmUser; onClose: () => void }) {
  const queryClient = useQueryClient();
  const [form, setForm] = useState({
    username: user.username,
    fullName: user.fullName ?? '',
    mobile: user.mobile ?? '',
    telegramId: user.telegramId ?? '',
    password: '',
    confirmPassword: '',
  });
  const [formError, setFormError] = useState('');
  const mutation = useUpdateAuthProfile({
    mutation: {
      onSuccess: (session) => {
        queryClient.setQueryData(getGetAuthSessionQueryKey(), session);
        onClose();
      },
    },
  });

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    if (form.password && form.password.length < 8) {
      setFormError('رمز عبور باید حداقل ۸ نویسه باشد.');
      return;
    }
    if (form.password !== form.confirmPassword) {
      setFormError('رمز عبور با تکرار آن مطابقت ندارد.');
      return;
    }
    setFormError('');
    mutation.mutate({
      data: {
        username: form.username.trim(),
        fullName: form.fullName.trim() || null,
        mobile: form.mobile.trim() || null,
        telegramId: form.telegramId.trim() || null,
        ...(form.password ? { password: form.password } : {}),
      },
    });
  };

  return (
    <Modal title="ویرایش پروفایل" eyebrow="حساب کاربری شما" onClose={onClose} testId="profile">
      <form onSubmit={submit}>
        {formError ? <div className="profile-form-error" data-testid="error-profile-validation">{formError}</div> : null}
        {mutation.isError ? <div className="profile-form-error" data-testid="error-profile">ذخیره اطلاعات با مشکل روبه‌رو شد. دوباره تلاش کنید.</div> : null}
        <div className="form-grid">
          <AvatarPicker userId={user.id} name={user.fullName || user.username} endpoint="profile/avatar" testId="profile-avatar" />
          <div className="field">
            <label htmlFor="profile-username">نام کاربری</label>
            <input id="profile-username" value={form.username} minLength={3} maxLength={100} pattern="[A-Za-z0-9._\-]+" dir="ltr" autoComplete="username" required onChange={(event) => setForm({ ...form, username: event.target.value })} data-testid="input-profile-username" />
          </div>
          <div className="field">
            <label htmlFor="profile-telegram">آیدی تلگرام</label>
            <input id="profile-telegram" value={form.telegramId} maxLength={100} dir="ltr" onChange={(event) => setForm({ ...form, telegramId: event.target.value })} placeholder="@username" data-testid="input-profile-telegram" />
          </div>
          <div className="field">
            <label htmlFor="profile-mobile">شماره موبایل</label>
            <input id="profile-mobile" value={form.mobile} maxLength={30} dir="ltr" onChange={(event) => setForm({ ...form, mobile: event.target.value })} placeholder="09xxxxxxxxx" data-testid="input-profile-mobile" />
          </div>
          <div className="field full">
            <label htmlFor="profile-full-name">نام نمایشی</label>
            <input id="profile-full-name" value={form.fullName} maxLength={120} onChange={(event) => setForm({ ...form, fullName: event.target.value })} placeholder="مثال: علی احمدی" data-testid="input-profile-full-name" />
          </div>
          <div className="field">
            <label htmlFor="profile-password">رمز عبور جدید</label>
            <input id="profile-password" type="password" value={form.password} minLength={form.password ? 8 : undefined} maxLength={200} dir="ltr" autoComplete="new-password" onChange={(event) => setForm({ ...form, password: event.target.value })} placeholder="در صورت نیاز وارد کنید" data-testid="input-profile-password" />
          </div>
          <div className="field">
            <label htmlFor="profile-confirm-password">تکرار رمز عبور جدید</label>
            <input id="profile-confirm-password" type="password" value={form.confirmPassword} maxLength={200} dir="ltr" autoComplete="new-password" onChange={(event) => setForm({ ...form, confirmPassword: event.target.value })} data-testid="input-profile-confirm-password" />
          </div>
        </div>
        <p className="profile-form-note">برای حفظ رمز فعلی، دو فیلد رمز عبور را خالی بگذارید. سطح دسترسی فقط توسط مدیر تغییر می‌کند.</p>
        <div className="form-footer">
          <button className="btn btn-primary" type="submit" disabled={mutation.isPending} data-testid="button-save-profile"><Save size={15} />{mutation.isPending ? 'در حال ذخیره...' : 'ذخیره تغییرات'}</button>
          <button className="btn btn-ghost" type="button" onClick={onClose} disabled={mutation.isPending}>انصراف</button>
        </div>
      </form>
    </Modal>
  );
}

export function SkeletonPanel({ rows = 3 }: { rows?: number }) {
  return <div className="panel loading-stack" aria-label="در حال بارگذاری">{Array.from({ length: rows }).map((_, i) => <div className="skeleton loading-line" key={i} />)}</div>;
}

export function ErrorState({ onRetry }: { onRetry: () => void }) {
  return <div className="error-state" data-testid="status-error"><span>دریافت اطلاعات با مشکل روبه‌رو شد. دوباره تلاش کنید.</span><button className="btn btn-ghost" onClick={onRetry} data-testid="button-retry">تلاش دوباره</button></div>;
}

export const statusLabel = (status?: string) => {
  const labels: Record<string, string> = { in_progress: 'در حال انجام', cancelled: 'لغو شده', completed: 'اتمام' };
  return labels[status ?? ''] ?? status ?? 'نامشخص';
};

export const initials = (name?: string) => (name ?? 'مشتری').split(' ').slice(0, 2).map((part) => part[0]).join('');

export const formatDate = (date?: string | null) => {
  if (!date) return '—';
  const value = new Date(date);
  if (Number.isNaN(value.getTime())) return date;
  return new Intl.DateTimeFormat('fa-IR-u-ca-persian', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'Asia/Tehran' }).format(value);
};

export const formatDateTime = (date?: string | null) => {
  if (!date) return '—';
  const value = new Date(date);
  if (Number.isNaN(value.getTime())) return date;
  return new Intl.DateTimeFormat('fa-IR-u-ca-persian', { month: 'short', day: 'numeric', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Tehran' }).format(value);
};

export function Priority({ value }: { value?: number | null }) {
  if (value === null || value === undefined) return <div className="priority" aria-label="بدون اولویت" data-testid="priority-null"><span style={{fontSize: 10, color: '#94a3b8'}}>بدون اولویت</span></div>;
  return <div className="priority" aria-label={`اولویت ${value}`} data-testid={`priority-${value}`}>{[1, 2, 3].map((n) => <i key={n} className={n <= value ? 'on' : ''} />)}</div>;
}