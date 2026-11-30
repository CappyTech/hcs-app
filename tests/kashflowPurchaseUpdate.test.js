import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import ejs from 'ejs';
import mdb from '../mongoose/services/mongooseDatabaseService.js';
import upd from '../mongoose/services/paperless/kashflowPurchaseUpdateService.js';
import ctrl from '../mongoose/controllers/kashflowPurchaseUpdateController.js';
import { auditTimeline } from '../mongoose/services/paperless/documentEntryService.js';

// A purchase sent with one line as quantity × the line total (2 × 11.42 instead
// of 2 × 5.71), so KashFlow has it 11.42 over. Made-up descriptions.
const line = (Description, Quantity, Rate, VATAmount, extra = {}) => ({ Description, Quantity, Rate, VATAmount, VATLevel: 20, NominalCode: 2700, NominalName: 'Materials purchased', Id: 900 + Rate, ...extra });
const purchase = (over = {}) => ({
  Id: 5001, Number: 4321, IssuedDate: '2026-11-28T00:00:00', DueDate: '2026-11-30T00:00:00',
  SupplierCode: 'SUP01', SupplierName: 'Supplier', SupplierReference: 'INV-1', GrossAmount: 108.38, Status: 'Unpaid',
  Currency: { Code: 'GBP', ExchangeRate: 1, Name: 'Pound', Symbol: '£' }, Permalink: 'x', VATReturnId: 0,
  LineItems: [
    line('Plug', 1, 4.94, 0.99), line('Connector', 1, 8.59, 1.72), line('Clip', 1, 2.18, 0.44), line('Access pipe', 1, 18.64, 3.73),
    line('Junction', 1, 11.62, 2.32), line('Pipe 3m', 1, 23.41, 4.68), line('Coupling', 2, 11.42, 2.28, { ProjectNumber: 12 }),
  ],
  PaymentLines: [],
  ...over,
});
const TOTALS = { NetAmount: 80.8, VATAmount: 16.16, GrossAmount: 96.96 };
const fixLine7 = (n = 7) => ({ 'rate[]': Array.from({ length: n }, (_, i) => (i === 6 ? '5.71' : '')) });

describe('KashFlow purchase update: the body', () => {
  it('keeps the purchase as KashFlow has it, applying only the line edits', () => {
    const p = purchase();
    const { edits } = upd.parseLineEdits(fixLine7(), 7);
    const body = upd.buildUpdatePayload(p, edits);
    assert.deepEqual(Object.keys(body).sort(), ['Currency', 'DueDate', 'IssuedDate', 'LineItems', 'Number', 'PaymentLines', 'SupplierCode', 'SupplierReference'].sort());
    assert.deepEqual(body.Currency, { Code: 'GBP', ExchangeRate: 1 }, 'response-only currency fields are left out');
    assert.equal(body.SupplierName, undefined);
    assert.deepEqual(body.PaymentLines, []);
    assert.deepEqual(body.LineItems[6], { Description: 'Coupling', Quantity: 2, Rate: 5.71, VATLevel: 20, VATAmount: 2.28, NominalCode: 2700, NominalName: 'Materials purchased', ProjectNumber: 12 });
    assert.equal(body.LineItems[6].Id, undefined, 'only request fields are sent');
    assert.deepEqual(body.LineItems[0], { Description: 'Plug', Quantity: 1, Rate: 4.94, VATLevel: 20, VATAmount: 0.99, NominalCode: 2700, NominalName: 'Materials purchased' });
    assert.equal(upd.updateTotalsProblem(body, TOTALS), null);
    assert.match(upd.updateTotalsProblem(upd.buildUpdatePayload(p, []), TOTALS), /net 92\.22 \(invoice 80\.80\)/);
  });

  it('works out VAT again when a net changes and no VAT is typed', () => {
    const p = purchase({ LineItems: [line('A', 1, 10, 2)] });
    const body = upd.buildUpdatePayload(p, [{ Rate: 12, VATAmount: undefined }]);
    assert.equal(body.LineItems[0].VATAmount, 2.4);
    const typed = upd.buildUpdatePayload(p, upd.parseLineEdits({ 'rate[]': ['12'], 'vat[]': ['2.41'] }, 1).edits);
    assert.equal(typed.LineItems[0].VATAmount, 2.41);
  });

  it('describes what changed, for the history', () => {
    const p = purchase();
    const body = upd.buildUpdatePayload(p, upd.parseLineEdits(fixLine7(), 7).edits);
    const changes = upd.lineChanges(p, body);
    assert.deepEqual(changes.filter((c) => c.changed).map((c) => c.number), [7]);
    assert.equal(upd.describeChanges(changes), 'Line 7: 2 × 11.42 → 2 × 5.71');
  });

  it('reads the posted boxes: blanks keep KashFlow, bad numbers and zero quantities are refused, long arrays from qs', () => {
    assert.deepEqual(upd.parseLineEdits({ 'quantity[]': ['', '3'], 'rate[]': ['£1,234.5', ''], 'description[]': [' New ', ''] }, 2).edits, [{ Rate: 1234.5, Description: 'New' }, { Quantity: 3 }]);
    assert.match(upd.parseLineEdits({ 'rate[]': ['abc'] }, 1).error, /Line 1/);
    assert.match(upd.parseLineEdits({ 'quantity[]': ['0'] }, 1).error, /more than 0/);
    const long = { quantity: Object.fromEntries(Array.from({ length: 22 }, (_, i) => [String(i), i === 21 ? '5' : ''])) };
    assert.equal(upd.parseLineEdits(long, 22).edits[21].Quantity, 5);
  });

  it('refuses a purchase on a submitted VAT return, or with payments', () => {
    assert.equal(upd.updateBlockedMessage(purchase()), null);
    assert.match(upd.updateBlockedMessage(purchase({ VATReturnId: 77 })), /VAT return/);
    assert.match(upd.updateBlockedMessage(purchase({ PaymentLines: [{ Id: 1, Amount: 10 }] })), /a payment against it/);
    assert.match(upd.updateBlockedMessage(null), /didn't return/);
  });

  it('shows in the audit log', () => {
    const rows = auditTimeline({ processingHistory: [{ field: 'kashflow', action: 'kashflow_update', at: new Date(), by: { name: 'Jo' }, note: 'Purchase #4321 updated in KashFlow. Line 7: 2 × 11.42 → 2 × 5.71' }] });
    assert.equal(rows[0].what, 'Updated in KashFlow');
    assert.match(rows[0].detail, /Line 7/);
  });
});

describe('KashFlow purchase update: the page', () => {
  const saved = {};
  let doc; let puts; let pulls; let pushes; let kfPurchase;
  before(() => {
    saved.connect = mdb.connect;
    saved.PAPERLESS = mdb.PAPERLESS;
    saved.deps = { ...ctrl.deps };
    mdb.connect = async () => {};
  });
  after(() => {
    mdb.connect = saved.connect;
    mdb.PAPERLESS = saved.PAPERLESS;
    Object.assign(ctrl.deps, saved.deps);
  });
  beforeEach(() => {
    doc = { paperlessId: 50, kashflowPurchaseNumber: 4321, entry: { savedBy: { userId: 'u-entered', name: 'Entered' }, lines: [] } };
    puts = []; pulls = []; pushes = [];
    kfPurchase = purchase();
    mdb.PAPERLESS = {
      OcrDocument: {
        findOne: () => { const q = { select: () => q, lean: async () => doc }; return q; },
        updateOne: async (_f, u) => { pushes.push(u.$push.processingHistory); return {}; },
      },
    };
    Object.assign(ctrl.deps, {
      configured: () => true,
      fetchPurchase: async (n) => { assert.equal(n, 4321); return structuredClone(kfPurchase); },
      putPurchase: async (n, body) => { puts.push({ n, body }); return { status: 200 }; },
      invoiceTotals: async () => TOTALS,
      pullPurchase: async (n) => { pulls.push(n); },
    });
  });
  const res = () => {
    const r = { redirectedTo: null, rendered: null, statusCode: 200 };
    r.status = (c) => { r.statusCode = c; return r; };
    r.render = (view, locals) => { r.rendered = { view, locals }; return r; };
    r.redirect = (to) => { r.redirectedTo = to; return r; };
    return r;
  };
  const req = (body = {}, user = { _id: 'u-sender', role: 'accountant' }) => {
    const flashes = [];
    return { params: { paperlessId: '50' }, body, user, flash: (t, m) => flashes.push([t, m]), flashes };
  };
  const send = (extra = {}) => ({ ...fixLine7(), action: 'update', confirm: 'yes', ...extra });

  it('shows the purchase from KashFlow, and the page renders', async () => {
    const r = res();
    await ctrl.getKashflowUpdate(req(), r, (e) => { throw e; });
    assert.match(r.rendered.view, /kashflowUpdate$/);
    assert.equal(r.rendered.locals.changes.length, 7);
    assert.equal(r.rendered.locals.blocked, null);
    const html = await ejs.renderFile(path.resolve('mongoose/views/tailwindcss/paperless/kashflowUpdate.ejs'), { ...r.rendered.locals, csrfToken: 'c' }, { async: true });
    assert.match(html, /action="\/paperless\/ocr\/50\/kashflow-update"/);
    assert.match(html, /name="rate\[\]" value="11.42"/);
    assert.doesNotMatch(html, /<script/);
  });

  it('checking shows the corrected totals without sending', async () => {
    const r = res();
    await ctrl.postKashflowUpdate(req({ ...fixLine7(), action: 'check' }), r, (e) => { throw e; });
    assert.equal(r.rendered.locals.problem, null);
    assert.equal(r.rendered.locals.checked, true);
    assert.equal(puts.length, 0);
  });

  it('updates KashFlow, records it, and asks hcs-sync to pull the purchase', async () => {
    const r = res();
    const q = req(send());
    await ctrl.postKashflowUpdate(q, r, (e) => { throw e; });
    assert.equal(r.redirectedTo, '/paperless/ocr/50');
    assert.equal(puts.length, 1);
    assert.equal(puts[0].n, 4321);
    assert.equal(puts[0].body.LineItems[6].Rate, 5.71);
    assert.deepEqual(pulls, [4321]);
    assert.equal(pushes[0].action, 'kashflow_update');
    assert.match(pushes[0].note, /Line 7: 2 × 11\.42 → 2 × 5\.71/);
    assert.deepEqual(q.flashes, [['success', 'Purchase #4321 updated in KashFlow.']]);
  });

  it("doesn't send lines that don't come to the invoice, an unchanged purchase, or without the confirm box", async () => {
    for (const body of [send({ 'rate[]': ['', '', '', '', '', '', '5.70'] }), { action: 'update', confirm: 'yes' }, send({ confirm: undefined })]) {
      const r = res();
      await ctrl.postKashflowUpdate(req(body), r, (e) => { throw e; });
      assert.ok(r.rendered.locals.problem, JSON.stringify(body));
    }
    assert.equal(puts.length, 0);
  });

  it('refuses a purchase with payments, and whoever entered the invoice', async () => {
    kfPurchase = purchase({ PaymentLines: [{ Id: 1, Amount: 96.96 }] });
    const r = res();
    await ctrl.postKashflowUpdate(req(send()), r, (e) => { throw e; });
    assert.match(r.rendered.locals.blocked, /payment/);
    kfPurchase = purchase();
    const r2 = res();
    const q2 = req(send(), { _id: 'u-entered', role: 'employee' });
    await ctrl.postKashflowUpdate(q2, r2, (e) => { throw e; });
    assert.equal(r2.redirectedTo, '/paperless/ocr/50/kashflow-update');
    assert.match(q2.flashes[0][1], /someone else/);
    assert.equal(puts.length, 0);
  });

  it("says what KashFlow said when it refuses, and changes nothing here", async () => {
    ctrl.deps.putPurchase = async () => { const e = new Error('Request failed'); e.response = { status: 400, data: { Message: 'Purchase is locked' } }; throw e; };
    const r = res();
    await ctrl.postKashflowUpdate(req(send()), r, (e) => { throw e; });
    assert.match(r.rendered.locals.problem, /400 Purchase is locked/);
    assert.equal(pushes.length, 0);
    assert.equal(pulls.length, 0);
  });

  it('a document with no purchase, or no KashFlow set up, goes back to the document', async () => {
    doc.kashflowPurchaseNumber = null;
    const r = res();
    await ctrl.getKashflowUpdate(req(), r, (e) => { throw e; });
    assert.equal(r.redirectedTo, '/paperless/ocr/50');
    doc.kashflowPurchaseNumber = 4321;
    ctrl.deps.configured = () => false;
    const r2 = res();
    await ctrl.getKashflowUpdate(req(), r2, (e) => { throw e; });
    assert.equal(r2.redirectedTo, '/paperless/ocr/50');
  });
});
