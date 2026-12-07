/**
 * addressConfig — how record addresses are named.
 *
 * Records live at friendly addresses that name the thing, not the operation:
 *
 *   /sites                 the list
 *   /sites/new             add one
 *   /sites/<ref>           the record
 *   /sites/<ref>/edit      edit it (…/edit/<section> for one section)
 *
 * `<ref>` is the record's slug where the model has a natural name (below), or
 * its uuid. The path segment ("sites") defaults to the model's list path and
 * can be renamed per company with the RECORD_ADDRESSES setting, e.g.
 * `site=jobs, employee=people`. A rename takes effect on restart; the old
 * addresses keep working through redirects.
 *
 * Pure on purpose: services/linkService.js and the model loader import it, so
 * it must not pull in models or controllers.
 */

// Models whose records get a readable slug, and the field it is made from.
// Keys are the model's route segment (lowercase).
export const SLUG_SOURCES = Object.freeze({
  site: (doc) => doc?.title,
  employee: (doc) => doc?.name,
  vehicle: (doc) => doc?.registrationNumber,
});

// Words a slug may never be: the address scheme's own words, and the
// sub-pages that already sit under a list path (/employees/import, …).
export const RESERVED_SLUGS = Object.freeze(new Set([
  'new', 'edit', 'create', 'read', 'update', 'delete', 'bulk-delete',
  'import', 'export', 'map', 'upcoming', 'search', 'overview', 'settings',
  'report', 'reports', 'api', 'json', 'csv', 'print', 'pdf', 'all', 'mine',
]));

/** Turn a name into a slug: lowercase ascii words joined by hyphens. */
export function slugify(value) {
  return String(value ?? '')
    .normalize('NFKD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 60)
    .replace(/-+$/g, '');
}

/**
 * Parse the RECORD_ADDRESSES setting ("site=jobs, employee=people") into
 * { site: '/jobs', employee: '/people' }. Anything that isn't a single
 * lowercase path word is ignored rather than allowed to shadow other pages.
 */
export function parseRenames(value) {
  const out = {};
  for (const part of String(value || '').split(/[,\n]/)) {
    const [model, name] = part.split('=').map((s) => (s || '').trim().toLowerCase());
    if (!model || !name) continue;
    const word = name.replace(/^\/+|\/+$/g, '');
    if (!/^[a-z][a-z0-9-]{1,40}$/.test(word)) continue;
    out[model] = `/${word}`;
  }
  return out;
}

export default { SLUG_SOURCES, RESERVED_SLUGS, slugify, parseRenames };
