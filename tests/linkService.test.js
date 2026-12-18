import { test, describe, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  linkTo, readLink, updateLink, deleteLink, createLink, ACTIONS,
  setAddresses, addressFor, rememberSlug, forgetSlugs, slugFor,
} from '../services/linkService.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const U = '3f2a9c1e-7b4d-4e8a-9f10-2c6d8e4b1a77';
const V = '9b8c7d6e-5f40-4a1b-8c2d-3e4f5a6b7c8d';

describe('linkTo builds friendly record addresses', () => {
  beforeEach(() => { setAddresses({}); forgetSlugs(); });
  after(() => { setAddresses({}); forgetSlugs(); });

  test('read is the default action and names the thing, not the operation', () => {
    assert.equal(linkTo('site', U), `/sites/${U}`);
    assert.equal(linkTo('site', U, 'read'), `/sites/${U}`);
  });
  test('create is /new, update is /edit; delete is unchanged for now', () => {
    assert.equal(linkTo('employee', U, 'update'), `/employees/${U}/edit`);
    assert.equal(linkTo('vehicle', U, 'delete'), `/vehicle/delete/${U}`);
    assert.equal(linkTo('task', null, 'create'), '/tasks/new');
    assert.equal(linkTo('task', undefined, 'create'), '/tasks/new');
  });
  test('a section edits one part: its own address, or a modal on the record page', () => {
    assert.equal(linkTo('site', U, 'update', { section: 'managers' }), `/sites/${U}/edit/managers`);
    assert.equal(linkTo('site', U, 'update', { section: 'managers', modal: true }), `/sites/${U}#edit-managers`);
    // The section endpoint itself (form posts, pop-up fetches) keeps the uuid
    rememberSlug('site', U, 'north-yard');
    assert.equal(linkTo('site', U, 'section', { section: 'managers' }), `/site/${U}/section/managers`);
    assert.equal(linkTo('site', U, 'section-undo', { section: 'managers' }), `/site/${U}/section/managers/undo`);
    assert.equal(linkTo('site', U, 'update', { section: 'managers' }), '/sites/north-yard/edit/managers');
  });
  test('on a record page a section is still the fragment; anchor is a fragment anywhere', () => {
    assert.equal(linkTo('purchase', U, 'read', { section: 'LineItems' }), `/purchases/${U}#LineItems`);
    assert.equal(linkTo('user', U, 'update', { anchor: 'sign-in-security' }), `/users/${U}/edit#sign-in-security`);
  });
  test('query is appended before the fragment, skipping empty values', () => {
    assert.equal(linkTo('assignment', null, 'create', { query: { siteId: U } }), `/assignments/new?siteId=${U}`);
    assert.equal(linkTo('attendance', null, 'create', { query: { date: '2026-12-07', x: undefined } }), '/attendances/new?date=2026-12-07');
    assert.equal(linkTo('site', U, 'read', { query: 'tab=rams', section: 'rams' }), `/sites/${U}?tab=rams#rams`);
  });
  test('object targets carry model, uuid and slug', () => {
    assert.equal(linkTo({ model: 'site', uuid: U }), `/sites/${U}`);
    assert.equal(linkTo({ model: 'site', uuid: U, slug: 'north-yard' }), '/sites/north-yard');
    assert.equal(linkTo({ basePath: 'ramstask', uuid: U }, null, 'update'), `/ramstasks/${U}/edit`);
  });
  test('the model segment is case-insensitive (camelCase segments still work)', () => {
    assert.equal(linkTo('vehicleService', U), `/vehicleservices/${U}`);
  });
  test('a known slug replaces the uuid', () => {
    rememberSlug('site', U, 'north-yard');
    assert.equal(slugFor('site', U), 'north-yard');
    assert.equal(linkTo('site', U), '/sites/north-yard');
    assert.equal(linkTo('site', U, 'update'), '/sites/north-yard/edit');
    assert.equal(linkTo('site', V), `/sites/${V}`);
    assert.equal(linkTo('site', U, 'delete'), `/site/delete/${U}`, 'delete keeps the uuid');
    rememberSlug('site', U, null);
    assert.equal(linkTo('site', U), `/sites/${U}`);
  });
  test('the address book decides the path, and renames it', () => {
    setAddresses({ site: '/jobs', rams: '/rams', countryentry: '/countries' });
    assert.equal(addressFor('site'), '/jobs');
    assert.equal(linkTo('site', U), `/jobs/${U}`);
    assert.equal(linkTo('site', null, 'create'), '/jobs/new');
    assert.equal(linkTo('rams', U), `/rams/${U}`);
    // A segment the book doesn't list keeps the old address
    assert.equal(linkTo('paperless/ocrdocument', U), `/paperless/ocrdocument/read/${U}`);
    assert.equal(linkTo('nobody', null, 'create'), '/nobody/create');
    assert.equal(linkTo('nobody', U, 'read', { section: 'x' }), `/nobody/read/${U}#x`);
  });
  test('uuids and ObjectIds pass through untouched; odd ids are encoded', () => {
    assert.equal(linkTo('vehicle', '65a1b2c3d4e5f60718293a4b'), '/vehicles/65a1b2c3d4e5f60718293a4b');
    assert.equal(linkTo('invoice', 'a/b c'), '/invoices/a%2Fb%20c');
    assert.equal(linkTo('invoice', 42), '/invoices/42');
  });
  test('a missing uuid or model renders without throwing', () => {
    assert.equal(linkTo('site', undefined), '/sites/');
    assert.equal(linkTo('site', null), '/sites/');
    assert.equal(linkTo(undefined, U, 'update'), `//update/${U}`);
  });
  test('unknown actions are a programming error', () => {
    assert.throws(() => linkTo('site', U, 'edit'), /unknown action/);
    assert.deepEqual([...ACTIONS], ['read', 'create', 'update', 'delete', 'archive', 'restore', 'section', 'section-undo']);
  });
  test('shorthands', () => {
    assert.equal(readLink('site', U), `/sites/${U}`);
    assert.equal(updateLink('site', U), `/sites/${U}/edit`);
    assert.equal(deleteLink('site', U), `/site/delete/${U}`);
    assert.equal(createLink('site', { query: { a: 1 } }), '/sites/new?a=1');
  });
});

describe('linkTo reaches every view', () => {
  test('app.js imports linkService and puts linkTo on app.locals', () => {
    const app = fs.readFileSync(path.join(ROOT, 'app.js'), 'utf8');
    assert.match(app, /import \{ linkTo as __linkTo \} from '\.\/services\/linkService\.js'/);
    assert.match(app, /app\.locals\.linkTo = __linkTo;/);
  });
});

// ── Guard: record links go through linkTo, never hardcoded ────────────────
// The address scheme lives in services/linkService.js alone, so a hand-written
// /<model>/read/<uuid> anywhere else would bypass it (and cost a redirect).
// Route *definitions* (/read/:uuid) and comments are not links. Anything else
// that must stay hardcoded goes in ALLOW with a reason.
const ALLOW = [
  // [file (posix, from repo root), substring on the line, reason]
  ['mongoose/routes/CRUDRoutes.js', '/read/:uuid', 'route definition'],
  ['mongoose/routes/CRUDRoutes.js', '/update/:uuid', 'route definition'],
  ['mongoose/routes/CRUDRoutes.js', '/delete/:uuid', 'route definition'],
  ['mongoose/routes/fileRoutes.js', '/:model/delete/:uuid/:filename', 'route definition (file delete)'],
  ['mongoose/routes/ramsTaskRoutes.js', '/ramstask/update/:uuid', 'route definition'],
  ['mongoose/routes/ramsTaskRoutes.js', "router.get('/ramstask/create'", 'route definition'],
  ['mongoose/routes/companyHolidayRoutes.js', "router.get('/holidaycustom/create'", 'route definition'],
  ['mongoose/routes/addressRoutes.js', '/read/:uuid', 'old-address redirect route'],
  ['mongoose/routes/addressRoutes.js', '/update/:uuid', 'old-address redirect route'],
  ['mongoose/routes/addressRoutes.js', '/create`, mark((req, res) => permanent', 'old-address redirect route'],
  ['mongoose/routes/addressRoutes.js', "rewrite(req, next, `/${seg}/create`)", 'internal rewrite target'],
];

function walk(dir, exts, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, exts, out);
    else if (exts.some((x) => e.name.endsWith(x))) out.push(p);
  }
  return out;
}

const isComment = (line) => /^\s*(\/\/|\*|\/\*)/.test(line);
// "/<model>/read/…", "/${m}/update/…", "/<%= m %>/delete/…", "/<model>/create" (quoted)
const RECORD_LINK = /\/(?:[A-Za-z]+|\$\{[^}]+\}|<%=[^%]+%>)\/(?:read|update|delete)\/|['"`]\/(?:[A-Za-z]+|\$\{[^}]+\}|<%=[^%]+%>)\/create(?:['"`?#]|\$\{)/;

describe('no hardcoded record links', () => {
  const targets = [
    ...walk(path.join(ROOT, 'mongoose/views/tailwindcss'), ['.ejs']),
    ...['mongoose/controllers', 'mongoose/routes', 'mongoose/services', 'mongoose/config', 'services', 'public/js']
      .flatMap((d) => walk(path.join(ROOT, d), ['.js'])),
    path.join(ROOT, 'app.js'),
  ].filter((f) => !/linkService\.js$|apiDocsGenerated\.js$|\.min\.js$/.test(f));

  test('every record link in views, controllers, routes, services, config and public/js uses linkTo', () => {
    const offenders = [];
    for (const file of targets) {
      const rel = path.relative(ROOT, file).split(path.sep).join('/');
      fs.readFileSync(file, 'utf8').split(/\r?\n/).forEach((line, i) => {
        if (isComment(line) || !RECORD_LINK.test(line)) return;
        if (line.includes('partials/read/')) return; // include() of a partial, not a link
        if (ALLOW.some(([f, s]) => f === rel && line.includes(s))) return;
        offenders.push(`${rel}:${i + 1}: ${line.trim().slice(0, 140)}`);
      });
    }
    assert.deepEqual(offenders, [], `Build these links with linkTo() (services/linkService.js), or add a reasoned ALLOW entry:\n${offenders.join('\n')}`);
  });

  test('the guard catches a hardcoded link', () => {
    for (const bad of ['<a href="/site/read/<%= s.uuid %>">', 'res.redirect(`/rams/read/${r.uuid}`)', "href: '/task/create'",
      '<a href="/<%= basePath %>/update/<%= item.uuid %>">', '`/${model}/create`']) {
      assert.ok(RECORD_LINK.test(bad), bad);
    }
    for (const ok of ["<%= linkTo('site', s.uuid) %>", "<%- include('../partials/read/_lineitems-card') %>", "'/company-docs/policies/create'"]) {
      assert.ok(!RECORD_LINK.test(ok) || ok.includes('partials/read/'), ok);
    }
  });
});
