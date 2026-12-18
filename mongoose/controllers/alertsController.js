import path from 'path';
import mdb from '../services/mongooseDatabaseService.js';
import logger from '../../services/loggerService.js';
import encryption from '../../services/encryptionService.js';
import alertService from '../../services/alertService.js';
import { ALERT_TYPES, SEVERITIES } from '../config/alertTypesConfig.js';
import { settingsPageHref } from '../config/listControllerConfig.js';

/**
 * Settings → System → Alerts (/settings/system/alerts, served from
 * /admin/alerts). Admin only (System at manage; see alertRoutes.js).
 *
 *   index     destinations, and per alert type: on/off and where it goes
 *   form      add / edit a destination (URL and signing secret write-only)
 *   history   recent alerts
 *
 * Webhook URLs are credentials: stored encrypted, never rendered back, never
 * logged. Editing with the box left empty keeps the stored one.
 */

const KINDS = ['discord', 'email', 'sms', 'webhook'];
const KIND_LABELS = { discord: 'Discord channel', email: 'Email inbox', sms: 'Text message', webhook: 'Webhook' };
const DISCORD_RE = /^https:\/\/(?:discord\.com|discordapp\.com|ptb\.discord\.com|canary\.discord\.com)\/api\/webhooks\/\d+\/[\w-]+$/;
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const PHONE_RE = /^\+[1-9]\d{7,14}$/;
const ENCRYPTED_KINDS = new Set(['discord', 'webhook']);

const VIEW = (name) => path.join('tailwindcss', 'admin', 'alerts', name);
const home = () => settingsPageHref('/admin/alerts');

const str = (v) => (Array.isArray(v) ? String(v[0] ?? '') : String(v ?? '')).trim();
const list = (v) => (v == null ? [] : (Array.isArray(v) ? v : [v])).map(String).filter(Boolean);

function isHttpsUrl(v) {
  try { return new URL(v).protocol === 'https:'; } catch { return false; }
}

/**
 * Check a destination form. `existing` is the stored destination when
 * editing: a blank target (or secret) then means "keep it", unless the kind
 * changed. Returns { errors: string[], clean }.
 */
function validateDestination(input = {}, existing = null) {
  const clean = {
    name: str(input.name).slice(0, 80),
    kind: str(input.kind),
    target: str(input.target),
    secret: str(input.secret),
    minSeverity: SEVERITIES.includes(str(input.minSeverity)) ? str(input.minSeverity) : 'warning',
    digest: str(input.digest) === 'daily' ? 'daily' : 'off',
    enabled: input.enabled === 'on' || input.enabled === true || input.enabled === 'true',
  };
  const errors = [];
  if (!clean.name) errors.push('Give the destination a name.');
  if (!KINDS.includes(clean.kind)) errors.push('Choose what kind of destination it is.');
  const keep = existing && existing.kind === clean.kind && !clean.target;
  if (!keep) {
    if (clean.kind === 'discord' && !DISCORD_RE.test(clean.target)) {
      errors.push('That is not a Discord webhook address. Copy it from the channel’s Integrations → Webhooks.');
    } else if (clean.kind === 'webhook' && !isHttpsUrl(clean.target)) {
      errors.push('A webhook address must start with https://.');
    } else if (clean.kind === 'email' && !EMAIL_RE.test(clean.target)) {
      errors.push('That is not an email address.');
    } else if (clean.kind === 'sms' && !PHONE_RE.test(clean.target)) {
      errors.push('Write the phone number in international form, e.g. +447700900123.');
    }
  }
  if (clean.secret && clean.kind !== 'webhook') clean.secret = '';
  return { errors, clean, keepTarget: Boolean(keep) };
}

/** What the page may show of a destination's target. */
function shownTarget(d) {
  return ENCRYPTED_KINDS.has(d.kind) ? 'saved' : d.target;
}

function formView(res, { form, editing, errors = [] }) {
  // Never echo a URL or secret back into the page.
  const safe = { ...form, target: ENCRYPTED_KINDS.has(form.kind) ? '' : (form.target || ''), secret: '' };
  res.render(VIEW('destinationForm'), {
    title: editing ? 'Edit alert destination' : 'Add an alert destination',
    form: safe, editing, errors, kinds: KINDS, kindLabels: KIND_LABELS, severities: SEVERITIES,
  });
}

/** GET /admin/alerts */
async function getIndex(req, res, next) {
  try {
    const [destinations, routes, types] = await Promise.all([
      mdb.INTERNAL.alertDestination.find({}).sort({ name: 1 }).lean(),
      mdb.INTERNAL.alertRoute.find({}).lean(),
      mdb.INTERNAL.emailType.find({ key: { $in: ALERT_TYPES.map((t) => t.key) } }).lean(),
    ]);
    const routeBy = new Map(routes.map((r) => [r.typeKey, r]));
    const typeBy = new Map(types.map((t) => [t.key, t]));
    const rules = ALERT_TYPES.filter((t) => t.key !== 'alert-test').map((t) => {
      const route = routeBy.get(t.key);
      return {
        ...t,
        enabled: typeBy.get(t.key)?.enabled !== false,
        useDefaults: !route || route.useDefaults !== false,
        destinationIds: route?.destinationIds || [],
      };
    });
    res.render(VIEW('index'), {
      title: 'Alerts',
      destinations: destinations.map((d) => ({ ...d, target: undefined, secret: undefined, shown: shownTarget(d) })),
      rules, kindLabels: KIND_LABELS,
    });
  } catch (err) { next(err); }
}

/** GET /admin/alerts/destinations/new */
function getNew(req, res) {
  formView(res, { form: { kind: 'discord', minSeverity: 'warning', digest: 'off', enabled: true }, editing: false });
}

/** GET /admin/alerts/destinations/:uuid/edit */
async function getEdit(req, res, next) {
  try {
    const dest = await mdb.INTERNAL.alertDestination.findOne({ uuid: req.params.uuid }).lean();
    if (!dest) { req.flash('error', 'That destination no longer exists.'); return res.redirect(home()); }
    formView(res, { form: { ...dest, hasSecret: Boolean(dest.secret) }, editing: true });
  } catch (err) { next(err); }
}

/** POST /admin/alerts/destinations */
async function postCreate(req, res, next) {
  try {
    const { errors, clean } = validateDestination(req.body);
    if (errors.length) return formView(res, { form: clean, editing: false, errors });
    await mdb.INTERNAL.alertDestination.create({
      ...clean,
      target: ENCRYPTED_KINDS.has(clean.kind) ? encryption.encrypt(clean.target) : clean.target,
      secret: clean.secret ? encryption.encrypt(clean.secret) : null,
    });
    logger.info(`[alerts] destination "${clean.name}" (${clean.kind}) added by ${req.user?.username || '-'}`);
    req.flash('success', `Added "${clean.name}". Send it a test to check it works.`);
    res.redirect(home());
  } catch (err) { next(err); }
}

/** POST /admin/alerts/destinations/:uuid */
async function postUpdate(req, res, next) {
  try {
    const Dest = mdb.INTERNAL.alertDestination;
    const existing = await Dest.findOne({ uuid: req.params.uuid }).lean();
    if (!existing) { req.flash('error', 'That destination no longer exists.'); return res.redirect(home()); }
    const { errors, clean, keepTarget } = validateDestination(req.body, existing);
    if (errors.length) return formView(res, { form: { ...clean, uuid: existing.uuid, hasSecret: Boolean(existing.secret) }, editing: true, errors });
    const set = { name: clean.name, kind: clean.kind, minSeverity: clean.minSeverity, digest: clean.digest, enabled: clean.enabled };
    if (!keepTarget) set.target = ENCRYPTED_KINDS.has(clean.kind) ? encryption.encrypt(clean.target) : clean.target;
    if (clean.secret) set.secret = encryption.encrypt(clean.secret);
    else if (clean.kind !== 'webhook' || req.body.clearSecret === 'on') set.secret = null;
    await Dest.updateOne({ uuid: existing.uuid }, { $set: set });
    req.flash('success', `Saved "${clean.name}".`);
    res.redirect(home());
  } catch (err) { next(err); }
}

/** POST /admin/alerts/destinations/:uuid/delete */
async function postDelete(req, res, next) {
  try {
    const uuid = req.params.uuid;
    const dest = await mdb.INTERNAL.alertDestination.findOne({ uuid }).lean();
    if (dest) {
      await mdb.INTERNAL.alertDestination.deleteOne({ uuid });
      await mdb.INTERNAL.alertRoute.updateMany({ destinationIds: uuid }, { $pull: { destinationIds: uuid } });
      req.flash('success', `Removed "${dest.name}".`);
    }
    res.redirect(home());
  } catch (err) { next(err); }
}

/** POST /admin/alerts/destinations/:uuid/test */
async function postTest(req, res, next) {
  try {
    const r = await alertService.sendTest(req.params.uuid);
    if (r.ok) req.flash('success', 'Test sent. Check it arrived.');
    else req.flash('error', `The test failed: ${r.error}`);
    res.redirect(home());
  } catch (err) { next(err); }
}

/** POST /admin/alerts/rules — per type: enabled:<key>, mode:<key>, dest:<key>[] */
async function postRules(req, res, next) {
  try {
    const body = req.body || {};
    for (const t of ALERT_TYPES) {
      if (t.key === 'alert-test') continue;
      const enabled = body[`enabled:${t.key}`] === 'on';
      const chosen = str(body[`mode:${t.key}`]) === 'chosen';
      await mdb.INTERNAL.emailType.updateOne({ key: t.key }, { $set: { enabled } });
      await mdb.INTERNAL.alertRoute.findOneAndUpdate(
        { typeKey: t.key },
        { $set: { useDefaults: !chosen, destinationIds: chosen ? list(body[`dest:${t.key}`]) : [] } },
        { upsert: true },
      );
    }
    req.flash('success', 'Alert rules saved.');
    res.redirect(home());
  } catch (err) { next(err); }
}

/** GET /admin/alerts/history?type=&severity= */
async function getHistory(req, res, next) {
  try {
    const type = ALERT_TYPES.some((t) => t.key === req.query.type) ? req.query.type : '';
    const severity = SEVERITIES.includes(req.query.severity) ? req.query.severity : '';
    const q = {};
    if (type) q.typeKey = type;
    if (severity) q.severity = severity;
    const alerts = await mdb.INTERNAL.alert.find(q).sort({ createdAt: -1 }).limit(200).lean();
    const labels = new Map(ALERT_TYPES.map((t) => [t.key, t.label.replace(/^Alert: /, '')]));
    res.render(VIEW('history'), {
      title: 'Alert history',
      alerts: alerts.map((a) => ({ ...a, label: labels.get(a.typeKey) || a.typeKey })),
      types: ALERT_TYPES.map((t) => ({ key: t.key, label: labels.get(t.key) })),
      severities: SEVERITIES, filterType: type, filterSeverity: severity,
    });
  } catch (err) { next(err); }
}

export default { getIndex, getNew, getEdit, postCreate, postUpdate, postDelete, postTest, postRules, getHistory, validateDestination };
