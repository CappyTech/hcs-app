import { describe, it, afterEach } from 'node:test';
import assert from 'node:assert/strict';

import mdb from '../mongoose/services/mongooseDatabaseService.js';
import holidayService from '../mongoose/services/holidayService.js';
import { checkHoliday } from '../mongoose/controllers/holidayController.js';

const original = holidayService.isDateHoliday;
const originalDismissal = mdb.INTERNAL.holidayDismissal;

function run(path) {
  let nextCalled = false;
  let rendered = null;
  const req = { path, user: { _id: 'u1' } };
  const res = { locals: { isAuthenticated: true }, render: (view) => { rendered = view; } };
  return checkHoliday(req, res, () => { nextCalled = true; }).then(() => ({ nextCalled, rendered }));
}

describe('holiday check', () => {
  afterEach(() => {
    holidayService.isDateHoliday = original;
    mdb.INTERNAL.holidayDismissal = originalDismissal;
  });

  const onHoliday = () => {
    holidayService.isDateHoliday = async () => ({ isHoliday: true, reason: 'Shutdown', startDate: 'a', endDate: 'b', _id: 'h1' });
    mdb.INTERNAL.holidayDismissal = { findOne: async () => null };
  };

  it('shows the notice on other pages during a holiday', async () => {
    onHoliday();
    const r = await run('/attendance');
    assert.equal(r.nextCalled, false);
    assert.ok(r.rendered);
  });

  it('lets the dismiss request through to its route', async () => {
    onHoliday();
    const r = await run('/holiday/dismiss');
    assert.equal(r.nextCalled, true);
    assert.equal(r.rendered, null);
  });
});
