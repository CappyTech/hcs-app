/**
 * healthService — the public GET /health check, for an outside uptime monitor.
 *
 *   200 { status: 'ok', checks }
 *   503 { status: 'degraded', checks }   checks = { database, scheduler, failingJobs, stuckJobs, outboxBacklog }
 *
 * 503 means the app itself is down or wedged: a database connection down, the
 * scheduler not started, a job stuck, or the outbox behind (alerts can't get
 * out). A job that merely failed its last run is counted but stays 200: it
 * already raises its own job-failed alert, and an uptime monitor would
 * otherwise page for a one-off feed error.
 *
 * Only booleans and counts: no job names, hosts, versions, error text or
 * business data, because anyone can call it. Answered before the request
 * blocklist, the session and the rate limiter (app.js), and cached for 30
 * seconds so a busy monitor costs one indexed query a half-minute.
 *
 * /healthz stays as it was (loopback only, database connections only): the
 * Docker healthcheck uses it, and a failing job must never restart the
 * container.
 */

import mdb from '../mongoose/services/mongooseDatabaseService.js';
import scheduler from '../mongoose/services/jobSchedulerService.js';
import { setting } from '../mongoose/config/alertTypesConfig.js';

const MINUTE = 60_000;
export const CACHE_MS = 30_000;
const CORE_NAMESPACES = ['REST', 'INTERNAL', 'PAPERLESS'];

/**
 * Is the notification outbox behind? True when an item that was due to go
 * out more than ALERT_OUTBOX_LATE_MINUTES ago is still pending (retries with
 * backoff are not due yet, so they don't count). An unreadable outbox counts
 * as behind: nothing can say the messages are going out.
 */
async function outboxBehind(db, now) {
  const Notification = db.INTERNAL?.notification;
  if (!Notification) return false;
  try {
    const cutoff = new Date(now - setting('ALERT_OUTBOX_LATE_MINUTES') * MINUTE);
    const late = await Notification.exists({ status: 'pending', nextAttemptAt: { $lte: cutoff } }).maxTimeMS(2000);
    return Boolean(late);
  } catch {
    return true;
  }
}

/** Work the health out now (no cache). */
export async function computeHealth({ db = mdb, jobs = scheduler, now = Date.now() } = {}) {
  const database = CORE_NAMESPACES.every((ns) => db[ns]?.connection?.readyState === 1);
  const summary = jobs.healthSummary(now);
  const outboxBacklog = database ? await outboxBehind(db, now) : false;
  const checks = {
    database,
    scheduler: Boolean(summary.started),
    failingJobs: Number(summary.failing) || 0,
    stuckJobs: Number(summary.stuck) || 0,
    outboxBacklog,
  };
  const ok = checks.database && checks.scheduler && checks.stuckJobs === 0 && !checks.outboxBacklog;
  return { status: ok ? 'ok' : 'degraded', checks };
}

let cache = null; // { at, value }
let inflight = null;

/** The health, cached for CACHE_MS; concurrent callers share one check. */
export async function getHealth({ now = Date.now(), ...deps } = {}) {
  if (cache && now - cache.at < CACHE_MS) return cache.value;
  if (inflight) return inflight;
  inflight = computeHealth({ ...deps, now })
    .then((value) => { cache = { at: now, value }; return value; })
    .finally(() => { inflight = null; });
  return inflight;
}

/** Express handler for GET /health. */
export async function handler(req, res) {
  res.setHeader('Cache-Control', 'no-store');
  try {
    const value = await getHealth();
    res.status(value.status === 'ok' ? 200 : 503).json(value);
  } catch {
    res.status(503).json({ status: 'degraded' });
  }
}

export function _resetForTests() {
  cache = null;
  inflight = null;
}

export default { computeHealth, getHealth, handler, CACHE_MS, _resetForTests };
