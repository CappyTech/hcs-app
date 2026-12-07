import { describe, it, before, beforeEach, after } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import mongoose from 'mongoose';

/**
 * Starter packs (phase 4c): choosing packs and their dependencies, applying,
 * re-applying without touching the company's own changes, upgrading, undo,
 * what a pack switches (modules, names, views, job roles, reminders), and the
 * startup migration that records an existing install as on the Construction
 * pack without changing anything it shows.
 */

process.env.ENCRYPTION_KEY ||= 'test-key';
for (const k of Object.keys(process.env)) if (k.startsWith('MODULE_')) delete process.env[k];

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const imp = (p) => import(pathToFileURL(path.join(root, p)).href);

let mdb, sp, svc, state, layerLib, modules, configService, accessGroups, fm, savedViews, PACKS;
const ADMIN = { _id: new mongoose.Types.ObjectId(), username: 'owner', role: 'admin', roles: [] };

// ── An in-memory version store (as in customise.test.js) ────────────────
const get = (o, k) => String(k).split('.').reduce((v, p) => (v == null ? undefined : v[p]), o);
function matches(doc, q) {
  for (const [k, cond] of Object.entries(q || {})) {
    const v = get(doc, k);
    if (cond && typeof cond === 'object') return false;
    if (v !== cond) return false;
  }
  return true;
}
function query(rows) {
  let out = rows;
  const q = {
    sort(spec) { const [[k, dir]] = Object.entries(spec); out = [...out].sort((a, b) => (a[k] - b[k]) * dir); return q; },
    limit(n) { out = out.slice(0, n); return q; },
    select() { return q; },
    lean() { return Promise.resolve(out.map((r) => JSON.parse(JSON.stringify(r)))); },
    then(res, rej) { return q.lean().then(res, rej); },
  };
  return q;
}
function memoryModel(rows = []) {
  return {
    rows,
    find(f = {}) { return query(rows.filter((r) => matches(r, f))); },
    findOne(f = {}) {
      const q = query(rows.filter((r) => matches(r, f)));
      const first = { ...q, lean: () => q.lean().then((r) => r[0] || null), sort: (s) => { q.sort(s); return first; }, select: () => first };
      return first;
    },
    countDocuments(f = {}) { return Promise.resolve(rows.filter((r) => matches(r, f)).length); },
    async create(doc) {
      if (rows.some((r) => r.number === doc.number)) { const e = new Error('dup'); e.code = 11000; throw e; }
      const saved = { ...JSON.parse(JSON.stringify(doc)), createdAt: new Date(Date.now() + rows.length * 1000) };
      rows.push(saved);
      return { toObject: () => JSON.parse(JSON.stringify(saved)) };
    },
  };
}

let versions;
let userCount = 1;
const savedUser = {};

before(async () => {
  mdb = (await imp('mongoose/services/mongooseDatabaseService.js')).default;
  const { loadNamespaceModels } = await imp('mongoose/services/mongooseDatabaseService.js');
  if (!mdb.INTERNAL?.site) for (const ns of ['REST', 'INTERNAL']) await loadNamespaceModels(ns, mongoose.createConnection());
  savedUser.model = mdb.INTERNAL.user;
  sp = await imp('mongoose/services/starterPackService.js');
  svc = (await imp('mongoose/services/companyConfigService.js')).default;
  state = (await imp('mongoose/services/companyConfigState.js')).default;
  layerLib = await imp('mongoose/services/companyConfigLayer.js');
  modules = (await imp('services/moduleService.js')).default;
  configService = (await imp('services/configService.js')).default;
  accessGroups = (await imp('mongoose/config/accessGroupsConfig.js')).default;
  fm = await imp('mongoose/services/fieldModelService.js');
  savedViews = await imp('mongoose/services/savedViewService.js');
  PACKS = (await imp('mongoose/config/starterPacksConfig.js')).default;
  // Loaded for its listener: the pack's job role changes reach the role table.
  await imp('mongoose/services/jobRoleConfigService.js');
});

after(() => { mdb.INTERNAL.user = savedUser.model; });

beforeEach(async () => {
  versions = memoryModel([]);
  mdb.INTERNAL.companyConfigVersion = versions;
  userCount = 1;
  mdb.INTERNAL.user = { countDocuments: async () => userCount, find: () => query([]) };
  configService.setManagedSnapshot({});
  await svc.load();
});

// Everything a person would notice, for the "nothing changed" checks.
function effective() {
  const models = ['site', 'employee', 'vehicle', 'location', 'task', 'supplier', 'trainingRecord', 'accidentReport'];
  return {
    effect: sp.effectOf(state.getMerged()),
    configs: Object.fromEntries(models.map((m) => [m, JSON.stringify(fm.mergedConfigFor(m), (k, v) => (typeof v === 'function' ? String(v) : v))])),
    names: Object.fromEntries(models.map((m) => [m, svc.thingNames(m)])),
    modules: Object.fromEntries(modules.MODULES.map((m) => [m.id, modules.isEnabled(m.id)])),
    roles: JSON.parse(JSON.stringify(accessGroups.jobRoles)),
    reminders: svc.reminders().map((r) => r.sentence),
  };
}

describe('choosing packs', () => {
  it('brings in what a pack needs, marked as brought in', () => {
    const list = sp.resolve({ base: 'construction' });
    assert.deepEqual(list.map((x) => [x.id, x.auto]), [['construction', false], ['site-safety', true], ['cis', true]]);
    assert.deepEqual(sp.neededBy('cis', list), ['Construction']);
  });

  it('stacks the base first and add-ons after, so an add-on can switch back on what the base left off', () => {
    const list = sp.resolve({ base: 'general', addOns: ['site-safety'] });
    assert.deepEqual(list.map((x) => x.id), ['general', 'site-safety']);
    const l = sp.buildLayer(list);
    assert.equal(l.modules.cis, false);
    assert.equal(l.modules['health-safety'], true);
    assert.equal(l.modules.cdm, true);
  });

  it('refuses two kinds of company, unknown packs and a pack that needs itself', () => {
    assert.throws(() => sp.resolve({ base: 'general', addOns: ['construction'] }), /one kind of company/);
    assert.throws(() => sp.resolve({ base: 'nope' }), /kind of company/);
    assert.throws(() => sp.resolve({ base: 'general', addOns: ['nope'] }), /doesn’t exist/);
    const loop = [
      { id: 'a', kind: 'base', version: 1, requires: ['b'], layer: {} },
      { id: 'b', kind: 'add-on', version: 1, requires: ['a2'], layer: {} },
      { id: 'a2', kind: 'add-on', version: 1, requires: ['b'], layer: {} },
    ];
    assert.throws(() => sp.resolve({ base: 'a' }, loop), /needs itself/);
  });

  it('ships packs the app can use in full: nothing is left out and no guardrail is crossed', () => {
    for (const p of PACKS) {
      const { dropped } = sp.checkLayer(p.layer);
      assert.deepEqual(dropped, [], `${p.id}: ${dropped.join(', ')}`);
      assert.deepEqual(layerLib.guardProblems(p.layer, svc.describe), [], p.id);
      for (const r of p.requires || []) assert.ok(PACKS.some((x) => x.id === r), `${p.id} needs unknown ${r}`);
      assert.ok(p.label && p.summary && p.explain && p.version >= 1, p.id);
    }
    assert.ok(PACKS.some((p) => p.id === 'construction' && p.kind === 'base'));
    assert.ok(PACKS.some((p) => p.id === 'general' && p.kind === 'base'));
  });

  it('the Construction pack is the code defaults written out', () => {
    const effect = sp.effectOf(sp.buildLayer(sp.resolve({ base: 'construction' })));
    assert.deepEqual(effect, sp.effectOf(layerLib.emptyLayer()));
  });
});

describe('applying a pack', () => {
  it('switches modules, names, views, job roles and reminders, as one version', async () => {
    assert.equal(modules.isEnabled('cis'), true);
    const r = await sp.apply({ base: 'general' }, {}, ADMIN);
    assert.equal(versions.rows.length, 1);
    assert.equal(versions.rows[0].kind, 'pack');
    assert.deepEqual(versions.rows[0].packs.map((x) => x.id), ['general']);
    assert.match(r.summary, /General business/);

    assert.equal(modules.isEnabled('cis'), false);
    assert.equal(modules.isEnabled('cdm'), false);
    assert.equal(modules.offReason('cis'), 'starter-pack');
    assert.equal(modules.isEnabled('fleet'), true);
    assert.equal(svc.thingNames('site').many, 'Jobs');
    assert.equal(accessGroups.jobRoles.siteManager.disabled, true);
    assert.equal(accessGroups.isJobRoleAvailable('siteManager'), false);
    assert.equal(accessGroups.jobRoles.fleetManager.label, 'Fleet Manager');
    assert.ok(svc.reminders().some((x) => x.id === 'pack-general-vehicle-driver' && x.fromPack));
    assert.equal(state.getMerged().views['my-live-sites'], false);
  });

  it('hides the built-in views the pack does not offer, and only those', async () => {
    const docs = [
      { scope: 'builtin', builtInKey: 'my-live-sites', list: 'site', name: 'My live sites', query: {} },
      { scope: 'builtin', builtInKey: 'vans-due-mot', list: 'vehicle', name: 'Vans due MOT', query: {} },
    ];
    const saved = mdb.INTERNAL.savedView;
    mdb.INTERNAL.savedView = { find: () => ({ lean: async () => docs.map((d) => ({ ...d })) }) };
    try {
      const req = { user: ADMIN };
      const before = await savedViews.visibleViews(req, { access: async () => true });
      await sp.apply({ base: 'general' }, {}, ADMIN);
      const afterViews = await savedViews.visibleViews(req, { access: async () => true });
      assert.equal(before.length, 2);
      assert.deepEqual(afterViews.map((v) => v.name), ['Vans due MOT']);
    } finally {
      mdb.INTERNAL.savedView = saved;
    }
  });

  it('lets the company’s own module switch win over the pack', async () => {
    await sp.apply({ base: 'general' }, {}, ADMIN);
    configService.setManagedSnapshot({ MODULE_CIS: 'true' });
    assert.equal(modules.isEnabled('cis'), true);
    const p = sp.plan({ base: 'general' });
    assert.deepEqual(p.moduleConflicts.map((m) => [m.id, m.company, m.pack]), [['cis', true, false]]);
  });

  it('previews without saving anything', () => {
    const p = sp.plan({ base: 'general', addOns: ['site-safety'] });
    assert.equal(versions.rows.length, 0);
    assert.equal(p.title, 'General business + Site safety (CDM 2015)');
    assert.ok(p.switchesOn.some((g) => g.area === 'Parts of the app' && g.lines.includes('Construction Industry Scheme: off')));
    assert.ok(p.switchesOn.some((g) => g.area === 'Names' && g.lines.some((l) => l.includes('“Jobs”'))));
    assert.ok(p.switchesOn.some((g) => g.area === 'Job roles'));
    assert.ok(p.switchesOn.some((g) => g.area === 'Reminders'));
    assert.equal(p.change.none, false);
  });
});

describe('re-applying and upgrading never overwrite the company’s changes', () => {
  it('keeps the company’s name, shows the clash in words, and uses the pack’s only when chosen', async () => {
    await sp.apply({ base: 'general' }, {}, ADMIN);
    await svc.apply({ op: 'thing-name', model: 'site', one: 'Project', many: 'Projects' }, ADMIN);
    await svc.apply({ op: 'reminder-remove', id: 'pack-general-vehicle-driver' }, ADMIN);
    assert.equal(svc.thingNames('site').many, 'Projects');

    // Re-apply: theirs stays.
    const p = sp.plan({ base: 'general' });
    assert.equal(p.same, true);
    const many = p.conflicts.find((c) => c.path.join('.') === 'models.site.many');
    assert.ok(many, 'the rename is listed');
    assert.match(many.companyWords, /Projects/);
    assert.match(many.packWords, /Jobs/);
    assert.ok(p.conflicts.some((c) => c.path[0] === 'reminders'), 'the switched-off reminder is listed');
    await sp.apply({ base: 'general' }, {}, ADMIN);
    assert.equal(svc.thingNames('site').many, 'Projects');
    assert.equal(svc.reminders().find((x) => x.id === 'pack-general-vehicle-driver').on, false);

    // Choosing the pack's for one thing changes only that thing.
    await sp.apply({ base: 'general' }, { usePack: [many.key] }, ADMIN);
    assert.equal(svc.thingNames('site').many, 'Jobs');
    assert.equal(svc.thingNames('site').one, 'Project', 'the other half of the name is still theirs');
    assert.equal(svc.reminders().find((x) => x.id === 'pack-general-vehicle-driver').on, false);
  });

  it('switching kind of company keeps the company layer whole', async () => {
    await sp.apply({ base: 'general' }, {}, ADMIN);
    await svc.apply({ op: 'detail-add', model: 'vehicle', label: 'Fuel card', type: 'text' }, ADMIN);
    const company = JSON.stringify(svc.current().company);
    await sp.apply({ base: 'construction' }, {}, ADMIN);
    assert.equal(JSON.stringify(svc.current().company), company);
    assert.equal(modules.isEnabled('cis'), true);
    assert.equal(svc.thingNames('site').many, 'Sites');
    assert.equal(accessGroups.isJobRoleAvailable('siteManager'), true);
  });

  it('offers an upgrade when the code pack is newer, with a plain diff', async () => {
    await sp.apply({ base: 'general' }, {}, ADMIN);
    // Pretend the stored pack is version 0 and lacked the Fleet Manager rename.
    const row = versions.rows[versions.rows.length - 1];
    row.packs = [{ id: 'general', version: 0, auto: false }];
    delete row.pack.roles.fleetManager;
    await svc.load();
    const st = sp.status();
    assert.equal(st.updateReady, true);
    const p = sp.plan({ base: 'general' });
    assert.equal(p.same, false);
    assert.ok(p.change.added.some((g) => g.area === 'Job roles' && g.lines.some((l) => l.includes('Fleet Manager'))));
  });
});

describe('undo', () => {
  it('puts back how things were before the pack, packs and all', async () => {
    const before = effective();
    await sp.apply({ base: 'general' }, {}, ADMIN);
    assert.notDeepEqual(effective(), before);
    await sp.undoLast(ADMIN);
    assert.deepEqual(effective(), before);
    assert.deepEqual(svc.current().packs, []);
    assert.equal(versions.rows.length, 2);
  });

  it('only undoes a pack change from the Starter packs page', async () => {
    await sp.apply({ base: 'general' }, {}, ADMIN);
    await svc.apply({ op: 'nav-label', slug: 'sites', label: 'Jobs' }, ADMIN);
    await assert.rejects(() => sp.undoLast(ADMIN), /wasn’t a starter pack/);
  });
});

describe('recording an existing install as on the Construction pack', () => {
  it('changes nothing anyone sees, keeps the company layer, and runs once', async () => {
    // An install with its own changes from Customise mode, before packs existed.
    await svc.apply({ op: 'thing-name', model: 'site', one: 'Contract', many: 'Contracts' }, ADMIN);
    await svc.apply({ op: 'detail-add', model: 'site', label: 'Gate code', type: 'text', section: 'details' }, ADMIN);
    await svc.apply({ op: 'reminder-save', reminder: { model: 'site', missing: 'siteManagers', who: 'admin', day: 'mon' } }, ADMIN);
    configService.setManagedSnapshot({ MODULE_FLEET: 'false' });
    const company = JSON.stringify(svc.current().company);
    const storedCompany = JSON.stringify(versions.rows[versions.rows.length - 1].company);
    const before = effective();
    const count = versions.rows.length;

    assert.equal(await sp.markExistingInstall(), 'recorded');
    assert.equal(versions.rows.length, count + 1);
    assert.deepEqual(svc.current().packs.map((x) => x.id), ['construction', 'site-safety', 'cis']);
    assert.equal(JSON.stringify(svc.current().company), company, 'the company layer is not rewritten');
    assert.equal(JSON.stringify(versions.rows[versions.rows.length - 1].company), storedCompany, 'stored exactly as it was');
    assert.deepEqual(effective(), before, 'before and after are identical');
    assert.equal(modules.isEnabled('fleet'), false, 'their own switch still wins');

    assert.equal(await sp.markExistingInstall(), 'already');
    assert.equal(versions.rows.length, count + 1, 'idempotent: nothing more written');
    assert.equal(sp.status().base.id, 'construction');
  });

  it('records an install with no changes at all, identically', async () => {
    const before = effective();
    assert.equal(await sp.markExistingInstall(), 'recorded');
    assert.deepEqual(effective(), before);
  });

  it('leaves a fresh install (no users yet) for the setup page to choose', async () => {
    userCount = 0;
    assert.equal(await sp.markExistingInstall(), 'fresh');
    assert.equal(versions.rows.length, 0);
  });
});

describe('the layer helpers', () => {
  it('takes only the chosen settings out of the company layer', () => {
    const company = {
      models: { site: { one: 'A', many: 'B', fields: { notes: { label: 'N', hidden: true } }, custom: [{ key: 'x', label: 'X', type: 'text' }] } },
      nav: { sites: 'S' },
      modules: { cis: true },
      roles: { siteManager: { label: 'Foreman', disabled: false } },
      reminders: [{ id: 'r1', on: false }],
    };
    const k = (p) => sp.keyOf(p);
    const out = sp.dropFromCompany(company, [
      k(['models', 'site', 'many']), k(['models', 'site', 'fields', 'notes', 'hidden']), k(['nav', 'sites']),
      k(['roles', 'siteManager', 'label']), k(['reminders', 'r1']), 'not json',
    ]);
    assert.equal(out.models.site.one, 'A');
    assert.equal(out.models.site.many, undefined);
    assert.deepEqual(out.models.site.fields.notes, { label: 'N' });
    assert.equal(out.models.site.custom.length, 1);
    assert.deepEqual(out.nav, {});
    assert.deepEqual(out.roles, { siteManager: { disabled: false } });
    assert.deepEqual(out.reminders, []);
    assert.deepEqual(out.modules, { cis: true });
  });

  it('merges modules, views and roles code < pack < company', () => {
    const m = layerLib.mergeLayers(
      { modules: { cis: false }, views: { a: false }, roles: { siteManager: { disabled: true, label: 'X' } } },
      { modules: { cis: true }, roles: { siteManager: { label: 'Y' } } },
    );
    assert.deepEqual(m.modules, { cis: true });
    assert.deepEqual(m.views, { a: false });
    assert.deepEqual(m.roles, { siteManager: { disabled: true, label: 'Y' } });
  });
});
