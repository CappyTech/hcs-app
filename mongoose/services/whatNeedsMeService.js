import { startOfDay, endOfDay, addDays, format } from 'date-fns';
import mdb from './mongooseDatabaseService.js';
import taskService from './taskService.js';
import approval from './attendanceApprovalService.js';
import systemTaskPreview from './systemTaskPreviewService.js';
import vehicleCompliance from './vehicleComplianceService.js';
import hrCompliance from './hrComplianceService.js';
import rbac from '../config/rolePermissionsConfig.js';
import { canUserOpenPath } from './overviewAccess.js';
import modules from '../../services/moduleService.js';
import { scopeQuery as realScopeQuery } from '../../services/dataScopingService.js';
import { linkTo } from '../../services/linkService.js';
import CRUDControllerConfig from '../config/CRUDControllerConfig.js';
import logger from '../../services/loggerService.js';
import payrollBankCheck from './payrollBankCheckService.js';
import { isStaffologyMode } from '../../services/staffologyModeService.js';
import taxService from '../../services/taxService.js';

/**
 * "What needs me": the top of home. Three short lists, each line an action:
 *
 *   today    my tasks overdue or due today
 *   week     my tasks due in the next 7 days, and (for whoever may open
 *            /tasks/upcoming) the compliance reminders that become tasks
 *            this week (systemTaskPreviewService, read-only)
 *   waiting  what is waiting on me: approvals (attendance days I can approve,
 *            leave requests I can decide, my own planned days to confirm)
 *            and gaps in records I can change (a site with nobody in charge,
 *            a site past its end date, a vehicle with no MOT date, an
 *            employee with no right to work check); someone who may only
 *            view a site (a Site Manager) gets its site lines read-only
 *            and, for whoever may open the payroll dashboard while payroll
 *            is run in Staffology, closed pay runs whose wage line is
 *            missing from KashFlow or different (payrollBankCheckService)
 *
 * Role-aware by construction: every query is ANDed with the person's data
 * scope for that model (dataScopingService) and only runs when they may use
 * the page the action opens (the CRUD route guards, canUseAction). An
 * employee sees their own tasks and days; a site manager the sites that name
 * them; an admin everything. Each action deep-links into the right section
 * of the record (sectionHref: that section's editor), so "Bridge St has nobody in charge" opens straight on
 * "Name someone".
 *
 * Every source is independent and best-effort: one failing or slow source
 * drops out, logged, and the rest still show.
 */

const PER_GAP = 5;

/**
 * Where "change this part of the record" goes. A model whose record page
 * draws section cards (it declares `sections`, e.g. site) opens the section
 * as a pop-up on that page (#edit-<key>); any other opens the section's own
 * page (/vehicles/<ref>/edit/details), which works for every model.
 */
export function sectionHref(model, doc, section, config = CRUDControllerConfig) {
  const target = { ...doc, model };
  const modal = Array.isArray(config[model]?.sections) && config[model].sections.some((s) => s.key === section && !s.editor);
  return linkTo(target, doc.uuid, 'update', { section, modal });
}

/**
 * The section of a record that holds `field` ('motExpiryDate', or a nested
 * 'rightToWork.expiryDate' held by its top-level 'rightToWork'), so a link
 * opens the card with the date in it. Falls back to 'details'.
 */
export function sectionFor(model, field, config = CRUDControllerConfig) {
  const top = String(field || '').split('.')[0];
  const hit = (config[model]?.sections || []).find((s) => !s.editor && (s.fields || []).some((f) => f === field || f === top));
  return hit ? hit.key : 'details';
}
const SOURCE_TIMEOUT_MS = 4000;
const idOf = (v) => (v && v._id ? String(v._id) : v ? String(v) : null);

function within(promise, ms, label) {
  let timer;
  return Promise.race([
    promise.finally(() => clearTimeout(timer)),
    new Promise((resolve) => { timer = setTimeout(() => { logger.warn(`[whatNeedsMe] ${label} took too long`); resolve([]); }, ms); }),
  ]);
}

/**
 * @param {object} deps  injectable for tests
 */
export function createWhatNeedsMe({
  db = mdb,
  tasks = taskService,
  approvals = approval,
  preview = systemTaskPreview,
  scopeQuery = realScopeQuery,
  canUseAction = null,
  canOpenPath = canUserOpenPath,
  moduleOn = (m) => modules.isModelEnabled(m),
  payrollBank = payrollBankCheck,
  staffologyOn = isStaffologyMode,
} = {}) {
  // CRUDRoutes imports a lot; load it lazily so this module stays light for tests.
  let crud = canUseAction;
  async function can(user, model, action, path) {
    if (!crud) crud = (await import('../routes/CRUDRoutes.js')).canUseAction;
    return crud(user, model, action, path);
  }

  /** The person's data scope for a model, or null when they see none of it. */
  async function scoped(req, model, op, filter) {
    if (!moduleOn(model) || !db.INTERNAL?.[model]) return null;
    const scope = await scopeQuery(req, model, op);
    if (scope === null) return null;
    return Object.keys(scope || {}).length ? { $and: [scope, filter] } : filter;
  }

  // ── Record links from a system task's key ─────────────────────────────
  // 'vehicle:<id>:<field>:<date>' and 'employee:<id>:<field>:<date>' point at
  // the record whose date needs changing: open the section holding <field>.
  async function recordLinks(keys) {
    const want = { vehicle: new Set(), employee: new Set(), absenceRecord: new Set(), employeeChecklist: new Set(), hrCase: new Set(), employeeReview: new Set() };
    for (const k of keys) {
      // 'hr:<kind>:<id>…' (HR record reminders) names its record and section itself.
      const hr = hrCompliance.hrTaskTarget(k);
      if (hr) { want[hr.model].add(hr.id); continue; }
      const m = /^(vehicle|employee):([0-9a-f]{24}):/.exec(k || '');
      if (m && (m[1] === 'vehicle' ? k.startsWith(vehicleCompliance.KEY_PREFIX) : k.startsWith(hrCompliance.KEY_PREFIX))) want[m[1]].add(m[2]);
    }
    const out = new Map();
    for (const model of Object.keys(want)) {
      if (!want[model].size || !db.INTERNAL?.[model]) continue;
      const docs = await db.INTERNAL[model].find({ _id: { $in: [...want[model]] } }).select('_id uuid slug').lean();
      for (const d of docs) out.set(`${model}:${d._id}`, { model, doc: d });
    }
    return (key) => {
      const hr = hrCompliance.hrTaskTarget(key);
      if (hr) {
        const rec = out.get(`${hr.model}:${hr.id}`);
        return rec ? { ...rec, section: hr.section, open: hr.section === null } : null;
      }
      const m = /^(vehicle|employee):([0-9a-f]{24}):([^:]*)/.exec(key || '');
      const rec = m ? out.get(`${m[1]}:${m[2]}`) : null;
      return rec ? { ...rec, section: sectionFor(rec.model, m[3]) } : null;
    };
  }

  async function editAction(req, model, doc, section, label) {
    if (!(await can(req.user, model, 'update', linkTo(model, doc.uuid, 'update')))) return null;
    return { label, href: sectionHref(model, doc, section) };
  }

  // ── Sources ───────────────────────────────────────────────────────────
  async function myTasks(req, now) {
    const list = await tasks.getPendingTasksForUser(req.user._id);
    const dueTasks = list.filter((t) => t.dueDate);
    const links = await recordLinks(dueTasks.map((t) => t.systemKey).filter(Boolean));
    const todayEnd = endOfDay(now);
    const weekEnd = endOfDay(addDays(now, 7));
    const canRead = await can(req.user, 'task', 'read', linkTo('task', 'x'));
    const out = [];
    for (const t of dueTasks) {
      const due = new Date(t.dueDate);
      if (due > weekEnd) continue;
      const overdue = due < startOfDay(now);
      const rec = t.systemKey ? links(t.systemKey) : null;
      let action = null;
      if (rec?.open) {
        // No one section to fix: open the record itself (a checklist, a review).
        if (await can(req.user, rec.model, 'read', linkTo(rec.model, rec.doc.uuid))) action = { label: 'Open the record', href: linkTo(rec.model, rec.doc.uuid) };
      } else if (rec) action = await editAction(req, rec.model, rec.doc, rec.section, rec.model === 'vehicle' ? 'Update the vehicle' : 'Update the record');
      if (!action && canRead) action = { label: 'Open', href: linkTo('task', t.uuid) };
      out.push({
        id: `task:${t.uuid}`,
        kind: 'task',
        bucket: due <= todayEnd ? 'today' : 'week',
        title: t.title,
        detail: overdue ? `Overdue since ${format(due, 'd MMM')}` : (due <= todayEnd ? 'Due today' : `Due ${format(due, 'EEE d MMM')}`),
        when: due,
        severity: overdue ? 'critical' : (t.priority === 'high' ? 'warning' : 'info'),
        action,
        // Done by updating the record (action above), not by ticking it.
        complete: t.closesItself ? null : t.uuid,
      });
    }
    return out;
  }

  async function attendanceApprovals(req, now) {
    const user = req.user;
    const Att = db.INTERNAL?.attendance;
    if (!Att || !moduleOn('attendance')) return [];
    const approver = user.role === 'admin' || rbac.hasGroup(user, 'siteOps', 'approve', { project: true });
    const out = [];
    if (approver) {
      const since = addDays(startOfDay(now), -90);
      const records = await Att.find({ status: { $in: approvals.AWAITING }, date: { $gte: since } })
        .sort({ date: 1 }).limit(500).lean();
      if (records.length) {
        const ctx = await approvals.contextFor(req, records, db);
        const mine = records.filter((r) => approvals.decideApprove(ctx, r, now).ok);
        if (mine.length) {
          const first = new Date(mine[0].date);
          out.push({
            id: 'approve:attendance',
            kind: 'approval',
            bucket: 'waiting',
            title: `${mine.length} attendance day${mine.length === 1 ? '' : 's'} waiting for your approval`,
            detail: `Oldest ${format(first, 'EEE d MMM')}`,
            when: first,
            severity: mine.length > 20 ? 'warning' : 'info',
            action: { label: 'Review', href: `/daily/${format(first, 'yyyy-MM-dd')}` },
          });
        }
      }
    }
    // My own planned days that have come: confirm them
    const who = [];
    if (user.employeeId) who.push({ employeeId: user.employeeId });
    if (user.subcontractorId) who.push({ subcontractorId: user.subcontractorId });
    if (who.length) {
      const planned = await Att.find({ status: 'planned', date: { $lte: endOfDay(now), $gte: addDays(startOfDay(now), -30) }, $or: who })
        .sort({ date: 1 }).limit(60).lean();
      const due = planned.filter((r) => approvals.isDue(r, now));
      if (due.length) {
        const first = new Date(due[0].date);
        out.push({
          id: 'confirm:attendance',
          kind: 'approval',
          bucket: 'waiting',
          title: `Confirm ${due.length} day${due.length === 1 ? '' : 's'} you were planned to work`,
          detail: `From ${format(first, 'EEE d MMM')}`,
          when: first,
          severity: 'info',
          action: { label: 'Confirm', href: `/daily/${format(first, 'yyyy-MM-dd')}` },
        });
      }
    }
    return out;
  }

  async function leaveToDecide(req) {
    if (!(await can(req.user, 'holidayRequest', 'update', linkTo('holidayRequest', 'x', 'update')))) return [];
    const filter = await scoped(req, 'holidayRequest', 'u', { status: 'pending' });
    if (!filter) return [];
    const rows = await db.INTERNAL.holidayRequest.find(filter).sort({ startDate: 1 }).limit(20)
      .populate('employeeId', 'name').lean();
    const own = idOf(req.user.employeeId);
    return rows
      .filter((r) => idOf(r.employeeId) !== own)
      .slice(0, PER_GAP)
      .map((r) => ({
        id: `leave:${r.uuid}`,
        kind: 'approval',
        bucket: 'waiting',
        title: `${r.employeeId?.name || 'Someone'} asked for ${r.daysRequested} day${r.daysRequested === 1 ? '' : 's'} off`,
        detail: `From ${format(new Date(r.startDate), 'EEE d MMM')}`,
        when: new Date(r.startDate),
        severity: 'info',
        action: { label: 'Decide', href: linkTo('holidayRequest', r.uuid, 'update') },
      }));
  }

  /**
   * One kind of gap: records in the person's scope matching `where`, each
   * line opening `section` of the record. `more` links to the list view.
   */
  async function gap(req, { key, model, where, sort, label, action, section, more, readLabel = null }) {
    const canEdit = await can(req.user, model, 'update', linkTo(model, 'x', 'update'));
    // Someone who may only look (a Site Manager and their sites) still hears
    // about it, with the record to open instead of an editor.
    const canRead = !canEdit && readLabel && await can(req.user, model, 'read', linkTo(model, 'x'));
    if (!canEdit && !canRead) return [];
    const filter = await scoped(req, model, canEdit ? 'u' : 'r', where);
    if (!filter) return [];
    const M = db.INTERNAL[model];
    const [docs, total] = await Promise.all([
      M.find(filter).sort(sort || { createdAt: -1 }).limit(PER_GAP).lean(),
      M.countDocuments(filter),
    ]);
    const items = docs.map((d) => ({
      id: `${key}:${d.uuid}`,
      kind: 'gap',
      bucket: 'waiting',
      title: label(d),
      detail: '',
      when: null,
      severity: 'warning',
      action: canEdit
        ? { label: action, href: sectionHref(model, d, section) }
        : { label: readLabel, href: linkTo({ ...d, model }, d.uuid) },
    }));
    if (total > docs.length && items.length) {
      items[items.length - 1].more = { count: total - docs.length, href: more };
    }
    return items;
  }

  const OPEN_SITE = { status: { $ne: 'Completed' } };
  const gaps = (req, now) => [
    gap(req, {
      key: 'site-nobody', model: 'site',
      where: { ...OPEN_SITE, 'siteManagers.0': { $exists: false } },
      sort: { startDate: 1 },
      label: (d) => `${d.title} has nobody in charge`,
      action: 'Name someone', section: 'managers',
      readLabel: 'Open the site',
      more: '/sites?view=site.noSiteManager',
    }),
    gap(req, {
      key: 'site-ended', model: 'site',
      where: { ...OPEN_SITE, endDate: { $ne: null, $lt: startOfDay(now) } },
      sort: { endDate: 1 },
      label: (d) => `${d.title} is past its end date`,
      action: 'Update the dates', section: 'details',
      readLabel: 'Open the site',
      more: '/sites?view=site.overdue',
    }),
    gap(req, {
      key: 'vehicle-mot', model: 'vehicle',
      where: { availabilityStatus: { $ne: 'Disposed' }, $or: [{ motExpiryDate: null }, { motExpiryDate: { $exists: false } }] },
      sort: { registrationNumber: 1 },
      label: (d) => `${d.registrationNumber || 'A vehicle'} has no MOT date`,
      action: 'Add the MOT date', section: sectionFor('vehicle', 'motExpiryDate'),
      more: '/vehicles',
    }),
    gap(req, {
      key: 'employee-rtw', model: 'employee',
      where: { status: 'active', $or: [{ 'rightToWork.checkedDate': null }, { 'rightToWork.checkedDate': { $exists: false } }] },
      sort: { name: 1 },
      label: (d) => `${d.name || 'An employee'} has no right to work check recorded`,
      action: 'Record the check', section: sectionFor('employee', 'rightToWork'),
      more: '/employees?view=employee.active',
    }),
  ];

  async function comingUp(req, now) {
    if (!canOpenPath(req.user, '/tasks/upcoming')) return [];
    const result = await preview.preview({ asOf: preview.asOfDate(7, now), now });
    const fresh = result.areas.flatMap((a) => a.items.filter((i) => i.state === 'new' && i.appearsOn));
    const links = await recordLinks(fresh.map((i) => i.key));
    const out = [];
    for (const i of fresh.slice(0, 8)) {
      const rec = links(i.key);
      const action = rec ? await editAction(req, rec.model, rec.doc, rec.section, 'Update now') : null;
      out.push({
        id: `upcoming:${i.key}`,
        kind: 'upcoming',
        bucket: 'week',
        title: i.title.replace(/^\[(EXPIRING|EXPIRED)\]\s*/, ''),
        detail: `Becomes a task ${format(new Date(i.appearsOn), 'EEE d MMM')}`,
        when: new Date(i.appearsOn),
        severity: 'info',
        action: action || { label: 'See what is coming', href: '/tasks/upcoming?days=7' },
      });
    }
    return out;
  }

  /** Closed pay runs whose wage line is not in KashFlow, or is there at a different amount. */
  async function wagesNotInBank(req, now) {
    if (!staffologyOn() || !canOpenPath(req.user, '/payroll/dashboard')) return [];
    const check = await payrollBank.loadCheck({ taxYear: taxService.getCurrentTaxYear(), now });
    return (check?.warnings || []).map((w) => {
      const paid = new Date(`${w.payDay}T12:00:00Z`);
      return {
        id: `wages:${w.key}`,
        kind: 'gap',
        bucket: 'waiting',
        title: w.result === 'different'
          ? `Wages paid ${format(paid, 'd MMM')} are in KashFlow at a different amount`
          : `Wages paid ${format(paid, 'd MMM')} are not in KashFlow`,
        detail: '',
        when: paid,
        severity: 'warning',
        action: { label: 'See pay runs', href: '/payroll/runs' },
      };
    });
  }

  /**
   * @returns {Promise<{ today: object[], week: object[], waiting: object[], total: number }>}
   */
  async function build(req, now = new Date()) {
    const empty = { today: [], week: [], waiting: [], total: 0 };
    if (!req?.user) return empty;
    const sources = [
      ['tasks', myTasks(req, now)],
      ['attendance', attendanceApprovals(req, now)],
      ['leave', leaveToDecide(req, now)],
      ...gaps(req, now).map((p, i) => [`gap${i}`, p]),
      ['upcoming', comingUp(req, now)],
      ['wages', wagesNotInBank(req, now)],
    ];
    const settled = await Promise.allSettled(sources.map(([label, p]) => within(Promise.resolve(p), SOURCE_TIMEOUT_MS, label)));
    const items = [];
    settled.forEach((r, i) => {
      if (r.status === 'fulfilled') items.push(...(r.value || []));
      else logger.warn(`[whatNeedsMe] ${sources[i][0]} failed: ${r.reason?.message || r.reason}`);
    });
    const byWhen = (a, b) => (a.when ? a.when.getTime() : Infinity) - (b.when ? b.when.getTime() : Infinity);
    const out = {
      today: items.filter((i) => i.bucket === 'today').sort(byWhen),
      week: items.filter((i) => i.bucket === 'week').sort(byWhen),
      // Approvals first, then gaps, each in the order found
      waiting: [...items.filter((i) => i.bucket === 'waiting' && i.kind === 'approval'), ...items.filter((i) => i.bucket === 'waiting' && i.kind !== 'approval')],
    };
    out.total = out.today.length + out.week.length + out.waiting.length;
    return out;
  }

  return { build, myTasks, attendanceApprovals, leaveToDecide, gap, comingUp, wagesNotInBank, recordLinks };
}

const instance = createWhatNeedsMe();
export const build = instance.build;
export default { build, createWhatNeedsMe, sectionHref, sectionFor };
