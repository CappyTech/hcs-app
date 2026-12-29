import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import mongoose from 'mongoose';

process.env.PAPERLESS_URL = 'mock';

import NotificationLogDef, { ONE_SHOT_KINDS, REPEATABLE_KINDS } from '../mongoose/models/mongoose/PAPERLESS/NotificationLog.js';
import notifySvc from '../mongoose/services/paperless/documentNotifyService.js';
import ingest from '../mongoose/services/paperless/documentIngestService.js';
import entrySvc from '../mongoose/services/paperless/documentEntryService.js';
import mockPaperless from '../mongoose/services/paperless/mock/paperlessMockClient.js';

const { KINDS, placeholders, fill, buildMessages, notify, retryFailed, MAX_ATTEMPTS } = notifySvc;
const { followSteps, followPaperlessTags, syncDocument, handleDocumentAdded, reconcileRecentDocuments } = ingest;
const { makeMockClient, resetMockPaperless, mockPaperlessState } = mockPaperless;

/** H6: notifications (PAPERLESS-MIGRATION.md H6, section 3a; PB-1, 5, 6, 8, 9, 10). */

const PI = { id: 1, name: 'Purchase Invoice' };
// handleDocumentAdded reads the document in the background with the real services (and a real
// MongoDB connection) unless told otherwise; the tests only check classification.
const noReads = { readSoon: async () => {}, readStatementSoon: async () => {} };
const SI = { id: 3, name: 'Subcontractor Invoice' };
const STATEMENT = { id: 2, name: 'Supplier Statement' };
const BANK = { id: 4, name: 'Bank Statement' };
const tag = (id, name) => ({ id, name });
const T = { dataEntryDone: tag(1, 'data entry done'), added: tag(2, 'added'), notifiedStatement: tag(21, 'notified/admin-statement'), notifiedCredit: tag(22, 'notified/credit-note') };
const user = { userId: new mongoose.Types.ObjectId(), name: 'bev', isAdmin: false };

const ENV_KEYS = ['NOTIFY_MODE', 'NOTIFY_SENDER_NAME', 'NOTIFY_INVOICE_RECIPIENT_NAME', 'NOTIFY_STATEMENT_RECIPIENT_NAME', 'NOTIFY_CREDIT_NOTE_RECIPIENT_NAME', 'COMPANY_SHORT_NAME', 'NOTIFY_INVOICE_EMAIL', 'NOTIFY_STATEMENT_EMAIL', 'NOTIFY_CREDIT_NOTE_EMAIL', 'DISCORD_WEBHOOK_URL', 'PAPERLESS_UI_URL', 'PAPERLESS_BASE_URL', 'PAPERLESS_FOLLOW_TAGS', 'BASE_URL'];
let savedEnv;
beforeEach(() => {
  savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
  Object.assign(process.env, { NOTIFY_INVOICE_EMAIL: 'john@example.test', NOTIFY_STATEMENT_EMAIL: 'bev@example.test', NOTIFY_CREDIT_NOTE_EMAIL: 'credits@example.test', PAPERLESS_UI_URL: 'https://docs.heroncs.co.uk', BASE_URL: 'https://app.example.test',
    NOTIFY_SENDER_NAME: 'Heron CS | Documents', NOTIFY_INVOICE_RECIPIENT_NAME: 'John', NOTIFY_STATEMENT_RECIPIENT_NAME: 'Admin', NOTIFY_CREDIT_NOTE_RECIPIENT_NAME: 'Admin' });
  delete process.env.COMPANY_SHORT_NAME;
  delete process.env.NOTIFY_MODE;
  delete process.env.DISCORD_WEBHOOK_URL;
  delete process.env.PAPERLESS_FOLLOW_TAGS;
  resetMockPaperless();
});
afterEach(() => {
  for (const [k, v] of Object.entries(savedEnv)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});

// ── Fakes ───────────────────────────────────────────────────────────

const LogModel = new mongoose.Mongoose().model(NotificationLogDef.modelName, NotificationLogDef.schema);
const uniqueIndexes = NotificationLogDef.schema.indexes().filter(([, o]) => o?.unique);
const inPartial = (row, partial) => !partial || Object.entries(partial).every(([k, v]) => row[k] === v);

const matches = (r, filter) => Object.entries(filter).every(([k, v]) => {
  const actual = r[k] ?? null;
  if (v && typeof v === 'object' && !(v instanceof Date) && !mongoose.isValidObjectId(v)) {
    if ('$ne' in v) return actual !== v.$ne;
    if ('$lt' in v) return actual != null && actual < v.$lt;
  }
  return String(actual) === String(v) || actual === v;
});

/** NotificationLog that enforces the schema's partial unique index, like MongoDB. */
function fakeNotificationLog() {
  const rows = [];
  const chain = (list) => {
    let out = list;
    const c = {
      sort(spec) { const [[k, dir]] = Object.entries(spec); out = [...out].sort((a, b) => ((a[k] ?? 0) > (b[k] ?? 0) ? dir : -dir)); return c; },
      limit(n) { out = out.slice(0, n); return c; },
      // Shallow copies, as structuredClone would strip ObjectId's class
      lean: async () => out.map((r) => ({ ...r, channels: (r.channels || []).map((ch) => ({ ...ch })) })),
    };
    return c;
  };
  return {
    rows,
    async create(data) {
      const doc = new LogModel(data);
      await doc.validate();
      const row = { ...doc.toObject(), createdAt: new Date() };
      for (const [keys, opts] of uniqueIndexes) {
        if (!inPartial(row, opts.partialFilterExpression)) continue;
        if (rows.some((r) => inPartial(r, opts.partialFilterExpression) && Object.keys(keys).every((k) => r[k] === row[k]))) {
          const err = new Error(`E11000 duplicate key error index: ${opts.name}`);
          err.code = 11000;
          throw err;
        }
      }
      rows.push(row);
      return row;
    },
    findOne: (filter) => ({ lean: async () => { const r = rows.find((x) => matches(x, filter)); return r ? { ...r } : null; } }),
    find: (filter) => chain(rows.filter((r) => matches(r, filter))),
    async updateOne(filter, update) {
      const r = rows.find((x) => matches(x, filter));
      if (!r) return { modifiedCount: 0 };
      Object.assign(r, update.$set || {});
      for (const [k, v] of Object.entries(update.$inc || {})) r[k] = (r[k] || 0) + v;
      return { modifiedCount: 1 };
    },
    exists: async (filter) => rows.some((r) => matches(r, filter)),
  };
}

function fakeOcrDocument(docs) {
  const rows = docs.map((d) => ({ processingState: null, statementReviewed: false, creditNote: false, excludedReason: null, classifiedAt: null, deletedInPaperlessAt: null, tags: [], customFields: [], ...structuredClone(d) }));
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

function harness(docs, { live = false } = {}) {
  const NotificationLog = fakeNotificationLog();
  const OcrDocument = fakeOcrDocument(docs);
  const sent = { emails: [], discord: [] };
  const deps = {
    NotificationLog,
    OcrDocument,
    sendMail: async (m) => { sent.emails.push(m); return { accepted: [m.to] }; },
    postDiscord: async (p) => { sent.discord.push(p); return { sent: true }; },
    getPdf: async () => ({ content: Buffer.from('%PDF-1.4 fake'), contentType: 'application/pdf' }),
    getBranding: async () => ({}),
  };
  const run = (kind, id, opts = {}) => notify(kind, id, { deps, mode: live ? 'live' : 'shadow', ...opts });
  return { NotificationLog, OcrDocument, sent, deps, run };
}

const invoice = (extra = {}) => ({ approval: { status: 'approved' }, paperlessId: 1131, title: 'Heron 260832', originalFileName: 'Heron 260832.pdf', correspondent: { name: 'Duttons Builders Merchants Ltd' }, documentType: PI, created: new Date('2026-10-01T00:00:00Z'), ...extra });

// ── Templates ───────────────────────────────────────────────────────

describe('templates (section 3a, exact)', () => {
  const doc = invoice();

  it('fills the Paperless placeholders, plus the configured wording', () => {
    assert.deepEqual(placeholders(doc), {
      filename: 'Heron 260832',
      correspondent: 'Duttons Builders Merchants Ltd',
      document_type: 'Purchase Invoice',
      created: '2026-10-01',
      doc_url: 'https://app.example.test/paperless/ocr/1131',
      approve_url: 'https://app.example.test/paperless/ocr/1131/approve',
      docs_url: 'https://app.example.test/paperless/queues',
      sender: 'Heron CS | Documents',
      invoice_recipient: 'John',
      statement_recipient: 'Admin',
      credit_note_recipient: 'Admin',
      approver: '',
      reason: '',
    });
    assert.equal(placeholders({ paperlessId: 5 }).correspondent, 'None');
  });

  it('no name or company is hard-coded: unset names fall back to the address, the sender to the short company name', () => {
    delete process.env.NOTIFY_SENDER_NAME;
    delete process.env.NOTIFY_INVOICE_RECIPIENT_NAME;
    delete process.env.NOTIFY_STATEMENT_RECIPIENT_NAME;
    delete process.env.NOTIFY_INVOICE_EMAIL;
    process.env.COMPANY_SHORT_NAME = 'Acme';
    const v = placeholders(doc);
    assert.equal(v.sender, 'Acme | Documents');
    assert.equal(v.invoice_recipient, 'recipient', 'no name and no address');
    assert.equal(v.statement_recipient, 'bev@example.test', 'falls back to the configured address');
    assert.equal(v.credit_note_recipient, 'Admin');
    assert.equal(buildMessages('invoice', doc).discord.username, 'Acme | Documents');
    assert.match(buildMessages('statement', doc).discord.content, /^Emailed statement to bev@example\.test: /);
    assert.match(buildMessages('statement', doc).email.text, /added to https:\/\/app\.example\.test\/paperless\/queues/);
    for (const src of ['mongoose/services/paperless/documentNotifyService.js', 'mongoose/views/tailwindcss/paperless/entry.ejs']) {
      assert.doesNotMatch(fs.readFileSync(path.join(process.cwd(), src), 'utf8'), /\bJohn\b|\bBev\b|Heron/, `${src} names a person or the company`);
    }
    assert.equal(fill('{{a}} {{ b }} {{c}}', { a: 1, b: 2 }), '1 2 {{c}}');
  });

  it('E1 invoice email, word for word', () => {
    const m = buildMessages('invoice', doc);
    assert.equal(m.email.to, 'john@example.test');
    assert.equal(m.email.subject, 'New purchase invoice: Heron 260832 from Duttons Builders Merchants Ltd');
    assert.equal(m.email.text, [
      'A new purchase invoice has been added to Heron CS | Documents.',
      '', '',
      'Title: Heron 260832',
      'Type: Purchase Invoice',
      'Date: 2026-10-01',
      '',
      'https://app.example.test/paperless/ocr/1131',
      '',
      'Document Attached.',
    ].join('\n'));
    assert.deepEqual(buildMessages('invoice_resend', doc).email, m.email, 'WF9 uses the identical email');
  });

  it('C2a statement and E2 credit note to Bev', () => {
    const s = buildMessages('statement', { ...doc, documentType: STATEMENT }).email;
    assert.equal(s.to, 'bev@example.test');
    assert.equal(s.subject, 'New statement: Heron 260832 from Duttons Builders Merchants Ltd');
    assert.equal(s.text, 'A new statement has been added to https://app.example.test/paperless/queues\n\nTitle: Heron 260832\nType: Supplier Statement\nDate: 2026-10-01\n\nStatement: https://app.example.test/paperless/ocr/1131');
    const c = buildMessages('credit_note', doc).email;
    assert.equal(c.to, 'credits@example.test', 'credit notes have their own recipient');
    assert.equal(c.subject, 'New credit note: Heron 260832 from Duttons Builders Merchants Ltd');
    assert.equal(c.text, 'A new credit note has been added to Heron CS | Documents.\n\nTitle: Heron 260832\nType: Purchase Invoice\nDate: 2026-10-01');
    const cm = buildMessages('credit_note', doc).email;
    assert.equal(cm.heading, 'New credit note');
    assert.deepEqual(cm.button, { text: 'Open the document', url: 'https://app.example.test/paperless/ocr/1131' });
  });

  it('every Discord message, as the configured sender, naming the configured recipients', () => {
    const url = 'https://app.example.test/paperless/ocr/1131';
    const expected = {
      new_doc: `New document: Heron 260832 (Purchase Invoice) from Duttons Builders Merchants Ltd - ${url}`,
      statement: `Emailed statement to Admin: Heron 260832 - ${url}`,
      invoice: `Emailed invoice to John: Heron 260832 - ${url}`,
      invoice_resend: `Re-sent invoice to John: Heron 260832 - ${url}`,
      kashflow: `Document added to kashflow: Heron 260832 - ${url}`,
      credit_note: `Emailed credit note to Admin: Heron 260832 - ${url}`,
    };
    for (const [kind, content] of Object.entries(expected)) {
      assert.deepEqual(buildMessages(kind, doc).discord, { username: 'Heron CS | Documents', content }, kind);
    }
    assert.equal(buildMessages('new_doc', doc).email, null);
    assert.equal(buildMessages('kashflow', doc).email, null);
  });

  it('applies each kind to the same documents as its Paperless workflow', () => {
    assert.equal(KINDS.invoice.appliesTo({ documentType: PI }), true);
    assert.equal(KINDS.invoice.appliesTo({ documentType: SI }), false, 'WF3 is Purchase Invoice only');
    assert.equal(KINDS.credit_note.appliesTo({ documentType: SI }), false);
    assert.equal(KINDS.statement.appliesTo({ documentType: STATEMENT }), true);
    assert.equal(KINDS.statement.appliesTo({ documentType: PI }), false);
    assert.equal(KINDS.new_doc.appliesTo({ documentType: BANK }), true);
    assert.equal(KINDS.kashflow.appliesTo({ documentType: SI }), true);
  });
});

// ── notify() ────────────────────────────────────────────────────────

describe('notify', () => {
  it('defaults to shadow: records what would be sent and sends nothing', async () => {
    const h = harness([invoice()]);
    const r = await notify('invoice', 1131, { deps: h.deps });
    assert.equal(r.status, 'shadow');
    assert.deepEqual(r.channels.map((c) => [c.channel, c.status]), [['email', 'shadow'], ['discord', 'shadow']]);
    assert.deepEqual(h.sent, { emails: [], discord: [] });
    assert.equal(h.NotificationLog.rows[0].mode, 'shadow');
  });

  it('live: emails the PDF as the sender name and posts to Discord', async () => {
    const h = harness([invoice()], { live: true });
    const r = await h.run('invoice', 1131, { actor: user });
    assert.equal(r.status, 'sent');
    const [mail] = h.sent.emails;
    assert.equal(mail.to, 'john@example.test');
    assert.equal(mail.fromName, 'Heron CS | Documents');
    assert.equal(mail.attachments[0].filename, 'Heron 260832.pdf');
    assert.equal(mail.attachments[0].contentType, 'application/pdf');
    assert.equal(h.sent.discord[0].content, 'Emailed invoice to John: Heron 260832 - https://app.example.test/paperless/ocr/1131');
    assert.equal(h.NotificationLog.rows[0].status, 'sent');
    assert.equal(h.NotificationLog.rows[0].attempts, 1);
  });

  it('live email attaches the real PDF from Paperless', async () => {
    const h = harness([{ ...invoice(), paperlessId: 9001 }], { live: true });
    delete h.deps.getPdf;
    await h.run('invoice', 9001);
    assert.equal(h.sent.emails[0].attachments[0].content.subarray(0, 5).toString(), '%PDF-');
    assert.ok(mockPaperlessState().calls.some((c) => c.path === '/documents/9001/preview/'));
  });

  it('a one-shot kind fires exactly once, even when called concurrently', async () => {
    const h = harness([invoice()], { live: true });
    const results = await Promise.all(Array.from({ length: 5 }, () => h.run('invoice', 1131)));
    assert.equal(results.filter((r) => r.fired).length, 1);
    assert.ok(results.filter((r) => !r.fired).every((r) => r.reason === 'already-sent'));
    assert.equal(h.sent.emails.length, 1);
    assert.equal((await h.run('invoice', 1131)).reason, 'already-sent');
  });

  it('an invoice re-send fires every time (PB-6)', async () => {
    const h = harness([invoice()], { live: true });
    for (let i = 0; i < 3; i++) assert.equal((await h.run('invoice_resend', 1131)).fired, true);
    assert.equal(h.sent.emails.length, 3);
    assert.equal(h.NotificationLog.rows.filter((r) => r.kind === 'invoice_resend').length, 3);
  });

  it('skips documents a kind does not apply to, without claiming it', async () => {
    const h = harness([invoice({ documentType: SI })], { live: true });
    assert.equal((await h.run('invoice', 1131)).reason, 'not-applicable');
    assert.equal(h.NotificationLog.rows.length, 0);
  });

  it('records a missing recipient or Discord URL as skipped, and a missing mail transport as failed', async () => {
    delete process.env.NOTIFY_INVOICE_EMAIL;
    const h = harness([invoice()], { live: true });
    h.deps.postDiscord = async () => ({ skipped: true });
    const r = await h.run('invoice', 1131);
    assert.deepEqual(r.channels.map((c) => [c.channel, c.status]), [['email', 'skipped'], ['discord', 'skipped']]);
    assert.equal(r.status, 'sent', 'nothing failed');

    const h2 = harness([invoice()], { live: true });
    h2.deps.sendMail = async () => ({ fallback: true });
    const r2 = await h2.run('credit_note', 1131);
    assert.equal(r2.status, 'failed');
    assert.match(r2.channels[0].error, /No email transport/);
  });
});

describe('retryFailed', () => {
  it('resends only the channel that failed, then marks it sent', async () => {
    const h = harness([invoice()], { live: true });
    h.deps.sendMail = async () => { throw new Error('SMTP down'); };
    const first = await h.run('invoice', 1131);
    assert.equal(first.status, 'failed');
    assert.equal(h.sent.discord.length, 1, 'Discord went out');

    const mails = [];
    h.deps.sendMail = async (m) => { mails.push(m); return { accepted: [m.to] }; };
    const later = new Date(Date.now() + 60 * 60 * 1000);
    const r = await retryFailed({ deps: h.deps, now: later });
    assert.deepEqual(r, { retried: 1, sent: 1, failed: 0 });
    assert.equal(mails.length, 1);
    assert.equal(h.sent.discord.length, 1, 'Discord not posted twice');
    assert.equal(h.NotificationLog.rows[0].status, 'sent');
  });

  it('waits for the backoff and stops after the maximum attempts', async () => {
    const h = harness([invoice()], { live: true });
    h.deps.sendMail = async () => { throw new Error('down'); };
    await h.run('invoice', 1131);
    assert.equal((await retryFailed({ deps: h.deps, now: new Date() })).retried, 0, 'too soon');
    h.NotificationLog.rows[0].attempts = MAX_ATTEMPTS;
    assert.equal((await retryFailed({ deps: h.deps, now: new Date(Date.now() + 864e5) })).retried, 0, 'given up');
  });

  it('never retries shadow rows', async () => {
    const h = harness([invoice()]);
    await h.run('invoice', 1131);
    // Make the shadow row look exactly like a failed live one apart from its
    // mode, so only the live-only filter keeps it from being resent.
    const row = h.NotificationLog.rows[0];
    assert.equal(row.mode, 'shadow');
    row.status = 'failed';
    row.channels = row.channels.map((c) => ({ ...c, status: 'failed' }));
    assert.equal((await retryFailed({ deps: h.deps, now: new Date(Date.now() + 864e5) })).retried, 0);
    assert.equal(h.sent.emails.length, 0);
    assert.equal(h.sent.discord.length, 0);
  });
});

// ── Approval notices ───────────────────────────────────────────────

describe('approval notices', () => {
  const pending = (extra = {}) => invoice({ approval: { status: 'pending' }, ...extra });

  it('approval request for an invoice goes to the invoice recipient with the approve link', () => {
    const m = buildMessages('approval_request_invoice', pending({ paperlessId: 1 }));
    assert.equal(m.email.to, 'john@example.test');
    assert.equal(m.email.subject, 'Approve: Heron 260832 from Duttons Builders Merchants Ltd');
    assert.equal(m.email.heading, 'Invoice to approve');
    assert.equal(m.email.text, 'A new Purchase Invoice from Duttons Builders Merchants Ltd needs your approval.\n\nTitle: Heron 260832\nDate: 2026-10-01');
    assert.deepEqual(m.email.button, { text: 'Review and approve', url: 'https://app.example.test/paperless/ocr/1/approve' });
    assert.equal(m.discord.content, 'Sent Purchase Invoice to John for approval: Heron 260832 - https://app.example.test/paperless/ocr/1/approve');
  });

  it('subcontractor invoices get the approval request too', async () => {
    assert.equal(KINDS.approval_request_invoice.appliesTo({ documentType: SI }), true);
    assert.equal(KINDS.approval_request_invoice.appliesTo({ documentType: STATEMENT }), false);
    const h = harness([pending({ documentType: SI })], { live: true });
    const r = await h.run('approval_request_invoice', 1131);
    assert.equal(r.fired, true);
    assert.equal(h.sent.emails[0].to, 'john@example.test');
  });

  it('statement approval request goes to the statement recipient', () => {
    assert.equal(KINDS.approval_request_statement.appliesTo({ documentType: PI }), false);
    const m = buildMessages('approval_request_statement', pending({ documentType: STATEMENT }));
    assert.equal(m.email.to, 'bev@example.test');
    assert.equal(m.email.heading, 'Statement to approve');
    assert.equal(m.email.subject, 'Approve: Heron 260832 from Duttons Builders Merchants Ltd');
    assert.equal(m.email.button.url, 'https://app.example.test/paperless/ocr/1131/approve');
    assert.equal(m.discord.content, 'Sent Supplier Statement to Admin for approval: Heron 260832 - https://app.example.test/paperless/ocr/1131/approve');
  });

  it('approval request fires once', async () => {
    const h = harness([pending()], { live: true });
    assert.equal((await h.run('approval_request_invoice', 1131)).fired, true);
    assert.equal((await h.run('approval_request_invoice', 1131)).reason, 'already-sent');
    assert.equal(h.sent.emails.length, 1);
  });

  it('approval request with no recipient is skipped, not failed', async () => {
    delete process.env.NOTIFY_INVOICE_EMAIL;
    const h = harness([pending()], { live: true });
    const r = await h.run('approval_request_invoice', 1131);
    assert.equal(r.channels.find((c) => c.channel === 'email').status, 'skipped');
    assert.equal(r.status, 'sent', 'nothing failed');
    assert.equal(h.sent.emails.length, 0);
  });

  it('re-send picks the spec by kind of document', () => {
    const inv = buildMessages('approval_request_resend', pending());
    assert.equal(inv.email.to, 'john@example.test');
    assert.equal(inv.email.heading, 'Invoice to approve');
    assert.equal(inv.discord.content, 'Re-sent Purchase Invoice for approval: Heron 260832 - https://app.example.test/paperless/ocr/1131/approve');
    const st = buildMessages('approval_request_resend', pending({ documentType: STATEMENT }));
    assert.equal(st.email.to, 'bev@example.test');
    assert.equal(st.email.heading, 'Statement to approve');
    assert.equal(KINDS.approval_request_resend.appliesTo({ documentType: BANK }), false);
  });

  it('approved and rejected are Discord posts only', () => {
    const a = buildMessages('approved', pending(), { extra: { approver: 'jack' } });
    assert.equal(a.email, null);
    assert.equal(a.discord.content, 'Approved by jack: Heron 260832 - https://app.example.test/paperless/ocr/1131');
  });

  it('rejected post carries approver and reason', async () => {
    const h = harness([pending()], { live: true });
    const r = await h.run('rejected', 1131, { extra: { approver: 'jack', reason: 'Not ours' } });
    assert.equal(r.fired, true);
    assert.equal(h.sent.discord[0].content, 'Rejected by jack: Heron 260832 — Not ours - https://app.example.test/paperless/ocr/1131');
    assert.equal(h.sent.emails.length, 0);
    assert.deepEqual(h.NotificationLog.rows[0].values, { approver: 'jack', reason: 'Not ours' });
  });

  it('a retried rejected post keeps the approver and reason', async () => {
    const h = harness([pending()], { live: true });
    h.deps.postDiscord = async () => { throw new Error('Discord down'); };
    const first = await h.run('rejected', 1131, { extra: { approver: 'jack', reason: 'Not ours' } });
    assert.equal(first.status, 'failed');
    const posts = [];
    h.deps.postDiscord = async (p) => { posts.push(p); return { sent: true }; };
    const r = await retryFailed({ deps: h.deps, now: new Date(Date.now() + 60 * 60 * 1000) });
    assert.deepEqual(r, { retried: 1, sent: 1, failed: 0 });
    assert.equal(posts[0].content, 'Rejected by jack: Heron 260832 — Not ours - https://app.example.test/paperless/ocr/1131');
  });

  it('rows without extra store no values', async () => {
    const h = harness([pending()]);
    await h.run('approval_request_invoice', 1131);
    assert.equal(h.NotificationLog.rows[0].values ?? null, null);
  });

  it('no link points at the Paperless UI', () => {
    process.env.PAPERLESS_UI_URL = 'https://docs.heroncs.co.uk';
    const docs = [pending(), pending({ documentType: SI }), pending({ documentType: STATEMENT }), pending({ documentType: BANK })];
    for (const kind of Object.keys(KINDS)) {
      for (const d of docs) {
        if (!KINDS[kind].appliesTo(d)) continue;
        const m = buildMessages(kind, d, { extra: { approver: 'a', reason: 'b' } });
        assert.doesNotMatch(JSON.stringify(m), /docs\.heroncs\.co\.uk/, kind);
      }
    }
  });

  it('BASE_URL unset gives relative links; a trailing slash is trimmed', () => {
    delete process.env.BASE_URL;
    let v = placeholders(pending());
    assert.equal(v.doc_url, '/paperless/ocr/1131');
    assert.equal(v.approve_url, '/paperless/ocr/1131/approve');
    assert.equal(v.docs_url, '/paperless/queues');
    process.env.BASE_URL = 'https://app.example.test/';
    v = placeholders(pending());
    assert.equal(v.doc_url, 'https://app.example.test/paperless/ocr/1131');
  });

  it('the approval kinds are logged: requests once, re-sends and decisions every time', () => {
    for (const k of ['approval_request_invoice', 'approval_request_statement']) assert.ok(ONE_SHOT_KINDS.includes(k), k);
    for (const k of ['approval_request_resend', 'approved', 'rejected']) assert.ok(REPEATABLE_KINDS.includes(k), k);
    for (const k of ['invoice', 'statement']) assert.ok(ONE_SHOT_KINDS.includes(k), `${k} kept for history`);
  });

  it('following Paperless sends nothing for completed entry or reviewed statements', () => {
    assert.equal(ingest.STEP_NOTIFICATION.complete_entry, undefined);
    assert.equal(ingest.STEP_NOTIFICATION.mark_reviewed, undefined);
    assert.equal(ingest.STEP_NOTIFICATION.mark_sent, 'kashflow');
  });
});

// ── Exactly once per PB, across both paths ──────────────────────────

describe('each PB notification fires exactly once', () => {
  // Route entry-service and ingest notifications into one harness
  const wire = (h) => (kind, id, opts = {}) => notify(kind, id, { deps: h.deps, mode: 'live', ...opts });
  const count = (h, kind) => h.NotificationLog.rows.filter((r) => r.kind === kind).length;
  const fullEntry = { invoiceNumber: '260832', invoiceDate: new Date('2026-10-01'), invoiceTotal: 198.93, lines: [{ description: 'Spoil', total: 20 }], savedAt: new Date() };

  it('PB-1 new document: once, however many times the webhook is delivered', async () => {
    const h = harness([]);
    const ingestOne = async (id) => { if (!h.OcrDocument.rows.some((r) => r.paperlessId === id)) h.OcrDocument.rows.push({ ...invoice({ paperlessId: id }), processingState: null, tags: [], customFields: [], classifiedAt: null, statementReviewed: false, added: new Date() }); };
    for (let i = 0; i < 3; i++) await handleDocumentAdded(9100, { OcrDocument: h.OcrDocument, ingestOne, connect: null, notify: wire(h), ...noReads });
    assert.equal(count(h, 'new_doc'), 1);
    assert.equal(h.sent.discord.filter((p) => p.content.startsWith('New document:')).length, 1);
  });

  it('PB-1 an update to an older document is not announced as new', async () => {
    const old = new Date(Date.now() - 90 * 86_400_000);
    const h = harness([
      invoice({ paperlessId: 9101, processingState: 'awaiting_entry', classifiedAt: old, added: old }),
      invoice({ paperlessId: 9102, processingState: 'awaiting_entry', classifiedAt: old }),
    ]);
    for (const id of [9101, 9102]) {
      await handleDocumentAdded(id, { OcrDocument: h.OcrDocument, ingestOne: async () => {}, connect: null, notify: wire(h), ...noReads });
    }
    assert.equal(count(h, 'new_doc'), 0, 'neither the old one nor the one with no added date');
    assert.deepEqual(h.sent.discord, []);
  });

  it('PB-1 reconciliation announces a missed document added inside the window, not older ones', async () => {
    const h = harness([]);
    const now = new Date();
    mockPaperlessState().documents.push(
      { id: 9200, title: 'new.pdf', document_type: 1, tags: [], custom_fields: [], content: '', created: '2026-10-03', added: now.toISOString(), modified: now.toISOString() },
      { id: 9201, title: 'old-but-touched.pdf', document_type: 1, tags: [], custom_fields: [], content: '', created: '2026-01-01', added: '2026-01-01T00:00:00Z', modified: now.toISOString() },
    );
    const ingestOne = async (id) => { if (!h.OcrDocument.rows.some((r) => r.paperlessId === id)) h.OcrDocument.rows.push({ ...invoice({ paperlessId: id }), processingState: null, tags: [], customFields: [], classifiedAt: null, statementReviewed: false, modified: now }); };
    await reconcileRecentDocuments({ OcrDocument: h.OcrDocument, ingestOne, api: makeMockClient(), connect: null, lookbackHours: 1, notify: wire(h) });
    await reconcileRecentDocuments({ OcrDocument: h.OcrDocument, ingestOne, api: makeMockClient(), connect: null, lookbackHours: 1, notify: wire(h) });
    assert.deepEqual(h.NotificationLog.rows.filter((r) => r.kind === 'new_doc').map((r) => r.paperlessId), [9200]);
  });

  it('complete entry no longer sends the invoice email', async () => {
    const h = harness([invoice({ processingState: 'awaiting_entry', entry: fullEntry })]);
    const kinds = [];
    const spy = (kind, id, opts) => { kinds.push(kind); return wire(h)(kind, id, opts); };
    const r = await entrySvc.completeEntry(h.OcrDocument, 1131, user, { modifyTags: async () => {}, notify: spy });
    assert.equal(r.ok, true);
    h.OcrDocument.rows[0].tags = [T.dataEntryDone];
    await syncDocument(h.OcrDocument, 1131, { notify: spy });
    assert.ok(!kinds.includes('invoice'), kinds.join());
    assert.equal(count(h, 'invoice'), 0);
    assert.equal(h.sent.emails.length, 0);
  });

  it('following a Paperless "data entry done" tag moves the state but sends no invoice email', async () => {
    const h = harness([invoice({ processingState: 'awaiting_entry', classifiedAt: new Date(), tags: [T.dataEntryDone] })]);
    const res = await syncDocument(h.OcrDocument, 1131, { notify: wire(h) });
    assert.deepEqual(res.followed, ['complete_entry']);
    assert.equal(h.OcrDocument.rows[0].processingState, 'entered');
    assert.equal(count(h, 'invoice'), 0);
  });

  it('PB-8 KashFlow: once across the send and the follow; the state moves to sent', async () => {
    const h = harness([invoice({ processingState: 'entered' })]);
    await entrySvc.recordSentToKashflow(h.OcrDocument, 1131, user, { notify: wire(h) });
    assert.equal(h.OcrDocument.rows[0].processingState, 'sent');
    h.OcrDocument.rows[0].tags = [T.added];
    await syncDocument(h.OcrDocument, 1131, { notify: wire(h) });
    await entrySvc.recordSentToKashflow(h.OcrDocument, 1131, user, { notify: wire(h) });
    assert.equal(count(h, 'kashflow'), 1);
  });

  it('a send that accepted a line mismatch records why on the mark_sent history entry', async () => {
    const h = harness([invoice({ processingState: 'entered' })]);
    const note = "Sent with lines that don't add up to the invoice, accepted by the sender as the supplier's own figures.";
    await entrySvc.recordSentToKashflow(h.OcrDocument, 1131, user, { note, notify: wire(h) });
    const row = h.OcrDocument.rows[0];
    assert.equal(row.processingState, 'sent');
    const sent = (row.processingHistory || []).find((e) => e.action === 'mark_sent');
    assert.equal(sent?.note, note);
    // Without a note the entry carries none, as before
    const h2 = harness([invoice({ processingState: 'entered' })]);
    await entrySvc.recordSentToKashflow(h2.OcrDocument, 1131, user, { notify: wire(h2) });
    assert.equal((h2.OcrDocument.rows[0].processingHistory || []).find((e) => e.action === 'mark_sent')?.note ?? null, null);
  });

  it('PB-8 a send straight from the draft screen goes via entered, without sending the invoice email', async () => {
    const h = harness([invoice({ processingState: 'awaiting_entry' })]);
    await entrySvc.recordSentToKashflow(h.OcrDocument, 1131, user, { notify: wire(h) });
    assert.equal(h.OcrDocument.rows[0].processingState, 'sent');
    assert.equal(count(h, 'invoice'), 0);
    assert.equal(count(h, 'kashflow'), 1);
  });

  it('PB-9 credit note: once, even after an admin unflags and it is flagged again', async () => {
    const h = harness([invoice({ processingState: 'awaiting_entry' })]);
    const d = { setFields: async () => {}, notify: wire(h) };
    await entrySvc.setCreditNote(h.OcrDocument, 1131, true, user, d);
    await entrySvc.setCreditNote(h.OcrDocument, 1131, false, { ...user, isAdmin: true }, d);
    await entrySvc.setCreditNote(h.OcrDocument, 1131, true, user, d);
    h.OcrDocument.rows[0].tags = [T.notifiedCredit];
    await syncDocument(h.OcrDocument, 1131, { notify: wire(h) });
    assert.equal(count(h, 'credit_note'), 1);
  });

  it('mark reviewed no longer sends the statement email', async () => {
    const stmt = { paperlessId: 1124, title: 'CU0091724', correspondent: { name: 'IRIS Software' }, documentType: STATEMENT, created: new Date('2026-09-29'), classifiedAt: new Date(), approval: { status: 'approved' } };
    const h = harness([stmt]);
    const tagCalls = [];
    const kinds = [];
    const d = { modifyTags: async (id, changes) => { tagCalls.push([id, changes]); }, notify: (kind, id, opts) => { kinds.push(kind); return wire(h)(kind, id, opts); } };
    const first = await entrySvc.markReviewed(h.OcrDocument, 1124, user, d);
    assert.equal(first.firstTime, true);
    assert.equal(first.paperlessWarning, null);
    assert.equal((await entrySvc.markReviewed(h.OcrDocument, 1124, user, d)).firstTime, false);
    // Only the first mark touches Paperless (takes it out of the inbox)
    assert.deepEqual(tagCalls, [[1124, { remove: ['inbox'] }]]);
    h.OcrDocument.rows[0].tags = [T.notifiedStatement];
    await syncDocument(h.OcrDocument, 1124, { notify: d.notify });
    assert.ok(!kinds.includes('statement'), kinds.join());
    assert.equal(count(h, 'statement'), 0);

    const h2 = harness([{ ...stmt, tags: [T.notifiedStatement] }]);
    const res = await syncDocument(h2.OcrDocument, 1124, { notify: wire(h2) });
    assert.deepEqual(res.followed, ['mark_reviewed']);
    assert.equal(count(h2, 'statement'), 0);
  });

  it('mark reviewed: a Paperless failure still marks it reviewed and says what to do by hand', async () => {
    const stmt = { paperlessId: 1125, title: 'S1', correspondent: { name: 'X' }, documentType: STATEMENT, created: new Date('2026-09-29'), classifiedAt: new Date(), approval: { status: 'approved' } };
    const h = harness([stmt]);
    const d = { modifyTags: async () => { throw new Error('down'); }, notify: wire(h) };
    const res = await entrySvc.markReviewed(h.OcrDocument, 1125, user, d);
    assert.equal(res.ok, true);
    assert.equal(h.OcrDocument.rows[0].statementReviewed, true);
    assert.match(res.paperlessWarning, /inbox tag/);
  });

  it('resend repeats the approval request and adds no Paperless tag', async () => {
    const h = harness([invoice({ paperlessId: 9002, processingState: 'awaiting_entry', approval: { status: 'pending' } })]);
    const tagCalls = [];
    const d = { notify: wire(h), modifyTags: async (...a) => { tagCalls.push(a); } };
    for (let i = 0; i < 2; i++) assert.equal((await entrySvc.resendInvoice(h.OcrDocument, 9002, user, d)).ok, true);
    assert.equal(count(h, 'approval_request_resend'), 2);
    assert.equal(h.sent.emails.length, 2);
    assert.equal(h.sent.emails[0].to, 'john@example.test');
    assert.deepEqual(tagCalls, []);
    assert.ok(!mockPaperlessState().calls.some((c) => c.method !== 'GET'), 'nothing written to Paperless');
    assert.equal(entrySvc.resendApprovalRequest, entrySvc.resendInvoice);
    const si = harness([invoice({ documentType: SI, approval: { status: 'pending' } })]);
    assert.equal((await entrySvc.resendInvoice(si.OcrDocument, 1131, user, { notify: wire(si) })).ok, true, 'subcontractor invoices too');
    const stmt = harness([invoice({ documentType: STATEMENT, approval: { status: 'rejected', reason: 'x' } })]);
    await entrySvc.resendInvoice(stmt.OcrDocument, 1131, user, { notify: wire(stmt) });
    assert.equal(stmt.sent.emails[0].to, 'bev@example.test', 'statements go to the statement recipient');
    const bank = harness([invoice({ documentType: BANK })]);
    assert.equal((await entrySvc.resendInvoice(bank.OcrDocument, 1131, user, { notify: wire(bank) })).reason, 'not-applicable');
    // Already approved: nothing to ask for
    const done = harness([invoice()]);
    const r = await entrySvc.resendInvoice(done.OcrDocument, 1131, user, { notify: wire(done) });
    assert.equal(r.ok, false);
    assert.equal(r.reason, 'already-approved');
    assert.equal(done.NotificationLog.rows.length, 0);
  });
});

describe('following Paperless', () => {
  const inv = (state, tags, extra = {}) => ({ documentType: PI, processingState: state, tags, customFields: [], ...extra });

  it('moves forward to match the tags, one step at a time', () => {
    assert.deepEqual(followSteps(inv('awaiting_entry', [T.dataEntryDone])), ['complete_entry']);
    const linked = { kashflowPurchaseId: 14806 };
    assert.deepEqual(followSteps(inv('awaiting_entry', [T.added], linked)), ['complete_entry', 'mark_sent']);
    assert.deepEqual(followSteps(inv('entered', [T.added], linked)), ['mark_sent']);
    assert.deepEqual(followSteps(inv('entered', [T.notifiedCredit])), ['flag_credit_note']);
    assert.deepEqual(followSteps(inv('awaiting_entry', [], { customFields: [{ fieldId: 58, value: true }] })), ['flag_credit_note']);
  });

  it("`added` with no KashFlow purchase is a copied tag, not a send (#1178: a Paperless split)", () => {
    assert.deepEqual(followSteps(inv('awaiting_entry', [T.added])), []);
    assert.deepEqual(followSteps(inv('awaiting_entry', [T.added, T.dataEntryDone])), ['complete_entry']);
    const copy = { documentType: PI, tags: [T.added, tag(20, 'notified/kashflow')], customFields: [], kashflowPurchaseId: null };
    assert.equal(ingest.initialStateFromPaperless(copy, { requireLink: true }).processingState, 'awaiting_entry');
    assert.equal(ingest.initialStateFromPaperless(copy).processingState, 'sent', 'the H7 backfill reads tags as they are');
    assert.equal(ingest.initialStateFromPaperless({ ...copy, kashflowPurchaseId: 14806 }, { requireLink: true }).processingState, 'sent');
  });

  it('never moves backwards or touches unclassified documents', () => {
    assert.deepEqual(followSteps(inv('sent', [T.dataEntryDone])), []);
    assert.deepEqual(followSteps(inv('entered', [])), [], 'tag removed in Paperless: hcs-app keeps its state');
    assert.deepEqual(followSteps(inv('manual_kashflow', [T.added])), []);
    assert.deepEqual(followSteps(inv(null, [T.added])), []);
    assert.deepEqual(followSteps({ documentType: STATEMENT, tags: [T.notifiedStatement], classifiedAt: null }), []);
    assert.deepEqual(followSteps({ documentType: BANK, tags: [T.added] }), []);
  });

  it('can be switched off at cutover', async () => {
    process.env.PAPERLESS_FOLLOW_TAGS = 'false';
    const M = fakeOcrDocument([invoice({ processingState: 'awaiting_entry', tags: [T.dataEntryDone] })]);
    assert.deepEqual(await followPaperlessTags(M, 1131), []);
    assert.equal(M.rows[0].processingState, 'awaiting_entry');
  });

  it('records each followed step as the system user with a note', async () => {
    const M = fakeOcrDocument([invoice({ processingState: 'awaiting_entry', tags: [T.added], kashflowPurchaseId: 14806 })]);
    assert.deepEqual(await followPaperlessTags(M, 1131), ['complete_entry', 'mark_sent']);
    const h = M.rows[0].processingHistory;
    assert.deepEqual(h.map((e) => [e.action, e.by.name, e.note]), [
      ['complete_entry', 'system', 'Followed a Paperless tag change'],
      ['mark_sent', 'system', 'Followed a Paperless tag change'],
    ]);
  });
});

describe('unlink', () => {
  it('moves sent back to entered when something was entered', async () => {
    const M = fakeOcrDocument([invoice({ processingState: 'sent', entry: { savedAt: new Date('2026-10-01'), invoiceNumber: '260832' } })]);
    assert.equal((await entrySvc.recordUnlinked(M, 1131, user)).ok, true);
    assert.equal(M.rows[0].processingState, 'entered');
    assert.equal((await entrySvc.recordUnlinked(M, 1131, user)).reason, 'not-sent');
  });
});

describe('H6 wiring', () => {
  const read = (p) => fs.readFileSync(path.resolve(p), 'utf8');
  it('routes, RBAC, retry job and settings are registered', () => {
    const routes = read('mongoose/routes/paperlessRoutes.js');
    assert.ok(routes.includes('router.post("/paperless/ocr/:paperlessId/resend-invoice", ...docs("manage"), entryCtrl.postResendInvoice)'));
    assert.ok(routes.includes('router.post("/paperless/ocr/:paperlessId/reviewed", ...docs("edit"), entryCtrl.postReviewed)'));
    const rbac = read('mongoose/config/rolePermissionsConfig.js');
    assert.match(rbac, /'\/paperless\/ocr\/:paperlessId\/resend-invoice':\s+\['admin'\]/);
    assert.match(rbac, /'\/paperless\/ocr\/:paperlessId\/reviewed':\s+\['admin'\]/);
    assert.match(read('mongoose/services/jobRegistry.js'), /scheduler\.register\('paperless-notification-retry'/);
    const reg = read('services/configRegistry.js');
    for (const k of ['NOTIFY_MODE', 'NOTIFY_INVOICE_EMAIL', 'NOTIFY_STATEMENT_EMAIL', 'NOTIFY_CREDIT_NOTE_EMAIL', 'DISCORD_WEBHOOK_URL', 'PAPERLESS_FOLLOW_TAGS']) assert.ok(reg.includes(`key: '${k}'`), k);
  });

  it('the KashFlow send and unlink record the state change', () => {
    const ctrl = read('mongoose/controllers/paperlessController.js');
    assert.equal((ctrl.match(/documentEntry\.recordSentToKashflow\(/g) || []).length, 2, 'direct and webhook paths');
    assert.match(ctrl, /documentEntry\.recordUnlinked\(/);
    assert.match(ctrl, /modifyPaperlessDocumentTags\(paperlessId, \{ remove: \['added'\] \}\)/);
  });
});

describe('branded document emails', () => {
  const pending = (extra = {}) => invoice({ approval: { status: 'pending' }, ...extra });
  const send = async (docExtra = {}, tweak = () => {}) => {
    const h = harness([pending(docExtra)], { live: true });
    tweak(h);
    await h.run('approval_request_invoice', 1131);
    return h.sent.emails[0];
  };

  it('branded email has the heading, body and button', async () => {
    const m = await send();
    assert.match(m.html, /Invoice to approve/);
    assert.match(m.html, /needs your approval\./);
    assert.match(m.html, /Review and approve/);
    assert.match(m.html, /href="https:\/\/app\.example\.test\/paperless\/ocr\/1131\/approve"/);
    assert.match(m.html, /automated message/);
    assert.match(m.text, /\n\nReview and approve: https:\/\/app\.example\.test\/paperless\/ocr\/1131\/approve$/);
  });

  it('bodyToParagraphsHtml splits blocks and escapes', () => {
    assert.equal(notifySvc.bodyToParagraphsHtml('a <b>\nc\n\nd & e'), '<p style="margin:0 0 14px;">a &lt;b&gt;<br>c</p><p style="margin:0 0 14px;">d &amp; e</p>');
  });

  it('branded body escapes fill-ins', async () => {
    const m = await send({ correspondent: { name: 'A & B <Ltd>' }, title: `O'Neil "x"` });
    assert.match(m.html, /A &amp; B &lt;Ltd&gt;/);
    assert.doesNotMatch(m.html, /A & B <Ltd>/);
    assert.match(m.text, /A & B <Ltd>/);
    assert.match(m.text, /O'Neil "x"/);
  });

  it('branding header and footer are included when enabled', async () => {
    const m = await send({}, (h) => { h.deps.getBranding = async () => ({ headerEnabled: true, headerHtml: '<p>HDR</p>', footerEnabled: true, footerHtml: '<p>FTR</p>' }); });
    assert.match(m.html, /<p>HDR<\/p>[\s\S]*Invoice to approve[\s\S]*<p>FTR<\/p>/);
  });

  it('a branding lookup failure still sends the email', async () => {
    const m = await send({}, (h) => { h.deps.getBranding = async () => { throw new Error('db down'); }; });
    assert.ok(m);
    assert.match(m.html, /Invoice to approve/);
  });

  it('the PDF is still attached and a text part is sent', async () => {
    const m = await send();
    assert.equal(m.attachments.length, 1);
    assert.ok(m.text.length > 0);
    assert.match(m.html, /^\s*<!doctype html/i);
  });

  it('no unsubscribe footer', async () => {
    const m = await send();
    assert.doesNotMatch(m.html, /unsubscribe/i);
    assert.doesNotMatch(m.text, /unsubscribe/i);
  });

  it('retried emails get the same HTML', async () => {
    const h = harness([pending()], { live: true });
    h.deps.sendMail = async () => { throw new Error('SMTP down'); };
    await h.run('approval_request_invoice', 1131);
    const mails = [];
    h.deps.sendMail = async (m) => { mails.push(m); return { accepted: [m.to] }; };
    await retryFailed({ deps: h.deps, now: new Date(Date.now() + 60 * 60 * 1000) });
    assert.match(mails[0].html, /Invoice to approve/);
  });
});

// ── Review fixes (6.227.0) ──────────────────────────────────────────

describe('approval notice safeguards', () => {
  const saved = { url: process.env.DISCORD_WEBHOOK_URL, inv: process.env.NOTIFY_INVOICE_EMAIL };
  afterEach(() => {
    for (const [k, v] of [['DISCORD_WEBHOOK_URL', saved.url], ['NOTIFY_INVOICE_EMAIL', saved.inv]]) {
      if (v === undefined) delete process.env[k]; else process.env[k] = v;
    }
  });

  it('Discord posts ping nobody, whatever the name or reason says', async () => {
    const { default: axios } = await import('axios');
    const realPost = axios.post;
    const posts = [];
    axios.post = async (url, body) => { posts.push({ url, body }); return { status: 204 }; };
    try {
      process.env.DISCORD_WEBHOOK_URL = 'https://discord.invalid/webhook';
      const h = harness([invoice()], { live: true });
      delete h.deps.postDiscord; // the real one, with axios stubbed
      const r = await h.run('rejected', 1131, { extra: { approver: '@everyone', reason: '@here look' } });
      assert.equal(r.status, 'sent');
      assert.equal(posts.length, 1);
      assert.deepEqual(posts[0].body.allowed_mentions, { parse: [] });
      assert.match(posts[0].body.content, /@everyone/);
    } finally {
      axios.post = realPost;
    }
  });

  it('warns when no email recipient is set', async () => {
    const { default: logger } = await import('../services/loggerService.js');
    const realWarn = logger.warn;
    const warnings = [];
    logger.warn = (m) => { warnings.push(String(m)); };
    try {
      delete process.env.NOTIFY_INVOICE_EMAIL;
      const h = harness([invoice()], { live: true });
      const r = await h.run('approval_request_resend', 1131);
      assert.equal(r.channels.find((c) => c.channel === 'email').status, 'skipped');
      assert.ok(warnings.some((w) => /No email recipient is set for paperlessId=1131/.test(w)), warnings.join('\n'));
    } finally {
      logger.warn = realWarn;
    }
  });

  it('the re-send flash says when no email went out for want of a recipient', async () => {
    const { resendFlash } = await import('../mongoose/controllers/documentEntryController.js');
    const skipped = { status: 'sent', channels: [{ channel: 'email', status: 'skipped', to: null }, { channel: 'discord', status: 'sent' }] };
    const [type, message] = resendFlash(skipped);
    assert.equal(type, 'error');
    assert.match(message, /No email went out: no approval recipient is set/);
    assert.deepEqual(resendFlash({ status: 'sent', channels: [{ channel: 'email', status: 'sent', to: 'a@x.test' }] }), ['success', 'Approval request re-sent.']);
    assert.deepEqual(resendFlash({ status: 'shadow', channels: [{ channel: 'email', status: 'shadow', to: 'a@x.test' }] }), ['success', 'Approval request re-send recorded.']);
  });
});
