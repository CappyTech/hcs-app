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
  it('posts to hcs-sync with the shared key and a 45 second limit', async () => {
    const http = fakeHttp();
    await hcsSync.pullBankLines({}, { http });
    const [call] = http.calls;
    assert.equal(call.url, 'https://sync.example.test/api/bank/pull');
    assert.deepEqual(call.body, {});
    assert.equal(call.config.headers['X-Sync-Api-Key'], 'test-key');
    // Under the 60 seconds a proxy in front of the app may allow a request
    assert.equal(call.config.timeout, 45000);
  });

  it('reaches hcs-sync when the address in settings has no https:// in front', async () => {
    process.env.HCS_SYNC_BASE_URL = 'sync.example.test';
    const http = fakeHttp();
    const out = await hcsSync.pullBankLines({}, { http });
    assert.equal(http.calls[0].url, 'https://sync.example.test/api/bank/pull');
    assert.equal(out.ok, true);
    assert.equal(hcsSync.syncBaseUrl(), 'https://sync.example.test');
    process.env.HCS_SYNC_BASE_URL = 'http://hcs-sync:3000/';
    assert.equal(hcsSync.syncBaseUrl(), 'http://hcs-sync:3000');
  });

  it('says the address is wrong when it is not a web address at all', async () => {
    const out = await hcsSync.pullBankLines({}, { http: fakeHttp({ error: Object.assign(new TypeError('Invalid URL'), { code: 'ERR_INVALID_URL' }) }) });
    assert.deepEqual(out, { ok: false, reason: 'not-configured', message: 'The hcs-sync address in settings is not a valid web address.' });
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
    const out = await hcsSync.pullBankLines({}, { http: fakeHttp({ error: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }) }) });
    assert.deepEqual(out, { ok: false, reason: 'unavailable', message: 'hcs-sync could not be reached.' });
  });

  it('says the pull is still going when hcs-sync takes too long to answer', async () => {
    for (const code of ['ECONNABORTED', 'ETIMEDOUT']) {
      const out = await hcsSync.pullBankLines({}, { http: fakeHttp({ error: Object.assign(new Error('timeout of 45000ms exceeded'), { code }) }) });
      assert.deepEqual(out, { ok: false, reason: 'timeout', message: 'hcs-sync is still pulling. Reload this page in a minute to see the lines.' });
    }
  });

  it('says hcs-sync needs updating when an older one asks for a login instead', async () => {
    // Before 0.23.0 the path is not exempt from the login guard, so the answer is 401 with no message
    const out = await hcsSync.pullBankLines({}, { http: fakeHttp({ error: status(401, { ok: false, error: 'Not authenticated', login: '/login' }) }) });
    assert.deepEqual(out, { ok: false, reason: 'unavailable', message: 'This hcs-sync does not have pull live yet. It needs updating.' });
  });

  it('says the key is wrong when hcs-sync refuses it, or has none of its own', async () => {
    const expected = { ok: false, reason: 'not-configured', message: 'hcs-sync did not accept this app\u2019s key. Check HCS_SYNC_API_KEY is the same in both.' };
    assert.deepEqual(await hcsSync.pullBankLines({}, { http: fakeHttp({ error: status(401, { ok: false, message: 'Unauthorized' }) }) }), expected);
    assert.deepEqual(await hcsSync.pullBankLines({}, { http: fakeHttp({ error: status(503, { ok: false, message: 'API not configured' }) }) }), expected);
  });

  it('keeps a long reason from hcs-sync short', async () => {
    const out = await hcsSync.pullBankLines({}, { http: fakeHttp({ error: status(500, { ok: false, message: 'x'.repeat(900) }) }) });
    assert.equal(out.message.length, 200);
  });

  it('passes on the reason hcs-sync gave for any other failure', async () => {
    const told = await hcsSync.pullBankLines({}, { http: fakeHttp({ error: status(500, { ok: false, message: 'MongoDB is not configured' }) }) });
    assert.deepEqual(told, { ok: false, reason: 'failed', message: 'MongoDB is not configured' });
    const untold = await hcsSync.pullBankLines({}, { http: fakeHttp({ error: status(502, '<html>Bad gateway</html>') }) });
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

describe('POST /bank/pull', () => {
  /** Run the handler with hcs-sync, the job state store and the audit log stubbed. */
  async function press(result, { params = {}, body = {} } = {}) {
    const { postPullLive } = await import('../mongoose/controllers/bankController.js');
    const { default: jobState } = await import('../mongoose/services/jobStateService.js');
    const { default: auditLog } = await import('../services/auditLogService.js');
    const saved = [hcsSync.pullBankLines, jobState.record, auditLog.record];
    const seen = { asked: [], recorded: [], audited: [], flashes: [], redirected: null };
    hcsSync.pullBankLines = async (args) => { seen.asked.push(args); return result; };
    jobState.record = async (name, state) => { seen.recorded.push([name, state]); };
    auditLog.record = (type, _req, extra) => { seen.audited.push([type, extra]); };
    try {
      const req = { params, body, query: {}, user: { username: 'test.admin' }, flash: (t, m) => seen.flashes.push([t, m]) };
      await postPullLive(req, { redirect: (to) => { seen.redirected = to; } }, (err) => { throw err; });
    } finally {
      [hcsSync.pullBankLines, jobState.record, auditLog.record] = saved;
    }
    return seen;
  }
  const PULLED = { ok: true, from: '2026-10-12', pulledAt: '2026-12-11T12:00:00.000Z', accounts: [], fetched: 12, created: 2, updated: 1, failed: 0 };

  it('pulls every account, says what came back and notes who pulled', async () => {
    const seen = await press(PULLED);
    assert.deepEqual(seen.asked, [{ accountId: null }]);
    assert.deepEqual(seen.flashes, [['success', 'Pulled 12 bank lines from KashFlow (2 new).']]);
    assert.equal(seen.redirected, '/bank');
    const [[name, state]] = seen.recorded;
    assert.equal(name, 'bank-pull-live');
    assert.equal(state.outcome, 'ok');
    assert.ok(state.result.at instanceof Date);
    assert.deepEqual({ ...state.result, at: null }, { at: null, by: 'test.admin', accountId: null, fetched: 12, created: 2 });
    assert.equal(seen.audited[0][0], 'bank_lines_pulled_live');
  });

  it('pulls one account from its page and goes back there', async () => {
    const seen = await press(PULLED, { params: { accountId: '5' } });
    assert.deepEqual(seen.asked, [{ accountId: 5 }]);
    assert.equal(seen.redirected, '/bank/accounts/5');
    assert.equal(seen.recorded[0][1].result.accountId, 5);
  });

  it('goes back to the page the button was pressed on, but nowhere outside the app', async () => {
    assert.equal((await press(PULLED, { body: { returnTo: '/bank/exceptions' } })).redirected, '/bank/exceptions');
    assert.equal((await press(PULLED, { body: { returnTo: '//evil.example' } })).redirected, '/bank');
  });

  it('shows the reason and notes nothing when the pull did not happen', async () => {
    const seen = await press({ ok: false, reason: 'busy', message: 'hcs-sync is busy with a sync. Try again in a minute.' });
    assert.deepEqual(seen.flashes, [['error', 'hcs-sync is busy with a sync. Try again in a minute.']]);
    assert.equal(seen.redirected, '/bank');
    assert.deepEqual(seen.recorded, []);
    assert.deepEqual(seen.audited, []);
  });
});
