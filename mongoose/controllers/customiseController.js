/**
 * Customise mode: company owners shape the app on its real pages.
 *
 *   POST /customise/mode            switch Customise mode on or off for me
 *   GET  /customise/page/:model     what the in-page editor needs (JSON)
 *   POST /customise/preview         what a change would do, from real records (JSON)
 *   POST /customise/change          make it: a new version (JSON)
 *   POST /customise/undo            put back how it was before the last change
 *   POST /customise/restore         go back to how it was at a version
 *   GET  /settings/customise        history, names of things, Go back
 *   GET  /settings/reminders        the plain Reminders editor
 *
 * Only the company owner (admin, or the Director job role) gets any of it.
 * Every change goes through companyConfigService, which keeps the version
 * and applies the legal guardrails; nothing here writes config directly.
 */
import path from 'path';
import companyConfig, { ChangeError } from '../services/companyConfigService.js';
import { fieldModel, codeConfigFor, mergedConfigFor, onForm } from '../services/fieldModelService.js';
import { sectionsOf, modelFor } from '../services/sectionService.js';
import { DETAIL_TYPES, REMINDER_DAYS, REMINDER_THINGS, CUSTOM_PATH } from '../config/customiseConfig.js';
import { hideFieldGuard, hideSectionGuard } from '../services/companyConfigLayer.js';
import { listPathFor } from '../services/listPathService.js';
import rbac from '../config/rolePermissionsConfig.js';
import logger from '../../services/loggerService.js';

const VIEW = (name) => path.join('tailwindcss', 'settings', name);

/** May this person shape how the company works? The admin role, or a Director. */
export function canCustomise(user) {
  if (!user) return false;
  const roles = rbac.rolesOf(user);
  return roles.includes('admin') || roles.includes('director');
}

/** Guard for every Customise route. JSON callers get JSON. */
export function ensureCustomise(req, res, next) {
  if (canCustomise(req.user)) return next();
  if (wantsJson(req)) return res.status(403).json({ ok: false, error: 'Only the company owner can customise the app.' });
  return next({ statusCode: 403, name: 'ForbiddenError', message: 'Only the company owner can customise the app.' });
}

// For the site map (scripts/generate-sitemap.mjs): who this guard lets in.
ensureCustomise.__access = { roles: ['admin', 'director'] };

const wantsJson = (req) => String(req.get?.('Accept') || '').includes('application/json') || req.is?.('application/json');

/** res.locals for every page: may they customise, and is Customise mode on? */
export function customiseLocals(req, res, next) {
  const can = canCustomise(req.user);
  res.locals.canCustomise = can;
  res.locals.customiseMode = Boolean(can && req.session?.customiseMode);
  next();
}

function fail(res, err) {
  if (err instanceof ChangeError) return res.status(400).json({ ok: false, error: err.message });
  logger.error(`[customise] ${err.stack || err.message}`);
  return res.status(500).json({ ok: false, error: 'That didn’t save. Nothing was changed; please try again.' });
}

const lastChange = async () => {
  const [last] = await companyConfig.history(1);
  return last ? { number: last.number, summary: last.summary, by: last.byName, at: last.createdAt, kind: last.kind } : null;
};

// ── Mode ────────────────────────────────────────────────────────────────

export function postMode(req, res) {
  const on = ['1', 'true', 'on'].includes(String(req.body?.on ?? '').toLowerCase());
  if (req.session) req.session.customiseMode = on;
  if (wantsJson(req)) return res.json({ ok: true, on });
  const back = typeof req.body?.returnTo === 'string' && /^\/(?!\/)/.test(req.body.returnTo) ? req.body.returnTo : '/';
  return res.redirect(back);
}

// ── The in-page editor's view of one model ──────────────────────────────

/** Everything the in-page editor shows for a model (pure apart from the store). */
export function pageState(model) {
  const info = companyConfig.describe(model);
  if (!info.known) return null;
  const Model = modelFor(model);
  const code = fieldModel(Model, codeConfigFor(model));
  const config = mergedConfigFor(model);
  const merged = fieldModel(Model, config);
  const layer = companyConfig.current().merged.models?.[model] || {};
  const fields = [];
  for (const key of merged.order) {
    const d = merged.fields[key];
    if (d.system || d.isMap || d.isSubdoc || key === CUSTOM_PATH) continue;
    // Only details people could ever see: on the form, or hidden by the company.
    const companyHidden = (config.companyHidden || []).includes(key) || (d.custom && d.hidden);
    if (!onForm(d) && !companyHidden) continue;
    fields.push({
      key,
      label: d.label,
      codeLabel: d.custom ? null : code.fields[key]?.label || d.label,
      hidden: Boolean(companyHidden),
      guard: d.custom ? '' : hideFieldGuard(model, key, info),
      custom: Boolean(d.custom),
      type: d.customType || null,
      choices: d.custom && d.customType === 'choice' ? d.options : undefined,
      section: d.section || null,
    });
  }
  const codeSections = new Map(sectionsOf(Model, codeConfigFor(model)).map((s) => [s.key, s]));
  const sections = sectionsOf(Model, config).map((s) => ({
    key: s.key,
    label: s.label,
    codeLabel: codeSections.get(s.key)?.label || s.label,
    hidden: Boolean(s.hidden),
    guard: hideSectionGuard(model, s.key, info),
    editor: Boolean(s.editor),
    fields: s.fields,
  }));
  const names = companyConfig.thingNames(model);
  return {
    model,
    names,
    renamed: Boolean(layer.one || layer.many),
    path: layer.path || null,
    usualPath: (listPathFor(model) || '').replace(/^\//, ''),
    fields,
    sections,
    customAllowed: info.customAllowed,
    detailTypes: DETAIL_TYPES.map(({ type, words, example }) => ({ type, words, example })),
  };
}

export async function getPage(req, res) {
  try {
    const state = pageState(req.params.model);
    if (!state) return res.status(404).json({ ok: false, error: 'That page can’t be customised.' });
    return res.json({ ok: true, ...state, version: companyConfig.current().number, last: await lastChange() });
  } catch (err) {
    return fail(res, err);
  }
}

// ── Preview, change, undo, restore ──────────────────────────────────────

/**
 * The change a request asks for. Forms send change[...] fields (all text);
 * the editor sends JSON. A reminder form picks "thing|detail" in one list.
 */
export function changeOf(req) {
  const raw = (req.body && typeof req.body.change === 'object' ? req.body.change : req.body) || {};
  const change = { ...raw };
  if (change.reminder && typeof change.reminder === 'object') {
    const r = { ...change.reminder };
    if (typeof r.gap === 'string' && r.gap.includes('|')) {
      [r.model, r.missing] = r.gap.split('|');
      delete r.gap;
    }
    if (typeof r.on === 'string') r.on = r.on !== 'false';
    change.reminder = r;
  }
  if (typeof change.hidden === 'string') change.hidden = change.hidden === 'true';
  return change;
}

const returnToOf = (req, fallback = '/settings/customise') => (
  typeof req.body?.returnTo === 'string' && /^\/(?!\/)/.test(req.body.returnTo) ? req.body.returnTo : fallback
);

export async function postPreview(req, res, next) {
  try {
    const change = changeOf(req);
    const p = await companyConfig.preview(change);
    if (wantsJson(req)) return res.json({ ok: !p.blocked, ...p });
    // Without JavaScript: a page saying what it would do, with Save and Cancel.
    delete change.packIds;
    return res.render(VIEW('customise-confirm'), { title: 'Check before you save', preview: p, change, returnTo: returnToOf(req) });
  } catch (err) {
    if (wantsJson(req)) return fail(res, err);
    return next(err);
  }
}

export async function postChange(req, res) {
  try {
    const r = await companyConfig.apply(changeOf(req), req.user);
    logger.info(`[customise] ${req.user?.username || 'someone'}: ${r.summary} (version ${r.number})`);
    if (!wantsJson(req)) return formBack(req, res, `${String(r.summary).replace(/\.$/, '')}. You can undo it from Settings › How things work.`);
    return res.json({ ok: true, summary: r.summary, version: r.number, key: r.key, id: r.id });
  } catch (err) {
    if (!wantsJson(req) && err instanceof ChangeError) return formBack(req, res, err.message, 'error');
    return fail(res, err);
  }
}

const formBack = (req, res, message, type = 'success') => {
  req.flash?.(type, message);
  return res.redirect(returnToOf(req));
};

export async function postUndo(req, res) {
  try {
    const r = await companyConfig.undo(req.user);
    if (!wantsJson(req)) return formBack(req, res, `${String(r.summary).replace(/\.$/, '')}.`);
    return res.json({ ok: true, summary: r.summary, version: r.number });
  } catch (err) {
    if (!wantsJson(req) && err instanceof ChangeError) return formBack(req, res, err.message, 'error');
    return fail(res, err);
  }
}

export async function postRestore(req, res) {
  try {
    const r = await companyConfig.restore(req.body?.number, req.user);
    if (!wantsJson(req)) return formBack(req, res, `${String(r.summary).replace(/\.$/, '')}.`);
    return res.json({ ok: true, summary: r.summary, version: r.number });
  } catch (err) {
    if (!wantsJson(req) && err instanceof ChangeError) return formBack(req, res, err.message, 'error');
    return fail(res, err);
  }
}

// ── Settings pages ──────────────────────────────────────────────────────

/** Both pages sit in the "How things work" settings area (settingsAreasConfig): its breadcrumb. */
function howThingsWork(res, label) {
  res.locals.settingsTrail = [
    { label: 'Settings', href: '/settings' },
    { label: 'How things work', href: '/settings/how-things-work' },
  ];
  res.locals.settingsCurrent = label;
  res.locals.settingsArea = 'how-things-work';
}

export async function getSettings(req, res, next) {
  try {
    howThingsWork(res, 'Names, details and the order of things');
    const history = await companyConfig.history(100);
    const things = companyConfig.customisableModels()
      .map((m) => ({ model: m, ...companyConfig.thingNames(m), href: listPathFor(m), renamed: Boolean(companyConfig.current().merged.models?.[m]?.one) }))
      .sort((a, b) => a.many.localeCompare(b.many));
    return res.render(VIEW('customise'), {
      title: 'Customise the app',
      history,
      things,
      current: companyConfig.current().number,
    });
  } catch (err) {
    return next(err);
  }
}

/** The reminder editor's choices: what to watch, what can be missing, who, how often. */
export function reminderChoices() {
  const things = Object.keys(REMINDER_THINGS)
    .map((model) => ({ model, info: companyConfig.describe(model) }))
    .filter(({ info }) => info.known)
    .map(({ model, info }) => ({
      model,
      one: info.label.one,
      gaps: Object.entries(info.gaps).map(([key, g]) => ({ key, label: g.label })),
    }));
  const who = Object.entries(companyConfig.whoOptions()).map(([value, label]) => ({ value, label }));
  return { things, who, days: REMINDER_DAYS.map(({ value, words }) => ({ value, words })) };
}

export async function getReminders(req, res, next) {
  try {
    howThingsWork(res, 'Your own reminders');
    return res.render(VIEW('reminders'), {
      title: 'Reminders',
      reminders: companyConfig.reminders(),
      choices: reminderChoices(),
    });
  } catch (err) {
    return next(err);
  }
}

export default {
  canCustomise, ensureCustomise, customiseLocals, postMode, pageState, changeOf, getPage, postPreview, postChange,
  postUndo, postRestore, getSettings, getReminders, reminderChoices,
};
