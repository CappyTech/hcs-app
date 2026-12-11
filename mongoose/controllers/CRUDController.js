import { listPathFor } from '../services/listPathService.js';
import path from 'path';
import mdb from '../services/mongooseDatabaseService.js';
import logger from '../../services/loggerService.js';
import listControllerConfig from '../config/listControllerConfig.js';
import CRUDControllerConfig from '../config/CRUDControllerConfig.js';
import { scopeQuery, matchesFilter, privateTaskHidden } from '../../services/dataScopingService.js';
import rbac from '../config/rolePermissionsConfig.js';
import bulkDelete from '../services/bulkDeleteService.js';
import { SYSTEM_FIELDS, formSchema, mergedConfigFor } from '../services/fieldModelService.js';
import { PAGE_VIEW, usesRecordPage, recordPageLocals, archiveStateOf } from '../services/recordPageService.js';
import { writableFields, filterBody, changedFields, recordLocksFor } from '../services/writeCheckService.js';
import { pageSections } from '../services/sectionService.js';
import { recordSensitiveRead } from '../services/auditPlugin.js';
import archive, { archiveRecord, restoreRecord, archiveRecords, restoreRecords, withArchived as withArchivedQuery } from '../services/archiveService.js';
import { linkTo, naturalKeyFor } from '../../services/linkService.js';
import { afterCreatePath } from '../services/hrPersonService.js';
import { naturalFilter } from '../services/slugService.js';
import { castCustomValues } from '../services/companyConfigLayer.js';

// A read address holds a uuid; anything else may be a synced record's
// natural key or its _id (findForRead).
const READ_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** { 'customDetails.gateCode': 'text', … } for a form schema (the company's own details). */
export const customTypesOf = (schema = {}) => Object.fromEntries(
  Object.entries(schema).filter(([, d]) => d?.custom).map(([k, d]) => [k, d.customType]),
);

// Records are loaded as internal (not logged as reads by the audit plugin):
// a refused read isn't a read, and an edit loads the record several times.
// The read is logged once, after the access checks (recordSensitiveRead).
const AUDIT_INTERNAL = { _auditInternal: true };
const denyGuard = (config, op) =>
  Array.isArray(config.deny) && config.deny.includes(op);
const crudController = {};
const capitalize = (str) => str.charAt(0).toUpperCase() + str.slice(1);
import mongoose from 'mongoose';
import e from 'express';
import holidayAccrualService from '../services/holidayAccrualService.js';
import __fs from 'fs';
import sanitize from 'sanitize-filename';
import fileStorage from '../../services/fileStorage.js';
import { fileURLToPath } from 'node:url';
import { dirname as _esmDirname } from 'node:path';
const __filename = fileURLToPath(import.meta.url);
const __dirname = _esmDirname(__filename);

/**
 * Sync parent vehicle record when a sub-model (fuel log, mileage log, service) is created/updated.
 * Updates currentMileage, lastMileageUpdate, lastServiceDate, nextServiceDueDate, etc.
 */
async function syncVehicleFromSubModel(modelName, doc) {
  const vehicleSubModels = [
    "vehicleFuelLog",
    "vehicleMileageLog",
    "vehicleService",
  ];
  if (!vehicleSubModels.includes(modelName) || !doc.vehicleId) return;
  if (!mdb.INTERNAL?.vehicle) return;

  try {
    const updates = {};

    if (modelName === "vehicleFuelLog" && doc.mileageAtFillUp) {
      // Update current mileage if this fill-up reading is higher
      const vehicle = await mdb.INTERNAL.vehicle
        .findById(doc.vehicleId)
        .select("currentMileage")
        .lean();
      if (!vehicle) return;
      if (
        !vehicle.currentMileage ||
        doc.mileageAtFillUp > vehicle.currentMileage
      ) {
        updates.currentMileage = doc.mileageAtFillUp;
        updates.lastMileageUpdate = new Date();
      }
    }

    if (modelName === "vehicleMileageLog" && doc.endMileage) {
      const vehicle = await mdb.INTERNAL.vehicle
        .findById(doc.vehicleId)
        .select("currentMileage")
        .lean();
      if (!vehicle) return;
      if (!vehicle.currentMileage || doc.endMileage > vehicle.currentMileage) {
        updates.currentMileage = doc.endMileage;
        updates.lastMileageUpdate = new Date();
      }
    }

    if (modelName === "vehicleService" && doc.status === "Completed") {
      updates.lastServiceDate = doc.date;
      if (doc.mileageAtService) {
        updates.lastServiceMileage = doc.mileageAtService;

        const vehicle = await mdb.INTERNAL.vehicle
          .findById(doc.vehicleId)
          .select("currentMileage")
          .lean();
        if (
          vehicle &&
          (!vehicle.currentMileage ||
            doc.mileageAtService > vehicle.currentMileage)
        ) {
          updates.currentMileage = doc.mileageAtService;
          updates.lastMileageUpdate = new Date();
        }
      }
      if (doc.nextServiceDueDate)
        updates.nextServiceDueDate = doc.nextServiceDueDate;
      if (doc.nextServiceDueMileage)
        updates.nextServiceDueMileage = doc.nextServiceDueMileage;
    }

    if (Object.keys(updates).length > 0) {
      await mdb.INTERNAL.vehicle.findByIdAndUpdate(doc.vehicleId, updates);
      logger.info(
        `🔧 Synced vehicle ${doc.vehicleId} from ${modelName}: ${Object.keys(updates).join(", ")}`,
      );
    }
  } catch (err) {
    logger.warn(`Failed to sync vehicle from ${modelName}: ${err.message}`);
  }
}

// Merge list and CRUD configs
const getMergedConfig = mergedConfigFor;

// Fields the app and sync services own on every model (fieldModelService).
export { SYSTEM_FIELDS };

// Every field a generic create/update drops by config alone. The handlers ask
// writeCheckService.writableFields, which applies these and the per-user and
// per-record rules; kept for callers and tests that list the static locks.
export const lockedFields = (config = {}) => [
  ...SYSTEM_FIELDS,
  ...(config.readOnly || []),
  ...(config.hideFields || []),
];

// Remove dot-path keys (e.g. "contract.termsType") from a parsed form body,
// which may hold them flat or nested from bracket-notation field names.
export function stripFields(body, fields) {
  if (!body || typeof body !== "object") return body;
  for (const f of fields) {
    if (f.endsWith(".$*")) continue;
    delete body[f];
    const parts = f.split(".");
    if (parts.length < 2) continue;
    let node = body;
    for (const part of parts.slice(0, -1)) {
      node = node?.[part];
      if (!node || typeof node !== "object") break;
    }
    if (node && typeof node === "object") delete node[parts[parts.length - 1]];
  }
  return body;
}

// The schema the generic forms render, from the cached field model.
const extractSchema = (model, config = {}) => formSchema(model, config);

// Fields locked on one particular record (config.recordLocks(item, req) →
// { fields, note }), e.g. an employee's pay rates while they come from
// Staffology. Best effort: a failing check locks nothing.
export { recordLocksFor };

// Show a record's locked fields read-only, labelled with the lock's note (pure).
export function applyRecordLocks(schema, locks) {
  for (const f of locks?.fields || []) {
    if (!schema[f]) continue;
    schema[f] = {
      ...schema[f],
      readOnly: true,
      label: locks.note ? `${schema[f].label} (${locks.note})` : schema[f].label,
    };
  }
  return schema;
}

// Fields this user should not see on a create form (config.formHideFields(req)
// → field names), e.g. an employee's own holiday request, where the server sets
// who it is for and its status. Pure apart from the config call; hiding a field
// also keeps its reference list (a picker of other people) off the page.
export function applyFormHide(schema, config, req) {
  if (typeof config?.formHideFields !== "function") return schema;
  // A name hides the field and everything under it ('fitNote' → 'fitNote.status').
  for (const f of config.formHideFields(req) || []) {
    for (const k of Object.keys(schema)) if (k === f || k.startsWith(`${f}.`)) delete schema[k];
  }
  return schema;
}

// A field's choices narrowed to those that fit this record
// (config.choicesFor: { field: (item) => [values] | null }), e.g. a
// grievance's outcomes. Returns a copy: the schema is shared. Pure.
export function applyChoices(schema, config, item) {
  const hooks = config?.choicesFor;
  if (!hooks || !item) return schema;
  const out = { ...schema };
  for (const [field, fn] of Object.entries(hooks)) {
    if (!out[field]?.options || typeof fn !== 'function') continue;
    let allow = null;
    try { allow = fn(item); } catch { allow = null; }
    if (Array.isArray(allow)) out[field] = { ...out[field], options: out[field].options.filter((o) => allow.includes(o)) };
  }
  return out;
}

// Pickers for these models hide retired records unless a model's own
// referenceFilters says otherwise: leavers shouldn't be offered on new records.
export const DEFAULT_REFERENCE_FILTERS = {
  employee: { status: { $ne: "inactive" } },
};

// The ids a record already points at through `key`, so an edit form still
// shows (and keeps) a choice the picker's filter would now hide.
function keptIds(keep, key) {
  const raw = keep?.[key];
  const list = (Array.isArray(raw) ? raw : [raw])
    .map((v) => (v && typeof v === "object" && v._id ? v._id : v))
    .filter((v) => v && mongoose.isValidObjectId(v));
  return list;
}

/** The query a picker for `key` runs: its filter, plus anything `keep` already holds. */
export function referenceFilterFor(key, field, config = {}, { skipFilters = false, keep = null } = {}) {
  if (skipFilters) return {};
  const filter = config.referenceFilters?.[key] || DEFAULT_REFERENCE_FILTERS[field.ref] || {};
  if (!Object.keys(filter).length) return filter;
  const ids = keptIds(keep, key);
  return ids.length ? { $or: [filter, { _id: { $in: ids } }] } : filter;
}

// The model a field's `ref` names. extractSchema lowercases refs (they double
// as URL segments: /payrollrun/create) but models register under their own
// casing (payrollRun), so an exact lookup missed every camelCase ref and the
// form fell back to a free-text box that could only fail as "not a valid
// objectid".
export function refModelFor(ref, db = mdb) {
  if (!ref) return null;
  for (const ns of ["REST", "INTERNAL", "PAPERLESS"]) {
    const bucket = db[ns];
    if (!bucket) continue;
    if (typeof bucket[ref]?.find === "function") return bucket[ref];
    const key = Object.keys(bucket).find((k) => k.toLowerCase() === String(ref).toLowerCase());
    if (key && typeof bucket[key]?.find === "function") return bucket[key];
  }
  return typeof db[ref]?.find === "function" ? db[ref] : null;
}

const REFERENCE_SELECT =
  "uuid name Name InvoiceNumber Customer CustomerName jobRef title username Number Status status Id address city postalCode registrationNumber make model";

// Fetch reference data (for fields with .ref); also used by the section editors
// skipFilters: when true, ignore referenceFilters (used by read/delete views to resolve any referenced item)
// keep: the record being edited, whose current references stay in the pickers
export const fetchReferenceData = async (
  schema,
  config = {},
  { skipFilters = false, keep = null } = {},
) => {
  const referenceData = {};

  for (const [key, field] of Object.entries(schema)) {
    if (!field.ref) continue;
    // Look up the referenced model across all namespaces
    const refModel = refModelFor(field.ref);
    if (!refModel) continue;
    const filter = referenceFilterFor(key, field, config, { skipFilters, keep });
    // Read pages (skipFilters) label every reference, archived ones too.
    const refQuery = refModel.find(filter);
    referenceData[key] = await (skipFilters ? withArchivedQuery(refQuery) : refQuery)
      .select(REFERENCE_SELECT)
      .lean();
    // A picker leaves archived records out, but the record being edited keeps
    // what it already points at, or saving the form would clear it.
    const kept = keptIds(keep, key);
    if (!skipFilters && kept.length) {
      const have = new Set(referenceData[key].map((r) => String(r._id)));
      const missing = kept.filter((id) => !have.has(String(id)));
      if (missing.length) {
        const extra = await refModel.find({ _id: { $in: missing } }).select(REFERENCE_SELECT).lean();
        referenceData[key] = referenceData[key].concat(extra);
      }
    }
  }

  return referenceData;
};

/** Form-level checks: xorGroups, plus any cross-field rule the model's config has. */
export function formErrors(config, body) {
  return [
    ...(config?.xorGroups ? validateXorGroups(body, config.xorGroups) : []),
    ...(typeof config?.crossValidate === "function" ? config.crossValidate(body) || [] : []),
  ];
}

/**
 * Blank form fields are dropped so an update doesn't overwrite what it didn't
 * mean to, which also means they can never be emptied. config.clearWhenBlank
 * ({ field: emptyValue }) names the fields a blank should really clear.
 * Unticking every box in a multi-picker posts nothing at all, so absent counts.
 */
export function applyClearWhenBlank(cleaned, config) {
  for (const [field, empty] of Object.entries(config?.clearWhenBlank || {})) {
    if (!(field in cleaned) || cleaned[field] === undefined) cleaned[field] = empty;
  }
  return cleaned;
}

/**
 * Turn a Mongoose ValidationError (or a top-level CastError) into messages a
 * person can act on, keyed by field path so the form can show each one beside
 * its field (WCAG 3.3.1 / 3.3.3). `errors` keeps the flat list for the summary.
 */
export function describeValidationError(err, schema = {}) {
  const fieldErrors = {};
  // A unique index refused the value (E11000): name the field and say it's taken.
  if (err?.code === 11000) {
    const paths = Object.keys(err.keyValue || err.keyPattern || {});
    for (const p of paths.length ? paths : ['_record']) {
      const rawLabel = schema?.[p]?.label || p;
      const label = String(rawLabel).includes('.') ? String(rawLabel).split('.').pop().trim() : String(rawLabel);
      fieldErrors[p] = p === '_record'
        ? 'A record with these details already exists.'
        : `${label} is already used by another record. Use a different value.`;
    }
    return { errors: Object.values(fieldErrors), fieldErrors };
  }
  const entries = err?.name === 'CastError' && err.path
    ? [[err.path, err]]
    : Object.entries(err?.errors || {});
  for (const [p, e] of entries) {
    // An item of a list fails as "pinned.0": name the list, not "0".
    const basePath = String(p).replace(/\.\d+(?=\.|$)/g, '');
    const rawLabel = schema?.[p]?.label || schema?.[basePath]?.label || basePath;
    const label = String(rawLabel).includes('.') ? String(rawLabel).split('.').pop().trim() : String(rawLabel);
    const itemIndex = basePath !== p ? String(p).match(/\.(\d+)$/)?.[1] : null;
    let msg;
    if (e?.kind === 'required') msg = `${label} is required.`;
    else if (e?.name === 'CastError') msg = `${label} isn't a valid ${String(e.kind || 'value').toLowerCase()}. Check the format and try again.`;
    else if (e?.kind === 'enum') msg = `${label} must be one of the listed options.`;
    else if (e?.kind === 'min' || e?.kind === 'max') msg = `${label}: ${String(e.message).replace(/^Path `[^`]+` \(([^)]*)\) is /, 'the value $1 is ')}`;
    else {
      msg = String(e?.message || 'Invalid value.').replace(/^Path `[^`]+`/, label);
      // Mongoose fills {PATH} for a list item with "pinned.0" or the bare index ("0 is invalid")
      if (itemIndex != null) {
        for (const lead of [String(p), itemIndex]) {
          if (msg.startsWith(`${lead} `)) { msg = `${label}${msg.slice(lead.length)}`; break; }
        }
      }
    }
    // Keyed by the field the form renders, so the message sits beside the list
    const prev = fieldErrors[basePath];
    fieldErrors[basePath] = prev && prev !== msg ? `${prev} ${msg}` : msg;
  }
  return { errors: Object.values(fieldErrors), fieldErrors };
}

/**
 * One record's name for page titles (WCAG 2.4.2): list configs are titled in the
 * plural ("Employees", "Holiday Requests"), which read wrongly on a single
 * record's create, update, read or delete page.
 */
export function singularTitle(title) {
  const t = String(title || '').trim();
  // An acronym in capitals (RAMS, CDM) is already the name of one thing.
  if (/^[A-Z]{2,}$/.test(t)) return t;
  if (/ies$/i.test(t)) return t.replace(/ies$/i, 'y');
  if (/(ss|us|is)$/i.test(t)) return t;
  if (/(ches|shes|xes|sses)$/i.test(t)) return t.replace(/es$/i, '');
  return t.replace(/s$/i, '');
}

// "AccidentReport" → "Accident Report" for models with no configured title.
export const humanName = (name) => String(name || "").replace(/([a-z0-9])([A-Z])/g, "$1 $2");

/**
 * Validate a document before saving it from a generic form. Many models refuse
 * a record in a pre('validate') hook with next(new Error('…')), which reached
 * the form as a 500 page. Anything validate() throws that isn't already a
 * ValidationError came from such a rule, so it is re-thrown as one: the form is
 * shown again with the rule's own message.
 */
export async function validateForForm(doc) {
  try {
    await doc.validate();
  } catch (err) {
    if (err?.name === 'ValidationError' || err?.name === 'CastError') throw err;
    // A database or network failure inside a hook isn't a rule: let the error
    // handler answer it (503 for transient infrastructure errors).
    if (/Mongo|Network|Timeout/i.test(String(err?.name || ''))) throw err;
    const formErr = new Error(err?.message || 'This record could not be saved.');
    formErr.name = 'ValidationError';
    formErr.errors = { _form: { message: formErr.message } };
    throw formErr;
  }
}

// Say (at debug level) which posted fields the write check dropped, so a
// form that loses a value can be traced.
function logDropped(modelName, op, dropped) {
  const real = (dropped || []).filter((k) => k !== "_csrf" && k !== "_method");
  if (real.length) logger.debug(`[CRUDController] ${op} ${modelName}: not writable here: ${real.join(", ")}`);
}

const isValidationError = (err) =>
  err?.name === 'ValidationError' ||
  (err?.name === 'CastError' && !!err.path) ||
  err?.code === 11000;

function validateXorGroups(data, xorGroups) {
  const errors = [];

  xorGroups.forEach((group) => {
    const filled = group.filter((field) => {
      const val = data[field];
      return (
        val !== undefined &&
        val !== null &&
        val !== "" &&
        !(Array.isArray(val) && val.length === 0)
      );
    });

    if (filled.length > 1) {
      errors.push(
        `Only one of [${group.join(", ")}] can be filled. Currently filled: ${filled.join(", ")}`,
      );
    }
  });

  return errors;
}

// Recursively clean nested objects from form body (bracket-notation parsed by qs)
// For create: convert empty strings to undefined so Mongoose defaults apply
function cleanBodyForCreate(obj) {
  if (typeof obj !== "object" || obj === null || Array.isArray(obj)) return obj;
  const result = {};
  for (const [key, val] of Object.entries(obj)) {
    if (typeof val === "object" && val !== null && !Array.isArray(val)) {
      result[key] = cleanBodyForCreate(val);
    } else {
      result[key] = val === "" ? undefined : val;
    }
  }
  return result;
}

/**
 * A plain list of strings (no ref, no fixed choices) is edited as one text
 * box: "a, b" or one per line. Split it into the array Mongoose expects —
 * otherwise "a, b" was saved as the single entry "a, b". Top-level keys only.
 */
export function splitListFields(Model, data) {
  if (!data || typeof data !== "object") return data;
  for (const [key, val] of Object.entries(data)) {
    // Tick boxes for fixed choices send an empty marker first, so unticking
    // them all still sends the field (as no choices) instead of nothing,
    // which an update read as "leave it as it was".
    if (Array.isArray(val) && val.includes("")) {
      const p = Model?.schema?.path?.(key);
      if (p?.instance === "Array" && p.embeddedSchemaType?.enumValues?.length) data[key] = val.filter((v) => v !== "");
      continue;
    }
    if (typeof val !== "string") continue;
    const p = Model?.schema?.path?.(key);
    if (!p || p.instance !== "Array" || p.$isMongooseDocumentArray) continue;
    const caster = p.embeddedSchemaType;
    if (!caster || caster.instance !== "String" || caster.options?.ref || caster.enumValues?.length) continue;
    data[key] = val.split(/[,\n]/).map((v) => v.trim()).filter(Boolean);
  }
  return data;
}

/**
 * A yes/no tick box on the generic form sends a hidden "false" and, when
 * ticked, "true" after it, so an unticked box still says "no" (a bare
 * checkbox sends nothing, which an update read as "leave it as it was").
 * A ticked box therefore arrives as ["false", "true"]: keep the last value.
 */
export function collapseTickBoxes(Model, data) {
  if (!data || typeof data !== "object" || !Model?.schema?.eachPath) return data;
  Model.schema.eachPath((dotPath, schemaType) => {
    if (schemaType.instance !== "Boolean") return;
    const parts = dotPath.split(".");
    const leaf = parts.pop();
    let holder = data;
    for (const part of parts) {
      holder = holder?.[part];
      if (!holder || typeof holder !== "object" || Array.isArray(holder)) return;
    }
    if (Array.isArray(holder[leaf]) && holder[leaf].length) holder[leaf] = holder[leaf][holder[leaf].length - 1];
  });
  return data;
}

/** The create page's title: the model's own action wording, else "Create <one record>". */
export function createTitle(config = {}, baseName = "") {
  return config.createTitle || `Create ${singularTitle(config.title || humanName(baseName))}`;
}

// For update: remove empty strings entirely so unchanged fields are not overwritten
function cleanBodyForUpdate(obj) {
  if (typeof obj !== "object" || obj === null || Array.isArray(obj)) return obj;
  const result = {};
  for (const [key, val] of Object.entries(obj)) {
    if (typeof val === "object" && val !== null && !Array.isArray(val)) {
      const nested = cleanBodyForUpdate(val);
      if (Object.keys(nested).length > 0) result[key] = nested;
    } else if (val !== "") {
      result[key] = val;
    }
  }
  return result;
}

/**
 * Turn a posted update body into what the save writes: blank fields dropped,
 * plain lists split, only the writable paths kept (access from writableFields),
 * a reference posted as a uuid swapped for its _id, and clear-when-blank applied
 * to the writable fields. Shared by the full update form and the section editors.
 */
export async function prepareUpdateBody(Model, schema, body, access, modelName = "") {
  const { body: preClean, dropped } = filterBody(
    splitListFields(Model, collapseTickBoxes(Model, cleanBodyForUpdate({ ...(body || {}) }))),
    access.fields,
  );
  logDropped(modelName, "update", dropped);
  const cleaned = {};
  for (const [key, val] of Object.entries(preClean)) {
    // Nested objects (e.g., site, holidayPolicy) pass through directly
    if (typeof val === "object" && val !== null && !Array.isArray(val)) {
      cleaned[key] = val;
      continue;
    }
    // A reference posted as a uuid rather than an ObjectId: look it up
    const refModel = refModelFor(schema[key]?.ref);
    if (refModel && schema[key]?.ref && typeof val === "string" && !mongoose.Types.ObjectId.isValid(val)) {
      const candidate = await refModel.findOne({ uuid: val }).select("_id").lean();
      if (candidate) {
        cleaned[key] = candidate._id;
        continue;
      }
    }
    cleaned[key] = val;
  }
  // The company's own details: typed values, one dot path each (before the
  // blank-clearing below, which names them by dot path)
  castCustomValues(cleaned, customTypesOf(schema), { flat: true });
  // Blank clears only the fields this save may write
  applyClearWhenBlank(cleaned, { clearWhenBlank: access.clearWhenBlank });
  return cleaned;
}

/**
 * What runs after any generic update is saved: attendance holiday accruals,
 * the parent vehicle of a log, and the model's own afterUpdate hook (told which
 * of `fields` changed). The hook is non-fatal: the record is already saved.
 */
export async function afterUpdateHooks(modelName, config, { previous, updated, req, fields }) {
  if (!updated) return;
  if (modelName === "attendance") await holidayAccrualService.updateAccrualFromAttendance(updated);
  await syncVehicleFromSubModel(modelName, updated);
  if (typeof config?.afterUpdate === "function") {
    try {
      const changed = changedFields(previous, updated, fields);
      await config.afterUpdate(updated, req, { previous, changed });
    } catch (hookErr) {
      logger.error(`[CRUDController] afterUpdate hook failed for ${modelName}: ${hookErr.message}`);
    }
  }
}

export { isValidationError, logDropped };

// Register handlers for both REST and INTERNAL namespaces.
//
// The models only appear on `mdb` once mdb.connect() has run, but this module
// can be imported earlier: anything that statically imports CRUDRoutes.js
// (e.g. indexController for canUseAction) loads it during app.js's top-level
// imports. Building the handlers only at import time then made none, and every
// /<model>/read|update|delete page fell through to the generic 404 (6.166.9).
// So this runs at import (for callers that set up mdb first, like the tests)
// and again from CRUDRoutes until both namespaces are loaded. Each model is
// registered once.
const registeredModels = new Set();

export function registerModelHandlers() {
for (const namespace of ["REST", "INTERNAL"]) {
  if (!mdb[namespace]) continue;
  for (const modelName of Object.keys(mdb[namespace])) {
    const model = mdb[namespace][modelName];
    if (typeof model?.find !== "function") continue;
    const registeredKey = `${namespace}.${modelName}`;
    if (registeredModels.has(registeredKey)) continue;
    registeredModels.add(registeredKey);

    const Model = model;
    const baseName = capitalize(modelName);
    // Which handlers exist is decided once, from the code config; what they
    // show is read per request (mergedConfigFor), so a company's Customise
    // mode changes apply at once, with no restart.
    const baseConfig = getMergedConfig(modelName);

    const archivable = archive.isArchivable(namespace, modelName, Model, baseConfig);
    // What the read page needs to draw Archive / Restore / Delete permanently.
    const archiveStateFor = (req, item, canDelete) =>
      archivable ? archiveStateOf({ req, model: modelName, Model, config: baseConfig, item, canDelete }) : null;

    // The record a read address names: by uuid, else (a synced record whose
    // uuid isn't usable; the app never rewrites those) by its natural key
    // such as a supplier's Code, else by _id.
    const findForRead = async (ref) => {
      const item = await Model.findOne({ uuid: ref }).setOptions(AUDIT_INTERNAL).lean();
      if (item || READ_UUID.test(String(ref))) return item;
      const natural = naturalFilter(Model, naturalKeyFor(modelName), ref);
      if (natural) {
        const byKey = await Model.findOne(natural).setOptions(AUDIT_INTERNAL).lean();
        if (byKey) return byKey;
      }
      return /^[0-9a-f]{24}$/i.test(String(ref)) ? Model.findOne({ _id: ref }).setOptions(AUDIT_INTERNAL).lean() : null;
    };

    if (!denyGuard(baseConfig, "r")) {
      // READ
      crudController[`read${baseName}`] = async (req, res, next) => {
        const config = getMergedConfig(modelName);
        // Customise mode can work on this page (the bar and the in-page editor)
        res.locals.customiseModel = modelName;
        try {
          if (modelName === "task" && await privateTaskHidden(req, Model, req.params.uuid)) return res.status(403).render(path.join("tailwindcss", "error"), { title: '403 - Forbidden', error: { title: '403 - Forbidden', message: 'You do not have permission to view this record.' } });
          let item = await findForRead(req.params.uuid);
          if (!item)
            return res.status(404).render(path.join("tailwindcss", "error"), { title: '404 - Not Found', error: { title: '404 - Not Found', message: `${baseName} not found.` } });
          // A model whose stored values need reading first (a project's
          // numeric Status → its words) shapes the record for the page, as
          // its list does. A copy: nothing is written.
          if (typeof config.displayRow === "function") item = config.displayRow(item);

          // ── Ownership check: non-admin own-only roles must own this record ──
          if (req.user && req.user.role !== "admin") {
            const customPerms = req.user?.customPermissions || {};
            const { allowed, ownOnly } = rbac.canAccess(
              rbac.rolesOf(req.user),
              modelName,
              "r",
              customPerms,
            );
            if (ownOnly) {
              const filter = await scopeQuery(req, modelName, "r");
              if (!filter)
                return res.status(403).render(path.join("tailwindcss", "error"), { title: '403 - Forbidden', error: { title: '403 - Forbidden', message: 'You do not have permission to view this record.' } });
              // Verify the fetched item matches the scope filter (own records
              // and/or the user's sites; may use $in and $or)
              if (!matchesFilter(item, filter))
                return res.status(403).render(path.join("tailwindcss", "error"), { title: '403 - Forbidden', error: { title: '403 - Forbidden', message: 'You do not have permission to view this record.' } });
            }
          }

          await recordSensitiveRead(modelName, item);

          // Flatten nested data objects (e.g., when hcs-sync stores { number, data: {...}, syncedAt })
          if (config.flattenField) {
            const nested = item[config.flattenField];
            if (
              nested &&
              typeof nested === "object" &&
              !Array.isArray(nested)
            ) {
              const { [config.flattenField]: _, ...rest } = item;
              item = { ...rest, ...nested };
            }
          }

          const schema = extractSchema(Model, config);
          const referenceData = await fetchReferenceData(schema, config, {
            skipFilters: true,
          });

          // If reading a REST supplier, include their related purchases
          if (modelName === "supplier" && mdb.REST?.purchase) {
            try {
              const listCfg = listControllerConfig["purchase"] || {};
              const pFlatten = listCfg.flattenField || null;
              const filterKey = pFlatten
                ? `${pFlatten}.SupplierId`
                : "SupplierId";
              // By Id or by Code: KashFlow stopped sending SupplierId on
              // purchases in 2026, so newer ones carry only the code.
              const filter = pFlatten || !item.Code
                ? { [filterKey]: item.Id }
                : { $or: [{ SupplierId: item.Id }, { SupplierCode: item.Code }] };

              // Optional filters from query string
              // ?status=Paid|Unpaid|All
              if (
                req.query.status &&
                req.query.status.toLowerCase() !== "all"
              ) {
                const statusKey = pFlatten ? `${pFlatten}.Status` : "Status";
                filter[statusKey] = req.query.status;
              }
              // Date range on IssuedDate: ?from=YYYY-MM-DD&to=YYYY-MM-DD
              if (req.query.from || req.query.to) {
                const dateKey = pFlatten
                  ? `${pFlatten}.IssuedDate`
                  : "IssuedDate";
                filter[dateKey] = {};
                if (req.query.from)
                  filter[dateKey].$gte = new Date(req.query.from);
                if (req.query.to) filter[dateKey].$lte = new Date(req.query.to);
              }

              // Sorting: allow query override, else use list config, fallback IssuedDate desc
              const rawSortField =
                req.query.sort || listCfg.sortField || "IssuedDate";
              const sortOrder =
                (req.query.order
                  ? Number(req.query.order)
                  : typeof listCfg.sortOrder === "number"
                    ? listCfg.sortOrder
                    : -1) || -1;
              const sortSpec = { [rawSortField]: sortOrder };

              let query;
              if (pFlatten) {
                // When data is nested, skip .select() since fields live inside the subdocument
                query = mdb.REST.purchase.find(filter).sort(sortSpec);
              } else {
                // Projection based on list config fieldOrder, honoring hideFields, plus extras needed by read/CIS
                const extraFields = [
                  "uuid",
                  "SupplierReference",
                  "IssuedDate",
                  "PaidDate",
                  "PaymentLines",
                  "TaxYear",
                  "TaxMonth",
                ];
                const baseFields = Array.from(
                  new Set([
                    ...(Array.isArray(listCfg.fieldOrder)
                      ? listCfg.fieldOrder
                      : []),
                    ...extraFields,
                  ]),
                );

                const hideSet = new Set(
                  Array.isArray(listCfg.hideFields) ? listCfg.hideFields : [],
                );
                const filteredFields = baseFields.filter(
                  (f) => !hideSet.has(f) || extraFields.includes(f),
                );

                const selectParts = [...filteredFields];
                if (hideSet.has("_id")) selectParts.push("-_id");
                const selectProjection = selectParts.join(" ");
                query = mdb.REST.purchase
                  .find(filter)
                  .select(selectProjection)
                  .sort(sortSpec);
              }

              // Optional limit/page
              if (req.query.limit) {
                query.limit(Math.max(1, Number(req.query.limit)));
              }
              if (req.query.page && req.query.limit) {
                const page = Math.max(1, Number(req.query.page));
                const limit = Math.max(1, Number(req.query.limit));
                query.skip((page - 1) * limit);
              }

              let purchases = await query.lean();

              // Flatten nested data if purchases use the hcs-sync format
              if (pFlatten) {
                purchases = purchases.map((p) => {
                  const nested = p[pFlatten];
                  if (
                    nested &&
                    typeof nested === "object" &&
                    !Array.isArray(nested)
                  ) {
                    const { [pFlatten]: _, ...rest } = p;
                    return { ...rest, ...nested };
                  }
                  return p;
                });
              }

              item.purchases = purchases;
            } catch (e) {
              logger.warn(
                `Failed to fetch purchases for supplier ${item.Id}: ${e.message}`,
              );
              item.purchases = [];
            }
          }

          // 🔽 Inject related records for vehicle read view
          if (modelName === "vehicle" && mdb.INTERNAL) {
            try {
              const vehicleObjId = item._id;
              if (mdb.INTERNAL.vehicleFuelLog) {
                item.fuelLogs = await mdb.INTERNAL.vehicleFuelLog
                  .find({ vehicleId: vehicleObjId })
                  .sort({ date: -1 })
                  .limit(50)
                  .lean();
              }
              if (mdb.INTERNAL.vehicleMileageLog) {
                item.mileageLogs = await mdb.INTERNAL.vehicleMileageLog
                  .find({ vehicleId: vehicleObjId })
                  .sort({ date: -1 })
                  .limit(50)
                  .lean();
              }
              if (mdb.INTERNAL.vehicleService) {
                item.serviceHistory = await mdb.INTERNAL.vehicleService
                  .find({ vehicleId: vehicleObjId })
                  .sort({ date: -1 })
                  .limit(50)
                  .lean();
              }
            } catch (e) {
              logger.warn(
                `Failed to fetch related records for vehicle ${item.uuid}: ${e.message}`,
              );
              item.fuelLogs = [];
              item.mileageLogs = [];
              item.serviceHistory = [];
            }
          }

          // 🔽 Inject documents if the model config says it handles them.
          // They live in the file store (services/fileStorage.js), where the
          // upload route puts them, not under public/. A record with nothing
          // uploaded has no folder yet: that is normal, not worth a warning.
          if (config.handlesDocuments) {
            const fs = __fs.promises;
            const dirName = sanitize(String(item.uuid || ""));
            try {
              const allFiles = dirName ? await fs.readdir(fileStorage.getRecordDir(modelName, dirName)) : [];
              item.documents = allFiles
                .filter((name) => !name.startsWith("."))
                .map((name) => ({
                  name,
                  url: `/${modelName}/${encodeURIComponent(item.uuid)}/view/${encodeURIComponent(name)}`,
                }));
            } catch (err) {
              if (err.code !== "ENOENT") logger.warn(`[CRUDController] Could not list documents for ${modelName}/${dirName}: ${err.message}`);
              item.documents = [];
            }
          }

          // Determine if current user can update/delete this model
          const _cp = req.user?.customPermissions || {};
          const canUpdate =
            req.user?.role === "admin" ||
            rbac.canAccess(rbac.rolesOf(req.user), modelName, "u", _cp).allowed;
          const canDelete =
            req.user?.role === "admin" ||
            rbac.canAccess(rbac.rolesOf(req.user), modelName, "d", _cp).allowed;

          // Archive state (archiveService): the Archive / Restore buttons and,
          // on an archived record, the "Archived · Restore" banner the layout shows.
          const archiveState = await archiveStateFor(req, item, canDelete);
          if (archiveState?.archived) res.locals.archivedRecord = archiveState;

          // A model with its own read view keeps it; every other model gets the
          // record page (recordPageService), drawn from its config.
          const viewPath = config.readView || PAGE_VIEW;
          let extraLocals = {};
          if (typeof config.readLocals === "function") {
            try {
              extraLocals = (await config.readLocals(item, req)) || {};
            } catch (e) {
              logger.warn(`readLocals for ${modelName} failed: ${e.message}`);
            }
          }

          // The record's sections (sectionService): each card's Edit button
          // and the `section(key)` helper the page draws them with.
          let sectionLocals = { pageSections: {}, section: () => null };
          try {
            sectionLocals = await pageSections({ req, model: modelName, basePath: modelName, Model, config, item });
          } catch (e) {
            logger.warn(`sections for ${modelName} failed: ${e.message}`);
          }

          let recordPage = null;
          if (usesRecordPage(config)) {
            try {
              recordPage = await recordPageLocals({
                req, model: modelName, Model, config, item, schema,
                entries: sectionLocals.pageSections,
                locals: { ...res.locals, ...extraLocals, canUpdate, canDelete },
                archive: archiveState,
                singular: singularTitle(config.title || humanName(baseName)),
              });
            } catch (e) {
              logger.error(`record page for ${modelName} failed: ${e.message}`);
              throw e;
            }
          }

          res.render(viewPath, {
            title: recordPage?.header?.title || `${singularTitle(config.title || humanName(baseName))} details`,
            recordPage,
            listPath: listPathFor(modelName),
            item,
            schema,
            basePath: modelName,
            referenceData,
            config,
            actions: config.actions || [],
            canUpdate,
            canDelete,
            archive: archiveState,
            ...sectionLocals,
            ...extraLocals,
          });
        } catch (err) {
          logger.error(`[CRUDController] Error reading ${modelName}: ${err.message}`);
          next(err);
        }
      };
    }
    if (!denyGuard(baseConfig, "c")) {
      // CREATE
      crudController[`create${baseName}`] = async (req, res, next) => {
        const config = getMergedConfig(modelName);
        if (req.method === "GET") {
          const schema = applyChoices(applyFormHide(extractSchema(Model, config), config, req), config, req.query);
          const referenceData = await fetchReferenceData(schema, config);

          let formData = { ...req.query };

          // 1. Attempt direct UUID → ObjectId mapping for any known .ref fields
          for (const key of Object.keys(formData)) {
            const refField = schema[key];
            // Try both namespaces for refField
            const refModel = refModelFor(refField?.ref);
            if (refField?.ref && refModel) {
              const candidate = await refModel
                .findOne({ uuid: formData[key] })
                .select("_id")
                .lean();

              if (candidate) {
                formData[key] = candidate._id.toString();
              }
            }
          }

          // 2. Fallback: if just ?uuid=... is passed, try matching it to employee/supplier
          if (req.query.uuid) {
            const employee = mdb.INTERNAL?.employee
              ?.findOne({ uuid: req.query.uuid })
              .select("_id")
              .lean();
            const subcontractor = mdb.REST?.supplier
              ?.findOne({ uuid: req.query.uuid })
              .select("Id Name")
              .lean();

            if (employee && !formData.employeeId) {
              formData.employeeId = (await employee)?._id?.toString();
            } else if (subcontractor && !formData.subcontractorId) {
              formData.subcontractorId = (await subcontractor)?.Id;
            }
          }

          return res.render(
            path.join("tailwindcss", "partials", "form-create"),
            {
              title: createTitle(config, baseName),
              formData,
              schema,
              referenceData,
              formAction: `/${modelName}`,
              basePath: modelName,
              config,
              errors: [], // ✅ Now safe
            },
          );
        }

        try {
          {
            const xorErrors = formErrors(config, req.body);
            if (xorErrors.length > 0) {
              const schema = applyChoices(applyFormHide(extractSchema(Model, config), config, req), config, req.body);
              const referenceData = await fetchReferenceData(schema, config);

              return res
                .status(400)
                .render(path.join("tailwindcss", "partials", "form-create"), {
                  title: createTitle(config, baseName),
                  formData: req.body,
                  schema,
                  referenceData,
                  formAction: `/${modelName}`,
                  basePath: modelName,
                  listControllerConfig: listControllerConfig[modelName] || {},
                  config,
                  errors: xorErrors, // ✅ Now safe
                });
            }
          }
          // Clean up submitted data: convert empty strings to undefined (supports nested objects)
          // Keep only what this user may write on a new record (writeCheckService):
          // system, read-only, hidden, body-denied and form-hidden fields, and
          // anything not on the model, never reach Mongoose.
          const access = await writableFields({
            user: req.user, model: modelName,
            context: { op: "create", req, Model, config },
          });
          if (!access.allowed) {
            return res.status(403).render(path.join("tailwindcss", "error"), { title: '403 - Forbidden', error: { title: '403 - Forbidden', message: 'You do not have permission to create this record.' } });
          }
          const { body: cleanedData, dropped } = filterBody(
            splitListFields(Model, collapseTickBoxes(Model, cleanBodyForCreate(req.body))),
            access.fields,
          );
          logDropped(modelName, "create", dropped);
          castCustomValues(cleanedData, customTypesOf(formSchema(Model, config)), { flat: false });

          // Allow per-model pre-processing before document creation
          if (typeof config.beforeCreate === "function") {
            await config.beforeCreate(cleanedData, req);
          }

          const doc = new Model(cleanedData);
          await validateForForm(doc);
          await doc.save();
          // Hook: update holiday accruals when creating attendance for an employee
          if (modelName === "attendance") {
            await holidayAccrualService.updateAccrualFromAttendance(doc);
          }
          // Hook: sync parent vehicle when creating sub-model records
          await syncVehicleFromSubModel(modelName, doc);
          // Generic per-model post-create hook (non-fatal: the record is saved)
          if (typeof config.afterCreate === "function") {
            try {
              await config.afterCreate(doc, req);
            } catch (hookErr) {
              logger.error(`[CRUDController] afterCreate hook failed for ${modelName}: ${hookErr.message}`);
            }
          }
          req.flash('success', `${baseName} created successfully.`);
          // A form opened from another record's page (a person's Record menu)
          // goes back there; otherwise to the list.
          res.redirect(afterCreatePath(req, listPathFor(modelName)));
        } catch (err) {
          if (isValidationError(err)) {
            const schema = applyChoices(applyFormHide(extractSchema(Model, config), config, req), config, req.body);
            const { errors, fieldErrors } = describeValidationError(err, schema);
            const referenceData = await fetchReferenceData(schema, config);
            return res.status(400).render(
              path.join('tailwindcss', 'partials', 'form-create'),
              {
                title: createTitle(config, baseName),
                formData: req.body,
                schema,
                referenceData,
                formAction: `/${modelName}`,
                basePath: modelName,
                config,
                errors,
                fieldErrors,
              },
            );
          }
          logger.error(`[CRUDController] Error creating ${modelName}: ${err.message}`);
          req.flash('error', `Failed to create ${baseName.toLowerCase()}.`);
          next(err);
        }
      };
    }
    if (!denyGuard(baseConfig, "u")) {
      // UPDATE
      crudController[`update${baseName}`] = async (req, res, next) => {
        const config = getMergedConfig(modelName);
        // Someone else's HR or health reminder: not theirs to open or change.
        if (modelName === "task" && await privateTaskHidden(req, Model, req.params.uuid)) return res.status(403).render(path.join("tailwindcss", "error"), { title: '403 - Forbidden', error: { title: '403 - Forbidden', message: 'You do not have permission to view this record.' } });
        if (req.method === "GET") {
          try {
            const item = await Model.findOne({ uuid: req.params.uuid }).setOptions(AUDIT_INTERNAL).lean();
            if (!item) return res.status(404).render(path.join("tailwindcss", "error"), { title: '404 - Not Found', error: { title: '404 - Not Found', message: `${baseName} not found.` } });
            await recordSensitiveRead(modelName, item); // the edit form shows the record

            const schema = applyChoices(applyRecordLocks(extractSchema(Model, config), await recordLocksFor(config, item, req)), config, item);
            const referenceData = await fetchReferenceData(schema, config, { keep: item });

            // Allow per-model custom update view + extra locals
            const updateViewPath =
              config.updateView ||
              path.join("tailwindcss", "partials", "form-update");
            let extraLocals = {};
            if (typeof config.updateLocals === "function") {
              try {
                extraLocals = (await config.updateLocals(item, req)) || {};
              } catch (e) {
                logger.warn(
                  `updateLocals for ${modelName} failed: ${e.message}`,
                );
              }
            }

            return res.render(updateViewPath, {
              title: `Update ${singularTitle(config.title || humanName(baseName))}`,
              formData: item,
              schema,
              referenceData,
              formAction: `/${modelName}/${item.uuid}`,
              basePath: modelName,
              listControllerConfig: listControllerConfig[modelName] || {},
              config,
              errors: [],
              ...extraLocals,
            });
          } catch (err) {
            logger.error(
              `❌ Error fetching ${modelName} for update: ${err.message}`,
            );
            return next(err);
          }
        }

        try {
          {
            const xorErrors = formErrors(config, req.body);
            if (xorErrors.length > 0) {
              const schema = extractSchema(Model, config);
              const current = await Model.findOne({ uuid: req.params.uuid }).setOptions(AUDIT_INTERNAL).lean();
              const referenceData = await fetchReferenceData(schema, config, { keep: current });

              return res
                .status(400)
                .render(path.join("tailwindcss", "partials", "form-update"), {
                  title: `Update ${singularTitle(config.title || humanName(baseName))}`,
                  formData: req.body,
                  schema,
                  referenceData,
                  formAction: `/${modelName}/${req.params.uuid}`,
                  basePath: modelName,
                  listControllerConfig: listControllerConfig[modelName] || {},
                  config,
                  errors: xorErrors, // ✅ Now safe
                });
            }
          }
          // 1) pull down your schema so you know which fields are .ref
          const schema = extractSchema(Model, config);

          // The record as stored: for its locks, and to tell afterUpdate
          // hooks what changed.
          const previous = await Model.findOne({ uuid: req.params.uuid }).setOptions(AUDIT_INTERNAL).lean();
          if (!previous) return res.status(404).render(path.join("tailwindcss", "error"), { title: '404 - Not Found', error: { title: '404 - Not Found', message: `${baseName} not found.` } });

          // 2) keep only what this user may write on this record
          // (writeCheckService): system, read-only, hidden and body-denied
          // fields (e.g. user.roles, which changes only through its own audited
          // route), fields locked on this record, and anything not on the model.
          const access = await writableFields({
            user: req.user, model: modelName, item: previous,
            context: { op: "update", req, Model, config },
          });
          if (!access.allowed) {
            return res.status(403).render(path.join("tailwindcss", "error"), { title: '403 - Forbidden', error: { title: '403 - Forbidden', message: 'You do not have permission to change this record.' } });
          }
          // 3) clean + map (supports nested objects from bracket-notation form fields)
          const cleaned = await prepareUpdateBody(Model, schema, req.body, access, modelName);

          // 4) actually update, dropping any undefined keys
          let updated;
          if (config.useSave) {
            // Use findOne + save so document middleware (pre-validate hooks) fires
            const doc = await Model.findOne({ uuid: req.params.uuid }).setOptions(AUDIT_INTERNAL);
            if (!doc) return res.status(404).render(path.join("tailwindcss", "error"), { title: '404 - Not Found', error: { title: '404 - Not Found', message: `${baseName} not found.` } });
            doc.set(cleaned);
            await validateForForm(doc);
            updated = await doc.save();
          } else {
            updated = await Model.findOneAndUpdate(
              { uuid: req.params.uuid },
              cleaned,
              { returnDocument: 'after', runValidators: true, omitUndefined: true },
            );
          }
          if (updated) await afterUpdateHooks(modelName, config, { previous, updated, req, fields: access.fields });
          req.flash('success', `${baseName} updated successfully.`);
          res.redirect(listPathFor(modelName));
        } catch (err) {
          if (isValidationError(err)) {
            // Re-show the form with what was typed and each problem beside its
            // field, rather than the error page (which loses the person's input).
            try {
              const current = await Model.findOne({ uuid: req.params.uuid }).setOptions(AUDIT_INTERNAL).lean();
              const schema = applyChoices(applyRecordLocks(extractSchema(Model, config), await recordLocksFor(config, current, req)), config, current);
              const { errors, fieldErrors } = describeValidationError(err, schema);
              const referenceData = await fetchReferenceData(schema, config, { keep: current });
              return res
                .status(400)
                .render(path.join("tailwindcss", "partials", "form-update"), {
                  title: `Update ${singularTitle(config.title || humanName(baseName))}`,
                  formData: req.body,
                  schema,
                  referenceData,
                  formAction: `/${modelName}/${req.params.uuid}`,
                  basePath: modelName,
                  listControllerConfig: listControllerConfig[modelName] || {},
                  config,
                  errors,
                  fieldErrors,
                });
            } catch (renderErr) {
              logger.error(`[CRUDController] Could not re-show ${modelName} form: ${renderErr.message}`);
            }
          }
          logger.error(`[CRUDController] Error updating ${modelName}: ${err.message}`);
          req.flash('error', `Failed to update ${baseName.toLowerCase()}.`);
          next(err);
        }
      };
    }
    // Delete and bulk delete name the thing as the code does.
    const config = baseConfig;
    if (!denyGuard(config, "d")) {
      // DELETE. On an archivable model (archiveService.isArchivable) this is
      // Archive: GET shows the record with an Archive button (or, for an admin
      // on a record that is already archived, the separate "Delete permanently"
      // page); POST archives. Only an admin may then delete an archived record
      // for good (POST with permanent=yes): erasure, kept apart and labelled.
      // Other models keep the hard delete they had.
      const forbidden = (res, message) => res.status(403).render(path.join("tailwindcss", "error"), { title: '403 - Forbidden', error: { title: '403 - Forbidden', message } });
      crudController[`delete${baseName}`] = async (req, res, next) => {
        if (modelName === "task" && await privateTaskHidden(req, Model, req.params.uuid)) return forbidden(res, 'You do not have permission to view this record.');
        if (req.method === "GET") {
          try {
            const item = await Model.findOne({ uuid: req.params.uuid }).setOptions(AUDIT_INTERNAL).lean();
            if (!item)
              return res.status(404).render(path.join("tailwindcss", "error"), { title: '404 - Not Found', error: { title: '404 - Not Found', message: `${baseName} not found.` } });
            const permanent = !archivable || Boolean(item.archivedAt);
            if (archivable && item.archivedAt && req.user?.role !== "admin") {
              req.flash('error', 'This record is already archived. Only an administrator can delete it permanently.');
              return res.redirect(linkTo(modelName, item.uuid, 'read'));
            }

            // Build schema and reference data for read-only field rendering
            const schema = extractSchema(Model, config);
            const referenceData = await fetchReferenceData(schema, config, {
              skipFilters: true,
            });
            const name = singularTitle(config.title || humanName(baseName));

            return res.render(
              path.join("tailwindcss", "partials", "form-delete"),
              {
                title: permanent ? (archivable ? `Delete ${name} permanently` : `Delete ${name}`) : `Archive ${name}`,
                mode: !archivable ? 'delete' : (permanent ? 'purge' : 'archive'),
                item,
                schema,
                referenceData,
                basePath: modelName,
                cancelUrl: archivable ? linkTo(modelName, item.uuid, 'read') : listPathFor(modelName),
                formAction: permanent ? `/${modelName}/${item.uuid}/delete` : linkTo(modelName, item.uuid, 'archive'),
                listControllerConfig: listControllerConfig[modelName] || {},
                config,
              },
            );
          } catch (err) {
            logger.error(
              `❌ Error preparing delete for ${modelName}: ${err.message}`,
            );
            return next(err);
          }
        }

        try {
          if (archivable) {
            const item = await Model.findOne({ uuid: req.params.uuid }).setOptions(AUDIT_INTERNAL).select('uuid archivedAt').lean();
            if (!item) {
              req.flash('error', `${baseName} not found.`);
              return res.redirect(listPathFor(modelName));
            }
            // Not archived yet: an old Delete form or link archives instead.
            if (!item.archivedAt) return archiveOne(req, res, next);
            if (req.user?.role !== "admin" || req.body?.permanent !== "yes") {
              return forbidden(res, 'Only an administrator can delete an archived record permanently.');
            }
            await Model.findOneAndDelete({ uuid: req.params.uuid, archivedAt: { $ne: null } });
            logger.info(`[CRUDController] Permanently deleted archived ${modelName} ${req.params.uuid} by ${req.user?.username || req.user?._id || 'unknown'}`);
            req.flash('success', `${singularTitle(config.title || humanName(baseName))} deleted permanently.`);
            return res.redirect(listPathFor(modelName));
          }
          await Model.findOneAndDelete({ uuid: req.params.uuid });
          req.flash('success', `${baseName} deleted successfully.`);
          res.redirect(listPathFor(modelName));
        } catch (err) {
          logger.error(`[CRUDController] Error deleting ${modelName}: ${err.message}`);
          req.flash('error', `Failed to delete ${baseName.toLowerCase()}.`);
          next(err);
        }
      };

      // ARCHIVE / RESTORE: POST /<model>/<uuid>/archive and …/restore, behind
      // the delete guards (CRUDRoutes). Restore also asks the write check.
      const wantsJson = (req) => /application\/json/.test(String(req.headers?.accept || ''));
      const name = () => singularTitle(config.title || humanName(baseName));
      const archiveOne = async (req, res, next) => {
        try {
          const uuid = req.params.uuid;
          if (modelName === "user" && String(req.user?.uuid) === String(uuid)) {
            if (wantsJson(req)) return res.status(400).json({ ok: false, error: 'You cannot archive your own account.' });
            req.flash('error', 'You cannot archive your own account.');
            return res.redirect(linkTo(modelName, uuid, 'read'));
          }
          const doc = await archiveRecord(Model, uuid, req.user);
          if (!doc) {
            if (wantsJson(req)) return res.status(404).json({ ok: false, error: 'Not found or already archived.' });
            req.flash('error', `This ${name().toLowerCase()} was not found or is already archived.`);
            return res.redirect(listPathFor(modelName));
          }
          logger.info(`[CRUDController] Archived ${modelName} ${uuid} by ${req.user?.username || req.user?._id || 'unknown'}`);
          const restoreUrl = linkTo(modelName, uuid, 'restore');
          if (wantsJson(req)) return res.json({ ok: true, archived: true, uuid, restoreUrl });
          req.flash('success', `${name()} archived.`);
          req.flash('undo', { url: restoreUrl, label: 'Undo' });
          return res.redirect(listPathFor(modelName));
        } catch (err) {
          logger.error(`[CRUDController] Error archiving ${modelName}: ${err.message}`);
          req.flash('error', `Failed to archive this ${name().toLowerCase()}.`);
          return next(err);
        }
      };
      if (archivable) {
        crudController[`archive${baseName}`] = archiveOne;
        crudController[`restore${baseName}`] = async (req, res, next) => {
          try {
            const uuid = req.params.uuid;
            const item = await Model.findOne({ uuid }).setOptions(AUDIT_INTERNAL).lean();
            if (!item || !item.archivedAt) {
              if (wantsJson(req)) return res.status(404).json({ ok: false, error: 'Not found or not archived.' });
              req.flash('error', `This ${name().toLowerCase()} was not found or is not archived.`);
              return res.redirect(item ? linkTo(modelName, uuid, 'read') : listPathFor(modelName));
            }
            const check = await writableFields({ user: req.user, model: modelName, item, context: { op: "update", req, Model, config } });
            if (!check.allowed) {
              if (wantsJson(req)) return res.status(403).json({ ok: false, error: check.reason });
              return forbidden(res, 'You do not have permission to restore this record.');
            }
            const doc = await restoreRecord(Model, uuid);
            if (!doc) {
              req.flash('error', `This ${name().toLowerCase()} is not archived any more.`);
              return res.redirect(linkTo(modelName, uuid, 'read'));
            }
            logger.info(`[CRUDController] Restored ${modelName} ${uuid} by ${req.user?.username || req.user?._id || 'unknown'}`);
            if (wantsJson(req)) return res.json({ ok: true, restored: true, uuid });
            req.flash('success', `${name()} restored.`);
            return res.redirect(linkTo(modelName, uuid, 'read'));
          } catch (err) {
            logger.error(`[CRUDController] Error restoring ${modelName}: ${err.message}`);
            req.flash('error', `Failed to restore this ${name().toLowerCase()}.`);
            return next(err);
          }
        };
      }
    }
    if (bulkDelete.canBulkDelete(namespace, modelName, Model, config)) {
      // BULK DELETE: POST /<model>/bulk-delete shows what was ticked and asks
      // to confirm the count; POST /<model>/bulk-delete/confirm deletes them,
      // one findOneAndDelete per record like the single delete above.
      const label = config.title || humanName(baseName);
      const actionBase = `/${(config.modelRename || modelName).toLowerCase()}/bulk-delete`;
      crudController[`bulkDelete${baseName}`] = async (req, res, next) => {
        const listPath = listPathFor(modelName);
        const verb = archivable ? 'archive' : 'delete';
        const confirming = /\/confirm\/?$/.test(req.path || "");
        const { uuids, tooMany } = bulkDelete.parseBulkUuids(req.body);
        if (!uuids.length) {
          req.flash('error', `Tick at least one record to ${verb}.`);
          return res.redirect(listPath);
        }
        if (tooMany) {
          req.flash('error', `You can ${verb} up to ${bulkDelete.BULK_DELETE_MAX} records at a time.`);
          return res.redirect(listPath);
        }
        const keep = bulkDelete.protectedUuids(modelName, req.user);
        try {
          if (!confirming) {
            const docs = await Model.find({ uuid: { $in: uuids } }).lean();
            const records = await bulkDelete.describeRecords(
              docs.filter((d) => !keep.has(d.uuid)),
              { ...(listControllerConfig[modelName] || {}), ...config },
            );
            const skippedSelf = docs.some((d) => keep.has(d.uuid));
            if (!records.length) {
              req.flash('error', skippedSelf ? `You cannot ${verb} your own account.` : 'None of the ticked records exist any more.');
              return res.redirect(listPath);
            }
            return res.render(path.join("tailwindcss", "partials", "form-bulk-delete"), {
              title: `${verb.charAt(0).toUpperCase()}${verb.slice(1)} ${records.length} ${label} record${records.length === 1 ? '' : 's'}`,
              mode: archivable ? 'archive' : 'delete',
              records,
              skippedSelf,
              missingCount: uuids.length - docs.length,
              formAction: `${actionBase}/confirm`,
              cancelUrl: listPath,
            });
          }

          // The confirmation page states a count; refuse if the posted list
          // no longer matches it (a tampered or stale form).
          if (String(req.body.count) !== String(uuids.length)) {
            req.flash('error', 'The selection changed. Nothing was deleted; please try again.');
            return res.redirect(listPath);
          }
          const toDelete = uuids.filter((u) => !keep.has(u));
          if (archivable) {
            const { archived, missing } = await archiveRecords(Model, toDelete, req.user);
            logger.info(
              `[CRUDController] Bulk archive ${modelName}: ${archived} archived, ${missing.length} not found, by ${req.user?.username || req.user?._id || 'unknown'}`,
            );
            req.flash('success', `${archived} ${label} record${archived === 1 ? '' : 's'} archived. Find them under Archived to restore.`);
            if (missing.length) {
              req.flash('error', `${missing.length} record${missing.length === 1 ? ' was' : 's were'} already archived or gone.`);
            }
            return res.redirect(listPath);
          }
          const { deleted, missing } = await bulkDelete.deleteRecords(Model, toDelete);
          logger.info(
            `[CRUDController] Bulk delete ${modelName}: ${deleted} deleted, ${missing.length} not found, by ${req.user?.username || req.user?._id || 'unknown'}`,
          );
          req.flash('success', `${deleted} ${label} record${deleted === 1 ? '' : 's'} deleted.`);
          if (missing.length) {
            req.flash('error', `${missing.length} record${missing.length === 1 ? ' was' : 's were'} already gone.`);
          }
          return res.redirect(listPath);
        } catch (err) {
          logger.error(`[CRUDController] Error bulk deleting ${modelName}: ${err.message}`);
          req.flash('error', `Failed to delete ${label.toLowerCase()} records.`);
          return next(err);
        }
      };
    }
    if (archivable && bulkDelete.canBulkDelete(namespace, modelName, Model, config)) {
      // BULK RESTORE: POST /<model>/bulk-restore from the list's Archived view.
      // Same guards as bulk archive (CRUDRoutes); each record also passes the
      // write check, like a single restore.
      crudController[`bulkRestore${baseName}`] = async (req, res, next) => {
        const label = config.title || humanName(baseName);
        const archivedList = `${listPathFor(modelName)}?archived=1`;
        const { uuids, tooMany } = bulkDelete.parseBulkUuids(req.body);
        if (!uuids.length || tooMany) {
          req.flash('error', tooMany ? `You can restore up to ${bulkDelete.BULK_DELETE_MAX} records at a time.` : 'Tick at least one record to restore.');
          return res.redirect(archivedList);
        }
        try {
          const docs = await Model.find({ uuid: { $in: uuids }, archivedAt: { $ne: null } }).setOptions(AUDIT_INTERNAL).lean();
          const allowed = [];
          for (const item of docs) {
            const check = await writableFields({ user: req.user, model: modelName, item, context: { op: "update", req, Model, config } });
            if (check.allowed) allowed.push(item.uuid);
          }
          const { restored } = await restoreRecords(Model, allowed);
          logger.info(`[CRUDController] Bulk restore ${modelName}: ${restored} restored by ${req.user?.username || req.user?._id || 'unknown'}`);
          req.flash('success', `${restored} ${label} record${restored === 1 ? '' : 's'} restored.`);
          const skipped = uuids.length - restored;
          if (skipped > 0) req.flash('error', `${skipped} record${skipped === 1 ? ' was' : 's were'} not restored (not archived, gone, or not yours to change).`);
          return res.redirect(archivedList);
        } catch (err) {
          logger.error(`[CRUDController] Error bulk restoring ${modelName}: ${err.message}`);
          req.flash('error', `Failed to restore ${label.toLowerCase()} records.`);
          return next(err);
        }
      };
    }
  }
}
}

/** True once mdb.connect() has loaded both namespaces this controller serves. */
export const modelsLoaded = () => Boolean(mdb.REST?.connection && mdb.INTERNAL?.connection);

registerModelHandlers();

export default crudController;
