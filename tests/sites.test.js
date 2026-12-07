import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import mongoose from 'mongoose';
import ejs from 'ejs';

process.env.ENCRYPTION_KEY ||= 'test-key';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const VIEWS = path.join(root, 'mongoose/views/tailwindcss');
const imp = (p) => import(pathToFileURL(path.join(root, p)).href);
const oid = () => new mongoose.Types.ObjectId();

const chain = (rows) => {
  const c = { select: () => c, sort: () => c, limit: () => c, lean: async () => rows };
  return c;
};

let mdb, crud, helpers, list, safety, config;

before(async () => {
  mdb = (await imp('mongoose/services/mongooseDatabaseService.js')).default;
  // Register every model on an unopened connection, with no database behind it.
  for (const ns of ['REST', 'INTERNAL']) {
    const conn = mongoose.createConnection();
    const dir = path.join(root, 'mongoose/models/mongoose', ns);
    for (const f of fs.readdirSync(dir).filter((n) => n.endsWith('.js'))) {
      const { modelName, schema } = (await import(pathToFileURL(path.join(dir, f)).href)).default;
      if (!mdb[ns][modelName]) mdb[ns][modelName] = conn.model(modelName, schema);
      mdb[ns][modelName].find = () => chain([]);
    }
  }
  helpers = await imp('mongoose/controllers/CRUDController.js');
  crud = helpers.default;
  list = await imp('mongoose/controllers/listController.js');
  safety = await imp('mongoose/services/siteSafetyService.js');
  config = (await imp('mongoose/config/CRUDControllerConfig.js')).default.site;
});

/** Runs a generic create GET and returns what it renders. */
function renderedBy(handler, query = {}) {
  return new Promise((resolve, reject) => {
    handler(
      { method: 'GET', query, user: { role: 'admin' } },
      { render: (view, locals) => resolve({ view, locals }) },
      reject,
    );
  });
}

const renderField = (key, locals) => ejs.renderFile(path.join(VIEWS, 'partials/_formField.ejs'), {
  key, field: locals.schema[key], formData: locals.formData, referenceData: locals.referenceData,
  readOnly: false, showTips: true, config: locals.config, groupPrefix: null,
});

describe('New assignment from a site page', () => {
  it('opens the form with that site chosen', async () => {
    const site = { _id: oid(), uuid: 'c-uuid', title: 'A site' };
    const other = { _id: oid(), uuid: 'other', title: 'Another site' };
    const { site: Site } = mdb.INTERNAL;
    const [findOne, find] = [Site.findOne, Site.find];
    Site.findOne = (q) => chain(q.uuid === site.uuid ? site : null);
    Site.find = () => chain([other, site]);
    try {
      const { locals } = await renderedBy(crud.createAssignment, { siteId: site.uuid });
      assert.equal(locals.formData.siteId, String(site._id));
      const html = await renderField('siteId', locals);
      assert.match(html, new RegExp(`<option value="${site._id}" selected>A site</option>`));
      assert.doesNotMatch(html, new RegExp(`<option value="${other._id}" selected`));
    } finally {
      Object.assign(Site, { findOne, find });
    }
  });
});

describe('site form', () => {
  it('has a singular heading, clear labels, the quote, and notes last', async () => {
    const { locals } = await renderedBy(crud.createSite);
    assert.equal(locals.title, 'Create Site');
    assert.equal(locals.schema.location.label, 'Address');
    assert.equal(locals.schema.locationId.label, 'Saved location');
    assert.equal(locals.schema.projectId.label, 'Project');
    assert.equal(locals.schema.quoteId.label, 'Quote');
    const keys = Object.keys(locals.schema).filter((k) => config.fieldOrder.includes(k));
    assert.deepEqual(keys, config.fieldOrder);
    assert.ok(!helpers.lockedFields(locals.config).includes('quoteId'), 'the quote can be saved');
  });

  it('explains an empty site managers picker and offers no +', async () => {
    const { locals } = await renderedBy(crud.createSite);
    const html = await renderField('siteManagers', locals);
    assert.match(html, /Nobody holds the Site Manager or Supervisor job role yet\./);
    assert.match(html, /href="\/users"/);
    assert.doesNotMatch(html, /No options available/);
    assert.doesNotMatch(html, /bi-plus-lg/);
  });

  it('keeps + on other fields', async () => {
    const { locals } = await renderedBy(crud.createSite);
    assert.match(await renderField('locationId', locals), /bi-plus-lg/);
  });

  it('labels a quote by number and customer', () => {
    assert.equal(config.referenceLabelFormat.quoteId({ Number: 7, CustomerName: 'Example' }), 'Quote 7 — Example');
    assert.equal(config.referenceLabelFormat.quoteId({ Number: 7 }), 'Quote 7');
  });

  it('gives notes a multi-line box', async () => {
    const { locals } = await renderedBy(crud.createSite);
    assert.match(await renderField('notes', locals), /<textarea id="notes" name="notes"/);
  });

  it('rejects an end date before the start date', () => {
    const errors = (body) => helpers.formErrors(config, body);
    assert.deepEqual(errors({ startDate: '2026-05-02', endDate: '2026-05-01' }), ['The end date is before the start date.']);
    assert.deepEqual(errors({ startDate: '2026-05-01', endDate: '2026-05-01' }), []);
    assert.deepEqual(errors({ startDate: '2026-05-01' }), []);
  });

  it('clears what was blanked, including the last site manager', () => {
    const cleaned = helpers.applyClearWhenBlank({ title: 'Kept', projectId: 'p' }, config);
    assert.deepEqual(cleaned.siteManagers, []);
    assert.equal(cleaned.quoteId, null);
    assert.equal(cleaned.endDate, null);
    assert.equal(cleaned.projectId, 'p', 'a chosen value stays');
    assert.equal(cleaned.title, 'Kept');
    assert.ok(!('location' in cleaned), 'the required field is never blanked');
  });

  it('leaves models without the setting alone', () => {
    assert.deepEqual(helpers.applyClearWhenBlank({ a: 1 }, {}), { a: 1 });
  });
});

describe('site page', () => {
  // The site's record page cards (the whole page is tested in recordPage.test.js).
  const page = async (extra = {}) => {
    const locals = {
      item: { uuid: 'c-uuid', title: 'A site', status: 'In Progress' },
      isAdmin: true, isAuthenticated: true, canUpdate: true, canDelete: true, basePath: 'site',
      slimDateTime: () => 'a date', csrfToken: 't', assignments: [], siteManagers: [], safety: null,
      ...extra,
    };
    const parts = await Promise.all(['site/_section-managers.ejs', 'site/_card-safety.ejs']
      .map((v) => ejs.renderFile(path.join(VIEWS, v), locals)));
    return parts.join('\n');
  };

  it('names the site managers', async () => {
    const html = await page({ siteManagers: [{ uuid: 'u1', username: 'sam' }, { uuid: 'u2', username: 'alex' }] });
    assert.match(html, /<a href="\/users\/u1"[^>]*>sam<\/a>/);
    assert.match(html, />alex<\/a>/);
  });

  it('links names for admins only', async () => {
    const html = await page({ isAdmin: false, canUpdate: false, siteManagers: [{ uuid: 'u1', username: 'sam' }] });
    assert.match(html, /sam/);
    assert.doesNotMatch(html, /\/users\/u1/);
  });

  it('warns when an open site names nobody, and not when it is finished', async () => {
    assert.match(await page(), /can't see this site until someone is|can&#39;t see this site until someone is/);
    assert.doesNotMatch(await page({ item: { uuid: 'x', title: 't', status: 'Completed' } }), /until someone is/);
  });

  it('shows the safety panel with links to this site, only when there is one', async () => {
    assert.doesNotMatch(await page(), /id="site-safety"/);
    const html = await page({ safety: {
      inductions: { total: 3, unsigned: 1, due: 2 },
      rams: { total: 1, draft: 0, reviewDue: 0, rows: [{ uuid: 'r1', title: 'Lifting', status: 'Approved', version: '2' }] },
      briefings: { total: 4 },
    } });
    assert.match(html, /href="\/inductions\?f_siteId=c-uuid"/);
    assert.match(html, /href="\/rams\?f_siteId=c-uuid"/);
    assert.match(html, /href="\/ramsbriefings\?f_siteId=c-uuid"/);
    assert.match(html, /href="\/rams\/r1"/);
    assert.doesNotMatch(html, /accident/i);
  });
});

describe('site safety figures', () => {
  const site = { _id: oid() };
  const counting = (n, seen) => ({
    countDocuments: async (f) => { seen.push(f); return n; },
    find: () => chain([{ uuid: 'r1', title: 'A', status: 'Approved' }]),
  });
  const db = (seen = []) => ({ INTERNAL: { induction: counting(2, seen), rams: counting(1, seen), ramsBriefing: counting(5, seen) } });
  const run = (user, d = db(), extra = {}) => safety.siteSafety({ user, ...extra }, site, d);

  it('counts everything for an admin', async () => {
    const seen = [];
    const out = await run({ _id: oid(), role: 'admin' }, db(seen));
    assert.equal(out.inductions.total, 2);
    assert.equal(out.rams.rows.length, 1);
    assert.equal(out.briefings.total, 5);
    assert.deepEqual(seen[0], { siteId: site._id });
  });

  it('opens for job roles holding Health & Safety', async () => {
    assert.ok(await run({ _id: oid(), role: 'none', roles: ['healthSafetyAdvisor'] }));
    assert.ok(await run({ _id: oid(), role: 'none', roles: ['contractsManager'] }));
  });

  it('keeps a site role to its own sites', async () => {
    const seen = [];
    const sets = { siteIds: [site._id], projectIds: [], projectNumbers: [], quoteIds: [], locationIds: [], employeeIds: [], subcontractorIds: [] };
    const out = await run({ _id: oid(), role: 'none', roles: ['siteManager'] }, db(seen), { _projectScope: Promise.resolve(sets) });
    assert.ok(out);
    assert.deepEqual(seen[0], { $and: [{ siteId: site._id }, { siteId: { $in: [site._id] } }] });
  });

  it('stays hidden from own-only access and from those with none', async () => {
    assert.equal(await run({ _id: oid(), role: 'employee' }), null);
    assert.equal(await run({ _id: oid(), role: 'subcontractor' }), null);
    assert.equal(await run({ _id: oid(), role: 'none', roles: ['fleetManager'] }), null);
  });
});

describe('site list', () => {
  const transforms = () => ({ siteManagers: { emptyLabel: (row) => (row.status === 'Completed' ? '' : 'Nobody named') } });

  it('flags open sites that name nobody', () => {
    assert.equal(list.applyEmptyLabels({ status: 'Planned', siteManagers: [] }, transforms()).siteManagers, 'Nobody named');
    assert.equal(list.applyEmptyLabels({ status: 'Planned', siteManagers: undefined }, transforms()).siteManagers, 'Nobody named');
    assert.equal(list.applyEmptyLabels({ status: 'Completed', siteManagers: [] }, transforms()).siteManagers, '');
    assert.equal(list.applyEmptyLabels({ status: 'Planned', siteManagers: 'sam' }, transforms()).siteManagers, 'sam');
  });

  it('shows site managers in the rows layout, which keeps two plain fields', async () => {
    const order = (await imp('mongoose/config/listControllerConfig.js')).default.site.fieldOrder;
    assert.equal(order.indexOf('siteManagers'), order.indexOf('endDate') + 1);
    // The overview node's columns set the order the list actually uses.
    const nodes = (await imp('mongoose/config/overviews/nodes/projects.js')).default;
    const fields = nodes.find((n) => n.id === 'site').list.columns.map((c) => c.field);
    assert.equal(fields.indexOf('siteManagers'), fields.indexOf('endDate') + 1);
  });

  it('counts open sites with nobody named on the overview', async () => {
    const nodes = (await imp('mongoose/config/overviews/nodes/projects.js')).default;
    const node = nodes.find((n) => n.id === 'site');
    assert.deepEqual(node.overview.figures.includes('noSiteManager'), true);
    assert.deepEqual(node.figures.noSiteManager.where['siteManagers.0'], { $exists: false });
  });

  it('filters by a record uuid, and an unknown uuid matches nothing', async () => {
    const id = oid();
    const { site: Site } = mdb.INTERNAL;
    const findOne = Site.findOne;
    Site.findOne = (q) => chain(q.uuid === 'known' ? { _id: id } : null);
    const fc = [{ field: 'siteId', model: 'site', type: 'ref', label: 'site' }];
    try {
      assert.deepEqual(await list.applyFilterParams({ query: { f_siteId: 'known' } }, fc, {}), { siteId: { $in: [id] } });
      assert.deepEqual(await list.applyFilterParams({ query: { f_siteId: 'nope' } }, fc, {}), { siteId: { $in: [] } });
      assert.deepEqual(await list.applyFilterParams({ query: {} }, fc, {}), {});
      assert.deepEqual(await list.applyFilterParams({ query: { f_siteId: { $ne: 'x' } } }, fc, {}), {}, 'objects are ignored');
    } finally {
      Site.findOne = findOne;
    }
  });

  it('list table template still compiles', () => {
    const file = path.join(VIEWS, 'partials/listTable.ejs');
    assert.ok(ejs.compile(fs.readFileSync(file, 'utf8'), { filename: file }));
  });
});
