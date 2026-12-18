if (!process.env.ENCRYPTION_KEY) process.env.ENCRYPTION_KEY = 'test-key-for-unit-tests-only';
import { describe, it, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import ejs from 'ejs';

import mdb from '../mongoose/services/mongooseDatabaseService.js';
const { default: ctrl } = await import('../mongoose/controllers/alertsController.js');
const { default: encryption } = await import('../services/encryptionService.js');
import alertService from '../services/alertService.js';

/*
 * Settings → System → Alerts: validation, write-only secrets, rules, views.
 * In-memory collections; alertService.sendTest mocked.
 */
const VIEWS = path.resolve('mongoose/views/tailwindcss');
const DISCORD = 'https://discord.com/api/webhooks/123456/abcDEF-ghi_jk';

describe('validateDestination', () => {
  const v = ctrl.validateDestination;
  it('accepts a proper Discord webhook', () => {
    assert.deepEqual(v({ name: 'Ops', kind: 'discord', target: DISCORD, minSeverity: 'warning', digest: 'off' }).errors, []);
  });
  it('refuses http, non-Discord hosts and look-alikes for Discord', () => {
    for (const t of ['http://discord.com/api/webhooks/1/a', 'https://evil.test/api/webhooks/1/a', 'https://discord.com.evil.test/api/webhooks/1/a', 'https://discord.com/api/webhooks/x/a']) {
      assert.ok(v({ name: 'x', kind: 'discord', target: t }).errors.length, t);
    }
  });
  it('generic webhooks must be https', () => {
    assert.ok(v({ name: 'x', kind: 'webhook', target: 'http://hooks.example.test/a' }).errors.length);
    assert.deepEqual(v({ name: 'x', kind: 'webhook', target: 'https://hooks.example.test/a' }).errors, []);
  });
  it('checks email and phone numbers', () => {
    assert.ok(v({ name: 'x', kind: 'email', target: 'not-an-email' }).errors.length);
    assert.deepEqual(v({ name: 'x', kind: 'email', target: 'it@example.test' }).errors, []);
    assert.ok(v({ name: 'x', kind: 'sms', target: '07700900001' }).errors.length);
    assert.deepEqual(v({ name: 'x', kind: 'sms', target: '+447700900001' }).errors, []);
  });
  it('needs a name and a known kind', () => {
    assert.ok(v({ name: '', kind: 'email', target: 'a@b.test' }).errors.length);
    assert.ok(v({ name: 'x', kind: 'pager', target: 'a' }).errors.length);
  });
  it('a blank target is fine when editing (keeps the stored one)', () => {
    assert.deepEqual(v({ name: 'x', kind: 'discord', target: '' }, { kind: 'discord' }).errors, []);
    assert.ok(v({ name: 'x', kind: 'webhook', target: '' }, { kind: 'discord' }).errors.length, 'changing kind needs a new target');
  });
});

function res() {
  const r = { redirected: null, rendered: null, status: 200 };
  r.redirect = (u) => { r.redirected = u; };
  r.render = (v, l) => { r.rendered = { v, l }; };
  return r;
}
const req = (body = {}, params = {}) => ({ body, params, query: {}, flash: (k, m) => { (req.flashes ||= []).push([k, m]); }, user: { _id: 'admin', username: 'admin' } });

describe('destination POSTs', () => {
  let dests; let routes; let types;
  beforeEach(() => {
    dests = []; routes = []; types = [{ key: 'alert-login-burst', enabled: true }];
    mdb.INTERNAL = {
      alertDestination: {
        create: async (d) => { const r = { uuid: `d${dests.length + 1}`, ...d }; dests.push(r); return r; },
        findOne: (q) => ({ lean: async () => dests.find((d) => d.uuid === q.uuid) || null }),
        updateOne: async (q, p) => { Object.assign(dests.find((d) => d.uuid === q.uuid), p.$set); return {}; },
        deleteOne: async (q) => { dests = dests.filter((d) => d.uuid !== q.uuid); return {}; },
        find: () => ({ sort: () => ({ lean: async () => dests }) , lean: async () => dests }),
      },
      alertRoute: {
        findOneAndUpdate: async (q, p) => { let r = routes.find((x) => x.typeKey === q.typeKey); if (!r) { r = { typeKey: q.typeKey }; routes.push(r); } Object.assign(r, p.$set); return r; },
        find: () => ({ lean: async () => routes }),
        updateMany: async () => ({}),
      },
      emailType: {
        updateOne: async (q, p) => { Object.assign(types.find((t) => t.key === q.key) || {}, p.$set); return {}; },
        find: () => ({ lean: async () => types }),
      },
    };
  });
  afterEach(() => mock.restoreAll());

  it('stores the Discord URL encrypted', async () => {
    const r = res();
    await ctrl.postCreate(req({ name: 'Ops', kind: 'discord', target: DISCORD, minSeverity: 'warning', digest: 'off', enabled: 'on' }), r, (e) => { throw e; });
    assert.equal(dests.length, 1);
    assert.notEqual(dests[0].target, DISCORD);
    assert.equal(encryption.decrypt(dests[0].target), DISCORD);
    assert.ok(r.redirected);
  });

  it('refuses a bad URL and stores nothing', async () => {
    const r = res();
    await ctrl.postCreate(req({ name: 'Ops', kind: 'discord', target: 'https://evil.test/x' }), r, (e) => { throw e; });
    assert.equal(dests.length, 0);
    assert.ok(r.rendered, 'form shown again');
    assert.ok(r.rendered.l.errors.length);
    assert.equal(r.rendered.l.form.target, '', 'the typed URL is not echoed back');
  });

  it('editing with a blank URL keeps the stored one', async () => {
    const enc = encryption.encrypt(DISCORD);
    dests.push({ uuid: 'd9', name: 'Ops', kind: 'discord', target: enc, minSeverity: 'warning', digest: 'off', enabled: true });
    await ctrl.postUpdate(req({ name: 'Ops 2', kind: 'discord', target: '', minSeverity: 'critical', digest: 'daily' }, { uuid: 'd9' }), res(), (e) => { throw e; });
    assert.equal(dests[0].target, enc);
    assert.equal(dests[0].name, 'Ops 2');
    assert.equal(dests[0].minSeverity, 'critical');
    assert.equal(dests[0].enabled, false, 'unchecked box turns it off');
  });

  it('test button reports the result', async () => {
    mock.method(alertService, 'sendTest', async () => ({ ok: false, error: 'webhook answered 404' }));
    const rq = req({}, { uuid: 'd1' });
    const r = res();
    await ctrl.postTest(rq, r, (e) => { throw e; });
    assert.deepEqual(req.flashes.at(-1), ['error', 'The test failed: webhook answered 404']);
  });

  it('rules save the on/off switch and chosen destinations', async () => {
    await ctrl.postRules(req({ 'enabled:alert-login-burst': 'on', 'mode:alert-login-burst': 'chosen', 'dest:alert-login-burst': ['d1', 'd2'] }), res(), (e) => { throw e; });
    const burst = () => routes.find((r) => r.typeKey === 'alert-login-burst');
    assert.deepEqual(burst(), { typeKey: 'alert-login-burst', useDefaults: false, destinationIds: ['d1', 'd2'] });
    assert.equal(types[0].enabled, true);
    await ctrl.postRules(req({ 'mode:alert-login-burst': 'default', 'dest:alert-login-burst': 'd1' }), res(), (e) => { throw e; });
    assert.equal(burst().useDefaults, true);
    assert.deepEqual(burst().destinationIds, []);
    assert.equal(types[0].enabled, false, 'unticked turns the type off');
  });
});

describe('views', () => {
  const base = { csrfToken: 't', title: 'Alerts', user: { username: 'admin' } };
  const render = (file, locals) => ejs.renderFile(path.join(VIEWS, 'admin', 'alerts', file), { ...base, ...locals }, { views: [VIEWS] });

  it('the index never shows a webhook URL', async () => {
    const enc = encryption.encrypt(DISCORD);
    const html = await render('index.ejs', {
      destinations: [{ uuid: 'd1', name: 'Ops', kind: 'discord', target: enc, shown: 'saved', enabled: true, minSeverity: 'warning', digest: 'off' }],
      rules: [{ key: 'alert-login-burst', label: 'Alert: x', severity: 'critical', description: 'd', enabled: true, useDefaults: true, destinationIds: [] }],
    });
    assert.ok(!html.includes(DISCORD));
    assert.ok(!html.includes(enc));
    assert.match(html, /Ops/);
  });

  it('the form leaves the URL box empty when editing', async () => {
    const html = await render('destinationForm.ejs', { form: { uuid: 'd1', name: 'Ops', kind: 'discord', target: '', minSeverity: 'warning', digest: 'off', enabled: true }, editing: true, errors: [] });
    assert.ok(!html.includes(DISCORD));
    assert.match(html, /enter a new one to replace/i);
  });

  it('history renders', async () => {
    const html = await render('history.ejs', { alerts: [{ uuid: 'a1', typeKey: 'alert-login-burst', label: 'Burst', severity: 'critical', title: 'Many failed', count: 3, firstAt: new Date(), lastAt: new Date(), deliveredTo: ['Ops'] }], filterType: '', filterSeverity: '', types: [] });
    assert.match(html, /Many failed/);
  });
});
