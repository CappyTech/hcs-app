/**
 * linkService — the one place that knows what a record's address looks like.
 *
 * Every link to a record's page (read, create, update, delete) goes through
 * linkTo(), in views (exposed as `linkTo` on app.locals), controllers,
 * services and config.
 *
 * Records have friendly addresses that name the thing, not the operation
 * (mongoose/config/addressConfig.js has the rules):
 *
 *   read     /sites/<ref>
 *   create   /sites/new
 *   update   /sites/<ref>/edit            (…/edit/<section> with `section`)
 *   delete   /site/delete/<uuid>          (Archive page; Delete permanently for an archived record)
 *   archive  /site/<uuid>/archive         (POST; archiveService)
 *   restore  /site/<uuid>/restore         (POST; archiveService)
 *   section       /site/<uuid>/section/<key>       (the section endpoint: GET form, POST save)
 *   section-undo  /site/<uuid>/section/<key>/undo  (POST: put a section save back)
 *
 * The section endpoints are what forms post to and the pop-ups fetch, so they
 * keep the uuid like the other POST paths. The address a person sees for one
 * section is linkTo(…, 'update', { section }) → /sites/<ref>/edit/<key>, which
 * opens that same endpoint, or the record page with #edit-<key> (modal: true).
 *
 * `<ref>` is the record's slug when one is known (the slug book below is
 * filled at startup and on every save), else its uuid; both open the record.
 * The old /<model>/read|update/<uuid> and /<model>/create addresses redirect
 * to these (mongoose/routes/addressRoutes.js).
 *
 * `model` is the route segment (e.g. 'site', 'employee', 'ramstask'), not the
 * Mongoose model name. Case doesn't matter.
 */

export const ACTIONS = Object.freeze(['read', 'create', 'update', 'delete', 'archive', 'restore', 'section', 'section-undo']);

// A missing uuid renders as nothing, exactly as `<%= undefined %>` did in the
// hardcoded links, rather than the word "undefined".
const encode = (v) => (v === undefined || v === null ? '' : encodeURIComponent(String(v)));

function queryString(query) {
  if (!query) return '';
  if (typeof query === 'string') return query ? (query.startsWith('?') ? query : `?${query}`) : '';
  const parts = Object.entries(query)
    .filter(([, v]) => v !== undefined && v !== null)
    .map(([k, v]) => `${encode(k)}=${encode(v)}`);
  return parts.length ? `?${parts.join('&')}` : '';
}

// ── Address book: route segment → friendly path ('site' → '/sites') ───
// Filled by addressRoutes at startup from the list paths and renames. Before
// that (unit tests rendering views) every segment gets its plain plural.
const addressBook = new Map();

/** Replace the address book. `entries` is { segment: '/path' } or a Map. */
export function setAddresses(entries) {
  addressBook.clear();
  for (const [seg, p] of entries instanceof Map ? entries : Object.entries(entries || {})) {
    addressBook.set(String(seg).toLowerCase(), p);
  }
}

/** The friendly path for a route segment, or null when it has none. */
export function addressFor(model) {
  const seg = String(model || '').toLowerCase();
  if (!seg) return null;
  if (addressBook.size) return addressBook.get(seg) || null;
  return /^[a-z0-9]+$/.test(seg) ? `/${seg.endsWith('s') ? seg : `${seg}s`}` : null;
}

/** Every segment → path pair in the book. */
export const addresses = () => new Map(addressBook);

// ── Slug book: segment → uuid → slug ──────────────────────────────────
const slugBook = new Map();

export function rememberSlug(model, uuid, slug) {
  if (!uuid) return;
  const seg = String(model).toLowerCase();
  if (!slugBook.has(seg)) slugBook.set(seg, new Map());
  if (slug) slugBook.get(seg).set(String(uuid), String(slug));
  else slugBook.get(seg).delete(String(uuid));
}

export function forgetSlugs(model) {
  if (model) slugBook.delete(String(model).toLowerCase());
  else slugBook.clear();
}

export const slugFor = (model, uuid) =>
  (uuid && slugBook.get(String(model).toLowerCase())?.get(String(uuid))) || null;

/**
 * The key a synced (REST) record is known by when its uuid can't be used:
 * the sync service owns those records, so the app never repairs their uuid
 * and links by this instead. Route segment → field.
 */
export const NATURAL_KEYS = Object.freeze({
  supplier: 'Code', customer: 'Code', nominal: 'Code',
  invoice: 'Number', quote: 'Number', purchase: 'Number', project: 'Number',
});

/** The natural key field for a route segment, or null. */
export const naturalKeyFor = (model) => NATURAL_KEYS[String(model || '').toLowerCase()] || null;

const UUID_LIKE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OBJECT_ID = /^[0-9a-f]{24}$/i;
// A stored ref that can't make a sensible address: control bytes, the
// replacement character of a botched decode, or one too long to be a key.
const BROKEN_REF = /[\u0000-\u001f\u007f\ufffd]/;

/**
 * The ref for a record's friendly address: its slug, else its uuid, else (a
 * stored uuid that isn't one, e.g. typed in by hand) its _id, which the
 * address router also finds. null when there is nothing usable; a missing
 * uuid still renders as nothing (''), as it always has.
 */
function refFor(model, uuid, slug, id, natural) {
  const known = slug || slugFor(model, uuid);
  if (known) return encode(known);
  const s = uuid === undefined || uuid === null ? '' : String(uuid);
  if (s && UUID_LIKE.test(s)) return encode(s);
  // No usable uuid: a synced record's own key, then its _id.
  const key = natural === undefined || natural === null ? '' : String(natural);
  if (key && !BROKEN_REF.test(key) && key.length <= 200) return encode(key);
  if (id && OBJECT_ID.test(id)) return id;
  if (!s) return '';
  return BROKEN_REF.test(s) || s.length > 200 ? null : encode(s);
}

/**
 * Build the address of a record page.
 *
 *   linkTo('site', uuid)                               → /sites/<ref>
 *   linkTo('site', uuid, 'update')                     → /sites/<ref>/edit
 *   linkTo('site', uuid, 'update', { section: 'team' })→ /sites/<ref>/edit/team
 *   linkTo('site', uuid, 'update', { section: 'team', modal: true })
 *                                                      → /sites/<ref>#edit-team
 *   linkTo('site', null, 'create')                     → /sites/new
 *   linkTo('site', null, 'create', { query: { x } })   → /sites/new?x=…
 *   linkTo('site', uuid, 'read', { section: 'rams' })  → /sites/<ref>#rams
 *   linkTo('site', uuid, 'update', { anchor: 'x' })    → /sites/<ref>/edit#x
 *   linkTo({ model: 'site', uuid, slug })              → /sites/<slug>
 *   linkTo('site', uuid, 'section', { section: 'managers' })      → /site/<uuid>/section/managers
 *   linkTo('site', uuid, 'section-undo', { section: 'managers' }) → /site/<uuid>/section/managers/undo
 *
 * A segment with no friendly address keeps the old /<model>/<action>/<uuid>.
 *
 * @param {string|{model:string, uuid?:string, slug?:string}} target
 * @param {string|object} [uuid]   the uuid, or the record itself (then a synced
 *   record with no usable uuid links by its natural key or _id)
 * @param {'read'|'create'|'update'|'delete'|'archive'|'restore'|'section'|'section-undo'} [action='read']
 * @param {{section?:string, modal?:boolean, anchor?:string, query?:object|string}} [opts]
 */
export function linkTo(target, uuid, action = 'read', opts = {}) {
  let model = target;
  let slug = null;
  let id = null;
  let row = null;
  if (target && typeof target === 'object') {
    model = target.model || target.basePath;
    if (uuid === undefined || uuid === null) uuid = target.uuid;
    slug = target.slug || null;
    id = target._id ? String(target._id) : null;
    row = target;
  }
  // The record itself in place of its uuid: linkTo('supplier', row).
  if (uuid && typeof uuid === 'object' && !(uuid instanceof Date)) {
    row = uuid;
    uuid = row.uuid;
    slug = slug || row.slug || null;
    id = id || (row._id ? String(row._id) : null);
  }
  // Lenient on purpose: a view rendered without its basePath must still
  // render (as it did with the hardcoded links), not throw.
  model = model === undefined || model === null ? '' : String(model);
  if (!ACTIONS.includes(action)) throw new TypeError(`linkTo: unknown action "${action}"`);

  if (action === 'section' || action === 'section-undo') {
    // A section's endpoint: the section is part of the path, not an anchor.
    if (!opts.section) throw new TypeError(`linkTo: "${action}" needs a section`);
    const base = `/${model}/${encode(uuid)}/section/${encode(opts.section)}`;
    return (action === 'section-undo' ? `${base}/undo` : base) + queryString(opts.query);
  }

  if (action === 'archive' || action === 'restore') {
    // POST-only actions on the internal path, like the section endpoint.
    return `/${model}/${encode(uuid)}/${action}` + queryString(opts.query);
  }

  const base = action === 'delete' ? null : addressFor(model);
  let path;
  let hash = opts.anchor || '';
  if (!base) {
    path = action === 'create' ? `/${model}/create` : `/${model}/${action}/${encode(uuid)}`;
    if (opts.section) hash = opts.section;
  } else if (action === 'create') {
    path = `${base}/new`;
  } else {
    const naturalKey = naturalKeyFor(model);
    const ref = refFor(model, uuid, slug, id, naturalKey && row ? row[naturalKey] : null);
    // A record with no usable ref (a stored uuid that isn't one, and no slug
    // or id to go by) gets its list, never a broken address.
    if (ref === null) return base + queryString(opts.query);
    path = `${base}/${ref}`;
    if (action === 'update') {
      const section = opts.section ? encode(opts.section) : '';
      if (section && opts.modal) hash = `edit-${section}`;
      else path += section ? `/edit/${section}` : '/edit';
    } else if (opts.section) {
      hash = opts.section;
    }
  }
  path += queryString(opts.query);
  if (hash) path += `#${hash}`;
  return path;
}

/** Shorthands, mostly for config lambdas and redirects. */
export const readLink = (model, uuid, opts) => linkTo(model, uuid, 'read', opts);
export const updateLink = (model, uuid, opts) => linkTo(model, uuid, 'update', opts);
export const deleteLink = (model, uuid, opts) => linkTo(model, uuid, 'delete', opts);
export const createLink = (model, opts) => linkTo(model, null, 'create', opts);
export const sectionLink = (model, uuid, section, opts = {}) => linkTo(model, uuid, 'section', { ...opts, section });

/**
 * A model's list, optionally filtered: linkToList('invoice', { f_customer: code })
 * → /invoices?f_customer=…  (the "View all" of a related-records table).
 */
export const linkToList = (model, query) => (addressFor(model) || `/${String(model || '').toLowerCase()}`) + queryString(query);

export default {
  linkTo, linkToList, readLink, updateLink, deleteLink, createLink, sectionLink, ACTIONS,
  setAddresses, addressFor, addresses, rememberSlug, forgetSlugs, slugFor, NATURAL_KEYS, naturalKeyFor,
};
