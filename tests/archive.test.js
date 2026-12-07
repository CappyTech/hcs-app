import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import mongoose from 'mongoose';
import ejs from 'ejs';

/**
 * Archive instead of delete (archiveService): the shared hide-archived filter,
 * archive, restore, the Undo toast and the REST-model exclusion.
 */

process.env.ENCRYPTION_KEY ||= 'test-key';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const imp = (p) => import(pathToFileURL(path.join(root, p)).href);
const U = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;

let mdb, svc, crud, routes, linkTo, AUDIT_EXCLUDE_MODELS;

before(async () => {
  const dbMod = await imp('mongoose/services/mongooseDatabaseService.js');
  mdb = dbMod.default;
  AUDIT_EXCLUDE_MODELS = dbMod.AUDIT_EXCLUDE_MODELS;
  svc = await imp('mongoose/services/archiveService.js');
  // Register every model on an unopened connection the way createNamespace
  // does: INTERNAL models (bar the excluded ones) get the archive plugin.
  for (const ns of ['REST', 'INTERNAL']) {
    const conn = mongoose.createConnection();
    const dir = path.join(root, 'mongoose/models/mongoose', ns);
    for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.js'))) {
      const { modelName, schema } = (await import(pathToFileURL(path.join(dir, f)).href)).default;
      if (mdb[ns][modelName]) continue;
      if (ns === 'INTERNAL' && !AUDIT_EXCLUDE_MODELS.includes(modelName)) schema.plugin(svc.archivePlugin);
      mdb[ns][modelName] = conn.model(modelName, schema);
    }
  }
  crud = (await imp('mongoose/controllers/CRUDController.js')).default;
  routes = (await imp('mongoose/routes/CRUDRoutes.js')).default;
  linkTo = (await imp('services/linkService.js')).linkTo;
});

/** Collects the hooks a plugin registers, so they can be run on a fake query. */
function hooksOf(plugin) {
  const pres = [];
  const added = {};
  const schema = {
    path: (p) => added[p],
    add: (o) => Object.assign(added, o),
    pre: (ops, opts, fn) => pres.push({ ops: [].concat(ops), fn: typeof opts === 'function' ? opts : fn }),
  };
  plugin(schema);
  return { pres, added, find: (op) => pres.find((h) => h.ops.includes(op)).fn };
}

function fakeQuery(filter, options = {}) {
  const q = { filter: { ...filter }, options };
  q.getFilter = () => q.filter;
  q.getOptions = () => q.options;
  q.where = (o) => { Object.assign(q.filter, o); return q; };
  return q;
}

describe('the shared hide-archived filter', () => {
  it('adds archivedAt: null to list, search, picker and count queries', () => {
    const { find, added } = hooksOf(svc.archivePlugin);
    assert.ok(added.archivedAt && added.archivedBy, 'plugin adds the archive fields');
    for (const op of ['find', 'findOne', 'countDocuments', 'distinct']) {
      const q = fakeQuery({ status: 'active' });
      find(op).call(q);
      assert.deepEqual(q.filter, { status: 'active', archivedAt: null }, op);
    }
  });

  it('leaves lookups by address (_id or uuid) alone, so archived records stay reachable', () => {
    const { find } = hooksOf(svc.archivePlugin);
    for (const filter of [{ uuid: U(1) }, { _id: 'x' }, { _id: { $in: ['a', 'b'] } }]) {
      const q = fakeQuery(filter);
      find('findOne').call(q);
      assert.equal('archivedAt' in q.filter, false, JSON.stringify(filter));
    }
  });

  it('leaves a query that asks about archivedAt, or opts in with withArchived, alone', () => {
    const { find } = hooksOf(svc.archivePlugin);
    const asked = fakeQuery({ $and: [{ status: 'x' }, { archivedAt: { $ne: null } }] });
    find('find').call(asked);
    assert.deepEqual(asked.filter, { $and: [{ status: 'x' }, { archivedAt: { $ne: null } }] });
    const opted = fakeQuery({ status: 'x' }, { withArchived: true });
    find('find').call(opted);
    assert.deepEqual(opted.filter, { status: 'x' });
  });

  it('puts a $match first in aggregations (after $geoNear-style stages)', () => {
    const { find } = hooksOf(svc.archivePlugin);
    const agg = (pipeline, options = {}) => ({ pipeline: () => pipeline, options });
    const p1 = [{ $group: { _id: '$x' } }];
    find('aggregate').call(agg(p1));
    assert.deepEqual(p1[0], { $match: { archivedAt: null } });
    const p2 = [{ $geoNear: {} }, { $group: {} }];
    find('aggregate').call(agg(p2));
    assert.deepEqual(p2[1], { $match: { archivedAt: null } });
    const p3 = [{ $match: { archivedAt: { $ne: null } } }];
    find('aggregate').call(agg(p3));
    assert.equal(p3.length, 1);
    const p4 = [{ $group: {} }];
    find('aggregate').call(agg(p4, { withArchived: true }));
    assert.equal(p4.length, 1);
  });

  it('pure helpers build the same filters', () => {
    assert.deepEqual(svc.excludeArchived({}), { archivedAt: null });
    assert.deepEqual(svc.excludeArchived({ a: 1 }), { $and: [{ a: 1 }, { archivedAt: null }] });
    assert.deepEqual(svc.excludeArchived({ uuid: U(1) }), { uuid: U(1) });
    assert.deepEqual(svc.onlyArchived({ a: 1 }), { $and: [{ a: 1 }, { archivedAt: { $ne: null } }] });
    assert.equal(svc.mentionsArchived({ $or: [{ b: 1 }, { $and: [{ archivedAt: null }] }] }), true);
    assert.equal(svc.mentionsArchived({ b: 1 }), false);
  });

  it('real INTERNAL models carry the plugin; REST models and the audit log do not', () => {
    assert.ok(mdb.INTERNAL.employee.schema.path('archivedAt'));
    assert.ok(mdb.INTERNAL.site.schema.path('archivedAt'));
    assert.equal(mdb.REST.supplier.schema.path('archivedAt'), undefined);
    assert.equal(mdb.REST.purchase.schema.path('archivedAt'), undefined);
    assert.equal(mdb.INTERNAL.auditLog.schema.path('archivedAt'), undefined);
  });
});

describe('isArchivable', () => {
  it('INTERNAL models with a delete and an update', () => {
    assert.equal(svc.isArchivable('INTERNAL', 'employee', mdb.INTERNAL.employee, {}), true);
    assert.equal(svc.isArchivable('INTERNAL', 'vehicle', mdb.INTERNAL.vehicle, {}), true);
  });

  it('never REST, a blocked delete or update, own-route deletes, or the audit log', () => {
    assert.equal(svc.isArchivable('REST', 'supplier', mdb.REST.supplier, {}), false);
    assert.equal(svc.isArchivable('INTERNAL', 'employee', mdb.INTERNAL.employee, { deny: ['d'] }), false);
    assert.equal(svc.isArchivable('INTERNAL', 'employee', mdb.INTERNAL.employee, { deny: ['u'] }), false);
    assert.equal(svc.isArchivable('INTERNAL', 'ramsTask', mdb.INTERNAL.ramsTask, { customRoutes: ['delete'] }), false);
    assert.equal(svc.isArchivable('INTERNAL', 'auditLog', mdb.INTERNAL.auditLog, {}), false);
  });

  it('archive and restore handlers exist only where archiving applies', () => {
    assert.equal(typeof crud.archiveEmployee, 'function');
    assert.equal(typeof crud.restoreEmployee, 'function');
    assert.equal(typeof crud.bulkRestoreEmployee, 'function');
    assert.equal(crud.archiveSupplier, undefined, 'REST supplier is never archived');
    assert.equal(crud.archivePurchase, undefined);
    assert.equal(crud.archiveAuditLog, undefined);
    assert.equal(crud.archiveMeta, undefined, 'meta has update turned off: keeps its delete');
  });

  it('routes archive and restore behind the delete guards', () => {
    const paths = routes.stack.filter((l) => l.route).map((l) => `${Object.keys(l.route.methods)[0]} ${l.route.path}`);
    assert.ok(paths.includes('post /employee/:uuid/archive'));
    assert.ok(paths.includes('post /employee/:uuid/restore'));
    assert.ok(paths.includes('post /employee/bulk-restore'));
    assert.equal(paths.includes('post /supplier/:uuid/archive'), false);
  });
});

describe('linkTo archive / restore', () => {
  it('gives the POST endpoints', () => {
    assert.equal(linkTo('site', U(1), 'archive'), `/site/${U(1)}/archive`);
    assert.equal(linkTo('site', U(1), 'restore'), `/site/${U(1)}/restore`);
  });
});

/** A stand-in query: chainable and awaitable. */
const q = (value) => {
  const o = {
    setOptions: () => o, select: () => o, lean: () => Promise.resolve(value),
    then: (a, b) => Promise.resolve(value).then(a, b),
  };
  return o;
};

function fakeRes() {
  const res = { statusCode: 200, locals: {} };
  res.status = (c) => { res.statusCode = c; return res; };
  res.redirect = (u) => { res.redirected = u; return res; };
  res.json = (b) => { res.body = b; return res; };
  res.render = (v, l) => { res.view = v; res.viewLocals = l; return res; };
  return res;
}

function fakeReq(params, user, body = {}) {
  const flashes = {};
  return {
    params, body, user, headers: {}, path: '/', originalUrl: '/', method: 'POST', session: {}, query: {},
    flash: (t, m) => { (flashes[t] ||= []).push(m); },
    flashes,
  };
}

describe('archive, undo and restore (handlers)', () => {
  const admin = { _id: 'admin-id', uuid: U(99), role: 'admin', username: 'admin' };

  it('archive sets archivedAt/archivedBy, keeps the record and offers Undo', async () => {
    const Employee = mdb.INTERNAL.employee;
    const calls = [];
    const orig = Employee.findOneAndUpdate;
    Employee.findOneAndUpdate = (filter, update) => { calls.push({ filter, update }); return q({ uuid: U(1), archivedAt: new Date() }); };
    try {
      const req = fakeReq({ uuid: U(1) }, admin);
      const res = fakeRes();
      await crud.archiveEmployee(req, res, (e) => { throw e; });
      assert.equal(calls.length, 1);
      assert.deepEqual(calls[0].filter, { uuid: U(1), archivedAt: null });
      assert.ok(calls[0].update.$set.archivedAt instanceof Date);
      assert.equal(calls[0].update.$set.archivedBy, 'admin-id');
      assert.match(req.flashes.success[0], /archived/i);
      assert.deepEqual(req.flashes.undo[0], { url: `/employee/${U(1)}/restore`, label: 'Undo' });
      assert.ok(res.redirected, 'redirects to the list');
    } finally {
      Employee.findOneAndUpdate = orig;
    }
  });

  it('a person cannot archive their own user account', async () => {
    const req = fakeReq({ uuid: U(99) }, admin);
    const res = fakeRes();
    await crud.archiveUser(req, res, (e) => { throw e; });
    assert.match(req.flashes.error[0], /own account/);
  });

  it('a POST to the old delete address archives an unarchived record instead', async () => {
    const Employee = mdb.INTERNAL.employee;
    const o1 = Employee.findOne; const o2 = Employee.findOneAndDelete; const o3 = Employee.findOneAndUpdate;
    let deleted = false; let archived = false;
    Employee.findOne = () => q({ uuid: U(2) });
    Employee.findOneAndDelete = () => { deleted = true; return q(null); };
    Employee.findOneAndUpdate = () => { archived = true; return q({ uuid: U(2) }); };
    try {
      const req = fakeReq({ uuid: U(2) }, admin);
      await crud.deleteEmployee(req, fakeRes(), (e) => { throw e; });
      assert.equal(deleted, false);
      assert.equal(archived, true);
    } finally {
      Employee.findOne = o1; Employee.findOneAndDelete = o2; Employee.findOneAndUpdate = o3;
    }
  });

  it('permanent delete is admin-only, archived-only and needs permanent=yes', async () => {
    const Employee = mdb.INTERNAL.employee;
    const o1 = Employee.findOne; const o2 = Employee.findOneAndDelete;
    let deletedWith = null;
    Employee.findOne = () => q({ uuid: U(3), archivedAt: new Date() });
    Employee.findOneAndDelete = (f) => { deletedWith = f; return q(null); };
    try {
      const notAdmin = { _id: 'u', uuid: U(98), role: 'accountant' };
      let res = fakeRes();
      await crud.deleteEmployee(fakeReq({ uuid: U(3) }, notAdmin, { permanent: 'yes' }), res, (e) => { throw e; });
      assert.equal(res.statusCode, 403);
      assert.equal(deletedWith, null);
      res = fakeRes();
      await crud.deleteEmployee(fakeReq({ uuid: U(3) }, admin, {}), res, (e) => { throw e; });
      assert.equal(res.statusCode, 403, 'no permanent=yes, no delete');
      assert.equal(deletedWith, null);
      await crud.deleteEmployee(fakeReq({ uuid: U(3) }, admin, { permanent: 'yes' }), fakeRes(), (e) => { throw e; });
      assert.deepEqual(deletedWith, { uuid: U(3), archivedAt: { $ne: null } });
    } finally {
      Employee.findOne = o1; Employee.findOneAndDelete = o2;
    }
  });

  it('restore (and Undo, which posts to it) clears the archive after the write check', async () => {
    const Employee = mdb.INTERNAL.employee;
    const o1 = Employee.findOne; const o2 = Employee.findOneAndUpdate;
    const calls = [];
    Employee.findOne = () => q({ uuid: U(4), archivedAt: new Date() });
    Employee.findOneAndUpdate = (filter, update) => { calls.push({ filter, update }); return q({ uuid: U(4) }); };
    try {
      const req = fakeReq({ uuid: U(4) }, admin);
      const res = fakeRes();
      await crud.restoreEmployee(req, res, (e) => { throw e; });
      assert.deepEqual(calls[0].filter, { uuid: U(4), archivedAt: { $ne: null } });
      assert.deepEqual(calls[0].update, { $unset: { archivedAt: 1, archivedBy: 1 } });
      assert.match(req.flashes.success[0], /restored/i);
    } finally {
      Employee.findOne = o1; Employee.findOneAndUpdate = o2;
    }
  });

  it('restore is refused when the write check says no', async () => {
    const Employee = mdb.INTERNAL.employee;
    const o1 = Employee.findOne; const o2 = Employee.findOneAndUpdate;
    let updated = false;
    Employee.findOne = () => q({ uuid: U(5), archivedAt: new Date() });
    Employee.findOneAndUpdate = () => { updated = true; return q(null); };
    try {
      const res = fakeRes();
      await crud.restoreEmployee(fakeReq({ uuid: U(5) }, null), res, (e) => { throw e; });
      assert.equal(res.statusCode, 403);
      assert.equal(updated, false);
    } finally {
      Employee.findOne = o1; Employee.findOneAndUpdate = o2;
    }
  });
});

describe('views', () => {
  const view = (p) => path.join(root, 'mongoose/views/tailwindcss', p);

  it('the success toast shows Undo for an archive, and only for a restore address', async () => {
    const render = (undo) => ejs.renderFile(view('partials/successAlert.ejs'), {
      flash: { success: ['Employee archived.'], undo: [undo] }, csrfToken: 't', locals: {},
    });
    const html = await render({ url: `/employee/${U(1)}/restore`, label: 'Undo' });
    assert.match(html, new RegExp(`action="/employee/${U(1)}/restore"`));
    assert.match(html, />Undo</);
    const evil = await render({ url: 'https://example.com/x', label: 'Undo' });
    assert.doesNotMatch(evil, />Undo</);
  });

  it('the banner says Archived and offers Restore', async () => {
    const html = await ejs.renderFile(view('partials/_archived-banner.ejs'), {
      locals: { archivedRecord: { archived: true, archivedAt: new Date('2026-01-02'), archivedByName: 'A Person', canRestore: true, restoreUrl: `/site/${U(1)}/restore` } },
      csrfToken: 't',
    });
    assert.match(html, /Archived/);
    assert.match(html, /Restore/);
    assert.match(html, new RegExp(`/site/${U(1)}/restore`));
  });

  it('record actions show Archive, not Delete, on an archivable record', async () => {
    const html = await ejs.renderFile(view('partials/_archive-actions.ejs'), {
      archive: { canArchive: true, canRestore: false, canPurge: false, archiveUrl: `/site/${U(1)}/archive` }, csrfToken: 't',
    });
    assert.match(html, /Archive/);
    assert.doesNotMatch(html, /Delete/);
    const purge = await ejs.renderFile(view('partials/_archive-actions.ejs'), {
      archive: { canArchive: false, canRestore: true, canPurge: true, restoreUrl: '/r', purgeUrl: '/p' }, csrfToken: 't',
    });
    assert.match(purge, /Restore/);
    assert.match(purge, /Delete permanently/);
  });
});
