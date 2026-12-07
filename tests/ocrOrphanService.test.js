import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import sift from 'sift';
import { pickReplacement, planOrphans, isHeld } from '../mongoose/services/ocrOrphanService.js';
import ocrOrphanService from '../mongoose/services/ocrOrphanService.js';

/** Stale KashFlow links move to the surviving duplicate purchase, or are cleared (6.169.0). */

// Minimal in-memory model: find(filter).select().lean() and updateOne(filter, update)
function fakeModel(rows) {
  const updates = [];
  return {
    rows,
    updates,
    find(filter) {
      const out = rows.filter(sift(filter));
      return { select() { return this; }, lean: async () => out.map((r) => ({ ...r })) };
    },
    async updateOne(filter, update) {
      updates.push({ filter, update });
      const row = rows.find(sift(filter));
      if (row) Object.assign(row, update.$set);
      return { matchedCount: row ? 1 : 0, modifiedCount: row ? 1 : 0 };
    },
  };
}

const NOW = new Date('2026-12-05T12:00:00Z');
const purchase = (Id, Number, extra = {}) => ({
  Id, Number, Permalink: `/p/${Number}`, SupplierCode: 'SUP01', SupplierReference: `REF${Number}`,
  GrossAmount: 10.21, IssuedDate: new Date('2025-12-03'), deletedAt: null, ...extra,
});
const ocr = (paperlessId, kashflowPurchaseId, extra = {}) => ({
  paperlessId, kashflowPurchaseId, kashflowPurchaseNumber: null, deletedInPaperlessAt: null,
  lastSentAt: new Date('2025-12-08'), lastSendStatus: 201, ...extra,
});

describe('pickReplacement', () => {
  const gone = purchase(1, 100, { SupplierReference: 'G12', deletedAt: new Date() });

  it('takes the one live purchase with the same supplier, total and reference', () => {
    const match = purchase(2, 99, { SupplierReference: ' g12 ', IssuedDate: new Date('2025-12-02') });
    assert.equal(pickReplacement(gone, [match])?.Number, 99);
  });

  it('takes the same supplier, total and issue date when one of them has no reference', () => {
    assert.equal(pickReplacement(gone, [purchase(2, 99, { SupplierReference: '' })])?.Number, 99);
    const noRef = purchase(1, 100, { SupplierReference: null, deletedAt: new Date() });
    assert.equal(pickReplacement(noRef, [purchase(2, 99, { SupplierReference: 'X1' })])?.Number, 99);
  });

  it('never takes a different invoice: two different references on the same day', () => {
    assert.equal(pickReplacement(gone, [purchase(2, 99, { SupplierReference: 'other' })]), null);
  });

  it('needs the same total and supplier', () => {
    assert.equal(pickReplacement(gone, [purchase(2, 99, { SupplierReference: 'G12', GrossAmount: 10.22 })]), null);
    assert.equal(pickReplacement(gone, [purchase(2, 99, { SupplierReference: 'G12', SupplierCode: 'OTHER' })]), null);
  });

  it('gives up when the match is ambiguous or already linked to another document', () => {
    const a = purchase(2, 98, { SupplierReference: 'G12' });
    const b = purchase(3, 99, { SupplierReference: 'G12' });
    assert.equal(pickReplacement(gone, [a, b]), null);
    assert.equal(pickReplacement(gone, [a], new Set([2])), null);
  });

  it('a monthly bill with the same total but another reference and date is not a match', () => {
    const nextMonth = purchase(2, 120, { SupplierReference: 'G13', IssuedDate: new Date('2026-01-03') });
    assert.equal(pickReplacement(gone, [nextMonth]), null);
  });
});

describe('planOrphans', () => {
  const models = () => ({
    Purchase: fakeModel([
      purchase(1, 100, { SupplierReference: 'G12', deletedAt: new Date('2026-11-27') }), // deleted duplicate
      purchase(2, 99, { SupplierReference: 'G12' }),                                    // the survivor
      purchase(3, 101, { SupplierReference: 'X', GrossAmount: 50, deletedAt: new Date('2026-11-27') }), // deleted, no twin
      purchase(4, 102, { SupplierReference: 'Y', GrossAmount: 70 }),                    // live, linked fine
    ]),
    OcrDocument: fakeModel([
      ocr(10, 1, { kashflowPurchaseNumber: 100 }),
      ocr(11, 3, { kashflowPurchaseNumber: 101 }),
      ocr(12, 4, { kashflowPurchaseNumber: 102 }),
      ocr(13, 999, { lastSentAt: new Date('2026-12-05T09:00:00Z') }), // just sent: held
    ]),
  });

  it('lists each stale link with the purchase it would move to', async () => {
    const { orphans } = await planOrphans(models(), { includeHeld: true, now: NOW });
    const view = orphans.map((o) => [o.doc.paperlessId, o.replacement?.Number ?? null, o.held]);
    assert.deepEqual(view, [[10, 99, false], [11, null, false], [13, null, true]]);
  });

  it('leaves held documents out unless asked', async () => {
    const { orphans } = await planOrphans(models(), { now: NOW });
    assert.deepEqual(orphans.map((o) => o.doc.paperlessId), [10, 11]);
  });

  it('two stale documents never take the same surviving purchase', async () => {
    const m = models();
    m.OcrDocument.rows.push(ocr(14, 1, { kashflowPurchaseNumber: 100 }));
    const { orphans } = await planOrphans(m, { now: NOW });
    assert.deepEqual(orphans.filter((o) => o.replacement).map((o) => o.doc.paperlessId), [10]);
  });

  it('isHeld only holds documents sent in the last 48 hours', () => {
    assert.equal(isHeld({ lastSentAt: null }, NOW), false);
    assert.equal(isHeld({ lastSentAt: new Date('2026-12-04T12:00:01Z') }, NOW), true);
    assert.equal(isHeld({ lastSentAt: new Date('2026-12-03T11:59:59Z') }, NOW), false);
  });
});

describe('detectAndClearOrphans', () => {
  it('re-links duplicates, clears the rest, and updates Paperless for both', async () => {
    const Purchase = fakeModel([
      purchase(1, 100, { SupplierReference: 'G12', deletedAt: new Date() }),
      purchase(2, 99, { SupplierReference: 'G12' }),
      purchase(3, 101, { SupplierReference: 'X', GrossAmount: 50, deletedAt: new Date() }),
    ]);
    const OcrDocument = fakeModel([ocr(10, 1, { kashflowPurchaseNumber: 100 }), ocr(11, 3, { kashflowPurchaseNumber: 101 })]);
    const written = [];
    const cleared = [];
    const stats = await ocrOrphanService.detectAndClearOrphans({
      now: NOW,
      actor: { userId: null, name: 'tester' },
      models: { OcrDocument, Purchase },
      writeFields: async (id, p, status) => { written.push([id, p.Number, status]); },
      clearFields: async (id) => { cleared.push(id); },
    });

    assert.deepEqual(stats, { checked: 2, relinked: 1, cleared: 1, errors: 0 });
    assert.deepEqual(OcrDocument.rows.map((d) => [d.paperlessId, d.kashflowPurchaseId, d.kashflowPurchaseNumber]), [[10, 2, 99], [11, null, null]]);
    assert.deepEqual(written, [[10, 99, 201]]);
    assert.deepEqual(cleared, [11]);
    const history = OcrDocument.updates[0].update.$push.processingHistory;
    assert.equal(history.action, 'relink_duplicate');
    assert.deepEqual([history.from, history.to, history.by.name], [100, 99, 'tester']);
  });

  it('a failed Paperless write does not undo or fail the MongoDB change', async () => {
    const Purchase = fakeModel([purchase(3, 101, { deletedAt: new Date() })]);
    const OcrDocument = fakeModel([ocr(11, 3)]);
    const stats = await ocrOrphanService.detectAndClearOrphans({
      now: NOW, models: { OcrDocument, Purchase },
      writeFields: async () => {}, clearFields: async () => { throw new Error('Paperless down'); },
    });
    assert.deepEqual([stats.cleared, stats.errors], [1, 0]);
    assert.equal(OcrDocument.rows[0].kashflowPurchaseId, null);
  });

  it('leaves Paperless alone when the document was re-linked while it ran', async () => {
    const Purchase = fakeModel([purchase(3, 101, { deletedAt: new Date() })]);
    const OcrDocument = fakeModel([ocr(11, 3)]);
    OcrDocument.updateOne = async () => ({ matchedCount: 0, modifiedCount: 0 });
    const cleared = [];
    const stats = await ocrOrphanService.detectAndClearOrphans({
      now: NOW, models: { OcrDocument, Purchase },
      writeFields: async () => {}, clearFields: async (id) => { cleared.push(id); },
    });
    assert.deepEqual([stats.cleared, stats.relinked, cleared], [0, 0, []]);
  });

  it('runs one sweep at a time (Fix Now and the jobs page share it)', async () => {
    let release;
    const gate = new Promise((r) => { release = r; });
    const Purchase = fakeModel([purchase(3, 101, { deletedAt: new Date() })]);
    const OcrDocument = fakeModel([ocr(11, 3)]);
    const opts = { now: NOW, models: { OcrDocument, Purchase }, writeFields: async () => {}, clearFields: async () => { await gate; } };
    const first = ocrOrphanService.detectAndClearOrphans(opts);
    const second = await ocrOrphanService.detectAndClearOrphans(opts);
    assert.equal(second.alreadyRunning, true);
    release();
    assert.equal((await first).cleared, 1);
  });
});
