import { describe, it, beforeEach, after, mock } from 'node:test';
import assert from 'node:assert/strict';

import mdb from '../mongoose/services/mongooseDatabaseService.js';
import notificationService from '../services/notificationService.js';

let enqueueCalls = [];
const origEnqueueForRoles = notificationService.enqueueForRoles;

function patchAll({ policies = [] } = {}) {
  enqueueCalls = [];
  notificationService.enqueueForRoles = mock.fn(async (roles, payload) => {
    enqueueCalls.push({ roles, payload });
    return { queued: 1, recipients: 1 };
  });

  mdb.INTERNAL = {
    ...mdb.INTERNAL,
    policyDocument: {
      find: mock.fn(() => ({
        sort: mock.fn(() => ({ lean: mock.fn(() => Promise.resolve(policies)) })),
      })),
    },
  };
}

import { checkAndQueueReminders } from '../mongoose/services/policyReviewReminderService.js';

// Fixed dates away from a clock change. Mondays list every policy due;
// other days only what changed since yesterday.
const monday = new Date('2026-06-08T09:00:00Z');
const friday = new Date('2026-06-05T09:00:00Z');

function daysFrom(at, days) {
  const d = new Date(at);
  d.setDate(d.getDate() + days);
  return d;
}
const daysFromNow = (days) => daysFrom(monday, days);
const hoursFrom = (at, h) => new Date(at.getTime() + h * 3600 * 1000);

describe('policyReviewReminderService', () => {
  beforeEach(() => patchAll());
  after(() => { notificationService.enqueueForRoles = origEnqueueForRoles; });

  it('returns early when the model is unavailable', async () => {
    const orig = mdb.INTERNAL.policyDocument;
    mdb.INTERNAL.policyDocument = undefined;
    const stats = await checkAndQueueReminders();
    assert.deepStrictEqual(stats, { due: 0, queued: 0 });
    mdb.INTERNAL.policyDocument = orig;
  });

  it('queues nothing when no policies are due', async () => {
    patchAll({ policies: [] });
    const stats = await checkAndQueueReminders({ now: monday });
    assert.equal(stats.due, 0);
    assert.equal(enqueueCalls.length, 0);
  });

  it('on Mondays, queues one admin summary listing every due and overdue policy', async () => {
    patchAll({
      policies: [
        { title: 'Data Protection Policy', version: '2.1', category: 'GDPR', reviewDate: daysFromNow(-3) },
        { title: 'H&S Policy', version: '1.0', category: 'Health & Safety', reviewDate: daysFromNow(10) },
      ],
    });

    const stats = await checkAndQueueReminders({ now: monday });
    assert.equal(stats.due, 2);
    assert.equal(stats.queued, 1);
    assert.equal(enqueueCalls.length, 1);
    assert.deepEqual(enqueueCalls[0].roles, ['admin']);
    assert.ok(enqueueCalls[0].payload.text.includes('Data Protection Policy'));
    assert.ok(enqueueCalls[0].payload.text.includes('overdue'));
    assert.ok(enqueueCalls[0].payload.dedupeKey.startsWith('policy-review-'));
  });

  it('leaves out policies beyond the default 30-day warning horizon', async () => {
    patchAll({
      policies: [
        { title: 'Soon Policy', reviewDate: daysFromNow(10) },
        { title: 'Later Policy', reviewDate: daysFromNow(45) },
      ],
    });

    const stats = await checkAndQueueReminders({ now: monday });
    assert.equal(stats.due, 1);
    assert.ok(enqueueCalls[0].payload.text.includes('Soon Policy'));
    assert.ok(!enqueueCalls[0].payload.text.includes('Later Policy'));
  });

  it("uses a policy's own reviewWarningDays instead of the default horizon", async () => {
    patchAll({
      policies: [
        // Beyond the default 30 days, but inside its own 60-day window → due
        { title: 'Long Lead Policy', reviewDate: daysFromNow(45), reviewWarningDays: 60 },
        // Inside the default 30 days, but outside its own 5-day window → not due
        { title: 'Short Lead Policy', reviewDate: daysFromNow(10), reviewWarningDays: 5 },
      ],
    });

    const stats = await checkAndQueueReminders({ now: monday });
    assert.equal(stats.due, 1);
    assert.ok(enqueueCalls[0].payload.text.includes('Long Lead Policy'));
    assert.ok(!enqueueCalls[0].payload.text.includes('Short Lead Policy'));
  });

  describe('on other days', () => {
    it('sends nothing when no policy changed since yesterday', async () => {
      patchAll({
        policies: [
          { title: 'Overdue a while', reviewDate: daysFrom(friday, -3) },
          { title: 'In the window a while', reviewDate: daysFrom(friday, 10) },
        ],
      });
      const stats = await checkAndQueueReminders({ now: friday });
      assert.equal(stats.due, 2);
      assert.equal(stats.listed, 0);
      assert.equal(enqueueCalls.length, 0);
    });

    it('lists a policy that came into its window or reached its review date, and counts the rest', async () => {
      patchAll({
        policies: [
          { title: 'Just reached review', reviewDate: hoursFrom(friday, -2) },
          { title: 'Just entered window', reviewDate: hoursFrom(daysFrom(friday, 30), -2) },
          { title: 'Overdue a while', reviewDate: daysFrom(friday, -3) },
        ],
      });
      const stats = await checkAndQueueReminders({ now: friday });
      assert.equal(stats.due, 3);
      assert.equal(stats.listed, 2);
      const { payload } = enqueueCalls[0];
      assert.match(payload.subject, /2 policies/);
      assert.ok(payload.text.includes('Just reached review'));
      assert.ok(payload.text.includes('Just entered window'));
      assert.ok(!payload.text.includes('Overdue a while'));
      assert.ok(payload.text.includes("1 other policy is still due; Monday's reminder lists them all."));
    });
  });
});
