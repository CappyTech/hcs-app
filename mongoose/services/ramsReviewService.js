import mdb from './mongooseDatabaseService.js';
import logger from '../../services/loggerService.js';
import { applyTasks } from './ramsBuilderService.js';

/**
 * RAMS review triggers. A RAMS is looked at again, and re-briefed if it
 * changes, when:
 *   • a library task it uses gets a new approved version, or is retired
 *   • an accident or near miss is reported on its site
 *   • someone on site presses "Review needed" (the work, plant, team or
 *     conditions changed), or the client / principal contractor asks
 *   • its review date comes (the existing reminder)
 *
 * Each trigger adds a flag to `rams.reviewFlags` on the approved RAMS it
 * touches (a draft is still being written; one approved on an out-of-date
 * library task is flagged as it is approved: flagOutdatedTasks). Flags are cleared by recording a
 * review with no change, or by approving a new version, which supersedes
 * the old one. healthSafetyComplianceService raises a task for flagged
 * approved RAMS. People planned on the site with no briefing are worked out
 * when the RAMS is shown (ramsPrintService), not stored.
 */

export const SOURCE_LABELS = {
  manual: 'Work or site changed',
  client: 'Client or principal contractor asked',
  accident: 'Accident on the site',
  library: 'Task library changed',
};
/** The sources a person can raise by hand. */
export const MANUAL_SOURCES = ['manual', 'client'];

const ymd = (d) => new Date(d).toLocaleDateString('en-GB', { timeZone: 'Europe/London' });
const words = (v, max) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

/** An approved RAMS needing review: has an open flag. */
export const needsReview = (rams) => (rams?.reviewFlags || []).length > 0;

/**
 * Add `flag` to every approved RAMS matching `filter`, once per flag.ref.
 * @returns {Promise<number>} how many RAMS were flagged
 */
export async function flagRams(filter, flag, db = mdb) {
  const Rams = db.INTERNAL?.rams;
  if (!Rams) return 0;
  const q = { ...filter, status: 'Approved' };
  if (flag.ref) q['reviewFlags.ref'] = { $ne: flag.ref };
  const r = await Rams.updateMany(q, { $push: { reviewFlags: { at: new Date(), by: null, ...flag } } });
  return r?.modifiedCount || 0;
}

/**
 * An accident book entry on a site flags that site's RAMS. The flag says
 * only the category and date: injury details are health data.
 */
export async function flagForAccident(report, db = mdb) {
  if (!report?.siteId) return 0;
  try {
    const n = await flagRams({ siteId: report.siteId }, {
      source: 'accident',
      reason: `${report.category || 'Incident'} reported on ${ymd(report.occurredAt || new Date())}`,
      ref: `accident:${report.uuid || report._id}`,
    }, db);
    if (n) logger.info(`[ramsReviewService] accident ${report.uuid} flagged ${n} RAMS for review`);
    return n;
  } catch (err) {
    logger.error(`[ramsReviewService] could not flag RAMS for accident ${report.uuid}: ${err.message}`);
    return 0;
  }
}

/**
 * A library task approved at a new version, or retired, flags every approved
 * RAMS that uses an older version (or, when retired, any version) of it.
 */
export async function flagForLibraryTask(task, { retired = false } = {}, db = mdb) {
  const family = task?.family || task?.uuid;
  if (!family) return 0;
  const version = task.version || 1;
  try {
    const n = await flagRams(
      { tasks: { $elemMatch: retired ? { family } : { family, version: { $lt: version } } } },
      {
        source: 'library',
        reason: retired
          ? `"${task.title}" was withdrawn from the task library`
          : `"${task.title}" is now version ${version} in the task library`,
        ref: `library:${family}:${retired ? 'retired' : version}`,
      },
      db,
    );
    if (n) logger.info(`[ramsReviewService] library task ${family} v${version}${retired ? ' (retired)' : ''} flagged ${n} RAMS for review`);
    return n;
  } catch (err) {
    logger.error(`[ramsReviewService] could not flag RAMS for library task ${family}: ${err.message}`);
    return 0;
  }
}

/**
 * A RAMS just approved on a library task that has since moved on (or been
 * retired) is flagged straight away. `latest` = approved library tasks.
 */
export async function flagOutdatedTasks(rams, latest = [], db = mdb) {
  let n = 0;
  for (const t of rams.tasks || []) {
    const now = latest.find((l) => (l.family || l.uuid) === t.family);
    const flag = !now
      ? { source: 'library', reason: `"${t.title}" is no longer in the task library`, ref: `library:${t.family}:retired` }
      : (now.version || 1) > (t.version || 1)
        ? { source: 'library', reason: `"${t.title}" is now version ${now.version} in the task library`, ref: `library:${t.family}:${now.version}` }
        : null;
    if (flag) n += await flagRams({ _id: rams._id }, flag, db);
  }
  return n;
}

/** The "Review needed" form: { flag } or { error }. */
export function parseFlagForm(body = {}, user) {
  const source = MANUAL_SOURCES.includes(body.source) ? body.source : 'manual';
  const reason = words(body.reason, 300);
  if (!reason) return { error: 'Say what changed, so whoever reviews it knows what to look at.' };
  return { flag: { source, reason, at: new Date(), by: user?._id || null } };
}

/** The "Reviewed, no change" form: { fields } (to $set) or { error }. */
export function parseReviewedForm(body = {}, user, now = new Date()) {
  const note = words(body.reviewNote, 500);
  if (!note) return { error: 'Say what was checked and why no change is needed.' };
  const fields = { reviewedAt: now, reviewedBy: user?._id || null, reviewNote: note, reviewFlags: [] };
  if (body.reviewDate) {
    const d = new Date(`${body.reviewDate}T00:00:00Z`);
    if (Number.isNaN(d.getTime()) || d <= now) return { error: 'The next review date must be a date in the future.' };
    fields.reviewDate = d;
  }
  return { fields };
}

/**
 * Library tasks on the RAMS that have a newer approved version, swapped in:
 * the old snapshot's library rows and steps go, the new ones come in, and
 * the task must be checked for the site again. Extra hazards noted for the
 * site carry over. `latest` is the approved library tasks of those families.
 * @returns {{ tasks, hazardRows, sequence, upgraded: Array<{title, from, to}> }}
 */
export function upgradeTasks(rams, latest = []) {
  const tasks = rams.tasks || [];
  const newer = latest.filter((l) => tasks.some((t) => t.family === (l.family || l.uuid) && (l.version || 1) > (t.version || 1)));
  const base = { tasks, hazardRows: rams.hazardRows || [], sequence: rams.sequence || [] };
  if (!newer.length) return { ...base, upgraded: [] };
  const newerFamilies = new Set(newer.map((n) => n.family || n.uuid));
  const keep = tasks.filter((t) => !newerFamilies.has(t.family)).map((t) => ({ family: t.family }));
  const without = applyTasks(base, keep);
  const out = applyTasks(without, [...keep, ...newer]);
  const upgraded = [];
  for (const ref of out.tasks) {
    const old = tasks.find((t) => t.family === ref.family);
    if (!old || !newerFamilies.has(ref.family)) continue;
    ref.extraHazards = old.extraHazards || '';
    upgraded.push({ title: ref.title, from: old.version || 1, to: ref.version });
  }
  return { ...out, upgraded };
}

const COPY_OMIT = new Set([
  '_id', 'uuid', '__v', 'createdAt', 'updatedAt', 'status', 'version',
  'approvedBy', 'approvedDate', 'selfApprovalReason', 'reviewFlags', 'reviewedAt', 'reviewedBy', 'reviewNote',
  'supersedes', 'preparedBy', 'editedBy',
]);

/**
 * A draft copy of an approved RAMS at the next version. For a built RAMS,
 * library tasks with a newer approved version are brought up to date and
 * every task must be checked for the site again.
 * @returns {{ doc, upgraded }}
 */
export function newVersionOf(rams, user, latest = []) {
  const doc = {};
  for (const [k, v] of Object.entries(rams)) if (!COPY_OMIT.has(k)) doc[k] = v;
  Object.assign(doc, {
    status: 'Draft',
    version: (rams.version || 1) + 1,
    supersedes: rams._id,
    preparedBy: user?._id || null,
  });
  let upgraded = [];
  if (rams.builder) {
    const up = upgradeTasks(rams, latest);
    upgraded = up.upgraded;
    doc.tasks = up.tasks.map((t) => ({ ...t, checked: false }));
    doc.hazardRows = up.hazardRows;
    doc.sequence = up.sequence;
  }
  return { doc, upgraded };
}

export default {
  SOURCE_LABELS, MANUAL_SOURCES, needsReview, flagRams, flagForAccident, flagForLibraryTask, flagOutdatedTasks,
  parseFlagForm, parseReviewedForm, upgradeTasks, newVersionOf,
};
