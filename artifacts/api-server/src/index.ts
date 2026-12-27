import app from "./app";
import { logger } from "./lib/logger";
import { adminBulkSmsWorker } from "./lib/admin-bulk-sms";
import { startAfterCallMonitor } from "./lib/voip-after-call";
import { startTranscriptWorker } from "./lib/recording-transcript-jobs";
import { startWalletPaymentRecovery } from "./lib/wallet-payment-recovery";
import { startExpertReminderSmsWorker } from "./lib/expert-reminder-sms";
import { startExpertIntroSmsWorker } from "./lib/expert-intro-sms";
import { startTeamBonusScheduler } from "./lib/team-commission";
import { startSiteLeadWorker } from "./lib/site-leads";
import { notifySiteLeadWindow } from "./lib/customer-notifications";
import { crmDb, ensurePerfIndexes } from "./lib/crm-db";
import { startPlanRateAlerts } from "./lib/plan-rates";
import { ensureLedgerSchema } from "./lib/ledger";
import { ensureGlShadowSchema, startGlShadowWorker } from "./lib/gl-shadow";
import { ensureGlReportsSchema, startGlNightlyCompare } from "./lib/gl-reports";

const rawPort = process.env["PORT"];

if (!rawPort) {
  throw new Error(
    "PORT environment variable is required but was not provided.",
  );
}

const port = Number(rawPort);

if (Number.isNaN(port) || port <= 0) {
  throw new Error(`Invalid PORT value: "${rawPort}"`);
}

// General ledger G1: schema only (additive, idempotent; nothing posts yet, every gl.* flag OFF).
// Never blocks startup: a failure is logged and the CRM runs exactly as before.
try {
  ensureLedgerSchema(crmDb);
} catch (err) {
  logger.error({ err }, "general ledger schema not ensured");
}
// G3: versioned mapping table + capture triggers (inert while gl.shadow_nonbank is OFF).
try {
  ensureGlShadowSchema(crmDb);
} catch (err) {
  logger.error({ err }, "general ledger shadow schema not ensured");
}
// G5: nightly compare run log (additive; reports are read-only and behind gl.reports / gl.nightly_compare, both OFF).
try {
  ensureGlReportsSchema(crmDb);
} catch (err) {
  logger.error({ err }, "general ledger reports schema not ensured");
}

app.listen(port, (err) => {
  if (err) {
    logger.error({ err }, "Error listening on port");
    process.exit(1);
  }

  logger.info({ port }, "Server listening");
  // t1068 perf: additive indexes (IF NOT EXISTS). Before the monitors so their first passes use them; tables are small (<50 ms).
  try {
    const made = ensurePerfIndexes(crmDb);
    if (made.length) logger.info({ made }, "perf indexes created");
  } catch (err) {
    logger.error({ err }, "perf indexes not ensured");
  }
  startAfterCallMonitor();
  adminBulkSmsWorker.start();
  startTranscriptWorker();
  startWalletPaymentRecovery();
  startExpertReminderSmsWorker();
  startExpertIntroSmsWorker();
  startSiteLeadWorker({ info: (m) => logger.info(m), error: (m) => logger.error(m) }, notifySiteLeadWindow);
  startTeamBonusScheduler(); // inert unless the team model AND the monthly team bonus are enabled
  startGlShadowWorker(crmDb, logger); // inert unless gl.shadow_nonbank is ON
  startGlNightlyCompare(crmDb, logger); // inert unless gl.nightly_compare is ON; report only
  startPlanRateAlerts(logger); // daily 09:00 Tehran; CRM-internal admin rows only (nothing is sent); PLAN_RATE_ALERTS_DISABLED=1 in tests
});

process.on("SIGTERM", () => adminBulkSmsWorker.stop());
process.on("SIGINT", () => adminBulkSmsWorker.stop());
