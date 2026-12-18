import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import mdb from '../mongoose/services/mongooseDatabaseService.js';
import { useFakeDb } from './helpers/fakeCalendarDb.js';
import { entriesFor, canSeeCompanyHolidays, peopleRows } from '../mongoose/services/calendarService.js';
import { rangeFor, KINDS } from '../mongoose/services/calendarDates.js';

// Made-up people. Ids are plain strings; the fake db compares by String().
const ME = 'emp-me';
const COLLEAGUE = 'emp-colleague';
const SUB = 'sup-sub';
const d = (s) => new Date(`${s}T00:00:00Z`);

const DEC = rangeFor('month', '2026-12-18');
const req = (user) => ({ user: { _id: `user-${user.role}-${(user.roles || []).join('-')}`, customPermissions: {}, ...user } });

const employeeUser = { role: 'employee', employeeId: ME };
const payrollHr = { role: 'employee', employeeId: 'emp-hr', roles: ['payrollHr'] };
const subcontractorUser = { role: 'subcontractor', subcontractorId: SUB };

function seed(extra = {}) {
  return useFakeDb(mdb, {
    INTERNAL: {
      employee: [
        { _id: ME, name: 'Alex Example', status: 'active' },
        { _id: COLLEAGUE, name: 'Casey Sample', status: 'active' },
        { _id: 'emp-hr', name: 'Harper Records', status: 'active' },
      ],
      holidayRequest: [
        { _id: 'h1', uuid: 'u-h1', employeeId: ME, startDate: d('2026-12-21'), endDate: d('2026-12-23'), status: 'approved' },
        { _id: 'h2', uuid: 'u-h2', employeeId: COLLEAGUE, startDate: d('2026-12-07'), endDate: d('2026-12-08'), status: 'approved' },
        { _id: 'h3', uuid: 'u-h3', employeeId: COLLEAGUE, startDate: d('2026-11-28'), endDate: d('2026-12-03'), status: 'approved' },
        { _id: 'h4', uuid: 'u-h4', employeeId: COLLEAGUE, startDate: d('2026-12-10'), endDate: d('2026-12-10'), status: 'rejected' },
      ],
      holidayCustom: [{ _id: 'c1', uuid: 'u-c1', title: 'Christmas shutdown', date: d('2026-12-25') }],
      ...extra,
    },
    REST: { supplier: [{ _id: SUB, Name: 'Sam Subbie Ltd' }] },
  });
}

const holidays = (entries) => entries.filter((e) => e.key === 'holidayRequest');

describe('calendarService.entriesFor — what you may read in full', () => {
  beforeEach(() => seed());

  it('an employee sees their own holiday, not a colleague\'s', async () => {
    const out = holidays(await entriesFor(req(employeeUser), { range: DEC, kinds: KINDS }));
    assert.deepEqual(out.map((e) => e.personId), [ME]);
    assert.equal(out[0].label, 'Alex Example – Holiday');
    assert.equal(out[0].away, false);
    assert.ok(out[0].href, 'own holiday links to its record');
  });

  it('Payroll / HR sees everyone\'s holiday in full', async () => {
    const out = holidays(await entriesFor(req(payrollHr), { range: DEC, kinds: KINDS }));
    assert.deepEqual(out.map((e) => e.personId).sort(), [COLLEAGUE, COLLEAGUE, ME]);
    assert.ok(out.every((e) => e.href && !e.away));
  });

  it('rejected holiday requests are not shown', async () => {
    const out = holidays(await entriesFor(req(payrollHr), { range: DEC, kinds: KINDS }));
    assert.ok(!out.some((e) => e.label.includes('rejected')) && out.length === 3);
  });

  it('a subcontractor sees no employee entries', async () => {
    const out = await entriesFor(req(subcontractorUser), { range: DEC, kinds: KINDS });
    assert.ok(!out.some((e) => [ME, COLLEAGUE, 'emp-hr'].includes(e.personId)));
  });

  it('a holiday straddling the start of the range is clipped, not dropped', async () => {
    const out = holidays(await entriesFor(req(payrollHr), { range: DEC, kinds: KINDS }));
    const straddle = out.find((e) => e.href && e.href.includes('u-h3'));
    assert.ok(straddle, 'straddling holiday is shown');
    assert.equal(straddle.fromKey, '2026-11-30');
    assert.equal(straddle.toKey, '2026-12-03');
  });

  it('a source whose model the viewer cannot read is never queried', async () => {
    const db = seed();
    await entriesFor(req(subcontractorUser), { range: DEC, kinds: KINDS });
    assert.equal(db.INTERNAL.holidayRequest.calls.length, 0);
  });

  it('only the kinds asked for are read', async () => {
    const db = seed();
    await entriesFor(req(payrollHr), { range: DEC, kinds: ['due'] });
    assert.equal(db.INTERNAL.holidayRequest.calls.length, 0);
  });
});

describe('company holidays', () => {
  beforeEach(() => seed());

  it('employees and subcontractors see them', async () => {
    for (const u of [employeeUser, subcontractorUser]) {
      const out = await entriesFor(req(u), { range: DEC, kinds: KINDS });
      const ch = out.filter((e) => e.key === 'holidayCustom');
      assert.equal(ch.length, 1, `${u.role} should see the shutdown`);
      assert.equal(ch[0].label, 'Christmas shutdown');
      assert.equal(ch[0].fromKey, '2026-12-25');
    }
  });

  it('clients, HMRC, accountants, auditors and role none do not', () => {
    for (const role of ['client', 'hmrc', 'accountant', 'auditor', 'none']) {
      assert.equal(canSeeCompanyHolidays({ role }), false, role);
    }
    assert.equal(canSeeCompanyHolidays({ role: 'admin' }), true);
    assert.equal(canSeeCompanyHolidays({ role: 'employee' }), true);
    assert.equal(canSeeCompanyHolidays({ role: 'subcontractor' }), true);
    assert.equal(canSeeCompanyHolidays({ role: 'none', roles: ['contractsManager'] }), true);
  });

  it('only viewers who can open the list get a link', async () => {
    const own = (await entriesFor(req(employeeUser), { range: DEC, kinds: KINDS })).find((e) => e.key === 'holidayCustom');
    assert.equal(own.href, null);
    const hr = (await entriesFor(req(payrollHr), { range: DEC, kinds: KINDS })).find((e) => e.key === 'holidayCustom');
    assert.ok(hr.href);
  });
});

describe('calendarService.peopleRows — week view', () => {
  const WEEK = rangeFor('week', '2026-12-18');
  const contractsManager = { role: 'employee', employeeId: 'emp-cm', roles: ['contractsManager'] };

  it('Payroll / HR gets a row for an employee with no records', async () => {
    seed();
    const r = req(payrollHr);
    const rows = await peopleRows(r, WEEK, await entriesFor(r, { range: WEEK, kinds: KINDS }));
    assert.ok(rows.some((row) => row.personId === COLLEAGUE && row.name === 'Casey Sample'));
  });

  it('a Contracts Manager gets rows only for people with entries', async () => {
    seed({ attendance: [{ _id: 'a1', uuid: 'u-a1', subcontractorId: SUB, date: d('2026-12-15'), type: 'work', status: 'approved' }] });
    const r = req(contractsManager);
    const rows = await peopleRows(r, WEEK, await entriesFor(r, { range: WEEK, kinds: KINDS }));
    assert.deepEqual(rows.map((row) => row.personId), [SUB], 'nobody else has anything this week');
  });

  it('rows are sorted by name and each day holds that person\'s entries', async () => {
    seed();
    const r = req(payrollHr);
    const rows = await peopleRows(r, WEEK, await entriesFor(r, { range: WEEK, kinds: KINDS }));
    const names = rows.map((row) => row.name);
    assert.deepEqual(names, [...names].sort((a, b) => a.localeCompare(b)));
    const me = rows.find((row) => row.personId === ME);
    assert.deepEqual(Object.keys(me.days), WEEK.days);
    assert.equal(me.days['2026-12-14'].length, 0);
    assert.equal(me.days['2026-12-20'].length, 0);
    assert.equal(me.kind, 'employee');
  });
});

describe('sites with no end date', () => {
  const admin = { role: 'admin' };
  const sites = (entries) => entries.filter((e) => e.key === 'site');

  it('a running site with no end date shows on every day of later months', async () => {
    seed({ site: [{ _id: 's1', uuid: 'u-s1', title: 'Example Road', startDate: d('2026-10-05'), endDate: null, status: 'In Progress' }] });
    const s = sites(await entriesFor(req(admin), { range: DEC, kinds: ['sites'] }));
    assert.equal(s.length, 1);
    assert.equal(s[0].fromKey, DEC.days[0]);
    assert.equal(s[0].toKey, DEC.days.at(-1));
  });

  it('a completed site with no end date shows on its start day only', async () => {
    seed({ site: [
      { _id: 's1', uuid: 'u-s1', title: 'Done Lane', startDate: d('2026-10-05'), endDate: null, status: 'Completed' },
      { _id: 's2', uuid: 'u-s2', title: 'Done Close', startDate: d('2026-12-09'), endDate: null, status: 'Completed' },
    ] });
    const s = sites(await entriesFor(req(admin), { range: DEC, kinds: ['sites'] }));
    assert.deepEqual(s.map((e) => [e.label, e.fromKey, e.toKey]), [['Done Close', '2026-12-09', '2026-12-09']]);
  });
});
