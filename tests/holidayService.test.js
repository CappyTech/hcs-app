import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import mdb from '../mongoose/services/mongooseDatabaseService.js';
import holidayService from '../mongoose/services/holidayService.js';

// A small in-memory stand-in for a Mongoose model: enough of find/findOne
// (with $gte/$lt/$lte on dates, equality otherwise, sort and lean) for the service.
function memoryModel(rows) {
  const matches = (doc, filter = {}) => Object.entries(filter).every(([k, cond]) => {
    const v = doc[k];
    if (cond && typeof cond === 'object' && !(cond instanceof Date)) {
      if ('$gte' in cond && !(v >= cond.$gte)) return false;
      if ('$lte' in cond && !(v <= cond.$lte)) return false;
      if ('$lt' in cond && !(v < cond.$lt)) return false;
      return true;
    }
    return v === cond;
  });
  const query = (result) => {
    const q = {
      select: () => q,
      sort: (spec) => {
        const [[key, dir]] = Object.entries(spec);
        result = [...result].sort((a, b) => (a[key] - b[key]) * dir);
        return q;
      },
      lean: async () => result,
      then: (res, rej) => Promise.resolve(result).then(res, rej),
    };
    return q;
  };
  return {
    find: (filter) => query(rows.filter((r) => matches(r, filter))),
    findOne: (filter) => {
      const q = query(rows.filter((r) => matches(r, filter)));
      const lean = q.lean;
      q.lean = async () => (await lean())[0] || null;
      q.then = (res, rej) => q.lean().then(res, rej);
      return q;
    },
  };
}

const day = (s) => new Date(`${s}T00:00:00Z`);
const shutdown = ['2099-12-21', '2099-12-22', '2099-12-23'].map((d, i) => ({ _id: `c${i}`, title: 'Company Holiday', date: day(d) }));

describe('holidayService company holidays (Company Holidays list)', () => {
  beforeEach(() => {
    mdb.INTERNAL.holiday = memoryModel([{ _id: 'b1', title: 'Christmas Day', date: '2099-12-25', division: 'england-and-wales' }]);
    mdb.INTERNAL.holidayCustom = memoryModel([
      ...shutdown,
      { _id: 'o1', title: 'Office move', date: day('2099-12-24') },
    ]);
  });

  it('finds a company holiday on its day and reports the whole run of days', async () => {
    const h = await holidayService.isDateHoliday('2099-12-22');
    assert.equal(h.isHoliday, true);
    assert.equal(h.type, 'Company Holiday');
    assert.equal(h.reason, 'Company Holiday');
    assert.equal(h.startDate, '21st December 2099');
    assert.equal(h.endDate, '23rd December 2099');
    assert.equal(h.returnDate, '24th December 2099');
    assert.equal(h._id, 'c0'); // the run's first day, so one dismissal covers the run
  });

  it('does not join a next-door day with a different title', async () => {
    const h = await holidayService.isDateHoliday('2099-12-24');
    assert.equal(h.reason, 'Office move');
    assert.equal(h.startDate, '24th December 2099');
    assert.equal(h.endDate, '24th December 2099');
  });

  it('gives a bank holiday its day and the day back', async () => {
    const h = await holidayService.isDateHoliday('2099-12-25');
    assert.equal(h.startDate, '25th December 2099');
    assert.equal(h.endDate, '25th December 2099');
    assert.equal(h.returnDate, '26th December 2099');
    assert.equal(h._id, 'b1'); // so the notice can be dismissed
  });

  it('is not a holiday on a day with no entry', async () => {
    const h = await holidayService.isDateHoliday('2099-12-20');
    assert.equal(h.isHoliday, false);
  });

  it('gives the next company holiday as a run, before a later bank holiday', async () => {
    const next = await holidayService.getNextHoliday();
    assert.equal(next.type, 'Company Holiday');
    assert.equal(next.startDate, '2099-12-21');
    assert.equal(next.endDate, '2099-12-23');
    assert.equal(next._id, 'c0');
  });

  it('no longer keeps company holidays in code', () => {
    assert.equal(holidayService.getCustomHolidays, undefined);
    assert.equal(holidayService.addCustomHoliday, undefined);
  });
});
