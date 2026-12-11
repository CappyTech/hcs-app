import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { createWhatNeedsMe, sectionHref, sectionFor } from '../mongoose/services/whatNeedsMeService.js';
import homeLayout from '../mongoose/services/homeLayoutService.js';

const NOW = new Date('2026-12-07T10:00:00Z');
const day = (n) => new Date(NOW.getTime() + n * 86400000);
const OID = (n) => String(n).padStart(24, '0');

// A chainable query over fixed rows that records the filter it was given
function model(rows = [], seen = []) {
  return {
    find: (filter) => {
      seen.push(filter);
      const chain = { sort: () => chain, limit: () => chain, select: () => chain, populate: () => chain, lean: async () => rows };
      return chain;
    },
    countDocuments: async () => rows.length,
  };
}

function deps({ role = 'admin', tasks = [], sites = [], holiday = [], vehicles = [], employees = [], can = () => true, scope = async () => ({}), openUpcoming = false, preview = null, seen = [] } = {}) {
  return {
    db: { INTERNAL: { site: model(sites, seen), holidayRequest: model(holiday, seen), vehicle: model(vehicles, seen), employee: model(employees, seen), attendance: model([], seen), task: model([]) } },
    tasks: { getPendingTasksForUser: async () => tasks },
    approvals: { AWAITING: ['pending'], contextFor: async () => ({}), decideApprove: () => ({ ok: false }), isDue: () => true },
    preview: preview || { asOfDate: (d, now) => day(d), preview: async () => ({ areas: [] }) },
    scopeQuery: scope,
    canUseAction: can,
    canOpenPath: () => openUpcoming,
    moduleOn: () => true,
  };
}
const req = (role = 'admin', extra = {}) => ({ user: { _id: OID(1), role, customPermissions: {}, ...extra }, query: {} });

describe('whatNeedsMe: my tasks', () => {
  it('puts overdue and today in Today, the next 7 days in This week, and leaves later ones out', async () => {
    const svc = createWhatNeedsMe(deps({ tasks: [
      { uuid: 't1', title: 'Late', dueDate: day(-2) },
      { uuid: 't2', title: 'Now', dueDate: NOW },
      { uuid: 't3', title: 'Soon', dueDate: day(3), priority: 'high' },
      { uuid: 't4', title: 'Later', dueDate: day(20) },
      { uuid: 't5', title: 'Someday' },
    ] }));
    const out = await svc.build(req(), NOW);
    assert.deepEqual(out.today.map((i) => i.title), ['Late', 'Now']);
    assert.deepEqual(out.week.map((i) => i.title), ['Soon']);
    assert.equal(out.today[0].severity, 'critical');
    assert.equal(out.week[0].severity, 'warning');
    assert.equal(out.today[0].complete, 't1');
    assert.equal(out.total, 3);
  });
});

describe('whatNeedsMe: gaps', () => {
  it('"has nobody in charge" opens the site at its managers section', async () => {
    const svc = createWhatNeedsMe(deps({ sites: [{ uuid: 's1', title: 'Yard Lane', slug: 'yard-lane' }] }));
    const out = await svc.build(req(), NOW);
    const item = out.waiting.find((i) => i.title === 'Yard Lane has nobody in charge');
    assert.ok(item);
    assert.equal(item.action.label, 'Name someone');
    assert.match(item.action.href, /#edit-managers$/);
  });

  it('every gap query is ANDed with the person’s data scope', async () => {
    const seen = [];
    const svc = createWhatNeedsMe(deps({ seen, scope: async () => ({ siteManagers: { $in: [OID(1)] } }) }));
    await svc.build(req('employee'), NOW);
    const siteQueries = seen.filter((f) => JSON.stringify(f).includes('siteManagers'));
    assert.ok(siteQueries.length >= 2);
    for (const f of siteQueries) assert.ok(Array.isArray(f.$and), 'scoped with $and');
  });

  it('shows no gaps to someone who cannot change those records (an employee)', async () => {
    const svc = createWhatNeedsMe(deps({
      sites: [{ uuid: 's1', title: 'Yard Lane' }], vehicles: [{ uuid: 'v1', registrationNumber: 'AB12' }],
      can: (user, model) => model === 'task',
    }));
    const out = await svc.build(req('employee'), NOW);
    assert.equal(out.waiting.filter((i) => i.kind === 'gap').length, 0);
  });

  it('a site manager who may only view sites gets their site lines read-only', async () => {
    const seen = [];
    const svc = createWhatNeedsMe(deps({
      seen,
      sites: [{ uuid: 's1', title: 'Yard Lane', slug: 'yard-lane' }],
      can: (user, model, action) => model === 'task' || (model === 'site' && action === 'read'),
      scope: async (r, m, op) => (m === 'site' ? { _scopeOp: op } : {}),
    }));
    const out = await svc.build(req('employee', { roles: ['siteManager'] }), NOW);
    const ended = out.waiting.find((i) => i.title === 'Yard Lane is past its end date');
    assert.equal(ended.action.label, 'Open the site');
    assert.doesNotMatch(ended.action.href, /edit/);
    assert.ok(seen.some((f) => JSON.stringify(f).includes('"_scopeOp":"r"')), 'read scope');
    assert.equal(out.waiting.filter((i) => i.id.startsWith('vehicle-')).length, 0);
  });

  it('skips a model the person sees none of (scope null)', async () => {
    const svc = createWhatNeedsMe(deps({ sites: [{ uuid: 's1', title: 'Yard Lane' }], scope: async (r, m) => (m === 'site' ? null : {}) }));
    const out = await svc.build(req(), NOW);
    assert.ok(!out.waiting.some((i) => i.id.startsWith('site-')));
  });

  it('says how many more there are and links to the list view', async () => {
    const sites = Array.from({ length: 7 }, (_, i) => ({ uuid: `s${i}`, title: `Site ${i}` }));
    const d = deps({ sites });
    d.db.INTERNAL.site.find = () => { const c = { sort: () => c, limit: () => c, lean: async () => sites.slice(0, 5) }; return c; };
    const svc = createWhatNeedsMe(d);
    const out = await svc.build(req(), NOW);
    const last = out.waiting.filter((i) => i.id.startsWith('site-nobody')).pop();
    assert.equal(last.more.count, 2);
    assert.equal(last.more.href, '/sites?view=site.noSiteManager');
  });
});

describe('whatNeedsMe: approvals', () => {
  it('lists leave to decide, never the person’s own request', async () => {
    const svc = createWhatNeedsMe(deps({ holiday: [
      { uuid: 'h1', employeeId: { _id: OID(9), name: 'A Person' }, daysRequested: 2, startDate: day(5) },
      { uuid: 'h2', employeeId: { _id: OID(5), name: 'Me' }, daysRequested: 1, startDate: day(6) },
    ] }));
    const out = await svc.build(req('admin', { employeeId: OID(5) }), NOW);
    const leave = out.waiting.filter((i) => i.id.startsWith('leave:'));
    assert.deepEqual(leave.map((i) => i.id), ['leave:h1']);
    assert.equal(leave[0].action.label, 'Decide');
    // Approvals come before gaps
    assert.equal(out.waiting[0].kind, 'approval');
  });

  it('asks the person to confirm their own planned days', async () => {
    const d = deps({ can: () => false });
    d.db.INTERNAL.attendance = model([{ date: day(-1), status: 'planned' }, { date: NOW, status: 'planned' }]);
    const out = await createWhatNeedsMe(d).build(req('employee', { employeeId: OID(5) }), NOW);
    const item = out.waiting.find((i) => i.id === 'confirm:attendance');
    assert.match(item.title, /Confirm 2 days/);
    assert.match(item.action.href, /^\/daily\/\d{4}-\d{2}-\d{2}$/);
  });
});

describe('whatNeedsMe: coming up and failures', () => {
  const preview = { asOfDate: (d) => day(d), preview: async () => ({ areas: [{ items: [
    { key: `vehicle:${OID(7)}:motExpiryDate:2026-12-30`, title: '[EXPIRING] MOT – AB12', state: 'new', appearsOn: day(2) },
    { key: 'hs:x', title: 'Something open', state: 'open', appearsOn: null },
  ] }] }) };

  it('shows reminders that become tasks this week only to whoever may open the preview', async () => {
    const closed = await createWhatNeedsMe(deps({ preview })).build(req(), NOW);
    assert.equal(closed.week.length, 0);
    const d = deps({ preview, openUpcoming: true, vehicles: [{ _id: OID(7), uuid: 'v7', slug: 'ab12' }] });
    const out = await createWhatNeedsMe(d).build(req(), NOW);
    assert.equal(out.week.length, 1);
    assert.equal(out.week[0].title, 'MOT – AB12');
    // The vehicle page has section cards: the MOT date's card pops up
    assert.match(out.week[0].action.href, /#edit-compliance$/);
  });

  it('a failing source drops out and the rest still show', async () => {
    const d = deps({ tasks: [{ uuid: 't1', title: 'Now', dueDate: NOW }] });
    d.db.INTERNAL.site.find = () => { throw new Error('boom'); };
    const out = await createWhatNeedsMe(d).build(req(), NOW);
    assert.equal(out.today.length, 1);
  });

  it('nothing for nobody signed in', async () => {
    const out = await createWhatNeedsMe(deps()).build({ user: null }, NOW);
    assert.equal(out.total, 0);
  });
});

describe('home layout: the What needs me switch', () => {
  it('is on in the built-in layout and read from the form checkbox', () => {
    assert.equal(homeLayout.builtIn(null).needsMe, true);
    assert.equal(homeLayout.needsMeFromForm({ needsMe: 'on' }), true);
    assert.equal(homeLayout.needsMeFromForm({}), false);
  });
});

describe('whatNeedsMe: section links', () => {
  it('pops up on pages with section cards, else opens the section page', () => {
    assert.match(sectionHref('site', { uuid: 'u1', slug: 'yard' }, 'managers'), /^\/sites\/yard#edit-managers$/);
    assert.match(sectionHref('vehicle', { uuid: 'u2', slug: 'ab12' }, 'compliance'), /#edit-compliance$/);
    // A model with no section cards opens the section's own page
    assert.match(sectionHref('vehicle', { uuid: 'u2', slug: 'ab12' }, 'details', { vehicle: {} }), /\/edit\/details$/);
    // A section with its own editor page (CDM) is never a pop-up
    assert.doesNotMatch(sectionHref('site', { uuid: 'u1', slug: 'yard' }, 'cdm'), /#edit-/);
  });

  it('finds the section that holds a date, nested or not, else details', () => {
    assert.equal(sectionFor('vehicle', 'motExpiryDate'), 'compliance');
    assert.equal(sectionFor('employee', 'rightToWork.expiryDate'), 'right-to-work');
    assert.equal(sectionFor('vehicle', 'nope'), 'details');
    assert.equal(sectionFor('nomodel', 'x'), 'details');
  });
});

describe('whatNeedsMe: wages not in KashFlow', () => {
  // Made-up pay runs, as payrollBankCheckService.loadCheck returns its warnings
  const warning = (o = {}) => ({ key: '2026-Weekly-30-1', result: 'missing', payDay: '2026-10-30', ...o });
  const WARNINGS = [warning(), warning({ key: '2026-Weekly-31-1', result: 'different', payDay: '2026-11-06' })];
  function wagesDeps({ on = true, open = ['/payroll/dashboard'], loadCheck = async () => ({ results: [], byKey: {}, warnings: WARNINGS }) } = {}) {
    const calls = [];
    return {
      calls,
      ...deps({ sites: [{ uuid: 's1', title: 'Yard Lane' }] }),
      canOpenPath: (user, path) => open.includes(path),
      staffologyOn: () => on,
      payrollBank: { loadCheck: async (args) => { calls.push(args); return loadCheck(args); } },
    };
  }
  const wages = (out) => out.waiting.filter((i) => i.id.startsWith('wages:'));

  it('lists each pay run whose wage line is missing or different', async () => {
    const d = wagesDeps();
    const out = await createWhatNeedsMe(d).build(req(), NOW);
    assert.deepEqual(wages(out).map((i) => [i.id, i.title, i.action.href]), [
      ['wages:2026-Weekly-30-1', 'Wages paid 30 Oct are not in KashFlow', '/payroll/runs'],
      ['wages:2026-Weekly-31-1', 'Wages paid 6 Nov are in KashFlow at a different amount', '/payroll/runs'],
    ]);
    assert.equal(wages(out)[0].severity, 'warning');
    assert.equal(wages(out)[0].action.label, 'See pay runs');
    assert.equal(d.calls[0].now, NOW);
  });

  it('is only for someone who may open the payroll dashboard, and does not run the check for anyone else', async () => {
    const d = wagesDeps({ open: [] });
    const out = await createWhatNeedsMe(d).build(req('employee'), NOW);
    assert.deepEqual(wages(out), []);
    assert.equal(d.calls.length, 0);
  });

  it('is only there when payroll is run in Staffology', async () => {
    const d = wagesDeps({ on: false });
    assert.deepEqual(wages(await createWhatNeedsMe(d).build(req(), NOW)), []);
    assert.equal(d.calls.length, 0);
  });

  it('drops out when the check is unavailable or fails, and the rest still shows', async () => {
    const none = await createWhatNeedsMe(wagesDeps({ loadCheck: async () => null })).build(req(), NOW);
    assert.deepEqual(wages(none), []);
    const failed = await createWhatNeedsMe(wagesDeps({ loadCheck: async () => { throw new Error('down'); } })).build(req(), NOW);
    assert.deepEqual(wages(failed), []);
    assert.ok(failed.waiting.some((i) => i.title === 'Yard Lane has nobody in charge'));
  });
});
