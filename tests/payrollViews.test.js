import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ejs from 'ejs';

import { fmtMoney, fmtDate, fmtDay, taxYearLabel } from '../mongoose/controllers/staffologyPayrollController.js';
import { periodKey } from '../mongoose/services/payrollProviderService.js';

/**
 * Renders the Staffology-mode payroll pages that carry the bank check
 * (payrollBankCheckService) with the controller's real helpers. Made-up
 * people and figures.
 */
const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const VIEWS = path.join(ROOT, 'mongoose/views/tailwindcss/payroll');
const helpers = { fmtMoney, fmtDate, fmtDay, taxYearLabel, periodKey };
const render = (view, locals) => ejs.renderFile(path.join(VIEWS, `${view}.ejs`), { title: 'Payroll', ...helpers, ...locals }, { async: false });

const totals = { Gross: 1000, Tax: 100, EmployeeNi: 50, EmployerNi: 60, EmployeePension: 20, EmployerPension: 30, NetPay: 830, TakeHomePay: 810, TotalCost: 1090 };
const run = (Period, o = {}) => ({
  TaxYear: 2026, PayPeriod: 'Weekly', Period, Ordinal: 1,
  StartDate: new Date('2026-10-22T00:00:00Z'), EndDate: new Date('2026-10-28T00:00:00Z'), PaymentDate: new Date('2026-10-30T00:00:00Z'),
  people: 2, closed: true, totals, ...o,
});
const bankLine = (id, day = '2026-10-30') => ({ accountId: 1, id, day, paidOutPence: 48000, text: 'AE BE wages' });
const result = (o = {}) => ({ result: 'found', lines: [bankLine(100)], differencePence: null, shortBy: null, warns: false, payDateKnown: true, expectedPence: 81000, ...o });

const RUNS = [run(30), run(31), run(32), run(33), run(34), run(35), run(36), run(37), run(38), run(39, { closed: false })];
const byKey = {
  '2026-Weekly-30-1': result(),
  '2026-Weekly-31-1': result({ result: 'found-split', lines: [bankLine(101), bankLine(102, '2026-11-16')] }),
  '2026-Weekly-32-1': result({ result: 'different', lines: [bankLine(103)], differencePence: 30010, shortBy: 'Blake Example', warns: true }),
  '2026-Weekly-33-1': result({ result: 'different', lines: [bankLine(104)], differencePence: 10000, warns: true }),
  '2026-Weekly-34-1': result({ result: 'different', lines: [bankLine(105)], differencePence: -2000, warns: true }),
  '2026-Weekly-35-1': result({ result: 'missing', lines: [], warns: true }),
  '2026-Weekly-36-1': result({ result: 'missing', lines: [], warns: false }),
  '2026-Weekly-37-1': result({ result: 'found', lines: [bankLine(106)], payDateKnown: false }),
  '2026-Weekly-38-1': result({ result: 'not-due', lines: [] }),
};
const runsLocals = (o = {}) => ({ years: [2026], taxYear: 2026, runs: RUNS, bankByKey: byKey, canOpenBank: true, ...o });
/** The table cell(s) of one run's row: everything from its period link to the end of the row. */
const row = (html, period) => html.split(`Weekly ${period}<`)[1].split('</tr>')[0];

describe('pay runs page: bank line column', () => {
  it('renders as it does today when the check is unavailable', async () => {
    const html = await render('staffologyRuns', runsLocals({ bankByKey: null }));
    assert.ok(!html.includes('Bank line'));
    assert.ok(html.includes('Weekly 30'));
  });

  it('links a found line', async () => {
    const html = await render('staffologyRuns', runsLocals());
    assert.ok(html.includes('Bank line'));
    assert.match(row(html, 30), /href="\/bank\/lines\/1\/100"[^>]*>Found, 30 Oct</);
  });

  it('links each line of a run found in parts', async () => {
    const cell = row(await render('staffologyRuns', runsLocals()), 31);
    assert.ok(cell.includes('Found in parts'));
    assert.ok(cell.includes('href="/bank/lines/1/101"') && cell.includes('href="/bank/lines/1/102"'));
    assert.ok(cell.includes('16 Nov'));
  });

  it('says how much a different line is short or over, and whose pay it is', async () => {
    const html = await render('staffologyRuns', runsLocals());
    assert.ok(row(html, 32).includes('£300.10 short'));
    assert.ok(row(html, 32).includes('Blake Example&#39;s pay'));
    assert.ok(row(html, 32).includes('href="/bank/lines/1/103"'));
    assert.ok(row(html, 33).includes('£100.00 short') && !row(html, 33).includes('pay)'));
    assert.ok(row(html, 34).includes('£20.00 over'));
  });

  it('marks a missing line as a warning only once it warns', async () => {
    const html = await render('staffologyRuns', runsLocals());
    assert.match(row(html, 35), /bg-amber-100[^>]*>Not in KashFlow</);
    assert.ok(row(html, 36).includes('Not entered yet') && !row(html, 36).includes('amber'));
  });

  it('says when the payment date is not known', async () => {
    const html = await render('staffologyRuns', runsLocals());
    assert.ok(row(html, 37).includes('payment date not known'));
    assert.ok(!row(html, 30).includes('payment date not known'));
  });

  it('shows a dash for an open run and a run that is not due', async () => {
    const html = await render('staffologyRuns', runsLocals());
    for (const period of [38, 39]) {
      const cell = row(html, period).split('<td').pop();
      assert.ok(cell.includes('—') && !/Found|KashFlow|entered/.test(cell), `period ${period}`);
    }
  });

  it('shows the result without bank links to someone who cannot open the bank', async () => {
    const html = await render('staffologyRuns', runsLocals({ canOpenBank: false }));
    assert.ok(html.includes('Found, 30 Oct') && html.includes('£300.10 short'));
    assert.ok(!html.includes('/bank/lines/'));
  });

  it('contains no inline script, style or event handler', async () => {
    const html = await render('staffologyRuns', runsLocals());
    assert.ok(!/<script|<style|\sstyle=|\son[a-z]+\s*=/i.test(html));
  });
});

describe('payroll dashboard: wage lines warning', () => {
  const dash = (bankWarnings) => render('staffologyDashboard', {
    years: [2026], taxYear: 2026, FLAGS: {}, breakdown: null, bankWarnings,
    summary: { taxYear: 2026, runs: [], totals, latest: null, unlinked: 0 },
  });

  it('counts the pay runs that warn and links to the pay runs page', async () => {
    const html = await dash([result({ result: 'missing' }), result({ result: 'different' })]);
    assert.match(html, /2 pay runs have no matching wage line in KashFlow/);
    assert.match(html, /href="\/payroll\/runs"[^>]*>See pay runs</);
  });

  it('uses the singular for one', async () => {
    assert.match(await dash([result({ result: 'missing' })]), /1 pay run has no matching wage line in KashFlow/);
  });

  it('says nothing when there are none', async () => {
    assert.ok(!(await dash([])).includes('wage line'));
    assert.ok(!(await dash(undefined)).includes('wage line'));
  });
});
