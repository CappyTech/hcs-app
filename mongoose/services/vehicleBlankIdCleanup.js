// Start-up: VIN, engine number and insurance policy number are optional but
// unique when present (sparse unique indexes). A sparse index only skips
// vehicles *without* the field, so a stored null or blank is indexed: once one
// vehicle had vin: null, creating a second without a VIN gave E11000
// "vin is already used by another record".
//
// This removes the empty values already stored, and rebuilds any of those
// indexes that the database holds without `sparse` (an index made before the
// schema said sparse is never replaced by Mongoose on its own). Idempotent.
import mdb from './mongooseDatabaseService.js';
import logger from '../../services/loggerService.js';

export const OPTIONAL_UNIQUE_FIELDS = ['vin', 'engineNumber', 'insurancePolicyNumber'];

/** Vehicles where `field` is stored but empty (not ones without the field). */
export function blankFilter(field) {
  return { $and: [{ [field]: { $exists: true } }, { [field]: { $in: [null, ''] } }] };
}

/** Single-field unique indexes on the optional fields that aren't sparse. */
export function nonSparseIndexes(indexes = []) {
  return indexes.filter((ix) => {
    const keys = Object.keys(ix.key || {});
    return keys.length === 1 && OPTIONAL_UNIQUE_FIELDS.includes(keys[0])
      && ix.unique && !ix.sparse && !ix.partialFilterExpression;
  });
}

export async function cleanupVehicleBlankIds() {
  const Model = mdb.INTERNAL?.vehicle;
  if (!Model) return { unset: 0, rebuilt: 0 };
  let unset = 0;
  for (const field of OPTIONAL_UNIQUE_FIELDS) {
    const { modifiedCount = 0 } = await Model.collection.updateMany(blankFilter(field), { $unset: { [field]: '' } });
    if (modifiedCount) logger.info(`[migration] vehicles: removed an empty ${field} from ${modifiedCount} vehicle(s) so new vehicles without one can be created`);
    unset += modifiedCount;
  }
  let rebuilt = 0;
  let indexes = [];
  try { indexes = await Model.collection.indexes(); } catch { indexes = []; }
  const stale = nonSparseIndexes(indexes);
  for (const ix of stale) {
    await Model.collection.dropIndex(ix.name);
    rebuilt += 1;
  }
  if (rebuilt) {
    await Model.createIndexes();
    logger.info(`[migration] vehicles: rebuilt ${rebuilt} unique index(es) as sparse (${stale.map((ix) => ix.name).join(', ')})`);
  }
  return { unset, rebuilt };
}

export default { cleanupVehicleBlankIds };
