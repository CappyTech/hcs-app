import mdb from './mongooseDatabaseService.js';
import logger from '../../services/loggerService.js';
import paperlessUpdate from './paperless/paperlessUpdateService.js';

/**
 * Stale KashFlow links: OcrDocuments whose kashflowPurchaseId no longer
 * matches an active (non-soft-deleted) REST purchase.
 *
 * Almost always the purchase was a duplicate. The same invoice was already in
 * KashFlow (keyed by hand) when the document was sent, and someone deleted the
 * copy. So a stale document is re-pointed at the surviving purchase when
 * exactly one is a clear match. Otherwise only the dead link is cleared.
 * Neither changes the document's processing state: moving it back to Ready
 * for KashFlow would invite sending the duplicate again.
 */

// Documents sent within this window are held: hcs-sync may not have picked up
// the new purchase yet. Never-sent docs (lastSentAt null, e.g. linked via
// number resolution) have nothing pending in hcs-sync, so they're never held.
export const HOLD_MS = 48 * 60 * 60 * 1000;

const ACTIVE = { deletedAt: null, DeletedAt: null };
const PURCHASE_FIELDS = 'Id Number Permalink SupplierCode SupplierReference GrossAmount IssuedDate';

const cents = (n) => (typeof n === 'number' && Number.isFinite(n) ? Math.round(n * 100) : null);
const normRef = (s) => String(s ?? '').trim().toUpperCase();
const dayOf = (d) => {
  const t = d ? new Date(d) : null;
  return t && !Number.isNaN(t.getTime()) ? t.toISOString().slice(0, 10) : null;
};

export function isHeld(doc, now = new Date()) {
  return doc.lastSentAt != null && now.getTime() - new Date(doc.lastSentAt).getTime() < HOLD_MS;
}

/**
 * The surviving purchase a stale link should move to: same supplier and gross
 * amount, and the same supplier reference or the same issue date. Two
 * different references are two invoices, whatever their dates: the date only
 * counts when one of them has no reference. It must not be linked to another
 * document. Exactly one candidate, or null.
 *
 * @param {object} gone - the deleted purchase (as REST still holds it)
 * @param {object[]} candidates - active purchases
 * @param {Set<number>} taken - purchase Ids already linked to a document
 */
function sameInvoice(ref, day, c) {
  const theirs = normRef(c.SupplierReference);
  if (ref && theirs) return ref === theirs;
  return Boolean(day && dayOf(c.IssuedDate) === day);
}

export function pickReplacement(gone, candidates, taken = new Set()) {
  if (!gone?.SupplierCode || cents(gone.GrossAmount) == null) return null;
  const ref = normRef(gone.SupplierReference);
  const day = dayOf(gone.IssuedDate);
  const matches = candidates.filter((c) =>
    c.Id !== gone.Id
    && c.SupplierCode === gone.SupplierCode
    && cents(c.GrossAmount) === cents(gone.GrossAmount)
    && sameInvoice(ref, day, c));
  if (matches.length !== 1) return null;
  return taken.has(matches[0].Id) ? null : matches[0];
}

/**
 * Every stale link, with the purchase it should move to (or null).
 *
 * @param {object} models - { OcrDocument, Purchase }
 * @param {object} [opts] - includeHeld: list held docs too (the overview shows them, marked)
 * @returns {Promise<{orphans: Array<{doc, gone, replacement, held}>}>}
 */
export async function planOrphans({ OcrDocument, Purchase }, { includeHeld = false, now = new Date() } = {}) {
  const query = { kashflowPurchaseId: { $ne: null }, deletedInPaperlessAt: null };
  if (!includeHeld) query.$or = [{ lastSentAt: null }, { lastSentAt: { $lt: new Date(now.getTime() - HOLD_MS) } }];
  const linked = await OcrDocument
    .find(query)
    .select('paperlessId title documentType kashflowPurchaseId kashflowPurchaseNumber kashflowPermalink lastSentAt lastSendStatus')
    .lean();
  if (linked.length === 0) return { orphans: [] };

  const linkedIds = [...new Set(linked.map((d) => d.kashflowPurchaseId))];
  const active = await Purchase.find({ Id: { $in: linkedIds }, ...ACTIVE }).select('Id').lean();
  const activeIds = new Set(active.map((p) => p.Id));
  const staleDocs = linked.filter((d) => !activeIds.has(d.kashflowPurchaseId));
  if (staleDocs.length === 0) return { orphans: [] };

  // What REST still holds of the deleted purchases, then live purchases that could replace them
  const goneList = await Purchase
    .find({ Id: { $in: [...new Set(staleDocs.map((d) => d.kashflowPurchaseId))] } })
    .select(PURCHASE_FIELDS)
    .lean();
  const goneById = new Map(goneList.map((p) => [p.Id, p]));
  const keys = goneList
    .filter((g) => g.SupplierCode && typeof g.GrossAmount === 'number')
    .map((g) => ({ SupplierCode: g.SupplierCode, GrossAmount: g.GrossAmount }));
  const candidates = keys.length
    ? await Purchase.find({ $or: keys, ...ACTIVE }).select(PURCHASE_FIELDS).lean()
    : [];

  // Purchases any document already holds, held docs included: never link one twice
  const allLinked = await OcrDocument.find({ kashflowPurchaseId: { $ne: null } }).select('kashflowPurchaseId').lean();
  const taken = new Set(allLinked.map((d) => d.kashflowPurchaseId));

  const orphans = staleDocs.map((doc) => {
    const gone = goneById.get(doc.kashflowPurchaseId) ?? null;
    const replacement = gone ? pickReplacement(gone, candidates, taken) : null;
    if (replacement) taken.add(replacement.Id); // two stale docs can't both take it
    return { doc, gone, replacement, held: isHeld(doc, now) };
  });
  return { orphans };
}

/**
 * Re-point stale links at their surviving purchase, and clear the rest, in
 * MongoDB and in the Paperless custom fields. Left in Paperless, the dead
 * purchase number would be read back on the next ingest. Held documents are
 * skipped.
 *
 * @param {object} [opts] - actor: who asked (history); deps for tests
 * @returns {{ checked: number, relinked: number, cleared: number, errors: number }}
 */
async function sweepOrphans({
  actor = null,
  now = new Date(),
  models = { OcrDocument: mdb.PAPERLESS?.OcrDocument, Purchase: mdb.REST?.purchase },
  writeFields = paperlessUpdate.updatePaperlessWithKashFlowInfo,
  clearFields = paperlessUpdate.clearPaperlessKashFlowFields,
} = {}) {
  const stats = { checked: 0, relinked: 0, cleared: 0, errors: 0 };
  const { OcrDocument, Purchase } = models;
  if (!OcrDocument || !Purchase) {
    logger.warn('[ocrOrphanService] Models not available — skipping.');
    return stats;
  }

  const { orphans } = await planOrphans(models, { now });
  stats.checked = orphans.length;
  const by = actor ? { userId: actor.userId ?? null, name: actor.name ?? null } : { userId: null, name: 'system' };

  // One at a time: parallel Paperless PATCHes 500 under write contention
  for (const { doc, gone, replacement } of orphans) {
    const fromNumber = doc.kashflowPurchaseNumber ?? gone?.Number ?? null;
    try {
      if (replacement) {
        const moved = await OcrDocument.updateOne(
          { paperlessId: doc.paperlessId, kashflowPurchaseId: doc.kashflowPurchaseId },
          {
            $set: {
              kashflowPurchaseId: replacement.Id,
              kashflowPurchaseNumber: replacement.Number ?? null,
              kashflowPermalink: replacement.Permalink ?? null,
            },
            $push: { processingHistory: {
              field: 'kashflow', from: fromNumber, to: replacement.Number ?? null, action: 'relink_duplicate', at: now, by,
              note: `KashFlow purchase #${fromNumber ?? '?'} was deleted; the same invoice is purchase #${replacement.Number}`,
            } },
          },
        );
        // Re-linked by someone else while this ran: leave it, and Paperless, alone.
        if (!moved?.matchedCount) continue;
        stats.relinked++;
        await writeFields(doc.paperlessId, replacement, doc.lastSendStatus ?? 200).catch((e) => {
          logger.warn(`[ocrOrphanService] Paperless fields not updated for ${doc.paperlessId}: ${e.message}`);
        });
        logger.info(`[ocrOrphanService] Re-linked paperlessId=${doc.paperlessId} from deleted purchase #${fromNumber} to #${replacement.Number}`);
      } else {
        const cleared = await OcrDocument.updateOne(
          { paperlessId: doc.paperlessId, kashflowPurchaseId: doc.kashflowPurchaseId },
          {
            $set: { kashflowPurchaseId: null, kashflowPurchaseNumber: null, kashflowPermalink: null },
            // The cached copy of the Paperless fields goes too, or the overview counts it as drift
            $pull: { customFields: { fieldName: { $regex: /^kashflow /i } } },
          },
        );
        if (!cleared?.matchedCount) continue;
        stats.cleared++;
        await clearFields(doc.paperlessId).catch((e) => {
          logger.warn(`[ocrOrphanService] Paperless fields not cleared for ${doc.paperlessId}: ${e.message}`);
        });
        logger.info(`[ocrOrphanService] Cleared deleted purchase #${fromNumber} from paperlessId=${doc.paperlessId}`);
      }
    } catch (err) {
      stats.errors++;
      logger.error(`[ocrOrphanService] Stale link for ${doc.paperlessId} failed: ${err.message}`);
    }
  }

  if (stats.checked) {
    logger.warn(`[ocrOrphanService] Stale KashFlow links: ${stats.relinked} re-linked, ${stats.cleared} cleared, ${stats.errors} failed (${stats.checked} found).`);
  }
  return stats;
}

// One sweep at a time, whether from Fix Now or the jobs page's Run: two at
// once would each move or clear the same documents and write Paperless twice.
let sweeping = false;
async function detectAndClearOrphans(opts = {}) {
  if (sweeping) {
    logger.warn('[ocrOrphanService] A sweep is already running — skipping.');
    return { checked: 0, relinked: 0, cleared: 0, errors: 0, alreadyRunning: true };
  }
  sweeping = true;
  try {
    return await sweepOrphans(opts);
  } finally {
    sweeping = false;
  }
}

export default { detectAndClearOrphans, planOrphans, pickReplacement, isHeld, HOLD_MS };
