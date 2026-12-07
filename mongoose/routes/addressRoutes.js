/**
 * addressRoutes — friendly record addresses, and redirects from the old ones.
 *
 *   GET /sites                    → the list (rewritten to the list route when renamed)
 *   GET /sites/new                → /site/create
 *   GET /sites/<ref>              → /site/read/<uuid>
 *   GET /sites/<ref>/edit         → /site/update/<uuid>
 *   GET /sites/<ref>/edit/<sec>   → /site/<uuid>/section/<sec>  (one section's editor)
 *
 * The friendly routes don't render anything themselves: they find the record
 * by its ref (slug, uuid or an old slug), rewrite the request to the old
 * internal address and hand it on, so the very same guards, data scoping and
 * controllers run as before. Nothing is duplicated, and RBAC can't drift.
 *
 * The old addresses (/site/read/<uuid>, /site/update/<uuid>, /site/create and
 * a renamed list) answer 301 to the new ones, so emails, bookmarks and tasks
 * keep working. Only GETs move: the forms still post to /site and /site/<uuid>
 * and delete stays at /site/delete/<uuid>, so no CSRF token or method changes.
 *
 * Mounted first in appRouter (after the login guard), so a rewritten request
 * passes every router after it, custom ones included, and never meets these
 * redirects again.
 *
 * Path names: mongoose/config/addressConfig.js (RECORD_ADDRESSES renames them).
 * A company can also rename them in Customise mode; that wins, applies at once
 * (the address routes are rebuilt), and every path it used before keeps
 * redirecting to the current one.
 */
import express from 'express';
import crudController, { registerModelHandlers, modelsLoaded } from '../controllers/CRUDController.js';
import crudConfig from '../config/CRUDControllerConfig.js';
import listControllerConfig from '../config/listControllerConfig.js';
import { listPathFor } from '../services/listPathService.js';
import { parseRenames } from '../config/addressConfig.js';
import { findByRef } from '../services/slugService.js';
import { setAddresses, linkTo, naturalKeyFor } from '../../services/linkService.js';
import { canUseAction } from './CRUDRoutes.js';
import mdb from '../services/mongooseDatabaseService.js';
import rbac from '../config/rolePermissionsConfig.js';
import { scopeQuery, matchesFilter } from '../../services/dataScopingService.js';
import configService from '../../services/configService.js';
import authService from '../../services/authService.js';
import moduleService from '../../services/moduleService.js';
import staffologyMode from '../../services/staffologyModeService.js';
import logger from '../../services/loggerService.js';
import companyState from '../services/companyConfigState.js';

const router = express.Router();

const UUID_LIKE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const SECTION = /^[a-z][a-z0-9_-]{0,63}$/i;

/** The query string of the request, with its leading '?', or ''. */
const queryOf = (req) => {
  const i = req.originalUrl.indexOf('?');
  return i === -1 ? '' : req.originalUrl.slice(i);
};

// The app-wide path gates ran on the friendly address, before this router.
// They match by path prefix (routeAccess '/attendance', a module's '/vehicle',
// Staffology's pay-run pages), so they run again on the internal address:
// a request must pass whatever the old address would have had to pass.
const PATH_GATES = [moduleService.gate, staffologyMode.gate, authService.ensureRouteAccess];

/** Hand the request on as if it had asked for `path` (keeps its query). */
function rewrite(req, next, path) {
  req.friendlyAddress = req.originalUrl;
  req.url = path + queryOf(req);
  const res = req.res;
  let i = 0;
  const step = (err) => {
    if (err) return next(err);
    const gate = PATH_GATES[i++];
    if (!gate) return next('router');
    try {
      return gate(req, res, step);
    } catch (e) {
      return next(e);
    }
  };
  step();
}

const permanent = (res, location) => res.redirect(301, location);

// Labels the sitemap reads: a rewrite opens another route (and has its
// access), a redirect deliberately shadows the old route it replaces.
const mark = (fn, kind, to) => Object.assign(fn, { __address: { kind, to } });

function modelFor(originalModel) {
  const want = String(originalModel).toLowerCase();
  for (const ns of ['INTERNAL', 'REST']) {
    const bucket = mdb[ns] || {};
    const key = Object.keys(bucket).find((k) => k.toLowerCase() === want && typeof bucket[k]?.find === 'function');
    if (key) return bucket[key];
  }
  return null;
}

/**
 * May this person be told the record's slug (its name)? Only if the page
 * would open for them: the route guards, and for an own-records-only role the
 * same ownership check the read page makes. Otherwise redirects use the uuid
 * and the page itself answers 403.
 */
async function mayReveal(req, originalModel, action, Model, uuid) {
  if (!req.user || !canUseAction(req.user, originalModel, action, req.path)) return false;
  const roles = rbac.rolesOf(req.user);
  if (roles.includes('admin')) return true;
  const { ownOnly } = rbac.canAccess(roles, originalModel, 'r', req.user.customPermissions || {});
  if (!ownOnly) return true;
  const filter = await scopeQuery(req, originalModel, 'r');
  if (!filter) return false;
  const item = await Model.findOne({ uuid }).lean();
  return !!item && matchesFilter(item, filter);
}

// segment → { prefix, listPath, originalModel }
const entries = new Map();
const takenPrefixes = new Set();
const routedModels = new Set();
const pendingFormer = [];

/**
 * The friendly path for a model, or null when it shouldn't have one: only a
 * model whose list sits at a single path word gets one, and never a path
 * another model's records already use.
 */
function prefixFor(seg, originalModel, renames) {
  if (seg.includes('/')) return null;
  const listPath = listPathFor(originalModel);
  const prefix = renames[seg] || listPath;
  if (!/^\/[a-z0-9-]+$/.test(prefix)) return null;
  if (takenPrefixes.has(prefix)) return null;
  return prefix;
}

function addRoutes(seg, originalModel, prefix, listPath, { canCreate, canUpdate }) {
  const Model = modelFor(originalModel);

  // Resolve the ref in the address to the record's uuid, or let the request
  // fall through (another route under the same path, or the 404 page).
  // The internal address a friendly one opens: /site/read/<uuid>, or for one
  // section the section endpoint /site/<uuid>/section/<key>.
  // The uuid is encoded: a stored one that isn't a uuid (startup repairs
  // those, see uuidRepairService) must still make a path, not a 404.
  const internal = (action, uuid, section) => (section
    ? `/${seg}/${encodeURIComponent(uuid)}/section/${encodeURIComponent(section)}`
    : `/${seg}/${action}/${encodeURIComponent(uuid)}`);

  const resolve = (action) => async (req, res, next) => {
    const ref = req.params.ref;
    const section = action === 'update' ? req.params.section : undefined;
    try {
      const naturalKey = naturalKeyFor(seg);
      const found = Model ? await findByRef(Model, ref, { naturalKey }) : null;
      if (!found) {
        // An unknown uuid still goes to the page, which answers "not found"
        // as it always has.
        if (UUID_LIKE.test(ref)) return rewrite(req, next, internal(action, ref.toLowerCase(), section));
        return next();
      }
      const { item, via } = found;
      // One address per record: a uuid or old slug moves to the current slug,
      // but only for someone the page would let in, so the redirect never
      // tells anyone else what the record is called.
      if (item.slug && via !== 'slug' && req.method === 'GET'
        && await mayReveal(req, originalModel, action, Model, item.uuid)) {
        const to = action === 'update'
          ? linkTo({ model: seg, uuid: item.uuid, slug: item.slug }, null, 'update', { section })
          : linkTo({ model: seg, uuid: item.uuid, slug: item.slug });
        return permanent(res, to + queryOf(req));
      }
      // The page finds a record by uuid, natural key or _id: hand it the uuid
      // when it is one, else the key it was found by.
      const pageRef = UUID_LIKE.test(String(item.uuid || '')) ? item.uuid
        : (naturalKey && item[naturalKey] != null && item[naturalKey] !== '' ? String(item[naturalKey]) : String(item._id));
      return rewrite(req, next, internal(action, pageRef, section));
    } catch (err) {
      logger.error(`[address] ${seg} ${ref}: ${err.message}`);
      return next(err);
    }
  };

  const checkSection = (req, res, next) => (SECTION.test(req.params.section) ? next() : next('route'));

  // Renamed list: the new name serves it, the old one redirects.
  if (prefix !== listPath) {
    router.get(prefix, mark((req, res, next) => rewrite(req, next, listPath), 'rewrite', listPath));
    router.get(listPath, mark((req, res) => permanent(res, prefix + queryOf(req)), 'redirect', prefix));
  }
  if (canCreate) router.get(`${prefix}/new`, mark((req, res, next) => rewrite(req, next, `/${seg}/create`), 'rewrite', `/${seg}/create`));
  router.get(`${prefix}/:ref`, mark(resolve('read'), 'rewrite', `/${seg}/read/:uuid`));
  if (canUpdate) {
    router.get(`${prefix}/:ref/edit`, mark(resolve('update'), 'rewrite', `/${seg}/update/:uuid`));
    router.get(`${prefix}/:ref/edit/:section`, checkSection, mark(resolve('update'), 'rewrite', `/${seg}/:uuid/section/:section`));
  }

  // Old addresses → new ones.
  const oldTarget = (action) => async (req, res, next) => {
    const uuid = req.params.uuid;
    if (!UUID_LIKE.test(uuid)) return next();
    let slug = null;
    try {
      if (Model?.schema?.path('slug') && await mayReveal(req, originalModel, action, Model, uuid.toLowerCase())) {
        slug = (await Model.findOne({ uuid: uuid.toLowerCase() }, { slug: 1 }).lean())?.slug || null;
      }
    } catch (err) {
      logger.warn(`[address] old ${seg} address: ${err.message}`);
    }
    // Without access, the uuid (never the slug book's name for it)
    const to = slug
      ? linkTo({ model: seg, uuid, slug }, null, action)
      : `${prefix}/${uuid.toLowerCase()}${action === 'update' ? '/edit' : ''}`;
    return permanent(res, to + queryOf(req));
  };
  router.get(`/${seg}/read/:uuid`, mark(oldTarget('read'), 'redirect', `${prefix}/:ref`));
  if (canUpdate) router.get(`/${seg}/update/:uuid`, mark(oldTarget('update'), 'redirect', `${prefix}/:ref/edit`));
  if (canCreate) router.get(`/${seg}/create`, mark((req, res) => permanent(res, `${prefix}/new${queryOf(req)}`), 'redirect', `${prefix}/new`));
}

/** Add friendly addresses for every model routed since the last call. */
function registerAddresses() {
  const renames = parseRenames(configService.get('RECORD_ADDRESSES', ''));
  // The company's own address words (Customise mode) win over the setting.
  for (const [model, layer] of Object.entries(companyState.getMerged().models || {})) {
    if (!layer?.path) continue;
    const seg = (crudConfig[model]?.modelRename || model).toLowerCase();
    renames[seg] = `/${layer.path}`;
  }
  for (const key of Object.keys(crudController)) {
    const match = key.match(/^read([A-Z][a-zA-Z]*)$/);
    if (!match) continue;
    const originalModel = match[1].charAt(0).toLowerCase() + match[1].slice(1);
    if (routedModels.has(originalModel)) continue;
    routedModels.add(originalModel);
    const config = { ...(listControllerConfig[originalModel] || {}), ...(crudConfig[originalModel] || {}) };
    if ((crudConfig[originalModel]?.customRoutes || []).includes('read')) continue;
    const seg = (config.modelRename || originalModel).toLowerCase();
    if (entries.has(seg)) continue;
    const prefix = prefixFor(seg, originalModel, renames);
    if (!prefix) continue;
    // A path that is another model's old segment (/rams is both) is fine for
    // its own model only.
    const listPath = listPathFor(originalModel);
    entries.set(seg, { prefix, listPath, originalModel });
    takenPrefixes.add(prefix);
    // Create and edit addresses only where the model has those pages (its own
    // router may serve them: customRoutes still has the handler)
    addRoutes(seg, originalModel, prefix, listPath, {
      canCreate: typeof crudController[`create${match[1]}`] === 'function',
      canUpdate: typeof crudController[`update${match[1]}`] === 'function',
    });
    pendingFormer.push({ seg, originalModel, prefix, listPath });
  }
  // Words the company used before for these addresses redirect to the
  // current ones, so links in old emails keep working. Added last: a word
  // another model now uses is that model's.
  for (const { originalModel, prefix, listPath } of pendingFormer.splice(0)) {
    for (const word of companyState.formerPaths(originalModel)) {
      const old = `/${word}`;
      if (old === prefix || old === listPath || takenPrefixes.has(old)) continue;
      router.get(old, mark((req, res) => permanent(res, prefix + queryOf(req)), 'redirect', prefix));
      router.get(`${old}/*`, mark((req, res) => permanent(res, prefix + req.path.slice(old.length) + queryOf(req)), 'redirect', `${prefix}/*`));
    }
  }
  setAddresses(new Map([...entries].map(([seg, e]) => [seg, e.prefix])));
}

let complete = false;
function ensureAddresses() {
  if (complete) return;
  registerModelHandlers();
  registerAddresses();
  complete = modelsLoaded();
}

router.use((req, res, next) => {
  ensureAddresses();
  next();
});
ensureAddresses();

/**
 * Start the address routes again (the company renamed an address in
 * Customise mode). Everything after the first layer (the middleware above)
 * is an address route, so it is dropped and registered afresh.
 */
export function rebuildAddresses() {
  router.stack.splice(1);
  entries.clear();
  takenPrefixes.clear();
  routedModels.clear();
  complete = false;
  ensureAddresses();
}

const pathSignature = () => JSON.stringify(Object.entries(companyState.getMerged().models || {})
  .map(([m, l]) => [m, l?.path || '', companyState.formerPaths(m)]));
let lastSignature = pathSignature();
companyState.onChange(() => {
  const sig = pathSignature();
  if (sig === lastSignature) return;
  lastSignature = sig;
  rebuildAddresses();
});

/** segment → { prefix, listPath, originalModel }, for tests and the sitemap. */
export const addressEntries = () => new Map(entries);

export default router;
