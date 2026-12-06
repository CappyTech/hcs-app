import path from 'path';
import multer from 'multer';
import mdb from '../services/mongooseDatabaseService.js';
import logger from '../../services/loggerService.js';
import { writeScopeFor } from './inductionController.js';
import { INSPECTION_TYPES, INSPECTION_TYPE_KEYS } from '../config/inspectionTypesConfig.js';
import inspections, { londonToday, dueState, parseInspection, normalisePhoto } from '../services/inspectionService.js';

/**
 * /inspect — scaffold, excavation, ladder, MEWP and plant inspections
 * on your sites (inspectionService).
 *
 *   GET  /inspect?site=<uuid>            due today, in date, out of use; add one
 *   POST /inspect/items                  add something to inspect
 *   POST /inspect/:uuid                  record an inspection (All OK, or a fail
 *                                            with what is wrong and an optional photo)
 *   POST /inspect/:uuid/remove           off the site
 *   GET  /inspect/item/:uuid             its inspection history (the report)
 *   GET  /inspect/photo/:uuid            a fail's photo
 *
 * Site Managers and Supervisors see their own sites (the same scope as the
 * site day card); admins and Health & Safety on every site see every open site.
 */

const view = (name) => path.join('tailwindcss', 'healthSafety', name);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PHOTO_MB = 12;
const fail = (statusCode, message) => Object.assign(new Error(message), { statusCode });
const inScope = (scope, siteId) => scope === null || scope.siteIds.some((s) => String(s) === String(siteId));

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: PHOTO_MB * 1024 * 1024, files: 1 } });

/** The open sites the viewer may inspect on. */
async function sitesFor(scope) {
  const q = scope === null ? { status: { $ne: 'Completed' } } : { _id: { $in: scope.siteIds }, status: { $ne: 'Completed' } };
  return mdb.INTERNAL.site.find(q).select('_id uuid title').sort({ title: 1 }).lean();
}

/** An item the viewer may act on, or null. */
async function itemFor(req, scope) {
  const uuid = String(req.params.uuid || '');
  if (!UUID.test(uuid)) return null;
  const item = await mdb.INTERNAL.inspectionItem.findOne({ uuid }).lean();
  return item && inScope(scope, item.siteId) ? item : null;
}

const backTo = (siteUuid, from) => {
  const site = siteUuid && UUID.test(siteUuid) ? siteUuid : '';
  if (from === 'site-day') return site ? `/site-day?site=${site}` : '/site-day';
  return site ? `/inspect?site=${site}` : '/inspect';
};

export const getInspections = async (req, res, next) => {
  try {
    const scope = await writeScopeFor(req);
    let sites = await sitesFor(scope);
    const only = UUID.test(String(req.query?.site || '')) ? String(req.query.site) : null;
    if (only) sites = sites.filter((s) => s.uuid === only);
    const today = londonToday();
    const bySite = await inspections.itemsBySite(sites.map((s) => s._id), today);
    const order = { overdue: 0, due: 1, 'out-of-use': 2, ok: 3 };
    res.render(view('inspections'), {
      title: 'Inspections',
      sites: sites.map((s) => ({
        ...s,
        items: (bySite.get(String(s._id)) || []).sort((a, b) => order[a.due.state] - order[b.due.state] || a.label.localeCompare(b.label)),
      })),
      allSites: await sitesFor(scope),
      only,
      sitesOnly: scope !== null,
      types: INSPECTION_TYPES,
      photoMb: PHOTO_MB,
    });
  } catch (err) {
    next(err);
  }
};

export const postItem = async (req, res, next) => {
  const siteUuid = String(req.body?.site || '');
  const back = backTo(siteUuid);
  try {
    const scope = await writeScopeFor(req);
    const site = UUID.test(siteUuid) ? await mdb.INTERNAL.site.findOne({ uuid: siteUuid, status: { $ne: 'Completed' } }).select('_id').lean() : null;
    if (!site || !inScope(scope, site._id)) {
      req.flash('error', "Choose one of your open sites.");
      return res.redirect(back);
    }
    const type = String(req.body?.type || '');
    if (!INSPECTION_TYPE_KEYS.includes(type)) {
      req.flash('error', 'Choose what kind of thing it is.');
      return res.redirect(back);
    }
    const label = typeof req.body?.label === 'string' ? req.body.label.replace(/\s+/g, ' ').trim().slice(0, 120) : '';
    if (!label) {
      req.flash('error', 'Say which one it is, so it can be told apart on site.');
      return res.redirect(back);
    }
    await new mdb.INTERNAL.inspectionItem({ siteId: site._id, type, label, addedBy: req.user?._id || null }).save();
    logger.info(`[inspectionController] ${type} "${label}" added on site ${site._id} by ${req.user?._id}`);
    req.flash('success', `Added ${label}. Its first inspection is due now.`);
    return res.redirect(back);
  } catch (err) {
    next(err);
  }
};

export const postInspection = [
  (req, res, next) => {
    upload.single('photo')(req, res, (err) => {
      if (!err) return next();
      req.flash('error', err.code === 'LIMIT_FILE_SIZE'
        ? `That photo is over ${PHOTO_MB} MB. Take it again at a lower size.`
        : 'The photo could not be read. Try again.');
      // Not 'back': the app sends Referrer-Policy: no-referrer, so 'back' is always '/'.
      return res.redirect(backTo(String(req.body?.backSite || ''), String(req.body?.from || '')));
    });
  },
  // csrfService.validate runs here in the router: the body only exists after multer.
  async (req, res, next) => {
    const back = backTo(String(req.body?.backSite || ''), String(req.body?.from || ''));
    try {
      const scope = await writeScopeFor(req);
      const item = await itemFor(req, scope);
      if (!item || item.status === 'removed') return next(fail(404, 'Not found.'));
      const parsed = parseInspection(req.body || {}, item.type);
      if (parsed.error) {
        req.flash('error', parsed.error);
        return res.redirect(back);
      }
      let photo = null;
      if (parsed.result === 'fail' && req.file?.buffer?.length) {
        try {
          photo = await normalisePhoto(req.file.buffer);
        } catch (err) {
          req.flash('error', err.message);
          return res.redirect(back);
        }
      }
      const saved = await inspections.record({ item, user: req.user, parsed, photo });
      logger.info(`[inspectionController] ${item.type} ${item.uuid} ${saved.result} by ${req.user?._id}`);
      if (saved.result === 'pass') {
        req.flash('success', item.status === 'out-of-use' ? `${item.label}: all OK, and back in use.` : `${item.label}: all OK.`);
      } else {
        req.flash('success', `${item.label}: failed${saved.takenOutOfUse ? ' and taken out of use' : ''}. A task to put it right has gone to the site manager.`);
      }
      return res.redirect(back);
    } catch (err) {
      if (err.name === 'ValidationError' || /wrong/.test(err.message || '')) {
        req.flash('error', err.message);
        return res.redirect(back);
      }
      next(err);
    }
  },
];

export const postRemove = async (req, res, next) => {
  const back = backTo(String(req.body?.backSite || ''));
  try {
    const scope = await writeScopeFor(req);
    const item = await itemFor(req, scope);
    if (!item) return next(fail(404, 'Not found.'));
    await mdb.INTERNAL.inspectionItem.updateOne({ _id: item._id }, { $set: { status: 'removed', removedAt: new Date() } });
    logger.info(`[inspectionController] ${item.uuid} removed by ${req.user?._id}`);
    req.flash('success', `${item.label} is off the site. Its inspections are kept.`);
    return res.redirect(back);
  } catch (err) {
    next(err);
  }
};

export const getItem = async (req, res, next) => {
  try {
    const scope = await writeScopeFor(req);
    const item = await itemFor(req, scope);
    if (!item) return next(fail(404, 'Not found.'));
    const [site, history] = await Promise.all([
      mdb.INTERNAL.site.findById(item.siteId).select('uuid title').lean(),
      mdb.INTERNAL.inspection.find({ itemId: item._id }).sort({ inspectedAt: -1 }).limit(200).lean(),
    ]);
    res.render(view('inspectionItem'), {
      title: item.label,
      item: { ...item, due: dueState(item), typeLabel: INSPECTION_TYPES[item.type]?.label || item.type },
      type: INSPECTION_TYPES[item.type],
      site,
      history,
    });
  } catch (err) {
    next(err);
  }
};

export const getPhoto = async (req, res, next) => {
  try {
    const uuid = String(req.params.uuid || '');
    const scope = await writeScopeFor(req);
    const row = UUID.test(uuid) ? await mdb.INTERNAL.inspection.findOne({ uuid }).select('+photo siteId').lean() : null;
    if (!row?.photo?.data || !inScope(scope, row.siteId)) return next(fail(404, 'Not found.'));
    const bytes = Buffer.isBuffer(row.photo.data) ? row.photo.data : Buffer.from(row.photo.data.buffer || row.photo.data);
    res.set('Content-Type', 'image/jpeg');
    res.set('Cache-Control', 'private, max-age=86400');
    res.set('X-Content-Type-Options', 'nosniff');
    return res.send(bytes);
  } catch (err) {
    next(err);
  }
};

export default { getInspections, postItem, postInspection, postRemove, getItem, getPhoto };
