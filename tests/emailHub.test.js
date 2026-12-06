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
    assert.equal(seen.length, 4);
    assert.deepEqual(r.outbox, { pending: 2, sent24h: 2, sent7d: 2, failed: 2 });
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
    assert.match(html, /href="\/admin\/emails\/outbox\?status=failed&amp;type=cis"/);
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
