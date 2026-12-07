import { describe, it, before, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import mongoose from 'mongoose';

/**
 * Customise mode (phase 4b): the company config layer, its guardrails, its
 * versions (undo, go back), custom details saved through the write check, and
 * reminder rules. Runs on models loaded the way the app loads them (with the
 * customDetails sub-document) on an unopened connection, and an in-memory
 * stand-in for the version store.
 */

process.env.ENCRYPTION_KEY ||= 'test-key';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const imp = (p) => import(pathToFileURL(path.join(root, p)).href);

let mdb, layer, state, svc, fm, wc, ss, crud, reminders, cc;
const ADMIN = { _id: new mongoose.Types.ObjectId(), username: 'owner', role: 'admin', roles: [] };
const allow = () => true;

// ── A tiny Mongo-ish matcher and in-memory models ───────────────────────
const get = (o, k) => String(k).split('.').reduce((v, p) => (v == null ? undefined : v[p]), o);
function matches(doc, q) {
  for (const [k, cond] of Object.entries(q || {})) {
    if (k === '$and') { if (!cond.every((c) => matches(doc, c))) return false; continue; }
    if (k === '$or') { if (!cond.some((c) => matches(doc, c))) return false; continue; }
    const v = get(doc, k);
    if (cond && typeof cond === 'object' && !Array.isArray(cond) && !(cond instanceof mongoose.Types.ObjectId)) {
      for (const [op, x] of Object.entries(cond)) {
        if (op === '$exists' && (v !== undefined) !== x) return false;
        if (op === '$ne' && v === x) return false;
        if (op === '$size' && !(Array.isArray(v) && v.length === x)) return false;
        if (op === '$nin' && x.some((y) => (Array.isArray(y) ? Array.isArray(v) && v.length === 0 : v === y))) return false;
      }
    } else if (cond === null) {
      if (v != null) return false;
    } else if (Array.isArray(v) ? !v.includes(cond) : v !== cond) return false;
  }
  return true;
}
function query(rows) {
  let out = rows;
  const q = {
    sort(spec) { const [[k, dir]] = Object.entries(spec); out = [...out].sort((a, b) => (a[k] - b[k]) * dir); return q; },
    limit(n) { out = out.slice(0, n); return q; },
    select() { return q; },
    lean() { return Promise.resolve(out.map((r) => ({ ...r }))); },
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
      return { toObject: () => ({ ...saved }) };
    },
  };
}

function modelOf(name) {
  for (const ns of ['REST', 'INTERNAL']) if (typeof mdb[ns][name]?.find === 'function') return mdb[ns][name];
  return null;
}

let versions;
before(async () => {
  mdb = (await imp('mongoose/services/mongooseDatabaseService.js')).default;
  for (const ns of ['REST', 'INTERNAL']) await mdb.loadNamespaceModels?.(ns, mongoose.createConnection());
  if (!mdb.INTERNAL.site) {
    const { loadNamespaceModels } = await imp('mongoose/services/mongooseDatabaseService.js');
    for (const ns of ['REST', 'INTERNAL']) await loadNamespaceModels(ns, mongoose.createConnection());
  }
  layer = await imp('mongoose/services/companyConfigLayer.js');
  state = (await imp('mongoose/services/companyConfigState.js')).default;
  svc = (await imp('mongoose/services/companyConfigService.js')).default;
  fm = await imp('mongoose/services/fieldModelService.js');
  wc = await imp('mongoose/services/writeCheckService.js');
  ss = await imp('mongoose/services/sectionService.js');
  crud = await imp('mongoose/controllers/CRUDController.js');
  reminders = (await imp('mongoose/services/companyReminderService.js')).default;
  cc = await imp('mongoose/config/customiseConfig.js');
});

beforeEach(async () => {
  versions = memoryModel([]);
  mdb.INTERNAL.companyConfigVersion = versions;
  await svc.load();
});

describe('the config format and its layers', () => {
  it('stacks code < starter pack < company', () => {
    const pack = { models: { site: { one: 'Job', fields: { notes: { label: 'Site notes' } }, custom: [{ key: 'gateCode', label: 'Gate code', type: 'text' }] } }, reminders: [{ id: 'r1', model: 'site', missing: 'siteManagers', who: 'admin', day: 'mon' }] };
    const company = { models: { site: { many: 'Jobs', fields: { notes: { hidden: true } }, custom: [{ key: 'gateCode', label: 'Gate number' }] } }, reminders: [{ id: 'r1', on: false }] };
    const m = layer.mergeLayers(pack, company);
    assert.equal(m.models.site.one, 'Job');
    assert.equal(m.models.site.many, 'Jobs');
    assert.deepEqual(m.models.site.fields.notes, { label: 'Site notes', hidden: true });
    assert.equal(m.models.site.custom[0].label, 'Gate number');
    assert.equal(m.models.site.custom[0].type, 'text');
    assert.equal(m.reminders[0].on, false);
    assert.equal(m.reminders[0].model, 'site');
  });

  it('turns plain words into safe names nobody sees', () => {
    assert.equal(cc.codeName('Gate code'), 'gateCode');
    assert.equal(cc.codeName('  1st floor access! '), 'd1stFloorAccess');
    assert.equal(cc.pathWord('Our Jobs'), 'our-jobs');
    assert.equal(cc.cleanLabel('<b>x</b>'), null);
  });
});

describe('the merged config reaches the field model, sections and the write check', () => {
  it('renames, hides, reorders and adds a detail, with no restart', async () => {
    const before = fm.mergedConfigFor('site');
    await svc.apply({ op: 'thing-name', model: 'site', one: 'Job', many: 'Jobs' }, ADMIN);
    await svc.apply({ op: 'field-label', model: 'site', field: 'location', label: 'Where it is' }, ADMIN);
    await svc.apply({ op: 'section-label', model: 'site', section: 'managers', label: 'Foreman' }, ADMIN);
    await svc.apply({ op: 'section-order', model: 'site', order: ['managers', 'details'] }, ADMIN);
    await svc.apply({ op: 'section-hidden', model: 'site', section: 'links', hidden: true }, ADMIN);
    const added = await svc.apply({ op: 'detail-add', model: 'site', label: 'Gate code', type: 'text', section: 'details' }, ADMIN);
    assert.equal(added.key, 'customDetails.gateCode');

    const cfg = fm.mergedConfigFor('site');
    assert.notEqual(cfg, before, 'a change gives a new config object, so caches rebuild');
    assert.equal(fm.mergedConfigFor('site'), cfg, 'and the same one until the next change');
    assert.equal(cfg.title, 'Job');
    const { fields } = fm.fieldModel(modelOf('site'), cfg);
    assert.equal(fields.location.label, 'Where it is');
    assert.equal(fields['customDetails.gateCode'].kind, 'text');
    assert.equal(fields['customDetails.gateCode'].label, 'Gate code');

    const sections = ss.sectionsOf(modelOf('site'), cfg);
    assert.deepEqual(sections.slice(0, 2).map((s) => s.key), ['managers', 'details']);
    assert.equal(sections[0].label, 'Foreman');
    assert.ok(sections.find((s) => s.key === 'links').hidden);
    assert.ok(sections.find((s) => s.key === 'details').fields.includes('customDetails.gateCode'));
    // A hidden part takes its details off the form, and nobody can edit it.
    assert.ok(cfg.hideFields.includes('projectId'));
    const can = await ss.canEditSection({ req: { user: ADMIN }, user: ADMIN, model: 'site', Model: modelOf('site'), config: cfg, item: { uuid: 'x' }, section: sections.find((s) => s.key === 'links'), canUse: allow });
    assert.equal(can.allowed, false);
  });

  it('saves a custom detail through writableFields, typed, without wiping the others', async () => {
    await svc.apply({ op: 'detail-add', model: 'site', label: 'Gate code', type: 'text' }, ADMIN);
    await svc.apply({ op: 'detail-add', model: 'site', label: 'Floors', type: 'number' }, ADMIN);
    await svc.apply({ op: 'detail-add', model: 'site', label: 'Parking', type: 'yesno' }, ADMIN);
    const cfg = fm.mergedConfigFor('site');
    const Model = modelOf('site');
    const access = await wc.writableFields({ user: ADMIN, model: 'site', item: { uuid: 'x' }, context: { op: 'update', Model, config: cfg, canUse: allow } });
    assert.ok(access.fields.includes('customDetails.gateCode'));
    assert.ok(!access.fields.includes('customDetails'), 'the sub-document itself is never written whole');

    const schema = fm.formSchema(Model, cfg);
    const body = { title: 'Yard', customDetails: { gateCode: '1234', floors: '3', parking: 'on', madeUp: 'x' } };
    const out = await crud.prepareUpdateBody(Model, schema, body, access, 'site');
    assert.equal(out['customDetails.gateCode'], '1234');
    assert.equal(out['customDetails.floors'], 3);
    assert.equal(out['customDetails.parking'], true);
    assert.equal(out.customDetails, undefined, 'never the whole object');
    assert.ok(!('customDetails.madeUp' in out), 'only details the company has');

    // Hidden details can't be written.
    await svc.apply({ op: 'field-hidden', model: 'site', field: 'customDetails.floors', hidden: true }, ADMIN);
    const access2 = await wc.writableFields({ user: ADMIN, model: 'site', item: { uuid: 'x' }, context: { op: 'update', Model, config: fm.mergedConfigFor('site'), canUse: allow } });
    assert.ok(!access2.fields.includes('customDetails.floors'));
  });

  it('casts each kind of detail', () => {
    assert.equal(layer.castCustom('number', '1,200'), 1200);
    assert.equal(layer.castCustom('yesno', 'false'), false);
    assert.equal(layer.castCustom('date', '2026-01-02').toISOString().slice(0, 10), '2026-01-02');
    assert.equal(layer.castCustom('person', 'not-an-id'), null);
    assert.equal(layer.castCustom('text', ''), null);
    const created = layer.castCustomValues({ 'customDetails.a': 'x' }, { 'customDetails.a': 'text' }, { flat: false });
    assert.deepEqual(created, { customDetails: { a: 'x' } });
  });
});

describe('the record page follows the company', () => {
  it('leaves out hidden parts, puts parts in the company order, and keeps custom cards in place', async () => {
    const rp = await imp('mongoose/services/recordPageService.js');
    const Site = modelOf('site');
    const keysOf = async () => (await rp.buildCards({ Model: Site, config: fm.mergedConfigFor('site'), item: {}, entries: {} })).map((c) => c.key);
    assert.deepEqual(await keysOf(), ['details', 'links', 'managers', 'emergency', 'cdm', 'safety']);

    await svc.apply({ op: 'section-hidden', model: 'site', section: 'links', hidden: true }, ADMIN);
    await svc.apply({ op: 'section-order', model: 'site', order: ['managers', 'details', 'cdm', 'emergency'] }, ADMIN);
    assert.deepEqual(await keysOf(), ['managers', 'details', 'cdm', 'emergency', 'safety']);

    // A CDM part can't be hidden, so it stays on the page.
    await assert.rejects(svc.apply({ op: 'section-hidden', model: 'site', section: 'cdm', hidden: true }, ADMIN), /CDM 2015/);
    assert.ok((await keysOf()).includes('cdm'));
  });

  it('a card of its own carries the company’s details for the strip below it', async () => {
    const rp = await imp('mongoose/services/recordPageService.js');
    // A part with a form of its own (Emergency, CDM) can't take one: it would never be asked for.
    await assert.rejects(svc.apply({ op: 'detail-add', model: 'site', label: 'Muster point', type: 'text', section: 'emergency' }, ADMIN), /form of its own/);
    await svc.apply({ op: 'detail-add', model: 'site', label: 'Gate code', type: 'text', section: 'details' }, ADMIN);
    const cards = await rp.buildCards({ Model: modelOf('site'), config: fm.mergedConfigFor('site'), item: { customDetails: { gateCode: 'FT-1' } }, entries: {} });
    const details = cards.find((c) => c.key === 'details');
    assert.notEqual(details.view, 'tailwindcss/partials/section/_card');
    assert.ok(details.cardFields.some((f) => f.key === 'customDetails.gateCode' && f.custom));
  });
});

describe('legal guardrails', () => {
  const refused = async (change, re) => {
    await assert.rejects(svc.apply(change, ADMIN), (err) => err instanceof layer.ChangeError && re.test(err.message));
  };
  it('CDM parts of a site can be renamed but not hidden, and say why', async () => {
    await refused({ op: 'section-hidden', model: 'site', section: 'cdm', hidden: true }, /CDM 2015/);
    await refused({ op: 'section-hidden', model: 'site', section: 'emergency', hidden: true }, /CDM 2015/);
    const r = await svc.apply({ op: 'section-label', model: 'site', section: 'cdm', label: 'Health and safety file' }, ADMIN);
    assert.match(r.summary, /Health and safety file/);
  });
  it('CIS details on a supplier cannot be hidden', async () => {
    await refused({ op: 'field-hidden', model: 'supplier', field: 'WithholdingTaxRate', hidden: true }, /Construction Industry Scheme/);
  });
  it('nothing in the accident book can be hidden', async () => {
    await refused({ op: 'field-hidden', model: 'accidentReport', field: 'description', hidden: true }, /three years/);
  });
  it('required and system details cannot be hidden', async () => {
    await refused({ op: 'field-hidden', model: 'site', field: 'title', hidden: true }, /must have this/);
  });
  it('a stored hide the guardrails refuse is ignored', () => {
    const cfg = layer.overlayConfig({ hideFields: [] }, { fields: { WithholdingTaxRate: { hidden: true }, Notes: { hidden: true } } }, 'supplier');
    assert.ok(!cfg.hideFields.includes('WithholdingTaxRate'));
    assert.ok(cfg.hideFields.includes('Notes'));
  });
  it('no slugs or regex: unknown changes and bad words are refused in plain words', async () => {
    await refused({ op: 'raw-json', model: 'site' }, /isn’t a change/);
    await refused({ op: 'path', model: 'site', words: 'admin' }, /already used/);
    await refused({ op: 'detail-add', model: 'site', label: 'Gate', type: 'regex' }, /what kind/);
  });
  it('preview reports a blocked change with the reason, and saves nothing', async () => {
    const p = await svc.preview({ op: 'section-hidden', model: 'site', section: 'cdm', hidden: true });
    assert.match(p.blocked, /CDM 2015/);
    assert.equal(versions.rows.length, 0);
  });
});

describe('versions: every change, undo and go back', () => {
  it('keeps who and when, undoes step by step, and goes back to any version', async () => {
    await svc.apply({ op: 'thing-name', model: 'site', one: 'Job', many: 'Jobs' }, ADMIN);
    await svc.apply({ op: 'section-label', model: 'site', section: 'managers', label: 'Foreman' }, ADMIN);
    await svc.apply({ op: 'detail-add', model: 'site', label: 'Gate code', type: 'text' }, ADMIN);
    assert.equal(versions.rows.length, 3);
    assert.equal(versions.rows[0].byName, 'owner');
    assert.equal(fm.mergedConfigFor('site').title, 'Job');

    await svc.undo(ADMIN); // removes the gate code
    assert.equal(fm.mergedConfigFor('site').customFields['customDetails.gateCode'], undefined);
    assert.equal(ss.sectionsOf(modelOf('site'), fm.mergedConfigFor('site')).find((s) => s.key === 'managers').label, 'Foreman');
    await svc.undo(ADMIN); // and the section name
    assert.notEqual(ss.sectionsOf(modelOf('site'), fm.mergedConfigFor('site')).find((s) => s.key === 'managers').label, 'Foreman');
    assert.equal(fm.mergedConfigFor('site').title, 'Job');

    await svc.restore(3, ADMIN); // how it was with all three
    assert.ok(fm.mergedConfigFor('site').customFields['customDetails.gateCode']);
    await svc.restore(0, ADMIN); // as first set up
    assert.equal(fm.mergedConfigFor('site').title, fm.codeConfigFor('site').title);
    assert.equal(versions.rows.length, 7, 'undo and go back add versions; nothing is lost');
    const h = await svc.history(10);
    assert.equal(h[0].kind, 'restore');
    assert.match(h[0].summary, /first set up/);
  });

  it('a starter pack sits under the company layer', async () => {
    await svc.setPack({ models: { site: { one: 'Project', many: 'Projects' } } }, ADMIN);
    assert.equal(fm.mergedConfigFor('site').title, 'Project');
    await svc.apply({ op: 'thing-name', model: 'site', one: 'Job', many: 'Jobs' }, ADMIN);
    assert.equal(fm.mergedConfigFor('site').title, 'Job');
    await svc.apply({ op: 'thing-name', model: 'site', one: '', many: '' }, ADMIN);
    assert.equal(fm.mergedConfigFor('site').title, 'Project', 'clearing the company name falls back to the pack');
  });

  it('nothing to undo says so', async () => {
    await assert.rejects(svc.undo(ADMIN), /nothing to undo/i);
  });
});

describe('reminder rules', () => {
  it('works out the day each rule runs on', () => {
    const wed = new Date('2026-12-09T10:00:00Z'); // a Wednesday
    assert.equal(reminders.periodStamp('mon', wed), '2026-12-07');
    assert.equal(reminders.periodStamp('wed', wed), '2026-12-09');
    assert.equal(reminders.periodStamp('day', wed), '2026-12-09');
    assert.equal(reminders.periodStamp('month', wed), '2026-12-01');
    assert.equal(reminders.periodStamp('fortnight', wed), null);
  });

  it('turns a sentence into tasks for live records missing the detail', async () => {
    const realSite = mdb.INTERNAL.site;
    const realUser = mdb.INTERNAL.user;
    const realTask = mdb.INTERNAL.task;
    const s1 = new mongoose.Types.ObjectId();
    const office = new mongoose.Types.ObjectId();
    try {
      const sites = memoryModel([
        { _id: s1, title: 'North yard', status: 'Planned', siteManagers: [] },
        { _id: new mongoose.Types.ObjectId(), title: 'South yard', status: 'In Progress', siteManagers: [new mongoose.Types.ObjectId()] },
        { _id: new mongoose.Types.ObjectId(), title: 'Old yard', status: 'Completed', siteManagers: [] },
      ]);
      Object.setPrototypeOf(sites, realSite); // keep the schema for describe()
      mdb.INTERNAL.site = sites;
      mdb.INTERNAL.user = memoryModel([{ _id: office, username: 'office', role: 'employee', roles: ['officeManager'] }]);
      mdb.INTERNAL.task = memoryModel([]);
      const saved = await svc.apply({ op: 'reminder-save', reminder: { model: 'site', missing: 'siteManagers', who: 'officeManager', day: 'mon' } }, ADMIN);
      const rule = svc.reminders()[0];
      assert.match(rule.sentence, /^When a site has no site managers/i);
      assert.match(rule.sentence, /remind Office Manager every Monday\.$/);

      const { items } = await reminders.collectReminders({ now: new Date('2026-12-09T10:00:00Z') });
      assert.equal(items.length, 1, 'only the live site with nobody in charge');
      assert.equal(items[0].key, `reminder:${saved.id}:${s1}:2026-12-07`);
      assert.deepEqual(items[0].userIds.map(String), [String(office)]);

      const p = await svc.preview({ op: 'reminder-save', reminder: { model: 'site', missing: 'siteManagers', who: 'officeManager', day: 'mon' } });
      assert.ok(p.effects.some((e) => /Right now 1 site has no/.test(e)));
      assert.ok(p.effects.some((e) => /1 person would get a task/.test(e)));

      await svc.apply({ op: 'reminder-save', reminder: { ...rule, on: false } }, ADMIN);
      assert.equal((await reminders.collectReminders({ now: new Date('2026-12-09T10:00:00Z') })).items.length, 0, 'switched off: no tasks');
    } finally {
      mdb.INTERNAL.site = realSite;
      mdb.INTERNAL.user = realUser;
      mdb.INTERNAL.task = realTask;
    }
  });

  it('hiding a part counts the records with something filled in, without casting blanks onto id fields', async () => {
    const realSite = mdb.INTERNAL.site;
    const realUser = mdb.INTERNAL.user;
    let asked = null;
    try {
      const sites = memoryModel([]);
      Object.setPrototypeOf(sites, realSite);
      // The raw collection is asked: a Mongoose countDocuments would refuse "" on quoteId.
      Object.defineProperty(sites, 'collection', { value: { countDocuments: async (f) => { asked = f; return 2; } } });
      sites.countDocuments = () => { throw new Error('Cast to ObjectId failed'); };
      mdb.INTERNAL.site = sites;
      mdb.INTERNAL.user = memoryModel([]);
      const p = await svc.preview({ op: 'section-hidden', model: 'site', section: 'links', hidden: true });
      assert.equal(p.blocked, '');
      assert.ok(asked && Array.isArray(asked.$or) && asked.$or.length > 0);
      assert.ok(p.effects.some((e) => /2 sites already have something filled in here/.test(e)), p.effects.join(' | '));
    } finally {
      mdb.INTERNAL.site = realSite;
      mdb.INTERNAL.user = realUser;
    }
  });

  it('offers only details that can be missing, named in words', () => {
    const gaps = svc.describe('employee').gaps;
    assert.ok(Object.keys(gaps).length > 0);
    for (const [key, g] of Object.entries(gaps)) {
      assert.ok(!svc.describe('employee').fields[key]?.required, `${key} is required, so never missing`);
      assert.doesNotMatch(g.label, /\./, `${key} reads as words`);
    }
    assert.equal(svc.thingNames('country').one, 'Country');
  });

  it('refuses a reminder with a blank left empty', async () => {
    await assert.rejects(svc.apply({ op: 'reminder-save', reminder: { model: 'site', missing: 'nope', who: 'admin', day: 'mon' } }, ADMIN), /what’s missing/);
    await assert.rejects(svc.apply({ op: 'reminder-save', reminder: { model: 'site', missing: 'siteManagers', who: 'admin', day: 'sometimes' } }, ADMIN), /how often/);
  });
});
