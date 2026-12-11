/**
 * Staged HR records: sickness, family leave, cases, reviews and health checks.
 *
 * A record is started with only what is known at that moment; each later
 * stage is a named action that opens one section of the record. Status is
 * worked out from the facts recorded, never picked, and a field's choices
 * depend on the record's type. Everything here is pure: the models call it
 * from their own checks, the configs from their page and form set-up.
 */
import { linkTo } from '../../services/linkService.js';

const has = (v) => v != null && String(v).trim() !== '';
const DAY = 864e5;

// ── What the start form asks ─────────────────────────────────────────
export const START_FIELDS = Object.freeze({
  absenceRecord: ['employeeId', 'startDate', 'reason', 'details', 'workRelated'],
  familyLeave: ['employeeId', 'type', 'startDate', 'expectedReturnDate'],
  hrCase: ['employeeId', 'type', 'raisedDate', 'summary'],
  // nextReviewDate: an extended probation cannot be saved without it.
  employeeReview: ['employeeId', 'type', 'reviewDate', 'outcome', 'notes', 'nextReviewDate'],
  // restrictions: "fit with restrictions" cannot be saved without them.
  healthSurveillance: ['employeeId', 'type', 'checkDate', 'outcome', 'restrictions'],
});

/** Top-level fields of `all` the start form leaves for later (for formHideFields). */
export function laterFields(model, all) {
  const keep = START_FIELDS[model] || [];
  return all.filter((k) => !keep.includes(k) && !keep.includes(k.split('.')[0]));
}

// ── Sickness ───────────────────────────────────────────────────────�
const wholeDays = (from, to) => Math.floor((Date.UTC(to.getUTCFullYear(), to.getUTCMonth(), to.getUTCDate())
  - Date.UTC(from.getUTCFullYear(), from.getUTCMonth(), from.getUTCDate())) / DAY) + 1;

/** Calendar days in the spell, both ends counted (to `now` while still off). */
export function spellDays(rec, now = new Date()) {
  if (!rec?.startDate) return 0;
  return Math.max(wholeDays(new Date(rec.startDate), rec.endDate ? new Date(rec.endDate) : new Date(now)), 0);
}

/** Up to 7 days with no fit note: the person certifies it themself. */
export function isSelfCertified(rec, now = new Date()) {
  return spellDays(rec, now) <= 7 && !rec?.fitNote?.receivedDate;
}

export function absenceBadges(rec, now = new Date()) {
  const out = [rec?.endDate ? { text: 'Back', tone: 'green' } : { text: 'Off sick', tone: 'amber' }];
  if (rec?.fitNote?.receivedDate) out.push({ text: 'Fit note received', tone: 'blue' });
  else if (isSelfCertified(rec, now)) out.push({ text: 'Self-certified', tone: 'gray' });
  else out.push({ text: 'Fit note needed', tone: 'red' });
  return out;
}

export function absenceStages(rec) {
  const out = [];
  if (!rec?.endDate) {
    if (!rec?.fitNote?.receivedDate) out.push({ label: 'Add fit note', section: 'fit-note', icon: 'bi-file-medical' });
    out.push({ label: 'Mark as back', section: 'back', icon: 'bi-box-arrow-in-right' });
  } else if (!rec?.returnToWork?.date) {
    out.push({ label: 'Record return-to-work conversation', section: 'return-to-work', icon: 'bi-chat-dots' });
  }
  return out;
}

// ── Family leave ──────────────────────────────────────────────────�
const PAY_BY_TYPE = {
  Maternity: 'SMP', Paternity: 'SPP', Adoption: 'SAP', 'Shared parental': 'ShPP',
  'Neonatal care': 'SNCP', 'Parental bereavement': 'SPBP',
};
export const PAY_LABELS = Object.freeze({
  SMP: 'Statutory Maternity Pay', SPP: 'Statutory Paternity Pay', SAP: 'Statutory Adoption Pay',
  ShPP: 'Statutory Shared Parental Pay', SNCP: 'Statutory Neonatal Care Pay',
  SPBP: 'Statutory Parental Bereavement Pay', None: 'No statutory pay', 'Not decided': 'Not decided yet',
});
const KIT_DAYS = { Maternity: 10, Adoption: 10, 'Shared parental': 20 };

/** The statutory pay choices that fit a leave type. */
export function payFor(type) {
  return [...(PAY_BY_TYPE[type] ? [PAY_BY_TYPE[type]] : []), 'None', 'Not decided'];
}

export function leaveStages(rec) {
  if (rec?.endDate) return [];
  const out = [];
  if (!rec?.statutoryPay || rec.statutoryPay === 'Not decided') out.push({ label: 'Set statutory pay', section: 'pay', icon: 'bi-cash-coin' });
  if (!rec?.noticeReceivedDate) out.push({ label: 'Record notice received', section: 'notice', icon: 'bi-envelope-check' });
  if ((rec?.kitDaysUsed || 0) < (KIT_DAYS[rec?.type] || 0)) out.push({ label: 'Add a keeping-in-touch day', post: 'kit-day', icon: 'bi-calendar-plus' });
  out.push({ label: 'Mark as back', section: 'back', icon: 'bi-box-arrow-in-right' });
  return out;
}

/** One more keeping-in-touch day on the document (the caller saves it). */
export function addKitDay(rec) {
  const max = KIT_DAYS[rec.type];
  if (!max) throw new Error(`${rec.type} leave has no keeping-in-touch days.`);
  if ((rec.kitDaysUsed || 0) >= max) throw new Error(`${rec.type} leave allows up to ${max} keeping-in-touch days.`);
  rec.kitDaysUsed = (rec.kitDaysUsed || 0) + 1;
  return rec;
}

// ── Cases ──────────────────────────────────────────────────────────
const CONDUCT_OUTCOMES = ['No action', 'Informal warning', 'First written warning', 'Final written warning', 'Dismissal', 'Withdrawn'];
const GRIEVANCE_OUTCOMES = ['Upheld', 'Partly upheld', 'Not upheld', 'Withdrawn'];

/** The outcomes that fit a case type ("Other" keeps them all). */
export function outcomesFor(type) {
  if (type === 'Grievance') return [...GRIEVANCE_OUTCOMES];
  if (type === 'Disciplinary' || type === 'Capability') return [...CONDUCT_OUTCOMES];
  return [...new Set([...CONDUCT_OUTCOMES, ...GRIEVANCE_OUTCOMES])];
}

/** Where a case stands, from what has been recorded on it. */
export function caseStatus(rec) {
  if (rec?.closedDate) return 'Closed';
  if (rec?.appealDate) return 'Appeal';
  if (rec?.outcome) return 'Outcome given';
  if (rec?.hearingDate) return 'Hearing arranged';
  if (has(rec?.investigator) || has(rec?.investigationFindings)) return 'Investigating';
  return 'Raised';
}

export function caseStages(rec) {
  if (rec?.closedDate) return [];
  const out = [];
  if (!rec?.outcome) {
    if (!has(rec?.investigator) && !has(rec?.investigationFindings) && !rec?.hearingDate) {
      out.push({ label: 'Record investigation', section: 'investigation', icon: 'bi-search' });
    }
    if (!rec?.hearingDate) out.push({ label: 'Arrange hearing', section: 'hearing', icon: 'bi-calendar-event' });
    out.push({ label: 'Record outcome', section: 'outcome', icon: 'bi-clipboard-check' });
  } else if (!rec?.appealDate) {
    out.push({ label: 'Record appeal', section: 'appeal', icon: 'bi-arrow-repeat' });
  }
  out.push({ label: 'Close', section: 'close', icon: 'bi-check2-circle' });
  return out;
}

// ── Reviews and health checks ─────────────────────────────────────
/** A review's outcome choices for its type; null until the type is known. */
export function reviewOutcomesFor(type) {
  if (!type) return null;
  return type === 'Probation' ? ['Passed', 'Extended', 'Failed'] : ['Completed'];
}

export function reviewStages(rec) {
  return rec?.nextReviewDate ? [] : [{ label: 'Set next review', section: 'next', icon: 'bi-calendar-plus' }];
}

export function healthStages(rec) {
  const out = [];
  if (!rec?.nextDueDate) out.push({ label: 'Set next due date', section: 'next', icon: 'bi-calendar-plus' });
  if (!has(rec?.restrictions)) out.push({ label: 'Add restrictions', section: 'check', icon: 'bi-exclamation-triangle' });
  return out;
}

const STAGES = {
  absenceRecord: absenceStages, familyLeave: leaveStages, hrCase: caseStages,
  employeeReview: reviewStages, healthSurveillance: healthStages,
};

/** A record's next steps as links: each opens one section, or posts an action. */
export function stageActions(model, item) {
  return (STAGES[model]?.(item) || []).map((s) => ({
    label: s.label,
    icon: s.icon,
    post: !!s.post,
    href: s.post ? `${linkTo(model, item.uuid)}/${s.post}` : linkTo(model, item.uuid, 'update', { section: s.section }),
  }));
}

export default {
  START_FIELDS, laterFields, spellDays, isSelfCertified, absenceBadges, absenceStages,
  payFor, PAY_LABELS, leaveStages, addKitDay, outcomesFor, caseStatus, caseStages,
  reviewOutcomesFor, reviewStages, healthStages, stageActions,
};
