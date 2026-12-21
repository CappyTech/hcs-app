/**
 * Line items, payment terms and VAT numbers, read off an invoice's text layer.
 *
 * Works on the same items as invoice-field-finder.js (PDF units, origin
 * bottom-left) and, like it, has no DOM: the entry screen and the server both
 * import it.
 *
 * Lines: find the table's heading row (it may be split over two or three
 * text rows, one word per item), name each column (description, qty, price,
 * amount, VAT…), then give every cell below to the column it sits in, until
 * the totals or a big gap. Rows with no figures either carry on the line above
 * ("14ltr / 3 gallon") or, when the figures sit on the row below them
 * (Stark: description, then "6.00 EA  3.74  22.44"), start the next line.
 */
import { groupRows, charBox, unionBox, parseMoney, parseDate, startsLabel } from './invoice-field-finder.js';

// Column names, most specific first. Each must match the whole phrase, so
// "Quantity Description" (two headings that sit close) is not a name at all.
const COLUMN_TYPES = [
  ['vatRate', /^(vat|tax)\s*(%|rate|code)$|^(vat|tax)\s*rate\s*%?$|^%$|^v$|^rate\s*%$/i],
  ['vatAmount', /^(vat|tax)(\s*(amount|amt|value|applied|£))?$/i],
  ['discount', /^disc(ount)?\.?(\s*(amt|amount|%|value))?$/i],
  ['price', /^(unit\s*)?(price|rate|cost)(\s*\/\s*rate)?(\s*(£|gbp))?$|^each$|^price\s*each$/i],
  ['qty', /^(qty|quantity|qty\s*\/\s*hrs|hrs|hours|no\.?\s*of\s*units)$/i],
  ['net', /^(net(\s*(amt|amount|value|total))?|goods(\s*value)?|amount(\s*(gbp|£))?|amt|line\s*total|totals?(\s*net)?|value|charge|(net\s*)?sub\s*-?\s*total)$/i],
  ['gross', /^gross(\s*(amt|amount|value))?$/i],
  ['uom', /^(unit|uom|per)$/i],
  ['code', /^((part|item|stock|product)\s*(no\.?|code|number|#)|code|ref(erence)?|sku|line)$/i],
  ['date', /^(date|date\s*(from|to)|from|to|period)$/i],
  ['desc', /^(description(\s*of\s*(goods|works?|services))?|details|particulars|product|parts|items?|service|narrative|labou?r|materials|hire|charges)$/i],
];
// "Unit Price (£)", "Subtotal (GBP)": the currency is only a label.
// "Value ex VAT", "Amount (excl. VAT)": net is what the plain name means anyway.
const EX_VAT = /\s*[([]?\s*(ex|exc|excl|excluding)\.?\s*vat\s*[)\]]?$/i;
// "Value inc VAT", "Total (incl. VAT)": the line's gross
const INC_VAT = /\s*[([]?\s*(inc|incl|including)\.?\s*vat\s*[)\]]?$/i;
const bareHeading = (text) => text.trim().replace(/\s*[([]\s*(£|gbp)\s*[)\]]$/i, '').replace(EX_VAT, '');
const columnType = (text) => {
  const bare = bareHeading(text);
  if (INC_VAT.test(bare)) {
    const rest = bare.replace(INC_VAT, '');
    return rest && /^(net|gross|amount|amt|value|total|line\s*total|sub\s*-?\s*total)$/i.test(rest) ? 'gross' : null;
  }
  return (COLUMN_TYPES.find(([, re]) => re.test(bare)) || [null])[0];
};

const VAT_CODES = { S: 20, Z: 0, E: 0, X: 0, R: 5, L: 5 };
// Two money figures the same, allowing for rounding
const sameMoney = (a, b) => Math.abs(a - b) <= Math.max(0.011, Math.abs(b) * 0.005);
const STANDARD_RATES = [0, 5, 20];

/** "6.00 EA" → 6, "£1,234.50" → 1234.5, "20%" → 20; null if not a number. */
export function parseNumber(text) {
  const s = String(text || '').trim().replace(/^£\s?/, '').replace(/,/g, '');
  const m = s.match(/^(-?\d+(?:\.\d+)?)\s*(%|[a-z]{1,4}\.?)?$/i);
  return m ? Number(m[1]) : null;
}

/** A quantity: a number, or one with a times sign ("x1", "2 x", "×3" in an order email). */
export const parseQty = (text) => parseNumber(String(text || '').trim().replace(/^[x×]\s*(?=\d)|(?<=\d)\s*[x×]$/i, ''));

const cleanText = (s) => s.replace(/\.{3,}/g, ' ').replace(/\s+/g, ' ').trim();

/**
 * Two headings printed as one piece of text ("Price/Rate VAT %" over two
 * columns): split where both halves are headings of different kinds and the
 * whole isn't one, sharing the width out by characters. Anything else is
 * returned as it is.
 */
function splitHeadings(it) {
  if (columnType(it.str)) return [it];
  const words = it.str.trim().split(/\s+/);
  for (let k = 1; k < words.length; k++) {
    const left = words.slice(0, k).join(' ');
    const right = words.slice(k).join(' ');
    const lt = columnType(left);
    const rt = columnType(right);
    if (!lt || !rt || lt === rt) continue;
    const at = it.str.indexOf(right, left.length);
    const perChar = it.w / it.str.length;
    return [
      { ...it, str: left, w: left.length * perChar },
      { ...it, str: right, x: it.x + at * perChar, w: right.length * perChar },
    ];
  }
  return [it];
}

/** Words of a row, merged into phrases where they sit close together. */
function phrases(row) {
  const out = [];
  for (const it of row.items.flatMap(splitHeadings)) {
    const last = out.at(-1);
    // Close words join ("Unit" "Price"), unless each is a heading of its own and
    // together they aren't one ("Quantity" "Description" set 7pt apart)
    const close = last && it.x - (last.x + last.w) < Math.min(last.h, it.h) * 0.8;
    const twoHeadings = close && columnType(last.str) && columnType(it.str) && !columnType(`${last.str} ${it.str}`);
    if (close && !twoHeadings) {
      last.str += ` ${it.str}`;
      last.w = it.x + it.w - last.x;
    } else {
      out.push({ str: it.str, x: it.x, y: it.y, w: it.w, h: it.h, page: it.page });
    }
  }
  return out;
}

/**
 * A heading: one to three rows close together, words in one column joined
 * top to bottom ("Unit" over "Price"). Returns its columns, left to right.
 */
function headingAt(rows, ri) {
  let best = null;
  for (let span = 1; span <= 3 && ri + span <= rows.length; span++) {
    const group = rows.slice(ri, ri + span);
    if (group.some((r) => r.page !== rows[ri].page)) break;
    if (span > 1 && group.at(-2).y - group.at(-1).y > rows[ri].h * 1.6) break;
    const cols = [];
    for (const r of group) {
      for (const p of phrases(r)) {
        const over = cols.find((c) => p.x < c.x + c.w + 2 && p.x + p.w > c.x - 2);
        if (over) {
          over.str += ` ${p.str}`;
          const x2 = Math.max(over.x + over.w, p.x + p.w);
          over.x = Math.min(over.x, p.x);
          over.w = x2 - over.x;
        } else cols.push({ ...p });
      }
    }
    cols.sort((a, b) => a.x - b.x);
    for (const c of cols) c.type = columnType(c.str);
    // "Product" then "Description": the first holds codes
    const descs = cols.filter((c) => c.type === 'desc');
    descs.slice(0, -1).forEach((c) => { c.type = 'code'; });
    // "… Total  VAT  Rate": a bare "Rate" right of the VAT column is the VAT rate
    const vatAt = cols.findIndex((c) => c.type === 'vatAmount');
    if (vatAt >= 0) cols.slice(vatAt + 1).forEach((c) => { if (c.type === 'price' && /^rate$/i.test(bareHeading(c.str))) c.type = 'vatRate'; });
    const types = new Set(cols.map((c) => c.type).filter(Boolean));
    const hasAmount = types.has('net') || types.has('gross');
    // A hire invoice may have only "Description" and "Value", and a labour
    // table only "Labour" and "Amount", so price and qty are optional. A table
    // with no amount column at all ("Quantity  Details  Unit Price  VAT") is
    // still lines when it has a quantity and a price: each total is qty × price.
    // Only when every heading is known, so a row above a real heading ("Page 1
    // of 1" over "Value", making one unknown column) isn't taken for it.
    const ok = (hasAmount && (types.has('desc') || (types.has('code') && cols.length >= 3)))
      || (!hasAmount && types.has('desc') && types.has('qty') && types.has('price') && cols.every((c) => c.type));
    if (ok && (!best || types.size > best.types.size)) best = { cols, types, rows: span, y: group.at(-1).y, h: rows[ri].h };
  }
  return best;
}

/**
 * Which column a cell belongs to: numbers by their centre, words by their left
 * edge. Words that start left of the description heading but run on across it
 * are the description (set flush left, under "Quantity" or "Item code").
 */
function columnFor(cols, it) {
  const isNum = parseNumber(it.str) != null || /^[A-Z]$/.test(it.str.trim());
  if (!isNum) {
    const desc = cols.find((c) => c.type === 'desc');
    if (desc && it.x < desc.x - 3 && it.x + it.w > desc.x + 3) return desc;
  }
  const at = isNum ? it.x + it.w / 2 : it.x + 1;
  let idx = 0;
  for (let i = 0; i < cols.length; i++) if (at >= cols[i].x - 3) idx = i;
  return cols[idx];
}

/**
 * The line's VAT rate, from a rate/code cell or from VAT amount ÷ net. A
 * column headed just "VAT" or "Tax" often holds the rate, not an amount
 * ("20%", "20.0%", or "20.00" under a "VAT %" split over two
 * rows), so a figure with % is a rate, and so is a standard rate when
 * amount ÷ net isn't one. Otherwise no rate: fillMissingRates takes the
 * invoice's own, rather than a nonsense 168%.
 */
function vatRateOf(cells, net) {
  const vatCell = (cells.vatAmount || '').trim();
  if (vatCell && !/%\s*$/.test(vatCell)) {
    const amount = parseMoney(vatCell) ?? parseNumber(vatCell);
    if (amount != null && net) {
      const r = (Number(amount) / net) * 100;
      const snap = STANDARD_RATES.find((s) => Math.abs(s - r) < 1);
      if (snap != null) return snap;
      return STANDARD_RATES.includes(Number(amount)) ? Number(amount) : null;
    }
  }
  // A rate column, or a "VAT" column holding codes (Stark prints "S")
  const raw = (cells.vatRate || cells.vatAmount || '').trim();
  if (!raw) return null;
  if (VAT_CODES[raw.toUpperCase()] != null) return VAT_CODES[raw.toUpperCase()];
  const n = parseNumber(raw);
  return n != null && n >= 0 && n <= 100 ? n : null;
}

/**
 * The invoice's line items.
 * @returns {Array<{description, code, quantity, price, total, vatRate, page, box}>}
 */
export function findLines(items) {
  const rows = groupRows(items);
  const lines = [];
  // Every table on the page: parts, then labour, and so on
  for (let ri = 0; ri < rows.length; ri++) {
    const head = headingAt(rows, ri);
    if (!head) continue;
    const table = readTable(rows, ri + head.rows, head);
    lines.push(...table.lines);
    ri = Math.max(ri, table.end - 1);
  }
  // No table: a subcontractor's invoice may be set out day by day instead
  return lines.length ? lines : findDayLines(rows);
}

// "28th September 2026", "7th, 8th, 9th October 2026", "13th and 14th October"
const MONTHS = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?';
const DAY = '\\d{1,2}(?:st|nd|rd|th)?';
const DAY_ROW = new RegExp(`^(?:(?:mon|tues?|wed(?:nes)?|thu(?:rs)?|fri|sat(?:ur)?|sun)(?:day)?,?\\s+)?${DAY}(?:\\s*(?:,|&|and|-|to)\\s*${DAY})*\\s*,?\\s+(?:${MONTHS})\\.?(?:,?\\s+\\d{4})?$`, 'i');
// "Labour - £306.46", "Labour £309.86", "Materials - Sand, Paving flags - £54.00"
const DAY_AMOUNT = /^(labou?r|materials?)\b\s*[-–—:]?\s*(.*?)\s*[-–—:]?\s*(£?\s*-?\d[\d,]*\.\d{2})$/i;

/**
 * Lines from an invoice set out as days rather than a table: a date, where
 * the work was, then "Labour - £…" and perhaps "Materials - what - £…". Each
 * amount is a line, so a day with labour and materials is two, marked with
 * their role (labour or materials) for a subcontractor invoice. The date and
 * the site make the labour line's description; a materials line says what
 * the materials were. Needs at least one date followed by an amount.
 * @returns {Array<{description, code, quantity, price, total, vatRate, role, page, box}>}
 */
export function findDayLines(rows) {
  const lines = [];
  let day = null; // { date, site: [], amounts }
  for (const row of rows) {
    const text = cleanText(row.items.map((it) => it.str).join(' '));
    if (!text) continue;
    if (DAY_ROW.test(text)) {
      day = { date: text.replace(/\s+,/g, ','), site: [], amounts: 0 };
      continue;
    }
    if (!day) continue;
    const m = DAY_AMOUNT.exec(text);
    if (m) {
      const total = parseNumber(m[3].replace(/\s/g, ''));
      if (total == null) continue;
      const materials = /^mat/i.test(m[1]);
      const what = m[2].replace(/^[-–—:\s]+|[-–—:\s]+$/g, '');
      const where = day.site.join(', ');
      lines.push({
        description: materials
          ? `${day.date} – Materials${what ? `: ${what}` : ''}`
          : `${day.date} – ${[where, what].filter(Boolean).join(', ') || 'Labour'}`,
        code: null,
        quantity: 1,
        price: total,
        total,
        vatRate: null,
        role: materials ? 'materials' : 'labour',
        page: row.page,
        box: unionBox(row.items.map((it) => charBox(it))),
      });
      day.amounts += 1;
      continue;
    }
    // Where the work was: the rows between the date and its first amount.
    // Anything else after the amounts ends the day, so the invoice's own
    // summary ("Invoice number 60", then "Labour - £6,835.09" for the month)
    // isn't taken for another of the last day's lines.
    if (!day.amounts) day.site.push(text);
    else day = null;
  }
  return lines;
}

// The column holding each line's net amount: "Net" beats "Amount", which beats
// "Sub Total" (Screwfix's is gross) and "Gross"
const amountRank = (c) => (c.type === 'gross' ? 4 : /\bnet\b|goods/i.test(c.str) ? 0 : /amount|value|charge|line\s*total/i.test(c.str) ? 1 : /total/i.test(c.str) ? 2 : 3);

const SECTION_TITLE = /^\s*(vat|tax)\s*(analysis|summary|breakdown)\b|^\s*order\s*summary\b/i;

/** A row that can't be part of the lines table above it. */
function endsTable(row) {
  if (row.items.some((it) => SECTION_TITLE.test(it.str))) return true;
  const ph = phrases(row);
  if (ph.some((p) => parseNumber(p.str) != null || parseMoney(p.str) != null)) return false;
  const types = ph.map((p) => columnType(p.str)).filter(Boolean);
  return types.length >= 3 && types.some((t) => t === 'net' || t === 'gross');
}

function readTable(rows, start, head) {
  const { cols } = head;
  const amountCol = cols.filter((c) => c.type === 'net' || c.type === 'gross').sort((a, b) => amountRank(a) - amountRank(b))[0];
  // A line's figures: a quantity or price, and an amount (when there's an amount
  // column). A VAT summary under the table has an amount but no quantity or price.
  const isFigure = (it) => parseMoney(it.str) != null || parseNumber(it.str) != null;
  const hasFigure = (row) => {
    const at = row.items.filter(isFigure).map((it) => columnFor(cols, it).type);
    return at.some((t) => t === 'qty' || t === 'price') && (!amountCol || row.items.some((it) => isFigure(it) && columnFor(cols, it) === amountCol));
  };
  const parsed = [];
  let lastY = head.y;
  let r = start;
  for (; r < rows.length; r++) {
    const row = rows[r];
    if (row.page !== rows[start - 1].page) break;
    // A big gap ends the table, unless the row has a line's figures: items set
    // over two rows ("BAG" / "EACH" under the figures) leave wide spaces
    const gap = lastY - row.y;
    const lineHeight = Math.max(head.h, row.h);
    if (gap > lineHeight * 4.5 && !(gap <= lineHeight * 8 && hasFigure(row))) break;
    if (startsLabel(row.items[0].str) || /^\s*(sub[\s-]?total|totals?|carriage|vat\s*summary|total\s*(goods|net))\b/i.test(row.items[0].str)) break;
    // The reverse charge note under the lines ("Reverse VAT - 20%", then
    // "Customer to account to HMRC…") isn't more of the last line's description
    if (/^\s*reverse\s*(vat|charge)\b/i.test(row.items[0].str)) break;
    // A box beside or below the lines that isn't more of them: a "VAT Analysis"
    // title anywhere on the row (Toolstation sets it beside "Company
    // Information"), or another table's heading ("Band Rate Net VAT Total")
    if (endsTable(row)) break;
    lastY = row.y;
    const cells = {};
    const text = [];
    const code = [];
    for (const item of row.items) {
      // A discount printed beside the unit ("ea -15.00%" under "Per"): a
      // negative percentage is never a VAT rate, so it's the line's discount
      let it = item;
      const off = item.str.match(NEGATIVE_PERCENT);
      if (off) {
        cells.discount = ((cells.discount || '') + ' ' + off[1]).trim();
        const rest = item.str.slice(0, off.index).trim();
        if (!rest) continue;
        it = { ...item, str: rest, w: item.w * (rest.length / item.str.length) };
      }
      const col = columnFor(cols, it);
      if (col.type === 'desc') text.push(it.str);
      else if (col.type === 'code') code.push(it.str);
      else if (col.type && col.type !== 'date') cells[col === amountCol ? 'amount' : col.type] = ((cells[col === amountCol ? 'amount' : col.type] || '') + ' ' + it.str).trim();
    }
    let amount = cells.amount != null ? parseMoney(cells.amount) ?? (parseNumber(cells.amount) != null ? parseNumber(cells.amount).toFixed(2) : null) : null;
    // No amount column: quantity × price
    if (!amountCol) {
      const q = cells.qty != null ? parseQty(cells.qty) : null;
      const pr = cells.price != null ? parseMoney(cells.price) ?? parseNumber(cells.price) : null;
      amount = q != null && pr != null ? (Math.round(q * Number(pr) * 100) / 100).toFixed(2) : null;
    }
    parsed.push({ row, cells, text: cleanText(text.join(' ')), code: cleanText(code.join(' ')), amount });
  }

  const lines = [];
  let pending = null; // description rows waiting for their figures (Stark)
  parsed.forEach((p, i) => {
    if (p.amount != null) {
      const net = Number(p.amount);
      const quantity = p.cells.qty != null ? parseQty(p.cells.qty) : null;
      const quoted = p.cells.price != null ? parseNumber(p.cells.price) : null;
      const per = pricedPer(quantity, quoted, net, p.cells.uom);
      let price = per > 1 ? Math.round((quoted / per) * 10000) / 10000 : quoted;
      // A discount (a Disc column, or "-15.00%" beside the unit): the price is
      // the net price per unit, the printed one kept as quotedPrice
      const disc = per === 1 ? discountOf(p.cells.discount, quantity, quoted, net) : null;
      if (disc) price = disc.price;
      // A unit price that includes VAT, next to a Net column (Screwfix: Unit
      // Price 26.99, Sub Total 26.99, Gross 26.99, Net 22.49). The entry form and
      // KashFlow take net prices, so the price is the net total per unit.
      const grossCells = [p.cells.gross, p.cells.net].map((c) => (c != null ? parseNumber(c) : null)).filter((v) => v != null);
      const incVat = per === 1 && !disc && quantity > 0 && quoted > 0 && !sameMoney(quantity * quoted, net)
        && grossCells.some((g) => sameMoney(g, quantity * quoted) && g > net);
      if (incVat) price = Math.round((net / quantity) * 10000) / 10000;
      const before = pending;
      pending = null;
      const description = withoutEcho(p.text || before?.text || p.code || before?.code || '', quantity, quoted);
      lines.push({
        description,
        code: p.code || before?.code || null,
        quantity,
        price,
        ...(per > 1 ? { pricePer: per, quotedPrice: quoted } : {}),
        ...(disc ? { discount: disc.discount, quotedPrice: quoted } : {}),
        total: net,
        vatRate: vatRateOf(p.cells, net),
        page: p.row.page,
        box: unionBox([...(before ? before.rows.flatMap((r) => r.items) : []), ...p.row.items].map((it) => charBox(it))),
      });
      return;
    }
    const words = [p.code, p.text].filter(Boolean).join(' ');
    if (!words) return;
    const next = parsed[i + 1];
    const nextIsBareFigures = next && next.amount != null && !next.text;
    if (nextIsBareFigures || !lines.length) {
      pending = pending
        ? { text: cleanText(`${pending.text} ${p.text}`), code: pending.code || p.code, rows: [...pending.rows, p.row] }
        : { text: p.text, code: p.code, rows: [p.row] };
    } else {
      const line = lines.at(-1);
      line.description = cleanText(`${line.description} ${p.text || p.code}`);
      line.box = unionBox([line.box, ...p.row.items.map((it) => charBox(it))]);
    }
  });
  return { lines: lines.filter((l) => l.description || l.quantity != null), end: r };
}

/**
 * A description that ends with the line's own quantity and price again
 * ("… Sand 2 £12.50" beside Qty 2.00 and Price 12.50): those figures
 * already have their boxes, so they come off. Only when both match.
 */
function withoutEcho(description, quantity, price) {
  if (!(quantity > 0) || !(price > 0)) return description;
  const m = description.match(/^(.*\S)\s+(\d+(?:\.\d+)?)\s*(?:@|x|×)?\s*£\s?(\d[\d,]*(?:\.\d+)?)$/i);
  if (!m || Number(m[2]) !== quantity || !sameMoney(Number(m[3].replace(/,/g, '')), price)) return description;
  return m[1];
}

// "-15.00%", "ea -15%": a percentage taken off, at the end of a cell
const NEGATIVE_PERCENT = /(?:^|\s)(-\s?\d+(?:\.\d+)?\s*%)\s*$/;

/**
 * The line's discount, when quantity × price doesn't make the total and the
 * discount does. A percentage ("15%", "-15.00%") comes off the price; a bare
 * figure in a Disc column may be a percentage, an amount off the line, or an
 * amount off each unit, so whichever makes the total. Returns
 * { discount: { percent } | { amount }, price } with the net price per unit
 * (to 4 places), or null when there's no discount or it doesn't add up.
 */
function discountOf(cell, quantity, price, total) {
  if (!cell || !(quantity > 0) || !(price > 0) || !Number.isFinite(total)) return null;
  if (sameMoney(quantity * price, total)) return null;
  const r4 = (n) => Math.round(n * 10000) / 10000;
  const tries = [];
  for (const part of String(cell).split(/\s+(?=-?\s?\d)/)) {
    const pct = part.match(/^-?\s?(\d+(?:\.\d+)?)\s*%$/);
    if (pct) { tries.push({ percent: Number(pct[1]) }); continue; }
    const n = parseMoney(part) ?? parseNumber(part);
    if (n == null || !Number(n)) continue;
    const d = Math.abs(Number(n));
    tries.push({ percent: d }, { amount: d }, { amountEach: d });
  }
  for (const t of tries) {
    if (t.percent != null && t.percent > 0 && t.percent < 100) {
      const each = price * (1 - t.percent / 100);
      if (sameMoney(quantity * each, total)) return { discount: { percent: t.percent }, price: r4(each) };
    } else if (t.amount != null && sameMoney(quantity * price - t.amount, total)) {
      return { discount: { amount: t.amount }, price: r4(total / quantity) };
    } else if (t.amountEach != null && t.amountEach < price && sameMoney(quantity * (price - t.amountEach), total)) {
      return { discount: { amount: Math.round(t.amountEach * quantity * 100) / 100 }, price: r4(price - t.amountEach) };
    }
  }
  return null;
}

// Units that mean the price is per hundred or per thousand ("TH": bricks, blocks)
const PER_UNIT = [[1000, /^(th|thou|m|mil|1000|per\s*1000|\/1000)$/i], [100, /^(c|h|hun|100|per\s*100|\/100)$/i]];

/**
 * 1, 100 or 1000: what the printed price is per. Bricks are priced per
 * thousand (Jewson: 1.00 EA at 794.51 TH = 0.79), so quantity × price is the
 * total only after dividing. Taken from the unit column when it says so, else
 * only when the figures leave no doubt (quantity × price ÷ 100 or 1000 is the
 * total, and quantity × price isn't).
 */
function pricedPer(quantity, price, total, unit) {
  if (!(quantity > 0) || !(price > 0) || !Number.isFinite(total)) return 1;
  const near = (a, b) => Math.abs(a - b) <= Math.max(0.011, Math.abs(b) * 0.005);
  if (near(quantity * price, total)) return 1;
  const hinted = PER_UNIT.find(([, re]) => re.test(String(unit || '').trim()))?.[0];
  for (const per of hinted ? [hinted] : [1000, 100]) {
    if (near((quantity * price) / per, total)) return per;
  }
  return 1;
}

/**
 * Lines with no VAT rate printed (hire and garage invoices have no VAT column)
 * take the invoice's own rate, when VAT ÷ goods comes out at a standard rate.
 * Returns new line objects; `vatRateFrom: 'totals'` marks the ones filled in.
 */
export function fillMissingRates(lines, totalGoods, totalVat) {
  const g = Number(totalGoods);
  const v = Number(totalVat);
  if (!lines.some((l) => l.vatRate == null) || !(g > 0) || !Number.isFinite(v)) return lines;
  const rate = STANDARD_RATES.find((s) => Math.abs((v / g) * 100 - s) < 0.5);
  if (rate == null) return lines;
  return lines.map((l) => (l.vatRate == null ? { ...l, vatRate: rate, vatRateFrom: 'totals' } : l));
}

/**
 * No lines on the document (a receipt that only says "Amount: £100.00"): one
 * line for the whole of total goods, quantity 1, with no description for the
 * reader to give. Run before fillMissingRates, so it takes the invoice's VAT
 * rate. `box` is where goods are printed, if anywhere. Returns new line
 * objects; `wholeAmount: true` marks the one made up.
 */
export function wholeAmountLine(lines, totalGoods, box = null) {
  const g = Number(totalGoods);
  if (lines.length || !(g > 0)) return lines;
  return [{ description: '', code: null, quantity: 1, price: g, total: g, vatRate: null, page: box?.page ?? null, box: box || null, wholeAmount: true }];
}

/**
 * Lines whose totals include VAT (Toolstation: Price and Totals are VAT
 * inclusive, only the VAT analysis gives the net). Spotted when the line totals
 * add up to goods + VAT rather than goods. Each line's total and price become
 * net at its rate, and any penny of rounding goes on the biggest line so the
 * lines add up to total goods. Run after fillMissingRates, so every line has a
 * rate. Returns new line objects; `vatInclusive: true` marks them.
 */
export function netOfVat(lines, totalGoods, totalVat) {
  const g = Number(totalGoods);
  const v = Number(totalVat);
  if (!lines.length || !(g > 0) || !(v > 0)) return lines;
  if (lines.some((l) => !Number.isFinite(l.total) || l.vatRate == null)) return lines;
  const sum = lines.reduce((s, l) => s + l.total, 0);
  if (sameMoney(sum, g) || !sameMoney(sum, g + v)) return lines;
  const out = lines.map((l) => {
    const f = 1 + l.vatRate / 100;
    const total = Math.round((l.total / f) * 100) / 100;
    const price = l.quantity > 0 && l.price != null ? Math.round((l.price / f) * 10000) / 10000 : l.price;
    return { ...l, total, price, vatInclusive: true };
  });
  const diff = Math.round((g - out.reduce((s, l) => s + l.total, 0)) * 100) / 100;
  if (diff && Math.abs(diff) <= 0.01 * out.length) {
    const big = out.reduce((a, l) => (l.total > a.total ? l : a));
    big.total = Math.round((big.total + diff) * 100) / 100;
    if (big.quantity > 0 && big.price != null) big.price = Math.round((big.total / big.quantity) * 10000) / 10000;
  }
  return out;
}

// ── Payment terms → due date ─────────────────────────────────────────

const TERMS = [
  // "30 days end of month", "30 days EOM"
  { re: /\b(\d{1,3})\s*days?\s*(from\s*)?(the\s*)?(end\s*of\s*(the\s*)?month|eom)\b/i, kind: 'eom' },
  // "end of month following", "EOM following", "end of next month", "end of the following month"
  { re: /\b(end\s*of\s*(the\s*)?month|eom)\s*following\b|\bend\s*of\s*(the\s*)?(next|following)\s*month\b/i, days: 0, kind: 'eomFollowing' },
  // "30 days net", "strictly 30 days", "payment within 30 days", "net 30". A bare
  // "within 28 days" is usually returns or queries ("call within 28 days to arrange
  // collection"), so "within" only counts after payment wording.
  { re: /\b(?:net\s*(\d{1,3})(?:\s*days?)?|(\d{1,3})\s*days?\s*(?:net|nett|from\s*(?:date\s*of\s*)?invoice|of\s*invoice)|(?:strictly|(?:payment|payable|pay|due|settle(?:ment)?)\s*(?:is\s*)?(?:due\s*)?within|(?:payment\s*)?terms:?)\s*(\d{1,3})\s*days?)\b/i, kind: 'days' },
];

const ymd = (d) => d.toISOString().slice(0, 10);

/**
 * Kinds of payment terms, as printed on an invoice or agreed with a supplier:
 *   days          N days from the invoice date
 *   eom           N days after the end of the invoice's month (0: the end of that month)
 *   eomFollowing  the last day of the next month
 *   dayFollowing  the Nth of the next month (the 31st is the month's last day)
 */
export const DUE_KINDS = ['days', 'eom', 'eomFollowing', 'dayFollowing'];

const ordinal = (n) => `${n}${[11, 12, 13].includes(n % 100) ? 'th' : ({ 1: 'st', 2: 'nd', 3: 'rd' }[n % 10] || 'th')}`;

/** Terms in words: "End of next month", "30 days from the invoice date". */
export function describeTerms(t) {
  if (!t || !DUE_KINDS.includes(t.kind)) return '';
  const n = Number(t.days) || 0;
  if (t.kind === 'eomFollowing') return 'End of next month';
  if (t.kind === 'dayFollowing') return `The ${ordinal(n)} of next month`;
  if (t.kind === 'eom') return n ? `${n} day${n === 1 ? '' : 's'} after the end of the invoice month` : 'End of the invoice month';
  return `${n} day${n === 1 ? '' : 's'} from the invoice date`;
}

/** Due date ('YYYY-MM-DD') from an invoice date and terms, or null. */
export function dueFromTerms(invoiceDate, t) {
  const base = invoiceDate && parseDate(invoiceDate);
  if (!base || !t || !DUE_KINDS.includes(t.kind)) return null;
  const n = Number(t.days) || 0;
  const d = new Date(`${base}T00:00:00Z`);
  if (t.kind === 'eomFollowing') {
    d.setUTCMonth(d.getUTCMonth() + 2, 0); // last day of next month
  } else if (t.kind === 'dayFollowing') {
    const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 2, 0)).getUTCDate();
    d.setUTCMonth(d.getUTCMonth() + 1, Math.min(Math.max(n, 1), last));
  } else if (t.kind === 'eom') {
    d.setUTCMonth(d.getUTCMonth() + 1, 0); // end of this month…
    d.setUTCDate(d.getUTCDate() + n); // …then the days
  } else {
    d.setUTCDate(d.getUTCDate() + n);
  }
  return ymd(d);
}

/**
 * Payment terms printed on the invoice, and the due date they give from the
 * invoice date ('YYYY-MM-DD'). Null if no terms are found.
 */
export function findPaymentTerms(items, invoiceDate) {
  for (const it of items) {
    for (const t of TERMS) {
      const m = it.str.match(t.re);
      if (!m) continue;
      const days = t.days ?? Number(m.slice(1).find((g) => g && /^\d+$/.test(g)));
      if (!Number.isFinite(days) || days > 180) continue;
      const at = it.str.indexOf(m[0]);
      const found = { text: m[0].trim(), days, kind: t.kind, eom: t.kind === 'eom', eomFollowing: t.kind === 'eomFollowing', page: it.page, box: charBox(it, at, at + m[0].length) };
      const due = dueFromTerms(invoiceDate, { kind: t.kind, days });
      if (due) found.dueDate = due;
      return found;
    }
  }
  return null;
}

// ── VAT registration numbers ─────────────────────────────────────────

/** Strip a VAT number to its digits ("GB 162 395 011" → "162395011"). */
export function normaliseVatNumber(s) {
  const d = String(s || '').toUpperCase().replace(/^GB/, '').replace(/[^0-9]/g, '');
  return d.length === 9 || d.length === 12 ? d : null;
}

/** Every UK VAT number printed on the document, with where it is. */
export function findVatNumbers(items) {
  const out = [];
  const seen = new Set();
  // 9 digits (or 12 for a branch), spaced any way: "GB 162 395 011", "394 1212 63"
  const re = /\b(?:GB\s*)?\d(?:\s?\d){8}(?:(?:\s?\d){3})?\b/g;
  const rows = groupRows(items);
  for (const row of rows) {
    const line = row.items.map((it) => it.str).join(' ');
    const labelled = /\bvat\b|\bGB\s*\d/i.test(line);
    if (!labelled) continue;
    for (const it of row.items) {
      for (const m of it.str.matchAll(re)) {
        // Must look like a VAT number: GB prefix, or on a row that says VAT
        if (!/^GB/i.test(m[0]) && !/\bvat\b/i.test(line)) continue;
        // An EORI number is "GB" + 12 digits too (Cemex prints both)
        if (/eori\b[^0-9]*$/i.test(it.str.slice(0, m.index))) continue;
        const n = normaliseVatNumber(m[0]);
        if (!n || seen.has(n)) continue;
        seen.add(n);
        out.push({ number: n, text: m[0].trim(), page: it.page, box: charBox(it, m.index, m.index + m[0].length) });
      }
    }
  }
  return out;
}

/**
 * Every UK VAT number in plain text (Paperless's OCR text), by the same rules
 * as findVatNumbers: on a line that says VAT, or with a GB prefix, and not an
 * EORI number. For when the PDF's text layer doesn't carry it (a footer drawn
 * as an image or outlines).
 * @returns {string[]} digits only
 */
export function findVatNumbersInText(text) {
  const out = [];
  const re = /\b(?:GB\s*)?\d(?:\s?\d){8}(?:(?:\s?\d){3})?\b/g;
  for (const line of String(text || '').split(/\r?\n/)) {
    if (!/\bvat\b|\bGB\s*\d/i.test(line)) continue;
    for (const m of line.matchAll(re)) {
      if (!/^GB/i.test(m[0]) && !/\bvat\b/i.test(line)) continue;
      if (/eori\b[^0-9]*$/i.test(line.slice(0, m.index))) continue;
      const n = normaliseVatNumber(m[0]);
      if (n && !out.includes(n)) out.push(n);
    }
  }
  return out;
}

export default { findLines, findDayLines, fillMissingRates, netOfVat, wholeAmountLine, findPaymentTerms, dueFromTerms, describeTerms, DUE_KINDS, findVatNumbers, findVatNumbersInText, normaliseVatNumber, parseNumber, parseQty };
