import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import mdb from '../mongoose/services/mongooseDatabaseService.js';
import { useFakeDb } from './helpers/fakeCalendarDb.js';
import { entriesFor } from '../mongoose/services/calendarService.js';
import { rangeFor, KINDS } from '../mongoose/services/calendarDates.js';

// Made-up people and sites.
const WORKER = 'emp-worker';
const OTHER = 'emp-other';
const SUB = 'sup-sub';
const SITE_A = 'site-a';
const SITE_B = 'site-b';
const d = (s) => new Date(`${s}T00:00:00Z`);
const DEC = rangeFor('month', '2026-12-18');

let n = 0;
const req = (user) => ({ user: { _id: `user-${n++}`, customPermissions: {}, ...user } });
const contractsManager = { role: 'employee', employeeId: 'emp-cm', roles: ['contractsManager'] };
const officeManager = { role: 'employee', employeeId: 'emp-om', roles: ['officeManager'] };
const accountant = { role: 'accountant' };

function seed({ INTERNAL = {}, REST = {} } = {}) {
  return useFakeDb(mdb, {
    INTERNAL: {
      employee: [
        { _id: WORKER, name: 'Wren Worker', status: 'active' },
        { _id: OTHER, name: 'Ollie Other', status: 'active' },
      ],
      ...INTERNAL,
    },
    REST: { supplier: [{ _id: SUB, Name: 'Sam Subbie Ltd' }], ...REST },
  });
}

const holiday = (id, who, from, to, status = 'approved') => ({ _id: id, uuid: `u-${id}`, employeeId: who, startDate: d(from), endDate: d(to), status, reason: 'secret reason' });
const away = (out) => out.filter((e) => e.away);
const daysOf = (e) => [e.fromKey, e.toKey];

describe('Away layer — who sees what', () => {
  beforeEach(() => { n = 0; });

  it('a Contracts Manager sees an employee\'s approved holiday as Away, with no reason and no link', async () => {
    seed({ INTERNAL: { holidayRequest: [holiday('h1', WORKER, '2026-12-14', '2026-12-16')] } });
    const out = await entriesFor(req(contractsManager), { range: DEC, kinds: KINDS });
    assert.equal(out.filter((e) => e.key === 'holidayRequest' && !e.away).length, 0, 'no full holiday');
    const a = away(out);
    assert.equal(a.length, 1);
    assert.equal(a[0].personId, WORKER);
    assert.equal(a[0].label, 'Away');
    assert.equal(a[0].href, null);
    assert.equal(a[0].tone, 'away');
    assert.equal(a[0].attendanceType, null);
    assert.deepEqual(daysOf(a[0]), ['2026-12-14', '2026-12-16']);
    assert.ok(!JSON.stringify(a[0]).includes('secret'), 'nothing of the record leaks');
  });

  it('a Contracts Manager sees subcontractor attendance in full', async () => {
    seed({ INTERNAL: { attendance: [{ _id: 'a1', uuid: 'u-a1', subcontractorId: SUB, date: d('2026-12-15'), type: 'work', status: 'approved', siteId: SITE_A }], site: [{ _id: SITE_A, title: 'Example Road' }] } });
    const out = await entriesFor(req(contractsManager), { range: DEC, kinds: KINDS });
    const a = out.find((e) => e.key === 'attendance');
    assert.equal(a.away, false);
    assert.equal(a.label, 'Sam Subbie Ltd – Example Road');
    assert.ok(a.href);
  });

  it('a pending holiday is not shown as Away', async () => {
    seed({ INTERNAL: { holidayRequest: [holiday('h1', WORKER, '2026-12-14', '2026-12-16', 'pending')] } });
    const out = await entriesFor(req(contractsManager), { range: DEC, kinds: KINDS });
    assert.equal(away(out).length, 0);
  });

  it('accountants get no Away entries', async () => {
    seed({ INTERNAL: { holidayRequest: [holiday('h1', WORKER, '2026-12-14', '2026-12-16')] } });
    const out = await entriesFor(req(accountant), { range: DEC, kinds: KINDS });
    assert.equal(away(out).length, 0);
  });

  it('an employee never gets Away for colleagues', async () => {
    seed({ INTERNAL: { holidayRequest: [holiday('h1', OTHER, '2026-12-14', '2026-12-16')] } });
    const out = await entriesFor(req({ role: 'employee', employeeId: WORKER }), { range: DEC, kinds: KINDS });
    assert.equal(out.filter((e) => e.personId === OTHER).length, 0);
  });

  it('an IR35 worker\'s own holiday shows in full, not as Away', async () => {
    seed({ INTERNAL: { holidayRequest: [holiday('h1', WORKER, '2026-12-14', '2026-12-16')] } });
    const out = await entriesFor(req({ role: 'employee', employeeId: WORKER, subcontractorId: SUB }), { range: DEC, kinds: KINDS });
    assert.equal(away(out).length, 0);
    assert.equal(out.filter((e) => e.key === 'holidayRequest').length, 1);
  });
});

describe('Away layer — Site Managers', () => {
  const siteManagerId = 'user-sm';
  const siteManager = () => ({ user: { _id: siteManagerId, role: 'employee', employeeId: 'emp-sm', roles: ['siteManager'], customPermissions: {} } });
  const sites = [
    { _id: SITE_A, title: 'Example Road', siteManagers: [siteManagerId], status: 'In Progress' },
    { _id: SITE_B, title: 'Sample Street', siteManagers: [], status: 'In Progress' },
  ];

  it('sees Away only for people assigned to their sites, and only in those weeks', async () => {
    seed({ INTERNAL: {
      site: sites,
      assignment: [
        { _id: 'as1', uuid: 'u-as1', siteId: SITE_A, weekStart: d('2026-12-14'), assignedEmployees: [WORKER], assignedSubcontractors: [] },
        { _id: 'as2', uuid: 'u-as2', siteId: SITE_B, weekStart: d('2026-12-14'), assignedEmployees: [OTHER], assignedSubcontractors: [] },
      ],
      holidayRequest: [
        holiday('h1', WORKER, '2026-12-14', '2026-12-23'),
        holiday('h2', OTHER, '2026-12-14', '2026-12-16'),
      ],
    } });
    const a = away(await entriesFor(siteManager(), { range: DEC, kinds: KINDS }));
    assert.equal(a.length, 1);
    assert.equal(a[0].personId, WORKER);
    assert.deepEqual(daysOf(a[0]), ['2026-12-14', '2026-12-20']);
  });

  it('with no sites, sees nothing of anyone else', async () => {
    seed({ INTERNAL: {
      site: [{ _id: SITE_B, title: 'Sample Street', siteManagers: [], status: 'In Progress' }],
      assignment: [{ _id: 'as2', uuid: 'u-as2', siteId: SITE_B, weekStart: d('2026-12-14'), assignedEmployees: [OTHER], assignedSubcontractors: [] }],
      holidayRequest: [holiday('h2', OTHER, '2026-12-14', '2026-12-16')],
      attendance: [{ _id: 'a1', uuid: 'u-a1', employeeId: OTHER, date: d('2026-12-15'), type: 'work', status: 'approved', siteId: SITE_B }],
    } });
    const out = await entriesFor(siteManager(), { range: DEC, kinds: KINDS });
    assert.equal(out.filter((e) => e.personId === OTHER).length, 0);
  });

  it('attendance marked sick shows as Away, and the type is in no field', async () => {
    seed({ INTERNAL: {
      site: sites,
      attendance: [{ _id: 'a1', uuid: 'u-a1', employeeId: WORKER, date: d('2026-12-15'), type: 'sick', status: 'approved', siteId: SITE_A }],
    } });
    const out = (await entriesFor(siteManager(), { range: DEC, kinds: KINDS })).filter((e) => e.personId === WORKER);
    assert.equal(out.length, 1);
    assert.equal(out[0].away, true);
    assert.equal(out[0].label, 'Away');
    assert.ok(!/sick/i.test(JSON.stringify(out[0])), 'no trace of the type');
  });
});

describe('Away layer — open-ended leave', () => {
  it('an absence with no end runs to the end of the range', async () => {
    seed({ INTERNAL: { absenceRecord: [{ _id: 'ab1', uuid: 'u-ab1', employeeId: WORKER, startDate: d('2026-12-07'), endDate: null, reason: 'Other' }] } });
    const a = away(await entriesFor(req(contractsManager), { range: DEC, kinds: KINDS }));
    assert.deepEqual(daysOf(a[0]), ['2026-12-07', '2027-01-03']);
  });

  it('family leave with an expected return date stops the day before it', async () => {
    seed({ INTERNAL: { familyLeave: [{ _id: 'f1', uuid: 'u-f1', employeeId: WORKER, type: 'paternity', startDate: d('2026-12-07'), endDate: null, expectedReturnDate: d('2026-12-21') }] } });
    const a = away(await entriesFor(req(contractsManager), { range: DEC, kinds: KINDS }));
    assert.deepEqual(daysOf(a[0]), ['2026-12-07', '2026-12-20']);
  });
});

describe('Away layer — partly readable leave', () => {
  it('an Office Manager sees holiday in full, absence as Away, never both on one day', async () => {
    seed({ INTERNAL: {
      holidayRequest: [holiday('h1', WORKER, '2026-12-14', '2026-12-15')],
      absenceRecord: [{ _id: 'ab1', uuid: 'u-ab1', employeeId: WORKER, startDate: d('2026-12-15'), endDate: d('2026-12-17'), reason: 'Other' }],
    } });
    const out = (await entriesFor(req(officeManager), { range: DEC, kinds: KINDS })).filter((e) => e.personId === WORKER);
    const full = out.filter((e) => !e.away);
    const a = away(out);
    assert.equal(full.length, 1);
    assert.equal(full[0].key, 'holidayRequest');
    assert.equal(a.length, 1);
    assert.deepEqual(daysOf(a[0]), ['2026-12-16', '2026-12-17'], 'Away starts after the readable holiday');
  });
});

describe('Away layer — summer dates and accountants', () => {
  const siteManagerId = 'user-sm2';
  const siteManager = () => ({ user: { _id: siteManagerId, role: 'employee', employeeId: 'emp-sm2', roles: ['siteManager'], customPermissions: {} } });

  it('a Site Manager\'s Away matches a summer assignment week exactly', async () => {
    seed({ INTERNAL: {
      site: [{ _id: SITE_A, title: 'Example Road', siteManagers: [siteManagerId], status: 'In Progress' }],
      // week of Monday 15 June, stored at UK local midnight (BST)
      assignment: [{ _id: 'as1', uuid: 'u-as1', siteId: SITE_A, weekStart: new Date('2026-06-14T23:00:00Z'), assignedEmployees: [WORKER], assignedSubcontractors: [] }],
      holidayRequest: [holiday('h1', WORKER, '2026-06-08', '2026-06-30')],
    } });
    const a = away(await entriesFor(siteManager(), { range: rangeFor('month', '2026-06-15'), kinds: KINDS }));
    assert.equal(a.length, 1);
    assert.deepEqual(daysOf(a[0]), ['2026-06-15', '2026-06-21']);
  });

  it('summer attendance on the first day of a week is not dropped', async () => {
    seed({ INTERNAL: { attendance: [{ _id: 'a1', uuid: 'u-a1', employeeId: WORKER, date: new Date('2026-06-14T23:00:00Z'), type: 'work', status: 'approved' }] } });
    const out = await entriesFor(req(contractsManager), { range: rangeFor('week', '2026-06-15'), kinds: KINDS });
    const a = out.find((e) => e.key === 'attendance');
    assert.ok(a, 'Monday 15 June attendance is shown');
    assert.equal(a.fromKey, '2026-06-15');
  });

  it('accountants get no Away, even from attendance marked sick', async () => {
    seed({ INTERNAL: { attendance: [{ _id: 'a1', uuid: 'u-a1', employeeId: WORKER, date: d('2026-12-15'), type: 'sick', status: 'approved' }] } });
    const out = await entriesFor(req(accountant), { range: DEC, kinds: KINDS });
    assert.equal(away(out).length, 0);
  });
});

describe('Away layer — pending holidays', () => {
  it('a pending holiday shown in full does not hide Away from an absence on the same days', async () => {
    seed({ INTERNAL: {
      holidayRequest: [holiday('h1', WORKER, '2026-12-15', '2026-12-16', 'pending')],
      absenceRecord: [{ _id: 'ab1', uuid: 'u-ab1', employeeId: WORKER, startDate: d('2026-12-15'), endDate: d('2026-12-17'), reason: 'Other' }],
    } });
    const out = (await entriesFor(req(officeManager), { range: DEC, kinds: KINDS })).filter((e) => e.personId === WORKER);
    assert.ok(out.some((e) => e.key === 'holidayRequest' && e.pending), 'the pending holiday is still shown');
    const a = away(out);
    assert.equal(a.length, 1);
    assert.deepEqual(daysOf(a[0]), ['2026-12-15', '2026-12-17'], 'Away covers every absence day');
  });
});
