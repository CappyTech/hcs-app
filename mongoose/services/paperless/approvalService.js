/**
 * approvalService.js — approval of purchase invoices, subcontractor invoices
 * and supplier statements before data entry / review.
 *
 *   approve    pending, rejected → approved
 *   reject     pending, rejected → rejected   (reason required)
 *   unapprove  approved          → pending    (Documents approve; not once entered)
 *
 * Every write is a compare-and-set on the current status, so two people
 * deciding at once cannot both apply; every decision is appended to
 * processingHistory with field 'approval'.
 */

import rbac from '../../config/rolePermissionsConfig.js';
import { isDocumentType } from '../../config/paperlessTypesConfig.js';
import { isInvoiceDocument } from './documentStateService.js';

export const APPROVAL_TRANSITIONS = {
  approve:   { from: ['pending', 'rejected'], to: 'approved' },
  reject:    { from: ['pending', 'rejected'], to: 'rejected', needsReason: true },
  unapprove: { from: ['approved'], to: 'pending', needsApprove: true },
};

const isStatement = (doc) => isDocumentType(doc?.documentType, 'supplierStatement');

/** Purchase invoice, subcontractor invoice or supplier statement. */
export function isApprovable(doc) {
  return !!(isInvoiceDocument(doc) || isStatement(doc));
}

/** 'invoice' | 'statement' | null */
export function approvalKindFor(doc) {
  if (isInvoiceDocument(doc)) return 'invoice';
  if (isStatement(doc)) return 'statement';
  return null;
}

/** Lower-cased addresses configured to approve this kind of document. */
export function recipientEmailsFor(doc) {
  const kind = approvalKindFor(doc);
  const raw = kind === 'invoice' ? process.env.NOTIFY_INVOICE_EMAIL
    : kind === 'statement' ? process.env.NOTIFY_STATEMENT_EMAIL : '';
  return String(raw || '').split(',').map((e) => e.trim().toLowerCase()).filter(Boolean);
}

const isAdminUser = (user) => user?.role === 'admin';

/** Documents approve, admin, or the configured recipient for this kind of document. */
export function canDecide(user, doc) {
  if (!user || !isApprovable(doc)) return false;
  if (isAdminUser(user) || rbac.hasGroup(user, 'documents', 'approve')) return true;
  const email = String(user.email || '').trim().toLowerCase();
  return !!email && recipientEmailsFor(doc).includes(email);
}

/**
 * Mongo filter for documents that may be linked to a KashFlow purchase in
 * bulk (Resolve numbers, Match references, repairing unmarked sends): not
 * waiting for approval and not rejected. Documents from before approval
 * (null) and approved ones match.
 */
/** Longest rejection reason kept (it goes into emails and Discord posts). */
export const REASON_MAX = 500;

export const LINKABLE_APPROVAL_QUERY = Object.freeze({ 'approval.status': { $nin: ['pending', 'rejected'] } });

/** Why entry is blocked, or null when it may go ahead. */
export function approvalBlock(doc) {
  if (!isApprovable(doc)) return null;
  const status = doc?.approval?.status ?? null;
  if (status === 'approved') return null;
  if (status === 'rejected') return 'Approve it first: this document was rejected.';
  return 'Approve it first: this document is waiting for approval.';
}

const storedActor = (actor) => (actor ? { userId: actor.userId ?? null, name: actor.name ?? null } : null);
const SYSTEM_ACTOR = Object.freeze({ userId: null, name: 'system' });
const PAST_APPROVAL_REASON = 'Already past approval when it was let back in';

/**
 * Give an approvable document with no approval yet (it was excluded when it
 * arrived, so classification left approval null) the approval it would have
 * had: pending while it is still waiting for entry or review, and the
 * approval request is sent; approved by the system once it is further on.
 * Called whenever an exclusion is cleared (documentStateService.setExcludedReason).
 * Compare-and-set on approval.status null, so it only ever happens once.
 * @param {{now?: Date, notify?: Function|null, note?: string|null}} [opts]
 * @returns {Promise<{status, kind}|null>} null when nothing changed
 */
export async function requestApprovalIfUnset(OcrDocument, paperlessId, { now = new Date(), notify = null, note = null } = {}) {
  const doc = await OcrDocument.findOne({ paperlessId })
    .select('paperlessId documentType approval processingState statementReviewed excludedReason')
    .lean();
  if (!doc || !isApprovable(doc) || doc.excludedReason) return null;
  if ((doc.approval?.status ?? null) !== null) return null;
  // Not classified yet: classification decides its approval
  if (isInvoiceDocument(doc) && !doc.processingState) return null;

  const waiting = isInvoiceDocument(doc) ? doc.processingState === 'awaiting_entry' : doc.statementReviewed !== true;
  const status = waiting ? 'pending' : 'approved';
  const by = { ...SYSTEM_ACTOR };
  // Whole object: a dotted $set under a null `approval` fails in MongoDB
  const updated = await OcrDocument.findOneAndUpdate(
    { paperlessId, excludedReason: null, 'approval.status': null },
    {
      $set: { approval: { status, by, at: now, reason: waiting ? null : PAST_APPROVAL_REASON } },
      $push: { processingHistory: { field: 'approval', from: null, to: status, action: 'request_approval', at: now, by, note } },
    },
    { returnDocument: 'after' },
  ).lean();
  if (!updated) return null;

  const kind = approvalKindFor(doc);
  if (waiting && notify) await notify(`approval_request_${kind}`, paperlessId, { source: 'app' });
  return { status, kind };
}

const entered = (doc) => (isInvoiceDocument(doc) ? doc.processingState !== 'awaiting_entry' : doc.statementReviewed === true);

/**
 * Apply an approval decision.
 * @returns {Promise<{ok: true, from, to} | {ok: false, reason, message}>}
 */
export async function decide(OcrDocument, paperlessId, action, actor, { reason = null, now = new Date() } = {}) {
  const rule = APPROVAL_TRANSITIONS[action];
  if (!rule) return { ok: false, reason: 'unknown-action', message: `Unknown action "${action}".` };

  const doc = await OcrDocument.findOne({ paperlessId })
    .select('paperlessId documentType approval processingState statementReviewed')
    .lean();
  if (!doc) return { ok: false, reason: 'not-found', message: 'Document not found.' };
  if (!isApprovable(doc)) return { ok: false, reason: 'not-applicable', message: "This type of document isn't approved." };

  if (rule.needsApprove && !(actor?.isAdmin || actor?.canApprove)) {
    return { ok: false, reason: 'forbidden', message: 'This needs Documents approve.' };
  }
  const note = typeof reason === 'string' ? reason.trim() : '';
  if (rule.needsReason && !note) {
    return { ok: false, reason: 'reason-required', message: 'Say why it is rejected.' };
  }
  if (rule.needsReason && note.length > REASON_MAX) {
    return { ok: false, reason: 'reason-too-long', message: `Keep the reason to ${REASON_MAX} characters or fewer.` };
  }
  if (action === 'unapprove' && entered(doc)) {
    return { ok: false, reason: 'already-entered', message: "It has already been entered, so it can't be unapproved." };
  }

  const from = doc.approval?.status ?? null;
  if (from === null) {
    return { ok: false, reason: 'not-requested', message: 'This document has not been sent for approval yet.' };
  }
  const by = storedActor(actor);
  const filter = { paperlessId, 'approval.status': { $in: rule.from } };
  if (action === 'unapprove') {
    // Entry may complete between the read above and this write
    if (isInvoiceDocument(doc)) filter.processingState = 'awaiting_entry';
    else filter.statementReviewed = { $ne: true };
  }
  const updated = await OcrDocument.findOneAndUpdate(
    filter,
    {
      $set: {
        'approval.status': rule.to,
        'approval.by': by,
        'approval.at': now,
        'approval.reason': rule.needsReason ? note : null,
      },
      $push: { processingHistory: { field: 'approval', from, to: rule.to, action, at: now, by, note: note || null } },
    },
    { returnDocument: 'after' },
  ).lean();

  if (!updated) {
    const current = await OcrDocument.findOne({ paperlessId }).select('approval').lean();
    if (!current) return { ok: false, reason: 'not-found', message: 'Document not found.' };
    if (action === 'unapprove' && current.approval?.status === 'approved') {
      return { ok: false, reason: 'already-entered', message: "It has already been entered, so it can't be unapproved." };
    }
    return { ok: false, reason: 'already-decided', message: 'Already decided.' };
  }
  return { ok: true, from, to: rule.to, doc: updated };
}

export default {
  APPROVAL_TRANSITIONS, LINKABLE_APPROVAL_QUERY, isApprovable, approvalKindFor, recipientEmailsFor,
  canDecide, approvalBlock, decide, requestApprovalIfUnset, REASON_MAX,
};
