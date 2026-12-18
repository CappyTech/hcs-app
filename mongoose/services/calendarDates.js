/**
 * calendarDates — the ranges the company calendar shows, and reading its
 * query string safely.
 *
 * Days are day keys ("YYYY-MM-DD") at UTC midnight, the same as
 * companyHolidayService and the record form's date inputs. Weeks start on
 * Monday. "Today" is today in UK time.
 */

export const KINDS = ['people', 'sites', 'fleet', 'due'];
export const VIEWS = ['month', 'week', 'day'];

const DAY_MS = 24 * 60 * 60 * 1000;
const KEY = /^\d{4}-\d{2}-\d{2}$/;

export const keyToDate = (key) => new Date(`${key}T00:00:00Z`);
export const dateToKey = (d) => new Date(d).toISOString().slice(0, 10);
export const addDays = (key, n) => dateToKey(keyToDate(key).getTime() + n * DAY_MS);

// Years outside this window are refused: far-off years make toISOString()
// write signed six-digit years, and the day loops below never end.
export const MIN_YEAR = 1970;
export const MAX_YEAR = 2100;
const MAX_DAYS = 42; // six weeks: the most any view shows

export const isDayKey = (s) => KEY.test(String(s || ''))
  && Number(String(s).slice(0, 4)) >= MIN_YEAR
  && Number(String(s).slice(0, 4)) <= MAX_YEAR
  && !Number.isNaN(Date.parse(`${s}T00:00:00Z`))
  && dateToKey(keyToDate(s)) === s;

const LONDON = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' });

/** Today as a day key, in UK time. */
export function todayKey(now = new Date()) {
  return LONDON.format(now);
}

/**
 * The UK day a stored date falls on. Records are saved either at UTC midnight
 * (date inputs) or at UK midnight (the weekly flow and sheet imports, which
 * in summer is 23:00 UTC the day before); both read as the right UK day.
 * A day key passed in is returned as it is.
 */
export function keyOf(d) {
  if (typeof d === 'string' && KEY.test(d)) return d;
  return LONDON.format(new Date(d));
}

/** The Monday on or before `key`. */
export function mondayOf(key) {
  const dow = keyToDate(key).getUTCDay(); // 0 Sunday
  return addDays(key, -((dow + 6) % 7));
}

/**
 * The days shown for a view around `dayKey`. `to` is exclusive.
 * A month is whole weeks: the Monday on/before the 1st to the Sunday on/after the last day.
 * @returns {{ from: Date, to: Date, days: string[] }}
 */
export function rangeFor(view, dayKey) {
  if (!isDayKey(dayKey)) dayKey = todayKey();
  let first;
  let last;
  if (view === 'day') {
    first = dayKey;
    last = dayKey;
  } else if (view === 'week') {
    first = mondayOf(dayKey);
    last = addDays(first, 6);
  } else {
    const monthStart = `${dayKey.slice(0, 7)}-01`;
    const [y, m] = monthStart.split('-').map(Number);
    const monthEnd = dateToKey(Date.UTC(y, m, 0));
    first = mondayOf(monthStart);
    last = addDays(mondayOf(monthEnd), 6);
  }
  const days = [];
  for (let k = first; k <= last && days.length < MAX_DAYS; k = addDays(k, 1)) days.push(k);
  const from = keyToDate(first);
  const to = keyToDate(addDays(last, 1));
  // Query bounds a day wider each side: UK-midnight dates sit an hour before
  // UTC midnight in summer. clip() trims to the days shown.
  return { from, to, queryFrom: keyToDate(addDays(first, -1)), queryTo: keyToDate(addDays(last, 2)), days };
}

export const parseView = (q = {}) => (VIEWS.includes(q.view) ? q.view : 'month');
export const parseDay = (q = {}, now = new Date()) => (isDayKey(q.date) ? q.date : todayKey(now));
export function parseKinds(q = {}) {
  const asked = String(q.show || '').split(',').map((s) => s.trim()).filter((s) => KINDS.includes(s));
  return asked.length ? KINDS.filter((k) => asked.includes(k)) : [...KINDS];
}

/**
 * The part of a span inside the range, as inclusive day keys. `to` null runs
 * to the end of the range (open-ended leave). Null when nothing is inside.
 */
export function clip(from, to, range) {
  const first = range.days[0];
  const last = range.days.at(-1);
  const a = keyOf(from);
  const b = to ? keyOf(to) : last;
  if (b < first || a > last || b < a) return null;
  return { fromKey: a < first ? first : a, toKey: b > last ? last : b };
}

export default { KINDS, VIEWS, MIN_YEAR, MAX_YEAR, keyOf, rangeFor, parseView, parseDay, parseKinds, clip, todayKey, mondayOf, addDays, keyToDate, dateToKey, isDayKey };
