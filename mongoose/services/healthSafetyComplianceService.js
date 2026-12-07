import mdb from './mongooseDatabaseService.js';
import taskService from './taskService.js';
import logger from '../../services/loggerService.js';
import notificationService from '../../services/notificationService.js';
import accessGroups from '../config/accessGroupsConfig.js';
import { assessCdm, cdmStarted } from './cdmService.js';

const DEFAULT_DAYS_AHEAD = 30;
const DAY_MS = 24 * 60 * 60 * 1000;

/**
 * Health & Safety expiry reminders — mirrors hrComplianceService.
 *
 * Scans records with an expiry date that has passed or falls within
 * `daysAhead` days:
 *  • training records (cards, tickets, certificates; phase 5a)
 *  • site and company inductions due again (phase 5b)
 *  • approved RAMS due for review (phase 5c; `reviewDate`, no person), and
 *    approved RAMS flagged for review (an accident, a library change, asked)
 *  • approved RAMS library tasks due for review (`reviewDate`, no site or person)
 *  • accident book entries marked RIDDOR-reportable but not yet reported
 *    (phase 5d): due 15 days after the incident. These go only to people who
 *    can read the accident book (admins, H&S at approve), name nobody, and
 *    email no one but them.
 *  • CDM 2015 on open sites, dated by the site's start date: questions not
 *    answered on a planned site, a notifiable project with no F10 reference,
 *    and a construction phase plan not yet in place.
 *
 * Each (record, expiry date) is one reminder task given to everyone who looks
 * after Health & Safety: admins, and users holding a job role with the Health
 * & Safety area at edit or above on every site. A re-induction or a RAMS
 * review also goes to the site's Site Managers. Completing any copy completes them all;
 * EXPIRING turns into EXPIRED on the same task; once the date is updated (or
 * the record deleted) the task closes itself.
 *
 * Newly flagged items go out in one daily summary email to the Health &
 * Safety people, and the person the record is about gets their own email (if
 * their account is linked to the employee or subcontractor and verified).
 */

/**
 * Job roles that look after Health & Safety: the area at `level` or above on
 * every site, role on. 'edit' = the reminders; 'approve' = the accident book.
 */
export function healthSafetyJobRoles(level = 'edit') {
  const minLevel = accessGroups.LEVELS.indexOf(level);
  return Object.entries(accessGroups.jobRoles)
    .filter(([slug]) => accessGroups.isJobRoleAvailable(slug))
    .filter(([, def]) => (def.grants || []).some((g) => g.group === 'healthSafety'
      && (g.scope || 'all') === 'all'
      && accessGroups.LEVELS.indexOf(g.level) >= minLevel))
    .map(([slug]) => slug);
}

/** Admins plus users holding a Health & Safety job role at `level`. */
export async function healthSafetyUsers(User, level = 'edit') {
  const jobRoles = healthSafetyJobRoles(level);
  const or = [{ role: 'admin' }];
  if (jobRoles.length) or.push({ roles: { $in: jobRoles } });
  return User.find({ $or: or }).select('_id email emailVerified').lean();
}

async function namesById(Model, ids, field) {
  const out = new Map();
  if (!Model || !ids.length) return out;
  for (const d of await Model.find({ _id: { $in: ids } }).select(field).lean()) out.set(String(d._id), d);
  return out;
}

/** True when the record is about an employee marked inactive. */
export const isLeaver = (rec, names) => Boolean(rec.employeeId)
  && names.employees.get(String(rec.employeeId))?.status === 'inactive';

const uniq = (records, key) => [...new Set(records.filter((r) => r[key]).map((r) => String(r[key])))];

async function loadNames(records) {
  const [employees, suppliers, sites] = await Promise.all([
    namesById(mdb.INTERNAL?.employee, uniq(records, 'employeeId'), 'name status'),
    namesById(mdb.REST?.supplier, uniq(records, 'subcontractorId'), 'Name'),
    namesById(mdb.INTERNAL?.site, uniq(records, 'siteId'), 'title siteManagers'),
  ]);
  return { employees, suppliers, sites };
}

function holderName(rec, names) {
  const base = rec.employeeId
    ? names.employees.get(String(rec.employeeId))?.name
    : names.suppliers.get(String(rec.subcontractorId))?.Name;
  if (rec.personName) return base ? `${rec.personName} (${base})` : rec.personName;
  return base || 'Unknown person';
}

// What each record type is called, and who else hears about it.
const SOURCES = [
  {
    model: 'trainingRecord',
    prefix: 'training:',
    label: (rec) => (rec.title ? `${rec.type} (${rec.title})` : rec.type),
    holderLine: (what, dateStr, expired) => `Your ${what} ${expired ? 'expired' : 'expires'} on ${dateStr}. Please arrange to renew it and send the new card or certificate to the office.`,
    holderSubject: (what, expired) => `Your ${what} ${expired ? 'has expired' : 'is about to expire'}`,
    extraUserIds: () => [],
    advice: 'Renew it and update the training record',
  },
  {
    model: 'induction',
    prefix: 'induction:',
    label: (rec, names) => {
      if (rec.kind === 'company') return 'Company induction';
      const site = names.sites.get(String(rec.siteId))?.title;
      return site ? `Site induction (${site})` : 'Site induction';
    },
    holderLine: (what, dateStr, expired) => `Your ${what} ${expired ? 'was due again on' : 'is due again on'} ${dateStr}. You will be re-inducted before your next day on that site.`,
    holderSubject: (what, expired) => `Your ${what} ${expired ? 'is overdue' : 'is due again soon'}`,
    extraUserIds: (rec, names) => names.sites.get(String(rec.siteId))?.siteManagers || [],
    advice: 'Re-induct them and record the new induction',
  },
  {
    model: 'rams',
    prefix: 'rams:',
    field: 'reviewDate',
    where: { status: 'Approved' },
    label: (rec) => `RAMS review: ${rec.title}${rec.version ? ` v${rec.version}` : ''}`,
    who: (rec, names) => names.sites.get(String(rec.siteId))?.title || 'Unknown site',
    holder: false,
    extraUserIds: (rec, names) => names.sites.get(String(rec.siteId))?.siteManagers || [],
    advice: 'Review the RAMS, issue a new version if the work has changed, and update the review date',
  },
  {
    // The task library: no site, no person; H&S people only.
    model: 'ramsTask',
    prefix: 'ramstask:',
    field: 'reviewDate',
    where: { status: 'Approved' },
    label: (rec) => `RAMS task review: ${rec.title}${rec.version ? ` v${rec.version}` : ''}`,
    who: () => 'task library',
    holder: false,
    extraUserIds: () => [],
    advice: 'Review the task, make a new version if the work or the controls have changed, and approve it with a new review date',
  },
  {
    model: 'accidentReport',
    prefix: 'riddor:',
    // Over-seven-day injuries must reach HSE within 15 days; deaths and
    // specified injuries without delay, which this deadline also covers.
    query: () => ({ riddorReportable: true, riddorReportedDate: null }),
    dateOf: (rec) => new Date(new Date(rec.occurredAt).getTime() + RIDDOR_DAYS * DAY_MS),
    label: (rec) => `RIDDOR report: ${rec.category.toLowerCase()} on ${new Date(rec.occurredAt).toISOString().slice(0, 10)}`,
    who: () => 'accident book',
    holder: false,
    bookOnly: true,
    extraUserIds: () => [],
    advice: 'Report it to HSE, then record the reference and date in the accident book',
  },
  {
    // Health data: reminders go only to H&S at approve and up (and admins),
    // never in the wider summary, and never say the outcome.
    model: 'healthSurveillance',
    prefix: 'surveillance:',
    field: 'nextDueDate',
    label: (rec) => `${rec.type} check`,
    holderLine: (what, dateStr, expired) => `Your ${what} ${expired ? 'was due on' : 'is due on'} ${dateStr}. The office will arrange it with you.`,
    holderSubject: (what, expired) => `Your ${what} ${expired ? 'is overdue' : 'is due soon'}`,
    approveOnly: true,
    extraUserIds: () => [],
    advice: 'Arrange the check and record it, with the next due date',
  },
];
const RIDDOR_DAYS = 15;

// CDM reminders are about the site, dated by its start date, and go to the
// Health & Safety people and the site's managers.
const CDM_WORDS = { tags: ['OVERDUE', 'DUE'], verbs: ['work started on', 'work starts on'] };
const CDM_BASE = {
  model: 'site',
  dateOf: (rec) => new Date(rec.startDate),
  appearsOn: (rec, date, daysAhead) => new Date(date.getTime() - daysAhead * DAY_MS),
  who: (rec) => rec.title || 'Unknown site',
  holder: false,
  extraUserIds: (rec) => rec.siteManagers || [],
  words: CDM_WORDS,
};
const openSite = { status: { $ne: 'Completed' }, startDate: { $ne: null } };
SOURCES.push(
  {
    ...CDM_BASE,
    prefix: 'cdm-questions:',
    // Only planned sites starting from a fortnight ago: older ones are stale.
    query: ({ now }) => ({ status: 'Planned', startDate: { $ne: null, $gte: new Date(now.getTime() - 14 * DAY_MS) } }),
    keep: (rec) => !assessCdm(rec.cdm || {}).complete,
    label: () => 'CDM questions not answered',
    advice: 'Answer the five CDM questions on the site page so the role, F10 and documents are known before work starts',
  },
  {
    ...CDM_BASE,
    prefix: 'cdm-f10:',
    query: () => ({ ...openSite, 'cdm.answeredAt': { $ne: null } }),
    keep: (rec) => assessCdm(rec.cdm || {}).notifiable === true && !rec.cdm?.f10Reference,
    label: () => 'F10 notice to HSE not recorded',
    advice: 'Make sure the F10 reaches HSE before the construction phase starts, then record its reference in the site CDM section',
  },
  {
    ...CDM_BASE,
    prefix: 'cdm-plan:',
    query: () => ({ ...openSite, 'cdm.answeredAt': { $ne: null } }),
    keep: (rec) => cdmStarted(rec.cdm) && assessCdm(rec.cdm).documents.some((d) => d.key === 'cpp' && d.open),
    label: () => 'Construction phase plan not in place',
    advice: 'Write the plan (or get it from the principal contractor) and mark it Done in the site CDM section',
  },
);

// An approved RAMS flagged for review (ramsReviewService): an accident on
// the site, a library task changed, or someone asked. Dated by the first
// flag; closes once the review is recorded or a new version is approved.
SOURCES.push({
  model: 'rams',
  prefix: 'rams-flag:',
  query: () => ({ status: 'Approved', 'reviewFlags.0': { $exists: true } }),
  keep: (rec) => (rec.reviewFlags || []).length > 0,
  dateOf: (rec) => new Date(Math.min(...rec.reviewFlags.map((f) => new Date(f.at || rec.updatedAt || Date.now()).getTime()))),
  appearsOn: (rec, date) => date,
  label: (rec) => `RAMS needs review: ${rec.title}${rec.version ? ` v${rec.version}` : ''} (${rec.reviewFlags.map((f) => f.reason).join('; ').slice(0, 200)})`,
  who: (rec, names) => names.sites.get(String(rec.siteId))?.title || 'Unknown site',
  holder: false,
  extraUserIds: (rec, names) => names.sites.get(String(rec.siteId))?.siteManagers || [],
  words: { tags: ['REVIEW NEEDED', 'REVIEW NEEDED'], verbs: ['flagged on', 'flagged on'] },
  advice: 'Look at the RAMS again: write a new version and brief it if anything must change, or record the review on the RAMS page',
});

/** The holder's own account, when it is linked and can receive email. */
async function holderUser(User, rec) {
  // A named operative of a subcontractor firm is not the firm's account holder.
  if (!rec.employeeId && rec.personName) return null;
  const q = rec.employeeId ? { employeeId: rec.employeeId } : { subcontractorId: rec.subcontractorId };
  return User.findOne({ ...q, email: { $nin: [null, ''] }, emailVerified: true }).select('_id email').lean();
}

async function notifyHolder(User, source, rec, { what, dateStr, isExpired }) {
  if (source.holder === false) return;
  try {
    const user = await holderUser(User, rec);
    if (!user) return;
    const line = source.holderLine(what, dateStr, isExpired);
    await notificationService.enqueue({
      to: user.email,
      recipientUserId: user._id,
      subject: source.holderSubject(what, isExpired),
      html: notificationService.wrapTemplate({ heading: 'Health & Safety', bodyLines: [line] }),
      text: line,
      category: 'health-safety',
      dedupeKey: `${source.prefix}holder-${rec._id}:${dateStr}:${isExpired ? 'expired' : 'expiring'}`,
    });
  } catch (err) {
    logger.error(`[healthSafetyComplianceService] Failed to email the person on ${rec.uuid}: ${err.message}`);
  }
}

/**
 * The reminders one source would raise, without writing anything. `ctx` needs
 * userIds, bookUserIds, now, horizon and daysAhead. Shared by the scan below
 * and the upcoming-tasks preview.
 */
async function collectSource(source, ctx) {
  const { userIds, bookUserIds, now, horizon, daysAhead = DEFAULT_DAYS_AHEAD } = ctx;
  const Model = mdb.INTERNAL?.[source.model];
  if (!Model) return null;
  const field = source.field || 'expiryDate';
  let records = await Model.find(source.query ? source.query({ now, horizon, daysAhead }) : { ...(source.where || {}), [field]: { $ne: null, $lte: horizon } }).lean();
  const dateOf = source.dateOf || ((rec) => new Date(rec[field]));
  if (source.query) records = records.filter((rec) => dateOf(rec) <= horizon);
  if (source.keep) records = records.filter(source.keep);
  // The accident book's people never get names; only book readers hear of it.
  const names = source.bookOnly ? { employees: new Map(), suppliers: new Map(), sites: new Map() } : await loadNames(records);
  // A leaver's lapsing cards or inductions need no action; leaving them out
  // also closes any reminder already raised for them.
  if (!source.bookOnly) records = records.filter((rec) => !isLeaver(rec, names));
  const baseIds = (source.bookOnly || source.approveOnly) ? bookUserIds : userIds;

  return records.map((rec) => {
    const date = dateOf(rec);
    const isExpired = date < now;
    const daysLeft = Math.ceil((date - now) / DAY_MS);
    const dateStr = date.toISOString().slice(0, 10);
    const who = source.who ? source.who(rec, names) : holderName(rec, names);
    const what = source.label(rec, names);
    const subject = `${what} – ${who}`;
    const [pastTag, futureTag] = source.words?.tags || ['EXPIRED', 'EXPIRING'];
    const [pastVerb, futureVerb] = source.words?.verbs || ['expired', 'expires'];
    const suffix = source.words
      ? `${isExpired ? pastVerb : futureVerb} ${dateStr}`
      : (isExpired ? `expired ${Math.abs(daysLeft)} day(s) ago` : `expires in ${daysLeft} day(s)`);
    return {
      key: `${source.prefix}${rec._id}:${dateStr}`,
      title: `[${isExpired ? pastTag : futureTag}] ${subject}`,
      legacyTitles: [`[${pastTag}] ${subject}`, `[${futureTag}] ${subject}`],
      description: source.words
        ? `${who}: ${what}; ${isExpired ? pastVerb : futureVerb} ${dateStr}. ${source.advice}; this task closes itself once that is done.`
        : `${who}: ${what} ${isExpired ? 'expired' : 'expires'} on ${dateStr}. ${source.advice}; this task closes itself once the date is updated.`,
      dueDate: date,
      priority: isExpired ? 'high' : 'normal',
      userIds: [...new Map([...baseIds, ...source.extraUserIds(rec, names)].map((id) => [String(id), id])).values()],
      // A RIDDOR deadline is raised the day the entry is marked reportable.
      appearsOn: source.appearsOn
        ? source.appearsOn(rec, date, daysAhead)
        : source.query ? new Date(rec.occurredAt) : new Date(date.getTime() - daysAhead * DAY_MS),
      alert: `${who} — ${what} ${suffix}`,
      rec, what, dateStr, isExpired,
    };
  });
}

async function scanSource(source, ctx) {
  const { User, stats, newAlerts, bookAlerts, approveAlerts } = ctx;
  const items = await collectSource(source, ctx);
  if (!items) return;
  const errorsBefore = stats.errors;
  const currentKeys = new Set();

  for (const item of items) {
    currentKeys.add(item.key);
    try {
      const r = await taskService.ensureSystemTask({
        systemKey: item.key,
        title: item.title,
        legacyTitles: item.legacyTitles,
        description: item.description,
        dueDate: item.dueDate,
        priority: item.priority,
        userIds: item.userIds,
        // Health checks: only people still entitled keep a copy.
        dropOthers: source.prefix === 'surveillance:',
      });
      stats.created += r.created;
      stats.skipped += r.skipped;
      if (r.created > 0 || r.updated > 0) {
        (source.bookOnly ? bookAlerts : source.approveOnly ? approveAlerts : newAlerts).push(item.alert);
        await notifyHolder(User, source, item.rec, { what: item.what, dateStr: item.dateStr, isExpired: item.isExpired });
      }
    } catch (err) {
      logger.error(`[healthSafetyComplianceService] Failed to create task for ${item.rec.uuid}: ${err.message}`);
      stats.errors++;
    }
  }

  // Only a complete scan of this source can say a reminder no longer applies.
  if (stats.errors === errorsBefore) {
    try {
      stats.resolved += (await taskService.resolveStaleSystemTasks(source.prefix, currentKeys)) || 0;
    } catch (err) {
      logger.error(`[healthSafetyComplianceService] Failed to close resolved tasks: ${err.message}`);
    }
  }
}

async function checkExpiriesAndCreateTasks({ daysAhead = DEFAULT_DAYS_AHEAD, now = new Date() } = {}) {
  const stats = { created: 0, skipped: 0, errors: 0, resolved: 0 };
  const newAlerts = [];

  const User = mdb.INTERNAL?.user;
  if (!User || !SOURCES.some((s) => mdb.INTERNAL?.[s.model])) {
    logger.warn('[healthSafetyComplianceService] Health & Safety or User models not available — skipping.');
    return stats;
  }

  const people = await healthSafetyUsers(User);
  if (!people.length) {
    logger.warn('[healthSafetyComplianceService] Nobody looks after Health & Safety — cannot create tasks.');
    return stats;
  }
  const bookPeople = await healthSafetyUsers(User, 'approve');
  const bookAlerts = [];
  const approveAlerts = [];
  const ctx = {
    User, userIds: people.map((u) => u._id), bookUserIds: bookPeople.map((u) => u._id),
    now, daysAhead, horizon: new Date(now.getTime() + daysAhead * DAY_MS), stats, newAlerts, bookAlerts, approveAlerts,
  };
  for (const source of SOURCES) {
    try {
      await scanSource(source, ctx);
    } catch (err) {
      logger.error(`[healthSafetyComplianceService] ${source.model} scan failed: ${err.message}`);
      stats.errors++;
    }
  }

  if (newAlerts.length > 0) {
    const today = now.toISOString().slice(0, 10);
    const html = notificationService.wrapTemplate({
      heading: 'Health & Safety',
      bodyLines: [`These have expired or are due within ${daysAhead} days:`, ...newAlerts],
      ctaText: 'Open Health & Safety',
      ctaUrl: `${notificationService.baseUrl()}/overview/healthSafety`,
    });
    const text = ['Health & Safety items expired or due soon:', ...newAlerts].join('\n');
    for (const u of people) {
      if (!u.email || !u.emailVerified) continue;
      try {
        await notificationService.enqueue({
          to: u.email,
          recipientUserId: u._id,
          subject: `Health & Safety: ${newAlerts.length} item(s) need attention`,
          html, text,
          category: 'health-safety',
          dedupeKey: `health-safety-expiry-${today}:${u.email}`,
        });
      } catch (err) {
        logger.error(`[healthSafetyComplianceService] Failed to queue summary email: ${err.message}`);
      }
    }
  }

  if (bookAlerts.length > 0) {
    const today = now.toISOString().slice(0, 10);
    const lines = ['These accident book entries are RIDDOR-reportable and not yet reported:', ...bookAlerts];
    for (const u of bookPeople) {
      if (!u.email || !u.emailVerified) continue;
      try {
        await notificationService.enqueue({
          to: u.email,
          recipientUserId: u._id,
          subject: `Accident book: ${bookAlerts.length} RIDDOR report(s) due`,
          html: notificationService.wrapTemplate({ heading: 'Accident book', bodyLines: lines, ctaText: 'Open the accident book', ctaUrl: `${notificationService.baseUrl()}/accidents` }),
          text: lines.join('\n'),
          category: 'health-safety',
          dedupeKey: `riddor-due-${today}:${u.email}`,
        });
      } catch (err) {
        logger.error(`[healthSafetyComplianceService] Failed to queue RIDDOR email: ${err.message}`);
      }
    }
  }

  if (approveAlerts.length > 0) {
    const today = now.toISOString().slice(0, 10);
    const lines = [`These health surveillance checks are overdue or due within ${daysAhead} days:`, ...approveAlerts];
    for (const u of bookPeople) {
      if (!u.email || !u.emailVerified) continue;
      try {
        await notificationService.enqueue({
          to: u.email,
          recipientUserId: u._id,
          subject: `Health surveillance: ${approveAlerts.length} check(s) due`,
          html: notificationService.wrapTemplate({ heading: 'Health surveillance', bodyLines: lines, ctaText: 'Open health surveillance', ctaUrl: `${notificationService.baseUrl()}/overview/healthSurveillance` }),
          text: lines.join('\n'),
          category: 'health-safety',
          dedupeKey: `surveillance-due-${today}:${u.email}`,
        });
      } catch (err) {
        logger.error(`[healthSafetyComplianceService] Failed to queue surveillance email: ${err.message}`);
      }
    }
  }

  if (stats.created > 0 || stats.errors > 0 || stats.resolved > 0) {
    logger.info(`[healthSafetyComplianceService] Check complete: ${stats.created} tasks created, ${stats.skipped} skipped, ${stats.resolved} closed, ${stats.errors} errors.`);
  }
  return stats;
}

/**
 * Every source's reminders as of `now`, without writing anything: for the
 * upcoming-tasks preview. A source that fails to load reports its error.
 */
async function collectReminders({ daysAhead = DEFAULT_DAYS_AHEAD, now = new Date() } = {}) {
  const User = mdb.INTERNAL?.user;
  if (!User || !SOURCES.some((s) => mdb.INTERNAL?.[s.model])) return { sources: [], skipped: 'models' };
  const people = await healthSafetyUsers(User);
  if (!people.length) return { sources: [], skipped: 'no-admins' };
  const bookPeople = await healthSafetyUsers(User, 'approve');
  const ctx = {
    userIds: people.map((u) => u._id), bookUserIds: bookPeople.map((u) => u._id),
    now, daysAhead, horizon: new Date(now.getTime() + daysAhead * DAY_MS),
  };
  const sources = [];
  for (const source of SOURCES) {
    try {
      const items = await collectSource(source, ctx);
      if (items) sources.push({ prefix: source.prefix, items: items.map(({ rec, what, dateStr, isExpired, ...item }) => item) });
    } catch (err) {
      sources.push({ prefix: source.prefix, items: [], error: err.message });
    }
  }
  return { sources };
}

export const PREFIXES = SOURCES.map((s) => s.prefix);

export default {
  checkExpiriesAndCreateTasks,
  collectReminders,
  PREFIXES,
  healthSafetyJobRoles,
  healthSafetyUsers,
};
