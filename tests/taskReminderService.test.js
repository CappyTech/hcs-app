import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import mdb from '../mongoose/services/mongooseDatabaseService.js';
import notificationService from '../services/notificationService.js';
import { queueDueReminders } from '../mongoose/services/taskReminderService.js';

let tasks = [];
let users = [];
let enqueued = [];

function query(result) {
  const q = { select: () => q, sort: () => q, lean: () => Promise.resolve(result()) };
  return q;
}

/**
 * Apply the parts of Mongo's query language the service uses, so a dropped
 * filter shows up as extra tasks. A task without `completed` counts as
 * false, as the schema defaults it.
 */
function matchesTaskQuery(t, q) {
  if ('completed' in q && (t.completed ?? false) !== q.completed) return false;
  const due = q.dueDate || {};
  if ('$ne' in due && (t.dueDate ?? null) === due.$ne) return false;
  // Like Mongo, a date range never matches a null date.
  if ('$lte' in due && !(t.dueDate instanceof Date && t.dueDate <= due.$lte)) return false;
  return true;
}

function patch() {
  enqueued = [];
  mdb.INTERNAL = {
    ...mdb.INTERNAL,
    task: {
      find: (q) => query(() => tasks.filter((t) => matchesTaskQuery(t, q))),
    },
    user: {
      find: (q) => query(() => users.filter((u) => q._id.$in.includes(String(u._id)))),
    },
  };
  notificationService.enqueue = async (n) => { enqueued.push(n); };
}

const now = new Date('2026-10-09T09:00:00Z');
const hoursFrom = (h) => new Date(now.getTime() + h * 3600 * 1000);

describe('taskReminderService.queueDueReminders', () => {
  beforeEach(() => {
    users = [
      { _id: 'u1', email: 'u1@example.test', emailVerified: true },
      { _id: 'u2', email: 'u2@example.test', emailVerified: false },
    ];
    tasks = [];
    patch();
  });

  it('sends nothing when no tasks are due', async () => {
    assert.deepStrictEqual(await queueDueReminders(now), { users: 0, tasks: 0 });
    assert.equal(enqueued.length, 0);
  });

  it('sends one digest per user covering newly overdue and due-soon tasks', async () => {
    tasks = [
      { title: 'Just late', userId: 'u1', dueDate: hoursFrom(-5), priority: 'high' },
      { title: 'Due soon', userId: 'u1', dueDate: hoursFrom(5) },
      { title: 'Next week', userId: 'u1', dueDate: hoursFrom(24 * 7) },
      { title: 'Finished', userId: 'u1', dueDate: hoursFrom(-1), completed: true },
      { title: 'Undated', userId: 'u1', dueDate: null },
    ];
    const stats = await queueDueReminders(now);
    assert.deepStrictEqual(stats, { users: 1, tasks: 2 });
    assert.equal(enqueued.length, 1);
    const n = enqueued[0];
    assert.equal(n.typeKey, 'task-due');
    assert.equal(n.to, 'u1@example.test');
    assert.equal(n.dedupeKey, 'task-due:u1:2026-10-09');
    assert.match(n.subject, /1 overdue/);
    assert.match(n.text, /Overdue since .*Just late \(high priority\)/);
    assert.match(n.text, /Due .*Due soon/);
    assert.doesNotMatch(n.text, /Next week|Finished|Undated|older overdue/);
  });

  describe('tasks overdue for more than a day', () => {
    const monday = new Date('2026-10-12T09:00:00Z');

    it('are not emailed again on other days when nothing is new', async () => {
      tasks = [{ title: 'Long late', userId: 'u1', dueDate: hoursFrom(-48) }];
      assert.deepStrictEqual(await queueDueReminders(now), { users: 0, tasks: 0 });
      assert.equal(enqueued.length, 0);
    });

    it('are counted, not listed, when something new goes out', async () => {
      tasks = [
        { title: 'Long late', userId: 'u1', dueDate: hoursFrom(-48) },
        { title: 'Older still', userId: 'u1', dueDate: hoursFrom(-24 * 10) },
        { title: 'Due soon', userId: 'u1', dueDate: hoursFrom(5) },
      ];
      const stats = await queueDueReminders(now);
      assert.deepStrictEqual(stats, { users: 1, tasks: 1 });
      const n = enqueued[0];
      assert.equal(n.subject, '1 task(s) due in the next 24 hours');
      assert.doesNotMatch(n.text, /Long late|Older still/);
      assert.match(n.text, /2 older overdue task\(s\); Monday's reminder lists them all/);
    });

    it('are all listed on Mondays', async () => {
      tasks = [
        { title: 'Long late', userId: 'u1', dueDate: new Date(monday.getTime() - 48 * 3600 * 1000) },
        { title: 'Older still', userId: 'u1', dueDate: new Date(monday.getTime() - 240 * 3600 * 1000) },
      ];
      const stats = await queueDueReminders(monday);
      assert.deepStrictEqual(stats, { users: 1, tasks: 2 });
      const n = enqueued[0];
      assert.match(n.subject, /2 overdue/);
      assert.match(n.text, /Long late/);
      assert.match(n.text, /Older still/);
      assert.doesNotMatch(n.text, /older overdue/);
    });
  });

  it('skips users without a verified email', async () => {
    tasks = [{ title: 'Unverified', userId: 'u2', dueDate: hoursFrom(1) }];
    await queueDueReminders(now);
    assert.equal(enqueued.length, 0);
  });
});
