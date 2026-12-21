if (!process.env.ENCRYPTION_KEY) process.env.ENCRYPTION_KEY = 'test-key-for-unit-tests-only';
import { describe, it, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';

import scheduler from '../mongoose/services/jobSchedulerService.js';
import alertRules from '../services/alertRules.js';
import alertService from '../services/alertService.js';
import mdb from '../mongoose/services/mongooseDatabaseService.js';
import sessionCleanup from '../mongoose/services/sessionCleanupService.js';
import licenceCheckIn from '../mongoose/services/licenceCheckInService.js';
import mailRules from '../mongoose/services/paperless/mailRuleService.js';
import bankStatementIngest from '../mongoose/services/bankStatementIngestService.js';
import staffologyRateSync from '../mongoose/services/staffologyRateSyncService.js';
import licenceAlerts from '../mongoose/services/licenceAlertService.js';

const MINUTE = 60_000;

describe('stuck jobs', () => {
  let raised;
  beforeEach(() => {
    scheduler._reset();
    alertRules._resetJobs();
    raised = [];
    mock.method(alertService, 'raise', (type, d) => { raised.push({ type, ...d }); });
    scheduler.setRunListener(alertRules.onJobRun);
  });
  afterEach(() => { scheduler._reset(); scheduler.setRunListener(null); mock.restoreAll(); });

  it('limits a stuck run to 3× its interval, between 15 minutes and 6 hours', () => {
    assert.equal(scheduler.stuckLimitMs({ intervalMs: MINUTE }), 15 * MINUTE);
    assert.equal(scheduler.stuckLimitMs({ intervalMs: 15 * MINUTE }), 45 * MINUTE);
    assert.equal(scheduler.stuckLimitMs({ intervalMs: 24 * 60 * MINUTE }), 6 * 60 * MINUTE);
    assert.equal(scheduler.stuckLimitMs({ intervalMs: null }), 6 * 60 * MINUTE);
  });

  it('alerts once when a run hangs past its limit, and says when it recovers', async () => {
    let release;
    const gate = new Promise((r) => { release = r; });
    scheduler.register('hangs', { intervalMs: MINUTE, run: () => gate });
    const first = scheduler.runNow('hangs');
    await new Promise((r) => setImmediate(r));

    assert.equal(scheduler.checkStuck(Date.now() + 10 * MINUTE), 0, 'not yet stuck');
    assert.equal(scheduler.healthSummary(Date.now()).stuck, 0);

    const later = Date.now() + 16 * MINUTE;
    assert.equal(scheduler.checkStuck(later), 1);
    assert.equal(scheduler.checkStuck(later + MINUTE), 0, 'once per hung run');
    assert.equal(scheduler.healthSummary(later).stuck, 1);
    assert.equal(raised.length, 1);
    assert.equal(raised[0].type, 'alert-job-failed');
    assert.match(raised[0].title, /hangs failed/);
    assert.match(raised[0].fields.find((f) => f.name === 'Error').value, /Still running after 16 minutes/);

    // A skipped run (the guard) also checks, but it has already been reported.
    const skipped = await scheduler.runNow('hangs');
    assert.equal(skipped.skipped, true);
    assert.equal(raised.length, 1);

    release('done');
    await first;
    assert.equal(raised.length, 2);
    assert.match(raised[1].title, /recovered/);
    assert.equal(scheduler.healthSummary(later).stuck, 0);
  });
});

describe('jobs that used to hide failures', () => {
  let savedInternal; let savedStaffology;
  const env = {};
  const setEnv = (k, v) => { if (!(k in env)) env[k] = process.env[k]; if (v === undefined) delete process.env[k]; else process.env[k] = v; };
  beforeEach(() => { savedInternal = mdb.INTERNAL; savedStaffology = mdb.STAFFOLOGY; });
  afterEach(() => {
    mdb.INTERNAL = savedInternal; mdb.STAFFOLOGY = savedStaffology;
    for (const [k, v] of Object.entries(env)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; delete env[k]; }
    mock.restoreAll();
  });

  it('session-cleanup throws on a database error, skips with no store', async () => {
    const db = { INTERNAL: { session: { deleteMany: async () => { throw new Error('not primary'); } } } };
    await assert.rejects(() => sessionCleanup.cleanupOnce({ db }), /Session cleanup failed: not primary/);
    assert.deepEqual(await sessionCleanup.cleanupOnce({ db: { INTERNAL: {} } }), { skipped: true, reason: 'No session store' });
    const ok = { INTERNAL: { session: { deleteMany: async () => ({ deletedCount: 3 }) } } };
    assert.deepEqual(await sessionCleanup.cleanupOnce({ db: ok }), { removed: 3 });
  });

  it('licence-check-in throws when hcs-control is set up but unreachable, keeps the page note', async () => {
    setEnv('CONTROL_PLANE_URL', 'https://control.invalid');
    setEnv('CONTROL_PLANE_TOKEN', 't');
    mdb.INTERNAL = { user: { countDocuments: async () => 0 } };
    mock.method(globalThis, 'fetch', async () => { throw new Error('ECONNREFUSED'); });
    licenceCheckIn._resetForTests();
    await assert.rejects(() => licenceCheckIn.checkIn(), /check-in with hcs-control failed: ECONNREFUSED/);
    assert.equal(licenceCheckIn.lastResult().ok, false, 'Licence page note kept');
    const r = await licenceCheckIn.checkIn({ throwOnFailure: false });
    assert.equal(r.ok, false);
  });

  it('licence-check-in skips quietly when hcs-control is not set up', async () => {
    setEnv('CONTROL_PLANE_URL', undefined);
    setEnv('CONTROL_PLANE_TOKEN', undefined);
    assert.deepEqual(await licenceCheckIn.checkIn(), { skipped: true });
  });

  it('paperless-mail-rules throws when Paperless is set up but unreachable, skips when not set up', async () => {
    const unreachable = async () => ({ live: false, error: 'ECONNREFUSED', rules: [], warnings: [] });
    await assert.rejects(() => mailRules.runSnapshotJob({ configured: () => true, load: unreachable }), /unavailable: ECONNREFUSED/);
    let loaded = false;
    const r = await mailRules.runSnapshotJob({ configured: () => false, load: async () => { loaded = true; } });
    assert.equal(r.skipped, true);
    assert.equal(loaded, false);
  });

  it('bank-statement-grab throws when Paperless cannot list documents, only when asked', async () => {
    mdb.INTERNAL = { ...(mdb.INTERNAL || {}), statementImport: {} };
    const savedPaperless = mdb.PAPERLESS;
    mdb.PAPERLESS = { ...(mdb.PAPERLESS || {}), bankStatementDocument: {} };
    try {
      const api = {
        listCustomFields: async () => ({ results: [] }),
        listDocuments: async () => { throw new Error('ECONNREFUSED'); },
      };
      await assert.rejects(() => bankStatementIngest.ingestStatements({ api, throwOnFailure: true }), /Could not list bank statements in Paperless: ECONNREFUSED/);
      const r = await bankStatementIngest.ingestStatements({ api });
      assert.equal(r.error, 'ECONNREFUSED', 'the Grab button still gets the error to show');
      const none = await bankStatementIngest.ingestStatements({ throwOnFailure: true, configured: () => false });
      assert.equal(none.notConfigured, true);
    } finally {
      mdb.PAPERLESS = savedPaperless;
    }
  });

  describe('staffology-rate-sync mirror check', () => {
    const NOW = new Date('2026-12-21T10:00:00Z');
    const mirror = (doc) => ({
      STAFFOLOGY: { payrollemployee: { findOne: () => ({ sort: () => ({ select: () => ({ lean: async () => doc }) }) }) } },
    });
    const hoursAgo = (h) => new Date(NOW.getTime() - h * 3_600_000);

    it('does nothing outside Staffology mode', async () => {
      assert.equal(await staffologyRateSync.assertMirrorFresh({ db: {}, now: NOW, staffologyMode: () => false }), null);
    });

    it('passes when the copy is fresh', async () => {
      const r = await staffologyRateSync.assertMirrorFresh({ db: mirror({ SyncedAt: hoursAgo(2) }), now: NOW, staffologyMode: () => true });
      assert.ok(r.latest instanceof Date);
    });

    it('throws when the copy is missing, empty or stale', async () => {
      const on = () => true;
      await assert.rejects(() => staffologyRateSync.assertMirrorFresh({ db: {}, now: NOW, staffologyMode: on }), /not available/);
      await assert.rejects(() => staffologyRateSync.assertMirrorFresh({ db: mirror(null), now: NOW, staffologyMode: on }), /empty/);
      await assert.rejects(() => staffologyRateSync.assertMirrorFresh({ db: mirror({ SyncedAt: hoursAgo(30) }), now: NOW, staffologyMode: on }), /stale: last refreshed by hcs-sync 30 hours ago/);
    });
  });
});

describe('licence alerts', () => {
  let store; let raised;
  const state = {
    get: async () => store,
    record: async (name, { result }) => { store = { name, lastResult: result }; return store; },
  };
  const raise = (type, d) => raised.push({ type, ...d });
  const status = (st, extra = {}) => ({ enforced: true, state: st, licence: { jti: 'lic-1' }, expiresAt: new Date('2027-01-10T00:00:00Z'), readOnlyFrom: new Date('2027-01-24T00:00:00Z'), daysLeft: 20, ...extra });
  beforeEach(() => { store = null; raised = []; });

  it('maps licence states to stages', () => {
    assert.equal(licenceAlerts.stageFor({ enforced: false, state: 'unenforced' }), null);
    assert.equal(licenceAlerts.stageFor(status('valid')), null);
    assert.equal(licenceAlerts.stageFor(status('expiring')), 'expiring');
    assert.equal(licenceAlerts.stageFor(status('grace')), 'grace');
    for (const s of ['lapsed', 'missing', 'invalid']) assert.equal(licenceAlerts.stageFor(status(s)), 'read-only');
  });

  it('raises once per stage, also across restarts', async () => {
    await licenceAlerts.checkLicence({ status: status('expiring'), state, raise });
    await licenceAlerts.checkLicence({ status: status('expiring', { daysLeft: 19 }), state, raise });
    assert.equal(raised.length, 1);
    assert.equal(raised[0].type, 'alert-licence');
    assert.match(raised[0].title, /runs out in 20 days/);

    await licenceAlerts.checkLicence({ status: status('grace'), state, raise });
    await licenceAlerts.checkLicence({ status: status('grace'), state, raise });
    await licenceAlerts.checkLicence({ status: status('lapsed'), state, raise });
    await licenceAlerts.checkLicence({ status: status('lapsed'), state, raise });
    assert.deepEqual(raised.map((r) => r.groupKey), ['expiring:lic-1', 'grace:lic-1', 'read-only:lic-1']);
  });

  it('starts again after a renewal, and never alerts without licensing', async () => {
    await licenceAlerts.checkLicence({ status: status('expiring'), state, raise });
    await licenceAlerts.checkLicence({ status: status('valid', { licence: { jti: 'lic-2' } }), state, raise });
    assert.equal(store.lastResult.stage, null);
    await licenceAlerts.checkLicence({ status: status('expiring', { licence: { jti: 'lic-2' } }), state, raise });
    assert.equal(raised.length, 2);
    await licenceAlerts.checkLicence({ status: { enforced: false, state: 'unenforced' }, state, raise });
    assert.equal(raised.length, 2);
  });

  it('sends nothing when the stage cannot be saved', async () => {
    const broken = { get: async () => null, record: async () => null };
    await assert.rejects(() => licenceAlerts.checkLicence({ status: status('grace'), state: broken, raise }), /Could not save/);
    assert.equal(raised.length, 0);
  });

  it('is in the alert catalogue', async () => {
    const { alertType } = await import('../mongoose/config/alertTypesConfig.js');
    assert.ok(alertType('alert-licence'));
  });
});
