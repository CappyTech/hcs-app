/**
 * The page frame (docs/UI-GUIDELINES.md §2): every app page puts its title in
 * partials/_page-header.ejs, inside an hcs-page wrapper. Guards against a new
 * view drawing its own <h1>, and checks the partial's breadcrumb, intro and
 * actions.
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ejs from 'ejs';

const root = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const viewsDir = path.join(root, 'mongoose/views/tailwindcss');
const HEADER = path.join(viewsDir, 'partials/_page-header.ejs');

// Screens outside the app's page frame, which keep their own title.
const OWN_TITLE = new Map([
  ['index.ejs', 'Home: the welcome card, and the signed-out sign-in screen'],
  ['error.ejs', 'stand-alone error screen'],
  ['maintenance.ejs', 'stand-alone maintenance screen'],
  ['holiday.ejs', 'stand-alone "you are on holiday" screen'],
  ['user/login.ejs', 'sign-in screen'],
  ['user/register.ejs', 'sign-up screen'],
  ['user/2fa.ejs', 'sign-in screen'],
  ['user/forgot-password.ejs', 'sign-in screen'],
  ['user/forgot-password-choose.ejs', 'sign-in screen'],
  ['user/reset-password.ejs', 'sign-in screen'],
  ['user/verify-pending.ejs', 'sign-in screen'],
  ['user/verify-sms-otp.ejs', 'sign-in screen'],
  ['user/verify-totp-reset.ejs', 'sign-in screen'],
  ['notifications/unsubscribe-confirm.ejs', 'signed-out one-line message'],
  ['notifications/unsubscribe-expired.ejs', 'signed-out one-line message'],
  ['notifications/unsubscribed.ejs', 'signed-out one-line message'],
  ['setup/_header.ejs', 'first-run setup wizard'],
  ['setup/complete.ejs', 'first-run setup wizard'],
  ['cis/monthlyReturns.ejs', 'printed CIS return'],
  ['cis/monthlyReturnsForAll.ejs', 'printed CIS return'],
  ['cis/monthlyReturnsForOneSubcontractor.ejs', 'printed CIS return'],
  ['cis/yearlyReturns.ejs', 'printed CIS return'],
  ['cis/yearlyReturnsForAll.ejs', 'printed CIS return'],
]);

// Fragments drawn inside a page that has the wrapper (and redrawn on their own).
const INSIDE_A_PAGE = new Set(['partials/record/_header.ejs']);

function walk(dir) {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return walk(p);
    return e.name.endsWith('.ejs') ? [p] : [];
  });
}
const rel = (p) => path.relative(viewsDir, p).split(path.sep).join('/');
const views = walk(viewsDir).filter((p) => p !== HEADER);

describe('page frame', () => {
  it('only the page header partial writes an <h1>', () => {
    const offenders = views
      .filter((p) => !OWN_TITLE.has(rel(p)))
      .filter((p) => /<h1[\s>]/i.test(fs.readFileSync(p, 'utf8')))
      .map(rel);
    assert.deepEqual(offenders, [], `Use partials/_page-header.ejs for the page title in: ${offenders.join(', ')}`);
  });

  it('every view with the page header sits in an hcs-page wrapper', () => {
    const missing = views
      .filter((p) => /_page-header['"]/.test(fs.readFileSync(p, 'utf8')))
      .filter((p) => !INSIDE_A_PAGE.has(rel(p)))
      .filter((p) => !/\bhcs-page\b/.test(fs.readFileSync(p, 'utf8')))
      .map(rel);
    assert.deepEqual(missing, [], `Wrap these pages in <div class="hcs-page">: ${missing.join(', ')}`);
  });

  it('keeps the exemption list current', () => {
    const stale = [...OWN_TITLE.keys()].filter((f) => {
      const p = path.join(viewsDir, f);
      return !fs.existsSync(p) || !/<h1[\s>]/i.test(fs.readFileSync(p, 'utf8'));
    });
    assert.deepEqual(stale, [], `No longer needs an exemption: ${stale.join(', ')}`);
  });
});

describe('page header partial', () => {
  const render = (pageHeader, locals = {}) => ejs.renderFile(HEADER, { pageHeader, ...locals });

  it('draws the title, icon and intro', async () => {
    const html = await render({ title: 'Bank & cards', icon: 'bi-bank', intro: 'What it is for.' }, { crumbs: undefined });
    assert.match(html, /<h1 class="text-2xl font-bold text-gray-900 dark:text-gray-100/);
    assert.match(html, /aria-hidden="true"><\/i>Bank &amp; cards<\/h1>/);
    assert.match(html, /bi bi-bank/);
    assert.match(html, /What it is for\./);
    assert.doesNotMatch(html, /data-page-actions/);
  });

  it('defaults the breadcrumb to Home › the menu area', async () => {
    const html = await render({ title: 'Rules' }, { currentPath: '/bank/rules', nav: { active: { title: 'Finance', href: '/overview/finance' } } });
    assert.match(html, /href="\/"[^>]*>Home</);
    assert.match(html, /href="\/overview\/finance"[^>]*>Finance</);
    assert.match(html, /aria-current="page"[^>]*>Rules</);
  });

  it('skips the area crumb on the area page itself, and follows the settings trail under /settings', async () => {
    const self = await render({ title: 'Finance' }, { currentPath: '/overview/finance', nav: { active: { title: 'Finance', href: '/overview/finance' } } });
    assert.doesNotMatch(self, /href="\/overview\/finance"/);
    assert.match(self, /href="\/"[^>]*>Home</);
    const trail = [{ label: 'Settings', href: '/settings' }, { label: 'System', href: '/settings/system' }];
    const settings = await render({ title: 'Audit' }, { currentPath: '/settings/system/audit', settingsTrail: trail });
    assert.doesNotMatch(settings, />Home</);
    assert.match(settings, /href="\/settings\/system"[^>]*>System</);
    const sub = await render({ title: 'Outbox', crumbs: [{ label: 'Email hub', href: '/settings/email' }] }, { currentPath: '/settings/email/outbox', settingsTrail: trail });
    assert.match(sub, /System<[\s\S]*href="\/settings\/email"[^>]*>Email hub<[\s\S]*>Outbox</);
    const none = await render({ title: 'X', crumbs: false }, { currentPath: '/x' });
    assert.doesNotMatch(none, /aria-label="Breadcrumb"/);
  });

  it('draws actions by kind, POST ones as forms', async () => {
    const html = await render({
      title: 'T',
      actions: [
        { href: '/new', label: 'New', kind: 'primary' },
        { href: '/back', label: 'Back' },
        { href: '/run', label: 'Run', post: true, kind: 'danger' },
      ],
    }, { csrfToken: 'tok' });
    assert.match(html, /href="\/new"[^>]*class="hcs-btn hcs-btn-primary"/);
    assert.match(html, /href="\/back"[^>]*class="hcs-btn hcs-btn-secondary"/);
    assert.match(html, /<form method="post" action="\/run"/);
    assert.match(html, /hcs-btn-danger[^>]*> Run/);
  });

  it('leaves the actions box open with slot, for the page to close', async () => {
    const open = await render({ title: 'T', slot: true });
    assert.match(open, /data-page-actions/);
    assert.doesNotMatch(open, /<\/header>/);
    const end = await ejs.renderFile(path.join(viewsDir, 'partials/_page-header-end.ejs'), {});
    assert.match(end, /<\/header>/);
  });
});
