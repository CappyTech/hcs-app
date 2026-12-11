/**
 * What to change in the Staffology pay run, worked out from attendance.
 *
 * Payroll is run in Staffology. A new run arrives filled in with each person's
 * defaults, and the weekly job is to correct the people whose week was not the
 * default. This lists those people and the figure to change to. It works
 * against the open run, or before the run is opened against each person's
 * Staffology defaults. Nothing is stored and nothing is written to Staffology.
 *
 * Where a figure cannot be trusted (leave in the period, no pay basis, a day
 * with no hours, a person who is not linked) the row says "check by hand" and
 * suggests nothing.
 */
import { formatInTimeZone, fromZonedTime } from 'date-fns-tz';
import mdb from './mongooseDatabaseService.js';
import logger from '../../services/loggerService.js';
import { isStaffologyMode } from '../../services/staffologyModeService.js';
import { employeesByPayrollCode, payrollName, payFrequency } from './payrollProviderService.js';

const TZ = 'Europe/London';

export const HOURS_TOLERANCE = 0.25;
export const RATE_TOLERANCE = 0.01;
export const WORK_TYPES = ['work', 'training'];
export const LEAVE_TYPES = ['holiday', 'sick', 'leave'];
/** Counted before approval finishes: the run is set while days are still being sorted. */
export const COUNTED_STATUSES = ['planned', 'pending', 'site-approved', 'approved'];
export const UNSORTED_STATUSES = ['planned', 'pending'];
const PERIOD_DAYS = 7;

const dayKey = (d) => (d ? formatInTimeZone(new Date(d), TZ, 'yyyy-MM-dd') : null);
const addDays = (key, n) => {
  const [y, m, d] = key.split('-').map(Number);
  return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10);
};
const normCode = (c) => (c == null ? '' : String(c).trim().toLowerCase());
const idOf = (x) => (x == null ? '' : String(x._id || x));
/** A number from a plain value or a Decimal128; null when there is none. */
const toNum = (v) => {
  if (v == null || v === '') return null;
  const n = Number(typeof v === 'object' ? v.toString() : v);
  return Number.isFinite(n) ? n : null;
};
const positive = (v) => { const n = toNum(v); return n != null && n > 0 ? n : null; };
const round2 = (n) => Math.round(n * 100) / 100;
const onSchedule = (x, schedule) => (x?.PayPeriod || '') === schedule;

/**
 * The pay period to show for the week on the page (pure).
 *
 * An open run whose dates overlap the week wins. Otherwise the period after
 * the latest run (the day after it ended, seven days long) when that overlaps
 * the week: the run that has not been opened yet.
 */
export function pickPeriod({ entries = [], weekDays = [], schedule = 'Weekly' } = {}) {
  const weekFrom = weekDays[0];
  const weekTo = weekDays[weekDays.length - 1];
  if (!weekFrom || !weekTo) return null;
  const overlaps = (p) => p.from <= weekTo && p.to >= weekFrom;

  const runs = new Map();
  for (const e of entries) {
    if (!onSchedule(e, schedule)) continue;
    const from = dayKey(e.StartDate);
    const to = dayKey(e.EndDate);
    if (!from || !to) continue;
    const key = `${from}_${to}`;
    const run = runs.get(key) || { from, to, key, open: false };
    if (e.IsClosed !== true) run.open = true;
    runs.set(key, run);
  }
  const all = [...runs.values()];
  if (!all.length) return null;

  const open = all.filter((r) => r.open && overlaps(r)).sort((a, b) => b.from.localeCompare(a.from))[0];
  if (open) return { from: open.from, to: open.to, state: 'open', key: open.key };

  const latest = all.sort((a, b) => b.to.localeCompare(a.to))[0];
  const from = addDays(latest.to, 1);
  const next = { from, to: addDays(from, PERIOD_DAYS - 1) };
  return overlaps(next) ? { ...next, state: 'preview', key: `${next.from}_${next.to}` } : null;
}

/** One person's attendance inside the period. */
function summarise(records = []) {
  const live = records.filter((r) => r.status !== 'rejected');
  const work = live.filter((r) => WORK_TYPES.includes(r.type || 'work') && COUNTED_STATUSES.includes(r.status));
  const leaveDays = live
    .filter((r) => LEAVE_TYPES.includes(r.type))
    .map((r) => ({ day: r.day, type: r.type }))
    .sort((a, b) => a.day.localeCompare(b.day));
  return {
    days: new Set(work.map((r) => r.day)).size,
    hours: round2(work.reduce((s, r) => s + (positive(r.hoursWorked) || 0), 0)),
    missingHours: work.filter((r) => !positive(r.hoursWorked)).length,
    unsorted: new Set(work.filter((r) => UNSORTED_STATUSES.includes(r.status)).map((r) => r.day)).size,
    leaveDays,
  };
}

/**
 * Compare what Staffology has with attendance for one pay period (pure).
 *
 * @param {object} args
 * @param {{from: string, to: string, state: 'open'|'preview'}} args.period
 * @param {object[]} args.entries - Staffology pay run entries
 * @param {object[]} args.payrollEmployees - Staffology employees
 * @param {object[]} args.employees - hcs-app employees
 * @param {object[]} args.attendance - attendance records (employeeId, date, type, status, hoursWorked)
 * @returns {{period, rows: object[], counts: {change, check, total}, lastSyncedAt: Date|null}}
 */
export function checkPeriod({ period, entries = [], payrollEmployees = [], employees = [], attendance = [], schedule = 'Weekly' } = {}) {
  const byCode = employeesByPayrollCode(employees);
  const payrollByCode = new Map(payrollEmployees.map((p) => [normCode(p.PayrollCode), p]).filter(([c]) => c));

  const records = new Map();
  for (const r of attendance) {
    const day = dayKey(r.date);
    const who = idOf(r.employeeId);
    if (!who || !day || day < period.from || day > period.to) continue;
    if (!records.has(who)) records.set(who, []);
    records.get(who).push({ ...r, day });
  }

  // Who Staffology has, or will have, in this run.
  const subjects = period.state === 'open'
    ? entries.filter((e) => onSchedule(e, schedule) && dayKey(e.StartDate) === period.from && dayKey(e.EndDate) === period.to)
    : payrollEmployees.filter((p) => p.Status === 'Current' && onSchedule(p, schedule));

  const rows = [];
  const seen = new Set();
  const push = (row) => rows.push({ from: null, to: null, rateDiffers: null, leaveDays: [], unsorted: 0, missingHours: 0, basis: null, ...row });

  for (const s of subjects) {
    const employee = byCode.get(normCode(s.PayrollCode));
    const who = { name: employee?.name || payrollName(s) || s.PayrollCode || 'Unknown', payrollCode: s.PayrollCode || null, employeeUuid: employee?.uuid || null };
    if (!employee) {
      push({ ...who, kind: 'unlinked', action: 'check' });
      continue;
    }
    seen.add(idOf(employee));

    const a = summarise(records.get(idOf(employee)));
    const basis = s.PayBasis === 'Hourly' ? 'hours' : s.PayBasis === 'Daily' ? 'days' : null;
    const theirs = positive(s.PayAmountMultiplier);
    const worked = a.days > 0;
    const common = { ...who, basis, from: theirs, unsorted: a.unsorted };

    if (a.leaveDays.length) { push({ ...common, kind: 'leave', action: 'check', leaveDays: a.leaveDays }); continue; }
    if (!basis || theirs == null) {
      // Nothing to compare and nothing recorded: nothing to say.
      if (worked) push({ ...common, kind: 'no-basis', action: 'check' });
      continue;
    }
    if (!worked) { push({ ...common, kind: 'no-attendance', action: 'change', to: 0 }); continue; }
    if (basis === 'hours' && a.missingHours) { push({ ...common, kind: 'no-hours', action: 'check', missingHours: a.missingHours }); continue; }

    const ours = basis === 'hours' ? a.hours : a.days;
    const differs = basis === 'hours' ? Math.abs(theirs - ours) > HOURS_TOLERANCE : theirs !== ours;
    const rateTheirs = positive(basis === 'hours' ? s.BaseHourlyRate : s.BaseDailyRate);
    const rateOurs = positive(basis === 'hours' ? employee.hourlyRate : employee.dailyRate);
    const rateDiffers = rateTheirs != null && rateOurs != null && Math.abs(rateTheirs - rateOurs) > RATE_TOLERANCE
      ? { from: rateTheirs, to: rateOurs }
      : null;

    if (differs) push({ ...common, kind: basis === 'hours' ? 'change-hours' : 'change-days', action: 'change', to: ours, rateDiffers });
    else if (rateDiffers) push({ ...common, kind: 'rate', action: 'change', to: ours, rateDiffers });
  }

  // People with attendance whom Staffology does not have in this run.
  for (const e of employees) {
    const who = idOf(e);
    if (seen.has(who) || !records.has(who)) continue;
    const a = summarise(records.get(who));
    if (!a.days) continue;
    const theirs = payrollByCode.get(normCode(e?.payroll?.payrollId));
    if (theirs?.PayPeriod && !onSchedule(theirs, schedule)) continue; // paid on another schedule
    push({ name: e.name || 'Unknown', payrollCode: e?.payroll?.payrollId || null, employeeUuid: e.uuid || null, kind: 'not-in-run', action: 'change', unsorted: a.unsorted });
  }

  rows.sort((x, y) => (x.action === y.action ? x.name.localeCompare(y.name) : x.action === 'change' ? -1 : 1));
  const change = rows.filter((r) => r.action === 'change').length;
  const synced = subjects.map((s) => (s.SyncedAt ? new Date(s.SyncedAt).getTime() : 0)).filter(Boolean);

  return {
    period,
    rows,
    counts: { change, check: rows.length - change, total: rows.length },
    lastSyncedAt: synced.length ? new Date(Math.max(...synced)) : null,
  };
}

const EMPTY = { period: null, rows: [], counts: { change: 0, check: 0, total: 0 }, lastSyncedAt: null };
/** How far either side of the week a run may end and still matter. */
const LOOK_DAYS = 21;

/**
 * The changes for the week on the weekly attendance page.
 *
 * Null when there is nothing to show at all: not in Staffology mode, not paid
 * weekly, the Staffology data is not loaded, or a read failed (logged, so the
 * page still opens). Attendance is read for the pay period's own dates, which
 * are not the page's week.
 */
export async function loadForWeek({ weekDays = [], db = mdb, staffologyOn = isStaffologyMode, schedule = payFrequency(), log = logger } = {}) {
  if (!staffologyOn() || schedule !== 'Weekly') return null;
  const Entry = db.STAFFOLOGY?.payrollpayrunentry;
  const PayrollEmployee = db.STAFFOLOGY?.payrollemployee;
  const Employee = db.INTERNAL?.employee;
  const Attendance = db.INTERNAL?.attendance;
  const weekFrom = weekDays[0];
  const weekTo = weekDays[weekDays.length - 1];
  if (!Entry || !PayrollEmployee || !Employee || !Attendance || !weekFrom || !weekTo) return null;

  try {
    const entries = await Entry.find({
      PayPeriod: schedule,
      EndDate: { $gte: fromZonedTime(addDays(weekFrom, -LOOK_DAYS), TZ), $lte: fromZonedTime(addDays(weekTo, LOOK_DAYS), TZ) },
    }).select('ExternalId PayrollCode EmployeeName PayPeriod StartDate EndDate IsClosed PayBasis BaseHourlyRate BaseDailyRate PayAmountMultiplier SyncedAt').lean();

    const period = pickPeriod({ entries, weekDays, schedule });
    if (!period) return { ...EMPTY };

    const [payrollEmployees, employees, attendance] = await Promise.all([
      PayrollEmployee.find({}).select('PayrollCode FirstName LastName Status PayPeriod PayBasis BaseHourlyRate BaseDailyRate PayAmountMultiplier SyncedAt').lean(),
      Employee.find({}).select('name uuid status hourlyRate dailyRate payroll.payrollId').lean(),
      Attendance.find({
        employeeId: { $ne: null },
        date: { $gte: fromZonedTime(period.from, TZ), $lte: fromZonedTime(`${period.to}T23:59:59.999`, TZ) },
      }).select('employeeId date type status hoursWorked').lean(),
    ]);
    return checkPeriod({ period, entries, payrollEmployees, employees, attendance, schedule });
  } catch (err) {
    log.warn(`[openRunCheckService] could not work out the Staffology changes: ${err?.message || err}`);
    return null;
  }
}

export default { pickPeriod, checkPeriod, loadForWeek };
