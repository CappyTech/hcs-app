import { describe, it, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';

import mdb from '../mongoose/services/mongooseDatabaseService.js';
import alertService from '../services/alertService.js';
import notificationService from '../services/notificationService.js';
import notifyService from '../services/notifyService.js';

/*
 * alertService: folding repeats, routing to destinations, the sweep's
 * "×N more" message and the daily digest. In-memory collections only;
 * enqueueAlert / enqueueSms / notifyUsers are mocked.
 */

const get = (o, path) => path.split('.').reduce((v, k) => (v == null ? v : v[k]), o);
function matches(doc, q) {
  return Object.entries(q).every(([k, v]) => {
    const d = get(doc, k);
    if (v && typeof v === 'object' && !(v instanceof Date)) {
      if ('$in' in v) return v.$in.map(String).includes(String(d));
      if ('$lte' in v) return d <= v.$lte;
      if ('$gte' in v) return d >= v.$gte;
      if ('$ne' in v) return d !== v.$ne;
    }
    if (v === null) return d == null;
    return String(d) === String(v);
  });
}
function coll(initial = []) {
  const rows = initial.map((r) => ({ ...r }));
  const wrap = (r) => (r ? Object.assign(r, { save: async () => r }) : r);
  const c = (v) => ({ select: () => c(v), sort: () => c(v), limit: () => c(v), lean: async () => v, then: (a, b) => Promise.resolve(v).then(a, b) });
  return {
    rows,
    find: (q = {}) => c(rows.filter((r) => matches(r, q)).map(wrap)),
    findOne: (q = {}) => c(wrap(rows.find((r) => matches(r, q)) || null)),
    create: async (d) => { const r = wrap({ uuid: `a${rows.length + 1}`, createdAt: new Date(), ...d }); rows.push(r); return r; },
    updateOne: async (q, p) => { const r = rows.find((x) => matches(x, q)); if (r) Object.assign(r, p.$set || p); return {}; },
  };
}

const T0 = new Date('2026-12-18T10:00:00Z');
let alerts; let dests; let routes; let types; let enqueued; let sms; let people;

beforeEach(() => {
  alerts = coll();
  dests = coll([
    { uuid: 'disc', name: 'Ops Discord', kind: 'discord', enabled: true, minSeverity: 'warning', digest: 'off' },
    { uuid: 'mail', name: 'IT inbox', kind: 'email', target: 'it@example.test', enabled: true, minSeverity: 'critical', digest: 'daily', lastDigestAt: null },
    { uuid: 'off', name: 'Old', kind: 'discord', enabled: false, minSeverity: 'info', digest: 'off' },
  ]);
  routes = coll();
  types = coll([{ key: 'alert-account-locked', enabled: true }, { key: 'alert-login-burst', enabled: true }, { key: 'alert-new-ip-sign-in', enabled: true }]);
  mdb.INTERNAL = { alert: alerts, alertDestination: dests, alertRoute: routes, emailType: types, user: coll([{ _id: 'u1', role: 'admin' }, { _id: 'u2', role: 'employee' }]) };
  enqueued = [];
  mock.method(notificationService, 'enqueueAlert', async (a) => { enqueued.push(a); return a; });
  sms = [];
  mock.method(notificationService, 'enqueueSms', async (a) => { sms.push(a); return a; });
  people = [];
  mock.method(notifyService, 'notifyUsers', async (a) => { people.push(a); return {}; });
});
afterEach(() => mock.restoreAll());

const at = (min) => new Date(T0.getTime() + min * 60_000);

describe('alertService.raise', () => {
  it('sends the first occurrence to destinations meeting its severity', async () => {
    await alertService._raise('alert-account-locked', { title: 'Locked', text: 'sam', groupKey: 'sam' }, at(0));
    assert.deepEqual(enqueued.map((e) => e.destinationId || e.to), ['disc'], 'warning: Discord only, not the critical-only inbox or the disabled one');
    assert.equal(alerts.rows.length, 1);
    assert.equal(alerts.rows[0].severity, 'warning');
    assert.equal(people.length, 1, 'people may opt in');
    assert.deepEqual(people[0].userIds.map(String), ['u1'], 'admins only');
  });

  it('folds repeats inside the window and sends nothing more', async () => {
    for (let i = 0; i < 5; i++) await alertService._raise('alert-account-locked', { title: 'Locked', groupKey: 'sam' }, at(i));
    assert.equal(enqueued.length, 1);
    assert.equal(alerts.rows[0].count, 5);
    assert.equal(alerts.rows[0].foldedSince, 4);
  });

  it('keeps different subjects apart', async () => {
    await alertService._raise('alert-account-locked', { title: 'Locked', groupKey: 'sam' }, at(0));
    await alertService._raise('alert-account-locked', { title: 'Locked', groupKey: 'kim' }, at(1));
    assert.equal(enqueued.length, 2);
  });

  it('an explicit route overrides severity defaults', async () => {
    routes.rows.push({ typeKey: 'alert-account-locked', useDefaults: false, destinationIds: ['mail'] });
    await alertService._raise('alert-account-locked', { title: 'Locked', groupKey: 'sam' }, at(0));
    assert.deepEqual(enqueued.map((e) => e.to), ['it@example.test']);
    assert.equal(enqueued[0].channel, 'email');
  });

  it('a critical alert reaches the critical-only inbox too', async () => {
    await alertService._raise('alert-login-burst', { title: 'Burst', groupKey: '203.0.113.9' }, at(0));
    assert.deepEqual(enqueued.map((e) => e.channel).sort(), ['discord', 'email']);
  });

  it('a disabled type sends nothing', async () => {
    types.rows[0].enabled = false;
    await alertService._raise('alert-account-locked', { title: 'Locked', groupKey: 'sam' }, at(0));
    assert.equal(enqueued.length, 0);
    assert.equal(alerts.rows.length, 0);
  });

  it('never throws, even with no database', async () => {
    mdb.INTERNAL = {};
    assert.doesNotThrow(() => alertService.raise('alert-account-locked', { title: 'x' }));
    await alertService._raise('alert-account-locked', { title: 'x' });
  });

  it('a sliding alert stays open while repeats keep coming', async () => {
    await alertService._raise('alert-login-burst', { title: 'Burst', groupKey: 'ip', slide: true }, at(0));
    await alertService._raise('alert-login-burst', { title: 'Burst', groupKey: 'ip', slide: true }, at(14));
    await alertService._raise('alert-login-burst', { title: 'Burst', groupKey: 'ip', slide: true }, at(28));
    assert.equal(enqueued.filter((e) => e.channel === 'discord').length, 1);
    assert.equal(alerts.rows[0].count, 3);
  });
});

describe('alertService.sweep', () => {
  it('sends one "more" message when a window closes with repeats, then closes it', async () => {
    for (let i = 0; i < 4; i++) await alertService._raise('alert-account-locked', { title: 'Locked', groupKey: 'sam' }, at(i));
    enqueued.length = 0;
    await alertService.sweep(at(10));
    assert.equal(enqueued.length, 0, 'window still open');
    await alertService.sweep(at(16));
    assert.equal(enqueued.length, 1);
    assert.match(enqueued[0].subject, /3 more/);
    assert.equal(alerts.rows[0].open, false);
    await alertService.sweep(at(30));
    assert.equal(enqueued.length, 1);
  });

  it('closes quietly when there were no repeats', async () => {
    await alertService._raise('alert-account-locked', { title: 'Locked', groupKey: 'sam' }, at(0));
    enqueued.length = 0;
    await alertService.sweep(at(16));
    assert.equal(enqueued.length, 0);
    assert.equal(alerts.rows[0].open, false);
  });

  it('a new occurrence after the window opens a new alert', async () => {
    await alertService._raise('alert-account-locked', { title: 'Locked', groupKey: 'sam' }, at(0));
    await alertService.sweep(at(16));
    await alertService._raise('alert-account-locked', { title: 'Locked', groupKey: 'sam' }, at(20));
    assert.equal(enqueued.length, 2);
  });
});

describe('alertService.digest', () => {
  it('sends once a day at 07:00 London to digest destinations, with counts', async () => {
    await alertService._raise('alert-account-locked', { title: 'Locked', groupKey: 'sam' }, at(0));
    await alertService._raise('alert-account-locked', { title: 'Locked', groupKey: 'sam' }, at(1));
    enqueued.length = 0;
    const six = new Date('2026-12-19T06:30:00Z');
    const seven = new Date('2026-12-19T07:10:00Z');
    await alertService.digest(six);
    assert.equal(enqueued.length, 0, 'not 7 yet');
    await alertService.digest(seven);
    assert.equal(enqueued.length, 1);
    assert.equal(enqueued[0].to, 'it@example.test');
    assert.match(enqueued[0].payload.text, /2/);
    await alertService.digest(new Date('2026-12-19T07:50:00Z'));
    assert.equal(enqueued.length, 1, 'once a day');
  });

  it('sends nothing when there were no alerts', async () => {
    await alertService.digest(new Date('2026-12-19T07:10:00Z'));
    assert.equal(enqueued.length, 0);
  });
});
