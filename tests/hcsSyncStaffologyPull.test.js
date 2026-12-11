import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import hcsSync from '../mongoose/services/hcsSyncService.js';

/**
 * "Pull from Staffology" on the weekly attendance page: hcs-app asks hcs-sync
 * (POST /api/staffology/pull) to run its Staffology sync now and waits. The
 * call never throws; every way it can fail comes back as a reason and a plain
 * message for the flash. Made-up counts throughout.
 */
const ENV = ['HCS_SYNC_API_KEY', 'HCS_SYNC_BASE_URL'];
let saved;
beforeEach(() => {
  saved = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
  process.env.HCS_SYNC_API_KEY = 'test-key';
  process.env.HCS_SYNC_BASE_URL = 'https://sync.example.test/';
});
afterEach(() => {
  for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
});

const GOOD = { ok: true, pulledAt: '2026-12-11T12:00:00.000Z', employees: { fetched: 3 }, payRuns: { listed: 2, fetched: 1 }, entries: { fetched: 3 }, errors: [] };
function fakeHttp({ data = GOOD, error = null } = {}) {
  const calls = [];
  return { calls, post: async (url, body, config) => { calls.push({ url, body, config }); if (error) throw error; return { data }; } };
}
const status = (code, data) => Object.assign(new Error(`Request failed with status code ${code}`), { response: { status: code, data } });
const fail = async (error) => hcsSync.pullStaffology({ http: fakeHttp({ error }) });

describe('hcsSyncService.pullStaffology', () => {
  it('posts to hcs-sync with the shared key and a 45 second limit', async () => {
    const http = fakeHttp();
    const out = await hcsSync.pullStaffology({ http });
    assert.equal(http.calls[0].url, 'https://sync.example.test/api/staffology/pull');
    assert.equal(http.calls[0].config.headers['X-Sync-Api-Key'], 'test-key');
    assert.equal(http.calls[0].config.timeout, 45000);
    assert.deepEqual(out, { ok: true, pulledAt: GOOD.pulledAt, employees: GOOD.employees, payRuns: GOOD.payRuns, entries: GOOD.entries, problems: 0 });
  });

  it('a sync that finished with failed steps is still a pull, with the problems counted', async () => {
    const out = await hcsSync.pullStaffology({ http: fakeHttp({ data: { ...GOOD, ok: false, errors: ['one', 'two'] } }) });
    assert.equal(out.ok, true);
    assert.equal(out.problems, 2);
  });

  it('an answer that is not a sync result is a failure', async () => {
    const out = await hcsSync.pullStaffology({ http: fakeHttp({ data: { ok: false, message: 'Staffology sync failed' } }) });
    assert.deepEqual(out, { ok: false, reason: 'failed', message: 'Staffology sync failed' });
  });

  it('says so without calling when hcs-sync is not set up', async () => {
    delete process.env.HCS_SYNC_API_KEY;
    const http = fakeHttp();
    const out = await hcsSync.pullStaffology({ http });
    assert.equal(out.reason, 'not-configured');
    assert.equal(out.message, 'hcs-sync is not set up, so Staffology cannot be pulled.');
    assert.equal(http.calls.length, 0);
  });

  it('409 busy: a Staffology sync is already running', async () => {
    assert.deepEqual(await fail(status(409, { ok: false, busy: true, message: 'A Staffology sync is already running' })),
      { ok: false, reason: 'busy', message: 'hcs-sync is already syncing Staffology. Try again in a minute.' });
  });

  it('409 not configured: Staffology is not set up in hcs-sync', async () => {
    assert.deepEqual(await fail(status(409, { ok: false, notConfigured: true, message: 'Staffology is not configured' })),
      { ok: false, reason: 'not-configured', message: 'Staffology is not set up in hcs-sync.' });
  });

  it('a timeout means it is still running, not that it failed', async () => {
    const out = await fail(Object.assign(new Error('timeout of 45000ms exceeded'), { code: 'ECONNABORTED' }));
    assert.deepEqual(out, { ok: false, reason: 'timeout', message: 'hcs-sync is still syncing Staffology. Reload this page in a minute.' });
  });

  it('an older hcs-sync (404, or 401 with no message) needs updating', async () => {
    const message = 'This hcs-sync does not have the Staffology pull yet. It needs updating.';
    assert.equal((await fail(status(404, 'Not found'))).message, message);
    assert.equal((await fail(status(401, ''))).message, message);
  });

  it('a refused key, an unreachable host and a bad address each say so', async () => {
    assert.match((await fail(status(401, { message: 'Unauthorized' }))).message, /did not accept this app/);
    assert.equal((await fail(Object.assign(new Error('getaddrinfo ENOTFOUND'), { code: 'ENOTFOUND' }))).message, 'hcs-sync could not be reached.');
    assert.equal((await fail(Object.assign(new Error('Invalid URL'), { code: 'ERR_INVALID_URL' }))).message, 'The hcs-sync address in settings is not a valid web address.');
  });

  it('any other failure passes on what hcs-sync said, capped', async () => {
    assert.equal((await fail(status(500, { message: 'x'.repeat(500) }))).message.length, 200);
    assert.equal((await fail(status(500, {}))).message, 'The pull failed.');
  });
});

describe('hcsSyncService.staffologyPullMessage', () => {
  it('says it pulled, and warns when steps had problems', () => {
    assert.equal(hcsSync.staffologyPullMessage({ ok: true, problems: 0 }), 'Pulled from Staffology.');
    assert.equal(hcsSync.staffologyPullMessage({ ok: true, problems: 1 }), 'Pulled from Staffology. 1 step had problems; some figures may be old.');
    assert.equal(hcsSync.staffologyPullMessage({ ok: true, problems: 2 }), 'Pulled from Staffology. 2 steps had problems; some figures may be old.');
  });
});
