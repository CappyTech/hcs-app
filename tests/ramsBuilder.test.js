import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import ejs from 'ejs';
import ramsModel from '../mongoose/models/mongoose/INTERNAL/rams.js';
import {
  CHECKLIST, OPENING_STEPS, CLOSING_STEPS, applyTasks, snapshotTask, requiredPpe, requiredAssessments, needsRescuePlan,
  substancesOf, syncChecklistRows, reviewDateFor, defaultTitle, fullChecklist, parseBuilderForm, approvalProblems,
} from '../mongoose/services/ramsBuilderService.js';
import ramsRoutes from '../mongoose/routes/ramsRoutes.js';
import crudConfig from '../mongoose/config/CRUDControllerConfig.js';
import listConfig from '../mongoose/config/listControllerConfig.js';
import { PROJECT_SCOPE_ROUTES } from '../mongoose/config/accessGroupsConfig.js';

process.env.ENCRYPTION_KEY ||= 'test-key';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const VIEWS = path.join(root, 'mongoose/views/tailwindcss');
const Rams = mongoose.models.ramsBuilderTest || mongoose.model('ramsBuilderTest', ramsModel.schema.clone());
const oid = () => new mongoose.Types.ObjectId();

const felling = {
  _id: oid(), uuid: 'f-1', family: 'fam-fell', version: 2, title: 'Tree felling', scope: 'Fell trees',
  hazards: [{ hazard: 'Falling timber', whoAtRisk: 'Operatives', likelihoodBefore: 4, severityBefore: 5, controls: 'Exclusion zone', likelihoodAfter: 1, severityAfter: 5 }],
  steps: ['Set exclusion zone', 'Fell tree'], ppe: ['Chainsaw PPE', 'Hard hat'], linkedAssessments: ['Noise and vibration'],
  requiredTraining: ['NPORS card'], plant: 'Chainsaw', substances: 'Petrol, bar oil',
};
const climbing = {
  _id: oid(), uuid: 'c-1', family: 'fam-climb', version: 1, title: 'Tree climbing',
  hazards: [{ hazard: 'Fall from height', controls: 'Two anchor points', likelihoodBefore: 3, severityBefore: 5, likelihoodAfter: 1, severityAfter: 5 }],
  steps: ['Climb'], ppe: ['Harness', 'Hard hat'], linkedAssessments: ['Rescue plan'], substances: 'Petrol',
};

const allNo = CHECKLIST.map((q) => ({ key: q.key, answer: 'no', note: '' }));
const emergency = { aeName: 'A', aeAddress: 'B', accessRoute: 'C', welfareLocation: 'D', firstAidLocation: 'E', assemblyPoint: 'F' };
const author = { _id: oid(), role: 'employee' };
const approver = { _id: oid(), role: 'employee' };

function readyRams() {
  const built = applyTasks({}, [felling]);
  return {
    builder: true, status: 'Draft', preparedBy: author._id, ...built,
    tasks: built.tasks.map((t) => ({ ...t, checked: true })), checklist: allNo,
  };
}

describe('RAMS builder: tasks', () => {
  it('snapshots a library task at its version, rows marked library', () => {
    const { ref, rows } = snapshotTask(felling);
    assert.equal(ref.family, 'fam-fell');
    assert.equal(ref.version, 2);
    assert.equal(ref.checked, false);
    assert.deepEqual(ref.steps, felling.steps);
    assert.equal(rows[0].source, 'library');
    assert.equal(rows[0].taskFamily, 'fam-fell');
    assert.equal(rows[0].likelihoodBefore, 4);
  });

  it('starts the sequence with the opening steps, task steps, then the closing steps', () => {
    const { sequence } = applyTasks({}, [felling]);
    assert.deepEqual(sequence, [...OPENING_STEPS, 'Set exclusion zone', 'Fell tree', ...CLOSING_STEPS]);
  });

  it('adding a task keeps edits and puts its steps before the closing steps', () => {
    const first = applyTasks({}, [felling]);
    first.tasks[0].checked = true;
    first.hazardRows[0].controls = 'Edited for this site';
    first.sequence.splice(3, 0, 'A site step');
    const next = applyTasks(first, [{ family: 'fam-fell' }, climbing]);
    assert.equal(next.tasks.length, 2);
    assert.equal(next.tasks[0].checked, true);
    assert.equal(next.hazardRows[0].controls, 'Edited for this site');
    assert.equal(next.hazardRows.length, 2);
    assert.ok(next.sequence.includes('A site step'));
    assert.equal(next.sequence.indexOf('Climb'), next.sequence.indexOf(CLOSING_STEPS[0]) - 1);
  });

  it('dropping a task takes its library rows and steps, not site rows or site steps', () => {
    const both = applyTasks({}, [felling, climbing]);
    both.hazardRows.push({ hazard: 'Site thing', source: 'site' });
    both.sequence.push('Site step');
    const after = applyTasks(both, [{ family: 'fam-fell' }]);
    assert.deepEqual(after.tasks.map((t) => t.family), ['fam-fell']);
    assert.ok(!after.hazardRows.some((r) => r.hazard === 'Fall from height'));
    assert.ok(after.hazardRows.some((r) => r.hazard === 'Site thing'));
    assert.ok(!after.sequence.includes('Climb'));
    assert.ok(after.sequence.includes('Site step'));
  });

  it('works out the PPE, assessments, rescue plan and substances the tasks need', () => {
    const { tasks } = applyTasks({}, [felling, climbing]);
    assert.deepEqual(requiredPpe(tasks).sort(), ['Chainsaw PPE', 'Hard hat', 'Harness']);
    assert.ok(requiredAssessments(tasks, []).includes('Rescue plan'));
    assert.equal(needsRescuePlan(tasks), true);
    assert.equal(needsRescuePlan(applyTasks({}, [felling]).tasks), false);
    assert.deepEqual(substancesOf(tasks), ['Petrol', 'bar oil']);
  });

  it('titles the RAMS from the site and tasks', () => {
    assert.equal(defaultTitle({ title: 'Mill Lane' }, [{ title: 'A' }, { title: 'B' }]), 'Mill Lane: A and B');
    assert.equal(defaultTitle({ title: 'Mill Lane' }, [{ title: 'A' }, { title: 'B' }, { title: 'C' }, { title: 'D' }]), 'Mill Lane: A, B and 2 more');
  });
});

describe('RAMS builder: site checklist', () => {
  it('a Yes adds a site row to score (once); a No takes it away again', () => {
    const yes = allNo.map((c) => (c.key === 'overheadLines' ? { ...c, answer: 'yes', note: 'BT line over the drive' } : c));
    const rows = syncChecklistRows([], yes);
    assert.equal(rows.length, 1);
    assert.equal(rows[0].checklistKey, 'overheadLines');
    assert.match(rows[0].controls, /BT line/);
    assert.equal(syncChecklistRows(rows, yes).length, 1);
    assert.equal(syncChecklistRows(rows, allNo).length, 0);
  });

  it('vulnerable workers add their assessment, not a row; asbestos adds both', () => {
    const answers = allNo.map((c) => (['vulnerable', 'asbestos'].includes(c.key) ? { ...c, answer: 'yes' } : c));
    assert.deepEqual(syncChecklistRows([], answers).map((r) => r.checklistKey), ['asbestos']);
    const needs = requiredAssessments([], answers);
    assert.ok(needs.includes('Young person / new or expectant mother'));
    assert.ok(needs.includes('Asbestos survey'));
  });

  it('lists every question in order, with the answer so far', () => {
    const full = fullChecklist([{ key: 'access', answer: 'yes', note: 'Shared drive' }]);
    assert.equal(full.length, CHECKLIST.length);
    assert.equal(full.find((q) => q.key === 'access').noteText, 'Shared drive');
    assert.equal(full[0].answer, '');
  });
});

describe('RAMS builder: the form', () => {
  const rams = { ...applyTasks({}, [felling]), checklist: allNo };

  it('reads ticks, answers, rows and steps, and keeps the PPE the tasks need', () => {
    const { fields, chosenFamilies, error } = parseBuilderForm({
      title: 'Mill Lane felling',
      taskFamilies: ['fam-fell'],
      'task_fam-fell_checked': '1',
      'task_fam-fell_extra': 'Greenhouse in drop zone',
      cl_access: 'yes', cl_access_note: 'Shared drive',
      hazards: { 0: { hazard: 'Falling timber', source: 'library', taskFamily: 'fam-fell', likelihoodBefore: '4', severityBefore: '5', controls: 'Zone', likelihoodAfter: '1', severityAfter: '5' }, 1: { hazard: '' } },
      sequence: '1. First\n2) Second\n\n',
      ppe: ['Gloves', 'Not PPE'],
      vehicleIds: ['not-an-id', '0123456789abcdef01234567'],
    }, rams);
    assert.equal(error, undefined);
    assert.deepEqual(chosenFamilies, ['fam-fell']);
    assert.equal(fields.tasks[0].checked, true);
    assert.equal(fields.tasks[0].extraHazards, 'Greenhouse in drop zone');
    assert.equal(fields.checklist.find((c) => c.key === 'access').answer, 'yes');
    assert.equal(fields.hazardRows.length, 2, 'the library row plus the checklist row');
    assert.equal(fields.hazardRows[0].taskFamily, 'fam-fell');
    assert.deepEqual(fields.sequence, ['First', 'Second']);
    assert.ok(fields.ppe.includes('Chainsaw PPE') && fields.ppe.includes('Gloves') && !fields.ppe.includes('Not PPE'));
  });

  it('keeps what was ticked by hand apart, so a dropped task takes its required PPE with it', () => {
    const both = { ...applyTasks({}, [felling, climbing]), checklist: allNo };
    const { ppeChosen, assessmentsChosen } = parseBuilderForm({ title: 'Mill Lane', taskFamilies: ['fam-fell'], ppe: ['Gloves'], linkedAssessments: ['Lift plan'] }, both);
    assert.deepEqual(ppeChosen, ['Gloves']);
    assert.deepEqual(assessmentsChosen, ['Lift plan']);
    const remaining = applyTasks(both, [{ family: 'fam-fell' }]).tasks;
    const ppe = [...new Set([...requiredPpe(remaining), ...ppeChosen])];
    assert.ok(!ppe.includes('Harness'), 'Harness went with the climbing task');
    assert.ok(ppe.includes('Chainsaw PPE') && ppe.includes('Gloves'));
  });

  it('an unticked task is not checked', () => {
    const { fields } = parseBuilderForm({ title: 'Mill Lane', taskFamilies: ['fam-fell'] }, rams);
    assert.equal(fields.tasks[0].checked, false);
  });

  it('refuses a short title or a score out of range', () => {
    assert.match(parseBuilderForm({ title: 'x' }, rams).error, /title/);
    assert.match(parseBuilderForm({ title: 'Mill Lane', hazards: [{ hazard: 'x', likelihoodBefore: '9' }] }, rams).error, /1 to 5/);
  });
});

describe('RAMS builder: approval', () => {
  it('a complete RAMS checked by someone else can be approved', () => {
    assert.deepEqual(approvalProblems(readyRams(), { emergency }, approver), []);
  });

  it('needs every task checked and every checklist question answered, a Yes with a note', () => {
    const r = readyRams();
    r.tasks[0].checked = false;
    r.checklist = r.checklist.map((c, i) => (i === 0 ? { ...c, answer: '' } : i === 1 ? { ...c, answer: 'yes', note: '' } : c));
    const problems = approvalProblems(r, { emergency }, approver).join(' ');
    assert.match(problems, /checked for this site/);
    assert.match(problems, /Answer every site checklist question \(1 left\)/);
    assert.match(problems, /needs a note/);
  });

  it('blocks unscored rows, missing controls and a residual Very high', () => {
    const r = readyRams();
    r.hazardRows.push({ hazard: 'Site row', source: 'site', controls: '' });
    r.hazardRows[0] = { ...r.hazardRows[0], likelihoodAfter: 4, severityAfter: 5 };
    const problems = approvalProblems(r, { emergency }, approver).join(' ');
    assert.match(problems, /Score every hazard/);
    assert.match(problems, /needs its controls/);
    assert.match(problems, /Very high/);
  });

  it('needs the site emergency details and, for height work, a rescue plan', () => {
    const r = { ...readyRams(), ...applyTasks({}, [climbing]) };
    r.tasks = r.tasks.map((t) => ({ ...t, checked: true }));
    const problems = approvalProblems(r, { emergency: { aeName: 'A' } }, approver).join(' ');
    assert.match(problems, /emergency details/);
    assert.match(problems, /rescue plan/);
    assert.doesNotMatch(approvalProblems({ ...r, rescuePlan: 'Second climber, rescue kit' }, { emergency }, approver).join(' '), /rescue plan/);
  });

  it('the author can only approve if they are an admin giving a reason', () => {
    const r = readyRams();
    assert.match(approvalProblems(r, { emergency }, author).join(' '), /Someone other than/);
    const admin = { _id: author._id, role: 'admin' };
    assert.match(approvalProblems(r, { emergency }, admin).join(' '), /Give a reason/);
    assert.deepEqual(approvalProblems(r, { emergency }, admin, 'Only one competent person this week'), []);
  });

  it('someone who saved the draft since counts as writing it', () => {
    const r = { ...readyRams(), editedBy: [approver._id] };
    assert.match(approvalProblems(r, { emergency }, approver).join(' '), /Someone other than/);
  });

  it('a kept task must keep at least one of its library hazards', () => {
    const r = readyRams();
    r.hazardRows = r.hazardRows.filter((h) => h.source !== 'library');
    r.hazardRows.push({ hazard: 'Hand-written', source: 'site', likelihoodBefore: 2, severityBefore: 2, likelihoodAfter: 1, severityAfter: 1, controls: 'Care' });
    assert.match(approvalProblems(r, { emergency }, approver).join(' '), /keeps at least one of its library hazards/);
  });

  it('only a draft built RAMS', () => {
    assert.match(approvalProblems({ ...readyRams(), builder: false }, { emergency }, approver).join(' '), /made with the builder/);
    assert.match(approvalProblems({ ...readyRams(), status: 'Approved' }, { emergency }, approver).join(' '), /Only a draft/);
  });

  it('reviews at the site end date or in 12 months, whichever is first', () => {
    const now = new Date('2026-12-06T00:00:00Z');
    assert.equal(reviewDateFor({ endDate: new Date('2027-03-01') }, now).toISOString().slice(0, 10), '2027-03-01');
    assert.equal(reviewDateFor({ endDate: new Date('2028-03-01') }, now).toISOString().slice(0, 10), '2027-12-06');
    assert.equal(reviewDateFor({ endDate: new Date('2026-01-01') }, now).toISOString().slice(0, 10), '2027-12-06');
    assert.equal(reviewDateFor({}, now).toISOString().slice(0, 10), '2027-12-06');
  });
});

describe('RAMS builder: model, routes and pages', () => {
  it('stores a built RAMS', () => {
    const built = readyRams();
    const doc = new Rams({ siteId: oid(), title: 'Mill Lane', ...built });
    assert.equal(doc.validateSync(), undefined);
    assert.equal(doc.hazardRows[0].source, 'library');
  });

  it('a hand-written RAMS still validates without builder parts', () => {
    const doc = new Rams({ siteId: oid(), title: 'Old style', hazards: 'Text', controls: 'Text' });
    assert.equal(doc.validateSync(), undefined);
    assert.equal(doc.tasks, undefined);
  });

  it('guards generic updates of built RAMS', () => {
    const hooks = ramsModel.schema.s.hooks._pres.get('findOneAndUpdate') || [];
    assert.ok(hooks.length >= 1);
  });

  it('keeps builder parts out of the generic form and list, and reads through the record page', () => {
    for (const f of ['tasks', 'hazardRows', 'checklist', 'sequence', 'plant']) {
      assert.ok(crudConfig.rams.hideFields.includes(f), `${f} hidden in the form`);
      assert.ok(listConfig.rams.hideFields.includes(f), `${f} hidden in the list`);
    }
    assert.equal(listConfig.rams.readView, undefined);
    assert.ok(listConfig.rams.page, 'a page config');
  });

  it('has guarded builder routes, reachable by project-scoped site roles', () => {
    const paths = ramsRoutes.stack.map((l) => `${Object.keys(l.route.methods)[0]} ${l.route.path}`);
    for (const p of ['get /rams/build', 'post /rams/build', 'get /rams/build/:uuid', 'post /rams/build/:uuid', 'post /rams/build/:uuid/approve']) {
      assert.ok(paths.includes(p), p);
    }
    for (const l of ramsRoutes.stack) assert.ok(l.route.stack.length >= 2, `${l.route.path} has a guard`);
    assert.ok(paths.indexOf('post /rams/build/:uuid/approve') < paths.indexOf('post /rams/build/:uuid'));
    assert.ok(PROJECT_SCOPE_ROUTES.has('/rams/build'));
  });

  const options = { RAMS_PPE: ['Hard hat', 'Gloves'], LINKED_ASSESSMENTS: ['Rescue plan'], LIKELIHOOD: ['a', 'b', 'c', 'd', 'e'], SEVERITY: ['a', 'b', 'c', 'd', 'e'] };

  it('renders the editor with required PPE locked on and the emergency warning', async () => {
    const r = { uuid: 'r1', title: 'Mill <b>', version: 1, ...applyTasks({}, [felling]), checklist: allNo, ppe: ['Hard hat'] };
    const html = await ejs.renderFile(path.join(VIEWS, 'healthSafety/ramsBuild.ejs'), {
      rams: r, site: { uuid: 's1', title: 'Mill Lane', location: 'Here' }, cdm: { roleLabel: 'Sole contractor', notifiable: false },
      emergencyMissing: ['Nearest A&E'], library: [felling, climbing], vehicles: [{ _id: 'v1', label: 'AB12 CDE – Ford Ranger' }],
      checklist: fullChecklist(allNo), rows: r.hazardRows, requiredPpe: ['Hard hat'], requiredAssessments: [], needsRescuePlan: true,
      substances: ['Petrol'], options, csrfToken: 't',
    });
    assert.match(html, /Mill &lt;b&gt;/);
    assert.match(html, /id="rams-emergency-missing"/);
    assert.match(html, /value="Hard hat" checked disabled/);
    assert.match(html, /name="rescuePlan"/);
    assert.match(html, /AB12 CDE/);
    assert.equal((html.match(/name="taskFamilies" value="fam-fell"/g) || []).length, 1, 'a chosen task posts its family once');
  });

  it('renders the read page: approval problems for a built draft, legacy fields otherwise', async () => {
    process.env.ENCRYPTION_KEY ||= 'test-key';
    const h = await import('./helpers/recordPage.js');
    const { ramsView } = await import('../mongoose/services/ramsViewService.js');
    const draw = async (item, locals) => (await h.renderRecordPage('rams', item, { locals: { ramsView, ...locals } })).html;
    const r = { uuid: 'r1', title: 'Mill Lane', status: 'Draft', version: 1, builder: true, ...applyTasks({}, [felling]), checklist: allNo };
    const common = { preparedByName: 'a', approvedByName: '', site: { uuid: 's1', title: 'Mill Lane' }, checklist: fullChecklist(allNo), substances: [], csrfToken: 't' };
    const html = await draw(r, {
      ...common, built: true, hazardRows: r.hazardRows, approvalProblems: ['Answer every question.'], canApproveRams: true, canEditRams: true,
    });
    assert.match(html, /id="rams-approve"/);
    assert.match(html, /Answer every question/);
    assert.match(html, /id="rams-open-builder"/);
    assert.match(html, /id="rams-hazards"/);
    assert.doesNotMatch(html, /id="section-handwritten"/, 'a built RAMS has no hand-written card');
    const legacy = await draw({ uuid: 'r2', title: 'Old', status: 'Approved', hazards: 'Old hazards text' }, { ...common, built: false });
    assert.match(legacy, /Old hazards text/);
    assert.match(legacy, /href="\/rams\/r2\/edit"/);
    assert.doesNotMatch(legacy, /rams-approve/);
    assert.doesNotMatch(legacy, /id="rams-hazards"/);
  });

  it('lets a built RAMS be archived only while it is a draft, and opens no generic editor on it', async () => {
    process.env.ENCRYPTION_KEY ||= 'test-key';
    const h = await import('./helpers/recordPage.js');
    const { ramsView } = await import('../mongoose/services/ramsViewService.js');
    const archive = { archivable: true, archived: false, canArchive: true, archiveUrl: '/rams/x/archive', restoreUrl: '', purgeUrl: '' };
    const draw = async (item) => (await h.renderRecordPage('rams', item, { archive, locals: { ramsView, built: !!item.builder } })).recordPage.header;
    const approved = await draw({ uuid: 'r3', title: 'A', status: 'Approved', builder: true });
    assert.equal(approved.archive, null);
    assert.equal(approved.fullEdit, null);
    const draft = await draw({ uuid: 'r4', title: 'B', status: 'Draft', builder: true });
    assert.ok(draft.archive);
    const hand = await draw({ uuid: 'r5', title: 'C', status: 'Approved' });
    assert.ok(hand.archive);
    assert.ok(hand.fullEdit);
    const { fm, mdb } = await h.loadModels();
    const config = fm.mergedConfigFor('rams');
    const sections = (await import('../mongoose/services/sectionService.js')).sectionsOf(mdb.INTERNAL.rams, config);
    for (const sec of sections) assert.equal(await sec.canEdit({}, { builder: true }), false, sec.key);
  });
});
