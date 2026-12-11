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

/** An entry the latest sync of its run did not see again is this much older than the rest. */
const STALE_MS = 10 * 60 * 1000;
const syncedMs = (x) => (x?.SyncedAt ? new Date(x.SyncedAt).getTime() : 0);

/**
 * The pay period to show for the week on the page (pure).
 *
 * A week shows the one period that ENDS in it: the run that is opened once the
 * week's attendance is sorted. A week touches two periods, and the other one
 * is mostly next week's plan.
 *
 * - `open`: that period has a run with an entry not yet closed.
 * - `closed`: its run is closed. Nothing is compared.
 * - `preview`: no run yet, and the period follows on from the latest run (the
 *   day after it ended, seven days long).
 */
export function pickPeriod({ entries = [], weekDays = [], schedule = 'Weekly' } = {}) {
  const weekFrom = weekDays[0];
  const weekTo = weekDays[weekDays.length - 1];
  if (!weekFrom || !weekTo) return null;
  const endsInWeek = (p) => p.to >= weekFrom && p.to <= weekTo;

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

  const here = all.filter(endsInWeek).sort((a, b) => b.from.localeCompare(a.from));
  const run = here.find((r) => r.open) || here[0];
  if (run) return { from: run.from, to: run.to, state: run.open ? 'open' : 'closed', key: run.key };

  const latest = all.filter((r) => r.to < weekFrom).sort((a, b) => b.to.localeCompare(a.to))[0];
  if (!latest) return null;
  const from = addDays(latest.to, 1);
  const next = { from, to: addDays(from, PERIOD_DAYS - 1) };
  return endsInWeek(next) ? { ...next, state: 'preview', key: `${next.from}_${next.to}` } : null;
}

/** One person's attendance inside the period, with leave recorded elsewhere added in. */
function summarise(records = [], otherLeave = []) {
  const live = records.filter((r) => r.status !== 'rejected');
  const work = live.filter((r) => WORK_TYPES.includes(r.type || 'work') && COUNTED_STATUSES.includes(r.status));
  const leave = new Map();
  for (const r of live) if (LEAVE_TYPES.includes(r.type)) leave.set(r.day, r.type);
  for (const l of otherLeave) if (!leave.has(l.day)) leave.set(l.day, l.type);
  const withHours = new Set(work.filter((r) => positive(r.hoursWorked)).map((r) => r.day));
  const days = new Set(work.map((r) => r.day));
  return {
    days: days.size,
    hours: round2(work.reduce((s, r) => s + (positive(r.hoursWorked) || 0), 0)),
    missingHours: [...days].filter((d) => !withHours.has(d)).length,
    unsorted: new Set(work.filter((r) => UNSORTED_STATUSES.includes(r.status)).map((r) => r.day)).size,
    leaveDays: [...leave].map(([day, type]) => ({ day, type })).sort((a, b) => a.day.localeCompare(b.day)),
  };
}

/**
 * Compare what Staffology has with attendance for one pay period (pure).
 *
 * @param {object} args
 * @param {{from: string, to: string, state: 'open'|'preview'|'closed'}} args.period
 * @param {object[]} args.entries - Staffology pay run entries
 * @param {object[]} args.payrollEmployees - Staffology employees
 * @param {object[]} args.employees - hcs-app employees
 * @param {object[]} args.attendance - attendance records (employeeId, date, type, status, hoursWorked)
 * @param {object[]} [args.leave] - leave recorded outside attendance: { employeeId, from, to|null, type } in day keys
 * @param {object[]} [args.closures] - bank holidays and company days: { day, title }
 * @returns {{period, rows: object[], counts: {change, check, total}, closures: object[], lastSyncedAt: Date|null}}
 */
export function checkPeriod({ period, entries = [], payrollEmployees = [], employees = [], attendance = [], leave = [], closures = [], schedule = 'Weekly' } = {}) {
  const inPeriod = closures.filter((c) => c?.day >= period.from && c.day <= period.to).sort((a, b) => a.day.localeCompare(b.day));
  if (period.state === 'closed') {
    return { period, rows: [], counts: { change: 0, check: 0, total: 0 }, closures: inPeriod, lastSyncedAt: null };
  }

  const byCode = employeesByPayrollCode(employees);
  // A payroll code held by two hcs-app employees cannot be compared safely.
  const codeCount = new Map();
  for (const e of employees) {
    const c = normCode(e?.payroll?.payrollId);
    if (c) codeCount.set(c, (codeCount.get(c) || 0) + 1);
  }
  const payrollByCode = new Map(payrollEmployees.map((p) => [normCode(p.PayrollCode), p]).filter(([c]) => c));

  const records = new Map();
  for (const r of attendance) {
    const day = dayKey(r.date);
    const who = idOf(r.employeeId);
    if (!who || !day || day < period.from || day > period.to) continue;
    if (!records.has(who)) records.set(who, []);
    records.get(who).push({ ...r, day });
  }

  const periodDays = [];
  for (let d = period.from; d <= period.to; d = addDays(d, 1)) periodDays.push(d);
  const otherLeave = new Map();
  for (const l of leave) {
    const who = idOf(l?.employeeId);
    if (!who || !l.from) continue;
    for (const day of periodDays) {
      if (day < l.from || (l.to && day > l.to)) continue;
      if (!otherLeave.has(who)) otherLeave.set(who, []);
      otherLeave.get(who).push({ day, type: l.type || 'leave' });
    }
  }

  // Who Staffology has, or will have, in this run.
  let subjects;
  const seen = new Set();
  const markSeen = (x) => {
    const c = normCode(x.PayrollCode);
    for (const e of employees) if (c && normCode(e?.payroll?.payrollId) === c) seen.add(idOf(e));
  };
  if (period.state === 'open') {
    const run = entries.filter((e) => onSchedule(e, schedule) && dayKey(e.StartDate) === period.from && dayKey(e.EndDate) === period.to);
    const open = run.filter((e) => e.IsClosed !== true);
    // An entry the latest sync did not see again was taken out of the run in Staffology.
    const newest = Math.max(0, ...open.map(syncedMs));
    subjects = open.filter((e) => !syncedMs(e) || newest - syncedMs(e) <= STALE_MS);
    // Paid in a closed run on these dates, or taken out: not "not in the run".
    for (const e of run) if (!subjects.includes(e)) markSeen(e);
  } else {
    subjects = payrollEmployees.filter((p) => p.Status === 'Current' && onSchedule(p, schedule));
  }
  const perCode = new Map();
  for (const s of subjects) {
    const c = normCode(s.PayrollCode);
    perCode.set(c, (perCode.get(c) || 0) + 1);
  }

  const rows = [];
  const done = new Set();
  const push = (row) => rows.push({ from: null, to: null, rateDiffers: null, leaveDays: [], unsorted: 0, missingHours: 0, basis: null, ...row });

  for (const s of subjects) {
    const code = normCode(s.PayrollCode);
    const employee = byCode.get(code);
    const who = { name: employee?.name || payrollName(s) || s.PayrollCode || 'Unknown', payrollCode: s.PayrollCode || null, employeeUuid: employee?.uuid || null };
    if (!employee) {
      push({ ...who, kind: 'unlinked', action: 'check' });
      continue;
    }
    if (perCode.get(code) > 1 || codeCount.get(code) > 1) {
      markSeen(s);
      if (!done.has(code)) push({ ...who, kind: 'duplicate', action: 'check' });
      done.add(code);
      continue;
    }
    seen.add(idOf(employee));

    const a = summarise(records.get(idOf(employee)), otherLeave.get(idOf(employee)));
    const basis = s.PayBasis === 'Hourly' ? 'hours' : s.PayBasis === 'Daily' ? 'days' : null;
    // Salaried: a set pay basis that is neither. Attendance does not set their pay.
    if (!basis && s.PayBasis) continue;
    const theirs = positive(s.PayAmountMultiplier);
    const worked = a.days > 0;
    const common = { ...who, basis, from: theirs, unsorted: a.unsorted };

    if (a.leaveDays.length) { push({ ...common, kind: 'leave', action: 'check', leaveDays: a.leaveDays }); continue; }
    if (!basis || theirs == null) {
      // Nothing to compare and nothing recorded: nothing to say.
      if (worked) push({ ...common, kind: 'no-basis', action: 'check' });
      continue;
    }
    if (basis === 'hours' && a.missingHours) { push({ ...common, kind: 'no-hours', action: 'check', missingHours: a.missingHours }); continue; }

    const ours = !worked ? 0 : basis === 'hours' ? a.hours : a.days;
    const differs = basis === 'hours' ? Math.abs(theirs - ours) > HOURS_TOLERANCE : theirs !== ours;
    const rateTheirs = positive(basis === 'hours' ? s.BaseHourlyRate : s.BaseDailyRate);
    const rateOurs = positive(basis === 'hours' ? employee.hourlyRate : employee.dailyRate);
    const rateDiffers = rateTheirs != null && rateOurs != null && Math.abs(rateTheirs - rateOurs) > RATE_TOLERANCE
      ? { from: rateTheirs, to: rateOurs }
      : null;

    if (differs && inPeriod.length) {
      // How a bank holiday or shutdown day is paid is not something attendance knows.
      push({ ...common, kind: 'closure', action: 'check', to: ours, rateDiffers });
    } else if (!worked) push({ ...common, kind: 'no-attendance', action: 'change', to: 0 });
    else if (differs) push({ ...common, kind: basis === 'hours' ? 'change-hours' : 'change-days', action: 'change', to: ours, rateDiffers });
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
  // The oldest, so a figure that was not refreshed is never hidden behind a fresh time.
  const synced = subjects.map(syncedMs).filter(Boolean);

  return {
    period,
    rows,
    counts: { change, check: rows.length - change, total: rows.length },
    closures: inPeriod,
    lastSyncedAt: synced.length ? new Date(Math.min(...synced)) : null,
  };
}

const EMPTY = { period: null, rows: [], counts: { change: 0, check: 0, total: 0 }, closures: [], lastSyncedAt: null };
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
    if (period.state === 'closed') return checkPeriod({ period });

    const lo = fromZonedTime(period.from, TZ);
    const hi = fromZonedTime(`${period.to}T23:59:59.999`, TZ);
    const read = (Model, filter, fields) => (Model ? Model.find(filter).select(fields).lean() : []);
    const overlapping = { startDate: { $lte: hi }, $or: [{ endDate: null }, { endDate: { $gte: lo } }] };

    const [payrollEmployees, employees, attendance, holidayRequests, absences, familyLeave, bankHolidays, companyDays] = await Promise.all([
      PayrollEmployee.find({}).select('PayrollCode FirstName LastName Status PayPeriod PayBasis BaseHourlyRate BaseDailyRate PayAmountMultiplier SyncedAt').lean(),
      Employee.find({}).select('name uuid status hourlyRate dailyRate payroll.payrollId').lean(),
      Attendance.find({
        employeeId: { $ne: null },
        date: { $gte: lo, $lte: hi },
      }).select('employeeId date type status hoursWorked').lean(),
      // Leave is not always an attendance row: approved holiday, sickness and
      // family leave each have their own records.
      read(db.INTERNAL.holidayRequest, { status: 'approved', ...overlapping }, 'employeeId startDate endDate leaveType'),
      read(db.INTERNAL.absenceRecord, overlapping, 'employeeId startDate endDate'),
      read(db.INTERNAL.familyLeave, overlapping, 'employeeId startDate endDate'),
      read(db.INTERNAL.holiday, { division: 'england-and-wales', date: { $gte: period.from, $lte: period.to } }, 'date title'),
      read(db.INTERNAL.holidayCustom, { date: { $gte: lo, $lte: hi } }, 'date title'),
    ]);
    const span = (type) => (r) => ({ employeeId: r.employeeId, from: dayKey(r.startDate), to: r.endDate ? dayKey(r.endDate) : null, type });
    const leave = [...holidayRequests.map(span('holiday')), ...absences.map(span('sick')), ...familyLeave.map(span('family leave'))];
    const closures = [
      ...bankHolidays.map((h) => ({ day: h.date, title: h.title })),
      ...companyDays.map((h) => ({ day: dayKey(h.date), title: h.title })),
    ].filter((c, i, all) => c.day && all.findIndex((x) => x.day === c.day) === i);
    return checkPeriod({ period, entries, payrollEmployees, employees, attendance, leave, closures, schedule });
  } catch (err) {
    log.warn(`[openRunCheckService] could not work out the Staffology changes: ${err?.message || err}`);
    return null;
  }
}

export default { pickPeriod, checkPeriod, loadForWeek };
