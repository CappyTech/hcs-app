/**
 * The company calendar page, /calendar.
 *
 * One page for everyone; each viewer sees only what they may (see
 * calendarService and calendarAwayService). The query string holds the view,
 * the day and the kinds shown, so every control is a plain link.
 */
import path from 'path';
import rbac from '../config/rolePermissionsConfig.js';
import { TONE_CLASSES, KIND_LABELS } from '../config/calendarSourcesConfig.js';
import { entriesFor, peopleRows, readableSources } from '../services/calendarService.js';
import {
  KINDS, rangeFor, parseView, parseDay, parseKinds, addDays, keyToDate, todayKey, mondayOf,
} from '../services/calendarDates.js';

const VIEW = path.join('tailwindcss', 'calendar', 'index');
const NO_CALENDAR = new Set(['none', 'hmrc']);
export const MONTH_CELL_LIMIT = 3;

const fmt = (key, opts) => keyToDate(key).toLocaleDateString('en-GB', { timeZone: 'UTC', ...opts });

/** May this user open the calendar at all? */
export function canOpenCalendar(user) {
  if (!user) return false;
  if (rbac.jobRolesOf(user).length) return true;
  return !NO_CALENDAR.has(user.role || 'none');
}

function href({ view, day, kinds }) {
  const q = new URLSearchParams({ view, date: day });
  if (kinds.length && kinds.length < KINDS.length) q.set('show', kinds.join(','));
  return `/calendar?${q}`;
}

function shift(view, day, dir) {
  if (view === 'day') return addDays(day, dir);
  if (view === 'week') return addDays(day, 7 * dir);
  const [y, m] = day.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1 + dir, 1)).toISOString().slice(0, 10);
}

function titleFor(view, day) {
  if (view === 'day') return fmt(day, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' });
  if (view === 'week') return `Week of ${fmt(mondayOf(day), { day: 'numeric', month: 'long', year: 'numeric' })}`;
  return fmt(day, { month: 'long', year: 'numeric' });
}

const onDay = (entries, key) => entries.filter((e) => key >= e.fromKey && key <= e.toKey);
// Away first: in a busy month cell it must never fall under "+n more".
const byPerson = (a, b) => Number(b.away) - Number(a.away) || String(a.label).localeCompare(String(b.label));

/**
 * Everything the view draws. Pure, so tests can render the view without a db.
 * @param {{ view, day, kinds, entries, rows, chips: string[], now?: Date }} input
 */
export function viewModel({ view, day, kinds, entries, rows = [], chips = KINDS, now = new Date() }) {
  const range = rangeFor(view, day);
  const today = todayKey(now);
  const month = day.slice(0, 7);
  const dress = (e) => ({ ...e, toneClass: TONE_CLASSES[e.tone] || TONE_CLASSES.slate });
  const shown = entries.filter((e) => kinds.includes(e.kind)).map(dress).sort(byPerson);
  const dayCell = (key) => {
    const all = onDay(shown, key);
    return {
      key,
      label: fmt(key, { day: 'numeric' }),
      longLabel: fmt(key, { weekday: 'short', day: 'numeric', month: 'short' }),
      isToday: key === today,
      inMonth: key.slice(0, 7) === month,
      entries: all.slice(0, MONTH_CELL_LIMIT),
      more: Math.max(0, all.length - MONTH_CELL_LIMIT),
      all,
      dayHref: href({ view: 'day', day: key, kinds }),
    };
  };
  const days = range.days.map(dayCell);
  const weeks = [];
  for (let i = 0; i < days.length; i += 7) weeks.push(days.slice(i, i + 7));
  return {
    view,
    day,
    kinds,
    title: titleFor(view, day),
    days,
    weeks,
    weekdays: ['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'],
    rows: rows.map((r) => ({ ...r, days: Object.fromEntries(Object.entries(r.days).map(([k, list]) => [k, list.filter((e) => kinds.includes(e.kind)).map(dress)])) })),
    // Week view: what isn't about a person goes in a strip under the people.
    strip: days.map((c) => ({ key: c.key, entries: c.all.filter((e) => e.kind !== 'people' || !e.personId) })),
    groups: KINDS.filter((k) => kinds.includes(k)).map((k) => ({
      kind: k, label: KIND_LABELS[k], entries: days[0] ? onDay(shown, day).filter((e) => e.kind === k) : [],
    })),
    prevHref: href({ view, day: shift(view, day, -1), kinds }),
    nextHref: href({ view, day: shift(view, day, 1), kinds }),
    todayHref: href({ view, day: today, kinds }),
    viewLinks: ['month', 'week', 'day'].map((v) => ({ view: v, label: v[0].toUpperCase() + v.slice(1), on: v === view, href: href({ view: v, day, kinds }) })),
    chips: KINDS.filter((k) => chips.includes(k)).map((k) => {
      const on = kinds.includes(k);
      const next = on ? kinds.filter((x) => x !== k) : [...kinds, k];
      return { kind: k, label: KIND_LABELS[k], on, href: href({ view, day, kinds: next.length ? KINDS.filter((x) => next.includes(x)) : [k] }) };
    }),
    empty: shown.length === 0,
  };
}

export async function getCalendar(req, res, next) {
  try {
    if (!canOpenCalendar(req.user)) {
      return res.status(403).render(path.join('tailwindcss', 'error'), {
        title: '403 - Forbidden',
        error: { title: '403 - Forbidden', message: 'You do not have permission to view the calendar.' },
      });
    }
    const view = parseView(req.query);
    const day = parseDay(req.query);
    const readable = await readableSources(req, KINDS);
    const chips = KINDS.filter((k) => readable.some((r) => r.source.kind === k));
    const kinds = parseKinds(req.query).filter((k) => chips.includes(k));
    const range = rangeFor(view, day);
    const entries = kinds.length ? await entriesFor(req, { range, kinds }) : [];
    const rows = view === 'week' && kinds.includes('people') ? await peopleRows(req, range, entries) : [];
    return res.render(VIEW, {
      title: 'Calendar',
      calendar: viewModel({ view, day, kinds: kinds.length ? kinds : parseKinds(req.query), entries, rows, chips }),
    });
  } catch (err) {
    return next(err);
  }
}

export default { getCalendar, viewModel, canOpenCalendar };
