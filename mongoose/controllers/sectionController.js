/**
 * The section editor: one generic endpoint that edits one section of any record.
 *
 *   GET  /<model>/<uuid>/section/<key>        the section's form
 *   POST /<model>/<uuid>/section/<key>        save it
 *   POST /<model>/<uuid>/section/<key>/undo   put a save back (from the audit log)
 *
 * (addresses from linkTo(…, 'section' | 'section-undo')). Routed in
 * CRUDRoutes beside each model's update routes, behind the same guards.
 *
 * A save writes only what writeCheckService.writableFields allows for the
 * section (from the section form, a field left out means emptied; from any
 * other caller, left alone), refuses an edit made to an older copy of the record (the form
 * carries the record's updatedAt as `_version`), and answers in the shape the
 * caller asked for:
 *   - the modal (header X-Section-Request: fragment) gets the redrawn card(s)
 *     as HTML, or the form again with its errors (400/403/409);
 *   - Accept: application/json gets JSON;
 *   - a plain browser (no JavaScript) gets the full-page form and, after a
 *     save, a redirect back to the record.
 */
import path from 'path';
import mongoose from 'mongoose';
import mdb from '../services/mongooseDatabaseService.js';
import { mergedConfigFor, forgetMergedConfigs, fieldModel, formSchema } from '../services/fieldModelService.js';
import { changedFields } from '../services/writeCheckService.js';
import {
  sectionOf, sectionFieldKeys, versionOf, canEditSection, pageSections,
  suggestionsFor, valueAt,
} from '../services/sectionService.js';
import {
  prepareUpdateBody, afterUpdateHooks, fetchReferenceData, refModelFor, formErrors,
  describeValidationError, validateForForm, isValidationError, singularTitle, humanName, applyChoices,
} from './CRUDController.js';
import {
  sectionCardLocals, usesRecordPage, recordAccess, buildHeader, timelineFor, historyHrefFor, archiveStateOf,
} from '../services/recordPageService.js';
import { linkTo } from '../../services/linkService.js';
import logger from '../../services/loggerService.js';

const VIEW = (name) => path.join('tailwindcss', 'partials', 'section', name);
const RECORD_VIEW = (name) => path.join('tailwindcss', 'partials', 'record', name);
const UNDO_WINDOW_MS = 30 * 60 * 1000;
export const STALE_MESSAGE = 'Someone changed this since you opened it. Load the latest version and make your change again.';
export const UNDO_STALE_MESSAGE = 'This was changed again since, so it can no longer be undone here.';

// mergedConfigFor hands back one object per model until the company changes
// its setup (Customise mode), so the field model and section caches hit.
const configFor = (model) => mergedConfigFor(model);
/** For tests that change a model's config: forget the cached ones. */
export const forgetConfig = () => forgetMergedConfigs();

/** How the caller wants the answer: 'fragment' (the modal), 'json' or 'page'. */
export function replyMode(req) {
  const h = (name) => String(req.get?.(name) ?? req.headers?.[name.toLowerCase()] ?? '');
  if (h('X-Section-Request').toLowerCase() === 'fragment') return 'fragment';
  const accept = h('Accept').toLowerCase();
  if (accept.includes('application/json') && !accept.includes('text/html')) return 'json';
  return 'page';
}

const recordName = (model, config) => singularTitle(config.title || humanName(model.charAt(0).toUpperCase() + model.slice(1)));

/** res.render as a promise for a fragment (no layout). */
function renderToString(res, view, locals) {
  return new Promise((resolve, reject) => {
    res.render(view, { ...locals, layout: false }, (err, html) => (err ? reject(err) : resolve(html)));
  });
}

function errorReply(res, mode, status, message, extra = {}) {
  if (mode === 'json') return res.status(status).json({ ok: false, error: message, ...extra });
  if (mode === 'fragment') {
    return res.status(status).render(VIEW('_message'), { layout: false, message, ...extra });
  }
  const title = { 403: '403 - Forbidden', 404: '404 - Not Found', 409: 'Changed since you opened it' }[status] || 'Something went wrong';
  return res.status(status).render(path.join('tailwindcss', 'error'), { title, error: { title, message } });
}

/** Everything the section form draws from. */
async function formLocals({ req, model, Model, config, item, section, access, values, errors = [], fieldErrors = {}, version, stale = false }) {
  const keys = sectionFieldKeys(Model, config, section, access.fields);
  const { fields } = fieldModel(Model, config);
  const schema = formSchema(Model, config);
  const refSchema = Object.fromEntries(keys.filter((k) => schema[k]?.ref).map((k) => [k, schema[k]]));
  const referenceData = Object.keys(refSchema).length ? await fetchReferenceData(refSchema, config, { keep: item }) : {};
  const suggestions = await suggestionsFor(section, item, req);
  const name = recordName(model, config);
  return {
    title: `${section.label} · ${item.title || item.name || item.Name || name}`,
    model,
    item,
    section,
    // Choices that fit this record (a grievance's outcomes): config.choicesFor.
    fields: keys.map((k) => applyChoices({ [k]: fields[k] }, config, item)[k]),
    values: values || item,
    referenceData,
    suggestions,
    config,
    errors,
    fieldErrors,
    stale,
    version: version ?? versionOf(item),
    action: linkTo(model, item.uuid, 'section', { section: section.key }),
    backHref: linkTo(model, item.uuid, 'read', { section: `section-${section.key}` }),
    latestHref: linkTo(model, item.uuid, 'read', { section: `edit-${section.key}` }),
    recordName: name,
  };
}

/** Re-show the form (with errors) in the caller's shape. */
async function formReply(res, mode, status, locals) {
  if (mode === 'json') {
    return res.status(status).json({
      ok: false, errors: locals.errors, fieldErrors: locals.fieldErrors, stale: locals.stale, version: locals.version,
    });
  }
  if (mode === 'fragment') return res.status(status).render(VIEW('_form'), { ...locals, layout: false, inModal: true });
  return res.status(status).render(VIEW('page'), { ...locals, inModal: false });
}

/**
 * The section's card and the cards it says to redraw, as one HTML string. On
 * the record page the header (status, next step) and the history are redrawn
 * too, so a save shows everywhere it matters.
 */
export async function renderCards(req, res, { model, Model, config, item, keys }) {
  let readLocals = {};
  if (typeof config.readLocals === 'function') {
    try { readLocals = (await config.readLocals(item, req)) || {}; } catch (e) {
      logger.warn(`[sections] readLocals for ${model} failed: ${e.message}`);
    }
  }
  const sectionLocals = await pageSections({ req, model, basePath: model, Model, config, item });
  // The cards name linked records themselves (resolveRefs); the schema only
  // draws the odd nested value, which needs no reference lists.
  const schema = formSchema(Model, config);
  const base = { ...res.locals, item, basePath: model, config, schema, referenceData: {}, ...sectionLocals, ...readLocals };
  const parts = [];
  for (const key of keys) {
    const section = sectionOf(Model, config, key);
    if (!section) continue;
    const view = section.card || VIEW('_card');
    const cardLocals = await sectionCardLocals({ Model, config, item, section, entry: sectionLocals.section(key) });
    parts.push(await renderToString(res, view, { ...base, ...cardLocals }));
    // A card of its own has the company's own details drawn below it (record/page.ejs).
    if (section.card && cardLocals.cardFields.some((f) => f && f.custom)) {
      parts.push(await renderToString(res, path.join('tailwindcss', 'partials', 'customise', '_custom-details'), {
        ...base, customFields: cardLocals.cardFields, customRefs: cardLocals.refs, customSection: key,
      }));
    }
  }
  if (usesRecordPage(config)) {
    const access = recordAccess(req, model);
    const header = buildHeader({
      req, model, Model, config, item, entries: sectionLocals.pageSections,
      locals: { ...base, ...access }, ...access,
      archive: await archiveStateOf({ req, model, Model, config, item, canDelete: access.canDelete }),
      singular: singularTitle(config.title || humanName(model)),
    });
    const timeline = await timelineFor({ model, Model, config, item });
    const historyHref = req.user?.role === 'admin' ? historyHrefFor(model, item) : null;
    parts.push(await renderToString(res, RECORD_VIEW('_header'), { ...base, header }));
    parts.push(await renderToString(res, RECORD_VIEW('_timeline'), { ...base, timeline, historyHref, fullEdit: header.fullEdit }));
  }
  return parts.join('\n');
}

/** Where to find what it needs for one request, or answer and return null. */
async function load(req, res, model, mode) {
  const Model = refModelFor(model);
  const config = configFor(model);
  if (!Model) { errorReply(res, mode, 404, 'Not found.'); return null; }
  const item = await Model.findOne({ uuid: req.params.uuid }).lean();
  if (!item) { errorReply(res, mode, 404, `${recordName(model, config)} not found.`); return null; }
  const section = sectionOf(Model, config, req.params.section);
  if (!section) { errorReply(res, mode, 404, 'That part of the record does not exist.'); return null; }
  return { Model, config, item, section };
}

/** Make an update body of dot paths ({ payroll: { rate } } → { 'payroll.rate' }) so siblings survive. */
export function flattenUpdate(obj, prefix = '', out = {}) {
  for (const [k, v] of Object.entries(obj || {})) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === 'object' && !Array.isArray(v) && !(v instanceof Date) && !v._bsontype && !mongoose.isValidObjectId(v)) {
      flattenUpdate(v, key, out);
    } else out[key] = v;
  }
  return out;
}

/**
 * The section form posts every field it shows; a field missing from the post
 * means "emptied" for the controls that post nothing when empty: a list with
 * every chip removed, an unticked box. Lists lose repeats.
 */
function fillAbsent(cleaned, body, keys, fields) {
  for (const k of keys) {
    const d = fields[k];
    const posted = valueAt(body || {}, k);
    if (d.kind === 'ref-list' || d.kind === 'text-list') {
      if ((posted === undefined || posted === '') && !(k in cleaned)) cleaned[k] = [];
      const v = cleaned[k];
      if (Array.isArray(v)) cleaned[k] = [...new Map(v.filter((x) => x !== '' && x != null).map((x) => [String(x), x])).values()];
      else if (typeof v === 'string' && v) cleaned[k] = [v];
    } else if (d.kind === 'boolean' && posted === undefined && !(k in cleaned)) {
      cleaned[k] = false;
    }
  }
  return cleaned;
}

/** The audit entry this person's save just wrote, for Undo (null when there's no trail). */
async function latestAuditEntry(model, docId, req) {
  const Audit = mdb.INTERNAL?.auditLog;
  if (!Audit?.findOne) return null;
  try {
    const entry = await Audit.findOne({ collectionName: model, docId, op: 'update' }).sort({ at: -1 }).select('_id actor').lean();
    if (!entry) return null;
    const me = String(req.session?.user?.id || req.user?._id || '');
    return entry.actor && me && String(entry.actor) === me ? entry : null;
  } catch (err) {
    logger.warn(`[sections] no undo for ${model}: ${err.message}`);
    return null;
  }
}

/** Answer a successful save or undo in the caller's shape. */
async function savedReply(req, res, mode, { model, Model, config, section, updated, changed, undo }) {
  const version = versionOf(updated);
  const name = recordName(model, config);
  if (mode === 'json') {
    const keys = sectionFieldKeys(Model, config, section);
    return res.json({
      ok: true,
      section: section.key,
      version,
      changed,
      undo: undo ? { url: linkTo(model, updated.uuid, 'section-undo', { section: section.key }), id: String(undo) } : null,
      values: Object.fromEntries(keys.map((k) => [k, valueAt(updated, k) ?? null])),
    });
  }
  if (mode === 'fragment') {
    const html = await renderCards(req, res, { model, Model, config, item: updated, keys: [section.key, ...section.refresh] });
    res.set('X-Section-Version', version);
    res.set('X-Section-Changed', changed.join(','));
    if (undo) {
      res.set('X-Section-Undo-Url', linkTo(model, updated.uuid, 'section-undo', { section: section.key }));
      res.set('X-Section-Undo-Id', String(undo));
    }
    return res.status(200).send(html);
  }
  req.flash?.('success', changed.length ? `${section.label} saved.` : 'Nothing changed.');
  return res.redirect(linkTo(model, updated.uuid, 'read', { section: `section-${section.key}` }));
}

/** Write `set` (and unset `unset`) only if the record is still the version we read. */
async function writeIfUnchanged({ Model, config, previous, set, unset = [] }) {
  const filter = { uuid: previous.uuid };
  if (previous.updatedAt) filter.updatedAt = previous.updatedAt;
  if (config.useSave) {
    const doc = await Model.findOne(filter);
    if (!doc) return null;
    for (const [k, v] of Object.entries(set)) doc.set(k, v);
    for (const k of unset) doc.set(k, undefined);
    await validateForForm(doc);
    return (await doc.save()).toObject?.() ?? doc;
  }
  const update = {};
  if (Object.keys(set).length) update.$set = set;
  if (unset.length) update.$unset = Object.fromEntries(unset.map((k) => [k, '']));
  const updated = await Model.findOneAndUpdate(filter, update, { returnDocument: 'after', runValidators: true });
  return updated?.toObject ? updated.toObject() : updated;
}

/**
 * The handlers for one model ('site'): edit (GET), save (POST) and undo (POST).
 */
export function sectionHandlers(model) {
  const edit = async (req, res, next) => {
    const mode = replyMode(req);
    try {
      const ctx = await load(req, res, model, mode);
      if (!ctx) return;
      const { Model, config, item, section } = ctx;
      if (section.editor) return res.redirect(section.editor(item));
      const { allowed, reason, access } = await canEditSection({ req, model, Model, config, item, section });
      if (!allowed) return errorReply(res, mode, 403, `You can't change this: ${reason}.`);
      const locals = await formLocals({ req, model, Model, config, item, section, access });
      if (mode === 'json') {
        return res.json({
          ok: true,
          section: section.key,
          label: section.label,
          version: locals.version,
          fields: locals.fields.map((f) => ({ key: f.key, label: f.label, kind: f.kind, options: f.options || null, required: f.required })),
          values: Object.fromEntries(locals.fields.map((f) => [f.key, valueAt(item, f.key) ?? null])),
          suggestions: locals.suggestions,
        });
      }
      if (mode === 'fragment') return res.render(VIEW('_form'), { ...locals, layout: false, inModal: true });
      return res.render(VIEW('page'), { ...locals, inModal: false });
    } catch (err) {
      logger.error(`[sections] could not open ${model} section: ${err.message}`);
      next(err);
    }
  };

  const save = async (req, res, next) => {
    const mode = replyMode(req);
    let ctx;
    try {
      ctx = await load(req, res, model, mode);
      if (!ctx) return;
      const { Model, config, item: previous, section } = ctx;
      if (section.editor) return errorReply(res, mode, 404, 'This part is edited on its own page.');
      const { allowed, reason, access } = await canEditSection({ req, model, Model, config, item: previous, section });
      if (!allowed) return errorReply(res, mode, 403, `You can't change this: ${reason}.`);

      const body = req.body || {};
      const posted = typeof body._version === 'string' ? body._version : '';
      const formArgs = { req, model, Model, config, item: previous, section, access, values: { ...previous, ...body } };
      // Stale-edit guard: the form was opened on an older copy of the record.
      if (posted && posted !== versionOf(previous)) {
        return formReply(res, mode, 409, await formLocals({ ...formArgs, errors: [STALE_MESSAGE], version: posted, stale: true }));
      }

      const problems = formErrors(config, { ...previous, ...body });
      if (problems.length) return formReply(res, mode, 400, await formLocals({ ...formArgs, errors: problems, version: posted || undefined }));

      const keys = sectionFieldKeys(Model, config, section, access.fields);
      const { fields } = fieldModel(Model, config);
      const schema = formSchema(Model, config);
      // The section form posts every field it shows (and _form), so there a
      // missing field means emptied; any other caller (JSON) changes only what it sends.
      const fromForm = body._form === '1';
      const prepared = await prepareUpdateBody(Model, schema, body, fromForm ? access : { ...access, clearWhenBlank: {} }, model);
      const cleaned = fromForm ? fillAbsent(prepared, body, keys, fields) : prepared;
      const set = flattenUpdate(cleaned);

      let updated;
      try {
        updated = await writeIfUnchanged({ Model, config, previous, set });
      } catch (err) {
        if (!isValidationError(err)) throw err;
        const { errors, fieldErrors } = describeValidationError(err, schema);
        return formReply(res, mode, 400, await formLocals({ ...formArgs, errors, fieldErrors, version: posted || undefined }));
      }
      if (!updated) {
        // Changed between our read and the write (or deleted meanwhile).
        const still = await Model.findOne({ uuid: previous.uuid }).lean();
        if (!still) return errorReply(res, mode, 404, `${recordName(model, config)} not found.`);
        return formReply(res, mode, 409, await formLocals({ ...formArgs, item: still, errors: [STALE_MESSAGE], version: posted || versionOf(previous), stale: true }));
      }

      const changed = changedFields(previous, updated, access.fields);
      await afterUpdateHooks(model, config, { previous, updated, req, fields: access.fields });
      const undo = changed.length ? (await latestAuditEntry(model, updated._id, req))?._id : null;
      return savedReply(req, res, mode, { model, Model, config, section, updated, changed, undo });
    } catch (err) {
      logger.error(`[sections] could not save ${model} section: ${err.message}`);
      next(err);
    }
  };

  const undo = async (req, res, next) => {
    const mode = replyMode(req);
    try {
      const ctx = await load(req, res, model, mode);
      if (!ctx) return;
      const { Model, config, item: current, section } = ctx;
      if (section.editor) return errorReply(res, mode, 404, 'This part is edited on its own page.');
      const { allowed, reason, access } = await canEditSection({ req, model, Model, config, item: current, section });
      if (!allowed) return errorReply(res, mode, 403, `You can't change this: ${reason}.`);

      const id = String(req.body?.undo || '');
      const Audit = mdb.INTERNAL?.auditLog;
      if (!Audit?.findById || !mongoose.isValidObjectId(id)) return errorReply(res, mode, 404, 'Nothing to undo.');
      const entry = await Audit.findById(id).lean();
      const me = String(req.session?.user?.id || req.user?._id || '');
      if (!entry || entry.collectionName !== model || entry.op !== 'update' || entry.docUuid !== current.uuid
        || !entry.actor || String(entry.actor) !== me) {
        return errorReply(res, mode, 404, 'Nothing to undo.');
      }
      if (Date.now() - new Date(entry.at).getTime() > UNDO_WINDOW_MS) {
        return errorReply(res, mode, 409, 'That change is too old to undo here.');
      }

      // Only the section's writable fields the save changed.
      const keys = sectionFieldKeys(Model, config, section, access.fields)
        .filter((k) => Object.prototype.hasOwnProperty.call(entry.changes || {}, k.split('.')[0]));
      if (!keys.length) return errorReply(res, mode, 404, 'Nothing to undo.');
      if (keys.some((k) => valueAt(entry.before, k) === '[redacted]')) {
        return errorReply(res, mode, 409, 'This change can\'t be undone here.');
      }
      if (changedFields(current, entry.after, keys).length) return errorReply(res, mode, 409, UNDO_STALE_MESSAGE);

      const set = {};
      const unset = [];
      for (const k of keys) {
        const v = valueAt(entry.before, k);
        if (v === undefined) unset.push(k); else set[k] = v;
      }
      const updated = await writeIfUnchanged({ Model, config, previous: current, set, unset });
      if (!updated) return errorReply(res, mode, 409, UNDO_STALE_MESSAGE);
      const changed = changedFields(current, updated, access.fields);
      await afterUpdateHooks(model, config, { previous: current, updated, req, fields: access.fields });
      return savedReply(req, res, mode, { model, Model, config, section, updated, changed, undo: null });
    } catch (err) {
      logger.error(`[sections] could not undo ${model} section: ${err.message}`);
      next(err);
    }
  };

  return { edit, save, undo };
}

export default { sectionHandlers, replyMode, renderCards, flattenUpdate, STALE_MESSAGE };
