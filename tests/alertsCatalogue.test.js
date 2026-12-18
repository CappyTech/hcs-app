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
    for (const t of ALERT_TYPES) {
      const def = seed.DEFAULT_TYPES.find((d) => d.key === t.key);
      assert.ok(def, `${t.key} seeded`);
      assert.deepEqual(def.channels, ['email', 'sms', 'inApp']);
      assert.equal(def.defaultOn, false);
      assert.equal(def.smsDefaultOn, false);
      assert.equal(def.inAppDefaultOn, false);
      assert.equal(def.subscribable, true);
    }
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
