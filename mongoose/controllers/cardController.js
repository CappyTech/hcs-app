import path from 'path';
import multer from 'multer';
import qrcode from 'qrcode';
import mdb from '../services/mongooseDatabaseService.js';
import logger from '../../services/loggerService.js';
import { writeScopeFor, formOptions } from './inductionController.js';
import { normalisePhoto } from '../services/inspectionService.js';
import cards, {
  LINK_DAYS, MAX_ROWS, PHOTO_MB, CARD_TYPES, uploadUrl, makeToken, linkProblem, findByToken, parseUpload, closeCheckTaskIfDone,
} from '../services/cardUploadService.js';
import { looksLikeToken } from '../services/ramsSignService.js';
import { companyName } from '../../services/organisationService.js';

/**
 * Card uploads and checks (RAMS PR 12).
 *
 *   GET  /cards/links               make a one-time link for a subcontractor firm
 *   POST /cards/links                 (shown once, as a link and a QR code)
 *   POST /cards/links/:uuid/cancel
 *   GET  /cards/check               uploaded cards waiting to be checked
 *   POST /cards/:uuid/checked       correct what was typed, mark it checked
 *   POST /cards/:uuid/remove        not right: remove it
 *   GET  /cards/photo/:uuid         the card's photo
 *   GET  /upload-cards?t=…          the firm's page (no sign-in, authService PUBLIC_PATHS)
 *   POST /upload-cards
 *
 * Site Managers and Supervisors (Health & Safety at edit on their own sites)
 * make links for, and check the cards of, the firms on their sites; Health
 * & Safety on every site and admins, every firm.
 */

const view = (name) => path.join('tailwindcss', 'healthSafety', name);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const SESSION_KEY = 'cardUploadLinkShown';
const fail = (statusCode, message) => Object.assign(new Error(message), { statusCode });
const ymd = (s) => (/^\d{4}-\d{2}-\d{2}$/.test(String(s || '')) && !Number.isNaN(Date.parse(s)) ? new Date(`${s}T00:00:00Z`) : null);

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: PHOTO_MB * 1024 * 1024, files: MAX_ROWS },
}).fields(Array.from({ length: MAX_ROWS }, (_, i) => ({ name: `photo${i}`, maxCount: 1 })));

/** The firms the viewer may send links to and check cards for: [{ value: 's:<id>', label, siteIds }]. */
async function firmsFor(scope) {
  const options = await formOptions(scope);
  return { firms: options.people.filter((p) => p.value.startsWith('s:')), sites: options.sites };
}
const firmIds = (firms) => firms.map((f) => f.value.slice(2));

/** An uploaded card the viewer may check, or null. */
async function cardFor(req, scope) {
  const uuid = String(req.params.uuid || '');
  if (!UUID.test(uuid)) return null;
  const rec = await mdb.INTERNAL.trainingRecord.findOne({ uuid, uploadLinkId: { $ne: null } }).lean();
  if (!rec) return null;
  if (scope === null) return rec;
  const { firms } = await firmsFor(scope);
  return firmIds(firms).includes(String(rec.subcontractorId)) ? rec : null;
}

export const getLinks = async (req, res, next) => {
  try {
    const scope = await writeScopeFor(req);
    const { firms, sites } = await firmsFor(scope);
    const q = scope === null ? {} : { subcontractorId: { $in: firmIds(firms) } };
    const links = await mdb.INTERNAL.cardUploadLink.find(q).sort({ createdAt: -1 }).limit(50).lean();
    // A link just made: shown once, then gone from the session.
    let shown = null;
    const waiting = req.session?.[SESSION_KEY];
    if (waiting) {
      delete req.session[SESSION_KEY];
      const base = process.env.BASE_URL || `${req.protocol}://${req.get('host')}`;
      const url = uploadUrl(base, waiting.token);
      shown = { firmName: waiting.firmName, url, qr: await qrcode.toDataURL(url, { margin: 1, width: 220 }) };
    }
    const now = new Date();
    res.render(view('cardLinks'), {
      title: 'Card upload links',
      firms,
      sites,
      sitesOnly: scope !== null,
      links: links.map((l) => ({ ...l, problem: linkProblem(l, now) })),
      shown,
      linkDays: LINK_DAYS,
      firm: String(req.query?.firm || ''),
    });
  } catch (err) {
    next(err);
  }
};

export const postLink = async (req, res, next) => {
  try {
    const scope = await writeScopeFor(req);
    const { firms, sites } = await firmsFor(scope);
    const firm = firms.find((f) => f.value === String(req.body?.firm || ''));
    if (!firm) {
      req.flash('error', 'Choose a subcontractor working on one of your sites.');
      return res.redirect('/cards/links');
    }
    const siteId = String(req.body?.site || '');
    const site = siteId ? sites.find((s) => String(s._id) === siteId && firm.siteIds.includes(siteId)) : null;
    const { token, hash, expires } = makeToken();
    const link = await new mdb.INTERNAL.cardUploadLink({
      subcontractorId: firm.value.slice(2),
      firmName: firm.label,
      siteId: site?._id || null,
      tokenHash: hash,
      expiresAt: expires,
      createdBy: req.user?._id || null,
    }).save();
    req.session[SESSION_KEY] = { token, firmName: firm.label };
    logger.info(`[cardController] card upload link ${link.uuid} for supplier ${link.subcontractorId} made by ${req.user?._id}`);
    return res.redirect('/cards/links');
  } catch (err) {
    next(err);
  }
};

export const postCancel = async (req, res, next) => {
  try {
    const scope = await writeScopeFor(req);
    const uuid = String(req.params.uuid || '');
    const link = UUID.test(uuid) ? await mdb.INTERNAL.cardUploadLink.findOne({ uuid }).lean() : null;
    const { firms } = scope === null ? { firms: null } : await firmsFor(scope);
    if (!link || (firms && !firmIds(firms).includes(String(link.subcontractorId)))) return next(fail(404, 'Not found.'));
    await mdb.INTERNAL.cardUploadLink.updateOne({ _id: link._id, usedAt: null }, { $set: { cancelledAt: new Date() } });
    logger.info(`[cardController] card upload link ${link.uuid} cancelled by ${req.user?._id}`);
    req.flash('success', `The link for ${link.firmName} no longer works.`);
    return res.redirect('/cards/links');
  } catch (err) {
    next(err);
  }
};

/** Close the link's check task when its last card has been dealt with. */
async function closeTaskFor(rec) {
  try {
    await closeCheckTaskIfDone(rec.uploadLinkId);
  } catch (err) {
    logger.warn(`[cardController] could not close the check task for ${rec.uuid}: ${err.message}`);
  }
}

export const getCheck = async (req, res, next) => {
  try {
    const scope = await writeScopeFor(req);
    const q = { uploadLinkId: { $ne: null }, checkedDate: null };
    if (scope !== null) q.subcontractorId = { $in: firmIds((await firmsFor(scope)).firms) };
    const rows = await mdb.INTERNAL.trainingRecord.find(q).sort({ createdAt: 1 }).limit(200).lean();
    const linkIds = [...new Set(rows.map((r) => String(r.uploadLinkId)))];
    const firmById = new Map((await mdb.INTERNAL.cardUploadLink.find({ _id: { $in: linkIds } }).select('firmName').lean()).map((l) => [String(l._id), l.firmName]));
    res.render(view('cardCheck'), {
      title: 'Check uploaded cards',
      rows: rows.map((r) => ({ ...r, firmName: firmById.get(String(r.uploadLinkId)) || 'Subcontractor' })),
      types: CARD_TYPES,
    });
  } catch (err) {
    next(err);
  }
};

export const postChecked = async (req, res, next) => {
  try {
    const scope = await writeScopeFor(req);
    const rec = await cardFor(req, scope);
    if (!rec) return next(fail(404, 'Not found.'));
    const type = String(req.body?.type || rec.type);
    if (!CARD_TYPES.includes(type)) {
      req.flash('error', 'Choose what card it is.');
      return res.redirect('/cards/check');
    }
    const expiryDate = req.body?.expiry ? ymd(req.body.expiry) : null;
    if (req.body?.expiry && !expiryDate) {
      req.flash('error', 'The expiry date is not a valid date.');
      return res.redirect('/cards/check');
    }
    const personName = typeof req.body?.personName === 'string' && req.body.personName.trim() ? req.body.personName.replace(/\s+/g, ' ').trim().slice(0, 120) : rec.personName;
    const cardNumber = typeof req.body?.cardNumber === 'string' ? req.body.cardNumber.trim().slice(0, 60) : rec.cardNumber;
    await mdb.INTERNAL.trainingRecord.updateOne({ _id: rec._id }, {
      $set: { type, personName, cardNumber, expiryDate, checkedDate: new Date(), checkedBy: req.user?._id || null },
    });
    logger.info(`[cardController] uploaded card ${rec.uuid} checked by ${req.user?._id}`);
    await closeTaskFor(rec);
    req.flash('success', `${personName}'s ${type} is checked.`);
    return res.redirect('/cards/check');
  } catch (err) {
    next(err);
  }
};

export const postRemove = async (req, res, next) => {
  try {
    const scope = await writeScopeFor(req);
    const rec = await cardFor(req, scope);
    if (!rec || rec.checkedDate) return next(fail(404, 'Not found.'));
    await mdb.INTERNAL.trainingRecord.deleteOne({ _id: rec._id });
    logger.info(`[cardController] uploaded card ${rec.uuid} removed by ${req.user?._id}`);
    await closeTaskFor(rec);
    req.flash('success', `Removed ${rec.personName}'s ${rec.type}. Ask the firm for the right card if it's needed.`);
    return res.redirect('/cards/check');
  } catch (err) {
    next(err);
  }
};

export const getPhoto = async (req, res, next) => {
  try {
    const scope = await writeScopeFor(req);
    const rec = await cardFor(req, scope);
    if (!rec?.hasPhoto) return next(fail(404, 'Not found.'));
    const row = await mdb.INTERNAL.trainingRecord.findById(rec._id).select('+photo').lean();
    if (!row?.photo?.data) return next(fail(404, 'Not found.'));
    const bytes = Buffer.isBuffer(row.photo.data) ? row.photo.data : Buffer.from(row.photo.data.buffer || row.photo.data);
    res.set('Content-Type', 'image/jpeg');
    res.set('Cache-Control', 'private, max-age=86400');
    res.set('X-Content-Type-Options', 'nosniff');
    return res.send(bytes);
  } catch (err) {
    next(err);
  }
};

// ── The firm's page (no sign-in) ──────────────────────────────────────

const done = (res, ok, message, status = 200) => res.status(status).render(view('ramsSignDone'), { title: 'Card upload', ok, message });

export const getUpload = async (req, res, next) => {
  try {
    const token = String(req.query?.t || '');
    const link = await findByToken(token);
    const problem = linkProblem(link);
    if (problem) return done(res, false, problem, 410);
    const site = link.siteId ? await mdb.INTERNAL.site.findById(link.siteId).select('title').lean() : null;
    res.render(view('cardUpload'), {
      title: 'Upload your cards',
      token,
      firmName: link.firmName,
      siteTitle: site?.title || '',
      expiresAt: link.expiresAt,
      rows: MAX_ROWS,
      types: CARD_TYPES,
      photoMb: PHOTO_MB,
    });
  } catch (err) {
    next(err);
  }
};

export const postUpload = [
  (req, res, next) => {
    upload(req, res, (err) => {
      if (!err) return next();
      const token = String(req.query?.t || req.body?.t || '');
      req.flash('error', err.code === 'LIMIT_FILE_SIZE'
        ? `A photo is over ${PHOTO_MB} MB. Take it again at a lower size.`
        : 'The photos could not be read. Try again.');
      return res.redirect(looksLikeToken(token) ? `/upload-cards?t=${encodeURIComponent(token)}` : '/upload-cards');
    });
  },
  // csrfService.validate runs here in the router: the body only exists after multer.
  async (req, res, next) => {
    const token = String(req.body?.t || '');
    const again = looksLikeToken(token) ? `/upload-cards?t=${encodeURIComponent(token)}` : '/upload-cards';
    try {
      const link = await findByToken(token);
      const problem = linkProblem(link);
      if (problem) return done(res, false, problem, 410);
      const parsed = parseUpload(req.body || {}, req.files || {});
      if (parsed.error) {
        req.flash('error', parsed.error);
        return res.redirect(again);
      }
      const photos = new Map();
      for (const c of parsed.cards) {
        try {
          photos.set(c.index, await normalisePhoto(req.files[`photo${c.index}`][0].buffer));
        } catch (err) {
          req.flash('error', `${c.personName}: ${err.message}`);
          return res.redirect(again);
        }
      }
      const saved = await cards.saveUpload(link, parsed.cards, photos);
      if (saved === null) return done(res, false, linkProblem({ usedAt: true }), 410);
      logger.info(`[cardController] ${saved} card(s) uploaded on link ${link.uuid}`);
      return done(res, true, `Thank you. ${saved} card${saved === 1 ? ' has' : 's have'} been sent to ${companyName() || 'us'} to check.`);
    } catch (err) {
      if (err.name === 'ValidationError') {
        req.flash('error', err.message);
        return res.redirect(again);
      }
      next(err);
    }
  },
];

export default { getLinks, postLink, postCancel, getCheck, postChecked, postRemove, getPhoto, getUpload, postUpload };
