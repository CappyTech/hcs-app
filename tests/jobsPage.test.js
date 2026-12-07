import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import ejs from 'ejs';
import page from '../mongoose/services/jobsPageService.js';
import { JOB_GROUPS, placeJob } from '../mongoose/config/jobGroupsConfig.js';

/**
 * /admin/jobs was one long list of cards with raw JSON results. It is now
 * sectioned, titled in plain English, with failed jobs first and results as
 * labelled figures.
 */

const registered = [...fs.readFileSync(path.resolve('mongoose/services/jobRegistry.js'), 'utf8')
  .matchAll(/scheduler\.register\('([^']+)'/g)].map((m) => m[1]);

describe('job sections', () => {
  it('finds the registered jobs', () => assert.ok(registered.length > 30));

  it('gives every registered job a section and a title', () => {
    for (const name of registered) {
      assert.notEqual(placeJob(name).group.id, 'other', `${name} is not in jobGroupsConfig.js`);
    }
  });

  it('lists no job that is not registered, and none twice', () => {
    const listed = JOB_GROUPS.flatMap((g) => Object.keys(g.jobs));
    assert.equal(new Set(listed).size, listed.length);
    for (const name of listed) assert.ok(registered.includes(name), `${name} is not registered`);
  });
});

describe('formatting', () => {
  it('intervals', () => {
    assert.equal(page.formatInterval(null), 'Manual only');
    assert.equal(page.formatInterval(5 * 60_000), 'Every 5 min');
    assert.equal(page.formatInterval(6 * 3600_000), 'Every 6 h');
    assert.equal(page.formatInterval(24 * 3600_000), 'Daily');
    assert.equal(page.formatInterval(168 * 3600_000), 'Weekly');
    assert.equal(page.formatInterval(48 * 3600_000), 'Every 2 days');
  });

  it('durations', () => {
    assert.equal(page.formatDuration(null), null);
    assert.equal(page.formatDuration(2), '2 ms');
    assert.equal(page.formatDuration(1234), '1.2 s');
    assert.equal(page.formatDuration(11960), '12 s');
    assert.equal(page.formatDuration(125_000), '2 min 5 s');
  });

  it('relative times', () => {
    const now = new Date('2026-12-06T12:00:00Z');
    assert.equal(page.formatRelative(new Date('2026-12-06T11:59:40Z'), now), 'just now');
    assert.equal(page.formatRelative(new Date('2026-12-06T11:56:00Z'), now), '4 min ago');
    assert.equal(page.formatRelative(new Date('2026-12-06T14:00:00Z'), now), 'in 2 h');
    assert.equal(page.formatRelative(new Date('2026-12-03T12:00:00Z'), now), '3 days ago');
    assert.equal(page.formatRelative(null, now), null);
  });

  it('results become labelled figures, with the raw JSON kept', () => {
    const r = page.describeResult({ stillUnmatched: 245, created: 0, periods: [], kinds: { a: 1 }, dryRun: false });
    assert.deepEqual(r.pairs.map((p) => [p.label, p.text, p.notable]), [
      ['still unmatched', '245', true],
      ['created', '0', false],
      ['periods', 'none', false],
      ['kinds', '1 field', false],
      ['dry run', 'no', false],
    ]);
    assert.match(r.raw, /"stillUnmatched": 245/);
    assert.deepEqual(page.describeResult('Module switched off'), { text: 'Module switched off' });
    assert.equal(page.describeResult(null), null);
  });
});

describe('buildJobsPage', () => {
  const now = new Date('2026-12-06T12:00:00Z');
  const job = (name, extra = {}) => ({
    name, description: 'd', intervalMs: 3600_000, running: false, lastRunAt: null, lastDurationMs: null,
    lastOutcome: null, lastError: null, lastResult: null, nextRunAt: null, runCount: 0, failCount: 0, ...extra,
  });
  const statuses = [
    job('licence-check-in', { lastOutcome: 'ok', lastRunAt: new Date('2026-12-06T11:00:00Z'), nextRunAt: new Date('2026-12-06T13:00:00Z') }),
    job('bank-rule-apply', { lastOutcome: 'error', lastError: 'boom', failCount: 2 }),
    job('ocr-orphans', { intervalMs: null }),
    job('paperless-ocr-grab', { lastOutcome: 'skipped', lastResult: 'Module switched off' }),
    job('something-new'),
  ];
  const out = page.buildJobsPage(statuses, now);

  it('orders sections as configured, with unknown jobs under Other last', () => {
    assert.deepEqual(out.groups.map((g) => g.id), ['documents', 'bank', 'system', 'other']);
    assert.equal(out.groups.at(-1).jobs[0].title, 'something-new');
  });

  it('pulls failed jobs out and counts them', () => {
    assert.deepEqual(out.failing.map((j) => j.name), ['bank-rule-apply']);
    assert.equal(out.groups.find((g) => g.id === 'bank').problems, 1);
    assert.deepEqual(out.summary, { total: 5, failing: 1, running: 0, off: 1, never: 1, manual: 1 });
  });

  it('gives times a person can read, and no next run for manual jobs', () => {
    const lic = out.groups.find((g) => g.id === 'system').jobs[0];
    assert.equal(lic.lastRunAgo, '1 h ago');
    assert.equal(lic.nextRunIn, 'in 1 h');
    const orphans = out.groups.find((g) => g.id === 'documents').jobs.find((j) => j.name === 'ocr-orphans');
    assert.equal(orphans.manual, true);
    assert.equal(orphans.nextRunIn, null);
  });

  it('renders', async () => {
    const html = await ejs.renderFile(path.resolve('mongoose/views/tailwindcss/admin/jobs.ejs'), {
      ...out, outbox: { pending: 0, sent24h: 6, failed: 3 }, csrfToken: 't',
    });
    assert.match(html, /1 job<\/a>|1 job failed last run/);
    assert.match(html, /form="run-bank-rule-apply"/);
    assert.match(html, /id="run-ocr-orphans"[^>]*data-confirm/);
    assert.doesNotMatch(html, /id="run-licence-check-in"[^>]*data-confirm/);
    assert.match(html, /href="\/settings\/how-things-work\/emails\/outbox"/);
    assert.match(html, /href="\/tasks\/upcoming"/);
  });
});
