/**
 * settingsAreaRoutes — /settings, its areas, and the admin pages' new addresses.
 *
 *   GET /settings                        the settings home: one card per area
 *   GET /settings/<area>                 that area's pages, each with what it does
 *   GET /settings/<area>/<page>…         a moved page: opens its old route
 *   GET <old address>                    301 to the new one (query kept)
 *
 * The areas and pages are in mongoose/config/settingsAreasConfig.js. A moved
 * page isn't rendered here: the request is rewritten onto the old internal
 * address and handed on, so the very same guard and controller run as before
 * (the same trick as addressRoutes, whose friendly record addresses this
 * mirrors). Forms still post to the old addresses, and the controllers'
 * redirects back to them come here through the 301.
 *
 * Mounted straight after addressRoutes in appRouter, ahead of the routers that
 * own the old addresses, so a rewritten request never meets these redirects.
 */
import express from 'express';
import path from 'path';
import authService from '../../services/authService.js';
import moduleService from '../../services/moduleService.js';
import staffologyMode from '../../services/staffologyModeService.js';
import rbac from '../config/rolePermissionsConfig.js';
import { canUserOpenPath } from '../services/overviewAccess.js';
import starterPacks from '../services/starterPackService.js';
import starterPackPage from '../controllers/starterPackController.js';
import customise from '../controllers/customiseController.js';
import settingsAreas, {
  AREAS, SETTINGS_HOME, SYSTEM_PERMISSION, AREA_PERMISSION, areaById, areaHref, moves,
} from '../config/settingsAreasConfig.js';

const router = express.Router();

/** The query string of the request, with its leading '?', or ''. */
const queryOf = (req) => {
  const i = req.originalUrl.indexOf('?');
  return i === -1 ? '' : req.originalUrl.slice(i);
};

// As in addressRoutes: the app-wide path gates ran on the new address, so they
// run again on the old one. A request must pass whatever the old address would.
const PATH_GATES = [moduleService.gate, staffologyMode.gate, authService.ensureRouteAccess];

function rewrite(req, next, to) {
  req.friendlyAddress = req.originalUrl;
  req.url = to + queryOf(req);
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

// Labels the sitemap reads (scripts/generate-sitemap.mjs), as addressRoutes does.
const mark = (fn, kind, to) => Object.assign(fn, { __address: { kind, to } });

/** Fill an Express-style pattern's :params from req.params. */
export function fill(pattern, params = {}) {
  return pattern.replace(/:([A-Za-z_]+)/g, (_m, name) => encodeURIComponent(params[name] ?? ''));
}

// ── Who sees what ────────────────────────────────────────────────────

/** The path whose guard decides whether a page's card is shown. */
const routeOf = (page) => page.route || page.from || page.href;

export function canOpenPage(user, page) {
  if (!user) return false;
  return page.public === true || canUserOpenPath(user, routeOf(page));
}

/** May this person open the System area? Admin, or a job role given System manage. */
export function canSeeSystem(user) {
  return !!user && rbac.hasGroup(user, SYSTEM_PERMISSION.group, SYSTEM_PERMISSION.level);
}

/** An area as this person sees it: only the pages they can open. Null if none. */
export function areaFor(user, area) {
  if (!user) return null;
  if (!rbac.hasGroup(user, AREA_PERMISSION.group, AREA_PERMISSION.level)) return null;
  if (area.permission && !rbac.hasGroup(user, area.permission.group, area.permission.level)) return null;
  const sections = area.sections
    .map((s) => ({ ...s, pages: s.pages.filter((p) => canOpenPage(user, p)) }))
    .filter((s) => s.pages.length);
  if (!sections.length && !area.placeholder && !area.ownPage) return null;
  return { ...area, href: areaHref(area.id), sections, pageCount: sections.reduce((n, s) => n + s.pages.length, 0) };
}

export function areasFor(user) {
  return AREAS.map((a) => areaFor(user, a)).filter(Boolean);
}

const forbidden = () => ({ statusCode: 403, name: 'ForbiddenError', message: 'You do not have permission to access this page.' });

// ── Moved pages ──────────────────────────────────────────────────────

// Breadcrumbs for a moved page, read by the layout.
function trail(req, res, areaId, label) {
  const area = areaById(areaId);
  // A Director still opens the audit log (its own guard), but not the System
  // area it sits in: the crumb is then plain text, not a link to a 403.
  const canOpenArea = !!areaFor(req.user, area);
  res.locals.settingsTrail = [
    { label: 'Settings', href: SETTINGS_HOME },
    { label: area.label, href: canOpenArea ? areaHref(area.id) : null },
  ];
  res.locals.settingsCurrent = label;
  res.locals.settingsArea = area.id;
}

const pagesByKey = new Map(settingsAreas.allPages().map((p) => [`${p.area}:${p.key}`, p]));

for (const m of moves()) {
  const page = pagesByKey.get(`${m.area}:${m.page}`);
  router.get(m.to, mark((req, res, next) => {
    trail(req, res, m.area, page.label);
    return rewrite(req, next, fill(m.from, req.params));
  }, 'rewrite', m.from));
  router.get(m.from, mark((req, res) => res.redirect(301, fill(m.to, req.params) + queryOf(req)), 'redirect', m.to));
}

// ── The settings home and the areas ──────────────────────────────────

const areaGuard = authService.ensureGroup(AREA_PERMISSION.group, AREA_PERMISSION.level);

/** "On: Construction" for the Starter packs card. */
function starterPackLine() {
  try {
    const st = starterPacks.status();
    if (!st.base) return 'None chosen yet';
    const names = [st.base.label, ...st.addOns.filter((x) => !x.auto).map((x) => x.label)].join(' + ');
    return `On: ${names}${st.updateReady ? ' · update ready' : ''}`;
  } catch (_) {
    return '';
  }
}

router.get(SETTINGS_HOME, areaGuard, (req, res) => {
  res.render(path.join('tailwindcss', 'settings', 'areas', 'home'), {
    title: 'Settings',
    areas: areasFor(req.user),
    starterPackLine: starterPackLine(),
  });
});

for (const area of AREAS) {
  const guard = area.permission ? authService.ensureGroup(area.permission.group, area.permission.level) : areaGuard;
  // An area that is a page of its own (Starter packs): the area's guard,
  // then the company owner's (as for Customise mode), then its page. Its
  // forms post to starterPackRoutes.
  if (area.ownPage) {
    router.get(areaHref(area.id), guard, customise.ensureCustomise, starterPackPage.getPage);
    continue;
  }
  router.get(areaHref(area.id), guard, (req, res, next) => {
    const seen = areaFor(req.user, area);
    if (!seen) return next(forbidden());
    res.render(path.join('tailwindcss', 'settings', 'areas', 'area'), {
      title: area.label,
      area: seen,
      crumbs: [{ label: 'Settings', href: SETTINGS_HOME }],
      current: area.label,
    });
  });
}

export default router;
