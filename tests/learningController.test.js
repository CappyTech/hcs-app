import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import mdb from '../mongoose/services/mongooseDatabaseService.js';
import learningPreference from '../mongoose/services/learningPreferenceService.js';
import ctrl from '../mongoose/controllers/learningController.js';
import * as staffologyMode from '../services/staffologyModeService.js';

/** In-memory stand-in for the learningPreference model (as in learningPreference.test.js). */
let docs = [];
let writes = 0;
function storeModel() {
  const match = (q) => (d) => String(d.userId) === String(q.userId);
  return {
    findOne: (q) => ({ lean: async () => { const d = docs.find(match(q)); return d ? structuredClone(d) : null; } }),
    findOneAndUpdate: async (q, update) => {
      writes += 1;
      let d = docs.find(match(q));
      if (!d) { d = { ...q, completedJobs: [], dismissedTips: [] }; docs.push(d); }
      Object.assign(d, update.$set || {});
      for (const [k, v] of Object.entries(update.$addToSet || {})) {
        d[k] = d[k] || [];
        if (!d[k].includes(v)) d[k].push(v);
      }
    },
  };
}

const admin = { _id: 'u-1', role: 'admin', customPermissions: {} };
const employee = { _id: 'u-2', role: 'employee', customPermissions: {} };

function fakeReq(user, extra = {}) {
  return { user, params: {}, query: {}, body: {}, xhr: false, flash: () => {}, get: () => undefined, ...extra };
}

function fakeRes() {
  const res = { statusCode: 200 };
  res.render = (view, locals) => { res.view = view; res.locals = locals; return res; };
  res.json = (body) => { res.body = body; return res; };
  res.redirect = (to) => { res.redirectedTo = to; return res; };
  res.status = (code) => { res.statusCode = code; return res; };
  return res;
}

/** Calls a handler; resolves with { res, err } where err is what reached next. */
async function call(handler, req) {
  const res = fakeRes();
  let err;
  await handler(req, res, (e) => { err = e; });
  return { res, err };
}

beforeEach(() => {
  docs = [];
  writes = 0;
  mdb.INTERNAL = { ...mdb.INTERNAL, learningPreference: storeModel() };
  delete process.env.STAFFOLOGY_API_KEY;
  delete process.env.STAFFOLOGY_EMPLOYER_ID;
  staffologyMode._setFingerprintForTest(null);
});

describe('GET /learning', () => {
  it('gives an employee only the weekly attendance job', async () => {
    const { res, err } = await call(ctrl.getIndex, fakeReq(employee));
    assert.equal(err, undefined);
    assert.equal(res.view, 'tailwindcss/learning/index');
    assert.deepEqual(res.locals.jobs.map((j) => j.id), ['weekly-attendance']);
    assert.equal(res.locals.pref.enabled, false);
    assert.ok(Array.isArray(res.locals.areas));
  });
});

describe('GET /learning/:jobId', () => {
  it('sends a job the person may not see to next as a 404', async () => {
    const { res, err } = await call(ctrl.getJob, fakeReq(employee, { params: { jobId: 'statements' } }));
    assert.equal(err?.statusCode, 404);
    assert.equal(res.view, undefined);
  });

  it('renders a job the person may see, with who does the other steps', async () => {
    const { res, err } = await call(ctrl.getJob, fakeReq(employee, { params: { jobId: 'weekly-attendance' } }));
    assert.equal(err, undefined);
    assert.equal(res.view, 'tailwindcss/learning/job');
    assert.equal(res.locals.job.id, 'weekly-attendance');
    const plan = res.locals.job.steps.find((s) => s.id === 'plan');
    assert.equal(plan.mine, false);
    assert.match(plan.who, /Director/);
    assert.doesNotMatch(plan.who, /Admin/);
  });
});

describe('POST /learning/:jobId/start', () => {
  it('starts at the first step of your own and goes to its page', async () => {
    const { res } = await call(ctrl.postStart, fakeReq(employee, { params: { jobId: 'weekly-attendance' } }));
    assert.equal(res.redirectedTo, '/daily');
    const p = await learningPreference.get('u-2');
    assert.equal(p.activeJob, 'weekly-attendance');
    assert.equal(p.activeStep, 'confirm-days');
  });

  it('refuses a forged job with 404 and stores nothing', async () => {
    const { err } = await call(ctrl.postStart, fakeReq(employee, { params: { jobId: 'statements' } }));
    assert.equal(err?.statusCode, 404);
    assert.equal(writes, 0);
  });
});

describe('POST /learning/step', () => {
  it('next on the last step of your own completes the job', async () => {
    await learningPreference.start('u-2', 'weekly-attendance', 'confirm-days');
    const { res, err } = await call(ctrl.postStep, fakeReq(employee, { xhr: true, body: { dir: 'next' } }));
    assert.equal(err, undefined);
    assert.equal(res.body.done, true);
    const p = await learningPreference.get('u-2');
    assert.deepEqual(p.completedJobs, ['weekly-attendance']);
    assert.equal(p.activeJob, null);
  });

  it('next moves to the next step of your own; back returns; back at the first stays', async () => {
    await learningPreference.start('u-1', 'weekly-attendance', 'plan');
    let { res } = await call(ctrl.postStep, fakeReq(admin, { xhr: true, body: { dir: 'next' } }));
    assert.equal(res.body.done, false);
    assert.equal(res.body.step.id, 'sites-and-people');
    assert.equal(res.body.open, '/weekly-flow');
    ({ res } = await call(ctrl.postStep, fakeReq(admin, { xhr: true, body: { dir: 'back' } })));
    assert.equal(res.body.step.id, 'plan');
    ({ res } = await call(ctrl.postStep, fakeReq(admin, { xhr: true, body: { dir: 'back' } })));
    assert.equal(res.body.step.id, 'plan');
    assert.equal((await learningPreference.get('u-1')).activeStep, 'plan');
  });

  it('says when the job passes to someone else before your next step', async () => {
    const accountant = { _id: 'u-3', role: 'accountant', customPermissions: {} };
    await learningPreference.start('u-3', 'weekly-attendance', 'plan');
    const { res } = await call(ctrl.postStep, fakeReq(accountant, { xhr: true, body: { dir: 'next' } }));
    // Plan, sites and people are the accountant's; confirm-days is not.
    assert.equal(res.body.step.id, 'sites-and-people');
    assert.equal(res.body.step.handoff, null);
    const next = await call(ctrl.postStep, fakeReq(accountant, { xhr: true, body: { dir: 'next' } }));
    assert.equal(next.res.body.step.id, 'days-worked');
    assert.match(next.res.body.step.handoff, /passes to someone else/);
    assert.match(next.res.body.step.handoff, /Confirm each day \(/);
    assert.match(next.res.body.step.handoff, /Employee/);
    assert.doesNotMatch(next.res.body.step.handoff, /Plan the week|Admin/);
  });

  it('refuses a step move with no active job', async () => {
    const { err } = await call(ctrl.postStep, fakeReq(employee, { xhr: true, body: { dir: 'next' } }));
    assert.equal(err?.statusCode, 404);
  });
});

describe('handoffBefore', () => {
  const job = {
    steps: [
      { id: 'a', title: 'A', mine: true, access: { roles: ['admin'] } },
      { id: 'b', title: 'Off', mine: false, offApp: true, access: { roles: ['admin', 'employee'] } },
      { id: 'c', title: 'Theirs', mine: false, access: { roles: ['admin', 'employee'] } },
      { id: 'd', title: 'D', mine: true, access: { roles: ['admin'] } },
      { id: 'e', title: 'E', mine: true, access: { roles: ['admin'] } },
    ],
  };
  it('names the other people\'s in-app steps since your previous step, else null', () => {
    assert.equal(ctrl.handoffBefore(job, 0), null);
    assert.equal(ctrl.handoffBefore(job, 3), 'Before this, the job passes to someone else: Theirs (Employee).');
    assert.equal(ctrl.handoffBefore(job, 4), null);
  });
});

describe('POST /learning/tips/:tipId/dismiss', () => {
  it('refuses a forged tip with 404 and stores nothing', async () => {
    const { err } = await call(ctrl.postDismissTip, fakeReq(admin, { params: { tipId: 'forged' } }));
    assert.equal(err?.statusCode, 404);
    assert.equal(writes, 0);
    assert.deepEqual(docs, []);
  });

  it('stores a real tip', async () => {
    const { res } = await call(ctrl.postDismissTip, fakeReq(admin, { xhr: true, params: { tipId: 'copy-day' } }));
    assert.deepEqual(res.body, { dismissed: 'copy-day' });
    assert.deepEqual((await learningPreference.get('u-1')).dismissedTips, ['copy-day']);
  });
});

describe('POST /learning/mode', () => {
  it('switches learning on, as JSON for the script and a redirect for a form', async () => {
    let { res } = await call(ctrl.postMode, fakeReq(employee, { xhr: true, body: { enabled: 'on' } }));
    assert.deepEqual(res.body, { enabled: true });
    assert.equal((await learningPreference.get('u-2')).enabled, true);
    ({ res } = await call(ctrl.postMode, fakeReq(employee, { body: { enabled: 'off' } })));
    assert.equal(res.redirectedTo, '/learning');
    assert.equal((await learningPreference.get('u-2')).enabled, false);
  });
});

describe('POST /learning/mode/:userUuid', () => {
  it('switches it for another person, and 404s for an unknown uuid', async () => {
    const people = [{ _id: 'u-9', uuid: 'abc' }];
    mdb.INTERNAL.user = { findOne: (q) => ({ lean: async () => people.find((p) => p.uuid === q.uuid) || null }) };
    const { res } = await call(ctrl.postModeFor, fakeReq(admin, { params: { userUuid: 'abc' }, body: { enabled: 'on' } }));
    assert.equal(res.redirectedTo, '/learning');
    assert.equal((await learningPreference.get('u-9')).enabled, true);
    const { err } = await call(ctrl.postModeFor, fakeReq(admin, { params: { userUuid: 'nope' }, body: { enabled: 'on' } }));
    assert.equal(err?.statusCode, 404);
  });
});

describe('GET /learning/guide', () => {
  it('says off and does nothing else when learning is off', async () => {
    const { res } = await call(ctrl.getGuide, fakeReq(admin, { query: { path: '/daily' } }));
    assert.deepEqual(res.body, { on: false });
  });

  it('knows whether this page is the active step\'s page', async () => {
    await learningPreference.setEnabled('u-1', true);
    await learningPreference.start('u-1', 'weekly-attendance', 'approve');
    let { res } = await call(ctrl.getGuide, fakeReq(admin, { query: { path: '/weekly-flow/2026/50' } }));
    assert.equal(res.body.on, true);
    assert.deepEqual(res.body.job, { id: 'weekly-attendance', title: 'Do the weekly attendance' });
    assert.equal(res.body.step.id, 'approve');
    assert.equal(res.body.step.here, true);
    assert.ok(res.body.step.index >= 1 && res.body.step.index <= res.body.step.ofMine);
    ({ res } = await call(ctrl.getGuide, fakeReq(admin, { query: { path: '/daily' } })));
    assert.equal(res.body.step.here, false);
    assert.equal(res.body.step.open, '/weekly-flow');
  });

  it('on the page a step is reached from, points at the way in instead', async () => {
    await learningPreference.setEnabled('u-1', true);
    await learningPreference.start('u-1', 'job-register', 'won');
    let { res } = await call(ctrl.getGuide, fakeReq(admin, { query: { path: '/job-register/0b1c2d3e-0000-4000-8000-000000000001' } }));
    assert.equal(res.body.step.here, false);
    assert.equal(res.body.step.way, true);
    assert.deepEqual(res.body.step.targets, ['jr-edit-job']);
    ({ res } = await call(ctrl.getGuide, fakeReq(admin, { query: { path: '/job-register/0b1c2d3e-0000-4000-8000-000000000001/edit' } })));
    assert.equal(res.body.step.here, true);
    assert.equal(res.body.step.way, undefined);
    assert.deepEqual(res.body.step.targets, ['jr-won']);
  });

  it('lists the tips for the page that are not dismissed', async () => {
    await learningPreference.setEnabled('u-1', true);
    let { res } = await call(ctrl.getGuide, fakeReq(admin, { query: { path: '/weekly-sheet' } }));
    assert.equal(res.body.step, null);
    assert.deepEqual(res.body.tips.map((t) => t.id), ['copy-day']);
    await learningPreference.dismissTip('u-1', 'copy-day');
    ({ res } = await call(ctrl.getGuide, fakeReq(admin, { query: { path: '/weekly-sheet' } })));
    assert.deepEqual(res.body.tips, []);
  });
});
