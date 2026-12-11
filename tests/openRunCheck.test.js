// What to change in the Staffology pay run, worked out from attendance.
// Everyone and every figure here is made up.
import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import { pickPeriod, checkPeriod, loadForWeek, HOURS_TOLERANCE, RATE_TOLERANCE } from '../mongoose/services/openRunCheckService.js';

const day = (k) => new Date(`${k}T12:00:00Z`);
const WEEK = ['2026-12-05', '2026-12-06', '2026-12-07', '2026-12-08', '2026-12-09', '2026-12-10', '2026-12-11'];
const PERIOD = { from: '2026-12-03', to: '2026-12-09', state: 'open', key: '2026-12-03_2026-12-09' };

let seq = 0;
const emp = (code, over = {}) => ({ _id: `e-${code}`, uuid: `uuid-${code}`, name: `Person ${code}`, status: 'active', hourlyRate: 15, dailyRate: 120, payroll: { payrollId: code }, ...over });
const entry = (code, over = {}) => ({
  ExternalId: `ent-${code}-${seq += 1}`, PayrollCode: code, EmployeeName: `Payroll ${code}`, PayPeriod: 'Weekly',
  StartDate: day('2026-12-03'), EndDate: day('2026-12-09'), IsClosed: false,
  PayBasis: 'Hourly', BaseHourlyRate: 15, BaseDailyRate: null, PayAmountMultiplier: 40, SyncedAt: new Date('2026-12-11T09:00:00Z'), ...over,
});
const pe = (code, over = {}) => ({ PayrollCode: code, FirstName: 'Payroll', LastName: code, Status: 'Current', PayPeriod: 'Weekly', PayBasis: 'Hourly', BaseHourlyRate: 15, PayAmountMultiplier: 40, SyncedAt: new Date('2026-12-11T08:00:00Z'), ...over });
const att = (code, k, over = {}) => ({ employeeId: `e-${code}`, date: day(k), type: 'work', status: 'approved', hoursWorked: 8, ...over });
const days = (code, keys, over = {}) => keys.map((k) => att(code, k, over));
const FOUR = ['2026-12-03', '2026-12-04', '2026-12-07', '2026-12-08'];
const FIVE = [...FOUR, '2026-12-09'];
const check = (o) => checkPeriod({ period: PERIOD, entries: [], payrollEmployees: [], employees: [], attendance: [], ...o });
const only = (res) => { assert.equal(res.rows.length, 1, JSON.stringify(res.rows)); return res.rows[0]; };

describe('pickPeriod', () => {
  test('an open run overlapping the week is the period, with its own dates', () => {
    const p = pickPeriod({ entries: [entry('A'), entry('B', { StartDate: day('2026-11-26'), EndDate: day('2026-12-02'), IsClosed: true })], weekDays: WEEK });
    assert.deepEqual(p, PERIOD);
  });

  test('with only closed runs, the next period is predicted from the latest one', () => {
    const p = pickPeriod({ entries: [entry('A', { StartDate: day('2026-11-26'), EndDate: day('2026-12-02'), IsClosed: true })], weekDays: WEEK });
    assert.deepEqual(p, { from: '2026-12-03', to: '2026-12-09', state: 'preview', key: '2026-12-03_2026-12-09' });
  });

  test('no period when the latest run is weeks before the page', () => {
    assert.equal(pickPeriod({ entries: [entry('A', { StartDate: day('2026-11-05'), EndDate: day('2026-11-11'), IsClosed: true })], weekDays: WEEK }), null);
    assert.equal(pickPeriod({ entries: [], weekDays: WEEK }), null);
  });

  test('entries on another schedule are ignored', () => {
    assert.equal(pickPeriod({ entries: [entry('A', { PayPeriod: 'Monthly', StartDate: day('2026-12-01'), EndDate: day('2026-12-31') })], weekDays: WEEK }), null);
  });

  test('a week shows the one period that ends in it, not every period it touches', () => {
    // 10 to 16 Dec touches the week of 5 to 11 Dec but ends in the next one.
    const next = entry('A', { StartDate: day('2026-12-10'), EndDate: day('2026-12-16') });
    assert.equal(pickPeriod({ entries: [entry('A'), next], weekDays: WEEK }).from, '2026-12-03');
    assert.equal(pickPeriod({ entries: [next], weekDays: WEEK }), null);
    const before = ['2026-11-28', '2026-11-29', '2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04'];
    assert.equal(pickPeriod({ entries: [entry('A')], weekDays: before }), null);
  });

  test('once the run that ends in the week is closed, it says closed and does not move on to the next period', () => {
    const p = pickPeriod({ entries: [entry('A', { IsClosed: true })], weekDays: WEEK });
    assert.deepEqual(p, { from: '2026-12-03', to: '2026-12-09', state: 'closed', key: '2026-12-03_2026-12-09' });
  });

  test('a closed run with an open extra run on the same dates is open', () => {
    const p = pickPeriod({ entries: [entry('A', { IsClosed: true }), entry('B')], weekDays: WEEK });
    assert.equal(p.state, 'open');
  });
});

describe('checkPeriod: hours and days', () => {
  test('an hourly person whose run says 40 but who worked 32 hours gets one change-hours row', () => {
    const row = only(check({ entries: [entry('A')], employees: [emp('A')], attendance: days('A', FOUR) }));
    assert.equal(row.kind, 'change-hours');
    assert.equal(row.action, 'change');
    assert.equal(row.from, 40);
    assert.equal(row.to, 32);
    assert.equal(row.name, 'Person A');
    assert.equal(row.employeeUuid, 'uuid-A');
  });

  test('a person whose run equals attendance does not appear', () => {
    const res = check({ entries: [entry('A')], employees: [emp('A')], attendance: days('A', FIVE) });
    assert.deepEqual(res.rows, []);
    assert.deepEqual(res.counts, { change: 0, check: 0, total: 0 });
  });

  test('a difference inside the tolerance is not a row', () => {
    assert.equal(HOURS_TOLERANCE, 0.25);
    const attendance = [...days('A', FOUR), att('A', '2026-12-09', { hoursWorked: 7.9 })];
    assert.deepEqual(check({ entries: [entry('A')], employees: [emp('A')], attendance }).rows, []);
  });

  test('a daily person is compared in days', () => {
    const row = only(check({ entries: [entry('A', { PayBasis: 'Daily', BaseHourlyRate: null, BaseDailyRate: 120, PayAmountMultiplier: 5 })], employees: [emp('A')], attendance: days('A', FOUR) }));
    assert.equal(row.kind, 'change-days');
    assert.equal(row.from, 5);
    assert.equal(row.to, 4);
  });

  test('two records on one day count as one day', () => {
    const e = entry('A', { PayBasis: 'Daily', BaseHourlyRate: null, BaseDailyRate: 120, PayAmountMultiplier: 5 });
    const attendance = [...days('A', FIVE, { hoursWorked: 4 }), att('A', '2026-12-09', { hoursWorked: 4 })];
    assert.deepEqual(check({ entries: [e], employees: [emp('A')], attendance }).rows, []);
  });

  test('attendance outside the period is not counted, even inside the page week', () => {
    const attendance = [...days('A', FIVE), att('A', '2026-12-10'), att('A', '2026-12-11'), att('A', '2026-12-02')];
    assert.deepEqual(check({ entries: [entry('A')], employees: [emp('A')], attendance }).rows, []);
  });

  test('a rejected day is not counted; a planned day is, and is marked not sorted', () => {
    const attendance = [...days('A', FOUR.slice(0, 3)), att('A', '2026-12-08', { status: 'planned' }), att('A', '2026-12-09', { status: 'rejected' })];
    const row = only(check({ entries: [entry('A')], employees: [emp('A')], attendance }));
    assert.equal(row.to, 32);
    assert.equal(row.unsorted, 1);
  });

  test('training counts as work; a day off does not', () => {
    const attendance = [...days('A', FOUR), att('A', '2026-12-09', { type: 'training' }), att('A', '2026-12-05', { type: 'off', hoursWorked: 0 })];
    assert.deepEqual(check({ entries: [entry('A')], employees: [emp('A')], attendance }).rows, []);
  });

  test('a counted day with no hours on it means check by hand, not a smaller figure', () => {
    const attendance = [...days('A', FOUR), att('A', '2026-12-09', { status: 'planned', hoursWorked: null })];
    const row = only(check({ entries: [entry('A')], employees: [emp('A')], attendance }));
    assert.equal(row.kind, 'no-hours');
    assert.equal(row.action, 'check');
    assert.equal(row.to, null);
    assert.equal(row.missingHours, 1);
  });
});

describe('checkPeriod: people', () => {
  test('in the run with no attendance', () => {
    const row = only(check({ entries: [entry('A')], employees: [emp('A')] }));
    assert.equal(row.kind, 'no-attendance');
    assert.equal(row.action, 'change');
    assert.equal(row.from, 40);
  });

  test('attendance but no entry in the run', () => {
    const row = only(check({ entries: [entry('A')], employees: [emp('A'), emp('B')], attendance: [...days('A', FIVE), ...days('B', FOUR)], payrollEmployees: [pe('A'), pe('B')] }));
    assert.equal(row.kind, 'not-in-run');
    assert.equal(row.name, 'Person B');
    assert.equal(row.to, null);
  });

  test('a person on another pay schedule in Staffology is left out', () => {
    const res = check({ entries: [entry('A')], employees: [emp('A'), emp('B')], attendance: [...days('A', FIVE), ...days('B', FOUR)], payrollEmployees: [pe('A'), pe('B', { PayPeriod: 'Monthly' })] });
    assert.deepEqual(res.rows, []);
  });

  test('an entry on another schedule is not a subject', () => {
    assert.deepEqual(check({ entries: [entry('A', { PayPeriod: 'Monthly' })], employees: [emp('A')], attendance: days('A', FIVE), payrollEmployees: [pe('A', { PayPeriod: 'Monthly' })] }).rows, []);
  });

  test('a payroll code with no hcs-app employee is check by hand, with the payroll name', () => {
    const row = only(check({ entries: [entry('Z')] }));
    assert.equal(row.kind, 'unlinked');
    assert.equal(row.action, 'check');
    assert.equal(row.name, 'Payroll Z');
    assert.equal(row.employeeUuid, null);
  });

  test('a closed entry of another period is not a subject', () => {
    const old = entry('B', { StartDate: day('2026-11-26'), EndDate: day('2026-12-02'), IsClosed: true });
    assert.deepEqual(check({ entries: [entry('A'), old], employees: [emp('A'), emp('B')], attendance: days('A', FIVE), payrollEmployees: [pe('A'), pe('B')] }).rows, []);
  });
});

describe('checkPeriod: check by hand', () => {
  test('leave in the period: no figure, the days listed', () => {
    const attendance = [...days('A', FOUR), att('A', '2026-12-09', { type: 'holiday', hoursWorked: 0 })];
    const row = only(check({ entries: [entry('A')], employees: [emp('A')], attendance }));
    assert.equal(row.kind, 'leave');
    assert.equal(row.action, 'check');
    assert.equal(row.to, null);
    assert.deepEqual(row.leaveDays, [{ day: '2026-12-09', type: 'holiday' }]);
  });

  test('sickness and other leave count as leave; a rejected leave record does not', () => {
    const sick = only(check({ entries: [entry('A')], employees: [emp('A')], attendance: [...days('A', FOUR), att('A', '2026-12-09', { type: 'sick' })] }));
    assert.equal(sick.kind, 'leave');
    const rejected = only(check({ entries: [entry('A')], employees: [emp('A')], attendance: [...days('A', FOUR), att('A', '2026-12-09', { type: 'leave', status: 'rejected' })] }));
    assert.equal(rejected.kind, 'change-hours');
  });

  test('a missing or zero figure in Staffology is never a change row', () => {
    for (const over of [{ PayAmountMultiplier: null }, { PayAmountMultiplier: 0 }, { PayBasis: null }]) {
      const row = only(check({ entries: [entry('A', over)], employees: [emp('A')], attendance: days('A', FOUR) }));
      assert.equal(row.kind, 'no-basis', JSON.stringify(over));
      assert.equal(row.action, 'check');
      assert.equal(row.to, null);
    }
  });

  test('a salaried person (a pay basis that is neither hourly nor daily) is never listed', () => {
    assert.deepEqual(check({ entries: [entry('A', { PayBasis: 'Monthly', PayAmountMultiplier: 1 })], employees: [emp('A')], attendance: days('A', FOUR) }).rows, []);
  });

  test('a holiday request, a sickness record or family leave in the period means check by hand, even with no attendance row for it', () => {
    const leave = [{ employeeId: 'e-A', from: '2026-12-08', to: '2026-12-12', type: 'holiday' }];
    const row = only(check({ entries: [entry('A')], employees: [emp('A')], attendance: days('A', FOUR.slice(0, 3)), leave }));
    assert.equal(row.kind, 'leave');
    assert.equal(row.action, 'check');
    assert.equal(row.to, null);
    assert.deepEqual(row.leaveDays, [{ day: '2026-12-08', type: 'holiday' }, { day: '2026-12-09', type: 'holiday' }]);
    const off = only(check({ entries: [entry('A')], employees: [emp('A')], leave: [{ employeeId: 'e-A', from: '2026-11-20', to: null, type: 'sick' }] }));
    assert.equal(off.kind, 'leave');
    assert.equal(off.leaveDays.length, 7);
  });

  test('leave outside the period, or someone else\'s, changes nothing', () => {
    const leave = [{ employeeId: 'e-A', from: '2026-12-10', to: '2026-12-12', type: 'holiday' }, { employeeId: 'e-B', from: '2026-12-03', to: '2026-12-09', type: 'holiday' }];
    assert.equal(only(check({ entries: [entry('A')], employees: [emp('A')], attendance: days('A', FOUR), leave })).kind, 'change-hours');
  });

  test('a day listed by both a leave record and an attendance row is listed once', () => {
    const leave = [{ employeeId: 'e-A', from: '2026-12-09', to: '2026-12-09', type: 'holiday' }];
    const row = only(check({ entries: [entry('A')], employees: [emp('A')], attendance: [...days('A', FOUR), att('A', '2026-12-09', { type: 'holiday' })], leave }));
    assert.equal(row.leaveDays.length, 1);
  });

  test('a bank holiday or shutdown day in the period: figures are shown but not as an instruction', () => {
    const closures = [{ day: '2026-12-07', title: 'Made-up bank holiday' }];
    const res = check({ entries: [entry('A'), entry('B'), entry('C')], employees: [emp('A'), emp('B'), emp('C')], attendance: [...days('A', FOUR), ...days('C', FIVE)], closures });
    assert.deepEqual(res.rows.map((r) => [r.name, r.kind, r.action, r.from, r.to]), [
      ['Person A', 'closure', 'check', 40, 32],
      ['Person B', 'closure', 'check', 40, 0],
    ]);
    assert.deepEqual(res.closures, closures);
    assert.deepEqual(check({ entries: [entry('A')], employees: [emp('A')], attendance: days('A', FOUR), closures: [{ day: '2026-12-10', title: 'Outside' }] }).rows[0].kind, 'change-hours');
  });

  test('two entries in the run for one person: one row, no figure', () => {
    const row = only(check({ entries: [entry('A'), entry('A', { PayAmountMultiplier: 2 })], employees: [emp('A')], attendance: days('A', FOUR) }));
    assert.equal(row.kind, 'duplicate');
    assert.equal(row.action, 'check');
    assert.equal(row.to, null);
  });

  test('a closed entry beside an open extra run is not compared, and its person is not "not in the run"', () => {
    const res = check({ entries: [entry('A', { IsClosed: true }), entry('B')], employees: [emp('A'), emp('B')], attendance: [...days('A', FOUR), ...days('B', FIVE)] });
    assert.deepEqual(res.rows, []);
  });

  test('an entry the latest sync did not see again (taken out of the run) is not listed', () => {
    const gone = entry('B', { SyncedAt: new Date('2026-12-11T07:00:00Z') });
    const res = check({ entries: [entry('A'), gone], employees: [emp('A'), emp('B')], attendance: [...days('A', FIVE), ...days('B', FOUR)] });
    assert.deepEqual(res.rows, []);
    assert.equal(res.lastSyncedAt.toISOString(), '2026-12-11T09:00:00.000Z');
  });

  test('two hcs-app employees with one payroll code: check by hand, no figure', () => {
    const twin = emp('A', { _id: 'e-A2', uuid: 'uuid-A2', name: 'Person A2' });
    const res = check({ entries: [entry('A')], employees: [emp('A'), twin], attendance: [...days('A', FOUR), att('A', '2026-12-09', { employeeId: 'e-A2' })] });
    const row = only(res);
    assert.equal(row.kind, 'duplicate');
    assert.equal(row.to, null);
  });

  test('a day with two records and no hours on either is one day without hours', () => {
    const attendance = [...days('A', FOUR), att('A', '2026-12-09', { hoursWorked: 0 }), att('A', '2026-12-09', { hoursWorked: null })];
    assert.equal(only(check({ entries: [entry('A')], employees: [emp('A')], attendance })).missingHours, 1);
  });
});

describe('checkPeriod: a closed run', () => {
  test('lists nothing', () => {
    const res = checkPeriod({ period: { ...PERIOD, state: 'closed' }, entries: [entry('A', { IsClosed: true })], employees: [emp('A')], attendance: days('A', FOUR), payrollEmployees: [pe('A')] });
    assert.deepEqual(res.rows, []);
    assert.equal(res.period.state, 'closed');
  });
});

describe('checkPeriod: rates', () => {
  test('a different rate is added to a change row', () => {
    assert.equal(RATE_TOLERANCE, 0.01);
    const row = only(check({ entries: [entry('A', { BaseHourlyRate: 14 })], employees: [emp('A')], attendance: days('A', FOUR) }));
    assert.equal(row.kind, 'change-hours');
    assert.deepEqual(row.rateDiffers, { from: 14, to: 15 });
  });

  test('equal hours with a different rate is a rate row', () => {
    const row = only(check({ entries: [entry('A', { BaseHourlyRate: 14 })], employees: [emp('A')], attendance: days('A', FIVE) }));
    assert.equal(row.kind, 'rate');
    assert.equal(row.action, 'change');
    assert.deepEqual(row.rateDiffers, { from: 14, to: 15 });
  });

  test('rates within a penny, or a rate that is missing on either side, are not a difference', () => {
    const base = { employees: [emp('A')], attendance: days('A', FIVE) };
    assert.deepEqual(check({ ...base, entries: [entry('A', { BaseHourlyRate: 15.005 })] }).rows, []);
    assert.deepEqual(check({ ...base, entries: [entry('A', { BaseHourlyRate: null })] }).rows, []);
    assert.deepEqual(check({ entries: [entry('A')], employees: [emp('A', { hourlyRate: 0 })], attendance: days('A', FIVE) }).rows, []);
  });

  test('rates stored as Decimal128-like objects are read', () => {
    const d = (n) => ({ toString: () => String(n) });
    assert.deepEqual(check({ entries: [entry('A')], employees: [emp('A', { hourlyRate: d(15) })], attendance: days('A', FIVE) }).rows, []);
  });
});

describe('checkPeriod: before the run is opened', () => {
  const PREVIEW = { ...PERIOD, state: 'preview' };
  const preview = (o) => checkPeriod({ period: PREVIEW, entries: [], payrollEmployees: [], employees: [], attendance: [], ...o });

  test('a current weekly employee is compared against their default', () => {
    const row = only(preview({ payrollEmployees: [pe('A')], employees: [emp('A')], attendance: days('A', FOUR) }));
    assert.equal(row.kind, 'change-hours');
    assert.equal(row.from, 40);
    assert.equal(row.to, 32);
  });

  test('a former employee, or one on another schedule, is not expected in the run', () => {
    assert.deepEqual(preview({ payrollEmployees: [pe('A', { Status: 'Former' }), pe('B', { PayPeriod: 'Monthly' })], employees: [emp('A'), emp('B')] }).rows, []);
  });

  test('a former employee with attendance is not-in-run', () => {
    const row = only(preview({ payrollEmployees: [pe('A', { Status: 'Former' })], employees: [emp('A')], attendance: days('A', FOUR) }));
    assert.equal(row.kind, 'not-in-run');
  });

  test('a default that was never copied is check by hand', () => {
    const row = only(preview({ payrollEmployees: [pe('A', { PayAmountMultiplier: undefined })], employees: [emp('A')], attendance: days('A', FOUR) }));
    assert.equal(row.kind, 'no-basis');
  });

  test('closed entries of earlier periods are ignored', () => {
    const old = entry('A', { StartDate: day('2026-11-26'), EndDate: day('2026-12-02'), IsClosed: true, PayAmountMultiplier: 24 });
    assert.deepEqual(preview({ entries: [old], payrollEmployees: [pe('A')], employees: [emp('A')], attendance: days('A', FIVE) }).rows, []);
  });
});

describe('checkPeriod: the result', () => {
  test('change rows come before check rows, then by name; counts add up', () => {
    const res = check({
      entries: [entry('C'), entry('B'), entry('Z'), entry('A')],
      employees: [emp('A'), emp('B'), emp('C')],
      attendance: [...days('A', FOUR), ...days('C', FOUR), ...days('B', FOUR), att('B', '2026-12-09', { type: 'sick' })],
    });
    assert.deepEqual(res.rows.map((r) => [r.name, r.action]), [['Person A', 'change'], ['Person C', 'change'], ['Payroll Z', 'check'], ['Person B', 'check']]);
    assert.deepEqual(res.counts, { change: 2, check: 2, total: 4 });
    assert.deepEqual(res.period, PERIOD);
  });

  test('last synced is the newest sync time of what was compared', () => {
    const res = check({ entries: [entry('A'), entry('B', { SyncedAt: new Date('2026-12-11T09:00:30Z') })], employees: [emp('A'), emp('B')] });
    assert.equal(res.lastSyncedAt.toISOString(), '2026-12-11T09:00:00.000Z', 'the oldest, so a stale figure is never hidden behind a fresh time');
    assert.equal(check({}).lastSyncedAt, null);
  });
});

describe('loadForWeek', () => {
  const model = (rows, seen = []) => ({ seen, find: (filter) => { seen.push(filter); const chain = { select: () => chain, lean: async () => rows }; return chain; } });
  const fakeDb = ({ entries = [], payrollEmployees = [], employees = [], attendance = [], holidayRequests = [], absences = [], familyLeave = [], bankHolidays = [], companyDays = [] } = {}) => ({
    STAFFOLOGY: { payrollpayrunentry: model(entries), payrollemployee: model(payrollEmployees) },
    INTERNAL: {
      employee: model(employees), attendance: model(attendance),
      holidayRequest: model(holidayRequests), absenceRecord: model(absences), familyLeave: model(familyLeave),
      holiday: model(bankHolidays), holidayCustom: model(companyDays),
    },
  });
  const on = () => true;
  const quiet = { warn: () => {} };

  test('outside Staffology mode it reads nothing and answers null', async () => {
    const db = fakeDb({ entries: [entry('A')] });
    assert.equal(await loadForWeek({ weekDays: WEEK, db, staffologyOn: () => false, schedule: 'Weekly' }), null);
    assert.equal(db.STAFFOLOGY.payrollpayrunentry.seen.length, 0);
  });

  test('on another pay schedule, or without the Staffology data, it answers null', async () => {
    assert.equal(await loadForWeek({ weekDays: WEEK, db: fakeDb(), staffologyOn: on, schedule: 'Monthly' }), null);
    assert.equal(await loadForWeek({ weekDays: WEEK, db: { INTERNAL: fakeDb().INTERNAL }, staffologyOn: on, schedule: 'Weekly' }), null);
  });

  test('no period for the week: an empty answer, and attendance is not read', async () => {
    const db = fakeDb();
    const res = await loadForWeek({ weekDays: WEEK, db, staffologyOn: on, schedule: 'Weekly' });
    assert.equal(res.period, null);
    assert.deepEqual(res.rows, []);
    assert.deepEqual(res.counts, { change: 0, check: 0, total: 0 });
    assert.equal(db.INTERNAL.attendance.seen.length, 0);
  });

  test('attendance is read for the pay period\'s own dates, not the page week', async () => {
    const db = fakeDb({ entries: [entry('A')], employees: [emp('A')], attendance: days('A', FOUR) });
    const res = await loadForWeek({ weekDays: WEEK, db, staffologyOn: on, schedule: 'Weekly' });
    const { date } = db.INTERNAL.attendance.seen[0];
    assert.equal(date.$gte.toISOString(), '2026-12-03T00:00:00.000Z');
    assert.equal(date.$lte.toISOString(), '2026-12-09T23:59:59.999Z');
    assert.equal(res.period.state, 'open');
    assert.equal(only(res).kind, 'change-hours');
  });

  test('entries are read for the weekly schedule around the week only', async () => {
    const db = fakeDb();
    await loadForWeek({ weekDays: WEEK, db, staffologyOn: on, schedule: 'Weekly' });
    const f = db.STAFFOLOGY.payrollpayrunentry.seen[0];
    assert.equal(f.PayPeriod, 'Weekly');
    assert.ok(f.EndDate.$gte < new Date('2026-12-05T00:00:00Z'));
    assert.ok(f.EndDate.$lte > new Date('2026-12-11T00:00:00Z'));
  });

  test('approved holiday requests, sickness records and family leave are read and stop a figure being suggested', async () => {
    for (const extra of [
      { holidayRequests: [{ employeeId: 'e-A', startDate: day('2026-12-09'), endDate: day('2026-12-09'), leaveType: 'annual' }] },
      { absences: [{ employeeId: 'e-A', startDate: day('2026-12-09'), endDate: null }] },
      { familyLeave: [{ employeeId: 'e-A', startDate: day('2026-12-01'), endDate: day('2026-12-20') }] },
    ]) {
      const db = fakeDb({ entries: [entry('A')], employees: [emp('A')], attendance: days('A', FOUR), ...extra });
      const row = only(await loadForWeek({ weekDays: WEEK, db, staffologyOn: on, schedule: 'Weekly' }));
      assert.equal(row.kind, 'leave', Object.keys(extra)[0]);
      assert.equal(row.to, null);
    }
    const db = fakeDb({ entries: [entry('A')] });
    await loadForWeek({ weekDays: WEEK, db, staffologyOn: on, schedule: 'Weekly' });
    assert.equal(db.INTERNAL.holidayRequest.seen[0].status, 'approved');
  });

  test('bank holidays and company days in the period are read', async () => {
    const db = fakeDb({ entries: [entry('A')], employees: [emp('A')], attendance: days('A', FOUR), bankHolidays: [{ date: '2026-12-07', title: 'Made-up bank holiday' }], companyDays: [{ date: day('2026-12-08'), title: 'Made-up shutdown' }] });
    const res = await loadForWeek({ weekDays: WEEK, db, staffologyOn: on, schedule: 'Weekly' });
    assert.equal(only(res).kind, 'closure');
    assert.deepEqual(res.closures.map((c) => c.day), ['2026-12-07', '2026-12-08']);
  });

  test('it still works where the leave and holiday collections are not loaded', async () => {
    const db = fakeDb({ entries: [entry('A')], employees: [emp('A')], attendance: days('A', FOUR) });
    for (const k of ['holidayRequest', 'absenceRecord', 'familyLeave', 'holiday', 'holidayCustom']) delete db.INTERNAL[k];
    assert.equal(only(await loadForWeek({ weekDays: WEEK, db, staffologyOn: on, schedule: 'Weekly' })).kind, 'change-hours');
  });

  test('a closed run: nothing is compared and attendance is not read', async () => {
    const db = fakeDb({ entries: [entry('A', { IsClosed: true })], employees: [emp('A')], attendance: days('A', FOUR) });
    const res = await loadForWeek({ weekDays: WEEK, db, staffologyOn: on, schedule: 'Weekly' });
    assert.equal(res.period.state, 'closed');
    assert.deepEqual(res.rows, []);
    assert.equal(db.INTERNAL.attendance.seen.length, 0);
  });

  test('summer time: the period is read by London days', async () => {
    const e = entry('A', { StartDate: new Date('2026-07-02T00:00:00Z'), EndDate: new Date('2026-07-08T00:00:00Z') });
    const summer = ['2026-07-04', '2026-07-05', '2026-07-06', '2026-07-07', '2026-07-08', '2026-07-09', '2026-07-10'];
    // Five days stored at London midnight (23:00Z the day before), one of them the period's last day.
    const attendance = ['2026-07-02', '2026-07-03', '2026-07-06', '2026-07-07', '2026-07-08'].map((k) => ({ employeeId: 'e-A', date: new Date(new Date(`${k}T00:00:00Z`).getTime() - 3600000), type: 'work', status: 'approved', hoursWorked: 8 }));
    const db = fakeDb({ entries: [e], employees: [emp('A')], attendance });
    const res = await loadForWeek({ weekDays: summer, db, staffologyOn: on, schedule: 'Weekly' });
    assert.equal(db.INTERNAL.attendance.seen[0].date.$gte.toISOString(), '2026-07-01T23:00:00.000Z');
    assert.equal(db.INTERNAL.attendance.seen[0].date.$lte.toISOString(), '2026-07-08T22:59:59.999Z');
    assert.deepEqual(res.rows, []);
  });

  test('a failed read answers null instead of breaking the page', async () => {
    const db = fakeDb();
    db.STAFFOLOGY.payrollpayrunentry.find = () => { throw new Error('connection lost'); };
    assert.equal(await loadForWeek({ weekDays: WEEK, db, staffologyOn: on, schedule: 'Weekly', log: quiet }), null);
  });
});
