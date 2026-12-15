import { describe, it, mock, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

/**
 * Saving (or reverting) the OneDrive folder names renames the folders already
 * in OneDrive to follow, so nobody has to rename them by hand. The service's
 * own renaming is tested in oneDriveFolderService.test.js; this is the wiring.
 */

const store = new Map();
mock.module('../services/configStoreService.js', {
  defaultExport: {
    set: async (key, value) => { store.set(key, value); },
    unset: async (key) => { store.delete(key); },
    has: (key) => store.has(key),
    pendingEnvKeys: () => [],
    shadowedEnvKeys: () => [],
  },
});

let names = { live: 'OLD {year}' };
const renameCalls = [];
let renameResult = { renamed: [], kept: [] };
mock.module('../services/oneDriveFolderService.js', {
  defaultExport: {
    settings: () => ({ ...names }),
    resetToken: () => {},
    renameForSettings: async (before) => {
      renameCalls.push(before);
      if (renameResult instanceof Error) throw renameResult;
      return renameResult;
    },
  },
});

const { postGroup, postRevert } = await import('../mongoose/controllers/appConfigController.js');

const req = (group, body, flashes) => ({
  params: { group },
  body,
  session: { user: { username: 'jack' } },
  flash: (type, msg) => flashes.push([type, msg]),
});
const res = { redirect() {} };

describe('renaming OneDrive folders when their names are saved', () => {
  beforeEach(() => {
    names = { live: 'OLD {year}' };
    renameCalls.length = 0;
    renameResult = { renamed: [], kept: [] };
  });

  it('passes the names from before the save, and says what was renamed', async () => {
    renameResult = { renamed: [{ from: 'Top/OLD 2026', to: 'Top/NEW 2026' }], kept: ['"Top/OLD 2025" was not renamed: "NEW 2025" is already there.'] };
    const flashes = [];
    await postGroup(req('onedrive', { ONEDRIVE_LIVE_FOLDER: 'NEW {year}' }, flashes), res);
    assert.deepEqual(renameCalls, [{ live: 'OLD {year}' }]);
    assert.ok(flashes.some(([t, m]) => t === 'success' && /Renamed 1 OneDrive folder to the new names: "Top\/OLD 2026" → "NEW 2026"/.test(m)), JSON.stringify(flashes));
    assert.ok(flashes.some(([t, m]) => t === 'warning' && /NEW 2025" is already there/.test(m)));
  });

  it('says the settings were saved when the renaming fails', async () => {
    renameResult = new Error('OneDrive: HTTP 503');
    const flashes = [];
    await postGroup(req('onedrive', { ONEDRIVE_LIVE_FOLDER: 'NEW {year}' }, flashes), res);
    assert.ok(flashes.some(([t]) => t === 'success'));
    assert.ok(flashes.some(([t, m]) => t === 'error' && /settings were saved, but the OneDrive folders weren't renamed: OneDrive: HTTP 503/.test(m)));
  });

  it('renames after a revert too', async () => {
    store.set('ONEDRIVE_LIVE_FOLDER', 'NEW {year}');
    const flashes = [];
    await postRevert(req('onedrive', { key: 'ONEDRIVE_LIVE_FOLDER' }, flashes), res);
    assert.equal(renameCalls.length, 1);
  });

  it('leaves OneDrive alone for other settings groups', async () => {
    await postGroup(req('document-notifications', { NOTIFY_INVOICE_EMAIL: 'a@example.com' }, []), res);
    assert.equal(renameCalls.length, 0);
  });
});
