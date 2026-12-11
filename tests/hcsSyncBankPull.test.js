import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import hcsSync from '../mongoose/services/hcsSyncService.js';

/**
 * "Pull live from KashFlow" on the bank pages: hcs-app asks hcs-sync
 * (POST /api/bank/pull) for the recent bank lines. The call never throws; every
 * way it can fail comes back as a reason and a plain message for the flash.
 * Made-up counts throughout.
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

const GOOD = {
  ok: true, from: '2026-10-12', pulledAt: '2026-12-11T12:00:00.000Z',
  accounts: [
    { accountId: 5, fetched: 10, created: 2, updated: 1 },
    { accountId: 6, fetched: 2, created: 0, updated: 0 },
    { accountId: 7, fetched: 0, created: 0, updated: 0, error: 'KashFlow said no' },
  ],
};
/** An axios-like client: records calls and answers with `data`, or throws `error`. */
function fakeHttp({ data = GOOD, error = null } = {}) {
  const calls = [];
  return { calls, post: async (url, body, config) => { calls.push({ url, body, config }); if (error) throw error; return { data }; } };
}
const status = (code, data) => Object.assign(new Error(`Request failed with status code ${code}`), { response: { status: code, data } });

describe('hcsSyncService.pullBankLines', () => {
  it('posts to hcs-sync with the shared key and a 60 second limit', async () => {
    const http = fakeHttp();
    await hcsSync.pullBankLines({}, { http });
    const [call] = http.calls;
    assert.equal(call.url, 'https://sync.example.test/api/bank/pull');
    assert.deepEqual(call.body, {});
    assert.equal(call.config.headers['X-Sync-Api-Key'], 'test-key');
    assert.equal(call.config.timeout, 60000);
  });

  it('names the account when one is given', async () => {
    const http = fakeHttp();
    await hcsSync.pullBankLines({ accountId: 5 }, { http });
    assert.deepEqual(http.calls[0].body, { accountId: 5 });
  });

  it('adds up what was pulled, leaving out accounts that failed', async () => {
    const out = await hcsSync.pullBankLines({}, { http: fakeHttp() });
    assert.equal(out.ok, true);
    assert.deepEqual([out.fetched, out.created, out.updated, out.failed], [12, 2, 1, 1]);
    assert.equal(out.from, '2026-10-12');
    assert.equal(out.accounts.length, 3);
  });

  it('says so when hcs-sync is not set up, without calling it', async () => {
    for (const missing of ENV) {
      const keep = process.env[missing];
      delete process.env[missing];
      const http = fakeHttp();
      const out = await hcsSync.pullBankLines({}, { http });
      assert.deepEqual(out, { ok: false, reason: 'not-configured', message: 'hcs-sync is not set up, so bank lines cannot be pulled.' });
      assert.equal(http.calls.length, 0);
      process.env[missing] = keep;
    }
  });

  it('says hcs-sync is busy on a 409', async () => {
    const out = await hcsSync.pullBankLines({}, { http: fakeHttp({ error: status(409, { ok: false, busy: true, message: 'A sync run is in progress' }) }) });
    assert.deepEqual(out, { ok: false, reason: 'busy', message: 'hcs-sync is busy with a sync. Try again in a minute.' });
  });

  it('says hcs-sync needs updating on a 404', async () => {
    const out = await hcsSync.pullBankLines({}, { http: fakeHttp({ error: status(404, 'Not found') }) });
    assert.deepEqual(out, { ok: false, reason: 'unavailable', message: 'This hcs-sync does not have pull live yet. It needs updating.' });
  });

  it('says hcs-sync could not be reached when there is no answer', async () => {
    const out = await hcsSync.pullBankLines({}, { http: fakeHttp({ error: Object.assign(new Error('timeout of 60000ms exceeded'), { code: 'ECONNABORTED' }) }) });
    assert.deepEqual(out, { ok: false, reason: 'unavailable', message: 'hcs-sync could not be reached.' });
  });

  it('passes on the reason hcs-sync gave for any other failure', async () => {
    const told = await hcsSync.pullBankLines({}, { http: fakeHttp({ error: status(500, { ok: false, message: 'MongoDB is not configured' }) }) });
    assert.deepEqual(told, { ok: false, reason: 'failed', message: 'MongoDB is not configured' });
    const untold = await hcsSync.pullBankLines({}, { http: fakeHttp({ error: status(401, {}) }) });
    assert.deepEqual(untold, { ok: false, reason: 'failed', message: 'The pull failed.' });
  });

  it('treats an answer that is not ok as a failure', async () => {
    const out = await hcsSync.pullBankLines({}, { http: fakeHttp({ data: { ok: false, accounts: [{ accountId: 5, fetched: 0, created: 0, updated: 0, error: 'KashFlow ignored the date filter' }] } }) });
    assert.deepEqual(out, { ok: false, reason: 'failed', message: 'KashFlow ignored the date filter' });
  });
});

describe('pullLiveMessage', () => {
  const msg = (o) => hcsSync.pullLiveMessage({ fetched: 0, created: 0, updated: 0, failed: 0, ...o });

  it('says how many lines were pulled and how many are new', () => {
    assert.equal(msg({ fetched: 12, created: 2 }), 'Pulled 12 bank lines from KashFlow (2 new).');
    assert.equal(msg({ fetched: 1, created: 0 }), 'Pulled 1 bank line from KashFlow (0 new).');
  });

  it('says when there was nothing recent to pull', () => {
    assert.equal(msg({}), 'No bank lines dated in the last 60 days were found in KashFlow.');
  });

  it('adds the accounts that could not be read', () => {
    assert.equal(msg({ fetched: 12, created: 2, failed: 1 }), 'Pulled 12 bank lines from KashFlow (2 new). 1 account could not be read.');
    assert.equal(msg({ failed: 2 }), 'No bank lines dated in the last 60 days were found in KashFlow. 2 accounts could not be read.');
  });
});

describe('POST /bank/accounts/:accountId/pull with a bad account id', () => {
  it('is refused with a plain message, without calling hcs-sync', async () => {
    const { postPullLive } = await import('../mongoose/controllers/bankController.js');
    const original = hcsSync.pullBankLines;
    let called = 0;
    hcsSync.pullBankLines = async () => { called += 1; return { ok: false, reason: 'failed', message: 'x' }; };
    try {
      for (const bad of ['abc', '5; drop', '0', '-3', '1.5']) {
        const flashes = [];
        let redirected = null;
        const req = { params: { accountId: bad }, body: {}, query: {}, flash: (type, msg) => flashes.push([type, msg]) };
        await postPullLive(req, { redirect: (to) => { redirected = to; } }, (err) => { throw err; });
        assert.deepEqual(flashes, [['error', 'That account id is not valid.']], bad);
        assert.equal(redirected, '/bank', bad);
      }
      assert.equal(called, 0);
    } finally {
      hcsSync.pullBankLines = original;
    }
  });
});
