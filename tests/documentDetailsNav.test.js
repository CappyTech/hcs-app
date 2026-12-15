import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { hasTag } from '../mongoose/config/paperlessTagsConfig.js';

const require = createRequire(import.meta.url);
const ejs = require('ejs');

/** The document details page (/paperless/ocr/:id) links back to the queue the document is in. */
describe('document details: way back to the queue', () => {
  const file = path.resolve('mongoose/views/tailwindcss/paperless/read.ejs');
  const render = async (doc) => {
    const html = await ejs.renderFile(file, {
      hasTag, title: 't', ingest: null, hasDrift: false, cfKashflowPurchaseId: null, hashDuplicate: null,
      slimDateTime: () => '01/01/2025', formatCurrency: (n) => `£${Number(n || 0).toFixed(2)}`, csrfToken: 't',
      doc: { paperlessId: 1120, title: 'x', tags: [], customFields: [], documentType: { name: 'Purchase Invoice' }, ...doc },
    });
    return html.match(/<nav[\s\S]*?<\/nav>/)[0];
  };

  it('links to the queue for the document state', async () => {
    assert.match(await render({ processingState: 'entered' }), /href="\/paperless\/queues\/ready"[^>]*>Ready for KashFlow</);
    assert.match(await render({ processingState: 'awaiting_entry' }), /href="\/paperless\/queues\/needs-entry"[^>]*>Needs Data Entry</);
    const statement = { documentType: { name: 'Supplier Statement' }, classifiedAt: new Date(), statementReviewed: false };
    assert.match(await render(statement), /href="\/paperless\/queues\/statements"[^>]*>Statements to Review</);
  });

  it('falls back to all documents when it is in no queue', async () => {
    for (const doc of [{ processingState: 'sent' }, { processingState: 'entered', excludedReason: 'manually_added' }, { processingState: 'entered', deletedInPaperlessAt: new Date() }]) {
      const nav = await render(doc);
      assert.ok(!nav.includes('/paperless/queues/'), JSON.stringify(doc));
      assert.match(nav, /href="\/paperless\/ocr"[^>]*>All documents</);
    }
  });

  it('shows dates the UK way', async () => {
    const html = await ejs.renderFile(file, {
      hasTag, title: 't', ingest: null, hasDrift: false, cfKashflowPurchaseId: null, hashDuplicate: null,
      slimDateTime: () => '', formatCurrency: () => '', csrfToken: 't',
      doc: { paperlessId: 1, tags: [], customFields: [], created: new Date('2026-09-24T09:00:00Z') },
    });
    assert.match(html, /data-created>24\/09\/2026, 10:00:00</);
  });
});

describe('document details: the PDF, with the OCR text below it', () => {
  const file = path.resolve('mongoose/views/tailwindcss/paperless/read.ejs');
  const page = (doc) => ejs.renderFile(file, {
    hasTag, title: 't', ingest: null, hasDrift: false, cfKashflowPurchaseId: null, hashDuplicate: null,
    slimDateTime: () => '', formatCurrency: () => '', csrfToken: 't',
    doc: { paperlessId: 501, title: 'x', tags: [], customFields: [], ocrText: 'line one\nline two', ...doc },
  });

  it('shows the PDF through the file route, and keeps the OCR text closed underneath', async () => {
    const html = await page({});
    assert.match(html, /id="pdf-viewer" data-src="\/paperless\/ocr\/501\/file"/);
    assert.match(html, /<script type="module" src="\/resources\/js\/document-viewer.js"><\/script>/);
    assert.match(html, /pdf_viewer\.css/);
    assert.match(html, /<details[^>]*\s data-ocr-text>/, 'OCR text starts closed');
    assert.match(html, /2 lines/);
    assert.ok(html.indexOf('data-document-viewer') < html.indexOf('data-ocr-text'));
  });

  it('a document deleted in Paperless has no PDF to show, so the OCR text is open', async () => {
    const html = await page({ deletedInPaperlessAt: new Date() });
    assert.doesNotMatch(html, /id="pdf-viewer"/);
    assert.doesNotMatch(html, /document-viewer\.js/);
    assert.match(html, /<details[^>]*open data-ocr-text>/);
  });
});

describe('readability and back links on linked documents', () => {
  it('the Unlink wording stays green on the green box in both themes, never grey (1.41:1 before)', () => {
    const view = fs.readFileSync(path.resolve('mongoose/views/tailwindcss/paperless/read.ejs'), 'utf8');
    const form = view.slice(view.indexOf('data-unlink-form'), view.indexOf('</form>', view.indexOf('data-unlink-form')));
    assert.match(form, /<label class="[^"]*text-green-900 dark:text-green-200">/);
    assert.match(form, /<span class="text-green-800 dark:text-green-300 w-full">Removes the link/);
    assert.ok(!/dark:text-gray|text-gray-[34]00/.test(form), 'no grey on the green box');
    // the green box itself has a dark variant now, so dark-mode greens sit on dark green
    assert.match(view, /border-green-300 dark:border-green-700 bg-green-50 dark:bg-green-900\/20/);
  });

  it('keeps no inline event handlers (CSP)', () => {
    const view = fs.readFileSync(path.resolve('mongoose/views/tailwindcss/paperless/read.ejs'), 'utf8');
    assert.ok(!/\son[a-z]+=/.test(view), 'use data-confirm, not onsubmit');
    assert.match(view, /action="\/paperless\/ocr\/<%= doc\.paperlessId %>\/remove"[\s\S]*?data-confirm=/);
  });

  it("the KashFlow draft links back to a queue the document is in, else to the queues", async () => {
    const draft = fs.readFileSync(path.resolve('mongoose/views/tailwindcss/paperless/draft.ejs'), 'utf8');
    const nav = draft.slice(draft.indexOf('_queueBack ='), draft.indexOf('} }) %>'));
    assert.match(nav, /processingState === 'awaiting_entry' \? \{ key: 'needs-entry'/);
    assert.match(nav, /processingState === 'entered' \? \{ key: 'ready'/);
    assert.match(nav, /crumbs: \[\{ label: 'Queues', href: '\/paperless\/queues' \}\]\.concat\(_queueBack \? \[\{ label: _queueBack\.label, href: `\/paperless\/queues\/\$\{_queueBack\.key\}` \}\] : \[\]\)/);
    assert.match(nav, /href: '\/paperless\/ocr', label: 'All documents'/);
  });
});

describe('a document marked In KashFlow with no purchase', () => {
  const file = path.resolve('mongoose/views/tailwindcss/paperless/read.ejs');
  const render = (doc) => ejs.renderFile(file, {
    hasTag, title: 't', ingest: null, hasDrift: false, cfKashflowPurchaseId: null, hashDuplicate: null,
    slimDateTime: () => '', formatCurrency: () => '', csrfToken: 't',
    // Unlink is a Documents manage action (admin)
    canGroup: (group, level) => group === 'documents' && level === 'manage',
    doc: { paperlessId: 1178, tags: [], customFields: [], documentType: { name: 'Purchase Invoice' }, ...doc },
  });

  it('offers a way back to Needs Data Entry (#1178, a split copy that inherited `added`)', async () => {
    const html = await render({ processingState: 'sent', kashflowPurchaseId: null });
    assert.match(html, /data-sent-unlinked/);
    assert.match(html, /action="\/paperless\/ocr\/1178\/unlink"/);
    assert.match(html, /name="confirm" value="yes" required/);
    assert.ok(!(await render({ processingState: 'sent', kashflowPurchaseId: 14806, kashflowPurchaseNumber: 14806 })).includes('data-sent-unlinked'));
    assert.ok(!(await render({ processingState: 'awaiting_entry', kashflowPurchaseId: null })).includes('data-sent-unlinked'));
  });
});
