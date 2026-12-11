/**
 * HR records on the person (phase 4): each record starts with only what is
 * known at that moment, later stages are named actions on the record's own
 * page, status is worked out (never picked), choices depend on type, and
 * reminders point at the record.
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

let h; let mdb; let fm; let st; let crud; let crudConfig; let listConfig; let hr;
before(async () => {
  h = await imp('tests/helpers/recordPage.js');
  ({ mdb, fm } = await h.loadModels());
  st = await imp('mongoose/services/hrStageService.js');
  crud = await imp('mongoose/controllers/CRUDController.js');
  crudConfig = (await imp('mongoose/config/CRUDControllerConfig.js')).default;
  listConfig = (await imp('mongoose/config/listControllerConfig.js')).default;
  hr = await imp('mongoose/services/hrPersonService.js');
});

const M = (name) => mdb.INTERNAL[name];
const startFields = (model) => {
  const config = fm.mergedConfigFor(model);
  const schema = crud.applyFormHide({ ...fm.formSchema(M(model), config) }, config, { user: { role: 'admin' } });
  return Object.keys(schema).filter((k) => !schema[k].readOnly && !schema[k].system).sort();
};

describe('starting a record asks only for what is known then', () => {
  const expected = {
    absenceRecord: ['details', 'employeeId', 'reason', 'startDate', 'workRelated'],
    familyLeave: ['employeeId', 'expectedReturnDate', 'startDate', 'type'],
    hrCase: ['employeeId', 'raisedDate', 'summary', 'type'],
    // The next review date stays: an extended probation cannot be saved without it.
    employeeReview: ['employeeId', 'nextReviewDate', 'notes', 'outcome', 'reviewDate', 'type'],
    // Restrictions stay: "fit with restrictions" cannot be saved without them.
    healthSurveillance: ['checkDate', 'employeeId', 'outcome', 'restrictions', 'type'],
  };
  for (const [model, fields] of Object.entries(expected)) {
    it(`${model}: ${fields.join(', ')}`, () => assert.deepEqual(startFields(model), fields));
  }

  it('the later stages are named as hidden, so a value posted for one is not saved', () => {
    const hidden = crudConfig.absenceRecord.formHideFields({});
    for (const f of ['fitNote', 'endDate', 'returnToWork', 'selfCertified']) assert.ok(hidden.includes(f), f);
    assert.ok(!hidden.includes('employeeId') && !hidden.includes('startDate'));
  });

  it('hiding a field on the start form hides everything under it', () => {
    const schema = { a: {}, 'fitNote.status': {}, 'fitNote.receivedDate': {}, fitNoteOther: {} };
    crud.applyFormHide(schema, { formHideFields: () => ['fitNote'] }, {});
    assert.deepEqual(Object.keys(schema), ['a', 'fitNoteOther']);
  });
});

describe('each later stage is its own section of the record', () => {
  const keys = (model) => crudConfig[model].sections.map((s) => s.key);
  it('sickness: the absence, fit note, back, return-to-work', () => {
    assert.deepEqual(keys('absenceRecord'), ['absence', 'fit-note', 'back', 'return-to-work']);
  });
  it('family leave: the leave, pay, notice, keeping in touch, back', () => {
    assert.deepEqual(keys('familyLeave'), ['leave', 'pay', 'notice', 'keeping-in-touch', 'back']);
  });
  it('a case: the case, investigation, hearing, outcome, appeal, close', () => {
    assert.deepEqual(keys('hrCase'), ['case', 'investigation', 'hearing', 'outcome', 'appeal', 'close']);
  });
  it('a review and a health check each have a "next" section', () => {
    assert.ok(keys('employeeReview').includes('next'));
    assert.ok(keys('healthSurveillance').includes('next'));
  });
  it('every form field of each record sits in a section', () => {
    for (const model of ['absenceRecord', 'familyLeave', 'hrCase', 'employeeReview', 'healthSurveillance']) {
      const config = fm.mergedConfigFor(model);
      const inSections = crudConfig[model].sections.flatMap((s) => s.fields);
      const loose = Object.entries(fm.formSchema(M(model), config))
        .filter(([, f]) => !f.readOnly && !f.system && !f.hidden)
        .map(([k]) => k).filter((k) => !inSections.some((s) => k === s || k.startsWith(`${s}.`)));
      assert.deepEqual(loose, [], model);
    }
  });
});

describe('the next steps offered on a record', () => {
  const labels = (list) => list.map((a) => a.label);

  it('sickness: fit note and back while off; the conversation once back; nothing when all recorded', () => {
    assert.deepEqual(labels(st.absenceStages({ startDate: day('2026-12-07') })), ['Add fit note', 'Mark as back']);
    assert.deepEqual(labels(st.absenceStages({ startDate: day('2026-12-07'), fitNote: { receivedDate: NOW } })), ['Mark as back']);
    assert.deepEqual(labels(st.absenceStages({ startDate: day('2026-12-01'), endDate: day('2026-12-03') })), ['Record return-to-work conversation']);
    assert.deepEqual(st.absenceStages({ startDate: day('2026-12-01'), endDate: day('2026-12-03'), returnToWork: { date: NOW } }), []);
  });

  it('family leave: pay, notice, a keeping-in-touch day where the type has them, and back', () => {
    assert.deepEqual(labels(st.leaveStages({ type: 'Maternity', statutoryPay: 'Not decided' })),
      ['Set statutory pay', 'Record notice received', 'Add a keeping-in-touch day', 'Mark as back']);
    assert.deepEqual(labels(st.leaveStages({ type: 'Paternity', statutoryPay: 'SPP', noticeReceivedDate: NOW })), ['Mark as back']);
    assert.deepEqual(labels(st.leaveStages({ type: 'Maternity', statutoryPay: 'SMP', noticeReceivedDate: NOW, kitDaysUsed: 10 })), ['Mark as back']);
    assert.deepEqual(st.leaveStages({ type: 'Paternity', statutoryPay: 'SPP', noticeReceivedDate: NOW, endDate: NOW }), []);
  });

  it('a case: the next stage first, and nothing once closed', () => {
    const base = { type: 'Disciplinary', raisedDate: NOW, summary: 'x' };
    assert.deepEqual(labels(st.caseStages(base)), ['Record investigation', 'Arrange hearing', 'Record outcome', 'Close']);
    assert.deepEqual(labels(st.caseStages({ ...base, investigator: 'A', hearingDate: NOW })), ['Record outcome', 'Close']);
    assert.deepEqual(labels(st.caseStages({ ...base, outcome: 'No action', outcomeDate: NOW })), ['Record appeal', 'Close']);
    assert.deepEqual(st.caseStages({ ...base, closedDate: NOW }), []);
  });

  it('each step opens its own section of the record', () => {
    const [fit, back] = st.stageActions('absenceRecord', { uuid: 'a1', startDate: day('2026-12-07') });
    assert.deepEqual([fit.label, fit.href], ['Add fit note', '/absencerecords/a1/edit/fit-note']);
    assert.equal(back.href, '/absencerecords/a1/edit/back');
  });

  it('the page offers them only to someone who may edit', async () => {
    const item = { _id: oid(), uuid: 'a1', employeeId: oid(), startDate: day('2026-12-07'), reason: 'Other' };
    const { html } = await h.renderRecordPage('absenceRecord', item);
    assert.match(html, /href="\/absencerecords\/a1\/edit\/fit-note"[^>]*>[\s\S]*?Add fit note/);
    assert.match(html, /Mark as back/);
    const read = (await h.renderRecordPage('absenceRecord', item, { user: { role: 'employee' }, canEdit: false, canUpdate: false, canDelete: false })).html;
    assert.doesNotMatch(read, /Add fit note|Mark as back/);
  });

  it('the person\'s HR card sends "Add fit note" and "Mark as back" to their own short forms', () => {
    const [row] = hr.openHrRows({ employee: { uuid: 'e1' }, absences: [{ uuid: 'a1', startDate: day('2026-12-07') }] }, NOW);
    assert.deepEqual(row.actions.map((a) => a.href), ['/absencerecords/a1/edit/fit-note', '/absencerecords/a1/edit/back']);
    const [back] = hr.openHrRows({ employee: { uuid: 'e1' }, absences: [{ uuid: 'a2', startDate: day('2026-12-01'), endDate: day('2026-12-03') }] }, NOW);
    assert.equal(back.actions[0].href, '/absencerecords/a2/edit/return-to-work');
  });
});

describe('status is worked out, never picked', () => {
  const Case = () => M('hrCase');
  const make = (extra = {}) => new (Case())({ employeeId: oid(), type: 'Disciplinary', raisedDate: day('2026-12-01'), summary: 'x', ...extra });

  it('a case moves through its stages as the facts are recorded', async () => {
    const steps = [
      [{}, 'Raised'],
      [{ investigator: 'A Person' }, 'Investigating'],
      [{ hearingDate: day('2026-12-15') }, 'Hearing arranged'],
      [{ hearingDate: day('2026-12-15'), outcome: 'No action', outcomeDate: day('2026-12-16') }, 'Outcome given'],
      [{ outcome: 'No action', outcomeDate: day('2026-12-16'), appealDate: day('2026-12-20') }, 'Appeal'],
      [{ outcome: 'No action', outcomeDate: day('2026-12-16'), appealDate: day('2026-12-20'), closedDate: day('2026-12-22') }, 'Closed'],
    ];
    for (const [extra, status] of steps) {
      const c = make(extra);
      await c.validate();
      assert.equal(c.status, status);
    }
  });

  it('a status sent by hand is overruled by the facts', async () => {
    const c = make({ status: 'Closed' });
    await c.validate();
    assert.equal(c.status, 'Raised');
    assert.equal(c.closedDate, null);
  });

  it('the status is not on any form, and the closed date is', () => {
    const schema = fm.formSchema(Case(), fm.mergedConfigFor('hrCase'));
    assert.equal(schema.status.readOnly, true);
    assert.ok(!schema.closedDate.readOnly);
    assert.ok(crudConfig.hrCase.formHideFields({}).includes('status'));
  });

  it('self-certified is worked out from the length of the spell and the fit note', async () => {
    const A = M('absenceRecord');
    const base = { employeeId: oid(), reason: 'Other' };
    const short = new A({ ...base, startDate: day('2026-12-01'), endDate: day('2026-12-04'), selfCertified: false });
    await short.validate();
    assert.equal(short.selfCertified, true);
    const long = new A({ ...base, startDate: day('2026-11-01'), endDate: day('2026-11-20'), selfCertified: true });
    await long.validate();
    assert.equal(long.selfCertified, false);
    const noted = new A({ ...base, startDate: day('2026-12-01'), endDate: day('2026-12-04'), fitNote: { receivedDate: day('2026-12-02'), status: 'not-fit' } });
    await noted.validate();
    assert.equal(noted.selfCertified, false);
    assert.equal(fm.formSchema(A, fm.mergedConfigFor('absenceRecord')).selfCertified.readOnly, true, 'not asked on any form');
  });

  it('a sickness record says in words where it stands', () => {
    const texts = (rec) => st.absenceBadges(rec, NOW).map((b) => b.text);
    assert.deepEqual(texts({ startDate: day('2026-12-09') }), ['Off sick', 'Self-certified']);
    assert.deepEqual(texts({ startDate: day('2026-11-20') }), ['Off sick', 'Fit note needed']);
    assert.deepEqual(texts({ startDate: day('2026-11-20'), fitNote: { receivedDate: NOW } }), ['Off sick', 'Fit note received']);
    assert.deepEqual(texts({ startDate: day('2026-12-01'), endDate: day('2026-12-03'), returnToWork: { date: NOW } }), ['Back', 'Self-certified']);
  });
});

describe('choices depend on the type', () => {
  it('a disciplinary offers warnings and dismissal; a grievance offers upheld, partly upheld, not upheld', () => {
    assert.deepEqual(st.outcomesFor('Disciplinary'), ['No action', 'Informal warning', 'First written warning', 'Final written warning', 'Dismissal', 'Withdrawn']);
    assert.deepEqual(st.outcomesFor('Grievance'), ['Upheld', 'Partly upheld', 'Not upheld', 'Withdrawn']);
    assert.ok(st.outcomesFor('Other').length > 6);
  });

  it('the model refuses an outcome that does not fit the case', async () => {
    const C = M('hrCase');
    const c = new C({ employeeId: oid(), type: 'Grievance', raisedDate: day('2026-12-01'), summary: 'x', outcome: 'Dismissal', outcomeDate: day('2026-12-05') });
    await assert.rejects(() => c.validate(), /grievance/i);
  });

  it('family leave offers only the statutory pay that fits, written in full', async () => {
    assert.deepEqual(st.payFor('Maternity'), ['SMP', 'None', 'Not decided']);
    assert.deepEqual(st.payFor("Carer's"), ['None', 'Not decided']);
    assert.equal(listConfig.familyLeave.optionLabels.statutoryPay.SMP, 'Statutory Maternity Pay');
    assert.equal(listConfig.familyLeave.optionLabels.statutoryPay.ShPP, 'Statutory Shared Parental Pay');
    const L = M('familyLeave');
    const l = new L({ employeeId: oid(), type: 'Paternity', startDate: day('2026-12-01'), statutoryPay: 'SMP' });
    await assert.rejects(() => l.validate(), /Paternity/);
  });

  it('a review offers passed, extended and failed only for probation', () => {
    assert.deepEqual(st.reviewOutcomesFor('Probation'), ['Passed', 'Extended', 'Failed']);
    assert.deepEqual(st.reviewOutcomesFor('Annual appraisal'), ['Completed']);
    assert.equal(st.reviewOutcomesFor(undefined), null, 'no type yet: every choice');
  });

  it('a form narrows a field\'s choices to those that fit the record', () => {
    const schema = { outcome: { options: ['A', 'B', 'C'], label: 'Outcome' }, other: { options: ['X'] } };
    const out = crud.applyChoices(schema, { choicesFor: { outcome: (item) => (item.type === 't' ? ['B', 'C', 'Z'] : null) } }, { type: 't' });
    assert.deepEqual(out.outcome.options, ['B', 'C']);
    assert.deepEqual(schema.outcome.options, ['A', 'B', 'C'], 'the shared schema is not changed');
    assert.deepEqual(crud.applyChoices(schema, { choicesFor: { outcome: () => null } }, {}).outcome.options, ['A', 'B', 'C']);
    assert.equal(typeof crudConfig.hrCase.choicesFor.outcome, 'function');
    assert.equal(typeof crudConfig.familyLeave.choicesFor.statutoryPay, 'function');
    assert.equal(typeof crudConfig.employeeReview.choicesFor.outcome, 'function');
  });
});

describe('a keeping-in-touch day', () => {
  it('adds one and stops at the limit for the leave type', async () => {
    const L = M('familyLeave');
    const l = new L({ employeeId: oid(), type: 'Maternity', startDate: day('2026-12-01'), kitDaysUsed: 9 });
    st.addKitDay(l);
    assert.equal(l.kitDaysUsed, 10);
    assert.throws(() => st.addKitDay(l), /10 keeping-in-touch days/);
    const p = new L({ employeeId: oid(), type: 'Paternity', startDate: day('2026-12-01') });
    assert.throws(() => st.addKitDay(p), /no keeping-in-touch days/);
  });
});

describe('reminders point at the record', () => {
  let svc;
  before(async () => { svc = (await imp('mongoose/services/hrComplianceService.js')).default; });

  it('says which record a reminder task is about', () => {
    const id = String(oid());
    assert.deepEqual(svc.hrTaskTarget(`hr:fitnote:${id}`), { model: 'absenceRecord', id, section: 'fit-note' });
    assert.deepEqual(svc.hrTaskTarget(`hr:rtw:${id}`), { model: 'absenceRecord', id, section: 'return-to-work' });
    assert.deepEqual(svc.hrTaskTarget(`hr:checklist:${id}`), { model: 'employeeChecklist', id, section: null });
    assert.deepEqual(svc.hrTaskTarget(`hr:hearing:${id}:2026-12-20`), { model: 'hrCase', id, section: 'hearing' });
    assert.deepEqual(svc.hrTaskTarget(`hr:probation:${id}:2026-12-20`), { model: 'employee', id, section: 'contract' });
    assert.deepEqual(svc.hrTaskTarget(`hr:statement:${id}`), { model: 'employee', id, section: 'contract' });
    assert.equal(svc.hrTaskTarget('employee:abc:x'), null);
  });

  it('raises a hearing coming up within 14 days, for an open case', () => {
    const hearing = (c) => svc.hrReminderItems({ employees: [], cases: [c], now: NOW }).filter((i) => /hearing/.test(i.key));
    const c = { _id: 'abc', uuid: 'c1', type: 'Disciplinary', hearingDate: day('2026-12-18'), employeeName: 'Test Person' };
    const [item] = hearing(c);
    assert.match(item.key, /^hr:hearing:abc:2026-12-18$/);
    assert.equal(item.title, '[DUE] Disciplinary hearing – Test Person');
    assert.match(item.description, /\/hrcases\/c1/);
    assert.deepEqual(hearing({ ...c, hearingDate: day('2027-01-20') }), [], 'too far off');
    assert.deepEqual(hearing({ ...c, hearingDate: day('2026-12-01') }), [], 'already past');
    assert.deepEqual(hearing({ ...c, outcome: 'No action' }), [], 'outcome already given');
  });

  it('a fit note or return-to-work reminder names the record to open', () => {
    const e = { _id: 'e1', name: 'Test Person' };
    const items = svc.hrReminderItems({ employees: [e], now: NOW, absences: [
      { _id: 'a1', uuid: 'ua1', employeeId: 'e1', startDate: day('2026-11-20') },
      { _id: 'a2', uuid: 'ua2', employeeId: 'e1', startDate: day('2026-12-01'), endDate: day('2026-12-03') },
    ] });
    assert.match(items.find((i) => /fitnote/.test(i.key)).description, /\/absencerecords\/ua1/);
    assert.match(items.find((i) => /rtw/.test(i.key)).description, /\/absencerecords\/ua2/);
  });
});
