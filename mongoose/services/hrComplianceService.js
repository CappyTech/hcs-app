import mdb from './mongooseDatabaseService.js';
import taskService from './taskService.js';
import logger from '../../services/loggerService.js';
import notificationService from '../../services/notificationService.js';
import accessGroups from '../config/accessGroupsConfig.js';
import { needsFitNote } from '../models/mongoose/INTERNAL/absenceRecord.js';
import checklistService from './checklistService.js';
import { linkTo } from '../../services/linkService.js';

const DEFAULT_DAYS_AHEAD = 90; // give enough lead time to arrange contract/right-to-work renewals
const KEY_PREFIX = 'employee:';

/**
 * HR compliance reminders — mirrors vehicleComplianceService.
 *
 * Scans active employees for HR dates that are expired or expiring within
 * `daysAhead` days:
 *  • contract.endDate    (fixed-term / temporary contracts running out)
 *  • rightToWork.expiryDate (visa / share-code re-checks)
 *
 * Each (employee, field, date) is one reminder, identified by its systemKey and
 * given to every admin (taskService.ensureSystemTask): completing any copy
 * completes them all and the reminder isn't re-created; EXPIRING turns into
 * EXPIRED on the same task. After a clean scan, open reminders that no longer
 * apply (date updated, employee no longer active or deleted) are closed
 * automatically. Newly flagged items go out in one daily summary email.
 */

function itemsForEmployee(employee) {
  const items = [];
  if (employee.contract?.endDate) {
    items.push({ field: 'contract.endDate', label: 'Contract end', date: employee.contract.endDate });
  }
  if (employee.rightToWork?.expiryDate) {
    items.push({ field: 'rightToWork.expiryDate', label: 'Right to work', date: employee.rightToWork.expiryDate });
  }
  return items;
}

const EXPIRY_DAY_MS = 24 * 60 * 60 * 1000;

/**
 * The contract / right-to-work reminders a scan would raise, without writing
 * anything. Shared by the scan below and the upcoming-tasks preview.
 */
async function collectExpiryReminders({ daysAhead = DEFAULT_DAYS_AHEAD, now = new Date() } = {}) {
  const Employee = mdb.INTERNAL?.employee;
  const User = mdb.INTERNAL?.user;
  if (!Employee || !User) return { items: [], skipped: 'models' };

  const horizon = new Date(now);
  horizon.setDate(horizon.getDate() + daysAhead);

  const adminUsers = await User.find({ role: 'admin' }).select('_id').lean();
  if (!adminUsers.length) return { items: [], skipped: 'no-admins' };
  const userIds = adminUsers.map((u) => u._id);

  const employees = await Employee.find({
    status: 'active',
    $or: [
      { 'contract.endDate': { $ne: null, $lte: horizon } },
      { 'rightToWork.expiryDate': { $ne: null, $lte: horizon } },
    ],
  }).lean();

  const items = [];
  for (const employee of employees) {
    for (const { field, label, date } of itemsForEmployee(employee)) {
      if (!date || date > horizon) continue;

      const isExpired = date < now;
      const daysLeft = Math.ceil((date - now) / EXPIRY_DAY_MS);
      const dateStr = new Date(date).toISOString().slice(0, 10);
      const suffix = isExpired
        ? `expired ${Math.abs(daysLeft)} day(s) ago`
        : `expires in ${daysLeft} day(s)`;
      const subject = `${label} – ${employee.name}`;
      items.push({
        key: `${KEY_PREFIX}${employee._id}:${field}:${dateStr}`,
        title: `[${isExpired ? 'EXPIRED' : 'EXPIRING'}] ${subject}`,
        legacyTitles: [`[EXPIRED] ${subject}`, `[EXPIRING] ${subject}`],
        // No day count here: the task is kept for weeks and would go stale.
        description: `${employee.name}: ${label} ${isExpired ? 'expired' : 'expires'} on ${dateStr}. Review and update the employee record; this task closes itself once the date is updated.`,
        dueDate: date,
        priority: isExpired ? 'high' : 'normal',
        userIds,
        appearsOn: new Date(new Date(date).getTime() - daysAhead * EXPIRY_DAY_MS),
        alert: `${employee.name} — ${label} ${suffix}`,
        logName: `${employee.name} / ${label}`,
      });
    }
  }
  return { items };
}

async function checkExpiriesAndCreateTasks({ daysAhead = DEFAULT_DAYS_AHEAD, now = new Date() } = {}) {
  const stats = { created: 0, skipped: 0, errors: 0 };
  const newAlerts = [];

  const { items, skipped } = await collectExpiryReminders({ daysAhead, now });
  if (skipped === 'models') {
    logger.warn('[hrComplianceService] Employee or User model not available — skipping.');
    return stats;
  }
  if (skipped === 'no-admins') {
    logger.warn('[hrComplianceService] No admin users found — cannot create tasks.');
    return stats;
  }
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
      });
      stats.created += r.created;
      stats.skipped += r.skipped;
      if (r.created > 0 || r.updated > 0) newAlerts.push(item.alert);
    } catch (err) {
      logger.error(`[hrComplianceService] Failed to create task for ${item.logName}: ${err.message}`);
      stats.errors++;
    }
  }

  // Only a complete scan can say a reminder no longer applies.
  if (stats.errors === 0) {
    try {
      stats.resolved = await taskService.resolveStaleSystemTasks(KEY_PREFIX, currentKeys);
    } catch (err) {
      logger.error(`[hrComplianceService] Failed to close resolved tasks: ${err.message}`);
    }
  }

  // Email a daily summary of newly flagged items (deduped: max one per day)
  if (newAlerts.length > 0) {
    try {
      const today = now.toISOString().slice(0, 10);
      await notificationService.enqueueForRoles(['admin'], {
        subject: `HR compliance: ${newAlerts.length} item(s) need attention`,
        html: notificationService.wrapTemplate({
          heading: 'HR Compliance Alerts',
          bodyLines: [
            'The following employee compliance items are expired or expiring soon:',
            ...newAlerts,
          ],
          ctaText: 'Open Employees',
          ctaUrl: `${notificationService.baseUrl()}/employees`,
        }),
        text: ['Employee compliance items needing attention:', ...newAlerts].join('\n'),
        category: 'hr',
        dedupeKey: `hr-compliance-${today}`,
      });
    } catch (err) {
      logger.error(`[hrComplianceService] Failed to queue alert email: ${err.message}`);
    }
  }

  if (stats.created > 0 || stats.errors > 0 || stats.resolved > 0) {
    logger.info(`[hrComplianceService] Compliance check complete: ${stats.created} tasks created, ${stats.skipped} skipped, ${stats.resolved || 0} closed, ${stats.errors} errors.`);
  }

  return stats;
}

// ── HR records ───────────────────────────────────────────────────────────
// A second scan under its own prefix, so it closes only its own reminders.
// These go to admins and to job roles with HR at approve on every site (the
// people who can open absence and case records). Titles carry the person's
// name and what to do, never an absence reason.
const HR_PREFIX = 'hr:';
const DAY_MS = 24 * 60 * 60 * 1000;
const PROBATION_DAYS_AHEAD = 30;
const REVIEW_DAYS_AHEAD = 14;
// Written statement reminders start only for recent starters, so turning the
// check on didn't flag everyone hired years ago. Once raised, a reminder stays
// until the issued date is recorded (or someone completes it): the statement
// is still owed after 90 days.
const NEW_STARTER_DAYS = 90;
const STATEMENT_PREFIX = `${HR_PREFIX}statement:`;

/** Job roles holding the HR area at approve or above on every site. */
export function hrApproveJobRoles() {
  const min = accessGroups.LEVELS.indexOf('approve');
  return Object.entries(accessGroups.jobRoles)
    .filter(([slug]) => accessGroups.isJobRoleAvailable(slug))
    .filter(([, def]) => (def.grants || []).some((g) => g.group === 'hr'
      && (g.scope || 'all') === 'all'
      && accessGroups.LEVELS.indexOf(g.level) >= min))
    .map(([slug]) => slug);
}

/**
 * What needs doing, as reminder items: { key, title, description, dueDate, priority, alert }.
 * `statementRaised`: ids of employees whose written statement reminder is
 * already open, which keeps it going past the new-starter window.
 * Pure, so it can be tested without a database.
 */
// Which record an HR reminder is about, from its task key, so the home inbox
// and emails open the record and not the HR area: { model, id, section }.
const HR_TARGETS = {
  fitnote: ['absenceRecord', 'fit-note'], rtw: ['absenceRecord', 'return-to-work'],
  checklist: ['employeeChecklist', null], hearing: ['hrCase', 'hearing'], review: ['employeeReview', null],
  probation: ['employee', 'contract'], statement: ['employee', 'contract'],
};
export function hrTaskTarget(key) {
  const m = /^hr:([a-z]+):([0-9a-f]{24})(?::|$)/.exec(String(key || ''));
  const t = m && HR_TARGETS[m[1]];
  return t ? { model: t[0], id: m[2], section: t[1] } : null;
}

const HEARING_DAYS_AHEAD = 14;
const at = (path) => `${notificationService.baseUrl()}${path}`;

export function hrReminderItems({ employees = [], absences = [], reviews = [], checklists = [], cases = [], statementRaised = new Set(), now = new Date() }) {
  const items = [];
  const day = (d) => new Date(d).toISOString().slice(0, 10);
  const names = new Map(employees.map((e) => [String(e._id), e.name]));
  const active = (id) => names.has(String(id));

  for (const e of employees) {
    const p = e.probation || {};
    if (p.endDate && !['passed', 'failed'].includes(p.outcome)
      && new Date(p.endDate) <= new Date(now.getTime() + PROBATION_DAYS_AHEAD * DAY_MS)) {
      const overdue = new Date(p.endDate) < now;
      items.push({
        key: `${HR_PREFIX}probation:${e._id}:${day(p.endDate)}`,
        title: `[${overdue ? 'OVERDUE' : 'DUE'}] Probation review – ${e.name}`,
        description: `${e.name}'s probation ends on ${day(p.endDate)}. Hold the review and record it (Reviews → Probation); the outcome updates the employee record and closes this task.`,
        dueDate: p.endDate,
        priority: overdue ? 'high' : 'normal',
        appearsOn: new Date(new Date(p.endDate).getTime() - PROBATION_DAYS_AHEAD * DAY_MS),
        alert: `${e.name} — probation ends ${day(p.endDate)}`,
      });
    }
    const hired = e.hireDate ? new Date(e.hireDate) : null;
    if (hired && !e.writtenStatement?.issuedDate && hired <= now
      && (hired >= new Date(now.getTime() - NEW_STARTER_DAYS * DAY_MS) || statementRaised.has(String(e._id)))) {
      items.push({
        key: `${STATEMENT_PREFIX}${e._id}`,
        title: `[MISSING] Written statement of terms – ${e.name}`,
        description: `${e.name} started on ${day(hired)}. Employees must have a written statement of terms from their first day. Issue it, then record the issued date on the employee record; this task closes itself.`,
        dueDate: hired,
        priority: 'high',
        appearsOn: hired,
        alert: `${e.name} — no written statement recorded`,
      });
    }
  }

  for (const a of absences) {
    if (!active(a.employeeId)) continue;
    const name = names.get(String(a.employeeId));
    // Over 7 days so far, whether or not an expected end date is recorded: a
    // spell with a future end date used to never ask for a fit note.
    const soFar = { ...a, endDate: a.endDate && new Date(a.endDate) < now ? a.endDate : null };
    if (needsFitNote(soFar, now)) {
      items.push({
        key: `${HR_PREFIX}fitnote:${a._id}`,
        title: `[ACTION] Fit note needed – ${name}`,
        description: `${name} has been off sick since ${day(a.startDate)}, more than 7 days. Ask for a fit note and record it on the absence${a.uuid ? ` (${at(linkTo('absenceRecord', a.uuid))})` : ''}; this task closes itself.`,
        dueDate: new Date(new Date(a.startDate).getTime() + 7 * DAY_MS),
        priority: 'high',
        appearsOn: new Date(new Date(a.startDate).getTime() + 7 * DAY_MS),
        alert: `${name} — fit note needed`,
      });
    }
    if (a.endDate && new Date(a.endDate) <= now && !a.returnToWork?.date) {
      items.push({
        key: `${HR_PREFIX}rtw:${a._id}`,
        title: `[ACTION] Return-to-work conversation – ${name}`,
        description: `${name} came back on ${day(a.endDate)}. Hold a short return-to-work conversation and record it on the absence${a.uuid ? ` (${at(linkTo('absenceRecord', a.uuid))})` : ''}; this task closes itself.`,
        dueDate: a.endDate,
        priority: 'normal',
        appearsOn: new Date(a.endDate),
        alert: `${name} — return-to-work conversation not recorded`,
      });
    }
  }

  for (const r of reviews) {
    if (!active(r.employeeId) || !r.nextReviewDate) continue;
    const due = new Date(r.nextReviewDate);
    if (due > new Date(now.getTime() + REVIEW_DAYS_AHEAD * DAY_MS)) continue;
    const name = names.get(String(r.employeeId));
    const overdue = due < now;
    items.push({
      key: `${HR_PREFIX}review:${r._id}:${day(due)}`,
      title: `[${overdue ? 'OVERDUE' : 'DUE'}] ${r.type} – ${name}`,
      description: `${name}'s next ${r.type.toLowerCase()} is due on ${day(due)}. Hold it and record it as a new review; this task closes itself once the next review is recorded or the date moved.`,
      dueDate: due,
      priority: overdue ? 'high' : 'normal',
      appearsOn: new Date(due.getTime() - REVIEW_DAYS_AHEAD * DAY_MS),
      alert: `${name} — ${r.type.toLowerCase()} due ${day(due)}`,
    });
  }

  // A hearing coming up on a case with no outcome yet: { _id, uuid, type,
  // hearingDate, outcome, employeeName }. Goes to the people who may open cases.
  for (const c of cases) {
    if (!c.hearingDate || c.outcome || c.closedDate) continue;
    const when = new Date(c.hearingDate);
    if (when < now || when > new Date(now.getTime() + HEARING_DAYS_AHEAD * DAY_MS)) continue;
    items.push({
      key: `${HR_PREFIX}hearing:${c._id}:${day(when)}`,
      title: `[DUE] ${c.type} hearing – ${c.employeeName}`,
      description: `${c.employeeName}'s ${String(c.type).toLowerCase()} hearing is on ${day(when)}. Open the case at ${at(linkTo('hrCase', c.uuid))}; this task closes itself once the outcome is recorded or the date has passed.`,
      dueDate: when,
      priority: 'normal',
      appearsOn: new Date(when.getTime() - HEARING_DAYS_AHEAD * DAY_MS),
      alert: `${c.employeeName} — ${String(c.type).toLowerCase()} hearing on ${day(when)}`,
    });
  }

  // A checklist past its date with steps still open: { _id, uuid, type,
  // dueDate, employeeName, openSteps: [labels] }. Leavers are chased after
  // they stop being active, so the name comes with the checklist.
  for (const c of checklists) {
    if (!c.dueDate || new Date(c.dueDate) >= now || !c.openSteps?.length) continue;
    const kind = `${c.type} checklist`;
    items.push({
      key: `${HR_PREFIX}checklist:${c._id}`,
      title: `[OVERDUE] ${kind} – ${c.employeeName}`,
      description: `${c.employeeName}'s ${kind.toLowerCase()} was due on ${day(c.dueDate)} and still has ${c.openSteps.length} step(s) open: ${c.openSteps.join('; ')}. Open it at ${notificationService.baseUrl()}${linkTo('employeeChecklist', c.uuid)}; this task closes itself when every step is done.`,
      dueDate: c.dueDate,
      priority: 'high',
      appearsOn: new Date(c.dueDate),
      alert: `${c.employeeName} — ${kind.toLowerCase()}: ${c.openSteps.length} step(s) open`,
    });
  }
  return items;
}

/**
 * The HR-record reminders a scan would raise as of `now`, without writing
 * anything, plus the people they go to. Shared by the scan below and the
 * upcoming-tasks preview.
 */
async function collectHrRecordReminders({ now = new Date() } = {}) {
  const { employee: Employee, user: User, absenceRecord: Absence, employeeReview: Review } = mdb.INTERNAL || {};
  if (!Employee || !User) return { items: [], people: [], skipped: 'models' };

  const roles = hrApproveJobRoles();
  const or = [{ role: 'admin' }];
  if (roles.length) or.push({ roles: { $in: roles } });
  const people = await User.find({ $or: or }).select('_id email emailVerified').lean();
  if (!people.length) return { items: [], people, skipped: 'no-admins' };

  const employees = await Employee.find({ status: 'active' })
    .select('_id name hireDate probation writtenStatement').lean();
  const ids = employees.map((e) => e._id);
  const absences = Absence
    ? await Absence.find({ employeeId: { $in: ids }, $or: [{ endDate: null }, { 'returnToWork.date': null }] })
      .select('_id uuid employeeId startDate endDate fitNote.receivedDate returnToWork.date').lean()
    : [];
  // Each person's latest review of each type sets the next due date; a later
  // review (even without a next date) supersedes an earlier one's.
  const allReviews = Review
    ? await Review.find({ employeeId: { $in: ids } }).select('_id employeeId type reviewDate nextReviewDate').sort({ reviewDate: -1 }).lean()
    : [];
  const latest = new Map();
  for (const r of allReviews) {
    const k = `${r.employeeId}:${r.type}`;
    if (!latest.has(k)) latest.set(k, r);
  }
  const reviews = [...latest.values()].filter((r) => r.nextReviewDate);

  const Task = mdb.INTERNAL?.task;
  // Open, or ticked by hand before Mark done was taken away from these: either
  // way the issued date was never recorded. Not one the system closed itself.
  const openStatements = Task
    ? await Task.find({ autoResolved: { $ne: true }, systemKey: { $regex: `^${STATEMENT_PREFIX}` } }).select('systemKey').lean()
    : [];
  const statementRaised = new Set(openStatements.map((t) => t.systemKey.slice(STATEMENT_PREFIX.length)));

  // Open checklists past their date, with the steps still open. Read only:
  // this also feeds the upcoming-tasks preview, so nothing is stamped here.
  const Checklist = mdb.INTERNAL?.employeeChecklist;
  const overdue = Checklist
    ? await Checklist.find({ completedDate: null, dueDate: { $lt: now } }).select('_id uuid employeeId type dueDate ticks').lean()
    : [];
  const checklists = [];
  for (const c of overdue) {
    const facts = await checklistService.loadFacts(c.employeeId);
    if (!facts.employee) continue;
    const openSteps = checklistService.stepStates(c, facts, now).filter((s) => !s.done).map((s) => s.label);
    checklists.push({ ...c, employeeName: facts.employee.name, openSteps });
  }

  // Open cases with a hearing date ahead of us.
  const Case = mdb.INTERNAL?.hrCase;
  const upcoming = Case
    ? await Case.find({ closedDate: null, outcome: null, hearingDate: { $gte: now } }).select('_id uuid employeeId type hearingDate outcome closedDate').lean()
    : [];
  const caseNames = upcoming.length
    ? new Map((await Employee.find({ _id: { $in: upcoming.map((c) => c.employeeId) } }).select('_id name').lean()).map((e) => [String(e._id), e.name]))
    : new Map();
  const cases = upcoming.map((c) => ({ ...c, employeeName: caseNames.get(String(c.employeeId)) || 'An employee' }));

  const userIds = people.map((u) => u._id);
  // Every HR record reminder is dealt with by updating the record, which
  // closes it; Mark done would only hide it (see taskService.ensureSystemTask).
  const items = hrReminderItems({ employees, absences, reviews, checklists, cases, statementRaised, now }).map((item) => ({ ...item, userIds, closesItself: true }));
  return { items, people };
}

async function checkHrRecords({ now = new Date() } = {}) {
  const stats = { created: 0, skipped: 0, errors: 0, resolved: 0 };
  const { items, people, skipped } = await collectHrRecordReminders({ now });
  if (skipped) return stats;

  const currentKeys = new Set();
  const alerts = [];
  for (const item of items) {
    currentKeys.add(item.key);
    try {
      const r = await taskService.ensureSystemTask({
        systemKey: item.key, title: item.title, description: item.description,
        dueDate: item.dueDate, priority: item.priority, userIds: item.userIds,
        dropOthers: true, // only people who still hold HR approve keep a copy
        closesItself: item.closesItself,
      });
      stats.created += r.created;
      stats.skipped += r.skipped;
      if (r.created > 0 || r.updated > 0 || r.reopened > 0) alerts.push(item.alert);
    } catch (err) {
      logger.error(`[hrComplianceService] Failed to create HR task ${item.key}: ${err.message}`);
      stats.errors++;
    }
  }
  if (stats.errors === 0) {
    try {
      stats.resolved = (await taskService.resolveStaleSystemTasks(HR_PREFIX, currentKeys)) || 0;
    } catch (err) {
      logger.error(`[hrComplianceService] Failed to close resolved HR tasks: ${err.message}`);
    }
  }

  if (alerts.length) {
    const today = now.toISOString().slice(0, 10);
    const lines = ['These need doing:', ...alerts];
    for (const u of people) {
      if (!u.email || !u.emailVerified) continue;
      try {
        await notificationService.enqueue({
          to: u.email,
          recipientUserId: u._id,
          subject: `HR: ${alerts.length} item(s) need doing`,
          html: notificationService.wrapTemplate({ heading: 'HR reminders', bodyLines: lines, ctaText: 'Open Human Resources', ctaUrl: `${notificationService.baseUrl()}/overview/human` }),
          text: lines.join('\n'),
          category: 'hr',
          dedupeKey: `hr-records-${today}:${u.email}`,
        });
      } catch (err) {
        logger.error(`[hrComplianceService] Failed to queue HR reminder email: ${err.message}`);
      }
    }
  }
  return stats;
}

export default {
  checkExpiriesAndCreateTasks,
  checkHrRecords,
  collectExpiryReminders,
  collectHrRecordReminders,
  KEY_PREFIX,
  HR_PREFIX,
  hrReminderItems,
  hrTaskTarget,
  hrApproveJobRoles,
};

export { checkExpiriesAndCreateTasks, checkHrRecords, collectExpiryReminders, collectHrRecordReminders, KEY_PREFIX, HR_PREFIX };
