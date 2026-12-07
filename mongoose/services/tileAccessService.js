/**
 * tileAccessService — may this person open the page a tile (or a listed
 * route) points at? One answer for the dashboards, page search, the site map
 * and a user's "Accessible Pages", so they can't drift apart again.
 *
 * They had: indexController's dashboard check honoured `hideFromAdmin`, but
 * page search kept its own copy that let admin through everything, so the site
 * map and search offered admin /attendance/submit, which answers 403 (its
 * guard is employee and subcontractor only).
 *
 * The answer comes from routeAccess, the same table the guards are described
 * by. canAccessRoute lets admin through every entry; the one thing it can't
 * say is "admin may NOT", which a routeAccess list without 'admin' does (only
 * /attendance/submit today). canOpenRoute adds that.
 */
import rbac from '../config/rolePermissionsConfig.js';
import modules from '../../services/moduleService.js';
import staffologyMode from '../../services/staffologyModeService.js';

const toRoles = (role) => (Array.isArray(role) ? role : [role]).filter(Boolean);

/**
 * May these roles open `path`? true / false when routeAccess has an entry for
 * it, null when it has no opinion (the caller decides: a department, or yes).
 */
export function canOpenRoute(role, path, custom = {}, access = rbac) {
  const roles = toRoles(role);
  const pattern = access.matchRoutePattern(String(path || ''));
  if (!pattern) return null;
  const allowed = access.routeAccess?.[pattern];
  if (roles.includes('admin') && Array.isArray(allowed) && !allowed.includes('admin')) {
    // A page for other roles only: admin gets in only by also holding one.
    return roles.some((r) => r !== 'admin' && allowed.includes(r)) || !!custom?.routes?.includes(pattern);
  }
  return access.canAccessRoute(roles, pattern, custom);
}

/**
 * May this person use a dashboard tile?
 *
 * @param {object} tile   a dashboardTilesConfig entry ({ link, model, department, onlyRoles, hideFromAdmin })
 * @param {string|string[]} role  the person's roles (rbac.rolesOf(user))
 * @param {object} [opts]
 * @param {object} [opts.custom]              user.customPermissions
 * @param {boolean} [opts.departmentFallback] where routeAccess has no opinion,
 *   ask the tile's departments (page search: the tile isn't already on a
 *   department page) instead of answering yes (a department dashboard, which
 *   only lists its own tiles).
 * @param {object} [opts.access]              rbac stand-in for tests
 */
export function canUseTile(tile, role, { custom = {}, departmentFallback = false, access = rbac } = {}) {
  const roles = toRoles(role);
  const link = String(tile?.link || '');
  const internal = link.startsWith('/');
  // A tile for a module the company has switched off is gone for everyone.
  if (internal && !modules.isPathEnabled(link)) return false;
  if (tile?.model && !modules.isModelEnabled(tile.model)) return false;
  // Payroll in Staffology: engine tiles go; outside it, Staffology-only ones do.
  if (internal && staffologyMode.hidesPath(link)) return false;
  if (tile?.model && staffologyMode.hidesModel(tile.model)) return false;
  // A self-service shortcut for some roles only, e.g. an employee's own
  // holiday requests: the route has no routeAccess entry to derive this from.
  if (Array.isArray(tile?.onlyRoles) && !roles.some((r) => tile.onlyRoles.includes(r))) return false;
  if (roles.includes('admin') && tile?.hideFromAdmin) return false;

  const route = internal ? canOpenRoute(roles, link, custom, access) : null;
  if (route !== null) return route;
  if (roles.includes('admin')) return true;
  if (!departmentFallback) return true; // external link, or a path routeAccess doesn't cover
  return [].concat(tile?.department || []).some((d) => access.canAccessDepartment(roles, d, custom));
}

/**
 * Of these pages, the ones `viewer` may open: for listing someone else's
 * pages as links only where the link would work for whoever is looking.
 * A page routeAccess has no rule for counts as openable (its own guard decides).
 */
export function viewerOpens(viewer, routes = [], access = rbac) {
  if (!viewer) return [];
  const roles = access.rolesOf(viewer);
  const custom = viewer.customPermissions || {};
  return routes.filter((route) => canOpenRoute(roles, route, custom, access) !== false);
}

export default { canOpenRoute, canUseTile, viewerOpens };
