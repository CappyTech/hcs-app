import scheduler from './jobSchedulerService.js';
import __sessionCleanupService from './sessionCleanupService.js';
import __notificationService from '../../services/notificationService.js';
import __vehicleComplianceService from './vehicleComplianceService.js';
import __ocrOrphanService from './ocrOrphanService.js';
import __cisReturnReminderService from './cisReturnReminderService.js';
import __gdprDeadlineService from './gdprDeadlineService.js';
import __deletedItemsPurgeService from './deletedItemsPurgeService.js';
import __holidayService from './holidayService.js';
import __hrComplianceService from './hrComplianceService.js';
import __healthSafetyComplianceService from './healthSafetyComplianceService.js';
import __siteDayDigestService from './siteDayDigestService.js';
import __taskService from './taskService.js';
import __taskReminderService from './taskReminderService.js';
import __policyReviewReminderService from './policyReviewReminderService.js';
import __unsubscribeRotationService from './unsubscribeRotationService.js';
import __holidayCarryOverService from './holidayCarryOverService.js';
import __bankWorklistService from './bankWorklistService.js';
import __bankRuleService from './bankRuleService.js';
import __bankTransferService from './bankTransferService.js';
import __bankThreeWayService from './bankThreeWayService.js';
import __bankStatementIngestService from './bankStatementIngestService.js';
import __bankStrandedLineService from './bankStrandedLineService.js';
import __supplierCorrespondentSyncService from './paperless/supplierCorrespondentSyncService.js';
import __grabServicePaperless from './grabServicePaperless.js';
import __documentIngestService from './paperless/documentIngestService.js';
import __documentTypeCheck from './paperless/documentTypeCheck.js';
import __documentNotifyService from './paperless/documentNotifyService.js';
import __shadowReportService from './paperless/shadowReportService.js';
import __mailRuleService from './paperless/mailRuleService.js';
import __documentReadingService from './paperless/documentReadingService.js';
import __statementReadingService from './paperless/statementReadingService.js';
import __mdbForJobs from './mongooseDatabaseService.js';
import __documentEntryService from './paperless/documentEntryService.js';
import __cisCheckService from './paperless/cisCheckService.js';
import __staffologyRateSyncService from './staffologyRateSyncService.js';
import __attendanceRateService from './attendanceRateService.js';
import __licenceCheckInService from './licenceCheckInService.js';
import __licenceAlertService from './licenceAlertService.js';
import __companyReminderService from './companyReminderService.js';
import __alertService from '../../services/alertService.js';
import __alertRules from '../../services/alertRules.js';

/**
 * Single place where all background jobs are registered.
 * Called once from app.js after MongoDB is ready. The admin jobs page
 * (/admin/jobs) reads scheduler.getStatus() and can trigger any job manually.
 */

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

function registerAll() {
  scheduler.register('session-cleanup', {
    description: 'Remove expired login sessions from the session store.',
    intervalMs: 5 * MINUTE,
    initialDelayMs: 5_000,
    run: () => __sessionCleanupService.cleanupOnce(),
  });

  scheduler.register('notification-outbox', {
    description: 'Deliver queued email and SMS notifications with retry/backoff.',
    intervalMs: MINUTE,
    initialDelayMs: 15_000,
    run: () => __notificationService.processOutbox(),
  });

  // Alerts (services/alertService.js): close grouped repeats each minute, and
  // the 07:00 London daily digest (checked hourly). Every job's outcome feeds
  // alertRules.onJobRun so a failing job raises an alert.
  scheduler.setRunListener(__alertRules.onJobRun);
  scheduler.register('alert-sweep', {
    description: 'Send the "N more" message for alerts whose grouping window has closed.',
    intervalMs: MINUTE,
    initialDelayMs: 30_000,
    run: () => __alertService.sweep(),
  });
  scheduler.register('alert-digest', {
    description: 'At 07:00 London, send the daily alert summary to destinations that asked for one.',
    intervalMs: HOUR,
    initialDelayMs: 60_000,
    run: () => __alertService.digest(),
  });

  scheduler.register('bank-link-resolve', {
    description:
      'Turn KashFlow\'s own bank-line links into reviewable match suggestions. '
      + 'Suggests only — nothing is confirmed automatically, and KashFlow is never written to.',
    intervalMs: 6 * HOUR,
    // Idempotent: a bank line that already has any match record is skipped, so
    // re-running neither duplicates suggestions nor churns the audit log.
    run: () => __bankWorklistService.generateSuggestions(),
  });

  scheduler.register('bank-rule-apply', {
    description:
      'Classify bank lines that settle no document - wages, tax, pension, loan '
      + 'repayments, charges - using the accountant\'s rules, plus internal '
      + 'transfers and movements between our own accounts. Suggests only, unless '
      + 'a rule is explicitly set to confirm automatically.',
    intervalMs: 6 * HOUR,
    initialDelayMs: 30_000,
    run: async () => {
      // Order matters: paired transfers and account-named movements are
      // stronger explanations than a rule, and each step skips lines already
      // claimed, so whichever runs first wins.
      const paired = await __bankTransferService.detectTransfers();
      const moved = await __bankTransferService.detectAccountNamedMovements();
      const ruled = await __bankRuleService.applyRules();
      return {
        transfers: paired.created,
        movements: moved.created,
        rules: ruled.created,
        stillUnmatched: ruled.unmatched,
      };
    },
  });

  scheduler.register('bank-stranded-lines', {
    description:
      'Retire bank lines left behind by the (account, id) re-key: rows stored '
      + 'under an account KashFlow no longer lists, which the sync has since '
      + 'rewritten under the account whose feed returns them. Moves any match '
      + 'onto the replacement and soft-deletes the original. Only ever acts '
      + 'where a replacement genuinely exists.',
    intervalMs: 6 * HOUR,
    // After bank-link-resolve and bank-rule-apply: this moves match lines, so
    // it is cheapest once those have settled rather than racing them.
    initialDelayMs: 90_000,
    run: () => __bankStrandedLineService.reconcileStrandedLines(),
  });

  scheduler.register('bank-statement-grab', {
    description:
      'Pull bank statements tagged bank-statement out of Paperless, parse their '
      + 'OCR text, and tag the outcome back. A statement is only trusted if its '
      + 'running balance reconciles; otherwise it is marked needs-review and none '
      + 'of its lines are used.',
    intervalMs: 6 * HOUR,
    initialDelayMs: 60_000,
    run: () => __bankStatementIngestService.ingestStatements({ throwOnFailure: true }),
  });

  scheduler.register('bank-statement-reconcile', {
    description:
      'Match imported bank statement lines against KashFlow transactions. '
      + 'Surfaces money that moved but was never booked - the one discrepancy '
      + 'reconciling KashFlow against itself cannot find. No-op until a '
      + 'statement whose running balance verified has been imported.',
    intervalMs: 6 * HOUR,
    initialDelayMs: 45_000,
    run: () => __bankThreeWayService.reconcileStatements(),
  });

  scheduler.register('paperless-ocr-grab', {
    description:
      'Pull OCR documents from Paperless-ngx into the local mirror (correspondent, '
      + 'type, tags, custom fields) and backfill KashFlow linkage. Content-hashed, so '
      + 'unchanged documents are skipped. This is the primary ingest path — the OCR '
      + 'list page only triggers a grab as a debounced fallback, no longer on every view.',
    intervalMs: 30 * MINUTE,
    initialDelayMs: 45_000,
    run: () => __grabServicePaperless.grabPaperlessOCR({ since: null }),
  });

  scheduler.register('paperless-ingest-reconcile', {
    description:
      'Backstop for the Paperless "Document added" and "Document updated" webhooks: ingest any document '
      + 'modified in the last PAPERLESS_RECONCILE_LOOKBACK_HOURS (default 48) that '
      + 'hcs-app is missing or holds an older copy of, and give new invoices their '
      + 'first processing state from their Paperless tags. Sends nothing.',
    intervalMs: 15 * MINUTE,
    initialDelayMs: 75_000,
    run: () => __documentIngestService.reconcileRecentDocuments(),
  });

  scheduler.register('paperless-read-documents', {
    description:
      'Read the PDF of invoices waiting for entry (invoice number, dates, totals, lines) '
      + 'so the queue can show what was found. 20 at a time, newest first; also redoes '
      + 'readings from an older version of the reader. Only suggests, never fills an entry.',
    intervalMs: 15 * MINUTE,
    initialDelayMs: 2 * MINUTE,
    run: () => __documentReadingService.readMissing({ limit: 20 }),
  });

  scheduler.register('paperless-read-statements', {
    description:
      'Set supplier statements waiting for review against KashFlow: read the statement lines off the '
      + "OCR text and match them to that supplier's purchases, so the queue shows what's missing on either "
      + 'side. 20 at a time, newest first; also redoes readings from an older version of the reader.',
    intervalMs: 15 * MINUTE,
    initialDelayMs: 3 * MINUTE,
    run: () => __statementReadingService.readMissing({ limit: 20 }),
  });

  scheduler.register('paperless-repair-unmarked-sends', {
    description:
      'Move invoices that are already in KashFlow (linked to a purchase) but still in Needs Data Entry '
      + 'or Ready for KashFlow to In KashFlow: ones linked with Match Purchase or another way of linking an '
      + 'existing purchase, and sends from 6.47.0 until 6.53.1 that created the purchase but failed before '
      + 'recording it. Idempotent; sends no notifications.',
    intervalMs: HOUR,
    run: async () => {
      await __mdbForJobs.connect();
      return __documentEntryService.repairUnmarkedSends(__mdbForJobs.PAPERLESS.OcrDocument);
    },
  });

  scheduler.register('paperless-cis-check', {
    description:
      'Set the CIS deduction worked out when each subcontractor invoice was sent against the CIS lines '
      + 'added by hand to its purchase in KashFlow, and list the ones still missing or different in the '
      + 'CIS to check queue. Checks every sent invoice not yet known to match; changes nothing in KashFlow.',
    intervalMs: HOUR,
    initialDelayMs: 4 * MINUTE,
    run: async () => {
      await __mdbForJobs.connect();
      return __cisCheckService.checkSentCis(__mdbForJobs.PAPERLESS.OcrDocument, __mdbForJobs.REST?.purchase);
    },
  });

  scheduler.register('paperless-exclusion-tags', {
    description:
      'Keep invoices tagged "original/multiple invoice one pdf" or "manually added to kashflow" in Paperless '
      + 'out of Needs Data Entry and Ready for KashFlow, including ones tagged after they arrived, and let '
      + 'them back in when the tag is removed. Idempotent; sends no notifications.',
    intervalMs: HOUR,
    initialDelayMs: 3 * MINUTE,
    run: async () => {
      await __mdbForJobs.connect();
      return __documentIngestService.applyExclusionTags(__mdbForJobs.PAPERLESS.OcrDocument);
    },
  });

  scheduler.register('paperless-type-check', {
    description:
      'Check that each document still being worked on looks like its type (a statement typed as an '
      + 'invoice, an upload with no type, an invoice with nothing readable on it) and list the ones that '
      + "don't in the Check the type queue. Only suggests; never changes a type.",
    intervalMs: HOUR,
    initialDelayMs: 4 * MINUTE,
    run: async () => {
      await __mdbForJobs.connect();
      return __documentTypeCheck.sweepTypeChecks(__mdbForJobs.PAPERLESS.OcrDocument);
    },
  });

  scheduler.register('paperless-notification-retry', {
    description:
      'Resend document emails and Discord posts that failed in live mode '
      + '(NOTIFY_MODE=live), only the channels that failed, with backoff, up to '
      + '5 attempts. Does nothing in shadow mode.',
    intervalMs: 15 * MINUTE,
    initialDelayMs: 90_000,
    run: () => __documentNotifyService.retryFailed(),
  });

  scheduler.register('paperless-shadow-report', {
    description:
      'Save the comparison for yesterday of what hcs-app would have sent against what '
      + 'Paperless actually sent (Paperless migration H8), for the shadow-run week '
      + 'before cutover. Replaces the saved report for that day if run again.',
    intervalMs: 6 * HOUR,
    initialDelayMs: 120_000,
    run: async () => {
      await __mdbForJobs.connect();
      const { OcrDocument, NotificationLog, ShadowReport } = __mdbForJobs.PAPERLESS;
      return __shadowReportService.saveDailyReport({ OcrDocument, NotificationLog, ShadowReport });
    },
  });

  scheduler.register('paperless-mail-rules', {
    description:
      'Read the Paperless mail rules (which address files as which document type and tag) and save '
      + 'a dated entry when an address, type, tag, scope or enabled flag has changed, for the history on '
      + '/paperless/mail-rules. Saves rule settings only, never documents. Also runs on page view.',
    intervalMs: 6 * HOUR,
    initialDelayMs: 150_000,
    run: () => __mailRuleService.runSnapshotJob(),
  });

  scheduler.register('paperless-correspondent-sync', {
    description:
      'Mirror active KashFlow suppliers into Paperless as correspondents named '
      + '"<Name> (<Code>)", so every supplier is there to pick and the code shows it '
      + 'came from KashFlow. Creates missing ones and renames coded ones when the '
      + 'supplier is renamed in KashFlow; never deletes, and leaves hand-made and '
      + 'non-supplier correspondents alone (scripts/paperless-correspondent-codes.js '
      + 'renames matching hand-made ones, after a dry run).',
    intervalMs: 12 * HOUR,
    initialDelayMs: 60_000,
    // The plan lists every name; the job history keeps the counts
    run: () => __supplierCorrespondentSyncService.syncSuppliersToCorrespondents().then(({ plan, ...counts }) => counts),
  });

  scheduler.register('staffology-rate-sync', {
    description:
      "Staffology mode only: copy each linked employee's pay rate from Staffology onto their hcs-app "
      + 'record (the hourly rate, or the day rate when Staffology has no hourly rate), so Job Register labour '
      + 'and pay checks use the payroll rate; then save the base hourly rate of each closed Staffology pay run '
      + "on that person's attendance days in the pay period. Changes only what differs; never writes a 0 over "
      + 'a rate; never writes to Staffology.',
    intervalMs: HOUR,
    initialDelayMs: 2 * MINUTE,
    run: async () => {
      const rates = await __staffologyRateSyncService.syncRates();
      const { conflictIds, ...payRun } = await __attendanceRateService.correctFromPayRuns();
      // Rates are still copied from what is there, but a missing or stale copy
      // of Staffology fails the job so it alerts (does nothing outside
      // Staffology mode).
      await __staffologyRateSyncService.assertMirrorFresh();
      return { rates, payRun };
    },
  });

  scheduler.register('attendance-rate-backfill', {
    description:
      'Give past employee attendance days their saved hourly rate. Days in a closed Staffology pay run get the '
      + "rate that pay run used; every other approved day without one gets the employee's current rate, marked "
      + 'as estimated. Days where two pay runs disagree are left alone and counted as conflicts. Safe to run '
      + 'again. Manual only.',
    intervalMs: null,
    run: () => __attendanceRateService.backfill(),
  });

  scheduler.register('vehicle-compliance', {
    description: 'Create tasks (one per admin, completing one completes all) and email alerts for vehicles with MOT/insurance/road tax expired or expiring within 90 days; close them once the date is renewed.',
    intervalMs: DAY,
    run: () => __vehicleComplianceService.checkComplianceAndCreateTasks(),
  });

  scheduler.register('ocr-orphans', {
    description: 'Fix KashFlow links on OCR documents whose purchase has been deleted: move each to the surviving purchase where the same invoice is clearly in KashFlow, otherwise clear it (docs sent in the last 48 h are held). Manual only — run from this page or the Documents overview.',
    intervalMs: null, // manual-only: admin decides when stale links are cleared
    run: () => __ocrOrphanService.detectAndClearOrphans(),
  });

  scheduler.register('cis-return-reminder', {
    description: 'Email admin/accountant users 7 and 2 days before the CIS monthly return deadline (19th).',
    intervalMs: 12 * HOUR,
    run: () => __cisReturnReminderService.checkAndQueueReminders(),
  });

  scheduler.register('gdpr-deadlines', {
    description: 'Alert admins when GDPR requests approach or pass their 30-day statutory deadline.',
    intervalMs: 12 * HOUR,
    run: () => __gdprDeadlineService.checkDeadlines(),
  });

  scheduler.register('deleted-items-purge', {
    description: 'Permanently remove soft-deleted records past retention (requires DELETED_ITEMS_RETENTION_DAYS; off by default).',
    intervalMs: DAY,
    run: () => __deletedItemsPurgeService.purgeOnce(),
  });

  scheduler.register('bank-holiday-sync', {
    description: 'Sync UK bank holidays from the GOV.UK feed into the Government Holidays list.',
    intervalMs: 7 * DAY,
    run: () => __holidayService.syncBankHolidays(),
  });

  scheduler.register('hr-compliance', {
    description: 'Create tasks (one per admin, completing one completes all) and email alerts for employee contracts and right-to-work checks expired or expiring within 90 days; close them once the date is updated.',
    intervalMs: DAY,
    run: () => __hrComplianceService.checkExpiriesAndCreateTasks(),
  });

  scheduler.register('hr-records', {
    description: 'Create tasks (for admins and job roles with HR at approve, one shared reminder each) and a daily email for probation reviews due within 30 days, new starters with no written statement of terms, sickness over 7 days with no fit note, return-to-work conversations not recorded, and reviews due within 14 days; close them once the record is updated. They have no Mark done: only updating the record closes them, and one ticked by hand reopens while the record still needs it. Never names an absence reason.',
    intervalMs: DAY,
    run: () => __hrComplianceService.checkHrRecords(),
  });

  scheduler.register('training-expiry', {
    description: 'Create tasks (for admins and Health & Safety job roles, plus the site managers for a re-induction or RAMS review; completing one completes all) and email alerts for cards, training, site re-inductions and RAMS reviews expired or due within 30 days, and email the person; plus RIDDOR reports due on accident book entries and health surveillance checks due (H&S approve only; no outcomes); close them once the date is updated.',
    intervalMs: DAY,
    run: () => __healthSafetyComplianceService.checkExpiriesAndCreateTasks(),
  });

  scheduler.register('company-reminders', {
    description: "Run the company's own reminders (Settings → How things work → Your own reminders): on each rule's day, give everyone in the chosen role a task for each live record missing the chosen detail; close them once it is filled in or the rule is switched off.",
    intervalMs: HOUR,
    initialDelayMs: 90_000,
    run: () => __companyReminderService.runReminders(),
  });

  scheduler.register('site-day-digest', {
    description: "From 6am, email each Site Manager (their sites) and each admin or Health & Safety person (every site) one digest of the day card's problems: people planned with no induction, not briefed on the current RAMS or with a card missing or expired; RAMS reviews due; vehicles on site with MOT, insurance or tax run out. Nothing is sent when all is in order; one per person per day ('Site day digest' email type).",
    intervalMs: HOUR,
    initialDelayMs: 10 * MINUTE,
    run: () => __siteDayDigestService.queueDigest(),
  });

  scheduler.register('recurring-tasks', {
    description: 'Create the next occurrence of any completed recurring task that is missing one (normally created the moment the task is completed; this catches failures). Idempotent.',
    intervalMs: HOUR,
    initialDelayMs: 45_000,
    run: () => __taskService.processRecurringTasks(),
  });

  scheduler.register('task-due-reminder', {
    description: 'Email each user at most one digest a day, only when a task is due in the next 24 hours or went overdue in the last 24. Tasks overdue for longer are listed on Mondays and only counted on other days ("Task reminders" email type; users can unsubscribe).',
    intervalMs: 6 * HOUR,
    initialDelayMs: 5 * MINUTE,
    run: () => __taskReminderService.queueDueReminders(),
  });

  scheduler.register('policy-review-reminder', {
    description: 'Email admins when a company policy comes into its review warning window (30 days by default) or reaches its review date, and every Monday with all policies still due.',
    intervalMs: DAY,
    run: () => __policyReviewReminderService.checkAndQueueReminders(),
  });

  scheduler.register('unsubscribe-token-rotation', {
    description: "Rotate every user's unsubscribe token so email unsubscribe links expire ~daily. Runs on startup (if due) and every 24h; enable/disable and last-run are on the Email & Notifications admin page.",
    intervalMs: DAY,
    initialDelayMs: 20_000,
    run: () => __unsubscribeRotationService.rotateAll({ trigger: 'scheduled' }),
  });

  scheduler.register('holiday-carry-over', {
    description: "Roll unused holiday entitlement into the new holiday year, capped by each employee's carry-over policy.",
    intervalMs: DAY,
    run: () => __holidayCarryOverService.applyCarryOverOnce(),
  });

  scheduler.register('licence-check-in', {
    description: 'Managed deployments only (CONTROL_PLANE_URL and CONTROL_PLANE_TOKEN set): report version, licence state, modules in use and user count to hcs-control, and install the licence it sends back. Does nothing otherwise.',
    intervalMs: DAY,
    initialDelayMs: MINUTE,
    run: () => __licenceCheckInService.checkIn(),
  });

  scheduler.register('licence-alerts', {
    description: 'Raise a "licence running out" alert once at each stage: 30 days before the licence runs out, when it has run out (grace period), and when the system becomes read-only. Does nothing where licensing is off.',
    intervalMs: 6 * HOUR,
    initialDelayMs: 2 * MINUTE,
    run: () => __licenceAlertService.checkLicence(),
  });
}

function start() {
  registerAll();
  scheduler.start();
}

export default { start, registerAll };
