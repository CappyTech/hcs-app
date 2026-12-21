/**
 * How /admin/jobs lays out the background jobs registered in
 * mongoose/services/jobRegistry.js: a plain-English title for each job and
 * the section it sits in. The job's own name stays the key (it is what the
 * scheduler, logs and module switches use) and is shown beside the title.
 *
 * A job missing here still shows, under "Other", titled by its name;
 * tests/jobGroups.test.js fails if a registered job is missing.
 */

export const JOB_GROUPS = [
  {
    id: 'documents',
    label: 'Documents (Paperless)',
    icon: 'bi-file-earmark-text',
    jobs: {
      'paperless-ocr-grab': 'Copy documents from Paperless',
      'paperless-ingest-reconcile': 'Catch documents the webhook missed',
      'paperless-read-documents': 'Read invoices waiting for entry',
      'paperless-read-statements': 'Check supplier statements against KashFlow',
      'paperless-repair-unmarked-sends': 'Move invoices already in KashFlow along',
      'paperless-cis-check': 'Check CIS lines on sent invoices',
      'paperless-exclusion-tags': 'Keep excluded invoices out of the queues',
      'paperless-type-check': 'Check document types',
      'paperless-notification-retry': 'Resend failed document emails',
      'paperless-shadow-report': 'Save the shadow-run comparison',
      'paperless-mail-rules': 'Record Paperless mail rule changes',
      'paperless-correspondent-sync': 'Copy suppliers to Paperless',
      'ocr-orphans': 'Fix links to deleted purchases',
    },
  },
  {
    id: 'bank',
    label: 'Bank',
    icon: 'bi-bank',
    jobs: {
      'bank-link-resolve': 'Suggest matches from KashFlow bank links',
      'bank-rule-apply': 'Apply bank rules and spot transfers',
      'bank-stranded-lines': 'Retire bank lines left after a re-key',
      'bank-statement-grab': 'Read bank statements from Paperless',
      'bank-statement-reconcile': 'Match statement lines to KashFlow',
    },
  },
  {
    id: 'people',
    label: 'People & pay',
    icon: 'bi-people',
    jobs: {
      'staffology-rate-sync': 'Copy pay rates from Staffology',
      'attendance-rate-backfill': 'Fill in rates on past attendance',
      'holiday-carry-over': 'Carry over unused holiday',
      'bank-holiday-sync': 'Update UK bank holidays',
      'hr-compliance': 'Contract and right-to-work alerts',
      'hr-records': 'Probation, fit note and review alerts',
    },
  },
  {
    id: 'reminders',
    label: 'Reminders & compliance',
    icon: 'bi-bell',
    jobs: {
      'vehicle-compliance': 'MOT, insurance and road tax alerts',
      'training-expiry': 'Training, induction, RAMS and CDM alerts',
      'site-day-digest': 'Site day digest',
      'company-reminders': 'Your own reminders',
      'cis-return-reminder': 'CIS return deadline reminder',
      'gdpr-deadlines': 'GDPR request deadline alerts',
      'policy-review-reminder': 'Policy review reminders',
      'task-due-reminder': 'Daily task digest',
      'recurring-tasks': 'Create missing recurring tasks',
    },
  },
  {
    id: 'system',
    label: 'System',
    icon: 'bi-hdd-stack',
    jobs: {
      'notification-outbox': 'Send queued emails, texts and alerts',
      'alert-sweep': 'Send grouped alert repeats',
      'alert-digest': 'Daily alert summary',
      'session-cleanup': 'Clear expired sign-ins',
      'unsubscribe-token-rotation': 'Rotate unsubscribe links',
      'deleted-items-purge': 'Purge old deleted items',
      'licence-check-in': 'Licence check-in',
      'licence-alerts': 'Licence running-out alerts',
    },
  },
];

export const OTHER_GROUP = { id: 'other', label: 'Other', icon: 'bi-three-dots' };

const byName = new Map();
for (const g of JOB_GROUPS) for (const [name, title] of Object.entries(g.jobs)) byName.set(name, { group: g, title });

/** { group, title } for a job name; unknown jobs go under Other, titled by name. */
export function placeJob(name) {
  return byName.get(name) || { group: OTHER_GROUP, title: name };
}

export default { JOB_GROUPS, OTHER_GROUP, placeJob };
