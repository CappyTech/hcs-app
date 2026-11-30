/**
 * Purchases in KashFlow that don't come to the invoice they were sent from.
 *
 * Before 6.111.7 a line with a quantity but no price (bricks per thousand,
 * ties per hundred, a discounted line) went to KashFlow as quantity × the
 * line total, so the purchase came out at many times the invoice. This finds
 * every linked document whose KashFlow purchase (hcs-app's synced copy in the
 * REST namespace, so KashFlow itself isn't called) differs from the invoice's
 * typed totals, and points at the lines that look like that mistake.
 *
 * Pure: the controller loads the documents and purchases.
 */
import { buildPurchaseDraftFromOcr } from './purchaseDraftService.js';
import { customFieldsWithEntry } from './entryOverlay.js';

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;
const off = (a, b) => Math.abs(a - b) >= 0.005;

/** The invoice's typed totals, as the send checks them: the entry first, then the Paperless fields. */
export function invoiceTotalsOf(doc) {
  try {
    const t = buildPurchaseDraftFromOcr(doc)?.InvoiceTotals;
    return t && (isNum(t.NetAmount) || isNum(t.VATAmount)) ? t : null;
  } catch {
    return null;
  }
}

/**
 * KashFlow lines that look like quantity × the line total: a quantity other
 * than 1, whose rate is one of the invoice's line totals while quantity ×
 * rate isn't. Returns [{ number, quantity, rate, net, expected }].
 */
export function suspectLines(purchase, doc) {
  // The line totals typed from the invoice: the entry's, else Paperless's Total_LineN fields
  const totals = customFieldsWithEntry(doc)
    .filter((cf) => /^total_line\d+$/i.test(String(cf.fieldName || '').trim()))
    .map((cf) => Number(String(cf.value ?? '').replace(/[£,\s]/g, '')))
    .filter((n) => Number.isFinite(n) && n !== 0);
  const out = [];
  (purchase?.LineItems || []).forEach((li, i) => {
    const q = li?.Quantity;
    const r = li?.Rate;
    if (!isNum(q) || !isNum(r) || q === 1 || q <= 0) return;
    const net = round2(q * r);
    if (totals.some((t) => !off(t, r)) && !totals.some((t) => !off(t, net))) {
      out.push({ number: i + 1, quantity: q, rate: r, net, expected: r });
    }
  });
  return out;
}

/**
 * One linked document set against its KashFlow purchase. Null when they agree;
 * otherwise { kfNet, kfVat, invoiceNet, invoiceVat, netDiff, vatDiff, suspects }.
 */
export function mismatchOf(doc, purchase, totals = invoiceTotalsOf(doc)) {
  if (!purchase || !totals) return null;
  const kfNet = isNum(purchase.NetAmount) ? purchase.NetAmount : null;
  const kfVat = isNum(purchase.VATAmount) ? purchase.VATAmount : null;
  const invoiceNet = isNum(totals.NetAmount) ? totals.NetAmount : null;
  const invoiceVat = isNum(totals.VATAmount) ? totals.VATAmount : null;
  const netDiff = kfNet != null && invoiceNet != null && off(kfNet, invoiceNet) ? round2(kfNet - invoiceNet) : 0;
  const vatDiff = kfVat != null && invoiceVat != null && off(kfVat, invoiceVat) ? round2(kfVat - invoiceVat) : 0;
  if (!netDiff && !vatDiff) return null;
  return { kfNet, kfVat, invoiceNet, invoiceVat, netDiff, vatDiff, suspects: suspectLines(purchase, doc) };
}

/**
 * The report: every mismatch, biggest first, and counts of what couldn't be
 * checked. `purchases` is a Map of KashFlow purchase Number → synced purchase.
 */
export function mismatchReport(docs, purchases) {
  const rows = [];
  let checked = 0;
  let noTotals = 0;
  let notSynced = 0;
  for (const doc of docs || []) {
    const purchase = purchases.get(Number(doc.kashflowPurchaseNumber));
    if (!purchase) { notSynced += 1; continue; }
    const totals = invoiceTotalsOf(doc);
    if (!totals) { noTotals += 1; continue; }
    checked += 1;
    const m = mismatchOf(doc, purchase, totals);
    if (!m) continue;
    rows.push({
      paperlessId: doc.paperlessId,
      title: doc.title || '',
      supplier: purchase.SupplierName || doc.correspondent?.name || '',
      subcontractor: /subcontract/i.test(doc.documentType?.name || ''),
      purchaseNumber: Number(doc.kashflowPurchaseNumber),
      sentAt: doc.lastSentAt || null,
      paid: isNum(purchase.TotalPaidAmount) && purchase.TotalPaidAmount > 0,
      onVatReturn: Number(purchase.VATReturnId) > 0,
      ...m,
    });
  }
  rows.sort((a, b) => Math.abs(b.netDiff) + Math.abs(b.vatDiff) - (Math.abs(a.netDiff) + Math.abs(a.vatDiff)));
  return { rows, checked, noTotals, notSynced, total: (docs || []).length };
}

export default { invoiceTotalsOf, suspectLines, mismatchOf, mismatchReport };
