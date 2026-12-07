import { test, describe } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { linkTo, readLink, updateLink, deleteLink, createLink, ACTIONS } from '../services/linkService.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const U = '3f2a9c1e-7b4d-4e8a-9f10-2c6d8e4b1a77';

describe('linkTo builds today\'s record addresses', () => {
  test('read is the default action', () => {
    assert.equal(linkTo('site', U), `/site/read/${U}`);
    assert.equal(linkTo('site', U, 'read'), `/site/read/${U}`);
  });
  test('update, delete and create', () => {
    assert.equal(linkTo('employee', U, 'update'), `/employee/update/${U}`);
    assert.equal(linkTo('vehicle', U, 'delete'), `/vehicle/delete/${U}`);
    assert.equal(linkTo('task', null, 'create'), '/task/create');
    assert.equal(linkTo('task', undefined, 'create'), '/task/create');
  });
  test('section becomes the fragment', () => {
    assert.equal(linkTo('purchase', U, 'read', { section: 'LineItems' }), `/purchase/read/${U}#LineItems`);
    assert.equal(linkTo('user', U, 'update', { section: 'sign-in-security' }), `/user/update/${U}#sign-in-security`);
  });
  test('query is appended before the fragment, skipping empty values', () => {
    assert.equal(linkTo('assignment', null, 'create', { query: { siteId: U } }), `/assignment/create?siteId=${U}`);
    assert.equal(linkTo('attendance', null, 'create', { query: { date: '2026-12-07', x: undefined } }), '/attendance/create?date=2026-12-07');
    assert.equal(linkTo('site', U, 'read', { query: 'tab=rams', section: 'rams' }), `/site/read/${U}?tab=rams#rams`);
  });
  test('object targets carry model and uuid', () => {
    assert.equal(linkTo({ model: 'site', uuid: U }), `/site/read/${U}`);
    assert.equal(linkTo({ basePath: 'rams', uuid: U }, null, 'update'), `/rams/update/${U}`);
  });
  test('uuids and ObjectIds pass through untouched; odd ids are encoded', () => {
    assert.equal(linkTo('vehicle', '65a1b2c3d4e5f60718293a4b'), '/vehicle/read/65a1b2c3d4e5f60718293a4b');
    assert.equal(linkTo('invoice', 'a/b c'), '/invoice/read/a%2Fb%20c');
    assert.equal(linkTo('invoice', 42), '/invoice/read/42');
  });
  test('a missing uuid or model renders like the old `<%= undefined %>` did', () => {
    assert.equal(linkTo('site', undefined), '/site/read/');
    assert.equal(linkTo('site', null), '/site/read/');
    assert.equal(linkTo(undefined, U, 'update'), `//update/${U}`);
  });
  test('unknown actions are a programming error', () => {
    assert.throws(() => linkTo('site', U, 'edit'), /unknown action/);
    assert.deepEqual([...ACTIONS], ['read', 'create', 'update', 'delete', 'section', 'section-undo']);
  });
  test('shorthands', () => {
    assert.equal(readLink('site', U), `/site/read/${U}`);
    assert.equal(updateLink('site', U), `/site/update/${U}`);
    assert.equal(deleteLink('site', U), `/site/delete/${U}`);
    assert.equal(createLink('site', { query: { a: 1 } }), '/site/create?a=1');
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
// Phase 1 changes the address scheme in services/linkService.js alone, so a
// hand-written /<model>/read/<uuid> anywhere else would be left behind.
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
