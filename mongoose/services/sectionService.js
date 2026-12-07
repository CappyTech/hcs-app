/**
 * Sections: a record split into job-sized parts that are edited one at a time
 * (a modal on the record's page, or a small page of its own without
 * JavaScript), instead of one Update form for the whole record.
 *
 * A model lists its sections in its CRUD config:
 *
 *   sections: [
 *     { key: 'details',  label: 'Details',  fields: ['title', 'status', 'notes'] },
 *     { key: 'managers', label: 'Site managers', fields: ['siteManagers'],
 *       suggest: { siteManagers: async (item, req) => [userId, …] },   // one-click chips
 *       roles: ['admin', 'contractsManager'],                       // optional: who may edit
 *       canEdit: async (req, item) => true,                         // optional: a record rule
 *       refresh: ['details'],                                       // other cards to redraw after a save
 *       card: 'tailwindcss/site/_section-managers' },               // optional: the card's own partial
 *     { key: 'cdm', label: 'CDM 2015', editor: (item) => `/site/${item.uuid}/cdm`,
 *       canEdit: async (req, item) => … },                          // a custom editor with its own routes
 *   ]
 *
 * A model with no `sections` gets one implied section, `details`, holding every
 * field its edit form shows. Whatever a section names, a save still writes only
 * what writeCheckService.writableFields allows for it.
 */
import mdb from './mongooseDatabaseService.js';
import { fieldModel, onForm } from './fieldModelService.js';
import { writableFields, coveredBy } from './writeCheckService.js';
import rbac from '../config/rolePermissionsConfig.js';
import { linkTo, addressFor } from '../../services/linkService.js';
import logger from '../../services/loggerService.js';

export const IMPLIED_KEY = 'details';
const KEY_RE = /^[a-z][a-z0-9-]*$/;

// Model → (config → sections). Configs are built once per model, like the field model's cache.
const cache = new WeakMap();

/** Every field the edit form would let someone change (the implied section). */
export function editableKeys(Model, config) {
  const { fields, order } = fieldModel(Model, config);
  return order.filter((k) => onForm(fields[k]) && !fields[k].readOnly);
}

/**
 * A model's sections, normalised (cached per config object; treat as read-only).
 * Unknown fields are dropped with a warning; a section with a bad key is skipped.
 */
export function sectionsOf(Model, config = {}) {
  let byConfig = cache.get(Model);
  if (!byConfig) { byConfig = new WeakMap(); cache.set(Model, byConfig); }
  const hit = byConfig.get(config);
  if (hit) return hit;

  const { fields } = fieldModel(Model, config);
  const known = Object.keys(fields);
  const declared = Array.isArray(config.sections) && config.sections.length ? config.sections : null;
  const list = [];
  for (const raw of declared || [{ key: IMPLIED_KEY, label: config.impliedSectionLabel || 'Details', implied: true }]) {
    if (!raw || !KEY_RE.test(String(raw.key || ''))) {
      logger.warn(`[sections] skipped a section with a bad key: ${JSON.stringify(raw?.key)}`);
      continue;
    }
    const editor = typeof raw.editor === 'function' ? raw.editor : null;
    let keys = raw.implied ? editableKeys(Model, config) : (raw.fields || []);
    if (!editor) {
      const unknown = keys.filter((k) => !known.some((f) => f === k || f.startsWith(`${k}.`)));
      if (unknown.length) logger.warn(`[sections] ${raw.key}: not fields of the model: ${unknown.join(', ')}`);
      keys = keys.filter((k) => !unknown.includes(k));
    }
    list.push(Object.freeze({
      key: raw.key,
      label: raw.label || raw.key,
      icon: raw.icon || null,
      description: raw.description || '',
      fields: Object.freeze([...keys]),
      editor,
      roles: Array.isArray(raw.roles) ? raw.roles : null,
      canEdit: typeof raw.canEdit === 'function' ? raw.canEdit : null,
      refresh: Object.freeze((raw.refresh || []).filter((k) => k !== raw.key)),
      suggest: raw.suggest || {},
      card: raw.card || null,
      // The card's empty state: { text, action } ("Nobody named" / "Name someone").
      empty: raw.empty && typeof raw.empty === 'object' ? Object.freeze({ ...raw.empty }) : null,
      // 'editors': the card only shows to people who may edit it.
      visible: raw.visible === 'editors' ? 'editors' : 'all',
      // A line under the card's heading worked out from the record ("From Staffology").
      note: typeof raw.note === 'function' ? raw.note : null,
      implied: !!raw.implied,
      // Hidden by the company (Customise mode): not drawn and not editable,
      // but kept here so Customise mode can show it to bring it back.
      hidden: !!raw.companyHidden,
      // An optional module (modulesConfig) the card belongs to: not drawn while it is off.
      module: typeof raw.module === 'string' ? raw.module : null,
    }));
  }
  const result = Object.freeze(list);
  byConfig.set(config, result);
  return result;
}

export const sectionOf = (Model, config, key) => sectionsOf(Model, config).find((s) => s.key === key) || null;

/**
 * The fields a section edits, expanded to schema paths ("payroll" → its
 * sub-fields) in the section's order. With `writable`, only those.
 */
export function sectionFieldKeys(Model, config, section, writable = null) {
  const { order } = fieldModel(Model, config);
  const out = [];
  for (const k of section.fields) {
    for (const f of order) {
      if ((f === k || f.startsWith(`${k}.`)) && !out.includes(f)) out.push(f);
    }
  }
  return writable ? out.filter((f) => writable.includes(f)) : out;
}

/** The record's version for the stale-edit guard: its updatedAt, as text. */
export function versionOf(item) {
  const v = item?.updatedAt;
  if (!v) return '';
  const d = new Date(v);
  return Number.isNaN(d.getTime()) ? '' : d.toISOString();
}

/**
 * May this person edit this section of this record? Runs the section's own
 * rules (roles, canEdit), then the write check narrowed to its fields.
 *
 * @returns {Promise<{ allowed: boolean, reason: string, access: object|null }>}
 *   `access` is writableFields' answer (null for a custom editor).
 */
export async function canEditSection({ req, user = req?.user, model, Model, config, item, section, canUse }) {
  const no = (reason) => ({ allowed: false, reason, access: null });
  if (!section) return no('unknown section');
  if (section.hidden) return no('this part of the page is hidden');
  if (!user) return no('not signed in');
  if (section.roles && user.role !== 'admin') {
    const mine = rbac.rolesOf ? rbac.rolesOf(user) : [user.role];
    if (!section.roles.some((r) => mine.includes(r))) return no('this section is edited by other roles');
  }
  if (section.canEdit) {
    let ok = false;
    try { ok = !!(await section.canEdit(req, item)); } catch (err) {
      logger.warn(`[sections] canEdit for ${model}.${section.key} failed: ${err.message}`);
    }
    if (!ok) return no('no permission to edit this section');
  }
  if (section.editor) return { allowed: true, reason: '', access: null };
  const access = await writableFields({
    user, model, item, section: [...section.fields],
    context: { op: 'update', req, Model, config, ...(canUse ? { canUse } : {}) },
  });
  if (!access.allowed) return { allowed: false, reason: access.reason, access };
  if (!sectionFieldKeys(Model, config, section, access.fields).length) {
    return { allowed: false, reason: 'nothing in this section can be changed here', access };
  }
  return { allowed: true, reason: '', access };
}

/** Where a section is edited: its custom editor, or its section address. */
export function editHrefFor(basePath, item, section) {
  if (section.editor) {
    try { return section.editor(item); } catch (_) { return null; }
  }
  // The friendly address (/sites/<ref>/edit/<key>) where the model has one;
  // it opens the same section endpoint. Otherwise the endpoint itself.
  if (addressFor(basePath)) return linkTo(basePath, item.uuid, 'update', { section: section.key });
  return linkTo(basePath, item.uuid, 'section', { section: section.key });
}

/**
 * Everything a record page needs to draw its section cards: one entry per
 * section ({ key, label, icon, canEdit, editHref, modal }) and a `section(key)`
 * helper that also takes the record first (`section(item, 'managers')`).
 * A section the person can't edit still has an entry, with canEdit false.
 */
export async function pageSections({ req, model, basePath = model, Model, config, item }) {
  const entries = {};
  if (Model?.schema && item?.uuid) {
    for (const s of sectionsOf(Model, config)) {
      const { allowed, access } = await canEditSection({ req, model, Model, config, item, section: s });
      entries[s.key] = Object.freeze({
        key: s.key,
        label: s.label,
        icon: s.icon,
        canEdit: allowed,
        editHref: allowed ? editHrefFor(basePath, item, s) : null,
        // A custom editor is a page of its own; the rest open as a modal.
        modal: allowed && !s.editor,
        editor: !!s.editor,
        // The fields of this section this person may change (the next-step button needs it).
        writable: Object.freeze(allowed && access ? sectionFieldKeys(Model, config, s, access.fields) : []),
        implied: s.implied,
        hidden: s.hidden,
      });
    }
  }
  const section = (a, b) => entries[typeof a === 'string' ? a : b] || null;
  return { pageSections: entries, section };
}

// ── Reference lookups for cards and pickers ───────────────────────────────

export function modelFor(ref) {
  if (!ref) return null;
  for (const ns of ['INTERNAL', 'REST', 'PAPERLESS']) {
    const bucket = mdb[ns];
    if (!bucket) continue;
    if (typeof bucket[ref]?.find === 'function') return bucket[ref];
    const key = Object.keys(bucket).find((k) => k.toLowerCase() === String(ref).toLowerCase());
    if (key && typeof bucket[key]?.find === 'function') return bucket[key];
  }
  return null;
}

/** A referenced record's name, as the pickers show it. */
export function refLabel(doc, key, config = {}) {
  if (!doc) return '';
  if (typeof config.referenceLabelFormat?.[key] === 'function') {
    try { return String(config.referenceLabelFormat[key](doc)); } catch (_) { /* fall through */ }
  }
  return String(doc.name || doc.Name || doc.title || doc.username || doc.Number || doc.uuid || doc._id);
}

const LABEL_FIELDS = 'uuid name Name title username Number Reference CustomerName';

/** The value at a dot path of a plain object. */
export function valueAt(obj, key) {
  return String(key).split('.').reduce((o, k) => (o != null ? o[k] : undefined), obj);
}

/**
 * The records a section's link fields point at, for a card to name them:
 * { field: [{ id, uuid, label }] }. Best effort: a failed lookup names nothing.
 */
export async function resolveRefs(Model, config, keys, item) {
  const { fields } = fieldModel(Model, config);
  const out = {};
  for (const k of keys) {
    const d = fields[k];
    if (!d?.ref) continue;
    const raw = valueAt(item, k);
    const ids = (Array.isArray(raw) ? raw : [raw]).filter(Boolean).map(String);
    if (!ids.length) { out[k] = []; continue; }
    const Ref = modelFor(d.ref);
    if (!Ref) { out[k] = ids.map((id) => ({ id, uuid: null, label: id })); continue; }
    try {
      const docs = await Ref.find({ _id: { $in: ids } }).select(LABEL_FIELDS).lean();
      const byId = new Map(docs.map((x) => [String(x._id), x]));
      out[k] = ids.map((id) => {
        const doc = byId.get(id);
        return { id, uuid: doc?.uuid || null, label: doc ? refLabel(doc, k, config) : 'Removed record', ref: d.ref };
      });
    } catch (err) {
      logger.warn(`[sections] could not name ${k}: ${err.message}`);
      out[k] = [];
    }
  }
  return out;
}

/** Suggested picks for a section's people fields ({ field: [id] }); a failing rule suggests nobody. */
export async function suggestionsFor(section, item, req) {
  const out = {};
  for (const [field, fn] of Object.entries(section.suggest || {})) {
    if (typeof fn !== 'function') continue;
    try {
      out[field] = ((await fn(item, req)) || []).map(String);
    } catch (err) {
      logger.warn(`[sections] suggestions for ${field} failed: ${err.message}`);
      out[field] = [];
    }
  }
  return out;
}

export { coveredBy };

export default {
  IMPLIED_KEY, sectionsOf, sectionOf, sectionFieldKeys, versionOf, canEditSection,
  editHrefFor, pageSections, resolveRefs, refLabel, suggestionsFor, modelFor, valueAt,
};
