import { describe, it, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import absenceModel, { absenceDays, needsFitNote, bradfordFactor } from '../mongoose/models/mongoose/INTERNAL/absenceRecord.js';
import familyLeaveModel from '../mongoose/models/mongoose/INTERNAL/familyLeave.js';
import hrCaseModel from '../mongoose/models/mongoose/INTERNAL/hrCase.js';
import reviewModel from '../mongoose/models/mongoose/INTERNAL/employeeReview.js';
import checklistModel, { STARTER_STEPS, LEAVER_STEPS, TICK_PATHS } from '../mongoose/models/mongoose/INTERNAL/employeeChecklist.js';
import surveillanceModel from '../mongoose/models/mongoose/INTERNAL/healthSurveillance.js';
import employeeModel from '../mongoose/models/mongoose/INTERNAL/employee.js';
import rbac from '../mongoose/config/rolePermissionsConfig.js';
import accessGroups from '../mongoose/config/accessGroupsConfig.js';
import listConfig, { EMPLOYEE_HR_RECORDS } from '../mongoose/config/listControllerConfig.js';
import crudConfig, { syncProbationFromReview } from '../mongoose/config/CRUDControllerConfig.js';
import overviews from '../mongoose/config/overviews/index.js';
import modules from '../mongoose/config/modulesConfig.js';
import mdb from '../mongoose/services/mongooseDatabaseService.js';
import taskService from '../mongoose/services/taskService.js';
import notificationService from '../services/notificationService.js';
import hrCompliance from '../mongoose/services/hrComplianceService.js';

const model = (def, name) => mongoose.models[name] || mongoose.model(name, def.schema.clone());
const Absence = model(absenceModel, 'absenceRecordTest');
const FamilyLeave = model(familyLeaveModel, 'familyLeaveTest');
const HrCase = model(hrCaseModel, 'hrCaseTest');
const Review = model(reviewModel, 'employeeReviewTest');
const Checklist = model(checklistModel, 'employeeChecklistTest');
const Surveillance = model(surveillanceModel, 'healthSurveillanceTest');
const Employee = model(employeeModel, 'employeeHrTest');
const oid = () => new mongoose.Types.ObjectId();
const days = (n, from = new Date()) => new Date(from.getTime() + n * 864e5);
const allows = (perms, op) => new RegExp(`(^|,)${op}(:own)?(,|$)`).test(perms || '');

describe('employee record basics', () => {
  it('keeps date of birth, address, probation, written statement and leaving details', async () => {
    const e = new Employee({
      name: 'Test Person', dateOfBirth: new Date('2006-05-01'),
      address: { line1: '1 Test Street', postcode: 'ab1 2cd' },
      probation: { endDate: days(30), outcome: 'pending' },
      writtenStatement: { issuedDate: new Date(), signedDate: new Date() },
      leaving: { reason: 'resigned' },
    });
    await e.validate();
    assert.equal(e.address.postcode, 'AB1 2CD');
    await assert.rejects(() => new Employee({ name: 'X', probation: { outcome: 'maybe' } }).validate(), /outcome/);
  });
});

describe('sickness absence', () => {
  it('counts calendar days, and needs a fit note after 7', () => {
    const now = new Date('2026-12-10T12:00:00Z');
    assert.equal(absenceDays({ startDate: new Date('2026-12-01'), endDate: new Date('2026-12-07') }), 7);
    assert.equal(absenceDays({ startDate: new Date('2026-12-03') }, now), 8);
    assert.equal(needsFitNote({ startDate: new Date('2026-12-03') }, now), true);
    assert.equal(needsFitNote({ startDate: new Date('2026-12-03'), fitNote: { receivedDate: now } }, now), false);
  });

  it('works out the Bradford factor as spells squared times days', () => {
    const recs = [
      { startDate: new Date('2026-01-01'), endDate: new Date('2026-01-01') },
      { startDate: new Date('2026-02-01'), endDate: new Date('2026-02-02') },
    ];
    assert.equal(bradfordFactor(recs), 4 * 3);
  });

  it('refuses an end before the start, a fit note without what it says, and a return-to-work while still off', async () => {
    const base = { employeeId: oid(), reason: 'Other', startDate: days(-3) };
    await new Absence(base).validate();
    await assert.rejects(() => new Absence({ ...base, endDate: days(-5) }).validate(), /ends before it starts/);
    await assert.rejects(() => new Absence({ ...base, fitNote: { receivedDate: new Date() } }).validate(), /not fit/);
    await assert.rejects(() => new Absence({ ...base, returnToWork: { date: new Date() } }).validate(), /end date/);
  });

  it('keeps the health fields out of the audit trail', () => {
    assert.deepEqual(absenceModel.schema.get('auditRedact'), ['reason', 'details', 'fitNote', 'returnToWork']);
  });
});

describe('family leave', () => {
  it('holds the statutory maximums and keeping-in-touch limits', async () => {
    const base = { employeeId: oid(), startDate: new Date('2026-01-05') };
    await new FamilyLeave({ ...base, type: 'Maternity', endDate: new Date('2027-01-03'), kitDaysUsed: 10 }).validate();
    await assert.rejects(() => new FamilyLeave({ ...base, type: 'Paternity', endDate: new Date('2026-02-05') }).validate(), /at most 2 weeks/);
    await assert.rejects(() => new FamilyLeave({ ...base, type: 'Maternity', kitDaysUsed: 11 }).validate(), /up to 10/);
    await assert.rejects(() => new FamilyLeave({ ...base, type: "Carer's", kitDaysUsed: 1 }).validate(), /no keeping-in-touch/);
  });

  it('counts both ends, and uses the expected return when there is no end date', async () => {
    const base = { employeeId: oid(), type: 'Paternity', startDate: new Date('2027-01-04') };
    await new FamilyLeave({ ...base, endDate: new Date('2027-01-17') }).validate(); // 14 days
    await assert.rejects(() => new FamilyLeave({ ...base, endDate: new Date('2027-01-18') }).validate(), /at most 2 weeks/);
    await new FamilyLeave({ ...base, expectedReturnDate: new Date('2027-01-18') }).validate();
    await assert.rejects(() => new FamilyLeave({ ...base, expectedReturnDate: new Date('2027-01-19') }).validate(), /at most 2 weeks/);
  });
});

describe('disciplinary and grievance cases', () => {
  it('needs an outcome date, and an expiry for a written warning', async () => {
    const base = { employeeId: oid(), type: 'Disciplinary', raisedDate: days(-20), summary: 'Summary' };
    await new HrCase(base).validate();
    await assert.rejects(() => new HrCase({ ...base, outcome: 'No action' }).validate(), /date the outcome/);
    await assert.rejects(() => new HrCase({ ...base, outcome: 'First written warning', outcomeDate: days(-1) }).validate(), /expires/);
    // Status follows the closed date, not the other way round (tests/hrStagedRecords.test.js).
    const closed = new HrCase({ ...base, closedDate: days(-1) });
    await closed.validate();
    assert.equal(closed.status, 'Closed');
  });
});

describe('reviews', () => {
  it('keeps probation outcomes to probation reviews, and an extension needs a next date', async () => {
    const base = { employeeId: oid(), reviewDate: days(-1) };
    await assert.rejects(() => new Review({ ...base, type: 'One-to-one', outcome: 'Passed' }).validate(), /probation review/);
    await assert.rejects(() => new Review({ ...base, type: 'Probation', outcome: 'Extended' }).validate(), /next review/);
    await new Review({ ...base, type: 'Probation', outcome: 'Extended', nextReviewDate: days(60) }).validate();
  });

  describe('copying a probation outcome onto the employee', () => {
    let saved; let calls;
    beforeEach(() => { saved = mdb.INTERNAL; calls = []; mdb.INTERNAL = { employee: { updateOne: async (q, u) => { calls.push([q, u]); } } }; });
    afterEach(() => { mdb.INTERNAL = saved; });

    it('sets the outcome, and moves the end date on an extension', async () => {
      const employeeId = oid();
      const next = days(60);
      await syncProbationFromReview({ type: 'Probation', outcome: 'Extended', employeeId, nextReviewDate: next });
      assert.deepEqual(calls[0], [{ _id: employeeId }, { $set: { 'probation.outcome': 'extended', 'probation.endDate': next } }]);
      await syncProbationFromReview({ type: 'Probation', outcome: 'Passed', employeeId });
      assert.deepEqual(calls[1][1], { $set: { 'probation.outcome': 'passed' } });
      await syncProbationFromReview({ type: 'Annual appraisal', outcome: 'Completed', employeeId });
      assert.equal(calls.length, 2);
    });

    it('copies the latest review by date, not an older one entered afterwards', async () => {
      const employeeId = oid();
      const later = { type: 'Probation', outcome: 'Passed', employeeId, reviewDate: days(-1) };
      const older = { type: 'Probation', outcome: 'Extended', employeeId, reviewDate: days(-60), nextReviewDate: days(-30) };
      let sortedBy;
      mdb.INTERNAL.employeeReview = { findOne: () => ({ sort(s) { sortedBy = s; return this; }, lean: async () => later }) };
      await syncProbationFromReview(older);
      assert.deepEqual(sortedBy, { reviewDate: -1, createdAt: -1 });
      assert.deepEqual(calls[0][1], { $set: { 'probation.outcome': 'passed' } });
    });
  });
});

describe('starter and leaver checklists', () => {
  // Steps and completion are worked out from the records: tests/hrChecklists.test.js.
  it('starts open, with no ticks, and keeps a hand tick with who and when', async () => {
    const c = new Checklist({ employeeId: oid(), type: 'Starter' });
    await c.validate();
    assert.equal(c.completedDate, null);
    assert.equal(c.ticks.ppeIssued.at, null);
    c.ticks.ppeIssued = { at: new Date(), byName: 'Office Person' };
    await c.validate();
    assert.equal(c.ticks.ppeIssued.byName, 'Office Person');
  });

  it('starter and leaver steps are separate lists', () => {
    assert.ok(!Object.keys(LEAVER_STEPS).includes('ppeIssued'));
    assert.ok(Object.keys(LEAVER_STEPS).includes('p45Issued'));
    assert.equal(Object.keys(STARTER_STEPS).length, 10);
  });
});

describe('health surveillance', () => {
  it('needs the restrictions when fit with restrictions', async () => {
    const base = { employeeId: oid(), type: 'Hand-arm vibration (HAVS)', checkDate: days(-1) };
    await new Surveillance({ ...base, outcome: 'Fit', nextDueDate: days(364) }).validate();
    await assert.rejects(() => new Surveillance({ ...base, outcome: 'Fit with restrictions' }).validate(), /restrictions/);
    await assert.rejects(() => new Surveillance({ ...base, outcome: 'Fit', nextDueDate: days(-5) }).validate(), /before this one/);
  });

  it('is part of the Health & Safety module', () => {
    const hs = modules.find((m) => m.id === 'health-safety');
    assert.ok(hs.models.includes('healthSurveillance'));
  });
});

describe('HR records access', () => {
  it('health, pregnancy and conduct records open only at HR approve, not to an Office Manager', () => {
    const hr = accessGroups.groups.hr;
    assert.deepEqual(hr.approveModels, ['absenceRecord', 'familyLeave', 'hrCase']);
    const office = rbac.roleModelAccess.officeManager;
    for (const m of hr.approveModels) assert.equal(office[m], undefined, `office manager has no ${m}`);
    assert.ok(allows(office.employeeReview, 'c') && allows(office.employeeChecklist, 'u'));
    for (const role of ['payrollHr', 'director']) {
      for (const m of hr.approveModels) assert.ok(allows(rbac.roleModelAccess[role][m], 'r'), `${role} reads ${m}`);
    }
  });

  it('health surveillance opens at H&S approve only', () => {
    assert.ok(accessGroups.groups.healthSafety.approveModels.includes('healthSurveillance'));
    assert.ok(allows(rbac.roleModelAccess.healthSafetyAdvisor.healthSurveillance, 'r'));
    assert.equal(rbac.roleModelAccess.siteManager?.healthSurveillance, undefined);
  });

  it('employees read their own absence, leave, reviews and surveillance, never cases', () => {
    const emp = rbac.roleModelAccess.employee;
    for (const m of ['absenceRecord', 'familyLeave', 'employeeReview', 'healthSurveillance']) {
      assert.equal(emp[m], 'r:own,l:own', m);
      assert.equal(rbac.ownershipFields.employee.modelFields[m], 'employeeId', m);
    }
    assert.equal(emp.hrCase, undefined);
    assert.equal(emp.employeeChecklist, undefined);
  });

  it('the sensitive overviews open at approve, the others at view', () => {
    for (const r of ['/overview/absenceRecord', '/overview/familyLeave', '/overview/hrCase']) {
      assert.ok(rbac.routeAccess[r].includes('payrollHr'), r);
      assert.ok(!rbac.routeAccess[r].includes('officeManager'), r);
    }
    assert.ok(rbac.routeAccess['/overview/employeeReview'].includes('officeManager'));
    assert.ok(rbac.routeAccess['/overview/healthSurveillance'].includes('healthSafetyAdvisor'));
  });

  it('has CRUD, list and overview config, with health reads logged', () => {
    for (const m of ['absenceRecord', 'familyLeave', 'hrCase', 'employeeReview', 'employeeChecklist', 'healthSurveillance']) {
      assert.ok(crudConfig[m], `crud ${m}`);
      // Records employees read their own of open the list route to employees
      // (scoped to their own); create, edit and delete stay with the RBAC matrix.
      const selfRead = ['absenceRecord', 'familyLeave', 'employeeReview', 'healthSurveillance'].includes(m);
      assert.deepEqual(crudConfig[m].middleware, selfRead ? { read: ['ensureRoles:admin,employee'] } : undefined, m);
      assert.equal(crudConfig[m].useSave, true, `${m} runs its own checks on edit`);
      assert.ok(listConfig[m]?.listPath, `list ${m}`);
      assert.ok(EMPLOYEE_HR_RECORDS.some((d) => d.model === m), `employee page card ${m}`);
    }
    for (const m of ['absenceRecord', 'familyLeave', 'hrCase', 'employeeReview', 'employeeChecklist', 'healthSurveillance']) {
      // hideFields also removes a field from the form, so only system fields.
      // A checklist's hand ticks are the exception: set on its own page, with who and when.
      const ticks = m === 'employeeChecklist' ? TICK_PATHS : [];
      assert.deepEqual(listConfig[m].hideFields, ['_id', 'createdAt', 'updatedAt', 'uuid', ...ticks], `${m} hides no editable field`);
    }
    const human = overviews.getArea('human');
    for (const m of ['absenceRecord', 'familyLeave', 'employeeReview', 'employeeChecklist', 'hrCase']) {
      assert.ok(human.children.includes(m), m);
      assert.ok(overviews.getNode(m), m);
    }
    assert.ok(overviews.getArea('healthSafety').children.includes('healthSurveillance'));
    assert.deepEqual(overviews.validate(), []);
  });
});

describe('HR record reminders', () => {
  const now = new Date('2026-12-10T09:00:00Z');
  const e1 = { _id: oid(), name: 'Person One', hireDate: new Date('2026-11-20'), probation: { endDate: new Date('2026-12-20') } };
  const e2 = { _id: oid(), name: 'Person Two', hireDate: new Date('2020-01-01'), writtenStatement: { issuedDate: new Date('2020-01-01') }, probation: { endDate: new Date('2026-12-01'), outcome: 'passed' } };

  it('raises probation, written statement, fit note, return-to-work and review reminders', () => {
    const items = hrCompliance.hrReminderItems({
      now,
      employees: [e1, e2],
      absences: [
        { _id: 'a1', employeeId: e2._id, startDate: new Date('2026-12-01') },
        { _id: 'a2', employeeId: e2._id, startDate: new Date('2026-11-01'), endDate: new Date('2026-11-03') },
        { _id: 'a3', employeeId: oid(), startDate: new Date('2026-11-01') }, // not an active employee
      ],
      reviews: [
        { _id: 'r1', employeeId: e2._id, type: 'One-to-one', nextReviewDate: new Date('2026-12-15') },
        { _id: 'r2', employeeId: e2._id, type: 'Annual appraisal', nextReviewDate: new Date('2027-06-01') },
      ],
    });
    const titles = items.map((i) => i.title);
    assert.deepEqual(titles, [
      '[DUE] Probation review – Person One',
      '[MISSING] Written statement of terms – Person One',
      '[ACTION] Fit note needed – Person Two',
      '[ACTION] Return-to-work conversation – Person Two',
      '[DUE] One-to-one – Person Two',
    ]);
    assert.ok(items.every((i) => i.key.startsWith('hr:')));
    assert.ok(items.every((i) => !/Other|reason/i.test(i.title)), 'no absence reason in a title');
  });

  it('asks for a fit note when an expected end date is recorded, or once a long spell has ended', () => {
    const fit = (absence) => hrCompliance.hrReminderItems({ now, employees: [e2], absences: [{ _id: 'x', employeeId: e2._id, ...absence }] })
      .filter((i) => i.key.startsWith('hr:fitnote:')).length;
    assert.equal(fit({ startDate: new Date('2026-11-26'), endDate: new Date('2026-12-17') }), 1, 'off 15 days so far, back next week');
    assert.equal(fit({ startDate: new Date('2026-12-08'), endDate: new Date('2026-12-30') }), 0, '3 days so far');
    assert.equal(fit({ startDate: new Date('2026-11-01'), endDate: new Date('2026-11-12') }), 1, '12 days, back, never recorded');
    assert.equal(fit({ startDate: new Date('2026-11-26'), endDate: new Date('2026-12-17'), fitNote: { receivedDate: new Date('2026-12-04') } }), 0);
  });

  describe('written statement past the new-starter window', () => {
    const late = { _id: oid(), name: 'Person Three', hireDate: new Date('2026-08-01') }; // 131 days before now
    const statementTitles = (opts) => hrCompliance.hrReminderItems({ now, employees: [late], ...opts })
      .filter((i) => i.key.startsWith('hr:statement:')).map((i) => i.title);

    it('is not raised for the first time after 90 days', () => {
      assert.deepEqual(statementTitles({}), []);
    });

    it('stays raised once open, until the issued date is recorded', () => {
      const raised = new Set([String(late._id)]);
      assert.deepEqual(statementTitles({ statementRaised: raised }), ['[MISSING] Written statement of terms – Person Three']);
      assert.deepEqual(hrCompliance.hrReminderItems({
        now, statementRaised: raised, employees: [{ ...late, writtenStatement: { issuedDate: new Date('2026-12-01') } }],
      }).filter((i) => i.key.startsWith('hr:statement:')), []);
    });
  });

  describe('the daily scan', () => {
    let saved; let ensureCalls; let emails; let resolved;
    beforeEach(() => {
      saved = { INTERNAL: mdb.INTERNAL, ensure: taskService.ensureSystemTask, resolve: taskService.resolveStaleSystemTasks, enqueue: notificationService.enqueue };
      ensureCalls = []; emails = []; resolved = [];
      taskService.ensureSystemTask = mock.fn(async (a) => { ensureCalls.push(a); return { created: a.userIds.length, updated: 0, skipped: 0, fresh: true }; });
      taskService.resolveStaleSystemTasks = mock.fn(async (prefix, keys) => { resolved.push([prefix, keys]); return 0; });
      notificationService.enqueue = mock.fn(async (n) => { emails.push(n); return {}; });
      const chain = (v) => ({ select: () => ({ lean: async () => v, sort: () => ({ lean: async () => v }) }), lean: async () => v, sort: () => ({ lean: async () => v }) });
      mdb.INTERNAL = {
        employee: { find: () => chain([e1]) },
        user: {
          find: (q) => {
            assert.deepEqual(q.$or[0], { role: 'admin' });
            assert.ok(q.$or[1].roles.$in.includes('payrollHr'));
            assert.ok(!q.$or[1].roles.$in.includes('officeManager'));
            return chain([{ _id: 'admin1', email: 'a@example.test', emailVerified: true }]);
          },
        },
        absenceRecord: { find: () => chain([]) },
        employeeReview: { find: () => chain([]) },
      };
    });
    afterEach(() => {
      mdb.INTERNAL = saved.INTERNAL;
      taskService.ensureSystemTask = saved.ensure; taskService.resolveStaleSystemTasks = saved.resolve;
      notificationService.enqueue = saved.enqueue;
    });

    it('gives each item one shared task, closes stale ones under its own prefix, and sends one email', async () => {
      const stats = await hrCompliance.checkHrRecords({ now });
      assert.equal(stats.errors, 0);
      assert.equal(ensureCalls.length, 2);
      assert.deepEqual(ensureCalls[0].userIds, ['admin1']);
      assert.ok(ensureCalls.every((c) => c.closesItself === true), 'HR record reminders close themselves, never by Mark done');
      assert.equal(resolved[0][0], 'hr:');
      assert.equal(emails.length, 1);
      assert.equal(emails[0].category, 'hr');
    });

    it('sends no email when a reminder is only copied to someone newly given HR access', async () => {
      taskService.ensureSystemTask = mock.fn(async (a) => { ensureCalls.push(a); return { created: 1, updated: 0, skipped: 0, fresh: false }; });
      const stats = await hrCompliance.checkHrRecords({ now });
      assert.equal(stats.errors, 0);
      assert.ok(ensureCalls.length > 0);
      assert.equal(emails.length, 0);
    });

    it('emails again when a reminder ticked by hand is reopened', async () => {
      taskService.ensureSystemTask = mock.fn(async (a) => { ensureCalls.push(a); return { created: 0, updated: 0, skipped: 1, reopened: 1, fresh: false }; });
      await hrCompliance.checkHrRecords({ now });
      assert.equal(emails.length, 1);
    });

    it('keeps an open written statement reminder going past 90 days', async () => {
      const late = { _id: oid(), name: 'Person Three', hireDate: new Date('2026-08-01') };
      const lean = (v) => ({ select: () => ({ lean: async () => v, sort: () => ({ lean: async () => v }) }) });
      mdb.INTERNAL.employee = { find: () => lean([late]) };
      mdb.INTERNAL.task = {
        find: (q) => {
          // Open, or ticked by hand before Mark done was taken away; not one
          // the system closed because the issued date was recorded.
          assert.equal(q.completed, undefined);
          assert.deepEqual(q.autoResolved, { $ne: true });
          assert.equal(q.systemKey.$regex, '^hr:statement:');
          return lean([{ systemKey: `hr:statement:${late._id}` }]);
        },
      };
      await hrCompliance.checkHrRecords({ now });
      assert.deepEqual(ensureCalls.map((c) => c.systemKey), [`hr:statement:${late._id}`]);
      assert.ok(resolved[0][1].has(`hr:statement:${late._id}`), 'not closed as stale');
    });

    it('closes nothing when a reminder fails', async () => {
      taskService.ensureSystemTask = mock.fn(async () => { throw new Error('db down'); });
      const stats = await hrCompliance.checkHrRecords({ now });
      assert.equal(stats.errors, 2);
      assert.equal(resolved.length, 0);
    });
  });
});
