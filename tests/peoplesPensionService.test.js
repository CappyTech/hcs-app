import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

// peoplesPensionService → encryptionService throws if ENCRYPTION_KEY is missing
if (!process.env.ENCRYPTION_KEY) {
  process.env.ENCRYPTION_KEY = 'test-key-for-pension-unit-tests-x';
}

// ── peoplesPensionService tests ───────────────────────────────────────────────
//
// The CSV helpers are exported from the real service; generateContributionsCSV
// is run against a stubbed mdb.INTERNAL.payrollConfig and its CSV asserted.

// Dynamic imports so the env assignment above runs first (static imports hoist).
const pensionModule = await import('../services/peoplesPensionService.js');
const pensionSvc = pensionModule.default;
const { csvCell, csvRow } = pensionModule;
const { encrypt } = await import('../services/encryptionService.js');
const mdb = (await import('../mongoose/services/mongooseDatabaseService.js')).default;

// ── submitViaAPI stub ─────────────────────────────────────────────────────────

describe('submitViaAPI', () => {
  it('throws immediately when PEOPLES_PENSION_API_KEY is not set', async () => {
    const originalKey = process.env.PEOPLES_PENSION_API_KEY;
    delete process.env.PEOPLES_PENSION_API_KEY;

    try {
      await assert.rejects(
        () => pensionSvc.submitViaAPI({}, []),
        /not configured|not yet available/i
      );
    } finally {
      if (originalKey !== undefined) process.env.PEOPLES_PENSION_API_KEY = originalKey;
    }
  });

  it('still throws a descriptive error when API key is set (stub not implemented)', async () => {
    process.env.PEOPLES_PENSION_API_KEY = 'test-key-123';
    try {
      await assert.rejects(
        () => pensionSvc.submitViaAPI({}, []),
        /not yet available/i
      );
    } finally {
      delete process.env.PEOPLES_PENSION_API_KEY;
    }
  });
});

// ── CSV helpers (real service exports) ────────────────────────────────────────

describe('CSV cell escaping (RFC 4180)', () => {
  it('leaves plain text unchanged', () => {
    assert.equal(csvCell('hello'), 'hello');
  });

  it('wraps values containing commas in double quotes', () => {
    assert.equal(csvCell('Smith, John'), '"Smith, John"');
  });

  it('escapes embedded double-quotes by doubling them', () => {
    assert.equal(csvCell('say "hi"'), '"say ""hi"""');
  });

  it('wraps values containing newlines in double quotes', () => {
    assert.equal(csvCell('line1\nline2'), '"line1\nline2"');
  });

  it('converts null to empty string', () => {
    assert.equal(csvCell(null), '');
  });

  it('converts undefined to empty string', () => {
    assert.equal(csvCell(undefined), '');
  });
});

describe('CSV row formatting', () => {
  it('joins cells with commas, escapes cells and ends with CRLF', () => {
    assert.equal(csvRow(['ABC', 'a,b', null, '1.00']), 'ABC,"a,b",,1.00\r\n');
  });
});

// ── generateContributionsCSV (stubbed payrollConfig) ──────────────────────────

describe('generateContributionsCSV', () => {
  const run = { uuid: 'run-test-1', paymentDate: new Date('2025-04-30T00:00:00.000Z') };

  function entry(name, payroll, employeePension, employerPension) {
    return { employeeId: { name, uuid: 'test-uuid-0000', payroll }, employeePension, employerPension };
  }

  async function generate(entries) {
    const original = mdb.INTERNAL.payrollConfig;
    mdb.INTERNAL.payrollConfig = {
      findOne: () => ({ lean: async () => ({ pensionEmployerRef: encrypt('EMPREF-TEST') }) })
    };
    try {
      const buf = await pensionSvc.generateContributionsCSV(run, entries);
      return buf.toString('utf-8');
    } finally {
      mdb.INTERNAL.payrollConfig = original;
    }
  }

  it('writes the People\'s Pension header row first', async () => {
    const csv = await generate([]);
    assert.equal(csv,
      'Employer Reference,Member ID,Forename,Surname,NI Number,Employee Contribution,Employer Contribution,Payment Date\r\n');
  });

  it('writes one row per contributing employee with decrypted NI, money and date', async () => {
    const csv = await generate([
      entry('Alice Example', { pensionEnrolled: true, niNumber: encrypt('QQ123456C'), payrollId: 'EMP001' }, 50, 150),
    ]);
    const rows = csv.split('\r\n');
    assert.equal(rows[1], 'EMPREF-TEST,EMP001,Alice,Example,QQ123456C,50.00,150.00,2025-04-30');
  });

  it('escapes a cell containing a comma or quote', async () => {
    const csv = await generate([
      entry('Dan "Danny" Sample, Jr', { pensionEnrolled: true, payrollId: 'EMP,9' }, 1, 2),
    ]);
    const rows = csv.split('\r\n');
    assert.equal(rows[1], 'EMPREF-TEST,"EMP,9",Dan,"""Danny"" Sample, Jr",,1.00,2.00,2025-04-30');
  });

  it('only includes enrolled employees or those with non-zero contributions', async () => {
    const csv = await generate([
      entry('Alice One',   { pensionEnrolled: true,  payrollId: 'A1' }, 50, 150),
      entry('Bob Two',     { pensionEnrolled: false, payrollId: 'B2' }, 0,  0),
      entry('Carol Three', { pensionEnrolled: false, payrollId: 'C3' }, 10, 30),
      entry('Eve Four',    { pensionEnrolled: true,  payrollId: 'E4' }, 0,  0),
    ]);
    const memberIds = csv.trim().split('\r\n').slice(1).map(r => r.split(',')[1]);
    assert.deepEqual(memberIds, ['A1', 'C3', 'E4']);
  });
});
