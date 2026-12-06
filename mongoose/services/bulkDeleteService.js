import mdb, { AUDIT_EXCLUDE_MODELS } from './mongooseDatabaseService.js';
import { UUID_V4 } from './dataCheckService.js';

/**
 * Bulk delete for INTERNAL list pages: tick several records, confirm, delete.
 *
 * It does exactly what the single delete does, once per record: the same
 * route guard (the model's `delete` middleware, or the RBAC matrix), then
 * Model.findOneAndDelete({ uuid }), a hard delete that the audit plugin
 * records with the deleted record's contents. The only additions are the
 * batch cap, the count check on the confirmation step and the guard that
 * stops a person deleting their own user account.
 */

/** Most records one bulk delete may remove. */
export const BULK_DELETE_MAX = 100;

const denied = (config, op) => Array.isArray(config?.deny) && config.deny.includes(op);

/**
 * Whether a model's list page offers bulk delete. It must be an INTERNAL
 * model whose single delete exists (not denied in its config), whose records
 * carry a uuid (the delete routes look records up by it), and whose deletes
 * the audit trail records. That last rule leaves out the audit log itself and
 * the collections excluded from the trail (sessions, workbook imports,
 * in-app notifications).
 */
export function canBulkDelete(namespace, modelName, Model, config = {}) {
  if (namespace !== 'INTERNAL') return false;
  if (denied(config, 'd')) return false;
  // Its own routes decide deletes (e.g. ramsTask: drafts only).
  if ((config.customRoutes || []).includes('delete')) return false;
  if (AUDIT_EXCLUDE_MODELS.includes(modelName)) return false;
  return !!Model?.schema?.path?.('uuid');
}

/**
 * The record uuids a form posted, as `uuids` (one value or several). Drops
 * anything that isn't a uuid and repeats. `tooMany` is set when more than
 * BULK_DELETE_MAX were ticked; nothing is deleted then.
 */
export function parseBulkUuids(body = {}) {
  const raw = body.uuids;
  const list = Array.isArray(raw) ? raw : raw === undefined ? [] : [raw];
  const uuids = [...new Set(list.filter((u) => typeof u === 'string' && UUID_V4.test(u)))];
  return { uuids, tooMany: uuids.length > BULK_DELETE_MAX };
}

/** A value as short text for the confirmation page, or '' when it has none. */
export function displayValue(v) {
  if (v === undefined || v === null || v === '') return '';
  if (v instanceof Date) {
    if (Number.isNaN(v.getTime())) return '';
    return v.toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric', timeZone: 'Europe/London' }).replace(',', '');
  }
  if (v && v._bsontype === 'Decimal128') return v.toString();
  if (typeof v === 'boolean') return v ? 'Yes' : 'No';
  if (typeof v === 'object') return '';
  return String(v);
}

/** A short label for a record on the confirmation page. */
export function recordLabel(doc, linkField) {
  const candidates = [linkField, 'name', 'title', 'username', 'registrationNumber', 'email'];
  for (const k of candidates) {
    const text = k ? displayValue(doc?.[k]) : '';
    if (text) return text;
  }
  const first = doc?.firstName || doc?.forename;
  const last = doc?.lastName || doc?.surname;
  if (first || last) return [first, last].filter(Boolean).join(' ');
  return doc?.uuid || '';
}

/** Most extra fields shown beside each record's label. */
const DETAIL_MAX = 5;

/**
 * The records for the confirmation page: { uuid, label, details }.
 *
 * `details` follows the list config's `bulkDeleteFields` when it has one: the
 * fields that tell records apart, in order. An entry that is an array means
 * "the first of these the record has" (attendance: the employee or the
 * subcontractor; the job, site, project or location). Every entry with a
 * value is shown. Without it, the list's other columns (fieldOrder, minus the
 * link field and hidden fields) are used, up to DETAIL_MAX.
 *
 * References are resolved through the list's fieldTransforms, overlaid with
 * `bulkDeleteTransforms`; a transform's returnField may be a function of the
 * matched document. One lookup per referenced field; a lookup that fails
 * leaves that field out rather than showing an id. For example:
 * "Alex Smith · 41010 1 Test St · Work · Approved · Hours worked: 8".
 */
export async function describeRecords(docs, cfg = {}, db = mdb) {
  const linkField = cfg.linkField;
  const hidden = new Set([...(cfg.hideFields || []), '_id', '__v', 'uuid', 'createdAt', 'updatedAt']);
  const chosen = Array.isArray(cfg.bulkDeleteFields) && cfg.bulkDeleteFields.length;
  // Each entry: the fields to try, first with a value wins
  const entries = chosen
    ? cfg.bulkDeleteFields.map((e) => (Array.isArray(e) ? e : [e]))
    : (cfg.fieldOrder || []).filter((f) => f !== linkField && !hidden.has(f)).map((f) => [f]);
  const max = chosen ? Infinity : DETAIL_MAX;
  const fields = [...new Set(entries.flat())];
  const transforms = { ...(cfg.fieldTransforms || {}), ...(cfg.bulkDeleteTransforms || {}) };
  const labels = cfg.labelOverrides || {};

  // field -> Map(String(ref) -> text)
  const resolved = {};
  for (const field of fields) {
    const t = transforms[field];
    if (!t?.fromModel) continue;
    const values = [...new Map(docs.map((d) => d[field]).filter((v) => v != null).map((v) => [String(v?._id ?? v), v?._id ?? v])).values()];
    if (!values.length) continue;
    const Model = db?.INTERNAL?.[t.fromModel] || db?.REST?.[t.fromModel];
    if (typeof Model?.find !== 'function') continue;
    const matchFields = Array.isArray(t.matchField) ? t.matchField : [t.matchField || '_id'];
    const returnField = t.returnField || 'name';
    try {
      // The first match field is the one records hold (an _id); the others
      // would need other value types
      const found = await Model.find({ [matchFields[0]]: { $in: values } }).lean();
      const textOf = typeof returnField === 'function' ? (m) => String(returnField(m) ?? '') : (m) => displayValue(m[returnField]);
      resolved[field] = new Map(found.map((m) => [String(m[matchFields[0]]), textOf(m)]));
    } catch {
      resolved[field] = new Map();
    }
  }

  return docs.map((d) => {
    const textFor = (field) => {
      const v = d[field];
      let text;
      if (resolved[field]) text = v == null ? '' : resolved[field].get(String(v?._id ?? v)) || '';
      else if (transforms[field]) text = '';
      else text = displayValue(v);
      if (!text) return '';
      const isNumber = typeof v === 'number' || v?._bsontype === 'Decimal128';
      if (isNumber) return `${labels[field] || humanise(field)}: ${text}`;
      // Plain values ("work", "approved") read as words; names are left as they are
      return resolved[field] ? text : text.charAt(0).toUpperCase() + text.slice(1);
    };
    const details = [];
    for (const tries of entries) {
      if (details.length >= max) break;
      for (const field of tries) {
        const text = textFor(field);
        if (text) { details.push(text); break; }
      }
    }
    return { uuid: d.uuid, label: recordLabel(d, linkField), details: details.join(' · ') };
  });
}

const humanise = (f) => f.replace(/([a-z])([A-Z])/g, '$1 $2').replace(/^./, (c) => c.toUpperCase()).replace(/ ([A-Z])/g, (m, c) => ` ${c.toLowerCase()}`);

/**
 * The uuids the person may not delete in this batch: their own user account.
 * Deleting it would sign them out mid-batch and lock them out.
 */
export function protectedUuids(modelName, user) {
  if (modelName === 'user' && user?.uuid) return new Set([user.uuid]);
  return new Set();
}

/**
 * Deletes each record in turn with findOneAndDelete, the call the single
 * delete makes, so the audit plugin writes one delete entry per record.
 * Returns how many were deleted and which uuids were not found.
 */
export async function deleteRecords(Model, uuids) {
  let deleted = 0;
  const missing = [];
  for (const uuid of uuids) {
    const doc = await Model.findOneAndDelete({ uuid });
    if (doc) deleted += 1;
    else missing.push(uuid);
  }
  return { deleted, missing };
}

export default {
  BULK_DELETE_MAX,
  canBulkDelete,
  parseBulkUuids,
  recordLabel,
  displayValue,
  describeRecords,
  protectedUuids,
  deleteRecords,
};
