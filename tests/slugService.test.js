import { describe, it, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import mongoose from 'mongoose';
import { slugify, parseRenames, RESERVED_SLUGS } from '../mongoose/config/addressConfig.js';
import { baseSlug, slugMatchesBase, uniqueSlug, nextSlug, findByRef, backfillSlugs, slugPlugin } from '../mongoose/services/slugService.js';
import { slugFor, forgetSlugs } from '../services/linkService.js';

// Made-up names only.
const title = (d) => d.title;

function matches(doc, filter = {}) {
  return Object.entries(filter).every(([k, cond]) => {
    if (k === '$or') return cond.some((f) => matches(doc, f));
    const v = doc[k];
    if (cond && typeof cond === 'object' && !(cond instanceof mongoose.Types.ObjectId)) {
      if ('$ne' in cond) return String(v) !== String(cond.$ne);
      if ('$exists' in cond) return (v !== undefined) === cond.$exists;
      if ('$type' in cond) return typeof v === cond.$type;
      return true;
    }
    if (cond === null) return v === null || v === undefined;
    if (Array.isArray(v)) return v.includes(cond);
    return v !== undefined && String(v) === String(cond);
  });
}

function fakeModel(rows) {
  const docs = rows.map((r) => ({ _id: new mongoose.Types.ObjectId(), ...r }));
  const schema = new mongoose.Schema({ title: String, uuid: String });
  schema.plugin(slugPlugin, { model: 'site', source: title });
  const q = (run) => {
    const o = { select: () => o, sort: () => o, lean: async () => run(), then: (a, b) => Promise.resolve(run()).then(a, b) };
    return o;
  };
  return {
    docs,
    schema,
    exists: async (f) => (docs.some((d) => matches(d, f)) ? { _id: 1 } : null),
    find: (f) => q(() => docs.filter((d) => matches(d, f)).map((d) => ({ ...d }))),
    findOne: (f) => q(() => { const d = docs.find((x) => matches(x, f)); return d ? { ...d } : null; }),
    createIndexes: async () => {},
    collection: {
      updateOne: async (f, u) => {
        const d = docs.find((x) => matches(x, f));
        if (d) Object.assign(d, u.$set || {});
        return { matchedCount: d ? 1 : 0 };
      },
    },
  };
}

describe('slugify', () => {
  it('makes lowercase hyphenated words', () => {
    assert.equal(slugify('Example Yard (Phase 2)'), 'example-yard-phase-2');
    assert.equal(slugify('  Ça & Co. '), 'ca-and-co');
    assert.equal(slugify('TE57 AAA'), 'te57-aaa');
    assert.equal(slugify(''), '');
    assert.equal(slugify(undefined), '');
    assert.ok(slugify('x'.repeat(200)).length <= 60);
  });
  it('never gives a reserved word or something that reads as a uuid', () => {
    assert.ok(RESERVED_SLUGS.has('new'));
    assert.equal(baseSlug(title, { title: 'New' }), 'new-1');
    assert.equal(baseSlug(title, { title: 'Edit' }), 'edit-1');
    assert.equal(baseSlug(title, { title: '1a2b3c4d-5555-4aaa-8bbb-000000000005' }), '1a2b3c4d-5555-4aaa-8bbb-000000000005-1');
  });
  it('knows a suffixed slug belongs to its base', () => {
    assert.ok(slugMatchesBase('example-yard', 'example-yard'));
    assert.ok(slugMatchesBase('example-yard-3', 'example-yard'));
    assert.ok(!slugMatchesBase('example-yard-north', 'example-yard'));
    assert.ok(!slugMatchesBase(null, 'example-yard'));
  });
});

describe('parseRenames (RECORD_ADDRESSES)', () => {
  it('reads model=word pairs and ignores anything that is not one path word', () => {
    assert.deepEqual(parseRenames('site=jobs, employee=People'), { site: '/jobs', employee: '/people' });
    assert.deepEqual(parseRenames('site=/jobs/'), { site: '/jobs' });
    assert.deepEqual(parseRenames('site=jobs/x, vehicle=, =x, rams=a b'), {});
    assert.deepEqual(parseRenames(''), {});
  });
});

describe('unique, stable slugs', () => {
  it('a clash gets a short suffix; another record\'s old slug counts as taken', async () => {
    const M = fakeModel([{ title: 'Example Yard', slug: 'example-yard' }, { title: 'Other', slug: 'other', oldSlugs: ['example-yard-2'] }]);
    assert.equal(await uniqueSlug(M, 'example-yard'), 'example-yard-3');
    assert.equal(await uniqueSlug(M, 'fresh'), 'fresh');
    assert.equal(await uniqueSlug(M, 'example-yard', M.docs[0]._id), 'example-yard', 'its own slug is free to itself');
  });
  it('a rename moves the slug and keeps the old one', async () => {
    const M = fakeModel([{ title: 'Renamed Yard', slug: 'example-yard' }]);
    const next = await nextSlug(M, title, M.docs[0]);
    assert.deepEqual(next, { slug: 'renamed-yard', oldSlugs: ['example-yard'] });
  });
  it('no change when the slug still fits the name', async () => {
    const M = fakeModel([{ title: 'Example Yard', slug: 'example-yard-2' }]);
    assert.equal(await nextSlug(M, title, M.docs[0]), null);
  });
  it('a record with no name gets no slug (its uuid is the address)', async () => {
    const M = fakeModel([{ title: '' }]);
    assert.equal(await nextSlug(M, title, M.docs[0]), null);
  });
  it('the plugin adds slug and oldSlugs with a unique slug index', () => {
    const { schema } = fakeModel([]);
    assert.ok(schema.path('slug'));
    assert.ok(schema.path('oldSlugs'));
    const idx = schema.indexes().find(([keys]) => keys.slug === 1);
    assert.equal(idx[1].unique, true);
  });
});

describe('findByRef', () => {
  const M = fakeModel([
    { uuid: '1a2b3c4d-5555-4aaa-8bbb-000000000005', title: 'Example Yard', slug: 'example-yard', oldSlugs: ['old-yard'] },
  ]);
  it('finds by slug, uuid or old slug, and says which', async () => {
    assert.equal((await findByRef(M, 'example-yard')).via, 'slug');
    assert.equal((await findByRef(M, 'EXAMPLE-YARD')).via, 'slug');
    assert.equal((await findByRef(M, '1a2b3c4d-5555-4aaa-8bbb-000000000005')).via, 'uuid');
    assert.equal((await findByRef(M, 'old-yard')).via, 'old');
    assert.equal(await findByRef(M, 'nope'), null);
    assert.equal(await findByRef(M, ''), null);
  });
});

describe('backfillSlugs (start-up migration)', () => {
  beforeEach(() => forgetSlugs());
  it('gives records without a slug one, fills the slug book, and is idempotent', async () => {
    const site = fakeModel([
      { uuid: 'u-1', title: 'Example Yard' },
      { uuid: 'u-2', title: 'Example Yard' },
      { uuid: 'u-3', title: 'Kept', slug: 'kept-as-is' },
      { uuid: 'u-4', title: '' },
    ]);
    const first = await backfillSlugs({ site });
    assert.equal(first.site, 2);
    assert.deepEqual(site.docs.map((d) => d.slug), ['example-yard', 'example-yard-2', 'kept-as-is', undefined]);
    assert.equal(slugFor('site', 'u-2'), 'example-yard-2');
    const again = await backfillSlugs({ site });
    assert.equal(again.site, 0);
    assert.deepEqual(site.docs.map((d) => d.slug), ['example-yard', 'example-yard-2', 'kept-as-is', undefined]);
  });
  it('skips models that are not loaded', async () => {
    assert.deepEqual(await backfillSlugs({}), {});
  });
});
