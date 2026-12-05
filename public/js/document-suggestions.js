/**
 * "Here's what I think the invoice number is" on the document entry screen.
 *
 * When the viewer has the PDF open, this reads its text (with positions) and
 * guesses the invoice number, dates, totals and line items
 * (invoice-field-finder.js, invoice-line-finder.js). Then:
 *   - draws a box on the PDF around the text each guess came from;
 *   - under each field, says what the document says, with a "Use" button, or
 *     that the typed value matches it; a due date the invoice doesn't print is
 *     worked out from its payment terms ("STRICTLY 30 DAYS"), or from a due
 *     date arrangement set for the supplier, which wins over both;
 *   - offers to fill the line items, and checks lines, VAT and totals add up
 *     as you type;
 *   - lists where the Paperless custom fields and the document disagree;
 *   - with a field focused, clicking a value on the PDF fills it in;
 *   - sends where each value was picked from with the save, so the supplier's
 *     layout is learned from that spot, not from wherever the same number
 *     first appears (a one-line invoice's line total is also its total);
 *   - asks the server whether the VAT number is the supplier's and whether
 *     the invoice number is already in KashFlow or on another document, and
 *     reads with the layout learned from this supplier's earlier invoices.
 *
 * Nothing is saved: everything only fills inputs, and the person still saves.
 * Hooks into document-viewer.js through its hcs:pdf-loaded / hcs:pdf-page
 * events, so it never touches rendering or text selection.
 */
import { findFields, locateValue, normalise, toItems, charBox, FIELDS } from '/resources/js/invoice-field-finder.js';
import { findLines, fillMissingRates, netOfVat, wholeAmountLine, findPaymentTerms, findVatNumbers, dueFromTerms, describeTerms } from '/resources/js/invoice-line-finder.js';
import { liveChecks, netLines, pickValue, sameLines } from '/resources/js/entry-checks.js';
import { exactBox, placeBox, clickTarget } from '/resources/js/pdf-marks.js';

const MAX_PAGES = 5; // invoices put these on the first page or two
const PREF_KEY = 'hcs.entry.highlights';
const LINE_FIELDS = ['description', 'quantity', 'price', 'total', 'vatRate'];
const LINE_LABEL = { description: 'description', quantity: 'quantity', price: 'price', total: 'total', vatRate: 'VAT %' };

const root = document.getElementById('pdf-viewer');
const form = document.querySelector('[data-suggest-form]');
const toggle = document.getElementById('pdf-highlights-toggle');
const fillAllBtn = document.getElementById('suggest-fill-all');
const fillLinesBtn = document.getElementById('suggest-fill-lines');
const linesBox = form?.querySelector('[data-lines]');
const checksBox = form?.querySelector('[data-suggest-checks]');
const disagreeBox = form?.querySelector('[data-suggest-disagree]');
const insightsBox = form?.querySelector('[data-suggest-insights]');
const paperlessId = form?.dataset.paperlessId;
// Where this supplier's earlier invoices had each field (learned on save)
const layout = (() => { try { return JSON.parse(form?.dataset.layout || '{}'); } catch { return {}; } })();
// Label words added for this supplier on its reading page
const labels = (() => { try { return JSON.parse(form?.dataset.labels || '{}'); } catch { return {}; } })();
// A due date arrangement set for this supplier on its reading page, or null
const dueTerms = (() => { try { return JSON.parse(form?.dataset.dueTerms || 'null'); } catch { return null; } })();
const pickStatus = document.getElementById('pdf-pick-status');
const inputs = Object.fromEntries(
  [...document.querySelectorAll('[data-suggest-field]')].map((el) => [el.dataset.suggestField, el]),
);
const TYPE = Object.fromEntries(FIELDS.map((f) => [f.field, f.type]));
const LABEL = Object.fromEntries(FIELDS.map((f) => [f.field, f.label]));
// What Paperless had put in the form, before anyone typed
const fromPaperless = form?.dataset.valuesSource === 'paperless'
  ? Object.fromEntries(Object.entries(inputs).map(([f, el]) => [f, el.value.trim()]))
  : null;

let items = [];
let guesses = {}; // field → guess from the finder
let terms = null; // payment terms, for a due date the invoice doesn't print
let docLines = []; // line items read off the document
const pages = new Map(); // pageNumber → { pageEl, viewport, layer }
let active = null; // key of the lit-up box: a field name or "line:N"
// field → box the value was taken from (clicked, or a suggestion used); sent on save
const picks = {};

const readPref = () => { try { return localStorage.getItem(PREF_KEY) !== 'off'; } catch { return true; } };
const writePref = (on) => { try { localStorage.setItem(PREF_KEY, on ? 'on' : 'off'); } catch { /* private mode */ } };
let showMarks = readPref();

const money = (v) => `£${Number(v).toLocaleString('en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const shown = (field, value) => {
  if (TYPE[field] === 'money') return money(value);
  if (TYPE[field] === 'date') {
    const [y, m, d] = value.split('-');
    return `${d}/${m}/${y}`;
  }
  return value;
};
const el = (tag, props = {}, ...kids) => {
  const e = Object.assign(document.createElement(tag), props);
  e.append(...kids.filter((k) => k != null));
  return e;
};
const icon = (name) => el('i', { className: `bi bi-${name}` });
const setValue = (input, value) => {
  input.value = value ?? '';
  input.dispatchEvent(new Event('input', { bubbles: true }));
};

/** The guess for a field, including a due date worked out from the payment terms. */
function guessFor(field) {
  if (field === 'dueDate' && dueTerms) {
    const due = dueFromTerms(inputs.invoiceDate?.value || guesses.invoiceDate?.value, dueTerms);
    if (due) return { value: due, page: null, box: null, arrangement: describeTerms(dueTerms) };
  }
  if (field === 'dueDate' && !guesses.dueDate && terms) {
    const invoiceDate = inputs.invoiceDate?.value || guesses.invoiceDate?.value;
    const t = findPaymentTerms(items, invoiceDate);
    if (t?.dueDate) return { value: t.dueDate, page: t.page, box: t.box, derived: t.text };
  }
  return guesses[field] || null;
}

// ── Boxes on the PDF ─────────────────────────────────────────────────

/** Where to draw a field's box: its guess, or where the typed value is on the page. */
function markFor(field) {
  const typed = inputs[field]?.value?.trim();
  const g = guessFor(field);
  if (typed && (!g || normalise(TYPE[field], typed) !== normalise(TYPE[field], g.value))) {
    const at = locateValue(items, field, typed);
    if (at) return at;
  }
  return g;
}

function allMarks() {
  const out = [];
  for (const field of Object.keys(inputs)) {
    const m = markFor(field);
    if (m?.box) out.push({ key: field, label: m.derived ? `${LABEL[field]} (from terms)` : LABEL[field], page: m.page, box: m.box });
  }
  docLines.forEach((l, i) => { if (l.box) out.push({ key: `line:${i}`, label: l.wholeAmount ? 'Whole amount' : `Line ${i + 1}`, page: l.page, box: l.box, line: true }); });
  return out;
}

function drawPage(pageNumber) {
  const p = pages.get(pageNumber);
  if (!p) return;
  p.layer?.remove();
  const layer = el('div', { className: 'hcs-pdf-marks', hidden: !showMarks });
  p.layer = layer;
  for (const m of allMarks()) {
    if (m.page !== pageNumber) continue;
    const box = exactBox(m.box, p);
    const mark = el('div', { className: `hcs-pdf-mark${m.line ? ' is-line' : ''}` }, el('span', { className: 'hcs-pdf-mark-tag', textContent: m.label }));
    mark.dataset.key = m.key;
    Object.assign(mark.style, placeBox(box, p));
    layer.append(mark);
  }
  p.pageEl.append(layer);
  setActive(active, { scroll: false });
}

const drawAll = () => { for (const n of pages.keys()) drawPage(n); };

function setActive(key, { scroll = true } = {}) {
  active = key;
  for (const layer of root.querySelectorAll('.hcs-pdf-marks')) layer.classList.toggle('is-dimmed', !!key);
  let target = null;
  for (const m of root.querySelectorAll('.hcs-pdf-mark')) {
    const on = m.dataset.key === key;
    m.classList.toggle('is-active', on);
    if (on) target = m;
  }
  if (scroll && target && showMarks) {
    // Scroll the viewer only, not the whole page
    const box = target.getBoundingClientRect();
    const view = root.getBoundingClientRect();
    if (box.top < view.top + 24 || box.bottom > view.bottom - 24) {
      root.scrollBy({ top: box.top - view.top - view.height / 3, behavior: 'smooth' });
    }
  }
}

// ── Hints under the header fields ────────────────────────────────────

const HINT_BASE = 'mt-1 text-xs flex flex-wrap items-center gap-x-2 gap-y-1';

function useButton(label, onUse, text = 'Use') {
  const b = el('button', {
    type: 'button',
    className: 'px-2 py-0.5 rounded-md border border-current font-medium hover:bg-white/60 dark:hover:bg-black/20',
    textContent: text,
  });
  b.setAttribute('aria-label', label);
  b.addEventListener('click', onUse);
  return b;
}

/** Fill a header field from a guess, remembering where on the document it is. */
function useGuess(field, g) {
  setValue(inputs[field], g.value);
  if (g.box && !g.derived && !g.arrangement) picks[field] = g.box;
  else delete picks[field];
}

const useField = (field, value) => useButton(`Use ${shown(field, value)} for ${LABEL[field].toLowerCase()}`, () => {
  const g = guessFor(field);
  if (g && normalise(TYPE[field], g.value) === normalise(TYPE[field], value)) useGuess(field, g);
  else setValue(inputs[field], value);
  inputs[field].focus();
});

function renderHint(field) {
  const hint = form?.querySelector(`[data-suggest-for="${field}"]`);
  const input = inputs[field];
  if (!hint || !input) return;
  const g = guessFor(field);
  const typed = input.value.trim();
  hint.replaceChildren();
  hint.hidden = true;
  if (!g) {
    if (typed && locateValue(items, field, typed)) {
      hint.className = `${HINT_BASE} text-gray-500 dark:text-gray-400`;
      hint.append(el('span', { textContent: 'Found on the document.' }));
      hint.hidden = false;
    }
    return;
  }
  const same = typed && normalise(TYPE[field], typed) === normalise(TYPE[field], g.value);
  const note = g.arrangement ? ` (${g.arrangement.toLowerCase()})`
    : g.derived ? ` (worked out from “${g.derived}”)`
    : g.customLabel ? ` (by your label “${g.customLabel}”)`
    : g.page > 1 ? ` (page ${g.page})` : '';
  if (g.noVat) {
    // Nothing printed to match: the VAT is nothing because goods are the total
    hint.className = `${HINT_BASE} ${same ? 'text-green-700 dark:text-green-400' : typed ? 'text-amber-700 dark:text-amber-400' : 'text-blue-700 dark:text-blue-400'}`;
    hint.append(el('span', {}, icon(same ? 'check2' : typed ? 'exclamation-triangle' : 'stars'), same
      ? ' None on the document, so 0'
      : ' None on the document, and goods are the total, so it’s ', same ? null : el('strong', { textContent: shown(field, g.value) })));
    if (!same && !input.disabled) hint.append(useField(field, g.value));
  } else if (same) {
    hint.className = `${HINT_BASE} text-green-700 dark:text-green-400`;
    hint.append(el('span', {}, icon('check2'), ` Matches ${g.arrangement ? 'your arrangement' : 'the document'}${note}`));
  } else {
    const colour = typed ? 'text-amber-700 dark:text-amber-400' : 'text-blue-700 dark:text-blue-400';
    hint.className = `${HINT_BASE} ${colour}`;
    hint.append(el('span', {}, icon(typed ? 'exclamation-triangle' : 'stars'), g.arrangement ? ' Your arrangement gives ' : ' Document says ', el('strong', { textContent: shown(field, g.value) }), note));
    if (!input.disabled) hint.append(useField(field, g.value));
  }
  hint.hidden = false;
}

function renderFillAll() {
  if (!fillAllBtn) return;
  const empty = Object.keys(inputs).filter((f) => guessFor(f) && !inputs[f].value.trim() && !inputs[f].disabled);
  fillAllBtn.hidden = empty.length < 2;
  fillAllBtn.querySelector('[data-count]')?.replaceChildren(String(empty.length));
  fillAllBtn.onclick = () => { for (const f of empty) useGuess(f, guessFor(f)); };
}

/** Where the Paperless custom fields and the document disagree (PB: fields keyed before hcs-app). */
function renderDisagreements() {
  if (!disagreeBox || !fromPaperless) return;
  const rows = Object.keys(inputs).filter((f) => {
    const g = guessFor(f);
    const now = inputs[f].value.trim();
    return g && !g.arrangement && fromPaperless[f] && now === fromPaperless[f] && normalise(TYPE[f], now) !== normalise(TYPE[f], g.value);
  });
  disagreeBox.replaceChildren();
  disagreeBox.hidden = !rows.length;
  if (!rows.length) return;
  disagreeBox.className = 'border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-900/20 rounded-xl p-3 text-xs text-amber-800 dark:text-amber-300 space-y-1';
  disagreeBox.append(el('p', { className: 'font-medium' }, icon('exclamation-triangle-fill'), ' The Paperless fields and the document disagree'));
  const list = el('ul', { className: 'space-y-1' });
  for (const f of rows) {
    const g = guessFor(f);
    list.append(el('li', { className: 'flex flex-wrap items-center gap-x-2' },
      el('span', {}, `${LABEL[f]}: Paperless `, el('strong', { textContent: shown(f, normalise(TYPE[f], fromPaperless[f]) ?? fromPaperless[f]) }), ', document ', el('strong', { textContent: shown(f, g.value) })),
      inputs[f].disabled ? null : useField(f, g.value)));
  }
  disagreeBox.append(list);
  if (rows.length > 1 && !inputs[rows[0]].disabled) {
    disagreeBox.append(useButton('Use the document for all of these', () => { for (const f of rows) useGuess(f, guessFor(f)); }, 'Use the document for all'));
  }
}

// ── Line items ───────────────────────────────────────────────────────

const lineBlocks = () => [...(linesBox?.querySelectorAll('[data-line]') || [])];
const lineInput = (block, f) => block.querySelector(`[name$="[${f}]"]`);
const formLines = () => lineBlocks().map((b) => Object.fromEntries(LINE_FIELDS.map((f) => [f, lineInput(b, f)?.value.trim() ?? ''])));
const lineIsBlank = (l) => LINE_FIELDS.every((f) => !l[f]);

/** Another line block, copied from the last and renumbered. */
function addLineBlock() {
  const blocks = lineBlocks();
  const last = blocks.at(-1);
  const i = blocks.length;
  const copy = last.cloneNode(true);
  copy.dataset.line = String(i);
  copy.querySelector('[data-line-label]').textContent = `Line ${i + 1}`;
  for (const input of copy.querySelectorAll('input')) {
    input.name = input.name.replace(/^lines\[\d+\]/, `lines[${i}]`);
    input.setAttribute('aria-label', (input.getAttribute('aria-label') || '').replace(/^Line \d+/, `Line ${i + 1}`));
    input.value = '';
    // A copied error highlight would point at the wrong line
    input.className = input.className.replace('border-red-400 dark:border-red-600', 'border-gray-300 dark:border-gray-600');
  }
  // A subcontractor line's Labour / Materials picker
  const role = copy.querySelector('[data-line-role]');
  if (role) {
    role.name = role.name.replace(/^lines\[\d+\]/, `lines[${i}]`);
    role.setAttribute('aria-label', (role.getAttribute('aria-label') || '').replace(/^Line \d+/, `Line ${i + 1}`));
    role.value = 'labour';
  }
  last.after(copy);
  wireLineBlock(copy);
  renumberLines();
  return copy;
}

/** Lines numbered 0, 1, 2… again in names and labels, after one is removed. */
function renumberLines() {
  lineBlocks().forEach((b, i) => {
    b.dataset.line = String(i);
    b.querySelector('[data-line-label]').textContent = `Line ${i + 1}`;
    for (const c of b.querySelectorAll('input, select, [data-remove-line]')) {
      if (c.name) c.name = c.name.replace(/^lines\[\d+\]/, `lines[${i}]`);
      const aria = c.getAttribute('aria-label');
      if (aria) c.setAttribute('aria-label', aria.replace(/\b(line) \d+/i, `$1 ${i + 1}`));
    }
  });
}

/**
 * Take a line off the form. The last one left is emptied instead, so there is
 * always a line to type into. Nothing is stored until Save, which drops blank lines.
 */
function removeLineBlock(block) {
  if (lineBlocks().length > 1) {
    block.remove();
    renumberLines();
    form.dispatchEvent(new Event('input', { bubbles: true })); // checks and the lines button
  } else {
    for (const input of block.querySelectorAll('input')) if (input.value !== '') setValue(input, '');
  }
}

const cell = (v, dp) => (v == null ? '' : dp == null ? String(v) : Number(v).toFixed(dp));

function fillLines() {
  while (lineBlocks().length < docLines.length) addLineBlock();
  lineBlocks().forEach((b, i) => {
    const l = docLines[i];
    // Blank leftover rows: a blank row is how a line is removed on save
    setValue(lineInput(b, 'description'), l ? l.description : '');
    setValue(lineInput(b, 'quantity'), l ? cell(l.quantity) : '');
    setValue(lineInput(b, 'price'), l ? cell(l.price) : '');
    setValue(lineInput(b, 'total'), l ? cell(l.total, 2) : '');
    setValue(lineInput(b, 'vatRate'), l ? cell(l.vatRate) : '');
    // As the reader marked it (day-by-day invoices), else guessed as the server does
    const role = b.querySelector('[data-line-role]');
    if (role && l) role.value = l.role || (/material/i.test(l.description || '') ? 'materials' : 'labour');
  });
  renderLinesButton();
}

function renderLinesButton() {
  if (!fillLinesBtn) return;
  const typed = formLines().filter((l) => !lineIsBlank(l));
  const same = sameLines(typed, docLines);
  fillLinesBtn.hidden = !docLines.length || same;
  const n = docLines.length;
  fillLinesBtn.querySelector('[data-label]').textContent = docLines[0]?.wholeAmount
    ? (typed.length ? 'Replace with one line for the whole amount' : 'Fill one line for the whole amount')
    : typed.length
    ? `Replace with the ${n} line${n === 1 ? '' : 's'} on the document`
    : `Fill ${n} line${n === 1 ? '' : 's'} from the document`;
}

function renderChecks() {
  if (!checksBox) return;
  const header = Object.fromEntries(Object.entries(inputs).map(([f, i]) => [f, i.value.trim()]));
  // A subcontractor invoice: the labour lines' total and the supplier's CIS rate
  const cisPct = form?.dataset.cisRate || null;
  const labour = cisPct ? lineBlocks().reduce((s, b) => {
    if (b.querySelector('[data-line-role]')?.value !== 'labour') return s;
    const t = Number(String(lineInput(b, 'total')?.value || '').replace(/[£,\s]/g, ''));
    return Number.isFinite(t) ? s + t : s;
  }, 0) : null;
  const problems = liveChecks(header, formLines(), { labour, cisPct });
  checksBox.replaceChildren();
  checksBox.hidden = !problems.length;
  if (!problems.length) return;
  checksBox.append(el('p', { className: 'font-medium mb-1' }, icon('exclamation-triangle-fill'), ' These don’t add up yet'));
  checksBox.append(el('ul', { className: 'list-disc ml-5 space-y-0.5' }, ...problems.map((p) => el('li', { textContent: p }))));
  // Line totals that include VAT: one click makes them net, no dividing by 1.2
  const net = netLines(header, formLines());
  if (net) {
    const btn = el('button', {
      type: 'button',
      className: 'mt-2 inline-flex items-center gap-1 rounded-md border border-current px-2 py-1 text-xs font-medium hover:bg-white/10',
    }, icon('percent'), ' Take VAT off the lines');
    btn.dataset.takeVatOff = '';
    btn.addEventListener('click', () => {
      const blocks = lineBlocks();
      net.forEach((l, i) => {
        if (!l || !blocks[i]) return;
        setValue(lineInput(blocks[i], 'price'), l.price);
        setValue(lineInput(blocks[i], 'total'), l.total);
        setValue(lineInput(blocks[i], 'vatRate'), l.vatRate);
      });
    });
    checksBox.append(btn);
  }
}

function wireLineBlock(block) {
  block.addEventListener('focusin', () => {
    const i = lineBlocks().indexOf(block);
    if (docLines[i]) setActive(`line:${i}`);
  });
  block.addEventListener('focusout', () => setActive(null, { scroll: false }));
}

// ── Click a value on the PDF to fill the focused field ───────────────

let armed = null; // { input, field, label } waiting for a click on the PDF
let refocusing = false;

function describeInput(input) {
  if (input.dataset.suggestField) return { field: input.dataset.suggestField, label: LABEL[input.dataset.suggestField] };  const m = input.name.match(/^lines\[(\d+)\]\[(\w+)\]$/);
  if (m) return { field: `line.${m[2]}`, label: `line ${Number(m[1]) + 1} ${LINE_LABEL[m[2]] || m[2]}` };
  return null;
}

function arm(input) {
  const d = describeInput(input);
  if (!d || input.disabled || !items.length) return;
  armed = { input, ...d };
  root.classList.add('is-picking');
  if (pickStatus) {
    pickStatus.replaceChildren(icon('cursor'), el('span', {}, 'Click a value on the document to fill ', el('strong', { textContent: d.label }), '.'),
      el('span', { className: 'ml-auto opacity-70', textContent: 'Esc to stop' }));
    pickStatus.hidden = false;
  }
}

function disarm() {
  armed = null;
  root.classList.remove('is-picking');
  if (pickStatus) pickStatus.hidden = true;
}

function onPdfClick(e) {
  if (!armed) return;
  if (String(window.getSelection?.() || '').trim()) return; // they're selecting text, not picking
  const hit = clickTarget(e, items, pages);
  if (!hit) return;
  const { item: it, word } = hit;
  const value = pickValue(armed.field, it.str, word);
  if (value == null) {
    pickStatus?.replaceChildren(icon('x-circle'), el('span', { textContent: `That isn't a ${armed.label.replace(/^line \d+ /, '')}. Try another value, or Esc to stop.` }));
    return;
  }
  const { input, field } = armed;
  setValue(input, value);
  if (inputs[field] === input) {
    // The whole text if that was the value, else the word clicked
    picks[field] = pickValue(field, it.str, null) != null ? charBox(it) : charBox(it, hit.wordFrom, hit.wordTo);
  }
  disarm();
  refocusing = true;
  input.focus(); // Tab on to the next field, click the document again
  refocusing = false;
  input.classList.add('hcs-just-filled');
  setTimeout(() => input.classList.remove('hcs-just-filled'), 900);
}

/** Hidden picks[field] = "page,x,y,w,h" for the save; the server checks each against the text. */
function writePicks() {
  for (const old of form.querySelectorAll('input[data-pick]')) old.remove();
  for (const [field, b] of Object.entries(picks)) {
    if (!inputs[field]?.value.trim()) continue;
    const input = el('input', { type: 'hidden', name: `picks[${field}]`, value: [b.page, b.x, b.y, b.w, b.h].map((n) => Math.round(n * 10) / 10).join(',') });
    input.dataset.pick = '';
    form.append(input);
  }
}

// ── Supplier VAT number and duplicates (server) ──────────────────────

let vatNumbers = [];
let insightsTimer = null;
let insightsAsked = 0;

const fmtVat = (n) => (n ? `GB ${n.slice(0, 3)} ${n.slice(3, 7)} ${n.slice(7, 9)}${n.length > 9 ? ` ${n.slice(9)}` : ''}` : '');
const fmtDate = (d) => (d ? new Date(d).toLocaleDateString('en-GB') : null);

async function fetchInsights() {
  if (!insightsBox || !paperlessId) return;
  const ask = ++insightsAsked;
  const q = new URLSearchParams();
  const number = inputs.invoiceNumber?.value.trim() || guesses.invoiceNumber?.value || '';
  if (number) q.set('invoiceNumber', number);
  if (vatNumbers.length) q.set('vat', vatNumbers.join(','));
  try {
    const res = await fetch(`/paperless/ocr/${encodeURIComponent(paperlessId)}/insights?${q}`, { credentials: 'same-origin', headers: { Accept: 'application/json' } });
    if (!res.ok || ask !== insightsAsked) return; // a newer question is on its way
    renderInsights(await res.json());
  } catch {
    /* the checks are extras; the form works without them */
  }
}

function renderInsights(ins) {
  const notes = [];
  const supplier = ins.supplier?.name;
  if (ins.vat?.status === 'mismatch') {
    const owners = ins.vat.belongsTo?.length ? ` It's ${ins.vat.belongsTo.map((b) => b.name).join(' or ')}'s.` : '';
    notes.push(['warn', `The VAT number on the invoice (${ins.vat.found.map(fmtVat).join(', ')}) isn't ${supplier}'s (${fmtVat(ins.vat.supplierVat)}).${owners} Check the supplier is right.`]);
  } else if (ins.vat?.status === 'no_supplier' && ins.vat.found?.length) {
    notes.push(['info', "No KashFlow supplier has exactly this correspondent's name, so the VAT number can't be checked."]);
  } else if (ins.vat?.status === 'supplier_has_none' && ins.vat.found?.length) {
    notes.push(['info', `KashFlow has no VAT number for ${supplier}. The invoice shows ${ins.vat.found.map(fmtVat).join(', ')}.`]);
  }
  for (const p of ins.duplicates?.kashflow || []) {
    const label = `purchase ${p.number}`;
    notes.push(['danger', el('span', {}, `Invoice ${p.reference} from ${p.supplier || supplier || 'this supplier'} is already in KashFlow as `,
      p.uuid ? el('a', { href: `/purchase/read/${encodeURIComponent(p.uuid)}`, className: 'underline', textContent: label }) : label,
      `${p.date ? ` (${fmtDate(p.date)})` : ''}${p.gross != null ? `, ${money(p.gross)}` : ''}.`)]);
  }
  for (const d of ins.duplicates?.documents || []) {
    notes.push(['warn', el('span', {}, 'The same invoice number is on another document: ',
      el('a', { href: `/paperless/ocr/${d.paperlessId}/entry`, className: 'underline', textContent: d.title || `#${d.paperlessId}` }),
      d.state === 'sent' ? ' (in KashFlow).' : '.')]);
  }
  insightsBox.replaceChildren();
  insightsBox.hidden = !notes.length;
  if (!notes.length) return;
  const STYLE = {
    danger: 'border-red-300 dark:border-red-700 bg-red-50 dark:bg-red-900/20 text-red-800 dark:text-red-300',
    warn: 'border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-900/20 text-amber-800 dark:text-amber-300',
    info: 'border-gray-200 dark:border-gray-700 bg-gray-50 dark:bg-gray-800 text-gray-600 dark:text-gray-300',
  };
  const ICON = { danger: 'exclamation-octagon-fill', warn: 'exclamation-triangle-fill', info: 'info-circle' };
  insightsBox.className = 'space-y-2';
  for (const [kind, text] of notes) {
    insightsBox.append(el('div', { className: `border rounded-xl p-3 text-xs ${STYLE[kind]}` }, icon(ICON[kind]), ' ', typeof text === 'string' ? el('span', { textContent: text }) : text));
  }
}

const insightsSoon = () => {
  clearTimeout(insightsTimer);
  insightsTimer = setTimeout(fetchInsights, 500);
};

// ── Wiring ───────────────────────────────────────────────────────────

const renderHints = () => {
  Object.keys(inputs).forEach(renderHint);
  renderFillAll();
  renderDisagreements();
};

async function readDocument(pdf) {
  const n = Math.min(pdf.numPages, MAX_PAGES);
  let width = 595;
  const all = [];
  for (let i = 1; i <= n; i++) {
    const page = await pdf.getPage(i);
    if (i === 1) width = page.getViewport({ scale: 1 }).width;
    const tc = await page.getTextContent();
    all.push(...toItems(tc.items, i));
  }
  return { all, width };
}

if (root && form && Object.keys(inputs).length) {
  root.addEventListener('hcs:pdf-loaded', async (e) => {
    try {
      const { all, width } = await readDocument(e.detail.pdf);
      items = all;
      guesses = Object.fromEntries(Object.entries(findFields(items, { pageWidth: width, layout, labels })).filter(([f, g]) => g && inputs[f]));
      vatNumbers = findVatNumbers(items).map((v) => v.number);
      terms = findPaymentTerms(items);
      docLines = netOfVat(fillMissingRates(wholeAmountLine(findLines(items), guesses.totalGoods?.value, guesses.totalGoods?.box), guesses.totalGoods?.value, guesses.totalVat?.value), guesses.totalGoods?.value, guesses.totalVat?.value);
      renderHints();
      renderLinesButton();
      renderChecks();
      drawAll();
      if (toggle) toggle.hidden = !allMarks().length;
      root.dispatchEvent(new CustomEvent('hcs:document-read', { detail: { items, guesses, lines: docLines, terms } }));
      fetchInsights();
    } catch (err) {
      console.error('[document-suggestions]', err);
    }
  });

  root.addEventListener('hcs:pdf-page', (e) => {
    const { pageNumber, pageEl, viewport } = e.detail;
    pages.set(pageNumber, { pageEl, viewport, layer: null });
    if (items.length) drawPage(pageNumber);
  });

  root.addEventListener('click', onPdfClick);

  for (const [field, input] of Object.entries(inputs)) {
    input.addEventListener('focus', () => setActive(field));
    input.addEventListener('blur', () => setActive(null, { scroll: false }));
    input.addEventListener('input', (e) => {
      if (e.isTrusted) delete picks[field]; // typed by hand: no longer the picked spot
      renderHint(field);
      if (field === 'invoiceDate') renderHint('dueDate'); // due date from terms follows it
      if (field === 'invoiceNumber') insightsSoon(); // is the new number a duplicate?
      renderFillAll();
      renderDisagreements();
      drawAll();
      if (markFor(field) && document.activeElement === input) setActive(field);
    });
    const hint = form.querySelector(`[data-suggest-for="${field}"]`);
    hint?.addEventListener('mouseenter', () => setActive(field));
    hint?.addEventListener('mouseleave', () => { if (document.activeElement !== input) setActive(null, { scroll: false }); });
  }
  lineBlocks().forEach(wireLineBlock);

  // Arm click-to-fill on whichever field has focus; keep it armed when the
  // click on the PDF takes the focus away
  form.addEventListener('focusin', (e) => {
    if (refocusing || !(e.target instanceof HTMLInputElement)) return;
    if (describeInput(e.target)) arm(e.target);
    else disarm();
  });
  form.addEventListener('input', () => { renderLinesButton(); renderChecks(); });
  form.addEventListener('submit', () => { disarm(); writePicks(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && armed) disarm(); });
  document.addEventListener('mousedown', (e) => {
    if (armed && !root.contains(e.target) && !form.contains(e.target)) disarm();
  });

  fillLinesBtn?.addEventListener('click', fillLines);
  linesBox?.addEventListener('click', (e) => {
    const btn = e.target.closest('[data-remove-line]');
    if (btn) removeLineBlock(btn.closest('[data-line]'));
  });

  // Clear entry: empty every box (header and lines) to type the invoice afresh.
  // Nothing is stored until Save, and blank lines are dropped then.
  form.querySelector('[data-clear-entry]')?.addEventListener('click', () => {
    for (const k of Object.keys(picks)) delete picks[k];
    form.querySelectorAll('input:not([type=hidden]):not([type=checkbox]):not([type=radio]):not([type=submit]):not([type=button])').forEach((input) => {
      if (input.disabled || input.readOnly || input.value === '') return;
      input.value = '';
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
  });

  if (toggle) {
    const sync = () => {
      toggle.setAttribute('aria-pressed', String(showMarks));
      toggle.classList.toggle('is-on', showMarks);
      for (const layer of root.querySelectorAll('.hcs-pdf-marks')) layer.hidden = !showMarks;
    };
    toggle.addEventListener('click', () => { showMarks = !showMarks; writePref(showMarks); sync(); });
    sync();
  }
}
