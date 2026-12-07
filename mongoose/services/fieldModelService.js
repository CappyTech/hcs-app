/**
 * The field model: one cached description per model of every field a person
 * could see or edit, worked out once from the Mongoose schema and the model's
 * config (listControllerConfig + CRUDControllerConfig).
 *
 * Each field has a label, a kind (text, longtext, number, money, date, boolean,
 * enum, status, ref, ref-list, text-list, nested), its options and a display
 * hint, plus the static flags the forms and the write check need (system,
 * readOnly, hidden, subdoc, map). The generic create/update forms draw from it
 * (formSchema); the write check (writeCheckService) decides from it which
 * fields a save may touch. Read pages don't use it yet.
 *
 * Nothing here depends on the user or the record: per-user and per-record rules
 * (roles, record locks, form hides) live in writeCheckService.
 */
import listControllerConfig from '../config/listControllerConfig.js';
import CRUDControllerConfig from '../config/CRUDControllerConfig.js';
import { CUSTOM_PATH } from '../config/customiseConfig.js';
import companyState from './companyConfigState.js';
import { overlayConfig } from './companyConfigLayer.js';

// Fields the app and sync services own on every model. Generic forms show
// them read-only and never write them, whatever a model's config says.
export const SYSTEM_FIELDS = [
  "_id", "__v", "uuid", "createdAt", "updatedAt",
  // Readable address (slugService): kept by the app, never typed in
  "slug", "oldSlugs",
  // Archive state (archiveService): set by Archive and Restore only
  "archivedAt", "archivedBy",
  // KashFlow keys and sync bookkeeping on REST records
  "Id", "Permalink", "CreatedDate", "LastUpdatedDate", "syncedAt", "detailSyncedAt",
];

// Never shown on a form at all (as well as each config's hideFields).
// customDetails is the company's own details (Customise mode): its entries are
// fields of their own (customDetails.gateCode), never the whole object.
const NEVER_SHOWN = ["_id", "__v", "createdAt", "updatedAt", "slug", "oldSlugs", "archivedAt", "archivedBy", CUSTOM_PATH];

/** A model's config as the code has it: list config overlaid by its CRUD config. */
export const codeConfigFor = (modelName) => ({
  ...(listControllerConfig[modelName] || {}),
  ...(CRUDControllerConfig[modelName] || {}),
});

// One merged config object per model per company-setup generation, so the
// field model and section caches (keyed by config object) hit until the
// company changes its setup, and are rebuilt straight after.
const merged = new Map();
let mergedGeneration = -1;

/**
 * A model's config in force: the code config with the company's setup
 * (starter pack, then its own changes) laid over it — labels, hidden fields,
 * section names, order and visibility, and its own details. The same object
 * comes back until the setup changes; treat it as read-only.
 */
export function mergedConfigFor(modelName) {
  const gen = companyState.getGeneration();
  if (gen !== mergedGeneration) { merged.clear(); mergedGeneration = gen; }
  let cfg = merged.get(modelName);
  if (!cfg) {
    cfg = overlayConfig(codeConfigFor(modelName), companyState.modelLayer(modelName), modelName);
    merged.set(modelName, cfg);
  }
  return cfg;
}

/** Forget the merged configs (tests that change a model's code config). */
export const forgetMergedConfigs = () => merged.clear();

const denies = (config, op) => Array.isArray(config?.deny) && config.deny.includes(op);

// Short forms that read in capitals wherever they appear in a label.
const ACRONYMS = new Map(["MOT", "VAT", "CIS", "NI", "UTR", "ID", "CSCS", "CPCS", "CDM", "RAMS", "PPE", "URL", "HMRC", "DBS",
  "PAYE", "IBAN", "BIC", "UK", "EU", "NVQ", "SSP", "SMP", "SPP", "IR35", "GDPR", "COSHH", "LOLER", "PAT", "HGV", "MPG", "WHT", "SMS", "MEWP", "TOTP", "SSO", "YTD", "OK", "KIT"]
  .map((a) => [a.toLowerCase(), a]));
const acronyms = (s) => s.replace(/\b[A-Za-z0-9]+\b/g, (w) => ACRONYMS.get(w.toLowerCase()) || w);

/**
 * "siteManagers" → "Site Managers"; "projectId" → "Project" when it links a
 * record; a nested path reads as its own part ("rightToWork.expiryDate" →
 * "Expiry Date"), since it is shown inside its group; short forms in capitals
 * ("motCertificateNumber" → "MOT Certificate Number").
 */
export function defaultLabel(field, isRef) {
  const leaf = String(field).split(".").filter((p) => p && p !== "$*").pop() || String(field);
  return acronyms(leaf
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .replace(/([a-z]{3,})(\d)/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim()
    .replace(/\b\w/g, (c) => c.toUpperCase()))
    // A link to a record reads as the record ("Project"), a stored id as "ID".
    .replace(/ ID$/, isRef ? "" : " ID");
}

/**
 * How one fixed choice reads: a stored slug or code ("birth-certificate",
 * "shareCode", "in_progress") as words ("Birth certificate"); a choice
 * already written for people ("In Progress", "Paid") as it is.
 */
export function optionLabel(value) {
  if (value === null || value === undefined) return "";
  const s = String(value);
  if (!/^[a-z][a-zA-Z0-9]*([-_][a-zA-Z0-9]+)*$/.test(s)) return s;
  const words = s.replace(/([a-z0-9])([A-Z])/g, "$1 $2").replace(/[-_]+/g, " ").toLowerCase();
  return acronyms(words.charAt(0).toUpperCase() + words.slice(1));
}

/** A field's choices with their labels: config.optionLabels[field] wins, then optionLabel. */
export function optionLabelsFor(field, options, config = {}) {
  if (!options) return undefined;
  const own = config.optionLabels?.[field] || {};
  const out = {};
  for (const o of options) if (o !== null && o !== undefined && o !== "") out[o] = own[o] || optionLabel(o);
  return out;
}

// Number fields whose name says they hold money.
const MONEY_NAME = /(amount|price|cost|rate|pay|salary|wage|total|net|gross|vat|fee|value|balance)$/i;
// …except counts that only end like money (a holiday entitlement in days).
const NOT_MONEY_NAME = /entitlementValue$/i;
// Text fields whose name says they hold a paragraph.
const LONGTEXT_NAME = /(notes?|description|comments?|reason|details|summary)$/i;
// displayHints a config may set, and the kind each one is.
const DISPLAY_KINDS = { percent: "number", number: "number", currency: "money", date: "date", text: "text", paragraph: "longtext", yesno: "boolean" };
// People-shaped refs: a list of them is drawn as people, not as plain links.
const PEOPLE_REFS = new Set(["user", "employee", "supplier"]);

/** What kind of field this is, and how a page should show it (pure). */
export function kindOf(field, d, config = {}) {
  const leaf = field.split(".").pop();
  // A model can say how a field reads (a WHT rate is a percentage, not money).
  const hint = config.displayHints?.[field];
  if (hint && DISPLAY_KINDS[hint]) return { kind: DISPLAY_KINDS[hint], display: hint };
  if (d.isMap || d.isSubdoc) return { kind: "nested", display: "table" };
  if (d.ref && d.isArray) return { kind: "ref-list", display: PEOPLE_REFS.has(d.ref) ? "people" : "chips" };
  if (d.ref) return { kind: "ref", display: "link" };
  if (d.options) {
    return /status|state|stage/i.test(leaf) ? { kind: "status", display: "badge" } : { kind: "enum", display: "text" };
  }
  switch (d.type) {
    case "Boolean": return { kind: "boolean", display: "yesno" };
    case "Date": return { kind: "date", display: "date" };
    case "Number":
    case "Decimal128":
      return MONEY_NAME.test(leaf) && !NOT_MONEY_NAME.test(leaf) ? { kind: "money", display: "currency" } : { kind: "number", display: "number" };
    case "Array": return { kind: "text-list", display: "list" };
    case "Mixed": return { kind: "nested", display: "json" };
    default:
      return (config.multilineFields || []).includes(field) || LONGTEXT_NAME.test(leaf)
        ? { kind: "longtext", display: "paragraph" }
        : { kind: "text", display: "text" };
  }
}

/** Describe one schema path (pure apart from the referenced model's config). */
function describe(field, path, config, configFor) {
  const isMap = path.instance === "Map" || field.endsWith(".$*");
  // A sub-document or list of them (bank lines, rule conditions, quotes on a
  // job) has no single form control: forms show it read-only and the pages
  // built for those records edit it.
  const isSubdoc = !!(path.$isSingleNested || path.$isMongooseDocumentArray);
  const ref =
    path.options?.ref?.toLowerCase() ||
    (Array.isArray(path.options?.type) && path.options.type[0]?.ref?.toLowerCase()) ||
    null;
  // A list of fixed choices (e.g. emailType.channels) keeps its choices on the
  // caster, not the array path.
  const options = path.enumValues?.length
    ? path.enumValues
    : path.caster?.enumValues?.length ? path.caster.enumValues : undefined;
  const system = SYSTEM_FIELDS.includes(field);
  const configReadOnly = !!config.readOnly?.includes?.(field);
  const d = {
    key: field,
    type: path.instance,
    isSubdoc,
    isMap,
    required: path.isRequired || false,
    options,
    optionLabels: optionLabelsFor(field, options, config),
    formatHint: config.formatHints?.[field] || null,
    default: path.defaultValue,
    label: config.labelOverrides?.[field] || defaultLabel(field, !!path.options?.ref),
    system,
    // Read-only on every record, for everyone: system, config.readOnly, sub-documents
    readOnly: isSubdoc || system || configReadOnly,
    hidden: NEVER_SHOWN.includes(field) || (config.hideFields || []).includes(field),
    ref,
    isArray: Array.isArray(path.options?.type),
    refDenyCreate: ref ? denies(configFor(ref), "c") : false,
  };
  Object.assign(d, kindOf(field, d, config));
  return d;
}

// Model → (config object → field model). Configs are built once per model by
// the CRUD controller, so the same object comes back on every request.
const cache = new WeakMap();

/**
 * The field model of a Mongoose model under a config: { fields, order }, with
 * `fields` keyed by schema path and `order` following config.fieldOrder. Cached;
 * treat the result as read-only (formSchema hands out copies).
 */
export function fieldModel(Model, config = {}, { configFor = mergedConfigFor } = {}) {
  let byConfig = cache.get(Model);
  if (!byConfig) { byConfig = new WeakMap(); cache.set(Model, byConfig); }
  const hit = byConfig.get(config);
  if (hit) return hit;

  const fields = {};
  for (const [field, path] of Object.entries(Model?.schema?.paths || {})) {
    fields[field] = Object.freeze(describe(field, path, config, configFor));
  }
  // The company's own details, where the model can hold them.
  if (Model?.schema?.path?.(CUSTOM_PATH)) {
    for (const [key, d] of Object.entries(config.customFields || {})) {
      fields[key] = Object.freeze({ ...d, label: config.labelOverrides?.[key] || d.label });
    }
  }
  let order = Object.keys(fields);
  if (Array.isArray(config.fieldOrder)) {
    const first = config.fieldOrder.filter((k) => fields[k]);
    order = [...first, ...order.filter((k) => !first.includes(k))];
  }
  const result = Object.freeze({ fields: Object.freeze(fields), order: Object.freeze(order) });
  byConfig.set(config, result);
  return result;
}

/** Is this field drawn on the generic form at all? */
export const onForm = (d) => !d.hidden && !d.isMap;

/**
 * The schema the generic create/update forms render: the fields on the form,
 * in config order (only fieldOrder's when strictOrder), each a fresh copy in
 * the shape the views have always read. Callers may change the copy
 * (applyRecordLocks, applyFormHide) without touching the cache.
 */
export function formSchema(Model, config = {}, opts) {
  const { fields, order } = fieldModel(Model, config, opts);
  const keys = Array.isArray(config.fieldOrder) && config.strictOrder
    ? config.fieldOrder.filter((k) => fields[k])
    : order;
  const schema = {};
  for (const key of keys) {
    const d = fields[key];
    if (!onForm(d)) continue;
    schema[key] = {
      type: d.type,
      isSubdoc: d.isSubdoc,
      required: d.required,
      enum: d.options,
      optionLabels: d.optionLabels,
      formatHint: d.formatHint,
      default: d.default,
      label: d.label,
      readOnly: d.readOnly,
      ref: d.ref,
      isArray: d.isArray,
      refDenyCreate: d.refDenyCreate,
      kind: d.kind,
      display: d.display,
      ...(d.custom ? { custom: true, customType: d.customType } : {}),
    };
  }
  return schema;
}

export default { SYSTEM_FIELDS, mergedConfigFor, codeConfigFor, forgetMergedConfigs, fieldModel, formSchema, kindOf, defaultLabel, optionLabel, optionLabelsFor, onForm };
