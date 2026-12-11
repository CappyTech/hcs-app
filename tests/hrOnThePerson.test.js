/**
 * HR records on the person (phase 2): the "Record" menu and "Start leaving"
 * on the employee page, the live HR card, forms opened with the person set,
 * lists filtered by the person's public address, and the Create page.
 */
import { describe, it, before } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import mongoose from 'mongoose';

process.env.ENCRYPTION_KEY ||= 'test-key';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const imp = (p) => import(pathToFileURL(path.join(root, p)).href);
const oid = () => new mongoose.Types.ObjectId();
const day = (s) => new Date(`${s}T12:00:00Z`);

let h; let hr; let listConfig; let crudConfig; let returnTo;
before(async () => {
  h = await imp('tests/helpers/recordPage.js');
  await h.loadModels();
  hr = await imp('mongoose/services/hrPersonService.js');
  listConfig = (await imp('mongoose/config/listControllerConfig.js')).default;
  crudConfig = (await imp('mongoose/config/CRUDControllerConfig.js')).default;
  returnTo = await imp('services/returnToService.js');
});

const person = (extra = {}) => ({ _id: oid(), uuid: 'e1', name: 'Test Person', status: 'active', ...extra });
const NOW = day('2026-12-11');

describe('the Record menu on a person', () => {
  it('offers the five records and a checklist, each with the person already set and a way back', () => {
    const items = hr.recordMenu(person(), () => true);
    assert.deepEqual(items.map((i) => i.label), [
      'Record sickness', 'Record family leave', 'Record a review', 'Open a case', 'Record a health check', 'Start a checklist',
    ]);
    for (const i of items) {
      const url = new URL(i.href, 'http://x');
      assert.equal(url.searchParams.get('employeeId'), 'e1', i.label);
      assert.equal(url.searchParams.get('returnTo'), '/employees/e1', i.label);
      assert.match(url.pathname, /\/new$/);
    }
  });

  it('shows only what the viewer may create, and nothing when that is nothing', () => {
    const items = hr.recordMenu(person(), (model) => model === 'employeeReview');
    assert.deepEqual(items.map((i) => i.label), ['Record a review']);
    assert.deepEqual(hr.recordMenu(person(), () => false), []);
  });
});

describe('what is open for a person', () => {
  const rows = (data) => hr.openHrRows({ employee: person(), ...data }, NOW);

  it('says who is off sick, since when, and offers the fit note and the return', () => {
    const [r] = rows({ absences: [{ uuid: 'a1', startDate: day('2026-12-07') }] });
    assert.equal(r.text, 'Off sick since Mon 7 Dec');
    assert.deepEqual(r.actions.map((a) => a.label), ['Add fit note', 'Mark as back']);
    assert.ok(r.actions.every((a) => /\/absencerecords\/a1\/edit$/i.test(a.href)));
    const [noted] = rows({ absences: [{ uuid: 'a1', startDate: day('2026-12-07'), fitNote: { receivedDate: day('2026-12-09') } }] });
    assert.deepEqual(noted.actions.map((a) => a.label), ['Mark as back'], 'a fit note already in is not asked for');
  });

  it('asks for the return-to-work conversation once someone is back, and nothing once it is held', () => {
    const back = { uuid: 'a1', startDate: day('2026-12-01'), endDate: day('2026-12-03') };
    const [r] = rows({ absences: [back] });
    assert.equal(r.text, 'Back from sickness on Thu 3 Dec');
    assert.deepEqual(r.actions.map((a) => a.label), ['Record return-to-work conversation']);
    assert.deepEqual(rows({ absences: [{ ...back, returnToWork: { date: day('2026-12-04') } }] }), []);
  });

  it('shows leave that is running or still to come, not leave that has ended', () => {
    const out = rows({ leaves: [
      { uuid: 'l1', type: 'Maternity', startDate: day('2026-11-01'), expectedReturnDate: day('2027-05-01') },
      { uuid: 'l2', type: 'Paternity', startDate: day('2027-01-04'), endDate: day('2027-01-17') },
      { uuid: 'l3', type: 'Paternity', startDate: day('2026-01-04'), endDate: day('2026-01-17') },
    ] });
    assert.deepEqual(out.map((r) => r.text), [
      'On maternity leave since Sun 1 Nov, back 1 May 2027',
      'Paternity leave from Mon 4 Jan 2027',
    ]);
    assert.ok(out.every((r) => r.actions[0].label === 'Open'));
  });

  it('shows a case until it is closed, with where it has got to', () => {
    const out = rows({ cases: [
      { uuid: 'c1', type: 'Disciplinary', status: 'Hearing arranged' },
      { uuid: 'c2', type: 'Grievance', status: 'Closed' },
    ] });
    assert.deepEqual(out.map((r) => r.text), ['Disciplinary case · Hearing arranged']);
    assert.match(out[0].actions[0].href, /\/hrcases\/c1$/i);
  });

  it('shows how far along an open checklist is, counting only its own steps', () => {
    const out = rows({ checklists: [
      { uuid: 'k1', type: 'Starter', writtenStatementIssued: true, rightToWorkChecked: true, leaverP45Issued: true },
      { uuid: 'k2', type: 'Leaver', completedDate: day('2026-12-01') },
    ] });
    assert.deepEqual(out.map((r) => r.text), ['Starter checklist · 2 of 10 done']);
  });

  it('prompts for the probation review within 30 days of the end date, until it has an outcome', () => {
    const due = (probation) => hr.openHrRows({ employee: person({ probation }) }, NOW);
    const [r] = due({ endDate: day('2027-01-05'), outcome: 'pending' });
    assert.equal(r.text, 'Probation review due Tue 5 Jan 2027');
    assert.equal(r.actions[0].label, 'Record review');
    const url = new URL(r.actions[0].href, 'http://x');
    assert.equal(url.searchParams.get('employeeId'), 'e1');
    assert.equal(url.searchParams.get('type'), 'Probation');
    assert.equal(due({ endDate: day('2026-12-01') })[0].text, 'Probation review due Tue 1 Dec', 'overdue still shows');
    assert.deepEqual(due({ endDate: day('2027-03-01') }), [], 'too far off');
    assert.deepEqual(due({ endDate: day('2027-01-05'), outcome: 'passed' }), []);
    assert.deepEqual(due({ endDate: day('2027-01-05'), outcome: 'failed' }), []);
  });

  it('leaves out any kind the viewer may not see (no rows passed)', () => {
    assert.deepEqual(rows({}), []);
  });
});

describe('the HR card on the employee page', () => {
  const locals = (hrCard) => ({ relatedVehicles: [], relatedHolidayRequests: [], relatedHolidayEntitlements: [], employeePolicies: null, hrCard });
  const emp = () => person({ type: 'full-time', createdAt: new Date() });

  it('lists what is open with its actions, then the history by the person\'s public address', async () => {
    const { html } = await h.renderRecordPage('employee', emp(), { locals: locals({
      open: [{ text: 'Off sick since Mon 7 Dec', icon: 'bi-thermometer-half', actions: [{ label: 'Mark as back', href: '/absencerecords/a1/edit' }] }],
      history: [{ label: 'Sickness absence', icon: 'bi-thermometer-half', count: 4, href: '/absencerecords?f_employeeId=e1' }],
      menu: [{ label: 'Record sickness', icon: 'bi-thermometer-half', href: '/absencerecords/new?employeeId=e1' }],
    }) });
    assert.match(html, /Off sick since Mon 7 Dec/);
    assert.match(html, /href="\/absencerecords\/a1\/edit"[^>]*>\s*Mark as back/);
    assert.match(html, /href="\/absencerecords\?f_employeeId=e1"/);
    assert.match(html, /4 records/);
  });

  it('says nothing is open when nothing is, and still gives the history', async () => {
    const { html } = await h.renderRecordPage('employee', emp(), { locals: locals({
      open: [], menu: [],
      history: [{ label: 'Reviews', icon: 'bi-clipboard-check', count: 1, href: '/employeereviews?f_employeeId=e1' }],
    }) });
    assert.match(html, /Nothing open/);
    assert.match(html, /1 record</);
  });

  it('is not drawn at all for someone who may see none of it', async () => {
    const { html } = await h.renderRecordPage('employee', emp(), { locals: locals({ open: [], history: [], menu: [] }) });
    assert.doesNotMatch(html, /id="card-hr-records"/);
  });

  it('puts a Record menu in the header, only when there is something in it', async () => {
    const menu = [{ label: 'Record sickness', icon: 'bi-thermometer-half', href: '/absencerecords/new?employeeId=e1' }];
    const withMenu = await h.renderRecordPage('employee', emp(), { locals: locals({ open: [], history: [], menu }) });
    assert.match(withMenu.html, /<details[^>]*data-record-menu/);
    assert.match(withMenu.html, /<summary[^>]*>[\s\S]*?Record[\s\S]*?<\/summary>/);
    assert.match(withMenu.html, /href="\/absencerecords\/new\?employeeId=e1"[^>]*>[\s\S]*?Record sickness/);
    const none = await h.renderRecordPage('employee', emp(), { locals: locals({ open: [], history: [], menu: [] }) });
    assert.doesNotMatch(none.html, /data-record-menu/);
  });
});

describe('Start leaving', () => {
  const locals = { relatedVehicles: [], relatedHolidayRequests: [], relatedHolidayEntitlements: [], employeePolicies: null, hrCard: { open: [], history: [], menu: [] } };
  const emp = (extra = {}) => person({ type: 'full-time', createdAt: new Date(), ...extra });

  it('is a header action that opens the leaving details, for people who may change them', async () => {
    const { html } = await h.renderRecordPage('employee', emp(), { locals });
    assert.match(html, /href="\/employees\/e1\/edit\/leaving"[^>]*>[\s\S]*?Start leaving/);
    const ro = await h.renderRecordPage('employee', emp(), { user: { role: 'employee' }, canEdit: false, canUpdate: false, canDelete: false, locals });
    assert.doesNotMatch(ro.html, /Start leaving/);
  });

  it('goes once a last working day is recorded', async () => {
    const { html } = await h.renderRecordPage('employee', emp({ leaving: { lastWorkingDate: day('2027-01-29') } }), { locals });
    assert.doesNotMatch(html, /Start leaving/);
  });

  it('asks only for notice given, last working day and reason', () => {
    const s = crudConfig.employee.sections.find((x) => x.key === 'leaving');
    assert.deepEqual(s.fields, ['leaving']);
    const contract = crudConfig.employee.sections.find((x) => x.key === 'contract');
    assert.ok(!contract.fields.includes('leaving'), 'not asked twice');
  });

  it('starts a leaver checklist when a last working day is first saved, and only then', () => {
    const need = hr.leaverChecklistNeeded;
    const d = day('2027-01-29');
    assert.equal(need({ leaving: {} }, { leaving: { lastWorkingDate: d } }), true);
    assert.equal(need(null, { leaving: { lastWorkingDate: d } }), true);
    assert.equal(need({ leaving: { lastWorkingDate: d } }, { leaving: { lastWorkingDate: d } }), false, 'unchanged');
    assert.equal(need({ leaving: { lastWorkingDate: d } }, { leaving: { lastWorkingDate: day('2027-02-05') } }), false, 'a moved date keeps its checklist');
    assert.equal(need({ leaving: { lastWorkingDate: d } }, { leaving: {} }), false);
  });

  it('makes the checklist for the person, due on the last working day, unless one is already open', async () => {
    const made = [];
    const Checklist = { findOne: () => ({ select: () => ({ lean: async () => null }) }), create: async (doc) => { made.push(doc); return doc; } };
    const e = emp({ leaving: { lastWorkingDate: day('2027-01-29') } });
    await hr.startLeaverChecklist(e, Checklist);
    assert.equal(made.length, 1);
    assert.equal(String(made[0].employeeId), String(e._id));
    assert.equal(made[0].type, 'Leaver');
    assert.equal(made[0].dueDate.getTime(), day('2027-01-29').getTime());
    const Has = { ...Checklist, findOne: () => ({ select: () => ({ lean: async () => ({ _id: oid() }) }) }) };
    await hr.startLeaverChecklist(e, Has);
    assert.equal(made.length, 1, 'no second checklist');
  });
});

describe('HR lists for one person', () => {
  it('every HR list can be narrowed to one person by their public id', () => {
    for (const model of ['absenceRecord', 'familyLeave', 'employeeReview', 'employeeChecklist', 'hrCase', 'trainingRecord', 'healthSurveillance']) {
      const f = (listConfig[model].filters || []).find((x) => x.field === 'employeeId');
      assert.ok(f, `${model} has an employee filter`);
      assert.equal(f.type, 'ref', model);
      assert.equal(f.model, 'employee', model);
    }
  });

  it('history links never carry a database id', () => {
    const e = person();
    for (const row of hr.historyRows(e, [{ model: 'absenceRecord', label: 'Sickness absence', count: 2 }])) {
      assert.match(row.href, /\?f_employeeId=e1$/);
      assert.ok(!row.href.includes(String(e._id)));
    }
  });
});

describe('coming back to the person after a form', () => {
  it('a create form opened from a person returns there, and only to a safe same-site path', () => {
    assert.equal(hr.afterCreatePath({ body: { returnTo: '/employees/e1' } }, '/absencerecords'), '/employees/e1');
    assert.equal(hr.afterCreatePath({ body: {} }, '/absencerecords'), '/absencerecords');
    assert.equal(hr.afterCreatePath({ body: { returnTo: '//evil.example' } }, '/absencerecords'), '/absencerecords');
    assert.equal(returnTo.safeReturnPath('https://evil.example/'), '');
  });
});

describe('the Create page', () => {
  it('names each link by its action and leaves checklists to the person\'s page', async () => {
    const { createTiles } = await imp('mongoose/controllers/indexController.js');
    const tiles = createTiles(() => true);
    const by = (m) => tiles.find((t) => t.model === m);
    assert.equal(by('absenceRecord').cta, 'Record sickness');
    assert.equal(by('hrCase').cta, 'Open a case');
    assert.equal(by('location').cta, 'New Locations', 'others keep their wording');
    assert.equal(by('employeeChecklist'), undefined);
  });
});

describe('who sees what on the HR card', () => {
  let load; let mdb;
  before(async () => {
    ({ loadEmployeeHrCard: load } = await imp('mongoose/config/listControllerConfig.js'));
    ({ mdb } = await h.loadModels());
    for (const r of hr.PERSON_HR_RECORDS) mdb.INTERNAL[r.model].countDocuments = async () => 2;
  });

  it('an admin gets every history list, by public id, and the whole Record menu', async () => {
    const e = person();
    const card = await load(e, { role: 'admin', uuid: 'u1' }, NOW);
    assert.deepEqual(card.history.map((r) => r.model), hr.PERSON_HR_RECORDS.map((r) => r.model));
    assert.ok(card.history.every((r) => r.href.endsWith('?f_employeeId=e1') && r.count === 2));
    assert.equal(card.menu.length, 6);
    assert.deepEqual(card.open, []);
  });

  it('someone with no HR access gets nothing: no rows, no history, no menu', async () => {
    const card = await load(person({ probation: { endDate: day('2026-12-20') } }), { role: 'client', uuid: 'u2' }, NOW);
    assert.deepEqual(card, { open: [], history: [], menu: [] });
  });

  it('a signed-out or missing viewer gets nothing', async () => {
    assert.deepEqual(await load(person(), null), { open: [], history: [], menu: [] });
  });
});
