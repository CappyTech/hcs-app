import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import ejs from 'ejs';

import nav from '../services/navigationService.js';
import rbac from '../mongoose/config/rolePermissionsConfig.js';
import { canOpenCalendar } from '../mongoose/services/calendarAccess.js';
import departmentsConfig from '../mongoose/config/departmentsConfig.js';
import areas from '../mongoose/config/overviews/areas.js';
import authService from '../services/authService.js';
import { canUserOpenPath } from '../mongoose/services/overviewAccess.js';
import { AREA_PERMISSION } from '../mongoose/config/settingsAreasConfig.js';

/**
 * Every link the header draws goes to a page that exists, and to one this
 * person may open.
 *
 * Each of the five header styles is rendered for a spread of primary and job
 * roles, and every href in it is looked up in docs/sitemap.json (the GET
 * routes the app serves, with the roles each guard lets through). A link with
 * no route — a renamed or removed page — fails here, and so does a link the
 * person's own roles would be refused at.
 */

const NAV = path.resolve('mongoose/views/tailwindcss/partials/nav');
const sitemap = JSON.parse(fs.readFileSync(path.resolve('docs/sitemap.json'), 'utf8'));
const GETS = sitemap.routes.filter((r) => r.method === 'GET');

// Express path → RegExp: ':x' one segment, ':x?' an optional one, '*' anything.
const toRegExp = (pattern) => new RegExp('^' + pattern
  .split('/')
  .map((seg, i) => {
    if (i === 0) return '';
    if (/^:[^/]+\?$/.test(seg)) return '(?:/[^/]+)?';
    if (seg.startsWith(':')) return '/[^/]+';
    return '/' + seg.replace(/[.+^${}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*');
  })
  .join('') + '/?$', 'i');
const COMPILED = GETS.map((r) => ({ ...r, re: toRegExp(r.path) }));

/** The route that serves an href: an exact path first, then a literal one, then a catch-all. */
export function routeFor(href) {
  const p = href.split(/[?#]/)[0] || '/';
  return COMPILED.find((r) => r.path === p)
    || COMPILED.find((r) => !r.path.startsWith('/:') && r.re.test(p))
    || COMPILED.find((r) => r.re.test(p))
    || null;
}

const PEOPLE = [
  ...['admin', 'accountant', 'employee', 'subcontractor', 'client', 'hmrc', 'auditor', 'none']
    .map((role) => ({ label: role, user: { _id: 'u', role, customPermissions: {} } })),
  ...['director', 'contractsManager', 'quantitySurveyor', 'siteManager', 'supervisor', 'officeManager', 'payrollHr', 'healthSafetyAdvisor', 'fleetManager']
    .map((job) => ({ label: `employee+${job}`, user: { _id: 'u', role: 'employee', roles: [job], customPermissions: {} } })),
];

const render = (style, user) => ejs.renderFile(path.join(NAV, `${style}.ejs`), {
  isAuthenticated: true,
  navStyle: style,
  nav: nav.build({ path: '/', user }),
  canOpenCalendar: canOpenCalendar(user),
  notificationNav: { href: '/notifications', unread: 0, active: false },
  navActive: () => false,
  firstName: 'Test',
  companyShortName: 'Example',
  csrfToken: 't',
  cspNonce: 'n',
}, { async: false });

const hrefs = (html) => [...new Set([...html.matchAll(/<a\s[^>]*href="([^"]+)"/g)].map((m) => m[1]))]
  .filter((h) => h.startsWith('/'));

describe('routeFor', () => {
  it('matches literal, parameter and optional-parameter routes', () => {
    assert.equal(routeFor('/')?.path, '/');
    assert.equal(routeFor('/overview/finance')?.path, '/overview/:id');
    assert.ok(routeFor('/weekly-sheet'), 'optional :monday');
    assert.equal(routeFor('/no-such-page-anywhere/really/deep/x'), null);
  });
});

describe('every header link has a route the person may open', () => {
  for (const style of nav.STYLES) {
    for (const { label, user } of PEOPLE) {
      it(`${style} for ${label}`, async () => {
        const roles = rbac.rolesOf(user);
        const links = hrefs(await render(style, user));
        assert.ok(links.length > 0, 'renders some links');
        for (const href of links) {
          const route = routeFor(href);
          assert.ok(route, `${href} has no GET route in docs/sitemap.json`);
          const open = route.access === 'public' || route.access === 'signed-in' || roles.some((r) => route.roles.includes(r));
          assert.ok(open, `${href} (${route.path}) is shown to ${label} but its guard allows only ${route.roles.join(', ')}`);
        }
      });
    }
  }
});

// Run an Express guard on a made-up request; resolves to the error it passes on, or null.
const runGuard = (guard, user, reqPath) => new Promise((resolve) => {
  guard({ user, path: reqPath, originalUrl: reqPath, session: {} }, {}, (err) => resolve(err || null));
});

describe('a department given to one person', () => {
  for (const [slug, dept] of Object.entries(departmentsConfig)) {
    it(`${slug}: the link it adds opens`, async () => {
      const user = { _id: 'u', role: 'none', customPermissions: { departments: [slug], routes: [], models: {} } };
      const item = nav.build({ path: '/', user }).items.find((i) => i.slug === slug || (i.replaces || []).includes(slug));
      assert.ok(item, 'the grant shows the department in the navigation');
      const href = item.href;
      // The app-wide route rule (ensureRouteAccess)
      const pattern = rbac.matchRoutePattern(href);
      if (pattern) assert.ok(rbac.canAccessRoute(rbac.rolesOf(user), pattern, user.customPermissions), `${href} passes the route rule`);
      // The page's own guard
      if (dept.hasDashboard !== false && !dept.roles.includes('public')) {
        assert.equal(await runGuard(authService.ensureRolesOrGrant(dept.roles, { department: slug }), user, href), null, `${href} dashboard guard`);
      } else if (href.startsWith('/overview/')) {
        assert.ok(canUserOpenPath(user, href), `${href} overview opens`);
      } else if (slug === 'accountant-portal') {
        assert.equal(await runGuard(authService.ensureDepartment(slug), user, href), null, `${href} portal guard`);
      }
    });
  }

  it('opens nothing else', () => {
    const user = { role: 'none', customPermissions: { departments: ['website'] } };
    assert.ok(!rbac.canAccessRoute(rbac.rolesOf(user), '/admin', user.customPermissions));
    assert.ok(!rbac.canAccessRoute(rbac.rolesOf(user), '/finance', user.customPermissions));
  });
});

describe('header items are told apart', () => {
  for (const { label, user } of PEOPLE) {
    it(`no two items share an icon for ${label}`, () => {
      const items = nav.build({ path: '/', user }).items;
      const seen = new Map();
      for (const i of items) {
        assert.ok(!seen.has(i.icon), `${i.label} and ${seen.get(i.icon)} both use ${i.icon}`);
        seen.set(i.icon, i.label);
      }
    });
  }

  it('the Bank reconciliation link says what its page is called', () => {
    const src = fs.readFileSync(path.resolve('mongoose/controllers/accountantController.js'), 'utf8');
    const dept = departmentsConfig['accountant-portal'];
    assert.match(src, new RegExp(`title: '${dept.title}'`), 'the department title is the page title');
    assert.equal(dept.navLabel, dept.title);
  });
});

describe('overview area buttons', () => {
  for (const area of areas) {
    for (const action of area.actions || []) {
      if (action.permission) {
        it(`${area.id} "${action.label}" names the permission its page checks`, () => {
          // Only /settings is guarded by a group alone (settingsAreaRoutes AREA_PERMISSION)
          assert.equal(action.href, '/settings');
          assert.deepEqual(action.permission, { ...AREA_PERMISSION });
        });
        continue;
      }
      if (!action.route) continue;
      it(`${area.id} "${action.label}" is guarded by the route it opens`, () => {
        assert.equal(rbac.matchRoutePattern(action.href.split('?')[0]), action.route);
      });
    }
  }
});
