/**
 * HR records on the person: what the employee page shows and starts.
 *
 *   recordMenu       the "Record" menu: one entry per HR record the viewer may
 *                    create, each opening its form with the person already set
 *   openHrRows       what is open for the person right now, each row with its
 *                    next action (the live HR card)
 *   historyRows      the lists of past records, narrowed to the person by
 *                    their public id (never the database id)
 *   leaverChecklistNeeded / startLeaverChecklist
 *                    a last working day saved for the first time starts the
 *                    leaver checklist
 *   afterCreatePath  where a create form opened from a person goes back to
 *
 * Everything here but startLeaverChecklist is pure: the employee config
 * (listControllerConfig) loads the rows the viewer may see and passes them in.
 */
import { linkTo, linkToList } from '../../services/linkService.js';
import { safeReturnPath } from '../../services/returnToService.js';
import { stepsFor } from '../models/mongoose/INTERNAL/employeeChecklist.js';

// The HR records kept against a person, in the order they are listed.
// `action` is the Record menu entry; a record with none is history only.
export const PERSON_HR_RECORDS = Object.freeze([
  { model: 'absenceRecord', label: 'Sickness absence', icon: 'bi-thermometer-half', action: 'Record sickness' },
  { model: 'familyLeave', label: 'Family leave', icon: 'bi-balloon-heart', action: 'Record family leave' },
  { model: 'employeeReview', label: 'Reviews', icon: 'bi-clipboard-check', action: 'Record a review' },
  { model: 'hrCase', label: 'Disciplinary & grievance', icon: 'bi-shield-exclamation', action: 'Open a case' },
  { model: 'healthSurveillance', label: 'Health surveillance', icon: 'bi-heart-pulse', action: 'Record a health check' },
  { model: 'employeeChecklist', label: 'Starter & leaver checklists', icon: 'bi-list-check', action: 'Start a checklist' },
  { model: 'trainingRecord', label: 'Training & cards', icon: 'bi-person-vcard' },
]);

const DAY = 864e5;
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** "Mon 7 Dec", with the year when it is not this one. Dates are whole days (UTC). */
export function dayText(date, now = new Date(), { weekday = true } = {}) {
  const d = new Date(date);
  const text = `${weekday ? `${WEEKDAYS[d.getUTCDay()]} ` : ''}${d.getUTCDate()} ${MONTHS[d.getUTCMonth()]}`;
  return d.getUTCFullYear() === new Date(now).getUTCFullYear() ? text : `${text} ${d.getUTCFullYear()}`;
}

const personPath = (employee) => linkTo('employee', employee.uuid);

/** A create form for `model` with the person set, coming back to their page. */
export function createFor(model, employee, extra = {}) {
  return linkTo(model, null, 'create', { query: { employeeId: employee.uuid, ...extra, returnTo: personPath(employee) } });
}

/** The Record menu. `can(model)` says whether the viewer may create one. */
export function recordMenu(employee, can) {
  if (!employee?.uuid || typeof can !== 'function') return [];
  return PERSON_HR_RECORDS
    .filter((r) => r.action && can(r.model))
    .map((r) => ({ label: r.action, icon: r.icon, href: createFor(r.model, employee) }));
}

/** History links: each list narrowed to this person by their public id. */
export function historyRows(employee, counted = []) {
  return counted.map((c) => {
    const def = PERSON_HR_RECORDS.find((r) => r.model === c.model) || {};
    return {
      model: c.model,
      label: c.label || def.label,
      icon: c.icon || def.icon,
      count: c.count,
      href: `${linkToList(c.model)}?f_employeeId=${encodeURIComponent(employee.uuid)}`,
    };
  });
}

const startOfDay = (d) => { const x = new Date(d); x.setUTCHours(0, 0, 0, 0); return x.getTime(); };

/**
 * What is open for the person now. Pass only the kinds the viewer may see:
 * a kind left out (undefined) adds no rows.
 *   { employee, absences, leaves, cases, checklists }
 */
export function openHrRows({ employee, absences = [], leaves = [], cases = [], checklists = [] } = {}, now = new Date()) {
  const rows = [];
  const today = startOfDay(now);

  for (const a of absences) {
    const edit = linkTo('absenceRecord', a.uuid, 'update');
    if (!a.endDate) {
      rows.push({
        kind: 'absence', icon: 'bi-thermometer-half', text: `Off sick since ${dayText(a.startDate, now)}`,
        // Both are on the record's form until it has its own stage actions.
        actions: [...(a.fitNote?.receivedDate ? [] : [{ label: 'Add fit note', href: edit }]), { label: 'Mark as back', href: edit }],
      });
    } else if (!a.returnToWork?.date) {
      rows.push({
        kind: 'absence', icon: 'bi-thermometer-half', text: `Back from sickness on ${dayText(a.endDate, now)}`,
        actions: [{ label: 'Record return-to-work conversation', href: edit }],
      });
    }
  }

  for (const l of leaves) {
    if (l.endDate && startOfDay(l.endDate) < today) continue;
    const open = [{ label: 'Open', href: linkTo('familyLeave', l.uuid) }];
    if (startOfDay(l.startDate) > today) {
      rows.push({ kind: 'leave', icon: 'bi-balloon-heart', text: `${l.type} leave from ${dayText(l.startDate, now)}`, actions: open });
    } else {
      const back = l.expectedReturnDate ? `, back ${dayText(l.expectedReturnDate, now, { weekday: false })}` : '';
      rows.push({ kind: 'leave', icon: 'bi-balloon-heart', text: `On ${String(l.type).toLowerCase()} leave since ${dayText(l.startDate, now)}${back}`, actions: open });
    }
  }

  for (const c of cases) {
    if (c.status === 'Closed') continue;
    rows.push({
      kind: 'case', icon: 'bi-shield-exclamation', text: `${c.type} case · ${c.status || 'Raised'}`,
      actions: [{ label: 'Open', href: linkTo('hrCase', c.uuid) }],
    });
  }

  for (const k of checklists) {
    // progress: worked out from the records (checklistService), given by the caller.
    if (k.completedDate || k.progress?.complete) continue;
    const done = k.progress?.done ?? 0;
    const total = k.progress?.total ?? Object.keys(stepsFor(k.type)).length;
    rows.push({
      kind: 'checklist', icon: 'bi-list-check', text: `${k.type} checklist · ${done} of ${total} done`,
      actions: [{ label: 'Open', href: linkTo('employeeChecklist', k.uuid) }],
    });
  }

  // Probation: from 30 days before the end date until an outcome is recorded.
  const p = employee?.probation;
  if (p?.endDate && !['passed', 'failed'].includes(p.outcome) && startOfDay(p.endDate) - today <= 30 * DAY) {
    rows.push({
      kind: 'probation', icon: 'bi-clipboard-check', text: `Probation review due ${dayText(p.endDate, now)}`,
      actions: [{ label: 'Record review', href: createFor('employeeReview', employee, { type: 'Probation' }) }],
    });
  }
  return rows;
}

const timeOf = (d) => (d ? new Date(d).getTime() : null);

/** True when this save recorded a last working day for the first time. */
export function leaverChecklistNeeded(previous, updated) {
  return timeOf(updated?.leaving?.lastWorkingDate) !== null && timeOf(previous?.leaving?.lastWorkingDate) === null;
}

/** Start the person's leaver checklist, unless one is already open. */
export async function startLeaverChecklist(employee, Checklist) {
  if (!employee?._id || !Checklist) return null;
  const open = await Checklist.findOne({ employeeId: employee._id, type: 'Leaver', completedDate: null }).select('_id').lean();
  if (open) return null;
  return Checklist.create({ employeeId: employee._id, type: 'Leaver', dueDate: employee.leaving?.lastWorkingDate || null });
}

/** After a create: back to the page the form was opened from, else the list. */
export function afterCreatePath(req, fallback) {
  return safeReturnPath(req?.body?.returnTo) || fallback;
}

export default {
  PERSON_HR_RECORDS, dayText, createFor, recordMenu, historyRows, openHrRows,
  leaverChecklistNeeded, startLeaverChecklist, afterCreatePath,
};
