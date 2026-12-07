import { describe, it, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import ejs from 'ejs';
import siteModel from '../mongoose/models/mongoose/INTERNAL/site.js';
import { assessCdm, missingAnswers, notifiability, parseCdmForm, cdmStarted } from '../mongoose/services/cdmService.js';
import { canEditCdm } from '../mongoose/controllers/cdmController.js';
import cdmRoutes from '../mongoose/routes/cdmRoutes.js';
import crudConfig from '../mongoose/config/CRUDControllerConfig.js';
import mdb from '../mongoose/services/mongooseDatabaseService.js';
import taskService from '../mongoose/services/taskService.js';
import notificationService from '../services/notificationService.js';
import svc from '../mongoose/services/healthSafetyComplianceService.js';

process.env.ENCRYPTION_KEY ||= 'test-key';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const VIEWS = path.join(root, 'mongoose/views/tailwindcss');
const Site = mongoose.models.siteCdmTest || mongoose.model('siteCdmTest', siteModel.schema.clone());
const oid = () => new mongoose.Types.ObjectId();
const days = (n) => new Date(Date.now() + n * 864e5);
const keys = (a) => a.documents.map((d) => d.key);

const sole = { clientType: 'commercial', contractors: 'one', durationDays: 10, peakWorkers: 4, weDesign: false };

describe('CDM assessment', () => {
  it('lists the unanswered questions until all five are answered', () => {
    assert.equal(missingAnswers({}).length, 5);
    assert.deepEqual(missingAnswers(sole), []);
    assert.match(missingAnswers({ ...sole, contractors: 'more' })[0], /principal contractor/);
    assert.equal(assessCdm({}).complete, false);
    assert.equal(assessCdm({}).roleLabel, 'Not decided yet');
  });

  it('only us on a small job: sole contractor, not notifiable, the basic documents', () => {
    const a = assessCdm(sole);
    assert.equal(a.complete, true);
    assert.equal(a.role, 'sole');
    assert.equal(a.notifiable, false);
    assert.deepEqual(keys(a), ['pci', 'cpp', 'welfare', 'induction']);
    assert.equal(a.documents.find((d) => d.key === 'cpp').by, 'Us');
    assert.equal(a.documents.find((d) => d.key === 'pci').by, 'The client');
  });

  it('notifiable over 30 days with over 20 at once, or over 500 person-days', () => {
    assert.equal(notifiability({ durationDays: 31, peakWorkers: 21 }).notifiable, true);
    assert.equal(notifiability({ durationDays: 30, peakWorkers: 21, personDays: 400 }).notifiable, false);
    const est = notifiability({ durationDays: 60, peakWorkers: 10 });
    assert.equal(est.notifiable, true);
    assert.equal(est.estimated, true);
    assert.match(est.reason, /600 person-days/);
    // A real person-days figure replaces the days × people estimate.
    assert.equal(notifiability({ durationDays: 60, peakWorkers: 10, personDays: 300 }).notifiable, false);
    assert.equal(notifiability({ durationDays: 60 }).notifiable, null);
  });

  it('principal contractor for a householder: we carry the client duties and notify', () => {
    const a = assessCdm({
      clientType: 'domestic', contractors: 'more', principalContractor: 'us', principalDesignerName: 'Designer Ltd',
      durationDays: 40, peakWorkers: 25, weDesign: true,
    });
    assert.equal(a.role, 'principal');
    assert.equal(a.weHoldClientDuties, true);
    assert.equal(a.notifiable, true);
    assert.match(a.notifier, /^Us/);
    assert.deepEqual(keys(a), ['pci', 'cpp', 'appointments', 'f10', 'welfare', 'induction', 'hsFile', 'design']);
    assert.match(a.documents.find((d) => d.key === 'pci').by, /householder/);
    assert.ok(a.warnings.some((w) => /F10/.test(w)));
  });

  it('contractor under another firm: their plan, our RAMS to them', () => {
    const a = assessCdm({
      clientType: 'commercial', contractors: 'more', principalContractor: 'other', principalContractorName: 'Main Co',
      principalDesignerName: 'PD Co', durationDays: 5, peakWorkers: 3, weDesign: false,
    });
    assert.equal(a.role, 'contractor');
    assert.ok(keys(a).includes('ramsToPc'));
    assert.match(a.documents.find((d) => d.key === 'cpp').by, /Main Co/);
    assert.match(a.duties[0], /Main Co/);
  });

  it('warns when nobody is appointed with more than one contractor', () => {
    const a = assessCdm({ clientType: 'commercial', contractors: 'more', principalContractor: 'none', durationDays: 5, peakWorkers: 3, weDesign: false });
    assert.ok(a.warnings.some((w) => /client must appoint/.test(w)));
    assert.ok(a.warnings.some((w) => /principal designer/.test(w)));
  });

  it('keeps each document\'s saved status', () => {
    const a = assessCdm({ ...sole, documents: [{ key: 'cpp', status: 'Done' }, { key: 'pci', status: 'Requested' }] });
    assert.equal(a.documents.find((d) => d.key === 'cpp').open, false);
    assert.equal(a.documents.find((d) => d.key === 'pci').open, true);
    assert.equal(a.documents.find((d) => d.key === 'welfare').status, 'To do');
  });
});

describe('CDM form', () => {
  it('reads the answers and drops principal contractor details for a one-contractor job', () => {
    const { cdm, error } = parseCdmForm({
      clientType: 'commercial', contractors: 'one', principalContractor: 'other', principalContractorName: 'X',
      durationDays: '12', peakWorkers: '3', personDays: '', weDesign: 'no', f10Date: '',
      doc_cpp_status: 'Done', doc_cpp_date: '2026-12-01', doc_cpp_notes: ' filed ',
    });
    assert.equal(error, undefined);
    assert.equal(cdm.principalContractor, null);
    assert.equal(cdm.principalContractorName, '');
    assert.equal(cdm.durationDays, 12);
    assert.equal(cdm.personDays, null);
    assert.equal(cdm.weDesign, false);
    assert.deepEqual(cdm.documents.map((d) => [d.key, d.status, d.notes]), [['cpp', 'Done', 'filed']]);
  });

  it('refuses numbers that are not whole and bad dates', () => {
    assert.match(parseCdmForm({ durationDays: '2.5' }).error, /whole number/);
    assert.match(parseCdmForm({ peakWorkers: '-1' }).error, /whole number/);
    assert.match(parseCdmForm({ f10Date: 'soon' }).error, /F10 date/);
    assert.match(parseCdmForm({ f10Date: '2026-02-30' }).error, /F10 date/, 'not rolled into March');
  });

  it('keeps the status of a document the form did not show', () => {
    const { cdm } = parseCdmForm({ doc_cpp_status: 'Requested' }, { documents: [{ key: 'f10', status: 'Done' }] });
    assert.deepEqual(cdm.documents.map((d) => d.key).sort(), ['cpp', 'f10']);
    assert.equal(cdm.documents.find((d) => d.key === 'f10').status, 'Done');
  });

  it('the site schema accepts the answers and refuses unknown values', async () => {
    const { cdm } = parseCdmForm({ ...Object.fromEntries(Object.entries(sole).map(([k, v]) => [k, String(v)])), weDesign: 'no', doc_pci_status: 'Done' });
    await new Site({ title: 'Site A', location: 'Here', cdm }).validate();
    await assert.rejects(() => new Site({ title: 'Site A', location: 'Here', cdm: { clientType: 'charity' } }).validate(), /clientType/);
    assert.equal(cdmStarted(undefined), false);
    assert.equal(cdmStarted(cdm), true);
  });

  it('the generic site form never writes the CDM answers', () => {
    assert.ok(crudConfig.site.hideFields.includes('cdm'));
  });
});

describe('CDM page access', () => {
  it('has a guarded GET and POST', () => {
    for (const method of ['get', 'post']) {
      const layer = cdmRoutes.stack.find((l) => l.route?.path === '/site/:uuid/cdm' && l.route.methods[method]);
      assert.ok(layer, method);
      assert.ok(layer.route.stack.length >= 2, 'guard before the handler');
    }
  });

  it('admins can edit any site; someone without Health & Safety cannot', async () => {
    const site = { _id: oid() };
    assert.equal(await canEditCdm({ user: { _id: oid(), role: 'admin' } }, site), true);
    assert.equal(await canEditCdm({ user: { _id: oid(), role: 'employee', roles: [] } }, site), false);
    assert.equal(await canEditCdm({}, site), false);
  });
});

describe('CDM views', () => {
  const ymd = (d) => (d ? new Date(d).toISOString().slice(0, 10) : '');
  const options = { DOC_STATUSES: ['To do', 'Requested', 'Done', 'Not needed'] };

  it('the CDM page shows the result, the questions and the documents', async () => {
    const cdm = { ...sole, durationDays: 60, peakWorkers: 10 };
    const html = await ejs.renderFile(path.join(VIEWS, 'site/cdm.ejs'), {
      site: { uuid: 's-uuid', title: 'Site A' }, cdm, assessment: assessCdm(cdm), options, ymd, csrfToken: 't',
    });
    assert.match(html, /action="\/site\/s-uuid\/cdm"/);
    assert.match(html, /name="_csrf"/);
    assert.match(html, /Sole contractor/);
    assert.match(html, /name="doc_f10_status"/);
    assert.match(html, /value="commercial" checked/);
    assert.doesNotMatch(html, /<script/);
  });

  // The CDM card on the site's record page.
  const page = (extra = {}) => ejs.renderFile(path.join(VIEWS, 'site/_section-cdm.ejs'), {
    item: { uuid: 'c-uuid', title: 'A site', status: 'In Progress' },
    isAdmin: true, isAuthenticated: true, canUpdate: true, canDelete: true, basePath: 'site',
    slimDateTime: () => 'a date', csrfToken: 't', assignments: [], siteManagers: [], safety: null,
    ...extra,
  });

  it('the site page shows the CDM card only when there is one', async () => {
    assert.doesNotMatch(await page(), /id="site-cdm"/);
    const blank = await page({ cdm: { ...assessCdm({}), started: false, canEdit: true, f10Reference: '' } });
    assert.match(blank, /Answer the questions/);
    assert.match(blank, /href="\/site\/c-uuid\/cdm"/);
    const done = await page({ cdm: { ...assessCdm(sole), started: true, canEdit: false, f10Reference: '' } });
    assert.match(done, /Sole contractor/);
    assert.match(done, /4 of 4 still to do/);
    assert.doesNotMatch(done, /id="site-cdm-edit"/);
  });
});

describe('CDM reminders', () => {
  let saved; let calls; let siteQueries;
  const sm = oid();
  const site = (extra) => ({ _id: oid(), uuid: 'u', title: 'Site A', status: 'Planned', siteManagers: [sm], startDate: days(10), ...extra });

  const setup = (sites) => {
    const chain = (v) => ({ select: () => ({ lean: async () => v }), lean: async () => v });
    mdb.INTERNAL = {
      site: { find: (q) => { siteQueries.push(q); return chain(sites); } },
      user: { find: () => chain([{ _id: 'admin1', email: 'a@example.test', emailVerified: true }]), findOne: () => { throw new Error('no holder for a site'); } },
    };
    mdb.REST = {};
  };

  beforeEach(() => {
    saved = { INTERNAL: mdb.INTERNAL, REST: mdb.REST, ensure: taskService.ensureSystemTask, resolve: taskService.resolveStaleSystemTasks, enqueue: notificationService.enqueue };
    calls = []; siteQueries = [];
    taskService.ensureSystemTask = mock.fn(async (a) => { calls.push(a); return { created: 1, updated: 0, skipped: 0 }; });
    taskService.resolveStaleSystemTasks = mock.fn(async () => 0);
    notificationService.enqueue = mock.fn(async () => ({}));
  });

  afterEach(() => {
    mdb.INTERNAL = saved.INTERNAL; mdb.REST = saved.REST;
    taskService.ensureSystemTask = saved.ensure; taskService.resolveStaleSystemTasks = saved.resolve;
    notificationService.enqueue = saved.enqueue;
  });

  it('asks for the questions on a planned site starting soon', async () => {
    setup([site({})]);
    const stats = await svc.checkExpiriesAndCreateTasks();
    assert.equal(stats.errors, 0);
    const titles = calls.map((c) => c.title);
    assert.ok(titles.includes('[DUE] CDM questions not answered – Site A'), titles.join('\n'));
    const t = calls.find((c) => c.systemKey.startsWith('cdm-questions:'));
    assert.deepEqual(t.userIds.map(String), ['admin1', String(sm)]);
    assert.match(t.description, /work starts on/);
  });

  it('flags a missing F10 and an unfinished plan, and nothing once both are done', async () => {
    const cdm = { clientType: 'commercial', contractors: 'one', durationDays: 40, peakWorkers: 25, weDesign: false, answeredAt: new Date() };
    setup([site({ status: 'In Progress', startDate: days(-3), cdm })]);
    await svc.checkExpiriesAndCreateTasks();
    const titles = calls.map((c) => c.title);
    assert.ok(titles.includes('[OVERDUE] F10 notice to HSE not recorded – Site A'), titles.join('\n'));
    assert.ok(titles.includes('[OVERDUE] Construction phase plan not in place – Site A'));
    assert.ok(!titles.some((t) => /CDM questions/.test(t)));

    calls = [];
    setup([site({ status: 'In Progress', startDate: days(-3), cdm: { ...cdm, f10Reference: 'F10-1', documents: [{ key: 'cpp', status: 'Done' }] } })]);
    await svc.checkExpiriesAndCreateTasks();
    assert.ok(!calls.some((c) => c.systemKey.startsWith('cdm')), calls.map((c) => c.title).join('\n'));
  });

  it('is part of the upcoming-tasks preview', () => {
    for (const p of ['cdm-questions:', 'cdm-f10:', 'cdm-plan:']) assert.ok(svc.PREFIXES.includes(p), p);
  });
});
