import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import mongoose from 'mongoose';

/**
 * Phase 0b: the field model and the single write check.
 *
 * Every generic save asks writeCheckService.writableFields() which fields it
 * may write, and keeps only those (filterBody). These tests pin the rules it
 * folds together (system fields, readOnly, hideFields, bodyDeny, sub-documents,
 * Maps, formHideFields, recordLocks, clearWhenBlank, access) and the section
 * filter Phase 1's section modals will use, then drive the real update and
 * create handlers end to end against a stand-in model.
 */

process.env.ENCRYPTION_KEY ||= 'test-key';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const imp = (p) => import(pathToFileURL(path.join(root, p)).href);

let mdb, fm, wc, crud, crudConfig;
const ADMIN = { role: 'admin', roles: [] };
const EMPLOYEE = { role: 'employee', roles: [], employeeId: new mongoose.Types.ObjectId() };
const ACCOUNTANT = { role: 'accountant', roles: [] };
const allow = () => true;

const check = (model, extra = {}) => wc.writableFields({
  user: extra.user || ADMIN,
  model,
  item: extra.item || null,
  section: extra.section || null,
  context: {
    op: extra.op || 'update',
    req: extra.req || { user: extra.user || ADMIN, path: '/' },
    Model: modelOf(model),
    config: extra.config || fm.mergedConfigFor(model),
    canUse: extra.canUse || allow,
  },
});

function modelOf(name) {
  for (const ns of ['REST', 'INTERNAL']) if (typeof mdb[ns][name]?.find === 'function') return mdb[ns][name];
  return null;
}

before(async () => {
  mdb = (await imp('mongoose/services/mongooseDatabaseService.js')).default;
  // Every model on an unopened connection: enough for the field model and the
  // controller to build their handlers, without a database.
  for (const ns of ['REST', 'INTERNAL']) {
    const conn = mongoose.createConnection();
    const dir = path.join(root, 'mongoose/models/mongoose', ns);
    for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.js'))) {
      const { modelName, schema } = (await import(pathToFileURL(path.join(dir, f)).href)).default;
      if (!mdb[ns][modelName]) mdb[ns][modelName] = conn.model(modelName, schema);
    }
  }
  fm = await imp('mongoose/services/fieldModelService.js');
  wc = await imp('mongoose/services/writeCheckService.js');
  crudConfig = (await imp('mongoose/config/CRUDControllerConfig.js')).default;
});

describe('field model', () => {
  it('is cached per model and config', () => {
    const cfg = fm.mergedConfigFor('site');
    const a = fm.fieldModel(modelOf('site'), cfg);
    assert.equal(fm.fieldModel(modelOf('site'), cfg), a);
    assert.ok(Object.isFrozen(a.fields));
    // a different config object is a different description
    assert.notEqual(fm.fieldModel(modelOf('site'), { ...cfg }), a);
  });

  it('gives each field a label, kind, options and display hint', () => {
    const { fields } = fm.fieldModel(modelOf('site'), fm.mergedConfigFor('site'));
    assert.equal(fields.title.kind, 'text');
    assert.equal(fields.status.kind, 'status');
    assert.equal(fields.status.display, 'badge');
    assert.deepEqual([...fields.status.options], ['Planned', 'In Progress', 'Completed']);
    assert.equal(fields.startDate.kind, 'date');
    assert.equal(fields.notes.kind, 'longtext');
    assert.equal(fields.projectId.kind, 'ref');
    assert.equal(fields.projectId.label, 'Project');
    assert.equal(fields.siteManagers.kind, 'ref-list');
    assert.equal(fields.siteManagers.display, 'people');
    assert.equal(fields.siteManagers.label, 'Site managers / supervisors');
    assert.equal(fields.uuid.system, true);
    assert.equal(fields.cdm.hidden, true);
  });

  it('kindOf covers every kind', () => {
    const k = (field, d, cfg) => fm.kindOf(field, d, cfg).kind;
    assert.equal(k('active', { type: 'Boolean' }), 'boolean');
    assert.equal(k('hoursWorked', { type: 'Number' }), 'number');
    assert.equal(k('dayRate', { type: 'Number' }), 'money');
    assert.equal(k('payroll.grossAmount', { type: 'Number' }), 'money');
    assert.equal(k('type', { type: 'String', options: ['a'] }), 'enum');
    assert.equal(k('tags', { type: 'Array' }), 'text-list');
    assert.equal(k('lines', { type: 'Array', isSubdoc: true }), 'nested');
    assert.equal(k('perms', { type: 'Map', isMap: true }), 'nested');
    assert.equal(k('blob', { type: 'Mixed' }), 'nested');
    assert.equal(k('body', { type: 'String' }, { multilineFields: ['body'] }), 'longtext');
    assert.equal(k('siteId', { type: 'ObjectId', ref: 'site' }), 'ref');
  });

  it('formSchema keeps the shape and order the forms read', () => {
    const schema = fm.formSchema(modelOf('site'), fm.mergedConfigFor('site'));
    const keys = Object.keys(schema);
    assert.deepEqual(keys.slice(0, 10), ['title', 'status', 'startDate', 'endDate', 'location', 'locationId', 'projectId', 'quoteId', 'siteManagers', 'notes']);
    for (const hidden of ['_id', '__v', 'createdAt', 'updatedAt', 'uuid', 'cdm', 'emergency']) assert.ok(!keys.includes(hidden), hidden);
    for (const prop of ['type', 'isSubdoc', 'required', 'enum', 'formatHint', 'default', 'label', 'readOnly', 'ref', 'isArray', 'refDenyCreate']) {
      assert.ok(prop in schema.title, prop);
    }
    // strictOrder lists only fieldOrder's fields
    assert.deepEqual(Object.keys(fm.formSchema(modelOf('task'), fm.mergedConfigFor('task'))),
      ['title', 'userId', 'dueDate', 'priority', 'recurrence', 'description', 'siteId']);
  });

  it('formSchema hands out copies the controller can change', () => {
    const cfg = fm.mergedConfigFor('site');
    const a = fm.formSchema(modelOf('site'), cfg);
    a.title.readOnly = true;
    delete a.status;
    const b = fm.formSchema(modelOf('site'), cfg);
    assert.equal(b.title.readOnly, false);
    assert.ok(b.status);
  });

  it('marks sub-documents read-only and leaves Maps off the form', () => {
    const rule = fm.formSchema(modelOf('bankRule'), fm.mergedConfigFor('bankRule'));
    assert.equal(rule.conditions.readOnly, true);
    assert.equal(rule.conditions.isSubdoc, true);
    const user = fm.formSchema(modelOf('user'), fm.mergedConfigFor('user'));
    assert.ok(!Object.keys(user).some((k) => k.startsWith('customPermissions')));
  });
});

describe('writableFields: rules for every model', () => {
  it('never lets a system field be written, on any model, create or update', async () => {
    for (const ns of ['REST', 'INTERNAL']) {
      for (const name of Object.keys(mdb[ns])) {
        if (typeof mdb[ns][name]?.find !== 'function') continue;
        for (const op of ['create', 'update']) {
          const cfg = { ...fm.mergedConfigFor(name), deny: [] };
          const { fields } = await check(name, { op, config: cfg });
          for (const sys of fm.SYSTEM_FIELDS) assert.ok(!fields.includes(sys), `${name} ${op} ${sys}`);
          for (const f of fields) {
            assert.ok(!(cfg.readOnly || []).some((p) => f === p || f.startsWith(`${p}.`)), `${name} ${op} readOnly ${f}`);
            assert.ok(!(cfg.hideFields || []).includes(f), `${name} ${op} hidden ${f}`);
            assert.ok(!(cfg.bodyDeny || []).some((p) => f === p || f.startsWith(`${p}.`)), `${name} ${op} bodyDeny ${f}`);
          }
        }
      }
    }
  });

  it('every editable field on a generic form is writable (nothing visible stops saving)', async () => {
    // (employee's holiday policy was shown but silently dropped on save from
    // 6.95.1, because the list config hides its parent group)
    for (const name of ['site', 'employee', 'vehicle', 'assignment', 'task', 'customer', 'holiday', 'trainingRecord', 'holidayRequest', 'absenceRecord']) {
      const cfg = fm.mergedConfigFor(name);
      const { allowed, fields } = await check(name, { config: cfg });
      if (!allowed) continue; // e.g. customer: synced from KashFlow, writes denied
      const editable = Object.entries(fm.formSchema(modelOf(name), cfg)).filter(([, f]) => !f.readOnly).map(([k]) => k);
      for (const k of editable) assert.ok(fields.includes(k), `${name}.${k} is on the form but not writable`);
    }
  });

  it('user: lockout counters, tokens, job roles and custom permissions are not writable', async () => {
    const { fields, locked } = await check('user');
    for (const f of ['loginAttempts', 'lockedUntil', 'password', 'totpSecret', 'notificationToken', 'roles', 'canSeeValues']) {
      assert.ok(!fields.includes(f), f);
    }
    assert.ok(!fields.some((f) => f.startsWith('customPermissions')));
    assert.equal(locked.loginAttempts, 'readOnly');
    assert.equal(locked.password, 'hidden');
    assert.ok(fields.includes('email') && fields.includes('role'));
  });

  it('user create obeys bodyDeny too (it used to apply on update only)', async () => {
    const { fields } = await check('user', { op: 'create' });
    assert.ok(!fields.includes('roles'));
    assert.ok(!fields.some((f) => f.startsWith('customPermissions')));
  });

  it('site: hidden CDM and emergency sections are locked as a whole', async () => {
    const { fields, locked } = await check('site');
    assert.ok(!fields.some((f) => f === 'cdm' || f.startsWith('cdm.') || f.startsWith('emergency')));
    assert.equal(locked.cdm, 'hidden');
    assert.ok(fields.includes('quoteId'), 'the quote can be saved');
  });

  it('sub-documents are never written through a generic form (security)', async () => {
    for (const [model, f] of [['bankRule', 'conditions'], ['bankRule', 'action'],
      ['gdprRequest', 'evidenceLog'], ['jobRegister', 'quotes'], ['bankMatch', 'bankLines'], ['toolboxTalkRecord', 'attendees']]) {
      const { fields, locked } = await check(model);
      assert.ok(!fields.includes(f), `${model}.${f}`);
      assert.equal(locked[f], 'subdoc', `${model}.${f}`);
    }
    // Job roles are saved only by the job-role editor: no generic write at all.
    const { fields } = await check('jobRoleConfig');
    assert.deepEqual(fields, []);
  });

  it('employee: rate provenance is read-only; nested payroll fields stay writable', async () => {
    const { fields } = await check('employee');
    assert.ok(!fields.includes('payroll.rateSource'));
    assert.ok(!fields.includes('payroll.ratesSyncedAt'));
    assert.ok(fields.some((f) => f.startsWith('payroll.')));
  });

  it('task: who completed it and where it came from are code-only', async () => {
    const { fields } = await check('task', { op: 'create' });
    for (const f of ['source', 'completed', 'completedAt', 'completedBy', 'systemKey']) assert.ok(!fields.includes(f), f);
    assert.ok(fields.includes('title') && fields.includes('userId'));
  });

  it('vehicle and attendance keep their app-computed fields locked', async () => {
    assert.ok(!(await check('vehicle')).fields.includes('lastMileageUpdate'));
    const att = await check('attendance');
    for (const f of ['jobRegisterId', 'approvedBy', 'approvedAt']) {
      if (fm.fieldModel(modelOf('attendance'), fm.mergedConfigFor('attendance')).fields[f]) assert.ok(!att.fields.includes(f), f);
    }
  });
});

describe('writableFields: record locks and form hides', () => {
  const base = () => fm.mergedConfigFor('employee');

  it('locks the fields config.recordLocks names for this record, with its note', async () => {
    const config = { ...base(), recordLocks: async (item) => (item.locked ? { fields: ['payroll.hourlyRate', 'name'], note: 'from Staffology' } : {}) };
    const locked = await check('employee', { config, item: { locked: true } });
    assert.ok(!locked.fields.includes('name'));
    assert.equal(locked.locked.name, 'recordLock');
    assert.equal(locked.note, 'from Staffology');
    const open = await check('employee', { config, item: { locked: false } });
    assert.ok(open.fields.includes('name'));
  });

  it('a failing lock check locks nothing (as before)', async () => {
    const config = { ...base(), recordLocks: async () => { throw new Error('down'); } };
    assert.ok((await check('employee', { config, item: {} })).fields.includes('name'));
  });

  it('record locks apply to updates only', async () => {
    const config = { ...base(), recordLocks: async () => ({ fields: ['name'] }) };
    assert.ok((await check('employee', { config, op: 'create', item: {} })).fields.includes('name'));
  });

  it('holidayRequest: an employee creating their own request cannot set who it is for or its status', async () => {
    const req = { user: EMPLOYEE, path: '/holidayrequest' };
    const own = await check('holidayRequest', { op: 'create', user: EMPLOYEE, req });
    for (const f of ['employeeId', 'status', 'reviewNotes']) assert.ok(!own.fields.includes(f), f);
    assert.equal(own.locked.status, 'formHide');
    const admin = await check('holidayRequest', { op: 'create', user: ADMIN, req: { user: ADMIN, path: '/holidayrequest' } });
    assert.ok(admin.fields.includes('employeeId') && admin.fields.includes('status'));
    // reviewer fields stay locked for everyone
    assert.ok(!admin.fields.includes('reviewedBy'));
  });
});

describe('writableFields: sections', () => {
  it('with no section, every writable field is in play', async () => {
    const all = await check('site');
    assert.ok(all.fields.includes('title') && all.fields.includes('siteManagers'));
  });

  it('a section narrows to its keys', async () => {
    const { fields, locked } = await check('site', { section: ['startDate', 'endDate'] });
    assert.deepEqual(fields.sort(), ['endDate', 'startDate']);
    assert.equal(locked.title, 'section');
  });

  it('a section key covers the fields under it', async () => {
    const { fields } = await check('employee', { section: ['payroll'] });
    assert.ok(fields.length > 0);
    assert.ok(fields.every((f) => f.startsWith('payroll.')));
    assert.ok(!fields.includes('payroll.rateSource'), 'a section never unlocks a locked field');
  });

  it('a section cannot open a system, hidden or locked field', async () => {
    const { fields } = await check('site', { section: ['uuid', 'cdm', 'createdAt', 'title'] });
    assert.deepEqual(fields, ['title']);
  });

  it('clearWhenBlank only names fields the save may write', async () => {
    const all = await check('site');
    assert.deepEqual(Object.keys(all.clearWhenBlank).sort(), Object.keys(crudConfig.site.clearWhenBlank).sort());
    const dates = await check('site', { section: ['startDate', 'endDate'] });
    assert.deepEqual(dates.clearWhenBlank, { startDate: null, endDate: null });
    const locked = await check('site', { config: { ...fm.mergedConfigFor('site'), readOnly: ['notes'] } });
    assert.ok(!('notes' in locked.clearWhenBlank));
  });
});

describe('writableFields: access', () => {
  it('nothing is writable without a user, a model, or when the operation is turned off', async () => {
    const noUser = await wc.writableFields({ user: null, model: 'site', context: { Model: modelOf('site'), canUse: allow } });
    assert.equal(noUser.allowed, false);
    assert.deepEqual(noUser.fields, []);
    const noModel = await wc.writableFields({ user: ADMIN, model: 'nope', context: { canUse: allow } });
    assert.equal(noModel.allowed, false);
    for (const m of ['session', 'meta']) {
      const r = await wc.writableFields({ user: ADMIN, model: m, context: { Model: modelOf(m), canUse: allow } });
      assert.equal(r.allowed, false, m);
    }
  });

  it('runs the model route guards: config middleware, RBAC matrix, custom permissions', async () => {
    const real = (user, model, op = 'update') => wc.writableFields({
      user, model, context: { op, Model: modelOf(model), path: `/${model.toLowerCase()}` },
    });
    assert.equal((await real(ADMIN, 'site')).allowed, true);
    assert.equal((await real(EMPLOYEE, 'site')).allowed, false);
    // attendance create is open to employees; update is admin only
    assert.equal((await real(EMPLOYEE, 'attendance', 'create')).allowed, true);
    assert.equal((await real(EMPLOYEE, 'attendance', 'update')).allowed, false);
    // no config guard: the RBAC matrix decides
    assert.equal((await real(ADMIN, 'payrollRun')).allowed, true);
    assert.equal((await real(ACCOUNTANT, 'payrollRun')).allowed, false);
    // a custom route grant opens the route, as the route guard does
    const granted = { role: 'employee', roles: [], customPermissions: { routes: ['/site'] } };
    const viaGrant = await wc.writableFields({ user: granted, model: 'site', context: { Model: modelOf('site'), path: '/site' } });
    const rbac = (await imp('mongoose/config/rolePermissionsConfig.js')).default;
    assert.equal(viaGrant.allowed, rbac.matchRoutePattern('/site') === '/site');
  });

  it('an own-only grant cannot write through the generic handlers', async () => {
    let asked = null;
    const r = await check('site', { canUse: (u, m, op, p) => { asked = { m, op, p }; return false; } });
    assert.equal(r.allowed, false);
    assert.deepEqual(asked, { m: 'site', op: 'update', p: '/' });
  });
});

describe('filterBody', () => {
  it('keeps writable paths, nested or flat, and reports the rest', () => {
    const { body, dropped } = wc.filterBody({
      title: 'Kept', uuid: 'x', _csrf: 't',
      payroll: { hourlyRate: '12', rateSource: 'manual' },
      'payroll.rateSource': 'manual',
      'payroll.dayRate': '90',
      made: { up: 'field' },
    }, ['title', 'payroll.hourlyRate', 'payroll.dayRate']);
    assert.deepEqual(body, { title: 'Kept', payroll: { hourlyRate: '12' }, 'payroll.dayRate': '90' });
    assert.deepEqual(dropped.sort(), ['_csrf', 'made', 'payroll.rateSource', 'payroll.rateSource', 'uuid'].sort());
  });

  it('keeps arrays and whole Mixed values for writable keys', () => {
    const { body } = wc.filterBody({ siteManagers: ['a', 'b'], meta: { any: { thing: 1 } } }, ['siteManagers', 'meta']);
    assert.deepEqual(body, { siteManagers: ['a', 'b'], meta: { any: { thing: 1 } } });
  });

  it('drops a scalar posted over a nested group, and empties', () => {
    assert.deepEqual(wc.filterBody({ payroll: 'oops' }, ['payroll.hourlyRate']).body, {});
    assert.deepEqual(wc.filterBody({ payroll: { rateSource: 'x' } }, ['payroll.hourlyRate']).body, {});
    assert.deepEqual(wc.filterBody(null, ['a']).body, {});
  });
});

describe('changedFields', () => {
  it('names the writable fields whose value changed', () => {
    const id = new mongoose.Types.ObjectId();
    const prev = { title: 'A', startDate: new Date('2026-01-01'), siteManagers: [id], notes: '', payroll: { dayRate: 90 } };
    const next = { title: 'B', startDate: new Date('2026-01-01'), siteManagers: [new mongoose.Types.ObjectId(id.toHexString())], notes: null, payroll: { dayRate: 95 } };
    assert.deepEqual(wc.changedFields(prev, next, ['title', 'startDate', 'siteManagers', 'notes', 'payroll.dayRate']), ['title', 'payroll.dayRate']);
  });

  it('reads documents through get()', () => {
    const doc = { get: (k) => ({ title: 'B' })[k], toObject: () => ({}) };
    assert.deepEqual(wc.changedFields({ title: 'A' }, doc, ['title']), ['title']);
  });
});

describe('generic handlers go through the write check', () => {
  // A stand-in model with a real schema and in-memory storage, registered as an
  // INTERNAL model with its own config, so the real create and update handlers
  // run end to end.
  const store = [];
  let hookCalls = [];
  let Probe;
  const NAME = 'writeCheckProbe';

  before(async () => {
    const schema = new mongoose.Schema({
      uuid: String,
      title: String,
      status: { type: String, enum: ['open', 'closed'] },
      secret: String,
      locked: String,
      notes: String,
      done: { type: Boolean, default: false },
      lines: [new mongoose.Schema({ amount: Number })],
      payroll: { rate: Number, source: String },
    }, { timestamps: true });
    const Real = mongoose.createConnection().model(NAME, schema);
    const q = (v) => ({ lean: async () => (v ? JSON.parse(JSON.stringify(v)) : null), select() { return this; }, setOptions() { return this; } });
    Probe = {
      schema: Real.schema,
      find: () => ({ select: () => ({ lean: async () => [] }) }),
      findOne: (f) => q(store.find((d) => d.uuid === f.uuid)),
      async findOneAndUpdate(f, update) {
        const d = store.find((x) => x.uuid === f.uuid);
        if (!d) return null;
        for (const [k, v] of Object.entries(update)) {
          if (v && typeof v === 'object' && !Array.isArray(v)) d[k] = { ...(d[k] || {}), ...v };
          else d[k] = v;
        }
        return { ...d, get: (k) => k.split('.').reduce((o, p) => (o != null ? o[p] : undefined), d), toObject: () => ({ ...d }) };
      },
    };
    function ProbeCtor(data) { Object.assign(this, data); }
    ProbeCtor.prototype.validate = async function () {};
    ProbeCtor.prototype.save = async function () { store.push({ ...this, uuid: 'new' }); return this; };
    Object.assign(ProbeCtor, Probe);
    crudConfig[NAME] = {
      readOnly: ['locked'],
      hideFields: ['secret'],
      bodyDeny: ['status'],
      clearWhenBlank: { notes: '' },
      afterUpdate: async (doc, req, extra) => { hookCalls.push(extra); },
      middleware: { create: ['ensureRole:admin'], update: ['ensureRole:admin'] },
    };
    mdb.INTERNAL[NAME] = ProbeCtor;
    crud = await imp('mongoose/controllers/CRUDController.js');
    crud.registerModelHandlers();
  });

  const run = (handler, req) => new Promise((resolve, reject) => {
    const res = {
      statusCode: 200,
      status(c) { this.statusCode = c; return this; },
      render(view, locals) { resolve({ status: this.statusCode, view, locals }); },
      redirect(to) { resolve({ status: 302, to }); },
    };
    req.flash = () => {};
    Promise.resolve(handler(req, res, (err) => (err ? reject(err) : resolve({ next: true })))).catch(reject);
  });

  it('update writes only writable fields and tells afterUpdate what changed', async () => {
    store.length = 0;
    hookCalls = [];
    store.push({ uuid: '11111111-1111-4111-8111-111111111111', title: 'Old', status: 'open', secret: 's', locked: 'l', notes: 'n', lines: [], payroll: { rate: 1, source: 'x' } });
    const out = await run(crud.default.updateWriteCheckProbe, {
      method: 'POST', path: '/writecheckprobe/11111111-1111-4111-8111-111111111111', user: ADMIN,
      params: { uuid: '11111111-1111-4111-8111-111111111111' },
      body: {
        title: 'New', status: 'closed', secret: 'hack', locked: 'hack', uuid: 'hack',
        createdAt: '2000-01-01', lines: [{ amount: 999 }], madeUp: 'x', payroll: { rate: '2' },
      },
    });
    assert.equal(out.status, 302);
    const d = store[0];
    assert.equal(d.title, 'New');
    assert.equal(d.status, 'open', 'bodyDeny');
    assert.equal(d.secret, 's', 'hidden');
    assert.equal(d.locked, 'l', 'readOnly');
    assert.equal(d.uuid, '11111111-1111-4111-8111-111111111111', 'system');
    assert.deepEqual(d.lines, [], 'sub-documents');
    assert.ok(!('madeUp' in d), 'not on the model');
    assert.equal(d.notes, '', 'clearWhenBlank: absent clears');
    assert.equal(String(d.payroll.rate), '2');
    assert.equal(hookCalls.length, 1);
    assert.equal(hookCalls[0].previous.title, 'Old');
    assert.deepEqual(hookCalls[0].changed.sort(), ['notes', 'payroll.rate', 'title']);
  });

  it('a ticked yes/no box saves yes, and an unticked one saves no', async () => {
    const uuid = '22222222-2222-4222-8222-222222222222';
    const post = (done) => run(crud.default.updateWriteCheckProbe, {
      method: 'POST', path: `/writecheckprobe/${uuid}`, user: ADMIN, params: { uuid }, body: { title: 'T', done },
    });
    store.length = 0;
    store.push({ uuid, title: 'T', done: false, lines: [], payroll: {} });
    // The form sends a hidden "false", then "true" when the box is ticked.
    assert.equal((await post(['false', 'true'])).status, 302);
    assert.equal(String(store[0].done), 'true');
    assert.equal((await post('false')).status, 302);
    assert.equal(String(store[0].done), 'false');
  });

  it('update of a missing record is a 404, not a silent success', async () => {
    store.length = 0;
    const out = await run(crud.default.updateWriteCheckProbe, {
      method: 'POST', path: '/x', user: ADMIN, params: { uuid: '22222222-2222-4222-8222-222222222222' }, body: { title: 'x' },
    });
    assert.equal(out.status, 404);
  });

  it('update refuses a user the guards refuse', async () => {
    store.length = 0;
    store.push({ uuid: '33333333-3333-4333-8333-333333333333', title: 'Old' });
    const out = await run(crud.default.updateWriteCheckProbe, {
      method: 'POST', path: '/x', user: EMPLOYEE, params: { uuid: '33333333-3333-4333-8333-333333333333' }, body: { title: 'x' },
    });
    assert.equal(out.status, 403);
    assert.equal(store[0].title, 'Old');
  });

  it('create writes only writable fields', async () => {
    store.length = 0;
    const out = await run(crud.default.createWriteCheckProbe, {
      method: 'POST', path: '/writecheckprobe', user: ADMIN, query: {},
      body: { title: 'Made', status: 'closed', secret: 'hack', locked: 'hack', lines: [{ amount: 1 }], madeUp: 'x' },
    });
    assert.equal(out.status, 302);
    const d = store[0];
    assert.equal(d.title, 'Made');
    for (const f of ['status', 'secret', 'locked', 'lines', 'madeUp']) assert.ok(d[f] === undefined, f);
  });
});
