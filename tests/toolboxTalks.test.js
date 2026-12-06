import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import ejs from 'ejs';
import { STARTER_TALKS } from '../mongoose/config/toolboxTalkStartersConfig.js';
import { ramsText, matchedWords, suggestTalks, talkDue, parseTalkForm, textChanged, parseAttendees, addStarters } from '../mongoose/services/toolboxTalkService.js';
import { assessSite } from '../mongoose/services/siteDayService.js';
import rbac from '../mongoose/config/rolePermissionsConfig.js';
import accessGroups from '../mongoose/config/accessGroupsConfig.js';
import { modulesForPath } from '../services/moduleService.js';
import routes from '../mongoose/routes/toolboxTalkRoutes.js';
import recordModel from '../mongoose/models/mongoose/INTERNAL/toolboxTalkRecord.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const views = path.join(root, 'mongoose/views/tailwindcss/healthSafety');
const oid = () => new mongoose.Types.ObjectId();
const DAY = 24 * 60 * 60 * 1000;

const talk = (title, extra = {}) => ({ _id: oid(), uuid: crypto.randomUUID(), title, status: 'Published', matchWords: [], months: [], version: 1, ...extra });

describe('starter talks', () => {
  it('each has a key, a title, text and key points, and keys are unique', () => {
    const keys = STARTER_TALKS.map((s) => s.starterKey);
    assert.equal(new Set(keys).size, keys.length);
    for (const s of STARTER_TALKS) {
      assert.ok(s.title && s.summary && s.contentHtml.includes('<p>'), s.starterKey);
      assert.ok(s.keyPoints.length >= 2, s.starterKey);
      for (const m of s.months) assert.ok(m >= 1 && m <= 12);
    }
    assert.deepEqual(STARTER_TALKS.find((s) => s.starterKey === 'cold-weather').months, [11, 12, 1, 2]);
  });

  it('adds each starter once, as a draft', async () => {
    const saved = [];
    const db = { INTERNAL: { toolboxTalk: Object.assign(function Talk(d) { this.d = d; this.save = async () => saved.push(d); }, {
      find: () => ({ select: () => ({ lean: async () => [{ starterKey: 'ladders' }] }) }),
    }) } };
    const n = await addStarters({ _id: 'u1' }, db);
    assert.equal(n, STARTER_TALKS.length - 1);
    assert.ok(saved.every((d) => d.status === 'Draft' && d.createdBy === 'u1'));
    assert.ok(!saved.some((d) => d.starterKey === 'ladders'));
  });

  it('a starter another click added first is skipped, not a 500', async () => {
    const db = { INTERNAL: { toolboxTalk: Object.assign(function Talk(d) {
      this.save = async () => { if (d.starterKey === 'ladders') throw Object.assign(new Error('E11000'), { code: 11000 }); };
    }, { find: () => ({ select: () => ({ lean: async () => [] }) }) }) } };
    assert.equal(await addStarters({ _id: 'u1' }, db), STARTER_TALKS.length - 1);
    const broken = { INTERNAL: { toolboxTalk: Object.assign(function Talk() { this.save = async () => { throw new Error('down'); }; },
      { find: () => ({ select: () => ({ lean: async () => [] }) }) }) } };
    await assert.rejects(addStarters({ _id: 'u1' }, broken), /down/);
  });
});

describe('toolbox talks: suggestions', () => {
  const rams = [{
    title: 'Groundworks',
    scope: 'Drainage trench along the boundary',
    tasks: [{ title: 'Excavation by machine', plant: '3t tracked excavator', ppe: ['hi-vis'], _id: oid() }],
    hazardRows: [{ hazard: 'Collapse of sides' }],
  }];
  const text = ramsText(rams);

  it('reads every bit of text in the RAMS', () => {
    assert.match(text, /drainage trench/);
    assert.match(text, /tracked excavator/);
    assert.match(text, /collapse of sides/);
  });

  it('matches words at the start of a word only', () => {
    assert.deepEqual(matchedWords({ matchWords: ['excavat', 'trench', 'roof'] }, text), ['excavat', 'trench']);
    assert.deepEqual(matchedWords({ matchWords: ['avat'] }, text), []);
    assert.deepEqual(matchedWords({ matchWords: ['trench'] }, ''), []);
  });

  it('puts RAMS matches and the season first, says why, and moves recent talks down', () => {
    const exc = talk('Excavations', { matchWords: ['excavat', 'trench'] });
    const cold = talk('Cold weather', { months: [11, 12, 1, 2] });
    const sun = talk('Sun and heat', { months: [5, 6, 7, 8] });
    const plant = talk('Plant and people', { matchWords: ['excavator'] });
    const draft = talk('Draft one', { status: 'Draft', matchWords: ['trench'] });
    const today = new Date('2026-12-07T09:00:00Z');
    let list = suggestTalks({ talks: [sun, plant, cold, exc, draft], text, records: [], today });
    assert.deepEqual(list.map((s) => s.talk.title), ['Excavations', 'Cold weather', 'Plant and people', 'Sun and heat']);
    assert.match(list[0].reasons[0], /The RAMS here mention excavat, trench/);
    assert.ok(list[1].reasons.includes('In season for December'));
    assert.ok(list[0].reasons.includes('Not given here yet'));

    list = suggestTalks({ talks: [plant, cold, exc], text, records: [{ talkId: exc._id, date: new Date(today - 3 * DAY) }], today });
    assert.equal(list[0].talk.title, 'Cold weather');
    assert.equal(list.at(-1).talk.title, 'Excavations');
    assert.ok(list.at(-1).recent);
    assert.match(list.at(-1).reasons.at(-1), /Last given here 4 Dec/);
  });

  it('with nothing matching, gives the talk given longest ago first', () => {
    const a = talk('A');
    const b = talk('B');
    const today = new Date('2026-07-01T09:00:00Z');
    const list = suggestTalks({ talks: [a, b], text: '', records: [{ talkId: a._id, date: new Date(today - 60 * DAY) }, { talkId: b._id, date: new Date(today - 90 * DAY) }], today });
    assert.equal(list[0].talk.title, 'B');
  });

  it('a talk is due when none was given for 7 days', () => {
    const today = new Date('2026-12-07T00:00:00Z');
    assert.deepEqual(talkDue([], today), { lastGiven: null });
    assert.equal(talkDue([{ date: new Date(today - 6 * DAY) }], today), null);
    assert.ok(talkDue([{ date: new Date(today - 7 * DAY) }], today).lastGiven);
  });
});

describe('toolbox talks: forms', () => {
  it('reads the library form', () => {
    assert.equal(parseTalkForm({ title: ' ' }).error, 'Give the talk a title.');
    const { fields } = parseTalkForm({
      title: ' Ladders ', summary: 'Short', contentHtml: '<p>x</p>', keyPoints: 'One\r\n\r\nTwo', matchWords: 'Ladder, steps\nladder', months: ['12', '1', '13', 'x'],
    });
    assert.equal(fields.title, 'Ladders');
    assert.deepEqual(fields.keyPoints, ['One', 'Two']);
    assert.deepEqual(fields.matchWords, ['ladder', 'steps']);
    assert.deepEqual(fields.months, [1, 12]);
  });

  it('a change to what is read out is a new version; matching and months are not', () => {
    const t = { title: 'L', summary: 'S', contentHtml: '<p>x</p>', keyPoints: ['a'], matchWords: ['l'], months: [] };
    const same = { title: 'L', summary: 'S', contentHtml: '<p>x</p>', keyPoints: ['a'], matchWords: ['l', 'm'], months: [1] };
    assert.equal(textChanged(t, same), false);
    assert.equal(textChanged(t, { ...same, contentHtml: '<p>y</p>' }), true);
    assert.equal(textChanged(t, { ...same, keyPoints: ['a', 'b'] }), true);
  });

  const e1 = oid();
  const s1 = oid();
  const people = [{ value: `e:${e1}`, label: 'Sam' }, { value: `s:${s1}`, label: 'Firm Ltd' }];

  it('takes attendees from the people on the site, with named operatives on their firm', () => {
    assert.equal(parseAttendees({}, people).error, 'Tick who attended.');
    assert.match(parseAttendees({ people: `e:${oid()}` }, people).error, /isn't planned/);
    assert.match(parseAttendees({ operativeFirm: ['', ''], operativeName: ['Al', ''] }, people).error, /Choose the subcontractor Al/);
    assert.match(parseAttendees({ operativeFirm: [`s:${s1}`], operativeName: [''] }, people).error, /name of each operative/);
    const { attendees } = parseAttendees({ people: [`e:${e1}`], operativeFirm: [`s:${s1}`, `s:${s1}`, ''], operativeName: ['Al  Smith', 'al smith', ''] }, people);
    assert.deepEqual(attendees, [
      { employeeId: String(e1), name: 'Sam' },
      { subcontractorId: String(s1), name: 'Firm Ltd', operatives: ['Al Smith'] },
    ]);
  });

  it('ignores object values the query parser makes from crafted field names', () => {
    const { attendees } = parseAttendees({ people: [`e:${e1}`, { $ne: 'x' }], operativeFirm: [`s:${s1}`, ''], operativeName: ['Bo', { x: 'Bob' }] }, people);
    assert.deepEqual(attendees[1].operatives, ['Bo']);
    assert.match(parseAttendees({ operativeFirm: [`s:${s1}`], operativeName: [{ x: 'Bob' }] }, people).error, /name of each operative/);
  });

  it('a record needs someone who attended', async () => {
    const Model = mongoose.model('toolboxTalkRecordTest', recordModel.schema);
    const doc = new Model({ talkId: oid(), siteId: oid(), date: new Date() });
    await assert.rejects(doc.validate(), /Tick who attended/);
  });
});

describe('toolbox talks: site day card', () => {
  const site = { _id: oid(), uuid: '11111111-1111-4111-8111-111111111111', title: 'Site A' };
  const planned = [{ key: `e:${oid()}`, name: 'Sam', kind: 'employee' }];
  const day = new Date('2026-12-07T00:00:00Z');
  const rams = [{ _id: oid(), uuid: 'r', title: 'Scaffold erection', version: 1 }];
  const scaff = talk('Working at height', { matchWords: ['scaffold'] });

  it('suggests a talk when people are on and none was given this week, not counted as a problem', () => {
    const card = assessSite({ site, planned, rams, talks: [scaff], talkRecords: [], day });
    assert.equal(card.talk.uuid, scaff.uuid);
    assert.equal(card.talk.lastGiven, null);
    assert.match(card.talk.reasons[0], /scaffold/);
    assert.equal(card.due.length, 0);
  });

  it('says nothing when a talk was given this week, nobody is on, or there are no talks', () => {
    assert.equal(assessSite({ site, planned, rams, talks: [scaff], talkRecords: [{ talkId: scaff._id, date: new Date(day - 2 * DAY) }], day }).talk, null);
    assert.equal(assessSite({ site, planned: [], rams, talks: [scaff], day }).talk, null);
    assert.equal(assessSite({ site, planned, rams, talks: [], day }).talk, null);
  });

  it('renders Give it on the card', async () => {
    const card = assessSite({ site, planned, rams, talks: [scaff], day });
    const html = await ejs.renderFile(path.join(views, 'siteDay.ejs'), {
      title: 't', csrfToken: 'c', busy: [{ ...card, siteManagers: [], links: [] }], quiet: [], date: '2026-12-07', today: '2026-12-07', isToday: true, sites: [site], only: null, sitesOnly: true, linkDays: 7,
    }).catch((err) => err);
    assert.ok(!(html instanceof Error), html.message);
    assert.match(html, new RegExp(`/toolbox-talks/give\\?site=${site.uuid}&talk=${scaff.uuid}&from=site-day`));
  });
});

describe('toolbox talks: access and pages', () => {
  it('guards every route like the site day card', () => {
    for (const layer of routes.stack) assert.ok(layer.route.stack.length >= 2, layer.route.path);
    assert.deepEqual(rbac.routeAccess['/toolbox-talks'], rbac.routeAccess['/site-day']);
    assert.ok(accessGroups.PROJECT_SCOPE_ROUTES.has('/toolbox-talks'));
    assert.ok(modulesForPath('/toolbox-talks/give').includes('health-safety'));
    // The fixed paths come before /:uuid.
    const paths = routes.stack.map((l) => l.route.path);
    assert.ok(paths.indexOf('/toolbox-talks/give') < paths.indexOf('/toolbox-talks/:uuid'));
    assert.ok(paths.indexOf('/toolbox-talks/given') < paths.indexOf('/toolbox-talks/:uuid'));
  });

  const site = { _id: oid(), uuid: '11111111-1111-4111-8111-111111111111', title: 'Site A' };
  const t = talk('Ladders', { summary: 'Short work only', contentHtml: '<p>Check it</p>', keyPoints: ['Three points'] });

  it('renders the library with the starter button for editors only', async () => {
    const render = (canEdit) => ejs.renderFile(path.join(views, 'toolboxTalks.ejs'), { title: 't', csrfToken: 'c', talks: [t], canEdit, sites: [site] });
    assert.match(await render(true), /id="add-starters"/);
    assert.doesNotMatch(await render(false), /add-starters|New talk/);
  });

  it('renders the talk to read out, and the editor with the rich text box', async () => {
    const read = await ejs.renderFile(path.join(views, 'toolboxTalkRead.ejs'), { title: 't', csrfToken: 'c', talk: t, canEdit: true, given: 2, site: site.uuid });
    assert.match(read, /<p>Check it<\/p>/);
    assert.match(read, /Three points/);
    assert.match(read, new RegExp(`/toolbox-talks/give\\?talk=${t.uuid}&amp;site=${site.uuid}`));
    assert.match(read, /class="status-retired/);
    assert.doesNotMatch(read, /class="status-published/);
    const form = await ejs.renderFile(path.join(views, 'toolboxTalkForm.ejs'), { title: 't', csrfToken: 'c', talk: { ...t, months: [12] } });
    assert.match(form, /id="quill-editor"/);
    assert.match(form, /name="contentHtml" id="contentHtml-input"/);
    assert.match(form, /name="months" value="12" checked/);
    assert.match(form, new RegExp(`action="/toolbox-talks/${t.uuid}"`));
  });

  it('renders the give page: suggestions, then planned people ticked', async () => {
    const s = suggestTalks({ talks: [t], text: '', records: [] });
    const data = { site, suggestions: s, noRams: true, people: [{ value: `e:${oid()}`, label: 'Sam', planned: true }, { value: `s:${oid()}`, label: 'Firm', planned: false }] };
    const pick = await ejs.renderFile(path.join(views, 'toolboxTalkGive.ejs'), { title: 't', csrfToken: 'c', sites: [site], sitesOnly: true, data, chosen: null, today: '2026-12-07', from: '' });
    assert.match(pick, /class="choose-talk/);
    assert.match(pick, /Not given here yet/);
    const give = await ejs.renderFile(path.join(views, 'toolboxTalkGive.ejs'), { title: 't', csrfToken: 'c', sites: [site], sitesOnly: true, data, chosen: s[0], today: '2026-12-07', from: 'site-day' });
    assert.match(give, /name="people" value="e:[0-9a-f]+" checked/);
    assert.match(give, /name="people" value="s:[0-9a-f]+" +class/);
    assert.match(give, /name="operativeFirm"/);
    assert.match(give, /name="from" value="site-day"/);
  });

  it('renders the talks given', async () => {
    const html = await ejs.renderFile(path.join(views, 'toolboxTalkGiven.ejs'), {
      title: 't', sites: [site], only: null,
      rows: [{ talkTitle: 'Ladders', talkUuid: t.uuid, talkVersion: 2, date: new Date('2026-12-07T00:00:00Z'), site, givenByName: 'sm1', attendees: [{ name: 'Sam' }, { name: 'Firm', operatives: ['Al', 'Bo'] }] }],
    });
    assert.match(html, /v2/);
    assert.match(html, /Sam; Al, Bo \(Firm\)/);
  });
});
