import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  takeHomePence, isWageLike, groupRuns,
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

