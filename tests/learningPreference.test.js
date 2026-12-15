import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import mdb from '../mongoose/services/mongooseDatabaseService.js';
import learningPreference from '../mongoose/services/learningPreferenceService.js';
import { JOBS } from '../mongoose/config/learningConfig.js';

/** In-memory stand-in for the learningPreference model (same style as navPreference.test.js). */
let docs = [];
function storeModel() {
  const match = (q) => (d) => String(d.userId) === String(q.userId);
  return {
    findOne: (q) => ({ lean: async () => { const d = docs.find(match(q)); return d ? structuredClone(d) : null; } }),
    findOneAndUpdate: async (q, update) => {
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

beforeEach(() => {
  docs = [];
  mdb.INTERNAL = { ...mdb.INTERNAL, learningPreference: storeModel() };
});

describe('learning preference', () => {
  it('has defaults without a document or a database', async () => {
    const empty = { enabled: false, activeJob: null, activeStep: null, completedJobs: [], dismissedTips: [] };
    assert.deepEqual(await learningPreference.get('u-1'), empty);
    mdb.INTERNAL = { ...mdb.INTERNAL, learningPreference: null };
    assert.deepEqual(await learningPreference.get('u-1'), empty);
    await assert.rejects(() => learningPreference.setEnabled('u-1', true), /unavailable/);
  });

  it('turning it off clears the active job', async () => {
    await learningPreference.setEnabled('u-1', true);
    await learningPreference.start('u-1', 'statements', 'x');
    let p = await learningPreference.get('u-1');
    assert.equal(p.enabled, true);
    assert.equal(p.activeJob, 'statements');
    await learningPreference.setEnabled('u-1', false);
    p = await learningPreference.get('u-1');
    assert.equal(p.enabled, false);
    assert.equal(p.activeJob, null);
    assert.equal(p.activeStep, null);
  });

  it('moveTo and stop change the step and the job', async () => {
    await learningPreference.start('u-1', 'j', 's1');
    await learningPreference.moveTo('u-1', 's2');
    assert.equal((await learningPreference.get('u-1')).activeStep, 's2');
    await learningPreference.stop('u-1');
    const p = await learningPreference.get('u-1');
    assert.equal(p.activeJob, null);
    assert.equal(p.activeStep, null);
  });

  it('complete stores the job once and clears the active job', async () => {
    await learningPreference.start('u-1', 'j', 's1');
    await learningPreference.complete('u-1', 'j');
    await learningPreference.complete('u-1', 'j');
    const p = await learningPreference.get('u-1');
    assert.deepEqual(p.completedJobs, ['j']);
    assert.equal(p.activeJob, null);
  });

  it('dismissTip stores the tip once', async () => {
    await learningPreference.dismissTip('u-1', 't');
    await learningPreference.dismissTip('u-1', 't');
    assert.deepEqual((await learningPreference.get('u-1')).dismissedTips, ['t']);
  });
});

describe('current', () => {
  it('is null when nothing is active', async () => {
    assert.equal(await learningPreference.current(admin), null);
  });

  it('resolves the job, step index and step for a person who can see them', async () => {
    const job = JOBS.find((j) => j.id === 'statements');
    assert.ok(job, 'statements job exists');
    await learningPreference.start('u-1', 'statements', job.steps[1].id);
    const c = await learningPreference.current(admin);
    assert.equal(c.job.id, 'statements');
    assert.equal(c.stepIndex, 1);
    assert.equal(c.step.id, job.steps[1].id);
  });

  it('stops cleanly when the person can no longer see the job', async () => {
    await learningPreference.start('u-2', 'statements', 'anything');
    assert.equal(await learningPreference.current(employee), null);
    const p = await learningPreference.get('u-2');
    assert.equal(p.activeJob, null);
    assert.equal(p.activeStep, null);
  });

  it('moves on to the next own step when the active one is no longer theirs', async () => {
    const accountant = { _id: 'u-3', role: 'accountant', customPermissions: {} };
    // confirm-days is not an accountant's step; days-worked is.
    await learningPreference.start('u-3', 'weekly-attendance', 'confirm-days');
    const c = await learningPreference.current(accountant);
    assert.equal(c.step.id, 'days-worked');
    assert.equal(c.step.mine, true);
    assert.equal((await learningPreference.get('u-3')).activeStep, 'days-worked');
  });

  it('moves past an off-app active step, and stops when no own step is left', async () => {
    await learningPreference.start('u-1', 'statements', 'arrives');
    assert.equal((await learningPreference.current(admin)).step.id, 'queue');
    // An employee's last own step is confirm-days; approve is not theirs.
    await learningPreference.start('u-2', 'weekly-attendance', 'approve');
    assert.equal(await learningPreference.current(employee), null);
    assert.equal((await learningPreference.get('u-2')).activeJob, null);
  });

  it('stops cleanly when the step is gone', async () => {
    await learningPreference.start('u-1', 'statements', 'no-such-step');
    assert.equal(await learningPreference.current(admin), null);
    assert.equal((await learningPreference.get('u-1')).activeJob, null);
  });
});
