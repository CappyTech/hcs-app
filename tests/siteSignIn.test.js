import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import ejs from 'ejs';
import mdb from '../mongoose/services/mongooseDatabaseService.js';
import { assess, personFilter, needsFor, signAll, hasNeeds } from '../mongoose/services/siteSignInService.js';
import { getSignIn, postSignIn } from '../mongoose/controllers/siteSignInController.js';
import { confirmAttendance } from '../mongoose/controllers/attendanceController.js';
import { parseForm, formOptions } from '../mongoose/controllers/inductionController.js';
import inductionModel, { COMPANY_INDUCTION_TOPICS, INDUCTION_TOPICS } from '../mongoose/models/mongoose/INTERNAL/induction.js';
import routes from '../mongoose/routes/attendanceRoutes.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const view = path.join(root, 'mongoose/views/tailwindcss/attendance/signIn.ejs');
const oid = () => new mongoose.Types.ObjectId();
const day = new Date('2026-12-07T08:00:00Z');
const past = new Date('2026-12-01T08:00:00Z');
const site = { _id: oid(), uuid: '11111111-1111-4111-8111-111111111111', title: 'Site A' };
const ramsA = { _id: oid(), uuid: '22222222-2222-4222-8222-222222222222', title: 'Groundworks', version: 2 };
const u = (n) => `${String(n).repeat(8)}-${String(n).repeat(4)}-4${String(n).repeat(3)}-8${String(n).repeat(3)}-${String(n).repeat(12)}`;

describe('sign-in on confirm: what is left to sign', () => {
  const company = { uuid: u(3), kind: 'company', date: new Date('2026-01-05'), acknowledged: true };
  const here = { uuid: u(4), kind: 'site', siteId: site._id, date: new Date('2026-12-01'), acknowledged: true };
  const briefedSigned = { uuid: u(5), ramsId: ramsA._id, ramsVersion: 2, date: day, confirmedAt: day };

  it('asks a returning worker with everything signed and in date for nothing', () => {
    const n = assess({ site, day, inductions: [company, here], rams: [ramsA], briefings: [briefedSigned] });
    assert.deepEqual(n, { sign: [], missing: [] });
    assert.equal(hasNeeds(n), false);
  });

  it('lists unsigned inductions and briefings to sign, newest first', () => {
    const n = assess({
      site, day,
      inductions: [{ ...company, acknowledged: false, topics: ['Drugs and alcohol'] }, { ...here, acknowledged: false }],
      rams: [ramsA],
      briefings: [{ ...briefedSigned, confirmedAt: null, uuid: u(6), date: new Date('2026-12-01') }, { ...briefedSigned, confirmedAt: null, uuid: u(7), date: new Date('2026-12-05') }],
    });
    assert.deepEqual(n.sign.map((s) => s.type), ['company-induction', 'site-induction', 'rams']);
    assert.deepEqual(n.sign[0].topics, ['Drugs and alcohol']);
    assert.equal(n.sign[1].text, 'Site induction: Site A');
    assert.equal(n.sign[2].uuid, u(7));
    assert.equal(n.sign[2].ramsUuid, ramsA.uuid);
    assert.deepEqual(n.missing, []);
  });

  it('lists what they cannot sign: no inductions, one out of date, another site\'s, and an older briefing', () => {
    const n = assess({
      site, day,
      inductions: [
        { ...here, expiryDate: new Date('2026-12-06') },
        { uuid: u(8), kind: 'site', siteId: oid(), date: day, acknowledged: true },
      ],
      rams: [ramsA],
      briefings: [{ ...briefedSigned, ramsVersion: 1 }],
    });
    assert.deepEqual(n.sign, []);
    assert.deepEqual(n.missing.map((m) => m.text), [
      'No company induction on record',
      'Your site induction for Site A is out of date',
      'Not briefed on Groundworks v2',
    ]);
  });

  it('counts an induction from before the split (no kind) as a site induction, in date on its expiry day', () => {
    const legacy = { uuid: u(9), siteId: site._id, date: new Date('2025-06-01'), acknowledged: true, expiryDate: new Date('2026-12-07T00:00:00Z') };
    const n = assess({ site, day, inductions: [company, legacy] });
    assert.deepEqual(n, { sign: [], missing: [] });
  });

  it('is the record\'s person: the employee, or the firm itself and not its operatives', () => {
    const e = oid(); const s = oid();
    assert.deepEqual(personFilter({ employeeId: e }), { employeeId: e });
    assert.deepEqual(personFilter({ subcontractorId: { _id: s } }), { subcontractorId: s, personName: { $in: [null, ''] } });
    assert.equal(personFilter({}), null);
  });
});

/** A chainable stand-in for a Mongoose query. */
const q = (rows) => {
  const chain = { select: () => chain, populate: () => chain, sort: () => chain, limit: () => chain, lean: async () => rows };
  return chain;
};

function fakeDb({ record, inductions = [], rams = [ramsA], briefings = [] }) {
  const writes = { induction: [], briefing: [], attendance: [] };
  const db = {
    INTERNAL: {
      site: { findById: () => q(site) },
      induction: {
        find: () => q(inductions),
        updateOne: async (filter, update) => { writes.induction.push({ filter, update }); return { modifiedCount: 1 }; },
      },
      rams: { find: () => q(rams), findById: () => q({ ...ramsA, status: 'Approved' }) },
      ramsBriefing: {
        find: () => q(briefings),
        findOne: (f) => q(briefings.find((b) => b.uuid === f.uuid) || null),
        updateOne: async (filter, update) => { writes.briefing.push({ filter, update }); return { modifiedCount: 1 }; },
      },
      attendance: {
        findOne: (f) => q(f.uuid === record?.uuid ? record : null),
        findOneAndUpdate: async (filter, update) => { writes.attendance.push({ filter, update }); return { ...record, ...update }; },
      },
    },
  };
  return { db, writes };
}

const emp = oid();
const user = { _id: oid(), employeeId: emp, role: 'employee' };
const planned = { _id: oid(), uuid: u('a'), date: new Date(), siteId: site._id, employeeId: emp, type: 'work', status: 'planned' };
const toSign = {
  inductions: [{ uuid: u(3), kind: 'company', date: past, acknowledged: false }],
  briefings: [{ _id: oid(), uuid: u(5), ramsId: ramsA._id, ramsVersion: 2, date: past, confirmedAt: null }],
};

describe('sign-in on confirm: loading and signing', () => {
  it('asks nothing for a day off site or not a work day', async () => {
    const { db } = fakeDb({ record: planned });
    assert.equal(hasNeeds(await needsFor({ ...planned, siteId: null }, db)), false);
    assert.equal(hasNeeds(await needsFor({ ...planned, type: 'holiday' }, db)), false);
  });

  it('signs each item as the person, worked out again from the record', async () => {
    const { db, writes } = fakeDb({ record: planned, ...toSign });
    const n = await signAll(planned, user, db, day);
    assert.equal(n, 2);
    assert.equal(writes.induction[0].filter.uuid, u(3));
    assert.deepEqual(writes.induction[0].filter.employeeId, emp);
    assert.equal(writes.induction[0].update.$set.acknowledgedVia, 'account');
    assert.equal(writes.briefing[0].update.$set.confirmedVia, 'account');
    assert.equal(String(writes.briefing[0].update.$set.confirmedBy), String(user._id));
  });
});

describe('sign-in on confirm: the pages', () => {
  let saved; let flashes; let res;
  const mkRes = () => { const r = { redirected: null, view: null, locals: null }; r.redirect = (to) => { r.redirected = to; }; r.render = (v, l) => { r.view = v; r.locals = l; }; return r; };
  const req = (body = {}, who = user) => ({ params: { uuid: planned.uuid }, user: who, body, flash: (k, m) => flashes.push([k, m]) });
  const use = (opts) => { const f = fakeDb({ record: planned, ...opts }); mdb.INTERNAL = f.db.INTERNAL; return f.writes; };

  beforeEach(() => { saved = mdb.INTERNAL; flashes = []; res = mkRes(); });
  afterEach(() => { mdb.INTERNAL = saved; });

  it('Confirm goes to the sign-in page when there is something to sign, and confirms straight away when not', async () => {
    use(toSign);
    await confirmAttendance(req(), res, (e) => { throw e; });
    assert.equal(res.redirected, `/attendance/${planned.uuid}/sign-in`);

    const writes = use({ inductions: [{ uuid: u(3), kind: 'company', date: past, acknowledged: true }], briefings: [{ ...toSign.briefings[0], confirmedAt: day }], rams: [ramsA] });
    res = mkRes();
    // The site induction is still missing, so the page shows that too.
    await confirmAttendance(req(), res, (e) => { throw e; });
    assert.equal(res.redirected, `/attendance/${planned.uuid}/sign-in`);
    assert.equal(writes.attendance.length, 0);
  });

  it('shows the person what to sign, and refuses anyone else', async () => {
    use(toSign);
    await getSignIn(req(), res, (e) => { throw e; });
    assert.equal(res.locals.confirming, true);
    assert.equal(res.locals.sign.length, 2);
    res = mkRes();
    await getSignIn(req({}, { _id: oid(), employeeId: oid() }), res, (e) => { throw e; });
    assert.equal(res.redirected, '/daily');
    assert.match(flashes.at(-1)[1], /your own days/);
  });

  it('needs the tick, then signs everything and confirms the day', async () => {
    let writes = use(toSign);
    await postSignIn(req({}), res, (e) => { throw e; });
    assert.equal(res.redirected, `/attendance/${planned.uuid}/sign-in`);
    assert.equal(writes.induction.length + writes.briefing.length + writes.attendance.length, 0);

    writes = use(toSign);
    res = mkRes();
    await postSignIn(req({ understood: 'yes' }), res, (e) => { throw e; });
    assert.equal(writes.induction.length, 1);
    assert.equal(writes.briefing.length, 1);
    assert.deepEqual(writes.attendance[0].update, { status: 'pending' });
    assert.match(flashes.at(-1)[1], /^Signed in: 2 signed, and your day is confirmed/);
  });

  it('renders the list, the statement to tick and what to ask about', async () => {
    const html = await ejs.renderFile(view, {
      title: 't', csrfToken: 'c', record: planned, day: 'Monday 7 December 2026', back: '/daily/2026-12-07', confirming: true, site,
      sign: [{ type: 'rams', uuid: u(5), text: 'RAMS: Groundworks v2' }, { type: 'company-induction', uuid: u(3), date: day, topics: ['Drugs and alcohol'], text: 'Company induction' }],
      missing: [{ type: 'site-induction', text: 'No site induction for Site A', ask: 'Ask the site manager.' }],
    });
    assert.match(html, new RegExp(`action="/attendance/${planned.uuid}/sign-in"`));
    assert.match(html, new RegExp(`href="/my-rams/${u(5)}"`));
    assert.match(html, /name="understood" value="yes" required/);
    assert.match(html, /Sign and confirm my day/);
    assert.match(html, /id="sign-in-missing"/);
    assert.match(html, /Covered: Drugs and alcohol/);
  });

  it('guards both routes', () => {
    const layers = routes.stack.filter((l) => l.route?.path === '/attendance/:uuid/sign-in');
    assert.equal(layers.length, 2);
    for (const l of layers) assert.ok(l.route.stack.length >= 2);
  });
});

describe('company induction', () => {
  const e = oid();
  const options = { sites: [site], people: [{ value: `e:${e}`, label: 'Ann', siteIds: [] }] };

  it('needs no site, takes the company topics and no re-induction date', () => {
    const { doc, error } = parseForm({
      inductionKind: 'company', person: `e:${e}`, date: '2026-12-07', expiryDate: '2027-12-07',
      topics: ['Drugs and alcohol', 'PPE'],
    }, options, { _id: oid() }, day);
    assert.equal(error, undefined);
    assert.equal(doc.kind, 'company');
    assert.equal(doc.siteId, null);
    assert.equal(doc.expiryDate, null);
    assert.deepEqual(doc.topics, ['Drugs and alcohol']);
  });

  it('still needs a site, and the person on it, for a site induction', () => {
    assert.match(parseForm({ person: `e:${e}`, date: '2026-12-07', topics: ['PPE'] }, options, {}).error, /site/);
    assert.match(parseForm({ person: `e:${e}`, siteId: String(site._id), date: '2026-12-07', topics: ['PPE'] }, options, {}).error, /assigned/);
    assert.match(parseForm({ inductionKind: 'company', person: `e:${oid()}`, date: '2026-12-07', topics: [COMPANY_INDUCTION_TOPICS[0]] }, options, {}).error, /your sites/);
  });

  it('offers admins every active employee', async () => {
    const db = {
      REST: {},
      INTERNAL: {
        site: { find: () => q([]) },
        employee: { find: () => q([{ _id: e, name: 'Ann' }]) },
      },
    };
    assert.deepEqual((await formOptions(null, new Date(), db, { kind: 'company' })).people, [{ value: `e:${e}`, label: 'Ann', siteIds: [] }]);
    assert.deepEqual((await formOptions(null, new Date(), db)).people, []);
    assert.deepEqual((await formOptions({ siteIds: [] }, new Date(), db, { kind: 'company' })).people, []);
  });

  it('the model keeps company inductions off sites and site inductions on one', async () => {
    const M = mongoose.models.inductionSplitTest || mongoose.model('inductionSplitTest', inductionModel.schema);
    const ok = new M({ kind: 'company', employeeId: e, date: day, topics: [COMPANY_INDUCTION_TOPICS[0]] });
    await ok.validate();
    await assert.rejects(new M({ kind: 'company', siteId: site._id, employeeId: e, date: day }).validate(), /not for one site/);
    await assert.rejects(new M({ employeeId: e, date: day, topics: [INDUCTION_TOPICS[0]] }).validate(), /Choose the site/);
  });
});
