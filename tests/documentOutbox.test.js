import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import ejs from 'ejs';
import svc from '../mongoose/services/paperless/documentOutboxService.js';
import { MAX_ATTEMPTS } from '../mongoose/services/paperless/documentNotifyService.js';
import hub from '../mongoose/services/emailHubService.js';
import mdb from '../mongoose/services/mongooseDatabaseService.js';
import emailTypeService from '../mongoose/services/emailTypeService.js';
import ctrl from '../mongoose/controllers/emailAdminController.js';
import LogDef from '../mongoose/models/mongoose/PAPERLESS/NotificationLog.js';

/**
 * Document emails are logged in NotificationLog, so the Email outbox never
 * listed them. documentOutboxService turns that log into outbox rows.
 */
const mail = (status, extra = {}) => ({ channel: 'email', status, to: 'a@x.test', error: null, ...extra });
const row = (channels, extra = {}) => ({ paperlessId: 7, kind: 'approval_request_invoice', mode: 'live', status: 'sent', attempts: 1, channels, createdAt: new Date('2026-12-22T13:06:00Z'), ...extra });

// Just enough of Mongo's matching to run the service's own filters
const matches = (doc, q) => Object.entries(q).every(([k, c]) => {
  if (k === '$or') return c.some((x) => matches(doc, x));
  const v = doc[k];
  if (c === null || typeof c !== 'object') return v === c;
  return Object.entries(c).every(([op, x]) => {
    if (op === '$elemMatch') return (v || []).some((e) => matches(e, x));
    if (op === '$in') return x.includes(v);
    if (op === '$lt') return v < x;
    if (op === '$gte') return v >= x;
    throw new Error(`unhandled ${op}`);
  });
});

const samples = [
  ['sent', row([mail('sent')])],
  ['sent', row([mail('sent'), { channel: 'discord', status: 'failed' }], { status: 'failed', attempts: MAX_ATTEMPTS })],
  ['pending', row([mail('failed', { error: 'timeout' })], { status: 'failed', attempts: 2 })],
  ['pending', row([], { status: 'claimed', attempts: 0 })],
  ['failed', row([mail('failed', { error: 'timeout' })], { status: 'failed', attempts: MAX_ATTEMPTS })],
  ['failed', row([mail('skipped', { to: null, error: 'No recipient configured' })])],
];
const hidden = [
  row([mail('shadow')], { mode: 'shadow', status: 'shadow' }),
  row([], { mode: null, status: 'recorded' }),
  row([{ channel: 'discord', status: 'sent' }], { kind: 'new_doc' }),
  row([], { kind: 'new_doc', status: 'claimed' }),
];

const fakeLog = (rows) => ({
  find: (q) => ({ sort: () => ({ limit: () => ({ lean: async () => rows.filter((r) => matches(r, q)) }) }) }),
  countDocuments: async (q) => rows.filter((r) => matches(r, q)).length,
});
const docs = (list) => ({ find: () => ({ select: () => ({ lean: async () => list }) }) });

describe('document emails as outbox rows', () => {
  it('each status filter finds exactly the rows shown with that status', () => {
    for (const [expected, r] of samples) {
      assert.equal(svc.toRow(r).status, expected);
      for (const s of ['sent', 'pending', 'failed']) assert.equal(matches(r, svc.filterFor(s)), s === expected, `${expected} row, ${s} filter`);
      assert.ok(matches(r, svc.filterFor('')));
    }
    assert.equal(svc.filterFor('cancelled'), null);
  });

  it('leaves out shadow, backfilled and Discord-only notices', () => {
    for (const r of hidden) for (const s of ['', 'sent', 'pending', 'failed']) assert.equal(matches(r, svc.filterFor(s)), false);
  });

  it('uses the recorded subject, else the kind and the document name', async () => {
    const out = await svc.list({
      NotificationLog: fakeLog([row([mail('sent', { subject: 'As sent' })]), row([mail('sent')]), row([mail('sent')], { paperlessId: 8 })]),
      OcrDocument: docs([{ paperlessId: 7, title: 'Bill 1' }]),
    });
    assert.deepEqual(out.map((r) => r.subject), ['As sent', 'Invoice approval request: Bill 1', 'Invoice approval request: Document 8']);
    assert.equal(out[0].documentHref, '/paperless/ocr/7/entry');
  });

  it('gives nothing when the Paperless models are missing', async () => {
    assert.deepEqual(await svc.list({}), []);
    assert.deepEqual(await svc.counts({}), {});
  });

  it('the log keeps the subject', () => {
    assert.ok(LogDef.schema.path('channels').schema.path('subject'));
  });
});

describe('the Email hub', () => {
  const now = new Date('2026-12-22T18:00:00Z');
  const figures = (log = {}) => svc.hubFigures({ now, NotificationLog: {
    countDocuments: async () => 1,
    aggregate: async (p) => (p.at(-1).$group._id === null
      ? [{ _id: null, sent30: 8, lastSentAt: now }]
      : [{ _id: 'No recipient configured', count: 1, lastAt: now }]),
    ...log,
  } });
  const queue = { countDocuments: async (q) => (q.$or ? 2 : 3), aggregate: async () => [] };

  it('counts by when the email itself went, not a later Discord retry', async () => {
    const seen = [];
    await figures({ countDocuments: async (q) => { seen.push(q); return 0; } });
    const since = seen.filter((q) => q.channels?.$elemMatch.at).map((q) => q.channels.$elemMatch);
    assert.deepEqual(since.map((m) => [m.channel, m.status, m.at.$gte.toISOString()]), [
      ['email', 'sent', '2026-12-21T18:00:00.000Z'], ['email', 'sent', '2026-12-15T18:00:00.000Z'],
    ]);
  });

  it('adds them to the totals but not to what the buttons act on', async () => {
    const s = await hub.hubStats({ Notification: queue, documents: await figures(), now });
    assert.deepEqual(s.outbox, { pending: 4, sent24h: 4, sent7d: 4, failed: 4, failedOld: 2, failedRecent: 1, failedDocuments: 1 });
    assert.equal(s.byType[svc.TYPE_KEY].sent30, 8);
    assert.equal(s.byType[svc.TYPE_KEY].failed, 1);
    assert.equal(s.topErrors[0].error, 'No recipient configured');
  });

  it('is unchanged without the Paperless models', async () => {
    assert.equal(await svc.hubFigures({}), null);
    assert.equal((await hub.hubStats({ Notification: queue, documents: null, now })).outbox.failed, 3);
  });

  it('shows the row with a link to its own settings, and says the buttons leave it out', async () => {
    const html = await ejs.renderFile(path.resolve('mongoose/views/tailwindcss/settings/email-hub.ejs'), {
      types: [svc.hubType()], counts: { total: 1, enabled: 1 }, staleDays: 7, csrfToken: 't',
      stats: await hub.hubStats({ Notification: queue, documents: await figures(), now }),
      rotation: { enabled: true }, rotationEnvLocked: false,
    });
    assert.match(html, /href="\/settings\/how-things-work\/document-emails"/);
    assert.doesNotMatch(html, /types\?edit=document-emails|types\/document-emails\/preview/);
    assert.match(html, /1 of them is a document email/);
    assert.match(html, /Try again \(1\)/);
  });
});

describe('the outbox page', () => {
  const saved = { INTERNAL: mdb.INTERNAL, PAPERLESS: mdb.PAPERLESS, list: emailTypeService.list };
  afterEach(() => { mdb.INTERNAL = saved.INTERNAL; mdb.PAPERLESS = saved.PAPERLESS; emailTypeService.list = saved.list; });

  const load = async (query) => {
    const queued = [{ uuid: 'q1', to: 'b@x.test', subject: 'Task due', status: 'sent', attempts: 1, maxAttempts: 5, typeKey: 'task-due', createdAt: new Date('2026-12-22T14:00:00Z') }];
    mdb.INTERNAL = { notification: {
      find: (q) => ({ sort: () => ({ limit: () => ({ lean: async () => (q.$or ? [] : queued) }) }) }),
      countDocuments: async () => 0,
      aggregate: async () => [{ _id: 'sent', count: 1 }],
    } };
    mdb.PAPERLESS = { NotificationLog: fakeLog([...samples.map((s) => s[1]), ...hidden]), OcrDocument: docs([]) };
    emailTypeService.list = async () => [{ key: 'cis', label: 'CIS' }];
    let locals;
    await ctrl.getOutbox({ query }, { render: (_v, l) => { locals = l; } }, (e) => { throw e; });
    return locals;
  };

  it('merges both by date and adds up the counts', async () => {
    const l = await load({});
    assert.equal(l.notifications.length, 7);
    assert.equal(l.notifications[0].uuid, 'q1');
    assert.deepEqual(l.statusCounts, { sent: 3, pending: 2, failed: 2 });
    assert.equal(l.failedCount, 0, 'Try again only covers the outbox’s own emails');
  });

  it('filters by type', async () => {
    assert.equal((await load({ type: svc.TYPE_KEY })).notifications.length, 6);
    assert.equal((await load({ type: 'cis' })).notifications.length, 0);
  });

  it('document rows link to the document and have no Resend or Cancel', async () => {
    const l = await load({ type: svc.TYPE_KEY });
    const html = await ejs.renderFile(path.resolve('mongoose/views/tailwindcss/settings/email-outbox.ejs'), { ...l, csrfToken: 't' });
    assert.match(html, /href="\/paperless\/ocr\/7\/entry"/);
    assert.match(html, /22\/12\/2026, 13:06/);
    assert.match(html, /<option value="document-emails" selected>/);
    assert.doesNotMatch(html, /\/resend"|\/cancel"/);
  });
});
