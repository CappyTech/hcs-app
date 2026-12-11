/**
 * The record page: one template for every record (partials/record/page.ejs),
 * built from the model's config instead of a hand-made page per model.
 *
 *   header    the record's name, its status pill, badges, a subtitle line, the
 *             obvious next step (one click, with Undo) and the page's actions
 *   cards     one card per section (sectionService), each with its own Edit;
 *             custom cards (a partial) sit among them
 *   related   tables of the records that belong to this one
 *   timeline  who changed what, from the audit trail
 *
 * A model opts in by having no `readView`. Everything else is optional, in its
 * CRUD or list config under `page`:
 *
 *   page: {
 *     title: 'name' | (item, locals) => string,
 *     subtitle: (item, locals) => [{ icon, text, href }],
 *     description: '…',                         // a line under the header (pages without a page config show the list's blurb)
 *     status: 'status',                         // the field the pill shows
 *     statusFlow: { steps: ['Planned', 'In Progress', 'Completed'],
 *                   labels: { 'In Progress': 'Start work' } },   // the next-step button
 *     badges: (item, locals) => [{ text, tone }],                 // tone: blue|gray|violet|amber|red|green
 *     steps: (item, ctx) => [{ label, icon, href, post }],       // next steps worked out from the record (editors only)
 *     menus: [{ label, icon, items: (item, ctx) => [{ label, icon, href }] }],
 *     actions: [{ label, icon, href: (item, ctx) => url, show: (ctx) => bool, primary,
 *                 post: true,            // a button that POSTs (with the CSRF token)
 *                 external: true }],     // opens in a new tab (KashFlow)
 *     archive: (ctx) => bool,                   // may Archive / Delete show in the header? (default yes)
 *     fullEdit: false | (ctx) => bool,          // the "Edit every field" page (default: whenever allowed)
 *     cards: ['details', { key: 'safety', view: 'tailwindcss/site/_card-safety', label }],
 *     related: [{ key, label, icon, rows: (item, locals) => [...], columns: [...],
 *                 empty, hideWhenEmpty, viewAll: (item) => url, add: { label, href, show } }],
 *     other: false | ['createdAt'],             // read-only fields shown in "Other details"
 *     timeline: false,                          // no history card
 *   }
 *
 * Columns: { label, value: (row) => v, format: 'date'|'money'|'number'|'days',
 *            href: (row) => url, external, align: 'right', mono, badge: (row) => status,
 *            pill: (row) => ({ text, tone }) | null }.
 */
import mdb from './mongooseDatabaseService.js';
import { defaultLabel, fieldModel, onForm, optionLabel } from './fieldModelService.js';
import { sectionsOf, sectionFieldKeys, resolveRefs, valueAt, versionOf, editableKeys } from './sectionService.js';
import rbac from '../config/rolePermissionsConfig.js';
import { linkTo } from '../../services/linkService.js';
import { isArchivable } from './archiveService.js';
import { writableFields } from './writeCheckService.js';
import logger from '../../services/loggerService.js';
import modules from '../../services/moduleService.js';

export const PAGE_VIEW = 'tailwindcss/partials/record/page';
const CARD_VIEW = 'tailwindcss/partials/section/_card';

/** Does this model use the record page (rather than a page of its own)? */
export const usesRecordPage = (config = {}) => !config.readView;

const pageOf = (config = {}) => config.page || {};

// Fields that name a record, in the order they're tried.
const TITLE_FIELDS = ['name', 'title', 'Name', 'registrationNumber', 'Number', 'Reference', 'username', 'Code', 'label', 'subject'];

/** The record's name for the page heading. */
export function titleOf(item, config = {}, locals = {}, fallback = '') {
  const t = pageOf(config).title;
  if (typeof t === 'function') {
    try { const v = t(item, locals); if (v) return String(v); } catch (err) { logger.warn(`[recordPage] title failed: ${err.message}`); }
  } else if (typeof t === 'string' && item?.[t] != null && item[t] !== '') return String(item[t]);
  for (const f of TITLE_FIELDS) {
    const v = item?.[f];
    if (v != null && v !== '' && typeof v !== 'object') return f === 'Number' ? `#${v}` : String(v);
  }
  return fallback;
}

/** Which field the status pill shows: page.status, else a field called status. */
export function statusFieldOf(Model, config = {}) {
  const p = pageOf(config);
  if (p.status === false) return null;
  if (typeof p.status === 'string') return p.status;
  if (!Model?.schema) return null;
  const { fields } = fieldModel(Model, config);
  for (const k of ['status', 'Status']) if (fields[k] && !fields[k].hidden) return k;
  return null;
}

/** The step after `current` in a status flow, or null at the end / off the flow. */
export function nextStatusStep(flow, current) {
  const steps = Array.isArray(flow?.steps) ? flow.steps : [];
  const at = steps.indexOf(current == null || current === '' ? steps[0] : current);
  if (at < 0 || at >= steps.length - 1) return null;
  const value = steps[at + 1];
  return { value, label: flow.labels?.[value] || `Mark ${value.toLowerCase()}` };
}

/** May this person update / delete records of this model? (the same rule the read handler used) */
export function recordAccess(req, model) {
  const user = req?.user;
  const cp = user?.customPermissions || {};
  const can = (op) => !!user && (user.role === 'admin' || rbac.canAccess(rbac.rolesOf(user), model, op, cp).allowed);
  return { canUpdate: can('u'), canDelete: can('d') };
}

/** Do the sections between them cover every field the full edit form changes? */
export function sectionsCoverForm(Model, config = {}) {
  if (!Model?.schema) return false;
  const covered = new Set();
  for (const s of sectionsOf(Model, config)) {
    if (s.editor) continue;
    for (const k of sectionFieldKeys(Model, config, s)) covered.add(k);
  }
  return editableKeys(Model, config).every((k) => covered.has(k) || [...covered].some((c) => k.startsWith(`${c}.`)));
}

const TONES = ['blue', 'gray', 'violet', 'amber', 'red', 'green'];
const tone = (t) => (TONES.includes(t) ? t : 'gray');

function call(fn, args, what, fallback) {
  if (typeof fn !== 'function') return fallback;
  try { return fn(...args) ?? fallback; } catch (err) {
    logger.warn(`[recordPage] ${what} failed: ${err.message}`);
    return fallback;
  }
}

/**
 * The header: name, status, badges, subtitle, next step and actions.
 * `entries` is pageSections' answer (section(key) entries).
 */
/**
 * What a record page needs to draw Archive / Restore / Delete permanently
 * (archiveService), or null where the model isn't archived but deleted.
 */
export async function archiveStateOf({ req, model, Model, config = {}, item, canDelete }) {
  const namespace = mdb.INTERNAL?.[model] === Model ? 'INTERNAL' : 'REST';
  if (!item || !isArchivable(namespace, model, Model, config)) return null;
  const archived = Boolean(item.archivedAt);
  let archivedByName = '';
  if (archived && item.archivedBy && mdb.INTERNAL?.user) {
    try {
      const by = await mdb.INTERNAL.user.findById(item.archivedBy).select('username firstName lastName').setOptions({ _auditInternal: true }).lean();
      archivedByName = by ? ([by.firstName, by.lastName].filter(Boolean).join(' ') || by.username || '') : '';
    } catch (_) { /* name is optional */ }
  }
  let canRestore = false;
  if (archived && canDelete) {
    try {
      const check = await writableFields({ user: req.user, model, item, context: { op: 'update', req, Model, config } });
      canRestore = check.allowed;
    } catch (_) { canRestore = false; }
  }
  return {
    archivable: true,
    archived,
    archivedAt: item.archivedAt || null,
    archivedByName,
    canArchive: Boolean(canDelete) && !archived && !(model === 'user' && String(req.user?.uuid) === String(item.uuid)),
    canRestore,
    canPurge: archived && req.user?.role === 'admin',
    archiveUrl: linkTo(model, item.uuid, 'archive'),
    restoreUrl: linkTo(model, item.uuid, 'restore'),
    purgeUrl: linkTo(model, item.uuid, 'delete'),
  };
}

/** The status as words: its field's optionLabels entry, else optionLabel. */
export function statusLabelOf(Model, config, field, value) {
  let labels;
  try { labels = fieldModel(Model, config).fields[field]?.optionLabels; } catch (_) { labels = null; }
  return (labels && labels[value]) || optionLabel(value);
}

export function buildHeader({ req, model, Model, config = {}, item, locals = {}, entries = {}, canUpdate, canDelete, archive = null, singular = 'Record' }) {
  const p = pageOf(config);
  const isAdmin = req?.user?.role === 'admin';
  const ctx = { item, req, user: req?.user, isAdmin, canUpdate, canDelete, locals, canRoute: locals.canRoute };
  const statusField = statusFieldOf(Model, config);
  const status = statusField ? valueAt(item, statusField) : null;

  // The next step: only when the section holding the status field lets this
  // person change that field.
  let next = null;
  if (statusField && p.statusFlow && item?.uuid) {
    const step = nextStatusStep(p.statusFlow, status);
    const holder = Object.values(entries).find((e) => e.canEdit && !e.editor && (e.writable || []).includes(statusField));
    if (step && holder) {
      next = {
        ...step,
        field: statusField,
        section: holder.key,
        action: linkTo(model, item.uuid, 'section', { section: holder.key }),
        version: versionOf(item),
      };
    }
  }

  const actions = [];
  for (const a of p.actions || []) {
    if (a.show && !call(a.show, [ctx], `show ${a.label}`, false)) continue;
    const href = typeof a.href === 'function' ? call(a.href, [item, ctx], `href ${a.label}`, null) : a.href;
    if (href) actions.push({ label: a.label, icon: a.icon || null, href, primary: !!a.primary, id: a.id || null, post: !!a.post, external: !!a.external });
  }
  // Next steps worked out from the record (an absence's "Add fit note"),
  // for people who may edit it: page.steps(item, ctx) → [{ label, icon, href, post }].
  if (ctx.canUpdate && typeof p.steps === 'function') {
    for (const s of call(p.steps, [item, ctx], 'steps', []) || []) {
      if (s?.label && s.href) actions.push({ label: s.label, icon: s.icon || null, href: s.href, primary: false, id: null, post: !!s.post, external: false });
    }
  }
  // Menus: a button that opens a short list of links (the person's "Record"
  // menu). One with nothing in it for this viewer is not drawn.
  const menus = [];
  for (const m of p.menus || []) {
    const items = (call(m.items, [item, ctx], `menu ${m.label}`, []) || []).filter((i) => i && i.label && i.href);
    if (items.length) menus.push({ label: m.label, icon: m.icon || null, items });
  }
  // The old generic page's config.actions (per-model buttons) still show.
  for (const a of Array.isArray(config.actions) ? config.actions : []) {
    if (!canUpdate) continue;
    const href = typeof a.href === 'function' ? call(a.href, [item], `action ${a.label}`, null) : a.href;
    if (href) actions.push({ label: a.label, icon: a.icon || null, href, primary: a.class === 'success' });
  }
  if (config.handlesDocuments && canUpdate && item?.uuid) {
    actions.push({ label: 'Upload', icon: 'bi-upload', href: `/${model}/upload/${item.uuid}` });
  }

  const deny = config.deny || [];
  const covered = sectionsCoverForm(Model, config);
  const gate = (v, what) => (v === undefined ? true : typeof v === 'function' ? !!call(v, [ctx], what, false) : !!v);
  const fullEdit = canUpdate && !deny.includes('u') && item?.uuid && gate(p.fullEdit, 'fullEdit')
    ? { href: linkTo(model, item.uuid, 'update'), prominent: !covered }
    : null;
  // Some records may only be archived in some states (a RAMS once briefed).
  const mayRemove = gate(p.archive, 'archive');

  return {
    title: titleOf(item, config, locals, singular),
    status: status == null || status === '' ? null : String(status),
    // How the status reads: the field's choice label, as its pop-up shows it.
    statusLabel: status == null || status === '' ? null : statusLabelOf(Model, config, statusField, status),
    // A badge holding a stored code ('full-time') reads as words ('Full time').
    badges: call(p.badges, [item, locals], 'badges', []).filter((b) => b && b.text).map((b) => ({ text: optionLabel(b.text), tone: tone(b.tone) })),
    subtitle: call(p.subtitle, [item, locals], 'subtitle', []).filter((s) => s && s.text),
    next,
    actions,
    menus,
    fullEdit,
    // An archivable record gets Archive / Restore instead of Delete.
    archive: mayRemove ? archive : null,
    deleteHref: mayRemove && !archive && canDelete && !deny.includes('d') && item?.uuid ? linkTo(model, item.uuid, 'delete') : null,
    // The list's blurb, as the old generic page showed it; pages designed for
    // their record (a page config) leave it out unless they set their own.
    description: config.page
      ? (config.page.description || '')
      : (typeof config.description === 'string' ? config.description : (config.description?.manage || '')),
  };
}

/** Is a value empty, as a card shows it? */
export function isBlank(v) {
  if (v === undefined || v === null || v === '') return true;
  if (Array.isArray(v)) return v.length === 0;
  if (typeof v === 'object' && !(v instanceof Date) && !v._bsontype && Object.keys(v).length === 0) return true;
  return false;
}

/** Values the plain display can't draw (lists of sub-records, nested objects). */
export function isComplex(f, v) {
  if (f?.ref) return false;
  if (Array.isArray(v)) return v.some((x) => x && typeof x === 'object' && !x._bsontype && !(x instanceof Date));
  return !!(v && typeof v === 'object' && !(v instanceof Date) && !v._bsontype && !(typeof v.toHexString === 'function') && !('$numberDecimal' in v));
}

/**
 * What one section card draws: { card, cardFields, refs }, with each field's
 * value already split into filled and blank. Used by the page and by the
 * section endpoint's redraw, so both draw the same card.
 */
export async function sectionCardLocals({ Model, config, item, section, entry }) {
  const { fields } = fieldModel(Model, config);
  const keys = sectionFieldKeys(Model, config, section).filter((k) => fields[k] && !fields[k].hidden);
  return {
    card: entry,
    cardSection: {
      key: section.key,
      empty: section.empty || null,
      note: section.note ? String(call(section.note, [item], `note of ${section.key}`, '') || '') : '',
    },
    cardFields: keys.map((k) => cardField(fields[k], k, section, config)),
    refs: await resolveRefs(Model, config, keys, item),
  };
}

/**
 * A nested field reads by its own name inside the card it sits in: "Entitlement
 * Value" in the Holiday policy card, "Probation End Date" where the card holds
 * more than one group. A label set in config is kept as it is.
 */
function cardField(f, key, section, config) {
  if (!f || !key.includes('.') || config.labelOverrides?.[key]) return f;
  const groups = (section.fields || []).filter((g) => key.startsWith(`${g}.`));
  if (!groups.length) return f;
  const parts = key.split('.');
  const many = (section.fields || []).length > 1;
  const label = defaultLabel(many ? parts.slice(-2).join('_') : parts[parts.length - 1], !!f.ref);
  return { ...f, label };
}

/**
 * The page's card order with the company's section order (Customise mode)
 * applied: the slots sections take keep their places among the custom cards,
 * and the sections fill them in the company's order.
 */
function companyOrder(order, sections, byKey, config) {
  if (!config.companySectionOrder) return order;
  const keyOf = (c) => (typeof c === 'string' ? c : c?.key);
  const slots = order.filter((c) => byKey.has(keyOf(c)));
  const byKeyEntry = new Map(slots.map((c) => [keyOf(c), c]));
  const sorted = sections.map((s) => s.key).filter((k) => byKeyEntry.has(k)).map((k) => byKeyEntry.get(k));
  let i = 0;
  return order.map((c) => (byKey.has(keyOf(c)) ? sorted[i++] : c));
}

/** The cards in page order: sections (unless a section is for editors only and this person isn't one) and custom cards. */
export async function buildCards({ Model, config = {}, item, entries = {}, schema = null }) {
  const p = pageOf(config);
  const sections = Model?.schema ? sectionsOf(Model, config) : [];
  const byKey = new Map(sections.map((s) => [s.key, s]));
  const order = companyOrder(Array.isArray(p.cards) && p.cards.length ? p.cards : sections.map((s) => s.key), sections, byKey, config);
  const cards = [];
  for (const c of order) {
    const key = typeof c === 'string' ? c : c?.key;
    const s = byKey.get(key);
    if (s) {
      // Hidden by the company (Customise mode): its details stay stored.
      if (s.hidden) continue;
      // Part of a module the company has switched off (e.g. CDM).
      if (s.module && !modules.isEnabled(s.module)) continue;
      const entry = entries[key];
      if (s.visible === 'editors' && !entry?.canEdit) continue;
      // A custom editor without a card of its own has nothing to draw here.
      if (s.editor && !s.card && !(typeof c === 'object' && c.view)) continue;
      const view = (typeof c === 'object' && c.view) || s.card || CARD_VIEW;
      cards.push({ key, kind: 'section', view, ...(await sectionCardLocals({ Model, config, item, section: s, entry })) });
    } else if (c && typeof c === 'object' && c.view) {
      cards.push({ key, kind: 'custom', view: c.view, label: c.label || key });
    } else {
      logger.warn(`[recordPage] card ${JSON.stringify(key)} is neither a section nor a custom card`);
    }
  }

  // Read-only fields no section shows (sub-record lists, synced values, …),
  // drawn the way the old generic page drew them, so nothing goes missing.
  if (p.other !== false && schema && Model?.schema) {
    const { fields } = fieldModel(Model, config);
    const shown = new Set();
    for (const s of sections) if (!s.editor) for (const k of sectionFieldKeys(Model, config, s)) shown.add(k);
    const allow = Array.isArray(p.other) ? p.other : null;
    const keys = Object.keys(schema).filter((k) => {
      if (shown.has(k) || [...shown].some((x) => k.startsWith(`${x}.`))) return false;
      if (allow) return allow.includes(k);
      const f = fields[k];
      return !(f && (f.hidden || (f.system && !['createdAt', 'updatedAt'].includes(k))));
    });
    if (keys.length) cards.push({ key: 'other', kind: 'other', view: 'tailwindcss/partials/record/_card-other', label: 'Other details', keys });
  }
  return cards;
}

const FORMATS = ['date', 'money', 'number', 'days'];

/** The related tables, rows and cells worked out (formatting is left to the view). */
export function buildRelated({ config = {}, item, locals = {}, ctx = {} }) {
  const out = [];
  for (const r of pageOf(config).related || []) {
    const rows = call(r.rows, [item, locals], `rows of ${r.key}`, []);
    const list = Array.isArray(rows) ? rows : [];
    if (!list.length && r.hideWhenEmpty) continue;
    const add = r.add && (!r.add.show || call(r.add.show, [ctx], `add ${r.key}`, false))
      ? { label: r.add.label || 'New', href: call(r.add.href, [item, ctx], `add ${r.key}`, null), id: r.add.id || null }
      : null;
    out.push({
      key: r.key,
      label: r.label,
      icon: r.icon || null,
      empty: r.empty || 'None yet.',
      viewAll: call(r.viewAll, [item], `view all ${r.key}`, null),
      add: add?.href ? add : null,
      count: r.count ? list.length : null,
      columns: (r.columns || []).map((c) => ({ label: c.label, align: c.align === 'right' ? 'right' : 'left' })),
      rows: list.map((row) => (r.columns || []).map((c) => {
        const cell = { align: c.align === 'right' ? 'right' : 'left', mono: !!c.mono, format: FORMATS.includes(c.format) ? c.format : null };
        if (c.badge) cell.badge = call(c.badge, [row], `${r.key}.${c.label}`, null);
        else if (c.pill) {
          const pl = call(c.pill, [row], `${r.key}.${c.label}`, null);
          cell.pill = pl && pl.text ? { text: String(pl.text), tone: tone(pl.tone) } : null;
        } else cell.value = call(c.value, [row], `${r.key}.${c.label}`, null);
        cell.href = c.href ? call(c.href, [row], `${r.key}.${c.label} link`, null) : null;
        cell.external = !!(cell.href && c.external);
        return cell;
      })),
    });
  }
  return out;
}

// ── Timeline ──────────────────────────────────────────────────────────────

const DAY = 86400000;

/** "14:05" today, "Tue" this week, "3 Dec" this year, else "3 Dec 2025". */
export function whenText(at, now = new Date()) {
  const d = new Date(at);
  if (Number.isNaN(d.getTime())) return '';
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  if (d.getTime() >= startOfToday) return d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' });
  if (d.getTime() >= startOfToday - 6 * DAY) return d.toLocaleDateString('en-GB', { weekday: 'short', timeZone: 'Europe/London' });
  const opts = { day: 'numeric', month: 'short', timeZone: 'Europe/London' };
  if (d.getFullYear() !== now.getFullYear()) opts.year = 'numeric';
  return d.toLocaleDateString('en-GB', opts);
}

/** A field label inside a sentence: "Site Managers" → "site managers", but "MOT Expiry" stays. */
export function inSentence(label) {
  const s = String(label || '').replace(/\./g, ' '); // "Address.Town" → "address town"
  return /[A-Z]{2}/.test(s) ? s : s.toLowerCase();
}

/**
 * One audit entry as a line of the timeline, naming only fields this page may
 * show (never their values, except the status it already shows).
 */
const blank = (v) => v == null || v === '' || (typeof v === 'object' && !(v instanceof Date) && !Array.isArray(v) && Object.values(v).every(blank));

/** The keys of a { from, to } pair of objects whose values differ, blanks counted as equal. */
function changedParts(c = {}) {
  const from = (c.from && typeof c.from === 'object') ? c.from : {};
  const to = (c.to && typeof c.to === 'object') ? c.to : {};
  return [...new Set([...Object.keys(from), ...Object.keys(to)])].filter((k) => {
    const a = from[k]; const b = to[k];
    if (blank(a) && blank(b)) return false;
    return JSON.stringify(a) !== JSON.stringify(b);
  });
}

export function describeEntry(entry, { fields = {}, statusField = null, sections = [], now = new Date() } = {}) {
  const who = entry.actorName || (entry.actor ? 'Someone' : 'The system');
  const base = { at: entry.at, when: whenText(entry.at, now), who };
  if (entry.op === 'create') return { ...base, text: 'added it' };
  if (entry.op === 'delete') return { ...base, text: 'deleted it' };
  const visible = [];
  const add = (k) => {
    const f = fields[k] || fields[k.split('.')[0]];
    if (!f || f.hidden || f.system) return;
    if (!visible.includes(f.key)) visible.push(f.key);
  };
  for (const [k, c] of Object.entries(entry.changes || {})) {
    // A group of fields (address, probation, …) is logged as one object: name
    // the parts that really changed, not the blanks a save filled in.
    if (!fields[k] && Object.keys(fields).some((f) => f.startsWith(`${k}.`))) {
      for (const sub of changedParts(c)) add(`${k}.${sub}`);
      continue;
    }
    if (blank(c?.from) && blank(c?.to)) continue;
    add(k);
  }
  if (!visible.length) return null;
  if (statusField && visible.length === 1 && visible[0] === statusField) {
    const to = entry.changes[statusField]?.to;
    if (to != null && to !== '') return { ...base, text: `set ${inSentence(fields[statusField]?.label || 'status')} to ${to}` };
  }
  // A save that changed most of one section reads as that section.
  const owner = sections.find((s) => !s.editor && s.fields.length > 1 && visible.every((k) => s.fields.some((sf) => sf === k || k.startsWith(`${sf}.`))));
  if (owner && visible.length > 2) return { ...base, text: `changed ${inSentence(owner.label)}` };
  const names = visible.map((k) => inSentence(fields[k]?.label || k));
  const shown = names.slice(0, 3).join(', ') + (names.length > 3 ? ` and ${names.length - 3} more` : '');
  return { ...base, text: `changed ${shown}` };
}

/** The record's history, newest first: [{ who, text, when, at }]. Empty when there's no trail. */
export async function timelineFor({ model, Model, config = {}, item, limit = 8, now = new Date() }) {
  if (pageOf(config).timeline === false) return { entries: [], more: false };
  const Audit = mdb.INTERNAL?.auditLog;
  if (!Audit?.find || !item?._id) return { entries: [], more: false };
  // Without a live connection a query would wait, not fail: draw no history.
  if (Audit.db && Audit.db.readyState !== 1) return { entries: [], more: false };
  try {
    const rows = await Audit.find({ collectionName: model, docId: item._id, op: { $in: ['create', 'update', 'delete'] } })
      .sort({ at: -1 }).limit(limit * 3).select('op at actor actorName changes').lean();
    const { fields } = Model?.schema ? fieldModel(Model, config) : { fields: {} };
    const sections = Model?.schema ? sectionsOf(Model, config) : [];
    const statusField = statusFieldOf(Model, config);
    const entries = [];
    for (const r of rows) {
      const line = describeEntry(r, { fields, statusField, sections, now });
      if (line) entries.push(line);
      if (entries.length > limit) break;
    }
    return { entries: entries.slice(0, limit), more: entries.length > limit };
  } catch (err) {
    logger.warn(`[recordPage] no timeline for ${model}: ${err.message}`);
    return { entries: [], more: false };
  }
}

/** The audit log filtered to this record (admins only see the link). */
export const historyHrefFor = (model, item) => (item?.uuid
  ? `/audit?collection=${encodeURIComponent(model)}&q=${encodeURIComponent(item.uuid)}` : null);

/**
 * Everything the record page draws, as one local: `recordPage`.
 * `locals` are the model's readLocals (and anything else the page has).
 */
export async function recordPageLocals({ req, model, Model, config = {}, item, entries = {}, schema = null, locals = {}, archive = null, singular }) {
  const { canUpdate, canDelete } = locals.canUpdate !== undefined
    ? { canUpdate: locals.canUpdate, canDelete: locals.canDelete }
    : recordAccess(req, model);
  const ctx = { item, req, user: req?.user, isAdmin: req?.user?.role === 'admin', canUpdate, canDelete, locals, canRoute: locals.canRoute };
  const [cards, timeline] = await Promise.all([
    buildCards({ Model, config, item, entries, schema }),
    timelineFor({ model, Model, config, item }),
  ]);
  return {
    header: buildHeader({ req, model, Model, config, item, locals, entries, canUpdate, canDelete, archive, singular }),
    cards,
    related: buildRelated({ config, item, locals, ctx }),
    timeline,
    historyHref: req?.user?.role === 'admin' ? historyHrefFor(model, item) : null,
  };
}

export { onForm };

export default {
  PAGE_VIEW, usesRecordPage, titleOf, statusFieldOf, nextStatusStep, recordAccess, sectionsCoverForm,
  buildHeader, buildCards, buildRelated, sectionCardLocals, isBlank, isComplex, whenText, inSentence,
  describeEntry, timelineFor, recordPageLocals, historyHrefFor,
};
