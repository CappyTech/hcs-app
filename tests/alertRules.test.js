import { describe, it, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';

import mdb from '../mongoose/services/mongooseDatabaseService.js';
import alertRules from '../services/alertRules.js';
import alertService from '../services/alertService.js';

/*
 * alertRules: which security events and job runs become alerts.
 * securityEvent is an in-memory fake; alertService.raise is mocked.
 */

let events; let raised;
function inRange(d, q) {
  if (q.$gte && !(d >= q.$gte)) return false;
  if (q.$lt && !(d < q.$lt)) return false;
  return true;
}
const matches = (r, q) => Object.entries(q).every(([k, v]) => {
  if (v && typeof v === 'object' && !(v instanceof Date)) {
    if ('$ne' in v) return String(r[k]) !== String(v.$ne);
    return inRange(r[k], v);
  }
  return String(r[k]) === String(v);
});

const T0 = new Date('2026-12-18T10:00:00Z');
const at = (min) => new Date(T0.getTime() + min * 60_000);
const PUBLIC = '203.0.113.9';

beforeEach(() => {
  events = [];
  mdb.INTERNAL = {
    securityEvent: {
      countDocuments: async (q) => events.filter((e) => matches(e, q)).length,
      exists: async (q) => (events.some((e) => matches(e, q)) ? { _id: 1 } : null),
    },
  };
  raised = [];
  mock.method(alertService, 'raise', (type, d) => { raised.push({ type, ...d }); });
  alertRules._resetJobs();
});
afterEach(() => mock.restoreAll());

async function event(e) {
  const doc = { _id: `e${events.length + 1}`, createdAt: T0, ...e };
  events.push(doc);
  await alertRules.onSecurityEvent(doc);
  return doc;
}

describe('isPublicIp', () => {
  it('rejects private, loopback, CGNAT and unknown addresses', () => {
    for (const ip of ['10.0.0.1', '172.18.0.5', '192.168.1.2', '127.0.0.1', '::1', '100.64.1.1', 'fd00::1', 'fe80::1', '169.254.1.1', 'unknown', '', null]) {
      assert.equal(alertRules.isPublicIp(ip), false, String(ip));
    }
    assert.equal(alertRules.isPublicIp(PUBLIC), true);
    assert.equal(alertRules.isPublicIp('2001:db8::1'), true);
  });
});

describe('single security events', () => {
  it('maps lockout, 2FA removal and SSO refusal', async () => {
    await event({ type: 'account_locked', userId: 'id-sam', username: 'sam', ip: PUBLIC });
    await event({ type: 'totp_disabled', userId: 'id-sam', username: 'sam', actorName: 'admin', ip: PUBLIC });
    await event({ type: 'sso_token_denied', userId: 'id-kim', username: 'kim', ip: PUBLIC });
    assert.deepEqual(raised.map((r) => r.type), ['alert-account-locked', 'alert-2fa-removed', 'alert-sso-denied']);
    assert.equal(raised[0].groupKey, 'sam');
    assert.ok(raised[0].fields.some((f) => f.value === PUBLIC));
  });

  it('spots admin being granted from both role change shapes', async () => {
    await event({ type: 'role_changed', userId: 'id-a', username: 'a', meta: { from: 'employee', to: 'admin' } });
    await event({ type: 'role_changed', userId: 'id-b', username: 'b', meta: { field: 'roles', from: ['employee'], to: ['employee', 'admin'] } });
    await event({ type: 'role_changed', userId: 'id-c', username: 'c', meta: { field: 'roles', from: ['admin'], to: ['admin', 'employee'] } });
    await event({ type: 'role_changed', userId: 'id-d', username: 'd', meta: { from: 'admin', to: 'employee' } });
    await event({ type: 'role_changed', userId: 'id-e', username: 'e', meta: { field: 'canSeeValues', from: false, to: true } });
    assert.deepEqual(raised.map((r) => r.groupKey), ['a', 'b']);
    assert.ok(raised.every((r) => r.type === 'alert-admin-granted'));
  });

  it('ignores everything else', async () => {
    await event({ type: 'bank_rule_created', username: 'sam' });
    await event({ type: 'logout', username: 'sam' });
    assert.equal(raised.length, 0);
  });
});

describe('unknown accounts', () => {
  it('never passes on what was typed for an unknown account', async () => {
    for (let i = 0; i < 10; i++) await event({ type: 'login_failed', ip: PUBLIC, username: 'someone@example.test', userId: null, createdAt: at(i * 0.1) });
    assert.equal(raised.length, 1);
    assert.ok(!JSON.stringify(raised[0]).includes('someone@example.test'));
  });
});

describe('addresses hidden by the proxy', () => {
  it('warns once a day that detection is blind', async () => {
    const { default: logger } = await import('../services/loggerService.js');
    const warn = mock.method(logger, 'warn', () => {});
    alertRules._resetJobs();
    await event({ type: 'login_failed', ip: '172.18.0.5', createdAt: at(0) });
    await event({ type: 'login_failed', ip: '172.18.0.5', createdAt: at(1) });
    const hits = warn.mock.calls.filter((c) => /TRUST_PROXY/.test(c.arguments[0]));
    assert.equal(hits.length, 1);
  });
});

describe('failed sign-in burst', () => {
  it('fires at the 10th failure from one public address, not the 9th', async () => {
    for (let i = 0; i < 9; i++) await event({ type: 'login_failed', ip: PUBLIC, createdAt: at(i * 0.5) });
    assert.equal(raised.length, 0);
    await event({ type: 'login_failed', ip: PUBLIC, createdAt: at(5) });
    assert.equal(raised.length, 1);
    assert.equal(raised[0].type, 'alert-login-burst');
    assert.equal(raised[0].groupKey, PUBLIC);
    assert.equal(raised[0].slide, true);
  });

  it('only counts failures inside the window', async () => {
    for (let i = 0; i < 9; i++) await event({ type: 'login_failed', ip: PUBLIC, createdAt: at(-30) });
    await event({ type: 'login_failed', ip: PUBLIC, createdAt: at(0) });
    assert.equal(raised.length, 0);
  });

  it('ignores addresses hidden by the proxy', async () => {
    for (let i = 0; i < 20; i++) await event({ type: 'login_failed', ip: '172.18.0.5', createdAt: at(0) });
    assert.equal(raised.length, 0);
  });
});

describe('sign-in from a new address', () => {
  it('skips someone\'s first ever sign-in', async () => {
    await event({ type: 'login_success', userId: 'u1', username: 'sam', ip: PUBLIC, createdAt: at(0) });
    assert.equal(raised.length, 0);
  });

  it('fires when the address is new for that person', async () => {
    events.push({ _id: 'old', type: 'login_success', userId: 'u1', ip: '198.51.100.1', createdAt: at(-60 * 24) });
    await event({ type: 'login_success', userId: 'u1', username: 'sam', ip: PUBLIC, createdAt: at(0) });
    assert.equal(raised.length, 1);
    assert.equal(raised[0].type, 'alert-new-ip-sign-in');
  });

  it('stays quiet for an address used recently', async () => {
    events.push({ _id: 'old', type: 'login_success', userId: 'u1', ip: PUBLIC, createdAt: at(-60 * 24) });
    await event({ type: 'login_success', userId: 'u1', username: 'sam', ip: PUBLIC, createdAt: at(0) });
    assert.equal(raised.length, 0);
  });

  it('ignores private addresses', async () => {
    events.push({ _id: 'old', type: 'login_success', userId: 'u1', ip: '198.51.100.1', createdAt: at(-60) });
    await event({ type: 'login_success', userId: 'u1', username: 'sam', ip: '10.1.1.1', createdAt: at(0) });
    assert.equal(raised.length, 0);
  });
});

describe('background job streaks', () => {
  const H = 60 * 60_000;
  it('alerts on the first failure, stays quiet, reminds after 6 hours, says when recovered', () => {
    const t = (h) => new Date(T0.getTime() + h * H);
    alertRules.onJobRun({ name: 'paperless-grab', ok: false, error: 'ECONNREFUSED', now: t(0) });
    alertRules.onJobRun({ name: 'paperless-grab', ok: false, error: 'ECONNREFUSED', now: t(1) });
    alertRules.onJobRun({ name: 'paperless-grab', ok: false, error: 'ECONNREFUSED', now: t(5) });
    assert.equal(raised.length, 1);
    alertRules.onJobRun({ name: 'paperless-grab', ok: false, error: 'ECONNREFUSED', now: t(6.1) });
    assert.equal(raised.length, 2);
    assert.match(raised[1].title, /still failing/);
    alertRules.onJobRun({ name: 'paperless-grab', ok: true, now: t(7) });
    assert.equal(raised.length, 3);
    assert.match(raised[2].title, /recovered after 4 failures/);
    alertRules.onJobRun({ name: 'paperless-grab', ok: true, now: t(8) });
    assert.equal(raised.length, 3);
  });

  it('ignores its own jobs and the outbox', () => {
    for (const name of ['notification-outbox', 'alert-sweep', 'alert-digest']) alertRules.onJobRun({ name, ok: false, error: 'x' });
    assert.equal(raised.length, 0);
  });

  it('ignores skipped runs', () => {
    alertRules.onJobRun({ name: 'x', ok: false, skipped: true });
    assert.equal(raised.length, 0);
  });
});

describe('hooks', () => {
  it('the scheduler reports each run to its listener', async () => {
    const { default: scheduler } = await import('../mongoose/services/jobSchedulerService.js');
    scheduler._reset();
    const runs = [];
    scheduler.setRunListener((r) => runs.push(r));
    scheduler.register('t-ok', { run: async () => 1 });
    scheduler.register('t-bad', { run: async () => { throw new Error('nope'); } });
    await scheduler.runNow('t-ok');
    await scheduler.runNow('t-bad');
    assert.deepEqual(runs.map((r) => [r.name, r.ok, r.error ?? null]), [['t-ok', true, null], ['t-bad', false, 'nope']]);
    scheduler.setRunListener(() => { throw new Error('listener blew up'); });
    const r = await scheduler.runNow('t-ok');
    assert.equal(r.ok, true, 'a throwing listener never breaks a job');
    scheduler.setRunListener(null);
    scheduler._reset();
  });

  it('auditLogService hands each stored event to the rules', async () => {
    const { default: auditLog } = await import('../services/auditLogService.js');
    const seen = [];
    mock.method(alertRules, 'onSecurityEvent', async (d) => { seen.push(d.type); });
    mdb.INTERNAL.securityEvent.create = async (d) => ({ _id: 'x', ...d });
    auditLog.record('account_locked', null, { username: 'sam' });
    await new Promise((r) => setTimeout(r, 20));
    assert.deepEqual(seen, ['account_locked']);
  });
});
