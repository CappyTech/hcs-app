import { describe, it, beforeEach, mock } from 'node:test';
import assert from 'node:assert/strict';

import mdb from '../mongoose/services/mongooseDatabaseService.js';
import taskService from '../mongoose/services/taskService.js';
import jobScheduler from '../mongoose/services/jobSchedulerService.js';
import modules from '../services/moduleService.js';
import vehicleCompliance, { collectReminders as collectVehicleReminders } from '../mongoose/services/vehicleComplianceService.js';
import hrCompliance, { hrReminderItems } from '../mongoose/services/hrComplianceService.js';
import healthSafetyCompliance from '../mongoose/services/healthSafetyComplianceService.js';
import systemTaskPreview, { classify, closingTasks, asOfDate } from '../mongoose/services/systemTaskPreviewService.js';

const DAY = 24 * 60 * 60 * 1000;

describe('systemTaskPreview.classify', () => {
  const item = { title: '[EXPIRING] MOT – AB12', userIds: ['a', 'b'] };

  it('new when nobody has it', () => {
    assert.deepEqual(classify(item, []), { state: 'new', missing: 2 });
    assert.deepEqual(classify(item, undefined), { state: 'new', missing: 2 });
  });

  it('handled when any copy is completed, even with open copies', () => {
    const tasks = [{ userId: 'a', title: item.title, completed: true }, { userId: 'b', title: item.title, completed: false }];
    assert.equal(classify(item, tasks).state, 'handled');
  });

  it('a reminder that closes itself is never handled by a tick: it is raised again', () => {
    const tasks = [{ userId: 'a', title: item.title, completed: true }, { userId: 'b', title: item.title, completed: true }];
    assert.deepEqual(classify({ ...item, closesItself: true }, tasks), { state: 'new', missing: 2 });
  });

  it('not handled when the system closed it itself: it is raised again', () => {
    const tasks = [{ userId: 'a', title: item.title, completed: true, autoResolved: true }];
    assert.deepEqual(classify(item, tasks), { state: 'new', missing: 2 });
  });

  it('open when everyone has it with the same wording', () => {
    const tasks = [{ userId: 'a', title: item.title }, { userId: 'b', title: item.title }];
    assert.deepEqual(classify(item, tasks), { state: 'open', missing: 0 });
  });

  it('partial when some people are missing a copy', () => {
    assert.deepEqual(classify(item, [{ userId: 'a', title: item.title }]), { state: 'partial', missing: 1 });
  });

  it('reworded when the open copy has another title', () => {
    const tasks = [{ userId: 'a', title: '[EXPIRING] old' }, { userId: 'b', title: '[EXPIRING] old' }];
    assert.equal(classify({ ...item, title: '[EXPIRED] MOT – AB12' }, tasks).state, 'reworded');
  });
});

describe('systemTaskPreview.closingTasks', () => {
  it('lists open reminders under the prefixes the scan did not produce, once per key', () => {
    const open = [
      { systemKey: 'vehicle:1:mot:2026-01-01', title: 'A', userId: 'x' },
      { systemKey: 'vehicle:1:mot:2026-01-01', title: 'A', userId: 'y' },
      { systemKey: 'vehicle:2:mot:2026-02-01', title: 'B' },
      { systemKey: 'employee:3:contract', title: 'C' },
      { systemKey: null, title: 'manual' },
    ];
    const out = closingTasks(open, ['vehicle:'], new Set(['vehicle:2:mot:2026-02-01']));
    assert.deepEqual(out.map((t) => t.key), ['vehicle:1:mot:2026-01-01']);
  });
});

describe('systemTaskPreview.asOfDate', () => {
  it('adds whole days and clamps to 0–365', () => {
    const now = new Date('2026-12-05T10:00:00Z');
    assert.equal(asOfDate(30, now).toISOString(), '2027-01-04T10:00:00.000Z');
    assert.equal(asOfDate(-5, now).getTime(), now.getTime());
    assert.equal(asOfDate('junk', now).getTime(), now.getTime());
    assert.equal(asOfDate(9999, now).getTime(), now.getTime() + 365 * DAY);
  });
});

describe('hrReminderItems appearsOn', () => {
  it('says when each reminder comes into range', () => {
    const items = hrReminderItems({
      employees: [{ _id: 'e1', name: 'Pat', hireDate: new Date('2026-12-01'), probation: { endDate: new Date('2027-01-31') } }],
      now: new Date('2027-01-10T00:00:00Z'),
    });
    const probation = items.find((i) => i.key.startsWith('hr:probation:'));
    const statement = items.find((i) => i.key.startsWith('hr:statement:'));
    assert.equal(probation.appearsOn.toISOString().slice(0, 10), '2027-01-01');
    assert.equal(statement.appearsOn.toISOString().slice(0, 10), '2026-12-01');
  });
});

describe('systemTaskPreview.preview', () => {
  let taskFinds;

  beforeEach(() => {
    taskFinds = [];
    taskService.ensureSystemTask = mock.fn(async () => { throw new Error('preview must not write'); });
    taskService.resolveStaleSystemTasks = mock.fn(async () => { throw new Error('preview must not write'); });
    jobScheduler.getStatus = () => [{ name: 'vehicle-compliance', intervalMs: DAY, nextRunAt: new Date('2026-12-06T03:00:00Z') }];
    modules.isJobEnabled = (name) => name !== 'training-expiry';
    hrCompliance.collectExpiryReminders = async () => ({ items: [], skipped: 'no-admins' });
    hrCompliance.collectHrRecordReminders = async () => { throw new Error('boom'); };
    healthSafetyCompliance.collectReminders = async () => { throw new Error('should not run: module off'); };
    vehicleCompliance.collectReminders = async () => ({
      items: [
        { key: 'vehicle:1:mot:2027-01-01', title: '[EXPIRING] MOT – A', userIds: ['u1', 'u2'], dueDate: new Date('2027-01-01'), priority: 'normal', appearsOn: new Date('2026-10-03') },
        { key: 'vehicle:2:mot:2027-02-20', title: '[EXPIRING] MOT – B', userIds: ['u1', 'u2'], dueDate: new Date('2027-02-20'), priority: 'normal', appearsOn: new Date('2026-12-20') },
        { key: 'vehicle:3:mot:2026-11-01', title: '[EXPIRED] MOT – C', userIds: ['u1', 'u2'], dueDate: new Date('2026-11-01'), priority: 'high', appearsOn: new Date('2026-08-03') },
      ],
    });
    mdb.INTERNAL = {
      ...mdb.INTERNAL,
      task: {
        find: mock.fn((q) => {
          taskFinds.push(q);
          const rows = q.systemKey?.$in
            ? [
              { systemKey: 'vehicle:3:mot:2026-11-01', userId: 'u1', title: '[EXPIRING] MOT – C', completed: false },
              { systemKey: 'vehicle:3:mot:2026-11-01', userId: 'u2', title: '[EXPIRING] MOT – C', completed: false },
            ]
            : [{ systemKey: 'vehicle:9:mot:2026-06-01', title: '[EXPIRED] MOT – gone', dueDate: new Date('2026-06-01') }];
          return { select: () => ({ lean: async () => rows }) };
        }),
      },
    };
  });

  it('classifies each area without writing anything', async () => {
    const now = new Date('2026-12-05T12:00:00Z');
    const { areas } = await systemTaskPreview.preview({ asOf: new Date(now.getTime() + 30 * DAY), now });
    const byId = Object.fromEntries(areas.map((a) => [a.id, a]));

    const v = byId.vehicle;
    assert.equal(v.error, null);
    assert.deepEqual(v.items.map((i) => [i.key.split(':')[1], i.state, Boolean(i.appearsOn)]), [
      ['3', 'reworded', false],
      ['1', 'new', false],
      ['2', 'new', true],
    ]);
    assert.equal(v.items[1].people, 2);
    assert.deepEqual(v.closing.map((t) => t.key), ['vehicle:9:mot:2026-06-01']);
    assert.ok(v.nextRunAt);

    assert.match(byId.employee.notice, /Nobody/);
    assert.equal(byId.hr.error, 'boom');
    assert.deepEqual(byId.hr.closing, [], 'a failed scan closes nothing');
    assert.match(byId.healthSafety.notice, /switched off/);

    assert.equal(taskService.ensureSystemTask.mock.callCount(), 0);
    assert.equal(taskService.resolveStaleSystemTasks.mock.callCount(), 0);
  });

  it('keeps a failed Health & Safety source out of the closing list', async () => {
    modules.isJobEnabled = () => true;
    healthSafetyCompliance.collectReminders = async () => ({
      sources: [
        { prefix: 'training:', items: [] },
        { prefix: 'rams:', items: [], error: 'rams down' },
      ],
    });
    const now = new Date('2026-12-05T12:00:00Z');
    const { areas } = await systemTaskPreview.preview({ asOf: now, now });
    const hs = areas.find((a) => a.id === 'healthSafety');
    assert.equal(hs.error, 'rams down');
    const regexQuery = taskFinds.filter((q) => q.systemKey?.$regex).at(-1);
    assert.match(regexQuery.systemKey.$regex, /training:/);
    assert.doesNotMatch(regexQuery.systemKey.$regex, /rams:/);
  });
});

describe('collect steps are read-only', () => {
  it('vehicle collectReminders returns items and never calls ensureSystemTask', async () => {
    taskService.ensureSystemTask = mock.fn(async () => ({ created: 0, updated: 0, skipped: 0 }));
    const soon = new Date(Date.now() + 10 * DAY);
    mdb.INTERNAL = {
      ...mdb.INTERNAL,
      vehicle: { find: (q) => ({ lean: async () => (Object.keys(q)[0] === 'motExpiryDate' ? [{ _id: 'v1', registrationNumber: 'AB12', make: 'Ford', model: 'Transit', motExpiryDate: soon }] : []) }) },
      user: { find: () => ({ select: () => ({ lean: async () => [{ _id: 'u1' }] }) }) },
    };
    const { items } = await collectVehicleReminders();
    assert.equal(items.length, 1);
    assert.match(items[0].title, /^\[EXPIRING\] MOT – AB12/);
    assert.equal(taskService.ensureSystemTask.mock.callCount(), 0);
  });
});
