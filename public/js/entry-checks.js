/**
 * Pure helpers for the entry screen's suggestions (document-suggestions.js),
 * kept apart so the tests can import them without a DOM.
 */
import { parseMoney, parseDate, parseReference, FIELDS } from './invoice-field-finder.js';
import { parseNumber, fillMissingRates, netOfVat } from './invoice-line-finder.js';

const TYPE = Object.fromEntries(FIELDS.map((f) => [f.field, f.type]));
const money = (v) => `£${Number(v).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const num = (v) => (v === '' || v == null ? null : Number(String(v).replace(/[£,\s]/g, '')));
/** The VAT rates a line can have, in percent (UK: zero, reduced, standard). */
export const VAT_RATES = [0, 5, 20];

/**
 * A line's VAT % as typed: the rate, null when blank, or NaN when it isn't
 * one of VAT_RATES. "20" and "20%" are both 20. Amounts are refused: VAT % is
 * a percentage, and £4.67 of VAT typed into it would otherwise be 4.67%.
 */
export function parseVatRate(v) {
  const s = String(v ?? '').trim();
  if (!s) return null;
  const m = /^(\d+(?:\.0+)?)\s*%?$/.exec(s);
  const n = m ? Number(m[1]) : NaN;
  return VAT_RATES.includes(n) ? n : NaN;
}

/** Why a line's VAT % won't do, or null when it's blank or a rate. */
export function vatRateProblem(v, lineNo) {
  if (!Number.isNaN(parseVatRate(v))) return null;
  return `Line ${lineNo} VAT % is "${String(v).trim()}". VAT % is a percentage (${VAT_RATES.join(', ')}), not an amount.`;
}

/**
 * VAT at the line rates that misses the total VAT, or null. A line with no
 * VAT % goes to KashFlow at 0%, so it counts as 0 here and is named when that
 * leaves VAT out. Shared by the live check and the server.
 * @param {Array<{no: number, total: number, rate: number|null}>} lines  priced lines, `no` as shown on the form
 * @param {number} vat  the invoice's total VAT
 * @param {(n: number) => string} fmt  how to write an amount
 */
export function lineVatProblem(lines, vat, fmt) {
  if (vat == null || !lines.length) return null;
  const lineVat = lines.reduce((s, l) => s + (l.total * (l.rate ?? 0)) / 100, 0);
  // Suppliers round VAT per line or on the total, so allow a penny a line
  if (Math.abs(lineVat - vat) <= Math.max(0.02, 0.01 * lines.length) + 1e-9) return null;
  const comesTo = `VAT at the line rates comes to ${fmt(lineVat)}, but total VAT is ${fmt(vat)}.`;
  const blank = lines.filter((l) => l.rate == null).map((l) => l.no);
  if (!blank.length) return comesTo;
  // Blank rates only explain VAT that's missing, not a credit note or too much VAT
  if (!(vat > lineVat)) return null;
  const names = blank.length === 1 ? `Line ${blank[0]} has` : `Lines ${blank.slice(0, -1).join(', ')} and ${blank.at(-1)} have`;
  return `${names} no VAT %, so ${blank.length === 1 ? 'it counts' : 'they count'} as 0%. ${comesTo}`;
}

const isBlank = (l) => ['description', 'quantity', 'price', 'total', 'vatRate'].every((f) => !l[f] && l[f] !== 0);

/**
 * Lines, VAT and totals that don't add up, from what's in the form right now.
 * @param {object} header  { totalGoods, totalVat, invoiceTotal } as typed
 * @param {Array} lines    [{ description, quantity, price, total, vatRate }] as typed
 */
/**
 * A subcontractor invoice's CIS deduction in the wrong place: typed as the
 * VAT, or taken off the invoice total (the total for KashFlow is the gross;
 * the CIS comes off when it's paid). Shared by the live check and the server.
 * @param {{totalGoods, totalVat, invoiceTotal}} header
 * @param {number|string|null} labour  the labour lines' total
 * @param {number|string|null} cisPct  the supplier's CIS rate, in percent
 * @returns {{messages: string[], vatIsCis: boolean, totalAfterCis: boolean}}
 */
export function cisChecks(header, labour, cisPct) {
  const res = { messages: [], vatIsCis: false, totalAfterCis: false };
  const lab = num(labour);
  const pct = Number(cisPct);
  if (lab == null || !(lab > 0) || !(pct > 0)) return res;
  // Suppliers work it out on the labour as printed, so allow a couple of pence
  const deduction = Math.round(lab * pct) / 100;
  const near = (a, b) => Math.abs(a - b) <= 0.02 + 1e-9;
  const goods = num(header.totalGoods);
  const vat = num(header.totalVat);
  const total = num(header.invoiceTotal);
  if (vat != null && vat > 0 && near(vat, deduction)) {
    res.vatIsCis = true;
    res.messages.push(`Total VAT ${money(vat)} is the CIS deduction (${pct}% of the labour). CIS isn't VAT: enter VAT as 0, unless the invoice charges VAT as well.`);
  }
  if (goods != null && total != null) {
    const gross = goods + (res.vatIsCis ? 0 : vat ?? 0);
    if (near(gross - deduction, total)) {
      res.totalAfterCis = true;
      res.messages.push(`The invoice total ${money(total)} is what's left after the ${money(deduction)} CIS deduction. Enter the gross, ${money(gross)}: the CIS comes off when it's paid.`);
    }
  }
  return res;
}

/**
 * @param {object} [cis] { labour, cisPct } on a subcontractor invoice, so the
 *   CIS deduction is explained rather than reported as totals not adding up
 */
export function liveChecks(header, lines, { labour = null, cisPct = null } = {}) {
  const out = [];
  const goods = num(header.totalGoods);
  const vat = num(header.totalVat);
  const total = num(header.invoiceTotal);
  const cis = cisChecks(header, labour, cisPct);
  out.push(...cis.messages);
  lines.forEach((l, i) => {
    const problem = isBlank(l) ? null : vatRateProblem(l.vatRate, i + 1);
    if (problem) out.push(problem);
  });
  const ls = lines.map((l, i) => ({ ...l, no: i + 1 })).filter((l) => !isBlank(l)).map((l) => {
    const q = num(l.quantity);
    const p = num(l.price);
    const t = num(l.total) ?? (q != null && p != null ? Math.round(q * p * 100) / 100 : null);
    const rate = parseVatRate(l.vatRate);
    return { no: l.no, t, rate };
  });
  const off = (a, b, tol = 0.01) => Math.abs(a - b) > tol + 1e-9;
  const withTotals = ls.filter((l) => l.t != null && Number.isFinite(l.t));
  let incVat = false;
  if (goods != null && withTotals.length) {
    const sum = withTotals.reduce((s, l) => s + l.t, 0);
    // Line totals that include VAT add up to goods + VAT (Toolstation)
    incVat = off(sum, goods) && vat > 0 && !off(sum, goods + vat, Math.max(0.01, 0.01 * withTotals.length));
    if (incVat) out.push(`Lines add up to ${money(sum)}, which is goods + VAT: the line totals include VAT. Use “Take VAT off the lines” to make each line net, so they add up to total goods ${money(goods)}.`);
    else if (off(sum, goods)) out.push(`Lines add up to ${money(sum)}, but total goods is ${money(goods)}.`);
  }
  // A VAT % that isn't a rate has its own message above
  if (!incVat && !cis.vatIsCis && !withTotals.some((l) => Number.isNaN(l.rate))) {
    const problem = lineVatProblem(withTotals.map((l) => ({ no: l.no, total: l.t, rate: l.rate })), vat, money);
    if (problem) out.push(problem);
  }
  if (goods != null && vat != null && total != null && !cis.vatIsCis && !cis.totalAfterCis && off(goods + vat, total)) {
    out.push(`Goods ${money(goods)} + VAT ${money(vat)} is ${money(goods + vat)}, not the invoice total ${money(total)}.`);
  }
  return out;
}

/**
 * The lines in the form made net, when their totals include VAT (they add up
 * to goods + VAT, as liveChecks reports): what the "Take VAT off the lines"
 * button fills in. One entry per line, in form order: null for a blank line,
 * else { price, total, vatRate } as strings for the boxes. Null when the lines
 * aren't VAT inclusive, or a line has no total and no qty × price to go on.
 * Uses the reader's netOfVat, so any penny of rounding goes on the biggest line.
 * @param {object} header  { totalGoods, totalVat } as typed
 * @param {Array} lines    [{ quantity, price, total, vatRate }] as typed
 */
export function netLines(header, lines) {
  const goods = num(header.totalGoods);
  const vat = num(header.totalVat);
  if (!(goods > 0) || !(vat > 0)) return null;
  const idx = [];
  const parsed = [];
  for (const [i, l] of lines.entries()) {
    if (isBlank(l)) continue;
    const q = num(l.quantity);
    const p = num(l.price);
    const t = num(l.total) ?? (q != null && p != null ? Math.round(q * p * 100) / 100 : null);
    const rate = parseVatRate(l.vatRate);
    if (t == null || !Number.isFinite(t) || Number.isNaN(rate)) return null;
    idx.push(i);
    parsed.push({ quantity: q, price: p != null && Number.isFinite(p) ? p : null, total: t, vatRate: rate });
  }
  if (!parsed.length) return null;
  const net = netOfVat(fillMissingRates(parsed, goods, vat), goods, vat);
  if (!net[0]?.vatInclusive) return null;
  const out = lines.map(() => null);
  net.forEach((l, k) => {
    // Price from the net total, so qty × price is the total: 8.74, not 10.49 / 1.2 = 8.7417
    const price = l.price == null ? (lines[idx[k]].price ?? '')
      : String(l.quantity > 0 ? Math.round((l.total / l.quantity) * 10000) / 10000 : l.price);
    out[idx[k]] = {
      price,
      total: l.total.toFixed(2),
      vatRate: String(l.vatRate),
    };
  });
  return out;
}

/**
 * True when the lines in the form are the document's lines: same quantity,
 * price, total and VAT %. Totals alone aren't enough: bricks entered at
 * 794.51 (per thousand) instead of 0.7945 still total 0.79.
 * @param {Array} typed  non-blank form lines, as typed
 * @param {Array} found  lines read from the document
 */
export function sameLines(typed, found) {
  const close = (a, b, tol) => (b == null ? true : a != null && Math.abs(a - b) < tol);
  return typed.length === found.length && typed.every((l, i) => {
    const d = found[i];
    return close(num(l.total), d.total, 0.005)
      && close(num(l.quantity), d.quantity, 1e-6)
      && close(num(l.price), d.price, 0.00005)
      && close(num(l.vatRate), d.vatRate, 1e-6);
  });
}

// A date inside a phrase: "Payment due by 29 August 2026", "Due on 29/08/2026"
const DATE_IN = /\b\d{1,2}(?:st|nd|rd|th)?[\s-]+[a-z]{3,9}\.?,?[\s-]+\d{2,4}\b|\b[a-z]{3,9}\.?[\s-]+\d{1,2}(?:st|nd|rd|th)?,?[\s-]+\d{4}\b|\b\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4}\b|\b\d{4}-\d{1,2}-\d{1,2}\b/gi;
const dateIn = (text) => {
  for (const m of text.matchAll(DATE_IN)) {
    const d = parseDate(m[0]);
    if (d) return d;
  }
  return null;
};

/**
 * The value for a field from text clicked on the PDF: the whole text, or else
 * the word under the pointer, or for a date one inside the text. Null when
 * none fits the field.
 * @param {string} field  a header field ("invoiceTotal") or "line.<name>"
 */
export function pickValue(field, text, word) {
  const tries = [text, word].filter(Boolean).map((t) => t.trim());
  const type = field.startsWith('line.') ? field.slice(5) : TYPE[field];
  for (const t of tries) {
    if (type === 'money' || type === 'total' || type === 'price') {
      const n = parseMoney(t) ?? (parseNumber(t) != null ? parseNumber(t).toFixed(2) : null);
      if (n != null) return type === 'price' ? String(Number(n)) : n;
    } else if (type === 'date') {
      const d = parseDate(t);
      if (d) return d;
    } else if (type === 'vatRate') {
      // Only a rate: clicking the VAT amount column must not fill "4.67"
      const n = parseVatRate(t);
      if (n != null && !Number.isNaN(n)) return String(n);
    } else if (type === 'quantity') {
      const n = parseNumber(t);
      if (n != null) return String(n);
    } else if (type === 'reference') {
      const r = parseReference(t);
      if (r) return r;
    } else if (type === 'description') {
      return t.replace(/\.{3,}/g, ' ').replace(/\s+/g, ' ');
    }
  }
  return type === 'date' && text ? dateIn(text) : null;
}

export default { liveChecks, netLines, pickValue, parseVatRate, vatRateProblem, lineVatProblem, sameLines, VAT_RATES };
