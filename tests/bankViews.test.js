import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import ejs from 'ejs';

/**
 * Renders every bank view twice — once with full data, once with the bare
 * minimum — mirroring tests/readViews.test.js. Catches template syntax errors
 * and unguarded property access with no browser and no database.
 *
 * Also asserts the CSP rules from docs/UI-GUIDELINES.md, because Helmet
 * enforces them at runtime and a stray <script> would only surface as a
 * silently broken page in production.
 */

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const VIEWS = path.join(ROOT, 'mongoose/views/tailwindcss/bank');

/*
 * Locals that layout.ejs normally supplies via res.locals.
 *
 * These are the REAL implementations, not stand-ins. A stub that ignored the
 * second argument let `slimDateTime(date, true)` through every test and then
 * 500'd in production on the first page with a non-null date: the real
 * signature is (dateString, options = [], timezone), and it calls
 * options.includes(...), which a boolean does not have. Faking a helper hides
 * exactly the mismatch these tests exist to catch.
 */
import dateService from '../services/dateService.js';
import currencyService from '../services/currencyService.js';

const baseLocals = {
  title: 'Bank',
  csrfToken: 'test-csrf-token',
  user: { role: 'admin', name: 'Test Admin' },
  slimDateTime: dateService.slimDateTime,
  fmtDate: dateService.fmtDate,
  formatCurrency: currencyService.formatCurrency,
};

const render = (view, locals) => ejs.renderFile(
  path.join(VIEWS, `${view}.ejs`),
  { ...baseLocals, ...locals },
  { async: false },
);

/* ── fixtures ─────────────────────────────────────────────────────── */

const fullMatch = {
  uuid: 'm-1',
  status: 'suggested',
  integrity: 'ok',
  matchType: 'document',
  confidence: 100,
  reasons: ['KashFlow links this line to purchase 35'],
  documents: [
    { kind: 'purchase', kfId: 900, kfNumber: 35, docKey: 'purchase:900', allocatedAmount: 16.46, docGross: 16.46, partyName: 'Screwfix' },
  ],
  totals: { bankTotal: -16.46, documentTotal: 16.46, variance: 0 },
  reviewedByName: 'Test Admin',
  reviewedAt: new Date(),
  createdAt: new Date(),
};

const fullLine = {
  Id: 47766903, AccountId: 611594, Date: new Date(), EntityName: 'purchase',
  ResourceNumber: 35, PaidIn: 0, PaidOut: 16.46, Comment: 'Purchase - SCRE01',
  Type: 'Purchase', SupplierName: 'Screwfix', Reconciled: false, amount: -16.46,
};

const account = {
  accountId: 611594, accountName: 'Heron Constructive Solutions LTD', known: true,
  isArchived: false, transactionCount: 7908, confirmedCount: 438,
  outstandingCount: 7470, progress: 6, oldest: new Date(), newest: new Date(),
};

/* Full and minimal locals for each view. */
const CASES = {
  index: {
    full: {
      accounts: [account, { ...account, accountId: 999, accountName: 'Unknown account', known: false, isArchived: true }],
      totals: { transactions: 13429, confirmed: 438, suggested: 120, rejected: 3, outstanding: 12991, drifted: 2, progress: 3 },
      recentSignOffs: [{ uuid: 's-1', accountId: 611594, accountName: 'Main', periodStart: new Date(), periodEnd: new Date(), status: 'signed', signedByName: 'A', signedAt: new Date(), variance: 0 }],      pullLive: { last: { at: new Date('2026-12-11T12:00:00Z'), by: 'Test Admin', fetched: 3, created: 1 } },
      // Closed pay runs whose wage line is missing or different (payrollBankCheckService); made-up figures
      payrollLines: [
        { key: '2026-Weekly-30-1', PayPeriod: 'Weekly', Period: 30, Ordinal: 1, payDay: '2026-10-30', expectedPence: 123456, result: 'missing', lines: [], differencePence: null },
        { key: '2026-Weekly-31-1', PayPeriod: 'Weekly', Period: 31, Ordinal: 2, payDay: '2026-11-06', expectedPence: 120000, result: 'different', lines: [{ accountId: 1, id: 77, day: '2026-11-06', paidOutPence: 110000 }], differencePence: 10000 },
      ],
    },
    minimal: { accounts: [], totals: {}, recentSignOffs: [] },
  },
  account: {
    full: {
      account, filters: { state: 'outstanding', search: 'screwfix', from: '2025-01-01', to: '2025-12-31', entity: 'purchase', pageSize: 50 },
      rows: [{ ...fullLine, strategy: 'direct', match: fullMatch },
        { ...fullLine, Id: 2, EntityName: 'banktransaction', strategy: 'unlinked', match: null }],
      total: 2, page: 1, pageSize: 50, pageCount: 3,
      pullLive: { last: { at: new Date('2026-12-11T12:00:00Z'), by: 'Test Admin', fetched: 3, created: 1 } },
    },
    minimal: {
      account: { accountId: 1, accountName: 'X', known: false },
      filters: { state: 'all', search: '', from: '', to: '', entity: '', pageSize: 50 },
      rows: [], total: 0, page: 1, pageSize: 50, pageCount: 1,
    },
  },
  match: {
    full: {
      line: fullLine, account,
      resolution: { resolved: true, strategy: 'direct', documents: fullMatch.documents, reasons: ['ok'], problems: ['Bank amount 960.00 differs from purchase gross 1200.00'] },
      matches: [fullMatch, { ...fullMatch, uuid: 'm-0', status: 'rejected', rejectedReason: 'wrong supplier' }],
      current: fullMatch,
    },
    minimal: {
      line: { Id: 1, amount: 0 }, account: null,
      resolution: { resolved: false, strategy: 'unlinked', documents: [], reasons: [], problems: [] },
      matches: [], current: null,
    },
  },
  signoff: {
    full: {
      accounts: [account],
      signOffs: [
        { uuid: 's-1', accountId: 611594, accountName: 'Main', periodStart: new Date(), periodEnd: new Date(), matchedCount: 40, unmatchedCount: 2, variance: -10, status: 'signed', signedByName: 'A', signedAt: new Date() },
        { uuid: 's-2', accountId: 611594, accountName: 'Main', periodStart: new Date(), periodEnd: new Date(), matchedCount: 1, unmatchedCount: 0, variance: 0, status: 'reopened', signedByName: 'A', signedAt: new Date(), reopenedByName: 'B', reopenReason: 'restated' },
      ],
    },
    minimal: { accounts: [], signOffs: [] },
  },
  rules: {
    full: {
      accounts: [account],
      rules: [
        { uuid: 'r-1', name: 'Wages — net pay', priority: 10, enabled: true, seeded: true, autoConfirm: false,
          conditions: { typeEquals: 'Wages Control Net Pay', direction: 'any' },
          action: { matchType: 'no-document', category: 'payroll' },
          stats: { appliedCount: 609, lastAppliedAt: new Date() } },
        { uuid: 'r-2', name: 'BBLS repayment', priority: 20, enabled: false, seeded: false, autoConfirm: true,
          conditions: { commentContains: 'BBLS', accountId: 818695, direction: 'in', amountEquals: 887.37,
            amountMin: 100, amountMax: 1000, typeContains: 'loan' },
          action: { matchType: 'transfer', category: 'loans' },
          stats: { appliedCount: 0, lastAppliedAt: null } },
      ],
    },
    minimal: { accounts: [], rules: [] },
  },
  statements: {
    full: {
      accounts: [account],
      layouts: {
        'paid-in-out': { label: 'Separate Paid In / Paid Out columns' },
        'signed-amount': { label: 'Single signed Amount column' },
      },
      selectedAccountId: 611594,
      imports: [
        { uuid: 'i-1', originalFileName: 'aug.csv', source: 'upload', parserProfile: 'csv', importedByName: 'A',
          accountId: 611594, accountName: 'Main', periodStart: new Date(), periodEnd: new Date(),
          lineCount: 42, duplicateCount: 3, balanceChainOk: true, status: 'parsed' },
        { uuid: 'i-2', originalFileName: 'jul.pdf', source: 'paperless', parserProfile: 'ocr:uk-generic-3col',
          accountId: 611594, accountName: 'Main', periodStart: null, periodEnd: null,
          lineCount: 12, duplicateCount: 0, balanceChainOk: false, status: 'needs-review' },
        { uuid: 'i-3', originalFileName: 'junk.csv', source: 'upload', parserProfile: 'csv',
          accountId: 611594, lineCount: 0, duplicateCount: 0, balanceChainOk: false, status: 'failed' },
      ],
    },
    minimal: { accounts: [], layouts: {}, imports: [], selectedAccountId: null },
  },
  statementReview: {
    full: {
      statementImport: {
        uuid: 'i-1', originalFileName: 'aug.csv', accountId: 611594, accountName: 'Main',
        periodStart: new Date(), periodEnd: new Date(), lineCount: 3, duplicateCount: 1,
        balanceChainOk: false, balanceChainError: 'Running balance breaks at 2026-08-04 "BACS": …',
        parserProfile: 'csv', status: 'needs-review', warnings: ['Row 5: unrecognised date "n/a"'],
      },
      lines: [
        { uuid: 'l-1', date: new Date(), description: 'CARD PAYMENT TO SCREWFIX', amount: -16.46, balance: 983.54, status: 'unmatched', matchedBankTransactionId: null },
        { uuid: 'l-2', date: new Date(), description: 'BACS CREDIT', amount: 250, balance: 1233.54, status: 'matched', matchedBankTransactionId: 47766903 },
        { uuid: 'l-3', date: new Date(), description: 'BANK CHARGE', amount: -3, balance: null, status: 'ignored', matchedBankTransactionId: null },
      ],
    },
    minimal: {
      statementImport: { uuid: 'i-0', accountId: 1, lineCount: 0, duplicateCount: 0, balanceChainOk: true, warnings: [] },
      lines: [],
    },
  },
  exceptions: {
    full: {
      drifted: [{ uuid: 'm-9', documents: fullMatch.documents, driftFlags: ['gross changed'], reviewedByName: 'A', bankLines: [{ bankTransactionId: 1 }] }],
      unresolvable: [{ line: fullLine, problems: ['purchase 35 no longer exists'], resolved: false }],
      staleUnmatched: [fullLine],
      kfDisagreement: { kfOnly: [fullLine], usOnly: [fullLine] },
      threeWayGaps: {
        hasStatements: true,
        covered: [{ accountId: 611594, ranges: [{ start: new Date(), end: new Date() }] }],
        statementOnly: [{ accountId: 611594, line: { uuid: 'l-9', date: new Date(), description: 'UNKNOWN DEBIT', amount: -500 } }],
        bankOnly: [{ accountId: 611594, transaction: { Id: 47766903, Date: new Date(), Comment: 'Purchase - SCRE01', amount: -16.46 } }],
      },
      vanished: [{
        match: { uuid: 'm-8', status: 'confirmed', matchType: 'document', documents: fullMatch.documents },
        lines: [{ bankTransactionId: 47766903, amount: -16.46, deleted: { deletedAt: new Date() } }],
      }],
      staleCutoff: new Date(),
    },
    minimal: {
      drifted: [], unresolvable: [], staleUnmatched: [],
      kfDisagreement: { kfOnly: [], usOnly: [] }, vanished: [],
      threeWayGaps: { hasStatements: false, covered: [], statementOnly: [], bankOnly: [] },
      staleCutoff: new Date(),
    },
  },
};

/* ── tests ────────────────────────────────────────────────────────── */

describe('bank views', () => {
  for (const [view, cases] of Object.entries(CASES)) {
    describe(view, () => {
      it('renders with full data', async () => {
        const html = await render(view, cases.full);
        assert.ok(html.length > 100, 'rendered suspiciously little');
      });

      it('renders with minimal data', async () => {
        // Empty states must not throw on absent arrays or null objects.
        const html = await render(view, cases.minimal);
        assert.ok(html.length > 50);
      });

      it('contains no inline script, style or event handler', async () => {
        // Helmet's CSP blocks all three; a violation only shows up as a
        // silently broken page in production.
        const html = await render(view, cases.full);
        assert.ok(!/<script/i.test(html), 'contains a <script> tag');
        assert.ok(!/<style/i.test(html), 'contains a <style> tag');
        assert.ok(!/\son(click|change|submit|load|input)\s*=/i.test(html), 'contains an inline event handler');
        assert.ok(!/\b(fetch|XMLHttpRequest|axios)\s*\(/.test(html), 'contains a browser network call');
      });

      it('is a fragment, not a full page', async () => {
        const html = await render(view, cases.full);
        // Whole tags only: the page header's <header> and its breadcrumb
        // <nav aria-label="Breadcrumb"> belong in a fragment.
        for (const tag of ['html', 'head', 'body']) {
          assert.ok(!new RegExp(`<${tag}[\\s>]`, 'i').test(html), `contains <${tag}`);
        }
        assert.ok(!/<nav(?![^>]*aria-label="Breadcrumb")[\s>]/i.test(html), 'contains <nav');
      });
    });
  }

  describe('index: payroll lines', () => {
    it('lists the pay runs whose wage line is missing or different', async () => {
      const html = await render('index', CASES.index.full);
      assert.ok(html.includes('Payroll lines'));
      assert.ok(html.includes('1,234.56'), 'expected amount of the missing run');
      assert.ok(html.includes('Not in KashFlow'));
      assert.ok(html.includes('30 Oct'));
      assert.match(html, /href="\/bank\/lines\/1\/77"[^>]*>\s*£100\.00 short/);
      assert.ok(html.includes('Weekly 31 (run 2)'));
      assert.ok(html.includes('href="/payroll/runs"'));
    });

    it('leaves the panel out when there is nothing to show or the person may not see pay', async () => {
      for (const payrollLines of [null, [], undefined]) {
        const html = await render('index', { ...CASES.index.full, payrollLines });
        assert.ok(!html.includes('Payroll lines'));
      }
    });
  });

  describe('pull live from KashFlow', () => {
    it('is a button on the bank overview for all accounts, with when it was last used', async () => {
      const html = await render('index', CASES.index.full);
      assert.match(html, /<form[^>]*method="POST"[^>]*action="\/bank\/pull"/);
      assert.ok(html.includes('Pull live from KashFlow'));
      assert.match(html, /Last pulled live[\s\S]{0,120}by Test Admin/);
    });

    it('is a button on an account page for that account', async () => {
      const html = await render('account', CASES.account.full);
      assert.match(html, /<form[^>]*method="POST"[^>]*action="\/bank\/accounts\/611594\/pull"/);
      assert.ok(html.includes('Pull live from KashFlow'));
    });

    it('shows the button without a note before it has ever been used', async () => {
      for (const view of ['index', 'account']) {
        const html = await render(view, CASES[view].minimal);
        assert.ok(html.includes('Pull live from KashFlow'), view);
        assert.ok(!html.includes('Last pulled live'), view);
      }
    });
  });

  it('includes a CSRF token in every mutating form', async () => {
    for (const [view, cases] of Object.entries(CASES)) {
      const html = await render(view, cases.full);
      const postForms = html.match(/<form[^>]*method=["']POST["'][^>]*>/gi) || [];
      if (!postForms.length) continue;

      const tokens = html.match(/name=["']_csrf["']/g) || [];
      assert.ok(
        tokens.length >= postForms.length,
        `${view}: ${postForms.length} POST forms but only ${tokens.length} CSRF tokens`,
      );
    }
  });

  it('never passes a boolean as slimDateTime options', () => {
    // slimDateTime(dateString, options = [], timezone) calls options.includes.
    // A boolean throws — and only on a page where the date is non-null, since
    // a null date returns "Never" before options is touched. That is why this
    // reached production.
    for (const file of fs.readdirSync(VIEWS)) {
      if (!file.endsWith('.ejs')) continue;
      const src = fs.readFileSync(path.join(VIEWS, file), 'utf8');
      const bad = src.match(/slimDateTime\([^)]*,\s*(true|false)\s*\)/g);
      assert.equal(bad, null, `${file} passes a boolean to slimDateTime: ${bad}`);
    }
  });

  it('has a view for every render call in the controller', async () => {
    const src = fs.readFileSync(path.join(ROOT, 'mongoose/controllers/bankController.js'), 'utf8');
    const referenced = [...src.matchAll(/VIEW\('([^']+)'\)/g)].map(m => m[1]);
    assert.ok(referenced.length >= 5, `only found ${referenced.length} view references`);
    for (const view of referenced) {
      assert.ok(fs.existsSync(path.join(VIEWS, `${view}.ejs`)), `controller renders missing view ${view}`);
    }
  });

  it('marks an unverified statement as not trusted, not as success', async () => {
    // A failed balance chain must never read as an ordinary import. The lines
    // are kept so a person can look at them; the page has to say plainly that
    // nothing downstream believes them.
    const html = await render('statementReview', CASES.statementReview.full);
    assert.match(html, /Not trusted/);
    assert.match(html, /Running balance breaks/);
    assert.ok(!/Running balance reconciles/.test(html));
  });

  it('marks a verified statement as reconciling', async () => {
    const html = await render('statementReview', {
      ...CASES.statementReview.full,
      statementImport: { ...CASES.statementReview.full.statementImport, balanceChainOk: true, balanceChainError: '' },
    });
    assert.match(html, /Running balance reconciles/);
    assert.ok(!/Not trusted/.test(html));
  });

  it('gives the upload form multipart encoding', async () => {
    // Without this the file never arrives and multer sees an empty request.
    const html = await render('statements', CASES.statements.full);
    assert.match(html, /enctype=["']multipart\/form-data["']/);
  });

  it('renders the status badge for every match state', async () => {
    const partial = path.join(VIEWS, 'partials/_match-badge.ejs');
    for (const status of ['suggested', 'confirmed', 'rejected', 'superseded']) {
      const html = await ejs.renderFile(partial, { match: { status, integrity: 'ok' } }, { async: false });
      assert.match(html, new RegExp(status));
    }
    // A confirmed-but-drifted match must not read as a clean confirmation.
    const drifted = await ejs.renderFile(partial, { match: { status: 'confirmed', integrity: 'drifted' } }, { async: false });
    assert.match(drifted, /drifted/);
    // And a line with no match at all still renders something.
    const none = await ejs.renderFile(partial, { match: null, strategy: 'unlinked' }, { async: false });
    assert.match(none, /no KashFlow link/);
  });
});
