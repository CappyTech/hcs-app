import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import mdb from '../mongoose/services/mongooseDatabaseService.js';
import registry from '../mongoose/config/overviews/index.js';
import engine from '../mongoose/services/overviewEngine.js';
import weeklyFlowService from '../mongoose/services/weeklyFlowService.js';

const admin = { user: { role: 'admin', customPermissions: {} }, query: {} };
const employeeUser = { user: { role: 'employee', customPermissions: {} }, query: {} };

let calls = [];
function mockModel(name, { count = 3, rows = [], groups = [], distinct = [] } = {}) {
  const q = (result) => {
    const chain = { sort: () => chain, limit: () => chain, select: () => chain, lean: () => Promise.resolve(result) };
    return chain;
  };
  return {
    find: (filter) => { calls.push({ name, op: 'find', filter }); return q(rows); },
    countDocuments: async (filter) => { calls.push({ name, op: 'count', filter }); return count; },
    aggregate: async (pipeline) => { calls.push({ name, op: 'aggregate', pipeline }); return groups; },
    distinct: async () => distinct,
  };
}

function patchModels() {
  calls = [];
  mdb.INTERNAL = {
    ...mdb.INTERNAL,
    employee: mockModel('employee', {
      count: 4,
      rows: [{ uuid: 'e-1', name: 'Jane Doe', position: 'Gardener', contract: { endDate: new Date('2026-09-01') } }],
      groups: [{ _id: 'full-time', count: 3 }, { _id: 'part-time', count: 1 }],
    }),
    attendance: mockModel('attendance', { count: 2 }),
    task: mockModel('task', { count: 5 }),
    holidayRequest: mockModel('holidayRequest', { count: 1 }),
    vehicle: mockModel('vehicle', { count: 2 }),
    assignment: mockModel('assignment', { distinct: [] }),
    user: mockModel('user'),
  };
}

describe('overview registry', () => {
  it('has no broken references', () => {
    assert.deepStrictEqual(registry.validate(), []);
  });

  it('resolves figure refs', () => {
    const f = registry.getFigure('employee.contractsEndingSoon');
    assert.equal(f.node.model, 'employee');
    assert.equal(registry.getFigure('employee.nope'), null);
    assert.equal(registry.getFigure('leave.pending'), null); // group nodes own no figures
  });
});

describe('compileWhere', () => {
  const now = new Date('2026-10-09T12:00:00Z');
  const day = 24 * 60 * 60 * 1000;

  it('resolves relative dates against now', () => {
    const w = engine.compileWhere({
      a: { $withinNextDays: 60 },
      b: { $withinPastDays: 30 },
      c: { $beforeNow: true },
      d: { $notAfterDays: 90 },
      e: { $set: true },
      f: 'x',
      g: { $ne: 'Disposed' },
    }, now);
    assert.deepStrictEqual(w.a, { $gte: now, $lte: new Date(now.getTime() + 60 * day) });
    assert.deepStrictEqual(w.b, { $gte: new Date(now.getTime() - 30 * day), $lte: now });
    assert.deepStrictEqual(w.c, { $ne: null, $lt: now });
    assert.deepStrictEqual(w.d, { $ne: null, $lte: new Date(now.getTime() + 90 * day) });
    assert.deepStrictEqual(w.e, { $ne: null });
    assert.equal(w.f, 'x');
    assert.deepStrictEqual(w.g, { $ne: 'Disposed' });
  });

  it("resolves $me to the viewer, and to nothing when there's no viewer", () => {
    assert.deepStrictEqual(engine.compileWhere({ userId: { $me: true } }, now, { userId: 'u-9' }).userId, { $eq: 'u-9' });
    assert.deepStrictEqual(engine.compileWhere({ userId: { $me: true } }, now).userId, { $in: [] });
  });
});

describe('breadcrumbs', () => {
  it('walks primary parents up to home', () => {
    const crumbs = engine.breadcrumbs(admin, 'holidayRequest');
    assert.deepStrictEqual(crumbs.map((c) => c.label), ['Home', 'Human Resources', 'Holiday', 'Holiday requests']);
    assert.equal(crumbs[1].href, '/overview/human');
    assert.equal(crumbs[2].href, '/overview/holiday');
  });

  it("doesn't link to pages the user can't open", () => {
    const crumbs = engine.breadcrumbs(employeeUser, 'employee');
    assert.equal(crumbs[1].label, 'Human Resources');
    assert.equal(crumbs[1].href, null);
  });
});

describe('resolveListView', () => {
  it('narrows a list to a figure of the same model', async () => {
    const r = await engine.resolveListView({ ...admin, query: { view: 'employee.contractsExpired', tab: 'active', page: '3' } }, 'employee');
    assert.equal(r.view.label, 'Fixed-term contracts ended');
    assert.equal(r.filter['contract.termsType'], 'fixed-term');
    assert.equal(r.view.clearHref, '/employees?tab=active');
    assert.deepStrictEqual(r.crumbs.map((c) => c.label), ['Home', 'Human Resources']);
  });

  it("ignores a view that belongs to another model, or doesn't exist", async () => {
    assert.equal((await engine.resolveListView({ ...admin, query: { view: 'task.overdue' } }, 'employee')).filter, null);
    assert.equal((await engine.resolveListView({ ...admin, query: { view: 'employee.made_up' } }, 'employee')).filter, null);
  });

  it('returns nothing for models outside the hierarchy', async () => {
    const r = await engine.resolveListView({ ...admin, query: {} }, 'currency');
    assert.deepStrictEqual(r, { filter: null, view: null, crumbs: null });
  });
});

describe('buildArea', () => {
  beforeEach(patchModels);

  it('shows each child with its summary figures, each linking one level down', async () => {
    const page = await engine.buildArea(admin, 'human');
    assert.deepStrictEqual(page.cards.map((c) => c.id), ['employee', 'leave', 'attendance', 'weekly', 'absenceRecord', 'familyLeave', 'employeeReview', 'employeeChecklist', 'hrCase', 'task']);
    const leave = page.cards.find((c) => c.id === 'leave');
    assert.equal(leave.href, '/overview/holiday'); // Holiday opens its overview, not a list
    assert.equal(leave.figures[0].href, '/holidayRequests?view=holidayRequest.pending');
    const emp = page.cards.find((c) => c.id === 'employee');
    assert.equal(emp.href, '/overview/employee');
    assert.equal(emp.linkLabel, 'Employees overview');
    assert.equal(emp.figures[0].value, 4);
    assert.equal(emp.figures[0].href, '/employees?view=employee.active');
  });

  it('hides everything the user may not open', async () => {
    const page = await engine.buildArea(employeeUser, 'human');
    for (const card of page.cards) {
      for (const f of card.figures) assert.ok(f.href, 'every shown figure is openable');
    }
    assert.ok(!page.cards.some((c) => c.id === 'employee' && c.href === '/overview/employee'));
  });
});

describe('buildNodeOverview', () => {
  beforeEach(patchModels);

  it('builds the employee overview', async () => {
    const page = await engine.buildNodeOverview(admin, 'employee');
    assert.equal(page.title, 'Employees');
    assert.ok(page.figures.length >= 5);
    const byHours = page.breakdowns.find((b) => b.label === 'By hours');
    assert.deepStrictEqual(byHours.segments.map((s) => s.label), ['Full-time', 'Part-time']);
    assert.equal(byHours.segments[0].href, '/employees?f_type=full-time'); // reuses the list's own filter
    const ended = page.lists.find((l) => l.title === 'Fixed-term contracts ended');
    assert.equal(ended.rows[0].href, '/employees/e-1');
    assert.equal(ended.rows[0].cells[2], '01/09/2026');
    assert.equal(ended.href, '/employees?view=employee.contractsExpired');
    assert.deepStrictEqual(page.related.map((f) => f.ref), ['holidayRequest.pending', 'attendance.pending', 'vehicle.withEmployee', 'task.employeeReminders']);
    assert.equal(page.related[1].group, 'Attendance'); // "Attendance · Awaiting approval", not a bare label
    assert.deepStrictEqual(page.crumbs.map((c) => c.label), ['Home', 'Human Resources']);
    assert.equal(page.listHref, '/employees');
  });

  it('returns null for nodes without a generated overview', async () => {
    assert.equal(await engine.buildNodeOverview(admin, 'holidayRequest'), null);
  });
});

describe('subcontractors (alias list + KashFlow join)', () => {
  const hmrc = { user: { role: 'hmrc', customPermissions: {} }, query: {} };

  beforeEach(() => {
    patchModels();
    mdb.REST = {
      ...mdb.REST,
      supplier: { ...mockModel('supplier', { count: 7, groups: [{ _id: 20, count: 5 }, { _id: 30, count: 2 }] }), distinct: async () => ['SUB1', 'SUB2'] },
      purchase: mockModel('purchase', { count: 2, rows: [{ uuid: 'p-1', Number: 101, SupplierName: 'Sample Sub', IssuedDate: new Date('2026-10-01'), GrossAmount: 1200 }] }),
    };
    // keep INTERNAL lookups from shadowing the REST models
    delete mdb.INTERNAL.supplier;
    delete mdb.INTERNAL.purchase;
  });

  it("counts only the alias list's rows (base filter applied)", async () => {
    const f = await engine.computeFigure(admin, 'subcontractor.active', new Date());
    assert.equal(f.value, 7);
    assert.equal(f.href, '/subcontractors?view=subcontractor.active');
    const count = calls.find((c) => c.name === 'supplier' && c.op === 'count');
    // the same rule as the /subcontractors list: cisService.cisSupplierQuery
    assert.ok(count.filter.$and[1].$or.some((c) => c.ApplyWithholdingTax === true));
    assert.ok(count.filter.$and[1].$or.some((c) => c.WithholdingTaxRate && c.WithholdingTaxRate.$gt === 0));
  });

  it('applies ?view= on the alias list', async () => {
    const r = await engine.resolveListView({ ...admin, query: { view: 'subcontractor.unverified' } }, 'subcontractor');
    assert.equal(r.view.label, 'Not verified with HMRC');
    assert.ok(Array.isArray(r.filter.$nor));
    assert.deepStrictEqual(r.crumbs.map((c) => c.label), ['Home', 'Construction Industry Scheme']);
    // the plain supplier list isn't the subcontractor node's list
    assert.equal((await engine.resolveListView({ ...admin, query: { view: 'subcontractor.unverified' } }, 'supplier')).filter, null);
  });

  it('builds the overview: rate tabs, purchases joined by supplier code, admin-only links hidden from HMRC', async () => {
    const page = await engine.buildNodeOverview(admin, 'subcontractor');
    const rates = page.breakdowns[0];
    assert.deepStrictEqual(rates.segments.map((s) => [s.label, s.href]), [['20%', '/subcontractors?tab=20'], ['30%', '/subcontractors?tab=30']]);
    const purchases = page.lists.find((l) => l.title.startsWith('Subcontractor purchases'));
    assert.equal(purchases.rows[0].href, '/purchases/101');
    assert.equal(purchases.rows[0].cells[3], '£1,200.00');
    const find = calls.find((c) => c.name === 'purchase' && c.op === 'find');
    assert.deepStrictEqual(find.filter.SupplierCode, { $in: ['SUB1', 'SUB2'] });
    assert.equal(page.actions[0].label, 'Edit CIS details');

    const hmrcPage = await engine.buildNodeOverview(hmrc, 'subcontractor');
    assert.deepStrictEqual(hmrcPage.related, []); // employee and user figures aren't theirs to see
    assert.deepStrictEqual(hmrcPage.actions, []); // /subcontractor/assign is admin-only
    assert.equal(hmrcPage.crumbs[1].href, '/overview/subcontractors');
  });
});

describe('fleet', () => {
  beforeEach(() => {
    patchModels();
    const sumModel = (name, total) => ({ ...mockModel(name, { count: 6 }), aggregate: async (pipeline) => {
      calls.push({ name, op: 'aggregate', pipeline });
      return pipeline[1].$group._id === null ? [{ _id: null, total }] : [];
    } });
    mdb.INTERNAL.vehicleFuelLog = sumModel('vehicleFuelLog', 412.5);
    mdb.INTERNAL.vehicleMileageLog = sumModel('vehicleMileageLog', 1234.4);
    mdb.INTERNAL.vehicleService = sumModel('vehicleService', 0);
  });

  it('shows totals as sum figures that still open the rows behind them', async () => {
    const spend = await engine.computeFigure(admin, 'vehicleFuelLog.spend30', new Date());
    assert.equal(spend.value, 412.5);
    assert.equal(spend.display, '£412.50');
    assert.equal(spend.href, '/vehicleFuelLogs?view=vehicleFuelLog.spend30');
    const miles = await engine.computeFigure(admin, 'vehicleMileageLog.miles30', new Date());
    assert.equal(miles.display, '1,234 mi');
  });

  it('builds the Fleet area from its four models', async () => {
    const page = await engine.buildArea(admin, 'fleet');
    assert.deepStrictEqual(page.cards.map((c) => c.id), ['vehicle', 'vehicleService', 'vehicleFuelLog', 'vehicleMileageLog']);
    assert.ok(page.cards.every((c) => c.href.startsWith('/overview/')));
  });

  it('expired compliance checks MOT, insurance and road tax on vehicles still in the fleet', async () => {
    await engine.computeFigure(admin, 'vehicle.complianceExpired', new Date());
    const count = calls.find((c) => c.name === 'vehicle' && c.op === 'count');
    assert.deepStrictEqual(count.filter.availabilityStatus, { $ne: 'Disposed' });
    assert.deepStrictEqual(count.filter.$or.map((c) => Object.keys(c)[0]), ['motExpiryDate', 'insuranceExpiryDate', 'roadTaxExpiryDate']);
  });
});

describe('projects', () => {
  beforeEach(() => {
    patchModels();
    mdb.INTERNAL.site = mockModel('site', { count: 2, rows: [{ uuid: 'c-1', title: 'Sample job', endDate: new Date('2026-09-30') }] });
    mdb.INTERNAL.assignment = { ...mockModel('assignment', { count: 1 }), distinct: async () => [] };
    mdb.REST = {
      ...mdb.REST,
      project: mockModel('project', { count: 3, rows: [
        { Number: 1, Name: 'Below', Status: 'Active', TargetSalesAmount: 1000, ActualSalesAmount: 400 },
        { Number: 2, Name: 'Met', Status: 'Active', TargetSalesAmount: 500, ActualSalesAmount: 600 },
        { Number: 3, Name: 'No income', Status: 'Active', TargetSalesAmount: 500, ActualSalesAmount: 0 },
      ] }),
    };
    delete mdb.INTERNAL.project;
  });

  it('builds the Projects area from sites, assignments and KashFlow projects', async () => {
    const page = await engine.buildArea(admin, 'projects');
    assert.deepStrictEqual(page.cards.map((c) => c.id), ['site', 'assignment', 'weekly', 'project']);
  });

  it('passes $expr through untouched for income-against-target figures', () => {
    const f = registry.getFigure('project.belowTarget');
    const w = engine.compileWhere(f.figure.where, new Date());
    assert.deepStrictEqual(w.$expr.$and[1], { $lt: ['$ActualSalesAmount', '$TargetSalesAmount'] });
    assert.deepStrictEqual(w.Status, { $nin: ['Completed', 'Archived'] });
  });

  it('keeps the financial check panel (with its actions) on the KashFlow projects overview', async () => {
    const page = await engine.buildNodeOverview(admin, 'project');
    assert.equal(page.partials.length, 1);
    const p = page.partials[0];
    assert.equal(p.partial, 'panels/projectFinancials');
    assert.deepStrictEqual(p.locals.restProjectsAtRisk.map((x) => x.Name), ['Below']);
    assert.deepStrictEqual(p.locals.restProjectsReadyToComplete.map((x) => x.Name), ['Met']);
    assert.deepStrictEqual(p.locals.restProjects.map((x) => x.Name), ['Below', 'Met']);
  });

  it('lists in-progress sites nobody is assigned to', async () => {
    const page = await engine.buildNodeOverview(admin, 'site');
    const panel = page.lists.find((l) => l.title === 'In progress with no current assignments');
    assert.equal(panel.rows[0].href, '/sites/c-1');
  });
});

describe('finance (and a node with two parents)', () => {
  beforeEach(() => {
    patchModels();
    const rest = {};
    for (const m of ['invoice', 'purchase', 'customer', 'supplier', 'quote']) {
      rest[m] = { ...mockModel(m, { count: 3 }), aggregate: async (p) => { calls.push({ name: m, op: 'aggregate', pipeline: p }); return p[1].$group._id === null ? [{ total: 1500.25 }] : []; }, distinct: async () => [] };
      delete mdb.INTERNAL[m];
    }
    mdb.REST = { ...mdb.REST, ...rest };
  });

  it('builds Finance with Subcontractors as a second-parent child that remembers the way in', async () => {
    const page = await engine.buildArea(admin, 'finance');
    assert.deepStrictEqual(page.cards.map((c) => c.id), ['invoice', 'purchase', 'customer', 'supplier', 'subcontractor', 'quote']);
    const sub = page.cards.find((c) => c.id === 'subcontractor');
    assert.equal(sub.href, '/overview/subcontractor?from=finance');
    assert.equal(sub.linkLabel, 'Subcontractors overview');
    assert.equal(page.cards.find((c) => c.id === 'invoice').href, '/overview/invoice'); // primary parent: no from
  });

  it('follows the way in for breadcrumbs, and the primary parent otherwise', async () => {
    const viaFinance = await engine.buildNodeOverview({ ...admin, query: { from: 'finance' } }, 'subcontractor');
    assert.deepStrictEqual(viaFinance.crumbs.map((c) => c.label), ['Home', 'Finance']);
    const direct = await engine.buildNodeOverview(admin, 'subcontractor');
    assert.deepStrictEqual(direct.crumbs.map((c) => c.label), ['Home', 'Construction Industry Scheme']);
  });

  it('sums what customers owe from unpaid, unarchived invoices', async () => {
    const f = await engine.computeFigure(admin, 'invoice.owed', new Date());
    assert.equal(f.display, '£1,500.25');
    const agg = calls.find((c) => c.name === 'invoice' && c.op === 'aggregate');
    assert.deepStrictEqual(agg.pipeline[0].$match.Status, { $nin: ['Paid', 'Credited', 'Cancelled'] });
    assert.deepStrictEqual(agg.pipeline[0].$match.IsArchived, { $ne: true });
    // DueAmount isn't synced, so owed = gross − paid
    assert.ok(agg.pipeline[1].$group.total.$sum.$subtract);
  });

  it('keeps accountants out of nothing they can open, and HMRC out of Finance', async () => {
    const accountant = { user: { role: 'accountant', customPermissions: {} }, query: {} };
    const a = await engine.buildArea(accountant, 'finance');
    assert.ok(a.cards.length >= 5);
    const hmrc = { user: { role: 'hmrc', customPermissions: {} }, query: {} };
    const h = await engine.buildArea(hmrc, 'finance');
    assert.ok(h.cards.every((c) => c.id === 'subcontractor' || c.id === 'supplier'));
  });
});

describe('home tiles', () => {
  const as = (role) => ({ user: { role, customPermissions: {} }, query: {} });

  it('lists the top-level areas in order, without Holiday', () => {
    const tiles = engine.homeTiles(admin).map((t) => t.href);
    assert.deepStrictEqual(tiles, [
      '/overview/human', '/overview/fleet', '/overview/finance', '/overview/projects', '/overview/weekly', '/overview/subcontractors',
      '/overview/payroll', '/overview/documents', '/overview/policies', '/overview/healthSafety', '/overview/admin',
    ]);
    assert.ok(!tiles.includes('/overview/holiday'));
  });

  it('only shows a role the areas it can open', () => {
    assert.deepStrictEqual(engine.homeTiles(as('accountant')).map((t) => t.label), ['Finance', 'Weekly attendance', 'Construction Industry Scheme', 'Payroll']);
    assert.deepStrictEqual(engine.homeTiles(as('hmrc')).map((t) => t.label), ['Construction Industry Scheme']);
    assert.deepStrictEqual(engine.homeTiles(as('employee')), []);
  });

  it("doesn't generate pages for areas that are still hand-built", async () => {
    assert.equal(await engine.buildArea(admin, 'documents'), null);
  });
});

describe('holiday (a group node with its own overview)', () => {
  beforeEach(() => {
    patchModels();
    mdb.INTERNAL.holidayRequest = mockModel('holidayRequest', { count: 2, rows: [{ uuid: 'r-1', employeeId: 'e1', startDate: new Date('2026-10-12'), endDate: new Date('2026-10-16'), daysRequested: 5, leaveType: 'annual' }] });
    mdb.INTERNAL.employeeHoliday = mockModel('employeeHoliday', { rows: [
      { uuid: 'h-1', employeeId: 'e1', entitlementType: 'days', entitlementDays: 28, carryOverDays: 2, takenDays: 28 },
      { uuid: 'h-2', employeeId: 'e2', entitlementType: 'hours', entitlementHours: 100, carryOverHours: 0, takenHours: 40 },
    ] });
    mdb.INTERNAL.employee = mockModel('employee', { rows: [{ _id: 'e1', name: 'Sample A' }, { _id: 'e2', name: 'Sample B' }] });
    mdb.INTERNAL.holiday = { ...mockModel('holiday'), find: (filter) => {
      calls.push({ name: 'holiday', op: 'find', filter });
      const rows = [{ date: '2026-12-25', title: 'Christmas Day', division: 'england-and-wales' }];
      const c = { sort: () => c, limit: () => c, select: () => c, lean: async () => rows };
      return c;
    } };
    mdb.INTERNAL.holidayCustom = mockModel('holidayCustom', { rows: [{ date: new Date('2026-12-24'), title: 'Office closed' }] });
  });

  it('builds the Holiday overview from holiday-request figures, with lists from that model', async () => {
    const page = await engine.buildNodeOverview(admin, 'leave');
    assert.equal(page.title, 'Holiday');
    assert.deepStrictEqual(page.crumbs.map((c) => c.label), ['Home', 'Human Resources']);
    assert.equal(page.figures[0].href, '/holidayRequests?view=holidayRequest.pending');
    const pending = page.lists.find((l) => l.title === 'Holiday requests to approve');
    assert.equal(pending.rows[0].href, '/holidayrequests/r-1');
    assert.equal(pending.rows[0].cells[0], 'Sample A');
    assert.equal(page.listHref, null); // a group has no single list
    assert.equal(page.actions[0].label, 'New holiday record');
  });

  it('works out balances (entitlement + carry-over − taken), lowest first', async () => {
    const page = await engine.buildNodeOverview(admin, 'leave');
    const bal = page.lists.find((l) => l.title.startsWith('Holiday balances'));
    assert.deepStrictEqual(bal.rows.map((r) => r.cells), [['Sample A', '30d', '28d', '2d'], ['Sample B', '100h', '40h', '60h']]);
    assert.equal(bal.severity, 'warning'); // Sample A has 2 days left
  });

  it('lists England and Wales bank holidays with company holidays, in date order', async () => {
    const page = await engine.buildNodeOverview(admin, 'leave');
    const up = page.lists.find((l) => l.title === 'Holidays in the next 60 days');
    assert.deepStrictEqual(up.rows.map((r) => r.cells[1]), ['Office closed', 'Christmas Day']);
    assert.equal(calls.find((c) => c.name === 'holiday').filter.division, 'england-and-wales');
  });

  it('links every list filed under Holiday, company holidays included', async () => {
    const page = await engine.buildNodeOverview(admin, 'leave');
    assert.deepStrictEqual(page.childLinks.map((c) => c.label), ['Holiday requests', 'Holiday records', 'Bank holidays', 'Company holidays']);
    assert.equal(page.childLinks.find((c) => c.id === 'holidayCustom').href, '/holidayCustoms');
  });

  it('leaves out lists the user may not open', async () => {
    const page = await engine.buildNodeOverview(employeeUser, 'leave');
    assert.ok(!(page?.childLinks || []).some((c) => c.id === 'holidayCustom'));
  });
});

describe('payroll, policies and admin', () => {
  const accountant = { user: { role: 'accountant', customPermissions: {} }, query: {} };
  beforeEach(() => {
    patchModels();
    const sum = (name, total) => ({ ...mockModel(name, { count: 4, rows: [{ uuid: 'x-1', paymentDate: new Date('2026-09-30'), taxMonth: 6, frequency: 'monthly', status: 'locked', totals: { grossPay: 1000 } }] }),
      aggregate: async (p) => { calls.push({ name, op: 'aggregate', pipeline: p }); return p[1].$group._id === null ? [{ total }] : []; } });
    mdb.INTERNAL.payrollRun = sum('payrollRun', 12345.6);
    mdb.INTERNAL.payrollSubmission = mockModel('payrollSubmission', { count: 1, rows: [{ uuid: 's-1', type: 'FPS', taxMonth: 6, createdAt: new Date() }] });
    mdb.INTERNAL.policyDocument = mockModel('policyDocument', { count: 2, rows: [{ uuid: 'p-1', title: 'Sample policy', version: '1.0', reviewDate: new Date('2026-09-01') }] });
    mdb.INTERNAL.session = mockModel('session', { count: 3 });
  });

  it('resolves the current tax year the way payroll stores it', () => {
    const w = engine.compileWhere({ taxYear: { $currentTaxYear: true } }, new Date('2026-10-09T12:00:00Z'));
    assert.deepStrictEqual(w.taxYear, { $eq: '2026/27' });
    const spring = engine.compileWhere({ taxYear: { $currentTaxYear: true } }, new Date('2027-04-05T12:00:00Z'));
    assert.deepStrictEqual(spring.taxYear, { $eq: '2026/27' });
  });

  it('lets accountants into payroll through the route rule, not a model rule', async () => {
    const area = await engine.buildArea(accountant, 'payroll');
    assert.deepStrictEqual(area.cards.map((c) => c.id), ['payrollRun', 'payrollSubmission']);
    const gross = await engine.computeFigure(accountant, 'payrollRun.gross', new Date());
    assert.equal(gross.display, '£12,345.60');
    assert.equal(gross.href, '/payroll/runs'); // custom list page: no ?view=
  });

  it('links rows to their custom detail pages, or not at all', async () => {
    const runs = await engine.buildNodeOverview(admin, 'payrollRun');
    const locked = runs.lists.find((l) => l.title === 'Locked, not yet submitted');
    assert.equal(locked.rows[0].href, '/payroll/run/x-1');
    assert.equal(locked.rows[0].cells[4], '£1,000.00');
    assert.equal(runs.partials[0].partial, 'panels/payrollMonthly');
    const subs = await engine.buildNodeOverview(admin, 'payrollSubmission');
    assert.equal(subs.lists[0].rows[0].href, null);
  });

  it('builds Policies and Admin, keeping both admin-only', async () => {
    const pol = await engine.buildNodeOverview(admin, 'policyDocument');
    assert.equal(pol.lists[0].rows[0].href, '/company-docs/policies/p-1/edit');
    assert.equal(pol.actions[0].label, 'New policy');
    const users = await engine.buildNodeOverview(admin, 'user');
    const sessions = users.lists.find((l) => l.title === 'Signed-in sessions');
    assert.equal(sessions.rows[0].cells[0], '3');
    assert.equal(sessions.href, null);
    assert.deepStrictEqual((await engine.buildArea(accountant, 'admin')).cards, []);
    assert.deepStrictEqual((await engine.buildArea(accountant, 'policies')).cards, []);
  });

  it('links Admin to the admin dashboard and its most-used tools, for admins only', async () => {
    const area = await engine.buildArea(admin, 'admin');
    assert.deepStrictEqual(area.actions.map((a) => a.href),
      ['/admin', '/settings']);
    assert.deepStrictEqual((await engine.buildArea(accountant, 'admin')).actions, []);
  });

  it('gives Admin a card per admin tool, each opening its page, with figures that flag trouble', async () => {
    for (const m of ['securityEvent', 'jobState', 'notification', 'auditLog', 'gdprRequest']) mdb.INTERNAL[m] = mockModel(m, { count: 2 });
    const area = await engine.buildArea(admin, 'admin');
    assert.deepStrictEqual(area.cards.map((c) => [c.id, c.href]), [
      ['user', '/overview/user'],
      ['securityEvent', '/settings/system/security-events'],
      ['jobState', '/settings/system/jobs'],
      ['notification', '/settings/how-things-work/emails/outbox'],
      ['auditLog', '/settings/system/audit'],
      ['gdprRequest', '/admin/gdpr/requests'],
    ]);
    const jobs = area.cards.find((c) => c.id === 'jobState');
    assert.deepStrictEqual(jobs.figures.map((f) => [f.label, f.value]), [['Jobs', 2], ['Last run failed', 2], ['Not run for a day', 2]]);
    const failing = calls.find((c) => c.name === 'jobState' && c.filter?.lastOutcome === 'error');
    assert.ok(failing, 'counts jobs whose last run failed');
    const overdue = calls.find((c) => c.name === 'gdprRequest' && c.filter?.deadline);
    assert.ok(overdue.filter.deadline.$lt instanceof Date, 'overdue GDPR requests are past their deadline');
    // Route-guarded: nobody without the admin pages gets the cards
    assert.deepStrictEqual((await engine.buildArea(accountant, 'admin')).cards, []);
  });
});

describe('weekly attendance overview', () => {
  const accountant = { user: { role: 'accountant', customPermissions: {} }, query: {} };
  const step = (n, done) => ({ n, key: `s${n}`, label: `Step ${n}`, done, summary: `summary ${n}` });
  let loads;
  beforeEach(() => {
    patchModels();
    loads = 0;
    weeklyFlowService.loadWeek = async () => {
      loads += 1;
      return {
        week: { year: 2026, week: 30, days: ['2026-10-24', '2026-10-25', '2026-10-26', '2026-10-27', '2026-10-28', '2026-10-29', '2026-10-30'] },
        flow: {
          steps: [step(1, true), step(2, true), step(3, false), step(4, false)],
          openChecks: [{ key: 'assignedNoAttendance', severity: 'critical', label: 'Assigned but no attendance', items: [{}, {}] }],
        },
      };
    };
  });

  it('is a card in Projects and Human Resources', async () => {
    for (const areaId of ['projects', 'human']) {
      const area = await engine.buildArea(admin, areaId);
      assert.ok(area.cards.some((c) => c.id === 'weekly' && c.href.startsWith('/overview/weekly')), areaId);
    }
  });

  it('shows this week step by step and what needs fixing, from one load', async () => {
    const page = await engine.buildNodeOverview(admin, 'weekly');
    const steps = page.lists.find((l) => l.columns[0] === 'Step');
    assert.match(steps.title, /Tax week 30 \(24\/10 to 30\/10\): 2 of 4 steps to do/);
    assert.equal(steps.rows[2].href, '/weekly-flow/2026/30#step-3');
    assert.deepStrictEqual(steps.rows[2].cells, ['3. Step 3', 'No', 'summary 3']);
    const checks = page.lists.find((l) => l.title === 'Needs fixing this week');
    assert.equal(checks.severity, 'critical');
    assert.deepStrictEqual(checks.rows[0].cells, ['Assigned but no attendance', '2']);
    assert.equal(loads, 1);
    // The simple weekly sheet comes first, then the four-step flow
    assert.deepStrictEqual(page.actions.map((a) => a.href), ['/weekly-sheet', '/weekly-flow']);
  });

  it('opens for accountants, like the flow page, and not for employees', async () => {
    assert.equal(engine.canOpenPath(accountant, '/overview/weekly'), true);
    assert.equal(engine.canOpenPath(employeeUser, '/overview/weekly'), false);
    assert.equal(await engine.customPanels.weeklyAttendanceSteps(employeeUser), null);
    assert.equal(loads, 0);
  });

  it('leads the flow page breadcrumbs back through the overview', () => {
    assert.deepStrictEqual(engine.breadcrumbs(admin, 'weekly').map((c) => c.href), ['/', '/overview/projects', '/overview/weekly']);
  });
});

describe('weekly attendance home tile', () => {
  const accountant = { user: { role: 'accountant', customPermissions: {} }, query: {} };

  it('is a home tile that opens the weekly overview, for those who can open it', () => {
    const tile = (req) => engine.homeTiles(req).find((t) => t.href === '/overview/weekly');
    assert.equal(tile(admin).label, 'Weekly attendance');
    assert.ok(tile(accountant));
    assert.equal(tile(employeeUser), undefined);
  });

  it('has no area page of its own', async () => {
    assert.equal(await engine.buildArea(admin, 'weeklyAttendance'), null);
  });

  it('must sit on the path of the overview it opens', () => {
    const state = registry.buildState([{ kind: 'area', key: 'weeklyAttendance', override: { path: '/overview/elsewhere' } }]);
    assert.ok(registry.validate(state).some((p) => p.includes('path must be /overview/weekly')));
  });
});

describe('CIS overview', () => {
  const as = (role) => ({ user: { role, customPermissions: {} }, query: {} });

  it('lists this tax month and the five before it, each opening its month on the CIS dashboard', async () => {
    // 24 Nov 2026 is in tax month 8 (6 Nov – 5 Dec) of 2026/27
    const panel = await engine.customPanels.cisReturnMonths(admin, new Date('2026-11-24T12:00:00Z'));
    assert.equal(panel.rows.length, 6);
    assert.deepStrictEqual(panel.rows.map((r) => r.href), [
      '/CIS/Dashboard/2026/8', '/CIS/Dashboard/2026/7', '/CIS/Dashboard/2026/6',
      '/CIS/Dashboard/2026/5', '/CIS/Dashboard/2026/4', '/CIS/Dashboard/2026/3',
    ]);
    assert.equal(panel.rows[0].cells[0], 'M8 Nov 2026/27');
    // Submit by 19 Dec: 25 whole days from midday on 24 Nov
    assert.equal(panel.rows[0].cells[3], 'This month, due in 25 days');
    assert.equal(panel.rows[1].cells[3], 'Past');
  });

  it('starts every month on the 6th in UK time, summer months included', async () => {
    // M7 (6 Oct – 5 Nov) and M3 (6 Jun – 5 Jul) start in British Summer Time,
    // when midnight UK time is 23:00 UTC on the 5th
    const panel = await engine.customPanels.cisReturnMonths(admin, new Date('2026-11-24T12:00:00Z'));
    const periods = Object.fromEntries(panel.rows.map((r) => [r.cells[0], r.cells[1]]));
    assert.equal(periods['M8 Nov 2026/27'], '06/11/2026 – 05/12/2026');
    assert.equal(periods['M7 Oct 2026/27'], '06/10/2026 – 05/11/2026');
    assert.equal(periods['M3 Jun 2026/27'], '06/06/2026 – 05/07/2026');
  });

  it("counts down to the last month's return while it is still due", async () => {
    // 8 Dec: M8 has ended and its return is due on 19 Dec
    const panel = await engine.customPanels.cisReturnMonths(admin, new Date('2026-12-08T12:00:00Z'));
    assert.equal(panel.rows[1].cells[0], 'M8 Nov 2026/27');
    assert.equal(panel.rows[1].cells[3], 'Due in 11 days');
  });

  it('wraps back into the previous tax year', async () => {
    const panel = await engine.customPanels.cisReturnMonths(admin, new Date('2026-05-20T12:00:00Z'));
    assert.deepStrictEqual(panel.rows.slice(0, 3).map((r) => r.href), ['/CIS/Dashboard/2026/2', '/CIS/Dashboard/2026/1', '/CIS/Dashboard/2025/12']);
    assert.equal(panel.rows[2].cells[0], 'M12 Mar 2025/26');
  });

  it('shows the months only to roles that can open the CIS dashboard', async () => {
    assert.ok(await engine.customPanels.cisReturnMonths(as('hmrc'), new Date()));
    assert.equal(await engine.customPanels.cisReturnMonths(as('subcontractor'), new Date()), null);
    assert.equal(engine.canOpenPath(as('subcontractor'), '/overview/subcontractors'), false);
  });

  it('carries the CIS tools on the area page', async () => {
    const page = await engine.buildArea(admin, 'subcontractors');
    assert.equal(page.title, 'Construction Industry Scheme');
    assert.deepStrictEqual(page.actions.map((a) => a.href), ['/CIS/Dashboard/', '/CIS/returns/form', '/subcontractor/assign']);
    // Accountants don't get Edit CIS details (/subcontractor/assign is admin only)
    const acc = await engine.buildArea(as('accountant'), 'subcontractors');
    assert.deepStrictEqual(acc.actions.map((a) => a.href), ['/CIS/Dashboard/', '/CIS/returns/form']);
  });
});

describe('overview dates use UK time', () => {
  it('shows a BST midnight date on its own day, whatever the server time zone', () => {
    // 1 July 2026 00:00 BST is 30 June 23:00 UTC
    assert.equal(engine.formatValue(new Date('2026-06-30T23:00:00Z'), 'date'), '01/07/2026');
    assert.equal(engine.formatValue('2026-07-01', 'date'), '01/07/2026');
    assert.equal(engine.formatValue(new Date('2026-12-01T00:00:00Z'), 'date'), '01/12/2026');
  });
});
