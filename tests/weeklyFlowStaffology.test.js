// Step 5 of the weekly attendance flow: "Changes to make in Staffology".
// Everyone and every figure here is made up.
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import ejs from 'ejs';

import dateService from '../services/dateService.js';
import currencyService from '../services/currencyService.js';
import { linkTo } from '../services/linkService.js';
import hcsSync from '../mongoose/services/hcsSyncService.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const VIEWS = path.join(ROOT, 'mongoose/views/tailwindcss/attendance');
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), 'utf8');

const week = { year: 2026, week: 36, days: ['2026-12-05', '2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11'] };
const row = (over) => ({ kind: 'change-hours', action: 'change', name: 'Person A', payrollCode: 'A', employeeUuid: 'uuid-a', basis: 'hours', from: 40, to: 32, rateDiffers: null, leaveDays: [], unsorted: 0, missingHours: 0, ...over });
const changes = (rows, over = {}) => {
  const change = rows.filter((r) => r.action === 'change').length;
  return { period: { from: '2026-12-03', to: '2026-12-09', state: 'open', key: 'k' }, rows, counts: { change, check: rows.length - change, total: rows.length }, closures: [], lastSyncedAt: new Date('2026-12-11T09:00:00Z'), ...over };
};
const render = (locals) => ejs.renderFile(path.join(VIEWS, '_staffologyChanges.ejs'), {
  csrfToken: 'test-csrf-token', currentUrl: '/weekly-flow/2026/36', week, canPullStaffology: true,
  slimDateTime: dateService.slimDateTime, formatCurrency: currencyService.formatCurrency, linkTo, ...locals,
}, { async: false });
const text = (html) => html.replace(/<[^>]+>/g, ' ').replace(/&#39;/g, "'").replace(/\s+/g, ' ');

describe('step 5 partial', () => {
  it('lists each kind of row in plain words', async () => {
    const html = await render({ staffologyChanges: changes([
      row(),
      row({ name: 'Person B', kind: 'change-days', basis: 'days', from: 5, to: 4, unsorted: 2 }),
      row({ name: 'Person C', kind: 'no-attendance', to: 0 }),
      row({ name: 'Person D', kind: 'not-in-run', from: null, to: null, basis: null }),
      row({ name: 'Person E', kind: 'rate', to: 40, rateDiffers: { from: 14, to: 15 } }),
      row({ name: 'Person F', kind: 'leave', action: 'check', to: null, leaveDays: [{ day: '2026-12-09', type: 'holiday' }] }),
      row({ name: 'Person G', kind: 'no-basis', action: 'check', from: null, to: null, basis: null }),
      row({ name: 'Person H', kind: 'no-hours', action: 'check', to: null, missingHours: 1 }),
      row({ name: 'Payroll Z', kind: 'unlinked', action: 'check', employeeUuid: null, from: null, to: null, basis: null }),
    ]) });
    const t = text(html);
    assert.match(html, /id="step-5"/);
    assert.match(t, /5\. Changes to make in Staffology/);
    assert.match(t, /Against the open run, 3 Dec to 9 Dec/);
    assert.match(t, /Staffology last synced/);
    assert.match(t, /Change hours/);
    assert.match(t, /40 hours/);
    assert.match(t, /32 hours/);
    assert.match(t, /Change days/);
    assert.match(t, /5 days/);
    assert.match(t, /4 days/);
    assert.match(t, /2 days not sorted yet/);
    assert.match(t, /No attendance recorded\. Take out, or check\./);
    assert.match(t, /Has attendance but is not in the run\./);
    assert.match(t, /Rate differs/);
    assert.match(t, /£14\.00/);
    assert.match(t, /£15\.00/);
    assert.match(t, /Check by hand: has leave this period/);
    assert.match(t, /Wed 9 Dec holiday/);
    assert.match(t, /Check by hand: no hours or days set in Staffology/);
    assert.match(t, /Check by hand: 1 day has no hours recorded/);
    assert.match(t, /Check by hand: not linked to an hcs-app employee/);
    assert.match(html, new RegExp(`href="${linkTo('employee', 'uuid-a')}"`));
    assert.doesNotMatch(t, /Nothing to change/);
  });

  it('a change row with a different rate says both', async () => {
    const t = text(await render({ staffologyChanges: changes([row({ rateDiffers: { from: 14, to: 15 } })]) }));
    assert.match(t, /Change hours/);
    assert.match(t, /Rate differs/);
  });

  it('the pull form posts to this week with the CSRF field', async () => {
    const html = await render({ staffologyChanges: changes([row()]) });
    assert.match(html, /<form method="POST" action="\/weekly-flow\/2026\/36\/staffology-pull"/);
    assert.match(html, /name="_csrf" value="test-csrf-token"/);
    assert.match(html, /Pull from Staffology/);
  });

  it('no form for someone who may not pull', async () => {
    const html = await render({ staffologyChanges: changes([row()]), canPullStaffology: false });
    assert.doesNotMatch(html, /<form/);
    assert.match(text(html), /Change hours/);
  });

  it('an empty list says the run agrees with attendance', async () => {
    const t = text(await render({ staffologyChanges: changes([]) }));
    assert.match(t, /Nothing to change\. The run agrees with attendance\./);
  });

  it('before the run is opened it says so, and words the rows for that', async () => {
    const c = changes([row({ name: 'Person D', kind: 'not-in-run', from: null, to: null, basis: null })]);
    c.period.state = 'preview';
    const t = text(await render({ staffologyChanges: c }));
    assert.match(t, /Before the run is opened, against Staffology's defaults, 3 Dec to 9 Dec/);
    assert.match(t, /Has attendance but is not a current weekly employee in Staffology\./);
    const none = changes([]);
    none.period.state = 'preview';
    assert.match(text(await render({ staffologyChanges: none })), /Nothing to change\. The defaults agree with attendance\./);
  });

  it('with no pay period for the week it says so and still offers the pull', async () => {
    const html = await render({ staffologyChanges: changes([], { period: null, lastSyncedAt: null }) });
    assert.match(text(html), /No Staffology pay period covers this week yet\./);
    assert.match(html, /Pull from Staffology/);
    assert.doesNotMatch(text(html), /last synced/);
  });

  it('a bank holiday in the period is named, and its rows show figures without telling anyone to change them', async () => {
    const c = changes([row({ kind: 'closure', action: 'check' })], { closures: [{ day: '2026-12-07', title: 'Made-up bank holiday' }] });
    const t = text(await render({ staffologyChanges: c }));
    assert.match(t, /This period includes Mon 7 Dec \(Made-up bank holiday\)/);
    assert.match(t, /Check by hand: bank holiday or company day in this period/);
    assert.match(t, /40 hours/);
    assert.match(t, /32 hours/);
  });

  it('two entries for one person is check by hand', async () => {
    const t = text(await render({ staffologyChanges: changes([row({ kind: 'duplicate', action: 'check', from: null, to: null })]) }));
    assert.match(t, /Check by hand: more than one entry in the run, or more than one person with this payroll ID/);
  });

  it('a closed run says so and lists nothing', async () => {
    const c = changes([]);
    c.period.state = 'closed';
    const t = text(await render({ staffologyChanges: c }));
    assert.match(t, /The pay run for 3 Dec to 9 Dec is closed\./);
    assert.doesNotMatch(t, /Nothing to change/);
  });

  it('has no inline script, style or handlers', async () => {
    const html = await render({ staffologyChanges: changes([row()]) });
    assert.doesNotMatch(html, /<script|<style|\sstyle=|\son[a-z]+=/i);
  });
});

describe('week-flow page', () => {
  const src = read('mongoose/views/tailwindcss/attendance/week-flow.ejs');
  it('includes step 5 only when there is something to show', () => {
    assert.match(src, /if \(staffologyChanges\) \{ %>\s*<%- include\('\.\/_staffologyChanges'/);
  });
  it('adds a fifth tile to the step strip', () => {
    assert.match(src, /stepTiles/);
    assert.match(src, /lg:grid-cols-5/);
    assert.match(src, /label: 'Staffology'/);
  });
});

describe('who sees step 5', () => {
  it('only payroll people: it shows hours and rates', async () => {
    const { canSeeStaffologyChanges, canPullStaffology } = await import('../mongoose/controllers/weeklyFlowController.js');
    assert.equal(canSeeStaffologyChanges({ role: 'admin' }), true);
    assert.equal(canSeeStaffologyChanges({ role: 'accountant' }), true);
    assert.equal(canSeeStaffologyChanges({ role: 'employee' }), false);
    assert.equal(canSeeStaffologyChanges(null), false);
    assert.equal(canPullStaffology({ role: 'employee' }), false);
    assert.equal(canPullStaffology({ role: 'accountant' }), true);
  });

  it('the page does not load the comparison for anyone else', () => {
    const src = read('mongoose/controllers/weeklyFlowController.js');
    assert.match(src, /canSeeStaffologyChanges\(req\.user\)\s*\?\s*await openRunCheck\.loadForWeek/);
  });
});

describe('POST /weekly-flow/:year/:week/staffology-pull', () => {
  it('is declared behind a payroll guard and a rate limit', () => {
    const src = read('mongoose/routes/attendanceRoutes.js');
    assert.match(src, /"\/weekly-flow\/:year\/:week\/staffology-pull",\s*authService\.ensureGroup\("payroll", "edit", "admin", "accountant"\),\s*staffologyPullLimiter,\s*flow\.postStaffologyPull/);
  });

  async function press(result) {
    const { default: flow } = await import('../mongoose/controllers/weeklyFlowController.js');
    const { default: auditLog } = await import('../services/auditLogService.js');
    const saved = [hcsSync.pullStaffology, auditLog.record];
    const seen = { audited: [], flashes: [], redirected: null, asked: 0 };
    hcsSync.pullStaffology = async () => { seen.asked += 1; return result; };
    auditLog.record = (type, _req, extra) => { seen.audited.push([type, extra]); };
    try {
      const req = { params: { year: '2026', week: '36' }, body: {}, user: { username: 'test.admin' }, flash: (t, m) => seen.flashes.push([t, m]) };
      await flow.postStaffologyPull(req, { redirect: (to) => { seen.redirected = to; } }, (err) => { throw err; });
    } finally {
      [hcsSync.pullStaffology, auditLog.record] = saved;
    }
    return seen;
  }

  it('a pull flashes success, is audited, and returns to step 5', async () => {
    const seen = await press({ ok: true, pulledAt: 'x', payRuns: { fetched: 1 }, problems: 0 });
    assert.equal(seen.asked, 1);
    assert.deepEqual(seen.flashes, [['success', 'Pulled from Staffology.']]);
    assert.equal(seen.audited[0][0], 'staffology_pulled_live');
    assert.equal(seen.redirected, '/weekly-flow/2026/36#step-5');
  });

  it('a pull whose sync had problems is a warning, not a success', async () => {
    const seen = await press({ ok: true, pulledAt: 'x', payRuns: {}, problems: 2 });
    assert.deepEqual(seen.flashes, [['warning', 'Pulled from Staffology. 2 steps had problems; some figures may be old.']]);
    assert.equal(seen.audited.length, 1);
  });

  it('a failure flashes the reason, is not audited, and returns to step 5', async () => {
    const seen = await press({ ok: false, reason: 'busy', message: 'hcs-sync is already syncing Staffology. Try again in a minute.' });
    assert.deepEqual(seen.flashes, [['error', 'hcs-sync is already syncing Staffology. Try again in a minute.']]);
    assert.deepEqual(seen.audited, []);
    assert.equal(seen.redirected, '/weekly-flow/2026/36#step-5');
  });

  it('the audit type is one the log accepts', () => {
    assert.match(read('mongoose/models/mongoose/INTERNAL/securityEvent.js'), /'staffology_pulled_live'/);
  });
});

describe('week-flow page, rendered whole', () => {
  async function page(extra) {
    const { buildWeekFlow, personKey } = await import('../mongoose/services/weeklyFlowService.js');
    const flow = buildWeekFlow({ days: week.days, sites: [], projectsById: new Map(), assignments: [], attendance: [], employeesById: new Map(), suppliersById: new Map() });
    return ejs.renderFile(path.join(VIEWS, 'week-flow.ejs'), {
      csrfToken: 'test-csrf-token', currentUrl: '/weekly-flow/2026/36', title: 'Weekly attendance',
      week: { ...week, previousYear: 2026, previousWeek: 35, nextYear: 2026, nextWeek: 37 },
      flow, lockedRun: null, employees: [], subcontractors: [], dayLabels: week.days, canApprove: true, personKey, crumbs: [],
      slimDateTime: dateService.slimDateTime, formatCurrency: currencyService.formatCurrency, linkTo, ...extra,
    }, { async: false });
  }

  it('outside Staffology mode there are four steps and no step 5', async () => {
    const html = await page({ staffologyChanges: null, canPullStaffology: true });
    assert.doesNotMatch(html, /id="step-5"/);
    assert.doesNotMatch(html, /href="#step-5"/);
    assert.match(html, /lg:grid-cols-4/);
  });

  it('the page still renders when the controller passes nothing at all', async () => {
    assert.doesNotMatch(await page({}), /id="step-5"/);
  });

  it('in Staffology mode step 5 and its tile are there', async () => {
    const html = await page({ staffologyChanges: changes([row()]), canPullStaffology: true });
    assert.match(html, /id="step-5"/);
    assert.match(html, /href="#step-5"/);
    assert.match(html, /lg:grid-cols-5/);
    assert.match(text(html), /Staffology 1 to look at/);
    assert.match(html, /staffology-pull/);
  });
});
