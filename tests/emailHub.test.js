import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import ejs from 'ejs';
import hub from '../mongoose/services/emailHubService.js';

/**
 * /admin/emails listed types and a rotation setting but said nothing about
 * delivery: emails that gave up only showed on the jobs page. The hub now
 * shows delivery, why emails failed, and per-type sends, failures and
 * opt-outs; the outbox filters by status and type.
 */

describe('errorGroup', () => {
  it('groups the same failure for different recipients', () => {
    const a = hub.errorGroup('550 5.1.1 <a.person@example.com>: Recipient address rejected');
    const b = hub.errorGroup('550 5.1.1 <someone.else@example.org>: Recipient address rejected');
    assert.equal(a, b);
    assert.doesNotMatch(a, /@/);
    assert.equal(hub.errorGroup('Invalid login: 535 for x@y.com'), 'Invalid login: 535 for <address>');
    assert.equal(hub.errorGroup(null), 'Unknown error');
  });

  it('hides every address and display name, whatever its form', () => {
    const cases = [
      '550 Recipient üñî@bücher.test does not exist',
      'rejected user@localhost',
      'GET https://x.test/u?to=bob%40example.test failed',
      'bad "bob smith"@example.test',
      'bad bob@[192.168.1.1]',
      "bad o'brien@x.test",
      'bad bob#x@x.test',
      'bad "Bob Smith" <bob@x.test>',
    ];
    for (const m of cases) {
      const g = hub.errorGroup(m);
      assert.doesNotMatch(g, /@|%40|bob|brien|smith|üñî/i, g);
      assert.match(g, /<address>/, g);
    }
  });
});

describe('summarise', () => {
  const out = hub.summarise(
    { pending: 1, sent24h: 2, sent7d: 9, failed: 18 },
    [{ _id: 'cis', sent30: 4, lastSentAt: new Date('2026-12-01') }],
    [
      { _id: { type: 'cis', error: 'Connection timeout' }, count: 10, lastAt: new Date('2026-12-02') },
      { _id: { type: 'hr', error: 'Connection timeout' }, count: 5, lastAt: new Date('2026-12-03') },
      { _id: { type: 'hr', error: '550 <a@b.com> rejected' }, count: 2 },
      { _id: { type: null, error: '550 <c@d.com> rejected' }, count: 1 },
    ],
    [{ _id: 'cis', count: 3 }],
  );

  it('adds up per type', () => {
    assert.deepEqual(out.byType.cis, { sent30: 4, lastSentAt: new Date('2026-12-01'), failed: 10, optedOut: 3 });
    assert.equal(out.byType.hr.failed, 7);
    assert.equal(out.byType.other.failed, 1);
  });

  it('ranks the reasons emails gave up', () => {
    assert.deepEqual(out.topErrors.map((e) => [e.error, e.count, e.types]), [
      ['Connection timeout', 15, ['cis', 'hr']],
      ['550 <address> rejected', 3, ['hr']],
    ]);
    assert.deepEqual(out.topErrors[0].lastAt, new Date('2026-12-03'));
  });
});

describe('hubStats', () => {
  it('runs its counts and groupings against the models', async () => {
    const seen = [];
    const Notification = {
      countDocuments: async (q) => { seen.push(q); return 2; },
      aggregate: async (p) => (p[0].$match.status === 'sent'
        ? [{ _id: 'cis', sent30: 2, lastSentAt: new Date() }]
        : [{ _id: { type: 'cis', error: 'x' }, count: 2 }]),
    };
    const EmailPreference = { aggregate: async (p) => { assert.deepEqual(p[0], { $match: { subscribed: false } }); return [{ _id: 'cis', count: 1 }]; } };
    const r = await hub.hubStats({ Notification, EmailPreference, now: new Date('2026-12-06T12:00:00Z') });
    assert.equal(seen.length, 5);
    assert.deepEqual(r.outbox, { pending: 2, sent24h: 2, sent7d: 2, failed: 2, failedOld: 2, failedRecent: 0, failedDocuments: 0 });
    assert.equal(r.byType.cis.optedOut, 1);
    assert.equal(r.byType.cis.failed, 2);
  });
});

describe('views', () => {
  const types = [
    { key: 'cis', label: 'CIS return reminders', senderType: 'system', subscribable: true, enabled: true },
    { key: 'security', label: 'Security alerts', senderType: 'system', subscribable: false, enabled: true },
    { key: 'fleet', label: 'Fleet', senderType: 'system', subscribable: true, enabled: false },
  ];

  it('hub shows delivery, failure reasons and per-type figures', async () => {
    const stats = hub.summarise(
      { pending: 0, sent24h: 6, sent7d: 20, failed: 18 },
      [{ _id: 'cis', sent30: 4, lastSentAt: new Date() }],
      [{ _id: { type: 'cis', error: 'Connection timeout' }, count: 18 }],
      [{ _id: 'cis', count: 3 }],
    );
    const html = await ejs.renderFile(path.resolve('mongoose/views/tailwindcss/settings/email-hub.ejs'), {
      types, counts: { total: 3, enabled: 2 }, stats, ago: () => '2 h ago',
      rotation: { enabled: true, lastRunAt: new Date(), lastResult: { rotated: 4 } }, rotationEnvLocked: false, csrfToken: 't',
    });
    assert.match(html, /18 emails ran out of retries/);
    assert.match(html, /Connection timeout/);
    assert.match(html, /href="\/settings\/how-things-work\/emails\/outbox\?status=failed&amp;type=cis"/);
    assert.match(html, /action="\/admin\/emails\/rotate-now"\s+data-confirm=/);
    assert.doesNotMatch(html, /onsubmit=/);
    assert.match(html, /cannot be turned off/);
  });

  it('hub renders with no stats passed', async () => {
    const html = await ejs.renderFile(path.resolve('mongoose/views/tailwindcss/settings/email-hub.ejs'), {
      types, counts: { total: 3, enabled: 2 }, rotation: { enabled: false }, rotationEnvLocked: false,
    });
    assert.doesNotMatch(html, /ran out of retries/);
  });

  it('outbox shows status chips and keeps the type filter', async () => {
    const html = await ejs.renderFile(path.resolve('mongoose/views/tailwindcss/settings/email-outbox.ejs'), {
      notifications: [], failedCount: 18, status: 'failed', type: 'cis', statusCounts: { sent: 20, failed: 18 }, types, csrfToken: 't',
    });
    assert.match(html, /Nothing matches these filters/);
    assert.match(html, /href="\/admin\/emails\/outbox\?status=sent&amp;type=cis"/);
    assert.match(html, /<option value="cis" selected>/);
    assert.match(html, /aria-current=page/);
  });

  it('types page asks before deleting, without an inline handler', async () => {
    const fs = await import('node:fs');
    const src = fs.readFileSync(path.resolve('mongoose/views/tailwindcss/settings/email-types.ejs'), 'utf8');
    assert.doesNotMatch(src, /onsubmit=/);
    assert.match(src, /\/delete" data-confirm=/);
  });
});

describe('old failures (stale reminders)', () => {
  const now = new Date('2026-12-06T12:00:00Z');

  it('splits failed emails at the cut-off', () => {
    const cutoff = hub.staleCutoff(now);
    assert.equal(hub.STALE_DAYS, 7);
    assert.deepEqual(hub.failedFilter('old', now), { status: 'failed', $or: [{ updatedAt: { $lt: cutoff } }, { updatedAt: { $exists: false } }, { updatedAt: null }] });
    assert.deepEqual(hub.failedFilter('recent', now), { status: 'failed', updatedAt: { $gte: cutoff } });
  });

  it('gives the age of an old failed email only', () => {
    assert.equal(hub.staleAge({ status: 'failed', updatedAt: new Date('2026-09-07T12:00:00Z') }, now), 90);
    assert.equal(hub.staleAge({ status: 'failed', updatedAt: new Date('2026-12-04T12:00:00Z') }, now), null);
    assert.equal(hub.staleAge({ status: 'sent', updatedAt: new Date('2026-01-01') }, now), null);
    // Cancelled by Cancel old ones: still old, so Resend still asks first.
    assert.equal(hub.staleAge({ status: 'cancelled', updatedAt: new Date('2026-09-07T12:00:00Z') }, now), 90);
    assert.equal(hub.staleAge({ status: 'failed', createdAt: new Date('2026-09-07T12:00:00Z') }, now), 90);
  });

  const types = [{ key: 'cis', label: 'CIS return reminders', senderType: 'system', subscribable: true, enabled: true }];
  const render = (outbox) => ejs.renderFile(path.resolve('mongoose/views/tailwindcss/settings/email-hub.ejs'), {
    types, counts: { total: 1, enabled: 1 }, staleDays: 7, csrfToken: 't',
    stats: hub.summarise(outbox, [], [{ _id: { type: 'cis', error: 'timeout' }, count: outbox.failed }]),
    rotation: { enabled: true }, rotationEnvLocked: false,
  });

  it('hub offers only Cancel old ones when every failure is old', async () => {
    const html = await render({ pending: 0, sent24h: 0, sent7d: 0, failed: 18, failedOld: 18, failedRecent: 0 });
    assert.doesNotMatch(html, /retry-failed/);
    assert.match(html, /action="\/admin\/emails\/outbox\/cancel-old-failed"/);
    assert.match(html, /Cancel old ones \(18\)/);
    assert.match(html, /18 older than 7 days/);
    assert.match(html, /name="back" value="hub"/);
  });

  it('hub offers both when some are recent', async () => {
    const html = await render({ pending: 0, sent24h: 0, sent7d: 0, failed: 5, failedOld: 3, failedRecent: 2 });
    assert.match(html, /Try again \(2\)/);
    assert.match(html, /Cancel old ones \(3\)/);
  });

  it('outbox warns before resending an old failed email', async () => {
    const n = (uuid, updatedAt) => ({ uuid, to: 'x', subject: 's', status: 'failed', attempts: 5, maxAttempts: 5, updatedAt });
    const html = await ejs.renderFile(path.resolve('mongoose/views/tailwindcss/settings/email-outbox.ejs'), {
      notifications: [n('old-one', new Date('2026-09-07T12:00:00Z')), n('new-one', new Date('2026-12-05T12:00:00Z'))],
      failedCount: 2, failedOld: 1, staleDays: 7, staleAge: (x) => hub.staleAge(x, now),
      status: 'failed', type: '', statusCounts: { failed: 2 }, types, csrfToken: 't',
    });
    assert.match(html, /old-one\/resend"\s+data-confirm="This email gave up 90 days ago/);
    assert.doesNotMatch(html, /new-one\/resend"\s+data-confirm/);
    assert.match(html, /Try again \(1\)/);
    assert.match(html, /Cancel old ones \(1\)/);
  });
});

describe('retry and cancel routes', async () => {
  const mdb = (await import('../mongoose/services/mongooseDatabaseService.js')).default;
  const ctrl = (await import('../mongoose/controllers/emailAdminController.js')).default;
  const call = async (fn, body = {}) => {
    const flashes = [];
    let to = null;
    await fn({ body, flash: (k, m) => flashes.push([k, m]) }, { redirect: (u) => { to = u; } });
    return { flashes, to };
  };

  it('Try again re-queues recent failures only, and says how many old ones it left', async () => {
    const calls = [];
    mdb.INTERNAL = { notification: {
      updateMany: async (q, u) => { calls.push([q, u]); return { modifiedCount: 2 }; },
      countDocuments: async (q) => { calls.push([q]); return 16; },
    } };
    const { flashes, to } = await call(ctrl.postRetryAllFailed, { back: 'hub' });
    assert.ok(calls[0][0].updatedAt.$gte instanceof Date, 'retries recent only');
    assert.equal(calls[0][1].status, 'pending');
    assert.ok(calls[1][0].$or[0].updatedAt.$lt instanceof Date);
    assert.match(flashes[0][1], /Trying 2 emails again\. 16 older than 7 days were left alone\./);
    assert.equal(to, '/admin/emails');
  });

  it('Cancel old ones cancels failures past the cut-off', async () => {
    let seen;
    mdb.INTERNAL = { notification: { updateMany: async (q, u, o) => { seen = [q, u, o]; return { modifiedCount: 18 }; } } };
    const { flashes, to } = await call(ctrl.postCancelOldFailed);
    assert.ok(seen[0].$or[0].updatedAt.$lt instanceof Date);
    assert.equal(seen[0].status, 'failed');
    assert.deepEqual(seen[1], { status: 'cancelled' });
    assert.deepEqual(seen[2], { timestamps: false }, 'keeps when it gave up, so Resend still knows it is old');
    assert.match(flashes[0][1], /Cancelled 18 old emails/);
    assert.equal(to, '/admin/emails/outbox');
  });
});
