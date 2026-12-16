import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import learning from '../mongoose/services/learningService.js';
import config from '../mongoose/config/learningConfig.js';
import * as staffologyMode from '../services/staffologyModeService.js';
import accessGroups from '../mongoose/config/accessGroupsConfig.js';
import rbac from '../mongoose/config/rolePermissionsConfig.js';

const { patternToRegExp, visibleJobs, jobFor, stepsMatching, tipsFor, nextMine, canSeeStep, doersOf } = learning;

const admin = { role: 'admin' };
const employee = { role: 'employee' };

/** Staffology mode is off unless a key is saved and its test passed. */
function staffologyOff() {
  delete process.env.STAFFOLOGY_API_KEY;
  delete process.env.STAFFOLOGY_EMPLOYER_ID;
  staffologyMode._setFingerprintForTest(null);
}
function staffologyOn() {
  process.env.STAFFOLOGY_API_KEY = 'test-key';
  process.env.STAFFOLOGY_EMPLOYER_ID = 'test-employer';
  staffologyMode._setFingerprintForTest(staffologyMode.fingerprint());
}

beforeEach(() => {
  staffologyOff();
  delete process.env.MODULE_JOB_REGISTER;
});
afterEach(() => {
  staffologyOff();
  delete process.env.MODULE_JOB_REGISTER;
});

describe('patternToRegExp', () => {
  it('handles optional parameters and is anchored', () => {
    const re = patternToRegExp('/weekly-flow/:year?/:week?');
    assert.ok(re.test('/weekly-flow'));
    assert.ok(re.test('/weekly-flow/2026'));
    assert.ok(re.test('/weekly-flow/2026/50'));
    assert.ok(!re.test('/weekly-flow/2026/50/record'));
    assert.ok(!re.test('/x/weekly-flow'));
  });

  it('lets an optional parameter take a literal segment (Express does too)', () => {
    assert.ok(patternToRegExp('/weekly-sheet/:monday?').test('/weekly-sheet/import'));
  });

  it('handles a parameter with a list of allowed values', () => {
    const re = patternToRegExp('/attendance/person/:kind(employee|subcontractor)/:uuid');
    assert.ok(re.test('/attendance/person/employee/abc'));
    assert.ok(re.test('/attendance/person/subcontractor/abc'));
    assert.ok(!re.test('/attendance/person/x/abc'));
  });

  it('escapes literal characters', () => {
    const re = patternToRegExp('/a.b/:id');
    assert.ok(re.test('/a.b/1'));
    assert.ok(!re.test('/axb/1'));
  });
});

describe('stepsMatching', () => {
  it('prefers the more specific pattern', () => {
    assert.deepEqual(stepsMatching('/weekly-sheet/import'), [{ jobId: 'weekly-attendance', stepId: 'import' }]);
    assert.deepEqual(stepsMatching('/job-register/import'), [{ jobId: 'job-register', stepId: 'import' }]);
  });

  it('matches pages with parameters', () => {
    assert.deepEqual(stepsMatching('/weekly-sheet/2026-12-14'), [{ jobId: 'weekly-attendance', stepId: 'plan' }]);
    const flow = stepsMatching('/weekly-flow/2026/50').map((m) => m.stepId);
    assert.deepEqual(flow, ['sites-and-people', 'days-worked', 'approve', 'staffology']);
    const entry = stepsMatching('/paperless/ocr/123/entry?x=1').map((m) => m.stepId);
    assert.deepEqual(entry, ['compare', 'layout', 'reviewed']);
  });

  it('never matches an off-app step and returns nothing for unknown pages', () => {
    assert.deepEqual(stepsMatching('/nowhere'), []);
    assert.ok(!stepsMatching('/paperless/queues/statements').some((m) => m.stepId === 'arrives'));
  });
});

describe('visibleJobs', () => {
  it('shows an employee the weekly attendance job with only confirm-days as theirs', () => {
    const jobs = visibleJobs(employee);
    assert.deepEqual(jobs.map((j) => j.id), ['weekly-attendance']);
    const mine = jobs[0].steps.filter((s) => s.mine).map((s) => s.id);
    assert.deepEqual(mine, ['confirm-days']);
    // Other people's steps stay, but admin-only ones do not.
    assert.ok(jobs[0].steps.some((s) => s.id === 'plan' && s.mine === false));
    assert.ok(!jobs[0].steps.some((s) => s.id === 'import'));
  });

  it('shows nothing to a person with no role', () => {
    assert.deepEqual(visibleJobs({ role: 'none' }), []);
    assert.deepEqual(visibleJobs(null), []);
  });

  it('drops the Staffology step outside Staffology mode', () => {
    const job = visibleJobs(admin).find((j) => j.id === 'weekly-attendance');
    assert.ok(!job.steps.some((s) => s.id === 'staffology'));
  });

  it('keeps the Staffology step in Staffology mode', () => {
    staffologyOn();
    const job = visibleJobs(admin).find((j) => j.id === 'weekly-attendance');
    assert.ok(job.steps.some((s) => s.id === 'staffology' && s.mine));
  });

  it('hides a job whose module is switched off', () => {
    process.env.MODULE_JOB_REGISTER = 'false';
    assert.ok(!visibleJobs(admin).some((j) => j.id === 'job-register'));
    assert.equal(jobFor(admin, 'job-register'), null);
  });

  it('reads job roles through rbac, with or without the values flag', () => {
    const step = { id: 's', title: 't', text: 't', access: { roles: ['admin'], groups: [{ group: 'siteOps', level: 'approve', project: true }] }, route: { method: 'GET', path: '/daily/:date?' }, open: '/daily' };
    // canSeeValues makes the compiled role siteManager+values.
    assert.equal(canSeeStep({ role: 'none', roles: ['siteManager'], canSeeValues: true }, step), true);
    assert.equal(canSeeStep({ role: 'none', roles: ['siteManager'] }, step), true);
    assert.equal(canSeeStep({ role: 'none' }, step), false);
  });

  it('lists who does a step from its access, job roles included', () => {
    const job = jobFor(admin, 'weekly-attendance');
    const confirm = job.steps.find((s) => s.id === 'confirm-days');
    assert.deepEqual([...doersOf(confirm)].sort(), ['admin', 'employee', 'subcontractor']);
    const plan = job.steps.find((s) => s.id === 'plan');
    assert.deepEqual([...doersOf(plan)].sort(), ['accountant', 'admin', 'contractsManager', 'director']);
  });

  it('a Site-Manager-only user approves on the daily page, not the weekly flow', () => {
    const job = jobFor(admin, 'weekly-attendance');
    const siteManager = { role: 'none', roles: ['siteManager'] };
    const siteApprove = job.steps.find((s) => s.id === 'site-approve');
    assert.equal(canSeeStep(siteManager, siteApprove), true);
    assert.equal(canSeeStep({ ...siteManager, canSeeValues: true }, siteApprove), true);
    assert.ok(doersOf(siteApprove).includes('siteManager'));
    assert.equal(canSeeStep({ role: 'none', roles: ['supervisor'] }, siteApprove), false);
    assert.equal(canSeeStep(employee, siteApprove), false);
    for (const id of ['confirm-days', 'approve']) {
      const step = job.steps.find((s) => s.id === id);
      assert.equal(canSeeStep(siteManager, step), false, id);
      assert.equal(canSeeStep({ ...siteManager, canSeeValues: true }, step), false, `${id} (values)`);
      assert.ok(!doersOf(step).includes('siteManager'), `${id}: siteManager named as a doer`);
    }
    assert.equal(canSeeStep({ role: 'none', roles: ['supervisor'] }, job.steps.find((s) => s.id === 'confirm-days')), false);
  });

  it('names as doers only roles the route table lets open the page and an action', () => {
    const job = jobFor(admin, 'weekly-attendance');
    const approve = job.steps.find((s) => s.id === 'approve');
    for (const slug of doersOf(approve)) {
      const probe = slug === 'admin' ? { role: 'admin' } : { role: 'none', roles: [slug] };
      assert.equal(canSeeStep(probe, approve), true, slug);
    }
  });

  describe('when a company edits its job roles', () => {
    afterEach(() => { accessGroups.applyJobRoleOverrides([]); rbac.recompileJobRoles(); });

    it('offers a new custom role the steps its grants can do', () => {
      accessGroups.applyJobRoleOverrides([{ slug: 'planner', custom: true, label: 'Planner', description: '', values: 'never', grants: [{ group: 'siteOps', level: 'edit' }] }]);
      rbac.recompileJobRoles();
      const planner = { role: 'none', roles: ['planner'], customPermissions: {} };
      const job = jobFor(planner, 'weekly-attendance');
      assert.ok(job, 'the planner is offered the weekly attendance job');
      assert.deepEqual(job.steps.filter((s) => s.mine).map((s) => s.id), ['plan', 'sites-and-people', 'days-worked']);
      assert.ok(doersOf(job.steps.find((s) => s.id === 'plan')).includes('planner'));
    });

    it('stops offering a role a job whose grant it lost', () => {
      const def = accessGroups.jobRoles.quantitySurveyor;
      accessGroups.applyJobRoleOverrides([{ slug: 'quantitySurveyor', ...def, grants: [{ group: 'cis', level: 'view' }] }]);
      rbac.recompileJobRoles();
      assert.equal(jobFor({ role: 'none', roles: ['quantitySurveyor'] }, 'job-register'), null);
    });
  });

  it('checks the route table too: a step the global table closes is not the person\'s', () => {
    // /weekly-flow is in the route table; a made-up primary role in access is still refused there.
    const step = { id: 's', title: 't', text: 't', access: { roles: ['client'] }, route: { method: 'GET', path: '/weekly-flow/:year?/:week?' }, open: '/weekly-flow' };
    assert.equal(canSeeStep({ role: 'client' }, step), false);
  });
});

describe('jobFor', () => {
  it('is null for a job the person may not see, or one that does not exist', () => {
    assert.equal(jobFor(employee, 'statements'), null);
    assert.equal(jobFor(admin, 'nope'), null);
  });

  it('gives an admin every step of a job', () => {
    const job = jobFor(admin, 'statements');
    assert.deepEqual(job.steps.map((s) => s.id), ['arrives', 'queue', 'compare', 'layout', 'reviewed']);
    assert.ok(job.steps.every((s) => s.mine));
  });
});

describe('canSeeStep', () => {
  it('keeps admin-only steps for admins', () => {
    const step = { id: 's', title: 't', text: 't', roles: ['employee'], adminOnly: true, route: { method: 'GET', path: '/weekly-sheet/import' } };
    assert.equal(canSeeStep(employee, step), false);
    assert.equal(canSeeStep(admin, step), true);
  });
});

describe('nextMine', () => {
  const job = {
    steps: [
      { id: 'a', offApp: true, mine: true },
      { id: 'b', mine: true },
      { id: 'c', mine: false },
      { id: 'd', offApp: true, mine: true },
      { id: 'e', mine: true },
    ],
  };
  it('skips off-app steps and other people\'s steps', () => {
    assert.equal(nextMine(job, -1, 1), 1);
    assert.equal(nextMine(job, 1, 1), 4);
    assert.equal(nextMine(job, 4, 1), -1);
    assert.equal(nextMine(job, 4, -1), 1);
    assert.equal(nextMine(job, 1, -1), -1);
  });
});

describe('tipsFor', () => {
  it('gives the tips for a page, minus dismissed ones and ones not for the person', () => {
    assert.deepEqual(tipsFor(admin, '/weekly-sheet/2026-12-14', []).map((t) => t.id), ['copy-day']);
    assert.deepEqual(tipsFor(admin, '/weekly-sheet/2026-12-14', ['copy-day']), []);
    assert.deepEqual(tipsFor(employee, '/weekly-flow/2026/50', []), []);
    assert.deepEqual(tipsFor(admin, '/weekly-flow/2026/50', []).map((t) => t.id), ['copy-previous']);
  });

  it('keeps the copy-day tip off /weekly-sheet/import (a more specific page)', () => {
    assert.deepEqual(tipsFor(admin, '/weekly-sheet/import', []), []);
    assert.deepEqual(tipsFor(admin, '/weekly-sheet', []).map((t) => t.id), ['copy-day']);
  });
});

describe('learningConfig', () => {
  const RESERVED = ['guide', 'mode', 'step', 'stop', 'tips'];
  it('has unique ids, known areas and no reserved job ids', () => {
    const areaIds = new Set(config.AREAS.map((a) => a.id));
    const jobIds = config.JOBS.map((j) => j.id);
    assert.equal(new Set(jobIds).size, jobIds.length);
    for (const job of config.JOBS) {
      assert.ok(!RESERVED.includes(job.id), job.id);
      assert.ok(areaIds.has(job.area), job.id);
      const stepIds = job.steps.map((s) => s.id);
      assert.equal(new Set(stepIds).size, stepIds.length, job.id);
      for (const step of job.steps) {
        const a = step.access;
        assert.ok(a && Array.isArray(a.roles) && a.roles.includes('admin'), `${job.id}/${step.id}`);
        assert.ok(!('roles' in step), `${job.id}/${step.id}: job roles go in access.groups, not a role list`);
        assert.ok(a.roles.every((r) => !accessGroups.jobRoles[r]), `${job.id}/${step.id}: no job role names in access.roles`);
        assert.ok(step.offApp || step.route?.method === 'GET', `${job.id}/${step.id}`);
      }
    }
  });

  it('never has a Site Manager doing a step they are not in the access for', () => {
    // job-register/won only assigns a Site Manager to the contract; nobody
    // called Site Manager acts in it, so it is exempt. A step "has" Site
    // Manager when rbac lets a Site-Manager-only person do it.
    const EXEMPT = new Set(['job-register/won']);
    const siteManagers = [
      { role: 'none', roles: ['siteManager'], customPermissions: {} },
      { role: 'none', roles: ['siteManager'], canSeeValues: true, customPermissions: {} },
    ];
    const hasSiteManager = (step) => siteManagers.some((u) => canSeeStep(u, step));
    for (const job of config.JOBS) {
      for (const step of job.steps) {
        const key = `${job.id}/${step.id}`;
        if (EXEMPT.has(key) || hasSiteManager(step)) continue;
        assert.ok(!/site manager/i.test(`${step.title} ${step.text}`), key);
      }
    }
    for (const tip of config.TIPS) {
      const asStep = { id: tip.id, access: tip.access, route: { method: 'GET', path: tip.path } };
      if (!hasSiteManager(asStep)) assert.ok(!/site manager/i.test(tip.text), tip.id);
    }
  });

  it('carries no business data', () => {
    const text = JSON.stringify(config);
    assert.ok(!text.includes('£'));
    assert.ok(!text.includes('@'));
    assert.ok(!/\d{4,}/.test(text));
  });
});
