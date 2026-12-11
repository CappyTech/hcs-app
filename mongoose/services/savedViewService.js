import crypto from 'crypto';
import mdb from './mongooseDatabaseService.js';
import registry from '../config/overviews/index.js';
import rbac from '../config/rolePermissionsConfig.js';
import builtInViews from '../config/savedViewsConfig.js';
import listControllerConfig from '../config/listControllerConfig.js';
import { listPathFor } from './listPathService.js';
import { canUserOpenPath } from './overviewAccess.js';
import modules from '../../services/moduleService.js';
import staffologyMode from '../../services/staffologyModeService.js';
import { scopeQuery as realScopeQuery } from '../../services/dataScopingService.js';
import logger from '../../services/loggerService.js';
import companyConfigState from './companyConfigState.js';

/**
 * Saved views: a list page's state under a plain name.
 *
 * A view stores the list's address and a cleaned query string, nothing else.
 * Opening one (GET /views/:uuid) redirects to that address, so the list's own
 * route guard, model rule and data scoping decide what it shows: a view can
 * never show more than the list would to the same person. On top of that a
 * view is only offered (overviews, nav, search, /views) to people who may
 * open its list, by the same model rule the list routes use.
 *
 * Who may do what:
 *   personal  its owner sees, changes and deletes it
 *   shared    everyone who may open the list sees it; changing, deleting or
 *             sharing one needs the /views/share route (admin by default,
 *             grantable per person or job role)
 *   builtin   config/savedViewsConfig.js, seeded at startup, never edited
 */

export const SHARE_ROUTE = '/views/share';
export const NAME_MAX = 80;
export const NAV_LIMIT = 12;

// The list-page parameters a view may keep. Paging and CSV export are not state.
const PARAM = /^(search|sort|order|tab|layout|view|cols|limit|f_[A-Za-z0-9_.]{1,60}(_from|_to)?)$/;
const VALUE_MAX = 200;

const Model = () => mdb.INTERNAL?.savedView || null;
const idOf = (v) => (v && v._id ? String(v._id) : v ? String(v) : null);

// ── Query strings ─────────────────────────────────────────────────────────
/**
 * Keep only list state from a query (an object such as req.query, or a
 * string), as a stable query string. Unknown keys, empty values, paging and
 * over-long values are dropped. `cols` given as several values is joined.
 */
export function cleanQuery(input) {
  let entries;
  if (typeof input === 'string') entries = [...new URLSearchParams(input.replace(/^\?/, '')).entries()];
  else entries = Object.entries(input || {}).flatMap(([k, v]) => (Array.isArray(v) ? (k === 'cols' ? [[k, v.join(',')]] : [[k, v[v.length - 1]]]) : [[k, v]]));
  const out = new URLSearchParams();
  for (const [k, raw] of entries) {
    if (!PARAM.test(k) || raw === undefined || raw === null || typeof raw === 'object') continue;
    const v = String(raw).trim();
    if (!v || v.length > VALUE_MAX) continue;
    if (k === 'order' && !['asc', 'desc'].includes(v)) continue;
    if (k === 'sort' && !/^[A-Za-z0-9_.]+$/.test(v)) continue;
    if (k === 'cols' && !/^[A-Za-z0-9_.,]+$/.test(v)) continue;
    if (k === 'limit' && !/^\d{1,3}$/.test(v)) continue;
    out.set(k, v);
  }
  const keys = [...out.keys()].sort();
  const sorted = new URLSearchParams();
  for (const k of keys) sorted.set(k, out.get(k));
  return sorted.toString();
}

/** The chosen columns from `cols` (a CSV string or repeated values), or null. */
export function parseCols(raw) {
  if (raw === undefined || raw === null || raw === '') return null;
  const list = (Array.isArray(raw) ? raw : String(raw).split(','))
    .map((s) => String(s).trim()).filter((s) => /^[A-Za-z0-9_.]+$/.test(s));
  return list.length ? [...new Set(list)] : null;
}

/**
 * The list's headers narrowed to the chosen columns, in the chosen order.
 * Unknown names are ignored; choosing none that exist keeps every header.
 */
export function pickColumns(headers, raw) {
  const cols = parseCols(raw);
  if (!cols || !Array.isArray(headers)) return headers;
  const byKey = new Map(headers.map((h) => [h.key, h]));
  const picked = cols.map((c) => byKey.get(c)).filter(Boolean);
  return picked.length ? picked : headers;
}

// ── Where a view belongs ──────────────────────────────────────────────────
/** The overview area a list sits in: the top of its node's primary-parent chain. */
export function areaFor(list) {
  let node = registry.getNodeForList(list);
  for (let hops = 0; node && hops < 10; hops++) {
    const parent = (node.parents || [])[0];
    if (!parent) return null;
    if (registry.getArea(parent)) return parent;
    node = registry.getNode(parent);
  }
  return null;
}

/** Where a list lives and what it lists. */
export function listInfo(list) {
  const node = registry.getNodeForList(list);
  const config = listControllerConfig[list] || {};
  const model = node?.model || config.aliasOf || list;
  const path = node?.listPath || listPathFor(list, config);
  return { node, model, path, label: node?.label?.many || config.title || list };
}

/** The address that opens a view: its list with the stored query, marked with the view. */
export function hrefFor(view) {
  const q = new URLSearchParams(view.query || '');
  q.set('sv', view.uuid);
  return `${view.path}?${q.toString()}`;
}

// ── Permissions ───────────────────────────────────────────────────────────
export function canShare(user) {
  if (!user) return false;
  return rbac.canAccessRoute(rbac.rolesOf(user), SHARE_ROUTE, user.customPermissions || {});
}

/** May this person change or delete the view? Built-ins: nobody. */
export function canManage(user, view) {
  if (!user || !view || view.scope === 'builtin') return false;
  if (view.scope === 'personal') return idOf(view.ownerId) === idOf(user._id);
  return canShare(user);
}

/** May this person see the view at all (before the list rule)? */
export function canSee(user, view) {
  if (!user || !view) return false;
  if (view.scope === 'personal') return idOf(view.ownerId) === idOf(user._id);
  return true;
}

/**
 * The list rule, as the list routes apply it: the module is on, the model
 * rule allows listing (or the route, for a route-guarded node), and data
 * scoping resolves (null means "own records only, but not linked to one").
 */
export function createAccess({ scopeQuery = realScopeQuery } = {}) {
  return async function canOpenList(req, view, cache = new Map()) {
    const user = req.user;
    if (!user || !view?.model) return false;
    const key = `${view.list}:${view.model}`;
    if (cache.has(key)) return cache.get(key);
    let ok = false;
    try {
      const node = registry.getNodeForList(view.list);
      if (!modules.isModelEnabled(view.model) || staffologyMode.hidesModel(view.model)) ok = false;
      else if (!modules.isPathEnabled(view.path) || staffologyMode.hidesPath(view.path)) ok = false;
      else if (node?.listRoute) ok = canUserOpenPath(user, node.listRoute);
      else if (rbac.canAccess(rbac.rolesOf(user), view.model, 'l', user.customPermissions || {}).allowed) {
        ok = (await scopeQuery(req, view.model, 'l')) !== null;
      }
    } catch (err) {
      logger.warn(`[savedView] access check for ${view.list} failed: ${err.message}`);
      ok = false;
    }
    cache.set(key, ok);
    return ok;
  };
}
const canOpenList = createAccess();

// ── Reading ───────────────────────────────────────────────────────────────
const SCOPE_RANK = { builtin: 0, shared: 1, personal: 2 };
const sortViews = (a, b) => (SCOPE_RANK[a.scope] - SCOPE_RANK[b.scope])
  || ((a.order ?? 100) - (b.order ?? 100))
  || String(a.name).localeCompare(String(b.name));

function decorate(view, user) {
  const info = listInfo(view.list);
  return {
    uuid: view.uuid,
    name: view.name,
    description: view.description || '',
    list: view.list,
    model: view.model,
    path: view.path,
    query: view.query || '',
    scope: view.scope,
    href: hrefFor(view),
    area: areaFor(view.list),
    listLabel: info.label,
    icon: info.node?.icon || 'bi-bookmark',
    mine: view.scope === 'personal',
    canManage: canManage(user, view),
  };
}

/**
 * Every view this person may open, decorated and sorted (built-in, shared,
 * then their own). `area` or `list` narrows it.
 */
export async function visibleViews(req, { area = null, list = null, access = canOpenList } = {}) {
  const M = Model();
  if (!M || !req.user) return [];
  let docs;
  try {
    const filter = { $or: [{ scope: { $in: ['builtin', 'shared'] } }, { scope: 'personal', ownerId: req.user._id }] };
    if (list) filter.list = list;
    docs = await M.find(filter).lean();
  } catch (err) {
    logger.warn(`[savedView] read failed: ${err.message}`);
    return [];
  }
  const cache = new Map();
  const out = [];
  const packViews = companyConfigState.getMerged()?.views || {};
  for (const d of docs.sort(sortViews)) {
    // A built-in view the starter pack doesn't offer (e.g. site views in a
    // general business). Copies people saved of it stay theirs.
    if (d.scope === 'builtin' && packViews[d.builtInKey] === false) continue;
    if (!canSee(req.user, d)) continue;
    if (!(await access(req, d, cache))) continue;
    const v = decorate(d, req.user);
    if (area && v.area !== area) continue;
    out.push(v);
  }
  return out;
}

/** Views grouped by area, in area order, for /views. */
export function groupByArea(views) {
  const groups = registry.listAreas().map((a) => ({ key: a.id, label: a.label, icon: a.icon || 'bi-grid', views: [] }));
  const byKey = new Map(groups.map((g) => [g.key, g]));
  const other = { key: 'other', label: 'Other lists', icon: 'bi-list-ul', views: [] };
  for (const v of views) (byKey.get(v.area) || other).views.push(v);
  return [...groups, other].filter((g) => g.views.length);
}

/** Views whose name or list matches a search term, for /search. */
export async function match(req, q, { limit = 8 } = {}) {
  const term = String(q || '').trim().toLowerCase();
  if (term.length < 2) return [];
  const views = await visibleViews(req);
  return views
    .filter((v) => `${v.name} ${v.description} ${v.listLabel}`.toLowerCase().includes(term))
    .slice(0, limit);
}

/** The views offered in the navigation: the person's own first, then shared, then built-in. */
export async function navViews(req) {
  const views = await visibleViews(req);
  const rank = { personal: 0, shared: 1, builtin: 2 };
  return views.sort((a, b) => rank[a.scope] - rank[b.scope]).slice(0, NAV_LIMIT)
    .map((v) => ({ label: v.name, title: v.listLabel, href: v.href, icon: 'bi-bookmark-star' }));
}

async function findOne(uuid) {
  const M = Model();
  if (!M || typeof uuid !== 'string' || !/^[0-9a-f-]{36}$/i.test(uuid)) return null;
  return M.findOne({ uuid }).lean();
}

/**
 * For a list page: the view being shown (?sv=), whether this person may save
 * shared views, and the cleaned current state to save.
 */
export async function listContext(req, { list, model }) {
  if (!req.user) return null;
  const info = listInfo(list);
  let current = null;
  if (typeof req.query?.sv === 'string') {
    const doc = await findOne(req.query.sv).catch(() => null);
    if (doc && doc.list === list && canSee(req.user, doc)) current = decorate(doc, req.user);
  }
  const query = cleanQuery(req.query);
  return {
    list,
    model: model || info.model,
    path: String(req.originalUrl || req.path || info.path).split('?')[0],
    query,
    current,
    // The stored state differs from the page: offer to update the view
    changed: Boolean(current && current.query !== query),
    canShare: canShare(req.user),
    cols: parseCols(req.query?.cols),
  };
}

// ── Writing ───────────────────────────────────────────────────────────────
const flag = (v) => {
  const x = Array.isArray(v) ? v[v.length - 1] : v;
  return x === 'on' || x === 'true' || x === true;
};

function cleanName(name) {
  const n = String(name || '').replace(/\s+/g, ' ').trim();
  if (!n) throw new Error('Give the view a name.');
  if (n.length > NAME_MAX) throw new Error(`Keep the name to ${NAME_MAX} characters.`);
  return n;
}

function cleanPath(path, list) {
  const p = String(path || '').trim();
  if (!/^\/[A-Za-z0-9/_-]{1,120}$/.test(p) || p.startsWith('//')) return listInfo(list).path;
  return p;
}

/** Save the page's state as a new view. Returns the decorated view. */
export async function create(req, body = {}) {
  const M = Model();
  if (!M) throw new Error('Saved views are unavailable (no database connection).');
  const list = String(body.list || '');
  if (!/^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(list)) throw new Error('That list cannot be saved as a view.');
  const info = listInfo(list);
  const shared = flag(body.shared);
  if (shared && !canShare(req.user)) throw new Error('You may not share views with the company.');
  const doc = {
    name: cleanName(body.name),
    list,
    model: info.model,
    path: cleanPath(body.path, list),
    query: cleanQuery(String(body.query || '')),
    scope: shared ? 'shared' : 'personal',
    ownerId: req.user._id,
  };
  if (!(await canOpenList(req, doc))) throw new Error('You cannot open that list.');
  const saved = await M.create(doc);
  return decorate(saved.toObject(), req.user);
}

/**
 * Change a view: rename it, move it to the page's current state (`query`),
 * or share/unshare it. Only its owner (personal) or a sharer (shared).
 */
export async function update(req, uuid, body = {}) {
  const M = Model();
  const view = await findOne(uuid);
  if (!view || !canManage(req.user, view)) throw new Error('That view cannot be changed.');
  const set = {};
  if (body.name !== undefined) set.name = cleanName(body.name);
  if (body.query !== undefined) set.query = cleanQuery(String(body.query));
  if (body.shared !== undefined) {
    const shared = flag(body.shared);
    if (shared !== (view.scope === 'shared')) {
      if (!canShare(req.user)) throw new Error('You may not share views with the company.');
      set.scope = shared ? 'shared' : 'personal';
      if (!shared) set.ownerId = req.user._id;
    }
  }
  if (!Object.keys(set).length) return decorate(view, req.user);
  const next = await M.findOneAndUpdate({ uuid }, { $set: set }, { returnDocument: 'after', runValidators: true }).lean();
  return decorate(next, req.user);
}

export async function remove(req, uuid) {
  const M = Model();
  const view = await findOne(uuid);
  if (!view || !canManage(req.user, view)) throw new Error('That view cannot be deleted.');
  await M.deleteOne({ uuid });
  return view;
}

/** The view to open, if this person may see it (the list's guards do the rest). */
export async function forOpening(req, uuid) {
  const view = await findOne(uuid);
  if (!view || !canSee(req.user, view)) return null;
  return view;
}

// ── Built-in views ────────────────────────────────────────────────────────
/** The documents the built-in config describes. Pure. */
export function builtInDocs(config = builtInViews) {
  return config.map((v, i) => {
    const info = listInfo(v.list);
    return {
      builtInKey: v.key,
      name: v.name,
      description: v.description || '',
      list: v.list,
      model: info.model,
      path: info.path,
      query: cleanQuery(v.query || {}),
      scope: 'builtin',
      ownerId: null,
      order: i,
    };
  });
}

/**
 * Make the stored built-in views match the config: upsert each by key and
 * delete built-ins no longer listed. Safe to run on every start.
 */
export async function seedBuiltIns(M = Model(), config = builtInViews) {
  if (!M) return { upserted: 0, removed: 0 };
  const docs = builtInDocs(config);
  const keys = docs.map((d) => d.builtInKey);
  let upserted = 0;
  for (const d of docs) {
    const r = await M.updateOne(
      { builtInKey: d.builtInKey },
      { $set: d, $setOnInsert: { uuid: crypto.randomUUID() } },
      { upsert: true, runValidators: true },
    );
    upserted += r.upsertedCount || 0;
  }
  const removed = await M.deleteMany({ scope: 'builtin', builtInKey: { $nin: keys } });
  return { upserted, removed: removed.deletedCount || 0 };
}

export default {
  SHARE_ROUTE, NAME_MAX, NAV_LIMIT,
  cleanQuery, parseCols, pickColumns, areaFor, listInfo, hrefFor,
  canShare, canManage, canSee, createAccess, canOpenList,
  visibleViews, groupByArea, match, navViews, listContext,
  create, update, remove, forOpening, builtInDocs, seedBuiltIns,
};
export { canOpenList };
