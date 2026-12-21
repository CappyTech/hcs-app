/**
 * documentWordingController.js — the preview on Settings → Document
 * notifications → Wording (6.228.0).
 *
 * POST /admin/config/document-notifications/preview (admin) takes the page's
 * unsaved boxes and the chosen document, and returns a standalone page for
 * the preview iframe under PREVIEW_CSP. It sends and records nothing.
 */

import mdb from '../services/mongooseDatabaseService.js';
import configStore from '../../services/configStoreService.js';
import emailBrandingService from '../services/emailBrandingService.js';
import notificationService from '../../services/notificationService.js';
import logger from '../../services/loggerService.js';
import wordingSvc from '../services/paperless/documentWordingService.js';
import notifySvc from '../services/paperless/documentNotifyService.js';
import { documentTypeQuery } from '../config/paperlessTypesConfig.js';

/** Which documents each notice is previewed with: their Paperless types. */
const PREVIEW_TYPES = {
  invoice_approval: ['purchaseInvoice', 'subcontractorInvoice'],
  credit_note: ['purchaseInvoice', 'subcontractorInvoice'],
  statement_approval: ['supplierStatement'],
};
const RECENT = 10;

/** The last few documents of the given types (any type when none), newest first; [] on any failure. */
async function recentDocuments(OcrDocument, typeKeys) {
  if (!OcrDocument) return [];
  try {
    const filter = { deleted: { $ne: true } };
    if (typeKeys) filter.$or = typeKeys.flatMap((k) => documentTypeQuery(k).$or);
    const rows = await OcrDocument.find(filter).sort({ added: -1, paperlessId: -1 }).limit(RECENT).select('paperlessId title').lean();
    return (rows || []).map((d) => ({ paperlessId: d.paperlessId, title: d.title || `Document ${d.paperlessId}` }));
  } catch (err) {
    logger.warn(`[documentWording] recent documents unavailable: ${err.message}`);
    return [];
  }
}

/**
 * What the Wording card on the Document notifications page draws: each
 * notice with its boxes (saved value, standard wording, whether saved), an
 * Edited badge, and the recent documents it can be previewed with.
 */
export async function wordingView(OcrDocument = mdb.PAPERLESS?.OcrDocument) {
  const anyType = recentDocuments(OcrDocument, null);
  const byType = {};
  const docsFor = (id) => {
    const types = PREVIEW_TYPES[id];
    if (!types) return anyType;
    const k = types.join(',');
    byType[k] ||= recentDocuments(OcrDocument, types);
    return byType[k];
  };
  return Promise.all(Object.entries(wordingSvc.WORDING).map(async ([id, notice]) => ({
    id,
    label: notice.label,
    edited: Object.keys(notice.fields).some((f) => wordingSvc.isEdited(id, f)),
    fields: Object.entries(notice.fields).map(([name, f]) => ({
      key: f.key,
      field: name,
      label: { subject: 'Subject', heading: 'Heading', body: 'Message', discord: 'Discord post' }[name],
      type: name === 'body' ? 'textarea' : 'text',
      value: wordingSvc.stored(id, name),
      standard: f.standard,
      // Go back only clears what was saved on this page; a value from the
      // server's environment is shown as such instead
      stored: configStore.has(f.key),
      fromServer: !configStore.has(f.key) && Boolean(wordingSvc.stored(id, name)),
    })),
    documents: await docsFor(id),
  })));
}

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
    const { box, emailHtml } = notifySvc.previewHtml({ noticeId, doc, wording, branding });
    // A Discord-only notice has no email to show: just the box, on a bare page
    res.type('html').send(emailHtml || `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>Preview</title></head><body style="margin:0;background:#ffffff;">${box}</body></html>`);
  } catch (err) {
    next(err);
  }
};

export default { postPreview, wordingView };
