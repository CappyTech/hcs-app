import path from 'path';
import multer from 'multer';
import { fromZonedTime, formatInTimeZone } from 'date-fns-tz';
import mdb from '../services/mongooseDatabaseService.js';
import logger from '../../services/loggerService.js';
import { normalisePhoto } from '../services/inspectionService.js';
import { londonToday, dayRange } from '../services/siteDayService.js';
import { flagForAccident } from '../services/ramsReviewService.js';
import { notifyNewReport } from './accidentController.js';
import { RIDDOR_PROMPTS, RIDDOR_PROMPT_KEYS } from '../config/riddorPromptsConfig.js';

/**
 * The quick report (/accident-report/quick, RAMS PR 12): a near miss in
 * thirty seconds. What kind, one line, an optional photo, and the site
 * filled in from where the reporter is planned today (or the site day card
 * that linked here). An injury also asks who was hurt and the RIDDOR
 * prompts (riddorPromptsConfig), so Health & Safety know straight away if it
 * may need reporting to the HSE.
 *
 * It goes into the accident book like the full form (/accident-report), with
 * source 'quick': the same email to Health & Safety, and the site's RAMS
 * flagged for review.
 */

const view = path.join('tailwindcss', 'healthSafety', 'quickReport');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TZ = 'Europe/London';
const PHOTO_MB = 12;
export const QUICK_KINDS = ['Near miss', 'Injury', 'Property damage', 'Dangerous occurrence'];
const line = (v, max) => (typeof v === 'string' ? v.replace(/\s+/g, ' ').trim().slice(0, max) : '');

const upload = multer({ storage: multer.memoryStorage(), limits: { fileSize: PHOTO_MB * 1024 * 1024, files: 1 } });

/**
 * The quick form → a new accident book entry, or { error }.
 * @param {Object} body
 * @param {Object} o
 * @param {Object} o.user   the reporter
 * @param {Array}  o.sites  open sites [{ _id, uuid }]
 * @param {Date}   o.now
 */
export function parseQuick(body = {}, { user, sites = [], now = new Date() } = {}) {
  const category = QUICK_KINDS.includes(body.category) ? body.category : null;
  if (!category) return { error: 'Choose what happened: a near miss, an injury, damage or a dangerous occurrence.' };
  const description = line(body.description, 300);
  if (!description) return { error: 'Say in a line what happened.' };

  // When: now, or a time earlier today.
  let occurredAt = now;
  if (body.time) {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(body.time))) return { error: 'The time is not a valid time.' };
    occurredAt = fromZonedTime(`${formatInTimeZone(now, TZ, 'yyyy-MM-dd')}T${body.time}:00`, TZ);
    if (Number.isNaN(occurredAt.getTime()) || occurredAt > new Date(now.getTime() + 5 * 60 * 1000)) {
      return { error: 'That time is later than now. For an earlier day, use the full report form.' };
    }
  }

  const doc = { category, description, occurredAt, reportedBy: user._id, source: 'quick', location: line(body.location, 200) };
  if (body.site) {
    const site = sites.find((s) => s.uuid === String(body.site));
    if (!site) return { error: 'Choose a site from the list.' };
    doc.siteId = site._id;
  }
  if (!doc.siteId && !doc.location) return { error: 'Choose the site, or say where it happened.' };

  if (category === 'Injury') {
    if (body.who === 'me') {
      if (user.employeeId) doc.employeeId = user.employeeId;
      else if (user.subcontractorId) doc.subcontractorId = user.subcontractorId;
      else doc.personName = line(user.name || user.username, 120) || 'The reporter';
    } else if (body.who === 'other') {
      doc.personName = line(body.personName, 120);
      if (!doc.personName) return { error: 'Give the name of the person who was hurt.' };
    } else {
      return { error: 'Say who was hurt.' };
    }
    doc.injuryDetails = line(body.injuryDetails, 300);
    const ticked = [...new Set([].concat(body.riddor ?? []).map(String))].filter((k) => RIDDOR_PROMPT_KEYS.includes(k));
    if (ticked.length) doc.riddorPrompts = ticked;
  }
  return { doc };
}

/** Where the user is planned to work today, as a site uuid, or ''. */
async function plannedSiteToday(user, sites) {
  const who = user?.employeeId ? { employeeId: user.employeeId } : user?.subcontractorId ? { subcontractorId: user.subcontractorId } : null;
  const range = dayRange(londonToday());
  if (!who || !range) return '';
  const day = await mdb.INTERNAL.attendance
    .findOne({ ...who, date: { $gte: range[0], $lte: range[1] }, type: 'work', status: { $ne: 'rejected' }, siteId: { $ne: null } })
    .select('siteId').lean();
  return day ? sites.find((s) => String(s._id) === String(day.siteId))?.uuid || '' : '';
}

const openSites = () => mdb.INTERNAL.site.find({ status: { $ne: 'Completed' } }).select('_id uuid title').sort({ title: 1 }).lean();

export const getQuick = async (req, res, next) => {
  try {
    const sites = await openSites();
    const asked = UUID.test(String(req.query?.site || '')) && sites.some((s) => s.uuid === req.query.site) ? String(req.query.site) : '';
    res.render(view, {
      title: 'Quick report',
      sites,
      site: asked || await plannedSiteToday(req.user, sites),
      kind: QUICK_KINDS.includes(req.query?.kind) ? req.query.kind : 'Near miss',
      kinds: QUICK_KINDS,
      riddor: RIDDOR_PROMPTS,
      photoMb: PHOTO_MB,
      from: req.query?.from === 'site-day' ? 'site-day' : '',
    });
  } catch (err) {
    next(err);
  }
};

export const postQuick = [
  (req, res, next) => {
    upload.single('photo')(req, res, (err) => {
      if (!err) return next();
      req.flash('error', err.code === 'LIMIT_FILE_SIZE'
        ? `That photo is over ${PHOTO_MB} MB. Take it again at a lower size.`
        : 'The photo could not be read. Try again.');
      return res.redirect('/accident-report/quick');
    });
  },
  // csrfService.validate runs here in the router: the body only exists after multer.
  async (req, res, next) => {
    const again = `/accident-report/quick${UUID.test(String(req.body?.site || '')) ? `?site=${req.body.site}` : ''}`;
    try {
      const { doc, error } = parseQuick(req.body || {}, { user: req.user, sites: await openSites() });
      if (error) {
        req.flash('error', error);
        return res.redirect(again);
      }
      if (req.file?.buffer?.length) {
        try {
          doc.photo = await normalisePhoto(req.file.buffer);
          doc.hasPhoto = !!doc.photo;
        } catch (err) {
          req.flash('error', err.message);
          return res.redirect(again);
        }
      }
      const saved = await new mdb.INTERNAL.accidentReport(doc).save();
      logger.info(`[quickReport] ${saved.category} ${saved.uuid} reported by ${req.user._id}${saved.riddorPrompts?.length ? ' (RIDDOR prompts ticked)' : ''}`);
      await notifyNewReport(saved);
      await flagForAccident(saved);
      req.flash('success', saved.category === 'Near miss'
        ? 'Thank you. Your near miss is in the accident book and Health & Safety have been told.'
        : 'Thank you. Your report is in the accident book and Health & Safety have been told.');
      const back = req.body?.from === 'site-day' && saved.siteId
        ? `/site-day?site=${(await mdb.INTERNAL.site.findById(saved.siteId).select('uuid').lean())?.uuid || ''}`
        : '/accident-report/mine';
      return res.redirect(back);
    } catch (err) {
      if (err.name === 'ValidationError') {
        req.flash('error', err.message);
        return res.redirect(again);
      }
      next(err);
    }
  },
];

export default { getQuick, postQuick, parseQuick, QUICK_KINDS };
