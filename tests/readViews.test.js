/**
 * tests/readViews.test.js
 *
 * The synced KashFlow records (customer, invoice, quote, purchase, project,
 * supplier) on the record page (recordPageService + partials/record/page.ejs),
 * drawn from their real config: once with representative data and once with
 * little or none, to catch unguarded references without a browser or
 * database. They are read only here, so their cards have no Edit.
 */

import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

process.env.ENCRYPTION_KEY ||= 'test-key';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const imp = (p) => import(pathToFileURL(path.join(root, p)).href);

let h;
before(async () => {
  h = await imp('tests/helpers/recordPage.js');
  await h.loadModels();
});

// The read handler's locals: the model's readLocals and the view helpers.
async function render(model, { item, config, ...locals }) {
  const opts = { locals };
  if (config) opts.config = { ...(await h.loadModels()).fm.mergedConfigFor(model), ...config };
  return (await h.renderRecordPage(model, item, opts)).html;
}

const lineItems = [
  { Description: 'Labour', Quantity: 2, Rate: 150, VATAmount: 60, NominalCode: 5000, ProjectNumber: 12 },
  { Description: 'Materials', Quantity: 1, Rate: 80.5, VATAmount: 16.1 }
];
// Method is the provider's Id; readLocals supplies its name.
const paymentLines = [{ Date: '2025-05-10', Method: 7, Amount: 380.5 }];

describe('synced records on the record page', () => {
  it('invoice: full data', async () => {
    const html = await render('invoice', {
      item: {
        uuid: 'u1', Number: 1234, Status: 'Paid', CustomerName: 'Acme Ltd', CustomerReference: 'PO-88',
        NetAmount: 500, VATAmount: 100, GrossAmount: 600, AmountPaid: 600,
        IssuedDate: '2025-05-01', DueDate: '2025-05-31', PaidDate: '2025-05-10',
        LineItems: lineItems, PaymentLines: paymentLines
      },
      relatedCustomer: { uuid: 'c1', Name: 'Acme Ltd', Code: 'ACM01' },
      paymentMethodNames: { 7: 'BACS' }
    });
    assert.ok(html.includes('Invoice #1234'));
    assert.ok(html.includes('/customers/ACM01'));
    assert.ok(html.includes('£600.00'));
    assert.ok(html.includes('Labour'));
    assert.ok(html.includes('BACS'));
    assert.ok(html.includes('app.kashflow.com/#invoices/1234'));
  });

  it('invoice: minimal data (no customer, no lines)', async () => {
    const html = await render('invoice', {
      item: { uuid: 'u1', Number: 1, Status: 'Outstanding' }
    });
    assert.ok(html.includes('No line items'));
    assert.ok(html.includes('No payments recorded'));
  });

  it('purchase: full data with CIS supplier', async () => {
    const html = await render('purchase', {
      item: {
        uuid: 'u2', Number: 555, Status: 'Outstanding', SupplierReference: 'INV-9',
        NetAmount: 1000, VATAmount: 200, GrossAmount: 1200, TotalPaidAmount: 0,
        IssuedDate: '2025-06-01', DueDate: '2025-06-30',
        LineItems: lineItems, PaymentLines: []
      },
      relatedSupplier: { uuid: 's1', Name: 'Subbie Ltd', Code: 'SUB01', WithholdingTaxRate: 20 }
    });
    assert.ok(html.includes('Purchase #555'));
    assert.ok(html.includes('/suppliers/SUB01'));
    assert.ok(html.includes('CIS 20%'));
  });

  it('purchase: minimal data', async () => {
    const html = await render('purchase', {
      item: { uuid: 'u2', Number: 2, Status: 'Paid' }
    });
    assert.ok(html.includes('Purchase #2'));
  });

  it('quote: full data', async () => {
    const html = await render('quote', {
      item: {
        uuid: 'u3', Number: 77, Status: 'Accepted', Date: '2025-04-01',
        NetAmount: 900, VATAmount: 180, GrossAmount: 1080,
        Category: { Name: 'Landscaping' }, LineItems: lineItems
      },
      relatedCustomer: { uuid: 'c1', Name: 'Acme Ltd' }
    });
    assert.ok(html.includes('Quote #77'));
    assert.ok(html.includes('Landscaping'));
  });

  it('quote: minimal data', async () => {
    const html = await render('quote', {
      item: { uuid: 'u3', Number: 3, Status: 'Draft' }
    });
    assert.ok(html.includes('Quote #3'));
  });

  it('customer: full data with related records', async () => {
    const html = await render('customer', {
      item: {
        uuid: 'u4', Id: 42, Name: 'Acme Ltd', Code: 'ACM01', Email: 'a@acme.test',
        TelephoneNumber: '0123', IsArchived: false, OutstandingBalance: 100,
        InvoicedNetAmount: 5000, InvoicedVATAmount: 1000, TotalPaidAmount: 5900,
        InvoiceCount: 12, VATNumber: 'GB123', DiscountRate: 5, Note: 'Key account'
      },
      relatedInvoices: [{ uuid: 'i1', Number: 9, Status: 'Paid', IssuedDate: '2025-01-01', GrossAmount: 600, AmountPaid: 600 }],
      relatedQuotes: [{ uuid: 'q1', Number: 8, Status: 'Outstanding', Date: '2025-01-05', GrossAmount: 100 }],
      relatedProjects: [{ uuid: 'p1', Number: 7, Name: 'Garden', Status: 'Active', StartDate: '2025-02-01' }]
    });
    assert.ok(html.includes('Acme Ltd'));
    assert.ok(html.includes('/invoices/9'));
    assert.ok(html.includes('/quotes/8'));
    assert.ok(html.includes('/projects/7'));
    assert.ok(html.includes('Key account'));
  });

  it('customer: minimal data', async () => {
    const html = await render('customer', {
      item: { uuid: 'u4', Id: 1, Name: 'Bare Ltd' }
    });
    assert.ok(html.includes('Bare Ltd'));
    assert.ok(html.includes('No invoices found'));
  });

  it('project: full data', async () => {
    const html = await render('project', {
      item: {
        uuid: 'u5', Number: 101, Name: 'New Build', Status: 'Active', Reference: 'REF-1',
        StartDate: '2025-03-01', EndDate: '2025-09-01', AssociatedQuotesCount: 2,
        ActualSalesAmount: 20000, ActualPurchasesAmount: 8000, WorkInProgressAmount: 3000,
        TargetSalesAmount: 25000, TargetPurchasesAmount: 10000,
        Description: 'Full landscaping works', Note: 'Phased delivery',
        documents: [{ name: 'plan.pdf', url: '/x/plan.pdf' }]
      },
      relatedCustomer: { uuid: 'c1', Name: 'Acme Ltd', Code: 'ACM01' },
      relatedSites: [{ uuid: 'k1', title: 'Phase 1', status: 'In Progress', startDate: '2025-03-01' }]
    });
    assert.ok(html.includes('New Build'));
    assert.ok(html.includes('/sites/k1'));
    assert.ok(html.includes('plan.pdf'));
    assert.ok(html.includes('Full landscaping works'));
  });

  it('project: minimal data', async () => {
    const html = await render('project', {
      item: { uuid: 'u5', Number: 5, Status: 'Completed' }
    });
    assert.ok(html.includes('No sites linked'));
  });

  it('supplier: CIS subcontractor with purchases and calendars', async () => {
    const html = await render('supplier', {
      item: {
        uuid: 'u7', Name: 'Subbie Ltd', Code: 'SUB01', IsArchived: false,
        WithholdingTaxRate: 20, VatNumber: 'GB999', OutstandingBalance: 500,
        TotalPaidAmount: 12000, FirstPurchaseDate: '2024-05-01', LastPurchaseDate: '2026-06-01',
        Note: 'Groundworks crew',
        purchases: [
          {
            uuid: 'pp1', Number: 900, SupplierReference: 'INV-1', IssuedDate: '2025-06-15',
            Status: 'Paid', NetAmount: 1000, VATAmount: 200, GrossAmount: 1200,
            TaxYear: 2025, TaxMonth: 3,
            PaymentLines: [{ Date: '2025-06-20', Method: 7, Amount: 1200 }]
          }
        ]
      }
    });
    assert.ok(html.includes('Subbie Ltd'));
    assert.ok(html.includes('CIS 20%'));
    assert.ok(html.includes('CIS Calendar — Paid'));
    assert.ok(html.includes('CIS Calendar — Issued'));
    assert.ok(html.includes('/purchases/900'));
    assert.ok(html.includes('/CIS/Dashboard/'));
    assert.ok(html.includes('Groundworks crew'));
  });

  it('supplier: plain supplier (no CIS) hides the calendars', async () => {
    const html = await render('supplier', {
      item: { uuid: 'u7', Name: 'Plain Merchant', WithholdingTaxRate: null, purchases: [] }
    });
    assert.ok(html.includes('Plain Merchant'));
    assert.ok(!html.includes('CIS Calendar'));
    assert.ok(html.includes('No purchases found'));
  });
});

describe('synced records: read only, with their own actions', () => {
  it('draws section cards with no Edit, Update, Archive or Delete', async () => {
    const html = await render('customer', { item: { uuid: 'u4', Id: 1, Name: 'Bare Ltd', Code: 'B1', OutstandingBalance: 10 } });
    assert.match(html, /data-section-card="balances"/);
    assert.doesNotMatch(html, /data-section-edit=/);
    assert.doesNotMatch(html, />\s*Update\s*</);
    assert.doesNotMatch(html, /Archive|bi-trash/);
  });

  it('opens KashFlow in a new tab', async () => {
    const html = await render('invoice', { item: { uuid: 'u1', Number: 12, Status: 'Paid' } });
    assert.match(html, /href="https:\/\/app\.kashflow\.com\/#invoices\/12"[^>]*target="_blank"/);
  });

  it('offers the Paperless document on a purchase only when there is one', async () => {
    const withDoc = await render('purchase', { item: { uuid: 'u2', Number: 3 }, paperlessDoc: { paperlessId: 41, title: 'Scan' } });
    assert.match(withDoc, /href="\/paperless\/ocr\/41"/);
    const without = await render('purchase', { item: { uuid: 'u2', Number: 3 } });
    assert.doesNotMatch(without, /View Document/);
  });

  it('gives a CIS subcontractor Attendance and Edit CIS Details, and a plain supplier neither', async () => {
    const cis = await render('supplier', { item: { uuid: 'u7', Name: 'Subbie Ltd', WithholdingTaxRate: 0, purchases: [] } });
    assert.match(cis, /\/attendance\/person\/subcontractor\/u7/);
    assert.match(cis, /href="\/subcontractor\/assign\?supplier=[^"]+"/);
    const plain = await render('supplier', { item: { uuid: 'u8', Name: 'Plain Merchant', purchases: [] } });
    assert.doesNotMatch(plain, /subcontractor\/assign|attendance\/person/);
  });

  it('shows a WHT rate and discount as percentages, not money', async () => {
    const html = await render('customer', { item: { uuid: 'u4', Id: 1, Name: 'Bare Ltd', WHTRate: 20, DiscountRate: 5 } });
    assert.match(html, /20%/);
    assert.match(html, /5%/);
    assert.doesNotMatch(html, /£20\.00/);
  });
});
