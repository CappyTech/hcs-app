/**
 * starterPackService — starter packs (phase 4c): ready-made company setups,
 * written to the "starter pack" layer of the company config.
 *
 * The packs are in mongoose/config/starterPacksConfig.js. A company has one
 * base pack and any add-ons; a pack's `requires` are switched on with it.
 * Applying is one new config version (companyConfigService.setPack), so it
 * shows in the history and Undo puts back how things were.
 *
 * Applying, re-applying or upgrading a pack never overwrites the company's
 * own changes (the company layer wins over the pack). Where the two disagree
 * the Starter packs page shows both in plain words and keeps the company's,
 * unless the owner ticks "use the pack's" for that one thing.
 *
 * markExistingInstall() is the startup migration: an install that was in use
 * before starter packs existed is recorded as on the Construction pack, which
 * is exactly how the app behaved by default, so nothing changes for it.
 */
import mdb from './mongooseDatabaseService.js';
import companyConfig, { ChangeError } from './companyConfigService.js';
import state from './companyConfigState.js';
import { normaliseLayer, mergeLayers, emptyLayer, reminderSentence } from './companyConfigLayer.js';
import PACKS from '../config/starterPacksConfig.js';
import MODULES from '../config/modulesConfig.js';
import builtInViews from '../config/savedViewsConfig.js';
import accessGroups from '../config/accessGroupsConfig.js';
import listControllerConfig from '../config/listControllerConfig.js';
import CRUDControllerConfig from '../config/CRUDControllerConfig.js';
import moduleService from '../../services/moduleService.js';
import licenceService from '../../services/licenceService.js';
import logger from '../../services/loggerService.js';

export { ChangeError };
export const DEFAULT_BASE = 'construction';

const byId = new Map(PACKS.map((p) => [p.id, p]));
export const packById = (id) => byId.get(id) || null;
export const basePacks = () => PACKS.filter((p) => p.kind === 'base');
export const addOnPacks = () => PACKS.filter((p) => p.kind !== 'base');
export const allPacks = () => PACKS.slice();

const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ── Choosing packs ──────────────────────────────────────────────────────

/** Ids from a form value: 'a', ['a','b'] or 'a,b'. */
export function idList(raw) {
  const list = Array.isArray(raw) ? raw : String(raw || '').split(',');
  return [...new Set(list.map((x) => String(x).trim()).filter(Boolean))];
}

/**
 * The packs a choice switches on, in the order their layers stack: the base,
 * then add-ons in config order. Each is { id, version, auto } (auto: brought
 * in only because another pack requires it). Throws ChangeError in plain words.
 *
 * @param {{ base: string, addOns?: string[] }} choice
 * @param {object[]} [packs]  the pack definitions (tests pass their own)
 */
export function resolve(choice, packs = PACKS) {
  const index = new Map(packs.map((p) => [p.id, p]));
  const base = index.get(String(choice?.base || ''));
  if (!base || base.kind !== 'base') throw new ChangeError('Choose the kind of company you are first.');
  const chosen = new Set([base.id, ...idList(choice?.addOns)]);
  const picked = new Map();
  const visit = (id, auto, trail = []) => {
    const p = index.get(id);
    if (!p) throw new ChangeError('That starter pack doesn’t exist.');
    if (trail.includes(id)) throw new ChangeError(`The ${p.label} pack needs itself; it can’t be switched on.`);
    if (p.kind === 'base' && p.id !== base.id) {
      throw new ChangeError(`The ${p.label} pack is a kind of company of its own. Choose one kind of company.`);
    }
    if (picked.has(id)) {
      if (!auto) picked.get(id).auto = false;
      return;
    }
    picked.set(id, { id, version: p.version, auto });
    for (const r of p.requires || []) visit(r, !chosen.has(r), [...trail, id]);
  };
  visit(base.id, false);
  for (const id of chosen) if (id !== base.id) visit(id, false);
  const order = packs.map((p) => p.id);
  return [...picked.values()].sort((a, b) => {
    if (a.id === base.id) return -1;
    if (b.id === base.id) return 1;
    return order.indexOf(a.id) - order.indexOf(b.id);
  });
}

/** Which packs need this one (to say why it can't be taken off). */
export function neededBy(id, list, packs = PACKS) {
  const index = new Map(packs.map((p) => [p.id, p]));
  return list.filter((x) => (index.get(x.id)?.requires || []).includes(id)).map((x) => index.get(x.id).label);
}

/** The pack layer for a list of packs, stacked in order. */
export function buildLayer(list, packs = PACKS) {
  const index = new Map(packs.map((p) => [p.id, p]));
  return mergeLayers(...list.map((x) => index.get(x.id)?.layer || {}));
}

// ── The layer as plain entries ──────────────────────────────────────────

/**
 * Every setting in a layer as { path, value }: one entry per thing a person
 * could change (a name, a hidden field, a reminder, a module switch).
 * `path` is an array: ['models','site','fields','notes','label'].
 */
export function flatten(raw) {
  const l = normaliseLayer(raw);
  const out = [];
  const put = (path, value) => { if (value !== undefined) out.push({ path, value }); };
  for (const [m, v] of Object.entries(l.models)) {
    for (const k of ['one', 'many', 'path']) put(['models', m, k], v[k]);
    for (const [f, d] of Object.entries(v.fields || {})) for (const k of ['label', 'hidden']) put(['models', m, 'fields', f, k], d?.[k]);
    for (const [s, d] of Object.entries(v.sections || {})) for (const k of ['label', 'hidden']) put(['models', m, 'sections', s, k], d?.[k]);
    if (Array.isArray(v.sectionOrder)) put(['models', m, 'sectionOrder'], v.sectionOrder);
    for (const c of v.custom || []) if (c?.key) put(['models', m, 'custom', c.key], c);
  }
  for (const [slug, label] of Object.entries(l.nav)) put(['nav', slug], label);
  for (const r of l.reminders) if (r?.id) put(['reminders', r.id], r);
  for (const [id, on] of Object.entries(l.modules)) put(['modules', id], on);
  for (const [key, on] of Object.entries(l.views)) put(['views', key], on);
  for (const [slug, r] of Object.entries(l.roles)) for (const k of ['label', 'disabled']) put(['roles', slug, k], r?.[k]);
  return out;
}

export const keyOf = (path) => JSON.stringify(path);

/** What a company value overlaid on a pack value comes to (objects merge). */
const overlay = (packValue, companyValue) => (isPlain(packValue) && isPlain(companyValue) ? { ...packValue, ...companyValue } : companyValue);

/**
 * Where the company's own layer disagrees with a pack layer: each
 * { key, path, pack, company }. The company's value is what is in force.
 */
export function conflicts(packLayer, companyLayer) {
  const company = new Map(flatten(companyLayer).map((e) => [keyOf(e.path), e]));
  const out = [];
  for (const e of flatten(packLayer)) {
    const mine = company.get(keyOf(e.path));
    if (!mine) continue;
    if (same(overlay(e.value, mine.value), e.value)) continue;
    out.push({ key: keyOf(e.path), path: e.path, pack: e.value, company: overlay(e.value, mine.value) });
  }
  return out;
}

/** What changes between two pack layers: { added, changed, removed }, as entries. */
export function diff(fromLayer, toLayer) {
  const a = new Map(flatten(fromLayer).map((e) => [keyOf(e.path), e]));
  const b = new Map(flatten(toLayer).map((e) => [keyOf(e.path), e]));
  const added = [];
  const changed = [];
  const removed = [];
  for (const [k, e] of b) {
    if (!a.has(k)) added.push(e);
    else if (!same(a.get(k).value, e.value)) changed.push({ path: e.path, from: a.get(k).value, value: e.value });
  }
  for (const [k, e] of a) if (!b.has(k)) removed.push(e);
  return { added, changed, removed };
}

/** The company layer with the given settings taken out (the owner chose the pack's). */
export function dropFromCompany(companyLayer, keys) {
  const l = normaliseLayer(companyLayer);
  for (const key of keys) {
    let path;
    try { path = JSON.parse(key); } catch (_) { continue; }
    if (!Array.isArray(path) || !path.length) continue;
    const [top, a, b, c, d] = path;
    if (top === 'models' && l.models[a]) {
      const m = l.models[a];
      if (b === 'custom') m.custom = (m.custom || []).filter((x) => x.key !== c);
      else if ((b === 'fields' || b === 'sections') && m[b]?.[c]) {
        delete m[b][c][d];
        if (!Object.keys(m[b][c]).length) delete m[b][c];
      } else if (['one', 'many', 'path', 'sectionOrder'].includes(b)) delete m[b];
    } else if (top === 'nav') delete l.nav[a];
    else if (top === 'reminders') l.reminders = l.reminders.filter((r) => r.id !== a);
    else if (top === 'modules') delete l.modules[a];
    else if (top === 'views') delete l.views[a];
    else if (top === 'roles' && l.roles[a]) {
      delete l.roles[a][b];
      if (!Object.keys(l.roles[a]).length) delete l.roles[a];
    }
  }
  return l;
}

/**
 * The effect of a merged layer, in one comparable object: what each model
 * looks like, the menu, reminders, which modules the setup switches off,
 * which built-in views it hides and which job roles it changes. Two setups
 * with the same effect give deep-equal results, whatever is written in them.
 */
export function effectOf(merged) {
  const l = normaliseLayer(merged);
  const models = {};
  for (const [m, v] of Object.entries(l.models)) {
    const entry = {};
    for (const k of ['one', 'many', 'path']) if (v[k]) entry[k] = v[k];
    const fields = Object.fromEntries(Object.entries(v.fields || {}).filter(([, d]) => d?.label || d?.hidden));
    const sections = Object.fromEntries(Object.entries(v.sections || {}).filter(([, d]) => d?.label || d?.hidden));
    if (Object.keys(fields).length) entry.fields = fields;
    if (Object.keys(sections).length) entry.sections = sections;
    if (Array.isArray(v.sectionOrder)) entry.sectionOrder = v.sectionOrder;
    if ((v.custom || []).length) entry.custom = v.custom;
    if (Object.keys(entry).length) models[m] = entry;
  }
  const roles = {};
  for (const [slug, r] of Object.entries(l.roles)) {
    const def = accessGroups.defaultJobRoles[slug];
    if (!def) continue;
    const label = r.label && r.label !== def.label ? r.label : null;
    const disabled = typeof r.disabled === 'boolean' && r.disabled !== !!def.disabled ? r.disabled : null;
    if (label || disabled !== null) roles[slug] = { label, disabled };
  }
  return {
    models,
    nav: l.nav,
    reminders: l.reminders,
    modulesOff: Object.entries(l.modules).filter(([, on]) => on === false).map(([id]) => id).sort(),
    viewsHidden: Object.entries(l.views).filter(([, on]) => on === false).map(([k]) => k).sort(),
    roles,
  };
}

// ── Plain words ─────────────────────────────────────────────────────────

const moduleLabel = (id) => MODULES.find((m) => m.id === id)?.label || id;
const viewName = (key) => builtInViews.find((v) => v.key === key)?.name || key;
const roleLabel = (slug) => accessGroups.defaultJobRoles[slug]?.label || slug;

/** What a model is called in the code (before any pack or company names). */
export function codeNames(model) {
  const crud = CRUDControllerConfig[model] || {};
  const list = listControllerConfig[model] || {};
  const many = String(list.title || crud.title || model);
  const one = String(crud.title || many.replace(/ies$/, 'y').replace(/s$/, ''));
  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  return { one: cap(one), many: cap(many) };
}

function info(model) {
  try { return companyConfig.describe(model); } catch (_) { return { known: false }; }
}

/** One entry in words: { area, text }. `value` is what the setting is. */
export function words(path, value) {
  const [top, a, b, c, d] = path;
  if (top === 'modules') return { area: 'Parts of the app', text: `${moduleLabel(a)}: ${value ? 'on' : 'off'}` };
  if (top === 'views') return { area: 'Ready-made views', text: `“${viewName(a)}”: ${value ? 'offered' : 'not offered'}` };
  if (top === 'roles') {
    if (b === 'disabled') return { area: 'Job roles', text: `${roleLabel(a)}: ${value ? 'not offered when giving people roles' : 'offered'}` };
    return { area: 'Job roles', text: `${roleLabel(a)} is called “${value}”` };
  }
  if (top === 'nav') return { area: 'Names', text: `A menu item is called “${value}”` };
  if (top === 'reminders') {
    const r = isPlain(value) ? value : {};
    if (!r.model) return { area: 'Reminders', text: r.on === false ? 'A ready-made reminder is switched off' : 'A ready-made reminder is changed' };
    const text = reminderSentence(r, info(r.model));
    return { area: 'Reminders', text: r.on === false ? `Switched off: ${text}` : text };
  }
  if (top === 'models') {
    const names = codeNames(a);
    const i = info(a);
    if (b === 'one') return { area: 'Names', text: `One ${names.one.toLowerCase()} is called “${value}”` };
    if (b === 'many') return { area: 'Names', text: `${names.many} are called “${value}”` };
    if (b === 'path') return { area: 'Names', text: `${names.one} pages live at /${value}` };
    if (b === 'sectionOrder') return { area: 'Pages', text: `The parts of ${names.one.toLowerCase()} pages are in a different order` };
    if (b === 'custom') return { area: 'Pages', text: `${names.many} have an extra detail, “${value?.label || c}”${value?.hidden ? ' (hidden)' : ''}` };
    if (b === 'fields') {
      const label = i.fields?.[c]?.label || c;
      return d === 'hidden'
        ? { area: 'Pages', text: `“${label}” on ${names.many.toLowerCase()} is ${value ? 'hidden' : 'shown'}` }
        : { area: 'Names', text: `A detail on ${names.many.toLowerCase()} is called “${value}”` };
    }
    if (b === 'sections') {
      const label = i.sectionLabels?.[c] || c;
      return d === 'hidden'
        ? { area: 'Pages', text: `The “${label}” part of ${names.one.toLowerCase()} pages is ${value ? 'hidden' : 'shown'}` }
        : { area: 'Names', text: `A part of ${names.one.toLowerCase()} pages is called “${value}”` };
    }
  }
  return { area: 'Other', text: 'Another setting' };
}

const AREA_ORDER = ['Parts of the app', 'Names', 'Pages', 'Ready-made views', 'Job roles', 'Reminders', 'Other'];

/** Entries grouped for the page: [{ area, lines: [text] }]. */
export function grouped(entries) {
  const groups = new Map();
  for (const e of entries) {
    const w = words(e.path, e.value);
    if (!groups.has(w.area)) groups.set(w.area, []);
    groups.get(w.area).push(w.text);
  }
  return AREA_ORDER.filter((a) => groups.has(a)).map((area) => ({ area, lines: groups.get(area) }));
}

/** A value in words, for the "yours / the pack's" columns. */
export function valueWords(path, value) {
  return words(path, value).text;
}

// ── Checking a pack against the app ─────────────────────────────────────

/**
 * Take out anything in a pack layer the app can't use (an unknown module,
 * view or role; a reminder whose detail or recipient doesn't exist), so a
 * pack can never break a setup. Returns { layer, dropped: [why] }.
 */
export function checkLayer(raw, { describe = info } = {}) {
  const layer = normaliseLayer(raw);
  const dropped = [];
  for (const id of Object.keys(layer.modules)) {
    if (!MODULES.some((m) => m.id === id)) { delete layer.modules[id]; dropped.push(`module ${id}`); }
  }
  for (const key of Object.keys(layer.views)) {
    if (!builtInViews.some((v) => v.key === key)) { delete layer.views[key]; dropped.push(`view ${key}`); }
  }
  for (const slug of Object.keys(layer.roles)) {
    if (!accessGroups.defaultJobRoles[slug]) { delete layer.roles[slug]; dropped.push(`role ${slug}`); }
  }
  layer.reminders = layer.reminders.filter((r) => {
    if (!r.model) return true; // switching off another pack's reminder
    const i = describe(r.model);
    const ok = i?.known && i.gaps?.[r.missing] && i.who?.[r.who];
    if (!ok) dropped.push(`reminder ${r.id}`);
    return ok;
  });
  for (const m of Object.keys(layer.models)) {
    if (!describe(m)?.known) { delete layer.models[m]; dropped.push(`page ${m}`); }
  }
  return { layer, dropped };
}

// ── State, preview and apply ────────────────────────────────────────────

/** The company's own module switches, where they differ from what a pack layer says. */
export function moduleConflicts(packLayer) {
  const out = [];
  for (const [id, packOn] of Object.entries(normaliseLayer(packLayer).modules)) {
    const own = moduleService.companySwitch(id);
    if (own !== null && own !== packOn) out.push({ id, label: moduleLabel(id), pack: packOn, company: own });
  }
  return out;
}

/** Modules a pack needs that this deployment's licence doesn't include. */
function licenceWarnings(list) {
  const out = [];
  for (const x of list) {
    for (const id of packById(x.id)?.needsModules || []) {
      const mod = MODULES.find((m) => m.id === id);
      if (mod?.licensed && !licenceService.allowsModule(id)) {
        out.push(`${packById(x.id).label} needs ${mod.label}, which your licence doesn’t include. It will stay off until it does.`);
      }
    }
  }
  return out;
}

const sentenceOf = (list) => list.filter((x) => !x.auto).map((x) => packById(x.id)?.label || x.id).join(' + ');

/** Which packs the company is on, and what is new since. */
export function status() {
  const cur = companyConfig.current();
  const packs = (cur.packs || []).map((x) => {
    const p = packById(x.id);
    return {
      ...x,
      label: p?.label || x.id,
      kind: p?.kind || 'add-on',
      known: Boolean(p),
      latest: p?.version || x.version,
      updateReady: Boolean(p && p.version > x.version),
      neededBy: neededBy(x.id, cur.packs || []),
    };
  });
  const base = packs.find((x) => x.kind === 'base') || null;
  const companyEntries = flatten(cur.company);
  const ownModules = MODULES
    .map((m) => ({ id: m.id, label: m.label, own: moduleService.companySwitch(m.id) }))
    .filter((m) => m.own !== null);
  return {
    packs,
    base,
    addOns: packs.filter((x) => x.kind !== 'base'),
    chosenAddOns: packs.filter((x) => x.kind !== 'base' && !x.auto).map((x) => x.id),
    updateReady: packs.some((x) => x.updateReady),
    companyChanges: grouped(companyEntries),
    companyChangeCount: companyEntries.length,
    ownModules,
    version: cur.number,
  };
}

/**
 * Everything the page shows before applying a choice, worked out without
 * saving anything: what it switches on, what changes from now, where the
 * company's own changes differ (kept unless they choose the pack's).
 */
export function plan(choice) {
  const list = resolve(choice);
  const { layer, dropped } = checkLayer(buildLayer(list));
  if (dropped.length) logger.warn(`[starterPacks] left out of the pack layer: ${dropped.join(', ')}`);
  const cur = companyConfig.current();
  const change = diff(cur.pack, layer);
  // A module the old pack switched on and the new one says nothing about is
  // still on (on is the usual): not a change anyone would see.
  change.removed = change.removed.filter((e) => !(e.path[0] === 'modules' && e.value === true));
  const clashes = conflicts(layer, cur.company).map((c) => ({
    ...c,
    packWords: valueWords(c.path, c.pack),
    companyWords: valueWords(c.path, c.company),
  }));
  const packs = list.map((x) => ({ ...x, ...(packById(x.id) || {}), auto: x.auto }));
  return {
    list,
    packs,
    layer,
    title: sentenceOf(list),
    switchesOn: grouped(flatten(layer)),
    change: {
      added: grouped(change.added),
      changed: grouped(change.changed.map((e) => ({ path: e.path, value: e.value }))),
      removed: grouped(change.removed),
      none: !change.added.length && !change.changed.length && !change.removed.length,
    },
    conflicts: clashes,
    moduleConflicts: moduleConflicts(layer),
    warnings: licenceWarnings(list),
    same: same(list.map((x) => [x.id, x.version]), (cur.packs || []).map((x) => [x.id, x.version])) && !change.added.length && !change.changed.length && !change.removed.length,
  };
}

/**
 * Apply a choice of packs: one new config version. The company layer is kept
 * whole, except for the settings listed in `usePack` (conflict keys from
 * plan()), where the owner chose the pack's value over their own.
 */
export async function apply(choice, { usePack = [] } = {}, user = null) {
  const p = plan(choice);
  const allowed = new Set(p.conflicts.map((c) => c.key));
  const giveUp = idList(usePack).filter((k) => allowed.has(k));
  const company = giveUp.length ? dropFromCompany(companyConfig.current().company, giveUp) : null;
  const before = companyConfig.current().packs || [];
  const verb = !before.length ? 'Switched on' : same(before.map((x) => x.id).sort(), p.list.map((x) => x.id).sort()) ? 'Updated' : 'Changed to';
  const summary = `${verb} the ${p.title} starter pack${p.list.filter((x) => !x.auto).length > 1 ? 's' : ''}${giveUp.length ? ` (used the pack’s ${giveUp.length === 1 ? 'setting' : 'settings'} in ${giveUp.length} place${giveUp.length === 1 ? '' : 's'})` : ''}`;
  const snap = await companyConfig.setPack(p.layer, user, summary, { packs: p.list, company });
  return { ...snap, summary, plan: p };
}

/** Undo the last change, if it was a starter pack change. */
export async function undoLast(user = null) {
  const [last] = await companyConfig.history(1);
  if (!last) throw new ChangeError('There is nothing to undo.');
  if (last.kind !== 'pack') throw new ChangeError('The last change wasn’t a starter pack. Undo it under Settings › How things work › Names, details and the order of things.');
  return companyConfig.undo(user);
}

/**
 * Startup migration (idempotent): an install that was in use before starter
 * packs is recorded as on the Construction pack. The company layer is kept
 * exactly as it is, and the Construction pack is the code defaults written
 * out, so what everyone sees does not change. A fresh install (no users yet)
 * is left for the setup page, which asks which pack to start from.
 *
 * Returns 'recorded' | 'already' | 'fresh' | 'unavailable'.
 */
export async function markExistingInstall({ log = logger } = {}) {
  const User = mdb.INTERNAL?.user;
  if (!User || !mdb.INTERNAL?.companyConfigVersion) return 'unavailable';
  await companyConfig.load();
  const cur = companyConfig.current();
  if ((cur.packs || []).length) return 'already';
  if ((await User.countDocuments({})) === 0) return 'fresh';
  const list = resolve({ base: DEFAULT_BASE });
  const { layer } = checkLayer(buildLayer(list));
  // A pack layer written before 4c (setPack existed, nothing called it) is
  // kept underneath, so even then nothing in force changes.
  const pack = flatten(cur.pack).length ? mergeLayers(cur.pack, layer) : layer;
  const before = effectOf(state.getMerged());
  const after = effectOf(mergeLayers(pack, cur.company));
  if (!same(before, after)) {
    log.warn('[starterPacks] recording the Construction pack would change this setup; left as it is');
    return 'unchanged-setup';
  }
  await companyConfig.setPack(pack, null, 'Recorded the Construction starter pack (how the app already worked; nothing changed)', { packs: list });
  log.info('[starterPacks] existing install recorded as on the Construction starter pack');
  return 'recorded';
}

export default {
  DEFAULT_BASE, packById, basePacks, addOnPacks, allPacks, idList, resolve, neededBy, buildLayer, flatten, keyOf,
  conflicts, diff, dropFromCompany, effectOf, words, grouped, valueWords, checkLayer, codeNames, moduleConflicts,
  status, plan, apply, undoLast, markExistingInstall, emptyLayer,
};
