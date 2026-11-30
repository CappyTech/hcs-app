/**
 * Correct the lines of a purchase already in KashFlow, from the document it
 * was sent from: GET shows the purchase as KashFlow has it now, with boxes for
 * each line's description, quantity, rate and VAT; POST with `action=check`
 * shows what the corrected lines come to; POST with `action=update` and the
 * confirm box ticked sends the whole purchase back (PUT /purchases/{number}).
 *
 * The guards and the body are in kashflowPurchaseUpdateService. The corrected
 * lines must come to the invoice's typed totals to the penny, like a send.
 * Whoever saved the entry can't change the purchase (separation of duties,
 * as for sending).
 */
import path from 'path';
import mdb from '../services/mongooseDatabaseService.js';
import sod from '../services/separationOfDutiesService.js';
import logger from '../../services/loggerService.js';
import kfSession from '../../services/kashflowSessionService.js';
import hcsSync from '../services/hcsSyncService.js';
import { buildPurchaseDraftById } from '../services/paperless/purchaseDraftService.js';
import { actorFromUser } from '../services/paperless/documentStateService.js';
import upd from '../services/paperless/kashflowPurchaseUpdateService.js';

const kfBase = () => (process.env.KASHFLOW_API_BASE_URL || 'https://api.kashflow.com/v2').replace(/\/+$/, '');
const hasDirectAuth = () => !!(
  process.env.KASHFLOW_SESSION_TOKEN || process.env.KFSESSIONTOKEN || process.env.KASHFLOW_EXTERNAL_TOKEN
  || ((process.env.KASHFLOW_API_USERNAME || process.env.KFUSERNAME)
    && (process.env.KASHFLOW_API_PASSWORD || process.env.KFPASSWORD)
    && (process.env.KASHFLOW_MEMORABLE || process.env.KFMEMORABLE))
);

async function kfRequest(method, number, body) {
  const url = `${kfBase()}/purchases/${encodeURIComponent(number)}`;
  const resp = await kfSession.withKfAuth((token) => kfSession.kfAxios.request({
    method,
    url,
    data: body,
    timeout: 20000,
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Authorization: `KfToken ${token}`,
      'User-Agent': `sms-app/${process.env.npm_package_version || '0.0.0'}`,
    },
  }));
  return resp;
}

/** KashFlow and hcs-sync calls; tests replace them so nothing live is touched. */
export const deps = {
  configured: hasDirectAuth,
  fetchPurchase: async (number) => (await kfRequest('get', number)).data,
  putPurchase: async (number, body) => kfRequest('put', number, body),
  invoiceTotals: async (paperlessId) => (await buildPurchaseDraftById(paperlessId))?.InvoiceTotals || null,
  pullPurchase: (number) => hcsSync.pullEntity('purchase', number),
};

const back = (paperlessId) => `/paperless/ocr/${paperlessId}`;
const kfError = (err) => {
  const status = err?.response?.status;
  const data = err?.response?.data;
  const said = data && typeof data === 'object' ? (data.Message || data.Error || '') : '';
  return [status, said || err.message].filter(Boolean).join(' ');
};

async function loadDoc(req, res) {
  const paperlessId = parseInt(req.params.paperlessId, 10);
  if (!Number.isFinite(paperlessId)) {
    res.status(400).render(path.join('tailwindcss', 'error'), { title: '400 - Bad Request', error: { title: '400 - Bad Request', message: 'Invalid paperlessId' } });
    return null;
  }
  await mdb.connect();
  const doc = await mdb.PAPERLESS.OcrDocument.findOne({ paperlessId })
    .select('paperlessId title correspondent documentType kashflowPurchaseNumber entry.savedBy entry.lines').lean();
  if (!doc) {
    res.status(404).render(path.join('tailwindcss', 'error'), { title: '404 - Not Found', error: { title: '404 - Not Found', message: 'OCR document not found.' } });
    return null;
  }
  if (!doc.kashflowPurchaseNumber) {
    req.flash('error', "This document isn't linked to a KashFlow purchase, so there's nothing to update.");
    res.redirect(back(paperlessId));
    return null;
  }
  if (!deps.configured()) {
    req.flash('error', "KashFlow isn't set up for sending from hcs-app, so the purchase can't be updated from here.");
    res.redirect(back(paperlessId));
    return null;
  }
  return doc;
}

function render(res, { doc, purchase, payload, totals, blocked, problem, checked }) {
  res.render(path.join('tailwindcss', 'paperless', 'kashflowUpdate'), {
    title: `Update purchase #${doc.kashflowPurchaseNumber} in KashFlow`,
    doc,
    purchase,
    changes: purchase && payload ? upd.lineChanges(purchase, payload) : [],
    totals,
    blocked,
    problem,
    checked: !!checked,
  });
}

/** GET /paperless/ocr/:paperlessId/kashflow-update */
export const getKashflowUpdate = async (req, res, next) => {
  try {
    const doc = await loadDoc(req, res);
    if (!doc) return;
    let purchase;
    try {
      purchase = await deps.fetchPurchase(doc.kashflowPurchaseNumber);
    } catch (err) {
      logger.warn(`[kashflow-update] fetch of purchase #${doc.kashflowPurchaseNumber} failed: ${kfError(err)}`);
      req.flash('error', `Couldn't fetch purchase #${doc.kashflowPurchaseNumber} from KashFlow: ${kfError(err)}`);
      return res.redirect(back(doc.paperlessId));
    }
    const blocked = upd.updateBlockedMessage(purchase);
    const totals = await deps.invoiceTotals(doc.paperlessId).catch(() => null);
    const payload = blocked ? null : upd.buildUpdatePayload(purchase, []);
    render(res, { doc, purchase, payload, totals, blocked, problem: null });
  } catch (err) {
    next(err);
  }
};

/** POST /paperless/ocr/:paperlessId/kashflow-update  (action=check | update) */
export const postKashflowUpdate = async (req, res, next) => {
  try {
    const doc = await loadDoc(req, res);
    if (!doc) return;
    const paperlessId = doc.paperlessId;
    const number = doc.kashflowPurchaseNumber;
    const sending = req.body?.action === 'update';
    if (sending && sod.blocks(req.user, doc.entry?.savedBy)) {
      req.flash('error', sod.MESSAGES.sendInvoice);
      return res.redirect(`/paperless/ocr/${paperlessId}/kashflow-update`);
    }
    // Fetched again, never taken from the form: the body must be KashFlow's
    // purchase as it is now, or a change made there since would be undone
    let purchase;
    try {
      purchase = await deps.fetchPurchase(number);
    } catch (err) {
      req.flash('error', `Couldn't fetch purchase #${number} from KashFlow: ${kfError(err)}`);
      return res.redirect(back(paperlessId));
    }
    const blocked = upd.updateBlockedMessage(purchase);
    const totals = await deps.invoiceTotals(paperlessId).catch(() => null);
    if (blocked) return render(res, { doc, purchase, payload: null, totals, blocked, problem: null });

    const parsed = upd.parseLineEdits(req.body, purchase.LineItems.length);
    if (parsed.error) {
      return render(res, { doc, purchase, payload: upd.buildUpdatePayload(purchase, []), totals, blocked: null, problem: parsed.error, checked: true });
    }
    const payload = upd.buildUpdatePayload(purchase, parsed.edits);
    const changes = upd.lineChanges(purchase, payload);
    const problem = !changes.some((c) => c.changed)
      ? 'Nothing has changed: every line is as KashFlow has it.'
      : upd.updateTotalsProblem(payload, totals);
    if (!sending || problem) return render(res, { doc, purchase, payload, totals, blocked: null, problem, checked: true });
    if (req.body?.confirm !== 'yes') {
      return render(res, { doc, purchase, payload, totals, blocked: null, problem: `Tick the box to confirm purchase #${number} should be changed in KashFlow.`, checked: true });
    }

    try {
      const resp = await deps.putPurchase(number, payload);
      logger.info(`[kashflow-update] purchase #${number} updated for paperlessId=${paperlessId}, status=${resp?.status}`);
    } catch (err) {
      logger.error(`[kashflow-update] update of purchase #${number} failed for paperlessId=${paperlessId}: ${kfError(err)}`);
      return render(res, { doc, purchase, payload, totals, blocked: null, problem: `KashFlow refused the update: ${kfError(err)}. Nothing was changed.`, checked: true });
    }

    const actor = actorFromUser(req.user);
    const note = `Purchase #${number} updated in KashFlow. ${upd.describeChanges(changes)}`;
    await mdb.PAPERLESS.OcrDocument.updateOne({ paperlessId }, {
      $push: { processingHistory: { field: 'kashflow', from: null, to: null, action: 'kashflow_update', at: new Date(), by: actor ? { userId: actor.userId ?? null, name: actor.name ?? null } : null, note } },
    }).catch((err) => logger.warn(`[kashflow-update] history for ${paperlessId} not saved: ${err.message}`));

    // hcs-app's copy of the purchase comes from hcs-sync: ask it to pull this one now
    let synced = true;
    try {
      await deps.pullPurchase(number);
    } catch (err) {
      synced = false;
      logger.warn(`[kashflow-update] hcs-sync pull of purchase #${number} failed: ${err.message}`);
    }
    req.flash('success', `Purchase #${number} updated in KashFlow.${synced ? '' : ' hcs-app will show the new lines after the next sync.'}`);
    return res.redirect(back(paperlessId));
  } catch (err) {
    next(err);
  }
};

export default { getKashflowUpdate, postKashflowUpdate, deps };
