/**
 * The record page (recordPageService + partials/record/page.ejs): every record
 * drawn from its config. Covers the header and next step, section defaults and
 * empty states, related tables, the timeline, and the migrated pages
 * (generic, employee, vehicle, assignment, site).
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import mongoose from 'mongoose';

process.env.ENCRYPTION_KEY ||= 'test-key';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const imp = (p) => import(pathToFileURL(path.join(root, p)).href);
const oid = () => new mongoose.Types.ObjectId();

let h; let svc; let mdb;
before(async () => {
  h = await imp('tests/helpers/recordPage.js');
  ({ mdb } = await h.loadModels());
  svc = await imp('mongoose/services/recordPageService.js');
});

const render = (...a) => h.renderRecordPage(...a);

describe('record page: helpers', () => {
  it('names the record from page.title, then the usual name fields', () => {
    assert.equal(svc.titleOf({ title: 'A' }, { page: { title: 'title' } }), 'A');
    assert.equal(svc.titleOf({ x: 1 }, { page: { title: (i) => `X${i.x}` } }), 'X1');
    assert.equal(svc.titleOf({ name: 'N', title: 'T' }, {}), 'N');
    assert.equal(svc.titleOf({ Number: 12 }, {}), '#12');
    assert.equal(svc.titleOf({}, {}, {}, 'Record'), 'Record');
  });

  it('finds the next status step, and none at the end or off the flow', () => {
    const flow = { steps: ['Planned', 'In Progress', 'Completed'], labels: { 'In Progress': 'Start work' } };
    assert.deepEqual(svc.nextStatusStep(flow, 'Planned'), { value: 'In Progress', label: 'Start work' });
    assert.deepEqual(svc.nextStatusStep(flow, 'In Progress'), { value: 'Completed', label: 'Mark completed' });
    assert.deepEqual(svc.nextStatusStep(flow, ''), { value: 'In Progress', label: 'Start work' }, 'blank = first step');
    assert.equal(svc.nextStatusStep(flow, 'Completed'), null);
    assert.equal(svc.nextStatusStep(flow, 'Cancelled'), null);
    assert.equal(svc.nextStatusStep(null, 'Planned'), null);
  });

  it('writes field labels into sentences without breaking initials', () => {
    assert.equal(svc.inSentence('Site Managers'), 'site managers');
    assert.equal(svc.inSentence('MOT Expiry'), 'MOT Expiry');
  });

  it('says when in words: time today, weekday this week, date otherwise', () => {
    const now = new Date('2026-12-10T15:00:00Z');
    assert.match(svc.whenText(new Date('2026-12-10T09:30:00Z'), now), /^\d\d:\d\d$/);
    assert.equal(svc.whenText(new Date('2026-12-08T09:30:00Z'), now), 'Tue');
    assert.equal(svc.whenText(new Date('2026-11-02T09:30:00Z'), now), '2 Nov');
    assert.equal(svc.whenText(new Date('2025-11-02T09:30:00Z'), now), '2 Nov 2025');
  });
});

describe('record page: timeline', () => {
  const fields = {
    title: { key: 'title', label: 'Title' },
    status: { key: 'status', label: 'Status' },
    siteManagers: { key: 'siteManagers', label: 'Site Managers' },
    startDate: { key: 'startDate', label: 'Start Date' },
    endDate: { key: 'endDate', label: 'End Date' },
    notes: { key: 'notes', label: 'Notes' },
    secret: { key: 'secret', label: 'Secret', hidden: true },
    updatedAt: { key: 'updatedAt', label: 'Updated', system: true },
  };
  const sections = [{ key: 'details', label: 'Details', fields: ['title', 'startDate', 'endDate', 'notes'] }];
  const at = new Date('2026-12-08T10:00:00Z');
  const now = new Date('2026-12-10T10:00:00Z');
  const line = (changes, extra = {}) => svc.describeEntry({ op: 'update', at, actorName: 'Sam', actor: oid(), changes, ...extra }, { fields, statusField: 'status', sections, now });

  it('names who changed which fields, and when', () => {
    assert.deepEqual(line({ siteManagers: { from: [], to: ['x'] } }), { at, when: 'Tue', who: 'Sam', text: 'changed site managers' });
  });

  it('says the new status, which the page already shows', () => {
    assert.equal(line({ status: { from: 'Planned', to: 'In Progress' } }).text, 'set status to In Progress');
  });

  it('reads a save of most of a section as that section', () => {
    assert.equal(line({ title: { from: 'a', to: 'b' }, startDate: { to: at }, endDate: { to: at } }).text, 'changed details');
  });

  it('never names hidden or system fields, nor shows values', () => {
    assert.equal(line({ secret: { from: 'a', to: 'b' }, updatedAt: { to: at } }), null);
    const l = line({ secret: { from: 'a', to: 'b' }, notes: { from: 'old words', to: 'new words' } });
    assert.equal(l.text, 'changed notes');
    assert.doesNotMatch(JSON.stringify(l), /words|Secret/);
  });

  it('lists at most three fields', () => {
    const l = svc.describeEntry({ op: 'update', at, actorName: 'Sam', changes: { title: { to: 'a' }, status: { to: 'b' }, siteManagers: { to: ['c'] }, notes: { to: 'd' } } }, { fields, statusField: 'status', sections: [], now });
    assert.equal(l.text, 'changed title, status, site managers and 1 more');
  });

  it('names the parts of a group that changed, and skips blanks a save filled in', () => {
    const f = { ...fields, 'address.town': { key: 'address.town', label: 'Address.Town' }, 'address.line1': { key: 'address.line1', label: 'Address.Line1' },
      'probation.endDate': { key: 'probation.endDate', label: 'Probation ends' }, dateOfBirth: { key: 'dateOfBirth', label: 'Date Of Birth' } };
    const l = svc.describeEntry({ op: 'update', at, actorName: 'Sam', changes: {
      address: { from: {}, to: { line1: null, town: 'Newtown' } },
      probation: { from: { outcome: 'passed' }, to: { endDate: null, outcome: 'passed' } },
      dateOfBirth: { to: null },
    } }, { fields: f, sections: [], now });
    assert.equal(l.text, 'changed address town');
    assert.equal(svc.describeEntry({ op: 'update', at, actorName: 'Sam', changes: { probation: { from: {}, to: { endDate: null } } } }, { fields: f, now }), null);
  });

  it('says added and deleted, and "The system" when nobody did it', () => {
    assert.equal(svc.describeEntry({ op: 'create', at }, { now }).text, 'added it');
    assert.equal(svc.describeEntry({ op: 'create', at }, { now }).who, 'The system');
    assert.equal(svc.describeEntry({ op: 'delete', at, actorName: 'Sam' }, { now }).text, 'deleted it');
  });

  it('reads the audit trail for this record only, newest first, and draws it', async () => {
    const id = oid();
    let asked = null;
    const saved = mdb.INTERNAL.auditLog;
    mdb.INTERNAL.auditLog = {
      db: { readyState: 1 },
      find: (q) => { asked = q; return h.chain([
        { op: 'update', at: new Date(), actorName: 'Sam', changes: { siteManagers: { from: [], to: [] } } },
        { op: 'create', at: new Date(Date.now() - 864e5 * 30), actorName: 'Alex' },
      ]); },
    };
    try {
      const { html, recordPage } = await render('site', { _id: id, uuid: 's1', title: 'Yard', status: 'Planned' },
        { locals: { assignments: [], siteManagers: [], safety: null } });
      assert.equal(asked.collectionName, 'site');
      assert.equal(String(asked.docId), String(id));
      assert.equal(recordPage.timeline.entries.length, 2);
      assert.match(html, /<span class="font-medium">Sam<\/span> changed site managers/);
      assert.match(html, /<span class="font-medium">Alex<\/span> added it/);
      assert.match(html, /href="\/audit\?collection=site&amp;q=s1"/, 'admins get the full history');
    } finally { mdb.INTERNAL.auditLog = saved; }
  });

  it('draws no history without a live connection, and on models that turn it off', async () => {
    const out = await svc.timelineFor({ model: 'site', config: {}, item: { _id: oid() } });
    assert.deepEqual(out, { entries: [], more: false });
    const off = await svc.timelineFor({ model: 'site', config: { page: { timeline: false } }, item: { _id: oid() } });
    assert.deepEqual(off.entries, []);
  });
});

describe('record page: generic models (no page of their own)', () => {
  it('gets one Details section with every field, edited in a modal, and no Update button', async () => {
    const { html, recordPage } = await render('location', { _id: oid(), uuid: 'c1', name: 'Wales day' });
    assert.deepEqual(recordPage.cards.filter((c) => c.kind === 'section').map((c) => c.key), ['details']);
    assert.match(html, /<h1[^>]*>Wales day<\/h1>/);
    assert.match(html, /data-section-card="details"/);
    assert.match(html, /data-section-edit="details"/);
    assert.doesNotMatch(html, />\s*Update\s*</, 'the section covers every field');
    assert.match(html, /href="\/locations\/c1\/edit" id="record-full-edit"/, 'the full form stays as a fallback link');
    assert.match(html, /data-section-card="_header"/);
  });

  it('does not clip a menu that drops below the header card', async () => {
    // The header's menus (Record on an employee) open below the card: an
    // overflow-hidden card cut them off after the first item.
    const { html } = await render('location', { _id: oid(), uuid: 'c1', name: 'Wales day' });
    const card = html.match(/<div id="record-header"[^>]*>/)[0];
    assert.doesNotMatch(card, /overflow-hidden/);
    assert.doesNotMatch(html, /h-1\.5 rounded-t-2xl/, 'the header is the page header now, with no colour bar');
  });

  it('keeps the Update button when the sections leave fields out', async () => {
    const config = { sections: [{ key: 'one', label: 'One', fields: ['name'] }] };
    const { html, recordPage } = await render('location', { _id: oid(), uuid: 'c1', name: 'Wales day' }, { config });
    assert.equal(recordPage.header.fullEdit.prominent, true);
    assert.match(html, /href="\/locations\/c1\/edit"[^>]*>[\s\S]*?Update/);
    assert.doesNotMatch(html, /id="record-full-edit"/);
  });

  it('turns an empty section into an action, and lists what is not filled in', async () => {
    const { html } = await render('location', { _id: oid(), uuid: 'l1' });
    assert.match(html, /data-section-empty/);
    assert.match(html, /Nothing filled in yet\./);
    assert.match(html, /Fill in details/);
    const part = await render('location', { _id: oid(), uuid: 'l2', name: 'Depot' });
    assert.match(part.html, /data-section-blank/);
    assert.match(part.html, /Not filled in:/);
  });

  it('offers Archive (or Restore) in place of Delete where the record is archived, not deleted', async () => {
    const item = { _id: oid(), uuid: 'l1', name: 'A place' };
    const archive = { archivable: true, archived: false, canArchive: true, archiveUrl: '/locations/l1/archive' };
    const { html } = await render('location', item, { archive });
    assert.match(html, /<form method="POST" action="\/locations\/l1\/archive"[^>]*data-archive-form/);
    assert.doesNotMatch(html, /href="[^"]*\/delete"/);
    const restored = await render('location', item, { archive: { archivable: true, archived: true, canRestore: true, restoreUrl: '/locations/l1/restore' } });
    assert.match(restored.html, /action="\/locations\/l1\/restore"/);
  });

  it('shows no Edit, Delete or fallback to someone who can only read', async () => {
    const { html } = await render('location', { _id: oid(), uuid: 'c1', name: 'Wales day' },
      { user: { role: 'employee' }, canEdit: false, canUpdate: false, canDelete: false });
    assert.doesNotMatch(html, /data-section-edit/);
    assert.doesNotMatch(html, /\/delete/);
    assert.doesNotMatch(html, /record-full-edit/);
    assert.match(html, /Wales day/);
  });
});

describe('record page: site', () => {
  const site = (extra = {}) => ({ _id: oid(), uuid: 'c-uuid', title: 'A site', status: 'Planned', location: 'Somewhere', ...extra });
  const locals = (extra = {}) => ({ assignments: [], siteManagers: [], safety: null, cdm: null, emergency: null, ...extra });

  it('has the name, status, address and the next step in the header', async () => {
    const { html, recordPage } = await render('site', site(), { locals: locals() });
    assert.match(html, /<h1[^>]*>A site<\/h1>/);
    assert.match(html, /data-record-status/);
    assert.match(html, /Somewhere/);
    assert.equal(recordPage.header.next.value, 'In Progress');
    assert.match(html, /data-section-quick="details"[^>]*>|action="\/site\/c-uuid\/section\/details"/);
    assert.match(html, /name="status" value="In Progress"/);
    assert.match(html, /name="_version"/);
    assert.match(html, /Start work/);
  });

  it('offers no next step to someone who can\'t change the status, or on a finished site', async () => {
    const ro = await render('site', site(), { canEdit: false, locals: locals() });
    assert.equal(ro.recordPage.header.next, null);
    const done = await render('site', site({ status: 'Completed' }), { locals: locals() });
    assert.equal(done.recordPage.header.next, null);
  });

  it('draws each card with its own Edit, and the name-a-manager button', async () => {
    const { html } = await render('site', site(), { locals: locals() });
    for (const k of ['details', 'links', 'managers']) assert.match(html, new RegExp(`data-section-card="${k}"`));
    assert.match(html, /data-section-edit="details"/);
    assert.match(html, /id="site-name-manager"[^>]*data-section-edit="managers"|data-section-edit="managers"[^>]*id="site-name-manager"/);
    assert.match(html, /Link a record/, 'empty linked records is an action');
    assert.doesNotMatch(html, />\s*Update\s*</);
  });

  it('lists the assignments with New for people who can change the site', async () => {
    const a = [{ uuid: 'a1', title: 'Week one', weekStart: new Date(), status: 'Planned', empCount: 2, subCount: 1 }];
    const { html } = await render('site', site(), { locals: locals({ assignments: a }) });
    assert.match(html, /href="\/assignments\/new\?siteId=c-uuid" id="site-new-assignment"/);
    assert.match(html, /href="\/assignments\/a1"[^>]*>Week one/);
    const ro = await render('site', site(), { canEdit: false, canUpdate: false, locals: locals({ assignments: a }) });
    assert.doesNotMatch(ro.html, /site-new-assignment/);
  });

  it('keeps the CDM, emergency and Health & Safety cards', async () => {
    const { html } = await render('site', site(), { locals: locals({
      cdm: { started: false, canEdit: true, documents: [], missing: [], warnings: [] },
      emergency: { started: false, canEdit: true, missing: [] },
      safety: { inductions: { total: 1, unsigned: 0, due: 0 }, rams: null, briefings: null },
    }) });
    assert.match(html, /id="site-cdm"/);
    assert.match(html, /Answer the questions/);
    assert.match(html, /id="site-emergency"/);
    assert.match(html, /id="site-safety"/);
    assert.match(html, /href="\/inductions\?f_siteId=c-uuid"/);
  });
});

describe('record page: employee', () => {
  const emp = (extra = {}) => ({
    _id: oid(), uuid: 'e1', name: 'Test Person', status: 'active', type: 'full-time', overhead: true, ir35: true,
    position: 'Operative', email: 'person@example.test', phoneNumber: '0100', createdAt: new Date(),
    hourlyRate: mongoose.Types.Decimal128.fromString('12.50'), ...extra,
  });
  const locals = (extra = {}) => ({ relatedVehicles: [], relatedHolidayRequests: [], relatedHolidayEntitlements: [], hrCard: { open: [], history: [], menu: [] }, employeePolicies: null, ...extra });

  it('has the name, status, badges and contact line in the header, and Attendance', async () => {
    const { html } = await render('employee', emp(), { locals: locals() });
    assert.match(html, /<h1[^>]*>Test Person<\/h1>/);
    assert.match(html, />Full time</);
    assert.match(html, />Overhead</);
    assert.match(html, />IR35</);
    assert.match(html, /href="mailto:person@example.test"/);
    assert.match(html, /href="\/attendance\/person\/employee\/e1"/);
  });

  it('draws the sections as cards, rates as money, and hides payroll from people who can\'t edit it', async () => {
    const { html, recordPage } = await render('employee', emp(), { locals: locals() });
    const keys = recordPage.cards.map((c) => c.key);
    for (const k of ['details', 'personal', 'contract', 'rates', 'payroll']) assert.ok(keys.includes(k), k);
    assert.match(html, /£12\.50/);
    assert.doesNotMatch(html, />\s*Update\s*</, 'sections cover every field');
    const ro = await render('employee', emp(), { user: { role: 'employee' }, canEdit: false, canUpdate: false, canDelete: false, locals: locals() });
    assert.ok(!ro.recordPage.cards.some((c) => c.key === 'payroll'));
    assert.doesNotMatch(ro.html, /data-section-card="payroll"/);
  });

  it('labels nested fields by their own name, and a holiday entitlement as a count', async () => {
    const { html } = await render('employee', emp({
      holidayPolicy: { entitlementType: 'days', entitlementValue: 28 },
      contract: { termsType: 'permanent' }, probation: { endDate: new Date() },
    }), { locals: locals() });
    assert.doesNotMatch(html, /Holiday Policy\.|Contract\.|Probation\./);
    assert.match(html, />\s*Entitlement Value\s*</);
    assert.match(html, />\s*Contract Terms Type\s*</);
    assert.match(html, />\s*Probation ends\s*</, 'a label set in config is kept');
    assert.doesNotMatch(html, /£28/);
  });

  it('says where Staffology rates come from', async () => {
    const { html } = await render('employee', emp({ payroll: { rateSource: 'staffology' } }), { locals: locals() });
    assert.match(html, /From Staffology/);
  });

  it('keeps vehicles, holiday entitlements and requests, HR records and policies', async () => {
    const { html } = await render('employee', emp(), { locals: locals({
      relatedVehicles: [{ uuid: 'v1', registrationNumber: 'TE57 AAA', make: 'Ford', model: 'Transit', availabilityStatus: 'Available' }],
      relatedHolidayEntitlements: [{ uuid: 'h1', periodStart: new Date(), periodEnd: new Date(), entitlementDays: 28 }],
      relatedHolidayRequests: [{ uuid: 'r1', startDate: new Date(), endDate: new Date(), daysRequested: 2, leaveType: 'Annual', status: 'Approved' }],
      hrCard: { open: [], menu: [], history: [{ href: '/absencerecords?f_employeeId=e1', icon: 'bi-x', label: 'Absences', count: 3 }] },
    }) });
    assert.match(html, /href="\/vehicles\/v1"[^>]*>TE57 AAA/);
    assert.match(html, /Ford Transit/);
    assert.match(html, /28 days/);
    assert.match(html, /href="\/employeeHolidays\?employeeId=/);
    assert.match(html, /href="\/holidayRequests\?employeeId=/);
    assert.match(html, /href="\/holidayRequests\/r1"/i);
    assert.match(html, /Absences/);
    assert.match(html, /3 records/);
  });

  it('leaves out empty related tables', async () => {
    const { html } = await render('employee', emp(), { locals: locals() });
    assert.doesNotMatch(html, /related-vehicles|related-entitlements|related-holiday-requests/);
  });
});

describe('record page: vehicle', () => {
  const veh = (extra = {}) => ({ _id: oid(), uuid: 'v1', registrationNumber: 'TE57 AAA', make: 'Ford', model: 'Transit', year: 2020, availabilityStatus: 'In Use', vehicleUsage: 'Delivery', ...extra });

  it('has the registration, availability, usage and the log buttons in the header', async () => {
    const { html } = await render('vehicle', veh(), {});
    assert.match(html, /<h1[^>]*>TE57 AAA<\/h1>/);
    assert.match(html, /In Use/);
    assert.match(html, />Delivery</);
    assert.match(html, /Ford Transit 2020/);
    assert.match(html, /href="\/vehicleFuelLogs\/new\?vehicleId=/i);
    assert.match(html, /href="\/vehicleMileageLogs\/new\?vehicleId=/i);
    assert.match(html, /href="\/vehicleServices\/new\?vehicleId=/i);
  });

  it('leaves the fleet list blurb off the header', async () => {
    const { recordPage } = await render('vehicle', veh(), {});
    assert.equal(recordPage.header.description, '');
  });

  it('shows the fields only the fleet list hides: VIN, policy numbers, weights, notes', async () => {
    const { html, recordPage } = await render('vehicle', veh({
      vin: 'VINTEST0000000001', grossWeight: 3500, insurancePolicyNumber: 'POL-TEST', notes: 'A test note',
    }), {});
    for (const k of ['identifiers', 'notes']) assert.ok(recordPage.cards.some((c) => c.key === k), k);
    assert.match(html, /VINTEST0000000001/);
    assert.match(html, /3,?500/);
    assert.match(html, /POL-TEST/);
    assert.match(html, /A test note/);
  });

  it('names who has it and the project, from the read locals', async () => {
    const { html } = await render('vehicle', veh(), { locals: {
      relatedEmployee: { uuid: 'e1', name: 'Test Person' }, relatedProject: { uuid: 'p1', Name: 'Project' },
    } });
    assert.match(html, /data-section-card="use"/);
    assert.match(html, /href="\/employees\/e1"[^>]*>Test Person/);
    assert.match(html, /href="\/projects\/p1"[^>]*>Project/);
  });

  it('keeps the service, fuel and mileage tables, with MOT results', async () => {
    const { html } = await render('vehicle', veh({
      serviceHistory: [{ uuid: 's1', date: new Date(), serviceType: 'MOT', passed: false, totalCost: 54.85 }],
      fuelLogs: [{ uuid: 'f1', date: new Date(), fuelType: 'Diesel', litres: 40, totalCost: 60 }],
      mileageLogs: [{ uuid: 'm1', date: new Date(), tripPurpose: 'Site visit', distance: 12, claimable: true, claimAmount: 5.4 }],
    }), {});
    assert.match(html, /FAIL/);
    assert.match(html, /£54\.85/);
    assert.match(html, /40\.00/);
    assert.match(html, /12 mi/);
    assert.match(html, /£5\.40/);
    const empty = await render('vehicle', veh(), {});
    assert.match(empty.html, /No service records yet\./);
    assert.match(empty.html, /No fuel logs yet\./);
    assert.match(empty.html, /No mileage logs yet\./);
  });
});

describe('record page: assignment', () => {
  const asg = (extra = {}) => ({ _id: oid(), uuid: 'a1', title: 'Week one', status: 'Planned', weekStart: new Date(), createdAt: new Date(), ...extra });

  it('links the site in the header and offers Start', async () => {
    const { html, recordPage } = await render('assignment', asg(), { locals: { site: { name: 'Yard', uuid: 's1' } } });
    assert.match(html, /href="\/sites\/s1"[^>]*>Yard/);
    assert.equal(recordPage.header.next.value, 'In Progress');
    assert.match(html, />\s*<i[^>]*><\/i> Start\s*</);
  });

  it('shows the description the list leaves out', async () => {
    const { html } = await render('assignment', asg({ description: 'Test description text' }), {});
    assert.match(html, /Test description text/);
  });

  it('turns nobody assigned into an action', async () => {
    const { html } = await render('assignment', asg(), {});
    assert.match(html, /Nobody assigned yet\./);
    assert.match(html, /Assign someone/);
  });
});

describe('record page: no page of its own is left behind', () => {
  it('the migrated pages are gone and their configs name no readView', async () => {
    const { fm } = await h.loadModels();
    for (const m of ['site', 'employee', 'vehicle', 'assignment', 'customer', 'supplier', 'invoice', 'quote', 'purchase', 'project', 'user']) {
      assert.ok(!fs.existsSync(path.join(root, 'mongoose/views/tailwindcss', m, 'read.ejs')), `${m}/read.ejs`);
      assert.equal(fm.mergedConfigFor(m).readView, undefined, m);
    }
    for (const m of ['rams', 'ramsTask']) assert.equal(fm.mergedConfigFor(m).readView, undefined, m);
    for (const f of ['partials/form-read.ejs', 'partials/_detail-actions.ejs', 'partials/read/_party-card.ejs', 'healthSafety/ramsRead.ejs', 'healthSafety/ramsTaskRead.ejs']) {
      assert.ok(!fs.existsSync(path.join(root, 'mongoose/views/tailwindcss', f)), f);
    }
  });

  it('every model is drawn by the record page: no config names a readView', async () => {
    const list = (await imp('mongoose/config/listControllerConfig.js')).default;
    const crud = (await imp('mongoose/config/CRUDControllerConfig.js')).default;
    for (const [name, c] of [...Object.entries(list), ...Object.entries(crud)]) {
      assert.equal(c?.readView, undefined, name);
    }
  });

  it('the record page partials have no inline script', () => {
    const dir = path.join(root, 'mongoose/views/tailwindcss/partials/record');
    for (const f of fs.readdirSync(dir)) assert.doesNotMatch(fs.readFileSync(path.join(dir, f), 'utf8'), /<script/i, f);
  });
});
