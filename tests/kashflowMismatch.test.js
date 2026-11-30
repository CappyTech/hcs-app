import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ejs from 'ejs';
import mdb from '../mongoose/services/mongooseDatabaseService.js';
import svc from '../mongoose/services/paperless/kashflowMismatchService.js';
import { getKashflowCheck } from '../mongoose/controllers/kashflowMismatchController.js';

// Made-up figures. Sent before 6.111.7: a line with a quantity and no price
// went as quantity × the line total (10 × 12.50 instead of 12.50).
const entryDoc = (over = {}) => ({
  paperlessId: 501, title: 'Invoice', documentType: { name: 'Purchase Invoice' }, correspondent: { name: 'Supplier (SUP01)' },
  kashflowPurchaseNumber: 9001, lastSentAt: new Date('2026-10-01T10:00:00Z'), customFields: [],
  entry: {
    savedAt: new Date('2026-10-01'), totalGoods: 34.5, totalVat: 6.9, invoiceTotal: 41.4,
    lines: [
      { description: 'Blocks', quantity: 4, price: 5, total: 20, vatRate: 20 },
      { description: 'Ties', quantity: 10, price: null, total: 12.5, vatRate: 20 },
      { description: 'Tape', quantity: 1, price: 2, total: 2, vatRate: 20 },
    ],
  },
  ...over,
});
const kfLine = (Quantity, Rate) => ({ Quantity, Rate, VATLevel: 20 });
const badPurchase = { Number: 9001, SupplierName: 'Supplier', NetAmount: 147, VATAmount: 6.9, TotalPaidAmount: 0, VATReturnId: 0, LineItems: [kfLine(4, 5), kfLine(10, 12.5), kfLine(1, 2)] };
const goodPurchase = { ...badPurchase, NetAmount: 34.5, LineItems: [kfLine(4, 5), kfLine(10, 1.25), kfLine(1, 2)] };

describe('KashFlow check: purchases that don\'t match their invoice', () => {
  it('finds the purchase that is over, and the line sent as quantity × line total', () => {
    const m = svc.mismatchOf(entryDoc(), badPurchase);
    assert.equal(m.netDiff, 112.5);
    assert.equal(m.vatDiff, 0);
    assert.deepEqual(m.suspects, [{ number: 2, quantity: 10, rate: 12.5, net: 125, expected: 12.5 }]);
    assert.equal(svc.mismatchOf(entryDoc(), goodPurchase), null, 'corrected purchase matches');
  });

  it('reads the totals from the Paperless fields when nothing was entered in hcs-app', () => {
    const doc = entryDoc({
      entry: undefined,
      customFields: [
        { fieldName: 'Total Goods', value: '30.00' }, { fieldName: 'Total VAT', value: '6.00' },
        { fieldName: 'Qty_Line1', value: '12' }, { fieldName: 'Total_Line1', value: '30.00' },
      ],
    });
    const m = svc.mismatchOf(doc, { NetAmount: 360, VATAmount: 6, LineItems: [kfLine(12, 30)] });
    assert.equal(m.netDiff, 330);
    assert.equal(m.suspects[0].number, 1);
  });

  it('a quantity × price line that is right is not a suspect', () => {
    const m = svc.mismatchOf(entryDoc(), { ...badPurchase, VATAmount: 5 });
    assert.equal(m.netDiff, 112.5);
    assert.equal(m.vatDiff, -1.9);
    assert.ok(!m.suspects.some((s) => s.number === 1), '4 × 5.00 = 20.00 is a real line total');
  });

  it('the report: biggest first, and counts what it couldn\'t check', () => {
    const docs = [
      entryDoc(),
      entryDoc({ paperlessId: 2, kashflowPurchaseNumber: 2 }),
      entryDoc({ paperlessId: 3, kashflowPurchaseNumber: 3 }),
      entryDoc({ paperlessId: 4, kashflowPurchaseNumber: 4, entry: undefined }),
      entryDoc({ paperlessId: 5, kashflowPurchaseNumber: 5 }),
    ];
    const purchases = new Map([
      [9001, badPurchase],
      [2, { ...goodPurchase, Number: 2 }],
      [3, { ...badPurchase, Number: 3, NetAmount: 35.5, TotalPaidAmount: 10 }],
      [4, badPurchase],
    ]);
    const r = svc.mismatchReport(docs, purchases);
    assert.deepEqual(r.rows.map((x) => x.paperlessId), [501, 3]);
    assert.equal(r.rows[1].paid, true);
    assert.deepEqual([r.checked, r.noTotals, r.notSynced, r.total], [3, 1, 1, 5]);
  });
});

describe('KashFlow check: the page', () => {
  const saved = {};
  before(() => {
    saved.connect = mdb.connect; saved.PAPERLESS = mdb.PAPERLESS; saved.REST = mdb.REST;
    mdb.connect = async () => {};
  });
  after(() => { mdb.connect = saved.connect; mdb.PAPERLESS = saved.PAPERLESS; mdb.REST = saved.REST; });

  it('loads linked documents and their synced purchases, never KashFlow, and renders', async () => {
    let docFilter = null; let purchaseFilter = null;
    const q = (rows) => { const o = { select: () => o, lean: async () => rows }; return o; };
    mdb.PAPERLESS = { OcrDocument: { find: (f) => { docFilter = f; return q([entryDoc()]); } } };
    mdb.REST = { purchase: { find: (f) => { purchaseFilter = f; return q([badPurchase]); } } };
    let rendered = null;
    await getKashflowCheck({ user: { role: 'admin' } }, { render: (v, l) => { rendered = { v, l }; } }, (e) => { throw e; });
    assert.deepEqual(docFilter, { kashflowPurchaseNumber: { $ne: null }, deletedInPaperlessAt: null });
    assert.deepEqual(purchaseFilter, { Number: { $in: [9001] } });
    assert.match(rendered.v, /kashflowCheck$/);
    const html = await ejs.renderFile(path.resolve('mongoose/views/tailwindcss/paperless/kashflowCheck.ejs'), { ...rendered.l, canManage: true }, { async: true });
    assert.match(html, /data-mismatch="501"/);
    assert.match(html, /\+112\.50/);
    assert.match(html, /Line 2: 10 × 12\.50 = 125\.00, looks like quantity × line total/);
    assert.match(html, /href="\/paperless\/ocr\/501\/kashflow-update"/);
    assert.doesNotMatch(html, /<script/);
    const empty = await ejs.renderFile(path.resolve('mongoose/views/tailwindcss/paperless/kashflowCheck.ejs'), { report: svc.mismatchReport([], new Map()), canManage: false }, { async: true });
    assert.match(empty, /data-check-empty/);
  });

  it('is behind the Documents guard, admin-only, and so is the correction page', () => {
    const routes = fs.readFileSync(path.resolve('mongoose/routes/paperlessRoutes.js'), 'utf8');
    const perms = fs.readFileSync(path.resolve('mongoose/config/rolePermissionsConfig.js'), 'utf8');
    assert.ok(routes.includes('router.get("/paperless/kashflow-check", ...docs("view"), kfCheckCtrl.getKashflowCheck)'));
    for (const p of ['/paperless/kashflow-check', '/paperless/ocr/:paperlessId/kashflow-update']) {
      const line = perms.split('\n').find((l) => l.includes(`'${p}':`));
      assert.ok(line && line.includes("['admin']"), p);
    }
  });
});
