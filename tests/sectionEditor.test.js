import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import mongoose from 'mongoose';
import ejs from 'ejs';

/**
 * Phase 1b: sections and the section editor.
 *
 * A model's CRUD config lists its sections (or gets one implied section); one
 * generic endpoint edits one section at a time: it writes only what the write
 * check allows for that section, refuses an edit made to an older copy of the
 * record, offers Undo from the audit trail, and answers the modal (HTML card),
 * JSON callers and plain browsers each in their own shape. The real handlers
 * and views run against a stand-in model with in-memory storage.
 */

process.env.ENCRYPTION_KEY ||= 'test-key';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const imp = (p) => import(pathToFileURL(path.join(root, p)).href);
const VIEWS = path.join(root, 'mongoose', 'views');

let mdb, fm, ss, sc, crudConfig, linkService;
const ADMIN_ID = new mongoose.Types.ObjectId();
const OTHER_ID = new mongoose.Types.ObjectId();
const ADMIN = { _id: ADMIN_ID, role: 'admin', roles: [] };
const OTHER_ADMIN = { _id: OTHER_ID, role: 'admin', roles: [] };
const ACCOUNTANT = { _id: new mongoose.Types.ObjectId(), role: 'accountant', roles: [] };
const UUID = '11111111-1111-4111-8111-111111111111';
const NAME = 'sectionProbe';
const PERSON_A = new mongoose.Types.ObjectId();
const PERSON_B = new mongoose.Types.ObjectId();

function modelOf(name) {
  for (const ns of ['REST', 'INTERNAL']) if (typeof mdb[ns][name]?.find === 'function') return mdb[ns][name];
  return null;
}

// ── In-memory stand-ins ─────────────────────────────────────────────────────
const store = [];
const audit = [];
let realAudit;
let clock = Date.parse('2026-12-01T10:00:00Z');
const tick = () => new Date((clock += 1000));
const clone = (v) => {
  if (v == null || typeof v !== 'object') return v;
  if (v instanceof Date) return new Date(v);
  if (v instanceof mongoose.Types.ObjectId) return new mongoose.Types.ObjectId(String(v));
  if (Array.isArray(v)) return v.map(clone);
  return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, clone(x)]));
};
const lean = (v) => ({ lean: async () => clone(v), select() { return this; }, sort() { return this; } });

function setPath(obj, key, value) {
  const parts = key.split('.');
  let o = obj;
  for (const p of parts.slice(0, -1)) o = o[p] ??= {};
  if (value === undefined) delete o[parts.at(-1)]; else o[parts.at(-1)] = value;
}

before(async () => {
  mdb = (await imp('mongoose/services/mongooseDatabaseService.js')).default;
  for (const ns of ['REST', 'INTERNAL']) {
    const conn = mongoose.createConnection();
    const dir = path.join(root, 'mongoose/models/mongoose', ns);
    for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.js'))) {
      const { modelName, schema } = (await import(pathToFileURL(path.join(dir, f)).href)).default;
      if (!mdb[ns][modelName]) mdb[ns][modelName] = conn.model(modelName, schema);
    }
  }
  fm = await imp('mongoose/services/fieldModelService.js');
  ss = await imp('mongoose/services/sectionService.js');
  crudConfig = (await imp('mongoose/config/CRUDControllerConfig.js')).default;
  linkService = await imp('services/linkService.js');

  // The stand-in model: a real schema, storage in `store`, and an audit entry
  // for each update as the audit plugin would write one.
  const schema = new mongoose.Schema({
    uuid: String,
    title: { type: String, required: true },
    status: { type: String, enum: ['open', 'closed'] },
    notes: String,
    secret: String,
    locked: String,
    people: [{ type: mongoose.Schema.Types.ObjectId, ref: 'user' }],
  }, { timestamps: true });
  const Real = mongoose.createConnection().model(NAME, schema);
  mdb.INTERNAL[NAME] = {
    schema: Real.schema,
    find: () => ({ select: () => ({ lean: async () => [] }) }),
    findOne: (f) => lean(store.find((d) => d.uuid === f.uuid && (!f.updatedAt || +d.updatedAt === +new Date(f.updatedAt)))),
    async findOneAndUpdate(f, update) {
      const d = store.find((x) => x.uuid === f.uuid && (!f.updatedAt || +x.updatedAt === +new Date(f.updatedAt)));
      if (!d) return null;
      const before = clone(d);
      for (const [k, v] of Object.entries(update.$set || {})) setPath(d, k, v);
      for (const k of Object.keys(update.$unset || {})) setPath(d, k, undefined);
      d.updatedAt = tick();
      const changes = {};
      for (const k of new Set([...Object.keys(before), ...Object.keys(d)])) {
        if (k !== 'updatedAt' && JSON.stringify(before[k]) !== JSON.stringify(d[k])) changes[k] = { from: before[k], to: d[k] };
      }
      audit.push({
        _id: new mongoose.Types.ObjectId(), collectionName: NAME, op: 'update', docId: d._id, docUuid: d.uuid,
        actor: currentActor, at: new Date(), before, after: clone(d), changes,
      });
      return { ...clone(d), toObject: () => clone(d) };
    },
  };
  realAudit = mdb.INTERNAL.auditLog;
  mdb.INTERNAL.auditLog = {
    findOne: (q) => lean([...audit].reverse().find((e) => e.collectionName === q.collectionName && String(e.docId) === String(q.docId) && e.op === q.op)),
    findById: (id) => lean(audit.find((e) => String(e._id) === String(id))),
  };

  crudConfig[NAME] = {
    readOnly: ['locked'],
    hideFields: ['secret'],
    clearWhenBlank: { notes: '' },
    crossValidate: (body) => (body.title === 'bad' ? ['That title is not allowed.'] : []),
    sections: [
      { key: 'main', label: 'Main', fields: ['title', 'notes', 'secret', 'locked'] },
      { key: 'people', label: 'People', fields: ['people'], refresh: ['main'] },
      { key: 'state', label: 'State', fields: ['status'], roles: ['admin'] },
      { key: 'closed', label: 'Closed', fields: ['status'], canEdit: async () => false },
      { key: 'custom', label: 'Custom', editor: (item) => `/${NAME}/${item.uuid}/custom` },
      { key: 'Bad Key', label: 'x', fields: ['title'] },
    ],
    afterUpdate: async (doc, req, extra) => { hookCalls.push(extra.changed); },
    middleware: { read: ['ensureRoles:admin,accountant'], update: ['ensureRoles:admin,accountant'] },
  };
  sc = await imp('mongoose/controllers/sectionController.js');
});

after(() => { if (realAudit) mdb.INTERNAL.auditLog = realAudit; });

let hookCalls = [];
let currentActor = ADMIN_ID;

function seed(extra = {}) {
  store.length = 0;
  audit.length = 0;
  hookCalls = [];
  store.push({
    _id: new mongoose.Types.ObjectId(), uuid: UUID, title: 'Old', status: 'open', notes: 'n', secret: 's', locked: 'l',
    people: [PERSON_A], createdAt: new Date(clock), updatedAt: tick(), ...extra,
  });
  return store[0];
}
const version = () => store[0].updatedAt.toISOString();

/** Drive one handler; views really render (EJS from disk) so template errors fail the test. */
function run(handler, { user = ADMIN, section = 'main', body = {}, mode = 'page', method = 'POST' } = {}) {
  currentActor = user._id;
  const headers = {};
  if (mode === 'fragment') headers['x-section-request'] = 'fragment';
  if (mode === 'json') headers.accept = 'application/json';
  const req = {
    method, user, body, headers, path: `/${NAME}/${UUID}/section/${section}`,
    params: { uuid: UUID, section },
    session: { user: { id: String(user._id) } },
    get: (h) => headers[h.toLowerCase()],
    flash: () => {},
  };
  return new Promise((resolve, reject) => {
    const res = {
      statusCode: 200,
      headers: {},
      locals: { csrfToken: 'tok', isAdmin: true, isAuthenticated: true, slimDateTime: (d) => new Date(d).toISOString().slice(0, 10) },
      status(c) { this.statusCode = c; return this; },
      set(k, v) { this.headers[k] = v; return this; },
      json(b) { resolve({ status: this.statusCode, json: b }); },
      send(html) { resolve({ status: this.statusCode, html, headers: this.headers }); },
      redirect(to) { resolve({ status: 302, to }); },
      render(view, locals, cb) {
        const file = path.join(VIEWS, `${view}.ejs`);
        ejs.renderFile(file, { ...this.locals, ...locals }, (err, html) => {
          if (cb) return cb(err, html);
          if (err) return reject(err);
          resolve({ status: this.statusCode, view, locals, html });
        });
      },
    };
    Promise.resolve(handler(req, res, (err) => (err ? reject(err) : resolve({ next: true })))).catch(reject);
  });
}

const H = () => sc.sectionHandlers(NAME);

describe('sections as config', () => {
  it('a model with no sections gets one implied section of every editable field', () => {
    const Model = modelOf('location');
    const cfg = fm.mergedConfigFor('location');
    const list = ss.sectionsOf(Model, cfg);
    assert.equal(list.length, 1);
    assert.equal(list[0].key, ss.IMPLIED_KEY);
    assert.equal(list[0].implied, true);
    assert.ok(list[0].fields.includes('name'));
    for (const k of ['uuid', '_id', 'createdAt', 'updatedAt']) assert.ok(!list[0].fields.includes(k), k);
    assert.equal(ss.sectionsOf(Model, cfg), list, 'cached per config');
  });

  it('the site lists details, linked records, managers and the custom editors', () => {
    const cfg = fm.mergedConfigFor('site');
    const list = ss.sectionsOf(modelOf('site'), cfg);
    assert.deepEqual(list.map((s) => s.key), ['details', 'links', 'managers', 'emergency', 'cdm']);
    const by = Object.fromEntries(list.map((s) => [s.key, s]));
    assert.deepEqual([...by.managers.fields], ['siteManagers']);
    assert.deepEqual([...by.links.fields], ['locationId', 'projectId', 'quoteId']);
    assert.ok(by.details.fields.includes('status'));
    assert.deepEqual([...by.details.refresh], ['managers']);
    assert.equal(typeof by.managers.suggest.siteManagers, 'function');
    assert.equal(by.cdm.editor({ uuid: 'u' }), '/site/u/cdm');
    assert.equal(by.emergency.editor({ uuid: 'u' }), '/site/u/emergency');
  });

  it('drops a section with a bad key and fields the model does not have', () => {
    const list = ss.sectionsOf(modelOf(NAME), fm.mergedConfigFor(NAME));
    assert.ok(!list.some((s) => s.key === 'Bad Key'));
    const odd = ss.sectionsOf(modelOf(NAME), { sections: [{ key: 'x', fields: ['title', 'nope'] }] });
    assert.deepEqual([...odd[0].fields], ['title']);
  });

  it('linkTo builds the section addresses', () => {
    assert.equal(linkService.linkTo('site', 'u-1', 'section', { section: 'managers' }), '/site/u-1/section/managers');
    assert.equal(linkService.linkTo('site', 'u-1', 'section-undo', { section: 'managers' }), '/site/u-1/section/managers/undo');
    assert.equal(linkService.sectionLink('site', 'u-1', 'links'), '/site/u-1/section/links');
    assert.throws(() => linkService.linkTo('site', 'u-1', 'section'), /needs a section/);
  });

  it('pageSections says which cards this person may edit, and where', async () => {
    const item = seed();
    const req = { user: ADMIN, path: '/' };
    const { pageSections, section } = await ss.pageSections({ req, model: NAME, Model: modelOf(NAME), config: fm.mergedConfigFor(NAME), item });
    // The friendly address of the section, which opens the section endpoint
    assert.equal(section('main').editHref, `/${NAME.toLowerCase()}s/${UUID}/edit/main`);
    assert.equal(section(item, 'main').modal, true, 'section(item, key) works too');
    assert.equal(section('custom').editHref, `/${NAME}/${UUID}/custom`);
    assert.equal(section('custom').modal, false);
    assert.equal(pageSections.closed.canEdit, false);
    assert.equal(pageSections.closed.editHref, null);
    assert.equal(section('missing'), null);
  });
});

describe('section editor endpoint', () => {
  beforeEach(() => seed());

  it('saves only the section\'s writable fields', async () => {
    const out = await run(H().save, {
      body: { _form: '1', _version: version(), title: 'New', notes: 'fresh', status: 'closed', secret: 'hack', locked: 'hack', uuid: 'hack', people: [String(PERSON_B)] },
    });
    assert.equal(out.status, 302);
    assert.equal(out.to, `/${NAME.toLowerCase()}s/${UUID}#section-main`);
    const d = store[0];
    assert.equal(d.title, 'New');
    assert.equal(d.notes, 'fresh');
    assert.equal(d.status, 'open', 'another section');
    assert.equal(d.secret, 's', 'hidden');
    assert.equal(d.locked, 'l', 'readOnly');
    assert.equal(d.uuid, UUID, 'system');
    assert.deepEqual(d.people.map(String), [String(PERSON_A)], 'another section');
    assert.deepEqual(hookCalls, [['title', 'notes']]);
  });

  it('a people list with every chip removed is emptied, and repeats are dropped', async () => {
    let out = await run(H().save, { section: 'people', body: { _form: '1', _version: version(), people: [String(PERSON_B), String(PERSON_B), ''] } });
    assert.equal(out.status, 302);
    assert.deepEqual(store[0].people.map(String), [String(PERSON_B)]);
    out = await run(H().save, { section: 'people', body: { _form: '1', _version: version(), people: '' } });
    assert.equal(out.status, 302);
    assert.deepEqual(store[0].people, []);
  });

  it('a JSON caller that leaves a field out leaves it alone', async () => {
    const out = await run(H().save, { body: { _version: version(), title: 'Only the title' }, mode: 'json' });
    assert.equal(out.status, 200);
    assert.equal(store[0].notes, 'n');
    assert.deepEqual(out.json.changed, ['title']);
  });

  it('refuses a section this person may not edit', async () => {
    let out = await run(H().save, { user: ACCOUNTANT, section: 'state', body: { _version: version(), status: 'closed' }, mode: 'json' });
    assert.equal(out.status, 403);
    assert.equal(out.json.ok, false);
    out = await run(H().save, { section: 'closed', body: { _version: version(), status: 'closed' }, mode: 'fragment' });
    assert.equal(out.status, 403);
    assert.match(out.html, /data-section-message/);
    assert.equal(store[0].status, 'open');
    // the same person can edit an open section
    out = await run(H().save, { user: ACCOUNTANT, body: { _version: version(), title: 'By accountant' }, mode: 'json' });
    assert.equal(out.status, 200);
    assert.equal(store[0].title, 'By accountant');
  });

  it('an unknown section is a 404; a custom editor keeps its own page', async () => {
    let out = await run(H().save, { section: 'nope', body: {}, mode: 'json' });
    assert.equal(out.status, 404);
    out = await run(H().edit, { section: 'custom', method: 'GET' });
    assert.equal(out.status, 302);
    assert.equal(out.to, `/${NAME}/${UUID}/custom`);
    out = await run(H().save, { section: 'custom', body: { title: 'x' }, mode: 'json' });
    assert.equal(out.status, 404);
  });

  it('refuses an edit made to an older copy and keeps what was typed', async () => {
    const opened = version();
    await run(H().save, { body: { _version: opened, title: 'Someone else' } });
    const out = await run(H().save, { body: { _version: opened, title: 'Mine' }, mode: 'fragment' });
    assert.equal(out.status, 409);
    assert.equal(store[0].title, 'Someone else');
    assert.equal(out.locals.stale, true);
    assert.match(out.html, /Someone changed this since you opened it/);
    assert.match(out.html, /data-section-reload/);
    assert.match(out.html, /value="Mine"/);
    const json = await run(H().save, { body: { _version: opened, title: 'Mine' }, mode: 'json' });
    assert.equal(json.status, 409);
    assert.equal(json.json.stale, true);
  });

  it('refuses when the record changes between reading and writing', async () => {
    // The posted version matches, but the stored copy moves on before the write.
    const Model = mdb.INTERNAL[NAME];
    const realFind = Model.findOneAndUpdate;
    Model.findOneAndUpdate = async () => null;
    try {
      const out = await run(H().save, { body: { _version: version(), title: 'Mine' }, mode: 'json' });
      assert.equal(out.status, 409);
    } finally {
      Model.findOneAndUpdate = realFind;
    }
  });

  it('shows the model\'s own rules and validation errors inside the form', async () => {
    let out = await run(H().save, { body: { _version: version(), title: 'bad' }, mode: 'fragment' });
    assert.equal(out.status, 400);
    assert.match(out.html, /That title is not allowed/);
    assert.equal(store[0].title, 'Old');
    out = await run(H().save, { body: { _version: version(), title: 'bad' } });
    assert.equal(out.status, 400);
    assert.equal(out.view, path.join('tailwindcss', 'partials', 'section', 'page'));
  });

  it('answers the modal with the redrawn cards, and offers Undo', async () => {
    const out = await run(H().save, { section: 'people', body: { _version: version(), people: [String(PERSON_A), String(PERSON_B)] }, mode: 'fragment' });
    assert.equal(out.status, 200);
    assert.match(out.html, /data-section-card="people"/);
    assert.match(out.html, /data-section-card="main"/, 'refresh: [main]');
    assert.equal(out.headers['X-Section-Undo-Url'], `/${NAME}/${UUID}/section/people/undo`);
    assert.ok(out.headers['X-Section-Undo-Id']);
    assert.equal(out.headers['X-Section-Version'], version());
    assert.equal(out.headers['X-Section-Changed'], 'people');
  });

  it('answers JSON callers with JSON', async () => {
    const out = await run(H().save, { body: { _version: version(), title: 'Json' }, mode: 'json' });
    assert.equal(out.status, 200);
    assert.equal(out.json.ok, true);
    assert.equal(out.json.section, 'main');
    assert.deepEqual(out.json.changed, ['title']);
    assert.equal(out.json.values.title, 'Json');
    assert.equal(out.json.version, version());
    assert.equal(out.json.undo.url, `/${NAME}/${UUID}/section/main/undo`);
    const form = await run(H().edit, { method: 'GET', mode: 'json' });
    assert.deepEqual(form.json.fields.map((f) => f.key), ['title', 'notes']);
  });

  it('opens the form with only the section\'s fields, in the modal or on its own page', async () => {
    let out = await run(H().edit, { method: 'GET', mode: 'fragment' });
    assert.equal(out.status, 200);
    assert.equal(out.locals.layout, false);
    assert.match(out.html, /name="title"/);
    assert.match(out.html, /name="notes"/);
    assert.doesNotMatch(out.html, /name="status"|name="secret"|name="locked"/);
    assert.match(out.html, new RegExp(`name="_version" value="${version()}"`));
    assert.match(out.html, /name="_csrf" value="tok"/);
    assert.match(out.html, /data-section-close/);
    out = await run(H().edit, { method: 'GET' });
    assert.equal(out.view, path.join('tailwindcss', 'partials', 'section', 'page'));
    assert.match(out.html, /Back to the/);
  });

  it('Undo puts the section back through the write check', async () => {
    const saved = await run(H().save, { body: { _version: version(), title: 'Changed', notes: 'x' }, mode: 'json' });
    const undo = await run(H().undo, { body: { undo: saved.json.undo.id }, mode: 'json' });
    assert.equal(undo.status, 200);
    assert.equal(store[0].title, 'Old');
    assert.equal(store[0].notes, 'n');
    assert.equal(undo.json.undo, null);
  });

  it('Undo refuses someone else\'s change, a changed-again record and a made-up id', async () => {
    const saved = await run(H().save, { body: { _version: version(), title: 'Changed' }, mode: 'json' });
    let out = await run(H().undo, { user: OTHER_ADMIN, body: { undo: saved.json.undo.id }, mode: 'json' });
    assert.equal(out.status, 404, 'only your own change');
    await run(H().save, { body: { _version: version(), title: 'Again' }, mode: 'json' });
    out = await run(H().undo, { body: { undo: saved.json.undo.id }, mode: 'json' });
    assert.equal(out.status, 409);
    assert.equal(store[0].title, 'Again');
    out = await run(H().undo, { body: { undo: 'nonsense' }, mode: 'json' });
    assert.equal(out.status, 404);
  });

  it('Undo does not reach outside its section', async () => {
    // A change recorded for another section's field isn't undone from this one.
    const saved = await run(H().save, { section: 'people', body: { _version: version(), people: [String(PERSON_B)] }, mode: 'json' });
    const out = await run(H().undo, { section: 'main', body: { undo: saved.json.undo.id }, mode: 'json' });
    assert.equal(out.status, 404);
    assert.deepEqual(store[0].people.map(String), [String(PERSON_B)]);
  });
});

describe('site page', () => {
  it('draws each card with its own Edit button and the name-a-manager button', async () => {
    const item = { uuid: UUID, title: 'A site', status: 'Planned', location: 'Somewhere' };
    const entry = (key, label) => ({ key, label, canEdit: true, editHref: `/site/${UUID}/section/${key}`, modal: true });
    const entries = { details: entry('details', 'Details'), links: entry('links', 'Linked records'), managers: entry('managers', 'Site managers') };
    const locals = {
      item, isAdmin: true, isAuthenticated: true, canUpdate: true, canDelete: true,
      slimDateTime: (d) => String(d), siteManagers: [], assignments: [],
      section: (a, b) => entries[typeof a === 'string' ? a : b] || null,
    };
    const html = (await Promise.all(['_section-details', '_section-links', '_section-managers']
      .map((v) => ejs.renderFile(path.join(VIEWS, 'tailwindcss', 'site', `${v}.ejs`), locals)))).join('\n');
    assert.match(html, /data-section-edit="details"/);
    assert.match(html, /data-section-edit="links"/);
    assert.match(html, /id="site-name-manager"[^>]*data-section-edit="managers"|data-section-edit="managers"[^>]*id="site-name-manager"/);
    assert.match(html, /Name a site manager/);
    assert.doesNotMatch(html, new RegExp(`/site/update/${UUID}|/sites/${UUID}/edit"`), 'the whole-record Update button is gone');
    // named managers: no warning
    const named = await ejs.renderFile(path.join(VIEWS, 'tailwindcss', 'site', '_section-managers.ejs'), {
      item, isAdmin: true, siteManagers: [{ uuid: 'x', username: 'someone' }],
      section: (a, b) => entries[typeof a === 'string' ? a : b] || null,
    });
    assert.doesNotMatch(named, /Nobody named/);
    assert.match(named, /data-section-edit="managers"/);
  });

  it('the layout loads the modal script from a file (no inline script)', () => {
    const layout = fs.readFileSync(path.join(VIEWS, 'tailwindcss', 'layout.ejs'), 'utf8');
    assert.match(layout, /<script src="\/resources\/js\/section-modals\.js" defer><\/script>/);
    const js = fs.readFileSync(path.join(root, 'public', 'js', 'section-modals.js'), 'utf8');
    assert.match(js, /X-CSRF-Token/);
    assert.match(js, /showModal/);
    for (const v of fs.readdirSync(path.join(VIEWS, 'tailwindcss', 'partials', 'section'))) {
      assert.doesNotMatch(fs.readFileSync(path.join(VIEWS, 'tailwindcss', 'partials', 'section', v), 'utf8'), /<script/i, v);
    }
  });
});
