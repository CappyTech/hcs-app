/**
 * HR records on the person (phase 3): starter and leaver checklists whose
 * steps are worked out from the app's own records, with hand ticks only where
 * the app cannot see the answer; checklists that start themselves; the
 * emergency contact; and reminders for checklists past their date.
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
const NOW = day('2026-12-11');

let h; let cl; let model; let listConfig; let crudConfig; let hr; let mdb;
before(async () => {
  h = await imp('tests/helpers/recordPage.js');
  ({ mdb } = await h.loadModels());
  cl = await imp('mongoose/services/checklistService.js');
  model = await imp('mongoose/models/mongoose/INTERNAL/employeeChecklist.js');
  listConfig = (await imp('mongoose/config/listControllerConfig.js')).default;
  crudConfig = (await imp('mongoose/config/CRUDControllerConfig.js')).default;
  hr = await imp('mongoose/services/hrPersonService.js');
});

const person = (extra = {}) => ({ _id: oid(), uuid: 'e1', name: 'Test Person', status: 'active', ...extra });
const starter = (extra = {}) => ({ _id: oid(), uuid: 'c1', type: 'Starter', dueDate: day('2026-12-01'), ticks: {}, ...extra });
const leaver = (extra = {}) => starter({ type: 'Leaver', ...extra });
const states = (checklist, facts) => cl.stepStates(checklist, { employee: person(), ...facts }, NOW);
const step = (list, key) => list.find((s) => s.key === key);

describe('which steps are worked out and which are ticked by hand', () => {
  it('ten of the eighteen come from the records; eight are ticked by hand', () => {
    assert.deepEqual([...model.HAND_STEPS].sort(), [
      'exitInterview', 'finalPayToPayroll', 'holidaySettled', 'kitReturned',
      'p45Issued', 'pensionAssessed', 'policiesAcknowledged', 'ppeIssued',
    ]);
    const all = [...Object.keys(model.STARTER_STEPS), ...Object.keys(model.LEAVER_STEPS)];
    assert.equal(all.length, 18);
    for (const k of all) assert.equal(cl.isHandStep(k), model.HAND_STEPS.includes(k), k);
  });

  it('the record stores hand ticks only, each with who and when', () => {
    const { schema } = model.default;
    assert.equal(schema.path('rightToWorkChecked'), undefined, 'a worked-out step is not stored');
    assert.equal(schema.path('ppeIssued'), undefined, 'a hand tick is not a bare yes/no any more');
    for (const k of model.HAND_STEPS) {
      assert.ok(schema.path(`ticks.${k}.at`), k);
      assert.ok(schema.path(`ticks.${k}.byName`), k);
    }
    assert.equal(schema.path('ticks.rightToWorkChecked.at'), undefined);
  });
});

describe('worked-out steps follow the records, both ways', () => {
  const cases = [
    ['writtenStatementIssued', starter, { employee: person({ writtenStatement: { issuedDate: day('2026-12-01') } }) }, { employee: person({ writtenStatement: {} }) }],
    ['rightToWorkChecked', starter,
      { employee: person({ rightToWork: { documentType: 'passport', checkedDate: day('2026-12-01') } }) },
      { employee: person({ rightToWork: { documentType: 'passport', checkedDate: null } }) }],
    ['starterDetailsToPayroll', starter,
      { employee: person({ payroll: { niNumber: 'enc', payeStartDate: day('2026-12-01'), starterDeclaration: 'A' } }) },
      { employee: person({ payroll: { niNumber: 'enc', payeStartDate: day('2026-12-01'), starterDeclaration: null } }) }],
    ['emergencyContact', starter,
      { employee: person({ contactName: 'Next Of Kin', contactNumber: '01234 567890' }) },
      { employee: person({ contactName: 'Next Of Kin', contactNumber: '' }) }],
    ['inductionDone', starter, { companyInduction: true }, { companyInduction: false }],
    ['trainingRecorded', starter, { trainingRecords: 1 }, { trainingRecords: 0 }],
    ['accountCreated', starter, { user: { uuid: 'u1' } }, { user: null }],
    ['resignationRecorded', leaver,
      { employee: person({ leaving: { noticeGivenDate: day('2026-12-01') } }) },
      { employee: person({ leaving: { lastWorkingDate: day('2027-01-08') } }) }],
    ['vehicleReturned', leaver, { vehicles: 0 }, { vehicles: 2 }],
    ['accountDisabled', leaver, { user: { uuid: 'u1', archivedAt: day('2026-12-10') } }, { user: { uuid: 'u1', archivedAt: null } }],
  ];

  for (const [key, make, yes, no] of cases) {
    it(`${key}: done when the record says so, open when it does not`, () => {
      const done = step(states(make(), yes), key);
      assert.equal(done.done, true, 'done');
      assert.equal(done.hand, false);
      assert.match(done.source, /^from /, 'a done step says where the answer came from');
      const open = step(states(make(), no), key);
      assert.equal(open.done, false, 'open');
      assert.ok(open.href && open.hrefLabel, 'an open step links to where it gets done');
    });
  }

  it('covers every worked-out step', () => {
    const all = [...Object.keys(model.STARTER_STEPS), ...Object.keys(model.LEAVER_STEPS)].filter((k) => !cl.isHandStep(k));
    assert.deepEqual(cases.map((c) => c[0]).sort(), all.sort());
  });

  it('no linked account counts as accounts disabled, and the step says email is outside the app', () => {
    const s = step(states(leaver(), { user: null }), 'accountDisabled');
    assert.equal(s.done, true);
    assert.match(s.note, /email/i);
  });

  it('a stray tick cannot mark a worked-out step done', () => {
    const s = step(states(starter({ ticks: { rightToWorkChecked: { at: NOW } } }), {}), 'rightToWorkChecked');
    assert.equal(s.done, false);
  });

  it('open steps for the person link to their own page', () => {
    const s = step(states(starter(), {}), 'rightToWorkChecked');
    assert.equal(s.href, '/employees/e1/edit/right-to-work');
  });
});

describe('hand-ticked steps', () => {
  it('are open until ticked, then say who ticked them and when', () => {
    assert.equal(step(states(starter(), {}), 'ppeIssued').done, false);
    const s = step(states(starter({ ticks: { ppeIssued: { at: day('2026-12-07'), byName: 'Office Person' } } }), {}), 'ppeIssued');
    assert.equal(s.done, true);
    assert.equal(s.hand, true);
    assert.equal(s.source, 'ticked by Office Person on Mon 7 Dec');
  });

  it('tickStep records who and when, and unticking clears it', () => {
    const c = starter();
    cl.tickStep(c, 'ppeIssued', true, { _id: oid(), username: 'office' }, NOW);
    assert.equal(c.ticks.ppeIssued.byName, 'office');
    assert.equal(+c.ticks.ppeIssued.at, +NOW);
    cl.tickStep(c, 'ppeIssued', false, { _id: oid(), username: 'office' }, NOW);
    assert.equal(c.ticks.ppeIssued.at, null);
  });

  it('refuses a worked-out step, a step of the other type, and a made-up one', () => {
    const who = { _id: oid(), username: 'office' };
    assert.throws(() => cl.tickStep(starter(), 'rightToWorkChecked', true, who), /worked out/);
    assert.throws(() => cl.tickStep(starter(), 'p45Issued', true, who), /not a step/);
    assert.throws(() => cl.tickStep(starter(), 'constructor', true, who), /not a step/);
  });

  it('holiday settled shows what the latest holiday period holds', () => {
    const s = step(states(leaver(), { holiday: { accruedDays: 12, takenDays: 9.5 } }), 'holidaySettled');
    assert.match(s.note, /12 days accrued/);
    assert.match(s.note, /9\.5 taken/);
  });
});

describe('progress and completion', () => {
  it('a checklist shows only the steps for its type', () => {
    assert.deepEqual(states(starter(), {}).map((s) => s.key), Object.keys(model.STARTER_STEPS));
    assert.deepEqual(states(leaver(), {}).map((s) => s.key), Object.keys(model.LEAVER_STEPS));
  });

  it('counts done steps of both kinds', () => {
    const list = states(starter({ ticks: { ppeIssued: { at: NOW } } }), { companyInduction: true, trainingRecords: 3 });
    assert.deepEqual(cl.progress(list), { done: 3, total: 10, open: 7, complete: false });
  });

  it('is complete when every step is done', () => {
    const ticks = Object.fromEntries(model.HAND_STEPS.map((k) => [k, { at: NOW }]));
    const list = states(leaver({ ticks }), { employee: person({ leaving: { noticeGivenDate: NOW } }), vehicles: 0, user: null });
    assert.equal(cl.progress(list).complete, true);
  });

  it('stamps the completed date once, and leaves a finished checklist alone', async () => {
    const saved = [];
    const Checklist = { updateOne: async (q, u) => { saved.push([q, u]); } };
    const c = starter();
    const done = [{ done: true }]; const open = [{ done: true }, { done: false }];
    assert.equal(await cl.syncCompletion(c, open, Checklist, NOW), null);
    assert.equal(saved.length, 0);
    assert.equal(+(await cl.syncCompletion(c, done, Checklist, NOW)), +NOW);
    assert.deepEqual(saved[0][1], { $set: { completedDate: NOW } });
    const finished = starter({ completedDate: day('2026-11-01') });
    assert.equal(+(await cl.syncCompletion(finished, open, Checklist, NOW)), +day('2026-11-01'), 'a later change does not reopen it');
    assert.equal(saved.length, 1);
  });
});

describe('checklists start themselves', () => {
  const stub = (existing = null) => {
    const made = [];
    return { made, findOne: () => ({ select: () => ({ lean: async () => existing }) }), create: async (d) => { made.push(d); return d; } };
  };

  it('a starter checklist is dated to the start date, falling back to the hire date', async () => {
    const C = stub();
    const e = person({ hireDate: day('2026-12-14'), contract: { startDate: day('2027-01-04') } });
    await cl.startStarterChecklist(e, C);
    assert.deepEqual(C.made, [{ employeeId: e._id, type: 'Starter', dueDate: day('2027-01-04') }]);
    const C2 = stub();
    await cl.startStarterChecklist(person({ hireDate: day('2026-12-14') }), C2);
    assert.equal(+C2.made[0].dueDate, +day('2026-12-14'));
  });

  it('nobody gets a second starter checklist', async () => {
    const C = stub({ _id: oid() });
    await cl.startStarterChecklist(person(), C);
    assert.equal(C.made.length, 0);
  });

  it('adding an employee on the form starts one', async () => {
    const C = mdb.INTERNAL.employeeChecklist;
    const keep = [C.findOne, C.create];
    const made = [];
    C.findOne = () => ({ select: () => ({ lean: async () => null }) });
    C.create = async (d) => { made.push(d); return d; };
    try {
      await crudConfig.employee.afterCreate(person({ hireDate: day('2026-12-14') }), { user: {} });
    } finally { [C.findOne, C.create] = keep; }
    assert.equal(made.length, 1);
    assert.equal(made[0].type, 'Starter');
  });

  it('the start form asks only who, which and when', async () => {
    const fm = await imp('mongoose/services/fieldModelService.js');
    const fields = Object.keys(fm.formSchema(mdb.INTERNAL.employeeChecklist, fm.mergedConfigFor('employeeChecklist')));
    assert.ok(fields.includes('employeeId') && fields.includes('type') && fields.includes('dueDate'));
    assert.ok(!fields.some((f) => f.startsWith('ticks') || f === 'ppeIssued'), fields.join(','));
  });
});

describe('the emergency contact on the personal card', () => {
  it('is back on the form and the page, named as what it is', () => {
    const personal = crudConfig.employee.sections.find((s) => s.key === 'personal');
    assert.ok(personal.fields.includes('contactName') && personal.fields.includes('contactNumber'));
    assert.ok(!listConfig.employee.hideFields.includes('contactName'));
    assert.equal(listConfig.employee.labelOverrides.contactName, 'Emergency contact name');
    assert.equal(listConfig.employee.labelOverrides.contactNumber, 'Emergency contact phone');
  });

  it('reads that way on the form too (the form takes its labels from the merged config)', async () => {
    const fm = await imp('mongoose/services/fieldModelService.js');
    const schema = fm.formSchema(mdb.INTERNAL.employee, fm.mergedConfigFor('employee'));
    assert.equal(schema.contactName.label, 'Emergency contact name');
    assert.equal(schema.contactNumber.label, 'Emergency contact phone');
  });

  it('is not a column in the employee list', () => {
    assert.ok(!(listConfig.employee.fieldOrder || []).includes('contactName'));
  });
});

describe('the checklist page', () => {
  const page = async (steps, opts = {}) => (await h.renderRecordPage('employeeChecklist',
    { _id: oid(), uuid: 'c1', type: 'Starter', dueDate: day('2026-12-01'), employeeId: oid() },
    { locals: { checklist: { steps, progress: cl.progress(steps), person: { name: 'Test Person', href: '/employees/e1' } } }, ...opts })).html;

  it('lists each step with where a done answer came from and where an open one gets done', async () => {
    const list = states(starter({ ticks: { ppeIssued: { at: day('2026-12-07'), byName: 'Office Person' } } }), { companyInduction: true });
    const html = await page(list);
    assert.match(html, /id="card-checklist-steps"/);
    assert.match(html, /2 of 10 done/);
    assert.match(html, /Company and site induction done/);
    assert.match(html, /from the induction records/);
    assert.match(html, /ticked by Office Person on Mon 7 Dec/);
    assert.match(html, /href="\/employees\/e1\/edit\/right-to-work"/);
    assert.match(html, /href="\/employees\/e1"/, 'links back to the person');
  });

  it('gives someone who may edit a tick button for open hand steps and an untick for done ones', async () => {
    const list = states(starter({ ticks: { ppeIssued: { at: NOW, byName: 'x' } } }), {});
    const html = await page(list);
    assert.match(html, /<form[^>]*action="\/employeechecklists\/c1\/steps\/pensionAssessed"[^>]*method="POST"/i);
    assert.match(html, /name="done" value="1"/);
    assert.match(html, /<form[^>]*action="\/employeechecklists\/c1\/steps\/ppeIssued"/i);
    assert.match(html, /name="done" value="0"/);
    assert.doesNotMatch(html, /steps\/rightToWorkChecked/, 'a worked-out step has no tick');
  });

  it('gives a reader no tick buttons', async () => {
    const html = await page(states(starter(), {}), { user: { role: 'employee' }, canEdit: false, canUpdate: false, canDelete: false });
    assert.doesNotMatch(html, /\/steps\//);
    assert.match(html, /PPE issued/);
  });
});

describe('the HR card on the person uses the worked-out progress', () => {
  it('shows the count it is given, not stored ticks', () => {
    const out = hr.openHrRows({ employee: person(), checklists: [{ uuid: 'c1', type: 'Starter', progress: { done: 6, total: 10 } }] }, NOW);
    assert.deepEqual(out.map((r) => r.text), ['Starter checklist · 6 of 10 done']);
  });

  it('leaves out a checklist whose steps are all done', () => {
    const out = hr.openHrRows({ employee: person(), checklists: [{ uuid: 'c1', type: 'Leaver', progress: { done: 8, total: 8, complete: true } }] }, NOW);
    assert.deepEqual(out, []);
  });
});

describe('reminders for checklists past their date', () => {
  let items;
  before(async () => {
    const svc = (await imp('mongoose/services/hrComplianceService.js')).default;
    items = (checklists) => svc.hrReminderItems({ employees: [], checklists, now: NOW }).filter((i) => /checklist/.test(i.key));
  });
  const c = (extra = {}) => ({ _id: 'abc', uuid: 'c1', type: 'Starter', dueDate: day('2026-12-01'), employeeName: 'Test Person', openSteps: ['PPE issued', 'App account created'], ...extra });

  it('raises one naming the open steps and pointing at the checklist', () => {
    const [item] = items([c()]);
    assert.match(item.key, /checklist:abc$/);
    assert.equal(item.title, '[OVERDUE] Starter checklist – Test Person');
    assert.match(item.description, /PPE issued/);
    assert.match(item.description, /App account created/);
    assert.match(item.description, /\/employeechecklists\/c1/);
    assert.equal(+item.dueDate, +day('2026-12-01'));
  });

  it('waits until the date has passed', () => {
    assert.deepEqual(items([c({ dueDate: day('2026-12-20') })]), []);
    assert.deepEqual(items([c({ dueDate: null })]), []);
  });

  it('raises nothing once every step is done, so the task closes itself', () => {
    assert.deepEqual(items([c({ openSteps: [] })]), []);
  });

  it('still chases a leaver who is no longer active', () => {
    assert.equal(items([c({ type: 'Leaver' })]).length, 1);
  });
});
