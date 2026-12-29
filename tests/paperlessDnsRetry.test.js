import { describe, it, before, after, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns';
import http from 'node:http';
import paperless, { DNS_RETRY_DELAYS_MS } from '../mongoose/services/paperless/paperlessClient.js';

/**
 * A DNS lookup that got no answer (EAI_AGAIN) failed the whole Paperless job
 * and raised an alert, though the next run was fine. These use a real server
 * and make the lookup itself fail, so the retry has to complete a request.
 */
describe('paperlessClient DNS retry', () => {
  const realLookup = dns.lookup;
  const realDelays = [...DNS_RETRY_DELAYS_MS];
  const ENV = ['PAPERLESS_TOKEN', 'PAPERLESS_BASE_URL', 'PAPERLESS_SSH_TUNNEL_ENABLED', 'PAPERLESS_URL', 'NO_PORT'];
  const savedEnv = Object.fromEntries(ENV.map((k) => [k, process.env[k]]));
  let server;
  let received;
  let lookups;
  let failures;
  let code;

  before(async () => {
    server = http.createServer((req, res) => {
      let body = '';
      req.on('data', (c) => { body += c; });
      req.on('end', () => {
        received.push({ method: req.method, url: req.url, auth: req.headers.authorization, body });
        // No keep-alive: a reused connection would skip the lookup
        res.writeHead(200, { 'content-type': 'application/json', connection: 'close' });
        res.end(JSON.stringify({ count: 1, next: null, results: [{ id: 42 }] }));
      });
    });
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    for (const k of ENV) delete process.env[k];
    process.env.PAPERLESS_TOKEN = 'test-token';
    process.env.PAPERLESS_BASE_URL = `http://paperless.test:${server.address().port}/api`;
    DNS_RETRY_DELAYS_MS.fill(1);
    dns.lookup = (host, options, cb) => {
      lookups += 1;
      if (lookups <= failures) {
        return process.nextTick(cb, Object.assign(new Error(`getaddrinfo ${code} ${host}`), { code, hostname: host }));
      }
      return options.all
        ? process.nextTick(cb, null, [{ address: '127.0.0.1', family: 4 }])
        : process.nextTick(cb, null, '127.0.0.1', 4);
    };
  });

  after(async () => {
    dns.lookup = realLookup;
    realDelays.forEach((d, i) => { DNS_RETRY_DELAYS_MS[i] = d; });
    for (const k of ENV) { if (savedEnv[k] === undefined) delete process.env[k]; else process.env[k] = savedEnv[k]; }
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
  });

  beforeEach(() => { received = []; lookups = 0; failures = 0; code = 'EAI_AGAIN'; });

  const list = () => paperless.makeClient().listDocuments({ page: 2, pageSize: 5 });

  it('gets through when the last retry succeeds', async () => {
    failures = 3;
    assert.equal((await list()).count, 1);
    assert.equal(lookups, 4);
    assert.equal(received.length, 1, 'only the request that got an address was sent');
    assert.match(received[0].url, /^\/api\/documents\/\?.*page=2/);
    assert.equal(received[0].auth, 'Token test-token');
  });

  it('gives up with the original error when the lookup keeps failing', async () => {
    failures = 99;
    await assert.rejects(list(), /EAI_AGAIN/);
    assert.equal(lookups, 4);
    assert.equal(received.length, 0);
  });

  it('does not retry an address that does not exist', async () => {
    failures = 99;
    code = 'ENOTFOUND';
    await assert.rejects(list(), /ENOTFOUND/);
    assert.equal(lookups, 1);
  });

  it('sends a write once, with its body intact', async () => {
    failures = 2;
    await paperless.makeClient().updateCorrespondent(7, { name: 'New "name"' });
    const writes = received.filter((r) => r.method !== 'GET');
    assert.equal(writes.length, 1);
    assert.deepEqual(JSON.parse(writes[0].body), { name: 'New "name"' });
  });
});
