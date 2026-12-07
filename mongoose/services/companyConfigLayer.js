/**
 * companyConfigLayer — the pure half of Customise mode: the config format,
 * how layers merge, how a plain change becomes a new layer, the guardrails,
 * and how a model's merged layer is laid over its code config.
 *
 * No database here; companyConfigService stores versions and calls these.
 *
 * ── The format (one layer; the starter pack and the company use the same) ──
 *
 *   {
 *     models: {
 *       site: {
 *         one: 'Job', many: 'Jobs',                 // what the thing is called
 *         path: 'jobs',                             // its address word (/jobs/<ref>)
 *         fields:   { location: { label: 'Address', hidden: false } },
 *         sections: { managers: { label: 'Foreman', hidden: false } },
 *         sectionOrder: ['details', 'managers', 'links'],
 *         custom: [{ key: 'gateCode', label: 'Gate code', type: 'text',
 *                    choices: [], section: 'details', hidden: false }],
 *       },
 *     },
 *     nav: { 'human-resources': 'People' },          // menu labels by nav slug
 *     reminders: [{ id: 'r1a2b3', model: 'site', missing: 'siteManagers',
 *                   who: 'officeManager', day: 'mon', on: true }],
 *     modules: { cis: false },                       // module switches (starter packs)
 *     views:   { 'my-live-sites': false },           // built-in saved views offered
 *     roles:   { siteManager: { label: 'Foreman', disabled: true } }, // job roles
 *   }
 *
 * modules, views and roles are written by starter packs (phase 4c). For
 * modules the company's own switch is the configuration value
 * (MODULE_<ID>, Settings › Parts of the app you use), which wins over the
 * pack's; for job roles it is the role editor (jobRoleConfig), which wins too.
 *
 * Layers stack code < starter pack < company: a company value wins over the
 * pack's, which wins over the code default. Custom details and reminders merge
 * by key/id. Custom details are stored on the record under `customDetails`.
 */
import {
  DETAIL_TYPE, CUSTOM_PATH, REMINDER_DAY, REMINDER_THINGS, SYSTEM_WHY, REQUIRED_WHY,
  fieldGuard, sectionGuard, codeName, pathWord, cleanLabel, RESERVED_PATHS,
} from '../config/customiseConfig.js';

const isPlain = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const clone = (v) => (v === undefined ? undefined : JSON.parse(JSON.stringify(v)));
const KEY = /^[A-Za-z_][A-Za-z0-9_.]{0,80}$/;
const SECTION_KEY = /^[a-z][a-z0-9-]{0,63}$/;
const MODEL = /^[A-Za-z][A-Za-z0-9]{0,63}$/;
const NAV = /^[a-z0-9][a-z0-9-]{0,63}$/;

export class ChangeError extends Error {}
const refuse = (msg) => { throw new ChangeError(msg); };

export const emptyLayer = () => ({ models: {}, nav: {}, reminders: [], modules: {}, views: {}, roles: {} });

const boolMap = (v) => (isPlain(v) ? Object.fromEntries(Object.entries(v).filter(([, x]) => typeof x === 'boolean')) : {});
const roleMap = (v) => (isPlain(v) ? Object.fromEntries(Object.entries(v).filter(([, x]) => isPlain(x))) : {});

/** A layer in the full shape, whatever was stored (missing parts filled in). */
export function normaliseLayer(raw) {
  const l = isPlain(raw) ? clone(raw) : {};
  return {
    models: isPlain(l.models) ? l.models : {},
    nav: isPlain(l.nav) ? l.nav : {},
    reminders: Array.isArray(l.reminders) ? l.reminders.filter(isPlain) : [],
    modules: boolMap(l.modules),
    views: boolMap(l.views),
    roles: roleMap(l.roles),
  };
}

function mergeModel(a = {}, b = {}) {
  const out = { ...a, ...b };
  out.fields = { ...(a.fields || {}) };
  for (const [k, v] of Object.entries(b.fields || {})) out.fields[k] = { ...(out.fields[k] || {}), ...v };
  out.sections = { ...(a.sections || {}) };
  for (const [k, v] of Object.entries(b.sections || {})) out.sections[k] = { ...(out.sections[k] || {}), ...v };
  const custom = new Map((a.custom || []).map((c) => [c.key, c]));
  for (const c of b.custom || []) custom.set(c.key, { ...(custom.get(c.key) || {}), ...c });
  out.custom = [...custom.values()];
  out.sectionOrder = b.sectionOrder || a.sectionOrder || null;
  return out;
}

/** Stack layers, lowest first (pack, company). */
export function mergeLayers(...layers) {
  const out = emptyLayer();
  for (const raw of layers) {
    const l = normaliseLayer(raw);
    for (const [m, v] of Object.entries(l.models)) out.models[m] = mergeModel(out.models[m], v);
    Object.assign(out.nav, l.nav);
    const byId = new Map(out.reminders.map((r) => [r.id, r]));
    for (const r of l.reminders) byId.set(r.id, { ...(byId.get(r.id) || {}), ...r });
    out.reminders = [...byId.values()];
    Object.assign(out.modules, l.modules);
    Object.assign(out.views, l.views);
    for (const [slug, r] of Object.entries(l.roles)) out.roles[slug] = { ...(out.roles[slug] || {}), ...r };
  }
  return out;
}

// ── What a model looks like, for the guardrails ─────────────────────────
// `describe(model)` (supplied by the service) returns
//   { known: true, fields: { key: { label, system, required } }, sections: ['details', …],
//     sectionLabels: { key: label }, label: { one, many }, customAllowed: bool,
//     pathTaken: (word) => reason|'' }

function modelEntry(layer, model) {
  if (!layer.models[model]) layer.models[model] = {};
  return layer.models[model];
}

/** Why this field may not be hidden ('' when it may). */
export function hideFieldGuard(model, key, info) {
  const legal = fieldGuard(model, key);
  if (legal) return legal;
  const d = info?.fields?.[key];
  if (d?.system) return SYSTEM_WHY;
  if (d?.required) return REQUIRED_WHY;
  return '';
}

/** Why this section may not be hidden ('' when it may). */
export function hideSectionGuard(model, key, info) {
  const legal = sectionGuard(model, key);
  if (legal) return legal;
  // A section that holds a guarded field takes the field's guard with it.
  for (const f of info?.sectionFields?.[key] || []) {
    const why = hideFieldGuard(model, f, info);
    if (why) return why;
  }
  return '';
}

function newId(existing) {
  for (;;) {
    const id = `r${Math.random().toString(36).slice(2, 8)}`;
    if (!existing.some((r) => r.id === id)) return id;
  }
}

const words = (info, model) => ({
  one: info?.label?.one || model,
  many: info?.label?.many || `${model}s`,
});

/**
 * Apply one plain change to a company layer. Returns { layer, summary } — a
 * new layer (the input is not touched) and the sentence the history shows.
 * Throws ChangeError, in words an owner understands, when it isn't allowed.
 *
 * @param {object} layer     the company layer as stored
 * @param {object} change    { op, … } (see the cases below)
 * @param {(model:string)=>object} describe  model facts for the guardrails
 */
export function applyChange(layer, change, describe) {
  const out = normaliseLayer(layer);
  const c = isPlain(change) ? change : refuse('Nothing to change.');
  const model = c.model;
  let info = null;
  if (c.op !== 'nav-label' && !c.op?.startsWith('reminder-')) {
    if (!MODEL.test(String(model || ''))) refuse('That page can’t be customised.');
    info = describe(model);
    if (!info?.known) refuse('That page can’t be customised.');
  }
  const w = words(info, model);
  const field = (key) => {
    if (!KEY.test(String(key || ''))) refuse('That detail doesn’t exist.');
    const custom = (out.models[model]?.custom || []).find((x) => `${CUSTOM_PATH}.${x.key}` === key);
    if (!info.fields[key] && !custom) refuse('That detail doesn’t exist.');
    return { d: info.fields[key], custom, label: custom?.label || info.fields[key]?.label || key };
  };

  switch (c.op) {
    case 'thing-name': {
      const one = c.one === '' ? '' : cleanLabel(c.one, 40);
      const many = c.many === '' ? '' : cleanLabel(c.many, 40);
      if (one === null || many === null) refuse('Give a name of up to 40 letters, for one and for more than one.');
      const m = modelEntry(out, model);
      if (one) m.one = one; else delete m.one;
      if (many) m.many = many; else delete m.many;
      return { layer: out, summary: one || many ? `Renamed ${w.many} to ${many || one}` : `Put back the name ${w.many}` };
    }
    case 'field-label': {
      const f = field(c.field);
      const label = c.label === '' ? '' : cleanLabel(c.label);
      if (label === null) refuse('A name can be up to 60 letters, on one line.');
      const m = modelEntry(out, model);
      if (f.custom) {
        if (!label) refuse('A detail you added needs a name.');
        m.custom = (m.custom || []).map((x) => (x.key === f.custom.key ? { ...x, label } : x));
      } else {
        m.fields = m.fields || {};
        m.fields[c.field] = { ...(m.fields[c.field] || {}) };
        if (label) m.fields[c.field].label = label; else delete m.fields[c.field].label;
      }
      return { layer: out, summary: label ? `Renamed “${f.label}” to “${label}” on ${w.many}` : `Put back the name “${f.d?.label || f.label}” on ${w.many}` };
    }
    case 'field-hidden': {
      const f = field(c.field);
      const hidden = !!c.hidden;
      if (hidden && !f.custom) {
        const why = hideFieldGuard(model, c.field, info);
        if (why) refuse(why);
      }
      const m = modelEntry(out, model);
      if (f.custom) {
        m.custom = (m.custom || []).map((x) => (x.key === f.custom.key ? { ...x, hidden } : x));
      } else {
        m.fields = m.fields || {};
        m.fields[c.field] = { ...(m.fields[c.field] || {}), hidden };
        if (!hidden) delete m.fields[c.field].hidden;
      }
      return { layer: out, summary: `${hidden ? 'Hid' : 'Showed'} “${f.label}” on ${w.many}` };
    }
    case 'section-label': {
      if (!SECTION_KEY.test(String(c.section || '')) || !info.sections.includes(c.section)) refuse('That part of the page doesn’t exist.');
      const label = c.label === '' ? '' : cleanLabel(c.label);
      if (label === null) refuse('A name can be up to 60 letters, on one line.');
      const m = modelEntry(out, model);
      m.sections = m.sections || {};
      m.sections[c.section] = { ...(m.sections[c.section] || {}) };
      if (label) m.sections[c.section].label = label; else delete m.sections[c.section].label;
      const old = info.sectionLabels?.[c.section] || c.section;
      return { layer: out, summary: label ? `Renamed “${old}” to “${label}” on ${w.many}` : `Put back the name “${old}” on ${w.many}` };
    }
    case 'section-hidden': {
      if (!SECTION_KEY.test(String(c.section || '')) || !info.sections.includes(c.section)) refuse('That part of the page doesn’t exist.');
      const hidden = !!c.hidden;
      if (hidden) {
        const why = hideSectionGuard(model, c.section, info);
        if (why) refuse(why);
        const shown = info.sections.filter((s) => s !== c.section && !(out.models[model]?.sections?.[s]?.hidden));
        if (!shown.length) refuse('A page needs at least one part showing.');
      }
      const m = modelEntry(out, model);
      m.sections = m.sections || {};
      m.sections[c.section] = { ...(m.sections[c.section] || {}), hidden };
      if (!hidden) delete m.sections[c.section].hidden;
      const label = info.sectionLabels?.[c.section] || c.section;
      return { layer: out, summary: `${hidden ? 'Hid' : 'Showed'} “${label}” on ${w.many}` };
    }
    case 'section-order': {
      const order = Array.isArray(c.order) ? c.order.map(String) : refuse('Nothing to reorder.');
      if (order.some((k) => !info.sections.includes(k)) || new Set(order).size !== order.length) refuse('That order doesn’t match the page.');
      const full = [...order, ...info.sections.filter((k) => !order.includes(k))];
      modelEntry(out, model).sectionOrder = full;
      return { layer: out, summary: `Moved the parts of ${w.one} pages around` };
    }
    case 'detail-add': {
      if (!info.customAllowed) refuse(`You can’t add details to ${w.many}.`);
      const type = DETAIL_TYPE[c.type] || refuse('Choose what kind of detail it is.');
      const label = cleanLabel(c.label) || refuse('Give the detail a name of up to 60 letters.');
      let key = codeName(label) || refuse('Give the detail a name with some letters in it.');
      const m = modelEntry(out, model);
      const existing = m.custom || [];
      if (existing.some((x) => x.label.toLowerCase() === label.toLowerCase()) || Object.values(info.fields).some((d) => String(d.label).toLowerCase() === label.toLowerCase())) {
        refuse(`${w.many} already have a detail called “${label}”.`);
      }
      for (let i = 2; existing.some((x) => x.key === key); i++) key = `${codeName(label)}${i}`;
      const entry = { key, label, type: type.type };
      if (type.type === 'choice') {
        const choices = [...new Set((Array.isArray(c.choices) ? c.choices : String(c.choices || '').split(/[\n,]/))
          .map((x) => cleanLabel(x, 60)).filter(Boolean))].slice(0, 30);
        if (choices.length < 2) refuse('A list needs at least two choices.');
        entry.choices = choices;
      }
      if (c.section) {
        if (!info.sections.includes(c.section)) refuse('That part of the page doesn’t exist.');
        if ((info.editorSections || []).includes(c.section)) refuse('That part of the page has a form of its own, so a detail can’t be added to it. Add it to another part.');
        entry.section = c.section;
      }
      m.custom = [...existing, entry];
      return { layer: out, summary: `Added “${label}” to ${w.many}`, key: `${CUSTOM_PATH}.${key}` };
    }
    case 'detail-choices': {
      const f = field(c.field);
      if (!f.custom || f.custom.type !== 'choice') refuse('Only a detail you added as a list has choices.');
      const choices = [...new Set((Array.isArray(c.choices) ? c.choices : String(c.choices || '').split(/[\n,]/))
        .map((x) => cleanLabel(x, 60)).filter(Boolean))].slice(0, 30);
      if (choices.length < 2) refuse('A list needs at least two choices.');
      // Removing a choice would leave records holding a value nobody can pick.
      const dropped = (f.custom.choices || []).filter((x) => !choices.includes(x));
      if (dropped.length) refuse(`Choices can be added, not taken away: “${dropped[0]}” may already be in use.`);
      const m = modelEntry(out, model);
      m.custom = m.custom.map((x) => (x.key === f.custom.key ? { ...x, choices } : x));
      return { layer: out, summary: `Changed the choices for “${f.label}” on ${w.many}` };
    }
    case 'path': {
      const word = c.words === '' ? '' : pathWord(c.words);
      if (word === null || (c.words !== '' && !/^[a-z][a-z0-9-]{1,39}$/.test(word))) refuse('Use a word or two, starting with a letter.');
      if (word) {
        if (RESERVED_PATHS.has(word)) refuse(`“${word}” is already used by the app.`);
        const taken = info.pathTaken?.(word);
        if (taken) refuse(taken);
      }
      const m = modelEntry(out, model);
      if (word) m.path = word; else delete m.path;
      return { layer: out, summary: word ? `${w.one} pages now live at /${word}` : `${w.one} pages back at their usual address` };
    }
    case 'nav-label': {
      if (!NAV.test(String(c.slug || ''))) refuse('That menu item doesn’t exist.');
      const label = c.label === '' ? '' : cleanLabel(c.label, 30);
      if (label === null) refuse('A menu name can be up to 30 letters.');
      if (label) out.nav[c.slug] = label; else delete out.nav[c.slug];
      return { layer: out, summary: label ? `Renamed a menu item to “${label}”` : 'Put back a menu item’s name' };
    }
    case 'reminder-save': {
      const r = isPlain(c.reminder) ? c.reminder : refuse('Fill in the reminder.');
      const minfo = describe(r.model);
      if (!REMINDER_THINGS[r.model] || !minfo?.known) refuse('Choose what to watch.');
      const gap = minfo.gaps?.[r.missing] || refuse('Choose what’s missing.');
      if (!REMINDER_DAY[r.day]) refuse('Choose how often.');
      if (!minfo.who?.[r.who]) refuse('Choose who to remind.');
      const entry = { id: r.id || newId(out.reminders), model: r.model, missing: r.missing, who: r.who, day: r.day, on: r.on !== false };
      if (r.id && !out.reminders.some((x) => x.id === r.id) && !c.packIds?.includes(r.id)) refuse('That reminder no longer exists.');
      out.reminders = out.reminders.filter((x) => x.id !== entry.id).concat(entry);
      return { layer: out, summary: `${r.id ? 'Changed' : 'Added'} a reminder: ${reminderSentence(entry, minfo)}`, id: entry.id };
    }
    case 'reminder-remove': {
      if (!out.reminders.some((x) => x.id === c.id)) {
        if (!c.packIds?.includes(c.id)) refuse('That reminder no longer exists.');
        // A starter pack's reminder is switched off, not removed: the pack would bring it back.
        out.reminders.push({ id: c.id, on: false });
        return { layer: out, summary: 'Switched off a reminder' };
      }
      out.reminders = out.reminders.filter((x) => x.id !== c.id);
      return { layer: out, summary: 'Removed a reminder' };
    }
    default:
      return refuse('That isn’t a change Customise mode can make.');
  }
}

/** "When a site has no site manager, remind Office Manager every Monday." */
export function reminderSentence(r, info) {
  const one = (info?.label?.one || r.model || 'record').toLowerCase();
  const gap = info?.gaps?.[r.missing]?.label || r.missing;
  const who = info?.who?.[r.who] || r.who;
  const day = REMINDER_DAY[r.day]?.words || r.day;
  const a = /^[aeiou]/.test(one) ? 'an' : 'a';
  return `When ${a} ${one} has no ${String(gap).toLowerCase()}, remind ${who} ${day}.`;
}

/**
 * Check a whole merged layer against the guardrails (a stored version could
 * predate a new guardrail). Returns the problems, each { model, what, why };
 * the overlay leaves those parts showing whatever the layer says.
 */
export function guardProblems(layer, describe) {
  const problems = [];
  for (const [model, m] of Object.entries(normaliseLayer(layer).models)) {
    const info = describe(model);
    if (!info?.known) continue;
    for (const [k, v] of Object.entries(m.fields || {})) {
      if (v?.hidden) { const why = hideFieldGuard(model, k, info); if (why) problems.push({ model, what: `field:${k}`, why }); }
    }
    for (const [k, v] of Object.entries(m.sections || {})) {
      if (v?.hidden) { const why = hideSectionGuard(model, k, info); if (why) problems.push({ model, what: `section:${k}`, why }); }
    }
  }
  return problems;
}

/** The record's custom detail fields, as field-model entries (pure). */
export function customFieldEntries(modelLayer) {
  const out = {};
  for (const c of modelLayer?.custom || []) {
    const t = DETAIL_TYPE[c.type];
    if (!t || !c.key) continue;
    const key = `${CUSTOM_PATH}.${c.key}`;
    out[key] = {
      key,
      type: t.schemaType,
      isSubdoc: false,
      isMap: false,
      required: false,
      options: t.type === 'choice' ? [...(c.choices || [])] : undefined,
      formatHint: null,
      default: undefined,
      label: c.label,
      system: false,
      readOnly: false,
      hidden: !!c.hidden,
      ref: t.ref || null,
      isArray: false,
      refDenyCreate: true,
      kind: t.kind,
      display: t.display,
      custom: true,
      customType: t.type,
      section: c.section || null,
    };
  }
  return out;
}

/**
 * Lay a model's merged layer over its code config: a new config object (the
 * code config is not touched). Guarded parts stay as the code has them.
 */
export function overlayConfig(code, modelLayer, model, info = null) {
  if (!modelLayer || !Object.keys(modelLayer).length) return code;
  const cfg = { ...code };
  if (modelLayer.one) { cfg.title = modelLayer.one; cfg.thingOne = modelLayer.one; }
  if (modelLayer.many) cfg.thingMany = modelLayer.many;

  const labels = { ...(code.labelOverrides || {}) };
  const hide = new Set(code.hideFields || []);
  const hiddenByCompany = [];
  for (const [k, v] of Object.entries(modelLayer.fields || {})) {
    if (v?.label) labels[k] = v.label;
    if (v?.hidden && !hideFieldGuard(model, k, info)) { hide.add(k); hiddenByCompany.push(k); }
  }
  cfg.labelOverrides = labels;
  cfg.hideFields = [...hide];
  cfg.companyHidden = hiddenByCompany;
  cfg.customFields = customFieldEntries(modelLayer);
  // Blanking one of the company's own details clears it.
  const customKeys = Object.keys(cfg.customFields);
  if (customKeys.length) {
    cfg.clearWhenBlank = { ...(code.clearWhenBlank || {}) };
    for (const k of customKeys) cfg.clearWhenBlank[k] = cfg.customFields[k].customType === 'yesno' ? false : null;
  }
  // A custom detail is placed in its section (or the first one).
  const customBySection = {};
  for (const [key, d] of Object.entries(cfg.customFields)) {
    if (d.hidden) continue;
    (customBySection[d.section || ''] = customBySection[d.section || ''] || []).push(key);
  }

  const secLayer = modelLayer.sections || {};
  if (Array.isArray(code.sections) && code.sections.length) {
    let list = code.sections.map((s) => {
      const v = secLayer[s.key] || {};
      const next = { ...s };
      if (v.label) next.label = v.label;
      if (customBySection[s.key]?.length && !s.editor) next.fields = [...(s.fields || []), ...customBySection[s.key]];
      if (v.hidden && !hideSectionGuard(model, s.key, info)) next.companyHidden = true;
      return next;
    });
    const loose = customBySection[''] || [];
    if (loose.length) {
      const first = list.find((s) => !s.editor && !s.companyHidden);
      if (first) first.fields = [...(first.fields || []), ...loose];
    }
    if (Array.isArray(modelLayer.sectionOrder)) {
      cfg.companySectionOrder = modelLayer.sectionOrder;
      const pos = new Map(modelLayer.sectionOrder.map((k, i) => [k, i]));
      list = list
        .map((s, i) => ({ s, i }))
        .sort((a, b) => (pos.get(a.s.key) ?? 1000 + a.i) - (pos.get(b.s.key) ?? 1000 + b.i))
        .map((x) => x.s);
    }
    cfg.sections = list;
    // A hidden part takes its details off the full form too.
    for (const s of list) {
      if (!s.companyHidden || s.editor) continue;
      for (const f of s.fields || []) {
        hide.add(f);
      }
    }
    cfg.hideFields = [...hide];
  } else {
    // One implied section: it can be renamed.
    if (secLayer.details?.label) cfg.impliedSectionLabel = secLayer.details.label;
  }
  if (cfg.fieldOrder && Object.keys(cfg.customFields).length) {
    cfg.fieldOrder = [...cfg.fieldOrder, ...Object.keys(cfg.customFields)];
  }
  return cfg;
}

/** Turn a submitted custom value into what is stored (pure). '' clears it. */
export function castCustom(type, value) {
  if (value === undefined) return undefined;
  if (Array.isArray(value)) value = value[value.length - 1];
  if (value === null || value === '') return null;
  switch (type) {
    case 'date': { const d = new Date(value); return Number.isNaN(d.getTime()) ? null : d; }
    case 'number': { const n = Number(String(value).replace(/,/g, '')); return Number.isFinite(n) ? n : null; }
    case 'yesno': return value === true || ['true', 'on', 'yes', '1'].includes(String(value).toLowerCase());
    case 'person': return /^[0-9a-f]{24}$/i.test(String(value)) ? String(value) : null;
    default: return String(value).slice(0, 2000);
  }
}

/**
 * Cast the company's own details in a body to what is stored (pure). Takes
 * either form: a nested `customDetails` object or flat `customDetails.x`
 * keys. With `flat` (an update) each detail comes back as its own dot path,
 * so saving one never wipes the others; otherwise (a create) as one object.
 *
 * @param {object} data   the cleaned body (changed in place and returned)
 * @param {object} types  { 'customDetails.gateCode': 'text', … }
 */
export function castCustomValues(data, types, { flat = true } = {}) {
  if (!data || typeof data !== 'object') return data;
  const values = {};
  if (isPlain(data[CUSTOM_PATH])) {
    for (const [k, v] of Object.entries(data[CUSTOM_PATH])) values[`${CUSTOM_PATH}.${k}`] = v;
    delete data[CUSTOM_PATH];
  }
  for (const k of Object.keys(data)) {
    if (k.startsWith(`${CUSTOM_PATH}.`)) { values[k] = data[k]; delete data[k]; }
  }
  const nested = {};
  for (const [k, v] of Object.entries(values)) {
    const type = types?.[k];
    if (!type) continue; // not one of this model's details: dropped
    const cast = castCustom(type, v);
    if (cast === undefined) continue;
    if (flat) data[k] = cast;
    else nested[k.slice(CUSTOM_PATH.length + 1)] = cast;
  }
  if (!flat && Object.keys(nested).length) data[CUSTOM_PATH] = nested;
  return data;
}

export default {
  castCustomValues,
  ChangeError, emptyLayer, normaliseLayer, mergeLayers, applyChange, reminderSentence, guardProblems,
  customFieldEntries, overlayConfig, castCustom, hideFieldGuard, hideSectionGuard,
};
