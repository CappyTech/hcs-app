import mdb from './mongooseDatabaseService.js';
import jobScheduler from './jobSchedulerService.js';
import modules from '../../services/moduleService.js';
import vehicleCompliance from './vehicleComplianceService.js';
import hrCompliance from './hrComplianceService.js';
import healthSafetyCompliance from './healthSafetyComplianceService.js';
import companyReminders from './companyReminderService.js';

/**
 * Upcoming system tasks — what the compliance jobs would do, without doing it.
 *
 * Each job's scan is split into a read-only "collect" step (shared with the
 * real job, so the preview can't drift from it) and the writing step. Here we
 * run only the collect step, as of today or a date ahead, and compare the
 * result with the tasks already in the database:
 *
 *  • new       nobody has it yet: the job creates it (on its next run, or from
 *              the day it comes into range)
 *  • partial   open for some people; the job adds it for the rest
 *  • reworded  open, but the wording changes (EXPIRING → EXPIRED)
 *  • open      open already, nothing changes
 *  • handled   someone completed it: the job never raises it again (one the
 *              system closed itself is raised again when it applies again)
 *
 * plus the open reminders the job would close because they no longer apply.
 * "If nothing changes": records edited before then change the answer.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

const AREAS = [
  {
    id: 'vehicle',
    label: 'Fleet: MOT, insurance and road tax',
    job: 'vehicle-compliance',
    prefixes: [vehicleCompliance.KEY_PREFIX],
    collect: async (opts) => {
      const r = await vehicleCompliance.collectReminders(opts);
      return { skipped: r.skipped, groups: [{ prefix: vehicleCompliance.KEY_PREFIX, items: r.items }] };
    },
  },
  {
    id: 'employee',
    label: 'HR: contracts and right to work',
    job: 'hr-compliance',
    prefixes: [hrCompliance.KEY_PREFIX],
    collect: async (opts) => {
      const r = await hrCompliance.collectExpiryReminders(opts);
      return { skipped: r.skipped, groups: [{ prefix: hrCompliance.KEY_PREFIX, items: r.items }] };
    },
  },
  {
    id: 'hr',
    label: 'HR records: probation, written statements, fit notes, return to work, reviews, checklists, hearings',
    job: 'hr-records',
    prefixes: [hrCompliance.HR_PREFIX],
    collect: async (opts) => {
      const r = await hrCompliance.collectHrRecordReminders(opts);
      return { skipped: r.skipped, groups: [{ prefix: hrCompliance.HR_PREFIX, items: r.items }] };
    },
  },
  {
    id: 'healthSafety',
    label: 'Health & Safety: training, inductions, RAMS and task library, RIDDOR, health surveillance, CDM',
    job: 'training-expiry',
    prefixes: healthSafetyCompliance.PREFIXES,
    collect: async (opts) => {
      const r = await healthSafetyCompliance.collectReminders(opts);
      return { skipped: r.skipped, groups: r.sources };
    },
  },
  {
    id: 'companyReminders',
    label: 'Your own reminders (Settings → How things work → Your own reminders)',
    job: 'company-reminders',
    prefixes: [companyReminders.KEY_PREFIX],
    collect: async (opts) => {
      const r = await companyReminders.collectReminders(opts);
      return { skipped: r.skipped, groups: [{ prefix: companyReminders.KEY_PREFIX, items: r.items }] };
    },
  },
];

const SKIPPED = {
  models: 'Not available on this deployment.',
  'no-admins': 'Nobody to give these tasks to, so the job creates none.',
};

/**
 * What the job would do with one reminder, given the tasks already made for
 * its key (any users, open or completed). Pure.
 */
export function classify(item, tasks = []) {
  // Only a person completing it counts. Copies the system closed itself open
  // again (ensureSystemTask), so they count as missing here: it appears again.
  // A reminder that closes itself is never handled by a tick: it opens again.
  if (!item.closesItself && tasks.some((t) => t.completed && !t.autoResolved)) return { state: 'handled', missing: 0 };
  const open = tasks.filter((t) => !t.completed);
  const have = new Set(open.map((t) => String(t.userId)));
  const missing = (item.userIds || []).filter((id) => !have.has(String(id))).length;
  if (!open.length) return { state: 'new', missing };
  if (open.some((t) => t.title !== item.title)) return { state: 'reworded', missing };
  return { state: missing ? 'partial' : 'open', missing };
}

/**
 * Open reminders under `prefixes` that the scan didn't produce, one per key:
 * the job closes these. Pure.
 */
export function closingTasks(openTasks, prefixes, currentKeys) {
  const out = new Map();
  for (const t of openTasks) {
    if (!t.systemKey || currentKeys.has(t.systemKey) || out.has(t.systemKey)) continue;
    if (!prefixes.some((p) => t.systemKey.startsWith(p))) continue;
    out.set(t.systemKey, { key: t.systemKey, title: t.title, dueDate: t.dueDate, priority: t.priority });
  }
  return [...out.values()];
}

const escapeRegex = (s) => String(s).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** The date to preview: today plus `days`, at this time of day. */
export function asOfDate(days, now = new Date()) {
  const n = Math.max(0, Math.min(365, Number.parseInt(days, 10) || 0));
  return new Date(now.getTime() + n * DAY_MS);
}

/**
 * @param {{ asOf?: Date, now?: Date }} opts  asOf: the date to simulate
 * @returns {Promise<{ asOf: Date, now: Date, areas: object[] }>}
 */
export async function preview({ asOf = new Date(), now = new Date() } = {}) {
  const Task = mdb.INTERNAL?.task;
  const jobs = new Map(jobScheduler.getStatus().map((j) => [j.name, j]));
  const areas = [];

  for (const area of AREAS) {
    const job = jobs.get(area.job);
    const out = {
      id: area.id, label: area.label, job: area.job,
      nextRunAt: job?.nextRunAt || null, lastRunAt: job?.lastRunAt || null, scheduled: Boolean(job?.intervalMs),
      items: [], closing: [], notice: null, error: null,
    };
    areas.push(out);
    if (!modules.isJobEnabled(area.job)) {
      out.notice = 'Its module is switched off, so this job creates nothing.';
      continue;
    }
    let collected;
    try {
      collected = await area.collect({ now: asOf });
    } catch (err) {
      out.error = err.message;
      continue;
    }
    if (collected.skipped) {
      out.notice = SKIPPED[collected.skipped] || collected.skipped;
      continue;
    }

    const items = collected.groups.flatMap((g) => g.items);
    const failed = collected.groups.filter((g) => g.error);
    if (failed.length) out.error = failed.map((g) => g.error).join('; ');

    const keys = items.map((i) => i.key);
    const existing = Task && keys.length
      ? await Task.find({ systemKey: { $in: keys } }).select('systemKey userId title completed autoResolved').lean()
      : [];
    const byKey = new Map();
    for (const t of existing) {
      if (!byKey.has(t.systemKey)) byKey.set(t.systemKey, []);
      byKey.get(t.systemKey).push(t);
    }

    out.items = items.map((item) => {
      const { state, missing } = classify(item, byKey.get(item.key));
      const appearsOn = item.appearsOn && item.appearsOn > now ? item.appearsOn : null;
      return {
        key: item.key,
        title: item.title,
        description: item.description,
        dueDate: item.dueDate,
        priority: item.priority,
        people: (item.userIds || []).length,
        state, missing, appearsOn,
      };
    }).sort((a, b) => (a.appearsOn || 0) - (b.appearsOn || 0) || new Date(a.dueDate) - new Date(b.dueDate));

    // Like the job: only a complete scan can say a reminder no longer applies.
    // A failed source closes nothing of its own, so leave its prefix out.
    const okPrefixes = area.prefixes.filter((p) => !failed.some((g) => g.prefix === p));
    if (Task && okPrefixes.length) {
      const open = await Task.find({
        source: 'system',
        completed: false,
        systemKey: { $regex: `^(${okPrefixes.map(escapeRegex).join('|')})` },
      }).select('systemKey title dueDate priority').lean();
      out.closing = closingTasks(open, okPrefixes, new Set(keys));
    }
  }
  return { asOf, now, areas };
}

export default { preview, classify, closingTasks, asOfDate, AREAS };
