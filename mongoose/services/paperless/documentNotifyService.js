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
 *
 * Wording (6.228.0): the approval requests, the credit note email and the
 * Discord posts take their words from documentWordingService (Settings →
 * Document notifications → Wording), falling back to the standard wording.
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
import wordingSvc, { resolve as resolveWording, DISCORD_MAX } from './documentWordingService.js';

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

/**
 * The approval request email: one shape, invoice or statement recipient. Its
 * subject, heading and body come from the wording settings (`wording`).
 */
const approvalEmail = (to, wording) => ({
  to,
  wording,
  button: { text: 'Review and approve', url: '{{approve_url}}' },
});
const INVOICE_APPROVAL_EMAIL = approvalEmail(() => process.env.NOTIFY_INVOICE_EMAIL, 'invoice_approval');
const STATEMENT_APPROVAL_EMAIL = approvalEmail(() => process.env.NOTIFY_STATEMENT_EMAIL, 'statement_approval');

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
    discordWording: 'new_doc',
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
    discordWording: 'kashflow',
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
      wording: 'credit_note',
      button: { text: 'Open the document', url: '{{doc_url}}' },
    },
    discordWording: 'credit_note',
  },
  approval_request_invoice: {
    workflow: 'approval', appliesTo: isInvoiceDocument,
    email: INVOICE_APPROVAL_EMAIL,
    discordWording: 'invoice_approval',
  },
  approval_request_statement: {
    workflow: 'approval', appliesTo: isStatement,
    email: STATEMENT_APPROVAL_EMAIL,
    discordWording: 'statement_approval',
  },
  approval_request_resend: {
    workflow: 'approval', appliesTo: isApprovable,
    // The invoice or statement request, by kind of document
    email: (doc) => (approvalKindFor(doc) === 'statement' ? STATEMENT_APPROVAL_EMAIL : INVOICE_APPROVAL_EMAIL),
    discordWording: 'resend',
  },
  approved: {
    workflow: 'approval', appliesTo: isApprovable,
    discordWording: 'approved',
  },
  rejected: {
    workflow: 'approval', appliesTo: isApprovable,
    discordWording: 'rejected',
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
export function buildMessages(kind, doc, { extra = {}, wording = null } = {}) {
  const spec = KINDS[kind];
  if (!spec) throw new Error(`Unknown notification kind "${kind}"`);
  const v = { ...placeholders(doc), ...(extra || {}) };
  const email = typeof spec.email === 'function' ? spec.email(doc) : spec.email;
  // Editable notices take their words from the wording settings (or the
  // preview's unsaved boxes); the legacy kinds keep their fixed wording.
  const words = (name, fixed) => (email.wording ? resolveWording(email.wording, name, wording) : fixed);
  const heading = email ? words('heading', email.heading) : null;
  const built = email ? {
    to: email.to() || null,
    subject: fill(words('subject', email.subject), v),
    heading: heading ? fill(heading, v) : null,
    text: fill(words('body', email.body), v),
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
    discord: spec.discord || spec.discordWording ? {
      username: senderName(),
      content: fill(spec.discordWording ? resolveWording(spec.discordWording, 'discord', wording) : spec.discord, v).slice(0, DISCORD_MAX),
    } : null,
  };
}

/**
 * The whole email document for a built message: company header and footer
 * around it, and the automated-message line. The sent email and the settings
 * preview both use this, so they cannot drift apart. Pure apart from
 * configuration.
 */
export function emailDocumentHtml(messages, branding) {
  const brand = notificationService.resolveBranding(branding, null);
  return emailLayout.renderDocument({
    title: messages.email.subject,
    contentHtml: `${brand.header}${messages.email.html}${brand.footer}`,
    afterHtml: notificationService.automatedNoticeHtml(),
  });
}

const esc = (s) => emailLayout.escapeHtml(String(s ?? ''));

/**
 * The preview of one notice with unsaved wording: `box` says who it goes to,
 * the subject, the attachment, the Discord post and any {{names}} that are
 * not fill-ins; `emailHtml` is the email exactly as it would be sent with the
 * box on top, or null for a Discord-only notice. Sends and records nothing.
 */
export function previewHtml({ noticeId, doc, wording = null, branding = null }) {
  const m = buildMessages(wordingSvc.previewKind(noticeId), doc, { extra: wordingSvc.PREVIEW_EXTRA, wording });
  const withEmail = wordingSvc.hasEmail(noticeId) && m.email;
  const typed = Object.keys(wordingSvc.WORDING[noticeId].fields).map((f) => wordingSvc.resolve(noticeId, f, wording)).join('\n');
  const unknown = wordingSvc.unknownFillIns(typed);
  const row = (label, value) => `<tr><td style="padding:2px 12px 2px 0;color:#6b7280;vertical-align:top;white-space:nowrap;">${esc(label)}</td><td style="padding:2px 0;">${value}</td></tr>`;
  const rows = [
    withEmail ? row('To', esc(m.email.to || '(not set)')) : '',
    withEmail ? row('Subject', esc(m.email.subject)) : '',
    withEmail ? row('Attached', `PDF attached: ${esc(doc.originalFileName || `${doc.title || doc.paperlessId}.pdf`)}`) : '',
    m.discord ? row('Discord', esc(m.discord.content)) : '',
  ].join('');
  const warnings = unknown.map((n) => `<p style="margin:6px 0 0;color:#b45309;">⚠ {{${esc(n)}}} isn't a fill-in, so it will be sent as written.</p>`).join('');
  const box = `<div style="font-family:Arial,sans-serif;font-size:13px;line-height:18px;max-width:600px;margin:12px auto;padding:10px 14px;border:1px solid #e5e7eb;border-radius:8px;background:#f9fafb;color:#111827;"><table role="presentation" style="border-collapse:collapse;">${rows}</table>${warnings}</div>`;
  // A Discord-only notice has no email: the caller wraps the box in a page
  if (!withEmail) return { box, emailHtml: null };
  return { box, emailHtml: emailDocumentHtml(m, branding).replace(/<body([^>]*)>/i, (tag) => `${tag}${box}`) };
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
      results.push({ channel: 'email', status: 'skipped', to: null, subject: messages.email.subject, error: 'No recipient configured', at: now() });
    } else if (mode === 'shadow') {
      results.push({ channel: 'email', status: 'shadow', to, subject: messages.email.subject, error: null, at: now() });
    } else {
      try {
        const pdf = await d.getPdf(doc.paperlessId);
        const filename = doc.originalFileName || `${doc.title || doc.paperlessId}.pdf`;
        let branding = null;
        try { branding = await d.getBranding(); } catch (err) { logger.warn(`Document email branding unavailable, using defaults: ${err.message}`); }
        const btn = messages.email.button;
        const text = btn && btn.url ? `${messages.email.text}\n\n${btn.text}: ${btn.url}` : messages.email.text;
        const html = emailDocumentHtml(messages, branding);
        const res = await d.sendMail({
          to,
          subject: messages.email.subject,
          text,
          html,
          fromName: senderName(),
          attachments: [{ filename, content: pdf.content, contentType: /pdf/i.test(pdf.contentType || '') ? 'application/pdf' : pdf.contentType }],
        });
        if (res && res.fallback) throw new Error('No email transport is configured (SMTP or Microsoft Graph).');
        results.push({ channel: 'email', status: 'sent', to, subject: messages.email.subject, error: null, at: now() });
      } catch (err) {
        results.push({ channel: 'email', status: 'failed', to, subject: messages.email.subject, error: truncate(err.message), at: now() });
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
  senderName, bodyToParagraphsHtml, emailDocumentHtml, previewHtml, MAX_ATTEMPTS, KINDS, notifyMode, placeholders, fill, buildMessages, notify, notifySafely, retryFailed, historyFor,
};
