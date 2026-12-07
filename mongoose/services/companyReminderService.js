/**
 * The company's own reminders (Customise mode → How things work → Reminders):
 * "When a site has no site manager, remind Office Manager every Monday."
 *
 * Each rule watches one detail on one kind of thing. On its day, everyone in
 * the chosen role gets a task for each live record missing that detail. The
 * task's key carries the day it was raised for, so a reminder dealt with this
 * week comes back next week if the detail is still missing; once it is filled
 * in (or the rule is switched off) the open tasks close themselves.
 *
 * The read-only half (collectReminders) is shared with the upcoming tasks
 * preview (systemTaskPreviewService), so the preview can't drift from the job.
 */
import mdb from './mongooseDatabaseService.js';
import taskService from './taskService.js';
import companyConfig from './companyConfigService.js';
import { modelFor } from './sectionService.js';
import { REMINDER_THINGS, REMINDER_DAY } from '../config/customiseConfig.js';
import logger from '../../services/loggerService.js';

export const KEY_PREFIX = 'reminder:';
const DAY_MS = 24 * 60 * 60 * 1000;

/** The most recent day, on or before `now`, a rule runs on (YYYY-MM-DD, UTC). */
export function periodStamp(day, now = new Date()) {
  const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
  const spec = REMINDER_DAY[day];
  if (!spec) return null;
  if (spec.value === 'month') d.setUTCDate(1);
  else if (spec.weekday) {
    const back = (d.getUTCDay() - spec.weekday + 7) % 7;
    d.setTime(d.getTime() - back * DAY_MS);
  }
  return d.toISOString().slice(0, 10);
}

/**
 * The tasks the rules would raise as of `now`, without writing anything.
 * @returns {Promise<{ items: object[], skipped?: string }>}
 */
export async function collectReminders({ now = new Date() } = {}) {
  if (!mdb.INTERNAL?.task || !mdb.INTERNAL?.user) return { items: [], skipped: 'models' };
  const items = [];
  for (const rule of companyConfig.reminders()) {
    if (!rule.on) continue;
    const thing = REMINDER_THINGS[rule.model];
    const Model = modelFor(rule.model);
    const info = companyConfig.describe(rule.model);
    const gap = info?.gaps?.[rule.missing];
    const stamp = periodStamp(rule.day, now);
    if (!thing || !Model || !gap || !stamp) continue;
    const users = await companyConfig.reminderRecipients(rule.who);
    if (!users.length) continue;
    const records = await Model.find({ $and: [thing.live || {}, gap.query] }).limit(500).lean();
    const names = companyConfig.thingNames(rule.model);
    const gapWords = String(gap.label).toLowerCase();
    for (const rec of records) {
      const name = (thing.name(rec) || names.one).toString().slice(0, 80);
      items.push({
        key: `${KEY_PREFIX}${rule.id}:${rec._id}:${stamp}`,
        title: `${names.one} “${name}” has no ${gapWords}`,
        description: `${rule.sentence} This task closes itself once the ${names.one.toLowerCase()} has a ${gapWords}.`,
        dueDate: new Date(`${stamp}T17:00:00Z`),
        priority: 'normal',
        userIds: users.map((u) => u._id),
        appearsOn: new Date(`${stamp}T00:00:00Z`),
        logName: `${rule.id} / ${rec._id}`,
      });
    }
  }
  return { items };
}

/** The job: raise today's reminders and close the ones that no longer apply. */
export async function runReminders({ now = new Date() } = {}) {
  const stats = { created: 0, skipped: 0, errors: 0 };
  const { items, skipped } = await collectReminders({ now });
  if (skipped) return stats;
  const keys = new Set();
  for (const item of items) {
    keys.add(item.key);
    try {
      const r = await taskService.ensureSystemTask({
        systemKey: item.key, title: item.title, description: item.description,
        dueDate: item.dueDate, priority: item.priority, userIds: item.userIds,
      });
      stats.created += r.created;
      stats.skipped += r.skipped;
    } catch (err) {
      stats.errors++;
      logger.error(`[companyReminders] ${item.logName}: ${err.message}`);
    }
  }
  if (!stats.errors) {
    try {
      stats.resolved = await taskService.resolveStaleSystemTasks(KEY_PREFIX, keys);
    } catch (err) {
      logger.error(`[companyReminders] closing done reminders failed: ${err.message}`);
    }
  }
  return stats;
}

export default { KEY_PREFIX, periodStamp, collectReminders, runReminders };
