import { Router, type IRouter } from "express";
import baleBroadcastRouter from "./bale-broadcast";
import adminBulkSmsRouter from "./admin-bulk-sms";
import socialBotsRouter from "./social-bots";
import healthRouter from "./health";
import crmRouter from "./crm";
import consultationReportRouter from "./consultation-report";
import customerSegmentsRouter from "./customer-segments";
import darkThemeRouter from "./dark-theme";
import glassUiRouter from "./glass-ui";
import docResendRouter from "./doc-resend";
import { staffChatRouter } from "./customer-chat";
import { startDatabaseBackupScheduler } from "../lib/database-backup";
import contractsRouter from "./contracts";
import loanApplicationsRouter from "./loan-applications";
import walletsRouter from "./wallets";
import walletManagementRouter from "./wallet-management";
import companyWalletRouter from "./company-wallet";
import voipRouter from "./voip";
import simotelRecordingsRouter from "./simotel-recordings";
import releasesRouter from "./releases";
import releaseRegistryRouter from "./release-registry";
import goodsPurchasesRouter from "./goods-purchases";
import callbackRequestsRouter from "./callback-requests";
import goodsDocumentsRouter from "./goods-documents";
import contractUpdatesRouter from "./contract-updates";
import paymentOrdersRouter from "./payment-orders";
import accountingRouter from "./accounting";
import glReportsRouter from "./gl-reports";
import instagramRouter from "./instagram";
import voipAfterCallRouter from "./voip-after-call";
import recordingTranscriptsRouter from "./recording-transcripts";
import voipCallRouter from "./voip-call";
import callTranscriptsRouter from "./call-transcripts";
import callSummaryFieldsRouter from "./call-summary-fields";
import voiceNotesRouter from "./voice-notes";
import smartFilingRouter from "./smart-filing";
import assistantsRouter from "./assistants";
import baleRouter from "./bale";
import expertIntroSmsRouter from "./expert-intro-sms";
import { startInstagramWorker } from "../lib/instagram";
import callReportsRouter from "./call-reports";
import mobileCallsRouter from "./mobile-calls";
import { createSiteNotificationRouter } from "../lib/site-notifications";
import planRatesRouter from "./plan-rates";
import salesReportsRouter from "./sales-reports";
import { createInternalChatRouter } from "../lib/internal-chat";
import { createAvatarRouter } from "../lib/avatars";
import { requireAuth } from "../lib/auth";
import { requirePermission } from "../lib/access-control";
import { crmDb } from "../lib/crm-db";
import { saveChatObject, readChatObject, deleteChatObject } from "../lib/chat-storage";
import { validateInternalChatFile } from "../lib/internal-chat-files";
import { socialMonitorFeature } from "../lib/social-monitor";
import teamSalesRouter from "./team-sales";
import salesAssistRouter from "./sales-assist";
import callQueueRouter from "./call-queue";
import dailyPlanRouter from "./daily-plan";
import filesCarouselRouter from "./files-carousel";
import reminderMustRouter from "./reminder-must";
import salesFixes480Router from "./sales-fixes-480000";
import reminderVoipRouter from "./reminder-voip";
import { ensureCallQueueSchema } from "../lib/call-queue";
import defaultOwnerRouter from "./default-owner";
import leadAnnotatorRouter from "./lead-annotator";
import registrarViewRouter from "./registrar-view";
import expertLockdownRouter from "./expert-lockdown";
import leadIntakeRouter from "./lead-intake";
import { startCallQueueJobs } from "../lib/call-queue-r2";
import { ensureDailyPlanSchema, startDailyPlanJobs } from "../lib/daily-plan";
import { ensureTeamSalesSchema } from "../lib/team-sales";
import teamCommissionRouter from "./team-commission";
import { backfillFollowUpAt, ensureManualOutcomeSchema } from "../lib/call-outcome";
import { ensureQuestionsSkippedColumn } from "../lib/team-sales";
import staffWalletRouter from "./staff-wallet";
import loanRequestDraftsRouter from "./loan-request-drafts";
import multiCaseRouter from "./multi-case";
import dailyCustomerInlineRouter from "./daily-customer-inline";
import reminderFollowRouter from "./reminder-follow";
import salesShellRouter from "./sales-shell";
import customersPriorityKanbanRouter from "./customers-priority-kanban";
import customerCallStatusFilterRouter from "./customer-call-status-filter";
import planAdvisorRouter from "./plan-advisor";
import fileDetailV1Router from "./file-detail-v1";
import creditReportRouter from "./credit-report";
import { ensureReminderFollowSchema } from "../lib/reminder-follow";
import linkPageRouter from "./link-page";
import siteAnalyticsRouter from "./site-analytics";
import salesTeamsRouter from "./sales-teams";
import salesPerformanceRouter from "./sales-performance";
import salesKpiRouter from "./sales-kpi";
import pageAccessRouter from "./page-access";
import myPerformanceV11Router from "./my-performance-v11";
import myPerformanceV12Router from "./my-performance-v12";
import attendanceRouter from "./attendance";
import { ensureAttendanceSchema, startAttendanceJobs } from "../lib/attendance";
import baleBotRouter from "./bale-bot";
import documentCatalogRouter from "./document-catalog";
import planNewsRouter from "./plan-news";
import userMonitoringRouter from "./user-monitoring"; // t1227 «مانیتورینگ کاربران» (flag.user_monitoring_v1, OFF → 404)
import baleWorkspaceRouter from "./bale-workspace";
import consultTagsRouter from "./consult-tags";
import voipTaskHoldRouter from "./voip-task-hold";
import customerNameEditRouter from "./customer-name-edit";
import customerPhonesRouter from "./customer-phones";
import socialHubRouter from "./social-hub";
import { ensureCustomerPhonesSchema } from "../lib/customer-phones";
import salesManagerConsoleRouter, { smcEnforceGuard, smcValidityRouter } from "./sales-manager-console";
import autoAssignRouter from "./auto-assign";
import salesExcelDailyTasksRouter from "./sales-excel-daily-tasks";

const router: IRouter = Router();
startDatabaseBackupScheduler();
// The salesperson call-history scope reads team_sales_qualifications (first-call form authors).
ensureTeamSalesSchema();
// crm-call-queue R1: additive columns/tables, every flag seeded OFF.
ensureCallQueueSchema();
// Release 81: call_logs.call_result (additive, old rows NULL).
ensureManualOutcomeSchema();
try { ensureQuestionsSkippedColumn(); } catch { /* table created lazily by team-sales; the submit path ensures it too */ }
// Release 81 (v1.0.1): additive call_logs.follow_up_at + one idempotent fill from the old «follow_up» result's reminder (never alters outcome/reminders).
try { ensureCallQueueSchema(); const n = backfillFollowUpAt(); if (n) console.log(`[release81] follow_up_at filled for ${n} old follow_up call logs`); } catch (e) { console.error("[release81] follow_up_at backfill skipped", (e as Error)?.message); }
// R2: daily discipline snapshot / 3-workday alerts; does nothing while flag.discipline is OFF.
startCallQueueJobs();
ensureDailyPlanSchema();
ensureCustomerPhonesSchema();
// REMINDERS-FOLLOW: columns/tables, one-time data step (backed up), then the follow / one-open triggers.
ensureReminderFollowSchema();
startDailyPlanJobs();
ensureAttendanceSchema();
startAttendanceJobs();
startInstagramWorker();

router.use(healthRouter);
router.use(createAvatarRouter());
router.use(socialMonitorFeature.reportRouter);
router.use(salesReportsRouter);
router.use("/internal-chat",createInternalChatRouter({db:crmDb,requireAuth,requirePermission:requirePermission("internal_chat.use"),
  saveFile:saveChatObject,readFile:readChatObject,deleteFile:deleteChatObject,validateFile:validateInternalChatFile}));
// Before crmRouter: «/consultations/report» must not reach «/consultations/:id».
router.use(consultationReportRouter);
router.use(glassUiRouter); // t1082 «ظاهر شیشه‌ای» (flag.crm_glass_ui_v1, OFF → /glass-ui/me enabled:false, دیگر مسیرها ۴۰۴)
router.use(darkThemeRouter); // t1069 «تم تیره» (flag.dark_theme_v1, OFF → /me enabled:false)
router.use(baleBroadcastRouter);
router.use(adminBulkSmsRouter); // Admin-only Bulk SMS (flag.admin_bulk_sms_v1, default OFF) // t1122 پیام انبوه ربات اصلی بله + تیک‌ها (flag.bale_broadcast_v1 / flag.bale_seen_ticks_v1, OFF → /me enabled:false, دیگر مسیرها ۴۰۴)
router.use(socialBotsRouter); // t1154 ربات شبکه‌های اجتماعی + انتشار در کانال‌ها (flag.social_bots_v1 / flag.social_channels_v1, OFF → /me enabled:false, دیگر مسیرها ۴۰۴)
router.use(customerSegmentsRouter); // t878 گزارش مشتریان (flag.customer_segments_v1, OFF → /me enabled:false, دیگر مسیرها ۴۰۴)
router.use(docResendRouter); // t882 بازگشت مرحله و ارسال دوباره سند (flag.doc_resend_v1, OFF → /me enabled:false, دیگر مسیرها ۴۰۴)
router.use(leadAnnotatorRouter);
router.use(registrarViewRouter);
router.use(expertLockdownRouter);
router.use(planRatesRouter);
router.use(leadIntakeRouter);
router.use(smcEnforceGuard); // «مدیریت تیم فروش» v1.1 (flag.sales_manager_console_v1, OFF → next() with no DB read beyond the flag)
router.use(crmRouter);
router.use(creditReportRouter); // t1145 «دانلود فایل اعتبارسنجی» (flag.credit_report_download_v1, OFF → falls through = 404)
router.use(teamSalesRouter);
router.use(salesAssistRouter);
router.use(callQueueRouter);
router.use(dailyPlanRouter);
router.use(filesCarouselRouter);
router.use(reminderMustRouter);
router.use(salesFixes480Router);
router.use(reminderVoipRouter); // REMINDER-VOIP (flag.reminder_voip, default OFF → 404)
router.use(reminderFollowRouter);
router.use(salesShellRouter); // SALES-SHELL v2 (per-user flag, read-only)
router.use(customersPriorityKanbanRouter); // customers-priority-kanban v1 (flag.customers_priority_kanban_v1, OFF → 404)
router.use(customerCallStatusFilterRouter); // customer call-status filter v1 (flag.customer_call_status_filter_v1, OFF → 404)
router.use(planAdvisorRouter); // plan-advisor v1 (flag.plan_advisor_v1, OFF → 404)
router.use(fileDetailV1Router); // FILE-DETAIL v1.0 (per-user flag; resend link guarded)
router.use(defaultOwnerRouter);
router.use(teamCommissionRouter);
router.use(staffWalletRouter);
router.use(callReportsRouter);
router.use(mobileCallsRouter);
router.use("/chat", staffChatRouter);
router.use(contractsRouter);
router.use(loanRequestDraftsRouter);
router.use(multiCaseRouter);
router.use(customerNameEditRouter); // customer-name-edit (flag.customer_name_edit, default OFF → 404)
router.use(customerPhonesRouter); // extra customer phones (t853u)
router.use(socialHubRouter); // social-hub v1.1 (flag.social_hub_v1 / flag.social_hub_phone_attach_v1, OFF → /me enabled:false, others 404)
router.use(dailyCustomerInlineRouter); // daily-customer-inline v1.1 (flag.daily_customer_inline_v1, default OFF → 404)
router.use(loanApplicationsRouter);
router.use(walletsRouter);
router.use(walletManagementRouter);
router.use(companyWalletRouter);
router.use(voipRouter);
router.use(simotelRecordingsRouter);
router.use(voipAfterCallRouter);
router.use(recordingTranscriptsRouter);
router.use(callTranscriptsRouter); // call-transcripts v1.1 (flag.call_transcripts.ui, OFF → 404)
router.use(callSummaryFieldsRouter); // «موارد اجباری» v1.2 (flag.call_summary_fields_v1[.user.<id>], OFF → 404)
router.use(voipCallRouter); // VOIP-CALL (flag.voip_call[.user.<id>], OFF → 404)
router.use(voipTaskHoldRouter); // VOIP-TASK-HOLD (flag.voip_task_hold_v1, default OFF → 404)
router.use(voiceNotesRouter);
router.use(smartFilingRouter);
router.use(assistantsRouter);
router.use(baleRouter);
router.use(expertIntroSmsRouter);
router.use(releasesRouter);
router.use(releaseRegistryRouter);
router.use(goodsPurchasesRouter);
router.use(callbackRequestsRouter);
router.use(goodsDocumentsRouter);
router.use(contractUpdatesRouter);
router.use(paymentOrdersRouter);
router.use(accountingRouter);
router.use(glReportsRouter);
router.use(instagramRouter);
router.use(createSiteNotificationRouter());
router.use(siteAnalyticsRouter); // t1042 «آمار بازدید سایت» (flag.site_analytics_v1, OFF → /me enabled:false, دیگر مسیرها ۴۰۴)
router.use(linkPageRouter); // links v1.0 (flag.links_page, OFF → falls through)
router.use(autoAssignRouter); // t1172 «ارسال خودکار مشتری» (flag.auto_assign_rules_v1, absent/OFF → falls through = 404; ON: admin only)
router.use(salesExcelDailyTasksRouter); // t1308 «آپلود اکسل مشتریان و لیست روزانه» (flag.sales_excel_daily_tasks_v1, OFF → /me enabled:false, others 404)
router.use(salesManagerConsoleRouter); // «مدیریت تیم فروش» v1.1 (flag.sales_manager_console_v1, OFF → falls through = 404; ON: sales manager + admin only)
router.use(smcValidityRouter);
router.use(salesTeamsRouter); // multi-team v1 (flag.multi_team_v1, OFF → falls through)
router.use(salesPerformanceRouter); // sales-performance v1 (flag.sales_performance_v1, OFF → 404)
router.use(pageAccessRouter); // «دسترسی این صفحه» v1 (flag.page_access_v1, OFF → /me enabled:false, other routes 404)
router.use(salesKpiRouter); // t886 sales KPI (flag.sales_kpi_v1, OFF → /me enabled:false, دیگر مسیرها ۴۰۴)
router.use(myPerformanceV11Router); // عملکرد من v1.1 (flag.my_performance_v1, OFF → 404)
router.use(myPerformanceV12Router); // عملکرد من v1.2 (flag.my_performance_v12, OFF → 404)
router.use(planNewsRouter); // t1113 «خبر فوری طرح‌ها» + «اعلام عمومی» (flag.crm_plan_news_popup_v1 / flag.crm_announcements_v1, OFF → empty / 404)
router.use(documentCatalogRouter); // t1050 «تعریف مدارک» (flag.bale_doc_tagging_v1, OFF → 404)
router.use(attendanceRouter); // attendance v1 (flag.attendance_v1, absent = OFF → /me enabled:false, other routes 404)
import adminExcelExportRouter from "./admin-excel-export"; // t1238
router.use(adminExcelExportRouter); // t1238 خروجی اکسل ادمین (flag.admin_excel_export_v1, absent = OFF → 404)
router.use(userMonitoringRouter); // t1227 «مانیتورینگ کاربران» (flag.user_monitoring_v1, absent = OFF → /me enabled:false, other routes 404/403)
router.use(baleBotRouter); // Bale bot inbox v1.0 (flag.bale_bot, OFF → falls through, no network)
router.use(consultTagsRouter); // t1006 «برچسب‌های مشاوره» (flag.consult_tags_v1, OFF → /me enabled:false, دیگر مسیرها ۴۰۴؛ بدون جدول، بدون ارسال)
router.use(baleWorkspaceRouter); // «فضای کار بله» v1.0 (flag.bale_workspace_v1, OFF → falls through, no schema, no sends)

export default router;
