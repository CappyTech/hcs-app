import { describe, it, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';

/*
 * authService requires mdb and rbac at top-level.
 * Patch mdb singleton; use real rbac (pure config).
 */
import mdb from '../mongoose/services/mongooseDatabaseService.js';
import __authService from '../services/authService.js';

let userFindByIdResult = null;

function patchMdb() {
  mdb.INTERNAL = {
    ...mdb.INTERNAL,
    user: {
      findById: mock.fn(() => Promise.resolve(userFindByIdResult)),
    },
  };
}

const {
  ensureAuthenticated,
  ensureRoles,
  ensureRole,
  ensureAnyRole,
  ensureModelAccess,
  ensureOwnership,
  ensureRouteAccess,
  ensureDepartment,
} = __authService;

/* ── helpers ──────────────────────────────────────────────────────── */
function makeReq(overrides = {}) {
  return {
    originalUrl: '/dashboard',
    path: '/dashboard',
    session: { user: { id: 'user1' } },
    user: null,
    ...overrides,
  };
}

function makeRes() {
  const res = {
    _redirectUrl: null,
    _status: null,
    redirect: mock.fn((url) => { res._redirectUrl = url; }),
    status: mock.fn((code) => { res._status = code; return res; }),
    send: mock.fn(),
  };
  return res;
}

// A next() that records every call, so a test can tell a pass-through
// (next()) from a refusal (next({ statusCode: 401/403 })).
function makeNext() {
  const next = (err) => { next.calls.push(err); };
  next.calls = [];
  return next;
}

function assertPassed(next) {
  assert.equal(next.calls.length, 1, 'next should be called exactly once');
  assert.equal(next.calls[0], undefined, `next was called with an error: ${JSON.stringify(next.calls[0])}`);
}

/* ── tests ─────────────────────────────────────────────────────────── */
describe('authService', () => {
  beforeEach(() => {
    userFindByIdResult = null;
    patchMdb();
  });

  describe('ensureAuthenticated', () => {
    it('allows public paths without session', async () => {
      const req = makeReq({ originalUrl: '/user/login', session: {} });
      const next = makeNext();
      await ensureAuthenticated(req, makeRes(), next);
      assertPassed(next);
    });

    it('allows root path as public', async () => {
      const req = makeReq({ originalUrl: '/', session: {} });
      const next = makeNext();
      await ensureAuthenticated(req, makeRes(), next);
      assertPassed(next);
    });

    it('loads user on public path if session exists', async () => {
      userFindByIdResult = { _id: 'user1', role: 'admin' };
      patchMdb();
      const req = makeReq({ originalUrl: '/user/login' });
      const next = makeNext();
      await ensureAuthenticated(req, makeRes(), next);
      assertPassed(next);
      assert.equal(req.user, userFindByIdResult);
    });

    it('redirects to login when no session on protected path', async () => {
      const req = makeReq({ originalUrl: '/dashboard', session: {} });
      const res = makeRes();
      await ensureAuthenticated(req, res, () => {});
      assert.ok(res._redirectUrl.startsWith('/user/login'));
      assert.ok(res._redirectUrl.includes('next='));
    });

    it('sets req.user when user found in DB', async () => {
      userFindByIdResult = { _id: 'user1', role: 'admin', emailVerified: true, totpEnabled: true };
      patchMdb();
      const req = makeReq();
      const next = makeNext();
      await ensureAuthenticated(req, makeRes(), next);
      assertPassed(next);
      assert.equal(req.user.role, 'admin');
    });

    it('redirects privileged role without TOTP to account page', async () => {
      userFindByIdResult = { _id: 'user1', role: 'admin', emailVerified: true, totpEnabled: false };
      patchMdb();
      const res = makeRes();
      await ensureAuthenticated(makeReq({ originalUrl: '/dashboard' }), res, () => {});
      assert.equal(res._redirectUrl, '/user/account');
    });

    it('allows privileged role without TOTP to reach the account page', async () => {
      userFindByIdResult = { _id: 'user1', role: 'admin', emailVerified: true, totpEnabled: false };
      patchMdb();
      const next = makeNext();
      await ensureAuthenticated(
        makeReq({ originalUrl: '/user/account' }),
        makeRes(),
        next
      );
      assertPassed(next);
    });

    it('does not require TOTP for non-privileged roles', async () => {
      userFindByIdResult = { _id: 'user1', role: 'employee', emailVerified: true, totpEnabled: false };
      patchMdb();
      const next = makeNext();
      await ensureAuthenticated(makeReq(), makeRes(), next);
      assertPassed(next);
    });

    it('REQUIRE_2FA_ROLES="" disables 2FA enforcement', async () => {
      process.env.REQUIRE_2FA_ROLES = '';
      try {
        userFindByIdResult = { _id: 'user1', role: 'admin', emailVerified: true, totpEnabled: false };
        patchMdb();
        const next = makeNext();
        await ensureAuthenticated(makeReq(), makeRes(), next);
        assertPassed(next);
      } finally {
        delete process.env.REQUIRE_2FA_ROLES;
      }
    });

    it('redirects to login when user not found in DB', async () => {
      userFindByIdResult = null;
      patchMdb();
      const res = makeRes();
      await ensureAuthenticated(makeReq(), res, () => {});
      assert.equal(res._redirectUrl, '/user/login');
    });

    it('redirects unverified user to verify-pending', async () => {
      userFindByIdResult = { _id: 'u1', emailVerified: false, emailVerificationToken: 'tok' };
      patchMdb();
      const res = makeRes();
      await ensureAuthenticated(makeReq({ originalUrl: '/dashboard' }), res, () => {});
      assert.equal(res._redirectUrl, '/user/verify-pending');
    });

    it('allows unverified user to access verify-pending page', async () => {
      userFindByIdResult = { _id: 'u1', emailVerified: false, emailVerificationToken: 'tok' };
      patchMdb();
      const next = makeNext();
      await ensureAuthenticated(
        makeReq({ originalUrl: '/user/verify-pending' }),
        makeRes(),
        next
      );
      assertPassed(next);
    });

    it('treats legacy users (emailVerified undefined) as verified', async () => {
      userFindByIdResult = { _id: 'u1' };
      patchMdb();
      const next = makeNext();
      await ensureAuthenticated(makeReq(), makeRes(), next);
      assertPassed(next);
    });

    it('allows resource paths without auth', async () => {
      const req = makeReq({ originalUrl: '/resources/css/style.css', session: {} });
      const next = makeNext();
      await ensureAuthenticated(req, makeRes(), next);
      assertPassed(next);
    });

    it('calls next with error on DB failure', async () => {
      mdb.INTERNAL.user.findById = mock.fn(() => Promise.reject(new Error('DB down')));
      let nextErr = null;
      await ensureAuthenticated(makeReq(), makeRes(), (err) => { nextErr = err; });
      assert.ok(nextErr);
      assert.equal(nextErr.statusCode, 500);
    });
  });

  describe('ensureRoles', () => {
    it('allows matching role', (_, done) => {
      const mw = ensureRoles('admin', 'accountant');
      mw({ user: { role: 'admin', customPermissions: {} }, path: '/x' }, makeRes(), (err) => done(err));
    });

    it('rejects non-matching role with 403', () => {
      const mw = ensureRoles('admin');
      let nextErr = null;
      mw({ user: { role: 'employee', customPermissions: {} }, path: '/x' }, makeRes(), (err) => { nextErr = err; });
      assert.equal(nextErr.statusCode, 403);
    });

    it('returns 401 when no user', () => {
      const mw = ensureRoles('admin');
      let nextErr = null;
      mw({ user: null, path: '/x' }, makeRes(), (err) => { nextErr = err; });
      assert.equal(nextErr.statusCode, 401);
    });

    it('allows via custom route permission', () => {
      const mw = ensureRoles('admin');
      const req = {
        user: { role: 'employee', customPermissions: { routes: ['/admin'] } },
        path: '/admin',
      };
      const next = makeNext();
      mw(req, makeRes(), next);
      assertPassed(next);
    });
  });

  describe('ensureRole', () => {
    it('public role is a passthrough', (_, done) => {
      ensureRole('public')({}, makeRes(), (err) => done(err));
    });

    it('defaults to admin', () => {
      const mw = ensureRole();
      let nextErr = null;
      mw({ user: { role: 'employee', customPermissions: {} }, path: '/x' }, makeRes(), (err) => { nextErr = err; });
      assert.equal(nextErr.statusCode, 403);
    });
  });

  describe('ensureAnyRole', () => {
    it('allows any authenticated user', (_, done) => {
      ensureAnyRole()({ user: { role: 'employee' } }, makeRes(), (err) => done(err));
    });

    it('returns 401 when no user', () => {
      let nextErr = null;
      ensureAnyRole()({ user: null }, makeRes(), (err) => { nextErr = err; });
      assert.equal(nextErr.statusCode, 401);
    });
  });

  describe('ensureModelAccess', () => {
    it('allows admin for any model', (_, done) => {
      const mw = ensureModelAccess('invoice', 'r');
      const req = { user: { role: 'admin', customPermissions: {} } };
      mw(req, makeRes(), (err) => {
        if (err) return done(err);
        assert.deepStrictEqual(req.rbac, { ownOnly: false, model: 'invoice', operation: 'r' });
        done();
      });
    });

    it('returns 403 for role none', () => {
      let nextErr = null;
      ensureModelAccess('invoice', 'r')(
        { user: { role: 'none', customPermissions: {} } },
        makeRes(),
        (err) => { nextErr = err; }
      );
      assert.equal(nextErr.statusCode, 403);
    });

    it('returns 401 when no user', () => {
      let nextErr = null;
      ensureModelAccess('invoice', 'r')({ user: null }, makeRes(), (err) => { nextErr = err; });
      assert.equal(nextErr.statusCode, 401);
    });
  });

  describe('ensureOwnership', () => {
    it('admin gets empty filter', (_, done) => {
      const req = { user: { role: 'admin' } };
      ensureOwnership('attendance')(req, makeRes(), (err) => {
        if (err) return done(err);
        assert.deepStrictEqual(req.ownershipFilter, {});
        done();
      });
    });

    it('non-ownOnly gets empty filter', (_, done) => {
      const req = { user: { role: 'accountant' }, rbac: { ownOnly: false } };
      ensureOwnership('invoice')(req, makeRes(), (err) => {
        if (err) return done(err);
        assert.deepStrictEqual(req.ownershipFilter, {});
        done();
      });
    });

    it('ownOnly builds filter from ownership config', (_, done) => {
      const req = { user: { role: 'employee', employeeId: 'emp1' }, rbac: { ownOnly: true } };
      ensureOwnership('attendance')(req, makeRes(), (err) => {
        if (err) return done(err);
        assert.deepStrictEqual(req.ownershipFilter, { employeeId: 'emp1' });
        done();
      });
    });

    it('returns 403 when user lacks linked field', () => {
      let nextErr = null;
      ensureOwnership('attendance')(
        { user: { role: 'employee' }, rbac: { ownOnly: true } },
        makeRes(),
        (err) => { nextErr = err; }
      );
      assert.equal(nextErr.statusCode, 403);
    });

    it('returns 401 when no user', () => {
      let nextErr = null;
      ensureOwnership('attendance')({ user: null }, makeRes(), (err) => { nextErr = err; });
      assert.equal(nextErr.statusCode, 401);
    });
  });

  describe('ensureRouteAccess', () => {
    it('allows when no pattern matches', (_, done) => {
      ensureRouteAccess(
        { user: { role: 'employee', customPermissions: {} }, path: '/some-unknown-path' },
        makeRes(),
        (err) => done(err)
      );
    });

    it('returns 403 for disallowed route', () => {
      let nextErr = null;
      ensureRouteAccess(
        { user: { role: 'employee', customPermissions: {} }, path: '/admin' },
        makeRes(),
        (err) => { nextErr = err; }
      );
      assert.equal(nextErr.statusCode, 403);
    });

    it('passes through when no user', (_, done) => {
      ensureRouteAccess({ user: null, path: '/admin' }, makeRes(), (err) => done(err));
    });
  });

  describe('ensureDepartment', () => {
    it('allows admin for any department', (_, done) => {
      ensureDepartment('finance')(
        { user: { role: 'admin', customPermissions: {} } },
        makeRes(),
        (err) => done(err)
      );
    });

    it('returns 403 for employee accessing admin department', () => {
      let nextErr = null;
      ensureDepartment('admin')(
        { user: { role: 'employee', customPermissions: {} } },
        makeRes(),
        (err) => { nextErr = err; }
      );
      assert.equal(nextErr.statusCode, 403);
    });

    it('returns 401 when no user', () => {
      let nextErr = null;
      ensureDepartment('admin')({ user: null }, makeRes(), (err) => { nextErr = err; });
      assert.equal(nextErr.statusCode, 401);
    });
  });
});
