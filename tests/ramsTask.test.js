import { describe, it, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import ejs from 'ejs';
import taskModel from '../mongoose/models/mongoose/INTERNAL/ramsTask.js';
import {
  risk, withRisk, highestResidual, approvalProblems, parseTaskForm, nextVersionOf, defaultReviewDate,
  LIKELIHOOD, SEVERITY,
} from '../mongoose/services/ramsTaskService.js';
import routes from '../mongoose/routes/ramsTaskRoutes.js';
import rbac from '../mongoose/config/rolePermissionsConfig.js';
import accessGroups from '../mongoose/config/accessGroupsConfig.js';
import overviews from '../mongoose/config/overviews/index.js';
import mdb from '../mongoose/services/mongooseDatabaseService.js';
import taskService from '../mongoose/services/taskService.js';
import notificationService from '../services/notificationService.js';
import svc from '../mongoose/services/healthSafetyComplianceService.js';
import { RAMS_PPE } from '../mongoose/models/mongoose/INTERNAL/rams.js';
import { TRAINING_TYPES } from '../mongoose/models/mongoose/INTERNAL/trainingRecord.js';
import { LINKED_ASSESSMENTS } from '../mongoose/models/mongoose/INTERNAL/ramsTask.js';

process.env.ENCRYPTION_KEY ||= 'test-key';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const VIEWS = path.join(root, 'mongoose/views/tailwindcss/healthSafety');
const Task = mongoose.models.ramsTaskTest || mongoose.model('ramsTaskTest', taskModel.schema.clone());
const oid = () => new mongoose.Types.ObjectId();
const days = (n) => new Date(Date.now() + n * 864e5);
const as = (jobRole, role = 'employee') => ({ _id: oid(), role, roles: jobRole ? [jobRole] : [] });

const hazard = (lb, sb, la, sa, controls = 'Exclusion zone') => ({
  hazard: 'Falling timber', whoAtRisk: 'Operatives', likelihoodBefore: lb, severityBefore: sb,
  controls, likelihoodAfter: la, severityAfter: sa,
});
const writer = oid();
const draft = (extra = {}) => ({
  uuid: 'u1', title: 'Tree felling', status: 'Draft', version: 1, preparedBy: writer,
  hazards: [hazard(4, 5, 1, 5)], steps: ['Set the exclusion zone'], ...extra,
});

describe('risk bands', () => {
  it('scores likelihood × severity into Low, Medium, High and Very high', () => {
    assert.deepEqual(risk(1, 4), { value: 4, label: 'Low', tone: 'green' });
    assert.equal(risk(1, 5).label, 'Medium');
    assert.equal(risk(3, 3).label, 'Medium');
    assert.equal(risk(2, 5).label, 'High');
    assert.equal(risk(4, 4).label, 'High');
    assert.equal(risk(4, 5).label, 'Very high');
    assert.equal(risk(null, 3), null);
    assert.equal(risk(6, 1), null);
  });

  it('finds the highest residual risk', () => {
    const top = highestResidual([hazard(4, 5, 1, 5), hazard(3, 3, 2, 3)]);
    assert.equal(top.value, 6);
    assert.equal(withRisk([hazard(4, 5, 1, 5)])[0].before.label, 'Very high');
    assert.equal(LIKELIHOOD.length, 5);
    assert.equal(SEVERITY.length, 5);
  });
});

describe('approval', () => {
  const approver = { _id: oid(), role: 'employee' };
  const admin = { _id: writer, role: 'admin' };

  it('a complete draft can be approved by someone other than the writer', () => {
    assert.deepEqual(approvalProblems(draft(), approver), []);
    assert.match(approvalProblems(draft({ editedBy: [approver._id] }), approver).join(' '), /Someone other than/, 'saving the draft counts as writing it');
  });

  it('refuses unscored hazards, missing controls, no steps and no hazards', () => {
    assert.match(approvalProblems(draft({ hazards: [] }), approver).join(' '), /at least one hazard/);
    assert.match(approvalProblems(draft({ hazards: [hazard(4, 5, null, null)] }), approver).join(' '), /Score every hazard/);
    assert.match(approvalProblems(draft({ hazards: [hazard(4, 5, 1, 5, '')] }), approver).join(' '), /controls/);
    assert.match(approvalProblems(draft({ steps: [] }), approver).join(' '), /steps/);
    assert.match(approvalProblems(draft({ status: 'Approved' }), approver).join(' '), /Only a draft/);
  });

  it('a residual Very high blocks approval for anyone', () => {
    const d = draft({ hazards: [hazard(5, 5, 4, 5)] });
    assert.match(approvalProblems(d, approver).join(' '), /Very high after controls/);
    assert.match(approvalProblems(d, { ...admin, _id: oid() }, 'reason').join(' '), /Very high/);
  });

  it('the writer cannot approve their own, unless an admin gives a reason', () => {
    assert.match(approvalProblems(draft(), { _id: writer, role: 'employee' }).join(' '), /someone other/i);
    assert.match(approvalProblems(draft(), admin).join(' '), /Give a reason/);
    assert.deepEqual(approvalProblems(draft(), admin, 'Only competent person on leave cover'), []);
  });

  it('review defaults to 12 months ahead', () => {
    const d = defaultReviewDate(new Date('2026-12-06T00:00:00Z'));
    assert.equal(d.toISOString().slice(0, 10), '2027-12-06');
  });
});

describe('task form', () => {
  it('reads hazard rows, drops blank ones, and splits steps by line', () => {
    const { task, error } = parseTaskForm({
      title: '  Tree felling ', category: 'Arboriculture',
      hazards: [
        { hazard: 'Falling timber', whoAtRisk: 'Public', likelihoodBefore: '4', severityBefore: '5', controls: 'Zone', likelihoodAfter: '1', severityAfter: '5' },
        { hazard: '', controls: 'ignored' },
      ],
      steps: '1. Walk the site\r\n\r\n2) Set the zone\nFell',
      ppe: ['Chainsaw PPE', 'Not a PPE'], requiredTraining: 'Chainsaw (NPTC/Lantra)', linkedAssessments: ['Rescue plan'],
    });
    assert.equal(error, undefined);
    assert.equal(task.title, 'Tree felling');
    assert.equal(task.hazards.length, 1);
    assert.equal(task.hazards[0].likelihoodBefore, 4);
    assert.deepEqual(task.steps, ['Walk the site', 'Set the zone', 'Fell']);
    assert.deepEqual(task.ppe, ['Chainsaw PPE']);
    assert.deepEqual(task.requiredTraining, ['Chainsaw (NPTC/Lantra)']);
  });

  it('takes rows sent as an object (more than 20 rows) and refuses bad scores and short titles', () => {
    const { task } = parseTaskForm({ title: 'Task', hazards: { 0: { hazard: 'A' }, 21: { hazard: 'B' } } });
    assert.deepEqual(task.hazards.map((h) => h.hazard), ['A', 'B']);
    assert.match(parseTaskForm({ title: 'Task', hazards: [{ hazard: 'A', likelihoodBefore: '7' }] }).error, /1 to 5/);
    assert.match(parseTaskForm({ title: 'ab' }).error, /title/);
  });

  it('a new version copies the content as a draft by the new writer', () => {
    const user = { _id: oid() };
    const v = nextVersionOf({ ...draft({ status: 'Approved', family: 'fam', version: 2 }) }, user);
    assert.equal(v.family, 'fam');
    assert.equal(v.version, 3);
    assert.equal(v.status, 'Draft');
    assert.equal(String(v.preparedBy), String(user._id));
    assert.equal(v.hazards.length, 1);
    assert.equal(v.approvedBy, undefined);
  });

  it('the model starts a family at its own uuid and refuses scores outside 1-5', async () => {
    const t = new Task({ title: 'Task', hazards: [hazard(4, 5, 1, 5)] });
    await t.validate();
    assert.equal(t.family, t.uuid);
    await assert.rejects(() => new Task({ title: 'Task', hazards: [hazard(6, 5, 1, 5)] }).validate(), /likelihoodBefore/);
    await assert.rejects(() => new Task({ title: 'Task', status: 'Live' }).validate(), /status/);
  });
});

describe('task library access', () => {
  it('is a Health & Safety model that site roles cannot reach', () => {
    assert.ok(accessGroups.groups.healthSafety.models.includes('ramsTask'));
    assert.equal(accessGroups.PROJECT_SCOPE_FIELDS.ramsTask, undefined, 'company-wide, not per site');
    assert.equal(rbac.roleModelAccess.employee.ramsTask, undefined);
    assert.ok(rbac.routeAccess['/overview/ramsTask'].includes('healthSafetyAdvisor'));
    assert.ok(!rbac.routeAccess['/overview/ramsTask'].includes('siteManager'));
  });

  it('writing needs H&S edit across every site; approving needs approve', () => {
    assert.equal(rbac.hasGroup(as('healthSafetyAdvisor'), 'healthSafety', 'approve'), true);
    assert.equal(rbac.hasGroup(as('siteManager'), 'healthSafety', 'edit'), false);
    const paths = routes.stack.map((l) => `${Object.keys(l.route.methods)[0]} ${l.route.path}`);
    for (const p of ['get /ramstask/create', 'post /ramstask', 'get /ramstask/update/:uuid', 'post /ramstask/:uuid',
      'post /ramstask/:uuid/approve', 'post /ramstask/:uuid/new-version', 'post /ramstask/:uuid/retire', 'post /ramstask/:uuid/reviewed']) {
      assert.ok(paths.includes(p), p);
    }
    for (const l of routes.stack) assert.ok(l.route.stack.length >= 2, `${l.route.path} has a guard`);
  });

  it('is on the Health & Safety overview', () => {
    assert.ok(overviews.getArea('healthSafety').children.includes('ramsTask'));
    assert.ok(overviews.getNode('ramsTask'));
    assert.deepEqual(overviews.validate(), []);
  });
});

describe('task library views', () => {
  const options = { RAMS_PPE, TRAINING_TYPES, LINKED_ASSESSMENTS, LIKELIHOOD, SEVERITY };

  it('the editor has saved rows plus blank ones, with live risk bands', async () => {
    const task = draft();
    const html = await ejs.renderFile(path.join(VIEWS, 'ramsTaskForm.ejs'), {
      task, isNew: false, rows: [...withRisk(task.hazards), {}, {}, {}], action: '/ramstask/u1', options, csrfToken: 't',
    });
    assert.match(html, /action="\/ramstask\/u1"/);
    assert.match(html, /name="hazards\[3\]\[hazard\]"/);
    assert.match(html, /x-data="riskPair"/);
    assert.match(html, /20 Very high/);
    assert.match(html, /value="Chainsaw PPE"/);
    assert.doesNotMatch(html, /<script/);
  });

  // The task is drawn by the record page (recordPageService) with its readLocals.
  const read = async (item, extra = {}) => {
    const h = await import('./helpers/recordPage.js');
    const { ramsView } = await import('../mongoose/services/ramsViewService.js');
    const locals = {
      ramsView, hazards: withRisk(item.hazards), residual: highestResidual(item.hazards), versions: [],
      preparedByName: 'writer', approvedByName: '', reviewedByName: '', canEditTask: true, canApproveTask: true,
      approvalProblems: [], ownTask: false, isAdminUser: false, ...extra,
    };
    return (await h.renderRecordPage('ramsTask', item, { locals, canEdit: false })).html;
  };

  it('a draft offers edit and approval; the writer-admin is asked for a reason', async () => {
    const html = await read(draft());
    assert.match(html, /id="task-edit"/);
    assert.match(html, /id="task-approve-button"/);
    assert.doesNotMatch(html, /selfApprovalReason/);
    assert.match(await read(draft(), { ownTask: true, isAdminUser: true }), /name="selfApprovalReason"/);
    const blocked = await read(draft(), { approvalProblems: ['Add the steps of the work.'] });
    assert.doesNotMatch(blocked, /id="task-approve-button"/);
    assert.match(blocked, /Add the steps of the work/);
  });

  it('an approved task offers a new version, a review and retiring, not editing', async () => {
    const html = await read(draft({ status: 'Approved', approvedDate: days(-1), reviewDate: days(300), selfApprovalReason: 'Cover' }));
    assert.match(html, /id="task-new-version"/);
    assert.match(html, /\/ramstask\/u1\/reviewed/);
    assert.match(html, /\/ramstask\/u1\/retire/);
    assert.doesNotMatch(html, /id="task-edit"/);
    assert.match(html, /Reason: Cover/);
  });
});

describe('task library review reminders', () => {
  let saved; let calls; let query;
  beforeEach(() => {
    saved = { INTERNAL: mdb.INTERNAL, REST: mdb.REST, ensure: taskService.ensureSystemTask, resolve: taskService.resolveStaleSystemTasks, enqueue: notificationService.enqueue };
    calls = [];
    taskService.ensureSystemTask = mock.fn(async (a) => { calls.push(a); return { created: 1, updated: 0, skipped: 0 }; });
    taskService.resolveStaleSystemTasks = mock.fn(async () => 0);
    notificationService.enqueue = mock.fn(async () => ({}));
    const chain = (v) => ({ select: () => ({ lean: async () => v }), lean: async () => v });
    mdb.INTERNAL = {
      ramsTask: { find: (q) => { query = q; return chain([{ _id: oid(), uuid: 't1', title: 'Tree felling', version: 2, reviewDate: days(-1) }]); } },
      user: { find: () => chain([{ _id: 'admin1', email: 'a@example.test', emailVerified: true }]), findOne: () => { throw new Error('no holder'); } },
    };
    mdb.REST = {};
  });
  afterEach(() => {
    mdb.INTERNAL = saved.INTERNAL; mdb.REST = saved.REST;
    taskService.ensureSystemTask = saved.ensure; taskService.resolveStaleSystemTasks = saved.resolve;
    notificationService.enqueue = saved.enqueue;
  });

  it('reminds H&S about approved tasks past their review date', async () => {
    const stats = await svc.checkExpiriesAndCreateTasks();
    assert.equal(stats.errors, 0);
    assert.equal(query.status, 'Approved');
    assert.equal(calls.length, 1);
    assert.equal(calls[0].title, '[EXPIRED] RAMS task review: Tree felling v2 – task library');
    assert.ok(calls[0].systemKey.startsWith('ramstask:'));
    assert.deepEqual(calls[0].userIds.map(String), ['admin1']);
    assert.ok(svc.PREFIXES.includes('ramstask:'));
  });
});

describe('ramsTask generic routes', () => {
  it('offers no bulk delete (only drafts may be deleted)', async () => {
    const { canBulkDelete } = await import('../mongoose/services/bulkDeleteService.js');
    const Model = { schema: { path: (p) => p === 'uuid' } };
    assert.equal(canBulkDelete('INTERNAL', 'ramsTask', Model, { customRoutes: ['create', 'update', 'delete'] }), false);
    assert.equal(canBulkDelete('INTERNAL', 'ramsTask', Model, {}), true);
  });
});
