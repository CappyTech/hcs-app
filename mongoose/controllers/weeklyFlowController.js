import path from 'path';
import { formatInTimeZone } from 'date-fns-tz';
import logger from '../../services/loggerService.js';
import weeklyFlowService from '../services/weeklyFlowService.js';
import overviewEngine from '../services/overviewEngine.js';
import rbac from '../config/rolePermissionsConfig.js';
import openRunCheck from '../services/openRunCheckService.js';
import hcsSync from '../services/hcsSyncService.js';
import auditLog from '../../services/auditLogService.js';

const PAYROLL_ROLES = ['admin', 'accountant'];
/** Step 5 shows hours and pay rates, so only payroll people see it, not everyone who can open the page. */
export const canSeeStaffologyChanges = (user) => !!user && (PAYROLL_ROLES.includes(user.role) || rbac.hasGroup(user, 'payroll', 'view'));
/** Who may press "Pull from Staffology": the same people the route lets through. */
export const canPullStaffology = (user) => !!user && (PAYROLL_ROLES.includes(user.role) || rbac.hasGroup(user, 'payroll', 'edit'));

const params = (req) => [parseInt(req.params.year), parseInt(req.params.week)];
const back = (req, anchor) => `/weekly-flow/${parseInt(req.params.year)}/${parseInt(req.params.week)}${anchor ? `#${anchor}` : ''}`;
const plural = (n, one, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** GET /weekly-flow/:year?/:week? */
export const getWeekFlow = async (req, res, next) => {
  try {
    const { week, flow, lockedRun, employees, subcontractors } = await weeklyFlowService.loadWeek(...params(req));
    // Null outside Staffology mode, and when it cannot be worked out: the page still opens.
    const staffologyChanges = canSeeStaffologyChanges(req.user) ? await openRunCheck.loadForWeek({ weekDays: week.days }) : null;
    res.render(path.join('tailwindcss', 'attendance', 'week-flow'), {
      title: `Weekly attendance — Tax Week ${week.week}`,
      week,
      flow,
      lockedRun,
      employees,
      subcontractors,
      dayLabels: week.days.map((d) => formatInTimeZone(new Date(`${d}T12:00:00Z`), 'Europe/London', 'EEE d')),
      canApprove: rbac.hasGroup(req.user, 'siteOps', 'approve'),
      staffologyChanges,
      canPullStaffology: canPullStaffology(req.user),
      personKey: weeklyFlowService.personKey,
      // Home › Projects › Weekly attendance (the overview), following the hierarchy
      crumbs: overviewEngine.breadcrumbs(req, 'weekly'),
    });
  } catch (err) {
    next(err);
  }
};

/** POST /weekly-flow/:year/:week/assignments */
export const postAssignment = async (req, res, next) => {
  try {
    const { siteUuid, title, employees, subcontractors, estimatedHours } = req.body;
    await weeklyFlowService.createAssignment(...params(req), { siteUuid, title, employees, subcontractors, estimatedHours });
    req.flash('success', 'Assignment added.');
    res.redirect(back(req, 'step-2'));
  } catch (err) {
    if (err.status === 400 || err.name === 'ValidationError') {
      req.flash('error', err.status === 400 ? err.message : 'Could not add the assignment.');
      return res.redirect(back(req, 'step-2'));
    }
    next(err);
  }
};

/** POST /weekly-flow/:year/:week/copy-previous */
export const postCopyPrevious = async (req, res, next) => {
  try {
    const copied = await weeklyFlowService.copyPreviousWeek(...params(req));
    req.flash(copied ? 'success' : 'error', copied
      ? `Copied ${plural(copied, 'assignment')} from last week.`
      : 'Nothing to copy: last week had no assignments on sites still running, or they are already here.');
    res.redirect(back(req, 'step-2'));
  } catch (err) {
    next(err);
  }
};

/** POST /weekly-flow/:year/:week/record */
export const postRecord = async (req, res, next) => {
  try {
    const { assignmentUuid, days, hours } = req.body;
    const { created, skipped } = await weeklyFlowService.recordAttendance(...params(req), {
      assignmentUuid,
      days,
      hours,
      isAdmin: req.user?.role === 'admin',
    });
    logger.info(`[weeklyFlowController] Recorded ${created} attendance rows for assignment ${assignmentUuid}`);
    if (created) req.flash('success', `Recorded ${plural(created, 'day')} as pending.`);
    if (skipped.length) req.flash('error', `${plural(skipped.length, 'day')} skipped: already recorded, on approved holiday, or in a locked payroll period.`);
    if (!created && !skipped.length) req.flash('error', 'Nothing was ticked. Tick at least one day, then save again.');
    res.redirect(back(req, 'step-3'));
  } catch (err) {
    if (err.status === 400) {
      req.flash('error', err.message);
      return res.redirect(back(req, 'step-3'));
    }
    next(err);
  }
};

/**
 * POST /weekly-flow/:year/:week/staffology-pull
 * Ask hcs-sync to sync Staffology now, so step 5 compares the run as it stands.
 */
export const postStaffologyPull = async (req, res, next) => {
  try {
    const result = await hcsSync.pullStaffology();
    if (!result.ok) {
      req.flash('error', result.message);
      return res.redirect(back(req, 'step-5'));
    }
    auditLog.record('staffology_pulled_live', req, { meta: { payRuns: result.payRuns, problems: result.problems } });
    req.flash(result.problems ? 'warning' : 'success', hcsSync.staffologyPullMessage(result));
    res.redirect(back(req, 'step-5'));
  } catch (err) {
    next(err);
  }
};

export default { getWeekFlow, postAssignment, postCopyPrevious, postRecord, postStaffologyPull };
