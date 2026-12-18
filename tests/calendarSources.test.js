import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { rangeFor, parseView, parseDay, parseKinds, clip, KINDS } from '../mongoose/services/calendarDates.js';
import SOURCES from '../mongoose/config/calendarSourcesConfig.js';
import { roleModelAccess } from '../mongoose/config/rolePermissionsConfig.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const NOW = new Date('2026-12-18T10:00:00Z');

describe('calendar dates', () => {
  it('a month range is whole Monday-to-Sunday weeks around the month', () => {
    const r = rangeFor('month', '2026-12-18');
    assert.equal(r.days[0], '2026-11-30');
    assert.equal(r.days.at(-1), '2027-01-03');
    assert.equal(r.days.length, 35);
    assert.equal(r.from.toISOString(), '2026-11-30T00:00:00.000Z');
    assert.equal(r.to.toISOString(), '2027-01-04T00:00:00.000Z'); // exclusive
  });

  it('a week range runs Monday to Sunday', () => {
    assert.deepEqual(rangeFor('week', '2026-12-18').days,
      ['2026-12-14', '2026-12-15', '2026-12-16', '2026-12-17', '2026-12-18', '2026-12-19', '2026-12-20']);
  });

  it('a day range is that day', () => {
    assert.deepEqual(rangeFor('day', '2026-12-18').days, ['2026-12-18']);
  });

  it('bad query values fall back', () => {
    assert.equal(parseView({ view: 'year' }), 'month');
    assert.equal(parseView({ view: 'week' }), 'week');
    assert.equal(parseDay({ date: '2026-13-40' }, NOW), '2026-12-18');
    assert.equal(parseDay({ date: '2026-02-30' }, NOW), '2026-12-18');
    assert.equal(parseDay({ date: '2026-12-01' }, NOW), '2026-12-01');
    assert.equal(parseDay({}, NOW), '2026-12-18');
    assert.deepEqual(parseKinds({ show: 'people,hack' }), ['people']);
    assert.deepEqual(parseKinds({ show: 'hack' }), KINDS);
    assert.deepEqual(parseKinds({}), KINDS);
  });

  it('clip keeps a straddling span, clipped to the range', () => {
    const r = rangeFor('month', '2026-12-18');
    assert.deepEqual(clip(new Date('2026-11-28'), new Date('2026-12-03'), r), { fromKey: '2026-11-30', toKey: '2026-12-03' });
  });

  it('clip runs an open-ended span to the end of the range', () => {
    const r = rangeFor('week', '2026-12-18');
    assert.deepEqual(clip(new Date('2026-12-01'), null, r), { fromKey: '2026-12-14', toKey: '2026-12-20' });
  });

  it('clip drops a span fully outside the range', () => {
    const r = rangeFor('week', '2026-12-18');
    assert.equal(clip(new Date('2026-12-01'), new Date('2026-12-05'), r), null);
    assert.equal(clip(new Date('2026-12-21'), new Date('2026-12-25'), r), null);
  });
});

describe('calendar sources list', () => {
  const schemaOf = async (model) => {
    const file = path.join(ROOT, 'mongoose/models/mongoose/INTERNAL', `${model}.js`);
    assert.ok(fs.existsSync(file), `no INTERNAL model file for ${model}`);
    return (await import(pathToFileURL(file).href)).default.schema;
  };

  it('keys are unique and kinds are known', () => {
    const keys = SOURCES.map((s) => s.key);
    assert.equal(new Set(keys).size, keys.length);
    for (const s of SOURCES) assert.ok(KINDS.includes(s.kind), `${s.key}: unknown kind ${s.kind}`);
  });

  it('every source names a real model and real date fields', async () => {
    for (const s of SOURCES) {
      const schema = await schemaOf(s.model);
      for (const p of [s.start, s.end].filter(Boolean)) {
        assert.ok(schema.path(p), `${s.key}: ${s.model} has no path ${p}`);
      }
    }
  });

  it('every permission-checked source is a model some non-admin role can be granted', () => {
    for (const s of SOURCES.filter((x) => !x.public && !x.adminOnly)) {
      const granted = Object.entries(roleModelAccess).some(([role, models]) => role !== 'admin' && models && s.model in models);
      assert.ok(granted, `${s.key}: no role is ever granted ${s.model}, so only admins would see it`);
    }
  });

  it('only company holidays skip the permission check', () => {
    assert.deepEqual(SOURCES.filter((s) => s.public).map((s) => s.model), ['holidayCustom']);
  });

  it('the leave sources map to the attendance types the spec names', () => {
    const leave = Object.fromEntries(SOURCES.filter((s) => s.leave).map((s) => [s.model, s.leave.attendanceType]));
    assert.deepEqual(leave, { holidayRequest: 'holiday', absenceRecord: 'sick', familyLeave: 'leave' });
  });
});

describe('calendar dates — hostile and summer dates', () => {
  it('dates far outside a sane window fall back to today, in every view', () => {
    for (const date of ['0000-01-01', '0001-01-01', '9999-12-31', '1969-12-31', '2101-01-01']) {
      assert.equal(parseDay({ date }, NOW), '2026-12-18', date);
    }
  });

  it('rangeFor never returns more than six weeks of days, whatever it is given', () => {
    for (const view of ['month', 'week', 'day']) {
      for (const day of ['0000-01-01', '0001-01-01', '9999-12-31']) {
        assert.ok(rangeFor(view, day).days.length <= 42, `${view} ${day}`);
      }
    }
  });

  it('a date stored at UK midnight in summer keys to its own day', () => {
    const r = rangeFor('week', '2026-06-15');
    // 15 June, stored as local midnight in British Summer Time
    assert.deepEqual(clip(new Date('2026-06-14T23:00:00Z'), new Date('2026-06-14T23:00:00Z'), r), { fromKey: '2026-06-15', toKey: '2026-06-15' });
    // and a winter date stored at UTC midnight is unchanged
    assert.deepEqual(clip(new Date('2026-12-15T00:00:00Z'), null, rangeFor('week', '2026-12-15')).fromKey, '2026-12-15');
  });
});
