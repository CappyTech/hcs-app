/**
 * RAMS task library rules: risk bands, the form, and what approval needs.
 * Pure functions, no database.
 *
 * Risk = likelihood (1-5) × severity (1-5):
 *   1-4 Low · 5-9 Medium · 10-16 High · 20-25 Very high (no product is 17-19).
 * A residual (after controls) Very high blocks approval outright.
 *
 * Approval: the approver is not the person who wrote the task, unless an
 * admin approves their own with a written reason (kept on the task).
 */
import { RAMS_PPE } from '../models/mongoose/INTERNAL/rams.js';
import { TRAINING_TYPES } from '../models/mongoose/INTERNAL/trainingRecord.js';
import { LINKED_ASSESSMENTS } from '../models/mongoose/INTERNAL/ramsTask.js';

export const BANDS = [
  { min: 1, max: 4, label: 'Low', tone: 'green' },
  { min: 5, max: 9, label: 'Medium', tone: 'amber' },
  { min: 10, max: 16, label: 'High', tone: 'orange' },
  { min: 17, max: 25, label: 'Very high', tone: 'red' },
];
export const LIKELIHOOD = ['Rare', 'Unlikely', 'Possible', 'Likely', 'Almost certain'];
export const SEVERITY = ['Minor first aid', 'Lost-time injury', 'Over-7-day / RIDDOR', 'Major injury or ill health', 'Fatal or multiple'];

/** Extra blank hazard rows the editor shows under the saved ones. */
export const BLANK_ROWS = 3;
export const MAX_HAZARDS = 40;
export const MAX_STEPS = 60;
const REVIEW_MONTHS = 12;

const valid = (n) => Number.isInteger(n) && n >= 1 && n <= 5;

/** Risk score and band for one likelihood/severity pair, or null if unscored. */
export function risk(likelihood, severity) {
  const l = Number(likelihood); const s = Number(severity);
  if (!valid(l) || !valid(s)) return null;
  const value = l * s;
  const band = BANDS.find((b) => value >= b.min && value <= b.max);
  return { value, label: band.label, tone: band.tone };
}

/** Each hazard with its before/after risk worked out. */
export const withRisk = (hazards = []) => hazards.map((h) => ({
  ...h,
  before: risk(h.likelihoodBefore, h.severityBefore),
  after: risk(h.likelihoodAfter, h.severityAfter),
}));

/** The highest residual band on the task, or null. */
export function highestResidual(hazards = []) {
  let top = null;
  for (const h of withRisk(hazards)) if (h.after && (!top || h.after.value > top.value)) top = h.after;
  return top;
}

const sameId = (a, b) => a != null && b != null && String(a) === String(b);
/** Whether this user wrote any of it: prepared it, or saved it since. */
export const wroteIt = (doc, userId) => sameId(doc?.preparedBy, userId) || (doc?.editedBy || []).some((id) => sameId(id, userId));

/**
 * Why this task can't be approved by this user, as a list (empty = it can).
 * `reason` is the admin's self-approval reason, when given.
 */
export function approvalProblems(task, user, reason = '') {
  const problems = [];
  if (task.status !== 'Draft') problems.push('Only a draft can be approved.');
  const hazards = task.hazards || [];
  if (!hazards.length) problems.push('Add at least one hazard.');
  const unscored = withRisk(hazards).filter((h) => !h.before || !h.after);
  if (unscored.length) problems.push(`Score every hazard before and after controls (${unscored.length} not scored).`);
  if (hazards.some((h) => !String(h.controls || '').trim())) problems.push('Every hazard needs its controls.');
  if (!(task.steps || []).length) problems.push('Add the steps of the work.');
  const top = highestResidual(hazards);
  if (top && top.label === 'Very high') problems.push('A hazard is still Very high after controls. Redesign the work or add controls; it cannot be approved.');
  if (wroteIt(task, user?._id)) {
    if (user?.role !== 'admin') problems.push('Someone other than the person who wrote it must approve it.');
    else if (!String(reason || '').trim()) problems.push('You wrote this task. Give a reason to approve it yourself.');
  }
  return problems;
}

/** The review date a newly approved task gets when it has none. */
export function defaultReviewDate(now = new Date()) {
  const d = new Date(now);
  d.setMonth(d.getMonth() + REVIEW_MONTHS);
  return d;
}

const list = (v) => (v === undefined || v === null ? [] : [].concat(v)).map(String);
const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const scoreOf = (v) => {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return valid(n) ? n : NaN;
};

/**
 * The task fields from a submitted editor form, or { error }. Hazard rows
 * arrive as hazards[i][field]; a row with no hazard text is dropped. Steps
 * are one per line.
 */
export function parseTaskForm(body = {}) {
  const title = text(body.title, 160);
  if (title.length < 3) return { error: 'Give the task a title of at least 3 characters.' };

  const rows = Array.isArray(body.hazards) ? body.hazards : Object.values(body.hazards || {});
  const hazards = [];
  for (const row of rows) {
    if (!row || !text(row.hazard, 300)) continue;
    const h = {
      hazard: text(row.hazard, 300),
      whoAtRisk: text(row.whoAtRisk, 300),
      likelihoodBefore: scoreOf(row.likelihoodBefore),
      severityBefore: scoreOf(row.severityBefore),
      controls: text(row.controls, 2000),
      likelihoodAfter: scoreOf(row.likelihoodAfter),
      severityAfter: scoreOf(row.severityAfter),
    };
    if ([h.likelihoodBefore, h.severityBefore, h.likelihoodAfter, h.severityAfter].some(Number.isNaN)) {
      return { error: 'Likelihood and severity are 1 to 5.' };
    }
    hazards.push(h);
  }
  if (hazards.length > MAX_HAZARDS) return { error: `A task can have up to ${MAX_HAZARDS} hazards.` };

  const steps = text(body.steps, 30000).split(/\r?\n/).map((s) => s.trim().replace(/^\d+[.)]\s*/, '').slice(0, 500)).filter(Boolean);
  if (steps.length > MAX_STEPS) return { error: `A task can have up to ${MAX_STEPS} steps.` };

  return {
    task: {
      title,
      category: text(body.category, 80),
      scope: text(body.scope, 2000),
      hazards,
      steps,
      ppe: list(body.ppe).filter((p) => RAMS_PPE.includes(p)),
      requiredTraining: list(body.requiredTraining).filter((t) => TRAINING_TYPES.includes(t)),
      linkedAssessments: list(body.linkedAssessments).filter((a) => LINKED_ASSESSMENTS.includes(a)),
      plant: text(body.plant, 1000),
      substances: text(body.substances, 1000),
      notes: text(body.notes, 2000),
    },
  };
}

/** The fields a new draft version copies from an approved one. */
export function nextVersionOf(task, user) {
  return {
    family: task.family || task.uuid,
    version: (task.version || 1) + 1,
    status: 'Draft',
    title: task.title,
    category: task.category,
    scope: task.scope,
    hazards: (task.hazards || []).map((h) => ({ ...h })),
    steps: [...(task.steps || [])],
    ppe: [...(task.ppe || [])],
    requiredTraining: [...(task.requiredTraining || [])],
    linkedAssessments: [...(task.linkedAssessments || [])],
    plant: task.plant,
    substances: task.substances,
    notes: task.notes,
    preparedBy: user?._id || null,
  };
}

export default {
  BANDS, LIKELIHOOD, SEVERITY, BLANK_ROWS, risk, withRisk, highestResidual,
  approvalProblems, defaultReviewDate, parseTaskForm, nextVersionOf,
};
