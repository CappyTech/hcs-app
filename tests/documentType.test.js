import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import sift from 'sift';

process.env.PAPERLESS_URL = 'mock';

import typeCheck from '../mongoose/services/paperless/documentTypeCheck.js';
import typeSvc from '../mongoose/services/paperless/documentTypeService.js';
import queues from '../mongoose/services/paperless/documentQueueService.js';
import { backUrl, changedMessage } from '../mongoose/controllers/documentTypeController.js';
import mockPaperless from '../mongoose/services/paperless/mock/paperlessMockClient.js';
import { transition } from '../mongoose/services/paperless/documentStateService.js';

const require = createRequire(import.meta.url);
const ejs = require('ejs');
const { typeConcern, buildTypeCheck, sweepTypeChecks, confirmType, refreshTypeCheck } = typeCheck;
const { makeMockClient, resetMockPaperless, mockPaperlessState } = mockPaperless;

/** Changing a document's type from hcs-app, and the Check the type queue. */

const PI = { id: 1, name: 'Purchase Invoice' };
const STATEMENT = { id: 2, name: 'Supplier Statement' };
const SI = { id: 3, name: 'Subcontractor Invoice' };
const NOW = new Date('2026-10-08T12:00:00Z');
const JACK = { userId: null, name: 'test.admin', isAdmin: true };

const setPath = (o, p, v) => {
  const keys = p.split('.');
  let t = o;
  keys.slice(0, -1).forEach((k) => { t[k] = t[k] && typeof t[k] === 'object' ? t[k] : {}; t = t[k]; });
  t[keys.at(-1)] = v;
};

// OcrDocument with real Mongo matching, dotted $set and $push $each
function model(rows) {
  const docs = rows.map((r) => ({
    tags: [], customFields: [], processingState: null, classifiedAt: null, statementReviewed: false, creditNote: false,
    excludedReason: null, deletedInPaperlessAt: null, added: new Date('2026-10-01T00:00:00Z'), ...structuredClone(r),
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

describe('does it look like its type?', () => {
  const inv = (ocrText, extra = {}) => typeConcern({ documentType: PI, processingState: 'awaiting_entry', ocrText, ...extra });

  it('no type at all', () => {
    assert.equal(typeConcern({ documentType: null }).code, 'untyped');
    assert.equal(typeConcern({}).code, 'untyped');
  });

  it('an "invoice" that reads like a statement, remittance or credit note', () => {
    assert.equal(inv('STARK Building Materials  STATEMENT OF ACCOUNT  Account ACME001').code, 'looks-statement');
    assert.equal(inv('REMITTANCE ADVICE  Payment of £1,200.00').code, 'looks-remittance');
    // #1156: a Travis Perkins invoice asks for the remittance to be emailed
    assert.equal(inv('Invoice / Tax Date: 05/10/2026 Account: 12345678 Please email your remittance to: accounts@example.test'), null);
    assert.equal(inv('REMITTANCE ADVICE for invoice 123'), null);
    // #1158: a Joseph Parr credit note in Needs Data Entry
    assert.equal(inv('Telephone: (0151) 000 0000 Credit Note Credit Number 1601/02004137 Credit for:-').code, 'looks-credit-note');
    assert.equal(inv('CREDIT NOTE  Credit No: CN-0042  Original invoice 0767/08027611').code, 'looks-credit-note');
    assert.equal(inv('CREDIT NOTE', { creditNote: true }), null, 'already flagged');
  });

  it('a real invoice is fine, even one that mentions a statement lower down', () => {
    assert.equal(inv('SALES INVOICE  Invoice No: 0767/08027611'), null);
    assert.equal(inv('SALES INVOICE Invoice No 1 ' + 'x '.repeat(500) + 'refer to the reverse of your statement'), null);
  });

  it('a PDF holding several invoices (Smiths Hire)', () => {
    // #1035: five invoices in one PDF; only the first was ever entered
    const pages = ['17V1596463', '17V1596464', '17V1596465', '17V1596466', '17V1596712']
      .map((n) => `HIRE INVOICE Invoice No: ${n} HERON CONSTRUCTIVE SOLUTIONS LTD Account ACME001 TOTAL £18.29`).join(' ');
    const c = inv(pages);
    assert.equal(c.code, 'multiple-invoices');
    assert.equal(c.message, 'This PDF holds 5 invoices (17V1596463, 17V1596464, 17V1596465, 17V1596466, …). '
      + 'Split it in Paperless so each is entered on its own, and tag this one "original/multiple invoice one pdf".');
    assert.equal(inv('Invoice No: 17V1588790 TOTAL £215.83 Invoice No: 17V1588791 TOTAL £109.66').message.slice(0, 51),
      'This PDF holds 2 invoices (17V1588790, 17V1588791).');
    // Already tagged as the original: that's the point of the tag
    assert.equal(inv(pages, { excludedReason: 'original_multiple' }), null);
  });

  it('one invoice is one invoice, even over several pages or quoted by a credit note', () => {
    // #428: 15V1524408 printed at the top of both of its pages
    assert.equal(inv('HIRE INVOICE Invoice No: 15V1524408 page 1 … HIRE INVOICE Invoice No: 15V1524408 TOTAL £323.74'), null);
    assert.deepEqual(typeCheck.invoiceNumbersIn('Invoice No: 15v1524408. Invoice Number 15V1524408'), ['15V1524408']);
    assert.deepEqual(typeCheck.invoiceNumbersIn('Invoice No: Date 05/10 Invoice #INV-0042 Invoice Number: 260832'), ['INV-0042', '260832']);
    assert.equal(inv('Credit Number 1601/02004137 Invoice No: 1601/02003407 Total Credit 19.46', { creditNote: true }), null);
    // #1165: a continuing hire quotes the previous invoice
    const hire = 'HIRE INVOICE Invoice No: 17V1596465 3T Dumper Straight Tip (DPR189). £410.00 per week for 4 days (hire complete) '
      + 'Previous invoice number 17V1593269 1 x Machine Key TOTAL £247.62';
    assert.equal(inv(hire), null);
    assert.deepEqual(typeCheck.invoiceNumbersIn(hire), ['17V1596465']);
    assert.deepEqual(
      typeCheck.invoiceNumbersIn('Invoice No: A1234 credit for invoice no 9999 Your Invoice Number 8888 Original Invoice No: 7777 Invoice No: B2222'),
      ['A1234', 'B2222'],
    );
    // #216: Beers number their sales invoices "DOCUMENT No."
    const beers = 'SALES INVOICE DOCUMENT No.: I1389496 DATE: 12Dec25 TOTAL 49.68 '
      + 'SALES INVOICE DOCUMENT No.: I1389497 DATE: 16Dec25 TOTAL 16.94';
    assert.equal(inv(beers).code, 'multiple-invoices');
    assert.deepEqual(typeCheck.invoiceNumbersIn(beers), ['I1389496', 'I1389497']);
    // Duttons: one invoice, one document number
    assert.equal(inv('INVOICE Document No. 260461 Date 28/09/2026 Total VAT £7.57'), null);
    // An invoice number and a different document number are still one invoice
    assert.deepEqual(typeCheck.invoiceNumbersIn('Invoice No: 5521 Document No: D-0099'), ['5521']);
  });

  it('an invoice the reader found nothing on', () => {
    const r = (fields) => ({ hasText: true, fields });
    assert.equal(inv('Some text', { reading: r({}) }).code, 'nothing-read');
    assert.equal(inv('Some text', { reading: r({ invoiceTotal: { value: '85.86' } }) }), null);
    assert.equal(inv('Some text', { reading: { hasText: false, fields: {} } }), null, 'no text layer is its own problem');
  });

  it('only while the invoice is being worked on', () => {
    assert.equal(inv('STATEMENT', { processingState: 'sent' }), null);
    assert.equal(inv('STATEMENT', { processingState: 'manual_kashflow' }), null);
  });

  it('a "statement" that reads like an invoice', () => {
    const st = (ocrText, extra = {}) => typeConcern({ documentType: STATEMENT, ocrText, ...extra });
    assert.equal(st('TAX INVOICE  Invoice No 123  Total 85.86').code, 'looks-invoice');
    assert.equal(st('STATEMENT  Invoice 123  Invoice 124'), null);
    assert.equal(st('TAX INVOICE', { statementReviewed: true }), null);
  });
});

describe('the Check the type queue', () => {
  it('lists a concern until someone marks the type as right; a different concern shows again', async () => {
    const M = model([
      { paperlessId: 1, documentType: PI, processingState: 'awaiting_entry', ocrText: 'STATEMENT OF ACCOUNT' },
      { paperlessId: 2, documentType: PI, processingState: 'awaiting_entry', ocrText: 'SALES INVOICE' },
      { paperlessId: 3, documentType: null, added: new Date('2026-10-05') },
      { paperlessId: 4, documentType: null, added: new Date('2025-01-01') }, // history, not work
      { paperlessId: 5, documentType: PI, processingState: 'sent', ocrText: 'STATEMENT' },
    ]);
    assert.deepEqual(await sweepTypeChecks(M, { now: NOW }), { checked: 3, open: 2 });
    const listed = () => M.docs.filter(sift(queues.queueFilter('check-type'))).map((d) => d.paperlessId);
    assert.deepEqual(listed(), [1, 3]);

    assert.deepEqual(await confirmType(M, 1, JACK, { now: NOW }), { ok: true, changed: true });
    assert.deepEqual(listed(), [3]);
    assert.equal(M.docs[0].typeCheck.confirmed.by.name, 'test.admin');
    await sweepTypeChecks(M, { now: NOW });
    assert.deepEqual(listed(), [3], 'stays dismissed');

    M.docs[0].ocrText = 'REMITTANCE ADVICE';
    await refreshTypeCheck(M, 1, { now: NOW });
    assert.deepEqual(listed(), [1, 3], 'a different concern');

    assert.equal((await confirmType(M, 3, JACK)).reason, 'untyped', 'no type to be right');
  });

  it('closes when the document moves on', async () => {
    const M = model([{ paperlessId: 1, documentType: PI, processingState: 'awaiting_entry', ocrText: 'STATEMENT' }]);
    await sweepTypeChecks(M, { now: NOW });
    M.docs[0].processingState = 'sent';
    await sweepTypeChecks(M, { now: NOW });
    assert.equal(M.docs[0].typeCheck.open, false);
  });

  it('builds the stored check', () => {
    const c = buildTypeCheck({ documentType: null, added: NOW }, NOW);
    assert.deepEqual({ ...c, at: undefined }, { version: typeCheck.TYPE_CHECK_VERSION, at: undefined, concern: { code: 'untyped', message: "It has no document type, so it isn't in any queue." }, open: true, confirmed: null });
  });
});

describe('changing the type', () => {
  let api;
  let read;
  const deps = () => ({ api, ingestOne: async () => {}, readSoon: async (id) => { read.push(id); } });
  beforeEach(() => {
    resetMockPaperless();
    typeSvc.clearTypeCache();
    api = makeMockClient();
    read = [];
  });
  const patches = () => mockPaperlessState().calls.filter((c) => c.method === 'PATCH');

  it('a statement that came in as a Purchase Invoice moves to Statements to Review, and Paperless is told', async () => {
    const M = model([{ paperlessId: 9001, documentType: PI, processingState: 'awaiting_entry', classifiedAt: NOW, ocrText: 'STATEMENT OF ACCOUNT' }]);
    const r = await typeSvc.changeDocumentType(M, 9001, 2, JACK, deps(), { now: NOW });
    assert.deepEqual(r, { ok: true, changed: true, from: 'Purchase Invoice', to: 'Supplier Statement', state: null });
    const d = M.docs[0];
    assert.deepEqual(d.documentType, STATEMENT);
    assert.equal(d.processingState, null);
    assert.ok(d.classifiedAt, 'classified again as a statement');
    // a statement waits for approval before it is in Statements to Review
    assert.deepEqual(M.docs.filter(sift(queues.queueFilter('needs-approval'))).map((x) => x.paperlessId), [9001]);
    assert.deepEqual(M.docs.filter(sift(queues.queueFilter('statements'))), []);
    assert.deepEqual(M.docs.filter(sift(queues.queueFilter('needs-entry'))), []);
    assert.deepEqual(d.processingHistory.map((h) => [h.field, h.from, h.to, h.action, h.by?.name]), [
      ['documentType', 'Purchase Invoice', 'Supplier Statement', 'change_type', 'test.admin'],
      ['processingState', 'awaiting_entry', null, 'change_type', 'test.admin'],
      ['approval', null, 'pending', 'classify', 'system'],
    ]);
    assert.deepEqual(patches().map((c) => c.body), [{ document_type: 2 }]);
    assert.equal(mockPaperlessState().documents.find((x) => x.id === 9001).document_type, 2);
  });

  it('records the statement email Paperless sent when its tag is already there after the change', async () => {
    const sent = [];
    const notify = async (kind, id, opts) => { sent.push([kind, id, opts.source]); };
    const tagged = model([{ paperlessId: 9001, documentType: PI, processingState: 'awaiting_entry', classifiedAt: NOW, tags: [{ id: 21, name: 'notified/admin-statement' }] }]);
    await typeSvc.changeDocumentType(tagged, 9001, 2, JACK, { ...deps(), notify }, { now: NOW });
    assert.equal(tagged.docs[0].statementReviewed, true);
    assert.deepEqual(sent, [['statement', 9001, 'paperless']]);
    // Without the tag it waits for review (or the tag-following job) instead
    const plain = model([{ paperlessId: 9002, documentType: PI, processingState: 'awaiting_entry', classifiedAt: NOW, tags: [] }]);
    await typeSvc.changeDocumentType(plain, 9002, 2, JACK, { ...deps(), notify }, { now: NOW });
    assert.deepEqual(sent.filter(([k]) => k === 'statement').length, 1);
  });

  describe('approval', () => {
    const spy = () => { const calls = []; return { calls, notify: async (kind, id, opts) => { calls.push([kind, id, opts.source]); } }; };

    it('typing an untyped upload as an invoice makes it pending and requests approval', async () => {
      const { calls, notify } = spy();
      const M = model([{ paperlessId: 9001, documentType: null }]);
      await typeSvc.changeDocumentType(M, 9001, 1, JACK, { ...deps(), notify }, { now: NOW });
      assert.equal(M.docs[0].approval.status, 'pending');
      assert.deepEqual(calls, [['approval_request_invoice', 9001, 'app']]);
    });

    it('changing PI to SI keeps the approval', async () => {
      const { calls, notify } = spy();
      const approval = { status: 'approved', by: { userId: null, name: 'someone' }, at: NOW, reason: null };
      const M = model([{ paperlessId: 9001, documentType: PI, processingState: 'entered', approval }]);
      await typeSvc.changeDocumentType(M, 9001, 3, JACK, { ...deps(), notify }, { now: NOW });
      assert.equal(M.docs[0].approval.status, 'approved');
      assert.deepEqual(calls, []);
    });

    it('changing an approved invoice to a statement resets to pending and requests the statement approval', async () => {
      const { calls, notify } = spy();
      const approval = { status: 'approved', by: { userId: null, name: 'someone' }, at: NOW, reason: null };
      const M = model([{ paperlessId: 9001, documentType: PI, processingState: 'awaiting_entry', classifiedAt: NOW, approval }]);
      await typeSvc.changeDocumentType(M, 9001, 2, JACK, { ...deps(), notify }, { now: NOW });
      assert.equal(M.docs[0].approval.status, 'pending');
      assert.deepEqual(calls, [['approval_request_statement', 9001, 'app']]);
      assert.deepEqual(M.docs[0].processingHistory.filter((h) => h.field === 'approval').map((h) => [h.from, h.to, h.action]),
        [['approved', null, 'change_type'], [null, 'pending', 'classify']]);
    });

    it('changing a statement to a bank statement clears approval to null', async () => {
      const { calls, notify } = spy();
      const M = model([{ paperlessId: 9001, documentType: STATEMENT, classifiedAt: NOW, approval: { status: 'pending' } }]);
      await typeSvc.changeDocumentType(M, 9001, 4, JACK, { ...deps(), notify }, { now: NOW });
      assert.equal(M.docs[0].approval.status, null);
      assert.deepEqual(calls, []);
    });
  });

  it('an untyped upload typed as an invoice joins Needs Data Entry and gets read', async () => {
    const M = model([{ paperlessId: 9001, documentType: null }]);
    const r = await typeSvc.changeDocumentType(M, 9001, 1, JACK, deps(), { now: NOW });
    assert.equal(r.state, 'awaiting_entry');
    assert.deepEqual(read, [9001]);
    assert.equal(M.docs[0].typeCheck.open, false);
    assert.equal(changedMessage(r), "Type changed to Purchase Invoice. It's in Needs Data Entry.");
  });

  it('Purchase ↔ Subcontractor Invoice keeps the state and what was entered', async () => {
    const M = model([{ paperlessId: 9001, documentType: PI, processingState: 'entered', entry: { invoiceNumber: 'A1' } }]);
    const r = await typeSvc.changeDocumentType(M, 9001, 3, JACK, deps(), { now: NOW });
    assert.equal(r.state, 'entered');
    assert.deepEqual(M.docs[0].documentType, SI);
    assert.equal(M.docs[0].entry.invoiceNumber, 'A1');
    assert.deepEqual(M.docs[0].processingHistory.map((h) => h.field), ['documentType']);
  });

  it('refuses an invoice already in KashFlow, an unknown type, and does nothing for the same type', async () => {
    const M = model([
      { paperlessId: 9001, documentType: PI, processingState: 'sent', kashflowPurchaseId: 14937, kashflowPurchaseNumber: 1234 },
      { paperlessId: 9002, documentType: PI, processingState: 'awaiting_entry' },
    ]);
    const sent = await typeSvc.changeDocumentType(M, 9001, 2, JACK, deps());
    assert.equal(sent.reason, 'in-kashflow');
    assert.match(sent.message, /purchase #1234\. Unlink it/);
    assert.equal((await typeSvc.changeDocumentType(M, 9002, 99, JACK, deps())).reason, 'invalid-type');
    assert.deepEqual(await typeSvc.changeDocumentType(M, 9002, 1, JACK, deps()), { ok: true, changed: false, to: 'Purchase Invoice' });
    assert.deepEqual(patches(), [], 'Paperless untouched');
  });

  it('lists the Paperless types, falling back to the known ones when Paperless is down', async () => {
    assert.deepEqual((await typeSvc.documentTypeOptions({ api })).map((t) => t.name),
      ['Bank Statement', 'Purchase Invoice', 'Remittance Advice', 'Subcontractor Invoice', 'Supplier Statement']);
    const down = { listDocumentTypes: async () => { throw new Error('ECONNREFUSED'); } };
    assert.deepEqual((await typeSvc.documentTypeOptions({ api: down })).map((t) => t.id).sort(), [1, 2, 3, 4]);
  });
});

describe('type picker and concern on the pages', () => {
  const partial = path.resolve('mongoose/views/tailwindcss/partials/_documentType.ejs');
  const types = [PI, STATEMENT, SI];
  const render = (doc, back = 'entry') => ejs.renderFile(partial, { doc: { paperlessId: 7, ...doc }, documentTypes: types, back, csrfToken: 't' });

  it('offers every type, the current one selected, and posts to Paperless via hcs-app', async () => {
    const html = await render({ documentType: PI, processingState: 'awaiting_entry' });
    assert.match(html, /action="\/paperless\/ocr\/7\/type"/);
    assert.match(html, /<option value="1" selected>Purchase Invoice<\/option>/);
    assert.match(html, /<option value="2" >Supplier Statement<\/option>/);
    assert.match(html, /name="back" value="entry"/);
    assert.match(html, /name="_csrf" value="t"/);
  });

  it('shows the concern with "The type is right", but not for a document with no type', async () => {
    const concern = { code: 'looks-statement', message: 'It reads like a supplier statement.' };
    const html = await render({ documentType: PI, processingState: 'awaiting_entry', typeCheck: { open: true, concern } });
    assert.match(html, /Check the type\.<\/strong> It reads like a supplier statement\./);
    assert.match(html, /action="\/paperless\/ocr\/7\/type-confirmed"/);
    const untyped = await render({ documentType: null, typeCheck: { open: true, concern: { code: 'untyped', message: 'No type.' } } });
    assert.match(untyped, /Choose a type…/);
    assert.ok(!untyped.includes('type-confirmed'));
  });

  it("can't change an invoice in KashFlow", async () => {
    const html = await render({ documentType: PI, processingState: 'sent', kashflowPurchaseId: 1 });
    assert.ok(!html.includes('/type"'));
    assert.match(html, /in KashFlow, so the type can't change/);
  });

  it('is on the entry and details pages, and the queue lists why', () => {
    const read = (p) => fs.readFileSync(path.resolve(p), 'utf8');
    assert.match(read('mongoose/views/tailwindcss/paperless/entry.ejs'), /include\('\.\.\/partials\/_documentType', \{ doc, documentTypes: locals\.documentTypes, back: 'entry' \}\)/);
    assert.match(read('mongoose/views/tailwindcss/paperless/read.ejs'), /include\('\.\.\/partials\/_documentType', \{ doc, documentTypes: locals\.documentTypes, back: 'details' \}\)/);
    assert.match(read('mongoose/views/tailwindcss/paperless/queue.ejs'), /d\.typeCheck\?\.concern\?\.message/);
  });
});

describe('wiring', () => {
  it('routes are admin-only and go back where they came from', () => {
    const routes = fs.readFileSync(path.resolve('mongoose/routes/paperlessRoutes.js'), 'utf8');
    assert.match(routes, /router\.post\("\/paperless\/ocr\/:paperlessId\/type", \.\.\.docs\("edit"\), typeCtrl\.postType\)/);
    assert.match(routes, /router\.post\("\/paperless\/ocr\/:paperlessId\/type-confirmed", \.\.\.docs\("edit"\), typeCtrl\.postTypeConfirmed\)/);
    const src = fs.readFileSync(path.resolve('mongoose/config/rolePermissionsConfig.js'), 'utf8');
    assert.match(src, /'\/paperless\/ocr\/:paperlessId\/type':\s+\['admin'\]/);
    assert.match(src, /'\/paperless\/ocr\/:paperlessId\/type-confirmed': \['admin'\]/);
    assert.equal(backUrl('details', 7), '/paperless/ocr/7');
    assert.equal(backUrl('check-type', 7), '/paperless/queues/check-type');
    assert.equal(backUrl('https://evil.example', 7), '/paperless/ocr/7/entry');
  });

  it('closes as soon as a state change settles it (#267)', async () => {
    const M = model([{ paperlessId: 1, documentType: PI, processingState: 'awaiting_entry', ocrText: 'CREDIT NOTE Credit Number 02003407' }]);
    await refreshTypeCheck(M, 1, { now: NOW });
    assert.equal(M.docs[0].typeCheck.concern.code, 'looks-credit-note');
    assert.equal(M.docs[0].typeCheck.open, true);

    const res = await transition(M, 1, 'flag_credit_note', JACK);
    assert.equal(res.ok, true, res.message);
    assert.equal(M.docs[0].processingState, 'manual_kashflow');
    assert.equal(M.docs[0].typeCheck.open, false, 'no wait for the hourly sweep');
  });

  it('checks on every ingest and reading, and hourly', () => {
    const read = (p) => fs.readFileSync(path.resolve(p), 'utf8');
    assert.match(read('mongoose/services/paperless/documentIngestService.js'), /await refreshTypeCheck\(OcrDocument, paperlessId, \{ now \}\)/);
    assert.match(read('mongoose/services/paperless/documentReadingService.js'), /await refreshTypeCheck\(OcrDocument, paperlessId\)/);
    assert.match(read('mongoose/services/jobRegistry.js'), /scheduler\.register\('paperless-type-check'/);
  });
});
