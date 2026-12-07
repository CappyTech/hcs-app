// Start-up: the site record was called a contract (6.171.0). Moves stored data
// over to the new names, once, and is safe to run again:
//
//   1. the `contracts` collection becomes `sites` (only when `sites` is
//      missing or empty: a non-empty one is left for someone to look at);
//   2. every index keyed on contractId or contractAssignmentId is dropped,
//      before the fields move, so the old unique attendance indexes can't
//      reject a record whose contractId has just gone;
//   3. contractId → siteId and contractAssignmentId → siteAssignmentId on
//      every INTERNAL model that now has those fields, then their indexes are
//      created again;
//   4. stored settings that name the old model or its pages: users' custom
//      permissions (models and routes), home page pins, and overview
//      overrides (the `contract` overview and anything mentioning it).
//
// The audit log is left as it was: it records what happened at the time.
import mdb from './mongooseDatabaseService.js';
import logger from '../../services/loggerService.js';

const FIELD_RENAMES = { contractId: 'siteId', contractAssignmentId: 'siteAssignmentId' };
const OLD_FIELDS = Object.keys(FIELD_RENAMES);

/**
 * One stored token in the new naming, or the same token. Covers model and
 * overview names ('contract' → 'site'), figure and list refs
 * ('contract.overdue', 'contract:list:0'), field names (contractId), panel
 * names (contractsWithoutAssignments) and page paths ('/contracts',
 * '/contract/read/…', '/overview/contract'). Words that only contain
 * "contract" (subcontractor, contractsManager, an employee's
 * 'contract.endDate') are never touched. Pure.
 */
export function renameToken(s) {
  if (typeof s !== 'string') return s;
  if (s === 'contract') return 'site';
  if (s === 'contracts') return 'sites';
  if (FIELD_RENAMES[s]) return FIELD_RENAMES[s];
  if (s === 'contractsWithoutAssignments') return 'sitesWithoutAssignments';
  let m = s.match(/^contract([.:])(.*)$/);
  if (m && !/^(termsType|hoursPerWeek|workingDaysPerWeek|startDate|endDate|noticePeriodWeeks)\b/.test(m[2])) {
    // 'contract:panel:contractsWithoutAssignments': the panel name moved too.
    const tail = m[1] === ':' ? m[2].split(':').map(renameToken).join(':') : m[2];
    return `site${m[1]}${tail}`;
  }
  m = s.match(/^(\/(?:overview\/)?)contract(s?)(\/.*|\?.*)?$/);
  if (m) return `${m[1]}site${m[2]}${m[3] || ''}`;
  return s;
}

/** A stored value (object, array, string) with every token renamed, keys too. Pure. */
export function renameDeep(v) {
  if (Array.isArray(v)) return v.map(renameDeep);
  if (v && typeof v === 'object' && !(v instanceof Date) && v.constructor === Object) {
    return Object.fromEntries(Object.entries(v).map(([k, x]) => [renameToken(k), renameDeep(x)]));
  }
  return renameToken(v);
}

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const NOT_FOUND = (err) => err?.code === 26 || err?.code === 27 || err?.codeName === 'NamespaceNotFound' || err?.codeName === 'IndexNotFound';

/** 1. contracts → sites. Returns true when it moved. */
async function renameCollection(db) {
  const names = (await db.listCollections({}, { nameOnly: true }).toArray()).map((c) => c.name);
  if (!names.includes('contracts')) return false;
  if (names.includes('sites')) {
    const n = await db.collection('sites').countDocuments({}, { limit: 1 });
    if (n) {
      logger.error('[migration] Sites: both "contracts" and "sites" hold records, so "contracts" was left alone. Merge them by hand.');
      return false;
    }
  }
  await db.collection('contracts').rename('sites', { dropTarget: true });
  logger.info('[migration] Sites: renamed the contracts collection to sites');
  return true;
}

/** 2 and 3 for one model: drop old indexes, move the fields, build the indexes. */
async function renameFields(Model) {
  const coll = Model.collection;
  let indexes = [];
  try {
    indexes = await coll.indexes();
  } catch (err) {
    if (NOT_FOUND(err)) return 0;
    throw err;
  }
  for (const ix of indexes) {
    if (!Object.keys(ix.key || {}).some((k) => OLD_FIELDS.includes(k))) continue;
    try {
      await coll.dropIndex(ix.name);
      logger.info(`[migration] Sites: dropped ${Model.modelName} index ${ix.name}`);
    } catch (err) {
      if (!NOT_FOUND(err)) throw err;
    }
  }
  let moved = 0;
  for (const [from, to] of Object.entries(FIELD_RENAMES)) {
    if (!Model.schema.path(to)) continue;
    const res = await coll.updateMany({ [from]: { $exists: true } }, { $rename: { [from]: to } });
    moved += res?.modifiedCount ?? 0;
  }
  await Model.createIndexes();
  if (moved) logger.info(`[migration] Sites: moved ${moved} ${Model.modelName} record(s) to siteId`);
  return moved;
}

/** 4. Stored settings that name the old model, overview or pages. Returns how many records changed. */
async function renameSettings(I) {
  let changed = 0;

  // Users' custom permissions: models is a map keyed by model name; routes are paths
  if (I.user) {
    const users = await I.user.collection.find({
      $or: [{ 'customPermissions.models.contract': { $exists: true } }, { 'customPermissions.routes': { $regex: '^/(overview/)?contracts?(/|$|\\?)' } }],
    }).project({ customPermissions: 1 }).toArray();
    for (const u of users) {
      const cp = u.customPermissions || {};
      const models = { ...(cp.models || {}) };
      if (models.contract !== undefined) {
        if (models.site === undefined) models.site = models.contract;
        delete models.contract;
      }
      const routes = [...new Set((cp.routes || []).map(renameToken))];
      await I.user.collection.updateOne({ _id: u._id }, { $set: { 'customPermissions.models': models, 'customPermissions.routes': routes } });
      changed += 1;
    }
  }

  // Home page pins and overview overrides: rename every token they hold
  for (const [name, fields] of [['homeLayout', ['areas', 'figures', 'lists']], ['overviewConfig', ['key', 'override']]]) {
    const Model = I[name];
    if (!Model) continue;
    const docs = await Model.collection.find({}).toArray();
    for (const doc of docs) {
      const $set = {};
      for (const f of fields) {
        if (doc[f] === undefined) continue;
        const next = renameDeep(doc[f]);
        if (!same(next, doc[f])) $set[f] = next;
      }
      if (!Object.keys($set).length) continue;
      try {
        await Model.collection.updateOne({ _id: doc._id }, { $set });
        changed += 1;
      } catch (err) {
        // A user who already has an override under the new key keeps theirs
        logger.warn(`[migration] Sites: couldn't rename a stored ${name}: ${err.message}`);
      }
    }
  }
  if (changed) logger.info(`[migration] Sites: renamed ${changed} stored setting(s)`);
  return changed;
}

/** Run the whole move. Returns what it did. */
export async function migrateContractsToSites(db = mdb) {
  const I = db.INTERNAL || {};
  const out = { collection: false, fields: 0, settings: 0 };
  const native = I.site?.db?.db;
  if (native) out.collection = await renameCollection(native);
  for (const Model of Object.values(I)) {
    if (!Model?.schema?.path || !Model.collection) continue;
    if (!Object.values(FIELD_RENAMES).some((f) => Model.schema.path(f))) continue;
    out.fields += await renameFields(Model);
  }
  if (I.site) await I.site.createIndexes();
  // Settings once only: renaming every 'contract' token on every start-up
  // also rewrote ones made since that mean an employee's contract.
  const marks = native?.collection('migrations');
  const MARK = 'contracts-to-sites-settings';
  if (!marks || !(await marks.findOne({ _id: MARK }))) {
    out.settings = await renameSettings(I);
    if (marks) await marks.updateOne({ _id: MARK }, { $set: { at: new Date() } }, { upsert: true });
  }
  return out;
}

export default { renameToken, renameDeep, migrateContractsToSites };
