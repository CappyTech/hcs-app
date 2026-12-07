/**
 * linkService — the one place that knows what a record's address looks like.
 *
 * Every link to a record's page (read, create, update, delete) goes through
 * linkTo(), in views (exposed as `linkTo` on app.locals), controllers,
 * services and config. When the address scheme changes (e.g. /sites/<name>
 * instead of /site/read/<uuid>), it changes here and nowhere else.
 *
 * Today's scheme, unchanged from the hardcoded links it replaced:
 *   read    /<model>/read/<uuid>
 *   update  /<model>/update/<uuid>
 *   delete  /<model>/delete/<uuid>
 *   create  /<model>/create
 *
 * `model` is the route segment (e.g. 'site', 'employee', 'ramstask'), not the
 * Mongoose model name.
 */

export const ACTIONS = Object.freeze(['read', 'create', 'update', 'delete']);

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

/**
 * Build the address of a record page.
 *
 *   linkTo('site', uuid)                       → /site/read/<uuid>
 *   linkTo('site', uuid, 'update')             → /site/update/<uuid>
 *   linkTo('site', null, 'create')             → /site/create
 *   linkTo('site', null, 'create', { query: { siteId } }) → /site/create?siteId=…
 *   linkTo('site', uuid, 'read', { section: 'rams' })     → /site/read/<uuid>#rams
 *   linkTo({ model: 'site', uuid })            → /site/read/<uuid>
 *
 * @param {string|{model:string, uuid?:string}} target  route segment, or an object carrying it
 * @param {string} [uuid]
 * @param {'read'|'create'|'update'|'delete'} [action='read']
 * @param {{section?:string, query?:object|string}} [opts]
 */
export function linkTo(target, uuid, action = 'read', opts = {}) {
  let model = target;
  if (target && typeof target === 'object') {
    model = target.model || target.basePath;
    if (uuid === undefined || uuid === null) uuid = target.uuid;
  }
  // Lenient on purpose: a view rendered without its basePath must still
  // render (as it did with the hardcoded links), not throw.
  model = model === undefined || model === null ? '' : String(model);
  if (!ACTIONS.includes(action)) throw new TypeError(`linkTo: unknown action "${action}"`);

  let path = action === 'create' ? `/${model}/create` : `/${model}/${action}/${encode(uuid)}`;
  path += queryString(opts.query);
  if (opts.section) path += `#${opts.section}`;
  return path;
}

/** Shorthands, mostly for config lambdas and redirects. */
export const readLink = (model, uuid, opts) => linkTo(model, uuid, 'read', opts);
export const updateLink = (model, uuid, opts) => linkTo(model, uuid, 'update', opts);
export const deleteLink = (model, uuid, opts) => linkTo(model, uuid, 'delete', opts);
export const createLink = (model, opts) => linkTo(model, null, 'create', opts);

export default { linkTo, readLink, updateLink, deleteLink, createLink, ACTIONS };
