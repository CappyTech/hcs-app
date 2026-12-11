import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  takeHomePence, isWageLike, groupRuns, checkRuns, pickWarnings, loadCheck,
} from '../mongoose/services/payrollBankCheckService.js';

// Made-up people and figures throughout.
const DAY = 86400000;
const entry = (o = {}) => ({
  TaxYear: 2026, PayPeriod: 'Weekly', Period: 30, Ordinal: 1, IsClosed: true,
  StartDate: new Date('2026-10-22T00:00:00Z'), EndDate: new Date('2026-10-28T00:00:00Z'),
  PaymentDate: new Date('2026-10-30T00:00:00Z'),
  PayrollCode: 'P1', EmployeeName: 'Alex Example',
  Totals: { NetPay: 500, EmployeePension: 20, TakeHomePay: 480 }, ...o,
});
const line = (o = {}) => ({
  AccountId: 1, Id: 100, Date: new Date('2026-10-30T00:00:00Z'),
  EntityName: 'banktransaction', Type: 'AE BE wages', Comment: '', PaidOut: 480, PaidIn: 0, ...o,
});
/** The default entry moved on by whole weeks, as its own pay run. */
const week = (n, o = {}) => entry({
  Period: 30 + n,
  StartDate: new Date(Date.parse('2026-10-22T00:00:00Z') + n * 7 * DAY),
  EndDate: new Date(Date.parse('2026-10-28T00:00:00Z') + n * 7 * DAY),
  PaymentDate: new Date(Date.parse('2026-10-30T00:00:00Z') + n * 7 * DAY),
  ...o,
});
const p2 = (o = {}) => entry({ PayrollCode: 'P2', EmployeeName: 'Blake Example', Totals: { NetPay: 310.10, EmployeePension: 10, TakeHomePay: 300.10 }, ...o });

describe('payrollBankCheck: expected wage line', () => {
  it('takes take-home pay in pence', () => {
    assert.equal(takeHomePence(entry()), 48000);
  });

  it('falls back to net less employee pension when there is no take-home pay', () => {
    assert.equal(takeHomePence(entry({ Totals: { NetPay: 500, EmployeePension: 20 } })), 48000);
  });

  it('keeps a take-home pay of zero as zero', () => {
    assert.equal(takeHomePence(entry({ Totals: { NetPay: 500, EmployeePension: 20, TakeHomePay: 0 } })), 0);
  });

  it('knows a wage line by the word in its type or comment', () => {
    assert.equal(isWageLike({ Type: 'AB wages' }), true);
    assert.equal(isWageLike({ Type: '', Comment: 'Wages Control Net Pay' }), true);
    assert.equal(isWageLike({ Type: 'Loan' }), false);
    assert.equal(isWageLike({ Type: null, Comment: null }), false);
  });

  it('groups the entries of one period into one run with the expected amount', () => {
    const runs = groupRuns([entry(), p2()]);
    assert.equal(runs.length, 1);
    const [run] = runs;
    assert.equal(run.expectedPence, 78010);
    assert.equal(run.people.length, 2);
    assert.deepEqual(run.people[1], { name: 'Blake Example', payrollCode: 'P2', takeHomePence: 30010 });
    assert.equal(run.payDay, '2026-10-30');
    assert.equal(run.payDateKnown, true);
    assert.equal(run.closed, true);
    assert.equal(run.key, '2026-Weekly-30-1');
  });

  it('treats a missing ordinal as the first run of the period', () => {
    assert.equal(groupRuns([entry({ Ordinal: null }), p2()]).length, 1);
  });

  it('is open while any entry is open', () => {
    assert.equal(groupRuns([entry(), p2({ IsClosed: false })])[0].closed, false);
  });

  it('uses the end date plus two days when there is no payment date', () => {
    const [run] = groupRuns([entry({ PaymentDate: null })]);
    assert.equal(run.payDay, '2026-10-30');
    assert.equal(run.payDateKnown, false);
  });

  it('returns runs oldest pay day first', () => {
    assert.deepEqual(groupRuns([week(2), week(0), week(1)]).map((r) => r.Period), [30, 31, 32]);
  });
});


const T = new Date('2026-12-11T12:00:00Z');
const check = (entries, lines, today = T) => checkRuns({ entries, lines, today });
const at = (day) => new Date(`${day}T00:00:00Z`);
const TRANSFER = { Type: 'Transfer', Comment: '' };

describe('payrollBankCheck: settling runs against bank lines', () => {
  it('finds the exact line on the pay day', () => {
    const [r] = check([entry()], [line()]);
    assert.equal(r.result, 'found');
    assert.deepEqual(r.lines, [{ accountId: 1, id: 100, day: '2026-10-30', paidOutPence: 48000, text: 'AE BE wages' }]);
    assert.equal(r.differencePence, null);
    assert.equal(r.daysSincePay, 42);
    assert.equal(r.warns, false);
  });

  it('finds an exact line a day early or a few days late, but not eight days late', () => {
    assert.equal(check([entry()], [line({ Date: at('2026-10-29') })])[0].result, 'found');
    assert.equal(check([entry()], [line({ Date: at('2026-11-04') })])[0].result, 'found');
    assert.equal(check([entry()], [line({ Date: at('2026-11-07') })])[0].result, 'missing');
  });

  it('counts an exact line whatever its text says', () => {
    assert.equal(check([entry()], [line(TRANSFER)])[0].result, 'found');
  });

  it('gives two equal weeks a line each, newest run first', () => {
    const out = check([week(0), week(1)], [line(), line({ Id: 101, Date: at('2026-11-06') })]);
    assert.deepEqual(out.map((r) => [r.Period, r.result, r.lines[0].id]), [[31, 'found', 101], [30, 'found', 100]]);
  });

  it('never lends the second week\'s line to an equal first week', () => {
    const out = check([week(0), week(1)], [line({ Id: 101, Date: at('2026-11-06') })]);
    assert.deepEqual(out.map((r) => [r.Period, r.result]), [[31, 'found'], [30, 'missing']]);
  });

  it('does not judge a week with no line against the next week\'s line', () => {
    const out = check([week(0), week(1)], [line({ Id: 101, Date: at('2026-11-06'), PaidOut: 450 })]);
    assert.deepEqual(out.map((r) => [r.Period, r.result]), [[31, 'different'], [30, 'missing']]);
  });

  it('finds a total split across two wage lines', () => {
    const [r] = check([entry(), p2()], [line(), line({ Id: 101, PaidOut: 300.10 })]);
    assert.equal(r.result, 'found-split');
    assert.deepEqual(r.lines.map((l) => l.id).sort(), [100, 101]);
  });

  it('finds the weekly line plus a later top-up of exactly one person\'s pay', () => {
    const [r] = check([entry(), p2()], [line(), line({ Id: 101, PaidOut: 300.10, Date: at('2026-11-16'), ...TRANSFER })]);
    assert.equal(r.result, 'found-split');
    assert.equal(r.lines.length, 2);
  });

  it('does not count a top-up more than 30 days late', () => {
    const [r] = check([entry(), p2()], [line(), line({ Id: 101, PaidOut: 300.10, Date: at('2026-11-30'), ...TRANSFER })]);
    assert.equal(r.result, 'different');
    assert.equal(r.shortBy, 'Blake Example');
  });

  it('never settles a run on a lone non-wage line', () => {
    const [r] = check([entry(), p2()], [line({ PaidOut: 300.10, ...TRANSFER })]);
    assert.equal(r.result, 'missing');
  });

  it('says how much a different line is short by', () => {
    const [r] = check([entry(), p2()], [line({ PaidOut: 680.10 })]);
    assert.equal(r.result, 'different');
    assert.equal(r.differencePence, 10000);
    assert.equal(r.shortBy, null);
    assert.deepEqual(r.lines.map((l) => l.id), [100]);
  });

  it('names the person when the line is short by exactly their pay', () => {
    const [r] = check([entry(), p2()], [line()]);
    assert.equal(r.differencePence, 30010);
    assert.equal(r.shortBy, 'Blake Example');
  });

  it('names nobody when two people are paid the missing amount', () => {
    const p3 = entry({ PayrollCode: 'P3', EmployeeName: 'Casey Example' });
    const [r] = check([entry(), p2(), p3], [line({ PaidOut: 780.10 })]);
    assert.equal(r.differencePence, 48000);
    assert.equal(r.shortBy, null);
  });

  it('reports a line over the total as a negative difference', () => {
    const [r] = check([entry()], [line({ PaidOut: 500 })]);
    assert.equal(r.differencePence, -2000);
    assert.equal(r.shortBy, null);
  });

  it('is missing when there are no lines', () => {
    assert.equal(check([entry()], [])[0].result, 'missing');
  });

  it('warns about a missing line only after three days', () => {
    assert.equal(check([entry()], [], new Date('2026-11-01T12:00:00Z'))[0].warns, false);
    assert.equal(check([entry()], [], new Date('2026-11-02T12:00:00Z'))[0].warns, false);
    assert.equal(check([entry()], [], new Date('2026-11-03T12:00:00Z'))[0].warns, true);
  });

  it('is not due on or before the pay day', () => {
    for (const today of ['2026-10-30T09:00:00Z', '2026-10-20T09:00:00Z']) {
      const [r] = check([entry()], [], new Date(today));
      assert.equal(r.result, 'not-due');
      assert.equal(r.warns, false);
    }
  });

  it('never counts a deleted line, a paid-in line or a document line', () => {
    const lines = [
      line({ deletedAt: new Date() }),
      line({ Id: 101, PaidOut: 0, PaidIn: 480 }),
      line({ Id: 102, EntityName: 'purchase' }),
    ];
    assert.equal(check([entry()], lines)[0].result, 'missing');
  });

  it('copes with a line that has no type or comment', () => {
    assert.equal(check([entry()], [line({ Type: null, Comment: null, PaidOut: 450 })])[0].result, 'missing');
  });

  it('checks a run with no payment date against its end date plus two days', () => {
    const [r] = check([entry({ PaymentDate: null })], [line()]);
    assert.equal(r.result, 'found');
    assert.equal(r.payDateKnown, false);
  });

  it('gives no result for an open run or a run that expects nothing', () => {
    const nothing = week(1, { Totals: { NetPay: 0, EmployeePension: 0, TakeHomePay: 0 } });
    assert.deepEqual(check([entry({ IsClosed: false }), nothing], [line()]), []);
  });

  it('picks warnings from the last 90 days only', () => {
    const recent = check([entry(), week(1)], [line()], new Date('2026-11-16T12:00:00Z'));
    assert.deepEqual(pickWarnings(recent).map((r) => r.Period), [31]);
    const old = check([entry()], [], new Date('2027-01-28T12:00:00Z'));
    assert.equal(old[0].daysSincePay, 90);
    assert.equal(pickWarnings(old).length, 1);
    const older = check([entry()], [], new Date('2027-01-29T12:00:00Z'));
    assert.equal(older[0].warns, true);
    assert.deepEqual(pickWarnings(older), []);
  });
});

/** A model whose find() records its filter and returns fixed rows. */
function fakeModel(rows, seen) {
  return { find: (filter) => { seen.push(filter); const chain = { select: () => chain, lean: async () => rows }; return chain; } };
}
function fakeDb({ entries = [], lines = [] } = {}) {
  const seen = { entries: [], lines: [] };
  return {
    seen,
    STAFFOLOGY: { payrollpayrunentry: fakeModel(entries, seen.entries) },
    REST: { bankTransaction: fakeModel(lines, seen.lines) },
  };
}

describe('payrollBankCheck: loading', () => {
  it('is null when the Staffology copy or the bank lines are not connected', async () => {
    const db = fakeDb();
    assert.equal(await loadCheck({ taxYear: 2026, now: T, db: { REST: db.REST } }), null);
    assert.equal(await loadCheck({ taxYear: 2026, now: T, db: { STAFFOLOGY: db.STAFFOLOGY, REST: {} } }), null);
  });

  it('returns the results by run key, with the warnings', async () => {
    const db = fakeDb({ entries: [week(0), week(1)], lines: [line()] });
    const out = await loadCheck({ taxYear: 2026, now: new Date('2026-11-16T12:00:00Z'), db });
    assert.equal(out.byKey['2026-Weekly-30-1'].result, 'found');
    assert.equal(out.results.length, 2);
    assert.deepEqual(out.warnings.map((r) => r.key), ['2026-Weekly-31-1']);
  });

  it('only reads live, plain, paid-out bank lines around the pay days', async () => {
    const db = fakeDb({ entries: [entry()], lines: [] });
    await loadCheck({ taxYear: 2026, now: T, db });
    const [filter] = db.seen.lines;
    assert.equal(filter.deletedAt, null);
    assert.equal(filter.EntityName, 'banktransaction');
    assert.deepEqual(filter.PaidOut, { $gt: 0 });
    assert.ok(filter.Date.$gte <= new Date('2026-10-27T00:00:00Z'));
    assert.ok(filter.Date.$lte >= new Date('2026-11-29T23:59:59Z'));
  });

  it('settles the end of one tax year together with the start of the next', async () => {
    const lastOfOld = entry({ TaxYear: 2026, Period: 52, PaymentDate: new Date('2027-04-02T00:00:00Z'), EndDate: new Date('2027-03-31T00:00:00Z') });
    const firstOfNew = entry({ TaxYear: 2027, Period: 1, PaymentDate: new Date('2027-04-09T00:00:00Z'), EndDate: new Date('2027-04-07T00:00:00Z') });
    const db = fakeDb({
      entries: [lastOfOld, firstOfNew],
      lines: [line({ Id: 201, Date: at('2027-04-02') }), line({ Id: 202, Date: at('2027-04-09') })],
    });
    const out = await loadCheck({ taxYear: 2027, now: new Date('2027-04-20T12:00:00Z'), db });
    const [filter] = db.seen.entries;
    assert.equal(filter.$or[0].TaxYear, 2027);
    assert.ok(filter.$or[1].PaymentDate.$gte < new Date('2027-01-21T00:00:00Z'));
    assert.deepEqual(out.results.map((r) => [r.TaxYear, r.result, r.lines[0].id]), [[2027, 'found', 202], [2026, 'found', 201]]);
  });

  it('reads the runs paid just either side of an older tax year, so a neighbour\'s line is not lent to it', async () => {
    const db = fakeDb({ entries: [entry()], lines: [] });
    await loadCheck({ taxYear: 2025, now: T, db });
    const ranges = db.seen.entries[0].$or.map((c) => c.PaymentDate).filter((r) => r && r.$lte);
    const covers = (day) => ranges.some((r) => r.$gte <= at(day) && r.$lte >= at(day));
    assert.ok(covers('2026-04-10'), 'first run of the next tax year');
    assert.ok(covers('2025-04-04'), 'last run of the tax year before');
    assert.ok(!covers('2026-05-01') && !covers('2025-03-01'));
  });

  it('does not read the bank when there are no pay entries', async () => {
    const db = fakeDb();
    assert.deepEqual(await loadCheck({ taxYear: 2026, now: T, db }), { results: [], byKey: {}, warnings: [] });
    assert.equal(db.seen.lines.length, 0);
  });
});
