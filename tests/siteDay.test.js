import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import ejs from 'ejs';
import { dayRange, londonToday, assessSite, digestLines, loadDay } from '../mongoose/services/siteDayService.js';
import { linesByUser, queueDigest } from '../mongoose/services/siteDayDigestService.js';
import rbac from '../mongoose/config/rolePermissionsConfig.js';
import accessGroups from '../mongoose/config/accessGroupsConfig.js';
import { modulesForPath } from '../services/moduleService.js';
import routes from '../mongoose/routes/siteDayRoutes.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const views = path.join(root, 'mongoose/views/tailwindcss/healthSafety');
const oid = () => new mongoose.Types.ObjectId();
const day = new Date('2026-12-07T00:00:00Z');

const site = { _id: oid(), uuid: '11111111-1111-4111-8111-111111111111', title: 'Site A' };
const emp = oid();
const firm = oid();
const ramsA = { _id: oid(), uuid: '22222222-2222-4222-8222-222222222222', title: 'Groundworks', version: 2, tasks: [{ requiredTraining: ['CPCS card'] }] };
const goodCards = (who) => [
  { ...who, type: 'CSCS card', checkedDate: day, expiryDate: new Date('2030-01-01') },
  { ...who, type: 'CPCS card', checkedDate: day, expiryDate: new Date('2030-01-01') },
];

describe('site day: dates', () => {
  it('reads a London day, and refuses anything else', () => {
    const [start, end] = dayRange('2026-07-01');
    assert.equal(start.toISOString(), '2026-06-30T23:00:00.000Z');
    assert.equal(end.toISOString(), '2026-07-01T22:59:59.999Z');
    assert.equal(dayRange('2026-02-30'), null);
    assert.equal(dayRange('nope'), null);
    assert.equal(londonToday(new Date('2026-06-30T23:30:00Z')), '2026-07-01');
  });
});

describe('site day: assessing a site', () => {
  const planned = [
    { key: `e:${emp}`, name: 'Ann', kind: 'employee', status: 'planned' },
    { key: `s:${firm}`, name: 'Firm Ltd', kind: 'subcontractor', status: 'pending' },
  ];

  it('is all in order when everyone is inducted, briefed on the current version and carded', () => {
    const card = assessSite({
      site, planned, rams: [ramsA], day,
      inductions: [{ employeeId: emp }, { subcontractorId: firm, personName: 'Bob' }],
      companyInductions: [{ employeeId: emp }, { subcontractorId: firm, personName: 'Bob' }],
      briefings: [
        { ramsId: ramsA._id, ramsVersion: 2, employeeId: emp },
        { ramsId: ramsA._id, ramsVersion: 2, subcontractorId: firm, personName: 'Bob' },
      ],
      records: [...goodCards({ employeeId: emp }), ...goodCards({ subcontractorId: firm, personName: 'Bob' })],
    });
    assert.equal(card.exceptions, 0);
    assert.ok(card.people.every((p) => !p.flags.length));
    assert.deepEqual(card.rams, [{ uuid: ramsA.uuid, title: 'Groundworks', version: 2 }]);
  });

  it('counts only inductions and briefings dated by the end of the day shown', () => {
    const later = new Date(new Date(day).getTime() + 3 * 24 * 60 * 60 * 1000);
    const card = assessSite({
      site, planned: [planned[0]], rams: [ramsA], day,
      inductions: [{ employeeId: emp, date: later }],
      companyInductions: [{ employeeId: emp, date: later }],
      briefings: [{ ramsId: ramsA._id, ramsVersion: 2, employeeId: emp, date: later }],
      records: goodCards({ employeeId: emp }),
    });
    const types = card.people[0].flags.map((f) => f.type);
    assert.ok(types.includes('induction') && types.includes('company-induction') && types.includes('briefing'), types.join());
  });

  it('flags no induction, a lapsed one, an older briefing, and missing or expired cards', () => {
    const card = assessSite({
      site, planned, rams: [ramsA], day,
      inductions: [{ subcontractorId: firm, expiryDate: new Date('2026-12-01') }],
      companyInductions: [{ subcontractorId: firm }],
      briefings: [{ ramsId: ramsA._id, ramsVersion: 1, employeeId: emp }],
      records: [{ employeeId: emp, type: 'CSCS card', checkedDate: day, expiryDate: new Date('2026-11-01') }],
    });
    const ann = card.people.find((p) => p.name === 'Ann');
    const types = ann.flags.map((f) => f.type);
    assert.ok(types.includes('induction'));
    assert.deepEqual(ann.flags.find((f) => f.type === 'briefing'), { type: 'briefing', text: 'Not briefed on Groundworks v2', rams: ramsA.uuid });
    assert.ok(ann.flags.some((f) => f.text === 'No CPCS card on record'));
    assert.ok(ann.flags.some((f) => /CSCS card expired/.test(f.text)));
    assert.deepEqual(ann.flags[0], { type: 'company-induction', text: 'No company induction' });
    const firmRow = card.people.find((p) => p.kind === 'subcontractor');
    assert.ok(!firmRow.flags.some((f) => f.type === 'company-induction'));
    assert.match(firmRow.flags[0].text, /^Re-induction was due/);
    assert.equal(card.red, 2);
  });

  it('flags a company induction out of date, and counts one from before its date', () => {
    const card = assessSite({
      site, day, rams: [], records: goodCards({ employeeId: emp }), inductions: [{ employeeId: emp }],
      planned: [planned[0]],
      companyInductions: [{ employeeId: emp, expiryDate: new Date('2026-12-06') }],
    });
    assert.deepEqual(card.people[0].flags.map((f) => f.text), ['Company induction out of date']);
    const ok = assessSite({
      site, day, rams: [], records: goodCards({ employeeId: emp }), inductions: [{ employeeId: emp }],
      planned: [planned[0]],
      companyInductions: [{ employeeId: emp, expiryDate: new Date('2026-12-07') }],
    });
    assert.deepEqual(ok.people[0].flags, []);
  });

  it('lists what the site needs: no RAMS, reviews due or flagged, and vehicles out of date', () => {
    const none = assessSite({ site, planned, day });
    assert.deepEqual(none.due.map((d) => d.type), ['no-rams']);
    const card = assessSite({
      site, planned: [], day,
      rams: [
        { ...ramsA, reviewDate: new Date('2026-12-07T10:00:00Z') },
        { _id: oid(), uuid: 'u2', title: 'Roofing', version: 1, reviewFlags: [{ reason: 'Accident' }] },
        { _id: oid(), uuid: 'u3', title: 'Later', version: 1, reviewDate: new Date('2027-03-01') },
      ],
      vehicles: [{ uuid: 'v1', registrationNumber: 'AB12 CDE', motExpiryDate: new Date('2026-12-01'), insuranceExpiryDate: new Date('2027-12-01') }],
    });
    assert.deepEqual(card.due.map((d) => d.type), ['rams-review', 'rams-review', 'vehicle']);
    assert.match(card.due[2].text, /^AB12 CDE: MOT ran out/);
  });

  it('puts people in red first and writes digest lines', () => {
    const card = assessSite({ site, planned, rams: [], day, records: goodCards({ employeeId: emp }), inductions: [{ employeeId: emp }] });
    assert.equal(card.people[0].kind, 'subcontractor');
    const lines = digestLines(card);
    assert.ok(lines.includes('Site A: No approved RAMS on this site'));
    assert.ok(lines.some((l) => l.startsWith('Site A: Firm Ltd — No site induction')));
  });
});

/** A chainable stand-in for Mongoose queries. */
const q = (rows, seen) => (filter) => {
  if (seen) seen.push(filter);
  const chain = { select: () => chain, populate: () => chain, sort: () => chain, lean: async () => rows };
  return chain;
};

describe('site day: loading the day', () => {
  it('uses planned days, and the week\'s assignment for a site with no days planned', async () => {
    const siteB = { _id: oid(), uuid: 'b', title: 'Site B' };
    const attendanceFilters = [];
    const db = {
      REST: {},
      INTERNAL: {
        site: { find: q([site, siteB]) },
        attendance: { find: q([{ siteId: site._id, employeeId: { _id: emp, name: 'Ann' }, status: 'planned' }], attendanceFilters) },
        assignment: { find: q([{ siteId: siteB._id, assignedEmployees: [{ _id: emp, name: 'Ann' }], assignedSubcontractors: [] }]) },
        rams: { find: q([]) },
        induction: { find: q([]) },
        vehicleDeployment: { find: q([]) },
        ramsBriefing: { find: q([]) },
        trainingRecord: { find: q([]) },
      },
    };
    const cards = await loadDay({ siteIds: null, date: '2026-12-07', db });
    assert.equal(cards.length, 2);
    assert.equal(cards[0].fromWeek, false);
    assert.equal(cards[1].fromWeek, true);
    assert.equal(cards[1].people[0].name, 'Ann');
    assert.equal(attendanceFilters[0].type, 'work');
    assert.deepEqual(attendanceFilters[0].status, { $ne: 'rejected' });
    assert.deepEqual(await loadDay({ siteIds: null, date: 'bad', db }), []);
  });
});

describe('site day: digest', () => {
  const mgr = oid();
  const hs = oid();
  const red = { site, people: [{ name: 'Ann', flags: [{ text: 'No site induction' }] }], due: [], exceptions: 1, siteManagers: [mgr] };
  const fine = { site: { title: 'B' }, people: [{ name: 'Cy', flags: [] }], due: [], exceptions: 0, siteManagers: [mgr] };
  const empty = { site: { title: 'C' }, people: [], due: [{ text: 'RAMS review due' }], exceptions: 1, siteManagers: [mgr] };

  it('sends site managers their sites and H&S every site, and skips sites in order or with nobody on', () => {
    const out = linesByUser([red, fine, empty], [hs]);
    assert.deepEqual(out.get(String(mgr)), ['Site A: Ann — No site induction']);
    assert.deepEqual(out.get(String(hs)), ['Site A: Ann — No site induction']);
    assert.equal(linesByUser([fine, empty], [hs]).size, 0);
  });

  it('waits until 6am London', async () => {
    assert.equal((await queueDigest(new Date('2026-12-07T05:30:00Z'))).skipped, 'early');
  });
});

describe('site day: access', () => {
  it('guards every route and limits it like /rams/brief', () => {
    for (const layer of routes.stack) assert.ok(layer.route.stack.length >= 2, layer.route.path);
    assert.deepEqual(rbac.routeAccess['/site-day'], rbac.routeAccess['/rams/brief']);
    assert.deepEqual(rbac.routeAccess['/site-day/brief'], rbac.routeAccess['/rams/brief']);
    assert.ok(accessGroups.PROJECT_SCOPE_ROUTES.has('/site-day'));
    assert.ok(accessGroups.PROJECT_SCOPE_ROUTES.has('/site-day/brief'));
    assert.ok(modulesForPath('/site-day').includes('health-safety'));
  });
});

describe('site day: page', () => {
  const render = (locals) => ejs.renderFile(path.join(views, 'siteDay.ejs'), {
    date: '2026-12-07', today: '2026-12-07', isToday: true, busy: [], quiet: [], only: null, sitesOnly: true, linkDays: 7,
    csrfToken: 't', ...locals,
  }, {});

  it('says when nobody is planned', async () => {
    const html = await render({ quiet: [{ site }] });
    assert.match(html, /id="nobody-planned"/);
    assert.match(html, /Site A/);
  });

  it('gives an employee a one-tap Briefed button and a firm a Brief link', async () => {
    const card = assessSite({
      site, day, rams: [ramsA],
      planned: [{ key: `e:${emp}`, name: 'Ann', kind: 'employee' }, { key: `s:${firm}`, name: 'Firm Ltd', kind: 'subcontractor' }],
    });
    const html = await render({ busy: [{ ...card, links: [] }] });
    assert.match(html, /action="\/site-day\/brief"/);
    assert.match(html, new RegExp(`name="person" value="e:${emp}"`));
    assert.doesNotMatch(html, new RegExp(`name="person" value="s:${firm}"`));
    assert.match(html, new RegExp(`href="/rams/brief\\?rams=${ramsA.uuid}"`));
    assert.match(html, /href="\/inductions\/record\?site=/);
    assert.ok(html.includes(`href="/inductions/record?kind=company&person=e:${emp}"`));
    assert.match(html, /to sort/);
  });
});
