import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { replayMiddleware, isReplay, _claims } from '../services/offlineReplayService.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (f) => fs.readFileSync(path.join(ROOT, f), 'utf8');

/** A replayed POST through the middleware, then `handler` as the route. */
function run({ headers = {}, session = {}, handler }) {
  const lower = Object.fromEntries(Object.entries(headers).map(([k, v]) => [k.toLowerCase(), v]));
  const req = { method: 'POST', session, get: (h) => lower[h.toLowerCase()], flash: () => [] };
  const out = { status: 200, body: null, rendered: null };
  const finish = [];
  const res = {
    statusCode: 200,
    on(ev, fn) { if (ev === 'finish') finish.push(fn); return this; },
    status(c) { out.status = c; this.statusCode = c; return this; },
    json(b) { out.body = b; finish.forEach((fn) => fn()); return this; },
    redirect() { out.body = 'real redirect'; return this; },
    render(v) { out.rendered = v; return this; },
  };
  let passed = false;
  replayMiddleware(req, res, () => { passed = true; handler?.(req, res); });
  return { out, passed, req };
}

const replay = (id = 'abc12345-xyz') => ({ 'X-Offline-Replay': '1', 'X-Offline-Id': id });

describe('offline capture: the server answer', () => {
  beforeEach(() => _claims.clear());

  it('runs the same id once when two copies arrive together; the second is told to try later', () => {
    const first = run({ session: {}, headers: replay('race1234-a'), handler: () => {} }); // still saving
    assert.ok(first.passed);
    const second = run({ session: {}, headers: replay('race1234-a'), handler: (req, res) => res.redirect('/x') });
    assert.equal(second.passed, false);
    assert.equal(second.out.status, 503);
  });

  it('leaves ordinary requests alone', () => {
    const { passed, out } = run({ headers: {}, handler: (req, res) => res.redirect('/x') });
    assert.ok(passed);
    assert.equal(out.body, 'real redirect');
    assert.equal(isReplay({ method: 'GET', get: () => '1' }), false);
  });

  it('answers a saved redirect with the success message as JSON, once per id', () => {
    const session = {};
    const save = (req, res) => { req.flash('success', 'Recorded.'); res.redirect('/site-day'); };
    let r = run({ headers: replay(), session, handler: save });
    assert.equal(r.out.status, 200);
    assert.deepEqual(r.out.body, { ok: true, message: 'Recorded.', redirect: '/site-day' });
    let ran = false;
    r = run({ headers: replay(), session, handler: () => { ran = true; } });
    assert.equal(ran, false, 'the same id runs once');
    assert.equal(r.out.body.duplicate, true);
  });

  it('answers a refusal with its error, and lets it be sent again', () => {
    const session = {};
    const refuse = (req, res) => { req.flash('error', 'Say what is wrong.'); res.redirect(303, '/inspect'); };
    let r = run({ headers: replay(), session, handler: refuse });
    assert.equal(r.out.status, 422);
    assert.deepEqual(r.out.body, { ok: false, message: 'Say what is wrong.', redirect: '/inspect' });
    let ran = false;
    r = run({ headers: replay(), session, handler: () => { ran = true; } });
    assert.ok(ran, 'a refused id is not remembered');
  });

  it('says sign in instead of sending the login page', () => {
    const r = run({ headers: replay(), handler: (req, res) => res.redirect('/user/login?next=%2Finspect') });
    assert.equal(r.out.status, 401);
    assert.equal(r.out.body.signIn, true);
  });

  it('needs an id, and counts a rendered confirmation as saved', () => {
    assert.equal(run({ headers: { 'X-Offline-Replay': '1' } }).out.status, 400);
    const session = {};
    run({ headers: replay('page-answer-1'), session, handler: (req, res) => res.render('done') });
    assert.deepEqual(session.offlineReplayIds, ['page-answer-1']);
  });
});

describe('offline capture: wiring', () => {
  const routesIn = (src, name) => {
    const block = src.slice(src.indexOf(name));
    return [...block.slice(0, block.indexOf('];')).matchAll(/\/\^(.+?)\$\//g)].map((m) => m[1]);
  };

  it('the worker and the page agree on which forms are kept', () => {
    const sw = routesIn(read('public/service-worker.js'), 'const OUTBOX_ROUTES');
    const page = routesIn(read('public/js/offline-outbox.js'), 'var ROUTES');
    assert.ok(sw.length >= 8);
    assert.deepEqual(page, sw);
  });

  it('the kept routes match the real form addresses', () => {
    const sw = read('public/service-worker.js');
    const ctx = {};
    vm.runInNewContext(`${sw.slice(sw.indexOf('const OUTBOX_ROUTES'), sw.indexOf('const OUTBOX_DB'))}; this.r = OUTBOX_ROUTES;`, ctx);
    const kept = (p) => ctx.r.some((r) => r.pattern.test(p));
    const uuid = '11111111-1111-4111-8111-111111111111';
    for (const p of ['/site-day/brief', `/inspect/${uuid}`, '/inspect/items', `/attendance/${uuid}/sign-in`, `/my-rams/${uuid}`, '/sign-rams', '/accident-report', '/accident-report/quick']) {
      assert.ok(kept(p), p);
    }
    for (const p of ['/user/login', `/inspect/${uuid}/remove`, '/accidents/x', '/admin/users']) assert.ok(!kept(p), p);
  });

  it('the worker still never caches a page, and its version moved on', () => {
    const sw = read('public/service-worker.js');
    assert.match(sw, /const VERSION = 'v6'/);
    // Pages: network only; only static assets are ever put in the cache.
    assert.equal((sw.match(/cache\.put\(/g) || []).length, 1);
    assert.match(sw, /fetch\(request\)\.catch\(async \(\) => \(await caches\.match\(OFFLINE_URL\)\)/);
    assert.match(sw, /'Cache-Control': 'no-store'/);
  });

  it('mounts the replay answer after flash and before the sign-in guard; the layout says whose forms', () => {
    const app = read('app.js');
    const flash = app.indexOf('appRouter.use(__flashService);');
    const replayAt = app.indexOf('appRouter.use(__offlineReplay);');
    const auth = app.indexOf('appRouter.use(authService.ensureAuthenticated);');
    assert.ok(flash > 0 && replayAt > flash && auth > replayAt);
    const layout = read('mongoose/views/tailwindcss/layout.ejs');
    assert.match(layout, /<meta name="outbox-user" content="<%= locals.outboxUser \|\| '' %>">/);
    assert.match(layout, /src="\/resources\/js\/offline-outbox\.js"/);
  });
});
