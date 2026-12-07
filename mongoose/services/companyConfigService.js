/**
 * companyConfigService — Customise mode's store: every change to how the
 * company has shaped the app is a new version (who, when, what), kept for
 * ever, so "Undo" and "Go back to how it was on <date>" always work.
 *
 * The format, the merge (code < starter pack < company), the plain changes
 * and the guardrails are in companyConfigLayer (pure). The setup in force is
 * held in companyConfigState; saving a version moves its generation on, so
 * every cached config, field model, section list and address is rebuilt on
 * its next use. Nothing needs a deploy or a restart.
 *
 * Starter packs (phase 4c) write the `pack` layer with setPack(); company
 * changes always go to the `company` layer, which wins.
 */
import mdb from './mongooseDatabaseService.js';
import state from './companyConfigState.js';
import {
  emptyLayer, normaliseLayer, mergeLayers, applyChange, ChangeError, guardProblems, reminderSentence,
} from './companyConfigLayer.js';
import { fieldModel, mergedConfigFor, onForm } from './fieldModelService.js';
import { sectionsOf, sectionFieldKeys, modelFor } from './sectionService.js';
import { REMINDER_THINGS, REMINDER_DAY, CUSTOM_PATH } from '../config/customiseConfig.js';
import listControllerConfig from '../config/listControllerConfig.js';
import CRUDControllerConfig from '../config/CRUDControllerConfig.js';
import rbac from '../config/rolePermissionsConfig.js';
import accessGroups from '../config/accessGroupsConfig.js';
import { addresses } from '../../services/linkService.js';
import logger from '../../services/loggerService.js';
import { listPathFor } from './listPathService.js';
import fs from 'node:fs';
import { fileURLToPath } from 'node:url';

// The first word of every page the app has (docs/sitemap.json, regenerated
// with the routes), so a company can't give its records an address that
// would hide one of the app's own pages.
let appWordsCache = null;
function appWords() {
  if (appWordsCache) return appWordsCache;
  const words = new Set();
  try {
    const file = fileURLToPath(new URL('../../docs/sitemap.json', import.meta.url));
    const map = JSON.parse(fs.readFileSync(file, 'utf8'));
    for (const r of map.routes || []) {
      const first = String(r.path || '').split('/')[1] || '';
      if (first && !first.startsWith(':') && !first.includes('*')) words.add(first.toLowerCase());
    }
  } catch (err) {
    logger.warn(`[companyConfig] could not read the site map: ${err.message}`);
  }
  appWordsCache = words;
  return words;
}

export { ChangeError };

function Version() {
  const V = mdb.INTERNAL?.companyConfigVersion;
  if (!V) throw new Error('companyConfigService: INTERNAL.companyConfigVersion is not available');
  return V;
}

// The version in force, as loaded.
let current = { number: 0, pack: emptyLayer(), company: emptyLayer(), packs: [], createdAt: null, byName: '' };

const cleanPacks = (list) => (Array.isArray(list) ? list : [])
  .filter((p) => p && typeof p.id === 'string')
  .map((p) => ({ id: p.id, version: Number.isFinite(Number(p.version)) ? Number(p.version) : 1, auto: !!p.auto }));

// Address words each model has used, from every version, so old links keep working.
const formerPaths = {};
function notePaths(doc) {
  for (const layer of [doc?.pack, doc?.company]) {
    for (const [m, l] of Object.entries(layer?.models || {})) {
      if (!l?.path) continue;
      formerPaths[m] = formerPaths[m] || [];
      if (!formerPaths[m].includes(l.path)) formerPaths[m].push(l.path);
    }
  }
  state.setFormerPaths({ ...formerPaths });
}

function install(doc) {
  notePaths(doc);
  current = {
    number: doc?.number || 0,
    pack: normaliseLayer(doc?.pack),
    company: normaliseLayer(doc?.company),
    packs: cleanPacks(doc?.packs),
    // The company layer exactly as stored, so a pack change that keeps it
    // writes it back unchanged (not even the empty parts normalising adds).
    rawCompany: doc?.company && typeof doc.company === 'object' ? JSON.parse(JSON.stringify(doc.company)) : emptyLayer(),
    createdAt: doc?.createdAt || null,
    byName: doc?.byName || '',
    summary: doc?.summary || '',
  };
  state.setMerged(mergeLayers(current.pack, current.company));
  return current;
}

/** Load the newest version. Never throws: a broken store leaves the code defaults. */
async function load() {
  try {
    for (const v of await Version().find({}).select('pack.models company.models').lean()) notePaths(v);
    const doc = await Version().findOne({}).sort({ number: -1 }).lean();
    install(doc);
    const problems = guardProblems(state.getMerged(), describe);
    if (problems.length) logger.warn(`[companyConfig] ${problems.length} stored change(s) the guardrails now refuse; they are ignored`);
    logger.info(`[companyConfig] setup version ${current.number} loaded`);
  } catch (err) {
    logger.error(`[companyConfig] load failed, using code defaults: ${err.message}`);
  }
  return current;
}

const snapshot = () => {
  const { rawCompany, ...rest } = current;
  return { ...rest, merged: state.getMerged() };
};

const who = (user) => ({
  byName: String(user?.username || user?.name || user?.email || 'system').slice(0, 120),
  byId: user?._id || null,
});

async function writeVersion({ pack, company, packs = current.packs, summary, kind = 'change', restoredFrom = null, user }) {
  const V = Version();
  // Numbers are unique: two saves at once can't both take the same one. Retry
  // on the duplicate rather than lose a change.
  for (let attempt = 0; attempt < 5; attempt++) {
    const last = await V.findOne({}).sort({ number: -1 }).select('number').lean();
    const number = (last?.number || 0) + 1;
    try {
      const doc = await V.create({ number, pack, company, packs: cleanPacks(packs), summary, kind, restoredFrom, ...who(user) });
      return install(doc.toObject());
    } catch (err) {
      if (err?.code !== 11000) throw err;
    }
  }
  throw new Error('Could not save the change; please try again.');
}

// ── Facts about a model, for the guardrails, the editor and reminders ───

const JOB_ROLE_LABEL = () => Object.fromEntries(
  Object.entries(accessGroups.jobRoles || {}).map(([slug, r]) => [slug, r.label || slug]),
);

/** Who a reminder can go to: { value: 'Office Manager' }. */
export function whoOptions() {
  return { admin: 'every admin', accountant: 'every accountant', ...JOB_ROLE_LABEL() };
}

const knownModel = (model) => Boolean((CRUDControllerConfig[model] || listControllerConfig[model]) && modelFor(model));

/** "Countries" → "Country", "Sites" → "Site", "Addresses" → "Address". */
const singular = (s) => (/[^aeiou]ies$/i.test(s) ? `${s.slice(0, -3)}y` : /(ss|sh|ch|x)es$/i.test(s) ? s.slice(0, -2) : s.replace(/s$/, ''));
const PLURAL = (s) => (/(s|people)$/i.test(s) ? s : /y$/.test(s) && !/[aeiou]y$/.test(s) ? `${s.slice(0, -1)}ies` : `${s}s`);
const human = (name) => String(name || '').replace(/([a-z0-9])([A-Z])/g, '$1 $2');

/** What a model is called: { one, many } (the company's words, if any). */
export function thingNames(model) {
  const layer = state.modelLayer(model) || {};
  const crud = CRUDControllerConfig[model] || {};
  const list = listControllerConfig[model] || {};
  const codeOne = crud.title || (list.title ? singular(String(list.title)) : human(model));
  const one = layer.one || (codeOne.charAt(0).toUpperCase() + codeOne.slice(1));
  const many = layer.many || (layer.one ? PLURAL(layer.one) : (list.title || PLURAL(one)));
  return { one, many };
}

/** The list page heading for a model, when the company has renamed it. */
export function listTitle(model) {
  const layer = state.modelLayer(model);
  if (!layer?.many && !layer?.one) return null;
  return thingNames(model).many;
}

// Reminder gaps: fields whose emptiness a reminder can watch.
const GAP_KINDS = new Set(['ref', 'ref-list', 'date', 'text', 'longtext', 'number', 'money', 'enum']);

function missingQuery(key, kind) {
  const ors = [{ [key]: { $exists: false } }, { [key]: null }];
  if (kind === 'ref-list' || kind === 'text-list') ors.push({ [key]: { $size: 0 } });
  else if (!['date', 'number', 'money', 'ref'].includes(kind)) ors.push({ [key]: '' });
  return { $or: ors };
}

/** Everything the editor and the guardrails need to know about a model. */
export function describe(model) {
  if (!knownModel(model)) return { known: false };
  const Model = modelFor(model);
  const config = mergedConfigFor(model);
  const { fields, order } = fieldModel(Model, config);
  const out = { known: true, fields: {}, sections: [], sectionLabels: {}, sectionFields: {}, editorSections: [], gaps: {}, who: whoOptions() };
  for (const k of order) {
    const d = fields[k];
    out.fields[k] = { label: d.label, system: d.system, required: d.required, custom: !!d.custom, kind: d.kind, shown: onForm(d) };
  }
  for (const s of sectionsOf(Model, config)) {
    out.sections.push(s.key);
    out.sectionLabels[s.key] = s.label;
    out.sectionFields[s.key] = s.editor ? [] : sectionFieldKeys(Model, config, s);
    if (s.editor) out.editorSections.push(s.key);
  }
  out.label = thingNames(model);
  out.customAllowed = Boolean(Model.schema.path(CUSTOM_PATH));
  out.pathTaken = (word) => {
    const mine = `/${word}`;
    const own = (listPathFor(model) || '').replace(/^\//, '');
    if (word !== own && appWords().has(word)) return `/${word} is one of the app’s own pages. Choose another word.`;
    for (const [seg, p] of addresses()) {
      if (p === mine && seg !== model.toLowerCase()) return `/${word} is already used for something else.`;
    }
    for (const [m, l] of Object.entries(state.getMerged().models || {})) {
      if (m !== model && l.path === word) return `/${word} is already used for ${thingNames(m).many}.`;
    }
    return '';
  };
  if (REMINDER_THINGS[model]) {
    for (const k of order) {
      const d = fields[k];
      // A required detail is never missing, so it is no reminder's gap.
      if (d.system || d.readOnly || d.required || !onForm(d) || !GAP_KINDS.has(d.kind)) continue;
      out.gaps[k] = { label: gapLabel(d.label), query: missingQuery(k, d.kind) };
    }
  }
  return out;
}

/** The pages Customise mode can work on, for the settings page. */
export function customisableModels() {
  return Object.keys(CRUDControllerConfig).filter((m) => knownModel(m) && !CRUDControllerConfig[m].customRoutes?.includes('read'));
}

// ── Changes ─────────────────────────────────────────────────────────────

const packIds = () => current.pack.reminders.map((r) => r.id);

/** Work out a change without saving it: { layer, summary } or a ChangeError. */
function plan(change) {
  return applyChange(current.company, { ...change, packIds: packIds() }, describe);
}

/** Make one change; it becomes a new version. */
async function apply(change, user) {
  const { layer, summary, key, id } = plan(change);
  await writeVersion({ pack: current.pack, company: layer, summary, user });
  return { ...snapshot(), summary, key, id };
}

/** The version a step back from `v` goes to (repeated Undo keeps going back). */
async function undoTarget(V, v) {
  const before = v.kind === 'undo' && v.restoredFrom != null ? v.restoredFrom - 1 : v.number - 1;
  if (before < 1) return null;
  return V.findOne({ number: before }).lean();
}

/** Put back how things were before the last change. */
async function undo(user) {
  const V = Version();
  const last = await V.findOne({}).sort({ number: -1 }).lean();
  if (!last) throw new ChangeError('There is nothing to undo.');
  if (last.kind === 'undo' && last.restoredFrom != null && last.restoredFrom < 1) throw new ChangeError('There is nothing more to undo.');
  const target = await undoTarget(V, last);
  const pack = target ? target.pack : emptyLayer();
  const company = target ? target.company : emptyLayer();
  const packs = target ? target.packs : [];
  const what = last.kind === 'undo' ? 'Undid another change' : `Undid: ${last.summary}`;
  await writeVersion({ pack, company, packs, summary: what, kind: 'undo', restoredFrom: target ? target.number : 0, user });
  return snapshot();
}

/** Go back to exactly how things were at version `number` (0 = as first installed). */
async function restore(number, user) {
  const n = Number.parseInt(number, 10);
  if (!Number.isFinite(n) || n < 0) throw new ChangeError('Choose a version to go back to.');
  let pack = emptyLayer();
  let company = emptyLayer();
  let packs = [];
  let when = 'as it was first set up';
  if (n > 0) {
    const target = await Version().findOne({ number: n }).lean();
    if (!target) throw new ChangeError('That version no longer exists.');
    ({ pack, company } = target);
    packs = target.packs || [];
    when = `how it was on ${new Date(target.createdAt).toLocaleString('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Europe/London' })}`;
  }
  await writeVersion({ pack, company, packs, summary: `Went back to ${when}`, kind: 'restore', restoredFrom: n, user });
  return snapshot();
}

/**
 * Put a starter pack's layer in place (phase 4c). The company layer is kept,
 * unless `company` is given: the company's own layer with the parts they
 * chose to give up for the pack's taken out (starterPackService decides).
 * `packs` records which packs the layer was built from.
 */
async function setPack(pack, user, summary = 'Switched on a starter pack', { packs = null, company = null } = {}) {
  const layer = normaliseLayer(pack);
  const problems = guardProblems(layer, describe);
  if (problems.length) throw new ChangeError(problems[0].why);
  await writeVersion({
    pack: layer,
    company: company ? normaliseLayer(company) : current.rawCompany,
    packs: packs || current.packs,
    summary,
    kind: 'pack',
    user,
  });
  return snapshot();
}

/** The newest versions first: { number, summary, kind, byName, createdAt }. */
async function history(limit = 50) {
  return Version().find({}).sort({ number: -1 }).limit(Math.min(200, Math.max(1, limit)))
    .select('number summary kind byName createdAt restoredFrom packs').lean();
}

// ── Preview: the effect of a change, from the company's real records ────

const plural = (n, one, many) => `${n} ${n === 1 ? one : many}`;

async function activeUsers() {
  const User = mdb.INTERNAL?.user;
  if (!User) return [];
  return User.find({ role: { $ne: 'none' } }).select('role roles customPermissions canSeeValues').lean();
}

/** How many people can open this model's pages at all. */
async function peopleWhoSee(model) {
  const users = await activeUsers();
  return users.filter((u) => {
    try { return rbac.canAccess(rbac.rolesOf(u), model, 'r', u.customPermissions || {}).allowed; } catch (_) { return false; }
  }).length;
}

/** People a reminder would go to. */
export async function reminderRecipients(roleKey) {
  const User = mdb.INTERNAL?.user;
  if (!User) return [];
  const q = roleKey === 'admin' || roleKey === 'accountant' ? { role: roleKey } : { roles: roleKey };
  return User.find(q).select('_id username').lean();
}

/** A nested detail's name as words: "contract.hours per week" reads "contract hours per week". */
const gapLabel = (label) => String(label || '').replace(/\./g, ' ').replace(/\s+/g, ' ').trim();

async function countWithValue(Model, keys) {
  if (!keys.length) return 0;
  const ors = keys.map((k) => ({ [k]: { $exists: true, $nin: [null, '', []] } }));
  // The raw collection: no casting, so "" and [] can be asked about on any kind of field.
  return Model.collection.countDocuments({ $or: ors });
}

/**
 * What a change would do, in sentences, worked out from the real records:
 * { summary, effects: [..], blocked: '' } — or blocked: why, when the
 * guardrails or the format refuse it. Nothing is saved.
 */
async function preview(change) {
  let planned;
  try {
    planned = plan(change);
  } catch (err) {
    if (err instanceof ChangeError) return { summary: '', effects: [], blocked: err.message };
    throw err;
  }
  const effects = [];
  const model = change.model;
  const Model = model ? modelFor(model) : null;
  const names = model ? thingNames(model) : null;
  try {
    switch (change.op) {
      case 'thing-name':
      case 'field-label':
      case 'section-label': {
        const n = await peopleWhoSee(model);
        effects.push(`${plural(n, 'person sees', 'people see')} ${names.many}; they will see the new name straight away.`);
        effects.push('Nothing is stored differently, and you can undo it.');
        break;
      }
      case 'field-hidden':
      case 'section-hidden': {
        const info = describe(model);
        const keys = change.op === 'field-hidden' ? [change.field] : (info.sectionFields[change.section] || []);
        if (change.hidden) {
          const people = await peopleWhoSee(model);
          const filled = await countWithValue(Model, keys);
          effects.push(`${plural(people, 'person', 'people')} would no longer see this.`);
          if (filled) effects.push(`${plural(filled, names.one.toLowerCase(), names.many.toLowerCase())} already ${filled === 1 ? 'has' : 'have'} something filled in here. It stays stored and comes back if you show it again.`);
          else effects.push(`None of your ${names.many.toLowerCase()} have anything filled in here yet.`);
        } else {
          effects.push('It shows again for everyone who could see it before, with everything that was filled in.');
        }
        break;
      }
      case 'section-order':
        effects.push(`Every ${names.one.toLowerCase()} page shows its parts in the new order.`);
        break;
      case 'detail-add': {
        const total = await Model.countDocuments({});
        effects.push(`All ${plural(total, names.one.toLowerCase(), names.many.toLowerCase())} get an empty “${String(change.label).trim()}” to fill in.`);
        effects.push('Nothing else about your records changes.');
        break;
      }
      case 'detail-choices':
        effects.push('The new choices can be picked straight away. Existing answers stay as they are.');
        break;
      case 'path': {
        const word = planned.layer.models?.[model]?.path;
        effects.push(word ? `${names.one} pages move to /${word}/… . Old links, bookmarks and emails keep working.` : `${names.one} pages go back to their usual address. Old links keep working.`);
        break;
      }
      case 'nav-label':
        effects.push('Everyone who has this item in their menu sees the new name.');
        break;
      case 'reminder-save': {
        const r = change.reminder || {};
        const info = describe(r.model);
        const gap = info.gaps?.[r.missing];
        const RModel = modelFor(r.model);
        const live = REMINDER_THINGS[r.model]?.live || {};
        const count = gap ? await RModel.countDocuments({ $and: [live, gap.query] }) : 0;
        const people = await reminderRecipients(r.who);
        const tn = thingNames(r.model);
        effects.push(`${reminderSentence(r, info)}`);
        effects.push(`Right now ${plural(count, tn.one.toLowerCase(), tn.many.toLowerCase())} ${count === 1 ? 'has' : 'have'} no ${String(gap?.label || '').toLowerCase()}.`);
        effects.push(people.length
          ? `${plural(people.length, 'person', 'people')} would get a task for each one, ${REMINDER_DAY[r.day]?.words}, until it is filled in.`
          : 'Nobody holds that role yet, so nobody would be reminded.');
        break;
      }
      case 'reminder-remove':
        effects.push('No more tasks are made for it. Tasks already made stay until someone closes them.');
        break;
      default:
        break;
    }
  } catch (err) {
    logger.warn(`[companyConfig] preview: ${err.message}`);
  }
  return { summary: planned.summary, effects, blocked: '' };
}

/** Reminder rules in force, with their sentences. */
function reminders() {
  return state.getMerged().reminders
    .filter((r) => r.model && r.missing)
    .map((r) => ({ ...r, on: r.on !== false, fromPack: packIds().includes(r.id), sentence: reminderSentence(r, describe(r.model)) }));
}

export default {
  load, current: snapshot, apply, undo, restore, setPack, history, preview, describe, thingNames, listTitle,
  customisableModels, whoOptions, reminders, reminderRecipients, ChangeError,
};
