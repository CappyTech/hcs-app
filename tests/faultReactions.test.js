import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import { connectionOptions } from '../mongoose/services/mongooseDatabaseService.js';
import { retryTarget } from '../services/maintenanceService.js';
import csrfService from '../services/csrfService.js';
import { describeForPerson } from '../services/errorHandlerService.js';
import { sendLimited } from '../services/rateLimiterService.js';
import { trackPageVisit, recordVisit } from '../mongoose/services/sessionActivityService.js';

/**
 * How the app answers a person when something goes wrong: the database stops
 * or freezes, a form outlives its session, a post can't be read, a crash, the
 * rate limit. Found by breaking a local Docker run on purpose.
 */

const fakeReq = (over = {}) => ({
  method: 'GET', path: '/', originalUrl: '/', headers: { host: 'app.test' },
  get(name) { return this.headers[String(name).toLowerCase()]; },
  ...over,
});

describe('connectionOptions', () => {
  it('notices a lost database in seconds by default', () => {
    const o = connectionOptions(() => undefined);
    assert.equal(o.serverSelectionTimeoutMS, 5000);
    assert.equal(o.heartbeatFrequencyMS, 5000);
    assert.equal(o.connectTimeoutMS, 5000);
    assert.equal(o.socketTimeoutMS, 60000);
  });

  it('takes an override and ignores a value that is not a positive number', () => {
    const env = { MONGO_SERVER_SELECTION_TIMEOUT_MS: '12000', MONGO_SOCKET_TIMEOUT_MS: 'soon' };
    const o = connectionOptions((k, d) => env[k] ?? d);
    assert.equal(o.serverSelectionTimeoutMS, 12000);
    assert.equal(o.socketTimeoutMS, 60000);
  });
});

describe('retryTarget (unavailable page)', () => {
  it('retries a page itself', () => {
    assert.deepEqual(retryTarget(fakeReq({ originalUrl: '/attendance?week=2' })), { url: '/attendance?week=2', notSaved: false });
  });

  it('sends a refused form back to the page it was on and says nothing was saved', () => {
    const req = fakeReq({ method: 'POST', originalUrl: '/quick-task', headers: { host: 'app.test', referer: 'http://app.test/attendance?x=1' } });
    assert.deepEqual(retryTarget(req), { url: '/attendance?x=1', notSaved: true });
  });

  it('never follows a referer from another site', () => {
    const req = fakeReq({ method: 'POST', headers: { host: 'app.test', referer: 'https://evil.test/phish' } });
    assert.equal(retryTarget(req).url, '/');
  });
});

describe('CSRF refusal', () => {
  const makeRes = () => {
    const res = {
      locals: {}, _cookies: {},
      cookie: mock.fn((n, v) => { res._cookies[n] = v; }),
      clearCookie: mock.fn(),
      status: mock.fn((c) => { res._status = c; return res; }),
      send: mock.fn((b) => { res._body = b; }),
      json: mock.fn((b) => { res._json = b; }),
      redirect: mock.fn((code, url) => { res._redirect = { code, url }; }),
    };
    return res;
  };
  const post = (session, headers = {}) => fakeReq({
    method: 'POST', path: '/quick-task', originalUrl: '/quick-task',
    session: { csrfToken: 'right', save: () => {}, ...session },
    body: { _csrf: 'stale' }, cookies: {},
    headers: { host: 'app.test', referer: 'http://app.test/attendance', ...headers },
  });

  it('sends a signed-out person to sign in, back to the page, with a message', () => {
    const res = makeRes();
    let passed = false;
    csrfService(post({}), res, () => { passed = true; });
    assert.equal(passed, false);
    assert.equal(res._redirect.code, 303);
    assert.equal(res._redirect.url, '/user/login?next=%2Fattendance');
    assert.match(JSON.parse(res._cookies.__flash).error[0], /wasn't saved.*Sign in/);
  });

  it('sends a signed-in person back to the page they were on', () => {
    const res = makeRes();
    csrfService(post({ user: { id: 'u1' } }), res, () => assert.fail('must not pass'));
    assert.equal(res._redirect.url, '/attendance');
    assert.match(JSON.parse(res._cookies.__flash).error[0], /try again/);
  });

  it('answers a script with JSON', () => {
    const res = makeRes();
    csrfService(post({}, { accept: 'application/json' }), res, () => assert.fail('must not pass'));
    assert.equal(res._status, 403);
    assert.equal(res._json.error, 'csrf');
  });

  it('stays refused if explaining the refusal fails', () => {
    const res = makeRes();
    res.redirect = () => { throw new Error('boom'); };
    let passed = false;
    csrfService(post({}), res, () => { passed = true; });
    assert.equal(passed, false);
    assert.equal(res._status, 403);
  });
});

describe('describeForPerson (error page wording)', () => {
  it('turns a body parser error into plain words', () => {
    const err = Object.assign(new SyntaxError('Expected property name'), { type: 'entity.parse.failed', statusCode: 400 });
    assert.equal(describeForPerson(err, 400).title, "400 - Couldn't read that");
  });

  it('explains a post or upload that is too large', () => {
    const err = Object.assign(new Error('request entity too large'), { type: 'entity.too.large', statusCode: 413 });
    assert.equal(describeForPerson(err, 413).title, '413 - Too large to send');
    assert.equal(describeForPerson({ code: 'LIMIT_FILE_SIZE' }, 500).statusCode, 413);
  });

  it("keeps a crash's internals off the page", () => {
    const shown = describeForPerson(new TypeError("Cannot read properties of undefined (reading 'x')"), 500);
    assert.equal(shown.title, '500 - Something went wrong');
    assert.doesNotMatch(shown.message, /undefined/);
  });

  it('leaves an error raised on purpose in its own words', () => {
    assert.equal(describeForPerson({ statusCode: 403, message: 'No' }, 403), null);
    assert.equal(describeForPerson({ statusCode: 500, message: 'KashFlow refused the purchase.' }, 500), null);
  });
});

describe('sendLimited (rate limit)', () => {
  it('gives a browser the error page', () => {
    let passed;
    sendLimited(fakeReq({ headers: { accept: 'text/html' } }), {}, (e) => { passed = e; }, { statusCode: 429, message: 'x' });
    assert.equal(passed.statusCode, 429);
    assert.match(passed.message, /Wait a few minutes/);
  });

  it('gives a script JSON', () => {
    const res = { status(c) { this.c = c; return this; }, json(b) { this.b = b; } };
    sendLimited(fakeReq({ xhr: true }), res, () => assert.fail('no page'), { statusCode: 429, message: 'x' });
    assert.equal(res.c, 429);
    assert.equal(res.b.error, 'rate_limited');
  });
});

describe('Frequently Visited', () => {
  const visit = (path, status, type = 'text/html; charset=utf-8') => {
    const session = { user: {}, _pageVisits: {} };
    const req = { method: 'GET', path, session };
    const res = { statusCode: status, getHeader: () => type, end() {} };
    trackPageVisit(req, res, () => {});
    res.end();
    return session._pageVisits;
  };

  it('counts a page that opened', () => {
    assert.deepEqual(visit('/attendance', 200), { '/attendance': 1 });
  });

  it("doesn't count a 404, a 403, a redirect or a non-page", () => {
    assert.deepEqual(visit('/quick-task', 404), {});
    assert.deepEqual(visit('/task/create', 403), {});
    assert.deepEqual(visit('/user/logout', 302), {});
    assert.deepEqual(visit('/api/thing', 200, 'application/json'), {});
  });

  it("doesn't keep a very long URL", () => {
    assert.deepEqual(visit('/' + 'a/'.repeat(300), 200), {});
  });

  it('keeps the list to a bounded size', () => {
    const session = {};
    for (let i = 0; i < 100; i++) recordVisit(session, `/p${i}`);
    recordVisit(session, '/p5');
    assert.ok(Object.keys(session._pageVisits).length <= 30);
    assert.equal(session._pageVisits['/p5'] >= 1, true);
  });
});

describe('canUseAction (home task links)', () => {
  it('matches the task guards: admin yes, employee no', async () => {
    const { canUseAction } = await import('../mongoose/routes/CRUDRoutes.js');
    const admin = { role: 'admin', roles: ['admin'] };
    const employee = { role: 'employee', roles: ['employee'] };
    assert.equal(canUseAction(admin, 'task', 'create', '/task/create'), true);
    assert.equal(canUseAction(employee, 'task', 'create', '/task/create'), false);
    assert.equal(canUseAction(employee, 'task', 'read', '/task/read/x'), false);
    assert.equal(canUseAction(null, 'task', 'read'), false);
  });
});

describe('standaloneErrorPage', () => {
  it('is a styled page with a way back, and escapes what it shows', async () => {
    const { standaloneErrorPage } = await import('../services/errorHandlerService.js');
    const html = standaloneErrorPage('400 - <b>', 'x & y', { headers: { host: 'app.test', referer: 'http://app.test/attendance' } });
    assert.match(html, /tailwind\.css/);
    assert.match(html, /href="\/attendance"/);
    assert.match(html, /400 - &lt;b&gt;/);
    assert.match(html, /x &amp; y/);
    assert.match(standaloneErrorPage('t', 'm', { headers: { host: 'app.test', referer: 'https://evil.test/' } }), /href="\/"/);
  });
});

describe('database-seen marker (setup wizard on restart)', () => {
  it('is absent on a fresh install and present once a database has been used', async () => {
    const fs = await import('node:fs');
    const os = await import('node:os');
    const path = await import('node:path');
    const { markDatabaseSeen, hasSeenDatabase } = await import('../services/bootstrapSecretsService.js');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'hcs-seen-'));
    try {
      assert.equal(hasSeenDatabase({ dir }), false);
      markDatabaseSeen({ dir });
      assert.equal(hasSeenDatabase({ dir }), true);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('keeps the wizard off when a used deployment restarts without its database', async () => {
    const fs = await import('node:fs');
    const src = fs.readFileSync(new URL('../app.js', import.meta.url), 'utf8');
    assert.match(src, /!found && bootstrapSecrets\.hasSeenDatabase\(\)/);
    assert.match(src, /markDatabaseSeen\(\)/);
  });
});
