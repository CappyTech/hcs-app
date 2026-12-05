import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

import licence from '../services/licenceService.js';
import modules from '../services/moduleService.js';

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.now();
const sec = (ms) => Math.floor(ms / 1000);

const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
const other = crypto.generateKeyPairSync('ed25519');
const x = publicKey.export({ format: 'jwk' }).x;

function sign(payload, key = privateKey, header = { alg: 'EdDSA', typ: 'JWT' }) {
  const enc = (o) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const input = `${enc(header)}.${enc(payload)}`;
  return `${input}.${crypto.sign(null, Buffer.from(input), key).toString('base64url')}`;
}

const good = (over = {}) => ({
  iss: 'hcs-control', sub: 'cus_1', dep: 'dep_1', company: 'Example Ltd', plan: 'Core',
  modules: ['finance'], iat: sec(NOW - DAY), exp: sec(NOW + 100 * DAY), grace: 14, jti: 'lic_1', ...over,
});

const KEYS = ['LICENCE_PUBLIC_KEY', 'LICENCE_KEY', 'LICENCE_DEPLOYMENT_ID', ...modules.MODULES.map((m) => modules.configKey(m.id))];

describe('licenceService', () => {
  const saved = {};
  beforeEach(() => {
    for (const k of KEYS) { saved[k] = process.env[k]; delete process.env[k]; }
    licence._resetForTests();
  });
  afterEach(() => {
    for (const k of KEYS) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; }
    licence._resetForTests();
  });
  const enforce = (token) => {
    process.env.LICENCE_PUBLIC_KEY = x;
    if (token !== undefined) process.env.LICENCE_KEY = token;
  };

  describe('public key formats', () => {
    it('reads a bare base64url key, a PEM with escaped newlines and base64 SPKI DER', () => {
      const pem = publicKey.export({ format: 'pem', type: 'spki' });
      const der = publicKey.export({ format: 'der', type: 'spki' }).toString('base64');
      for (const text of [x, pem, pem.replace(/\n/g, '\\n'), der]) {
        const key = licence.parsePublicKey(text);
        assert.equal(licence.verify(sign(good()), key, NOW).ok, true, text.slice(0, 20));
      }
    });
  });

  describe('verify', () => {
    const key = () => licence.parsePublicKey(x);
    it('accepts a licence signed by the matching key', () => {
      const r = licence.verify(sign(good()), key(), NOW);
      assert.equal(r.ok, true);
      assert.deepEqual(r.payload.modules, ['finance']);
    });
    it('refuses another key, a tampered payload, the wrong issuer or algorithm, and junk', () => {
      assert.equal(licence.verify(sign(good(), other.privateKey), key(), NOW).ok, false);
      const [h, , s] = sign(good()).split('.');
      const forged = Buffer.from(JSON.stringify(good({ modules: ['finance', 'payroll'] }))).toString('base64url');
      assert.equal(licence.verify(`${h}.${forged}.${s}`, key(), NOW).ok, false);
      assert.equal(licence.verify(sign(good({ iss: 'someone' })), key(), NOW).ok, false);
      assert.equal(licence.verify(sign(good(), privateKey, { alg: 'none' }), key(), NOW).ok, false);
      assert.equal(licence.verify('not.a.licence', key(), NOW).ok, false);
      assert.equal(licence.verify('', key(), NOW).ok, false);
    });
    it('refuses a licence without exp or modules, with a silly grace, or not valid yet', () => {
      assert.equal(licence.verify(sign(good({ exp: undefined })), key(), NOW).ok, false);
      assert.equal(licence.verify(sign(good({ modules: 'finance' })), key(), NOW).ok, false);
      assert.equal(licence.verify(sign(good({ grace: 400 })), key(), NOW).ok, false);
      assert.equal(licence.verify(sign(good({ nbf: sec(NOW + DAY) })), key(), NOW).ok, false);
    });
  });

  describe('status', () => {
    it('is unenforced, never read-only, with no public key (our own install)', () => {
      process.env.LICENCE_KEY = 'whatever';
      const s = licence.status(NOW);
      assert.equal(s.state, 'unenforced');
      assert.equal(s.readOnly, false);
      assert.equal(licence.allowsModule('payroll', NOW), true);
    });
    it('is read-only with add-ons off when the licence is missing or invalid', () => {
      enforce();
      assert.equal(licence.status(NOW).state, 'missing');
      assert.equal(licence.isReadOnly(NOW), true);
      assert.equal(licence.allowsModule('finance', NOW), false);
      licence._resetForTests();
      process.env.LICENCE_KEY = sign(good(), other.privateKey);
      assert.equal(licence.status(NOW).state, 'invalid');
      assert.equal(licence.isReadOnly(NOW), true);
    });
    it('walks valid → expiring → grace → lapsed', () => {
      const exp = NOW + 60 * DAY;
      enforce(sign(good({ exp: sec(exp), grace: 14 })));
      assert.equal(licence.status(NOW).state, 'valid');
      assert.equal(licence.status(exp - 10 * DAY).state, 'expiring');
      assert.equal(licence.status(exp + DAY).state, 'grace');
      assert.equal(licence.status(exp + DAY).readOnly, false);
      assert.equal(licence.status(exp + 15 * DAY).state, 'lapsed');
      assert.equal(licence.status(exp + 15 * DAY).readOnly, true);
      // A lapsed licence still says what the company had: read-only, not hidden.
      assert.equal(licence.allowsModule('finance', exp + 15 * DAY), true);
    });
    it('defaults the grace period to 14 days', () => {
      const exp = NOW + DAY;
      enforce(sign(good({ exp: sec(exp), grace: undefined })));
      assert.equal(licence.status(exp + 13 * DAY).state, 'grace');
      assert.equal(licence.status(exp + 14 * DAY).state, 'lapsed');
    });
  });

  describe('modules', () => {
    it('turns off paid add-ons the licence does not include, and what requires them', () => {
      enforce(sign(good({ modules: ['payroll'] })));
      assert.equal(modules.isEnabled('payroll'), true);
      assert.equal(modules.isEnabled('finance'), false);
      assert.equal(modules.offReason('finance'), 'not-licensed');
      assert.equal(modules.isEnabled('cis'), false);
      assert.equal(modules.offReason('cis'), 'finance');
      // Core modules don't need the licence.
      assert.equal(modules.isEnabled('fleet'), true);
    });
    it('still lets the company switch off an included add-on', () => {
      enforce(sign(good({ modules: ['finance'] })));
      process.env.MODULE_FINANCE = 'false';
      assert.equal(modules.offReason('finance'), 'switched-off');
    });
    it('names the licence, not Configuration, when a page is off because of it', () => {
      enforce(sign(good({ modules: [] })));
      let err;
      modules.gate({ path: '/CIS/Dashboard' }, {}, (e) => { err = e; });
      assert.match(err.message, /not included in this company's licence/);
    });
  });

  describe('readOnlyGate', () => {
    const run = (req) => {
      let passed = false, error = null, json = null, code = null;
      const res = { status(c) { code = c; return this; }, json(b) { json = b; return this; } };
      licence.readOnlyGate({ method: 'POST', path: '/x', user: { role: 'admin' }, accepts: () => 'html', ...req }, res, (e) => { if (e) error = e; else passed = true; });
      return { passed, error, json, code };
    };
    it('lets everything through while the licence is fine', () => {
      enforce(sign(good()));
      assert.equal(run({}).passed, true);
    });
    it('refuses signed-in changes once read-only, admins included', () => {
      enforce();
      const r = run({ path: '/employee/create' });
      assert.equal(r.error.statusCode, 403);
      assert.equal(r.error.name, 'LicenceReadOnlyError');
      const api = run({ path: '/api/things' });
      assert.equal(api.code, 403);
      assert.equal(api.json.error, 'licence_read_only');
    });
    it('still allows reading, signing out, keeping a session and installing a licence', () => {
      enforce();
      assert.equal(run({ method: 'GET' }).passed, true);
      assert.equal(run({ path: '/admin/licence' }).passed, true);
      assert.equal(run({ path: '/admin/licence/check-in' }).passed, true);
      assert.equal(run({ path: '/session/extend' }).passed, true);
      assert.equal(run({ user: null, path: '/user/login' }).passed, true);
    });
  });

  describe('bannerFor', () => {
    it('shows nothing without enforcement or with a healthy licence', () => {
      assert.equal(licence.bannerFor({ role: 'admin' }, NOW), null);
      enforce(sign(good()));
      assert.equal(licence.bannerFor({ role: 'admin' }, NOW), null);
    });
    it('warns admins only before read-only, and everyone once read-only', () => {
      const exp = NOW + 5 * DAY;
      enforce(sign(good({ exp: sec(exp) })));
      assert.equal(licence.bannerFor({ role: 'admin' }, NOW).level, 'warning');
      assert.equal(licence.bannerFor({ role: 'employee' }, NOW), null);
      assert.equal(licence.bannerFor({ role: 'admin' }, exp + DAY).level, 'danger');
      assert.equal(licence.bannerFor({ role: 'employee' }, exp + 20 * DAY).level, 'danger');
      assert.equal(licence.bannerFor({ role: 'employee' }, exp + 20 * DAY).link, null);
    });
  });
  describe('deployment binding', () => {
    it("refuses another deployment's licence when LICENCE_DEPLOYMENT_ID is set", () => {
      enforce(sign(good({ dep: 'dep_2' })));
      assert.equal(licence.status(NOW).state, 'valid', 'unbound: any valid licence');
      process.env.LICENCE_DEPLOYMENT_ID = 'dep_1';
      licence._resetForTests();
      const s = licence.status(NOW);
      assert.equal(s.state, 'invalid');
      assert.equal(s.readOnly, true);
      assert.match(s.error, /different deployment/);
      process.env.LICENCE_KEY = sign(good({ dep: 'dep_1' }));
      assert.equal(licence.status(NOW).state, 'valid');
    });
  });
});
