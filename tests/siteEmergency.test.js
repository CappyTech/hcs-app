import { describe, it, mock } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import ejs from 'ejs';
import siteModel from '../mongoose/models/mongoose/INTERNAL/site.js';
import {
  parseEmergencyForm, missingEmergency, emergencyStarted, normaliseWhat3words, normaliseGridReference, REQUIRED_KEYS,
} from '../mongoose/services/siteEmergencyService.js';
import { STANDARDS, parseStandardsForm, missingStandards } from '../mongoose/services/hsStandardsService.js';
import cdmRoutes from '../mongoose/routes/cdmRoutes.js';
import standardsRoutes from '../mongoose/routes/hsStandardsRoutes.js';
import crudConfig from '../mongoose/config/CRUDControllerConfig.js';
import registry from '../services/configRegistry.js';

process.env.ENCRYPTION_KEY ||= 'test-key';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const VIEWS = path.join(root, 'mongoose/views/tailwindcss');
const Site = mongoose.models.siteEmergencyTest || mongoose.model('siteEmergencyTest', siteModel.schema.clone());

const full = {
  aeName: 'County Hospital', aeAddress: 'Hospital Road, Town AB1 2CD', accessRoute: 'Main gate on Mill Lane',
  welfareLocation: 'Cabin by the gate', firstAidLocation: 'In the cabin', assemblyPoint: 'Car park',
};

describe('site emergency details', () => {
  it('normalises what3words with or without slashes, and refuses anything else', () => {
    assert.equal(normaliseWhat3words('Filled.Count.Soap'), '///filled.count.soap');
    assert.equal(normaliseWhat3words('///filled.count.soap'), '///filled.count.soap');
    assert.equal(normaliseWhat3words(''), '');
    assert.equal(normaliseWhat3words('filled.count'), null);
    assert.equal(normaliseWhat3words('https://w3w.co/filled.count.soap'), null);
  });

  it('normalises OS grid references, and refuses odd digit counts', () => {
    assert.equal(normaliseGridReference('su1234567890'), 'SU 12345 67890');
    assert.equal(normaliseGridReference('SU 123 456'), 'SU 123 456');
    assert.equal(normaliseGridReference(''), '');
    assert.equal(normaliseGridReference('SU12345'), null);
    assert.equal(normaliseGridReference('12345 67890'), null);
  });

  it('parses the form: trims, keeps newlines in long fields, flattens short ones', () => {
    const { emergency, error } = parseEmergencyForm({ ...full, aeName: '  County\n Hospital ', accessRoute: 'Gate 2\r\nMeet at the barrier', what3words: 'a.b.c', other: 'x' });
    assert.equal(error, null);
    assert.equal(emergency.aeName, 'County Hospital');
    assert.equal(emergency.accessRoute, 'Gate 2\nMeet at the barrier');
    assert.equal(emergency.what3words, '///a.b.c');
    assert.equal('other' in emergency, false);
  });

  it('refuses a bad what3words or grid reference', () => {
    assert.match(parseEmergencyForm({ what3words: 'nope' }).error, /what3words/);
    assert.match(parseEmergencyForm({ gridReference: 'SU1' }).error, /grid reference/);
  });

  it('cuts text to its length', () => {
    const { emergency } = parseEmergencyForm({ aeName: 'x'.repeat(500) });
    assert.equal(emergency.aeName.length, 160);
  });

  it('lists the required details still blank', () => {
    assert.equal(missingEmergency({}).length, REQUIRED_KEYS.length);
    assert.deepEqual(missingEmergency(full), []);
    assert.deepEqual(missingEmergency({ ...full, assemblyPoint: ' ' }), ['Assembly point']);
    assert.equal(emergencyStarted({}), false);
    assert.equal(emergencyStarted(undefined), false);
    assert.equal(emergencyStarted({ notes: 'x' }), true);
  });

  it('is stored on the site and kept out of the generic form', () => {
    const doc = new Site({ title: 'Test', location: 'Here', emergency: { ...full, what3words: '///a.b.c' } });
    assert.equal(doc.validateSync(), undefined);
    assert.equal(doc.emergency.aeName, 'County Hospital');
    assert.ok(crudConfig.site.hideFields.includes('emergency'));
  });

  it('has its own guarded routes', () => {
    const paths = cdmRoutes.stack.map((l) => `${Object.keys(l.route.methods)[0]} ${l.route.path}`);
    assert.ok(paths.includes('get /site/:uuid/emergency'));
    assert.ok(paths.includes('post /site/:uuid/emergency'));
    for (const l of cdmRoutes.stack) assert.ok(l.route.stack.length >= 2, `${l.route.path} has a guard`);
  });

  it('renders the form and the site card', async () => {
    const fields = (await import('../mongoose/services/siteEmergencyService.js')).EMERGENCY_FIELDS;
    const html = await ejs.renderFile(path.join(VIEWS, 'site/emergency.ejs'), {
      site: { uuid: 'u1', title: 'Mill Lane' }, emergency: { aeName: 'County <b>' }, fields, missing: ['Assembly point'],
      csrfToken: 't',
    });
    assert.match(html, /action="\/site\/u1\/emergency"/);
    assert.match(html, /County &lt;b&gt;/);
    assert.match(html, /id="emergency-missing"/);
  });
});

describe('company H&S standards', () => {
  it('are managed settings locked to their own page', () => {
    for (const s of STANDARDS) {
      const entry = registry.findKey(s.key);
      assert.ok(entry, `${s.key} is in the registry`);
      assert.equal(entry.locked, '/health-safety/standards');
      assert.equal(entry.group, 'health-safety-standards');
    }
  });

  it('parses the form, keeping paragraphs and cutting to length', () => {
    const v = parseStandardsForm({ HS_POLICY_STATEMENT: ' Para one\r\n\r\nPara two ', HS_COMPETENT_PERSON: ' A  Person\n', HS_WELFARE_STANDARD: 'x'.repeat(9000), junk: 'y' });
    assert.equal(v.HS_POLICY_STATEMENT, 'Para one\n\nPara two');
    assert.equal(v.HS_COMPETENT_PERSON, 'A Person');
    assert.equal(v.HS_WELFARE_STANDARD.length, 5000);
    assert.equal(v.HS_EMERGENCY_PROCEDURE, '');
    assert.equal('junk' in v, false);
  });

  it('lists the blank ones', () => {
    assert.equal(missingStandards({}).length, 4);
    assert.deepEqual(missingStandards({ HS_POLICY_STATEMENT: 'a', HS_EMERGENCY_PROCEDURE: 'b', HS_WELFARE_STANDARD: 'c' }), ['Competent person for health and safety advice']);
  });

  it('reads at Health & Safety view and saves at manage', () => {
    const byMethod = Object.fromEntries(standardsRoutes.stack.map((l) => [Object.keys(l.route.methods)[0], l.route.stack.length]));
    assert.ok(byMethod.get >= 2 && byMethod.post >= 2);
  });

  it('renders read-only for someone who cannot edit', async () => {
    const html = await ejs.renderFile(path.join(VIEWS, 'healthSafety/standards.ejs'), {
      standards: STANDARDS, values: { HS_POLICY_STATEMENT: 'We <care>' }, missing: [], canEdit: false, csrfToken: 't',
    });
    assert.doesNotMatch(html, /<form/);
    assert.match(html, /We &lt;care&gt;/);
    assert.match(html, /Not written yet/);
  });
});

describe('saving the standards', () => {
  it('writes only the texts that changed to the config store', async () => {
    const sets = [];
    mock.module('../services/configStoreService.js', { defaultExport: { set: async (k, v) => { sets.push([k, v]); } } });
    const ctrl = await import('../mongoose/controllers/hsStandardsController.js?save');
    process.env.HS_COMPETENT_PERSON = 'Same';
    let flashed = '';
    let to = '';
    await ctrl.postStandards(
      { body: { HS_POLICY_STATEMENT: 'New text', HS_COMPETENT_PERSON: 'Same' }, user: { _id: 'u' }, flash: (_t, m) => { flashed = m; } },
      { redirect: (p) => { to = p; } },
      (e) => { throw e; },
    );
    assert.deepEqual(sets, [['HS_POLICY_STATEMENT', 'New text']]);
    assert.equal(to, '/health-safety/standards');
    assert.match(flashed, /Still blank/);
  });
});
