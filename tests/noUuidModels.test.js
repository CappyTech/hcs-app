if (!process.env.ENCRYPTION_KEY) process.env.ENCRYPTION_KEY = 'test-key-for-unit-tests-only';

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import listConfig, { NO_UUID_SETTINGS_MODELS, LOG_ENTRY_MODELS, NO_LINK_LIST_MODELS } from '../mongoose/config/listControllerConfig.js';
import { mergedConfigFor } from '../mongoose/services/fieldModelService.js';

/**
 * The generic read, update and delete pages find a record by its uuid, and the
 * list links a row only when it has one. A model without a uuid that offered
 * the generic create made records nobody could open, edit or delete again,
 * and its list rows led nowhere. Every INTERNAL model without a uuid must
 * therefore deny the generic create; the settings models (saved by their own
 * pages) deny the generic record pages outright and link to that page instead.
 */

const dir = path.resolve('mongoose/models/mongoose/INTERNAL');
const models = [];
for (const file of fs.readdirSync(dir).filter((f) => f.endsWith('.js'))) {
  const mod = (await import(pathToFileURL(path.join(dir, file)))).default;
  if (mod?.schema && mod.modelName) models.push(mod);
}
const noUuid = models.filter((m) => !m.schema.path('uuid')).map((m) => m.modelName);
const denies = (model, op) => (mergedConfigFor(model).deny || []).includes(op);

describe('INTERNAL models without a uuid', () => {
  it('found the models', () => {
    assert.ok(models.length > 50, `loaded ${models.length} models`);
    for (const m of NO_UUID_SETTINGS_MODELS) assert.ok(noUuid.includes(m), `${m} has no uuid`);
  });

  it('never offer the generic create', () => {
    const offering = noUuid.filter((m) => !denies(m, 'c'));
    assert.deepEqual(offering, [], `no uuid but generic create allowed: ${offering.join(', ')}`);
  });

  it('settings models deny every generic record page', () => {
    for (const m of NO_UUID_SETTINGS_MODELS) {
      for (const op of ['c', 'r', 'u', 'd']) assert.ok(denies(m, op), `${m} denies ${op}`);
    }
  });

  it('a listable settings model links its rows and header to its own page', () => {
    for (const m of NO_UUID_SETTINGS_MODELS) {
      const cfg = listConfig[m];
      if (cfg.deny.includes('l')) continue;
      assert.ok(cfg.settingsPage?.startsWith('/'), `${m} names its page`);
      assert.ok(cfg.headerActions.some((a) => a.href === cfg.settingsPage), `${m} header links its page`);
      assert.equal(typeof cfg.fieldLinks, 'function', `${m} links rows`);
    }
  });

  it('rows open the record on its page', () => {
    assert.deepEqual(listConfig.jobRoleConfig.fieldLinks({ slug: 'siteManager' }), { slug: '/settings/people/roles/siteManager' });
    assert.deepEqual(listConfig.overviewConfig.fieldLinks({ kind: 'node', key: 'rtw' }), { key: '/settings/how-things-work/overviews/node/rtw' });
    assert.deepEqual(listConfig.homeLayout.fieldLinks({ scope: 'role', key: 'admin' }), { key: '/admin/overviews/home/admin' });
    // A person's own layout or preference has no admin page: no link.
    assert.deepEqual(listConfig.homeLayout.fieldLinks({ scope: 'user', key: 'x' }), {});
    assert.deepEqual(listConfig.navPreference.fieldLinks({ navStyle: 'tabs' }), {});
    // Links go straight to a moved page's /settings address, not the 301.
    for (const m of NO_UUID_SETTINGS_MODELS) {
      const page = listConfig[m].settingsPage;
      if (page) assert.ok(!page.startsWith('/admin/branding') && !page.startsWith('/admin/job-roles') && page !== '/admin/overviews', `${m}: ${page}`);
    }
    assert.deepEqual(listConfig.letterhead.fieldLinks({ companyName: 'A' }), { companyName: '/company-docs/letterhead' });
  });

  it('every list of one links its rows: a settings page, a log entry, or named as unlinked', () => {
    const listable = noUuid.filter((m) => !denies(m, 'l'));
    const unaccounted = listable.filter((m) => !NO_UUID_SETTINGS_MODELS.includes(m)
      && !LOG_ENTRY_MODELS.includes(m) && !Object.hasOwn(NO_LINK_LIST_MODELS, m));
    assert.deepEqual(unaccounted, [], `uuid-less list with no row links: ${unaccounted.join(', ')}`);
    for (const [m, why] of Object.entries(NO_LINK_LIST_MODELS)) assert.ok(typeof why === 'string' && why.length > 10, `${m} says why`);
  });

  it('log rows open that one entry, read-only', () => {
    const id = '0123456789abcdef01234567';
    for (const m of LOG_ENTRY_MODELS) {
      assert.ok(noUuid.includes(m), `${m} has no uuid`);
      for (const op of ['c', 'u', 'd']) assert.ok(denies(m, op), `${m} denies ${op}`);
      assert.ok(!denies(m, 'r'), `${m} keeps its read page`);
      const cfg = listConfig[m];
      const links = cfg.fieldLinks({ _id: id });
      assert.match(links[cfg.linkField] || '', new RegExp(`/${id}$`), `${m} row links by _id`);
      assert.deepEqual(cfg.fieldLinks({}), {}, `${m} row with no _id has no link`);
    }
    assert.equal(listConfig.auditLog.fieldLinks({ _id: id }).at, `/auditlogs/${id}`);
    const open = listConfig.auditLog.page.actions[0].href;
    const u = '9456cc8b-6256-46ff-a41a-7c4dde9e3826';
    assert.equal(open({ collectionName: 'attendance', docUuid: u, op: 'update' }), `/attendances/${u}`);
    assert.equal(open({ collectionName: 'attendance', docUuid: u, op: 'delete' }), null, 'a deleted record has nothing to open');
    assert.equal(open({ collectionName: 'session', op: 'update' }), null, 'no uuid, no link');
  });

  it('sessions have no generic page at all (the _id is the session id)', () => {
    for (const op of ['c', 'r', 'u', 'd', 'l']) assert.ok(denies('session', op), `session denies ${op}`);
  });
});
