import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

import mdb from '../mongoose/services/mongooseDatabaseService.js';
import svc from '../mongoose/services/companyHolidayService.js';

// In-memory stand-in for holidayCustom: find with $gte/$lt on date (archived
// records hidden, like the archive plugin), save, and findOneAndUpdate by uuid.
function customModel(seed = []) {
  const rows = seed.map((r) => ({ archivedAt: null, ...r }));
  let n = 0;
  function Model(doc) { Object.assign(this, doc); }
  Model.prototype.save = async function save() {
    rows.push({ uuid: `new-${n += 1}`, archivedAt: null, title: this.title, date: this.date, notes: this.notes });
    return this;
  };
  Model.find = (filter) => {
    const out = rows.filter((r) => !r.archivedAt && r.date >= filter.date.$gte && r.date < filter.date.$lt);
    const q = { select: () => q, lean: async () => out };
    return q;
  };
  Model.findOneAndUpdate = (filter, update) => {
    const row = rows.find((r) => r.uuid === filter.uuid && !r.archivedAt);
    if (row) Object.assign(row, update.$set);
    return { lean: async () => row || null };
  };
  Model.rows = rows;
  return Model;
}
const bankModel = (rows) => ({ find: () => { const q = { select: () => q, lean: async () => rows }; return q; } });
const at = (key) => new Date(`${key}T00:00:00Z`);
const active = (M) => M.rows.filter((r) => !r.archivedAt).map((r) => r.date.toISOString().slice(0, 10)).sort();

describe('companyHolidayService dates', () => {
  it('lists every day of a run, both ends included', () => {
    assert.deepStrictEqual(svc.daysBetween('2099-12-30', '2100-01-02'), ['2099-12-30', '2099-12-31', '2100-01-01', '2100-01-02']);
  });

  it('can leave out weekends', () => {
    // 2099-12-26 is a Saturday
    assert.deepStrictEqual(svc.daysBetween('2099-12-24', '2099-12-29', { skipWeekends: true }), ['2099-12-24', '2099-12-25', '2099-12-28', '2099-12-29']);
  });

  it('gives nothing for a backwards or invalid run', () => {
    assert.deepStrictEqual(svc.daysBetween('2099-12-05', '2099-12-01'), []);
    assert.deepStrictEqual(svc.daysBetween('2099-02-30', '2099-03-01'), []);
    assert.equal(svc.isDayKey('2099-02-29'), false);
    assert.equal(svc.isDayKey('2096-02-29'), true);
  });

  it('lays a month out Monday first, in full weeks', () => {
    const g = svc.monthGrid('2099-12'); // 1 December 2099 is a Tuesday
    assert.equal(g.label, 'December 2099');
    assert.equal(g.weeks[0][0], null);
    assert.equal(g.weeks[0][1].key, '2099-12-01');
    assert.ok(g.weeks.every((w) => w.length === 7));
    assert.equal(g.weeks.flat().filter(Boolean).length, 31);
    assert.equal(g.weeks[0][5].weekend, true); // Saturday 5th
  });

  it('moves between months across a year end', () => {
    assert.equal(svc.addMonths('2099-12', 1), '2100-01');
    assert.equal(svc.addMonths('2100-01', -1), '2099-12');
    assert.equal(svc.isMonthKey('2099-13'), false);
  });
});

describe('companyHolidayService saving', () => {
  beforeEach(() => {
    mdb.INTERNAL.holidayCustom = customModel([{ uuid: 'old-1', title: 'Office move', date: at('2099-12-24') }]);
    mdb.INTERNAL.holiday = bankModel([{ title: 'Christmas Day', date: '2099-12-25' }]);
  });

  it('adds one record per day and leaves days that already have one', async () => {
    const r = await svc.addDays({ title: 'Christmas shutdown', days: svc.daysBetween('2099-12-23', '2099-12-26') });
    assert.deepStrictEqual(r.created, ['2099-12-23', '2099-12-25', '2099-12-26']);
    assert.deepStrictEqual(r.skipped, ['2099-12-24']);
    assert.deepStrictEqual(active(mdb.INTERNAL.holidayCustom), ['2099-12-23', '2099-12-24', '2099-12-25', '2099-12-26']);
    assert.equal(mdb.INTERNAL.holidayCustom.rows.find((x) => x.uuid === 'new-1').title, 'Christmas shutdown');
  });

  it('needs a title to add days', async () => {
    await assert.rejects(svc.addDays({ title: '  ', days: ['2099-12-23'] }), /title/);
  });

  it('saves the calendar: ticks add, unticks archive, days not shown are untouched', async () => {
    mdb.INTERNAL.holidayCustom.rows.push({ uuid: 'far', title: 'Later', date: at('2100-03-01'), archivedAt: null });
    const shown = svc.daysBetween('2099-12-01', '2099-12-31');
    const r = await svc.saveDays({ shown, ticked: ['2099-12-22', '2099-12-23', '2100-03-02'], title: 'Christmas shutdown', user: { _id: 'u1' } });
    assert.deepStrictEqual(r.created, ['2099-12-22', '2099-12-23']);
    assert.deepStrictEqual(r.archived, ['2099-12-24']);
    assert.deepStrictEqual(active(mdb.INTERNAL.holidayCustom), ['2099-12-22', '2099-12-23', '2100-03-01']);
    assert.equal(mdb.INTERNAL.holidayCustom.rows.find((x) => x.uuid === 'old-1').archivedBy, 'u1');
  });

  it('keeps a ticked day that already has a holiday as it is', async () => {
    const r = await svc.saveDays({ shown: ['2099-12-24'], ticked: ['2099-12-24'], title: '', user: {} });
    assert.deepStrictEqual(r, { created: [], archived: [] });
  });

  it('asks for a title only when there are new days', async () => {
    await assert.rejects(svc.saveDays({ shown: ['2099-12-20'], ticked: ['2099-12-20'], title: '', user: {} }), /title/);
  });

  it('reports company and bank holidays by day', async () => {
    const { company, bank } = await svc.holidaysBetween('2099-12-01', '2099-12-31');
    assert.equal(company.get('2099-12-24')[0].title, 'Office move');
    assert.equal(bank.get('2099-12-25'), 'Christmas Day');
  });
});
