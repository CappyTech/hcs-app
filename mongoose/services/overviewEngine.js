import mdb from './mongooseDatabaseService.js';
import rbac from '../config/rolePermissionsConfig.js';
import registry from '../config/overviews/index.js';
import { canUserOpenPath } from './overviewAccess.js';
import { listConfig } from './listDefinitionService.js';
import { scopeQuery } from '../../services/dataScopingService.js';
import logger from '../../services/loggerService.js';
import kashflowProjectService from './kashflowProjectService.js';
import payrollOverviewService from './payrollOverviewService.js';
import currencyService from '../../services/currencyService.js';
import { cisSupplierQuery } from '../../services/cisService.js';
import taxService from '../../services/taxService.js';
import { formatInTimeZone } from 'date-fns-tz';
import weeklyFlowService from './weeklyFlowService.js';
import staffologyMode from '../../services/staffologyModeService.js';
import { linkTo } from '../../services/linkService.js';

/**
 * Overview engine: turns the definitions in config/overviews into page data.
 *
 * Depth 1 (area) → buildArea, depth 2 (model overview) → buildNodeOverview,
 * depth 3 (list) → resolveListView, used by listController for ?view= and
 * breadcrumbs. Every figure, link and page goes through the same permission
 * checks the routes use (rolePermissionsConfig + dataScopingService), so what
 * a person sees is never more than what they could open.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

// ── Filter vocabulary ────────────────────────────────────────────────────
// Definitions use plain Mongo conditions plus a few relative-date operators,
// resolved against `now` at request time:
//   { $withinNextDays: n }  → now … now + n days
//   { $withinPastDays: n }  → now − n days … now
//   { $notAfterDays: n }    → anything up to now + n days (includes the past)
//   { $beforeNow: true }    → before now
//   { $afterNow: true }     → now or later
//   { $set: true|false }    → field has / has no value
//   { $me: true }           → equals the viewing user's _id (e.g. "your tasks")
//   { $currentTaxYear: true } → the UK tax year now, as payroll stores it ('2026/27')
const RELATIVE = {
  $withinNextDays: (n, now) => ({ $gte: now, $lte: new Date(now.getTime() + n * DAY_MS) }),
  $withinPastDays: (n, now) => ({ $gte: new Date(now.getTime() - n * DAY_MS), $lte: now }),
  $notAfterDays: (n, now) => ({ $ne: null, $lte: new Date(now.getTime() + n * DAY_MS) }),
  $beforeNow: (_v, now) => ({ $ne: null, $lt: now }),
  $afterNow: (_v, now) => ({ $ne: null, $gte: now }),
  $set: (v) => (v ? { $ne: null } : null),
  // No user → match nothing rather than everything
  $me: (_v, _now, ctx) => (ctx?.userId ? { $eq: ctx.userId } : { $in: [] }),
  $currentTaxYear: (_v, now) => {
    const { taxYear } = taxService.calculateTaxYearAndMonth(now);
    return { $eq: `${taxYear}/${String(taxYear + 1).slice(-2)}` };
  },
};

function compileWhere(where = {}, now = new Date(), ctx = {}) {
  const out = {};
  for (const [field, cond] of Object.entries(where || {})) {
    if (field === '$and' || field === '$or') {
      out[field] = cond.map((c) => compileWhere(c, now, ctx));
      continue;
    }
    if (cond && typeof cond === 'object' && !Array.isArray(cond) && !(cond instanceof Date)) {
      const merged = {};
      for (const [op, arg] of Object.entries(cond)) {
        if (RELATIVE[op]) {
          const r = RELATIVE[op](arg, now, ctx);
          if (r === null) { out[field] = null; continue; }
          Object.assign(merged, r);
        } else {
          merged[op] = arg;
        }
      }
      if (out[field] !== null) out[field] = merged;
    } else {
      out[field] = cond;
    }
  }
  return out;
}

// ── Models & permissions ────────────────────────────────────────────────
function modelFor(name) {
  for (const ns of ['INTERNAL', 'REST', 'PAPERLESS']) {
    const m = mdb[ns]?.[name];
    if (m && typeof m.find === 'function') return m;
  }
  return null;
}

function perms(req) {
  // role: every role held (primary + job roles) -- the rbac helpers take an array.
  return { role: rbac.rolesOf(req.user), custom: req.user?.customPermissions || {} };
}

// One rule for every page (services/overviewAccess.js, which the nav uses too).
function canOpenPath(req, path) {
  return canUserOpenPath(req.user, path);
}

function canListModel(req, model) {
  if (!req.user || !model) return false;
  const { role, custom } = perms(req);
  return rbac.canAccess(role, model, 'l', custom).allowed;
}

// Can the user see this node's records? Most nodes use the generic list and
// the model rule. A node whose list is a custom page guarded by a route
// (`listRoute`, e.g. payroll runs) uses that route's rule instead: that's what
// decides who may read those records.
function canSeeNode(req, node) {
  if (!node?.model) return false;
  if (node.listRoute) return canOpenPath(req, node.listRoute);
  return canListModel(req, node.model);
}

// The figure's condition AND the node's base filter AND the user's data scope;
// null when they can't see it. `baseWhere` mirrors an alias list's baseFilter
// (e.g. subcontractors = suppliers with CIS details) so counts match the list.
// Route-guarded nodes have no per-record scoping: the route grants the whole set.
async function scopedFilter(req, node, where, now) {
  let scope = {};
  if (!node.listRoute) {
    scope = await scopeQuery(req, node.model, 'l');
    if (scope === null) return null;
  } else if (!canSeeNode(req, node)) {
    return null;
  }
  const ctx = { userId: req.user?._id };
  const own = compileWhere(where, now, ctx);
  const base = node.baseWhere ? compileWhere(node.baseWhere, now, ctx) : {};
  const parts = [own, base].filter((p) => Object.keys(p).length);
  const compiled = parts.length > 1 ? { $and: parts } : (parts[0] || {});
  if (!Object.keys(scope).length) return compiled;
  if (!Object.keys(compiled).length) return scope;
  return { $and: [compiled, scope] };
}

// Where a node leads: its overview if the user can open it, else its list.
function nodeHref(req, node) {
  if (staffologyMode.hidesModel(node.model)) return null; // payroll engine, Staffology mode
  if (node.overviewPath && canOpenPath(req, node.overviewPath)) return node.overviewPath;
  if (node.model && node.listPath && canSeeNode(req, node)) return node.listPath;
  return null;
}

// Custom list pages (listRoute) don't take ?view=, so their figures open the
// list itself; the overview's own lists show the matching rows.
function figureHref(node, figureId) {
  if (node.listRoute) return node.listPath;
  return `${node.listPath}?view=${encodeURIComponent(`${node.id}.${figureId}`)}`;
}

// A row's detail page: `readPath` with :uuid for custom pages, else the generic read page.
function readHref(node, row) {
  if (!row?.uuid || node.readPath === false) return null;
  return node.readPath ? node.readPath.replace(':uuid', encodeURIComponent(row.uuid)) : linkTo(node.model, row.uuid);
}

// ── Breadcrumbs ──────────────────────────────────────────────────────────
// Home › area › … › node, following primary parents. `from` picks a
// non-primary parent when the visitor came that way.
function breadcrumbs(req, nodeOrAreaId, { from } = {}) {
  const chain = [];
  let id = nodeOrAreaId;
  const visited = new Set();
  while (id && !visited.has(id)) {
    visited.add(id);
    const area = registry.getArea(id);
    if (area) {
      chain.unshift({ label: area.label, href: canOpenPath(req, area.path) ? area.path : null });
      break;
    }
    const node = registry.getNode(id);
    if (!node) break;
    chain.unshift({ label: node.label.many, href: nodeHref(req, node) });
    const parents = node.parents || [];
    id = (from && parents.includes(from)) ? from : parents[0];
  }
  return [{ label: 'Home', href: '/' }, ...chain];
}

// ── Figures ──────────────────────────────────────────────────────────────
async function computeFigure(req, ref, now) {
  const found = registry.getFigure(ref);
  if (!found) return null;
  const { node, figureId, figure } = found;
  if (!canSeeNode(req, node)) return null;
  const base = {
    ref, label: figure.label, hint: figure.hint || null, severity: figure.severity || null,
    href: figureHref(node, figureId), value: null, display: null,
  };
  const Model = modelFor(node.model);
  if (!Model) return base;
  try {
    const filter = await scopedFilter(req, node, figure.where, now);
    if (filter === null) return null;
    if (figure.sum) {
      // A total over the matching rows (e.g. fuel spend); the link still opens those rows
      const [agg] = await Model.aggregate([
        { $match: filter },
        // `sum` is a field name, or a Mongo expression for derived totals (e.g. gross − paid)
        { $group: { _id: null, total: { $sum: typeof figure.sum === 'string' ? `$${figure.sum}` : figure.sum } } },
      ]);
      const total = agg?.total;
      base.value = Number(total?._bsontype === 'Decimal128' ? total.toString() : (total || 0));
      base.display = figure.format === 'money'
        ? formatValue(base.value, 'money')
        : `${Math.round(base.value).toLocaleString('en-GB')}${figure.unit ? ` ${figure.unit}` : ''}`;
    } else {
      base.value = await Model.countDocuments(filter);
    }
  } catch (err) {
    logger.warn(`[overviewEngine] figure ${ref} failed: ${err.message}`);
  }
  return base;
}

const fullRef = (node, ref) => (ref.includes('.') ? ref : `${node.id}.${ref}`);

async function computeFigures(req, node, refs, now) {
  const figures = await Promise.all((refs || []).map((r) => computeFigure(req, fullRef(node, r), now)));
  return figures.filter(Boolean);
}

// ── Breakdowns ───────────────────────────────────────────────────────────
// Segment links reuse the list's own tabs or select filters when they cover
// the field; otherwise the segment is shown without a link.
function segmentHref(node, by, value) {
  if (value === null || value === undefined || value === '') return null;
  const cfg = listConfig(node.listName || node.model);
  if (cfg.tabsby === by) return `${node.listPath}?tab=${encodeURIComponent(value)}`;
  const filter = (cfg.filters || []).find((f) => f.field === by && f.type === 'select');
  if (filter) return `${node.listPath}?f_${encodeURIComponent(by)}=${encodeURIComponent(value)}`;
  return null;
}

async function computeBreakdown(req, node, bd, now) {
  const Model = modelFor(node.model);
  if (!Model) return null;
  try {
    const filter = await scopedFilter(req, node, bd.where, now);
    if (filter === null) return null;
    const groups = await Model.aggregate([
      { $match: filter },
      { $group: { _id: `$${bd.by}`, count: { $sum: 1 } } },
      { $sort: { count: -1 } },
    ]);
    return {
      label: bd.label,
      segments: groups.map((g) => ({
        label: g._id === null || g._id === undefined || g._id === '' ? 'Not set' : (bd.labels?.[g._id] || String(g._id)),
        count: g.count,
        href: segmentHref(node, bd.by, g._id),
      })),
    };
  } catch (err) {
    logger.warn(`[overviewEngine] breakdown ${node.id}.${bd.by} failed: ${err.message}`);
    return null;
  }
}

// ── Row lists ────────────────────────────────────────────────────────────
function getPath(obj, path) {
  return path.split('.').reduce((o, k) => (o == null ? o : o[k]), obj);
}

function formatValue(value, format) {
  if (value === null || value === undefined || value === '') return '—';
  if (format === 'date' || value instanceof Date) {
    const d = new Date(value);
    return isNaN(d.getTime()) ? '—' : d.toLocaleDateString('en-GB', { timeZone: 'Europe/London' });
  }
  if (format === 'money') {
    const n = Number(value?._bsontype === 'Decimal128' ? value.toString() : value);
    return isNaN(n) ? '—' : n.toLocaleString('en-GB', { style: 'currency', currency: 'GBP' });
  }
  if (typeof value === 'boolean') return value ? 'Yes' : 'No';
  if (value?._bsontype === 'Decimal128') return value.toString();
  return String(value);
}

async function resolveRefs(rows, columns) {
  const lookups = {};
  for (const col of columns.filter((c) => c.ref)) {
    const ids = [...new Set(rows.map((r) => getPath(r, col.field)).filter(Boolean).map(String))];
    const RefModel = modelFor(col.ref.model);
    if (!ids.length || !RefModel) { lookups[col.field] = {}; continue; }
    try {
      const docs = await RefModel.find({ _id: { $in: ids } }).select(col.ref.field).lean();
      lookups[col.field] = Object.fromEntries(docs.map((d) => [String(d._id), getPath(d, col.ref.field)]));
    } catch {
      lookups[col.field] = {};
    }
  }
  return lookups;
}

async function computeList(req, ownerNode, list, now) {
  const figure = list.figure ? registry.getFigure(fullRef(ownerNode, list.figure)) : null;
  // Rows come from the figure's model: a group node's lists borrow other nodes' figures
  const node = figure ? figure.node : ownerNode;
  if (!canSeeNode(req, node)) return null;
  const Model = modelFor(node.model);
  if (!Model) return null;
  const where = figure ? figure.figure.where : list.where;
  try {
    const filter = await scopedFilter(req, node, where, now);
    if (filter === null) return null;
    const [rows, total] = await Promise.all([
      Model.find(filter).sort(list.sort || { createdAt: -1 }).limit(list.limit || 10).lean(),
      Model.countDocuments(filter),
    ]);
    // Hide columns that are empty on every row (e.g. Subcontractor on employee-only records)
    const columns = list.columns.filter((c) => rows.some((r) => getPath(r, c.field) != null && getPath(r, c.field) !== ''));
    const lookups = await resolveRefs(rows, columns);
    return {
      title: list.title || figure?.figure.label || node.label.many,
      severity: figure?.figure.severity || null,
      columns: columns.map((c) => c.label),
      rows: rows.map((r) => ({
        href: readHref(node, r),
        cells: columns.map((c) => {
          const raw = getPath(r, c.field);
          if (c.ref) return formatValue(lookups[c.field]?.[String(raw)] ?? null);
          // `minus`: show field − other field (e.g. gross − paid = still owed)
          if (c.minus) {
            const num = (v) => Number(v?._bsontype === 'Decimal128' ? v.toString() : (v || 0));
            return formatValue(num(raw) - num(getPath(r, c.minus)), c.format);
          }
          return formatValue(raw, c.format);
        }),
      })),
      total,
      href: figure ? figureHref(figure.node, figure.figureId) : node.listPath,
    };
  } catch (err) {
    logger.warn(`[overviewEngine] list ${node.id} failed: ${err.message}`);
    return null;
  }
}

// ── Custom panels ────────────────────────────────────────────────────────
// For things a generic definition can't express. Each returns the same shape
// as computeList so the template renders them identically.
const customPanels = {
  async unassignedEmployees(req, now) {
    if (!canListModel(req, 'employee') || !canListModel(req, 'assignment')) return null;
    const Employee = modelFor('employee');
    const Assignment = modelFor('assignment');
    if (!Employee || !Assignment) return null;
    const weekAgo = new Date(now.getTime() - 7 * DAY_MS);
    const assigned = await Assignment.distinct('assignedEmployees', {
      status: { $in: ['Planned', 'In Progress'] },
      weekStart: { $gte: weekAgo },
    });
    const filter = { status: 'active', _id: { $nin: assigned } };
    const [rows, total] = await Promise.all([
      Employee.find(filter).sort({ name: 1 }).limit(10).select('uuid name position').lean(),
      Employee.countDocuments(filter),
    ]);
    return {
      title: 'Active employees with no current assignment',
      severity: null,
      columns: ['Name', 'Role'],
      rows: rows.map((r) => ({ href: linkTo('employee', r.uuid), cells: [formatValue(r.name), formatValue(r.position)] })),
      total,
      href: '/assignments',
      linkLabel: 'Open assignments',
    };
  },
};

// Purchases are joined to suppliers by SupplierCode (KashFlow data: no ObjectId refs).
customPanels.subcontractorRecentPurchases = async (req, now) => {
  if (!canListModel(req, 'supplier') || !canListModel(req, 'purchase')) return null;
  const Supplier = modelFor('supplier');
  const Purchase = modelFor('purchase');
  if (!Supplier || !Purchase) return null;
  const codes = await Supplier.distinct('Code', { $and: [cisSupplierQuery(), { IsArchived: { $ne: true } }] });
  if (!codes.length) return null;
  const scope = await scopeQuery(req, 'purchase', 'l');
  if (scope === null) return null;
  const own = { SupplierCode: { $in: codes }, IssuedDate: { $gte: new Date(now.getTime() - 30 * DAY_MS) } };
  const filter = Object.keys(scope).length ? { $and: [own, scope] } : own;
  const [rows, total] = await Promise.all([
    Purchase.find(filter).sort({ IssuedDate: -1 }).limit(10).select('uuid Number SupplierName IssuedDate GrossAmount').lean(),
    Purchase.countDocuments(filter),
  ]);
  return {
    title: 'Subcontractor purchases in the last 30 days',
    severity: null,
    columns: ['Number', 'Subcontractor', 'Date', 'Gross'],
    rows: rows.map((r) => ({
      href: r.uuid ? linkTo('purchase', r) : null,
      cells: [formatValue(r.Number), formatValue(r.SupplierName), formatValue(r.IssuedDate, 'date'), formatValue(r.GrossAmount, 'money')],
    })),
    total,
    href: '/purchases',
  };
};

// CIS returns, one row per tax month: this month and the five before it, each
// opening its month on the CIS dashboard (which works the figures out). The
// dates are the dashboard's own (taxService), so the two never disagree.
const TAX_MONTH_SHORT = ['Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec', 'Jan', 'Feb', 'Mar'];
// Period dates are midnight UK time, which in summer is 23:00 UTC the day
// before; formatted in the server's zone (UTC in production) they showed the 5th.
const ukDate = (d) => formatInTimeZone(d, 'Europe/London', 'dd/MM/yyyy');
const daysText = (n) => `${n} day${n === 1 ? '' : 's'}`;
customPanels.cisReturnMonths = async (req, now) => {
  if (!canOpenPath(req, '/CIS/Dashboard')) return null;
  const current = taxService.calculateTaxYearAndMonth(now);
  const rows = [];
  for (let back = 0; back < 6; back += 1) {
    const idx = current.taxYear * 12 + (current.taxMonth - 1) - back;
    const taxYear = Math.floor(idx / 12);
    const taxMonth = (idx % 12) + 1;
    const r = taxService.getCurrentMonthlyReturn(taxYear, taxMonth);
    const days = Math.trunc((r.submissionDeadline.getTime() - now.getTime()) / DAY_MS);
    const status = back === 0 ? `This month, due in ${daysText(days)}`
      : days > 0 ? `Due in ${daysText(days)}`
        : days === 0 ? 'Due today' : 'Past';
    rows.push({
      href: `/CIS/Dashboard/${taxYear}/${taxMonth}`,
      cells: [
        `M${taxMonth} ${TAX_MONTH_SHORT[taxMonth - 1]} ${taxYear}/${String(taxYear + 1).slice(-2)}`,
        `${ukDate(r.periodStart)} – ${ukDate(r.periodEnd)}`,
        r.submissionDeadlineDisplay,
        status,
      ],
    });
  }
  return {
    title: 'Monthly returns',
    severity: null,
    columns: ['Tax month', 'Period', 'Submit by', 'Status'],
    rows,
    total: rows.length,
    href: '/CIS/returns/form',
    linkLabel: 'Returns reports',
  };
};

// In-progress sites with no Planned/In Progress assignment against them.
customPanels.sitesWithoutAssignments = async (req) => {
  if (!canListModel(req, 'site') || !canListModel(req, 'assignment')) return null;
  const Site = modelFor('site');
  const Assignment = modelFor('assignment');
  if (!Site || !Assignment) return null;
  const staffed = await Assignment.distinct('siteId', { status: { $in: ['Planned', 'In Progress'] } });
  const filter = { status: 'In Progress', _id: { $nin: staffed } };
  const [rows, total] = await Promise.all([
    Site.find(filter).sort({ endDate: 1 }).limit(10).select('uuid title endDate').lean(),
    Site.countDocuments(filter),
  ]);
  return {
    title: 'In progress with no current assignments',
    severity: 'warning',
    columns: ['Site', 'Ends'],
    rows: rows.map((r) => ({ href: linkTo('site', r.uuid), cells: [formatValue(r.title), formatValue(r.endDate, 'date')] })),
    total,
    href: '/assignments',
    linkLabel: 'Open assignments',
  };
};

// This payroll week's flow (weeklyFlowService), loaded once per request for
// both weekly panels. Same access as the flow page itself.
function currentWeekFlow(req) {
  if (!canOpenPath(req, '/weekly-flow')) return null;
  if (!req._weekFlow) req._weekFlow = weeklyFlowService.loadWeek();
  return req._weekFlow;
}
const shortDay = (key) => key.split('-').reverse().slice(0, 2).join('/');

customPanels.weeklyAttendanceSteps = async (req) => {
  const loading = currentWeekFlow(req);
  if (!loading) return null;
  const { week, flow } = await loading;
  const base = `/weekly-flow/${week.year}/${week.week}`;
  const todo = flow.steps.filter((s) => !s.done).length;
  return {
    title: `Tax week ${week.week} (${shortDay(week.days[0])} to ${shortDay(week.days[6])})${todo ? `: ${todo} of 4 steps to do` : ': done'}`,
    severity: todo ? 'warning' : null,
    columns: ['Step', 'Done', 'Where it stands'],
    rows: flow.steps.map((s) => ({ href: `${base}#step-${s.n}`, cells: [`${s.n}. ${s.label}`, s.done ? 'Yes' : 'No', s.summary] })),
    total: flow.steps.length,
    href: base,
    linkLabel: 'Open this week',
  };
};

customPanels.weeklyAttendanceChecks = async (req) => {
  const loading = currentWeekFlow(req);
  if (!loading) return null;
  const { week, flow } = await loading;
  return {
    title: 'Needs fixing this week',
    severity: flow.openChecks.some((c) => c.severity === 'critical') ? 'critical' : 'warning',
    columns: ['Check', 'Count'],
    rows: flow.openChecks.map((c) => ({ href: `/weekly-flow/${week.year}/${week.week}#step-4`, cells: [c.label, String(c.items.length)] })),
    total: flow.openChecks.length,
    href: `/weekly-flow/${week.year}/${week.week}#step-4`,
    linkLabel: 'Review this week',
  };
};

// KashFlow project financial health with its two actions (Run Financial Check,
// Mark Complete). Rendered by its own partial: it has forms and modals the
// generic list shape can't express. The POST routes stay in overviewRoutes.
customPanels.projectFinancials = async (req) => {
  if (!canListModel(req, 'project') || !canOpenPath(req, '/overview/projects')) return null;
  const RestProject = modelFor('project');
  if (!RestProject) return null;
  const active = await RestProject.find({ Status: { $nin: ['Completed', 'Archived'] } }).sort({ StartDate: -1 }).lean();
  for (const p of active) p._financials = kashflowProjectService.computeFinancials(p);
  const restProjectsAtRisk = active.filter((p) => p._financials.atRisk);
  const restProjectsReadyToComplete = active.filter((p) => !p._financials.atRisk && p._financials.incomeTarget > 0 && p._financials.incomeActual > 0);
  return {
    partial: 'panels/projectFinancials',
    always: true, // keeps the Run Financial Check button even when nothing needs attention
    locals: { restProjects: [...restProjectsAtRisk, ...restProjectsReadyToComplete], restProjectsAtRisk, restProjectsReadyToComplete },
  };
};

// Current-period holiday balances, lowest first. Remaining is worked out
// (entitlement + carry-over − taken), so it can't be a plain figure.
const LOW_BALANCE = 3;
customPanels.holidayBalances = async (req, now) => {
  if (!canListModel(req, 'employeeHoliday')) return null;
  const EmployeeHoliday = modelFor('employeeHoliday');
  const Employee = modelFor('employee');
  if (!EmployeeHoliday || !Employee) return null;
  const periods = await EmployeeHoliday.find({ periodStart: { $lte: now }, periodEnd: { $gte: now } }).lean();
  // Leavers' balances are history, not something to act on.
  const emps = await Employee.find({ _id: { $in: periods.map((r) => r.employeeId).filter(Boolean) }, status: { $ne: 'inactive' } }).select('name').lean();
  const names = Object.fromEntries(emps.map((e) => [String(e._id), e.name]));
  const records = periods.filter((h) => names[String(h.employeeId)]);
  const rows = records.map((h) => {
    const hours = h.entitlementType === 'hours';
    const entitlement = (hours ? h.entitlementHours : h.entitlementDays) || 0;
    const carry = (hours ? h.carryOverHours : h.carryOverDays) || 0;
    const taken = (hours ? h.takenHours : h.takenDays) || 0;
    return { uuid: h.uuid, name: names[String(h.employeeId)] || 'Unknown', unit: hours ? 'h' : 'd', entitlement: entitlement + carry, taken, remaining: entitlement + carry - taken };
  }).sort((a, b) => a.remaining - b.remaining);
  const low = rows.filter((r) => r.remaining <= LOW_BALANCE).length;
  return {
    title: low ? `Holiday balances (${low} at ${LOW_BALANCE} or fewer left)` : 'Holiday balances',
    severity: low ? 'warning' : null,
    columns: ['Employee', 'Entitlement', 'Taken', 'Remaining'],
    rows: rows.slice(0, 15).map((r) => ({
      href: r.uuid ? linkTo('employeeHoliday', r.uuid) : null,
      cells: [r.name, `${r.entitlement}${r.unit}`, `${r.taken}${r.unit}`, `${r.remaining}${r.unit}`],
    })),
    total: rows.length,
    href: '/employeeHolidays',
    linkLabel: `All ${rows.length} holiday records`,
  };
};

// Bank holidays (stored as YYYY-MM-DD strings) and company holidays (Dates), merged.
customPanels.upcomingHolidays = async (req, now) => {
  const Holiday = modelFor('holiday');
  const HolidayCustom = modelFor('holidayCustom');
  const horizon = new Date(now.getTime() + 60 * DAY_MS);
  const items = [];
  if (Holiday && canListModel(req, 'holiday')) {
    // England and Wales, as everywhere else in the app (holidayService.getNextHoliday)
    const govt = await Holiday.find({ division: 'england-and-wales', date: { $gte: now.toISOString().slice(0, 10), $lte: horizon.toISOString().slice(0, 10) } }).sort({ date: 1 }).lean();
    for (const h of govt) items.push({ date: new Date(`${h.date}T00:00:00`), title: h.title, kind: 'Bank holiday' });
  }
  if (HolidayCustom && canListModel(req, 'holidayCustom')) {
    const custom = await HolidayCustom.find({ date: { $gte: now, $lte: horizon } }).sort({ date: 1 }).lean();
    for (const h of custom) items.push({ date: h.date, title: h.title, kind: 'Company' });
  }
  items.sort((a, b) => a.date - b.date);
  // One row per day and name, in case a holiday is recorded twice
  const seen = new Set();
  const unique = items.filter((i) => { const k = `${formatValue(i.date, 'date')}|${i.title}`; if (seen.has(k)) return false; seen.add(k); return true; });
  return {
    title: 'Holidays in the next 60 days',
    severity: null,
    columns: ['Date', 'Holiday', 'Type'],
    rows: unique.map((i) => ({ href: null, cells: [formatValue(i.date, 'date'), i.title, i.kind] })),
    total: unique.length,
    href: '/holidays',
    linkLabel: 'All bank holidays',
  };
};

// RTI deadline and the month-by-month table for this tax year, rendered by its
// own partial (moved from the old Payroll page). Same access as the runs list.
customPanels.payrollMonthly = async (req) => {
  if (!canOpenPath(req, '/payroll/runs')) return null;
  const o = await payrollOverviewService.getPayrollOverview();
  return {
    partial: 'panels/payrollMonthly',
    always: true,
    locals: { nextDeadline: o.nextDeadline, monthlyRows: o.monthlyRows, taxMonth: o.taxMonth, taxYear: o.taxYear, formatCurrency: currencyService.formatCurrency },
  };
};

// Signed-in sessions right now. Session records are never listable (they hold
// auth state), so this is a count with no link.
customPanels.activeSessions = async (req, now) => {
  if (req.user?.role !== 'admin') return null;
  const Session = modelFor('session');
  if (!Session) return null;
  const count = await Session.countDocuments({ expires: { $gte: now } });
  return {
    title: 'Signed-in sessions',
    severity: null,
    columns: ['Active now'],
    rows: [{ href: null, cells: [String(count)] }],
    total: 1,
    href: null,
  };
};

// ── Pages ────────────────────────────────────────────────────────────────
function actionsFor(req, node) {
  const { role, custom } = perms(req);
  // An action is shown only if its page would open: the permission group its
  // page checks (as /settings does), a controlled route's rule, or the model operation
  return (node.actions || []).filter((a) => {
    if (a.permission) {
      try { return rbac.hasGroup(req.user, a.permission.group, a.permission.level); } catch { return false; }
    }
    if (a.route) return canOpenPath(req, a.route);
    return !a.op || rbac.canAccess(role, a.model || node.model, a.op, custom).allowed;
  });
}

function customPanelNames() { return Object.keys(customPanels); }

// Panels shaped like a list, which home can pin. Panels with their own partial
// (forms, modals) only make sense on their overview, so they aren't listed.
const pinnablePanels = {
  unassignedEmployees: 'Active employees with no current assignment',
  subcontractorRecentPurchases: 'Subcontractor purchases in the last 30 days',
  cisReturnMonths: 'CIS monthly returns',
  sitesWithoutAssignments: 'Sites in progress with no current assignments',
  weeklyAttendanceSteps: "This week's attendance, step by step",
  weeklyAttendanceChecks: 'Weekly attendance: needs fixing',
  holidayBalances: 'Holiday balances',
  upcomingHolidays: 'Holidays in the next 60 days',
  activeSessions: 'Signed-in sessions',
};

// Home page Overviews grid: every top-level area the user can open, in order.

function homeTiles(req) {
  return registry.listAreas()
    .filter((a) => canOpenPath(req, a.path))
    .map((a) => ({ href: a.path, label: a.label, icon: a.icon || 'bi-grid', description: a.description || '' }));
}

async function buildArea(req, areaId, now = new Date()) {
  const area = registry.getArea(areaId);
  if (!area || area.bespoke) return null;
  const cards = [];
  for (const childId of area.children || []) {
    const node = registry.getNode(childId);
    if (!node || node.hidden) continue;
    let href = nodeHref(req, node);
    if (!href) continue; // nothing here the user may open
    // Reached through a secondary parent: carry it so the breadcrumb leads back here
    if (href === node.overviewPath && node.parents?.[0] !== area.id) href += `?from=${encodeURIComponent(area.id)}`;
    const figures = await computeFigures(req, node, node.summary, now);
    const linkLabel = href.split('?')[0] === node.overviewPath ? `${node.label.many} overview` : `All ${node.label.many.toLowerCase()}`;
    cards.push({ id: node.id, label: node.label.many, icon: node.icon || null, description: node.description || '', href, linkLabel, figures });
  }
  return {
    kind: 'area',
    title: area.label,
    description: area.description || '',
    icon: area.icon || null,
    crumbs: breadcrumbs(req, area.id).slice(0, -1),
    cards,
    actions: actionsFor(req, area),
  };
}

async function buildNodeOverview(req, nodeId, now = new Date()) {
  const node = registry.getNode(nodeId);
  if (!node?.overview || node.hidden || staffologyMode.hidesModel(node.model)) return null;
  const ov = node.overview;
  const [figures, breakdowns, lists, panels, related] = await Promise.all([
    computeFigures(req, node, ov.figures, now),
    Promise.all((ov.breakdowns || []).map((b) => computeBreakdown(req, node, b, now))),
    Promise.all((ov.lists || []).map((l) => computeList(req, node, l, now))),
    Promise.all((ov.panels || []).map(async (name) => {
      try { return customPanels[name] ? await customPanels[name](req, now) : null; } catch (err) {
        logger.warn(`[overviewEngine] panel ${name} failed: ${err.message}`);
        return null;
      }
    })),
    computeFigures(req, node, ov.related, now).then((figs) => figs.map((f) => ({
      ...f, group: registry.getFigure(f.ref)?.node.label.many || null,
    }))),
  ]);
  return {
    kind: 'node',
    title: node.label.many,
    description: node.description || '',
    icon: node.icon || null,
    crumbs: breadcrumbs(req, node.id, { from: req.query?.from }).slice(0, -1),
    figures,
    breakdowns: breakdowns.filter((b) => b && b.segments.length),
    lists: [...lists, ...panels].filter((l) => l && !l.partial && l.total > 0),
    partials: panels.filter((p) => p && p.partial),
    related,
    listHref: node.listPath && canSeeNode(req, node) ? node.listPath : null,
    listLabel: `All ${node.label.many.toLowerCase()}`,
    childLinks: childLinks(req, node),
    actions: actionsFor(req, node),
  };
}

// Links to every node filed under this one (e.g. Holiday → requests, records,
// bank holidays, company holidays). Without them a list with no figure or
// panel of its own can only be reached by search or the site map.
function childLinks(req, node) {
  return registry.listNodes()
    .filter((c) => c.id !== node.id && !c.hidden && (c.parents || []).includes(node.id))
    .map((c) => {
      let href = nodeHref(req, c);
      if (!href) return null; // nothing there the user may open
      // Reached through a secondary parent: carry it so the breadcrumb leads back here
      if (href === c.overviewPath && c.parents?.[0] !== node.id) href += `?from=${encodeURIComponent(node.id)}`;
      return { id: c.id, label: c.label.many, icon: c.icon || null, href };
    })
    .filter(Boolean);
}

/**
 * For listController: the extra filter for ?view=, its banner, and the
 * breadcrumbs for a model's list. Unknown or foreign views are ignored, so a
 * hand-typed ?view= can only ever narrow a list to a definition in code.
 */
async function resolveListView(req, listName, now = new Date()) {
  const node = registry.getNodeForList(listName);
  if (!node) return { filter: null, view: null, crumbs: null };
  const crumbs = breadcrumbs(req, node.id, { from: req.query?.from });
  // The list itself is the last crumb, shown as the page title, so drop it
  const result = { filter: null, view: null, crumbs: crumbs.slice(0, -1) };
  const ref = typeof req.query?.view === 'string' ? req.query.view : null;
  const found = ref ? registry.getFigure(ref) : null;
  if (found && found.node.id === node.id) {
    result.filter = compileWhere(found.figure.where, now, { userId: req.user?._id });
    const clear = new URLSearchParams(Object.entries(req.query || {}).filter(([k]) => k !== 'view' && k !== 'page'));
    result.view = { ref, label: found.figure.label, clearHref: `${node.listPath}${clear.toString() ? `?${clear}` : ''}` };
  }
  return result;
}

export default {
  compileWhere, breadcrumbs, homeTiles, canOpenPath, customPanelNames, buildArea, buildNodeOverview, resolveListView, computeFigure, formatValue, computeList, customPanels, pinnablePanels, canSeeNode,
};
export { compileWhere, breadcrumbs, homeTiles, canOpenPath, customPanelNames, buildArea, buildNodeOverview, resolveListView, computeFigure, formatValue, computeList, customPanels, pinnablePanels, canSeeNode };
