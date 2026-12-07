import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

/*
 * Contracts became sites (6.171.0): the start-up migration of stored data and
 * the redirect from the old page addresses. The database is a fake: a native
 * db with collections, and models with a schema, indexes and update calls.
 */
import { renameToken, renameDeep, migrateContractsToSites } from '../mongoose/services/siteRenameMigration.js';
import { movedPath } from '../services/legacyPathRedirectService.js';
import site from '../mongoose/models/mongoose/INTERNAL/site.js';
import attendance from '../mongoose/models/mongoose/INTERNAL/attendance.js';

describe('Renaming a stored token', () => {
  it('renames the model, its overview, figures, lists, fields and pages', () => {
    assert.equal(renameToken('contract'), 'site');
    assert.equal(renameToken('contracts'), 'sites');
    assert.equal(renameToken('contractId'), 'siteId');
    assert.equal(renameToken('contractAssignmentId'), 'siteAssignmentId');
    assert.equal(renameToken('contract.overdue'), 'site.overdue');
    assert.equal(renameToken('contract:list:0'), 'site:list:0');
    assert.equal(renameToken('contract:panel:x'), 'site:panel:x');
    assert.equal(renameToken('contract:panel:contractsWithoutAssignments'), 'site:panel:sitesWithoutAssignments');
    assert.equal(renameToken('contractsWithoutAssignments'), 'sitesWithoutAssignments');
    assert.equal(renameToken('/contracts'), '/sites');
    assert.equal(renameToken('/contracts?tab=open'), '/sites?tab=open');
    assert.equal(renameToken('/contract/read/abc'), '/site/read/abc');
    assert.equal(renameToken('/overview/contract'), '/overview/site');
  });

  it("leaves an employee's contract terms, subcontractors and the Contracts Manager alone", () => {
    for (const s of ['contract.endDate', 'contract.termsType', 'employee.contractsExpired', 'subcontractor', 'contractsManager',
      '/subcontractor', '/contractsX', 'Contract', 7, null]) {
      assert.equal(renameToken(s), s);
    }
  });

  it('renames inside stored overrides, keys included', () => {
    assert.deepEqual(renameDeep({ nodes: ['contract', 'assignment'], list: { columns: [{ field: 'contractId', label: 'Contract' }] }, related: ['contract.inProgress'] }),
      { nodes: ['site', 'assignment'], list: { columns: [{ field: 'siteId', label: 'Contract' }] }, related: ['site.inProgress'] });
    assert.deepEqual(renameDeep({ contract: { hidden: true } }), { site: { hidden: true } });
  });
});

describe('The old page addresses', () => {
  it('move to the site pages, keeping the rest of the address', () => {
    assert.equal(movedPath('/contracts'), '/sites');
    assert.equal(movedPath('/contracts?page=2&tab=open'), '/sites?page=2&tab=open');
    assert.equal(movedPath('/contract/read/123e4567'), '/site/read/123e4567');
    assert.equal(movedPath('/contract/update/abc'), '/site/update/abc');
    assert.equal(movedPath('/overview/contract'), '/overview/site');
    assert.equal(movedPath('/overview/contracts'), '/overview/site', 'there is no /overview/sites');
    assert.equal(movedPath('/Contracts'), '/sites', 'any case, as Express routes are');
  });

  it("don't catch anything else", () => {
    for (const p of ['/', '/sites', '/subcontractor', '/contractsManager', '/overview/contracts-x', '/x/contract', '/contractor']) {
      assert.equal(movedPath(p), null, p);
    }
  });
});

describe('The models', () => {
  it('are called site, with siteId and siteAssignmentId on attendance', () => {
    assert.equal(site.modelName, 'site');
    assert.ok(attendance.schema.path('siteId'));
    assert.ok(attendance.schema.path('siteAssignmentId'));
    assert.equal(attendance.schema.path('contractId'), undefined);
  });
});

// ── The start-up migration, on a fake database ──────────────────────────

function fakeCollection(docs = [], indexes = []) {
  const log = { dropped: [], renamed: [], updates: [] };
  const match = (doc, f) => Object.entries(f).every(([k, v]) => {
    if (k === '$or') return v.some((x) => match(doc, x));
    const val = k.split('.').reduce((o, p) => (o == null ? o : o[p]), doc);
    if (v && v.$exists !== undefined) return (val !== undefined) === v.$exists;
    if (v && v.$regex) return (Array.isArray(val) ? val : [val]).some((x) => new RegExp(v.$regex).test(String(x)));
    return val === v;
  });
  const coll = {
    docs, log,
    indexes: async () => indexes,
    dropIndex: async (name) => { log.dropped.push(name); indexes.splice(indexes.findIndex((i) => i.name === name), 1); },
    updateMany: async (f, u) => {
      let n = 0;
      for (const d of docs.filter((x) => match(x, f))) {
        for (const [from, to] of Object.entries(u.$rename)) { d[to] = d[from]; delete d[from]; }
        n += 1;
      }
      return { modifiedCount: n };
    },
    updateOne: async (f, u) => {
      const d = docs.find((x) => x._id === f._id);
      for (const [k, v] of Object.entries(u.$set)) {
        const parts = k.split('.');
        let o = d;
        while (parts.length > 1) { const p = parts.shift(); o[p] = o[p] || {}; o = o[p]; }
        o[parts[0]] = v;
      }
      log.updates.push(f._id);
      return { modifiedCount: 1 };
    },
    find: (f = {}) => {
      const rows = docs.filter((x) => match(x, f));
      return { project: () => ({ toArray: async () => rows }), toArray: async () => rows };
    },
  };
  return coll;
}

function fakeModel(modelName, paths, coll) {
  let built = 0;
  return {
    modelName, collection: coll, schema: { path: (p) => (paths.includes(p) ? {} : undefined) },
    createIndexes: async () => { built += 1; }, get built() { return built; },
  };
}

function fakeDb({ contracts = 2, sites = 0 } = {}) {
  const collections = { contracts: Array.from({ length: contracts }, (_, i) => ({ _id: `c${i}` })), sites: sites ? [{ _id: 's0' }] : null };
  const marks = {};
  const native = {
    renamed: false,
    marks,
    listCollections: () => ({ toArray: async () => Object.entries(collections).filter(([, v]) => v).map(([name]) => ({ name })) }),
    collection: (name) => ({
      countDocuments: async () => (collections[name] || []).length,
      rename: async (to) => { collections[to] = collections[name]; collections[name] = null; native.renamed = true; },
      findOne: async ({ _id }) => marks[_id] || null,
      updateOne: async ({ _id }, u) => { marks[_id] = { _id, ...u.$set }; },
    }),
  };
  const attColl = fakeCollection(
    [{ _id: 'a1', employeeId: 'e1', contractId: 'c0', contractAssignmentId: 'as1' }, { _id: 'a2', employeeId: 'e1', locationId: 'l1' }],
    [{ name: '_id_', key: { _id: 1 } }, { name: 'unique_employee_day_location_contract', key: { employeeId: 1, date: 1, locationId: 1, contractId: 1 } }],
  );
  const ramsColl = fakeCollection([{ _id: 'r1', contractId: 'c1' }], [{ name: 'contractId_1', key: { contractId: 1 } }]);
  const userColl = fakeCollection([
    { _id: 'u1', customPermissions: { models: { contract: 'r', rams: 'r' }, routes: ['/contracts', '/subcontractor'] } },
    { _id: 'u2', customPermissions: { models: { employee: 'r' }, routes: [] } },
  ]);
  const homeColl = fakeCollection([{ _id: 'h1', areas: ['projects'], figures: ['site.inProgress', 'contract.overdue', 'employee.contractsEndingSoon'], lists: ['contract:list:0'] }]);
  const ovColl = fakeCollection([{ _id: 'o1', kind: 'node', key: 'contract', override: { label: 'Jobs on site' } }, { _id: 'o2', kind: 'area', key: 'projects', override: { nodes: ['contract', 'weekly'] } }]);
  const siteModel = fakeModel('site', ['title'], fakeCollection());
  siteModel.db = { db: native };
  const db = {
    INTERNAL: {
      connection: {},
      site: siteModel,
      attendance: fakeModel('attendance', ['siteId', 'siteAssignmentId'], attColl),
      rams: fakeModel('rams', ['siteId'], ramsColl),
      employee: fakeModel('employee', ['contract'], fakeCollection()),
      user: fakeModel('user', [], userColl),
      homeLayout: fakeModel('homeLayout', [], homeColl),
      overviewConfig: fakeModel('overviewConfig', [], ovColl),
    },
  };
  return { db, native, collections, attColl, ramsColl, userColl, homeColl, ovColl };
}

describe('The start-up migration', () => {
  it('renames the collection, drops the old indexes first, moves the fields and rebuilds the indexes', async () => {
    const f = fakeDb();
    const out = await migrateContractsToSites(f.db);
    assert.equal(out.collection, true);
    assert.equal(f.collections.sites.length, 2);
    assert.deepEqual(f.attColl.log.dropped, ['unique_employee_day_location_contract']);
    assert.deepEqual(f.ramsColl.log.dropped, ['contractId_1']);
    assert.deepEqual(f.attColl.docs[0], { _id: 'a1', employeeId: 'e1', siteId: 'c0', siteAssignmentId: 'as1' });
    assert.deepEqual(f.attColl.docs[1], { _id: 'a2', employeeId: 'e1', locationId: 'l1' });
    assert.deepEqual(f.ramsColl.docs[0], { _id: 'r1', siteId: 'c1' });
    assert.equal(out.fields, 3, 'contractId and contractAssignmentId on attendance, contractId on RAMS');
    assert.equal(f.db.INTERNAL.attendance.built, 1);
    assert.equal(f.db.INTERNAL.employee.built, 0, "a model without the fields isn't touched");
  });

  it('renames stored permissions, pins and overview overrides', async () => {
    const f = fakeDb();
    await migrateContractsToSites(f.db);
    assert.deepEqual(f.userColl.docs[0].customPermissions, { models: { rams: 'r', site: 'r' }, routes: ['/sites', '/subcontractor'] });
    assert.deepEqual(f.userColl.log.updates, ['u1']);
    assert.deepEqual(f.homeColl.docs[0].figures, ['site.inProgress', 'site.overdue', 'employee.contractsEndingSoon']);
    assert.deepEqual(f.homeColl.docs[0].lists, ['site:list:0']);
    assert.equal(f.ovColl.docs[0].key, 'site');
    assert.deepEqual(f.ovColl.docs[1].override.nodes, ['site', 'weekly']);
  });

  it('runs again without changing anything', async () => {
    const f = fakeDb();
    await migrateContractsToSites(f.db);
    const again = await migrateContractsToSites(f.db);
    assert.deepEqual(again, { collection: false, fields: 0, settings: 0 });
  });

  it('renames stored settings once only, so later ones meaning an employee contract stay', async () => {
    const f = fakeDb();
    await migrateContractsToSites(f.db);
    f.ovColl.docs.push({ _id: 'o3', kind: 'node', key: 'employee', override: { columns: [{ field: 'contract' }] } });
    await migrateContractsToSites(f.db);
    assert.deepEqual(f.ovColl.docs[2].override.columns, [{ field: 'contract' }]);
  });

  it('leaves contracts alone when sites already holds records', async () => {
    const f = fakeDb({ sites: 1 });
    const out = await migrateContractsToSites(f.db);
    assert.equal(out.collection, false);
    assert.equal(f.native.renamed, false);
  });
});
