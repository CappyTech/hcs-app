import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import mdb from '../mongoose/services/mongooseDatabaseService.js';
import registry from '../mongoose/config/overviews/index.js';
import builtIns from '../mongoose/config/savedViewsConfig.js';
import views from '../mongoose/services/savedViewService.js';
import rbac from '../mongoose/config/rolePermissionsConfig.js';

const as = (role, id = `0000000000000000000000${role.length.toString().padStart(2, '0')}`) =>
  ({ user: { _id: id, role, customPermissions: {} }, query: {}, originalUrl: '/sites' });

describe('savedViewService.cleanQuery', () => {
  it('keeps list state only, sorted, and drops paging, export and unknown keys', () => {
    const q = views.cleanQuery({ page: '3', format: 'csv', search: 'yard', tab: 'In Progress', f_status: 'Planned', evil: 'x', sv: 'abc', order: 'asc', sort: 'endDate' });
    assert.equal(q, 'f_status=Planned&order=asc&search=yard&sort=endDate&tab=In+Progress');
  });
  it('joins repeated cols and accepts a query string', () => {
    assert.equal(views.cleanQuery({ cols: ['title', 'status'] }), 'cols=title%2Cstatus');
    assert.equal(views.cleanQuery('?view=site.mine&page=2'), 'view=site.mine');
  });
  it('refuses bad sort, order, limit and over-long values', () => {
    assert.equal(views.cleanQuery({ sort: '$where', order: 'sideways', limit: '9999', search: 'x'.repeat(201) }), '');
    assert.equal(views.cleanQuery({ 'f_startDate_from': '2026-01-01', 'f_bad key': '1' }), 'f_startDate_from=2026-01-01');
  });
  it('ignores objects (no nested query injection)', () => {
    assert.equal(views.cleanQuery({ search: { $gt: '' } }), '');
  });
});

describe('savedViewService.pickColumns', () => {
  const headers = [{ key: 'title', label: 'Name' }, { key: 'status', label: 'Status' }, { key: 'endDate', label: 'End' }];
  it('narrows and orders by the chosen columns', () => {
    assert.deepEqual(views.pickColumns(headers, 'endDate,title').map((h) => h.key), ['endDate', 'title']);
    assert.deepEqual(views.pickColumns(headers, ['status']).map((h) => h.key), ['status']);
  });
  it('keeps every header when nothing chosen exists', () => {
    assert.equal(views.pickColumns(headers, 'nope').length, 3);
    assert.equal(views.pickColumns(headers, undefined), headers);
  });
});

describe('built-in views (config/savedViewsConfig.js)', () => {
  it('have unique keys and generic names', () => {
    const keys = builtIns.map((v) => v.key);
    assert.equal(new Set(keys).size, keys.length);
    for (const v of builtIns) assert.match(v.key, /^[a-z][a-z0-9-]+$/);
  });
  it('each opens a list with an overview node, and any figure belongs to that node', () => {
    for (const v of builtIns) {
      const node = registry.getNodeForList(v.list);
      assert.ok(node, `${v.key}: no overview node for list ${v.list}`);
      if (v.query.view) {
        const found = registry.getFigure(v.query.view);
        assert.ok(found, `${v.key}: figure ${v.query.view} not found`);
        assert.equal(found.node.id, node.id, `${v.key}: figure belongs to another list`);
      }
      // A cleaned query keeps everything the config asks for
      assert.equal(views.cleanQuery(v.query), new URLSearchParams(Object.entries(v.query).sort()).toString(), v.key);
    }
  });
  it('column choices name columns the list defines', () => {
    for (const v of builtIns.filter((b) => b.query.cols)) {
      const defined = new Set((registry.getNodeForList(v.list).list?.columns || []).map((c) => c.field));
      for (const c of v.query.cols.split(',')) assert.ok(defined.has(c), `${v.key}: ${c}`);
    }
  });
  it('builtInDocs resolve the path, model and an area for each', () => {
    const docs = views.builtInDocs();
    const sites = docs.find((d) => d.builtInKey === 'my-live-sites');
    assert.equal(sites.path, '/sites');
    assert.equal(sites.model, 'site');
    assert.equal(sites.scope, 'builtin');
    assert.equal(views.areaFor('site'), 'projects');
    assert.equal(views.areaFor('vehicle'), 'fleet');
    for (const d of docs) assert.ok(views.areaFor(d.list), `${d.builtInKey} has no area`);
  });
});

describe('savedViewService permissions', () => {
  const owner = { _id: 'u1', role: 'employee', customPermissions: {} };
  const other = { _id: 'u2', role: 'employee', customPermissions: {} };
  const admin = { _id: 'u3', role: 'admin', customPermissions: {} };
  it('personal: only the owner sees and manages it', () => {
    const v = { scope: 'personal', ownerId: 'u1' };
    assert.equal(views.canSee(owner, v), true);
    assert.equal(views.canSee(other, v), false);
    assert.equal(views.canManage(owner, v), true);
    assert.equal(views.canManage(admin, v), false);
  });
  it('shared: everyone sees it, only sharers manage it; built-in: nobody manages', () => {
    assert.equal(views.canSee(other, { scope: 'shared' }), true);
    assert.equal(views.canManage(other, { scope: 'shared', ownerId: 'u2' }), false);
    assert.equal(views.canManage(admin, { scope: 'shared' }), true);
    assert.equal(views.canManage(admin, { scope: 'builtin' }), false);
  });
  it('sharing is the /views/share route (admin by default)', () => {
    assert.ok(rbac.getAllowedRolesForRoute(views.SHARE_ROUTE));
    assert.equal(views.canShare(admin), true);
    assert.equal(views.canShare(other), false);
    assert.equal(views.canShare({ ...other, customPermissions: { routes: [views.SHARE_ROUTE] } }), true);
  });
  it('the list rule: model access plus data scoping, as the list applies it', async () => {
    const view = { list: 'site', model: 'site', path: '/sites' };
    const allow = views.createAccess({ scopeQuery: async () => ({}) });
    assert.equal(await allow(as('admin'), view), true);
    // A client may not list sites at all
    assert.equal(await allow(as('client'), view), false);
    // Own records only, but not linked to one: scope null
    const unlinked = views.createAccess({ scopeQuery: async () => null });
    assert.equal(await unlinked(as('admin'), view), false);
  });
});

describe('savedViewService store', () => {
  let docs;
  function fakeModel() {
    const matches = (q) => (d) => Object.entries(q).every(([k, v]) => {
      if (k === '$or') return v.some((alt) => matches(alt)(d));
      if (v && typeof v === 'object' && v.$in) return v.$in.includes(d[k]);
      if (v && typeof v === 'object' && v.$nin) return !v.$nin.includes(d[k]);
      return String(d[k]) === String(v);
    });
    return {
      find: (q) => ({ lean: async () => docs.filter(matches(q)) }),
      findOne: (q) => ({ lean: async () => docs.find(matches(q)) || null }),
      create: async (d) => { const doc = { uuid: '11111111-1111-1111-1111-111111111111', ...d }; docs.push(doc); return { toObject: () => doc }; },
      updateOne: async (q, u) => {
        const ex = docs.find(matches(q));
        if (ex) { Object.assign(ex, u.$set); return { upsertedCount: 0 }; }
        docs.push({ ...q, ...u.$setOnInsert, ...u.$set });
        return { upsertedCount: 1 };
      },
      deleteMany: async (q) => { const before = docs.length; docs = docs.filter((d) => !matches(q)(d)); return { deletedCount: before - docs.length }; },
      deleteOne: async (q) => { docs = docs.filter((d) => !matches(q)(d)); },
      findOneAndUpdate: (q, u) => ({ lean: async () => { const ex = docs.find(matches(q)); Object.assign(ex, u.$set); return ex; } }),
    };
  }
  beforeEach(() => {
    docs = [];
    mdb.INTERNAL = { ...mdb.INTERNAL, savedView: fakeModel() };
  });

  it('seeding is idempotent and removes built-ins no longer in the config', async () => {
    const M = fakeModel();
    docs.push({ scope: 'builtin', builtInKey: 'gone', name: 'Old' });
    const first = await views.seedBuiltIns(M);
    assert.equal(first.upserted, builtIns.length);
    assert.equal(first.removed, 1);
    const again = await views.seedBuiltIns(M);
    assert.equal(again.upserted, 0);
    assert.equal(docs.filter((d) => d.scope === 'builtin').length, builtIns.length);
    assert.ok(docs.every((d) => d.uuid));
  });

  it('shows built-in, shared and own views, never someone else’s', async () => {
    const me = as('admin', 'me');
    docs.push(
      { uuid: 'a', scope: 'builtin', name: 'B', list: 'site', model: 'site', path: '/sites', query: '' },
      { uuid: 'b', scope: 'shared', name: 'S', list: 'site', model: 'site', path: '/sites', query: '' },
      { uuid: 'c', scope: 'personal', ownerId: 'me', name: 'Mine', list: 'vehicle', model: 'vehicle', path: '/vehicles', query: 'view=vehicle.motDue' },
      { uuid: 'd', scope: 'personal', ownerId: 'someone', name: 'Theirs', list: 'site', model: 'site', path: '/sites', query: '' },
    );
    const all = await views.visibleViews(me, { access: async () => true });
    assert.deepEqual(all.map((v) => v.name), ['B', 'S', 'Mine']);
    assert.equal(all[2].href, '/vehicles?view=vehicle.motDue&sv=c');
    assert.equal(all[2].canManage, true);
    const projects = await views.visibleViews(me, { area: 'projects', access: async () => true });
    assert.deepEqual(projects.map((v) => v.name), ['B', 'S']);
    // The list rule hides views of lists the person can't open
    const none = await views.visibleViews(me, { access: async (r, v) => v.list !== 'site' });
    assert.deepEqual(none.map((v) => v.name), ['Mine']);
  });

  it('create refuses sharing without the permission and cleans what it stores', async () => {
    const emp = { ...as('admin', 'me'), user: { _id: 'me', role: 'employee', customPermissions: {} } };
    await assert.rejects(() => views.create(emp, { name: 'X', list: 'site', shared: 'on' }), /may not share/);
    await assert.rejects(() => views.create(as('admin', 'me'), { name: '  ', list: 'site' }), /name/);
    const saved = await views.create(as('admin', 'me'), { name: ' My  sites ', list: 'site', path: '//evil.example', query: 'search=yard&page=4&format=csv' });
    assert.equal(saved.name, 'My sites');
    assert.equal(saved.path, '/sites');
    assert.equal(saved.query, 'search=yard');
    assert.equal(docs[0].scope, 'personal');
  });

  it('update and delete only by whoever may manage the view', async () => {
    docs.push({ uuid: '22222222-2222-2222-2222-222222222222', scope: 'personal', ownerId: 'me', name: 'Mine', list: 'site', model: 'site', path: '/sites', query: '' });
    const id = '22222222-2222-2222-2222-222222222222';
    await assert.rejects(() => views.update(as('admin', 'other'), id, { name: 'Hijack' }), /cannot be changed/);
    const renamed = await views.update(as('admin', 'me'), id, { name: 'Renamed', query: 'tab=Planned&page=2' });
    assert.equal(renamed.name, 'Renamed');
    assert.equal(renamed.query, 'tab=Planned');
    await assert.rejects(() => views.remove(as('admin', 'other'), id), /cannot be deleted/);
    await views.remove(as('admin', 'me'), id);
    assert.equal(docs.length, 0);
  });

  it('listContext names the view being shown only for its own list, and spots changes', async () => {
    docs.push({ uuid: '33333333-3333-3333-3333-333333333333', scope: 'builtin', name: 'B', list: 'site', model: 'site', path: '/sites', query: 'view=site.mine' });
    const req = { ...as('admin', 'me'), query: { sv: '33333333-3333-3333-3333-333333333333', view: 'site.mine', search: 'x' } };
    const ctx = await views.listContext(req, { list: 'site', model: 'site' });
    assert.equal(ctx.current.name, 'B');
    assert.equal(ctx.changed, true);
    assert.equal(ctx.current.canManage, false);
    const elsewhere = await views.listContext(req, { list: 'vehicle', model: 'vehicle' });
    assert.equal(elsewhere.current, null);
  });

  it('search matches a view by name or list', async () => {
    docs.push({ uuid: 'e', scope: 'builtin', name: 'Vans due MOT', list: 'vehicle', model: 'vehicle', path: '/vehicles', query: '' });
    const found = await views.match(as('admin', 'me'), 'mot');
    assert.deepEqual(found.map((v) => v.name), ['Vans due MOT']);
    assert.deepEqual(await views.match(as('admin', 'me'), 'x'), []);
  });
});
