if (!process.env.ENCRYPTION_KEY) process.env.ENCRYPTION_KEY = 'test-key-for-unit-tests-only';
import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

import health from '../services/healthService.js';
import scheduler from '../mongoose/services/jobSchedulerService.js';

/*
 * GET /health: a public check for an outside uptime monitor. 200 when all is
 * well, 503 with booleans and counts when not, and never a job name, host,
 * version or error text.
 */

const up = { connection: { readyState: 1 } };
const NOW = Date.parse('2026-12-21T10:00:00Z');

function fakeDb({ late = false, down = false, outboxThrows = false } = {}) {
  return {
    REST: up,
    INTERNAL: {
      ...up,
      notification: {
        exists: () => ({
          maxTimeMS: async () => {
            if (outboxThrows) throw new Error('db gone');
            return late ? { _id: 1 } : null;
          },
        }),
      },
    },
    PAPERLESS: down ? { connection: { readyState: 0 } } : up,
  };
}
const jobsOk = { healthSummary: () => ({ started: true, failing: 0, stuck: 0 }) };

function fakeRes() {
  return {
    statusCode: null, body: null, headers: {},
    setHeader(k, v) { this.headers[k] = v; },
    status(c) { this.statusCode = c; return this; },
    json(b) { this.body = b; return this; },
  };
}

describe('health check', () => {
  beforeEach(() => { health._resetForTests(); scheduler._reset(); });
  afterEach(() => scheduler._reset());

  it('is ok when the databases, scheduler, jobs and outbox are fine', async () => {
    const r = await health.computeHealth({ db: fakeDb(), jobs: jobsOk, now: NOW });
    assert.equal(r.status, 'ok');
    assert.deepEqual(r.checks, { database: true, scheduler: true, failingJobs: 0, stuckJobs: 0, outboxBacklog: false });
  });

  it('is degraded with counts when something is wrong', async () => {
    const r = await health.computeHealth({ db: fakeDb({ down: true }), jobs: { healthSummary: () => ({ started: false, failing: 2, stuck: 1 }) }, now: NOW });
    assert.equal(r.status, 'degraded');
    assert.deepEqual(r.checks, { database: false, scheduler: false, failingJobs: 2, stuckJobs: 1, outboxBacklog: false });
  });

  it('reports an outbox that is behind, or unreadable', async () => {
    let r = await health.computeHealth({ db: fakeDb({ late: true }), jobs: jobsOk, now: NOW });
    assert.equal(r.checks.outboxBacklog, true);
    r = await health.computeHealth({ db: fakeDb({ outboxThrows: true }), jobs: jobsOk, now: NOW });
    assert.equal(r.checks.outboxBacklog, true);
  });

  it('only asks for items due more than 30 minutes ago', async () => {
    let asked = null;
    const db = fakeDb();
    db.INTERNAL.notification.exists = (q) => { asked = q; return { maxTimeMS: async () => null }; };
    await health.computeHealth({ db, jobs: jobsOk, now: NOW });
    assert.equal(asked.status, 'pending');
    assert.equal(asked.nextAttemptAt.$lte.getTime(), NOW - 30 * 60_000);
  });

  it('stays ok when a job only failed its last run (it alerts on its own)', async () => {
    const r = await health.computeHealth({ db: fakeDb(), jobs: { healthSummary: () => ({ started: true, failing: 3, stuck: 0 }) }, now: NOW });
    assert.equal(r.status, 'ok');
    assert.equal(r.checks.failingJobs, 3);
  });

  it('is degraded when a job is stuck', async () => {
    const r = await health.computeHealth({ db: fakeDb(), jobs: { healthSummary: () => ({ started: true, failing: 0, stuck: 1 }) }, now: NOW });
    assert.equal(r.status, 'degraded');
  });

  it('counts a failing job from the real scheduler without naming it', async () => {
    scheduler.register('secret-payroll-job', { intervalMs: 60_000, run: async () => { throw new Error('host db.internal:27017 refused'); } });
    scheduler.start();
    await scheduler.runNow('secret-payroll-job');
    const r = await health.computeHealth({ db: fakeDb(), now: NOW });
    assert.equal(r.checks.failingJobs, 1);
    const json = JSON.stringify(r);
    assert.doesNotMatch(json, /secret|payroll|refused|27017|internal/);
  });

  it('caches the answer for 30 seconds', async () => {
    let calls = 0;
    const jobs = { healthSummary: () => { calls++; return { started: true, failing: 0, stuck: 0 }; } };
    await health.getHealth({ db: fakeDb(), jobs, now: NOW });
    await health.getHealth({ db: fakeDb(), jobs, now: NOW + 29_000 });
    assert.equal(calls, 1);
    await health.getHealth({ db: fakeDb(), jobs, now: NOW + 31_000 });
    assert.equal(calls, 2);
  });

  it('answers 503 with no-store when the scheduler has not started', async () => {
    const res = fakeRes();
    await health.handler({}, res);
    assert.equal(res.statusCode, 503);
    assert.equal(res.headers['Cache-Control'], 'no-store');
    assert.equal(res.body.status, 'degraded');
    assert.equal(res.body.checks.scheduler, false);
  });

  it('is mounted before the blocklist, the session and the rate limiter, and /healthz is kept', () => {
    const src = fs.readFileSync('app.js', 'utf8');
    const at = src.indexOf("app.get('/health', __healthService.handler)");
    assert.ok(at > 0, '/health route');
    assert.ok(src.indexOf("app.get('/healthz'") > 0, '/healthz kept');
    assert.ok(at < src.indexOf('app.use(__requestBlocklistService)'), 'before the blocklist');
    assert.ok(at < src.indexOf('app.use(appRouter)'), 'before session and rate limiter');
  });
});
