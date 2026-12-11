import mongoose from 'mongoose';
import { AUDIT_EXCLUDE_MODELS } from './mongooseDatabaseService.js';

/**
 * Archive instead of delete (beyond-CRUD phase 5).
 *
 * The generic "delete" on an INTERNAL record now archives it: it sets
 * `archivedAt` and `archivedBy` and keeps the document. Archived records are
 * hidden everywhere by ONE shared filter, the query plugin below, so lists,
 * search, pickers, dashboards and counts drop them without each caller
 * knowing about archiving. They stay reachable:
 *
 *   - by address: a lookup by `_id` or `uuid` (a record page, a populate, a
 *     reference label) is a single-record lookup and is never filtered;
 *   - on purpose: a filter that names `archivedAt` anywhere (the list's
 *     Archived view: `{ archivedAt: { $ne: null } }`), or a query with the
 *     `withArchived` option, sees them.
 *
 * REST records (written by the sync service) never get the plugin; their
 * behaviour is unchanged.
 */

export const ARCHIVE_FIELDS = Object.freeze(['archivedAt', 'archivedBy']);

/** The filter that keeps archived records out. */
export const NOT_ARCHIVED = Object.freeze({ archivedAt: null });
/** The filter for the Archived view. */
export const ONLY_ARCHIVED = Object.freeze({ archivedAt: { $ne: null } });

const LOGICAL = ['$and', '$or', '$nor'];

/** True when the filter names archivedAt anywhere (top level or inside $and/$or/$nor). */
export function mentionsArchived(filter) {
  if (!filter || typeof filter !== 'object') return false;
  if (Array.isArray(filter)) return filter.some(mentionsArchived);
  if (Object.prototype.hasOwnProperty.call(filter, 'archivedAt')) return true;
  return LOGICAL.some((op) => Array.isArray(filter[op]) && filter[op].some(mentionsArchived));
}

/**
 * True when the filter picks records by identity (`_id` or `uuid` at the top
 * level, any value): a record page, a populate (`_id: { $in }`), a reference
 * label. Those are reachable by address, so they are never filtered.
 */
export function isIdentityLookup(filter) {
  if (!filter || typeof filter !== 'object') return false;
  return Object.prototype.hasOwnProperty.call(filter, '_id')
    || Object.prototype.hasOwnProperty.call(filter, 'uuid');
}

/** Whether a query with this filter and these options should hide archived records. */
export function shouldHide(filter, options = {}) {
  if (options && options.withArchived) return false;
  if (mentionsArchived(filter)) return false;
  if (isIdentityLookup(filter)) return false;
  return true;
}

/** A query that also sees archived records (a no-op on stand-ins without setOptions). */
export function withArchived(query) {
  return query && typeof query.setOptions === 'function' ? query.setOptions({ withArchived: true }) : query;
}

/** `filter` with archived records left out (pure; for callers building their own queries). */
export function excludeArchived(filter = {}) {
  if (!shouldHide(filter)) return filter;
  return Object.keys(filter || {}).length ? { $and: [filter, { ...NOT_ARCHIVED }] } : { ...NOT_ARCHIVED };
}

/** `filter` limited to archived records (pure). */
export function onlyArchived(filter = {}) {
  return Object.keys(filter || {}).length ? { $and: [filter, { ...ONLY_ARCHIVED }] } : { ...ONLY_ARCHIVED };
}

const READ_OPS = ['find', 'findOne', 'countDocuments', 'distinct'];
// Stages that must stay first in a pipeline.
const FIRST_STAGES = ['$geoNear', '$search', '$searchMeta', '$collStats', '$indexStats', '$vectorSearch', '$changeStream'];

/**
 * Mongoose plugin: the archive fields plus the shared hide-archived filter on
 * reads (find, findOne, countDocuments, distinct, aggregate). Updates and
 * deletes are left alone, so an archived record can still be restored.
 */
export function archivePlugin(schema) {
  if (!schema.path('archivedAt')) {
    schema.add({
      // No defaults: a record that was never archived has neither field, and
      // `archivedAt: null` matches a missing field.
      archivedAt: { type: Date },
      archivedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'user' },
    });
  }
  schema.pre(READ_OPS, { query: true, document: false }, function hideArchived() {
    if (!shouldHide(this.getFilter(), this.getOptions?.() || this.options)) return;
    this.where({ archivedAt: null });
  });
  schema.pre('aggregate', function hideArchivedAggregate() {
    if (this.options?.withArchived) return;
    const pipeline = this.pipeline();
    const first = pipeline[0] || {};
    const firstKey = Object.keys(first)[0];
    if (firstKey === '$match' && mentionsArchived(first.$match)) return;
    const at = FIRST_STAGES.includes(firstKey) ? 1 : 0;
    pipeline.splice(at, 0, { $match: { archivedAt: null } });
  });
}

const denied = (config, op) => Array.isArray(config?.deny) && config.deny.includes(op);

/**
 * Whether the generic delete of this model archives. INTERNAL models only;
 * not where delete is turned off or handled by the model's own routes (the
 * rules that block a delete today stay as they are); not where update is
 * turned off (an archive that can never be restored is a delete); not the
 * audit log or the collections the audit trail skips (sessions, imports,
 * notifications), which keep today's hard delete.
 */
export function isArchivable(namespace, modelName, Model, config = {}) {
  if (namespace !== 'INTERNAL') return false;
  if (denied(config, 'd') || denied(config, 'u')) return false;
  if ((config.customRoutes || []).includes('delete')) return false;
  if (AUDIT_EXCLUDE_MODELS.includes(modelName)) return false;
  if (!Model?.schema?.path?.('uuid')) return false;
  return !!Model.schema.path('archivedAt');
}

/** Archive one record by uuid. Returns the archived record, or null if it's gone or already archived. */
export async function archiveRecord(Model, uuid, user) {
  return Model.findOneAndUpdate(
    { uuid: String(uuid), archivedAt: null },
    { $set: { archivedAt: new Date(), archivedBy: user?._id || null } },
    { returnDocument: 'after' },
  ).lean();
}

/** Restore one record by uuid. Returns the restored record, or null if it's gone or not archived. */
export async function restoreRecord(Model, uuid) {
  return Model.findOneAndUpdate(
    { uuid: String(uuid), archivedAt: { $ne: null } },
    { $unset: { archivedAt: 1, archivedBy: 1 } },
    { returnDocument: 'after' },
  ).lean();
}

/** Archive several records by uuid; returns { archived, missing }. */
export async function archiveRecords(Model, uuids, user) {
  let archived = 0;
  const missing = [];
  for (const uuid of uuids) {
    const doc = await archiveRecord(Model, uuid, user);
    if (doc) archived += 1;
    else missing.push(uuid);
  }
  return { archived, missing };
}

/** Restore several records by uuid; returns { restored, missing }. */
export async function restoreRecords(Model, uuids) {
  let restored = 0;
  const missing = [];
  for (const uuid of uuids) {
    const doc = await restoreRecord(Model, uuid);
    if (doc) restored += 1;
    else missing.push(uuid);
  }
  return { restored, missing };
}

export default {
  ARCHIVE_FIELDS, NOT_ARCHIVED, ONLY_ARCHIVED,
  mentionsArchived, isIdentityLookup, shouldHide, withArchived, excludeArchived, onlyArchived,
  archivePlugin, isArchivable, archiveRecord, restoreRecord, archiveRecords, restoreRecords,
};
