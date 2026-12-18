import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ejs from 'ejs';

import mdb from '../mongoose/services/mongooseDatabaseService.js';
import { useFakeDb } from './helpers/fakeCalendarDb.js';
import { getCalendar, viewModel, canOpenCalendar } from '../mongoose/controllers/calendarController.js';
import { KINDS } from '../mongoose/services/calendarDates.js';
import { listPages, matchPages } from '../mongoose/services/pageSearchService.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const VIEWS = path.join(ROOT, 'mongoose/views');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

function fakeRes() {
  const res = { statusCode: 200, view: null, locals: {} };
  res.status = (c) => { res.statusCode = c; return res; };
  res.render = (view, locals) => { res.view = view; res.locals = locals; return res; };
  return res;
}
const call = async (user, query = {}) => {
  const res = fakeRes();
  let err = null;
  await getCalendar({ user: { _id: 'u1', customPermissions: {}, ...user }, query }, res, (e) => { err = e; });
  if (err) throw err;
  return res;
};

describe('/calendar route', () => {
  beforeEach(() => useFakeDb(mdb, {}));

  it('is mounted in app.js and needs a signed-in user', () => {
    const app = read('app.js');
    assert.match(app, /import __calendarRoutes from '\.\/mongoose\/routes\/calendarRoutes\.js'/);
    assert.match(app, /appRouter\.use\('\/', __calendarRoutes\)/);
    assert.match(read('mongoose/routes/calendarRoutes.js'), /router\.get\('\/calendar', authService\.ensureAuthenticated, /);
  });

  it('refuses role none and HMRC', async () => {
    for (const role of ['none', 'hmrc']) {
      const res = await call({ role });
      assert.equal(res.statusCode, 403, role);
    }
  });

  it('a bad address falls back to this month with everything shown', async () => {
    const res = await call({ role: 'admin' }, { date: '2026-13-40', view: 'year', show: 'hack' });
    assert.equal(res.statusCode, 200);
    assert.equal(res.locals.calendar.view, 'month');
    assert.deepEqual(res.locals.calendar.kinds, ['people', 'sites', 'fleet', 'due']);
    assert.equal(res.locals.calendar.days.length % 7, 0);
  });

  it('only offers chips for kinds the viewer can read', async () => {
    const res = await call({ role: 'subcontractor', subcontractorId: 'sup-1' });
    const chips = res.locals.calendar.chips.map((c) => c.kind);
    assert.ok(chips.includes('people'));
    assert.ok(!chips.includes('sites'), 'subcontractors cannot read sites');
  });
});

describe('/calendar view', () => {
  const awayEntry = {
    key: 'away', kind: 'people', fromKey: '2026-12-15', toKey: '2026-12-16', label: 'Away', tone: 'away', href: null,
    personId: 'p1', personKind: 'employee', personName: 'Wren Worker', pending: false, away: true, attendanceType: null,
  };

  for (const view of ['month', 'week', 'day']) {
    it(`${view} view draws an Away bar with no link and no reason`, async () => {
      const calendar = viewModel({
        view, day: '2026-12-15', kinds: ['people', 'sites', 'fleet', 'due'],
        entries: [awayEntry], rows: [{ personId: 'p1', name: 'Wren Worker', kind: 'employee', days: { '2026-12-15': [awayEntry] } }],
        chips: ['people'], now: new Date('2026-12-15T09:00:00Z'),
      });
      const html = await ejs.renderFile(path.join(VIEWS, 'tailwindcss/calendar/index.ejs'), { calendar, title: 'Calendar' }, { views: [VIEWS] });
      const bars = html.match(/<[^>]*data-calendar-away[^>]*>[\s\S]*?<\/(span|div)>/g) || [];
      assert.ok(bars.length >= 1, 'an Away bar is drawn');
      for (const bar of bars) {
        assert.ok(!bar.includes('<a'), 'no link inside an Away bar');
        assert.ok(!/title=/.test(bar), 'no tooltip on an Away bar');
        assert.match(bar, /Away/);
      }
    });
  }
});

describe('page search', () => {
  it('finds the calendar for "calendar" and "holidays"', () => {
    for (const role of ['admin', 'employee', 'subcontractor']) {
      const req = { user: { role, customPermissions: {} } };
      for (const term of ['calendar', 'holidays']) {
        assert.ok(matchPages(listPages(req), term).some((p) => p.href === '/calendar'), `${role}: ${term}`);
      }
    }
  });

  it('search and the page agree on who may open it', () => {
    const users = [
      { role: 'none', roles: ['notARealJobRole'] },
      { role: 'none', roles: ['siteManager'] },
      { role: 'hmrc' }, { role: 'client' }, { role: 'employee' }, { role: 'none' },
    ];
    for (const u of users) {
      const user = { customPermissions: {}, ...u };
      assert.equal(listPages({ user }).some((p) => p.href === '/calendar'), canOpenCalendar(user), JSON.stringify(u));
    }
  });

  it('does not offer it to HMRC or role none', () => {
    for (const role of ['hmrc', 'none']) {
      assert.ok(!listPages({ user: { role, customPermissions: {} } }).some((p) => p.href === '/calendar'), role);
    }
  });
});

describe('header link', () => {
  it('every header style offers the calendar to people who can open it', () => {
    for (const style of ['tabs', 'grouped', 'two-tier', 'command', 'sidebar']) {
      const src = read(`mongoose/views/tailwindcss/partials/nav/${style}.ejs`);
      const viaShared = /part: 'utility'/.test(src);
      const own = /href="\/calendar"/.test(src) && /canOpenCalendar/.test(src);
      assert.ok(viaShared || own, `${style} has no Calendar link`);
    }
    const shared = read('mongoose/views/tailwindcss/partials/nav/_shared.ejs');
    assert.match(shared, /locals\.canOpenCalendar[\s\S]{0,80}\n\s*<a href="\/calendar"/);
  });
});

describe('week view rows', () => {
  it('does not repeat the person\'s name in each cell of their own row', async () => {
    const e = {
      key: 'holidayRequest', kind: 'people', fromKey: '2026-12-15', toKey: '2026-12-15', label: 'Wren Worker – Holiday', tone: 'green',
      href: '/holidayrequest/read/u1', personId: 'p1', personKind: 'employee', personName: 'Wren Worker', pending: false, away: false, attendanceType: null,
    };
    const calendar = viewModel({
      view: 'week', day: '2026-12-15', kinds: ['people'], entries: [e],
      rows: [{ personId: 'p1', name: 'Wren Worker', kind: 'employee', days: { '2026-12-15': [e] } }], chips: ['people'],
    });
    const html = await ejs.renderFile(path.join(VIEWS, 'tailwindcss/calendar/index.ejs'), { calendar, title: 'Calendar' }, { views: [VIEWS] });
    const cell = html.match(/<a href="\/holidayrequest\/read\/u1"[^>]*>([^<]*)<\/a>/);
    assert.ok(cell, 'the holiday is linked in the row');
    assert.equal(cell[1].trim(), 'Holiday');
  });

  it('a workday with no site says Work in the person\'s own row, not their name', async () => {
    const work = (id, label) => ({
      key: 'attendance', kind: 'people', fromKey: '2026-12-15', toKey: '2026-12-15', label, tone: 'blue',
      href: `/attendance/read/${id}`, personId: 'p1', personKind: 'employee', personName: 'Wren Worker', pending: false, away: false, attendanceType: 'work',
    });
    const a = work('a1', 'Wren Worker');
    const b = work('a2', 'Wren Worker (planned)');
    const calendar = viewModel({
      view: 'week', day: '2026-12-15', kinds: ['people'], entries: [a, b],
      rows: [{ personId: 'p1', name: 'Wren Worker', kind: 'employee', days: { '2026-12-15': [a, b] } }], chips: ['people'],
    });
    const html = await ejs.renderFile(path.join(VIEWS, 'tailwindcss/calendar/index.ejs'), { calendar, title: 'Calendar' }, { views: [VIEWS] });
    const text = (id) => html.match(new RegExp(`<a href="/attendance/read/${id}"[^>]*>([^<]*)</a>`))?.[1].trim();
    assert.equal(text('a1'), 'Work');
    assert.equal(text('a2'), 'Work (planned)');
  });
});

describe('month view cells', () => {
  it('Away comes first, so a busy day never hides it under "+n more"', () => {
    const entry = (i, label, away = false) => ({
      key: away ? 'away' : 'attendance', kind: 'people', fromKey: '2026-12-15', toKey: '2026-12-15', label, tone: away ? 'away' : 'blue',
      href: away ? null : `/attendance/read/a${i}`, personId: `p${i}`, personKind: 'employee', personName: label, pending: false, away, attendanceType: null,
    });
    const entries = [entry(1, 'Alex'), entry(2, 'Blake'), entry(3, 'Casey'), entry(4, 'Drew'), entry(5, 'Zed – Away', true)];
    const calendar = viewModel({ view: 'month', day: '2026-12-15', kinds: ['people'], entries });
    const cell = calendar.weeks.flatMap((w) => w.days || w).find((c) => c.key === '2026-12-15');
    assert.equal(cell.entries[0].away, true);
  });
});

describe('month view — running sites', () => {
  const DAY = '2026-12-15';
  const site = (i, startKey, endKey = null) => ({
    key: 'site', kind: 'sites', fromKey: '2026-11-30', toKey: '2027-01-03', startKey, endKey, label: `Site ${i}`, tone: 'teal',
    href: `/sites/s${i}`, personId: null, personKind: null, personName: null, pending: false, away: false, attendanceType: null,
  });
  const person = {
    key: 'attendance', kind: 'people', fromKey: DAY, toKey: DAY, label: 'Zara Zed', tone: 'blue',
    href: '/attendance/read/a1', personId: 'p1', personKind: 'employee', personName: 'Zara Zed', pending: false, away: false, attendanceType: 'work',
  };
  const cellFor = (entries) => viewModel({ view: 'month', day: DAY, kinds: KINDS, entries }).days.find((c) => c.key === DAY);
  const running = ['2026-10-01', '2026-10-02', '2026-10-03', '2026-10-04', '2026-10-05'].map((s, i) => site(i + 1, s));

  it('sites running through a day become one line, with people above it', () => {
    const cell = cellFor([...running, person]);
    assert.deepEqual(cell.entries.map((e) => e.label), ['Zara Zed', '5 sites running']);
    assert.equal(cell.more, 0);
    const summary = cell.entries[1];
    assert.match(summary.href, /view=day/);
    assert.match(summary.href, /date=2026-12-15/);
    assert.match(summary.href, /show=sites/);
  });

  it('a site still shows by name on the day it starts and the day it ends', () => {
    const cell = cellFor([...running, site(8, DAY), site(9, '2026-09-01', DAY)]);
    assert.deepEqual(cell.entries.map((e) => e.label), ['Site 8', 'Site 9', '5 sites running']);
  });

  it('one running site says "1 site running", and the phone list is collapsed too', () => {
    const cell = cellFor([running[0], person]);
    assert.deepEqual(cell.entries.map((e) => e.label), ['Zara Zed', '1 site running']);
    assert.deepEqual(cellFor([...running, person]).listed.map((e) => e.label), ['Zara Zed', '5 sites running']);
  });
});
