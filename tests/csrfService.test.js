import { describe, it, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import logger from '../services/loggerService.js';

/*
 * csrfService only requires logger at top level — real logger is fine.
 * We test the middleware's token generation and validation logic.
 */
import csrfService, { MULTIPART_ROUTES, isMultipartRoute } from '../services/csrfService.js';
import fs from 'node:fs';
import path from 'node:path';

/* ── helpers ──────────────────────────────────────────────────────── */
function makeReq(overrides = {}) {
  return {
    method: 'GET',
    path: '/',
    originalUrl: '/',
    secure: false,
    session: { csrfToken: null, save: mock.fn((cb) => cb && cb()) },
    cookies: {},
    body: {},
    headers: {},
    query: {},
    ...overrides,
  };
}

function makeRes() {
  const res = {
    _status: null,
    _body: null,
    _cookies: {},
    _cleared: [],
    locals: {},
    cookie: mock.fn((name, value, opts) => { res._cookies[name] = { value, opts }; }),
    clearCookie: mock.fn((name) => { res._cleared.push(name); }),
    status: mock.fn((code) => { res._status = code; return res; }),
    send: mock.fn((body) => { res._body = body; }),
    json: mock.fn((body) => { res._body = body; }),
    redirect: mock.fn((code, url) => { res._redirect = { code, url }; }),
  };
  return res;
}

/* ── tests ─────────────────────────────────────────────────────────── */
describe('csrfService', () => {
  beforeEach(() => {
    delete process.env.STRICT_MODE;
  });

  describe('token generation', () => {
    it('generates token on first request', (_, done) => {
      const req = makeReq();
      const res = makeRes();
      csrfService(req, res, () => {
        assert.ok(req.session.csrfToken);
        assert.equal(req.session.csrfToken.length, 48); // 24 bytes hex
        assert.equal(res.locals.csrfToken, req.session.csrfToken);
        done();
      });
    });

    it('reuses existing session token', (_, done) => {
      const req = makeReq({ session: { csrfToken: 'existing123', save: mock.fn() } });
      const res = makeRes();
      csrfService(req, res, () => {
        assert.equal(req.session.csrfToken, 'existing123');
        done();
      });
    });

    it('uses the session token for res.locals even when a cookie is present', (_, done) => {
      const req = makeReq({
        session: { csrfToken: 'sessionTok', save: mock.fn() },
        cookies: { 'hms.csrf': 'cookieTok' },
      });
      const res = makeRes();
      csrfService(req, res, () => {
        assert.equal(res.locals.csrfToken, 'sessionTok');
        done();
      });
    });

    it('sets no CSRF cookie at all', (_, done) => {
      // There used to be one mirroring the session token, for JS clients that
      // echo it back in X-CSRF-Token. Nothing reads it — every fetch takes the
      // token from the server-rendered <meta name="csrf-token"> — and it was
      // never accepted during validation, so it carried no authority. All it
      // did was hand any XSS the token.
      const req = makeReq();
      const res = makeRes();
      csrfService(req, res, () => {
        assert.deepEqual(Object.keys(res._cookies), []);
        done();
      });
    });

    it('clears a CSRF cookie left by an earlier release', (_, done) => {
      const req = makeReq({ cookies: { 'hms.csrf': 'stale' } });
      const res = makeRes();
      csrfService(req, res, () => {
        assert.ok(res._cleared.includes('hms.csrf'), 'stale cookie should be cleared');
        done();
      });
    });
  });

  describe('safe methods bypass validation', () => {
    for (const method of ['GET', 'HEAD', 'OPTIONS']) {
      it(`allows ${method} without token`, (_, done) => {
        csrfService(makeReq({ method }), makeRes(), () => done());
      });
    }
  });

  describe('non-safe methods require token', () => {
    it('allows POST when body._csrf matches session', (_, done) => {
      const token = 'valid_token_48chars_padded_to_reach_48_charszz';
      csrfService(
        makeReq({ method: 'POST', session: { csrfToken: token, save: mock.fn() }, body: { _csrf: token } }),
        makeRes(),
        () => done()
      );
    });

    it('allows POST when body.csrfToken matches', (_, done) => {
      const token = 'tok';
      csrfService(
        makeReq({ method: 'POST', session: { csrfToken: token, save: mock.fn() }, body: { csrfToken: token } }),
        makeRes(),
        () => done()
      );
    });

    it('allows POST when X-CSRF-Token header matches', (_, done) => {
      const token = 'tok';
      csrfService(
        makeReq({ method: 'POST', session: { csrfToken: token, save: mock.fn() }, headers: { 'x-csrf-token': token } }),
        makeRes(),
        () => done()
      );
    });

    it('allows POST when X-XSRF-Token header matches', (_, done) => {
      const token = 'tok';
      csrfService(
        makeReq({ method: 'POST', session: { csrfToken: token, save: mock.fn() }, headers: { 'x-xsrf-token': token } }),
        makeRes(),
        () => done()
      );
    });

    it('rejects POST when token is only in the query string (strict)', () => {
      process.env.STRICT_MODE = 'true';
      const token = 'tok';
      const res = makeRes();
      let nextCalled = false;
      csrfService(
        makeReq({ method: 'POST', session: { csrfToken: token, save: mock.fn() }, query: { _csrf: token } }),
        res,
        () => { nextCalled = true; }
      );
      assert.equal(nextCalled, false);
      assert.equal(res._status, 403);
    });

    it('rejects POST when token only matches the cookie, not the session (strict)', () => {
      process.env.STRICT_MODE = 'true';
      const token = 'cookieTok';
      const res = makeRes();
      let nextCalled = false;
      csrfService(
        makeReq({
          method: 'POST',
          session: { csrfToken: 'differentSession', save: mock.fn() },
          cookies: { 'hms.csrf': token },
          body: { _csrf: token },
        }),
        res,
        () => { nextCalled = true; }
      );
      assert.equal(nextCalled, false);
      assert.equal(res._status, 403);
    });
  });

  describe('strict mode is the default', () => {
    it('blocks POST with missing token when STRICT_MODE is unset', () => {
      const res = makeRes();
      let nextCalled = false;
      csrfService(
        makeReq({ method: 'POST', session: { csrfToken: 'real', save: mock.fn() } }),
        res,
        () => { nextCalled = true; }
      );
      assert.equal(nextCalled, false);
      assert.equal(res._status, 403);
    });
  });

  describe('transitional mode (STRICT_MODE=false)', () => {
    it('allows POST with missing token and logs warning', (_, done) => {
      process.env.STRICT_MODE = 'false';
      csrfService(
        makeReq({ method: 'POST', session: { csrfToken: 'real', save: mock.fn() } }),
        makeRes(),
        () => done()
      );
    });
  });

  describe('strict mode', () => {
    it('blocks POST with missing token (403)', () => {
      process.env.STRICT_MODE = 'true';
      const res = makeRes();
      let nextCalled = false;
      csrfService(
        makeReq({ method: 'POST', session: { csrfToken: 'real', save: mock.fn() } }),
        res,
        () => { nextCalled = true; }
      );
      assert.equal(nextCalled, false);
      assert.equal(res._status, 403);
    });

    it('blocks POST with wrong token', () => {
      process.env.STRICT_MODE = 'true';
      const res = makeRes();
      let nextCalled = false;
      csrfService(
        makeReq({ method: 'POST', session: { csrfToken: 'real', save: mock.fn() }, body: { _csrf: 'wrong' } }),
        res,
        () => { nextCalled = true; }
      );
      assert.equal(nextCalled, false);
      assert.equal(res._status, 403);
    });
  });

  describe('multipart deferral', () => {
    const post = (p, contentType) => makeReq({
      method: 'POST', path: p, originalUrl: p,
      headers: { 'content-type': contentType },
      session: { csrfToken: 'real', save: mock.fn() },
    });
    const run = (req) => {
      const res = makeRes();
      let nextCalled = false;
      csrfService(req, res, () => { nextCalled = true; });
      return { res, nextCalled };
    };

    it('defers a multipart POST on an upload route to csrfService.validate', () => {
      process.env.STRICT_MODE = 'true';
      assert.equal(run(post('/inspect/abc', 'multipart/form-data; boundary=x')).nextCalled, true);
    });

    it('checks a multipart POST on any other route here, so a body-less handler is not reached unchecked', () => {
      process.env.STRICT_MODE = 'true';
      const { res, nextCalled } = run(post('/cards/links/abc/cancel', 'multipart/form-data; boundary=x'));
      assert.equal(nextCalled, false);
      assert.equal(res._status, 403);
    });

    it('does not take multipart/form-data in a parameter of another type as multipart', () => {
      process.env.STRICT_MODE = 'true';
      const { res, nextCalled } = run(post('/inspect/abc', 'application/x-www-form-urlencoded; x="multipart/form-data"'));
      assert.equal(nextCalled, false);
      assert.equal(res._status, 403);
    });

    it('lists every route that runs csrfService.validate after multer', () => {
      const root = path.resolve(import.meta.dirname, '..');
      const files = [];
      const walk = (dir) => {
        for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
          const f = path.join(dir, e.name);
          if (e.isDirectory()) walk(f);
          else if (f.endsWith('.js')) files.push(f);
        }
      };
      walk(path.join(root, 'mongoose'));
      const uses = files.flatMap((f) => fs.readFileSync(f, 'utf8').split('\n')
        .filter((l) => l.includes('csrfService.validate') && !l.trim().startsWith('//')));
      // 11 code uses; the workbook stage() serves two routes. Adding an upload
      // route? Add its path to MULTIPART_ROUTES and bump these.
      assert.equal(uses.length, 11);
      assert.equal(MULTIPART_ROUTES.length, 12);
      for (const p of ['/accident-report/quick', '/bank/statements/upload', '/upload-cards', '/employee/upload/x', '/inspect/x',
        '/website/media', '/website/media/x/replace', '/admin/branding/icon', '/company-docs/letterhead', '/weekly-sheet/import', '/job-register/import', '/job-register/x/files/upload']) {
        assert.ok(isMultipartRoute(p), p);
      }
      assert.ok(!isMultipartRoute('/website/media/x'));
      assert.ok(!isMultipartRoute('/cards/x/remove'));
    });
  });

  describe('exempt paths', () => {
    it('allows the built-in exempt path without a token', (_, done) => {
      process.env.STRICT_MODE = 'true';
      csrfService(
        makeReq({ method: 'POST', path: '/api/sso/token', originalUrl: '/api/sso/token', session: { csrfToken: 'real', save: mock.fn() } }),
        makeRes(),
        () => done()
      );
    });

    it('does not exempt sibling paths sharing the prefix', () => {
      process.env.STRICT_MODE = 'true';
      const res = makeRes();
      let nextCalled = false;
      csrfService(
        makeReq({ method: 'POST', path: '/api/sso/tokenx', originalUrl: '/api/sso/tokenx', session: { csrfToken: 'real', save: mock.fn() } }),
        res,
        () => { nextCalled = true; }
      );
      assert.equal(nextCalled, false);
      assert.equal(res._status, 403);
    });
  });

  describe('no session', () => {
    it('calls next() when session is missing', (_, done) => {
      csrfService(makeReq({ session: null }), makeRes(), () => done());
    });

    it('calls next() when session is undefined', (_, done) => {
      csrfService(makeReq({ session: undefined }), makeRes(), () => done());
    });
  });

  describe('error handling', () => {
    it('calls next() on internal error', (_, done) => {
      logger.info('(intentional error log follows — CSRF middleware error path)');
      const req = {
        method: 'POST',
        path: '/',
        originalUrl: '/',
        get session() { throw new Error('kaboom'); },
      };
      csrfService(req, makeRes(), () => done());
    });
  });
});
