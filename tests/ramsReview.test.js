import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import ejs from 'ejs';
import ramsModel from '../mongoose/models/mongoose/INTERNAL/rams.js';
import {
  flagRams, flagForAccident, flagForLibraryTask, flagOutdatedTasks, parseFlagForm, parseReviewedForm,
  upgradeTasks, newVersionOf, needsReview, SOURCE_LABELS, MANUAL_SOURCES,
} from '../mongoose/services/ramsReviewService.js';
import { applyTasks, OPENING_STEPS, CLOSING_STEPS } from '../mongoose/services/ramsBuilderService.js';
import compliance from '../mongoose/services/healthSafetyComplianceService.js';
import ramsRoutes from '../mongoose/routes/ramsRoutes.js';
import crudConfig from '../mongoose/config/CRUDControllerConfig.js';
import listConfig from '../mongoose/config/listControllerConfig.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const VIEWS = path.join(root, 'mongoose/views/tailwindcss');
const oid = () => new mongoose.Types.ObjectId();
const Rams = mongoose.models.ramsReviewTest || mongoose.model('ramsReviewTest', ramsModel.schema.clone());

const task = (family, version, extra = {}) => ({
  _id: oid(), family, version, title: `Task ${family}`, status: 'Approved',
  hazards: [{ hazard: `${family} hazard v${version}`, likelihoodBefore: 3, severityBefore: 3, controls: 'c', likelihoodAfter: 1, severityAfter: 2 }],
  steps: [`${family} step v${version}`], ppe: ['Gloves'], requiredTraining: [], linkedAssessments: [], ...extra,
});

/** A stub db whose rams.updateMany records its calls. */
const stubDb = (modified = 1) => {
  const calls = [];
  return {
    calls,
    INTERNAL: { rams: { updateMany: async (q, u) => { calls.push({ q, u }); return { modifiedCount: modified }; } } },
  };
};

describe('RAMS review: model', () => {
  it('keeps review flags, the review record and the version it replaces', async () => {
    const prev = oid();
    const r = new Rams({ siteId: oid(), title: 'Work', supersedes: prev, reviewFlags: [{ source: 'accident', reason: 'Near miss reported on 01/12/2026', ref: 'accident:x' }] });
    await r.validate();
    assert.equal(String(r.supersedes), String(prev));
    assert.ok(r.reviewFlags[0].at instanceof Date);
    await assert.rejects(() => new Rams({ siteId: oid(), title: 'W', reviewFlags: [{ source: 'gossip', reason: 'x' }] }).validate(), /source/);
    await assert.rejects(() => new Rams({ siteId: oid(), title: 'W', reviewFlags: [{ source: 'manual' }] }).validate(), /reason/);
  });

  it('the generic forms never show or write the review fields', () => {
    for (const f of ['reviewFlags', 'reviewedAt', 'reviewedBy', 'reviewNote', 'supersedes']) {
      assert.ok(crudConfig.rams.hideFields.includes(f), `CRUD hides ${f}`);
      assert.ok(listConfig.rams.hideFields.includes(f), `list hides ${f}`);
    }
  });
});

describe('RAMS review: triggers', () => {
  it('flags approved RAMS only, once per ref', async () => {
    const db = stubDb(2);
    const site = oid();
    assert.equal(await flagRams({ siteId: site }, { source: 'manual', reason: 'x', ref: 'r1' }, db), 2);
    const { q, u } = db.calls[0];
    assert.equal(q.status, 'Approved');
    assert.equal(q.siteId, site);
    assert.deepEqual(q['reviewFlags.ref'], { $ne: 'r1' });
    assert.equal(u.$push.reviewFlags.reason, 'x');
    assert.ok(u.$push.reviewFlags.at instanceof Date);
  });

  it('an accident on a site flags its RAMS, saying only the category and date', async () => {
    const db = stubDb();
    const site = oid();
    await flagForAccident({ uuid: 'a1', siteId: site, category: 'Near miss', occurredAt: new Date('2026-12-01T10:00:00Z'), description: 'cut hand', personName: 'Someone' }, db);
    assert.equal(db.calls[0].q.siteId, site);
    const flag = db.calls[0].u.$push.reviewFlags;
    assert.equal(flag.source, 'accident');
    assert.equal(flag.ref, 'accident:a1');
    assert.equal(flag.reason, 'Near miss reported on 01/12/2026');
    assert.doesNotMatch(JSON.stringify(flag), /cut hand|Someone/);
    // No site, no flag.
    const none = stubDb();
    assert.equal(await flagForAccident({ uuid: 'a2', category: 'Injury' }, none), 0);
    assert.equal(none.calls.length, 0);
  });

  it('a new library version flags RAMS on an older one; retiring flags any version', async () => {
    const db = stubDb();
    await flagForLibraryTask({ family: 'fell', version: 3, title: 'Felling' }, {}, db);
    assert.deepEqual(db.calls[0].q.tasks, { $elemMatch: { family: 'fell', version: { $lt: 3 } } });
    assert.equal(db.calls[0].u.$push.reviewFlags.ref, 'library:fell:3');
    assert.match(db.calls[0].u.$push.reviewFlags.reason, /"Felling" is now version 3/);
    await flagForLibraryTask({ family: 'fell', version: 3, title: 'Felling' }, { retired: true }, db);
    assert.deepEqual(db.calls[1].q.tasks, { $elemMatch: { family: 'fell' } });
    assert.match(db.calls[1].u.$push.reviewFlags.reason, /withdrawn/);
  });

  it('a RAMS approved on an out-of-date or withdrawn task is flagged at once', async () => {
    const db = stubDb();
    const rams = { _id: oid(), tasks: [{ family: 'a', version: 1, title: 'A' }, { family: 'b', version: 2, title: 'B' }, { family: 'c', version: 1, title: 'C' }] };
    const n = await flagOutdatedTasks(rams, [task('a', 2), task('b', 2)], db);
    assert.equal(n, 2);
    assert.deepEqual(db.calls.map((c) => c.u.$push.reviewFlags.ref), ['library:a:2', 'library:c:retired']);
    assert.ok(db.calls.every((c) => String(c.q._id) === String(rams._id)));
  });

  it('the flagged-RAMS reminder is one of the Health & Safety jobs', () => {
    assert.ok(compliance.PREFIXES.includes('rams-flag:'));
  });
});

describe('RAMS review: forms', () => {
  const user = { _id: oid() };
  it('a review-needed flag needs a reason; only manual and client by hand', () => {
    assert.match(parseFlagForm({ reason: '  ' }, user).error, /Say what changed/);
    const { flag } = parseFlagForm({ source: 'accident', reason: ' new   chipper ' }, user);
    assert.equal(flag.source, 'manual');
    assert.equal(flag.reason, 'new chipper');
    assert.equal(flag.by, user._id);
    assert.equal(parseFlagForm({ source: 'client', reason: 'PC asked' }, user).flag.source, 'client');
    assert.deepEqual(MANUAL_SOURCES, ['manual', 'client']);
    assert.ok(SOURCE_LABELS.library);
  });

  it('a review with no change needs a note, clears the flags and can move the review date', () => {
    const now = new Date('2026-12-06T00:00:00Z');
    assert.match(parseReviewedForm({}, user, now).error, /what was checked/);
    assert.match(parseReviewedForm({ reviewNote: 'ok', reviewDate: '2026-01-01' }, user, now).error, /future/);
    const { fields } = parseReviewedForm({ reviewNote: 'Still right', reviewDate: '2027-06-01' }, user, now);
    assert.deepEqual(fields.reviewFlags, []);
    assert.equal(fields.reviewNote, 'Still right');
    assert.equal(fields.reviewDate.toISOString().slice(0, 10), '2027-06-01');
    assert.equal(fields.reviewedAt, now);
    assert.equal(needsReview({ reviewFlags: [{}] }), true);
    assert.equal(needsReview({}), false);
  });
});

describe('RAMS review: new versions', () => {
  const a1 = task('a', 1); const b1 = task('b', 1);
  const built = () => {
    const base = applyTasks({}, [a1, b1]);
    base.hazardRows.push({ hazard: 'Site only', source: 'site' });
    base.sequence.splice(OPENING_STEPS.length + 2, 0, 'Our own step');
    base.tasks[0].extraHazards = 'Wasps nest';
    base.tasks.forEach((t) => { t.checked = true; });
    return base;
  };

  it('brings library tasks up to date, keeping site rows, own steps and extra hazards', () => {
    const r = built();
    const up = upgradeTasks(r, [task('a', 2), b1]);
    assert.deepEqual(up.upgraded, [{ title: 'Task a', from: 1, to: 2 }]);
    const a = up.tasks.find((t) => t.family === 'a');
    assert.equal(a.version, 2);
    assert.equal(a.extraHazards, 'Wasps nest');
    const hazards = up.hazardRows.map((h) => h.hazard);
    assert.ok(hazards.includes('a hazard v2'));
    assert.ok(!hazards.includes('a hazard v1'));
    assert.ok(hazards.includes('b hazard v1'));
    assert.ok(hazards.includes('Site only'));
    assert.ok(up.sequence.includes('a step v2'));
    assert.ok(!up.sequence.includes('a step v1'));
    assert.ok(up.sequence.includes('Our own step'));
    assert.equal(up.sequence.at(-1), CLOSING_STEPS.at(-1));
    // Nothing newer: unchanged.
    assert.deepEqual(upgradeTasks(r, [a1, b1]).upgraded, []);
  });

  it('a new version is a draft at version +1 that replaces the old, with nothing of its approval', () => {
    const old = {
      _id: oid(), uuid: 'u', siteId: oid(), title: 'Mill Lane', reference: 'R1', version: 2, status: 'Approved', builder: true,
      approvedBy: oid(), approvedDate: new Date(), selfApprovalReason: 'x', reviewFlags: [{ source: 'manual', reason: 'r' }],
      reviewedAt: new Date(), reviewNote: 'n', preparedBy: oid(), createdAt: new Date(), ...built(),
    };
    const user = { _id: oid() };
    const { doc, upgraded } = newVersionOf(old, user, [task('a', 2), b1]);
    assert.equal(doc.status, 'Draft');
    assert.equal(doc.version, 3);
    assert.equal(doc.supersedes, old._id);
    assert.equal(doc.preparedBy, user._id);
    assert.equal(doc.reference, 'R1');
    for (const f of ['_id', 'uuid', 'approvedBy', 'approvedDate', 'selfApprovalReason', 'reviewFlags', 'reviewedAt', 'reviewNote', 'createdAt']) {
      assert.equal(doc[f], undefined, `${f} not copied`);
    }
    assert.ok(doc.tasks.every((t) => t.checked === false), 'every task checked for the site again');
    assert.equal(upgraded.length, 1);
    // Hand-written: copied as is.
    const legacy = newVersionOf({ _id: oid(), title: 'Old', version: 1, status: 'Approved', hazards: 'h' }, user);
    assert.equal(legacy.doc.hazards, 'h');
    assert.equal(legacy.doc.tasks, undefined);
  });
});

describe('RAMS review: routes and page', () => {
  it('routes the review actions', () => {
    const posts = ramsRoutes.stack.filter((l) => l.route?.methods?.post).map((l) => l.route.path);
    for (const p of ['/rams/:uuid/review-needed', '/rams/:uuid/reviewed', '/rams/:uuid/new-version']) assert.ok(posts.includes(p), p);
  });

  it('shows flags, unbriefed people, versions and the review actions', async () => {
    process.env.ENCRYPTION_KEY ||= 'test-key';
    const h = await import('./helpers/recordPage.js');
    const { ramsView } = await import('../mongoose/services/ramsViewService.js');
    const draw = async ({ item: it2, ...locals }) => (await h.renderRecordPage('rams', it2, { locals: { ramsView, ...locals } })).html;
    const item = { uuid: 'r1', title: 'Mill Lane', status: 'Approved', version: 2, builder: false, hazards: 'h' };
    const base = { preparedByName: 'a', approvedByName: 'b', site: { uuid: 's1', title: 'Mill Lane' }, checklist: [], substances: [], csrfToken: 't', built: false, item };
    const html = await draw({
      ...base,
      reviewFlags: [{ source: 'accident', label: 'Accident on the site', reason: 'Near miss reported on 01/12/2026', at: new Date() }],
      flagSources: MANUAL_SOURCES.map((k) => ({ key: k, label: SOURCE_LABELS[k] })),
      canFlag: true, canReview: true, canNewVersion: true, canEditRams: true,
      previousVersion: { uuid: 'p1', version: 1, status: 'Superseded' },
      newerVersion: null,
      unbriefed: ['Ann Lee (Trees Ltd)'],
    });
    assert.match(html, /Review needed/);
    assert.match(html, /Near miss reported on 01\/12\/2026/);
    assert.match(html, /Ann Lee \(Trees Ltd\)/);
    assert.match(html, /action="\/rams\/r1\/new-version"/);
    assert.match(html, /action="\/rams\/r1\/reviewed"/);
    assert.match(html, /action="\/rams\/r1\/review-needed"/);
    assert.match(html, /href="\/rams\/p1"/);

    const quiet = await draw({
      ...base, item: { ...item, status: 'Superseded' }, reviewFlags: [{ source: 'manual', label: 'x', reason: 'Old flag', at: new Date() }], newerVersion: { uuid: 'n1', version: 3, status: 'Approved' },
    });
    assert.doesNotMatch(quiet, /id="rams-review"/);
    assert.doesNotMatch(quiet, /Old flag/);
    assert.match(quiet, /Replaced by <a href="\/rams\/n1"/);
  });
});
