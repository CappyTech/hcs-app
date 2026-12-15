import mdb from './mongooseDatabaseService.js';
import learningService from './learningService.js';
import logger from '../../services/loggerService.js';

/**
 * A person's learning state (INTERNAL.learningPreference). Reads never throw:
 * no document or no database means learning is off. Writes throw when there
 * is no database, so a caller can tell the person it did not save.
 */

const Model = () => mdb.INTERNAL?.learningPreference || null;

const DEFAULTS = Object.freeze({ enabled: false, activeJob: null, activeStep: null });

function writable() {
  const M = Model();
  if (!M) throw new Error('Learning preferences are unavailable (no database connection).');
  return M;
}

function update(userId, change) {
  return writable().findOneAndUpdate(
    { userId },
    change,
    { upsert: true, runValidators: true, setDefaultsOnInsert: true },
  );
}

export async function get(userId) {
  const base = { ...DEFAULTS, completedJobs: [], dismissedTips: [] };
  const M = Model();
  if (!M || !userId) return base;
  try {
    const doc = await M.findOne({ userId }).lean();
    if (!doc) return base;
    return {
      enabled: !!doc.enabled,
      activeJob: doc.activeJob || null,
      activeStep: doc.activeStep || null,
      completedJobs: doc.completedJobs || [],
      dismissedTips: doc.dismissedTips || [],
    };
  } catch (err) {
    logger.warn(`[learningPreference] read for ${userId} failed: ${err.message}`);
    return base;
  }
}

export async function setEnabled(userId, on) {
  const $set = on ? { enabled: true } : { enabled: false, activeJob: null, activeStep: null };
  await update(userId, { $set });
}

export async function start(userId, jobId, stepId) {
  await update(userId, { $set: { activeJob: jobId, activeStep: stepId } });
}

export async function moveTo(userId, stepId) {
  await update(userId, { $set: { activeStep: stepId } });
}

export async function stop(userId) {
  await update(userId, { $set: { activeJob: null, activeStep: null } });
}

export async function complete(userId, jobId) {
  await update(userId, { $addToSet: { completedJobs: jobId }, $set: { activeJob: null, activeStep: null } });
}

export async function dismissTip(userId, tipId) {
  await update(userId, { $addToSet: { dismissedTips: tipId } });
}

/**
 * The job and step this person is on, or null. The step is looked up in the
 * job as this person sees it; if the job or step is gone (module off, role
 * changed, removed from config) the stored state is cleared. A step that is
 * no longer the person's own (or is off-app) moves on to their next own step,
 * which is stored; with none left, the job stops.
 */
export async function current(user) {
  const pref = await get(user?._id);
  if (!pref.activeJob) return null;
  const job = learningService.jobFor(user, pref.activeJob);
  let stepIndex = job ? job.steps.findIndex((s) => s.id === pref.activeStep) : -1;
  if (stepIndex >= 0 && (!job.steps[stepIndex].mine || job.steps[stepIndex].offApp)) {
    const to = learningService.nextMine(job, stepIndex, 1);
    if (to >= 0) {
      try {
        await moveTo(user._id, job.steps[to].id);
      } catch (err) {
        logger.warn(`[learningPreference] move for ${user._id} failed: ${err.message}`);
      }
    }
    stepIndex = to;
  }
  if (stepIndex < 0) {
    try {
      await stop(user._id);
    } catch (err) {
      logger.warn(`[learningPreference] stop for ${user._id} failed: ${err.message}`);
    }
    return null;
  }
  return { job, stepIndex, step: job.steps[stepIndex] };
}

export default { get, setEnabled, start, moveTo, stop, complete, dismissTip, current };
