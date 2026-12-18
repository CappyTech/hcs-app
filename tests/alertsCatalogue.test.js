if (!process.env.ENCRYPTION_KEY) process.env.ENCRYPTION_KEY = 'test-key-for-unit-tests-only';
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { ALERT_TYPES, alertType, setting } from '../mongoose/config/alertTypesConfig.js';
import seed from '../mongoose/services/emailTypesSeedService.js';
import { mergedConfigFor } from '../mongoose/services/fieldModelService.js';
import configRegistry from '../services/configRegistry.js';

/*
 * Alert catalogue: every alert type is an emailType people can opt in to
 * (all channels off by default), the alert models never open on the generic
 * record pages, and the thresholds live in the config store's `alerts` group.
 */
describe('alert catalogue', () => {
  it('seeds every alert type, opt-in on every channel', () => {
    for (const t of ALERT_TYPES.filter((x) => x.key !== 'alert-test')) {
      const def = seed.DEFAULT_TYPES.find((d) => d.key === t.key);
      assert.ok(def, `${t.key} seeded`);
      assert.deepEqual(def.channels, ['email', 'sms', 'inApp']);
      assert.equal(def.defaultOn, false);
      assert.equal(def.smsDefaultOn, false);
      assert.equal(def.inAppDefaultOn, false);
      assert.equal(def.subscribable, true);
    }
  });

  it('does not offer the test message as something people choose', () => {
    assert.ok(!seed.DEFAULT_TYPES.some((d) => d.key === 'alert-test'));
  });

  it('indexes security events for the burst and new-address checks', async () => {
    const { default: se } = await import('../mongoose/models/mongoose/INTERNAL/securityEvent.js');
    const keys = se.schema.indexes().map(([k]) => JSON.stringify(k));
    assert.ok(keys.includes(JSON.stringify({ type: 1, ip: 1, createdAt: -1 })), keys.join());
    assert.ok(keys.includes(JSON.stringify({ userId: 1, type: 1, ip: 1, createdAt: -1 })), keys.join());
  });

  it('alert groups are unique while open, and kept out of the audit trail', async () => {
    const { default: a } = await import('../mongoose/models/mongoose/INTERNAL/alert.js');
    const idx = a.schema.indexes().find(([k, o]) => JSON.stringify(k) === JSON.stringify({ typeKey: 1, groupKey: 1 }) && o.unique);
    assert.ok(idx, 'unique index');
    assert.deepEqual(idx[1].partialFilterExpression, { open: true });
    const { AUDIT_EXCLUDE_MODELS } = await import('../mongoose/services/mongooseDatabaseService.js');
    assert.ok(AUDIT_EXCLUDE_MODELS.includes('alert'));
  });

  it('looks types up by key', () => {
    assert.equal(alertType('alert-login-burst').severity, 'critical');
    assert.equal(alertType('nope'), null);
  });

  it('alert models deny every generic record page', () => {
    for (const m of ['alert', 'alertDestination', 'alertRoute']) {
      const deny = mergedConfigFor(m).deny || [];
      for (const op of ['c', 'r', 'u', 'd']) assert.ok(deny.includes(op), `${m} denies ${op}`);
    }
  });

  it('thresholds come from the alerts config group, with defaults', () => {
    const group = configRegistry.findGroup('alerts');
    assert.ok(group, 'alerts group');
    const keys = group.keys.map((k) => k.key);
    for (const k of ['ALERT_COOLDOWN_MINUTES', 'ALERT_BURST_COUNT', 'ALERT_BURST_MINUTES', 'ALERT_NEW_IP_DAYS', 'ALERT_JOB_REMINDER_HOURS']) {
      assert.ok(keys.includes(k), k);
    }
    delete process.env.ALERT_BURST_COUNT;
    assert.equal(setting('ALERT_BURST_COUNT'), 10);
    process.env.ALERT_BURST_COUNT = '4';
    assert.equal(setting('ALERT_BURST_COUNT'), 4);
    delete process.env.ALERT_BURST_COUNT;
  });
});

describe('alert types on a person\'s notifications page', () => {
  it('are listed only for people who can receive them', async () => {
    const { default: mdb } = await import('../mongoose/services/mongooseDatabaseService.js');
    const { default: prefs } = await import('../mongoose/services/emailPreferenceService.js');
    const { default: emailTypeService } = await import('../mongoose/services/emailTypeService.js');
    const { mock } = await import('node:test');
    mock.method(emailTypeService, 'list', async () => [
      { key: 'holiday', enabled: true, subscribable: true, senderType: 'system' },
      { key: 'alert-login-burst', enabled: true, subscribable: true, senderType: 'system', channels: ['email', 'sms', 'inApp'] },
    ]);
    mdb.INTERNAL = { emailPreference: { find: () => ({ select: () => ({ lean: async () => [] }) }) } };
    const keys = (list) => list.map((p) => p.key);
    assert.deepEqual(keys(await prefs.getPreferencesForUser('u1', { role: 'employee' })), ['holiday']);
    assert.deepEqual(keys(await prefs.getPreferencesForUser('u1', { role: 'admin' })), ['holiday', 'alert-login-burst']);
    mock.restoreAll();
  });
});
