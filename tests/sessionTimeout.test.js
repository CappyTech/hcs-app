import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import Cookie from 'express-session/session/cookie.js';
import router, { sessionExpiresAt, exposeSessionExpiry } from '../mongoose/routes/sessionTimeoutRoutes.js';

/** Session time limit warning (WCAG 2.2.1): the page knows when the session ends and can extend it. */

const extendHandler = router.stack.find((l) => l.route?.path === '/session/extend').route.stack[0].handle;

describe('session expiry', () => {
  it('reads the expiry from the session cookie', () => {
    const at = Date.now() + 3600_000;
    assert.equal(sessionExpiresAt({ session: { cookie: { expires: new Date(at) } } }), at);
    assert.equal(sessionExpiresAt({ session: {} }), null);
  });

  it('exposes it to templates only for a signed-in user', () => {
    const at = new Date(Date.now() + 1000);
    const res = { locals: {} };
    exposeSessionExpiry({ user: { _id: 1 }, session: { cookie: { expires: at } } }, res, () => {});
    assert.equal(res.locals.sessionExpiresAt, at.getTime());
    const anon = { locals: {} };
    exposeSessionExpiry({ session: { cookie: { expires: at } } }, anon, () => {});
    assert.equal(anon.locals.sessionExpiresAt, null);
  });

  /** Run the extend handler over a session that uses express-session's real Cookie. */
  async function extend(cookie) {
    const session = { cookie, save(cb) { cb(); } };
    const before = Date.now();
    const body = await new Promise((resolve) => {
      extendHandler({ user: { _id: 1 }, session }, { status() { return this; }, json: resolve });
    });
    return { body, session, before, after: Date.now() };
  }

  /** A session loaded from the store a while ago: one minute left of its configured lifetime. */
  function loadedCookie(originalMaxAge) {
    const cookie = new Cookie({ maxAge: 60_000 });
    cookie.originalMaxAge = originalMaxAge; // express-session restores this from the store
    return cookie;
  }

  it('extending marks the session changed and resets the cookie to its full lifetime', async () => {
    const lifetime = 2 * 3600_000;
    const { body, session, before, after } = await extend(loadedCookie(lifetime));
    assert.equal(body.ok, true);
    assert.ok(body.expiresAt >= before + lifetime && body.expiresAt <= after + lifetime,
      `expected expiry about ${lifetime}ms from now, got ${body.expiresAt - before}ms`);
    assert.equal(body.expiresAt, session.cookie.expires.getTime());
    assert.ok(session.extendedAt);
  });

  it('extending falls back to 8 hours when the cookie has no original max age', async () => {
    const eightHours = 8 * 3600_000;
    const { body, before, after } = await extend(loadedCookie(null));
    assert.ok(body.expiresAt >= before + eightHours && body.expiresAt <= after + eightHours,
      `expected expiry about 8h from now, got ${body.expiresAt - before}ms`);
  });

  it('refuses without a signed-in user', async () => {
    const res = await new Promise((resolve) => {
      const r = { code: 200, status(c) { this.code = c; return this; }, json() { resolve(this); } };
      extendHandler({ session: {} }, r);
    });
    assert.equal(res.code, 401);
  });

  it('the layout loads the warning script and writes the expiry meta tag', () => {
    const layout = fs.readFileSync(path.resolve('mongoose/views/tailwindcss/layout.ejs'), 'utf8');
    assert.match(layout, /name="session-expires-at"/);
    assert.match(layout, /session-timeout\.js/);
  });
});
