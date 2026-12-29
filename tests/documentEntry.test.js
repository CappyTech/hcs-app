import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Writable } from 'node:stream';
import { createRequire } from 'node:module';
import mongoose from 'mongoose';

process.env.PAPERLESS_URL = 'mock';

import entrySvc from '../mongoose/services/paperless/documentEntryService.js';
import { customFieldsWithEntry } from '../mongoose/services/paperless/entryOverlay.js';
import { buildPurchaseDraftFromOcr, buildKashFlowPayloadFromDraft } from '../mongoose/services/paperless/purchaseDraftService.js';
import { makeGetFile } from '../mongoose/controllers/documentEntryController.js';
import mockPaperless from '../mongoose/services/paperless/mock/paperlessMockClient.js';
import fixtures from '../mongoose/services/paperless/mock/fixtures.js';

const require = createRequire(import.meta.url);
const ejs = require('ejs');

const {
  parseMoneyInput, parseDateInput, entryKind, parseEntryForm, completionErrors, consistencyWarnings,
  formValues, saveEntry, completeEntry, setCreditNote, reopenEntry, entryChanges, auditTimeline,
} = entrySvc;
const { makeMockClient, resetMockPaperless, mockPaperlessState } = mockPaperless;

/** H5: entry screen and viewer (PAPERLESS-MIGRATION.md H5; PB-2, PB-4, PB-5, PB-9, PB-12). */

const PI = { id: 1, name: 'Purchase Invoice' };
const SI = { id: 3, name: 'Subcontractor Invoice' };
const STATEMENT = { id: 2, name: 'Supplier Statement' };
const BANK = { id: 4, name: 'Bank Statement' };
const REMITTANCE = { id: 5, name: 'Remittance Advice' };

const user = { userId: new mongoose.Types.ObjectId(), name: 'bev', isAdmin: false };
const admin = { userId: new mongoose.Types.ObjectId(), name: 'jack', isAdmin: true };

// In-memory OcrDocument for the calls the services make
function fakeOcrDocument(docs) {
  const rows = docs.map((d) => structuredClone(d));
  const matches = (r, filter) => Object.entries(filter).every(([k, v]) => {
    const actual = r[k] ?? null;
    if (v && typeof v === 'object' && '$ne' in v) return actual !== v.$ne;
    return actual === v;
  });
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
          const r = rows.find((x) => matches(x, filter));
          if (!r) return null;
          Object.assign(r, structuredClone(update.$set || {}));
          for (const [k, v] of Object.entries(update.$push || {})) r[k] = [...(r[k] || []), ...(v.$each || [v])];
          return clone(r);
        },
      };
    },
  };
}

const fullEntry = () => ({
  invoiceNumber: 'INV-1001',
  invoiceDate: new Date('2026-09-01'),
  dueDate: null,
  totalGoods: 65,
  totalVat: 13,
  invoiceTotal: 78,
  lines: [{ description: 'Cement 25kg', quantity: 10, price: 6.5, total: 65, vatRate: 20 }],
  savedAt: new Date('2026-10-03T09:00:00Z'),
});

describe('parsing helpers', () => {
  it('reads money the ways people and Paperless write it', () => {
    assert.equal(parseMoneyInput('123.45'), 123.45);
    assert.equal(parseMoneyInput('GBP123.45'), 123.45);
    assert.equal(parseMoneyInput('£1,234.50'), 1234.5);
    assert.equal(parseMoneyInput('GBP-12.00'), -12);
    assert.equal(parseMoneyInput(''), null);
    assert.equal(parseMoneyInput(7), 7);
    assert.equal(typeof parseMoneyInput('12abc'), 'symbol', 'invalid');
  });

  it('reads <input type=date> values and rejects impossible dates', () => {
    assert.deepEqual(parseDateInput('2026-09-01'), new Date(Date.UTC(2026, 8, 1)));
    assert.equal(parseDateInput(''), null);
    assert.equal(typeof parseDateInput('2026-02-30'), 'symbol');
    assert.equal(typeof parseDateInput('01/09/2026'), 'symbol');
  });

  it('picks the form by document type (PB-2)', () => {
    assert.equal(entryKind({ documentType: PI }), 'invoice');
    assert.equal(entryKind({ documentType: SI }), 'invoice');
    assert.equal(entryKind({ documentType: BANK }), 'bank');
    assert.equal(entryKind({ documentType: STATEMENT }), 'statement');
    assert.equal(entryKind({ documentType: REMITTANCE }), null, 'remittances have no fields');
    assert.equal(entryKind({}), null);
  });
});

describe('parseEntryForm (every field in section 3)', () => {
  it('takes the invoice header and lines', () => {
    const { entry, errors } = parseEntryForm({
      invoiceNumber: ' NPH-778 ', invoiceDate: '2026-09-05', dueDate: '2026-10-05',
      totalGoods: 'GBP200.00', totalVat: '40', invoiceTotal: '£240.00',
      lines: [
        { description: 'Excavator hire 1 week', quantity: '1', price: '200', total: '200', vatRate: '20' },
        { description: '', quantity: '', price: '', total: '', vatRate: '' },
      ],
    }, 'invoice');
    assert.deepEqual(errors, {});
    assert.equal(entry.invoiceNumber, 'NPH-778');
    assert.deepEqual(entry.invoiceDate, new Date(Date.UTC(2026, 8, 5)));
    assert.deepEqual(entry.dueDate, new Date(Date.UTC(2026, 9, 5)));
    assert.deepEqual([entry.totalGoods, entry.totalVat, entry.invoiceTotal], [200, 40, 240]);
    assert.deepEqual(entry.lines, [{ description: 'Excavator hire 1 week', quantity: 1, price: 200, total: 200, vatRate: 20 }], 'blank line dropped');
  });

  it('takes more than 7 lines, including past qs\'s 20-index array limit', () => {
    const lines = {};
    for (let i = 0; i < 25; i++) lines[i] = { description: `Item ${i + 1}`, total: String(i + 1) };
    const { entry } = parseEntryForm({ lines }, 'invoice');
    assert.equal(entry.lines.length, 25);
    assert.equal(entry.lines[24].description, 'Item 25');
  });

  it('works out a missing line total from quantity × price', () => {
    const { entry } = parseEntryForm({ lines: [{ description: 'Screws', quantity: '3', price: '1.335' }] }, 'invoice');
    assert.equal(entry.lines[0].price, 1.335, 'unit price keeps its decimals');
    assert.equal(entry.lines[0].total, 4.01);
  });

  it('reports bad values per field and keeps going', () => {
    const { errors } = parseEntryForm({
      invoiceDate: '31/09/2026', totalGoods: 'lots',
      lines: [{ description: 'x', quantity: 'two', vatRate: '120' }],
    }, 'invoice');
    assert.deepEqual(Object.keys(errors).sort(), ['invoiceDate', 'lines.0.quantity', 'lines.0.vatRate', 'totalGoods']);
  });

  it('refuses a VAT amount in VAT %, and says why', () => {
    const { entry, errors } = parseEntryForm({
      invoiceNumber: 'A1', lines: [
        { description: 'Cement', quantity: '1', price: '28.09', total: '28.09', vatRate: '5.62' },
        { description: 'Sand', quantity: '1', price: '10', total: '10', vatRate: '3' },
        { description: 'Bricks', quantity: '1', price: '10', total: '10', vatRate: '20%' },
      ],
    }, 'invoice');
    assert.equal(errors['lines.0.vatRate'], 'Line 1 VAT % is "5.62". VAT % is a percentage (0, 5, 20), not an amount.');
    assert.match(errors['lines.1.vatRate'], /Line 2 VAT % is "3"/);
    assert.equal(errors['lines.2.vatRate'], undefined);
    assert.equal(entry.lines[2].vatRate, 20);
    // One saved before the guard is still warned about
    assert.match(consistencyWarnings({ lines: [{ total: 10, vatRate: 3 }] })[0], /Line 1 VAT % is "3"/);
  });

  it('takes the bank statement fields (53–57)', () => {
    const { entry, errors } = parseEntryForm({ bank: {
      accountId: '12', periodStart: '2026-09-01', periodEnd: '2026-09-30', openingBalance: '1,000.00', closingBalance: '1250',
    } }, 'bank');
    assert.deepEqual(errors, {});
    assert.deepEqual(entry.bank, {
      accountId: 12, periodStart: new Date(Date.UTC(2026, 8, 1)), periodEnd: new Date(Date.UTC(2026, 8, 30)),
      openingBalance: 1000, closingBalance: 1250,
    });
    assert.ok(parseEntryForm({ bank: { periodStart: '2026-09-30', periodEnd: '2026-09-01' } }, 'bank').errors['bank.periodEnd']);
  });
});

describe('completion rules and totals', () => {
  it('needs number, date, total and one usable line before Complete entry', () => {
    assert.deepEqual(completionErrors(fullEntry()), {});
    assert.deepEqual(Object.keys(completionErrors({ lines: [{ description: 'x' }] })).sort(), ['invoiceDate', 'invoiceNumber', 'invoiceTotal', 'lines']);
    assert.ok(completionErrors(null).form);
  });

  it('warns when the totals do not add up', () => {
    assert.deepEqual(consistencyWarnings(fullEntry()), []);
    const bad = { ...fullEntry(), totalGoods: 60, invoiceTotal: 80, lines: [{ quantity: 10, price: 6.5, total: 64 }] };
    const w = consistencyWarnings(bad);
    assert.equal(w.length, 4);
    assert.match(w[0], /Line 1: 10 × 6\.50 is 65\.00, not 64\.00/);
    assert.match(w[1], /Line totals add up to 64\.00, but total goods is 60\.00/);
    assert.match(w[2], /Line 1 has no VAT %/);
    assert.match(w[3], /not the invoice total 80\.00/);
  });

  it('allows for a per-thousand price kept to 4 places', () => {
    // 794.51 per thousand → 0.7945 a brick; 5,000 × 0.7945 = 3972.50 against 3972.55
    const bricks = (quantity, total) => consistencyWarnings({ lines: [{ quantity, price: 0.7945, total }] });
    assert.deepEqual(bricks(1, 0.79), []);
    assert.deepEqual(bricks(5000, 3972.55), []);
    assert.equal(bricks(1, 794.51).length, 1);
    assert.equal(bricks(5000, 3980).length, 1);
  });

  it('warns when VAT at the line rates is not the total VAT, allowing a penny a line', () => {
    const lines = [{ total: 22.44, vatRate: 20 }, { total: 15.74, vatRate: 20 }];
    const base = { totalGoods: 38.18, invoiceTotal: 45.82, lines };
    assert.deepEqual(consistencyWarnings({ ...base, totalVat: 7.64 }), []); // 7.636, rounded on the total
    assert.deepEqual(consistencyWarnings({ ...base, totalVat: 7.65, invoiceTotal: 45.83 }), []); // rounded per line
    const w = consistencyWarnings({ ...base, totalVat: 6.36, invoiceTotal: 44.54 });
    assert.deepEqual(w, ['VAT at the line rates comes to 7.64, but total VAT is 6.36.']);
    // A line with no rate goes to KashFlow at 0%, so it is named when that leaves VAT out
    assert.deepEqual(consistencyWarnings({ ...base, totalVat: 7.64, lines: [lines[0], { total: 15.74, vatRate: null }] }), [
      'Line 2 has no VAT %, so it counts as 0%. VAT at the line rates comes to 4.49, but total VAT is 7.64.',
    ]);
    assert.deepEqual(consistencyWarnings({ ...base, totalVat: 4.49, invoiceTotal: 42.67, lines: [lines[0], { total: 15.74, vatRate: null }] }), []);
  });

  it('accepts a credit note with negative totals', () => {
    const cn = { ...fullEntry(), totalGoods: -10, totalVat: -2, invoiceTotal: -12, lines: [{ description: 'Returned goods', total: -10 }] };
    assert.deepEqual(completionErrors(cn), {});
    assert.deepEqual(consistencyWarnings(cn), []);
  });
});

describe('formValues', () => {
  const asOcr = (d) => ({
    paperlessId: d.id,
    documentType: fixtures.DOCUMENT_TYPES.find((t) => t.id === d.document_type),
    customFields: d.custom_fields.map((e) => ({ fieldId: e.field, fieldName: fixtures.CUSTOM_FIELDS.find((f) => f.id === e.field)?.name, value: e.value })),
  });

  it('fills the form from the Paperless custom fields when nothing is saved in hcs-app', () => {
    const v = formValues(asOcr(fixtures.DOCUMENTS.find((d) => d.id === 9002)));
    assert.equal(v.source, 'paperless');
    assert.equal(v.invoiceNumber, 'NPH-778');
    assert.equal(v.invoiceDate, '2026-09-05');
    assert.deepEqual([v.totalGoods, v.totalVat, v.invoiceTotal], [200, 40, 240]);
    assert.deepEqual(v.lines, [{ description: 'Excavator hire 1 week', quantity: 1, price: 200, total: 200, vatRate: 20 }]);
  });

  it('uses the hcs-app entry once one is saved', () => {
    const v = formValues({ documentType: PI, customFields: [{ fieldName: 'Invoice Number', value: 'OLD' }], entry: fullEntry() });
    assert.equal(v.source, 'hcs-app');
    assert.equal(v.invoiceNumber, 'INV-1001');
    assert.equal(v.invoiceDate, '2026-09-01');
  });
});

describe('KashFlow draft reads the hcs-app entry first (decision: Mongo only)', () => {
  const paperlessFields = [
    { fieldName: 'Invoice Number', value: 'FROM-PAPERLESS' },
    { fieldName: 'Invoice Due Date', value: '2026-10-31' },
    { fieldName: 'Description_Line1', value: 'Paperless line 1' },
    { fieldName: 'Total_Line1', value: 'GBP1.00' },
    { fieldName: 'Description_Line2', value: 'Paperless line 2' },
    { fieldName: 'Total_Line2', value: 'GBP2.00' },
  ];

  it('puts entry fields first and drops Paperless lines when the entry has its own', () => {
    const cf = customFieldsWithEntry({ customFields: paperlessFields, entry: fullEntry() });
    assert.equal(cf[0].fieldName, 'Invoice Number');
    assert.equal(cf[0].value, 'INV-1001');
    assert.ok(!cf.some((f) => f.value === 'Paperless line 2'));
    assert.ok(cf.some((f) => f.fieldName === 'Invoice Due Date' && f.value === '2026-10-31'), 'a blank entry field falls back');
  });

  it('builds the draft from the entry', () => {
    const draft = buildPurchaseDraftFromOcr({ paperlessId: 1, correspondent: { name: 'Acme' }, customFields: paperlessFields, entry: fullEntry() });
    assert.equal(draft.SupplierReference, 'INV-1001');
    assert.equal(draft.GrossAmount, 78);
    assert.equal(draft.LineItems.length, 1);
    assert.equal(draft.LineItems[0].Description, 'Cement 25kg');
  });

  it('leaves documents with no hcs-app entry exactly as before', () => {
    const ocr = { paperlessId: 1, correspondent: { name: 'Acme' }, customFields: paperlessFields };
    assert.equal(customFieldsWithEntry(ocr), paperlessFields);
    assert.equal(buildPurchaseDraftFromOcr(ocr).SupplierReference, 'FROM-PAPERLESS');
  });
});

describe('saveEntry', () => {
  it('stores the entry with who and when', async () => {
    const M = fakeOcrDocument([{ paperlessId: 1, documentType: PI, processingState: 'awaiting_entry' }]);
    const r = await saveEntry(M, 1, { invoiceNumber: 'A1' }, user, { now: new Date('2026-10-03T10:00:00Z') });
    assert.equal(r.ok, true);
    assert.equal(M.rows[0].entry.invoiceNumber, 'A1');
    assert.ok(M.rows[0].entry.savedBy.userId, 'who saved it is stored');
    assert.deepEqual(M.rows[0].entry.savedAt, new Date('2026-10-03T10:00:00Z'));
    assert.equal(M.rows[0].entry.savedBy.name, 'bev');
  });

  it('records what each save changed in processingHistory, and nothing for a save that changed nothing', async () => {
    const M = fakeOcrDocument([{ paperlessId: 1, documentType: PI, processingState: 'awaiting_entry' }]);
    await saveEntry(M, 1, { invoiceNumber: 'A1', lines: [{ description: 'Cement', total: 10 }] }, user, { now: new Date('2026-10-03T10:00:00Z') });
    assert.equal(M.rows[0].processingHistory.length, 1);
    assert.deepEqual(M.rows[0].processingHistory[0], {
      field: 'entry', from: null, to: null, action: 'save_entry', at: new Date('2026-10-03T10:00:00Z'),
      by: { userId: user.userId, name: 'bev' }, note: 'First save: invoice number, line 1 added',
    });
    await saveEntry(M, 1, { invoiceNumber: 'A1', lines: [{ description: 'Cement', total: 10 }] }, user);
    assert.equal(M.rows[0].processingHistory.length, 1, 'nothing changed, nothing logged');
    await saveEntry(M, 1, { invoiceNumber: 'A2', totalVat: 2, lines: [{ description: 'Cement', total: 12 }, { description: 'Sand', total: 3 }] }, user);
    assert.equal(M.rows[0].processingHistory[1].note, 'Changed invoice number, total VAT, line 1, line 2 added');
    await saveEntry(M, 1, { invoiceNumber: 'A2', totalVat: 2, lines: [{ description: 'Cement', total: 12 }] }, user);
    assert.equal(M.rows[0].processingHistory[2].note, 'Changed line 2 removed');
  });

  it('entryChanges names bank statement fields too', () => {
    assert.deepEqual(entryChanges(null, { bank: { accountId: 1, periodStart: new Date('2026-09-01') } }), ['bank account', 'period start']);
    assert.deepEqual(entryChanges({ bank: { accountId: 1 } }, { bank: { accountId: 1 } }), []);
  });

  it('refuses once the invoice is in KashFlow, and for documents with no form', async () => {
    const M = fakeOcrDocument([
      { paperlessId: 1, documentType: PI, processingState: 'sent' },
      { paperlessId: 2, documentType: REMITTANCE },
      { paperlessId: 3, documentType: STATEMENT },
    ]);
    assert.equal((await saveEntry(M, 1, {}, user)).reason, 'locked');
    assert.equal((await saveEntry(M, 2, {}, user)).reason, 'no-form');
    assert.equal((await saveEntry(M, 3, {}, user)).reason, 'no-form');
  });
});

describe('auditTimeline (the admin Audit log tab)', () => {
  it('merges state changes, entry saves, readings and notifications, newest first, in words', () => {
    const doc = {
      processingHistory: [
        { field: 'processingState', from: null, to: 'awaiting_entry', action: 'initialise', at: new Date('2026-10-01T09:00:00Z'), by: { name: 'system' } },
        { field: 'entry', action: 'save_entry', at: new Date('2026-10-02T09:00:00Z'), by: { name: 'bev' }, note: 'First save: invoice number' },
        { field: 'processingState', from: 'awaiting_entry', to: 'entered', action: 'complete_entry', at: new Date('2026-10-03T09:00:00Z'), by: { name: 'bev' } },
        { field: 'excludedReason', from: null, to: 'not_for_kashflow', action: 'set_excluded', at: new Date('2026-10-04T09:00:00Z'), by: { name: 'jack' }, note: 'Paid with credit' },
      ],
      reading: { at: new Date('2026-10-01T10:00:00Z'), score: 3, lineCount: 2, usedLayout: true },
    };
    const rows = auditTimeline(doc, [
      { kind: 'invoice', status: 'shadow', createdAt: new Date('2026-10-03T09:00:01Z'), triggeredBy: { name: 'bev' } },
      { kind: 'new_doc', status: 'recorded', source: 'paperless', createdAt: new Date('2026-10-01T08:00:00Z'), channels: [{ channel: 'discord', status: 'failed', error: 'timeout' }] },
    ]);
    assert.deepEqual(rows.map((r) => [r.who, r.what, r.detail, r.kind]), [
      ['jack', 'Queue exclusion changed', 'in its queue → not for KashFlow. Paid with credit', 'state'],
      ['bev', 'Invoice emailed', 'would send', 'notify'],
      ['bev', 'Entry completed', 'Needs data entry → Ready for KashFlow', 'state'],
      ['bev', 'Entry saved', 'First save: invoice number', 'entry'],
      ['hcs-app', 'Read from the PDF', "Using this supplier's layout, found 3 of 3 header fields, 2 lines", 'read'],
      ['system', 'Classified', 'no state → Needs data entry', 'state'],
      ['Paperless', 'New document posted', 'recorded from Paperless; discord: timeout', 'notify'],
    ]);
    assert.deepEqual(auditTimeline({}, []), []);
  });

  it('adds what the KashFlow sync changed on the linked purchase', () => {
    const rows = auditTimeline({}, [], [
      { action: 'create', timestamp: new Date('2026-11-02T19:00:00Z') },
      {
        action: 'update', timestamp: new Date('2026-11-10T09:00:00Z'), changes: [
          { path: 'Status', before: 'Unpaid', after: 'Paid', type: 'changed' },
          { path: 'TotalPaidAmount', before: 0, after: 120.5, type: 'changed' },
          { path: 'PaymentLines[Id=9]', before: null, after: { Id: 9, Amount: 120.5, Date: '2026-11-09T00:00:00' }, type: 'added' },
          { path: 'LineItems[Id=501].Quantity', before: 1, after: 2, type: 'changed' },
          { path: 'PaidDate', before: null, after: '2026-11-09T00:00:00', type: 'added' },
        ],
      },
    ]);
    assert.deepEqual(rows.map((r) => [r.who, r.what, r.detail, r.kind]), [
      ['KashFlow sync', 'Changed in KashFlow', 'Status Unpaid → Paid; Paid 0 → 120.50; payment added: 120.50 on 09/11/2026; line quantity 1 → 2; Paid date set to 09/11/2026', 'sync'],
      ['KashFlow sync', 'First synced from KashFlow', '', 'sync'],
    ]);
  });

  it('cuts a long sync change list short', () => {
    const changes = Array.from({ length: 8 }, (_, i) => ({ path: `Field${i}`, before: i, after: i + 1, type: 'changed' }));
    assert.match(entrySvc.describeSyncChanges(changes), /; and 2 more$/);
  });

  it('reads the linked purchase rows from audit_log, and nothing when unlinked', async () => {
    let query;
    const col = { find: (q) => { query = q; return { project: () => ({ sort: () => ({ limit: () => ({ toArray: async () => [{ action: 'create' }] }) }) }) }; } };
    assert.deepEqual(await entrySvc.kashflowSyncHistory(col, 4321), [{ action: 'create' }]);
    assert.deepEqual(query, { collection: 'purchases', documentId: 4321 });
    assert.deepEqual(await entrySvc.kashflowSyncHistory(col, null), []);
    assert.deepEqual(await entrySvc.kashflowSyncHistory(null, 4321), []);
  });
});

describe('actions against the mock Paperless', () => {
  beforeEach(() => resetMockPaperless());
  const tagsOf = (id) => mockPaperlessState().documents.find((d) => d.id === id).tags;
  const cfOf = (id, fid) => mockPaperlessState().documents.find((d) => d.id === id).custom_fields.find((e) => e.field === fid)?.value;

  it('Complete entry moves to entered, adds "data entry done" and takes it out of the inbox, leaving other tags (PB-5)', async () => {
    const M = fakeOcrDocument([{ paperlessId: 9001, documentType: PI, approval: { status: 'approved' }, processingState: 'awaiting_entry', entry: fullEntry() }]);
    const r = await completeEntry(M, 9001, user);
    assert.equal(r.ok, true);
    assert.equal(r.paperlessWarning, null);
    assert.equal(M.rows[0].processingState, 'entered');
    assert.deepEqual(tagsOf(9001).sort((a, b) => a - b), [1, 16]);
    assert.equal((await completeEntry(M, 9001, user)).reason, 'invalid-state', 'completing twice does nothing');
  });

  it('Complete entry refuses an incomplete entry', async () => {
    const M = fakeOcrDocument([{ paperlessId: 9001, documentType: PI, approval: { status: 'approved' }, processingState: 'awaiting_entry', entry: { invoiceNumber: 'X', savedAt: new Date() } }]);
    const r = await completeEntry(M, 9001, user);
    assert.equal(r.reason, 'incomplete');
    assert.ok(r.errors.invoiceDate);
    assert.equal(M.rows[0].processingState, 'awaiting_entry');
    assert.deepEqual(mockPaperlessState().calls.filter((c) => c.method !== 'GET'), []);
  });

  it('keeps the state change and warns when Paperless cannot be tagged', async () => {
    const M = fakeOcrDocument([{ paperlessId: 9001, documentType: PI, approval: { status: 'approved' }, processingState: 'awaiting_entry', entry: fullEntry() }]);
    const r = await completeEntry(M, 9001, user, { modifyTags: async () => { throw new Error('down'); } });
    assert.equal(r.ok, true);
    assert.equal(M.rows[0].processingState, 'entered');
    assert.match(r.paperlessWarning, /Add the "data entry done" tag in Paperless/);
  });

  it('Credit note sets manual_kashflow and Credit Note in Paperless; only an admin can undo it (PB-9, PB-12)', async () => {
    const M = fakeOcrDocument([{ paperlessId: 9003, documentType: PI, approval: { status: 'approved' }, processingState: 'awaiting_entry' }]);
    const on = await setCreditNote(M, 9003, true, user);
    assert.equal(on.ok, true);
    assert.equal(M.rows[0].processingState, 'manual_kashflow');
    assert.equal(M.rows[0].creditNote, true);
    assert.equal(cfOf(9003, 58), true, 'a boolean: Paperless refuses "true" (#253)');

    assert.equal((await setCreditNote(M, 9003, false, user)).reason, 'forbidden');
    const off = await setCreditNote(M, 9003, false, admin);
    assert.equal(off.ok, true);
    assert.equal(M.rows[0].processingState, 'awaiting_entry');
    assert.equal(cfOf(9003, 58), false);
  });

  it('will not flag an invoice already in KashFlow', async () => {
    const M = fakeOcrDocument([{ paperlessId: 9003, documentType: PI, approval: { status: 'approved' }, processingState: 'sent' }]);
    assert.equal((await setCreditNote(M, 9003, true, user)).reason, 'invalid-state');
  });

  it('Reopen (admin) sends it back and removes "data entry done"', async () => {
    const M = fakeOcrDocument([{ paperlessId: 9002, documentType: PI, approval: { status: 'approved' }, processingState: 'entered' }]);
    assert.equal((await reopenEntry(M, 9002, user)).reason, 'forbidden');
    const r = await reopenEntry(M, 9002, admin);
    assert.equal(r.ok, true);
    assert.equal(M.rows[0].processingState, 'awaiting_entry');
    assert.ok(!tagsOf(9002).includes(1));
    assert.ok(tagsOf(9002).includes(19), 'notified/john kept, so the invoice is not emailed twice');
  });

  it('entry actions are refused before approval', async () => {
    const { markReviewed, setNotForKashflow } = entrySvc;
    for (const approval of [{ status: 'pending' }, { status: 'rejected', reason: 'Not ours' }, undefined]) {
      const M = fakeOcrDocument([
        { paperlessId: 9001, documentType: PI, approval, processingState: 'awaiting_entry', entry: fullEntry(), excludedReason: null, creditNote: false },
        { paperlessId: 9010, documentType: STATEMENT, approval, statementReviewed: false },
      ]);
      const before = structuredClone(M.rows);
      const calls = [];
      const deps = { modifyTags: async (...a) => { calls.push(a); }, setFields: async (...a) => { calls.push(a); }, notify: async (...a) => { calls.push(a); } };
      const results = [
        await completeEntry(M, 9001, user, deps),
        await setCreditNote(M, 9001, true, user, deps),
        await setNotForKashflow(M, 9001, { flag: true, note: 'Paid with store credit' }, admin, deps),
        await markReviewed(M, 9010, user, deps),
      ];
      for (const r of results) {
        assert.equal(r.ok, false);
        assert.equal(r.reason, 'not-approved');
        assert.match(r.message, /^Approve it first/);
      }
      assert.deepEqual(M.rows, before, 'nothing written');
      assert.deepEqual(calls, [], 'nothing sent to Paperless');
    }
    assert.match((await completeEntry(fakeOcrDocument([{ paperlessId: 1, documentType: PI, approval: { status: 'rejected' }, processingState: 'awaiting_entry' }]), 1, user)).message, /rejected/);
  });

  it('unticking a credit note is not held back by approval', async () => {
    const M = fakeOcrDocument([{ paperlessId: 9001, documentType: PI, approval: null, processingState: 'entered' }]);
    // Unflagging a credit note (admin) is not guarded
    M.rows[0].processingState = 'manual_kashflow'; M.rows[0].creditNote = true;
    const r = await setCreditNote(M, 9001, false, admin, { setFields: async () => {}, notify: async () => {} });
    assert.equal(r.ok, true);
  });
});

describe('PDF file proxy and fixture PDFs', () => {
  beforeEach(() => resetMockPaperless());

  class FakeRes extends Writable {
    constructor() { super(); this.chunks = []; this.headers = {}; this.statusCode = 200; }
    _write(chunk, _enc, cb) { this.chunks.push(chunk); cb(); }
    status(c) { this.statusCode = c; return this; }
    set(h, v) { if (typeof h === 'object') Object.assign(this.headers, h); else this.headers[h] = v; return this; }
    type(t) { this.headers['Content-Type'] = t; return this; }
    send(b) { this.chunks.push(Buffer.from(String(b))); this.end(); return this; }
    get body() { return Buffer.concat(this.chunks); }
  }

  it('streams the PDF from Paperless with safe headers', async () => {
    const res = new FakeRes();
    await makeGetFile({ makeClient: makeMockClient })({ params: { paperlessId: '9001' } }, res);
    assert.equal(res.statusCode, 200);
    assert.equal(res.headers['Content-Type'], 'application/pdf');
    assert.match(res.headers['Content-Disposition'], /^inline; filename="document-9001\.pdf"$/);
    assert.equal(res.headers['X-Content-Type-Options'], 'nosniff');
    assert.equal(res.body.subarray(0, 5).toString(), '%PDF-');
    assert.ok(mockPaperlessState().calls.some((c) => c.path === '/documents/9001/preview/'));
  });

  it('404s for a document Paperless does not have, and 502s when Paperless fails', async () => {
    let res = new FakeRes();
    await makeGetFile({ makeClient: makeMockClient })({ params: { paperlessId: '424242' } }, res);
    assert.equal(res.statusCode, 404);
    mockPaperlessState().failNext.add('getDocumentFile');
    res = new FakeRes();
    await makeGetFile({ makeClient: makeMockClient })({ params: { paperlessId: '9001' } }, res);
    assert.equal(res.statusCode, 502);
    res = new FakeRes();
    await makeGetFile({ makeClient: makeMockClient })({ params: { paperlessId: 'abc' } }, res);
    assert.equal(res.statusCode, 404);
  });

  it('text can be copied out of every fixture PDF (PDF.js text layer source)', async () => {
    const pdfjs = await import('pdfjs-dist/legacy/build/pdf.mjs');
    const client = makeMockClient();
    for (const d of fixtures.DOCUMENTS) {
      const { stream } = await client.getDocumentFile(d.id);
      const chunks = [];
      for await (const c of stream) chunks.push(c);
      const task = pdfjs.getDocument({ data: new Uint8Array(Buffer.concat(chunks)), isEvalSupported: false, disableFontFace: true, standardFontDataUrl: `${path.resolve('node_modules/pdfjs-dist/standard_fonts').split(path.sep).join('/')}/` });
      const pdf = await task.promise;
      const page = await pdf.getPage(1);
      const text = (await page.getTextContent()).items.map((i) => i.str).join('\n');
      const firstLine = d.content.split('\n')[1];
      assert.ok(text.includes(firstLine), `#${d.id}: "${firstLine}" not found in the text layer`);
      await task.destroy();
    }
  });
});

describe('subcontractor invoices: labour and materials lines', () => {
  const { isSubcontractorEntry, cisDeduction, lineRole } = entrySvc;
  const sub = { subcontractor: true };

  it('is a subcontractor entry only for a Subcontractor Invoice', () => {
    assert.equal(isSubcontractorEntry({ documentType: SI }), true);
    assert.equal(isSubcontractorEntry({ documentType: PI }), false);
    assert.equal(isSubcontractorEntry({ documentType: STATEMENT }), false);
  });

  it('keeps every line, each marked labour or materials, and totals them by role', () => {
    const { entry, errors } = parseEntryForm({
      invoiceNumber: 'SUB-1', invoiceDate: '2026-10-28', totalGoods: '1250', totalVat: '0', invoiceTotal: '1250',
      lines: [
        { description: 'Brickwork plot 4', quantity: '2', price: '400', role: 'labour' },
        { description: 'Mortar', total: '200', role: 'materials' },
        { description: 'Pointing', total: '250', role: 'labour' },
        { description: '', total: '', role: 'labour' },
      ],
    }, 'invoice', sub);
    assert.deepEqual(errors, {});
    assert.deepEqual(entry.lines.map((l) => [l.description, l.total, l.role]), [['Brickwork plot 4', 800, 'labour'], ['Mortar', 200, 'materials'], ['Pointing', 250, 'labour']], 'a blank line is still removed despite its role');
    assert.deepEqual([entry.labour, entry.materials, entry.totalGoods], [1050, 200, 1250]);
    assert.deepEqual(completionErrors(entry), {});
    assert.deepEqual(consistencyWarnings(entry), []);
  });

  it('guesses a missing role from the description', () => {
    assert.equal(lineRole(undefined, 'Materials as agreed'), 'materials');
    assert.equal(lineRole('', 'Labour week 43'), 'labour');
    assert.equal(lineRole('materials', 'Labour'), 'materials', 'a chosen role wins');
    assert.equal(lineRole('bogus', null), 'labour');
  });

  it('gives a purchase invoice no roles or labour totals', () => {
    const { entry } = parseEntryForm({ lines: [{ description: 'Materials', total: '5', role: 'materials' }] }, 'invoice');
    assert.equal(entry.lines[0].role, undefined);
    assert.equal(entry.labour, undefined);
  });

  it('shows roles on the form, guessing them for lines saved or keyed in Paperless before roles', () => {
    const lines = [{ description: 'Labour wk 43', total: 800 }, { description: 'Materials', total: 120 }];
    const v = formValues({ documentType: SI, entry: { invoiceNumber: '9', lines, savedAt: new Date() } });
    assert.deepEqual(v.lines.map((l) => l.role), ['labour', 'materials']);
    assert.deepEqual([v.labour, v.materials], [800, 120]);
    const fromPaperless = formValues({ documentType: SI, customFields: [{ fieldName: 'Description_Line1', value: 'Labour' }, { fieldName: 'Total_Line1', value: 'GBP300.00' }] });
    assert.deepEqual([fromPaperless.lines[0].role, fromPaperless.labour, fromPaperless.materials], ['labour', 300, null]);
    assert.equal(formValues({ documentType: PI, entry: { lines, savedAt: new Date() } }).labour, undefined);
  });

  it('works out the CIS deduction on labour from the supplier rate', () => {
    assert.deepEqual(cisDeduction({ labour: 1000, invoiceTotal: 1440 }, 20), { ratePct: 20, deduction: 200, payable: 1240 });
    assert.deepEqual(cisDeduction({ labour: '1,000.00', invoiceTotal: '' }, 0.3), { ratePct: 30, deduction: 300, payable: null });
    assert.deepEqual(cisDeduction({ labour: 1000 }, 0), { ratePct: 0, deduction: 0, payable: null });
    assert.equal(cisDeduction({ labour: null }, 20), null);
    assert.equal(cisDeduction({ labour: 100 }, null), null);
  });

  it('passes each line\'s role to the KashFlow draft, but not to KashFlow', () => {
    const { entry } = parseEntryForm({
      invoiceNumber: 'SUB-1', totalGoods: '1200', totalVat: '0', invoiceTotal: '1200',
      lines: [{ description: 'Groundworks', total: '1000', role: 'labour' }, { description: 'Hardcore', total: '200', role: 'materials' }],
    }, 'invoice', sub);
    const draft = buildPurchaseDraftFromOcr({ customFields: [], entry: { ...entry, savedAt: new Date() } });
    assert.deepEqual(draft.LineItems.map((li) => [li.Description, li.Role]), [['Groundworks', 'labour'], ['Hardcore', 'materials']]);
    const payload = buildKashFlowPayloadFromDraft(draft);
    assert.ok(payload.LineItems.every((li) => !('Role' in li)));
  });
});

describe('subcontractor invoices: the three VAT cases', () => {
  const { vatCase } = entrySvc;
  const registered = { Name: 'A Sub', VatNumber: 'GB123456789', IsCISReverseCharge: true };
  const unregistered = { Name: 'A Sub', VatNumber: '', IsCISReverseCharge: false };
  const rcText = 'Reverse charge: customer to account for VAT to HMRC';

  it('1. not VAT-registered: no VAT number anywhere and no VAT is right; VAT entered is wrong', () => {
    const ok = vatCase({ supplier: unregistered, totalVat: '0', lines: [{ total: 300, vatRate: 0 }] });
    assert.deepEqual([ok.case, ok.tone], ['not_registered', 'green']);
    const bad = vatCase({ supplier: unregistered, totalVat: '60' });
    assert.deepEqual([bad.case, bad.tone], ['not_registered', 'red']);
    assert.equal(vatCase({ supplier: unregistered, lines: [{ total: 100, vatRate: 20 }] }).tone, 'red', 'a line VAT % counts as charged');
  });

  it('2. reverse charge: VAT-registered, no VAT, says so, and KashFlow agrees', () => {
    const ok = vatCase({ supplier: registered, docVatNumbers: ['123 4567 89'], ocrText: rcText, totalVat: 0 });
    assert.deepEqual([ok.case, ok.tone, ok.items], ['reverse_charge', 'green', []]);
    // A VAT number on the document alone is enough to know they're registered
    assert.equal(vatCase({ supplier: null, docVatNumbers: ['987654321'], ocrText: rcText, totalVat: 0 }).case, 'reverse_charge');
  });

  it('2. reverse charge: flags missing wording, KashFlow not set, and a VAT number that differs', () => {
    const r = vatCase({ supplier: { ...registered, IsCISReverseCharge: false }, docVatNumbers: ['111111111'], totalVat: 0 });
    assert.deepEqual([r.case, r.tone], ['reverse_charge', 'amber']);
    assert.equal(r.items.length, 3);
    assert.match(r.items.join(' '), /doesn't say "reverse charge"/);
    assert.match(r.items.join(' '), /isn't the one KashFlow has/);
  });

  it('3. charged normally: VAT-registered and VAT charged is a warning naming the exceptions', () => {
    const r = vatCase({ supplier: registered, totalVat: '200' });
    assert.deepEqual([r.case, r.tone], ['charged', 'amber']);
    assert.match(r.text, /end user/);
    assert.match(r.items.join(' '), /KashFlow has this supplier set as CIS reverse charge/);
    const contradicts = vatCase({ supplier: registered, ocrText: rcText, totalVat: '200' });
    assert.deepEqual([contradicts.case, contradicts.tone], ['charged', 'red']);
  });

  it('waits for VAT to be entered, and says when the supplier is not matched', () => {
    const r = vatCase({ supplier: null });
    assert.equal(r.case, 'unknown');
    assert.match(r.items[0], /isn't matched in KashFlow/);
  });
});

describe('entry view', () => {
  const view = path.resolve('mongoose/views/tailwindcss/paperless/entry.ejs');
  const base = {
    title: 'INV-1001.pdf', csrfToken: 'tok', errors: {}, warnings: [], isAdmin: false, canApprove: false, locked: false, paperlessUiBase: 'https://docs.example.test', lineCount: 2,
  };
  const render = (doc, locals = {}) => ejs.renderFile(view, {
    ...base, doc, kind: entryKind(doc), values: formValues(doc), ...locals,
  });

  it('renders the viewer, OCR text and every invoice field', async () => {
    const doc = { paperlessId: 9001, title: 'INV-1001.pdf', documentType: PI, processingState: 'awaiting_entry', ocrText: 'Cement 25kg x 10', customFields: [] };
    const html = await render(doc);
    assert.match(html, /id="pdf-viewer" data-src="\/paperless\/ocr\/9001\/file"/);
    assert.match(html, /<script type="module" src="\/resources\/js\/document-viewer\.js"><\/script>/);
    assert.match(html, /Cement 25kg x 10/);
    for (const name of ['invoiceNumber', 'invoiceDate', 'dueDate', 'totalGoods', 'totalVat', 'invoiceTotal',
      'lines[0][description]', 'lines[0][quantity]', 'lines[0][price]', 'lines[0][total]', 'lines[0][vatRate]', 'lines[1][description]']) {
      assert.ok(html.includes(`name="${name}"`), `missing ${name}`);
    }
    assert.match(html, /value="complete"/);
    assert.match(html, /Mark as credit note/);
    assert.match(html, /name="_csrf"/);
  });

  it('offers the KashFlow supplier picker, and warns about a bad invoice', async () => {
    const doc = { paperlessId: 9001, documentType: PI, processingState: 'awaiting_entry', correspondent: { id: 2, name: 'Northern Plant Hire' }, customFields: [] };
    const html = await render(doc, {
      supplierOptions: [{ code: 'NPH01', label: 'Northern Plant Hire (NPH01)' }],
      legal: ['No invoice date on it.'],
    });
    assert.match(html, /action="\/paperless\/ocr\/9001\/supplier"/);
    assert.match(html, /<option value="Northern Plant Hire \(NPH01\)">/);
    assert.match(html, /Change supplier/);
    assert.match(html, /This may not be a valid invoice/);
    assert.match(html, /No invoice date on it\./);
    const locked = await render({ ...doc, processingState: 'sent' }, { locked: true, supplierOptions: [{ code: 'NPH01', label: 'Northern Plant Hire (NPH01)' }] });
    assert.ok(!locked.includes('/supplier"'), 'no picker once it is in KashFlow');
  });

  it('asks which supplier when two share the name', async () => {
    const doc = { paperlessId: 9001, documentType: PI, processingState: 'awaiting_entry', correspondent: { id: 3, name: 'Valley Tyres' }, customFields: [] };
    const supplierChoices = [
      { code: 'TYR01', label: 'Valley Tyres (TYR01)', archived: false },
      { code: 'TYR02', label: 'Valley Tyres (TYR02)', archived: false },
    ];
    const html = await render(doc, { supplierChoices, subcontractor: true, cis: { supplier: null } });
    assert.match(html, /2 KashFlow suppliers are called <strong>Valley Tyres<\/strong>/);
    assert.match(html, /name="supplier" value="Valley Tyres \(TYR01\)"/);
    assert.match(html, /name="supplier" value="Valley Tyres \(TYR02\)"/);
    assert.match(html, /pick which KashFlow supplier this is under Supplier/, 'CIS says why, not "doesn\'t match"');
    const locked = await render({ ...doc, processingState: 'sent' }, { locked: true, supplierChoices });
    assert.ok(!locked.includes('value="Valley Tyres (TYR01)"'), 'no buttons once it is in KashFlow');
  });

  it('shows the VAT case in Checks', async () => {
    const doc = { paperlessId: 9100, documentType: SI, processingState: 'awaiting_entry', customFields: [] };
    const vat = entrySvc.vatCase({ supplier: { Name: 'A Sub', VatNumber: 'GB123456789' }, totalVat: '200' });
    const html = await render(doc, { subcontractor: true, cis: { supplier: 'A Sub' }, vat });
    assert.match(html, /VAT: charged normally/);
    assert.match(html, /normally reverse charged/);
    assert.ok(!(await render(doc)).includes('VAT: '), 'no VAT check without one');
  });

  it('gives each subcontractor line a Labour / Materials choice, with the CIS deduction', async () => {
    const doc = {
      paperlessId: 9100, documentType: SI, processingState: 'awaiting_entry', correspondent: { id: 1, name: 'A Sub' }, customFields: [],
      entry: { lines: [{ description: 'Groundworks', total: 1000, role: 'labour' }, { description: 'Hardcore', total: 200, role: 'materials' }], savedAt: new Date() },
    };
    const html = await render(doc, { subcontractor: true, cis: { supplier: 'A Sub', ratePct: 20, deduction: 200, payable: 1000 } });
    assert.match(html, /Subcontractor invoice/);
    for (const name of ['totalGoods', 'totalVat', 'invoiceTotal', 'lines[0][description]', 'lines[0][role]', 'lines[1][role]']) assert.ok(html.includes(`name="${name}"`), `missing ${name}`);
    assert.match(html, /name="lines\[1\]\[role\]"[\s\S]*?<option value="materials" selected>/);
    assert.match(html, /Labour lines<\/span><span>£1,000\.00/);
    assert.match(html, /Materials lines<\/span><span>£200\.00/);
    assert.match(html, /CIS at 20% on labour/);
    const unmatched = await render(doc, { subcontractor: true, cis: { supplier: null } });
    assert.match(unmatched, /doesn&#39;t match a KashFlow supplier/);
    // A purchase invoice has no role choice
    assert.ok(!(await render({ ...doc, documentType: PI })).includes('[role]'));
  });

  it("shows a sent subcontractor invoice's CIS deduction against KashFlow's", async () => {
    const doc = {
      paperlessId: 9100, documentType: SI, processingState: 'sent', kashflowPurchaseNumber: 501, customFields: [],
      entry: { lines: [{ description: 'Groundworks', total: 1000, role: 'labour' }], savedAt: new Date() },
      cisAtSend: { ratePct: 20, labour: 1000, deduction: 200 },
    };
    const locals = { subcontractor: true, locked: true, cis: { supplier: 'A Sub', ratePct: 20, deduction: 200, payable: 800 } };
    const status = async (cisCheck) => render({ ...doc, cisCheck }, locals);
    assert.match(await status({ status: 'matches', kashflow: 200 }), /KashFlow has the same CIS deduction\./);
    assert.match(await status({ status: 'differs', kashflow: 180, difference: -20 }), /KashFlow has £180\.00, £20\.00 less than worked out here/);
    assert.match(await status({ status: 'missing' }), /No CIS deduction on purchase 501 in KashFlow yet/);
    assert.match(await status({ status: 'not-synced' }), /The purchase isn't in the synced KashFlow data yet/);
    assert.match(await status(undefined), /Sent with CIS at 20% on £1,000\.00/);
    assert.ok(!(await render({ ...doc, cisAtSend: undefined }, locals)).includes('data-cis-check'), 'nothing kept, nothing shown');
  });

  it('locks the form for an invoice already in KashFlow', async () => {
    const doc = { paperlessId: 1, documentType: PI, processingState: 'sent', customFields: [] };
    const html = await render(doc, { locked: true });
    assert.match(html, /This invoice is in KashFlow/);
    assert.ok(!html.includes('value="save"'));
    assert.match(html, /name="invoiceNumber"[^>]*disabled/);
  });

  it('makes an invoice tagged not-for-entry in Paperless read-only, with no KashFlow draft', async () => {
    const doc = { paperlessId: 1, documentType: PI, processingState: 'entered', excludedReason: 'manually_added', customFields: [] };
    const html = await render(doc, { locked: true, excluded: 'This was keyed into KashFlow by hand.' });
    assert.match(html, /Kept out of the queues\. This was keyed into KashFlow by hand\. Remove the tag in Paperless/);
    // The badge says why, not the queue it isn't in (#252), and back goes to the queue list
    assert.match(html, />Keyed into KashFlow by hand<\/span>/);
    assert.ok(!html.includes('>Ready for KashFlow</span>'));
    assert.match(html, /href="\/paperless\/queues" class/);
    const nfk = await render({ ...doc, excludedReason: 'not_for_kashflow', excludedNote: 'Paid with refund credit' }, { locked: true, excluded: 'x' });
    assert.match(nfk, />Not for KashFlow<\/span>/);
    assert.ok(!html.includes('This invoice is in KashFlow'));
    assert.ok(!html.includes('value="save"'));
    assert.ok(!html.includes('/paperless/ocr/1/draft'));
  });

  it('shows undo actions only to people with Documents approve', async () => {
    const doc = { paperlessId: 1, documentType: PI, processingState: 'entered', customFields: [] };
    assert.ok(!(await render(doc)).includes('Reopen entry'));
    assert.match(await render(doc, { canApprove: true }), /Reopen entry/);
    const cn = { paperlessId: 2, documentType: PI, processingState: 'manual_kashflow', creditNote: true, customFields: [] };
    assert.match(await render(cn, { canApprove: true }), /Not a credit note/);
    assert.ok(!(await render(cn)).includes('Not a credit note'));
  });

  it('links back only to a queue the document is in', async () => {
    const back = async (doc) => (await render({ paperlessId: 1, customFields: [], documentType: PI, ...doc })).match(/<nav[\s\S]*?<\/nav>/)[0];
    assert.match(await back({ processingState: 'awaiting_entry' }), /href="\/paperless\/queues\/needs-entry"[^>]*>Needs Data Entry</);
    assert.match(await back({ processingState: 'entered' }), /href="\/paperless\/queues\/ready"[^>]*>Ready for KashFlow</);
    assert.match(await back({ documentType: STATEMENT, statementReviewed: false }), /href="\/paperless\/queues\/statements"[^>]*>Statements to Review</);
    for (const doc of [{ processingState: 'sent' }, { processingState: 'manual_kashflow', creditNote: true }, { documentType: STATEMENT, statementReviewed: true }]) {
      const nav = await back(doc);
      assert.match(nav, /href="\/paperless\/queues"[^>]*>Queues</, JSON.stringify(doc));
      assert.ok(!nav.includes('/paperless/queues/'), JSON.stringify(doc));
    }
  });

  it('shows the Audit log tab to admins only, and the rail to everyone', async () => {
    const doc = { paperlessId: 1, documentType: PI, processingState: 'entered', customFields: [] };
    const audit = [{ at: new Date('2026-10-03T09:00:00Z'), who: 'bev', what: 'Entry completed', detail: 'Needs data entry → Ready for KashFlow', kind: 'state' }];
    const plain = await render(doc);
    assert.ok(!plain.includes('x-data="profileTabs"'));
    assert.ok(!plain.includes('data-audit-log'));
    assert.match(plain, /data-rail/);
    assert.match(plain, /data-step="done"[\s\S]*Needs data entry[\s\S]*data-step="now"[\s\S]*Ready for KashFlow[\s\S]*data-step="todo"[\s\S]*In KashFlow/);
    const admin = await render(doc, { isAdmin: true, audit });
    assert.match(admin, /x-data="profileTabs"/);
    assert.match(admin, /data-tab="audit" x-bind="tab\('audit'\)"/);
    assert.match(admin, /x-bind="panel\('entry'\)"/);
    assert.match(admin, /data-audit-kind="state"[\s\S]*Entry completed[\s\S]*Needs data entry → Ready for KashFlow/);
    const empty = await render(doc, { isAdmin: true, audit: [] });
    assert.match(empty, /Nothing recorded yet/);
  });

  it('gives a bank statement its five fields, and a remittance none', async () => {
    const bank = await render({ paperlessId: 3, documentType: BANK, customFields: [] });
    for (const f of ['accountId', 'periodStart', 'periodEnd', 'openingBalance', 'closingBalance']) assert.ok(bank.includes(`name="bank[${f}]"`), f);
    const rem = await render({ paperlessId: 4, documentType: REMITTANCE, customFields: [] });
    assert.match(rem, /has no fields to enter/);
    assert.ok(!rem.includes('name="action"'));
  });

  it('escapes OCR text and has no inline script', async () => {
    const html = await render({ paperlessId: 5, documentType: PI, processingState: 'awaiting_entry', ocrText: '<script>alert(1)</script>', customFields: [] });
    assert.ok(!html.includes('<script>alert(1)'));
    const src = fs.readFileSync(view, 'utf8');
    const tags = src.match(/<script[^>]*>/g) || [];
    assert.deepEqual(tags, [
      '<script type="module" src="/resources/js/document-suggestions.js">',
      '<script type="module" src="/resources/js/statement-marks.js">',
      '<script type="module" src="/resources/js/document-viewer.js">',
    ], 'only the module src tags');
    assert.ok(!/<script[^>]*>[^<]/.test(src), 'no inline script body');
  });
});

describe('wording', () => {
  it('names recipients by role, not by person, in the hcs-app screens', () => {
    for (const f of ['mongoose/views/tailwindcss/paperless/entry.ejs', 'mongoose/views/tailwindcss/paperless/shadowReport.ejs']) {
      const src = fs.readFileSync(path.resolve(f), 'utf8');
      assert.ok(!/\b(John|Bev)\b/.test(src), `${f} mentions a person`);
    }
  });
});

describe('H5 wiring', () => {
  const read = (p) => fs.readFileSync(path.resolve(p), 'utf8');
  it('the KashFlow send and Match Purchase wait for approval', () => {
    const ctrl = read('mongoose/controllers/paperlessController.js');
    for (const fn of ['sendDraftToKashflow', 'getMatchPurchase', 'postMatchPurchase']) {
      const start = ctrl.indexOf(`export const ${fn} = `);
      assert.ok(start >= 0, fn);
      const body = ctrl.slice(start, ctrl.indexOf('\nexport ', start + 10));
      assert.match(body, /approvalBlock\(/, `${fn} checks approval`);
      assert.match(body, /res\.redirect\(`\/paperless\/ocr\/\$\{paperlessId\}\/approve`\)/, `${fn} sends to the approve page`);
    }
  });
  it('routes are behind the Paperless guard and in the RBAC table', () => {
    const routes = read('mongoose/routes/paperlessRoutes.js');
    // Levels of the Documents permission group (paperlessRoutes `docs`)
    for (const [method, p, fn, level] of [
      ['get', 'entry', 'getEntry', 'edit'], ['post', 'entry', 'postEntry', 'edit'], ['post', 'credit-note', 'postCreditNote', 'edit'],
      ['post', 'reopen', 'postReopen', 'approve'], ['get', 'file', 'getFile', 'view'],
    ]) {
      assert.ok(routes.includes(`router.${method}("/paperless/ocr/:paperlessId/${p}", ...docs("${level}"), entryCtrl.${fn})`), `${method} ${p}`);
      assert.match(read('mongoose/config/rolePermissionsConfig.js'), new RegExp(`'/paperless/ocr/:paperlessId/${p}':\\s+\\['admin'\\]`));
    }
  });

  it('PDF.js is served from our own vendor assets, not a CDN', () => {
    const vendor = read('scripts/vendor-assets.js');
    for (const f of ['pdf.min.mjs', 'pdf.worker.min.mjs', 'pdf_viewer.css', 'pdf_viewer.mjs']) assert.ok(vendor.includes(`pdfjs/${f}`), f);
    const viewer = read('public/js/document-viewer.js');
    assert.match(viewer, /from '\/resources\/vendor\/pdfjs\/pdf\.min\.mjs'/);
    assert.match(viewer, /isEvalSupported: false/);
  });

  it('text layer uses TextLayerBuilder, imported after pdf.min.mjs', () => {
    const viewer = read('public/js/document-viewer.js');
    const lib = viewer.indexOf("from '/resources/vendor/pdfjs/pdf.min.mjs'");
    const builder = viewer.indexOf("import { TextLayerBuilder } from '/resources/vendor/pdfjs/pdf_viewer.mjs'");
    assert.ok(lib >= 0 && builder > lib, 'pdf_viewer.mjs needs globalThis.pdfjsLib set first');
    assert.match(viewer, /new TextLayerBuilder\(/);
  });

  it('the Docker CSS build sees every Tailwind content path', () => {
    // A path missing from the builder stage gets its classes purged in production
    // only; .hcs-pdf-page went missing that way and broke PDF text selection.
    const dockerfile = read('Dockerfile');
    const builder = dockerfile.slice(0, dockerfile.indexOf('npm run build:css'));
    const content = read('tailwind.config.js').match(/content:\s*\[([^\]]*)\]/)[1];
    for (const [, glob] of content.matchAll(/'\.\/([^'*]+?)\/?\*/g)) {
      const dir = glob.replace(/\/$/, '');
      const covered = [...builder.matchAll(/^COPY\s+(\S+)/gm)].some(([, src]) => dir === src || dir.startsWith(`${src}/`));
      assert.ok(covered, `Dockerfile builder stage must COPY ${dir}`);
    }
  });
});
