import { describe, it, before, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import mongoose from 'mongoose';
import express from 'express';

process.env.ENCRYPTION_KEY ||= 'test-key';

/**
 * Friendly addresses (/sites/<slug>) rewrite onto the old internal routes, so
 * the same guards, ownership checks and handlers run. These tests prove it by
 * asking two apps the same question: a baseline with only the CRUD routes
 * (the app before this change) at /<model>/read/<uuid>, and the real order
 * (address routes first) at the friendly address. Every role must get the
 * same answer from both. Then the redirects from old addresses.
 */

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const imp = (p) => import(pathToFileURL(path.join(root, p)).href);

const oid = () => new mongoose.Types.ObjectId();
const E1 = oid();
const E2 = oid();
const U = {
  e1: '1a2b3c4d-1111-4aaa-8bbb-000000000001',
  e2: '1a2b3c4d-2222-4aaa-8bbb-000000000002',
  v1: '1a2b3c4d-3333-4aaa-8bbb-000000000003',
  v2: '1a2b3c4d-4444-4aaa-8bbb-000000000004',
  s1: '1a2b3c4d-5555-4aaa-8bbb-000000000005',
  a1: '1a2b3c4d-6666-4aaa-8bbb-000000000006',
  missing: '1a2b3c4d-9999-4aaa-8bbb-000000000009',
};

// Test records only: made-up names, nothing from a real company.
const ROWS = {
  employee: [
    { _id: E1, uuid: U.e1, name: 'Test Person One', slug: 'test-person-one' },
    { _id: E2, uuid: U.e2, name: 'Test Person Two', slug: 'test-person-two', oldSlugs: ['test-person-2'] },
  ],
  vehicle: [
    { _id: oid(), uuid: U.v1, registrationNumber: 'TE57 AAA', slug: 'te57-aaa', employeeId: E1 },
    { _id: oid(), uuid: U.v2, registrationNumber: 'TE57 BBB', slug: 'te57-bbb', employeeId: E2 },
  ],
  site: [
    { _id: oid(), uuid: U.s1, title: 'Example Yard', slug: 'example-yard' },
  ],
  attendance: [
    { _id: oid(), uuid: U.a1, employeeId: E1 },
  ],
};

// Equality (arrays contain), $or, $ne: enough for the lookups involved.
function matches(doc, filter = {}) {
  return Object.entries(filter).every(([k, cond]) => {
    if (k === '$or') return cond.some((f) => matches(doc, f));
    const v = doc[k];
    if (cond && typeof cond === 'object' && '$ne' in cond) return String(v) !== String(cond.$ne);
    if (cond && typeof cond === 'object' && !(cond instanceof mongoose.Types.ObjectId)) return true;
    if (Array.isArray(v)) return v.map(String).includes(String(cond));
    return v !== undefined && String(v) === String(cond);
  });
}

const chain = (run) => {
  const q = {
    select: () => q, sort: () => q, limit: () => q, skip: () => q, populate: () => q, setOptions: () => q,
    lean: async () => run(),
    then: (a, b) => Promise.resolve(run()).then(a, b),
  };
  return q;
};

async function standIn(modelName) {
  const { schema } = (await imp(`mongoose/models/mongoose/INTERNAL/${modelName}.js`)).default;
  const { slugPlugin } = await imp('mongoose/services/slugService.js');
  const { SLUG_SOURCES } = await imp('mongoose/config/addressConfig.js');
  if (SLUG_SOURCES[modelName] && !schema.path('slug')) schema.plugin(slugPlugin, { model: modelName, source: SLUG_SOURCES[modelName] });
  const docs = ROWS[modelName];
  return {
    modelName,
    schema,
    find: (f) => chain(() => docs.filter((d) => matches(d, f)).map((d) => ({ ...d }))),
    findOne: (f) => chain(() => { const d = docs.find((x) => matches(x, f)); return d ? { ...d } : null; }),
    exists: async (f) => (docs.some((d) => matches(d, f)) ? { _id: 1 } : null),
    countDocuments: async (f) => docs.filter((d) => matches(d, f)).length,
  };
}

let baseline, friendly, servers = [];
let ensureRouteAccess;

function makeApp(routers) {
  const app = express();
  app.use((req, res, next) => {
    const role = req.get('x-role');
    if (role) req.user = { _id: 'u1', role, roles: [role], employeeId: role === 'employee' ? E1 : undefined };
    res.render = (view, locals) => res.json({ view: String(view).replace(/\\/g, '/'), message: locals?.error?.message || null, uuid: locals?.item?.uuid || null });
    next();
  });
  // As in app.js: the global route rule runs on the address that was asked for
  app.use(ensureRouteAccess);
  for (const r of routers) app.use('/', r);
  app.use((req, res) => res.status(404).json({ generic404: true }));
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => res.status(err.statusCode || err.status || 500).json({ error: err.message }));
  return app;
}

async function listen(app) {
  const server = app.listen(0);
  await new Promise((r) => server.once('listening', r));
  servers.push(server);
  return `http://127.0.0.1:${server.address().port}`;
}

const ask = async (base, url, role) => {
  const res = await fetch(base + url, { redirect: 'manual', headers: role ? { 'x-role': role } : {} });
  const type = res.headers.get('content-type') || '';
  const body = type.includes('json') ? await res.json() : null;
  return { status: res.status, location: res.headers.get('location'), body };
};

before(async () => {
  const mdb = (await imp('mongoose/services/mongooseDatabaseService.js')).default;
  for (const name of Object.keys(ROWS)) mdb.INTERNAL[name] = await standIn(name);
  mdb.INTERNAL.connection = mongoose.createConnection();
  mdb.REST.connection = mongoose.createConnection();

  ensureRouteAccess = (await imp('services/authService.js')).default.ensureRouteAccess;
  const crud = (await imp('mongoose/routes/CRUDRoutes.js')).default;
  const addresses = (await imp('mongoose/routes/addressRoutes.js')).default;
  const { rememberSlug } = await imp('services/linkService.js');
  for (const [model, rows] of Object.entries(ROWS)) for (const r of rows) rememberSlug(model, r.uuid, r.slug);

  baseline = await listen(makeApp([crud]));
  friendly = await listen(makeApp([addresses, crud]));
});

after(() => servers.forEach((s) => s.close()));

describe('friendly addresses run the same guards and scoping as the old routes', () => {
  const ROLES = ['admin', 'accountant', 'employee', 'subcontractor', 'client', 'hmrc'];
  const CASES = [
    ['employee', U.e1, 'test-person-one'],
    ['employee', U.e2, 'test-person-two'],
    ['vehicle', U.v1, 'te57-aaa'],
    ['vehicle', U.v2, 'te57-bbb'],
    ['site', U.s1, 'example-yard'],
  ];
  for (const [model, uuid, slug] of CASES) {
    for (const role of ROLES) {
      it(`${role}: /${model}s/${slug} answers exactly as /${model}/read/<uuid> did`, async () => {
        const old = await ask(baseline, `/${model}/read/${uuid}`, role);
        const now = await ask(friendly, `/${model}s/${slug}`, role);
        assert.equal(now.status, old.status);
        assert.deepEqual(now.body, old.body);
      });
    }
  }

  it('the app-wide route rule for the old path (/attendance) still applies at the new one', async () => {
    for (const role of ROLES) {
      const old = await ask(baseline, `/attendance/read/${U.a1}`, role);
      const now = await ask(friendly, `/attendances/${U.a1}`, role);
      assert.equal(now.status, old.status, role);
      assert.deepEqual(now.body, old.body, role);
    }
  });

  it('a route rule that is the only thing in the way still bites at the new address', async () => {
    // The employee may read their own vehicle; a company rule on the old
    // path ('/vehicle', admin only) is all that stops them.
    const { default: rbac } = await imp('mongoose/config/rolePermissionsConfig.js');
    assert.equal((await ask(friendly, '/vehicles/te57-aaa', 'employee')).status, 200);
    rbac.routeAccess['/vehicle'] = ['admin'];
    try {
      assert.equal((await ask(baseline, `/vehicle/read/${U.v1}`, 'employee')).status, 403);
      assert.equal((await ask(friendly, '/vehicles/te57-aaa', 'employee')).status, 403);
      assert.equal((await ask(friendly, '/vehicles/te57-aaa', 'admin')).status, 200);
    } finally {
      delete rbac.routeAccess['/vehicle'];
    }
  });

  it('an employee sees their own record and vehicle, and is refused the others', async () => {
    assert.equal((await ask(friendly, '/employees/test-person-one', 'employee')).status, 200);
    assert.equal((await ask(friendly, '/employees/test-person-two', 'employee')).status, 403);
    assert.equal((await ask(friendly, '/vehicles/te57-aaa', 'employee')).status, 200);
    assert.equal((await ask(friendly, '/vehicles/te57-bbb', 'employee')).status, 403);
  });

  it('edit and section addresses meet the update guards', async () => {
    for (const role of ROLES) {
      const old = await ask(baseline, `/site/update/${U.s1}`, role);
      const now = await ask(friendly, '/sites/example-yard/edit', role);
      assert.equal(now.status, old.status, role);
      // One section's address opens the section editor, behind the same guards
      const oldSection = await ask(baseline, `/site/${U.s1}/section/managers`, role);
      const section = await ask(friendly, '/sites/example-yard/edit/managers', role);
      assert.equal(section.status, oldSection.status, `${role} (section)`);
      assert.deepEqual(section.body, oldSection.body, `${role} (section)`);
    }
  });

  it('an unknown record still gets the page\'s own not found', async () => {
    const old = await ask(baseline, `/site/read/${U.missing}`, 'admin');
    const now = await ask(friendly, `/sites/${U.missing}`, 'admin');
    assert.equal(now.status, 404);
    assert.deepEqual(now.body, old.body);
    assert.equal((await ask(friendly, '/sites/no-such-site', 'admin')).body?.generic404, true);
  });
});

describe('one address per record', () => {
  it('a uuid moves to the slug for someone allowed in', async () => {
    const r = await ask(friendly, `/sites/${U.s1}`, 'admin');
    assert.equal(r.status, 301);
    assert.equal(r.location, '/sites/example-yard');
  });
  it('an old slug moves to the current one', async () => {
    const r = await ask(friendly, '/employees/test-person-2?tab=x', 'admin');
    assert.equal(r.status, 301);
    assert.equal(r.location, '/employees/test-person-two?tab=x');
  });
  it('someone not allowed in is not told the name: the uuid serves the refusal', async () => {
    const r = await ask(friendly, `/sites/${U.s1}`, 'client');
    assert.notEqual(r.status, 301);
    assert.equal(r.status, (await ask(baseline, `/site/read/${U.s1}`, 'client')).status);
  });
});

describe('old addresses redirect', () => {
  it('read, update and create move permanently, keeping the query', async () => {
    let r = await ask(friendly, `/site/read/${U.s1}?from=email`, 'admin');
    assert.equal(r.status, 301);
    assert.equal(r.location, '/sites/example-yard?from=email');
    r = await ask(friendly, `/site/update/${U.s1}`, 'admin');
    assert.equal(r.location, '/sites/example-yard/edit');
    r = await ask(friendly, '/site/create?x=1', 'admin');
    assert.equal(r.status, 301);
    assert.equal(r.location, '/sites/new?x=1');
  });
  it('without access the redirect uses the uuid, so the name is not revealed', async () => {
    const r = await ask(friendly, `/site/read/${U.s1}`, 'client');
    assert.equal(r.status, 301);
    assert.equal(r.location, `/sites/${U.s1}`);
  });
  it('an own-records-only role is only told the names of its own records', async () => {
    let r = await ask(friendly, `/employee/read/${U.e1}`, 'employee');
    assert.equal(r.location, '/employees/test-person-one', 'their own record: the friendly name');
    r = await ask(friendly, `/employee/read/${U.e2}`, 'employee');
    assert.equal(r.location, `/employees/${U.e2}`, 'someone else: the uuid');
    r = await ask(friendly, `/employees/${U.e2}`, 'employee');
    assert.equal(r.status, 403, 'and the page refuses, without a redirect naming them');
    r = await ask(friendly, '/employees/test-person-2', 'employee');
    assert.equal(r.status, 403, 'an old slug of someone else is refused, not redirected to the new name');
  });
  it('forms still post to the old paths: POST is not redirected', async () => {
    const r = await ask(friendly, `/site/read/${U.s1}`, 'admin');
    assert.equal(r.status, 301);
    const post = await fetch(`${friendly}/site/${U.s1}`, { method: 'POST', redirect: 'manual', headers: { 'x-role': 'client' } });
    assert.notEqual(post.status, 301);
    const del = await fetch(`${friendly}/site/delete/${U.s1}`, { redirect: 'manual', headers: { 'x-role': 'client' } });
    assert.notEqual(del.status, 301, 'delete stays where it is');
  });
  it('/sites/new opens the create page through its guards', async () => {
    for (const role of ['admin', 'employee', 'client']) {
      const old = await ask(baseline, '/site/create', role);
      const now = await ask(friendly, '/sites/new', role);
      assert.equal(now.status, old.status, role);
    }
  });
});
