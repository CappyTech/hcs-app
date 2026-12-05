import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

if (!process.env.ENCRYPTION_KEY) process.env.ENCRYPTION_KEY = 'test-key-for-unit-tests-only';

const svc = await import('../services/staffologyApiLogService.js');

describe('Staffology API log', () => {
  it('logs a successful GET by path and body shape only', async () => {
    const rows = [];
    svc.setModel({ create: async (d) => rows.push(d) });
    const http = { get: async () => ({ status: 200, data: [{ name: 'secret-person' }] }) };
    await svc.loggedGet(http, `${svc.STAFFOLOGY_BASE}/employers`, { params: { ordinal: 2 }, auth: { password: 'k-secret' } });
    await new Promise((r) => setImmediate(r));
    assert.equal(rows.length, 1);
    assert.equal(rows[0].direction, 'response');
    assert.equal(rows[0].url, '/employers?ordinal=2');
    assert.deepEqual(rows[0].responseBody, { redacted: true, kind: 'array', itemCount: 1 });
    assert.doesNotMatch(JSON.stringify(rows), /secret-person|k-secret/);
  });

  it('logs a failed GET and rethrows it unchanged', async () => {
    const rows = [];
    svc.setModel({ create: async (d) => rows.push(d) });
    const err = Object.assign(new Error('Unauthorized'), { response: { status: 401 } });
    await assert.rejects(svc.loggedGet({ get: async () => { throw err; } }, `${svc.STAFFOLOGY_BASE}/employers`), (e) => e === err);
    await new Promise((r) => setImmediate(r));
    assert.equal(rows[0].direction, 'error');
    assert.equal(rows[0].status, 401);
  });

  it('a failing log write never breaks the call', async () => {
    svc.setModel({ create: async () => { throw new Error('db down'); } });
    const res = await svc.loggedGet({ get: async () => ({ status: 200, data: {} }) }, '/x');
    assert.equal(res.status, 200);
  });

  it('maps hcs-sync rows into the page shape', () => {
    const at = new Date('2026-12-01T10:00:00Z');
    const row = svc.fromSyncRow({ at, method: 'GET', path: '/employers/e/employees', query: 'pageNum=0', status: 429, ok: false, durationMs: 12, attempt: 1, retrying: true, error: 'busy', runId: 'r1', requestedBy: 'cron' });
    assert.equal(row.origin, 'hcs-sync');
    assert.equal(row.direction, 'error');
    assert.equal(row.url, '/employers/e/employees?pageNum=0');
    assert.equal(row.createdAt, at);
    assert.deepEqual(row.details, { runId: 'r1', trigger: 'cron', attempt: 1, retrying: true });
  });

  it('summarises bytes, objects and nothing', () => {
    assert.equal(svc.summarize(null), null);
    assert.deepEqual(svc.summarize(Buffer.from('%PDF-1')), { redacted: true, kind: 'bytes', length: 6 });
    assert.equal(svc.summarize({ a: 1, b: 2 }).keyCount, 2);
  });
});
