if (!process.env.ENCRYPTION_KEY) process.env.ENCRYPTION_KEY = 'test-key-for-unit-tests-only';
import { describe, it, beforeEach, afterEach, mock } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

import mdb from '../mongoose/services/mongooseDatabaseService.js';
import alertSenders from '../services/alertSenders.js';
import notificationService from '../services/notificationService.js';

/*
 * Discord and webhook delivery for alerts. fetch is mocked: nothing here
 * calls Discord or any webhook.
 */
const ALERT = { title: 'Account locked', text: 'sam was locked', severity: 'warning',
  fields: [{ name: 'IP', value: '203.0.113.9' }], link: 'https://app.example.test/x', count: 1, at: new Date('2026-12-18T10:00:00Z') };

function okResponse(status = 204, body = '', headers = {}) {
  return { ok: status >= 200 && status < 300, status, headers: { get: (k) => headers[k.toLowerCase()] ?? null }, text: async () => body };
}

describe('alertSenders payloads', () => {
  it('builds a Discord embed coloured by severity, mentions off', () => {
    const p = alertSenders.discordPayload(ALERT);
    assert.deepEqual(p.allowed_mentions, { parse: [] });
    assert.equal(p.embeds[0].title, 'Account locked');
    assert.equal(p.embeds[0].color, 0xF59E0B);
    assert.deepEqual(p.embeds[0].fields, [{ name: 'IP', value: '203.0.113.9', inline: true }]);
    assert.equal(p.embeds[0].url, ALERT.link);
    assert.equal(alertSenders.discordPayload({ ...ALERT, severity: 'critical' }).embeds[0].color, 0xDC2626);
    assert.equal(alertSenders.discordPayload({ ...ALERT, severity: 'info' }).embeds[0].color, 0x3B82F6);
  });

  it('shows the repeat count in the title', () => {
    assert.match(alertSenders.discordPayload({ ...ALERT, count: 7 }).embeds[0].title, /×7/);
  });

  it('builds a plain JSON webhook body', () => {
    const b = alertSenders.webhookBody(ALERT);
    assert.deepEqual(Object.keys(b).sort(), ['at', 'count', 'fields', 'link', 'severity', 'text', 'title', 'type'].sort());
  });
});

describe('Discord markdown', () => {
  it('escapes markdown so typed text cannot become a link', () => {
    const p = alertSenders.discordPayload({ ...ALERT, title: '[Reset here](https://evil.test)', fields: [{ name: 'Account', value: '**x**' }] });
    assert.ok(!p.embeds[0].title.includes('[Reset here](https'), p.embeds[0].title);
    assert.equal(p.embeds[0].fields[0].value, '\\*\\*x\\*\\*');
  });
});

describe('alertSenders.post', () => {
  afterEach(() => mock.restoreAll());

  it('signs the body when a secret is given', async () => {
    const f = mock.method(globalThis, 'fetch', async () => okResponse());
    await alertSenders.post('https://hooks.example.test/a', { a: 1 }, { secret: 's3cret' });
    const [, init] = f.mock.calls[0].arguments;
    const expected = 'sha256=' + crypto.createHmac('sha256', 's3cret').update(init.body).digest('hex');
    assert.equal(init.headers['X-HCS-Signature'], expected);
    assert.equal(init.method, 'POST');
  });

  it('throws RetryAfterError on 429 with Discord retry_after', async () => {
    mock.method(globalThis, 'fetch', async () => okResponse(429, JSON.stringify({ retry_after: 2.5 })));
    await assert.rejects(alertSenders.post('https://x.test', {}), (e) => e.name === 'RetryAfterError' && e.retryAfterMs === 2500);
  });

  it('throws on other failures with the status', async () => {
    mock.method(globalThis, 'fetch', async () => okResponse(500, 'boom'));
    await assert.rejects(alertSenders.post('https://x.test', {}), /500/);
  });
});

const { default: encryption } = await import('../services/encryptionService.js');

describe('outbox delivery of discord and webhook rows', () => {
  let rows; let dests;
  beforeEach(() => {
    rows = [];
    dests = [{ uuid: 'd1', name: 'Ops', kind: 'discord', enabled: true, target: encryption.encrypt('https://discord.com/api/webhooks/1/abc'), secret: null }];
    mdb.INTERNAL = {
      notification: {
        find: () => ({ sort: () => ({ limit: async () => rows }) }),
        findOne: () => ({ select: () => ({ lean: async () => null }) }),
        create: async (d) => { const r = { attempts: 0, maxAttempts: 5, status: 'pending', save: async () => {}, ...d }; rows.push(r); return r; },
      },
      alertDestination: {
        findOne: (q) => ({ lean: async () => dests.find((d) => d.uuid === q.uuid) || null }),
      },
    };
  });
  afterEach(() => mock.restoreAll());

  it('enqueueAlert stores the destination id, never the URL', async () => {
    const doc = await notificationService.enqueueAlert({ channel: 'discord', destinationId: 'd1', subject: 'S', payload: { a: 1 }, typeKey: 'alert-test' });
    assert.equal(doc.channel, 'discord');
    assert.equal(doc.to, 'd1');
    assert.equal(doc.text, JSON.stringify({ a: 1 }));
  });

  it('posts to the decrypted URL', async () => {
    const f = mock.method(globalThis, 'fetch', async () => okResponse());
    await notificationService.enqueueAlert({ channel: 'discord', destinationId: 'd1', subject: 'S', payload: { a: 1 } });
    const stats = await notificationService.processOutbox();
    assert.equal(stats.sent, 1);
    assert.equal(f.mock.calls[0].arguments[0], 'https://discord.com/api/webhooks/1/abc');
  });

  it('waits Discord\'s retry_after without using up an attempt', async () => {
    mock.method(globalThis, 'fetch', async () => okResponse(429, JSON.stringify({ retry_after: 30 })));
    await notificationService.enqueueAlert({ channel: 'discord', destinationId: 'd1', subject: 'S', payload: {} });
    const before = Date.now();
    const stats = await notificationService.processOutbox();
    assert.equal(stats.retried, 1);
    assert.equal(rows[0].attempts, 0);
    assert.equal(rows[0].status, 'pending');
    const wait = rows[0].nextAttemptAt - before;
    assert.ok(wait >= 29_000 && wait <= 31_000, `waited ${wait}`);
  });

  it('a deleted or disabled destination fails the row', async () => {
    dests[0].enabled = false;
    await notificationService.enqueueAlert({ channel: 'discord', destinationId: 'd1', subject: 'S', payload: {} });
    rows[0].attempts = 4;
    const stats = await notificationService.processOutbox();
    assert.equal(stats.failed, 1);
    assert.match(rows[0].lastError, /destination/);
  });
});
