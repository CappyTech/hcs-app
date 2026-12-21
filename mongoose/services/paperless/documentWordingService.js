/**
 * documentWordingService.js — the editable wording of the document emails and
 * Discord posts (6.228.0).
 *
 * Each notice has a few config keys in the `document-notifications` group.
 * A key left unset (or blank) uses the standard wording below, which is the
 * wording these notices had before they became editable. The settings page
 * previews unsaved wording by passing it as overrides.
 */

import configService from '../../../services/configService.js';

const field = (key, standard) => ({ key, standard });

const APPROVAL_BODY = [
  'A new {{document_type}} from {{correspondent}} needs your approval.',
  '',
  'Title: {{filename}}',
  'Date: {{created}}',
].join('\n');

/** Every editable notice, in the order the settings page shows them. */
export const WORDING = {
  invoice_approval: {
    label: 'Invoice approval request',
    kinds: ['approval_request_invoice', 'approval_request_resend'],
    fields: {
      subject: field('NOTIFY_TPL_INVOICE_APPROVAL_SUBJECT', 'Approve: {{filename}} from {{correspondent}}'),
      heading: field('NOTIFY_TPL_INVOICE_APPROVAL_HEADING', 'Invoice to approve'),
      body: field('NOTIFY_TPL_INVOICE_APPROVAL_BODY', APPROVAL_BODY),
      discord: field('NOTIFY_TPL_INVOICE_APPROVAL_DISCORD', 'Sent {{document_type}} to {{invoice_recipient}} for approval: {{filename}} - {{approve_url}}'),
    },
  },
  statement_approval: {
    label: 'Statement approval request',
    kinds: ['approval_request_statement', 'approval_request_resend'],
    fields: {
      subject: field('NOTIFY_TPL_STATEMENT_APPROVAL_SUBJECT', 'Approve: {{filename}} from {{correspondent}}'),
      heading: field('NOTIFY_TPL_STATEMENT_APPROVAL_HEADING', 'Statement to approve'),
      body: field('NOTIFY_TPL_STATEMENT_APPROVAL_BODY', APPROVAL_BODY),
      discord: field('NOTIFY_TPL_STATEMENT_APPROVAL_DISCORD', 'Sent {{document_type}} to {{statement_recipient}} for approval: {{filename}} - {{approve_url}}'),
    },
  },
  credit_note: {
    label: 'Credit note email',
    kinds: ['credit_note'],
    fields: {
      subject: field('NOTIFY_TPL_CREDIT_NOTE_SUBJECT', 'New credit note: {{filename}} from {{correspondent}}'),
      heading: field('NOTIFY_TPL_CREDIT_NOTE_HEADING', 'New credit note'),
      body: field('NOTIFY_TPL_CREDIT_NOTE_BODY', [
        'A new credit note has been added to {{sender}}.',
        '',
        'Title: {{filename}}',
        'Type: {{document_type}}',
        'Date: {{created}}',
      ].join('\n')),
      discord: field('NOTIFY_TPL_CREDIT_NOTE_DISCORD', 'Emailed credit note to {{credit_note_recipient}}: {{filename}} - {{doc_url}}'),
    },
  },
  new_doc: {
    label: 'New document (Discord)',
    kinds: ['new_doc'],
    fields: { discord: field('NOTIFY_TPL_NEW_DOC_DISCORD', 'New document: {{filename}} ({{document_type}}) from {{correspondent}} - {{doc_url}}') },
  },
  kashflow: {
    label: 'Added to KashFlow (Discord)',
    kinds: ['kashflow'],
    fields: { discord: field('NOTIFY_TPL_KASHFLOW_DISCORD', 'Document added to kashflow: {{filename}} - {{doc_url}}') },
  },
  approved: {
    label: 'Approved (Discord)',
    kinds: ['approved'],
    fields: { discord: field('NOTIFY_TPL_APPROVED_DISCORD', 'Approved by {{approver}}: {{filename}} - {{doc_url}}') },
  },
  rejected: {
    label: 'Rejected (Discord)',
    kinds: ['rejected'],
    fields: { discord: field('NOTIFY_TPL_REJECTED_DISCORD', 'Rejected by {{approver}}: {{filename}} — {{reason}} - {{doc_url}}') },
  },
  resend: {
    label: 'Approval request re-sent (Discord)',
    kinds: ['approval_request_resend'],
    fields: { discord: field('NOTIFY_TPL_RESEND_DISCORD', 'Re-sent {{document_type}} for approval: {{filename}} - {{approve_url}}') },
  },
};

/** The fill-ins a notice can use, as {{name}}. */
export const FILL_INS = [
  'filename', 'correspondent', 'document_type', 'created', 'doc_url', 'approve_url', 'docs_url',
  'sender', 'approver', 'reason', 'invoice_recipient', 'statement_recipient', 'credit_note_recipient',
];

/** Discord refuses a post longer than this. */
export const DISCORD_MAX = 2000;

const spec = (noticeId, name) => {
  const f = WORDING[noticeId]?.fields?.[name];
  if (!f) throw new Error(`No wording "${name}" for notice "${noticeId}"`);
  return f;
};
// Browsers send a multi-line box's line breaks as \r\n; the wording uses \n
const nonBlank = (v) => (v === undefined || v === null ? '' : String(v).replace(/\r\n?/g, '\n').trim());

/** Every wording config key, in page order. */
export function wordingKeys() {
  return Object.values(WORDING).flatMap((n) => Object.values(n.fields).map((f) => f.key));
}

/** The stored wording for a field, or '' when none is saved. */
export function stored(noticeId, name) {
  return nonBlank(configService.get(spec(noticeId, name).key, ''));
}

/**
 * The wording to use: a non-blank override (the preview's unsaved boxes),
 * else the stored value, else the standard wording.
 */
export function resolve(noticeId, name, overrides = null) {
  const f = spec(noticeId, name);
  const override = overrides ? nonBlank(overrides[f.key]) : '';
  return override || stored(noticeId, name) || f.standard;
}

/** True when a saved value differs from the standard wording. */
export function isEdited(noticeId, name) {
  const s = stored(noticeId, name);
  return Boolean(s) && s !== spec(noticeId, name).standard;
}

/** The {{names}} in a text that are not fill-ins, each once. */
export function unknownFillIns(text) {
  const out = [];
  for (const [, name] of String(text ?? '').matchAll(/\{\{\s*(\w+)\s*\}\}/g)) {
    if (!FILL_INS.includes(name) && !out.includes(name)) out.push(name);
  }
  return out;
}

/** True when a notice has an email (subject, heading, body), not only a Discord post. */
export const hasEmail = (noticeId) => Boolean(WORDING[noticeId]?.fields?.body);

/** The kind a preview of a notice is built as. */
export const previewKind = (noticeId) => WORDING[noticeId].kinds[0];

/** A made-up document for previewing a notice when none is chosen. */
export function sampleDocument(noticeId) {
  const statement = noticeId === 'statement_approval';
  return {
    paperlessId: 0,
    title: statement ? 'Example statement.pdf' : 'Example invoice.pdf',
    originalFileName: statement ? 'Example statement.pdf' : 'Example invoice.pdf',
    correspondent: { name: 'Example Supplier' },
    documentType: { id: 0, name: statement ? 'Supplier Statement' : 'Purchase Invoice' },
    created: new Date(),
  };
}

/** Sample approver and reason, so the approved and rejected posts read sensibly. */
export const PREVIEW_EXTRA = { approver: 'Example Approver', reason: 'Example reason' };

export default { WORDING, FILL_INS, DISCORD_MAX, PREVIEW_EXTRA, wordingKeys, stored, resolve, isEdited, unknownFillIns, hasEmail, previewKind, sampleDocument };
