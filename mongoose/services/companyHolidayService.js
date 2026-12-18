/**
 * companyHolidayService — adding and removing company holidays a day at a time.
 *
 * A company holiday (INTERNAL.holidayCustom) is one record per date. Everything
 * that reads them (weekly attendance, payroll checks, the Holiday overview, the
 * holiday notice) works by date, so a shutdown is stored as one record per
 * day. This service is the quick way in: a From–To run of days, or a month
 * calendar where days are ticked and unticked.
 *
 * Dates are day keys ("YYYY-MM-DD"). Records are saved at UTC midnight, the
 * same as the record form's date input.
 */
import mdb from './mongooseDatabaseService.js';
import { archiveRecord } from './archiveService.js';

const DAY_MS = 24 * 60 * 60 * 1000;
const KEY = /^\d{4}-\d{2}-\d{2}$/;
const MONTH = /^\d{4}-\d{2}$/;
// A run longer than this is almost certainly a mistyped year.
export const MAX_DAYS = 62;

export const isDayKey = (s) => KEY.test(String(s || '')) && !Number.isNaN(Date.parse(`${s}T00:00:00Z`))
  && new Date(`${s}T00:00:00Z`).toISOString().slice(0, 10) === s;
export const isMonthKey = (s) => MONTH.test(String(s || '')) && Number(String(s).slice(5)) >= 1 && Number(String(s).slice(5)) <= 12;

export const keyToDate = (key) => new Date(`${key}T00:00:00Z`);
export const dateToKey = (d) => new Date(d).toISOString().slice(0, 10);
const weekdayOf = (key) => keyToDate(key).getUTCDay(); // 0 Sunday … 6 Saturday

/** This month as "YYYY-MM", in UK time. */
export function currentMonth(now = new Date()) {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London', year: 'numeric', month: '2-digit' }).format(now).slice(0, 7);
}

/** The month `n` months after `ym` ("YYYY-MM"). */
export function addMonths(ym, n) {
  const [y, m] = ym.split('-').map(Number);
  const d = new Date(Date.UTC(y, m - 1 + n, 1));
  return dateToKey(d).slice(0, 7);
}

/** Every day key from `from` to `to`, both included; weekends left out if asked. */
export function daysBetween(from, to, { skipWeekends = false } = {}) {
  if (!isDayKey(from) || !isDayKey(to)) return [];
  const start = keyToDate(from).getTime();
  const end = keyToDate(to).getTime();
  if (end < start) return [];
  const out = [];
  for (let t = start; t <= end; t += DAY_MS) {
    const key = dateToKey(t);
    const wd = weekdayOf(key);
    if (skipWeekends && (wd === 0 || wd === 6)) continue;
    out.push(key);
  }
  return out;
}

/**
 * A month laid out Monday to Sunday: weeks of seven cells, with null for the
 * days before the 1st and after the last.
 */
export function monthGrid(ym) {
  const [y, m] = ym.split('-').map(Number);
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const cells = [];
  const lead = (weekdayOf(`${ym}-01`) + 6) % 7; // Monday first
  for (let i = 0; i < lead; i += 1) cells.push(null);
  for (let d = 1; d <= last; d += 1) {
    const key = `${ym}-${String(d).padStart(2, '0')}`;
    const wd = weekdayOf(key);
    cells.push({ key, day: d, weekend: wd === 0 || wd === 6 });
  }
  while (cells.length % 7) cells.push(null);
  const weeks = [];
  for (let i = 0; i < cells.length; i += 7) weeks.push(cells.slice(i, i + 7));
  const label = new Intl.DateTimeFormat('en-GB', { timeZone: 'UTC', month: 'long', year: 'numeric' }).format(keyToDate(`${ym}-01`));
  return { ym, label, weeks };
}

/** Company holidays and England and Wales bank holidays from `from` to `to`, by day key. */
export async function holidaysBetween(from, to) {
  const custom = await mdb.INTERNAL.holidayCustom
    .find({ date: { $gte: keyToDate(from), $lt: new Date(keyToDate(to).getTime() + DAY_MS) } })
    .select('uuid title date notes')
    .lean();
  const bank = await mdb.INTERNAL.holiday
    .find({ division: 'england-and-wales', date: { $gte: from, $lte: to } })
    .select('title date')
    .lean();
  const company = new Map();
  for (const h of custom) {
    const key = dateToKey(h.date);
    if (!company.has(key)) company.set(key, []);
    company.get(key).push(h);
  }
  return { company, bank: new Map(bank.map((h) => [h.date, h.title])) };
}

/**
 * Add a company holiday on each of `days` that has none yet. Days that
 * already have one are left as they are.
 * @returns {{ created: string[], skipped: string[] }}
 */
export async function addDays({ title, notes, days }) {
  const name = String(title || '').trim();
  if (!name) throw new Error('A company holiday needs a title.');
  const wanted = [...new Set(days.filter(isDayKey))].sort();
  if (!wanted.length) return { created: [], skipped: [] };
  const { company } = await holidaysBetween(wanted[0], wanted[wanted.length - 1]);
  const created = [];
  const skipped = [];
  for (const key of wanted) {
    if (company.has(key)) { skipped.push(key); continue; }
    await new mdb.INTERNAL.holidayCustom({ title: name, date: keyToDate(key), notes: notes ? String(notes).trim() : undefined }).save();
    created.push(key);
  }
  return { created, skipped };
}

/**
 * Save the calendar for the days it showed: ticked days with no company
 * holiday get one (titled `title`), unticked days with one have it archived.
 * Days outside `shown` are never touched.
 * @returns {{ created: string[], archived: string[] }}
 */
export async function saveDays({ shown, ticked, title, user }) {
  const showDays = [...new Set(shown.filter(isDayKey))].sort();
  if (!showDays.length) return { created: [], archived: [] };
  const tick = new Set(ticked.filter((k) => showDays.includes(k)));
  const { company } = await holidaysBetween(showDays[0], showDays[showDays.length - 1]);

  const toAdd = [...tick].filter((k) => !company.has(k));
  if (toAdd.length && !String(title || '').trim()) throw new Error('Give the new days a title.');

  const archived = [];
  for (const key of showDays) {
    if (tick.has(key) || !company.has(key)) continue;
    for (const h of company.get(key)) await archiveRecord(mdb.INTERNAL.holidayCustom, h.uuid, user);
    archived.push(key);
  }
  const { created } = toAdd.length ? await addDays({ title, days: toAdd }) : { created: [] };
  return { created, archived };
}

export default {
  MAX_DAYS, isDayKey, isMonthKey, keyToDate, dateToKey, currentMonth, addMonths, daysBetween, monthGrid, holidaysBetween, addDays, saveDays,
};
