import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import sift from 'sift';

import ingest from '../mongoose/services/paperless/documentIngestService.js';
import entry from '../mongoose/services/paperless/documentEntryService.js';
import approval from '../mongoose/services/paperless/approvalService.js';
import queues from '../mongoose/services/paperless/documentQueueService.js';
import { actorFromUser } from '../mongoose/services/paperless/documentStateService.js';

/**
 * R8: an invoice excluded when it arrived gets no approval. When the
 * exclusion is cleared (Paperless tag removed, or Not for KashFlow undone) it
 * must be sent for approval, or it sits in no queue with entry and Approve
 * both refused. Made-up documents.
 */

const PI = { id: 1, name: 'Purchase Invoice' };
const T = {
  originalMulti: { id: 4, name: 'original/multiple invoice one pdf' },
  notForKashflow: { id: 99, name: 'not for kashflow' },
};
const ADMIN = { userId: null, name: 'test.admin', isAdmin: true, canApprove: true };
const approver = actorFromUser({ role: 'admin', username: 'test.admin' });

const setPath = (o, p, v) => {
  const keys = p.split('.');
  let t = o;
  keys.slice(0, -1).forEach((k) => { t[k] = t[k] && typeof t[k] === 'object' ? t[k] : {}; t = t[k]; });
  t[keys.at(-1)] = v;
};

// Enough of OcrDocument for the services: real Mongo matching, dotted $set
function model(rows) {
  const docs = rows.map((r) => ({
    documentType: PI, tags: [], customFields: [], processingState: null, creditNote: false,
    excludedReason: null, excludedReasonChanged: null, excludedNote: null, deletedInPaperlessAt: null,
    statementReviewed: false, classifiedAt: null, approval: null, ...structuredClone(r),
  }));
  const q = (fn) => ({ select: () => q(fn), sort: () => q(fn), lean: async () => structuredClone(fn() ?? null) });
  return {
    docs,
    find: (f) => q(() => docs.filter(sift(f))),
    findOne: (f) => q(() => docs.find(sift(f))),
    findOneAndUpdate: (f, u) => q(() => {
      const d = docs.find(sift(f));
      if (!d) return null;
      for (const [k, v] of Object.entries(u.$set || {})) setPath(d, k, structuredClone(v));
      for (const [k, v] of Object.entries(u.$push || {})) d[k] = [...(d[k] || []), ...(v.$each || [v])];
      return d;
    }),
  };
}

/** Classify the way ingest does: one document, as it arrived. */
function arrive(M, row) {
  const doc = M.docs.find((d) => d.paperlessId === row.paperlessId);
  const built = ingest.buildClassifyUpdate(doc);
  for (const [k, v] of Object.entries(built.update.$set)) setPath(doc, k, v);
  doc.processingHistory = [...built.update.$push.processingHistory.$each];
  return built.result;
}

const inQueue = (M, key) => M.docs.filter(sift(queues.queueFilter(key))).map((d) => d.paperlessId);

function spy() {
  const sent = [];
  const notify = async (kind, id) => { sent.push([kind, id]); return null; };
  return { sent, notify };
}

describe('an invoice excluded on arrival is sent for approval once let back in (R8)', () => {
  it('Paperless tag removed: pending, in Needs Approval, approve works, asked once', async () => {
    const M = model([{ paperlessId: 1, tags: [T.originalMulti] }]);
    const result = arrive(M, { paperlessId: 1 });
    assert.equal(result.excludedReason, 'original_multiple');
    assert.equal(result.approval, null, 'excluded on arrival: no approval');
    assert.deepEqual(inQueue(M, 'needs-approval'), []);

    const { sent, notify } = spy();
    M.docs[0].tags = [];
    const change = await ingest.followExclusionTags(M, 1, { notify });
    assert.deepEqual(change, { from: 'original_multiple', to: null });
    assert.equal(M.docs[0].approval.status, 'pending');
    assert.equal(M.docs[0].processingHistory.at(-1).field, 'approval');
    assert.equal(M.docs[0].processingHistory.at(-1).to, 'pending');
    assert.deepEqual(inQueue(M, 'needs-approval'), [1]);
    assert.deepEqual(sent, [['approval_request_invoice', 1]]);

    // Following again changes nothing and asks nothing
    assert.equal(await ingest.followExclusionTags(M, 1, { notify }), null);
    assert.equal(sent.length, 1);

    const r = await approval.decide(M, 1, 'approve', approver);
    assert.equal(r.ok, true, r.message);
    assert.deepEqual(inQueue(M, 'needs-entry'), [1]);
    assert.equal(sent.length, 1, 'the request was sent once');
  });

  it('Not for KashFlow undone (admin): sent for approval', async () => {
    const M = model([{ paperlessId: 2, tags: [T.notForKashflow] }]);
    arrive(M, { paperlessId: 2 });
    assert.equal(M.docs[0].excludedReason, 'not_for_kashflow');
    const { sent, notify } = spy();
    const deps = { modifyTags: async () => {}, setFields: async () => {}, notify };
    const r = await entry.setNotForKashflow(M, 2, { flag: false }, ADMIN, deps);
    assert.equal(r.ok, true, r.message);
    assert.equal(r.approvalRequested.status, 'pending');
    assert.deepEqual(inQueue(M, 'needs-approval'), [2]);
    assert.deepEqual(sent, [['approval_request_invoice', 2]]);
  });

  it('an invoice already entered is let back in approved by the system, with no request', async () => {
    const M = model([{ paperlessId: 3, processingState: 'entered', excludedReason: 'original_multiple', classifiedAt: new Date() }]);
    const { sent, notify } = spy();
    await ingest.followExclusionTags(M, 3, { notify });
    assert.equal(M.docs[0].excludedReason, null);
    assert.equal(M.docs[0].approval.status, 'approved');
    assert.equal(M.docs[0].approval.by.name, 'system');
    assert.deepEqual(sent, []);
  });

  it('an approval already given is left alone', async () => {
    const M = model([{ paperlessId: 4, processingState: 'awaiting_entry', excludedReason: 'original_multiple', approval: { status: 'approved' } }]);
    const { sent, notify } = spy();
    await ingest.followExclusionTags(M, 4, { notify });
    assert.equal(M.docs[0].approval.status, 'approved');
    assert.equal(M.docs[0].processingHistory.some((h) => h.field === 'approval'), false);
    assert.deepEqual(sent, []);
  });
});

describe('a Paperless "Document updated" message lets the invoice back in', () => {
  const noReads = { readSoon: async () => {}, readStatementSoon: async () => {} };
  const now = new Date('2026-12-01T12:00:00Z');

  it('tag taken off a split copy: in Needs Approval at once, asked once, however many updates arrive', async () => {
    const M = model([{ paperlessId: 1, tags: [T.originalMulti], added: new Date('2026-12-01T11:58:00Z') }]);
    const { sent, notify } = spy();
    let tags = [T.originalMulti];
    const ingestOne = async () => { M.docs[0].tags = tags; };
    const deliver = () => ingest.handleDocumentAdded(1, { OcrDocument: M, ingestOne, connect: null, notify, now, ...noReads });

    await deliver();
    assert.equal(M.docs[0].excludedReason, 'original_multiple');
    assert.deepEqual(inQueue(M, 'needs-approval'), []);

    tags = [];
    await deliver();
    assert.equal(M.docs[0].excludedReason, null);
    assert.deepEqual(inQueue(M, 'needs-approval'), [1]);
    const history = M.docs[0].processingHistory.length;
    await deliver();
    await deliver();
    assert.equal(M.docs[0].processingHistory.length, history, 'later updates change nothing');
    assert.deepEqual(sent.filter(([k]) => k !== 'new_doc'), [['approval_request_invoice', 1]]);
  });

  it('tag put on the original: out of the queues at once, and nothing is sent', async () => {
    const M = model([{ paperlessId: 2, processingState: 'awaiting_entry', classifiedAt: new Date('2026-11-01'), added: new Date('2026-11-01'), approval: { status: 'pending' } }]);
    const { sent, notify } = spy();
    const ingestOne = async () => { M.docs[0].tags = [T.originalMulti]; };
    assert.deepEqual(inQueue(M, 'needs-approval'), [2]);
    await ingest.handleDocumentAdded(2, { OcrDocument: M, ingestOne, connect: null, notify, now, ...noReads });
    assert.deepEqual(inQueue(M, 'needs-approval'), []);
    assert.deepEqual(sent, []);
  });

  it('a reviewed statement is not read again; one still waiting is', async () => {
    const STATEMENT = { id: 2, name: 'Supplier Statement' };
    const old = { documentType: STATEMENT, classifiedAt: new Date('2026-11-01'), added: new Date('2026-11-01') };
    const M = model([{ paperlessId: 3, ...old, statementReviewed: true }, { paperlessId: 4, ...old }]);
    const read = [];
    const deps = { OcrDocument: M, ingestOne: async () => {}, connect: null, notify: spy().notify, now, readSoon: async () => {}, readStatementSoon: async (id) => { read.push(id); } };
    await ingest.handleDocumentAdded(3, deps);
    await ingest.handleDocumentAdded(4, deps);
    assert.deepEqual(read, [4]);
  });
});
