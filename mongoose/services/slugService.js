/**
 * slugService — readable, stable references for records with a natural name
 * (a site's title, an employee's name, a vehicle's registration).
 *
 *   - Each record of a slugged model gets `slug`, unique per model, made from
 *     its name; a clash gets a short numeric suffix (-2, -3, …).
 *   - When the name changes, the slug follows it and the old one is kept in
 *     `oldSlugs`, so a link with the old slug still finds the record (the
 *     address router redirects it to the new one).
 *   - backfillSlugs() gives existing records their slug at start-up; it only
 *     touches records without one, so it is safe to run on every boot.
 *
 * Which models, and which field: mongoose/config/addressConfig.js.
 */
import { SLUG_SOURCES, RESERVED_SLUGS, slugify } from '../config/addressConfig.js';
import { rememberSlug, forgetSlugs } from '../../services/linkService.js';
import logger from '../../services/loggerService.js';

const UUID_LIKE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const OBJECT_ID = /^[0-9a-f]{24}$/i;
// Slugs are [a-z0-9-] only, so nothing in one needs escaping in a pattern
const isSuffixOf = (slug, base) => slug === base || (slug.startsWith(`${base}-`) && /^\d+$/.test(slug.slice(base.length + 1)));

/** The slug a name would get before any clash suffix ('' when it has none). */
export function baseSlug(source, doc) {
  const base = slugify(source(doc));
  if (!base) return '';
  // A slug must never read as a uuid or as one of the scheme's own words.
  if (RESERVED_SLUGS.has(base) || UUID_LIKE.test(base)) return `${base}-1`;
  return base;
}

/** Does this slug belong to this base (the base itself, or base-<n>)? Pure. */
export const slugMatchesBase = (slug, base) =>
  !!slug && !!base && isSuffixOf(slug, base);

/**
 * The first free slug for `base` in this model: base, base-2, base-3, …
 * A slug another record used to have is taken too, so its old links can't
 * start pointing somewhere else.
 */
// Archived records keep their slug and their address (archiveService), so
// every slug query here sees them (a no-op on stand-ins without setOptions).
const withArchived = (q) => (q && typeof q.setOptions === 'function' ? q.setOptions({ withArchived: true }) : q);

export async function uniqueSlug(Model, base, selfId = null) {
  for (let n = 1; n < 1000; n++) {
    const candidate = n === 1 ? base : `${base}-${n}`;
    const filter = { $or: [{ slug: candidate }, { oldSlugs: candidate }] };
    if (selfId) filter._id = { $ne: selfId };
    if (!(await withArchived(Model.exists(filter)))) return candidate;
  }
  return `${base}-${Date.now().toString(36)}`;
}

/**
 * The slug fields this record should have now, or null when it already has
 * them: a first slug, or a new one after a rename (the old one kept).
 */
export async function nextSlug(Model, source, doc) {
  const base = baseSlug(source, doc);
  if (!base) return null;
  if (doc.slug && slugMatchesBase(doc.slug, base)) return null;
  const slug = await uniqueSlug(Model, base, doc._id);
  const oldSlugs = (doc.oldSlugs || []).filter((s) => s !== slug);
  if (doc.slug && doc.slug !== slug && !oldSlugs.includes(doc.slug)) oldSlugs.push(doc.slug);
  return { slug, oldSlugs };
}

/** Mongoose plugin for a slugged model. `model` is its route segment. */
export function slugPlugin(schema, { model, source }) {
  schema.add({
    slug: { type: String, trim: true },
    oldSlugs: { type: [String], default: undefined },
  });
  schema.index({ slug: 1 }, { unique: true, partialFilterExpression: { slug: { $type: 'string' } } });
  schema.index({ oldSlugs: 1 }, { sparse: true });

  schema.pre('save', async function slugOnSave() {
    const next = await nextSlug(this.constructor, source, this);
    if (!next) return;
    this.slug = next.slug;
    this.oldSlugs = next.oldSlugs.length ? next.oldSlugs : undefined;
  });
  schema.post('save', (doc) => rememberSlug(model, doc.uuid, doc.slug));

  // Generic updates go through findOneAndUpdate, which skips save hooks: look
  // at the record as it now is and move the slug if the name changed.
  schema.post('findOneAndUpdate', async function slugOnUpdate(doc) {
    if (!doc?._id) return;
    try {
      const Model = this.model;
      const fresh = await Model.findById(doc._id).lean();
      if (!fresh) return;
      const next = await nextSlug(Model, source, fresh);
      if (next) {
        const set = { slug: next.slug };
        const update = next.oldSlugs.length ? { $set: { ...set, oldSlugs: next.oldSlugs } } : { $set: set, $unset: { oldSlugs: 1 } };
        await Model.collection.updateOne({ _id: fresh._id }, update);
        rememberSlug(model, fresh.uuid, next.slug);
      } else {
        rememberSlug(model, fresh.uuid, fresh.slug);
      }
    } catch (err) {
      logger.warn(`[slug] Could not refresh the ${model} slug: ${err.message}`);
    }
  });
  schema.post('findOneAndDelete', (doc) => { if (doc?.uuid) rememberSlug(model, doc.uuid, null); });
}

/**
 * The filter for a synced record's natural key (a supplier's Code, an
 * invoice's Number), or null when the model has none or the ref can't be one.
 */
export function naturalFilter(Model, key, ref) {
  const path = key && Model?.schema?.path(key);
  if (!path || typeof ref !== 'string' || !ref || ref.length > 200) return null;
  if (path.instance === 'Number') return /^\d{1,15}$/.test(ref) ? { [key]: Number(ref) } : null;
  return { [key]: ref };
}

/**
 * Find a record by the reference in its address: its slug, its uuid, its
 * _id, a synced record's natural key (`naturalKey`, e.g. a supplier's Code:
 * the app never rewrites a synced record's uuid, so one that isn't usable is
 * reached this way), or a slug it used to have.
 * Returns { item, via: 'slug'|'uuid'|'id'|'key'|'old' } or null.
 * Only the keys are read: access is checked by the page itself.
 */
export async function findByRef(Model, ref, { naturalKey = null } = {}) {
  if (!Model || !ref || typeof ref !== 'string' || ref.length > 200) return null;
  const select = { uuid: 1, slug: 1, ...(naturalKey ? { [naturalKey]: 1 } : {}) };
  const slugged = !!Model.schema?.path('slug');
  if (UUID_LIKE.test(ref)) {
    const item = await Model.findOne({ uuid: ref.toLowerCase() }, select).lean();
    if (item) return { item, via: 'uuid' };
  }
  // A record whose stored uuid isn't one is linked by its _id (linkTo).
  if (OBJECT_ID.test(ref)) {
    const item = await withArchived(Model.findOne({ _id: ref }, select)).lean();
    if (item) return { item, via: 'id' };
  }
  const natural = naturalFilter(Model, naturalKey, ref);
  if (natural) {
    const item = await Model.findOne(natural, select).lean();
    if (item) return { item, via: 'key' };
  }
  if (!slugged) return null;
  const slug = ref.toLowerCase();
  let item = await withArchived(Model.findOne({ slug }, select)).lean();
  if (item) return { item, via: 'slug' };
  item = await withArchived(Model.findOne({ oldSlugs: slug }, select)).lean();
  return item ? { item, via: 'old' } : null;
}

/**
 * Start-up: give every record of a slugged model without a slug its slug, and
 * fill the slug book linkTo reads. Idempotent: a record with a slug is left as
 * it is. `namespace` is mdb.INTERNAL.
 */
export async function backfillSlugs(namespace) {
  const counts = {};
  for (const [model, source] of Object.entries(SLUG_SOURCES)) {
    const Model = namespace?.[model];
    if (!Model?.schema?.path('slug')) continue;
    try {
      await Model.createIndexes();
    } catch (err) {
      logger.warn(`[migration] ${model} slug indexes: ${err.message}`);
    }
    let added = 0;
    const missing = await withArchived(Model.find({ $or: [{ slug: { $exists: false } }, { slug: null }, { slug: '' }] })
      .sort({ createdAt: 1, _id: 1 })).lean();
    for (const doc of missing) {
      const next = await nextSlug(Model, source, doc);
      if (!next) continue;
      await Model.collection.updateOne({ _id: doc._id, $or: [{ slug: { $exists: false } }, { slug: null }, { slug: '' }] }, { $set: { slug: next.slug } });
      added++;
    }
    forgetSlugs(model);
    for (const doc of await withArchived(Model.find({ slug: { $type: 'string' } }, { uuid: 1, slug: 1 })).lean()) {
      rememberSlug(model, doc.uuid, doc.slug);
    }
    counts[model] = added;
    if (added) logger.info(`[migration] Gave ${added} ${model} record(s) a readable address`);
  }
  return counts;
}

export default { slugPlugin, findByRef, naturalFilter, backfillSlugs, uniqueSlug, nextSlug, baseSlug, slugMatchesBase };
