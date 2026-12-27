import BulkSmsPage from '@/features/admin-bulk-sms/BulkSmsPage';
import { type ReactNode, Suspense, lazy, useEffect, useRef } from 'react';
import FilesGate from "@/features/files-carousel/FilesGate";
import { QueryClient, QueryClientProvider, useQueryClient } from '@tanstack/react-query';
import { ErrorBoundary } from '@/components/error-boundary';
import { Toaster } from '@/components/ui/toaster';
import { TooltipProvider } from '@/components/ui/tooltip';
import NotFound from '@/pages/not-found';
import { MergedRedirect, SalesAdminGate } from '@/features/sales-manager-console/MergedRedirect';
import { CrmShell } from '@/components/CrmShell';
import { MonitoringAgent } from '@/features/user-monitoring/MonitoringAgent'; // t1227 «مانیتورینگ کاربران»
import { TransferNotice } from '@/features/nonp1/TransferNotice';
import LoginPage from '@/pages/Login';
import { baleNavVisible } from '@/features/bale/api';
import { sfScope } from '@/features/smart-filing/access';
import '@/features/social-monitor-reports.css';
import { startModalOpenWatcher } from '@/lib/modal-open-signal'; // t1113 r2
import '@/lib/modal-open-dock.css';
import { usePageAccessMe, paDecide } from '@/features/page-access/api';
import { VoipProvider } from '@/components/voip/VoipProvider';
import { AfterCallPopup } from '@/components/voip/AfterCallPopup';
import { NewsPopupHost } from '@/features/news-popup/NewsPopupHost'; // t1113 «خبر فوری» / «اعلام عمومی» popup queue (both flags OFF → renders nothing)
import { S132bLayer } from '@/features/voip-call/S132bLayer'; // SIMOTEL-132 B: renders nothing unless flag.simotel132b is on
import { AttendanceBoardPage, AttendanceReportPage, AttendanceSettingsPage, AttendanceStaffPage } from '@/features/attendance/AttendancePages';
import { VoipDock } from '@/components/voip/VoipDock';
import { PageLoaderBridge, PageLoaderSuspense } from '@/lib/page-loader/PageLoaderBridge';
import { LockdownRedirect } from '@/features/expert-lockdown/LockdownRedirect';
import { shouldRetryQuery } from '@/features/expert-lockdown/guard';
import {
  Route,
  Switch,
  useLocation,
  Router as WouterRouter,
  Redirect,
} from 'wouter';
import { useGetAuthSession, getGetAuthSessionQueryKey } from '@workspace/api-client-react';

// perf t1018: route pages load on demand (was one 5.3 MB bundle).
const LinksAdmin = lazy(() => import('@/features/link-page/LinksAdmin'));
const SalesTeamsPage = lazy(() => import('@/features/sales-teams/SalesTeamsPage'));
const SalesManagerConsolePage = lazy(() => import('@/features/sales-manager-console/SalesManagerConsolePage'));
const SalesExcelTasksPage = lazy(() => import('@/features/sales-excel-tasks/SalesExcelTasksPage'));
const BaleBotInbox = lazy(() => import('@/features/bale-bot/BaleBotInbox'));
const SocialChannelsPage = lazy(() => import('@/features/social-bots/SocialChannelsPage')); // t1154 (flag.social_channels_v1)
const BaleBotAdmin = lazy(() => import('@/features/bale-bot/BaleBotAdminPage'));
const BwsAutomationPage = lazy(() => import('@/features/bale-workspace/Admin').then(m => ({ default: m.BwsAutomationPage })));
const BwsTrainingPage = lazy(() => import('@/features/bale-workspace/Admin').then(m => ({ default: m.BwsTrainingPage })));
const Dashboard = lazy(() => import('@/pages/Dashboard'));
const MenuManagerPage = lazy(() => import('@/features/glass-ui/MenuManagerPage')); // t1082 «مدیریت منوها»: NotFound while flag.crm_glass_ui_v1 is OFF; plain admin only (server 403)
const Customers = lazy(() => import('@/pages/Customers'));
const MyTransfers = lazy(() => import('@/pages/MyTransfers'));
const MyPerformance = lazy(() => import('@/pages/MyPerformance'));
const SalesAssistSettings = lazy(() => import('@/pages/SalesAssistSettings'));
const MyQueuePage = lazy(() => import('@/features/call-queue/MyQueue'));
const CallTranscriptView = lazy(() => import('@/features/call-transcripts/CallView'));
const CallCenterReport = lazy(() => import('@/features/call-transcripts/CallCenterReport'));
const CsMgrReport = lazy(() => import('@/features/call-summary-fields/MgrReport'));
const TodayPage = lazy(() => import('@/features/daily-plan/TodayPage'));
const TodaySplitGate = lazy(() => import('@/features/today-split/TodaySplit'));
const DpBoardPage = lazy(() => import('@/features/daily-plan/AdminPages').then(m => ({ default: m.DpBoardPage })));
const DpCapacityPage = lazy(() => import('@/features/daily-plan/AdminPages').then(m => ({ default: m.DpCapacityPage })));
const DpExpertListPage = lazy(() => import('@/features/daily-plan/AdminPages').then(m => ({ default: m.DpExpertListPage })));
const DpReportPage = lazy(() => import('@/features/daily-plan/AdminPages').then(m => ({ default: m.DpReportPage })));
const DpSettingsPage = lazy(() => import('@/features/daily-plan/AdminPages').then(m => ({ default: m.DpSettingsPage })));
const CallQueueDisciplinePage = lazy(() => import('@/features/call-queue/AdminPages').then(m => ({ default: m.CallQueueDisciplinePage })));
const CallQueueEventsPage = lazy(() => import('@/features/call-queue/AdminPages').then(m => ({ default: m.CallQueueEventsPage })));
const CallQueueSettingsPage = lazy(() => import('@/features/call-queue/AdminPages').then(m => ({ default: m.CallQueueSettingsPage })));
const DefaultOwnerSettings = lazy(() => import('@/pages/DefaultOwnerSettings'));
const LeadAnnotator = lazy(() => import('@/pages/LeadAnnotator'));
const CustomerDetail = lazy(() => import('@/pages/CustomerDetail'));
const Reminders = lazy(() => import('@/pages/Reminders'));
const Calls = lazy(() => import('@/pages/Calls'));
const Consultations = lazy(() => import('@/pages/Consultations'));
const CallbackRequests = lazy(() => import('@/pages/CallbackRequests'));
const LoanPlans = lazy(() => import('@/pages/LoanPlans'));
const FinalSendPage = lazy(() => import('@/features/emzame-final-send/FinalSendPage')); // t1228 «ارسال نهایی قراردادها» (admin + sales manager; server checks the role)
const AnnouncementsPage = lazy(() => import('@/features/news-popup/AnnouncementsPage')); // t1113 «اعلام عمومی» (flag.crm_announcements_v1, announcements.publish)
const MonitoringPage = lazy(() => import('@/features/user-monitoring/MonitoringPage')); // t1227 «مانیتورینگ کاربران» (flag.user_monitoring_v1, users.monitor)
const DocumentCatalogPage = lazy(() => import('@/features/document-catalog/CatalogPage')); // t1050 (flag.bale_doc_tagging_v1)
const LoanApplications = lazy(() => import('@/pages/LoanApplications'));
const LoanApplicationDetail = lazy(() => import('@/pages/LoanApplicationDetail'));
const Users = lazy(() => import('@/pages/Users'));
const Contracts = lazy(() => import('@/pages/Contracts'));
const NotificationSettingsPage = lazy(() => import('@/pages/NotificationSettings'));
const WalletManagement = lazy(() => import('@/pages/WalletManagement'));
const PhonePage = lazy(() => import('@/pages/Phone'));
const Releases = lazy(() => import('@/pages/Releases'));
const AssistantsSettings = lazy(() => import('@/pages/AssistantsSettings'));
const BaleSettings = lazy(() => import('@/pages/BaleSettings'));
const BaleAutoreply = lazy(() => import('@/pages/BaleAutoreply'));
const WalletTopUp = lazy(() => import('@/pages/WalletTopUp'));
const GoodsPurchases = lazy(() => import('@/pages/GoodsPurchases'));
const GoodsPurchaseDetail = lazy(() => import('@/pages/GoodsPurchaseDetail'));
const PaymentOrders = lazy(() => import('@/pages/PaymentOrders'));
const BankAccounts = lazy(() => import('@/pages/BankAccounts'));
const Accounting = lazy(() => import('@/pages/Accounting'));
const LedgerReports = lazy(() => import('@/features/gl/LedgerReports'));
const SalesCommissions = lazy(() => import('@/pages/SalesCommissions'));
const StaffWallet = lazy(() => import('@/features/staff-wallet/StaffWallet'));
const ManualVerifications = lazy(() => import('@/pages/ManualVerifications'));
const CreditRankOverrides = lazy(() => import('@/pages/CreditRankOverrides'));
const VoiceNotesUsage = lazy(() => import('@/features/voice-notes/VoiceNotesUsage'));
const SmartFilingJobs = lazy(() => import('@/features/smart-filing/SmartFilingJobs'));
const SmartFilingJob = lazy(() => import('@/features/smart-filing/SmartFilingJob'));
const InstagramInbox = lazy(() => import('@/pages/InstagramInbox'));
const MessengersPage = lazy(() => import('@/pages/Messengers'));
const SocialMonitorReports = lazy(() => import('@/features/SocialMonitorReports').then(m => ({ default: m.SocialMonitorReports })));
const MobileCalls = lazy(() => import('@/pages/MobileCalls'));
const SalesReports = lazy(() => import('@/pages/SalesReports'));
const CustomerSegmentsPage = lazy(() => import('@/features/customer-segments/CustomerSegmentsPage'));
const BaleBroadcastPage = lazy(() => import('@/features/bale-broadcast/BroadcastPage')); // t1122 (flag.bale_broadcast_v1, OFF → «not available» card; nav hidden)
const SalesPerformancePage = lazy(() => import('@/features/sales-performance/SalesPerformancePage'));
const SalesKpiPage = lazy(() => import('@/features/sales-kpi/SalesKpiPage'));
const SiteAnalyticsPage = lazy(() => import('@/features/site-analytics/SiteAnalyticsPage'));
const MyWorkPage = lazy(() => import('@/features/my-performance-v11/MyWorkPage'));
const SocialHubPage = lazy(() => import('@/features/social-hub/SocialHubPage').then(m => ({ default: m.SocialHubPage })));
const SocialHubAccessRoute = lazy(() => import('@/features/social-hub/SocialHubPage').then(m => ({ default: m.SocialHubAccessRoute })));
const StaffChatPage = lazy(() => import('@/chat/StaffChatPage'));
const InternalChatPage = lazy(() => import('@/internal-chat/InternalChatPage'));
const CustomerPortal = lazy(() => import('@/customer-portal/Portal'));

const queryClient = new QueryClient({
  defaultOptions: {
    // perf t1019: a query fetched in the last 5 s is not refetched again just because another component mounted it
    // (first load mounted the shell twice and refetched ~12 calls). Polls (refetchInterval), invalidations after saves
    // and per-query staleTime overrides are unchanged.
    queries: { retry: shouldRetryQuery, staleTime: 5_000 },
    mutations: { retry: false },
  },
});
// Retain list preferences until logout/auth change clears this client.
queryClient.setQueryDefaults(['table-view-state'], { gcTime: Infinity });

const basePath = import.meta.env.BASE_URL.replace(/\/$/, "");

function AuthStateQueryClientCacheInvalidator({ userId }: { userId: number | undefined | null }) {
  const queryClient = useQueryClient();
  const prevUserIdRef = useRef<number | null | undefined>(undefined);

  useEffect(() => {
    if (
      prevUserIdRef.current !== undefined &&
      prevUserIdRef.current !== userId
    ) {
      queryClient.clear();
    }
    prevUserIdRef.current = userId;
  }, [userId, queryClient]);

  return null;
}

function LoadingSplash() {
  return (
    <div className="min-h-[100dvh] bg-[#f3f5f8] flex flex-col items-center justify-center font-sans relative overflow-hidden" dir="rtl">
      <img
        src={`${import.meta.env.BASE_URL}nafiss-financial-logo.png`}
        alt="گروه مالی نفیس"
        className="w-48 h-auto object-contain animate-pulse"
      />
    </div>
  );
}

function HomeRoute() {
  const { data: session, isLoading } = useGetAuthSession({
    query: { queryKey: getGetAuthSessionQueryKey(), retry: false },
  });

  if (isLoading) return <LoadingSplash />;
  
  if (session?.user) {
    const permissions = session.user.permissions ?? [];
    if (session.user.role !== 'admin' && !permissions.includes('dashboard.view')) {
      const firstAllowed = [
        ['customers.view', '/customers'],
        ['reminders.view', '/reminders'],
        ['calls.view', '/calls'],
        ['consultations.view', '/consultations'],
        ['loan_plans.view', '/loan-plans'],
        ['goods_purchases.view', '/goods-purchases'],
        ['payment_orders.view', '/payment-orders'],
        ['goods_finance.view', '/sales-commissions'],
        ['bank_accounts.view', '/bank-accounts'],
        ['accounting.view', '/accounting'],
        ['contracts.view', '/contracts'],
        ['users.view', '/users'],
        ['notifications.view', '/settings/notifications'],
      ].find(([permission]) => permissions.includes(permission));
      return <Redirect to={firstAllowed?.[1] ?? '/login'} />;
    }
    return (
      <>
        <NewsPopupHost />
        <CrmShell>
          <Dashboard />
        </CrmShell>
      </>
    );
  }
  
  return <Redirect to="/login" />;
}

function ProtectedRoute({ children }: { children: ReactNode }) {
  const { data: session, isLoading } = useGetAuthSession({
    query: { queryKey: getGetAuthSessionQueryKey(), retry: false },
  });

  if (isLoading) return <LoadingSplash />;

  if (session?.user) {
    return <>{children}</>;
  }

  return <Redirect to="/login" />;
}

function AdminOnlyRoute({ children }: { children: ReactNode }) {
  const { data: session, isLoading } = useGetAuthSession({
    query: { queryKey: getGetAuthSessionQueryKey(), retry: false },
  });
  // «دسترسی این صفحه» v1 (flag.page_access_v1): a non-admin with a grant on this admin page may open it. OFF → same redirect as before.
  const [paLoc] = useLocation();
  const paMe = usePageAccessMe(Boolean(session?.user) && session?.user.role !== 'admin');
  if (isLoading) return <LoadingSplash />;
  if (!session?.user) return <Redirect to="/login" />;
  if (session.user.role !== 'admin') {
    if (paMe.isLoading) return <LoadingSplash />;
    if (paDecide(paMe.data, paLoc, [], false) !== true) return <Redirect to="/" />;
  }
  return <>{children}</>;
}

/** Plain سامانه admin only (excludes «مدیر فروش», whose session role is also admin). */
function PlainAdminRoute({ children }: { children: ReactNode }) {
  const { data: session, isLoading } = useGetAuthSession({
    query: { queryKey: getGetAuthSessionQueryKey(), retry: false },
  });
  if (isLoading) return <LoadingSplash />;
  if (!session?.user) return <Redirect to="/login" />;
  const u = session.user as { role?: string; salesManager?: boolean; baseRole?: string };
  const plain = u.role === 'admin' && !u.salesManager && u.baseRole !== 'sales_manager';
  if (!plain) return <Redirect to={u.role === 'admin' ? '/attendance' : '/'} />;
  return <>{children}</>;
}

function SmartFilingRoute({ children }: { children: ReactNode }) {
  const { data: session, isLoading } = useGetAuthSession({
    query: { queryKey: getGetAuthSessionQueryKey(), retry: false },
  });
  if (isLoading) return <LoadingSplash />;
  if (!session?.user) return <Redirect to="/login" />;
  if (!sfScope(session.user as { role?: string; salespersonId?: number | null })) return <Redirect to="/" />;
  return <>{children}</>;
}

function BaleRoute({ children }: { children: ReactNode }) {
  const { data: session, isLoading } = useGetAuthSession({
    query: { queryKey: getGetAuthSessionQueryKey(), retry: false },
  });
  if (isLoading) return <LoadingSplash />;
  if (!session?.user) return <Redirect to="/login" />;
  if (!baleNavVisible(session.user as { id?: number; role?: string; salespersonId?: number | null })) return <Redirect to="/" />;
  return <>{children}</>;
}

function PermissionRoute({ permission, children }: { permission: string | string[]; children: ReactNode }) {
  const { data: session, isLoading } = useGetAuthSession({
    query: { queryKey: getGetAuthSessionQueryKey(), retry: false },
  });
  const [paLoc] = useLocation();
  const paMe = usePageAccessMe(Boolean(session?.user) && session?.user.role !== 'admin');
  if (isLoading) return <LoadingSplash />;
  if (!session?.user) return <Redirect to="/login" />;
  const needed = Array.isArray(permission) ? permission : [permission];
  if (session.user.role !== 'admin') {
    const today = needed.some((p) => session.user.permissions?.includes(p));
    // «دسترسی این صفحه» v1: «بستن» closes, and a permission page opens only by its own grant / the role's own permission.
    if (!today && paMe.isLoading) return <LoadingSplash />;
    if (!(paDecide(paMe.data, paLoc, needed, today) ?? today)) return <Redirect to="/" />;
  }
  return <>{children}</>;
}

function RoutedErrorBoundary({ children }: { children: ReactNode }) {
  const [location] = useLocation();
  return <ErrorBoundary resetKey={location}>{children}</ErrorBoundary>;
}

function AppWithRoutes() {
  const { data: session } = useGetAuthSession({
    query: { queryKey: getGetAuthSessionQueryKey(), retry: false },
  });
  
  return (
    <>
      <AuthStateQueryClientCacheInvalidator userId={session?.user?.id} />
      <TooltipProvider>
        <VoipProvider>
          <AfterCallPopup />
          <S132bLayer />
          <Switch>
            <Route path="/" component={HomeRoute} />
            <Route path="/login" component={LoginPage} />
            <Route path="/wallet/top-up/result" component={WalletTopUp} />
            <Route path="/wallet/top-up" component={WalletTopUp} />
            <Route path={/^\/~[A-Za-z0-9_-]{14}\/?$/} component={WalletTopUp} />
            
            <Route>
              <ProtectedRoute>
                <NewsPopupHost />
                <MonitoringAgent />
                <RoutedErrorBoundary>
                  <CrmShell>
                    <Switch>
                      <Route path="/chat"><PermissionRoute permission="customers.view"><StaffChatPage /></PermissionRoute></Route>
                      <Route path="/internal-chat"><PermissionRoute permission="internal_chat.use"><InternalChatPage /></PermissionRoute></Route>
                      <Route path="/customers"><PermissionRoute permission="customers.view"><Customers /></PermissionRoute></Route>
                      <Route path="/my-transfers"><PermissionRoute permission="customers.view"><MyTransfers /></PermissionRoute></Route>
                      <Route path="/my-performance"><PermissionRoute permission="customers.view"><MyPerformance /></PermissionRoute></Route>
                      <Route path="/mobile-calls"><PermissionRoute permission="calls.view"><MobileCalls /></PermissionRoute></Route>
                      <Route path="/customers/:id"><PermissionRoute permission="customers.view"><CustomerDetail /></PermissionRoute></Route>
                      <Route path="/wallet-management"><PermissionRoute permission={['wallets.view', 'payment_orders.pay']}><WalletManagement /></PermissionRoute></Route>
                      <Route path="/reminders"><PermissionRoute permission="reminders.view"><Reminders /></PermissionRoute></Route>
                      <Route path="/calls"><PermissionRoute permission="calls.view"><Calls /></PermissionRoute></Route>
                      <Route path="/call-view/:id"><PermissionRoute permission="calls.view"><CallTranscriptView /></PermissionRoute></Route>
                      <Route path="/call-center"><AdminOnlyRoute><CallCenterReport /></AdminOnlyRoute></Route>
                      <Route path="/cs-report"><AdminOnlyRoute><CsMgrReport /></AdminOnlyRoute></Route>
                      <Route path="/instagram-inbox"><InstagramInbox /></Route>
                      <Route path="/phone"><PermissionRoute permission="calls.view"><PhonePage /></PermissionRoute></Route>
                      <Route path="/consultations"><PermissionRoute permission="consultations.view"><Consultations /></PermissionRoute></Route>
                      <Route path="/callback-requests"><PermissionRoute permission="callbacks.view"><CallbackRequests /></PermissionRoute></Route>
                    <Route path="/loan-plans"><PermissionRoute permission="loan_plans.view"><LoanPlans /></PermissionRoute></Route>
                    <Route path="/announcements"><PermissionRoute permission="announcements.publish"><AnnouncementsPage /></PermissionRoute></Route>
                    <Route path="/user-monitoring"><MonitoringPage /></Route>
                    <Route path="/document-catalog"><AdminOnlyRoute><DocumentCatalogPage /></AdminOnlyRoute></Route>
                    <Route path="/loan-applications"><PermissionRoute permission="loan_applications.view"><FilesGate><LoanApplications /></FilesGate></PermissionRoute></Route>
                    <Route path="/loan-applications/:id"><PermissionRoute permission="loan_applications.view"><LoanApplicationDetail /></PermissionRoute></Route>
                    <Route path="/goods-purchases"><PermissionRoute permission="goods_purchases.view"><GoodsPurchases /></PermissionRoute></Route>
                    <Route path="/goods-purchases/:id"><PermissionRoute permission="goods_purchases.view"><GoodsPurchaseDetail /></PermissionRoute></Route>
                    <Route path="/payment-orders"><PermissionRoute permission="payment_orders.view"><PaymentOrders /></PermissionRoute></Route>
                    <Route path="/payment-orders/:id"><PermissionRoute permission="payment_orders.view"><PaymentOrders /></PermissionRoute></Route>
                    <Route path="/bank-accounts"><PermissionRoute permission={['bank_accounts.view', 'bank_accounts.manage']}><BankAccounts /></PermissionRoute></Route>
                    <Route path="/accounting/ledger"><PermissionRoute permission="accounting.view"><LedgerReports /></PermissionRoute></Route>
                    <Route path="/accounting"><PermissionRoute permission="accounting.view"><Accounting /></PermissionRoute></Route>
                    <Route path="/sales-reports"><SalesReports /></Route>
                    <Route path="/customer-segments"><CustomerSegmentsPage /></Route>
                    <Route path="/bale-broadcast/new"><BaleBroadcastPage /></Route>
                    <Route path="/bale-broadcast"><BaleBroadcastPage /></Route>
                    <Route path="/sales-performance/expert/:id"><SalesPerformancePage /></Route>
                    <Route path="/sales-performance"><SalesPerformancePage /></Route>
                    <Route path="/sales-kpi"><SalesKpiPage /></Route>
                    <Route path="/site-analytics"><SiteAnalyticsPage /></Route>
                    <Route path="/my-work"><MyWorkPage /></Route>
                    <Route path="/social-hub/bots/:id/access">{(params) => <SocialHubAccessRoute params={params as { id: string }} />}</Route>
                    <Route path="/social-hub"><SocialHubPage /></Route>
                    <Route path="/sales-commissions"><PermissionRoute permission="goods_finance.view"><SalesCommissions /></PermissionRoute></Route>
                    <Route path="/my-wallet"><PermissionRoute permission="goods_finance.view"><StaffWallet /></PermissionRoute></Route>
                    <Route path="/messengers"><PermissionRoute permission="internal_chat.use"><MessengersPage /></PermissionRoute></Route>
                     <Route path="/manual-verifications"><AdminOnlyRoute><ManualVerifications /></AdminOnlyRoute></Route>
                    <Route path="/credit-rank-overrides"><AdminOnlyRoute><CreditRankOverrides /></AdminOnlyRoute></Route>
                    <Route path="/contracts/final-send"><PermissionRoute permission="contracts.view"><FinalSendPage /></PermissionRoute></Route>
                    <Route path="/contracts"><PermissionRoute permission="contracts.view"><Contracts /></PermissionRoute></Route>
                    <Route path="/users">
                      <PermissionRoute permission="users.view"><Users /></PermissionRoute>
                    </Route>
                    <Route path="/settings/notifications">
                      <PermissionRoute permission="notifications.view"><NotificationSettingsPage /></PermissionRoute>
                    </Route>
                    <Route path="/smart-filing">
                      <SmartFilingRoute><SmartFilingJobs /></SmartFilingRoute>
                    </Route>
                    <Route path="/smart-filing/jobs/:id">
                      <SmartFilingRoute><SmartFilingJob /></SmartFilingRoute>
                    </Route>
                    <Route path="/voice-notes-usage">
                      <AdminOnlyRoute><VoiceNotesUsage /></AdminOnlyRoute>
                    </Route>
                    <Route path="/social-monitor-reports">
                      <AdminOnlyRoute><SocialMonitorReports /></AdminOnlyRoute>
                    </Route>
                    <Route path="/sales-assist-settings"><MergedRedirect><AdminOnlyRoute><SalesAssistSettings /></AdminOnlyRoute></MergedRedirect></Route>
                    <Route path="/my-queue"><PermissionRoute permission="customers.view"><MyQueuePage /></PermissionRoute></Route>
                    {/* crm-daily-plan «کارهای امروز»: pages answer «فعال نیست» while flag.daily_plan is OFF; the server enforces everything */}
                    <Route path="/today"><PermissionRoute permission="customers.view"><TodaySplitGate><TodayPage /></TodaySplitGate></PermissionRoute></Route>
                    <Route path="/daily-plans"><MergedRedirect><AdminOnlyRoute><DpBoardPage /></AdminOnlyRoute></MergedRedirect></Route>
                    <Route path="/daily-plans/report"><AdminOnlyRoute><DpReportPage /></AdminOnlyRoute></Route>
                    <Route path="/daily-plans/settings"><MergedRedirect><AdminOnlyRoute><DpSettingsPage /></AdminOnlyRoute></MergedRedirect></Route>
                    <Route path="/daily-plans/expert/:sp/:date"><MergedRedirect><AdminOnlyRoute><DpExpertListPage /></AdminOnlyRoute></MergedRedirect></Route>
                    <Route path="/daily-plans/capacity/:sp"><MergedRedirect><AdminOnlyRoute><DpCapacityPage /></AdminOnlyRoute></MergedRedirect></Route>
                    <Route path="/settings/call-queue"><MergedRedirect><AdminOnlyRoute><CallQueueSettingsPage /></AdminOnlyRoute></MergedRedirect></Route>
                    <Route path="/call-queue-events"><AdminOnlyRoute><CallQueueEventsPage /></AdminOnlyRoute></Route>
                    <Route path="/settings/links"><LinksAdmin /></Route>
                    <Route path="/sales-teams"><MergedRedirect><SalesTeamsPage /></MergedRedirect></Route>
                    <Route path="/sales-team-admin"><MergedRedirect><SalesManagerConsolePage /></MergedRedirect></Route>
                    {/* «مدیریت فروش» v1.2: only while flag.sales_admin_merge_v12 is ON; otherwise the usual «not found» */}
                    <Route path="/sales-excel-tasks" component={SalesExcelTasksPage} />
          <Route path="/sales-admin"><SalesAdminGate fallback={<NotFound />}><SalesManagerConsolePage /></SalesAdminGate></Route>
                    {/* «فضای کار بله» v1.0: pages answer «فعال نیست» while flag.bale_workspace_v1 is OFF; manager-only on the server */}
                    <Route path="/bale-workspace/automation"><BwsAutomationPage /></Route>
                    <Route path="/bale-workspace/training"><BwsTrainingPage /></Route>
                    <Route path="/bale-bot/admin"><MergedRedirect><BaleBotAdmin /></MergedRedirect></Route>{/* bale v1.1: pages render nothing (redirect) while flag.bale_bot is OFF */}
                    <Route path="/bale-bot/:id?"><BaleBotInbox /></Route>
                    <Route path="/social-channels"><SocialChannelsPage /></Route>
                    <Route path="/settings/default-owner"><MergedRedirect><AdminOnlyRoute><DefaultOwnerSettings /></AdminOnlyRoute></MergedRedirect></Route>
                    {/* lead_annotator: the page itself checks /api/lead-annotator/me; the server enforces everything */}
                    <Route path="/lead-annotator"><LeadAnnotator /></Route>
                    <Route path="/call-queue-discipline"><MergedRedirect><AdminOnlyRoute><CallQueueDisciplinePage /></AdminOnlyRoute></MergedRedirect></Route>
                    <Route path="/settings/assistants">
                      <AdminOnlyRoute><AssistantsSettings /></AdminOnlyRoute>
                    </Route>
                    <Route path="/settings/bale">
                      <BaleRoute><BaleSettings /></BaleRoute>
                    </Route>
                    <Route path="/bale/autoreply">
                      <BaleRoute><BaleAutoreply /></BaleRoute>
                    </Route>
                    <Route path="/settings/menus"><MenuManagerPage /></Route>
                    <Route path="/admin/bulk-sms"><AdminOnlyRoute><BulkSmsPage /></AdminOnlyRoute></Route>
                    <Route path="/settings/releases">
                      <AdminOnlyRoute><Releases /></AdminOnlyRoute>
                    </Route>
                    <Route path="/attendance/settings"><PlainAdminRoute><AttendanceSettingsPage /></PlainAdminRoute></Route>
                    <Route path="/attendance/staff"><PlainAdminRoute><AttendanceStaffPage /></PlainAdminRoute></Route>
                    <Route path="/attendance/report"><AdminOnlyRoute><AttendanceReportPage /></AdminOnlyRoute></Route>
                    <Route path="/attendance"><AdminOnlyRoute><AttendanceBoardPage /></AdminOnlyRoute></Route>
                    <Route component={NotFound} />
                  </Switch>
                </CrmShell>
              </RoutedErrorBoundary>
            </ProtectedRoute>
          </Route>
        </Switch>
        <VoipDock />
        </VoipProvider>
        <Toaster />
        {session?.user ? <TransferNotice isAdmin={session.user.role === 'admin'} /> : null}
      </TooltipProvider>
    </>
  );
}

function App() {
  useEffect(() => startModalOpenWatcher(), []);
  return (
    <QueryClientProvider client={queryClient}>
      <WouterRouter base={basePath}>
        {/* Full-screen loader on route changes that wait on data / lazy chunks (portal + staff); see PageLoaderBridge */}
        <PageLoaderBridge />
        <LockdownRedirect />
        <Suspense fallback={<PageLoaderSuspense />}>
          <AppEntry />
        </Suspense>
      </WouterRouter>
    </QueryClientProvider>
  );
}

function AppEntry() {
  const [location] = useLocation();
  // Customer auth is isolated from staff session, permission checks, shell and VoIP.
  return location === '/customer' || location.startsWith('/customer/')
    ? <CustomerPortal />
    : <AppWithRoutes />;
}

export default App;