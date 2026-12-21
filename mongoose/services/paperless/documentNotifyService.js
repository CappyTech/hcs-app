/**
 * documentNotifyService.js — the document emails and Discord posts
 * (Paperless migration H6; PB-1, PB-5, PB-6, PB-8, PB-9, PB-10).
 *
 * Each notification uses the exact Paperless template (PAPERLESS-MIGRATION.md
 * section 3a). Before anything is sent, a one-shot notification is claimed in
 * NotificationLog; the unique index means only one caller ever wins, so each
 * fires exactly once however many paths reach it. Invoice re-sends are
 * recorded every time.
 *
 * No wording names a person or the company: the sender name and the
 * "Emailed … to <who>" names come from the Document notifications and
 * Organisation configuration groups (organisationService).
 *
 * NOTIFY_MODE decides what a claimed notification does:
 *   shadow (default)  log what would be sent; send nothing. Paperless's own
 *                     workflows keep sending until cutover (H8).
 *   live              send the email (PDF attached) and the Discord post.
 *
 * A live send that fails stays `failed` with per-channel results, and
 * retryFailed() (the paperless-notification-retry job) resends only the
 * channels that failed, a few times, with backoff.
 *
 * Document approval (6.227.0): purchase invoices, subcontractor invoices and
 * supplier statements are emailed for approval when they are classified
 * (`approval_request_*`), and approvals and rejections are posted to Discord.
 * Every link points at hcs-app (BASE_URL), never the Paperless UI. Completing
 * entry and marking a statement reviewed no longer send anything, so
 * `invoice`, `invoice_resend` and `statement` are kept only so failed rows
 * written before can still be retried.
 */

import axios from 'axios';
import mdb from '../mongooseDatabaseService.js';
import { claimOneShot, recordRepeatable } from './notificationLogService.js';
import { ONE_SHOT_KINDS } from '../../models/mongoose/PAPERLESS/NotificationLog.js';
import { isDocumentType } from '../../config/paperlessTypesConfig.js';
import { isApprovable, approvalKindFor } from './approvalService.js';
import { isInvoiceDocument } from './documentStateService.js';
import __paperlessClient from './paperlessClient.js';
import emailService from '../../../services/emailService.js';
import logger from '../../../services/loggerService.js';
import org from '../../../services/organisationService.js';
import emailLayout from '../../../services/emailLayout.js';
import notificationService from '../../../services/notificationService.js';
import emailBrandingService from '../emailBrandingService.js';

/** Display name on emails and Discord posts (NOTIFY_SENDER_NAME, or "<short name> | Documents"). */
export const senderName = () => org.documentsSenderName();
export const MAX_ATTEMPTS = 5;
const RETRY_BASE_MS = 10 * 60 * 1000;

export function notifyMode() {
  return String(process.env.NOTIFY_MODE || '').trim().toLowerCase() === 'live' ? 'live' : 'shadow';
}

const isPurchaseInvoice = (doc) => isDocumentType(doc?.documentType, 'purchaseInvoice');
const isStatement = (doc) => isDocumentType(doc?.documentType, 'supplierStatement');
const anyDocument = () => true;

/** The approval request email: one shape, invoice or statement recipient. */
const approvalEmail = (to, heading) => ({
  to,
  subject: 'Approve: {{filename}} from {{correspondent}}',
  heading,
  body: [
    'A new {{document_type}} from {{correspondent}} needs your approval.',
    '',
    'Title: {{filename}}',
    'Date: {{created}}',
  ].join('\n'),
  button: { text: 'Review and approve', url: '{{approve_url}}' },
});
const INVOICE_APPROVAL_EMAIL = approvalEmail(() => process.env.NOTIFY_INVOICE_EMAIL, 'Invoice to approve');
const STATEMENT_APPROVAL_EMAIL = approvalEmail(() => process.env.NOTIFY_STATEMENT_EMAIL, 'Statement to approve');

const INVOICE_EMAIL = {
  to: () => process.env.NOTIFY_INVOICE_EMAIL,
  subject: 'New purchase invoice: {{filename}} from {{correspondent}}',
  body: [
    'A new purchase invoice has been added to {{sender}}.',
    '',
    '',
    'Title: {{filename}}',
    'Type: {{document_type}}',
    'Date: {{created}}',
    '',
    '{{doc_url}}',
    '',
    'Document Attached.',
  ].join('\n'),
};

/**
 * What each kind sends and to which documents it applies — the same filters
 * as the Paperless workflow it replaces.
 */
export const KINDS = {
  new_doc: {
    workflow: 'WF8', appliesTo: anyDocument,
    discord: 'New document: {{filename}} ({{document_type}}) from {{correspondent}} - {{doc_url}}',
  },
  invoice: {
    workflow: 'WF3', appliesTo: isPurchaseInvoice,
    email: INVOICE_EMAIL,
    discord: 'Emailed invoice to {{invoice_recipient}}: {{filename}} - {{doc_url}}',
  },
  invoice_resend: {
    workflow: 'WF9', appliesTo: isPurchaseInvoice,
    email: INVOICE_EMAIL,
    discord: 'Re-sent invoice to {{invoice_recipient}}: {{filename}} - {{doc_url}}',
  },
  kashflow: {
    workflow: 'WF4', appliesTo: anyDocument,
    discord: 'Document added to kashflow: {{filename}} - {{doc_url}}',
  },
  statement: {
    workflow: 'WF2', appliesTo: isStatement,
    email: {
      to: () => process.env.NOTIFY_STATEMENT_EMAIL,
      subject: 'New statement: {{filename}} from {{correspondent}}',
      body: [
        'A new statement has been added to {{docs_url}}',
        '',
        'Title: {{filename}}',
        'Type: {{document_type}}',
        'Date: {{created}}',
        '',
        'Statement: {{doc_url}}',
      ].join('\n'),
    },
    discord: 'Emailed statement to {{statement_recipient}}: {{filename}} - {{doc_url}}',
  },
  credit_note: {
    workflow: 'WF5', appliesTo: isPurchaseInvoice,
    email: {
      to: () => process.env.NOTIFY_CREDIT_NOTE_EMAIL,
      subject: 'New credit note: {{filename}} from {{correspondent}}',
      heading: 'New credit note',
      body: [
        'A new credit note has been added to {{sender}}.',
        '',
        'Title: {{filename}}',
        'Type: {{document_type}}',
        'Date: {{created}}',
      ].join('\n'),
      button: { text: 'Open the document', url: '{{doc_url}}' },
    },
    discord: 'Emailed credit note to {{credit_note_recipient}}: {{filename}} - {{doc_url}}',
  },
  approval_request_invoice: {
    workflow: 'approval', appliesTo: isInvoiceDocument,
    email: INVOICE_APPROVAL_EMAIL,
    discord: 'Sent {{document_type}} to {{invoice_recipient}} for approval: {{filename}} - {{approve_url}}',
  },
  approval_request_statement: {
    workflow: 'approval', appliesTo: isStatement,
    email: STATEMENT_APPROVAL_EMAIL,
    discord: 'Sent {{document_type}} to {{statement_recipient}} for approval: {{filename}} - {{approve_url}}',
  },
  approval_request_resend: {
    workflow: 'approval', appliesTo: isApprovable,
    // The invoice or statement request, by kind of document
    email: (doc) => (approvalKindFor(doc) === 'statement' ? STATEMENT_APPROVAL_EMAIL : INVOICE_APPROVAL_EMAIL),
    discord: 'Re-sent {{document_type}} for approval: {{filename}} - {{approve_url}}',
  },
  approved: {
    workflow: 'approval', appliesTo: isApprovable,
    discord: 'Approved by {{approver}}: {{filename}} - {{doc_url}}',
  },
  rejected: {
    workflow: 'approval', appliesTo: isApprovable,
    discord: 'Rejected by {{approver}}: {{filename}} — {{reason}} - {{doc_url}}',
  },
};

const isoDate = (d) => {
  if (!d) return '';
  const date = new Date(d);
  return Number.isNaN(date.getTime()) ? '' : date.toISOString().slice(0, 10);
};

/** This app's public URL (BASE_URL) without a trailing slash; '' when unset, so links are relative. */
const appBase = () => String(process.env.BASE_URL || '').trim().replace(/\/+$/, '');

/**
 * The section 3a placeholder values for a document, plus the configurable
 * wording: `sender`, the three `*_recipient` names, and the hcs-app links
 * (`doc_url`, `approve_url`, `docs_url`). `approver` and `reason` are blank
 * unless a notice passes them. Pure apart from reading configuration.
 */
export function placeholders(doc) {
  const base = appBase();
  return {
    filename: doc.title || doc.originalFileName || `Document ${doc.paperlessId}`,
    correspondent: doc.correspondent?.name || 'None',
    document_type: doc.documentType?.name || 'None',
    created: isoDate(doc.created),
    doc_url: `${base}/paperless/ocr/${doc.paperlessId}`,
    approve_url: `${base}/paperless/ocr/${doc.paperlessId}/approve`,
    docs_url: `${base}/paperless/queues`,
    sender: senderName(),
    invoice_recipient: org.notifyRecipientName('invoice'),
    statement_recipient: org.notifyRecipientName('statement'),
    credit_note_recipient: org.notifyRecipientName('credit_note'),
    approver: '',
    reason: '',
  };
}

/** Fill {{name}} placeholders. Unknown names are left as written. Pure. */
export function fill(template, values) {
  return String(template).replace(/\{\{\s*(\w+)\s*\}\}/g, (m, k) => (k in values ? String(values[k]) : m));
}

/** Blank-line-separated blocks become paragraphs, single newlines <br>; everything escaped. Pure. */
export function bodyToParagraphsHtml(text) {
  return String(text ?? '')
    .split(/\n\s*\n/)
    .filter((b) => b.trim())
    .map((b) => `<p style="margin:0 0 14px;">${emailLayout.escapeHtml(b.trim()).replace(/\r?\n/g, '<br>')}</p>`)
    .join('');
}

/**
 * The email and Discord message a kind would send for a document. Pure.
 * @param {{extra?: object}} [opts] - fill-in values on top of placeholders() (approver, reason)
 */
export function buildMessages(kind, doc, { extra = {} } = {}) {
  const spec = KINDS[kind];
  if (!spec) throw new Error(`Unknown notification kind "${kind}"`);
  const v = { ...placeholders(doc), ...(extra || {}) };
  const email = typeof spec.email === 'function' ? spec.email(doc) : spec.email;
  const built = email ? {
    to: email.to() || null,
    subject: fill(email.subject, v),
    heading: email.heading ? fill(email.heading, v) : null,
    text: fill(email.body, v),
    button: email.button ? { text: fill(email.button.text, v), url: fill(email.button.url, v) } : null,
  } : null;
  if (built) {
    built.html = notificationService.wrapTemplate({
      heading: built.heading || built.subject,
      bodyHtml: bodyToParagraphsHtml(built.text),
      ...(built.button && built.button.url ? { ctaText: built.button.text, ctaUrl: built.button.url } : {}),
    });
  }
  return {
    email: built,
    discord: spec.discord ? {
      username: senderName(),
      content: fill(spec.discord, v),
    } : null,
  };
}

const defaultDeps = () => ({
  NotificationLog: mdb.PAPERLESS?.NotificationLog,
  OcrDocument: mdb.PAPERLESS?.OcrDocument,
  sendMail: (msg) => emailService.sendMail(msg),
  getBranding: () => emailBrandingService.get(),
  postDiscord: async (payload) => {
    const url = process.env.DISCORD_WEBHOOK_URL;
    if (!url) return { skipped: true };
    // No pings: a name or rejection reason containing @everyone stays plain text
    await axios.post(url, { ...payload, allowed_mentions: { parse: [] } }, { headers: { 'Content-Type': 'application/json' }, timeout: 10_000 });
    return { sent: true };
  },
  getPdf: async (paperlessId) => {
    const { stream, contentType } = await __paperlessClient.makeClient().getDocumentFile(paperlessId);
    const chunks = [];
    for await (const c of stream) chunks.push(c);
    return { content: Buffer.concat(chunks), contentType };
  },
});

const truncate = (s, n = 500) => String(s ?? '').slice(0, n);

/** Send (or, for `only`, resend) the channels of one notification. */
async function deliver(messages, doc, d, { mode, only = null }) {
  const results = [];
  const now = () => new Date();

  if (messages.email && (!only || only.includes('email'))) {
    const to = messages.email.to;
    if (!to) {
      logger.warn(`[documentNotify] No email recipient is set for paperlessId=${doc.paperlessId}, so no email went out`);
      results.push({ channel: 'email', status: 'skipped', to: null, error: 'No recipient configured', at: now() });
    } else if (mode === 'shadow') {
      results.push({ channel: 'email', status: 'shadow', to, error: null, at: now() });
    } else {
      try {
        const pdf = await d.getPdf(doc.paperlessId);
        const filename = doc.originalFileName || `${doc.title || doc.paperlessId}.pdf`;
        let branding = null;
        try { branding = await d.getBranding(); } catch (err) { logger.warn(`Document email branding unavailable, using defaults: ${err.message}`); }
        const brand = notificationService.resolveBranding(branding, null);
        const btn = messages.email.button;
        const text = btn && btn.url ? `${messages.email.text}\n\n${btn.text}: ${btn.url}` : messages.email.text;
        const html = emailLayout.renderDocument({
          title: messages.email.subject,
          contentHtml: `${brand.header}${messages.email.html}${brand.footer}`,
          afterHtml: notificationService.automatedNoticeHtml(),
        });
        const res = await d.sendMail({
          to,
          subject: messages.email.subject,
          text,
          html,
          fromName: senderName(),
          attachments: [{ filename, content: pdf.content, contentType: /pdf/i.test(pdf.contentType || '') ? 'application/pdf' : pdf.contentType }],
        });
        if (res && res.fallback) throw new Error('No email transport is configured (SMTP or Microsoft Graph).');
        results.push({ channel: 'email', status: 'sent', to, error: null, at: now() });
      } catch (err) {
        results.push({ channel: 'email', status: 'failed', to, error: truncate(err.message), at: now() });
      }
    }
  }

  if (messages.discord && (!only || only.includes('discord'))) {
    if (mode === 'shadow') {
      results.push({ channel: 'discord', status: 'shadow', to: null, error: null, at: now() });
    } else {
      try {
        const r = await d.postDiscord(messages.discord);
        results.push({ channel: 'discord', status: r && r.skipped ? 'skipped' : 'sent', to: null, error: r && r.skipped ? 'DISCORD_WEBHOOK_URL is not set' : null, at: now() });
      } catch (err) {
        results.push({ channel: 'discord', status: 'failed', to: null, error: truncate(err.message), at: now() });
      }
    }
  }
  return results;
}

const overallStatus = (mode, channels) => {
  if (mode === 'shadow') return 'shadow';
  return channels.some((c) => c.status === 'failed') ? 'failed' : 'sent';
};

/**
 * Fire one notification for a document. Safe to call from any path: a
 * one-shot kind that was already claimed is a no-op.
 * @param {string} kind - a key of KINDS
 * @param {number} paperlessId
 * @param {{actor?, source?: 'app'|'paperless', deps?, mode?, extra?: object}} [opts]
 *   extra: fill-in values for the message (approver, reason); kept on the log row for retries
 * @returns {Promise<{fired: boolean, reason?: string, status?: string, channels?: Array}>}
 */
export async function notify(kind, paperlessId, { actor = null, source = 'app', deps = {}, mode = notifyMode(), extra = {} } = {}) {
  const spec = KINDS[kind];
  if (!spec) throw new Error(`Unknown notification kind "${kind}"`);
  const d = { ...defaultDeps(), ...deps };
  if (!d.NotificationLog || !d.OcrDocument) {
    logger.warn(`[documentNotify] Models unavailable; ${kind} for ${paperlessId} not recorded`);
    return { fired: false, reason: 'unavailable' };
  }

  const doc = await d.OcrDocument.findOne({ paperlessId })
    .select('paperlessId title originalFileName correspondent documentType created')
    .lean();
  if (!doc) return { fired: false, reason: 'not-found' };
  if (!spec.appliesTo(doc)) return { fired: false, reason: 'not-applicable' };

  const values = extra && Object.keys(extra).length ? { ...extra } : null;
  let entry;
  if (ONE_SHOT_KINDS.includes(kind)) {
    const claim = await claimOneShot(d.NotificationLog, paperlessId, kind, { actor, mode, source, values });
    if (!claim.claimed) return { fired: false, reason: 'already-sent' };
    entry = claim.entry;
  } else {
    entry = await recordRepeatable(d.NotificationLog, paperlessId, kind, { actor, mode, source, values });
  }

  const messages = buildMessages(kind, doc, { extra: values || {} });
  const channels = await deliver(messages, doc, d, { mode });
  const status = overallStatus(mode, channels);
  await d.NotificationLog.updateOne(
    { _id: entry._id },
    { $set: { status, channels, error: channels.find((c) => c.error && c.status === 'failed')?.error ?? null, lastAttemptAt: new Date() }, $inc: { attempts: 1 } },
  );

  const summary = channels.map((c) => `${c.channel}=${c.status}`).join(' ');
  if (mode === 'shadow') {
    logger.info(`[documentNotify] SHADOW would send ${kind} (${spec.workflow}) for paperlessId=${paperlessId}: ${summary}`
      + (messages.email ? ` | email to ${messages.email.to || '(unset)'}: "${messages.email.subject}"` : '')
      + (messages.discord ? ` | discord: "${messages.discord.content}"` : ''));
  } else {
    const level = status === 'failed' ? 'warn' : 'info';
    logger[level](`[documentNotify] ${kind} for paperlessId=${paperlessId}: ${summary}`);
  }
  return { fired: true, status, channels };
}

/** notify(), but a failure is logged rather than thrown: an action must not fail because a notification did. */
export async function notifySafely(kind, paperlessId, opts = {}) {
  try {
    return await notify(kind, paperlessId, opts);
  } catch (err) {
    logger.error(`[documentNotify] ${kind} for paperlessId=${paperlessId} failed: ${err.message}`);
    return { fired: false, reason: 'error', error: err.message };
  }
}

/**
 * Resend the failed channels of live notifications that failed, with
 * backoff, up to MAX_ATTEMPTS. The paperless-notification-retry job.
 */
export async function retryFailed({ deps = {}, now = new Date(), limit = 20 } = {}) {
  const d = { ...defaultDeps(), ...deps };
  if (!d.NotificationLog || !d.OcrDocument) return { retried: 0, sent: 0, failed: 0 };
  const due = await d.NotificationLog.find({ status: 'failed', mode: 'live', attempts: { $lt: MAX_ATTEMPTS } })
    .sort({ lastAttemptAt: 1 })
    .limit(limit)
    .lean();

  let retried = 0, sent = 0, failed = 0;
  for (const row of due) {
    const wait = RETRY_BASE_MS * 2 ** Math.max(0, (row.attempts || 1) - 1);
    if (row.lastAttemptAt && now.getTime() - new Date(row.lastAttemptAt).getTime() < wait) continue;
    const doc = await d.OcrDocument.findOne({ paperlessId: row.paperlessId })
      .select('paperlessId title originalFileName correspondent documentType created')
      .lean();
    if (!doc) continue;
    const only = (row.channels || []).filter((c) => c.status === 'failed').map((c) => c.channel);
    if (!only.length) continue;
    retried++;
    const fresh = await deliver(buildMessages(row.kind, doc, { extra: row.values || {} }), doc, d, { mode: 'live', only });
    const channels = (row.channels || []).map((c) => fresh.find((f) => f.channel === c.channel) || c);
    const status = overallStatus('live', channels);
    if (status === 'sent') sent++; else failed++;
    await d.NotificationLog.updateOne(
      { _id: row._id },
      { $set: { status, channels, error: channels.find((c) => c.status === 'failed')?.error ?? null, lastAttemptAt: now }, $inc: { attempts: 1 } },
    );
  }
  if (retried) logger.info(`[documentNotify] Retried ${retried} failed notification(s): sent=${sent} failed=${failed}`);
  return { retried, sent, failed };
}

/** A document's notifications, newest first, for the entry screen. */
export async function historyFor(NotificationLog, paperlessId) {
  if (!NotificationLog) return [];
  return NotificationLog.find({ paperlessId }).sort({ createdAt: -1 }).limit(50).lean();
}

export default {
  senderName, bodyToParagraphsHtml, MAX_ATTEMPTS, KINDS, notifyMode, placeholders, fill, buildMessages, notify, notifySafely, retryFailed, historyFor,
};
