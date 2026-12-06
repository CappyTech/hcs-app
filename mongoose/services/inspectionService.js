import sharp from 'sharp';
import { formatInTimeZone } from 'date-fns-tz';
import mdb from './mongooseDatabaseService.js';
import taskService from './taskService.js';
import logger from '../../services/loggerService.js';
import rbac from '../config/rolePermissionsConfig.js';
import accessGroups from '../config/accessGroupsConfig.js';
import { INSPECTION_TYPES } from '../config/inspectionTypesConfig.js';

/**
 * Inspections (RAMS PR 10): statutory checks in seconds.
 *
 * Each inspectionItem is due again `everyDays` after its last inspection
 * (London days). "All OK" records a pass in one tap. A fail names the
 * checklist lines that failed and what is wrong, can carry a photo, raises a
 * task for the site's site managers (and the inspector), and by default
 * takes the item out of use until an inspection passes.
 *
 * Overdue (a missed inspection) is only said for weekly items: a daily one
 * is "due today" until it is done, since nothing says when the shift starts.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
/** A London date as yyyy-MM-dd (siteDayService imports this file, so not from there). */
export const londonToday = (now = new Date()) => formatInTimeZone(now, 'Europe/London', 'yyyy-MM-dd');
const MAX_PHOTO_SIDE = 1600;

/** Whole London days from `a` to `b` (yyyy-MM-dd strings). */
const daysBetween = (a, b) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY_MS);

/** yyyy-MM-dd plus n days. */
const addDays = (ymd, n) => new Date(Date.parse(`${ymd}T00:00:00Z`) + n * DAY_MS).toISOString().slice(0, 10);

/**
 * Where an item stands on `today` (yyyy-MM-dd, London):
 *   { state: 'ok', until }   inspected and in date (next due `until`)
 *   { state: 'due' }         due today (or never inspected)
 *   { state: 'overdue', since }  a weekly inspection missed: due since `since`
 *   { state: 'out-of-use' } / { state: 'removed' }
 */
export function dueState(item, today = londonToday()) {
  if (item.status === 'removed') return { state: 'removed' };
  if (item.status === 'out-of-use') return { state: 'out-of-use' };
  const type = INSPECTION_TYPES[item.type];
  const every = type?.everyDays || 1;
  if (!item.lastInspectedAt) {
    const added = item.createdAt ? londonToday(new Date(item.createdAt)) : today;
    return every > 1 && added < today ? { state: 'overdue', since: added } : { state: 'due' };
  }
  const last = londonToday(new Date(item.lastInspectedAt));
  const since = daysBetween(last, today);
  if (since < every) return { state: 'ok', until: addDays(last, every) };
  if (since > every && every > 1) return { state: 'overdue', since: addDays(last, every) };
  return { state: 'due' };
}

/** Out of the form: { result, failed, notes, outOfUse } or { error }. */
export function parseInspection(body = {}, type) {
  const def = INSPECTION_TYPES[type];
  if (!def) return { error: 'Unknown inspection type.' };
  if (body.result === 'pass') return { result: 'pass' };
  if (body.result !== 'fail') return { error: 'Choose All OK or say what is wrong.' };
  const picked = [].concat(body.failed || []).map(String);
  const failed = def.checklist.map((c) => c.key).filter((k) => picked.includes(k));
  const notes = typeof body.notes === 'string' ? body.notes.trim().slice(0, 2000) : '';
  if (!notes) return { error: 'Say what is wrong, so it can be put right.' };
  return { result: 'fail', failed, notes, outOfUse: body.outOfUse === 'on' || body.outOfUse === 'yes' };
}

/** A phone photo, shrunk and re-encoded as JPEG with no metadata (location included). */
export async function normalisePhoto(buffer) {
  if (!buffer || !buffer.length) return null;
  let meta;
  try {
    meta = await sharp(buffer, { limitInputPixels: 60_000_000 }).metadata();
  } catch {
    throw new Error('That file is not a photo this app can read. Use a JPEG, PNG, WebP or HEIC.');
  }
  if (!['jpeg', 'png', 'webp', 'heif'].includes(meta.format)) throw new Error('Use a JPEG, PNG or WebP photo.');
  let data;
  try {
    data = await sharp(buffer, { limitInputPixels: 60_000_000 })
      .rotate()
      .resize(MAX_PHOTO_SIDE, MAX_PHOTO_SIDE, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 80 })
      .toBuffer();
  } catch {
    // A file cut short passes metadata() and fails here; the library's own words aren't for the page.
    throw new Error('That file is not a photo this app can read. Use a JPEG, PNG, WebP or HEIC.');
  }
  return { data, mime: 'image/jpeg' };
}

/** The inspector's job, for the report: their job roles, else their access role. */
export function roleOf(user) {
  const roles = rbac.jobRolesOf(user || {}).map((r) => accessGroups.jobRoles[accessGroups.baseRole(r)]?.label || r);
  return (roles.length ? roles.join(', ') : user?.role || '').slice(0, 120);
}

/** The task for a fail: one per inspection, to the site managers and the inspector. */
export function failTask(item, inspection, site, user) {
  const def = INSPECTION_TYPES[item.type];
  const lines = def.checklist.filter((c) => (inspection.failed || []).includes(c.key)).map((c) => `- ${c.label}`);
  return {
    systemKey: `inspection-fail:${inspection.uuid}`,
    title: `Put right: ${item.label} failed its ${def.label.toLowerCase()} inspection (${site?.title || 'site'})`,
    description: [
      inspection.notes,
      ...(lines.length ? ['', 'Failed:', ...lines] : []),
      '',
      inspection.takenOutOfUse ? 'It is out of use until an inspection passes.' : 'It was left in use.',
    ].join('\n'),
    priority: 'high',
    userIds: [...new Set([...(site?.siteManagers || []), user?._id].filter(Boolean).map(String))],
  };
}

/**
 * Record one inspection of `item` (lean) and update the item.
 * @returns {Promise<Object>} the saved inspection (lean, no photo)
 */
export async function record({ item, user, parsed, photo = null, now = new Date(), db = mdb }) {
  const I = db.INTERNAL;
  const doc = {
    itemId: item._id,
    siteId: item.siteId,
    type: item.type,
    itemLabel: item.label,
    inspectedAt: now,
    inspectedBy: user?._id || null,
    inspectorName: (user?.username || '').slice(0, 120),
    inspectorRole: roleOf(user),
    result: parsed.result,
  };
  if (parsed.result === 'fail') {
    Object.assign(doc, { failed: parsed.failed, notes: parsed.notes, takenOutOfUse: !!parsed.outOfUse });
    if (photo) Object.assign(doc, { photo, hasPhoto: true });
  }
  const saved = await new I.inspection(doc).save();
  const status = parsed.result === 'pass'
    ? (item.status === 'out-of-use' ? 'in-use' : item.status)
    : (parsed.outOfUse ? 'out-of-use' : item.status);
  await I.inspectionItem.updateOne({ _id: item._id }, { $set: { lastInspectedAt: now, lastResult: parsed.result, status } });

  const out = saved.toObject ? saved.toObject() : saved;
  delete out.photo;
  if (parsed.result === 'fail') {
    try {
      const site = await I.site.findById(item.siteId).select('title siteManagers').lean();
      const task = failTask(item, out, site, user);
      await taskService.ensureSystemTask(task);
      await I.inspection.updateOne({ _id: saved._id }, { $set: { taskSystemKey: task.systemKey } });
      out.taskSystemKey = task.systemKey;
    } catch (err) {
      logger.warn(`[inspectionService] Task for failed inspection ${out.uuid} not raised: ${err.message}`);
    }
  }
  return out;
}

/**
 * Items on the given sites (null = every open site) that are not removed,
 * each with its due state, grouped by site id.
 */
export async function itemsBySite(siteIds, today = londonToday(), db = mdb) {
  const I = db.INTERNAL;
  if (!I.inspectionItem) return new Map();
  const q = { status: { $ne: 'removed' } };
  if (siteIds !== null) q.siteId = { $in: siteIds };
  const items = await I.inspectionItem.find(q).sort({ type: 1, label: 1 }).lean();
  const out = new Map();
  for (const item of items) {
    const key = String(item.siteId);
    out.set(key, [...(out.get(key) || []), { ...item, due: dueState(item, today), typeLabel: INSPECTION_TYPES[item.type]?.label || item.type }]);
  }
  return out;
}

export default { dueState, parseInspection, normalisePhoto, roleOf, failTask, record, itemsBySite };
