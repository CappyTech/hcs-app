/**
 * documentApprovalController.js — the approval preview page: the PDF beside
 * what was read, with Approve and Reject (reason required) for whoever may
 * decide. Anyone with Documents view sees the page read-only.
 *
 *   GET  /paperless/ocr/:paperlessId/approve    the page
 *   POST /paperless/ocr/:paperlessId/approve    approve, then on to the next waiting document
 *   POST /paperless/ocr/:paperlessId/reject     reject (body: reason)
 *   POST /paperless/ocr/:paperlessId/unapprove  back to pending (Documents approve)
 */

import path from 'path';
import mdb from '../services/mongooseDatabaseService.js';
import entry from '../services/paperless/documentEntryService.js';
import approval from '../services/paperless/approvalService.js';
import { actorFromUser } from '../services/paperless/documentStateService.js';
import { loadQueue as defaultLoadQueue } from '../services/paperless/documentQueueService.js';
import { notifySafely } from '../services/paperless/documentNotifyService.js';
import notifySvc from '../services/paperless/documentNotifyService.js';
import rbac from '../config/rolePermissionsConfig.js';
import * as organisation from '../../services/organisationService.js';
import logger from '../../services/loggerService.js';

const approveUrl = (id) => `/paperless/ocr/${id}/approve`;
const QUEUE_URL = '/paperless/queues/needs-approval';

const notFound = (res, message = 'Document not found.') => res.status(404).render(path.join('tailwindcss', 'error'), {
  title: '404 - Not Found',
  error: { title: '404 - Not Found', message },
});

const idParam = (req) => {
  const n = Number(req.params.paperlessId);
  return Number.isInteger(n) && n > 0 ? n : null;
};

async function defaultGetModels() {
  await mdb.connect();
  return { OcrDocument: mdb.PAPERLESS.OcrDocument, NotificationLog: mdb.PAPERLESS.NotificationLog };
}

export function makeApprovalController(deps = {}) {
  const getModels = deps.getModels || defaultGetModels;
  const notify = deps.notify || notifySafely;
  const loadQueue = deps.loadQueue || defaultLoadQueue;
  const decide = deps.decide || approval.decide;

  const getApprove = async (req, res, next) => {
    try {
      const id = idParam(req);
      if (!id) return notFound(res);
      const { OcrDocument, NotificationLog } = await getModels();
      const doc = await OcrDocument.findOne({ paperlessId: id }).lean();
      if (!doc || !approval.isApprovable(doc)) return notFound(res);

      const kind = approval.approvalKindFor(doc);
      const values = kind === 'invoice' ? entry.formValues(doc) : null;
      const legal = kind === 'invoice' ? entry.invoiceProblems({
        ocrText: doc.ocrText,
        reading: doc.reading,
        docVatNumbers: entry.documentVatNumbers(doc, organisation.companyVatNumber()),
        values,
        company: {
          names: organisation.companyName() !== 'This company'
            ? [...new Set([organisation.companyName(), organisation.companyShortName()])] : [],
          address: organisation.companyAddress(),
        },
      }) : [];
      const canApprove = rbac.hasGroup(req.user, 'documents', 'approve');
      const notifications = NotificationLog ? await notifySvc.historyFor(NotificationLog, id).catch(() => []) : [];
      res.render(path.join('tailwindcss', 'paperless', 'approve'), {
        title: doc.title || `Document #${doc.paperlessId}`,
        doc,
        kind,
        values,
        legal,
        statement: doc.statement || null,
        canDecide: approval.canDecide(req.user, doc),
        canUndo: canApprove || req.user?.role === 'admin',
        canManage: rbac.hasGroup(req.user, 'documents', 'manage'),
        blocked: approval.approvalBlock(doc),
        notifications,
      });
    } catch (err) {
      logger.error(`[documentApproval] GET ${req.params.paperlessId}: ${err.message}`);
      next(err);
    }
  };

  /** Refuse unless the user may decide this document: false means a response was sent. */
  async function mayDecide(req, res, id, OcrDocument) {
    const doc = await OcrDocument.findOne({ paperlessId: id }).lean();
    if (!doc) { notFound(res); return false; }
    if (!approval.canDecide(req.user, doc)) {
      req.flash('error', "You can't approve or reject this document. It needs Documents approve, or to be the person it was sent to.");
      res.status(403).redirect(approveUrl(id));
      return false;
    }
    return true;
  }

  const nextAfter = async (OcrDocument, id) => {
    try {
      const q = await loadQueue(OcrDocument, 'needs-approval', { pageSize: 5 });
      const next = (q.docs || []).find((d) => d.paperlessId !== id && d.approval?.status !== 'rejected');
      return next ? approveUrl(next.paperlessId) : QUEUE_URL;
    } catch {
      return QUEUE_URL;
    }
  };

  const decideAndTell = (action) => async (req, res, next) => {
    try {
      const id = idParam(req);
      if (!id) return notFound(res);
      const { OcrDocument } = await getModels();
      if (!(await mayDecide(req, res, id, OcrDocument))) return undefined;
      const actor = actorFromUser(req.user);
      const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim() : '';
      const r = await decide(OcrDocument, id, action, actor, { reason });
      if (!r.ok) {
        req.flash('error', r.message);
        return res.redirect(approveUrl(id));
      }
      await notify(action === 'approve' ? 'approved' : 'rejected', id, {
        source: 'app',
        extra: { approver: actor.name, reason: action === 'reject' ? reason : '' },
      });
      if (action === 'approve') {
        req.flash('success', 'Approved.');
        return res.redirect(await nextAfter(OcrDocument, id));
      }
      req.flash('success', 'Rejected. Delete it in Paperless once it is dealt with.');
      return res.redirect(approveUrl(id));
    } catch (err) {
      logger.error(`[documentApproval] ${action} ${req.params.paperlessId}: ${err.message}`);
      next(err);
    }
  };

  const postUnapprove = async (req, res, next) => {
    try {
      const id = idParam(req);
      if (!id) return notFound(res);
      const { OcrDocument } = await getModels();
      const r = await decide(OcrDocument, id, 'unapprove', actorFromUser(req.user));
      req.flash(r.ok ? 'success' : 'error', r.ok ? 'Approval undone. It is waiting for approval again.' : r.message);
      return res.redirect(approveUrl(id));
    } catch (err) {
      logger.error(`[documentApproval] unapprove ${req.params.paperlessId}: ${err.message}`);
      next(err);
    }
  };

  return { getApprove, postApprove: decideAndTell('approve'), postReject: decideAndTell('reject'), postUnapprove };
}

const ctrl = makeApprovalController();
export const { getApprove, postApprove, postReject, postUnapprove } = ctrl;
export default ctrl;
