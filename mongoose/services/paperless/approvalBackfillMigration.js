// Start-up, once: documents that existed before approval count as approved.
//
// Every classified purchase invoice, subcontractor invoice and supplier
// statement with no approval is approved by the system, so today's queues are
// not held up. Recorded in jobState and never repeated: an invoice excluded on
// arrival after the release has no approval by design and must stay that way.
import mdb from '../mongooseDatabaseService.js';
import jobState from '../jobStateService.js';
import { PAPERLESS_DOCUMENT_TYPES, documentTypeQuery } from '../../config/paperlessTypesConfig.js';
import { actorFromUser } from './documentStateService.js';

export const JOB_NAME = 'migration:document-approval-backfill';
export const REASON = 'Before approval existed';
const APPROVABLE = ['purchaseInvoice', 'subcontractorInvoice', 'supplierStatement'];

/** Run once. Returns { approved }, or null if already done. */
export async function backfillApprovals({
  OcrDocument = mdb.PAPERLESS?.OcrDocument,
  jobState: jobs = jobState,
  now = new Date(),
} = {}) {
  const done = await jobs.get(JOB_NAME);
  if (done && done.lastOutcome === 'ok') return null;

  const system = actorFromUser(null);
  const by = { userId: system.userId, name: system.name };
  const filter = {
    $and: [
      { $or: APPROVABLE.flatMap((key) => documentTypeQuery(key).$or) },
      { $or: [{ approval: null }, { approval: { $exists: false } }] },
      { $or: [{ processingState: { $ne: null } }, { classifiedAt: { $ne: null } }] },
    ],
  };
  const res = await OcrDocument.updateMany(filter, {
    $set: { 'approval.status': 'approved', 'approval.by': by, 'approval.at': now, 'approval.reason': REASON },
    $push: { processingHistory: { field: 'approval', from: null, to: 'approved', action: 'backfill', at: now, by, note: REASON } },
  });
  const approved = res?.modifiedCount ?? 0;
  await jobs.record(JOB_NAME, { outcome: 'ok', result: { approved } });
  return { approved };
}

export default { backfillApprovals };
