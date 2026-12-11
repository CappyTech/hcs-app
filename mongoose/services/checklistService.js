/**
 * Starter and leaver checklists worked out from the records.
 *
 * A step is done when the app's own records say so; only the steps the app
 * cannot see (HAND_STEPS) are ticked by hand. Each done step says where the
 * answer came from, each open one links to where it gets done.
 *
 * stepStates, progress and tickStep are pure. loadFacts reads what the
 * worked-out steps need for one person; a wrong source is one entry in
 * SOURCES to correct.
 */
import mdb from './mongooseDatabaseService.js';
import { linkTo, linkToList } from '../../services/linkService.js';
import { stepsFor, HAND_STEPS } from '../models/mongoose/INTERNAL/employeeChecklist.js';
import { dayText } from './hrPersonService.js';

const section = (key) => (e) => linkTo('employee', e.uuid, 'update', { section: key });
const personPath = (e) => linkTo('employee', e.uuid);

/**
 * Worked-out steps: done(facts) → bool, `source` shown once done, and where
 * an open one gets done (`href(employee)`, `hrefLabel`).
 * facts: { employee, user, companyInduction, trainingRecords, vehicles, holiday }
 */
const SOURCES = {
  writtenStatementIssued: {
    done: (f) => !!f.employee?.writtenStatement?.issuedDate,
    source: 'from the contract card', href: section('contract'), hrefLabel: 'Record the issued date',
  },
  rightToWorkChecked: {
    done: (f) => !!(f.employee?.rightToWork?.documentType && f.employee?.rightToWork?.checkedDate),
    source: 'from the right to work card', href: section('right-to-work'), hrefLabel: 'Record the check',
  },
  starterDetailsToPayroll: {
    done: (f) => { const p = f.employee?.payroll || {}; return !!(p.niNumber && p.payeStartDate && p.starterDeclaration); },
    source: 'from the payroll card', href: section('payroll'), hrefLabel: 'Add NI number, PAYE start date and starter declaration',
  },
  emergencyContact: {
    done: (f) => !!(String(f.employee?.contactName || '').trim() && String(f.employee?.contactNumber || '').trim()),
    source: 'from the personal card', href: section('personal'), hrefLabel: 'Add the emergency contact',
  },
  inductionDone: {
    done: (f) => !!f.companyInduction,
    source: 'from the induction records', href: () => '/inductions/record?kind=company', hrefLabel: 'Record the company induction',
  },
  trainingRecorded: {
    done: (f) => (f.trainingRecords || 0) > 0,
    source: 'from the training and cards records',
    href: (e) => linkTo('trainingRecord', null, 'create', { query: { employeeId: e.uuid, returnTo: personPath(e) } }),
    hrefLabel: 'Add a card or training record',
  },
  accountCreated: {
    done: (f) => !!f.user,
    source: 'from the linked user account', href: () => linkToList('user'), hrefLabel: 'Create or link their account',
  },
  resignationRecorded: {
    done: (f) => !!f.employee?.leaving?.noticeGivenDate,
    source: 'from the leaving card', href: section('leaving'), hrefLabel: 'Record the notice date',
  },
  vehicleReturned: {
    done: (f) => !(f.vehicles > 0),
    source: 'from the vehicle records: none assigned',
    href: (e) => `${linkToList('vehicle')}?f_employeeId=${encodeURIComponent(e.uuid)}`, hrefLabel: 'See the vehicles assigned',
  },
  accountDisabled: {
    done: (f) => !f.user || !!f.user.archivedAt,
    source: 'from the user account: it can no longer sign in', href: () => linkToList('user'), hrefLabel: 'Archive their account',
    note: 'Email is outside the app: close that mailbox where it is hosted.',
  },
};

export const isHandStep = (key) => HAND_STEPS.includes(key);

const num = (n) => Number(n?.toString?.() ?? n) || 0;

/** One entry per step of the checklist's type, in order. */
export function stepStates(checklist, facts = {}, now = new Date()) {
  const employee = facts.employee || {};
  return Object.entries(stepsFor(checklist?.type)).map(([key, label]) => {
    if (isHandStep(key)) {
      const t = checklist?.ticks?.[key];
      const done = !!t?.at;
      const state = { key, label, hand: true, done };
      if (done) state.source = `ticked${t.byName ? ` by ${t.byName}` : ''} on ${dayText(t.at, now)}`;
      if (key === 'holidaySettled' && facts.holiday) {
        state.note = `Latest holiday period: ${num(facts.holiday.accruedDays)} days accrued, ${num(facts.holiday.takenDays)} taken.`;
      }
      return state;
    }
    const src = SOURCES[key];
    const done = !!src.done(facts);
    const state = { key, label, hand: false, done };
    if (done) state.source = src.source;
    else if (employee.uuid) { state.href = src.href(employee); state.hrefLabel = src.hrefLabel; }
    if (src.note) state.note = src.note;
    return state;
  });
}

export function progress(states = []) {
  const done = states.filter((s) => s.done).length;
  return { done, total: states.length, open: states.length - done, complete: states.length > 0 && done === states.length };
}

/** Tick or untick a hand step on the document (the caller saves it). */
export function tickStep(checklist, key, done, user, now = new Date()) {
  if (!Object.hasOwn(stepsFor(checklist?.type), key)) throw new Error(`"${key}" is not a step on this checklist.`);
  if (!isHandStep(key)) throw new Error('This step is worked out from the records and cannot be ticked by hand.');
  if (!checklist.ticks) checklist.ticks = {};
  checklist.ticks[key] = done
    ? { at: now, by: user?._id || null, byName: user?.username || user?.email || null }
    : { at: null, by: null, byName: null };
  return checklist;
}

/**
 * Stamp the completed date the first time every step is done. A finished
 * checklist stays finished: a later change to a record (a new vehicle, a
 * re-linked account) does not reopen it. Returns the completed date or null.
 */
export async function syncCompletion(checklist, states, Checklist = mdb.INTERNAL?.employeeChecklist, now = new Date()) {
  if (checklist.completedDate) return checklist.completedDate;
  if (!progress(states).complete || !Checklist) return null;
  await Checklist.updateOne({ _id: checklist._id, completedDate: null }, { $set: { completedDate: now } });
  return now;
}

const EMPLOYEE_FIELDS = 'uuid name hireDate contactName contactNumber writtenStatement rightToWork payroll.niNumber payroll.payeStartDate payroll.starterDeclaration leaving contract.startDate';

/** What the worked-out steps need to know about one person. */
export async function loadFacts(employeeId) {
  const I = mdb.INTERNAL || {};
  const own = { employeeId };
  const [employee, user, induction, trainingRecords, vehicles, holiday] = await Promise.all([
    I.employee?.findOne({ _id: employeeId }).select(EMPLOYEE_FIELDS).lean() ?? null,
    I.user?.findOne(own).select('uuid archivedAt').lean() ?? null,
    I.induction?.findOne({ ...own, kind: 'company' }).select('_id').lean() ?? null,
    I.trainingRecord?.countDocuments(own) ?? 0,
    I.vehicle?.countDocuments(own) ?? 0,
    I.employeeHoliday?.findOne(own).select('accruedDays takenDays').sort({ periodStart: -1 }).lean() ?? null,
  ]);
  return { employee, user, companyInduction: !!induction, trainingRecords, vehicles, holiday };
}

/** Steps and progress for a stored checklist, stamping completion if it is due. */
export async function describe(checklist, now = new Date()) {
  const facts = await loadFacts(checklist.employeeId);
  const steps = stepStates(checklist, facts, now);
  const completedDate = await syncCompletion(checklist, steps, undefined, now);
  return { steps, progress: progress(steps), facts, completedDate };
}

/** A starter checklist for someone just added, dated to their start. One per person. */
export async function startStarterChecklist(employee, Checklist = mdb.INTERNAL?.employeeChecklist) {
  if (!employee?._id || !Checklist) return null;
  const has = await Checklist.findOne({ employeeId: employee._id, type: 'Starter' }).select('_id').lean();
  if (has) return null;
  return Checklist.create({ employeeId: employee._id, type: 'Starter', dueDate: employee.contract?.startDate || employee.hireDate || null });
}

export default { stepStates, progress, tickStep, syncCompletion, loadFacts, describe, startStarterChecklist, isHandStep };
