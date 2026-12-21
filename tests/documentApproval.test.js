import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';

import { PAPERLESS_DOCUMENT_TYPES } from '../mongoose/config/paperlessTypesConfig.js';
import approval from '../mongoose/services/paperless/approvalService.js';
import { actorFromUser } from '../mongoose/services/paperless/documentStateService.js';

const { isApprovable, approvalKindFor, recipientEmailsFor, canDecide, approvalBlock, decide, APPROVAL_TRANSITIONS } = approval;

const PI = { id: 1, name: 'Purchase Invoice' };
const STATEMENT = { id: 2, name: 'Supplier Statement' };
const SI = { id: 3, name: 'Subcontractor Invoice' };
const BANK = { id: 4, name: 'Bank Statement' };

const director = { _id: new mongoose.Types.ObjectId(), role: 'employee', roles: ['director'], username: 'dee' };
const officer = { _id: new mongoose.Types.ObjectId(), role: 'employee', roles: ['officeManager'], username: 'ollie' };
const approver = actorFromUser(director);
const viewer = actorFromUser(officer);

// In-memory OcrDocument: dotted keys, $in, $set (dotted) and $push/$each.
function fakeOcrDocument(docs) {
  const rows = docs.map((d) => structuredClone(d));
  const get = (r, path) => path.split('.').reduce((o, k) => (o == null ? o : o[k]), r) ?? null;
  const matches = (r, filter) => Object.entries(filter).every(([k, v]) => {
    const actual = get(r, k);
    if (v && typeof v === 'object' && '$ne' in v) return actual !== v.$ne;
    if (v && typeof v === 'object' && '$in' in v) return v.$in.includes(actual);
    return actual === v;
  });
  const setPath = (r, path, value) => {
    const keys = path.split('.');
    const last = keys.pop();
    const target = keys.reduce((o, k) => (o[k] ??= {}), r);
    target[last] = value;
  };
  const clone = (r) => (r ? structuredClone(r) : null);
  return {
    rows,
    findOne(filter) {
      const hit = () => clone(rows.find((r) => matches(r, filter)));
      return { select: () => ({ lean: async () => hit() }), lean: async () => hit() };
    },
    findOneAndUpdate(filter, update) {
      return {
        lean: async () => {
          await Promise.resolve(); // yield, so parallel callers interleave
          const r = rows.find((x) => matches(x, filter));
          if (!r) return null;
          for (const [k, v] of Object.entries(update.$set || {})) setPath(r, k, v);
          for (const [k, v] of Object.entries(update.$push || {})) r[k] = [...(r[k] || []), ...(v.$each || [v])];
          return clone(r);
        },
      };
    },
  };
}

const row = (extra = {}) => ({ paperlessId: 7, documentType: PI, approval: { status: 'pending' }, processingState: 'awaiting_entry', ...extra });

describe('approval rules', () => {
  const saved = { i: process.env.NOTIFY_INVOICE_EMAIL, s: process.env.NOTIFY_STATEMENT_EMAIL };
  beforeEach(() => {
    process.env.NOTIFY_INVOICE_EMAIL = 'a@x.test, john@example.test';
    process.env.NOTIFY_STATEMENT_EMAIL = 'stmt@x.test';
  });
  afterEach(() => {
    for (const [k, v] of [['NOTIFY_INVOICE_EMAIL', saved.i], ['NOTIFY_STATEMENT_EMAIL', saved.s]]) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  });

  it('isApprovable covers invoices and statements only', () => {
    assert.equal(isApprovable({ documentType: PI }), true);
    assert.equal(isApprovable({ documentType: SI }), true);
    assert.equal(isApprovable({ documentType: STATEMENT }), true);
    assert.equal(isApprovable({ documentType: BANK }), false);
    assert.equal(isApprovable({ documentType: null }), false);
    assert.equal(approvalKindFor({ documentType: SI }), 'invoice');
    assert.equal(approvalKindFor({ documentType: STATEMENT }), 'statement');
    assert.equal(approvalKindFor({ documentType: BANK }), null);
  });

  it('recipientEmailsFor lower-cases and splits', () => {
    assert.deepEqual(recipientEmailsFor({ documentType: PI }), ['a@x.test', 'john@example.test']);
    assert.deepEqual(recipientEmailsFor({ documentType: STATEMENT }), ['stmt@x.test']);
    assert.deepEqual(recipientEmailsFor({ documentType: BANK }), []);
  });

  it('canDecide: approve level, or the configured recipient for that kind', () => {
    assert.equal(canDecide(director, { documentType: PI }), true);
    assert.equal(canDecide({ email: 'JOHN@example.test' }, { documentType: PI }), true);
    assert.equal(canDecide({ email: 'JOHN@example.test' }, { documentType: STATEMENT }), false);
    assert.equal(canDecide(officer, { documentType: PI }), false);
    assert.equal(canDecide(director, { documentType: BANK }), false);
  });

  it('approvalBlock', () => {
    assert.equal(approvalBlock({ documentType: PI, approval: { status: 'approved' } }), null);
    assert.equal(approvalBlock({ documentType: BANK, approval: { status: 'pending' } }), null);
    assert.match(approvalBlock({ documentType: PI, approval: { status: 'pending' } }), /waiting for approval/);
    assert.match(approvalBlock({ documentType: PI, approval: { status: 'rejected' } }), /rejected/);
    assert.match(approvalBlock({ documentType: PI }), /waiting for approval/);
  });
});

describe('decide', () => {
  const now = new Date('2026-12-21T10:00:00Z');

  it('approve: pending to approved with history', async () => {
    const M = fakeOcrDocument([row()]);
    const r = await decide(M, 7, 'approve', approver, { now });
    assert.equal(r.ok, true);
    const d = M.rows[0];
    assert.equal(d.approval.status, 'approved');
    assert.equal(d.approval.by.name, 'dee');
    assert.equal(d.approval.at, now);
    assert.equal(d.processingHistory.length, 1);
    assert.deepEqual(
      { field: d.processingHistory[0].field, from: d.processingHistory[0].from, to: d.processingHistory[0].to, action: d.processingHistory[0].action },
      { field: 'approval', from: 'pending', to: 'approved', action: 'approve' },
    );
  });

  it('reject needs a reason, and stores it', async () => {
    const M = fakeOcrDocument([row()]);
    assert.deepEqual((await decide(M, 7, 'reject', approver, { reason: '  ' })).reason, 'reason-required');
    assert.equal(M.rows[0].approval.status, 'pending');
    const r = await decide(M, 7, 'reject', approver, { reason: 'Wrong supplier', now });
    assert.equal(r.ok, true);
    assert.equal(M.rows[0].approval.status, 'rejected');
    assert.equal(M.rows[0].approval.reason, 'Wrong supplier');
  });

  it('rejecting a rejected document keeps it rejected with the new reason', async () => {
    const M = fakeOcrDocument([row({ approval: { status: 'rejected', reason: 'old' } })]);
    const r = await decide(M, 7, 'reject', approver, { reason: 'new' });
    assert.equal(r.ok, true);
    assert.equal(M.rows[0].approval.status, 'rejected');
    assert.equal(M.rows[0].approval.reason, 'new');
  });

  it('approve is compare-and-set', async () => {
    const M = fakeOcrDocument([row()]);
    const results = await Promise.all([decide(M, 7, 'approve', approver), decide(M, 7, 'approve', approver)]);
    assert.equal(results.filter((r) => r.ok).length, 1);
    assert.equal(results.find((r) => !r.ok).reason, 'already-decided');
    assert.equal(M.rows[0].processingHistory.length, 1);
  });

  it('unapprove needs approve level and an unentered document', async () => {
    const M = fakeOcrDocument([row({ approval: { status: 'approved' } })]);
    assert.equal((await decide(M, 7, 'unapprove', viewer)).reason, 'forbidden');
    M.rows[0].processingState = 'entered';
    assert.equal((await decide(M, 7, 'unapprove', approver)).reason, 'already-entered');
    M.rows[0].processingState = 'awaiting_entry';
    const r = await decide(M, 7, 'unapprove', approver);
    assert.equal(r.ok, true);
    assert.equal(M.rows[0].approval.status, 'pending');
  });

  it('unapprove refuses a reviewed statement', async () => {
    const M = fakeOcrDocument([{ paperlessId: 8, documentType: STATEMENT, approval: { status: 'approved' }, statementReviewed: true }]);
    assert.equal((await decide(M, 8, 'unapprove', approver)).reason, 'already-entered');
    M.rows[0].statementReviewed = false;
    assert.equal((await decide(M, 8, 'unapprove', approver)).ok, true);
  });

  it('a bank statement is not applicable; a missing document is not found', async () => {
    const M = fakeOcrDocument([{ paperlessId: 9, documentType: BANK }]);
    assert.equal((await decide(M, 9, 'approve', approver)).reason, 'not-applicable');
    assert.equal((await decide(M, 99, 'approve', approver)).reason, 'not-found');
  });

  it('unapprove loses the race when entry completes between read and write', async () => {
    const M = fakeOcrDocument([row({ approval: { status: 'approved' } })]);
    const realFindOne = M.findOne.bind(M);
    let reads = 0;
    M.findOne = (f) => {
      const q = realFindOne(f);
      if (++reads === 1) { // entry completes right after the first read
        const sel = q.select;
        q.select = () => { const r = sel(); const lean = r.lean; r.lean = async () => { const d = await lean(); M.rows[0].processingState = 'entered'; return d; }; return r; };
      }
      return q;
    };
    const r = await decide(M, 7, 'unapprove', approver);
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'already-entered');
    assert.equal(M.rows[0].approval.status, 'approved');
  });

  it('a document never sent for approval is not-requested, not already-decided', async () => {
    const M = fakeOcrDocument([row({ approval: undefined })]);
    assert.equal((await decide(M, 7, 'approve', approver)).reason, 'not-requested');
    assert.equal(isApprovable({ documentType: null }), false);
  });

  it('exposes the transition table', () => {
    assert.equal(APPROVAL_TRANSITIONS.unapprove.to, 'pending');
  });
});

describe('approval backfill (one-off)', () => {
  const makeDeps = (done) => {
    const calls = { updates: [], records: [] };
    return {
      calls,
      deps: {
        OcrDocument: { updateMany: async (filter, update) => { calls.updates.push({ filter, update }); return { modifiedCount: 3 }; } },
        jobState: {
          get: async () => (done ? { lastOutcome: 'ok' } : null),
          record: async (name, data) => { calls.records.push({ name, data }); },
        },
        now: new Date('2026-12-21T10:00:00Z'),
      },
    };
  };

  it('first run approves classified approvable documents with no approval, and records itself', async () => {
    const { backfillApprovals, JOB_NAME } = await import('../mongoose/services/paperless/approvalBackfillMigration.js');
    const { calls, deps } = makeDeps(false);
    const r = await backfillApprovals(deps);
    assert.deepEqual(r, { approved: 3 });
    assert.equal(calls.updates.length, 1);
    const { filter, update } = calls.updates[0];
    const [types, noApproval, classified] = filter.$and;
    const ids = types.$or.filter((c) => 'documentType.id' in c).map((c) => c['documentType.id']).sort();
    assert.deepEqual(ids, [PAPERLESS_DOCUMENT_TYPES.purchaseInvoice.id, PAPERLESS_DOCUMENT_TYPES.supplierStatement.id, PAPERLESS_DOCUMENT_TYPES.subcontractorInvoice.id].sort());
    assert.ok(!ids.includes(PAPERLESS_DOCUMENT_TYPES.bankStatement.id));
    assert.deepEqual(noApproval, { 'approval.status': null });
    assert.deepEqual(classified, { $or: [{ processingState: { $ne: null } }, { classifiedAt: { $ne: null } }] });
    assert.deepEqual(Object.keys(update.$set), ['approval']);
    assert.equal(update.$set.approval.status, 'approved');
    assert.equal(update.$set.approval.reason, 'Before approval existed');
    assert.equal(update.$set.approval.by.name, 'system');
    assert.equal(update.$set.approval.at, deps.now);
    assert.equal(update.$push.processingHistory.field, 'approval');
    assert.equal(update.$push.processingHistory.to, 'approved');
    assert.deepEqual(calls.records, [{ name: JOB_NAME, data: { outcome: 'ok', result: { approved: 3 } } }]);
  });

  it('a second run, once recorded ok, touches nothing', async () => {
    const { backfillApprovals } = await import('../mongoose/services/paperless/approvalBackfillMigration.js');
    const { calls, deps } = makeDeps(true);
    assert.equal(await backfillApprovals(deps), null);
    assert.equal(calls.updates.length, 0);
    assert.equal(calls.records.length, 0);
  });
});
