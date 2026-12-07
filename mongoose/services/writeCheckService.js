/**
 * The write check: the one place that decides which fields a save may write.
 *
 * Every way of writing a record through the generic layer asks writableFields()
 * and keeps only what it returns (filterBody): the full create/update forms
 * today, and the section modals, one-click status changes, undo and the API as
 * they arrive. It folds together the rules that used to be applied inline in
 * the CRUD handlers:
 *
 *   - access: the model's route guards (config middleware, or the RBAC matrix
 *     with custom permissions; own-only grants can't write) and config.deny
 *   - system fields (uuid, timestamps, KashFlow keys and sync stamps)
 *   - config.readOnly (a field and everything under it) and config.hideFields
 *     (the fields the form leaves off)
 *   - config.bodyDeny (fields only their own audited routes may write)
 *   - sub-documents and Maps, which have no form control
 *   - config.formHideFields(req) on create (fields the server sets for this user)
 *   - config.recordLocks(item, req) on update (record state: e.g. pay rates
 *     while they come from Staffology)
 *   - an optional section (a list of field keys) narrowing it further
 *   - config.clearWhenBlank, limited to the fields that end up writable
 *
 * Anything not a schema path is dropped too, so models with strict:false can't
 * be given made-up fields through a form.
 */
import { fieldModel, mergedConfigFor } from './fieldModelService.js';
import logger from '../../services/loggerService.js';

const OPS = { create: "c", update: "u" };

/** Does `key` sit at or under one of `prefixes` ("cdm" covers "cdm.siteRules")? */
export function coveredBy(key, prefixes) {
  for (const p of prefixes || []) {
    if (!p || p.endsWith(".$*")) continue;
    if (key === p || key.startsWith(`${p}.`)) return true;
  }
  return false;
}

/** Fields locked on one record (config.recordLocks). A failing check locks nothing. */
export async function recordLocksFor(config, item, req) {
  if (typeof config?.recordLocks !== "function" || !item) return { fields: [], note: "" };
  try {
    const locks = (await config.recordLocks(item, req)) || {};
    return { fields: Array.isArray(locks.fields) ? locks.fields : [], note: locks.note || "" };
  } catch (err) {
    logger.warn(`[writeCheck] recordLocks failed: ${err.message}`);
    return { fields: [], note: "" };
  }
}

// The real route guards, loaded when first needed: CRUDRoutes imports the CRUD
// controller, which imports this module.
async function routeAccess(user, model, action, path) {
  const { canUseAction } = await import('../routes/CRUDRoutes.js');
  return canUseAction(user, model, action, path);
}

/**
 * Which fields may this user write on this record?
 *
 * @param {object}   args
 * @param {object}   args.user     the signed-in user (req.user)
 * @param {string}   args.model    model name as registered ("site", "holidayRequest")
 * @param {object}  [args.item]    the record as stored (update); omit on create
 * @param {string[]} [args.section] field keys a section edits; omitted = every field
 * @param {object}  [args.context]
 *   op         'update' (default) or 'create'
 *   req        the request, handed to config hooks (recordLocks, formHideFields)
 *   path       request path, for custom route grants (defaults to req.path)
 *   Model      the Mongoose model (defaults to mdb lookup by the caller)
 *   config     the merged config (defaults to list + CRUD config for `model`)
 *   canUse     (user, model, action, path) → boolean|Promise, replaces the route guards
 *
 * @returns {Promise<{ allowed: boolean, reason: string, fields: string[],
 *   locked: Object<string,string>, clearWhenBlank: object, note: string }>}
 *   `fields` are writable schema paths; `locked` says why each other field
 *   isn't ("system", "readOnly", "hidden", "bodyDeny", "subdoc", "map",
 *   "formHide", "recordLock", "section").
 */
export async function writableFields({ user, model, item = null, section = null, context = {} } = {}) {
  const op = context.op === "create" ? "create" : "update";
  const config = context.config || mergedConfigFor(model);
  const Model = context.Model;
  const none = (reason) => ({ allowed: false, reason, fields: [], locked: {}, clearWhenBlank: {}, note: "" });

  if (!Model?.schema) return none("unknown model");
  if (Array.isArray(config.deny) && config.deny.includes(OPS[op])) return none(`${op} is turned off for this model`);
  if (!user) return none("not signed in");

  const path = context.path || context.req?.path || "/";
  const canUse = context.canUse || routeAccess;
  if (!(await canUse(user, model, op, path))) return none(`no permission to ${op} ${model}`);

  const { fields: described } = fieldModel(Model, config);
  const readOnly = config.readOnly || [];
  const bodyDeny = config.bodyDeny || [];
  const formHide = op === "create" && typeof config.formHideFields === "function"
    ? config.formHideFields(context.req) || []
    : [];
  const locks = op === "update" ? await recordLocksFor(config, item, context.req) : { fields: [], note: "" };
  const inSection = Array.isArray(section) ? section : null;

  const fields = [];
  const locked = {};
  for (const [key, d] of Object.entries(described)) {
    let why = null;
    if (d.system) why = "system";
    // Hidden exactly as the form hides it (the field itself, not the fields
    // under it), so whatever the form shows as editable can be saved.
    else if (d.hidden) why = "hidden";
    else if (d.isMap) why = "map";
    else if (d.isSubdoc) why = "subdoc";
    else if (coveredBy(key, readOnly)) why = "readOnly";
    else if (coveredBy(key, bodyDeny)) why = "bodyDeny";
    else if (coveredBy(key, formHide)) why = "formHide";
    else if (coveredBy(key, locks.fields)) why = "recordLock";
    else if (inSection && !coveredBy(key, inSection)) why = "section";
    if (why) locked[key] = why;
    else fields.push(key);
  }

  const clearWhenBlank = {};
  for (const [key, empty] of Object.entries(config.clearWhenBlank || {})) {
    if (fields.includes(key)) clearWhenBlank[key] = empty;
  }

  return { allowed: true, reason: "", fields, locked, clearWhenBlank, note: locks.note };
}

const isPlainObject = (v) =>
  v != null && typeof v === "object" && !Array.isArray(v) && !(v instanceof Date) && !v._bsontype;

/**
 * Keep only the writable paths of a posted body (pure). Accepts nested objects
 * (bracket-notation form names) and flat dot-path keys. Returns a new object;
 * also returns the keys it dropped, for logging.
 */
export function filterBody(body, writable) {
  const allowed = new Set(writable || []);
  const allowedList = [...allowed];
  const dropped = [];
  const walk = (obj, prefix) => {
    const out = {};
    for (const [k, v] of Object.entries(obj || {})) {
      const key = prefix ? `${prefix}.${k}` : k;
      if (allowed.has(key)) { out[k] = v; continue; }
      if (isPlainObject(v) && allowedList.some((a) => a.startsWith(`${key}.`))) {
        const inner = walk(v, key);
        if (Object.keys(inner).length) out[k] = inner;
        continue;
      }
      dropped.push(key);
    }
    return out;
  };
  const kept = isPlainObject(body) ? walk(body, "") : {};
  return { body: kept, dropped };
}

/** The value at a dot path of a plain object or document. */
function valueAt(obj, key) {
  if (!obj) return undefined;
  if (typeof obj.get === "function" && typeof obj.toObject === "function") return obj.get(key);
  return key.split(".").reduce((o, k) => (o != null ? o[k] : undefined), obj);
}

const comparable = (v) => {
  if (v == null || v === "") return null;
  if (v instanceof Date) return v.toISOString();
  if (Array.isArray(v)) return JSON.stringify(v.map(comparable));
  if (typeof v === "object" && typeof v.toHexString === "function") return v.toHexString();
  if (typeof v === "object") return JSON.stringify(v);
  return String(v);
};

/**
 * The writable fields whose stored value differs between two versions of a
 * record (what an afterUpdate hook, the audit trail or undo cares about).
 */
export function changedFields(previous, updated, fields) {
  return (fields || []).filter((k) => comparable(valueAt(previous, k)) !== comparable(valueAt(updated, k)));
}

export default { writableFields, filterBody, changedFields, coveredBy, recordLocksFor };
