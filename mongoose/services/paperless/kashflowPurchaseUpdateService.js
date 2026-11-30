/**
 * Correcting the lines of a purchase already in KashFlow.
 *
 * KashFlow's PUT /purchases/{number} replaces the whole purchase: anything
 * left out of the body is cleared, payments included. So the body is built
 * from the purchase as KashFlow holds it now (fetched just before), keeping
 * its header, supplier, currency, and each line's nominal, project and VAT
 * level. Only each line's description, quantity, rate and VAT change, and
 * only to what was typed on the correction page.
 *
 * Refused (updateBlockedMessage) when the purchase:
 *   - is on a submitted VAT return. KashFlow refuses those, and they need
 *     reversing instead.
 *   - has payments. Sending them back hasn't been tried against KashFlow, and
 *     leaving them out would delete them.
 *
 * Pure functions, no I/O: the controller fetches and sends.
 */
import { kashflowLineTotals } from './purchaseDraftService.js';

const isNum = (v) => typeof v === 'number' && Number.isFinite(v);
const round2 = (n) => Math.round((n + Number.EPSILON) * 100) / 100;

// Header and line fields the request model accepts (apiDocsConfig: purchases-update)
const HEADER_FIELDS = ['Number', 'IssuedDate', 'DueDate', 'SupplierCode', 'SupplierReference', 'ProjectNumber', 'AdditionalFieldValue', 'IsCISReverseCharge', 'Type'];
const LINE_FIELDS = ['Number', 'Description', 'Quantity', 'Rate', 'VATLevel', 'VATExempt', 'VATAmount', 'NominalCode', 'NominalName', 'ProjectNumber', 'ProductCode', 'TaxCode', 'Disallowed', 'ImportDuty'];

const pick = (obj, keys) => Object.fromEntries(keys.filter((k) => obj?.[k] !== undefined && obj[k] !== null).map((k) => [k, obj[k]]));

/** Why this purchase can't be corrected from here, or null when it can. */
export function updateBlockedMessage(purchase) {
  if (!purchase || typeof purchase !== 'object') return "KashFlow didn't return the purchase.";
  if (Number(purchase.VATReturnId) > 0) {
    return `Purchase #${purchase.Number} is on a submitted VAT return, so KashFlow won't let it be changed. Reverse it in KashFlow instead.`;
  }
  const payments = Array.isArray(purchase.PaymentLines) ? purchase.PaymentLines : [];
  if (payments.length) {
    return `Purchase #${purchase.Number} has ${payments.length === 1 ? 'a payment' : `${payments.length} payments`} against it. Updating it from here would remove ${payments.length === 1 ? 'it' : 'them'}, so correct the lines in KashFlow instead.`;
  }
  if (!Array.isArray(purchase.LineItems) || !purchase.LineItems.length) return `Purchase #${purchase.Number} has no lines in KashFlow.`;
  return null;
}

/**
 * Turn the posted form (arrays from `quantity[]`, `rate[]`, `vat[]`,
 * `description[]`) into one edit per KashFlow line. A blank or unreadable box
 * keeps KashFlow's value. Returns { edits } or { error }.
 */
export function parseLineEdits(body, lineCount) {
  const arr = (k) => {
    const v = body?.[`${k}[]`] ?? body?.[k];
    if (Array.isArray(v)) return v;
    // qs turns a long array (over 20 items) into { 0: …, 1: … }
    if (v && typeof v === 'object') return Object.keys(v).sort((a, b) => a - b).map((i) => v[i]);
    return v == null ? [] : [v];
  };
  const qty = arr('quantity');
  const rate = arr('rate');
  const vat = arr('vat');
  const desc = arr('description');
  const num = (s) => {
    const t = String(s ?? '').trim().replace(/^£\s*/, '').replace(/,/g, '');
    if (t === '') return undefined;
    const n = Number(t);
    return Number.isFinite(n) ? n : NaN;
  };
  const edits = [];
  for (let i = 0; i < lineCount; i++) {
    const e = {};
    const q = num(qty[i]);
    const r = num(rate[i]);
    const v = num(vat[i]);
    if ([q, r, v].some((n) => Number.isNaN(n))) return { error: `Line ${i + 1}: quantity, rate and VAT must be numbers.` };
    if (q !== undefined) {
      if (!(q > 0)) return { error: `Line ${i + 1}: the quantity must be more than 0.` };
      e.Quantity = q;
    }
    if (r !== undefined) e.Rate = Math.round(r * 10000) / 10000;
    if (v !== undefined) e.VATAmount = round2(v);
    if (desc[i] != null && String(desc[i]).trim() !== '') e.Description = String(desc[i]).trim().slice(0, 1000);
    edits.push(e);
  }
  return { edits };
}

/**
 * The PUT body: the purchase as KashFlow has it, with `edits[i]` applied to
 * line i. When a line's net changes and no VAT was typed for it, its VAT is
 * worked out again at its VAT level.
 */
export function buildUpdatePayload(purchase, edits = []) {
  const body = pick(purchase, HEADER_FIELDS);
  if (purchase.Currency && typeof purchase.Currency === 'object') {
    body.Currency = pick(purchase.Currency, ['Code', 'ExchangeRate']);
  }
  body.LineItems = purchase.LineItems.map((li, i) => {
    const out = pick(li, LINE_FIELDS);
    const e = edits[i] || {};
    const before = round2((isNum(li.Quantity) ? li.Quantity : 1) * (isNum(li.Rate) ? li.Rate : 0));
    Object.assign(out, e);
    const after = round2((isNum(out.Quantity) ? out.Quantity : 1) * (isNum(out.Rate) ? out.Rate : 0));
    if (e.VATAmount === undefined && after !== before && isNum(out.VATLevel)) {
      out.VATAmount = round2((after * out.VATLevel) / 100);
    }
    return out;
  });
  body.PaymentLines = [];
  return body;
}

/**
 * Each line as KashFlow has it and as it will be: [{ number, description,
 * before: { quantity, rate, net, vat }, after: {…}, changed }].
 */
export function lineChanges(purchase, payload) {
  const view = (li) => {
    const quantity = isNum(li?.Quantity) ? li.Quantity : 1;
    const rate = isNum(li?.Rate) ? li.Rate : 0;
    return { description: li?.Description || '', quantity, rate, net: round2(quantity * rate), vat: isNum(li?.VATAmount) ? li.VATAmount : null };
  };
  return purchase.LineItems.map((li, i) => {
    const before = view(li);
    const after = view(payload.LineItems[i]);
    const changed = before.description !== after.description || before.quantity !== after.quantity || before.rate !== after.rate || before.vat !== after.vat;
    return { number: i + 1, nominalCode: li.NominalCode ?? null, nominalName: li.NominalName || '', before, after, changed };
  });
}

/**
 * Why the corrected lines can't go: they don't come to the totals typed from
 * the invoice (to the penny, as KashFlow works them out), or nothing changes.
 * Null when they can.
 */
export function updateTotalsProblem(payload, invoiceTotals) {
  const num = (v) => (v == null || v === '' ? null : Number.isFinite(Number(v)) ? Number(v) : null);
  const net = num(invoiceTotals?.NetAmount);
  const vat = num(invoiceTotals?.VATAmount);
  const gross = num(invoiceTotals?.GrossAmount);
  if (net == null && vat == null && gross == null) {
    return "The invoice's totals weren't entered, so the corrected lines can't be checked against them.";
  }
  const kf = kashflowLineTotals(payload);
  const off = (a, b) => Math.abs(a - b) >= 0.005;
  const out = [];
  if (net != null && off(kf.net, net)) out.push(`net ${kf.net.toFixed(2)} (invoice ${net.toFixed(2)})`);
  if (vat != null && off(kf.vat, vat)) out.push(`VAT ${kf.vat.toFixed(2)} (invoice ${vat.toFixed(2)})`);
  if (gross != null && off(kf.gross, gross) && !out.length) out.push(`a total of ${kf.gross.toFixed(2)} (invoice ${gross.toFixed(2)})`);
  if (!out.length) return null;
  return `The lines don't add up to the invoice: in KashFlow they would come to ${out.join(' and ')}.`;
}

/** One line per changed KashFlow line, for the document's history. */
export function describeChanges(changes) {
  const money = (n) => (n == null ? '—' : Number(n).toFixed(2));
  const qr = (v) => `${+v.quantity.toFixed(4)} × ${v.rate}`;
  return changes.filter((c) => c.changed).map((c) => {
    const parts = [];
    if (c.before.quantity !== c.after.quantity || c.before.rate !== c.after.rate) parts.push(`${qr(c.before)} → ${qr(c.after)}`);
    if (c.before.vat !== c.after.vat) parts.push(`VAT ${money(c.before.vat)} → ${money(c.after.vat)}`);
    if (c.before.description !== c.after.description) parts.push('description changed');
    return `Line ${c.number}: ${parts.join(', ')}`;
  }).join('; ');
}

export default { updateBlockedMessage, parseLineEdits, buildUpdatePayload, lineChanges, updateTotalsProblem, describeChanges };
