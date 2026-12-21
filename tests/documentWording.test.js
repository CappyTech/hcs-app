import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

process.env.PAPERLESS_URL = 'mock';

import notifySvc from '../mongoose/services/paperless/documentNotifyService.js';
import wordingSvc from '../mongoose/services/paperless/documentWordingService.js';
import registry from '../services/configRegistry.js';

/** 6.228.0: the document notice wording comes from settings, standard wording otherwise. */

const { buildMessages } = notifySvc;
const { WORDING, FILL_INS, wordingKeys, resolve, isEdited, unknownFillIns, DISCORD_MAX } = wordingSvc;

const PI = { id: 1, name: 'Purchase Invoice' };
const STATEMENT = { id: 2, name: 'Supplier Statement' };
const doc = { paperlessId: 42, title: 'Example invoice', correspondent: { name: 'Example Supplier' }, documentType: PI, created: new Date('2026-12-01') };
const stmt = { ...doc, title: 'Example statement', documentType: STATEMENT };

const KEYS = [
  'NOTIFY_TPL_INVOICE_APPROVAL_SUBJECT', 'NOTIFY_TPL_INVOICE_APPROVAL_HEADING', 'NOTIFY_TPL_INVOICE_APPROVAL_BODY', 'NOTIFY_TPL_INVOICE_APPROVAL_DISCORD',
  'NOTIFY_TPL_STATEMENT_APPROVAL_SUBJECT', 'NOTIFY_TPL_STATEMENT_APPROVAL_HEADING', 'NOTIFY_TPL_STATEMENT_APPROVAL_BODY', 'NOTIFY_TPL_STATEMENT_APPROVAL_DISCORD',
  'NOTIFY_TPL_CREDIT_NOTE_SUBJECT', 'NOTIFY_TPL_CREDIT_NOTE_HEADING', 'NOTIFY_TPL_CREDIT_NOTE_BODY', 'NOTIFY_TPL_CREDIT_NOTE_DISCORD',
  'NOTIFY_TPL_NEW_DOC_DISCORD', 'NOTIFY_TPL_KASHFLOW_DISCORD', 'NOTIFY_TPL_APPROVED_DISCORD', 'NOTIFY_TPL_REJECTED_DISCORD', 'NOTIFY_TPL_RESEND_DISCORD',
];
const ENV = [...KEYS, 'NOTIFY_INVOICE_EMAIL', 'NOTIFY_STATEMENT_EMAIL', 'NOTIFY_INVOICE_RECIPIENT_NAME', 'NOTIFY_STATEMENT_RECIPIENT_NAME', 'BASE_URL'];
let saved;
beforeEach(() => {
  saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
  for (const k of KEYS) delete process.env[k];
  Object.assign(process.env, { NOTIFY_INVOICE_EMAIL: 'inv@example.test', NOTIFY_STATEMENT_EMAIL: 'st@example.test', NOTIFY_INVOICE_RECIPIENT_NAME: 'Approver A', NOTIFY_STATEMENT_RECIPIENT_NAME: 'Approver B', BASE_URL: 'https://app.example.test' });
});
afterEach(() => {
  for (const [k, v] of Object.entries(saved)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
});

describe('document notice wording', () => {
  it('lists exactly the 17 wording keys', () => {
    assert.deepEqual(wordingKeys(), KEYS);
    assert.deepEqual(Object.keys(WORDING), ['invoice_approval', 'statement_approval', 'credit_note', 'new_doc', 'kashflow', 'approved', 'rejected', 'resend']);
    assert.equal(FILL_INS.length, 13);
  });

  it('uses the standard wording when nothing is stored', () => {
    const m = buildMessages('approval_request_invoice', doc);
    assert.equal(m.email.subject, 'Approve: Example invoice from Example Supplier');
    assert.equal(m.email.heading, 'Invoice to approve');
    assert.match(m.email.text, /^A new Purchase Invoice from Example Supplier needs your approval\./);
    assert.match(m.discord.content, /^Sent Purchase Invoice to Approver A for approval: /);
    assert.equal(buildMessages('approval_request_statement', stmt).email.heading, 'Statement to approve');
    assert.equal(isEdited('invoice_approval', 'subject'), false);
  });

  it('stored wording wins, in text and HTML', () => {
    process.env.NOTIFY_TPL_INVOICE_APPROVAL_SUBJECT = 'Please check {{filename}}';
    process.env.NOTIFY_TPL_INVOICE_APPROVAL_BODY = 'Have a look at {{correspondent}}.';
    const m = buildMessages('approval_request_invoice', doc);
    assert.equal(m.email.subject, 'Please check Example invoice');
    assert.equal(m.email.text, 'Have a look at Example Supplier.');
    assert.match(m.email.html, /Have a look at Example Supplier\./);
    assert.equal(isEdited('invoice_approval', 'subject'), true);
  });

  it('a blank stored value falls back to the standard wording', () => {
    process.env.NOTIFY_TPL_INVOICE_APPROVAL_HEADING = '   ';
    assert.equal(buildMessages('approval_request_invoice', doc).email.heading, 'Invoice to approve');
    assert.equal(resolve('invoice_approval', 'heading'), 'Invoice to approve');
  });

  it('a resend reuses the request wording, with its own Discord line', () => {
    process.env.NOTIFY_TPL_INVOICE_APPROVAL_SUBJECT = 'Invoice {{filename}}';
    process.env.NOTIFY_TPL_STATEMENT_APPROVAL_SUBJECT = 'Statement {{filename}}';
    process.env.NOTIFY_TPL_RESEND_DISCORD = 'Again: {{filename}}';
    assert.equal(buildMessages('approval_request_resend', doc).email.subject, 'Invoice Example invoice');
    assert.equal(buildMessages('approval_request_resend', stmt).email.subject, 'Statement Example statement');
    assert.equal(buildMessages('approval_request_resend', doc).discord.content, 'Again: Example invoice');
    assert.match(buildMessages('approval_request_invoice', doc).discord.content, /^Sent /);
  });

  it('each Discord-only key drives its kind', () => {
    const cases = { new_doc: 'NOTIFY_TPL_NEW_DOC_DISCORD', kashflow: 'NOTIFY_TPL_KASHFLOW_DISCORD', approved: 'NOTIFY_TPL_APPROVED_DISCORD', rejected: 'NOTIFY_TPL_REJECTED_DISCORD' };
    for (const [kind, key] of Object.entries(cases)) {
      process.env[key] = `${kind}: {{filename}}`;
      assert.equal(buildMessages(kind, doc).discord.content, `${kind}: Example invoice`, kind);
    }
  });

  it('the credit note email is editable', () => {
    process.env.NOTIFY_TPL_CREDIT_NOTE_HEADING = 'Credit note in';
    process.env.NOTIFY_TPL_CREDIT_NOTE_DISCORD = 'CN {{filename}}';
    const m = buildMessages('credit_note', doc);
    assert.equal(m.email.heading, 'Credit note in');
    assert.equal(m.discord.content, 'CN Example invoice');
    assert.equal(m.email.button.text, 'Open the document');
  });

  it('overrides beat stored wording', () => {
    process.env.NOTIFY_TPL_INVOICE_APPROVAL_SUBJECT = 'Stored';
    const m = buildMessages('approval_request_invoice', doc, { wording: { NOTIFY_TPL_INVOICE_APPROVAL_SUBJECT: 'Unsaved {{filename}}' } });
    assert.equal(m.email.subject, 'Unsaved Example invoice');
    // a blank override falls through to the stored value
    assert.equal(buildMessages('approval_request_invoice', doc, { wording: { NOTIFY_TPL_INVOICE_APPROVAL_SUBJECT: ' ' } }).email.subject, 'Stored');
  });

  it('leaves an unknown fill-in as written', () => {
    process.env.NOTIFY_TPL_INVOICE_APPROVAL_BODY = 'Hi {{filenme}}';
    assert.equal(buildMessages('approval_request_invoice', doc).email.text, 'Hi {{filenme}}');
    assert.deepEqual(unknownFillIns('Hi {{filenme}} {{filename}} {{ reason }}'), ['filenme']);
  });

  it('escapes HTML typed into the wording', () => {
    process.env.NOTIFY_TPL_INVOICE_APPROVAL_HEADING = '<script>x</script>';
    process.env.NOTIFY_TPL_INVOICE_APPROVAL_BODY = '<b>hi</b>';
    const { html } = buildMessages('approval_request_invoice', doc).email;
    assert.match(html, /&lt;script&gt;/);
    assert.match(html, /&lt;b&gt;/);
    assert.doesNotMatch(html, /<script|<b>/);
  });

  it('caps a Discord line at Discord’s limit', () => {
    process.env.NOTIFY_TPL_NEW_DOC_DISCORD = 'x'.repeat(2500);
    assert.equal(DISCORD_MAX, 2000);
    assert.equal(buildMessages('new_doc', doc).discord.content.length, 2000);
  });

  it('keeps the legacy kinds as they were', () => {
    process.env.NOTIFY_TPL_INVOICE_APPROVAL_SUBJECT = 'Changed';
    assert.equal(buildMessages('invoice', doc).email.subject, 'New purchase invoice: Example invoice from Example Supplier');
    assert.equal(buildMessages('statement', stmt).email.subject, 'New statement: Example statement from Example Supplier');
  });
});

describe('wording settings keys', () => {
  const group = registry.findGroup('document-notifications');

  it('puts every wording key in the Document notifications group', () => {
    for (const key of wordingKeys()) {
      const entry = group.keys.find((k) => k.key === key);
      assert.ok(entry, key);
      assert.ok(WORDING[entry.wording], `${key} names its notice`);
      assert.ok(WORDING[entry.wording].fields[entry.field], `${key} names its field`);
      assert.equal(entry.type, entry.field === 'body' ? 'textarea' : 'text', key);
      assert.match(entry.help, /standard wording/, key);
    }
  });

  it('says how the recipient emails work now', () => {
    const help = (k) => registry.findKey(k).help;
    assert.match(help('NOTIFY_INVOICE_EMAIL'), /approve/);
    assert.doesNotMatch(help('NOTIFY_INVOICE_EMAIL'), /data entry is complete/);
    assert.match(help('NOTIFY_STATEMENT_EMAIL'), /approve/);
    assert.doesNotMatch(help('NOTIFY_STATEMENT_EMAIL'), /marked reviewed/);
    assert.doesNotMatch(group.description, /migration H6/);
  });
});
