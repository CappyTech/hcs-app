/**
 * documentOutboxService.js — the document emails (invoice and statement
 * approvals, credit notes) as rows for the Email outbox page.
 *
 * documentNotifyService sends these itself and records them in
 * NotificationLog, not in the notification outbox, so the outbox page reads
 * both. Read only: nothing here sends, retries or changes a row.
 *
 * Only the email half counts. A row whose Discord post failed but whose email
 * went out is Sent here, and Discord-only notices are not listed. Shadow rows
 * and the backfill's history never sent an email, so they are left out.
 */
import { KINDS, MAX_ATTEMPTS, notifyMode } from './documentNotifyService.js';

export const TYPE_KEY = 'document-emails';
export const TYPE_LABEL = 'Document emails (Paperless)';

const EMAIL_KINDS = Object.keys(KINDS).filter((k) => KINDS[k].email);

/** Subjects for rows written before the subject was recorded (6.229.0). */
const KIND_LABELS = {
  invoice: 'Purchase invoice',
  invoice_resend: 'Purchase invoice (re-sent)',
  statement: 'Statement',
  credit_note: 'Credit note',
  approval_request_invoice: 'Invoice approval request',
  approval_request_statement: 'Statement approval request',
  approval_request_resend: 'Approval request (re-sent)',
};

const email = (status) => ({ channels: { $elemMatch: { channel: 'email', status } } });

// Outbox status → which live NotificationLog rows it covers. toRow() must agree.
const STATUS_FILTERS = {
  sent: email('sent'),
  // Failed but still being retried, or claimed with no result recorded yet
  pending: { $or: [{ ...email('failed'), attempts: { $lt: MAX_ATTEMPTS } }, { status: 'claimed', kind: { $in: EMAIL_KINDS } }] },
  // Out of retries, or nobody to send it to (never retried)
  failed: { $or: [{ ...email('failed'), attempts: { $gte: MAX_ATTEMPTS } }, email('skipped')] },
};

/** The NotificationLog query for an outbox status ('' = all); null when none can match. Pure. */
export function filterFor(status = '') {
  if (!status) return { mode: 'live', $or: [email({ $in: ['sent', 'failed', 'skipped'] }), { status: 'claimed', kind: { $in: EMAIL_KINDS } }] };
  return STATUS_FILTERS[status] ? { mode: 'live', ...STATUS_FILTERS[status] } : null;
}

/** One NotificationLog row in the shape the outbox page lists. Pure. */
export function toRow(entry, doc = null) {
  const sent = (entry.channels || []).find((c) => c.channel === 'email') || null;
  const attempts = entry.attempts || 0;
  let status = 'pending';
  if (sent?.status === 'sent') status = 'sent';
  else if (sent?.status === 'skipped' || (sent && attempts >= MAX_ATTEMPTS)) status = 'failed';
  const name = doc?.title || doc?.originalFileName || `Document ${entry.paperlessId}`;
  return {
    to: sent?.to || '—',
    subject: sent?.subject || `${KIND_LABELS[entry.kind] || entry.kind}: ${name}`,
    typeKey: TYPE_KEY,
    senderType: 'system',
    status,
    attempts,
    maxAttempts: MAX_ATTEMPTS,
    lastError: status === 'sent' ? null : (sent ? sent.error : 'Sending started, but no result has been recorded.'),
    createdAt: entry.createdAt,
    // Marks a row the outbox's own Resend and Cancel can't act on
    documentHref: `/paperless/ocr/${entry.paperlessId}/entry`,
  };
}

/** The most recent document emails with this outbox status ('' = all). */
export async function list({ NotificationLog, OcrDocument, status = '', limit = 100 }) {
  const filter = filterFor(status);
  if (!NotificationLog || !filter) return [];
  const entries = await NotificationLog.find(filter).sort({ createdAt: -1 }).limit(limit).lean();
  if (!entries.length) return [];
  const docs = OcrDocument
    ? await OcrDocument.find({ paperlessId: { $in: [...new Set(entries.map((e) => e.paperlessId))] } })
      .select('paperlessId title originalFileName').lean()
    : [];
  const byId = new Map(docs.map((d) => [d.paperlessId, d]));
  return entries.map((e) => toRow(e, byId.get(e.paperlessId)));
}

/** How many document emails there are per outbox status. */
export async function counts({ NotificationLog }) {
  if (!NotificationLog) return {};
  const keys = Object.keys(STATUS_FILTERS);
  const n = await Promise.all(keys.map((k) => NotificationLog.countDocuments(filterFor(k))));
  return Object.fromEntries(keys.map((k, i) => [k, n[i]]));
}

const DAY = 24 * 60 * 60 * 1000;

/**
 * The document emails' share of the Email hub's figures, or null without the
 * Paperless models. Times are the email's own (`channels.at`): retrying a
 * Discord post must not make an old email look newly sent.
 */
export async function hubFigures({ NotificationLog, now = new Date() }) {
  if (!NotificationLog) return null;
  const sentSince = (days) => ({
    mode: 'live',
    channels: { $elemMatch: { channel: 'email', status: 'sent', at: { $gte: new Date(now.getTime() - days * DAY) } } },
  });
  const onlyEmail = [{ $unwind: '$channels' }, { $match: { 'channels.channel': 'email' } }];
  const [pending, sent24h, sent7d, failed, sentRows, failedRows] = await Promise.all([
    NotificationLog.countDocuments(filterFor('pending')),
    NotificationLog.countDocuments(sentSince(1)),
    NotificationLog.countDocuments(sentSince(7)),
    NotificationLog.countDocuments(filterFor('failed')),
    NotificationLog.aggregate([{ $match: sentSince(30) }, ...onlyEmail,
      { $group: { _id: null, sent30: { $sum: 1 }, lastSentAt: { $max: '$channels.at' } } }]),
    NotificationLog.aggregate([{ $match: filterFor('failed') }, ...onlyEmail,
      { $group: { _id: '$channels.error', count: { $sum: 1 }, lastAt: { $max: '$channels.at' } } }]),
  ]);
  return {
    pending, sent24h, sent7d, failed,
    byTypeRows: sentRows.map((r) => ({ ...r, _id: TYPE_KEY })),
    failedRows: failedRows.map((r) => ({ ...r, _id: { type: TYPE_KEY, error: r._id } })),
  };
}

/**
 * Document emails as a row of the hub's type table. They are not an email
 * type anyone can edit there: wording, recipients and the on/off mode are on
 * the Document emails settings page.
 */
export function hubType() {
  return {
    key: TYPE_KEY,
    label: TYPE_LABEL,
    senderType: 'system',
    subscribable: false,
    enabled: notifyMode() === 'live',
    settingsHref: '/settings/how-things-work/document-emails',
  };
}

export default { TYPE_KEY, TYPE_LABEL, filterFor, toRow, list, counts, hubFigures, hubType };
