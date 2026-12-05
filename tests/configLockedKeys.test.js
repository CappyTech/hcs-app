import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';

/**
 * Locked settings (LICENCE_KEY): only their own page writes them. Saving or
 * reverting the licence from Configuration let an admin put back an older
 * licence after a cancellation (revert, then paste the old one), or install
 * another company's licence with no checks at all.
 */

const calls = [];
mock.module('../services/configStoreService.js', {
  defaultExport: {
    set: async (key, value) => { calls.push(['set', key, value]); },
    unset: async (key) => { calls.push(['unset', key]); },
    adoptFromEnv: async (keys) => { calls.push(['adopt', ...keys]); return 0; },
    has: () => true,
    pendingEnvKeys: () => [],
    shadowedEnvKeys: () => [],
  },
});

const registry = (await import('../services/configRegistry.js')).default;
const { postGroup, postRevert, postAdopt } = await import('../mongoose/controllers/appConfigController.js');
const ejs = createRequire(import.meta.url)('ejs');

const req = (group, body) => ({
  params: { group },
  body,
  session: { user: { username: 'admin' } },
  flash: () => {},
});
const res = { redirect: () => {}, status() { return this; }, render: () => {} };

describe('locked settings', () => {
  it('LICENCE_KEY is locked to Admin → Licence', () => {
    assert.equal(registry.isLocked('LICENCE_KEY'), true);
    assert.equal(registry.findKey('LICENCE_KEY').locked, '/admin/licence');
    assert.equal(registry.isLocked('NOTIFY_MODE'), false);
  });

  it('is never saved, reverted or adopted from Configuration', async () => {
    calls.length = 0;
    await postGroup(req('licence', { LICENCE_KEY: 'a.b.c' }), res);
    await postRevert(req('licence', { key: 'LICENCE_KEY' }), res);
    await postAdopt(req('licence', { key: 'LICENCE_KEY' }), res);
    await postAdopt(req('licence', {}), res);
    assert.deepEqual(calls.filter(([op]) => op !== 'adopt'), []);
    assert.ok(calls.every(([op, ...keys]) => op !== 'adopt' || !keys.includes('LICENCE_KEY')));
  });

  it('revert only takes a key of the group it was posted to', async () => {
    calls.length = 0;
    await postRevert(req('licence', { key: 'NOTIFY_MODE' }), res);
    assert.deepEqual(calls, []);
    await postRevert(req('document-notifications', { key: 'NOTIFY_MODE' }), res);
    assert.deepEqual(calls, [['unset', 'NOTIFY_MODE']]);
  });

  it('renders as a link to its own page, with no box and no Revert button', async () => {
    const group = registry.findGroup('licence');
    const fields = group.keys.map((k) => ({ ...k, source: 'store', isSet: true, display: '••••', stored: true, shadowsEnv: false, adoptable: false }));
    const html = await ejs.renderFile(path.resolve('mongoose/views/tailwindcss/admin/configGroup.ejs'), {
      group: { ...group, fields, counts: { store: 1, env: 0, unset: 0, adoptable: 0 } }, title: group.label, csrfToken: 't',
    });
    assert.ok(!/name="LICENCE_KEY"/.test(html), 'no input for the licence');
    assert.ok(!/Revert to environment/.test(html), 'no revert');
    assert.match(html, /href="\/admin\/licence"/);
  });
});
