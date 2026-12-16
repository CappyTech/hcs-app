import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import ejs from 'ejs';

import nav from '../services/navigationService.js';
import dateService from '../services/dateService.js';

/**
 * Learning mode on the pages (Task 6). The layout is rendered whole, with the
 * same minimal locals tests/navViews.test.js uses: with learning off a page
 * gets no learning script and no guide box; with it on, both.
 */

const VIEWS = path.resolve('mongoose/views/tailwindcss');
const read = (p) => fs.readFileSync(path.resolve(p), 'utf8');

const user = { _id: 'u-1', role: 'admin', customPermissions: {} };
const locals = (extra = {}) => ({
  isAuthenticated: true,
  navStyle: 'tabs',
  nav: nav.build({ path: '/weekly-sheet', user }),
  title: 'Weekly sheet',
  firstName: 'Test',
  companyName: 'Example Co',
  companyShortName: 'Example',
  csrfToken: 't',
  cspNonce: 'n',
  flash: { success: [], error: [] },
  body: '<p id="page-body">page</p>',
  package: '0.0.0',
  commit: null,
  commitUrl: null,
  copyrightyearstart: 2020,
  copyrightyear: 2026,
  lastfetched: null,
  slimDateTime: dateService.slimDateTime,
  maintenanceActive: false,
  maintenanceNotice: '',
  ...extra,
});

const renderLayout = (l) => ejs.renderFile(path.join(VIEWS, 'layout.ejs'), l, { async: false });

describe('learning mode in the layout', () => {
  it('adds nothing when learning is off (or not set)', async () => {
    for (const l of [locals({ learningOn: false }), locals()]) {
      const html = await renderLayout(l);
      assert.ok(!html.includes('learning.js'), 'no learning script');
      assert.ok(!html.includes('data-learning-guide'), 'no guide box');
    }
  });

  it('adds the guide box and the script when learning is on', async () => {
    const html = await renderLayout(locals({ learningOn: true }));
    assert.match(html, /<script src="\/resources\/js\/learning\.js" defer><\/script>/);
    assert.equal((html.match(/data-learning-guide/g) || []).length, 1);
  });

  it('never adds it for a signed-out visitor', async () => {
    const html = await renderLayout(locals({ learningOn: true, isAuthenticated: false, nav: nav.build({ path: '/', user: null }) }));
    assert.ok(!html.includes('learning.js'));
    assert.ok(!html.includes('data-learning-guide'));
  });
});

describe('the guide box', () => {
  it('is an empty bottom-right container that never prints or covers the page', async () => {
    const html = await ejs.renderFile(path.join(VIEWS, 'partials', 'learning', '_guide.ejs'), {}, { async: false });
    const tag = html.match(/<[a-z]+ [^>]*data-learning-guide[^>]*>/)[0];
    assert.match(tag, /\bfixed\b/);
    assert.match(tag, /\bbottom-\d/);
    assert.match(tag, /\bright-\d/);
    assert.match(tag, /\bprint:hidden\b/);
    assert.match(tag, /aria-live="polite"/);
    assert.ok(!/\sstyle=/.test(html), 'no inline style');
    assert.ok(!/<script/i.test(html), 'no inline script');
    assert.ok(!/inset-0|backdrop|aria-modal/.test(html), 'no overlay');
  });
});

describe('learning.js', () => {
  const src = read('public/js/learning.js');

  it('asks the guide route for this page, with CSRF on its POSTs', () => {
    assert.match(src, /\/learning\/guide\?path=/);
    assert.match(src, /encodeURIComponent\(location\.pathname\)/);
    assert.match(src, /X-CSRF-Token/);
    assert.match(src, /meta\[name="csrf-token"\]/);
    for (const url of ['/learning/step', '/learning/stop', '/learning/tips/']) assert.ok(src.includes(url), url);
  });

  it('puts text in the page with textContent only, and highlights by class', () => {
    assert.ok(!/innerHTML|insertAdjacentHTML|outerHTML|document\.write/.test(src), 'no HTML strings');
    assert.ok(!/\.style\b/.test(src), 'no inline style');
    assert.match(src, /hcs-learn-target/);
    assert.match(src, /sessionStorage/);
  });

  it('has its highlight class in the Tailwind source and the built CSS', () => {
    assert.match(read('assets/tailwind.css'), /\.hcs-learn-target\s*\{/);
    assert.match(read('public/css/tailwind.css'), /\.hcs-learn-target\{/);
  });

  it('highlights with a ring only, never reshaping the target', () => {
    const rule = /\.hcs-learn-target\s*\{([^}]*)\}/.exec(read('assets/tailwind.css'))[1];
    assert.match(rule, /ring-/);
    assert.doesNotMatch(rule, /rounded/);
    const built = /\.hcs-learn-target\{([^}]*)\}/.exec(read('public/css/tailwind.css'))[1];
    assert.doesNotMatch(built, /border-radius/);
  });

  it('never puts a tip inside a table or list: a target in a cell gets its tip in the guide box', () => {
    assert.match(src, /NO_TIP_INSIDE = 'table, ul, ol, dl, select'/);
    assert.match(src, /target\.parentNode\.closest\(NO_TIP_INSIDE\)\) return tip;/);
  });

  it('highlights a step\'s way in on the page it is reached from', () => {
    assert.match(src, /step\.here \|\| step\.way/);
    assert.match(src, /highlighted button on this page/);
  });

  it('locks the whole button row on the first step click (no Next then Skip)', () => {
    assert.match(src, /function lockRow\(\)/);
    assert.match(src, /row\.querySelectorAll\('button'\)/);
  });

  it('shows the handoff line as text', () => {
    assert.match(src, /step\.handoff/);
  });
});

describe('wiring', () => {
  it('app.js sets learningOn from the preference, and only that', () => {
    const app = read('app.js');
    assert.match(app, /res\.locals\.learningOn = \(await __learningPreferenceService\.get\(req\.user\._id\)\)\.enabled/);
    assert.match(app, /logger\.warn\('\[learningPreference\]/);
  });

  it('the Help page links to /learning', () => {
    assert.match(read('mongoose/views/tailwindcss/help/index.ejs'), /href: '\/learning'/);
  });

  it("an admin's user page has a learning card with the switch; others see only the state", async () => {
    const card = path.join(VIEWS, 'user', '_card-learning.ejs');
    const base = { user: { uuid: 'abc-123' }, learning: { enabled: true, activeJob: null, completedJobs: ['a'] }, csrfToken: 't' };
    const admin = await ejs.renderFile(card, { ...base, canSwitchLearning: true }, { async: false });
    assert.match(admin, /action="\/learning\/mode\/abc-123"/);
    assert.match(admin, /name="_csrf"/);
    assert.match(admin, /name="enabled" value="off"/);
    const other = await ejs.renderFile(card, { ...base, canSwitchLearning: false }, { async: false });
    assert.ok(!other.includes('/learning/mode/'));
    assert.match(other, /On/);
  });
});

describe('learning job page', () => {
  it('says "Someone else does this step" when nobody is named', async () => {
    const job = {
      id: 'j', title: 'J', why: 'w', done: 'd', area: 'site-ops', who: '',
      steps: [
        { id: 'a', title: 'A', text: 't', mine: true, who: 'Admin' },
        { id: 'b', title: 'B', text: 't', mine: false, who: '' },
        { id: 'c', title: 'C', text: 't', mine: false, who: 'Director' },
      ],
    };
    const html = await ejs.renderFile(path.join(VIEWS, 'learning', 'job.ejs'), {
      job, area: null, pref: { enabled: false, activeJob: null, completedJobs: [] }, csrfToken: 't',
    }, { async: false });
    assert.match(html, /Someone else does this step\./);
    assert.match(html, /Director does this step\./);
    assert.doesNotMatch(html, />\s*does this step/);
  });
});
