import mdb from './mongooseDatabaseService.js';
import logger from '../../services/loggerService.js';
import notificationService from '../../services/notificationService.js';

const DEFAULT_DAYS_AHEAD = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
const WEEKLY_DAY = 1; // Monday: the reminder lists every policy due

/**
 * Policy review-date reminders.
 *
 * Emails admins one daily summary (via the notification outbox) listing
 * company policies whose `reviewDate` has passed or falls within that policy's
 * own warning window (`reviewWarningDays`, falling back to `daysAhead`).
 * It goes out only when something changed — a policy came into its warning
 * window or reached its review date in the last day — and on Mondays, when
 * it lists every policy still due. Deduped per day.
 */
async function checkAndQueueReminders({ daysAhead = DEFAULT_DAYS_AHEAD, now = new Date() } = {}) {
  const stats = { due: 0, queued: 0 };

  const PolicyDocument = mdb.INTERNAL?.policyDocument;
  if (!PolicyDocument) {
    logger.warn('[policyReviewReminderService] policyDocument model not available — skipping.');
    return stats;
  }

  // Each policy can set its own lead time (reviewWarningDays), so fetch all with
  // a review date and filter per policy rather than against one global horizon.
  const candidates = await PolicyDocument.find({ reviewDate: { $ne: null } })
    .sort({ reviewDate: 1 }).lean();

  const horizonFor = (p, at) => {
    const warnDays = Number.isFinite(p.reviewWarningDays) ? p.reviewWarningDays : daysAhead;
    const horizon = new Date(at);
    horizon.setDate(horizon.getDate() + warnDays);
    return horizon;
  };
  const duePolicies = candidates.filter((p) => new Date(p.reviewDate) <= horizonFor(p, now));

  stats.due = duePolicies.length;
  if (!duePolicies.length) return stats;

  // News since yesterday: came into its window, or its review date passed.
  const yesterday = new Date(now.getTime() - DAY_MS);
  const isNews = (p) => {
    const review = new Date(p.reviewDate);
    return review > horizonFor(p, yesterday) || (review <= now && review > yesterday);
  };
  const weekly = now.getDay() === WEEKLY_DAY;
  const listed = weekly ? duePolicies : duePolicies.filter(isNews);
  stats.listed = listed.length;
  if (!listed.length) return stats;
  const others = duePolicies.length - listed.length;
  const tail = others ? [`${others} other polic${others === 1 ? 'y is' : 'ies are'} still due; Monday's reminder lists them all.`] : [];

  const lines = listed.map((p) => {
    const date = new Date(p.reviewDate);
    const overdue = date < now;
    const when = date.toISOString().slice(0, 10);
    return `${p.title} (v${p.version || '1.0'}, ${p.category || 'General'}) — review ${overdue ? 'overdue since' : 'due'} ${when}`;
  });

  try {
    const today = now.toISOString().slice(0, 10);
    const result = await notificationService.enqueueForRoles(['admin'], {
      subject: `Policy review: ${listed.length} polic${listed.length === 1 ? 'y' : 'ies'} due for review`,
      html: notificationService.wrapTemplate({
        heading: 'Policy Review Reminders',
        bodyLines: [
          'The following policies have reached (or are approaching) their review date:',
          ...lines,
          ...tail,
        ],
        ctaText: 'Open Policies',
        ctaUrl: `${notificationService.baseUrl()}/company-docs/policies`,
      }),
      text: ['Policies due for review:', ...lines, ...tail].join('\n'),
      category: 'policy',
      dedupeKey: `policy-review-${today}`,
    });
    stats.queued = result.queued || 0;
  } catch (err) {
    logger.error(`[policyReviewReminderService] Failed to queue reminder email: ${err.message}`);
  }

  return stats;
}

export default {
  checkAndQueueReminders,
};

export { checkAndQueueReminders };
