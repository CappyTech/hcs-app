import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import mongoose from 'mongoose';
import ejs from 'ejs';
import { RIDDOR_PROMPTS, riddorDeadlines } from '../mongoose/config/riddorPromptsConfig.js';
import { parseQuick, QUICK_KINDS } from '../mongoose/controllers/quickReportController.js';
import { parseUpload, linkProblem, checkTask, saveUpload, closeCheckTaskIfDone, uploadUrl, makeToken, MAX_ROWS } from '../mongoose/services/cardUploadService.js';
import { hashToken } from '../mongoose/services/ramsSignService.js';
import { PUBLIC_PATHS_FOR_TEST } from '../services/authService.js';
import rbac from '../mongoose/config/rolePermissionsConfig.js';
import accessGroups from '../mongoose/config/accessGroupsConfig.js';
import CRUDControllerConfig from '../mongoose/config/CRUDControllerConfig.js';
import { modulesForPath } from '../services/moduleService.js';
import cardRoutes from '../mongoose/routes/cardRoutes.js';
import accidentRoutes from '../mongoose/routes/accidentRoutes.js';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const views = path.join(root, 'mongoose/views/tailwindcss/healthSafety');
const oid = () => new mongoose.Types.ObjectId();
const file = () => ({ buffer: Buffer.from('x') });

describe('quick report: RIDDOR prompts', () => {
  it('each prompt has a key, a label and a known deadline', () => {
    const keys = RIDDOR_PROMPTS.map((p) => p.key);
    assert.equal(new Set(keys).size, keys.length);
    for (const p of RIDDOR_PROMPTS) assert.ok(p.label && ['specified', 'over7', 'public'].includes(p.deadline), p.key);
  });

  it('gives the deadlines for what was ticked, most urgent first', () => {
    assert.deepEqual(riddorDeadlines([]), []);
    const d = riddorDeadlines(['over7', 'fracture', 'over7']);
    assert.equal(d.length, 2);
    assert.match(d[0], /within 10 days/);
    assert.match(d[1], /within 15 days/);
  });
});

describe('quick report: the form', () => {
  const site = { _id: oid(), uuid: '11111111-1111-4111-8111-111111111111' };
  const user = { _id: oid(), employeeId: oid(), username: 'sm1' };
  const now = new Date('2026-12-07T15:00:00Z');
  const opts = { user, sites: [site], now };

  it('a near miss is a kind, a line and a site', () => {
    assert.match(parseQuick({}, opts).error, /Choose what happened/);
    assert.match(parseQuick({ category: 'Near miss' }, opts).error, /in a line/);
    assert.match(parseQuick({ category: 'Near miss', description: 'x' }, opts).error, /Choose the site/);
    assert.match(parseQuick({ category: 'Near miss', description: 'x', site: '22222222-2222-4222-8222-222222222222' }, opts).error, /from the list/);
    const { doc } = parseQuick({ category: 'Near miss', description: '  Branch fell   near chipper ', site: site.uuid, who: 'me', riddor: 'fracture' }, opts);
    assert.equal(doc.description, 'Branch fell near chipper');
    assert.equal(doc.siteId, site._id);
    assert.equal(doc.source, 'quick');
    assert.equal(doc.occurredAt, now);
    assert.equal(doc.employeeId, undefined, 'nobody hurt in a near miss');
    assert.equal(doc.riddorPrompts, undefined, 'RIDDOR only for an injury');
    assert.ok(parseQuick({ category: 'Near miss', description: 'x', location: 'Yard' }, opts).doc);
  });

  it('takes a time earlier today, not later', () => {
    const { doc } = parseQuick({ category: 'Near miss', description: 'x', site: site.uuid, time: '09:30' }, opts);
    assert.equal(doc.occurredAt.toISOString(), '2026-12-07T09:30:00.000Z');
    assert.match(parseQuick({ category: 'Near miss', description: 'x', site: site.uuid, time: '18:00' }, opts).error, /later than now/);
    assert.match(parseQuick({ category: 'Near miss', description: 'x', site: site.uuid, time: '9am' }, opts).error, /not a valid time/);
    for (const time of ['24:00', '12:60', '05:75']) {
      assert.match(parseQuick({ category: 'Near miss', description: 'x', site: site.uuid, time }, opts).error, /not a valid time/, time);
    }
  });

  it('an injury asks who was hurt and keeps only known RIDDOR prompts', () => {
    const base = { category: 'Injury', description: 'Cut hand', site: site.uuid };
    assert.match(parseQuick(base, opts).error, /who was hurt/);
    assert.match(parseQuick({ ...base, who: 'other' }, opts).error, /name of the person/);
    const me = parseQuick({ ...base, who: 'me', riddor: ['fracture', 'made-up', 'fracture'], injuryDetails: 'Left palm' }, opts).doc;
    assert.equal(me.employeeId, user.employeeId);
    assert.deepEqual(me.riddorPrompts, ['fracture']);
    assert.equal(me.injuryDetails, 'Left palm');
    const other = parseQuick({ ...base, who: 'other', personName: 'A Visitor' }, opts).doc;
    assert.equal(other.personName, 'A Visitor');
    assert.equal(other.riddorPrompts, undefined);
  });

  it('only offers the quick kinds', () => {
    assert.deepEqual(QUICK_KINDS, ['Near miss', 'Injury', 'Property damage', 'Dangerous occurrence']);
    assert.match(parseQuick({ category: 'Ill health', description: 'x', site: site.uuid }, opts).error, /Choose what happened/);
  });
});

describe('card uploads: the form and the link', () => {
  const now = new Date('2026-12-07T12:00:00Z');

  it('reads each filled row, needing a name, a card and a photo', () => {
    const empty = { operativeName: Array(MAX_ROWS).fill(''), type: Array(MAX_ROWS).fill(''), cardNumber: Array(MAX_ROWS).fill(''), expiry: Array(MAX_ROWS).fill('') };
    assert.match(parseUpload(empty, {}, now).error, /at least one card/);
    const row = (i, v) => { const b = structuredClone(empty); for (const [k, x] of Object.entries(v)) b[k][i] = x; return b; };
    assert.match(parseUpload(row(0, { cardNumber: '123' }), {}, now).error, /Card 1: give the operative's name/);
    assert.match(parseUpload(row(0, { operativeName: 'Al' }), {}, now).error, /Al: choose what card/);
    assert.match(parseUpload(row(0, { operativeName: 'Al', type: 'CSCS card' }), {}, now).error, /Al: add a photo/);
    assert.match(parseUpload(row(0, { operativeName: 'Al', type: 'CSCS card', expiry: '2026-12-01' }), { photo0: [file()] }, now).error, /run out/);
    assert.match(parseUpload(row(0, { operativeName: 'Al', type: 'CSCS card', expiry: '2026-13-01' }), { photo0: [file()] }, now).error, /not a valid date/);
    const b = row(2, { operativeName: ' Al  Smith ', type: 'CSCS card', cardNumber: '123', expiry: '2028-01-31' });
    const { cards } = parseUpload(b, { photo2: [file()] }, now);
    assert.deepEqual(cards, [{ index: 2, personName: 'Al Smith', type: 'CSCS card', cardNumber: '123', expiryDate: new Date('2028-01-31T00:00:00Z') }]);
  });

  it('a link is good until used, cancelled or out of date', () => {
    const live = { expiresAt: new Date(now.getTime() + 1000), usedAt: null, cancelledAt: null };
    assert.equal(linkProblem(live, now), null);
    assert.match(linkProblem(null, now), /not valid/);
    assert.match(linkProblem({ ...live, usedAt: now }, now), /uploaded already/);
    assert.match(linkProblem({ ...live, cancelledAt: now }, now), /run out/);
    assert.match(linkProblem({ ...live, expiresAt: now }, now), /run out/);
  });

  it('makes a 7-day token whose hash is stored, and the link to send', () => {
    const t = makeToken(now);
    assert.equal(t.hash, hashToken(t.token));
    assert.equal(t.expires.getTime() - now.getTime(), 7 * 86400000);
    assert.equal(uploadUrl('https://x.test/', 'abc'), 'https://x.test/upload-cards?t=abc');
  });

  it('the check task goes to whoever made the link and Health & Safety', () => {
    const maker = oid();
    const hs = oid();
    const task = checkTask({ uuid: 'l1', firmName: 'Firm Ltd', createdBy: maker }, 2, [hs, maker]);
    assert.equal(task.systemKey, 'card-upload:l1');
    assert.match(task.title, /Check 2 cards uploaded by Firm Ltd/);
    assert.deepEqual(task.userIds, [String(maker), String(hs)]);
  });

  it('saves nothing when the link was spent meanwhile', async () => {
    let saved = 0;
    const db = { INTERNAL: {
      cardUploadLink: { findOneAndUpdate: () => ({ lean: async () => null }) },
      trainingRecord: function T() { this.save = async () => { saved += 1; }; },
    } };
    const n = await saveUpload({ _id: oid() }, [{ index: 0, personName: 'Al', type: 'CSCS card' }], new Map(), db, now);
    assert.equal(n, null);
    assert.equal(saved, 0);
  });

  it('saves each card as an unchecked training record of the firm', async () => {
    const docs = [];
    const sub = oid();
    const link = { _id: oid(), uuid: 'l1', subcontractorId: sub, firmName: 'Firm Ltd', createdBy: null };
    const db = { INTERNAL: {
      cardUploadLink: { findOneAndUpdate: () => ({ lean: async () => link }) },
      trainingRecord: function T(d) { docs.push(d); this.save = async () => {}; },
      user: { find: () => ({ select: () => ({ lean: async () => [] }) }) },
    } };
    const photo = { data: Buffer.from('j'), mime: 'image/jpeg' };
    const n = await saveUpload(link, [{ index: 0, personName: 'Al', type: 'CSCS card', cardNumber: '1', expiryDate: null }], new Map([[0, photo]]), db, now);
    assert.equal(n, 1);
    assert.equal(docs[0].subcontractorId, sub);
    assert.equal(docs[0].personName, 'Al');
    assert.equal(docs[0].checkedDate, null);
    assert.equal(docs[0].hasPhoto, true);
    assert.equal(docs[0].uploadLinkId, link._id);
  });

  /** A fake database: `left` cards still unchecked on the link; records the task update. */
  const closeDb = (left, link = { uuid: 'l1' }) => {
    const calls = { count: null, update: null };
    const db = { INTERNAL: {
      trainingRecord: { countDocuments: async (q) => { calls.count = q; return left; } },
      cardUploadLink: { findOne: () => ({ select: () => ({ lean: async () => link }) }) },
      task: { updateMany: async (q, u) => { calls.update = { q, u }; return { modifiedCount: 3 }; } },
    } };
    return { db, calls };
  };

  it('closes the check task for everyone once the last card is checked or removed', async () => {
    const linkId = oid();
    const { db, calls } = closeDb(0);
    assert.equal(await closeCheckTaskIfDone(linkId, db, now), 3);
    assert.deepEqual(calls.count, { uploadLinkId: linkId, checkedDate: null });
    assert.deepEqual(calls.update.q, { source: 'system', systemKey: 'card-upload:l1', completed: false });
    assert.equal(calls.update.u.$set.completed, true);
    assert.equal(calls.update.u.$set.autoResolved, true);
    assert.equal(calls.update.u.$set.completedAt, now);
  });

  it('leaves the task open while cards from the link are still waiting', async () => {
    const { db, calls } = closeDb(2);
    assert.equal(await closeCheckTaskIfDone(oid(), db, now), 0);
    assert.equal(calls.update, null);
    assert.equal(await closeCheckTaskIfDone(null, db, now), 0, 'a hand-added card has no link');
    const gone = closeDb(0, null);
    assert.equal(await closeCheckTaskIfDone(oid(), gone.db, now), 0);
    assert.equal(gone.calls.update, null);
  });
});

describe('quick reports and cards: access', () => {
  it('guards the card pages like the site day card; the upload page is public and rate limited', () => {
    for (const layer of cardRoutes.stack) assert.ok(layer.route.stack.length >= 2, layer.route.path);
    assert.deepEqual(rbac.routeAccess['/cards'], rbac.routeAccess['/site-day']);
    assert.ok(accessGroups.PROJECT_SCOPE_ROUTES.has('/cards'));
    assert.ok(modulesForPath('/cards/check').includes('health-safety'));
    assert.ok(PUBLIC_PATHS_FOR_TEST.has('/upload-cards'));
    const post = cardRoutes.stack.find((l) => l.route.path === '/upload-cards' && l.route.methods.post);
    assert.equal(post.route.stack.length, 4, 'limiter, multer, CSRF, handler');
  });

  it('the quick report is for anyone who can report, with CSRF after multer', () => {
    const post = accidentRoutes.stack.find((l) => l.route.path === '/accident-report/quick' && l.route.methods.post);
    assert.equal(post.route.stack.length, 4, 'reporter guard, multer, CSRF, handler');
    const photo = accidentRoutes.stack.find((l) => l.route.path === '/accidents/:uuid/photo');
    assert.ok(photo, 'photo route for the book');
    const paths = accidentRoutes.stack.map((l) => l.route.path);
    assert.ok(paths.indexOf('/accidents/:uuid/photo') < paths.indexOf('/accidents/:uuid'));
  });

  it('keeps photos out of the generic forms', () => {
    assert.ok(CRUDControllerConfig.trainingRecord.hideFields.includes('photo'));
    assert.ok(CRUDControllerConfig.accidentReport.hideFields.includes('photo'));
  });
});

describe('quick reports and cards: pages', () => {
  const site = { _id: oid(), uuid: '11111111-1111-4111-8111-111111111111', title: 'Site A' };
  const base = { title: 't', csrfToken: 'c' };

  it('the quick report asks the RIDDOR prompts only for an injury', async () => {
    const render = (kind) => ejs.renderFile(path.join(views, 'quickReport.ejs'), {
      ...base, sites: [site], site: site.uuid, kind, kinds: QUICK_KINDS, riddor: RIDDOR_PROMPTS, photoMb: 12, from: 'site-day',
    });
    const near = await render('Near miss');
    assert.match(near, /enctype="multipart\/form-data"/);
    assert.match(near, /name="category" value="Near miss"/);
    assert.match(near, new RegExp(`value="${site.uuid}" selected`));
    assert.match(near, /name="from" value="site-day"/);
    assert.doesNotMatch(near, /id="riddor"/);
    const injury = await render('Injury');
    assert.match(injury, /id="riddor"/);
    assert.match(injury, /name="riddor" value="fracture"/);
    assert.match(injury, /call 999/);
  });

  it('the entry shows what was ticked, the deadline and the photo', async () => {
    const html = await ejs.renderFile(path.join(views, 'accidentEntry.ejs'), {
      ...base, statuses: ['Open'], subName: '',
      entry: { uuid: 'u1', occurredAt: new Date(), category: 'Injury', description: 'Cut', personName: 'P', status: 'Open', riddorReportable: null, createdAt: new Date(), source: 'quick', hasPhoto: true },
      riddorTicked: ['A broken bone'], riddorDeadlines: riddorDeadlines(['fracture']),
    });
    assert.match(html, /id="riddor-prompts"/);
    assert.match(html, /within 10 days/);
    assert.match(html, /src="\/accidents\/u1\/photo"/);
    assert.match(html, /quick report/);
  });

  it('the link page shows a new link once with its QR code', async () => {
    const html = await ejs.renderFile(path.join(views, 'cardLinks.ejs'), {
      ...base, firms: [{ value: `s:${oid()}`, label: 'Firm Ltd', siteIds: [] }], sites: [site], sitesOnly: true, firm: '', linkDays: 7,
      shown: { firmName: 'Firm Ltd', url: 'https://x.test/upload-cards?t=abc', qr: 'data:image/png;base64,AA' },
      links: [{ uuid: 'l1', firmName: 'Firm Ltd', createdAt: new Date(), expiresAt: new Date(Date.now() + 86400000), usedAt: null, cancelledAt: null, problem: null }],
    });
    assert.match(html, /id="new-link"/);
    assert.match(html, /upload-cards\?t=abc/);
    assert.match(html, /action="\/cards\/links\/l1\/cancel"/);
  });

  it('the firm page has a photo per row, and the check page Checked and Not right', async () => {
    const up = await ejs.renderFile(path.join(views, 'cardUpload.ejs'), {
      ...base, token: 'tok', firmName: 'Firm Ltd', siteTitle: 'Site A', expiresAt: new Date(), rows: MAX_ROWS, types: ['CSCS card'], photoMb: 8,
    });
    assert.match(up, /name="t" value="tok"/);
    assert.match(up, /name="photo0"/);
    assert.match(up, new RegExp(`name="photo${MAX_ROWS - 1}"`));
    const check = await ejs.renderFile(path.join(views, 'cardCheck.ejs'), {
      ...base, types: ['CSCS card'], rows: [{ uuid: 'r1', personName: 'Al', type: 'CSCS card', hasPhoto: true, firmName: 'Firm Ltd', expiryDate: new Date('2028-01-31T00:00:00Z') }],
    });
    assert.match(check, /src="\/cards\/photo\/r1"/);
    assert.match(check, /action="\/cards\/r1\/checked"/);
    assert.match(check, /action="\/cards\/r1\/remove"/);
    assert.match(check, /value="2028-01-31"/);
  });
});
