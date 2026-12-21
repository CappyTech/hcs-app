import logger from '../../services/loggerService.js';
import auditContext from './auditContextService.js';
import modules from '../../services/moduleService.js';

/**
 * Central background-job scheduler.
 *
 * Every periodic task in the app registers here instead of owning its own
 * setInterval. The scheduler provides per-job status (last run, duration,
 * outcome, error), a concurrency guard so a slow run is never overlapped by
 * the next tick, and manual triggering for the admin jobs page (/admin/jobs).
 */

const jobs = new Map();
let started = false;
let watchdog = null;

// A run still going after this long is stuck: 3× the job's interval, never
// less than 15 minutes and never more than 6 hours (a daily job hung for
// three days would otherwise go unnoticed). Manual-only jobs use 6 hours.
const MINUTE = 60_000;
const STUCK_MIN_MS = 15 * MINUTE;
const STUCK_MAX_MS = 6 * 60 * MINUTE;
function stuckLimitMs(job) {
  if (!job.intervalMs) return STUCK_MAX_MS;
  return Math.min(STUCK_MAX_MS, Math.max(STUCK_MIN_MS, 3 * job.intervalMs));
}
const isStuck = (job, now) => job.running && job.runStartedAt != null && now - job.runStartedAt > stuckLimitMs(job);

/**
 * Register a job. Must be called before start().
 *
 * @param {string} name      – unique slug, e.g. 'session-cleanup'
 * @param {object} def
 * @param {string} def.description – human-readable summary for the admin UI
 * @param {number|null} def.intervalMs – how often to run, or null for a
 *                                       manual-only job (run via /admin/jobs)
 * @param {number} [def.initialDelayMs=10000] – delay before the first run
 * @param {Function} def.run       – async () => result (result is kept for status)
 */
function register(name, { description, intervalMs = null, initialDelayMs = 10_000, run }) {
  if (jobs.has(name)) {
    throw new Error(`[jobScheduler] Job already registered: ${name}`);
  }
  if (typeof run !== 'function') {
    throw new Error(`[jobScheduler] Job ${name} requires run()`);
  }
  jobs.set(name, {
    name,
    description: description || '',
    intervalMs,
    initialDelayMs,
    run,
    handle: null,
    initialHandle: null,
    running: false,
    runStartedAt: null,
    stuckReported: false,
    lastRunAt: null,
    lastDurationMs: null,
    lastOutcome: null, // 'ok' | 'error'
    lastError: null,
    lastResult: null,
    nextRunAt: null,
    runCount: 0,
    failCount: 0,
  });
}

// Told about every finished run (not skipped ones): { name, ok, error }.
// jobRegistry points it at alertRules.onJobRun. A throwing listener is
// logged and never affects the job.
let runListener = null;
function setRunListener(fn) {
  runListener = typeof fn === 'function' ? fn : null;
}
function report(name, ok, error = null) {
  if (!runListener) return;
  try {
    runListener({ name, ok, error });
  } catch (err) {
    logger.error(`[jobScheduler] run listener failed for ${name}: ${err.message}`);
  }
}

async function execute(job, trigger = 'interval') {
  // A job belonging to a module the company has switched off does nothing.
  if (!modules.isJobEnabled(job.name)) {
    job.lastRunAt = new Date();
    job.lastOutcome = 'skipped';
    job.lastError = null;
    job.lastResult = 'Module switched off';
    return { skipped: true, reason: 'module-off' };
  }
  if (job.running) {
    logger.warn(`[jobScheduler] ${job.name}: previous run still in progress — skipping ${trigger} run`);
    checkStuckJob(job, Date.now());
    return { skipped: true };
  }
  job.running = true;
  job.lastRunAt = new Date();
  const startedAt = Date.now();
  job.runStartedAt = startedAt;
  try {
    // Attribute any DB writes this job makes to a named System actor in the audit log.
    const result = await auditContext.runAs(
      { actorId: null, actorName: `System (${job.name})`, actorEmail: '', ip: '', method: 'JOB', route: job.name },
      () => job.run(),
    );
    job.lastDurationMs = Date.now() - startedAt;
    job.lastOutcome = 'ok';
    job.lastError = null;
    job.lastResult = summarise(result);
    job.runCount++;
    report(job.name, true);
    return { ok: true, result };
  } catch (err) {
    job.lastDurationMs = Date.now() - startedAt;
    job.lastOutcome = 'error';
    job.lastError = err.message || String(err);
    job.failCount++;
    logger.error(`[jobScheduler] ${job.name} failed: ${job.lastError}`, { stack: err.stack });
    report(job.name, false, job.lastError);
    return { ok: false, error: job.lastError };
  } finally {
    job.running = false;
    job.runStartedAt = null;
    job.stuckReported = false;
    if (started && job.handle) {
      job.nextRunAt = new Date(Date.now() + job.intervalMs);
    }
  }
}

// A hung run keeps `running` set, so every later run is skipped and nothing
// ever fails. Once it has run past its limit, report it to the run listener as
// a failure, once per hung run; the run finishing (ok or not) reports again as
// usual, so the alert says it recovered.
function checkStuckJob(job, now) {
  if (!isStuck(job, now) || job.stuckReported) return false;
  job.stuckReported = true;
  const minutes = Math.round((now - job.runStartedAt) / MINUTE);
  const error = `Still running after ${minutes} minutes; later runs are being skipped until it finishes`;
  logger.error(`[jobScheduler] ${job.name}: ${error}`);
  report(job.name, false, error);
  return true;
}

/** Report every job that has become stuck since the last check. Returns how many were reported. */
function checkStuck(now = Date.now()) {
  let n = 0;
  for (const job of jobs.values()) if (checkStuckJob(job, now)) n++;
  return n;
}

/**
 * Counts only, for the public /health route: whether the scheduler has
 * started, how many jobs' last run failed, and how many are stuck. No names.
 */
function healthSummary(now = Date.now()) {
  let failing = 0;
  let stuck = 0;
  for (const job of jobs.values()) {
    if (job.lastOutcome === 'error') failing++;
    if (isStuck(job, now)) stuck++;
  }
  return { started, failing, stuck };
}

// Keep stored results small and JSON-safe for the admin UI
function summarise(result) {
  if (result === undefined || result === null) return null;
  try {
    const json = JSON.stringify(result);
    return json.length > 500 ? json.slice(0, 500) + '…' : JSON.parse(json);
  } catch (_) {
    return String(result).slice(0, 500);
  }
}

/** Start all registered jobs. Idempotent. */
function start() {
  if (started) return;
  started = true;
  for (const job of jobs.values()) {
    if (!job.intervalMs) continue; // manual-only job — never scheduled
    job.initialHandle = setTimeout(() => {
      execute(job, 'initial');
      job.handle = setInterval(() => execute(job), job.intervalMs);
      if (job.handle.unref) job.handle.unref();
      job.nextRunAt = new Date(Date.now() + job.intervalMs);
    }, job.initialDelayMs);
    if (job.initialHandle.unref) job.initialHandle.unref();
    job.nextRunAt = new Date(Date.now() + job.initialDelayMs);
  }
  // Daily jobs only tick once a day, so a separate watchdog notices a stuck
  // run within a minute of it passing its limit.
  watchdog = setInterval(() => checkStuck(), MINUTE);
  if (watchdog.unref) watchdog.unref();
  logger.info(`[jobScheduler] Started ${jobs.size} job(s): ${[...jobs.keys()].join(', ')}`);
}

/** Stop all jobs (used by tests and shutdown). */
function stop() {
  for (const job of jobs.values()) {
    if (job.initialHandle) clearTimeout(job.initialHandle);
    if (job.handle) clearInterval(job.handle);
    job.handle = null;
    job.initialHandle = null;
    job.nextRunAt = null;
  }
  if (watchdog) clearInterval(watchdog);
  watchdog = null;
  started = false;
}

/** Manually run one job now (admin UI). Returns the execution outcome. */
async function runNow(name) {
  const job = jobs.get(name);
  if (!job) throw new Error(`Unknown job: ${name}`);
  return execute(job, 'manual');
}

/** Status snapshot for the admin jobs page. */
function getStatus() {
  return [...jobs.values()].map((j) => ({
    name: j.name,
    description: j.description,
    intervalMs: j.intervalMs,
    running: j.running,
    stuck: isStuck(j, Date.now()),
    lastRunAt: j.lastRunAt,
    lastDurationMs: j.lastDurationMs,
    lastOutcome: j.lastOutcome,
    lastError: j.lastError,
    lastResult: j.lastResult,
    nextRunAt: j.nextRunAt,
    runCount: j.runCount,
    failCount: j.failCount,
  }));
}

/** Test helper: clear the registry. */
function _reset() {
  stop();
  jobs.clear();
}

export default { register, start, stop, runNow, getStatus, setRunListener, checkStuck, healthSummary, stuckLimitMs, _reset };
