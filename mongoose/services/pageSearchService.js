/**
 * pageSearchService — the pages of the app, for the search box.
 *
 * searchService looks through records, so a word that names a place in the app
 * ("weekly", "payroll") found nothing. This lists the pages a person can open,
 * from what already describes them: the overview hierarchy (areas, overviews
 * and their route-guarded actions) and the dashboard tiles. Nothing is declared
 * twice, so a company's overview changes show up here as well.
 *
 * A page is listed only when its own guard would admit the person: the same
 * route rule the overviews and dashboards apply.
 *
 * The same list is the Site map page (/sitemap): `groupPages` sorts it under
 * the areas it belongs to.
 */

import rbac from '../config/rolePermissionsConfig.js';
import registry from '../config/overviews/index.js';
import tiles from '../config/dashboardTilesConfig.js';
import { canOpenPath } from './overviewEngine.js';
import modules from '../../services/moduleService.js';
import { canUseTile as sharedCanUseTile } from './tileAccessService.js';

export const PAGE_LIMIT = 8;

// The site map itself: every signed-in person may open it. `keywords` are
// matched like the description, so "sitemap" (one word) finds "Site map".
export const SITE_MAP_PAGE = Object.freeze({
  title: 'Site map',
  subtitle: 'Every page you can open, by area.',
  href: '/sitemap',
  keywords: 'sitemap all pages index',
  area: null,
});

// The company calendar: every signed-in person but role none and HMRC. Like
// the site map it spans every area, so it has none of its own.
export const CALENDAR_PAGE = Object.freeze({
  title: 'Calendar',
  subtitle: "Who's away, who's where and what's due.",
  href: '/calendar',
  keywords: 'calendar diary holidays away schedule due dates',
  area: null,
});
const NO_CALENDAR = new Set(['none', 'hmrc']);

// Where a page with no area of its own is listed on the site map
export const OTHER_PAGES = 'More pages';

// A dashboard tile has departments, not an area. Its first department files it
// on the site map: under the area that covers that work, or, where no area
// does, under a section of its own (DEPARTMENT_SECTIONS, after the areas).
export const DEPARTMENT_AREAS = Object.freeze({
  admin: 'admin',
  'construction-industry-scheme': 'subcontractors',
  payroll: 'payroll',
  finance: 'finance',
  documents: 'documents',
  'human-resources': 'human',
  management: 'weeklyAttendance',
});
export const DEPARTMENT_SECTIONS = Object.freeze([
  { id: 'dept:attendance', label: 'Attendance & holiday', icon: 'bi-calendar-check' },
  { id: 'dept:website', label: 'Website', icon: 'bi-globe' },
  { id: 'dept:user', label: 'Your account', icon: 'bi-person-circle' },
]);

const labelOf = (def) => (def.label && typeof def.label === 'object' ? def.label.many || def.label.one : def.label) || '';

/**
 * Whether a dashboard tile's page opens for this person: the same check the
 * dashboards make (tileAccessService). Where routeAccess has no rule, the
 * tile's departments decide, as on the dashboards.
 */
function canUseTile(req, tile, access) {
  return sharedCanUseTile(tile, access.rolesOf(req.user), {
    custom: req.user.customPermissions || {},
    departmentFallback: true,
    access,
  });
}

/**
 * Build the page lister over injectable dependencies (tests swap them).
 * Returns (req) => [{ title, subtitle, href }], one entry per page.
 */
export function createPageList({ hierarchy = registry, tileConfig = tiles, access = rbac, canOpen = canOpenPath } = {}) {
  /**
   * The area a node sits in: its primary (first) parent, followed up through
   * parent nodes until an area. null when the chain doesn't reach one.
   */
  const areaOfNode = (node) => {
    if (typeof hierarchy.getArea !== 'function' || typeof hierarchy.getNode !== 'function') return null;
    let current = node;
    for (let depth = 0; current && depth < 6; depth += 1) {
      const parent = (current.parents || [])[0];
      if (!parent) return null;
      const area = hierarchy.getArea(parent);
      if (area) return area.id;
      current = hierarchy.getNode(parent);
    }
    return null;
  };

  /** Where a tile is filed: see DEPARTMENT_AREAS. */
  const areaOfTile = (tile) => {
    const dept = [].concat(tile.department || [])[0];
    if (!dept) return null;
    const areaId = DEPARTMENT_AREAS[dept];
    if (areaId) return typeof hierarchy.getArea === 'function' && hierarchy.getArea(areaId) ? areaId : null;
    return `dept:${dept}`;
  };

  return function listPages(req) {
    if (!req.user) return [];
    const seen = new Set();
    const pages = [];
    const add = (title, subtitle, href, area = null, keywords = '') => {
      if (!title || !href || seen.has(href)) return;
      if (!modules.isPathEnabled(href)) return; // a module switched off
      seen.add(href);
      const page = { title, subtitle: subtitle || '', href, area };
      if (keywords) page.keywords = keywords;
      pages.push(page);
    };
    const addActions = (def, area) => {
      for (const a of def.actions || []) {
        if (a.route && canOpen(req, a.route)) add(a.label, def.description, a.href, area);
      }
    };

    for (const area of hierarchy.listAreas()) {
      if (canOpen(req, area.path)) add(labelOf(area), area.description, area.path, area.id);
      addActions(area, area.id);
    }
    for (const node of hierarchy.listNodes()) {
      if (node.hidden) continue;
      const area = areaOfNode(node);
      if (node.overview && node.overviewPath && canOpen(req, node.overviewPath)) add(labelOf(node), node.description, node.overviewPath, area);
      addActions(node, area);
    }
    for (const tile of Object.values(tileConfig)) {
      // Links outside the app, and tiles a company hasn't configured, aren't pages here
      if (typeof tile.link !== 'string' || !tile.link.startsWith('/')) continue;
      if (canUseTile(req, tile, access)) add(tile.title, tile.description, tile.link, areaOfTile(tile));
    }
    if (!NO_CALENDAR.has(req.user.role || 'none') || (Array.isArray(req.user.roles) && req.user.roles.length)) {
      add(CALENDAR_PAGE.title, CALENDAR_PAGE.subtitle, CALENDAR_PAGE.href, null, CALENDAR_PAGE.keywords);
    }
    add(SITE_MAP_PAGE.title, SITE_MAP_PAGE.subtitle, SITE_MAP_PAGE.href, null, SITE_MAP_PAGE.keywords);
    return pages;
  };
}

/**
 * The site map's sections: one per area that has a page this person can open,
 * in the areas' own order, the heading linking to the area's page; then the
 * DEPARTMENT_SECTIONS; then anything else under OTHER_PAGES. Within a section,
 * pages keep the list's order. The site map doesn't list itself.
 * Returns [{ id, label, icon, href, pages }].
 */
export function groupPages(pages, areas) {
  const sections = new Map();
  for (const a of areas) sections.set(a.id, { id: a.id, label: labelOf(a), icon: a.icon || 'bi-folder', href: null, pages: [] });
  for (const d of DEPARTMENT_SECTIONS) sections.set(d.id, { ...d, href: null, pages: [] });
  const other = { id: 'other', label: OTHER_PAGES, icon: 'bi-grid', href: null, pages: [] };
  for (const p of pages) {
    if (p.href === SITE_MAP_PAGE.href) continue;
    const section = (p.area && sections.get(p.area)) || other;
    const area = areas.find((a) => a.id === section.id);
    if (area && p.href === area.path) { section.href = p.href; continue; } // the heading links there
    section.pages.push(p);
  }
  return [...sections.values(), other].filter((s) => s.href || s.pages.length);
}

/**
 * The pages matching a term: contains, ignoring case, on the title, the
 * description or the page's keywords. Title matches come first; `PAGE_LIMIT` caps the group.
 */
export function matchPages(pages, term, limit = PAGE_LIMIT) {
  const needle = String(term || '').toLowerCase();
  if (!needle) return [];
  const inTitle = [];
  const inText = [];
  for (const p of pages) {
    if (p.title.toLowerCase().includes(needle)) inTitle.push(p);
    else if (`${p.subtitle} ${p.keywords || ''}`.toLowerCase().includes(needle)) inText.push(p);
  }
  return [...inTitle, ...inText].slice(0, limit);
}

export const listPages = createPageList();

export default { createPageList, listPages, matchPages, groupPages, PAGE_LIMIT, SITE_MAP_PAGE, CALENDAR_PAGE, OTHER_PAGES, DEPARTMENT_AREAS, DEPARTMENT_SECTIONS };
