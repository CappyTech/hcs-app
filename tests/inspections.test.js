import { describe, it, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import ejs from 'ejs';
import sharp from 'sharp';
import { INSPECTION_TYPES } from '../mongoose/config/inspectionTypesConfig.js';
import { dueState, parseInspection, failTask, record, normalisePhoto, londonToday } from '../mongoose/services/inspectionService.js';
import { assessSite, digestLines } from '../mongoose/services/siteDayService.js';
import taskService from '../mongoose/services/taskService.js';
import rbac from '../mongoose/config/rolePermissionsConfig.js';
import accessGroups from '../mongoose/config/accessGroupsConfig.js';
import { modulesForPath } from '../services/moduleService.js';
import routes from '../mongoose/routes/inspectionRoutes.js';
import inspectionModel from '../mongoose/models/mongoose/INTERNAL/inspection.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const views = path.join(root, 'mongoose/views/tailwindcss/healthSafety');
const oid = () => new mongoose.Types.ObjectId();
const at = (ymd) => new Date(`${ymd}T10:00:00Z`);

describe('inspection types', () => {
  it('each has a label, a frequency, the law and a checklist with its own keys', () => {
    for (const [key, t] of Object.entries(INSPECTION_TYPES)) {
      assert.ok(t.label && t.law, key);
      assert.ok(Number.isInteger(t.everyDays) && t.everyDays >= 1, key);
      const keys = t.checklist.map((c) => c.key);
      assert.ok(keys.length >= 4, key);
      assert.equal(new Set(keys).size, keys.length, key);
    }
    assert.equal(INSPECTION_TYPES.scaffold.everyDays, 7);
    assert.equal(INSPECTION_TYPES.excavation.everyDays, 1);
  });
});

describe('inspections: what is due', () => {
  const today = '2026-12-07';
  const daily = (last, extra = {}) => ({ type: 'excavation', status: 'in-use', lastInspectedAt: last ? at(last) : null, createdAt: at('2026-12-01'), ...extra });
  const weekly = (last, extra = {}) => ({ ...daily(last, extra), type: 'scaffold' });

  it('a daily item is in date the day it passed, and due (never overdue) after', () => {
    assert.deepEqual(dueState(daily('2026-12-07'), today), { state: 'ok', until: '2026-12-08' });
    assert.deepEqual(dueState(daily('2026-12-06'), today), { state: 'due' });
    assert.deepEqual(dueState(daily('2026-12-01'), today), { state: 'due' });
    assert.deepEqual(dueState(daily(null), today), { state: 'due' });
  });

  it('a weekly item lasts 7 days, then is due, then overdue', () => {
    assert.deepEqual(dueState(weekly('2026-12-04'), today), { state: 'ok', until: '2026-12-11' });
    assert.deepEqual(dueState(weekly('2026-11-30'), today), { state: 'due' });
    assert.deepEqual(dueState(weekly('2026-11-29'), today), { state: 'overdue', since: '2026-12-06' });
    assert.deepEqual(dueState(weekly(null), today), { state: 'overdue', since: '2026-12-01' });
    assert.deepEqual(dueState(weekly(null, { createdAt: at(today) }), today), { state: 'due' });
  });

  it('counts London days, not UTC ones', () => {
    // 23:30 UTC on 30 June is 1 July in London.
    const item = daily(null, { lastInspectedAt: new Date('2026-06-30T23:30:00Z') });
    assert.equal(dueState(item, '2026-07-01').state, 'ok');
    assert.equal(londonToday(new Date('2026-06-30T23:30:00Z')), '2026-07-01');
  });

  it('says out of use and off site', () => {
    assert.deepEqual(dueState(daily('2026-12-07', { status: 'out-of-use' }), today), { state: 'out-of-use' });
    assert.deepEqual(dueState(daily(null, { status: 'removed' }), today), { state: 'removed' });
  });
});

describe('inspections: the form', () => {
  it('All OK needs nothing else', () => {
    assert.deepEqual(parseInspection({ result: 'pass' }, 'ladder'), { result: 'pass' });
  });

  it('a fail needs what is wrong, keeps only real checklist lines, and says whether out of use', () => {
    assert.match(parseInspection({ result: 'fail', failed: ['feet'] }, 'ladder').error, /what is wrong/);
    assert.deepEqual(parseInspection({ result: 'fail', failed: ['feet', 'nope'], notes: ' Foot missing ', outOfUse: 'yes' }, 'ladder'),
      { result: 'fail', failed: ['feet'], notes: 'Foot missing', outOfUse: true });
    assert.equal(parseInspection({ result: 'fail', failed: 'feet', notes: 'x' }, 'ladder').outOfUse, false);
    assert.match(parseInspection({}, 'ladder').error, /All OK/);
    assert.match(parseInspection({ result: 'pass' }, 'bogus').error, /Unknown/);
  });

  it('a fail without notes does not save', async () => {
    const M = mongoose.models.inspectionTest || mongoose.model('inspectionTest', inspectionModel.schema);
    await assert.rejects(new M({ itemId: oid(), siteId: oid(), type: 'ladder', inspectedAt: new Date(), result: 'fail' }).validate(), /wrong/);
  });
});

describe('inspections: photos', () => {
  it('re-encodes a photo as a JPEG no wider than 1600 px, and refuses anything else', async () => {
    const png = await sharp({ create: { width: 3000, height: 2000, channels: 3, background: '#888' } }).png().toBuffer();
    const out = await normalisePhoto(png);
    assert.equal(out.mime, 'image/jpeg');
    const meta = await sharp(out.data).metadata();
    assert.equal(meta.format, 'jpeg');
    assert.equal(meta.width, 1600);
    assert.equal(meta.exif, undefined);
    await assert.rejects(normalisePhoto(Buffer.from('not a photo')), /not a photo/);
    assert.equal(await normalisePhoto(null), null);
  });

  it('a JPEG cut short gets the plain message, not the image library message', async () => {
    const jpg = await sharp({ create: { width: 800, height: 600, channels: 3, background: '#4a7' } }).jpeg().toBuffer();
    await assert.rejects(normalisePhoto(jpg.subarray(0, 400)), (err) => /not a photo this app can read/.test(err.message) && !/Vips/i.test(err.message));
  });
});

describe('inspections: recording', () => {
  const mgr = oid();
  const user = { _id: oid(), username: 'sm1', role: 'employee' };
  const site = { _id: oid(), title: 'Site A', siteManagers: [mgr, user._id] };
  let saved; let writes; let tasks; let db;

  beforeEach(() => {
    saved = taskService.ensureSystemTask;
    tasks = [];
    taskService.ensureSystemTask = mock.fn(async (t) => { tasks.push(t); return { created: 1 }; });
    writes = { item: [], inspection: [] };
    function Inspection(doc) { this.doc = { uuid: '33333333-3333-4333-8333-333333333333', _id: oid(), ...doc }; }
    Inspection.prototype.save = async function () { writes.inspection.push(this.doc); return { toObject: () => ({ ...this.doc }), _id: this.doc._id }; };
    Inspection.updateOne = async () => ({ modifiedCount: 1 });
    db = {
      INTERNAL: {
        inspection: Inspection,
        inspectionItem: { updateOne: async (f, u) => { writes.item.push(u.$set); return { modifiedCount: 1 }; } },
        site: { findById: () => ({ select: () => ({ lean: async () => site }) }) },
      },
    };
  });
  afterEach(() => { taskService.ensureSystemTask = saved; });

  const item = { _id: oid(), uuid: 'i1', siteId: site._id, type: 'scaffold', label: 'East elevation', status: 'in-use' };

  it('All OK puts an item that was out of use back in use, and raises no task', async () => {
    const out = await record({ item: { ...item, status: 'out-of-use' }, user, parsed: { result: 'pass' }, db });
    assert.equal(out.result, 'pass');
    assert.equal(writes.item[0].status, 'in-use');
    assert.equal(writes.item[0].lastResult, 'pass');
    assert.equal(tasks.length, 0);
    assert.equal(writes.inspection[0].inspectorName, 'sm1');
  });

  it('a fail takes it out of use, keeps the photo off the result, and tasks the site managers once each', async () => {
    const photo = { data: Buffer.from('x'), mime: 'image/jpeg' };
    const out = await record({ item, user, parsed: { result: 'fail', failed: ['boards'], notes: 'Board split', outOfUse: true }, photo, db });
    assert.equal(writes.item[0].status, 'out-of-use');
    assert.equal(writes.inspection[0].hasPhoto, true);
    assert.equal(out.photo, undefined);
    assert.equal(tasks.length, 1);
    assert.equal(tasks[0].systemKey, `inspection-fail:${out.uuid}`);
    assert.deepEqual(tasks[0].userIds.sort(), [String(mgr), String(user._id)].sort());
    assert.match(tasks[0].title, /^Put right: East elevation failed its scaffold inspection \(Site A\)/);
    assert.match(tasks[0].description, /Boards complete/);
    assert.equal(out.taskSystemKey, tasks[0].systemKey);
  });

  it('a fail left in use stays in use', async () => {
    await record({ item, user, parsed: { result: 'fail', failed: [], notes: 'Tag missing', outOfUse: false }, db });
    assert.equal(writes.item[0].status, 'in-use');
  });

  it('a site with no site manager tasks the inspector', () => {
    const t = failTask(item, { uuid: 'u', failed: [], notes: 'x' }, { title: 'S' }, user);
    assert.deepEqual(t.userIds, [String(user._id)]);
  });
});

describe('inspections on the site day card', () => {
  const site = { _id: oid(), uuid: 'site', title: 'Site A' };
  const planned = [{ key: `e:${oid()}`, name: 'Ann', kind: 'employee' }];
  const items = [
    { uuid: 'a', label: 'East elevation', typeLabel: 'Scaffold', due: { state: 'overdue', since: '2026-12-05' } },
    { uuid: 'b', label: 'Drainage trench', typeLabel: 'Excavation', due: { state: 'due' } },
    { uuid: 'c', label: 'JCB', typeLabel: 'Plant (pre-use)', due: { state: 'out-of-use' } },
    { uuid: 'd', label: 'Stepladder', typeLabel: 'Ladder', due: { state: 'ok', until: '2026-12-08' } },
  ];

  it('counts a missed weekly inspection as a problem when people are on, and lists today\'s and out-of-use ones', () => {
    const card = assessSite({ site, planned, rams: [{ _id: oid(), uuid: 'r', title: 'R', version: 1 }], inspectionItems: items, day: new Date('2026-12-07T00:00:00Z') });
    const overdue = card.due.filter((d) => d.type === 'inspection');
    assert.equal(overdue.length, 1);
    assert.match(overdue[0].text, /^Scaffold inspection overdue since 05\/12\/2026: East elevation/);
    assert.deepEqual(card.inspections.map((i) => i.uuid), ['b', 'c']);
    assert.ok(digestLines(card).some((l) => /Scaffold inspection overdue/.test(l)));
    assert.ok(!digestLines(card).some((l) => /Drainage trench/.test(l)));
  });

  it('says nothing is overdue on a site with nobody planned', () => {
    const card = assessSite({ site, planned: [], inspectionItems: items, day: new Date('2026-12-07T00:00:00Z') });
    assert.equal(card.due.length, 0);
  });
});

describe('inspections: access and pages', () => {
  it('guards every route like the site day card', () => {
    for (const layer of routes.stack) assert.ok(layer.route.stack.length >= 2, layer.route.path);
    assert.deepEqual(rbac.routeAccess['/inspect'], rbac.routeAccess['/site-day']);
    assert.ok(accessGroups.PROJECT_SCOPE_ROUTES.has('/inspect'));
    assert.ok(modulesForPath('/inspect').includes('health-safety'));
    const record = routes.stack.find((l) => l.route.path === '/inspect/:uuid' && l.route.methods.post);
    assert.equal(record.route.stack.length, 4, 'guard, multer, CSRF, handler');
  });

  const site = { _id: oid(), uuid: '11111111-1111-4111-8111-111111111111', title: 'Site A' };
  const it1 = { uuid: '44444444-4444-4444-8444-444444444444', type: 'ladder', label: 'Stepladder', typeLabel: 'Ladder or stepladder', due: { state: 'due' } };

  it('renders All OK, the fail form with a photo, and the add form', async () => {
    const html = await ejs.renderFile(path.join(views, 'inspections.ejs'), {
      title: 't', csrfToken: 'c', sites: [{ ...site, items: [it1] }], allSites: [site], only: null, sitesOnly: true, types: INSPECTION_TYPES, photoMb: 12,
    });
    assert.match(html, new RegExp(`action="/inspect/${it1.uuid}" enctype="multipart/form-data"`));
    assert.match(html, /name="result" value="pass"/);
    assert.match(html, /name="failed" value="feet"/);
    assert.match(html, /type="file" name="photo" accept="image\/\*" capture="environment"/);
    assert.match(html, /name="outOfUse" value="yes" checked/);
    assert.match(html, /action="\/inspect\/items"/);
    assert.match(html, /Due today/);
  });

  it('renders the history with the photo and who inspected', async () => {
    const html = await ejs.renderFile(path.join(views, 'inspectionItem.ejs'), {
      title: 't', item: { ...it1, due: { state: 'out-of-use' } }, type: INSPECTION_TYPES.ladder, site,
      history: [{ uuid: 'h1', result: 'fail', inspectedAt: new Date(), inspectorName: 'sm1', inspectorRole: 'Site Manager', failed: ['feet'], notes: 'Foot gone', takenOutOfUse: true, hasPhoto: true }],
    });
    assert.match(html, /Failed, taken out of use/);
    assert.match(html, /By sm1 \(Site Manager\)/);
    assert.match(html, /Feet present and in good condition/);
    assert.match(html, /src="\/inspect\/photo\/h1"/);
  });
});
