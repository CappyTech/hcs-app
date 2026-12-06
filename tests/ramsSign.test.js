import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import ejs from 'ejs';
import {
  LINK_DAYS, statement, hashToken, newLink, looksLikeToken, linkUrl, confirmProblem, parseConfirm,
  mineFilter, briefingsFor, findByToken, confirm, issueLinks,
} from '../mongoose/services/ramsSignService.js';
import { planPeople } from '../mongoose/services/ramsPrintService.js';
import briefingModel from '../mongoose/models/mongoose/INTERNAL/ramsBriefing.js';
import { isPublicPath } from '../services/authService.js';
import rbac from '../mongoose/config/rolePermissionsConfig.js';
import { modulesForPath } from '../services/moduleService.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const views = path.join(root, 'mongoose/views/tailwindcss/healthSafety');
const oid = () => new mongoose.Types.ObjectId();
const now = new Date('2026-12-06T12:00:00Z');

describe('RAMS sign-off: one-time links', () => {
  it('makes a 32-character token, stores only its hash, and lasts LINK_DAYS', () => {
    const { token, hash, expires } = newLink(now);
    assert.ok(looksLikeToken(token));
    assert.equal(hash, hashToken(token));
    assert.notEqual(hash, token);
    assert.equal(expires.getTime() - now.getTime(), LINK_DAYS * 86400000);
    assert.notEqual(newLink(now).token, token);
  });

  it('only looks up strings shaped like a token', () => {
    assert.equal(looksLikeToken('x'.repeat(32)), true);
    assert.equal(looksLikeToken('x'.repeat(31)), false);
    assert.equal(looksLikeToken({ $ne: null }), false);
    assert.equal(looksLikeToken('a/b'.padEnd(32, 'c')), false);
  });

  it('builds the link from the base address', () => {
    assert.equal(linkUrl('https://app.example/', 'abc'), 'https://app.example/sign-rams?t=abc');
  });

  it('finds a briefing by the hash of a live token only', async () => {
    let query;
    const db = { INTERNAL: { ramsBriefing: { findOne: (q) => { query = q; return { lean: async () => ({ _id: 1 }) }; } } } };
    assert.equal(await findByToken('short', db, now), null);
    const token = newLink(now).token;
    assert.deepEqual(await findByToken(token, db, now), { _id: 1 });
    assert.equal(query.signTokenHash, hashToken(token));
    assert.deepEqual(query.signTokenExpires, { $gt: now });
  });

  it('issues links only for unconfirmed briefings, and confirming spends the link', async () => {
    const calls = [];
    const db = { INTERNAL: { ramsBriefing: { updateOne: async (q, u) => { calls.push([q, u]); return { modifiedCount: String(q._id) === 'b' ? 0 : 1 }; } } } };
    const tokens = await issueLinks(['a', 'b'], db, now);
    assert.deepEqual([...tokens.keys()], ['a']);
    assert.equal(calls[0][0].confirmedAt, null);
    assert.equal(calls[0][1].$set.signTokenHash, hashToken(tokens.get('a')));
    calls.length = 0;
    assert.equal(await confirm({ _id: 'a' }, { confirmedAt: now }, db), true);
    assert.deepEqual(calls[0][0], { _id: 'a', confirmedAt: null });
    assert.deepEqual(calls[0][1].$unset, { signTokenHash: 1, signTokenExpires: 1 });
    assert.equal(await confirm({ _id: 'b' }, { confirmedAt: now }, db), false);
  });

  it('the token never shows on generic pages', () => {
    const paths = briefingModel.schema.paths;
    assert.equal(paths.signTokenHash.options.select, false);
    assert.equal(paths.signTokenExpires.options.select, false);
  });
});

describe('RAMS sign-off: confirming', () => {
  const rams = { title: 'Hedge cutting', version: 2, status: 'Approved' };

  it('confirms only the approved version that was briefed', () => {
    assert.equal(confirmProblem({ ramsVersion: 2 }, rams), null);
    assert.match(confirmProblem({ ramsVersion: 1 }, rams), /changed since you were briefed/);
    assert.match(confirmProblem({ ramsVersion: 2 }, { ...rams, status: 'Superseded' }), /changed/);
    assert.match(confirmProblem({ ramsVersion: 2 }, null), /no longer on file/);
    assert.equal(confirmProblem({ ramsVersion: 1, confirmedAt: now }, rams), null);
  });

  it('needs the tick, and on a link a typed name', () => {
    const user = { _id: oid() };
    assert.match(parseConfirm({}, { user }).error, /Tick the box/);
    const mine = parseConfirm({ understood: 'yes' }, { via: 'account', user, now }).fields;
    assert.deepEqual(mine, { confirmedAt: now, confirmedVia: 'account', confirmedBy: user._id });
    assert.match(parseConfirm({ understood: 'yes', name: ' ' }, { via: 'link' }).error, /full name/);
    const link = parseConfirm({ understood: 'yes', name: '  Ann   Lee ' }, { via: 'link', now }).fields;
    assert.equal(link.confirmedName, 'Ann Lee');
    assert.equal(link.confirmedVia, 'link');
    assert.equal(link.confirmedBy, null);
  });

  it('states what the person agrees to', () => {
    assert.match(statement(rams), /Hedge cutting, version 2.*understand it.*work to it/);
  });
});

describe('RAMS sign-off: my RAMS', () => {
  it("a user's own briefings: their employee, or their firm but not its named operatives", () => {
    const e = oid(); const s = oid();
    assert.deepEqual(mineFilter({ employeeId: e }), { employeeId: e });
    assert.deepEqual(mineFilter({ subcontractorId: s }), { subcontractorId: s, personName: { $in: [null, ''] } });
    assert.equal(mineFilter({}), null);
    assert.equal(mineFilter(null), null);
  });

  it('lists waiting (one per RAMS, current version, not confirmed) and confirmed', async () => {
    const r1 = { _id: oid(), version: 2, status: 'Approved' };
    const r2 = { _id: oid(), version: 1, status: 'Approved' };
    const r3 = { _id: oid(), version: 3, status: 'Approved' };
    const rows = [
      { uuid: 'new', ramsId: r1, ramsVersion: 2, date: now },
      { uuid: 'dup', ramsId: r1, ramsVersion: 2, date: now },
      { uuid: 'old', ramsId: r3, ramsVersion: 2, date: now },
      { uuid: 'done', ramsId: r2, ramsVersion: 1, date: now, confirmedAt: now },
      { uuid: 'again', ramsId: r2, ramsVersion: 1, date: now },
    ];
    const chain = { sort: () => chain, limit: () => chain, populate: () => chain, lean: async () => rows };
    let filter;
    const db = { INTERNAL: { ramsBriefing: { find: (f) => { filter = f; return chain; } } } };
    const user = { employeeId: oid() };
    const out = await briefingsFor(user, db);
    assert.deepEqual(filter, { employeeId: user.employeeId });
    assert.equal(out.linked, true);
    assert.deepEqual(out.waiting.map((b) => b.uuid), ['new']);
    assert.deepEqual(out.done.map((b) => b.uuid), ['done']);
    assert.deepEqual(await briefingsFor({}, db), { linked: false, waiting: [], done: [] });
  });

  it('the print marks people who confirmed this version on their own phone', () => {
    const e = oid();
    const people = planPeople({
      briefings: [
        { employeeId: { _id: e, name: 'Zed' }, ramsVersion: 2, date: now, confirmedAt: now },
        { employeeId: { _id: oid(), name: 'Amy' }, ramsVersion: 2, date: now },
      ],
      rams: { version: 2 },
      now,
    });
    assert.equal(people.find((p) => p.name === 'Zed').confirmed, now);
    assert.equal(people.find((p) => p.name === 'Amy').confirmed, null);
  });
});

describe('RAMS sign-off: access', () => {
  it('the one-time link is public; my RAMS needs sign-in and is open to every role', () => {
    assert.equal(isPublicPath('/sign-rams'), true);
    assert.equal(isPublicPath('/my-rams'), false);
    assert.equal(rbac.routeAccess['/my-rams'], '*');
    assert.equal(rbac.routeAccess['/my-rams/:uuid'], '*');
  });

  it('both belong to the Health & Safety module', () => {
    assert.deepEqual(modulesForPath('/my-rams/abc'), ['health-safety']);
    assert.deepEqual(modulesForPath('/sign-rams'), ['health-safety']);
  });
});

describe('RAMS sign-off: pages', () => {
  const docLocals = (worker) => ({
    title: 't', cspNonce: 'n', csrfToken: 'c',
    rams: { uuid: 'r1', title: 'Hedge cutting', version: 2, status: 'Approved', builder: false, scope: 'Cut', hazards: 'Blades', controls: 'Guards' },
    built: false, site: { title: 'Site A' }, project: null, cdm: null, emergency: {}, emergencyFields: [],
    standards: {}, letterhead: { companyName: 'Our Firm' }, checklist: [], hazardRows: [], residual: null,
    likelihood: [], severity: [], risk: () => ({}), substances: [], ppe: [], sequence: [],
    people: [], required: [], firstAiders: [], preparedByName: '', approvedByName: '', printedAt: now,
    worker,
  });

  it("the worker's copy leaves out people, cards and the sign-on sheet, and ends with the confirm form", async () => {
    const html = await ejs.renderFile(path.join(views, 'ramsPrint.ejs'), docLocals({
      action: '/sign-rams', token: 'tok', needName: true, statement: 'I agree to Hedge cutting',
    }), {});
    assert.doesNotMatch(html, /id="part-f"/);
    assert.doesNotMatch(html, /id="part-l"/);
    assert.doesNotMatch(html, /printPage/);
    assert.match(html, /id="part-a"/);
    assert.match(html, /action="\/sign-rams"/);
    assert.match(html, /name="t" value="tok"/);
    assert.match(html, /name="name"/);
    assert.match(html, /name="understood" value="yes"/);
    assert.match(html, /I agree to Hedge cutting/);
    assert.doesNotMatch(html, /<script/);
    assert.doesNotMatch(html, / style="/);
  });

  it('signed in: no name box; confirmed or out of date shows no form', async () => {
    const mine = await ejs.renderFile(path.join(views, 'ramsPrint.ejs'), docLocals({ action: '/my-rams/u', back: '/my-rams', needName: false, statement: 's' }), {});
    assert.doesNotMatch(mine, /name="name"/);
    assert.match(mine, /href="\/my-rams"/);
    const done = await ejs.renderFile(path.join(views, 'ramsPrint.ejs'), docLocals({ action: '/my-rams/u', confirmedAt: now, statement: 's' }), {});
    assert.match(done, /id="rams-sign-done"/);
    assert.doesNotMatch(done, /id="rams-sign-btn"/);
    const old = await ejs.renderFile(path.join(views, 'ramsPrint.ejs'), docLocals({ action: '/my-rams/u', problem: 'This RAMS has changed', statement: 's' }), {});
    assert.match(old, /This RAMS has changed/);
    assert.doesNotMatch(old, /id="rams-sign-btn"/);
  });

  it('My RAMS lists waiting and confirmed, or says the account is not linked', async () => {
    const r = { uuid: 'r', title: 'Hedge cutting', status: 'Approved' };
    const html = await ejs.renderFile(path.join(views, 'myRams.ejs'), {
      linked: true,
      waiting: [{ uuid: 'w1', ramsId: r, ramsVersion: 2, siteId: { title: 'Site A' }, date: now }],
      done: [{ uuid: 'd1', ramsId: { ...r, status: 'Superseded' }, ramsVersion: 1, confirmedAt: now }],
    }, {});
    assert.match(html, /href="\/my-rams\/w1"/);
    assert.match(html, /Site A/);
    assert.match(html, /\(superseded\)/);
    const none = await ejs.renderFile(path.join(views, 'myRams.ejs'), { linked: false, waiting: [], done: [] }, {});
    assert.match(none, /id="my-rams-unlinked"/);
  });

  it('the briefing page shows each new code once, and confirmations and new-link buttons in the list', async () => {
    const rams = { uuid: 'u', title: 'Hedge cutting', version: 2, siteId: 's1' };
    const html = await ejs.renderFile(path.join(views, 'ramsBrief.ejs'), {
      title: 't', csrfToken: 'c', sites: [{ _id: 's1', title: 'Site A' }], sitesOnly: true, today: '2026-12-06',
      ramsList: [rams], rams, people: [], firms: [], unsigned: [], explainedHow: [],
      links: [{ label: 'Ann Lee (Trees Ltd)', url: 'https://x/sign-rams?t=abc', qr: 'data:image/png;base64,AAA' }],
      linkDays: 7, confirmedCount: 1,
      briefed: [
        { uuid: 'b1', employeeId: { name: 'Zed' }, ramsVersion: 2, date: now, confirmedAt: now, confirmedVia: 'account' },
        { uuid: 'b2', employeeId: { name: 'Amy' }, ramsVersion: 2, date: now },
        { uuid: 'b3', employeeId: { name: 'Old' }, ramsVersion: 1, date: now },
      ],
    }, {});
    assert.match(html, /id="sign-links"/);
    assert.match(html, /src="data:image\/png;base64,AAA"/);
    assert.match(html, /Ann Lee \(Trees Ltd\)/);
    assert.match(html, /1 confirmed version 2/);
    assert.match(html, /action="\/rams\/brief\/b2\/link"/);
    assert.doesNotMatch(html, /action="\/rams\/brief\/b1\/link"/);
    assert.doesNotMatch(html, /action="\/rams\/brief\/b3\/link"/);
    assert.doesNotMatch(html, / style="/);
  });

  it('the link result page works signed out', async () => {
    const html = await ejs.renderFile(path.join(views, 'ramsSignDone.ejs'), { ok: false, message: 'This link has been used' }, {});
    assert.match(html, /This link has been used/);
  });
});

describe('RAMS sign-off: logo', () => {
  const db = (doc) => ({ INTERNAL: { letterhead: { findOne: () => ({ select: () => ({ lean: async () => doc }) }) } } });
  it('inlines a plain image logo, and drops anything else', async () => {
    const { inlineLogo } = await import('../mongoose/controllers/ramsSignController.js');
    assert.equal(await inlineLogo(db({ logoData: Buffer.from('png'), logoMime: 'image/png' })), `data:image/png;base64,${Buffer.from('png').toString('base64')}`);
    assert.equal(await inlineLogo(db({ logoData: Buffer.from('<svg/>'), logoMime: 'image/svg+xml' })), '');
    assert.equal(await inlineLogo(db(null)), '');
  });
});
