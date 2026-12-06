import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import moment from 'moment-timezone';
import __taxService from '../services/taxService.js';
const {
  getCurrentTaxYear,
  getTaxYearStartEnd,
  getCurrentMonthlyReturn,
  calculateTaxYearAndMonth,
} = __taxService;

// ── getCurrentTaxYear ────────────────────────────────────────────────────────

describe('getCurrentTaxYear', () => {
  it('returns a number', () => {
    const year = getCurrentTaxYear();
    assert.equal(typeof year, 'number');
  });

  it('returns the correct tax year for today', () => {
    const today = moment.tz('Europe/London');
    const cutoff = moment.tz({ year: today.year(), month: 3, day: 6 }, 'Europe/London');
    const expected = today.isBefore(cutoff) ? today.year() - 1 : today.year();
    assert.equal(getCurrentTaxYear(), expected);
  });
});

// ── getTaxYearStartEnd ───────────────────────────────────────────────────────

describe('getTaxYearStartEnd', () => {
  it('tax year 2025 starts on 6 April 2025', () => {
    const { start } = getTaxYearStartEnd(2025);
    const m = moment(start).tz('Europe/London');
    assert.equal(m.month(), 3); // April = 3
    assert.equal(m.date(), 6);
    assert.equal(m.year(), 2025);
  });

  it('tax year 2025 ends on 5 April 2026', () => {
    const { end } = getTaxYearStartEnd(2025);
    const m = moment(end).tz('Europe/London');
    assert.equal(m.month(), 3);
    assert.equal(m.date(), 5);
    assert.equal(m.year(), 2026);
  });

  it('tax year 2024 starts on 6 April 2024', () => {
    const { start } = getTaxYearStartEnd(2024);
    const m = moment(start).tz('Europe/London');
    assert.equal(m.date(), 6);
    assert.equal(m.month(), 3);
    assert.equal(m.year(), 2024);
  });

  it('start and end span exactly 364 or 365 days', () => {
    const { start, end } = getTaxYearStartEnd(2025);
    const days = moment(end).diff(moment(start), 'days');
    assert.ok(days === 364 || days === 365, `Expected 364 or 365 days, got ${days}`);
  });
});

// ── calculateTaxYearAndMonth ─────────────────────────────────────────────────

describe('calculateTaxYearAndMonth', () => {
  it('6 April 2025 is tax year 2025, month 1', () => {
    const r = calculateTaxYearAndMonth('2025-04-06');
    assert.equal(r.taxYear, 2025);
    assert.equal(r.taxMonth, 1);
  });

  it('5 April 2025 is tax year 2024, month 12', () => {
    const r = calculateTaxYearAndMonth('2025-04-05');
    assert.equal(r.taxYear, 2024);
    assert.equal(r.taxMonth, 12);
  });

  it('1 January 2026 is tax year 2025, month 9', () => {
    // Apr6=1, May6=2, Jun6=3, Jul6=4, Aug6=5, Sep6=6, Oct6=7, Nov6=8, Dec6=9
    // Jan 1 is before the 6th so still in month 9 (Dec 6 – Jan 5)
    const r = calculateTaxYearAndMonth('2026-01-01');
    assert.equal(r.taxYear, 2025);
    assert.equal(r.taxMonth, 9);
  });

  it('6 July 2025 is tax year 2025, month 4', () => {
    // Apr=1, May=2, Jun=3, Jul=4
    const r = calculateTaxYearAndMonth('2025-07-06');
    assert.equal(r.taxYear, 2025);
    assert.equal(r.taxMonth, 4);
  });

  it('March 2026 is tax year 2025, month 12', () => {
    const r = calculateTaxYearAndMonth('2026-03-25');
    assert.equal(r.taxYear, 2025);
    assert.equal(r.taxMonth, 12);
  });

  it('returns null for falsy input', () => {
    const r = calculateTaxYearAndMonth(null);
    assert.equal(r.taxYear, null);
    assert.equal(r.taxMonth, null);
  });

  it('returns null for undefined input', () => {
    const r = calculateTaxYearAndMonth(undefined);
    assert.equal(r.taxYear, null);
    assert.equal(r.taxMonth, null);
  });

  it('returns null for empty string', () => {
    const r = calculateTaxYearAndMonth('');
    assert.equal(r.taxYear, null);
    assert.equal(r.taxMonth, null);
  });
});

// ── getCurrentMonthlyReturn ──────────────────────────────────────────────────

describe('getCurrentMonthlyReturn', () => {
  it('month 1 of tax year 2025 starts on 6 April 2025', () => {
    const r = getCurrentMonthlyReturn(2025, 1);
    const start = moment(r.periodStart).tz('Europe/London');
    assert.equal(start.month(), 3);
    assert.equal(start.date(), 6);
    assert.equal(start.year(), 2025);
  });

  it('month 1 ends on 5 May 2025', () => {
    const r = getCurrentMonthlyReturn(2025, 1);
    const end = moment(r.periodEnd).tz('Europe/London');
    assert.equal(end.month(), 4); // May
    assert.equal(end.date(), 5);
  });

  it('month 12 starts on 6 March and ends on 5 April', () => {
    const r = getCurrentMonthlyReturn(2025, 12);
    const start = moment(r.periodStart).tz('Europe/London');
    const end = moment(r.periodEnd).tz('Europe/London');
    assert.equal(start.month(), 2); // March
    assert.equal(start.date(), 6);
    assert.equal(end.month(), 3); // April
    assert.equal(end.date(), 5);
  });

  it('submission deadline is the 19th, the HMRC CIS return deadline', () => {
    const r = getCurrentMonthlyReturn(2025, 1);
    const end = moment(r.periodEnd).tz('Europe/London').startOf('day');
    const deadline = moment(r.submissionDeadline).tz('Europe/London').startOf('day');
    assert.equal(deadline.diff(end, 'days'), 14);
    assert.equal(deadline.format('YYYY-MM-DD'), '2025-05-19');
  });

  it('submission open date is 2 days after period end', () => {
    const r = getCurrentMonthlyReturn(2025, 1);
    const end = moment(r.periodEnd).tz('Europe/London').startOf('day');
    const open = moment(r.submissionOpenDate).tz('Europe/London').startOf('day');
    assert.equal(open.diff(end, 'days'), 2);
  });

  it('HMRC update date is 11 days after period end', () => {
    const r = getCurrentMonthlyReturn(2025, 1);
    const end = moment(r.periodEnd).tz('Europe/London').startOf('day');
    const hmrc = moment(r.hmrcUpdateDate).tz('Europe/London').startOf('day');
    assert.equal(hmrc.diff(end, 'days'), 11);
  });

  it('includes display format strings', () => {
    const r = getCurrentMonthlyReturn(2025, 1);
    assert.ok(r.periodStartDisplay.includes('April'));
    assert.ok(r.periodEndDisplay.includes('May'));
  });

  it('includes DST flags', () => {
    const r = getCurrentMonthlyReturn(2025, 1);
    assert.equal(typeof r.isDST, 'boolean');
    assert.equal(typeof r.isEndDST, 'boolean');
  });

  it('days-until fields are numbers', () => {
    const r = getCurrentMonthlyReturn(2025, 1);
    assert.equal(typeof r.submissionDeadlineInDays, 'number');
    assert.equal(typeof r.submissionOpenDateInDays, 'number');
    assert.equal(typeof r.hmrcUpdateDateInDays, 'number');
  });

  it('month 6 (September) starts on 6 September', () => {
    // Month 6: Apr(1) May(2) Jun(3) Jul(4) Aug(5) Sep(6)
    const r = getCurrentMonthlyReturn(2025, 6);
    const start = moment(r.periodStart).tz('Europe/London');
    assert.equal(start.month(), 8); // September = 8
    assert.equal(start.date(), 6);
  });
});

// ── BST/GMT boundary characterization ────────────────────────────────────────
// KashFlow stores dates as the UTC equivalent of London midnight. These pin
// the exact UTC instants the period boundaries must produce so boundary-day
// records are never dropped (see the comment in getCurrentMonthlyReturn).

describe('getCurrentMonthlyReturn — exact UTC instants across DST', () => {
  it('BST period start: month 5 of 2025 starts at 2025-08-05T23:00:00Z (6 Aug midnight BST)', () => {
    const r = getCurrentMonthlyReturn(2025, 5); // Aug 6 – Sep 5
    assert.equal(r.periodStart.toISOString(), '2025-08-05T23:00:00.000Z');
  });

  it('BST period end: month 5 of 2025 ends at 2025-09-05T22:59:59.999Z — catching KashFlow "5 Sep" = 2025-09-04T23:00:00Z', () => {
    const r = getCurrentMonthlyReturn(2025, 5);
    assert.equal(r.periodEnd.toISOString(), '2025-09-05T22:59:59.999Z');
    const kashflowBoundary = new Date('2025-09-04T23:00:00.000Z'); // 5 Sep midnight BST
    assert.ok(kashflowBoundary <= r.periodEnd, 'BST boundary-day record must fall inside the period');
    assert.ok(kashflowBoundary >= r.periodStart);
  });

  it('GMT period end: month 9 of 2025 ends at 2026-01-05T23:59:59.999Z — catching KashFlow "5 Jan" = 2026-01-05T00:00:00Z', () => {
    const r = getCurrentMonthlyReturn(2025, 9); // Dec 6 – Jan 5
    assert.equal(r.periodEnd.toISOString(), '2026-01-05T23:59:59.999Z');
    const kashflowBoundary = new Date('2026-01-05T00:00:00.000Z'); // 5 Jan midnight GMT
    assert.ok(kashflowBoundary <= r.periodEnd, 'GMT boundary-day record must fall inside the period');
  });

  it('GMT period start: month 9 of 2025 starts at 2025-12-06T00:00:00Z (6 Dec midnight GMT)', () => {
    const r = getCurrentMonthlyReturn(2025, 9);
    assert.equal(r.periodStart.toISOString(), '2025-12-06T00:00:00.000Z');
  });

  it('period spanning the October clock change (month 7: Oct 6 – Nov 5) has BST start and GMT end', () => {
    const r = getCurrentMonthlyReturn(2025, 7);
    assert.equal(r.periodStart.toISOString(), '2025-10-05T23:00:00.000Z'); // 6 Oct midnight BST
    assert.equal(r.periodEnd.toISOString(),   '2025-11-05T23:59:59.999Z'); // 5 Nov end-of-day GMT
    assert.equal(r.isDST, true);
    assert.equal(r.isEndDST, false);
  });

  it('period spanning the March clock change (month 12: Mar 6 – Apr 5) has GMT start and BST end', () => {
    const r = getCurrentMonthlyReturn(2025, 12);
    assert.equal(r.periodStart.toISOString(), '2026-03-06T00:00:00.000Z'); // 6 Mar midnight GMT
    assert.equal(r.periodEnd.toISOString(),   '2026-04-05T22:59:59.999Z'); // 5 Apr end-of-day BST
    assert.equal(r.isDST, false);
    assert.equal(r.isEndDST, true);
  });

  it('tax year start instant respects BST: 2025 tax year starts 2025-04-05T23:00:00Z', () => {
    const { start, end } = getTaxYearStartEnd(2025);
    assert.equal(start.toISOString(), '2025-04-05T23:00:00.000Z'); // 6 Apr midnight BST
    assert.equal(end.toISOString(),   '2026-04-04T23:00:00.000Z'); // 5 Apr midnight BST
  });
});

describe('calculateTaxYearAndMonth — UTC-instant inputs at boundaries', () => {
  it('KashFlow "5 Sep 2025" (2025-09-04T23:00:00Z) is tax month 5', () => {
    const r = calculateTaxYearAndMonth('2025-09-04T23:00:00.000Z');
    assert.equal(r.taxYear, 2025);
    assert.equal(r.taxMonth, 5);
  });

  it('KashFlow "6 Sep 2025" (2025-09-05T23:00:00Z) is tax month 6', () => {
    const r = calculateTaxYearAndMonth('2025-09-05T23:00:00.000Z');
    assert.equal(r.taxYear, 2025);
    assert.equal(r.taxMonth, 6);
  });

  it('KashFlow "5 Jan 2026" (2026-01-05T00:00:00Z) is tax month 9', () => {
    const r = calculateTaxYearAndMonth('2026-01-05T00:00:00.000Z');
    assert.equal(r.taxYear, 2025);
    assert.equal(r.taxMonth, 9);
  });

  it('Date object input works the same as ISO string', () => {
    const r = calculateTaxYearAndMonth(new Date('2025-09-04T23:00:00.000Z'));
    assert.equal(r.taxYear, 2025);
    assert.equal(r.taxMonth, 5);
  });
});
