/**
 * RAMS builder rules (/rams/build): turning library tasks into a site RAMS,
 * the Part B site checklist, the form, and what approval needs. Pure
 * functions, no database.
 *
 * A site RAMS snapshots each library task at the version picked: its hazard
 * rows (source 'library'), steps, PPE, linked assessments, plant and
 * substances. The author then confirms each task for the site, answers the
 * site checklist (a Yes adds a site hazard row to score), adds site rows and
 * steps, and picks the plant. PPE the tasks need can be added to, never
 * taken away.
 */
import { RAMS_PPE } from '../models/mongoose/INTERNAL/rams.js';
import { LINKED_ASSESSMENTS } from '../models/mongoose/INTERNAL/ramsTask.js';
import { risk, withRisk, highestResidual } from './ramsTaskService.js';
import { missingEmergency } from './siteEmergencyService.js';

export const MAX_ROWS = 80;
export const MAX_SEQUENCE = 120;
export const BLANK_ROWS = 2;
const REVIEW_MONTHS = 12;

/** Part B. A Yes needs a note; `hazard` becomes a site row to score, `linked` an assessment it needs. */
export const CHECKLIST = [
  { key: 'asbestos', question: 'Building built before 2000 and the work disturbs its fabric?', note: 'Asbestos survey seen? Give its reference.', hazard: 'Disturbing asbestos-containing materials', linked: 'Asbestos survey' },
  { key: 'overheadLines', question: 'Overhead power or telecom lines within reach of the work?', hazard: 'Contact with overhead power or telecom lines' },
  { key: 'buriedServices', question: 'Buried services possible where we dig or drive stakes?', hazard: 'Striking buried services', linked: 'Permit to dig / services scan' },
  { key: 'publicNearby', question: 'Public, occupants or other trades next to the work area?', hazard: 'Members of the public, occupants or other trades near the work' },
  { key: 'access', question: 'Restricted or shared access, traffic, or reversing vehicles?', hazard: 'Vehicle movements and restricted access' },
  { key: 'ground', question: 'Water, slopes, soft ground or unstable structures?', hazard: 'Water, slopes, soft ground or unstable structures' },
  { key: 'protected', question: 'Protected trees (TPO, conservation area) or wildlife (nests, bats)?', hazard: 'Protected trees or wildlife affected by the work' },
  { key: 'loneWorking', question: 'Anyone working alone?', hazard: 'Lone working' },
  { key: 'vulnerable', question: 'Anyone under 18 or a new or expectant mother on the job?', note: 'Who, and how their work is adjusted.', linked: 'Young person / new or expectant mother' },
];

/** Tasks linking any of these need a written rescue plan before approval. */
export const RESCUE_TRIGGERS = ['Rescue plan', 'Work at height plan', 'Confined space entry'];

/** Part H: the steps every RAMS starts and ends with. */
export const OPENING_STEPS = [
  'Arrive, sign in and attend the RAMS briefing; the supervisor checks cards and PPE.',
  'Walk the work area, confirm the site checklist answers still hold, and set out exclusion zones and signs.',
  'Pre-use checks on plant and tools; record defects and take faulty kit out of use.',
];
export const CLOSING_STEPS = [
  'Clear, make safe and leave the site secure at each break and at the end of the day.',
  'Sign out, and report any near miss or incident the same day.',
];

const text = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');
const list = (v) => (v === undefined || v === null ? [] : [].concat(v)).map(String);
const uniq = (a) => [...new Set(a.filter(Boolean))];
const validScore = (n) => Number.isInteger(n) && n >= 1 && n <= 5;
const scoreOf = (v) => {
  if (v === undefined || v === null || v === '') return null;
  const n = Number(v);
  return validScore(n) ? n : NaN;
};
const sameId = (a, b) => a != null && b != null && String(a) === String(b);
/** Whether this user wrote any of it: prepared it, or saved it since. */
export const wroteIt = (doc, userId) => sameId(doc?.preparedBy, userId) || (doc?.editedBy || []).some((id) => sameId(id, userId));

/** A library task as it is copied into a RAMS: { ref, rows }. */
export function snapshotTask(task) {
  const family = task.family || task.uuid;
  return {
    ref: {
      taskId: task._id,
      family,
      version: task.version || 1,
      title: task.title,
      checked: false,
      extraHazards: '',
      steps: [...(task.steps || [])],
      ppe: [...(task.ppe || [])],
      linkedAssessments: [...(task.linkedAssessments || [])],
      requiredTraining: [...(task.requiredTraining || [])],
      plant: task.plant || '',
      substances: task.substances || '',
    },
    rows: (task.hazards || []).map((h) => ({
      hazard: h.hazard,
      whoAtRisk: h.whoAtRisk || '',
      likelihoodBefore: h.likelihoodBefore ?? null,
      severityBefore: h.severityBefore ?? null,
      controls: h.controls || '',
      likelihoodAfter: h.likelihoodAfter ?? null,
      severityAfter: h.severityAfter ?? null,
      source: 'library',
      taskFamily: family,
    })),
  };
}

/**
 * Change the tasks on a RAMS to `chosen` (approved library tasks). Tasks
 * kept keep their snapshot, tick and edited rows; new ones are snapshotted,
 * their rows added and their steps put before the closing steps; dropped
 * ones take their library rows and unchanged steps with them.
 */
export function applyTasks({ tasks = [], hazardRows = [], sequence = [] }, chosen = []) {
  const chosenFamilies = new Set(chosen.map((t) => t.family || t.uuid));
  const kept = tasks.filter((t) => chosenFamilies.has(t.family));
  const dropped = tasks.filter((t) => !chosenFamilies.has(t.family));
  const have = new Set(kept.map((t) => t.family));

  let rows = hazardRows.filter((r) => !(r.source === 'library' && dropped.some((d) => d.family === r.taskFamily)));
  const droppedSteps = new Set(dropped.flatMap((d) => d.steps || []));
  let steps = sequence.filter((s) => !droppedSteps.has(s));
  if (!steps.length) steps = [...OPENING_STEPS, ...CLOSING_STEPS];

  const added = [];
  for (const task of chosen) {
    const family = task.family || task.uuid;
    if (have.has(family)) continue;
    const { ref, rows: newRows } = snapshotTask(task);
    added.push(ref);
    rows = [...rows, ...newRows];
    const closingAt = steps.findIndex((s) => CLOSING_STEPS.includes(s));
    const at = closingAt === -1 ? steps.length : closingAt;
    steps = [...steps.slice(0, at), ...ref.steps, ...steps.slice(at)];
  }
  return { tasks: [...kept, ...added], hazardRows: rows, sequence: steps };
}

/** PPE the chosen tasks need: always on, can't be unticked. */
export const requiredPpe = (tasks = []) => uniq(tasks.flatMap((t) => t.ppe || [])).filter((p) => RAMS_PPE.includes(p));

/** Assessments the tasks and the checklist's Yes answers need. */
export function requiredAssessments(tasks = [], checklist = []) {
  const yes = new Set(checklist.filter((c) => c.answer === 'yes').map((c) => c.key));
  const fromChecklist = CHECKLIST.filter((q) => q.linked && yes.has(q.key)).map((q) => q.linked);
  return uniq([...tasks.flatMap((t) => t.linkedAssessments || []), ...fromChecklist]).filter((a) => LINKED_ASSESSMENTS.includes(a));
}

/** Whether the tasks need a written rescue plan. */
export const needsRescuePlan = (tasks = []) => tasks.some((t) => (t.linkedAssessments || []).some((a) => RESCUE_TRIGGERS.includes(a)));

/** Substances (COSHH) from the chosen tasks, one per line, without repeats. */
export const substancesOf = (tasks = []) => uniq(tasks.flatMap((t) => String(t.substances || '').split(/\r?\n|;|,/).map((s) => s.trim())));

/**
 * Keep the checklist's site rows in step with its answers: a Yes with a
 * hazard adds a site row (once) for the author to score; any other answer
 * removes the row it added.
 */
export function syncChecklistRows(rows = [], checklist = []) {
  const yes = new Set(checklist.filter((c) => c.answer === 'yes').map((c) => c.key));
  const out = rows.filter((r) => !r.checklistKey || yes.has(r.checklistKey));
  for (const q of CHECKLIST) {
    if (!q.hazard || !yes.has(q.key) || out.some((r) => r.checklistKey === q.key)) continue;
    const note = checklist.find((c) => c.key === q.key)?.note || '';
    out.push({
      hazard: q.hazard, whoAtRisk: '', controls: note ? `Site note: ${note}` : '',
      likelihoodBefore: null, severityBefore: null, likelihoodAfter: null, severityAfter: null,
      source: 'site', checklistKey: q.key,
    });
  }
  return out;
}

/** The review date at approval: the site's end date or 12 months, whichever is first. */
export function reviewDateFor(site, now = new Date()) {
  const year = new Date(now);
  year.setMonth(year.getMonth() + REVIEW_MONTHS);
  const end = site?.endDate ? new Date(site.endDate) : null;
  return end && end > now && end < year ? end : year;
}

/** A title from the site and its tasks. */
export const defaultTitle = (site, tasks = []) => {
  const names = tasks.map((t) => t.title).filter(Boolean);
  const what = names.length > 2 ? `${names.slice(0, 2).join(', ')} and ${names.length - 2} more` : names.join(' and ');
  return `${site?.title || 'Site'}${what ? `: ${what}` : ''}`.slice(0, 160);
};

/** The checklist with every question present, in order. */
export const fullChecklist = (checklist = []) => CHECKLIST.map((q) => {
  const a = checklist.find((c) => c.key === q.key) || {};
  return { ...q, answer: a.answer || '', noteText: a.note || '' };
});

/**
 * The editor form, applied to the RAMS as it stands. Returns { fields, error }:
 * `fields` is what to $set (the task list itself changes through applyTasks,
 * with `chosenFamilies` passed back for the caller to resolve).
 */
export function parseBuilderForm(body = {}, rams = {}) {
  const title = text(body.title, 160);
  if (title.length < 3) return { error: 'Give the RAMS a title of at least 3 characters.' };

  // Per task: still chosen?, checked for this site, extra hazards.
  const tasks = (rams.tasks || []).map((t) => ({
    ...t,
    checked: body[`task_${t.family}_checked`] === '1',
    extraHazards: text(body[`task_${t.family}_extra`], 2000),
  }));
  const chosenFamilies = list(body.taskFamilies);

  const checklist = CHECKLIST.map((q) => {
    const a = String(body[`cl_${q.key}`] || '');
    return { key: q.key, answer: ['yes', 'no'].includes(a) ? a : '', note: text(body[`cl_${q.key}_note`], 500) };
  });

  const raw = Array.isArray(body.hazards) ? body.hazards : Object.values(body.hazards || {});
  const hazardRows = [];
  for (const row of raw) {
    if (!row || !text(row.hazard, 300)) continue;
    const source = row.source === 'library' ? 'library' : 'site';
    const r = {
      hazard: text(row.hazard, 300),
      whoAtRisk: text(row.whoAtRisk, 300),
      likelihoodBefore: scoreOf(row.likelihoodBefore),
      severityBefore: scoreOf(row.severityBefore),
      controls: text(row.controls, 2000),
      likelihoodAfter: scoreOf(row.likelihoodAfter),
      severityAfter: scoreOf(row.severityAfter),
      source,
    };
    if ([r.likelihoodBefore, r.severityBefore, r.likelihoodAfter, r.severityAfter].some(Number.isNaN)) {
      return { error: 'Likelihood and severity are 1 to 5.' };
    }
    if (source === 'library' && row.taskFamily) r.taskFamily = String(row.taskFamily).slice(0, 60);
    if (row.checklistKey && CHECKLIST.some((q) => q.key === row.checklistKey)) r.checklistKey = row.checklistKey;
    hazardRows.push(r);
  }
  if (hazardRows.length > MAX_ROWS) return { error: `A RAMS can have up to ${MAX_ROWS} hazard rows.` };

  const sequence = text(body.sequence, 60000).split(/\r?\n/).map((s) => s.trim().replace(/^\d+[.)]\s*/, '').slice(0, 500)).filter(Boolean);
  if (sequence.length > MAX_SEQUENCE) return { error: `A RAMS can have up to ${MAX_SEQUENCE} steps.` };

  // Ticked by hand (required ones are disabled boxes, so never posted).
  const ppeChosen = uniq(list(body.ppe).filter((p) => RAMS_PPE.includes(p)));
  const assessmentsChosen = uniq(list(body.linkedAssessments).filter((a) => LINKED_ASSESSMENTS.includes(a)));
  const ppe = uniq([...requiredPpe(tasks), ...ppeChosen]);
  const linkedAssessments = uniq([...requiredAssessments(tasks, checklist), ...assessmentsChosen]);

  return {
    chosenFamilies,
    ppeChosen,
    assessmentsChosen,
    vehicleIds: list(body.vehicleIds).filter((id) => /^[0-9a-f]{24}$/i.test(id)),
    fields: {
      title,
      reference: text(body.reference, 60),
      scope: text(body.scope, 4000),
      tasks,
      checklist,
      hazardRows: syncChecklistRows(hazardRows, checklist),
      sequence,
      ppe,
      linkedAssessments,
      plantOther: text(body.plantOther, 1000),
      rescuePlan: text(body.rescuePlan, 2000),
      notes: text(body.notes, 2000),
    },
  };
}

/**
 * Why this RAMS can't be approved by this user (empty = it can). `site` is
 * its site (for the emergency details); `reason` the admin's self-approval
 * reason, when given.
 */
export function approvalProblems(rams, site, user, reason = '') {
  const problems = [];
  if (!rams.builder) problems.push('Only a RAMS made with the builder is approved here.');
  if (rams.status !== 'Draft') problems.push('Only a draft can be approved.');
  const tasks = rams.tasks || [];
  if (!tasks.length) problems.push('Pick at least one task from the library.');
  const unchecked = tasks.filter((t) => !t.checked);
  if (unchecked.length) problems.push(`Confirm each task is checked for this site (${unchecked.map((t) => t.title).join(', ')}).`);

  const answers = fullChecklist(rams.checklist || []);
  const unanswered = answers.filter((q) => !q.answer);
  if (unanswered.length) problems.push(`Answer every site checklist question (${unanswered.length} left).`);
  const noNote = answers.filter((q) => q.answer === 'yes' && !String(q.noteText).trim());
  if (noNote.length) problems.push(`A Yes on the site checklist needs a note (${noNote.length} without).`);

  const rows = rams.hazardRows || [];
  if (!rows.length) problems.push('Add at least one hazard.');
  // A task's library hazards can be trimmed for the site, not all removed.
  const bare = tasks.filter((t) => !rows.some((r) => r.source === 'library' && r.taskFamily === t.family));
  if (bare.length) problems.push(`Every task keeps at least one of its library hazards (${bare.map((t) => t.title).join(', ')} has none). Take the task out and add it again to get them back.`);
  const unscored = withRisk(rows).filter((h) => !h.before || !h.after);
  if (unscored.length) problems.push(`Score every hazard before and after controls (${unscored.length} not scored).`);
  if (rows.some((h) => !String(h.controls || '').trim())) problems.push('Every hazard needs its controls.');
  const top = highestResidual(rows);
  if (top && top.label === 'Very high') problems.push('A hazard is still Very high after controls. Redesign the work or add controls; it cannot be approved.');

  if (!(rams.sequence || []).length) problems.push('Add the sequence of work.');
  if (needsRescuePlan(tasks) && !String(rams.rescuePlan || '').trim()) problems.push('The tasks include work at height or in a confined space: write the rescue plan.');
  const missing = missingEmergency(site?.emergency || {});
  if (missing.length) problems.push(`Fill in the site's emergency details first (${missing.join(', ')}).`);

  if (wroteIt(rams, user?._id)) {
    if (user?.role !== 'admin') problems.push('Someone other than the person who wrote it must approve it.');
    else if (!String(reason || '').trim()) problems.push('You wrote this RAMS. Give a reason to approve it yourself.');
  }
  return problems;
}

export { risk, withRisk, highestResidual };

export default {
  CHECKLIST, OPENING_STEPS, CLOSING_STEPS, RESCUE_TRIGGERS, snapshotTask, applyTasks, requiredPpe, requiredAssessments,
  needsRescuePlan, substancesOf, syncChecklistRows, reviewDateFor, defaultTitle, fullChecklist, parseBuilderForm, approvalProblems,
};
