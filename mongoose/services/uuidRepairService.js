/**
 * uuidRepairService — start-up repair for records whose `uuid` is not a uuid.
 *
 * Every app record is addressed by its uuid (linkTo, the friendly address
 * router, the section endpoints, document folders). A record whose stored uuid
 * is something else (bytes typed or imported by hand, an empty string, none at
 * all) gets broken links and pages that won't open. This gives each such
 * record a fresh valid uuid and logs the old value next to the new one, so
 * anything that still names the old value can be traced.
 *
 * Only the INTERNAL namespace: REST records belong to the sync service.
 * Idempotent: a record with a valid uuid is never touched, so it runs on every
 * boot and does nothing once the data is clean. The write goes straight to the
 * collection (no hooks, no audit entry of its own) and only if the uuid is
 * still the bad one, so two app instances can't give one record two uuids.
 * A document folder kept under the old value moves to the new one.
 */
import crypto from 'node:crypto';
import fs from 'node:fs';
import sanitize from 'sanitize-filename';
import fileStorage from '../../services/fileStorage.js';
import logger from '../../services/loggerService.js';

export const UUID_LIKE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Is this a usable uuid? */
export const isUuid = (v) => typeof v === 'string' && UUID_LIKE.test(v);

// Mongo pattern for "not a uuid": matches a missing field, null, a non-string
// and any string that isn't one.
const NOT_A_UUID = { uuid: { $not: UUID_LIKE } };

/** A printable form of a bad value for the log (odd characters shown as \uNNNN). */
export function describeBadUuid(v) {
  if (v === undefined) return '(none)';
  if (v === null) return '(null)';
  const s = typeof v === 'string' ? v : JSON.stringify(v);
  return JSON.stringify(s.slice(0, 80)).replace(/[^\x20-\x7e]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, '0')}`);
}

function moveDocuments(model, oldUuid, newUuid) {
  if (typeof oldUuid !== 'string' || !oldUuid) return;
  const from = fileStorage.getRecordDir(model, sanitize(oldUuid));
  if (!sanitize(oldUuid) || !fs.existsSync(from)) return;
  const to = fileStorage.getRecordDir(model, newUuid);
  try {
    fs.renameSync(from, to);
  } catch (err) {
    logger.warn(`[migration] ${model}: could not move documents from ${describeBadUuid(oldUuid)} to ${newUuid}: ${err.message}`);
  }
}

/**
 * Give every INTERNAL record without a valid uuid a fresh one.
 * `namespace` is mdb.INTERNAL. Returns { model: count } for the models it changed.
 */
export async function repairBadUuids(namespace, { newUuid = () => crypto.randomUUID() } = {}) {
  const counts = {};
  for (const [model, Model] of Object.entries(namespace || {})) {
    if (!Model?.collection || Model.schema?.path('uuid')?.instance !== 'String') continue;
    let bad;
    try {
      bad = await Model.collection.find(NOT_A_UUID, { projection: { uuid: 1 } }).toArray();
    } catch (err) {
      logger.warn(`[migration] ${model}: checking uuids failed: ${err.message}`);
      continue;
    }
    let fixed = 0;
    for (const doc of bad) {
      const next = newUuid();
      const res = await Model.collection.updateOne(
        { _id: doc._id, ...NOT_A_UUID },
        { $set: { uuid: next } },
      );
      if (!res.modifiedCount) continue;
      fixed++;
      logger.warn(`[migration] ${model} ${doc._id}: uuid ${describeBadUuid(doc.uuid)} was not a uuid; now ${next}`);
      moveDocuments(model, doc.uuid, next);
    }
    if (fixed) {
      counts[model] = fixed;
      logger.info(`[migration] Gave ${fixed} ${model} record(s) a valid uuid`);
    }
  }
  return counts;
}

export default { repairBadUuids, isUuid, describeBadUuid, UUID_LIKE };
