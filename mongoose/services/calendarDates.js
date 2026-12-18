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

export const isDayKey = (s) => KEY.test(String(s || ''))
  && !Number.isNaN(Date.parse(`${s}T00:00:00Z`))
  && dateToKey(keyToDate(s)) === s;

/** Today as a day key, in UK time. */
export function todayKey(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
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
  for (let k = first; k <= last; k = addDays(k, 1)) days.push(k);
  return { from: keyToDate(first), to: keyToDate(addDays(last, 1)), days };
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
  const a = dateToKey(from);
  const b = to ? dateToKey(to) : last;
  if (b < first || a > last || b < a) return null;
  return { fromKey: a < first ? first : a, toKey: b > last ? last : b };
}

export default { KINDS, VIEWS, rangeFor, parseView, parseDay, parseKinds, clip, todayKey, mondayOf, addDays, keyToDate, dateToKey, isDayKey };
