/**
 * tests/restRefsAndBadges.test.js
 *
 * 6.199.3:
 *   - Synced (REST) records whose stored uuid isn't one: the app never
 *     rewrites a synced record (hcs-sync owns it), so linkTo links them by
 *     their natural key (a supplier's Code, an invoice's Number) or _id, and
 *     the address router and the read page find them that way.
 *   - Stored values read as words everywhere: header status and badges,
 *     list cells, related-record tables, and permission codes.
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ejs from 'ejs';

process.env.ENCRYPTION_KEY ||= 'test-key';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const imp = (p) => import(pathToFileURL(path.join(root, p)).href);
const VIEWS = path.join(root, 'mongoose', 'views', 'tailwindcss');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8');

const OID = '0123456789abcdef01234567';
const U = '6f1c2b3a-4d5e-4f60-8a7b-9c0d1e2f3a4b';
const junk = `\u001a�-${'x'.repeat(10)}`;

let h; let linkService; let slugService; let words;
before(async () => {
  h = await imp('tests/helpers/recordPage.js');
  await h.loadModels();
  linkService = await imp('services/linkService.js');
  slugService = await imp('mongoose/services/slugService.js');
  words = await imp('services/permissionWordsService.js');
});

describe('synced records with a malformed uuid', () => {
  it('link by their natural key, else _id; a good uuid still wins', () => {
    const { linkTo } = linkService;
    assert.equal(linkTo('supplier', { uuid: junk, Code: 'AB01', _id: OID }), '/suppliers/AB01');
    assert.equal(linkTo('customer', { uuid: junk, Code: 'C 1' }), '/customers/C%201');
    assert.equal(linkTo('invoice', { uuid: junk, Number: 12 }), '/invoices/12');
    assert.equal(linkTo('supplier', { uuid: junk, _id: OID }), `/suppliers/${OID}`);
    assert.equal(linkTo('supplier', { uuid: U, Code: 'AB01' }), `/suppliers/${U}`);
    assert.equal(linkTo('supplier', { uuid: junk, Code: 'AB01' }, 'update'), '/suppliers/AB01/edit');
    // A bare broken uuid has nothing to fall back on: the list.
    assert.equal(linkTo('supplier', junk), '/suppliers');
    // INTERNAL models have no natural key
    assert.equal(linkService.naturalKeyFor('employee'), null);
    assert.equal(linkService.naturalKeyFor('purchase'), 'Number');
  });

  it('every REST link in views and configs passes the row, not just its uuid', () => {
    const rest = Object.keys(linkService.NATURAL_KEYS).join('|');
    const pattern = new RegExp(`linkTo\\(\\s*'(${rest})'\\s*,\\s*[\\w.?]+\\.uuid\\b`);
    const files = [];
    const walk = (dir) => {
      for (const e of fs.readdirSync(path.join(root, dir), { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.(js|ejs)$/.test(e.name)) files.push(p);
      }
    };
    ['mongoose/views/tailwindcss', 'mongoose/config', 'mongoose/controllers', 'mongoose/services'].forEach(walk);
    const bad = files.filter((f) => pattern.test(read(f)));
    assert.deepEqual(bad, []);
    assert.doesNotMatch(read('mongoose/views/tailwindcss/partials/listTable.ejs'), /linkTo\(basePath, row\.uuid/);
  });

  it('the address router finds one by its natural key, a Number only when numeric', async () => {
    const calls = [];
    const Model = {
      schema: { path: (p) => (p === 'Code' ? { instance: 'String' } : p === 'Number' ? { instance: 'Number' } : null) },
      findOne: (q) => {
        calls.push(q);
        const row = q.Code === 'AB01' || q.Number === 12 ? { uuid: junk } : null;
        return { lean: async () => row, setOptions() { return this; } };
      },
    };
    const found = await slugService.findByRef(Model, 'AB01', { naturalKey: 'Code' });
    assert.equal(found.via, 'key');
    assert.equal((await slugService.findByRef(Model, '12', { naturalKey: 'Number' })).via, 'key');
    assert.deepEqual(slugService.naturalFilter(Model, 'Number', '12'), { Number: 12 });
    assert.equal(slugService.naturalFilter(Model, 'Number', 'abc'), null);
    assert.equal(slugService.naturalFilter(Model, null, 'AB01'), null);
    assert.equal(await slugService.findByRef(Model, 'nope', { naturalKey: 'Code' }), null);
  });

  it('the read route takes a natural key or _id; other routes still need a uuid', async () => {
    const { readRefAllowed } = await imp('mongoose/routes/CRUDRoutes.js');
    assert.equal(readRefAllowed('/supplier/read/:uuid', 'AB01'), true);
    assert.equal(readRefAllowed('/invoice/read/:uuid', '12'), true);
    assert.equal(readRefAllowed('/employee/read/:uuid', OID), true);
    assert.equal(readRefAllowed('/employee/read/:uuid', 'someone'), false);
    assert.equal(readRefAllowed('/supplier/read/:uuid', junk), false);
    assert.equal(readRefAllowed('/supplier/update/:uuid', 'AB01'), false);
    assert.equal(readRefAllowed('/supplier/:uuid', 'AB01'), false);
    assert.match(read('mongoose/routes/CRUDRoutes.js'), /req\.method === "GET" && readRefAllowed\(req\.route\?\.path, uuid\)/);
  });

  it('the router and the read page fall back to the natural key and _id, and never write', () => {
    const router = read('mongoose/routes/addressRoutes.js');
    assert.match(router, /findByRef\(Model, ref, \{ naturalKey \}\)/);
    const crud = read('mongoose/controllers/CRUDController.js');
    const at = crud.indexOf('const findForRead = async (ref) =>');
    assert.ok(at > 0);
    assert.match(crud, /await findForRead\(req\.params\.uuid\)/);
    const body = crud.slice(at, crud.indexOf('};', at));
    assert.match(body, /naturalFilter\(Model, naturalKeyFor\(modelName\), ref\)/);
    assert.doesNotMatch(body, /updateOne|save\(|findOneAndUpdate/);
  });
});

describe('stored values read as words', () => {
  it('the employee header: status and badges', async () => {
    const item = { _id: OID, uuid: U, name: 'Test Person', status: 'active', type: 'full-time' };
    const { html, recordPage } = await h.renderRecordPage('employee', item);
    assert.equal(recordPage.header.statusLabel, 'Active');
    assert.ok(recordPage.header.badges.some((b) => b.text === 'Full time'));
    assert.ok(!recordPage.header.badges.some((b) => b.text === 'full-time'));
    assert.match(html, />Active</);
    assert.doesNotMatch(html, />\s*full-time\s*</);
    assert.doesNotMatch(html, />\s*active\s*</);
  });

  it('a status pill reads as words, keeps its colour, and prefers a given label', async () => {
    const file = path.join(VIEWS, 'partials', '_status-badge.ejs');
    const pending = await ejs.renderFile(file, { status: 'pending' });
    assert.match(pending, />Pending</);
    assert.match(pending, /bg-yellow-100/);
    assert.match(await ejs.renderFile(file, { status: 'in_progress' }), /bg-yellow-100[^>]*>In progress</);
    assert.match(await ejs.renderFile(file, { status: 'approved', label: 'Signed off' }), /bg-green-100[^>]*>Signed off</);
    // Written for people already: left as it is
    assert.match(await ejs.renderFile(file, { status: 'In Progress' }), />In Progress</);
  });

  it('related-record tables and the Details card go through the same pill', () => {
    assert.match(read('mongoose/views/tailwindcss/partials/record/_related.ejs'), /_status-badge', \{ status: cell\.badge \}/);
    assert.match(read('mongoose/views/tailwindcss/partials/section/_display.ejs'), /_status-badge', \{ status: value, label: f\.optionLabels/);
  });

  it('list columns carry their choice labels, and cells use them', async () => {
    const { mdb } = await h.loadModels();
    const lc = await imp('mongoose/controllers/listController.js');
    const headers = lc.withChoiceLabels([{ key: 'type', label: 'Type' }, { key: 'name', label: 'Name' }], mdb.INTERNAL.employee, 'employee');
    assert.equal(headers[0].optionLabels['full-time'], 'Full time');
    assert.equal(headers[1].optionLabels, undefined);
    const table = read('mongoose/views/tailwindcss/partials/listTable.ejs');
    assert.doesNotMatch(table, /toUpperCase\(\)\) %>/);
    assert.match(table, /_statusWord\(h, _rawVal\)/);
    assert.match(table, /_statusWord\(h, v\)/);
  });

  it('permission codes read as words', () => {
    assert.deepEqual(words.operationsOf('crudl').map((o) => o.label), ['Create', 'Read', 'Update', 'Delete', 'List']);
    const own = words.operationsOf('r:own,u:own,l');
    assert.deepEqual(own.map((o) => [o.label, o.ownOnly]), [['Read', true], ['Update', true], ['List', false]]);
    assert.equal(words.operationsOf('r:project')[0].sitesOnly, true);
    assert.equal(words.modelWords('_wildcard'), 'All records');
    assert.equal(words.modelWords('holidayRequest'), 'Holiday request');
    assert.match(read('mongoose/config/CRUDControllerConfig.js'), /permissionWords\.operationsOf\(perms\)/);
  });
});
