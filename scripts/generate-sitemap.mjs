/**
 * Generates a sitemap of every route hcs-app serves: method, path, who can
 * open it, and the route file that declares it.
 *
 *   npm run sitemap                      # writes docs/SITEMAP.md and docs/sitemap.json
 *   npm run sitemap -- --check           # exit 1 if those files are out of date
 *   node scripts/generate-sitemap.mjs --out <dir>   # write somewhere else
 *
 * Routes are read from Express's own route tables rather than from the source
 * text, so the generated CRUD and list routes are included exactly as the app
 * registers them. No database is needed: models are registered on unconnected
 * Mongoose connections, which is enough for the CRUD and list controllers to
 * generate their handlers.
 *
 * Access comes from three places, applied in the same order as a request:
 *   1. isPublicPath() — ensureAuthenticated lets these through without a login
 *   2. routeAccess    — the global ensureRouteAccess guard (longest prefix)
 *   3. the `__access` label authService puts on each per-route guard
 * Custom per-user grants are not shown: they widen access for one user only.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import mongoose from 'mongoose';

const APP = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const ROUTES_DIR = path.join(APP, 'mongoose/routes');
const argv = process.argv.slice(2);
const CHECK = argv.includes('--check');
const outArg = argv.indexOf('--out');
const OUT_DIR = outArg !== -1 ? path.resolve(argv[outArg + 1]) : path.join(APP, 'docs');

// Routers app.js mounts somewhere other than '/', only under a condition, and
// ahead of appRouter — so the login and routeAccess guards never run for them.
const SPECIAL_MOUNTS = {
  devDbRoutes: { prefix: '/admin/db', condition: 'Development only (DEV_DB_ADMIN=true, loopback)', outsideAppRouter: true },
  setupRoutes: { prefix: '/setup', condition: 'First run only, before the app is configured', outsideAppRouter: true },
  // Served by firstRunService.firstRunGate until the first account exists; never
  // at the same time as setupRoutes (the database wizard), which runs before it
  firstRunRoutes: { prefix: '', condition: 'First run only, until the first account is created' },
};

// ── 1. Register models so the generated routes exist ─────────────────
// Some modules refuse to load without these. Nothing here encrypts or signs
// anything, so a placeholder is enough when the real values are not set.
process.env.ENCRYPTION_KEY ||= 'sitemap-generator-placeholder';
process.env.SESSION_SECRET ||= 'sitemap-generator-placeholder';

// Loading every model and controller logs a line each at debug level.
const { default: logger } = await import('../services/loggerService.js');
logger.level = 'warn';

const { default: mdb, loadNamespaceModels } = await import('../mongoose/services/mongooseDatabaseService.js');
for (const ns of ['REST', 'INTERNAL', 'PAPERLESS', 'WEB']) {
  await loadNamespaceModels(ns, mongoose.createConnection());
}

const { default: rbac } = await import('../mongoose/config/rolePermissionsConfig.js');
const { isPublicPath } = await import('../services/authService.js');
const { baseRole, VALUES_SUFFIX } = await import('../mongoose/config/accessGroupsConfig.js');
const ALL_ROLES = Object.keys(rbac.roleDepartments);

// ── 2. Load every router ─────────────────────────────────────────────
const appSource = fs.readFileSync(path.join(APP, 'app.js'), 'utf8');
const files = fs.readdirSync(ROUTES_DIR).filter((f) => f.endsWith('.js')).sort();
const warnings = [];
const routes = [];

for (const file of files) {
  const name = file.replace(/\.js$/, '');
  let router = (await import(pathToFileURL(path.join(ROUTES_DIR, file)).href)).default;
  // A router factory (setupRoutes' createSetupRouter): build it with a no-op callback
  if (typeof router === 'function' && !router.stack && router.length <= 1) router = router(() => {});
  if (!router?.stack) {
    warnings.push(`${file} does not export an Express router`);
    continue;
  }
  if (!appSource.includes(`/routes/${file}`)) warnings.push(`${file} is not imported by app.js`);
  const mount = SPECIAL_MOUNTS[name] || { prefix: '' };
  collect(router, name, mount);
}

function collect(router, source, mount) {
  const routerGuards = []; // router.use() middleware applies to every route after it
  for (const layer of router.stack) {
    if (!layer.route) {
      if (layer.name === 'router') {
        warnings.push(`${source}.js mounts a nested router; its routes are not listed`);
      } else {
        routerGuards.push(layer.handle);
      }
      continue;
    }
    const paths = [].concat(layer.route.path);
    const handlers = layer.route.stack.map((l) => l.handle);
    // addressRoutes labels its routes: a friendly address that opens an
    // internal one, or an old address that redirects to a friendly one
    const address = handlers.find((h) => h?.__address)?.__address;
    const methods = Object.keys(layer.route.methods).filter((m) => m !== '_all').map((m) => m.toUpperCase());
    for (const p of paths) {
      if (typeof p !== 'string') {
        warnings.push(`${source}.js has a regular-expression route (${p}); not listed`);
        continue;
      }
      const fullPath = (mount.prefix + (p === '/' && mount.prefix ? '' : p)) || '/';
      for (const method of methods) {
        routes.push({
          method,
          path: fullPath,
          ...(mount.outsideAppRouter
            ? { access: 'public', roles: [] }
            : resolveAccess(fullPath, [...routerGuards, ...handlers])),
          source: `${source}.js`,
          ...(address ? { address: { ...address } } : {}),
          ...(mount.condition ? { condition: mount.condition } : {}),
        });
      }
    }
  }
}

// authService.jobRoleGranted, for one compiled job role. A job role is never in
// a guard's `roles`; it gets in through the guard's grant, or, with no grant,
// through the routeAccess fallback (never past an admin-only guard).
function jobRoleGranted(compiled, a, matched) {
  // A hand-written label that names job roles (ensureCustomise) is exact
  if (a.roles?.some((x) => rbac.JOB_ROLES.has(baseRole(x)))) return a.roles.includes(compiled);
  const holder = { role: 'none', roles: [baseRole(compiled)], canSeeValues: compiled.endsWith(VALUES_SUFFIX) };
  const g = a.grant;
  if (g?.model && g.operation) return rbac.canAccess(compiled, g.model, g.operation).allowed;
  if (g?.department) return rbac.canAccessDepartment(compiled, g.department);
  if (g?.groups) return g.groups.some(({ group, level, project }) => rbac.hasGroup(holder, group, level, { project: !!project }));
  if (a.roles?.length === 1 && a.roles[0] === 'admin') return false;
  return !!matched && rbac.canAccessRoute(compiled, matched);
}

function resolveAccess(routePath, handlers) {
  if (isPublicPath(routePath)) return { access: 'public', roles: [] };

  let roles = [...ALL_ROLES];
  const matched = rbac.matchRoutePattern(routePath);
  if (matched) roles = roles.filter((r) => rbac.canAccessRoute(r, matched, {}));

  let groups;
  for (const fn of handlers) {
    const a = fn?.__access;
    if (!a) continue;
    if (a.grant?.groups) groups = a.grant.groups.map(({ group, level, project }) => ({ group, level, ...(project ? { project: true } : {}) }));
    roles = roles.filter((r) => {
      // Guards labelled with `roles` (ensureRoles, ensureGroup) let job roles in only through jobRoleGranted;
      // ensureModelAccess and ensureDepartment check the job role's own model/department access
      if (a.roles && rbac.JOB_ROLES.has(baseRole(r))) return jobRoleGranted(r, a, matched);
      if (a.roles && !a.roles.includes(r)) return false;
      if (a.model && !rbac.canAccess(r, a.model, a.operation, {}).allowed) return false;
      if (a.department && !rbac.canAccessDepartment(r, a.department, {})) return false;
      return true;
    });
  }
  const extra = groups ? { groups } : {};
  if (roles.length === ALL_ROLES.length) return { access: 'signed-in', roles, ...extra };
  return { access: roles.length ? 'roles' : 'nobody', roles, ...extra };
}

// ── 3. Tidy and check ────────────────────────────────────────────────
const METHOD_ORDER = ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'];
routes.sort((a, b) =>
  a.path.localeCompare(b.path, 'en', { sensitivity: 'base' }) ||
  METHOD_ORDER.indexOf(a.method) - METHOD_ORDER.indexOf(b.method));

// A friendly address opens its internal route, so it has that route's access
// (the rewritten request meets the same guards). Matched by path pattern.
for (const r of routes) {
  if (r.address?.kind !== 'rewrite') continue;
  const target = routes.find((t) => t.method === r.method && t.path === r.address.to && !t.address);
  if (target) Object.assign(r, { access: target.access, roles: [...target.roles] });
}

// Same method and path declared twice: Express serves whichever was mounted
// first, so the other is unreachable unless the first calls next('route').
const seen = new Map();
for (const r of routes) {
  const key = `${r.method} ${r.path}`;
  const prev = seen.get(key);
  // Two conditional routers (e.g. the database wizard and the first-run page) are never mounted together
  // An old address redirecting to its friendly one shadows the old route on purpose
  const redirect = prev?.address?.kind === 'redirect' || r.address?.kind === 'redirect';
  if (prev && !(prev.condition && r.condition) && !redirect) warnings.push(`${key} is declared in both ${prev.source} and ${r.source}`);
  else if (!prev) seen.set(key, r);
}

// ── 4. Render ────────────────────────────────────────────────────────
// No version or date in the output: --check compares byte for byte, and either
// would make the committed files stale on every release.
const json = JSON.stringify({ roles: ALL_ROLES, routes, warnings }, null, 2) + '\n';

function who(r) {
  if (r.access === 'public') return 'Public';
  if (r.access === 'signed-in') return 'Any signed-in user';
  if (r.access === 'nobody') return 'Nobody (admin custom grants only)';
  return r.roles.join(', ');
}
function note(r) {
  if (r.address?.kind === 'redirect') return `. Redirects to \`${r.address.to}\``;
  if (r.address?.kind === 'rewrite') return `. Opens \`${r.address.to}\``;
  return '';
}
function section(p) {
  const first = p.split('/')[1] || '';
  return first === '' || first.startsWith(':') ? '/' : `/${first}`;
}

const groups = new Map();
for (const r of routes) {
  const s = section(r.path);
  if (!groups.has(s)) groups.set(s, []);
  groups.get(s).push(r);
}

const pages = routes.filter((r) => r.method === 'GET').length;
const md = [
  '# hcs-app sitemap',
  '',
  'Generated by `npm run sitemap` from the routes Express registers. Do not edit by hand.',
  '',
  `${routes.length} routes: ${pages} pages (GET) and ${routes.length - pages} actions that change data.`,
  '"Who can open" is by role, before any per-user custom grants; admin can always open everything.',
  'It says who can reach a page, not which rows they see: list and record pages still limit some roles',
  'to their own records (rolePermissionsConfig `:own` scopes).',
  '',
  ...(warnings.length ? ['## Warnings', '', ...warnings.map((w) => `- ${w}`), ''] : []),
  ...[...groups].flatMap(([name, rs]) => [
    `## ${name}`,
    '',
    '| Method | Path | Who can open | Declared in |',
    '|---|---|---|---|',
    ...rs.map((r) => `| ${r.method} | \`${r.path}\` | ${who(r)}${note(r)}${r.condition ? `. ${r.condition}` : ''} | ${r.source} |`),
    '',
  ]),
].join('\n');

const outputs = { 'SITEMAP.md': md, 'sitemap.json': json };

if (CHECK) {
  const stale = Object.entries(outputs).filter(([f, body]) => {
    const p = path.join(OUT_DIR, f);
    return !fs.existsSync(p) || fs.readFileSync(p, 'utf8').replace(/\r\n/g, '\n') !== body;
  });
  if (stale.length) {
    console.error(`Out of date: ${stale.map(([f]) => f).join(', ')}. Run npm run sitemap.`);
    process.exit(1);
  }
  console.log('Sitemap is up to date.');
} else {
  fs.mkdirSync(OUT_DIR, { recursive: true });
  for (const [f, body] of Object.entries(outputs)) fs.writeFileSync(path.join(OUT_DIR, f), body);
  console.log(`Wrote ${routes.length} routes to ${path.relative(APP, OUT_DIR) || '.'}/SITEMAP.md and sitemap.json`);
  for (const w of warnings) console.warn(`warning: ${w}`);
}

// Route modules start timers and the database service registers exit hooks;
// none of that is wanted here.
process.exit(0);
