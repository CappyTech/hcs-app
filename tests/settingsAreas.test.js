import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import express from 'express';

process.env.ENCRYPTION_KEY ||= 'test-key';

/**
 * Settings areas (Phase 4a): every admin and settings page sorted into Your
 * company / People and access / How things work / Starter packs / System.
 * Old addresses answer 301, new ones open the old route, and the System area
 * stays with the admin role.
 */

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');

const settings = (await import('../mongoose/config/settingsAreasConfig.js')).default;
const { AREAS, moves, allPages, configGroupHref } = await import('../mongoose/config/settingsAreasConfig.js');
const routes = await import('../mongoose/routes/settingsAreaRoutes.js');
const registry = (await import('../services/configRegistry.js')).default;
const jobRoleConfig = (await import('../mongoose/services/jobRoleConfigService.js')).default;
const accessGroups = (await import('../mongoose/config/accessGroupsConfig.js')).default;

const USERS = {
  admin: { role: 'admin' },
  director: { role: 'employee', roles: ['director'] },
  employee: { role: 'employee' },
};

let server;
let base;

before(async () => {
  const app = express();
  app.set('view engine', 'ejs');
  app.set('views', path.join(root, 'mongoose', 'views'));
  app.use((req, res, next) => {
    req.user = USERS[req.get('x-test-user')] || null;
    next();
  });
  app.use('/', routes.default);
  // Stand-in for the routers that own the old addresses: say what arrived.
  app.get('*', (req, res) => res.json({ path: req.path, url: req.url, friendly: req.friendlyAddress || null, area: res.locals.settingsArea || null }));
  // The error handler: the status a guard asked for.
  app.use((err, req, res, _next) => res.status(err.statusCode || 500).json({ error: err.message }));
  await new Promise((resolve) => { server = app.listen(0, '127.0.0.1', resolve); });
  base = `http://127.0.0.1:${server.address().port}`;
});

after(() => new Promise((resolve) => server.close(resolve)));

const get = (p, user = 'admin') => fetch(base + p, { redirect: 'manual', headers: { 'x-test-user': user } });
const sample = (pattern) => pattern.replace(/:[A-Za-z_]+/g, 'example-key');

describe('settingsAreasConfig', () => {
  it('has the four company areas and System, in that order', () => {
    assert.deepEqual(AREAS.map((a) => a.id), ['company', 'people', 'how-things-work', 'starter-packs', 'system']);
    assert.ok(AREAS.find((a) => a.id === 'starter-packs').placeholder);
  });

  it('gives every configuration group a home', () => {
    const housed = settings.configGroupsHoused();
    for (const g of registry.GROUPS) assert.ok(housed.includes(g.id), `${g.id} has no settings area`);
    for (const g of registry.GROUPS) assert.notEqual(configGroupHref(g.id), `/admin/config/${g.id}`, g.id);
  });

  it('gives every page a plain description and a unique address', () => {
    const seen = new Set();
    for (const p of allPages()) {
      assert.ok(p.description && p.description.length > 20, `${p.key} needs a "what this does" line`);
      assert.ok(!/[A-Z]{2,}_[A-Z]/.test(p.label + p.description), `${p.key} names a setting id`);
      assert.ok(!/\bslug|json\b/i.test(p.label + p.description), `${p.key} uses developer words`);
      assert.ok(!seen.has(p.href), `${p.href} is used twice`);
      seen.add(p.href);
    }
  });

  it('moves every page under its own area, and keeps the licence where it is', () => {
    for (const m of moves()) assert.ok(m.to.startsWith(`/settings/${m.area}/`), `${m.from} → ${m.to}`);
    const licence = allPages().find((p) => p.key === 'licence');
    assert.equal(licence.href, '/admin/licence');
    assert.equal(licence.from, undefined);
    assert.equal(licence.area, 'system');
    assert.ok(!moves().some((m) => m.from.startsWith('/admin/licence')));
  });

  it('files logs, jobs, security events, the audit log and maintenance under System', () => {
    const system = new Set(allPages().filter((p) => p.area === 'system').map((p) => p.key));
    for (const k of ['logs', 'jobs', 'security-events', 'audit', 'licence', 'maintenance', 'data-check']) assert.ok(system.has(k), k);
  });
});

describe('old addresses', () => {
  it('answer 301 with the new address, the query kept', async () => {
    for (const m of moves()) {
      const res = await get(`${sample(m.from)}?tab=1`);
      assert.equal(res.status, 301, m.from);
      assert.equal(res.headers.get('location'), `${sample(m.to)}?tab=1`, m.from);
    }
  });

  it('redirect the config hub and the job-role editor', async () => {
    assert.equal((await get('/admin/config')).headers.get('location'), '/settings/system/all-settings');
    assert.equal((await get('/admin/config/organisation')).headers.get('location'), '/settings/company/details');
    assert.equal((await get('/admin/job-roles/siteManager')).headers.get('location'), '/settings/people/roles/siteManager');
    assert.equal((await get('/admin/branding')).headers.get('location'), '/settings/company/logo');
  });

  it('leave the licence page and unknown config groups alone', async () => {
    assert.equal((await get('/admin/licence')).status, 200);
    assert.equal((await (await get('/admin/licence')).json()).friendly, null);
    assert.equal((await get('/admin/config/no-such-group')).status, 200);
  });
});

describe('new addresses', () => {
  it('open the old route, with the same query', async () => {
    for (const m of moves()) {
      const res = await get(`${sample(m.to)}?f=2`);
      assert.equal(res.status, 200, m.to);
      const body = await res.json();
      assert.equal(body.path, sample(m.from), m.to);
      assert.equal(body.url, `${sample(m.from)}?f=2`, m.to);
      assert.equal(body.friendly, `${sample(m.to)}?f=2`, m.to);
      assert.equal(body.area, m.area, m.to);
    }
  });
});

describe('who sees what', () => {
  it('admin sees every area, System included', async () => {
    const res = await get('/settings');
    assert.equal(res.status, 200);
    const html = await res.text();
    for (const a of AREAS) assert.ok(html.includes(`data-settings-area="${a.id}"`), a.id);
    for (const a of AREAS) assert.equal((await get(`/settings/${a.id}`)).status, 200, a.id);
  });

  it('a Director (an owner, not admin) never sees System', async () => {
    const res = await get('/settings', 'director');
    assert.equal(res.status, 200);
    const html = await res.text();
    assert.ok(!html.includes('data-settings-area="system"'));
    assert.ok(html.includes('data-settings-area="starter-packs"'));
    assert.equal((await get('/settings/system', 'director')).status, 403);
    assert.equal(routes.canSeeSystem(USERS.director), false);
    assert.equal(routes.canSeeSystem(USERS.admin), true);
  });

  it('shows only the cards whose page would open', () => {
    const company = routes.areaFor(USERS.director, AREAS.find((a) => a.id === 'company'));
    assert.equal(company, null, 'a Director opens no Your company page');
    const people = routes.areaFor(USERS.director, AREAS.find((a) => a.id === 'people'));
    assert.deepEqual(people.sections.flatMap((s) => s.pages.map((p) => p.key)), ['roles-guide']);
  });

  it('an employee gets no settings at all', async () => {
    assert.equal((await get('/settings', 'employee')).status, 403);
    for (const a of AREAS) assert.equal((await get(`/settings/${a.id}`, 'employee')).status, 403, a.id);
  });

  it('a job role can never be given System manage', () => {
    assert.equal(jobRoleConfig.maxLevel('system'), 'view');
    for (const def of Object.values(accessGroups.jobRoles)) {
      assert.ok(!def.grants.some((g) => g.group === 'system' && g.level !== 'view'), def.label);
    }
  });
});

describe('job role names', () => {
  it('make the identifier from the name typed, never asking for one', () => {
    assert.equal(jobRoleConfig.slugFor('Estimator'), 'estimator');
    assert.equal(jobRoleConfig.slugFor('Fire Warden'), 'fireWarden');
    // "Site Manager" is built in, so a second one gets its own identifier and
    // the built-in role's stays as it is.
    const second = jobRoleConfig.slugFor('Site Manager');
    assert.equal(second, 'siteManager2');
    assert.ok(accessGroups.jobRoles.siteManager);
  });

  it('the editor shows names, not identifiers', async () => {
    const fs = await import('node:fs');
    const index = fs.readFileSync(path.join(root, 'mongoose/views/tailwindcss/admin/jobRoles/index.ejs'), 'utf8');
    const edit = fs.readFileSync(path.join(root, 'mongoose/views/tailwindcss/admin/jobRoles/edit.ejs'), 'utf8');
    // The identifier is only ever inside an address, never printed
    for (const src of [index, edit]) assert.ok(!/<%=\s*(r\.)?slug\s*%>/.test(src));
    assert.ok(!/\(<%= l %>\)/.test(edit), 'level ids are not printed beside their names');
  });
});
