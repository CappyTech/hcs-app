/**
 * documentWordingController.js — the preview on Settings → Document
 * notifications → Wording (6.228.0).
 *
 * POST /admin/config/document-notifications/preview (admin) takes the page's
 * unsaved boxes and the chosen document, and returns a standalone page for
 * the preview iframe under PREVIEW_CSP. It sends and records nothing.
 */

import mdb from '../services/mongooseDatabaseService.js';
import emailBrandingService from '../services/emailBrandingService.js';
import notificationService from '../../services/notificationService.js';
import logger from '../../services/loggerService.js';
import wordingSvc from '../services/paperless/documentWordingService.js';
import notifySvc from '../services/paperless/documentNotifyService.js';

/** The chosen document, or a made-up one when none is chosen or it can't be found. */
async function previewDocument(noticeId, raw) {
  const paperlessId = Number.parseInt(String(raw ?? ''), 10);
  if (Number.isInteger(paperlessId) && paperlessId > 0) {
    try {
      const doc = await mdb.PAPERLESS?.OcrDocument?.findOne({ paperlessId, deleted: { $ne: true } }).lean();
      if (doc) return doc;
    } catch (err) {
      logger.warn(`[documentWording] preview document ${paperlessId} unavailable: ${err.message}`);
    }
  }
  return wordingSvc.sampleDocument(noticeId);
}

export const postPreview = async (req, res, next) => {
  try {
    const noticeId = String(req.body?.notice ?? '');
    if (!Object.hasOwn(wordingSvc.WORDING, noticeId)) {
      return res.status(400).type('text').send('Unknown notice.');
    }
    const wording = {};
    for (const f of Object.values(wordingSvc.WORDING[noticeId].fields)) {
      if (typeof req.body[f.key] === 'string') wording[f.key] = req.body[f.key];
    }
    const doc = await previewDocument(noticeId, req.body[`paperlessId__${noticeId}`]);
    let branding = null;
    try { branding = await emailBrandingService.get(); } catch (err) { logger.warn(`[documentWording] branding unavailable: ${err.message}`); }
    res.setHeader('Content-Security-Policy', notificationService.PREVIEW_CSP);
    res.type('html').send(notifySvc.previewHtml({ noticeId, doc, wording, branding }));
  } catch (err) {
    next(err);
  }
};

export default { postPreview };
