/**
 * appConfigController — the settings UI, generated from configRegistry.
 *
 * Every page here is rendered from the registry rather than from a hand-written
 * list, which is the point: the four `*_KEYS` arrays this replaces covered 24 of
 * the 122 environment variables the code reads, and nothing ever reconciled the
 * two.
 *
 * The migration story the UI has to tell, per key:
 *   store   — this deployment owns the value; editing it here works, and the
 *             compose.env line (if any) is now dead weight
 *   env     — compose.env supplies it; "Adopt" copies it into the store without
 *             changing the effective value, after which the line can go
 *   default — nothing sets it; saving here sets it for the first time
 */

import path from 'path';
import configService from '../../services/configService.js';
import configStore from '../../services/configStoreService.js';
import registry from '../../services/configRegistry.js';
import mdb from '../services/mongooseDatabaseService.js';
import logger from '../../services/loggerService.js';
import moduleService from '../../services/moduleService.js';
import { configGroupHref } from '../config/settingsAreasConfig.js';

const MASK = '••••••••';

/**
 * Caches that hold a copy of a setting and would otherwise keep serving the old
 * one. Saving a value the running process ignores is the same failure as the
 * `restart: true` keys, only quieter — there is no badge to warn you.
 */
async function runAfterSave(group) {
  if (!group.afterSave) return;
  try {
    if (group.afterSave === 'sms') {
      const smsService = (await import('../../services/smsService.js')).default;
      smsService.resetClient?.();
    } else if (group.afterSave === 'paperless') {
      const paperlessClient = (await import('../services/paperless/paperlessClient.js')).default;
      paperlessClient.invalidateCfCache?.();
      const mailRules = (await import('../services/paperless/mailRuleService.js')).default;
      mailRules.invalidateMailRulesCache();
    } else if (group.afterSave === 'mail') {
      const emailService = (await import('../../services/emailService.js')).default;
      emailService.resetTransporter?.();
    } else if (group.afterSave === 'onedrive') {
      const oneDrive = (await import('../../services/oneDriveFolderService.js')).default;
      oneDrive.resetToken();
    }
  } catch (err) {
    logger.warn(`[appConfig] after-save hook for ${group.id} failed: ${err.message}`);
  }
}

/**
 * The OneDrive folder names before a save or revert, so the folders already in
 * OneDrive can be renamed to follow (null for any other group).
 */
async function oneDriveNamesBefore(group) {
  if (group.afterSave !== 'onedrive') return null;
  const oneDrive = (await import('../../services/oneDriveFolderService.js')).default;
  return oneDrive.settings();
}

/** Rename the OneDrive folders to the saved names, and say what happened. */
async function renameOneDriveFolders(req, before) {
  if (!before) return;
  try {
    const oneDrive = (await import('../../services/oneDriveFolderService.js')).default;
    const r = await oneDrive.renameForSettings(before);
    if (!r || r.skipped) return;
    if (r.renamed.length) {
      const shown = r.renamed.slice(0, 5).map((x) => `"${x.from}" → "${x.to.split('/').pop()}"`).join(', ');
      const more = r.renamed.length > 5 ? ` and ${r.renamed.length - 5} more` : '';
      req.flash('success', `Renamed ${r.renamed.length} OneDrive folder${r.renamed.length !== 1 ? 's' : ''} to the new names: ${shown}${more}. Everything inside moved with them.`);
    }
    for (const why of r.kept) req.flash('warning', why);
  } catch (err) {
    logger.warn(`[appConfig] renaming OneDrive folders failed: ${err.message}`);
    req.flash('error', `The settings were saved, but the OneDrive folders weren't renamed: ${err.message}. To try again, put the old name back, save, then save the new name.`);
  }
}

// MODULE_<ID> → the module id, for "currently off (starter pack)".
const MODULE_BY_KEY = new Map(moduleService.MODULES.map((m) => [moduleService.configKey(m.id), m.id]));

function describeKey(entry) {
  const source = configService.sourceOf(entry.key);
  const raw = configService.get(entry.key, '');
  const packModule = MODULE_BY_KEY.get(entry.key);
  if (packModule && (raw === '' || raw === undefined)) {
    const pack = moduleService.packSwitch(packModule);
    if (pack !== null) return { ...describeKeyPlain(entry, source, raw), display: `${pack ? 'on' : 'off'}, from your starter pack` };
  }
  return describeKeyPlain(entry, source, raw);
}

function describeKeyPlain(entry, source, raw) {
  const isSecret = registry.isSecret(entry.key);
  return {
    ...entry,
    source,
    isSet: raw !== undefined && raw !== '',
    // A secret is never sent to the browser, not even to the admin who set it.
    display: raw === '' || raw === undefined ? '' : isSecret ? MASK : String(raw),
    stored: configStore.has(entry.key),
    // True when compose.env also sets it and the store has taken over: the env
    // line no longer does anything.
    shadowsEnv: configStore.has(entry.key) && Boolean(configService.startupEnvValue(entry.key)),
    adoptable: !registry.isLocked(entry.key) && !configStore.has(entry.key) && Boolean(configService.startupEnvValue(entry.key)),
  };
}

function groupView(group) {
  const fields = group.keys.map(describeKey);
  return {
    ...group,
    fields,
    counts: {
      store: fields.filter((f) => f.source === 'store').length,
      env: fields.filter((f) => f.source === 'env').length,
      unset: fields.filter((f) => !f.isSet).length,
      adoptable: fields.filter((f) => f.adoptable).length,
    },
  };
}

/** Hub: every group, plus how far the compose.env migration has got. */
export const getHub = (req, res, next) => {
  try {
    const groups = registry.GROUPS.map(groupView);
    const bootstrap = registry.BOOTSTRAP_KEYS.map((key) => ({
      key,
      isSet: Boolean(configService.get(key, '')),
      display: /PASS|SECRET|KEY|URI/.test(key)
        ? (configService.get(key, '') ? MASK : '—')
        : (configService.get(key, '') || '—'),
    }));
    res.render(path.join('tailwindcss', 'admin', 'configHub'), {
      title: 'Every stored setting',
      groupHref: configGroupHref,
      groups,
      bootstrap,
      pending: configStore.pendingEnvKeys(),
      shadowed: configStore.shadowedEnvKeys(),
    });
  } catch (err) {
    logger.error(`[appConfig] hub error: ${err.message}`);
    next(err);
  }
};

/** A valid single email address. Deliberately plain: one @, a dot in the domain, no spaces. */
export const EMAIL_RE = /^[^\s@,;<>]+@[^\s@,;<>]+\.[^\s@,;<>]+$/;
export const OTHER_EMAIL = '__other__';

/** Every user with an email, for the 'email' setting dropdowns. */
async function userEmailOptions() {
  const User = mdb.INTERNAL?.user;
  if (!User) return [];
  const users = await User.find({ email: { $nin: [null, ''] } }).select('username email').sort({ username: 1 }).lean();
  const seen = new Set();
  return users
    .filter((u) => EMAIL_RE.test(String(u.email).trim()) && !seen.has(String(u.email).trim().toLowerCase()) && seen.add(String(u.email).trim().toLowerCase()))
    .map((u) => ({ value: String(u.email).trim(), label: u.username ? `${u.username} (${String(u.email).trim()})` : String(u.email).trim() }));
}

export const getGroup = async (req, res, next) => {
  try {
    const group = registry.findGroup(req.params.group);
    if (!group) return res.status(404).render(path.join('tailwindcss', 'error'), { title: '404 - Not Found', error: { title: '404 - Not Found', message: 'No such settings group.' } });
    const needsUsers = group.keys.some((k) => k.type === 'email');
    // The Paperless page also checks the mail rules hcs-app relies on
    const mailRules = group.id === 'paperless'
      ? await (await import('../services/paperless/mailRuleService.js')).default.getOverview().catch(() => null)
      : null;
    // The Document notifications page also edits the notices' wording
    const wording = group.id === 'document-notifications'
      ? await (await import('./documentWordingController.js')).wordingView().catch(() => null)
      : null;
    // A refused save flashes each problem keyed by its input id (field-<KEY>)
    const flashed = typeof req.flash === 'function' ? req.flash('configFieldErrors') : null;
    const fieldErrors = Array.isArray(flashed) && flashed[0] && typeof flashed[0] === 'object' ? flashed[0] : {};
    res.render(path.join('tailwindcss', 'admin', 'configGroup'), {
      title: group.label,
      group: groupView(group),
      fieldErrors,
      userEmails: needsUsers ? await userEmailOptions().catch(() => []) : [],
      mailRules,
      wording,
    });
  } catch (err) {
    logger.error(`[appConfig] group error: ${err.message}`);
    next(err);
  }
};

export const postGroup = async (req, res, next) => {
  try {
    const group = registry.findGroup(req.params.group);
    if (!group) return res.status(404).render(path.join('tailwindcss', 'error'), { title: '404 - Not Found', error: { title: '404 - Not Found', message: 'No such settings group.' } });

    const namesBefore = await oneDriveNamesBefore(group);
    let saved = 0;
    let restartNeeded = false;
    const fieldErrors = {};
    for (const entry of group.keys) {
      if (registry.isLocked(entry.key)) continue; // its own page checks it before saving
      const raw = req.body[entry.key];
      if (raw === undefined) continue;
      let value = String(raw).trim();
      // "Other…" carries the typed address in a second field
      if (entry.type === 'email' && value === OTHER_EMAIL) {
        value = String(req.body[`${entry.key}__other`] ?? '').trim();
        if (!value) {
          const msg = `${entry.label}: "Other" was chosen but no address was typed, so it wasn't saved. Type the address in the box under it, or pick a person from the list.`;
          req.flash('error', msg);
          fieldErrors[`field-${entry.key}-other`] = msg;
          continue;
        }
      }
      // Blank means "leave as it is". Clearing a value is `Revert`, which is a
      // separate, explicit action — otherwise every save of a form with a
      // masked secret field would wipe the secret.
      if (value === '') continue;
      if (registry.isSecret(entry.key) && value === MASK) continue;
      // A box drawn with its saved value (the document notice wording) comes
      // back on every Save: unchanged, it is not a change
      if (configStore.has(entry.key) && value === String(configService.get(entry.key, '') ?? '').trim()) continue;
      if (entry.type === 'email' && !EMAIL_RE.test(value)) {
        const msg = `${entry.label}: "${value}" isn't a valid email address, so it wasn't saved. Enter one address, like accounts@example.com.`;
        req.flash('error', msg);
        fieldErrors[req.body[entry.key] === OTHER_EMAIL ? `field-${entry.key}-other` : `field-${entry.key}`] = msg;
        continue;
      }
      if (entry.type === 'select' && !(entry.options || []).some((o) => o.value === value)) {
        const msg = `${entry.label}: "${value}" isn't one of the choices, so it wasn't saved. Pick one from the list.`;
        req.flash('error', msg);
        fieldErrors[`field-${entry.key}`] = msg;
        continue;
      }
      await configStore.set(entry.key, value, req.session?.user?.username || null);
      saved++;
      if (entry.restart) restartNeeded = true;
    }

    if (saved) {
      await runAfterSave(group);
      logger.info(`[appConfig] ${group.id}: ${saved} setting(s) saved by ${req.session?.user?.username || 'unknown'}`);
      req.flash('success', `Saved ${saved} setting${saved !== 1 ? 's' : ''}.`);
      if (restartNeeded) {
        req.flash('warning', 'One or more of those are read at startup — restart the container for them to take effect.');
      }
      await renameOneDriveFolders(req, namesBefore);
    } else if (!Object.keys(fieldErrors).length) {
      req.flash('info', 'No changes — every field was left blank.');
    }
    if (Object.keys(fieldErrors).length) req.flash('configFieldErrors', fieldErrors);
    res.redirect(`/admin/config/${group.id}`);
  } catch (err) {
    logger.error(`[appConfig] save error: ${err.message}`);
    req.flash('error', `Could not save: ${err.message}. Check the values and try again in a minute.`);
    res.redirect(`/admin/config/${req.params.group}`);
  }
};

/**
 * Adopt: copy what the environment currently supplies into the store, without
 * changing the effective value. This is the first half of retiring a
 * compose.env line — after it, the line can be deleted at the next deploy and
 * nothing changes.
 */
export const postAdopt = async (req, res, next) => {
  try {
    const group = registry.findGroup(req.params.group);
    if (!group) return res.status(404).render(path.join('tailwindcss', 'error'), { title: '404 - Not Found', error: { title: '404 - Not Found', message: 'No such settings group.' } });
    const only = (req.body.key ? [req.body.key] : group.keys.map((k) => k.key)).filter((k) => !registry.isLocked(k));
    const adopted = await configStore.adoptFromEnv(only, req.session?.user?.username || null);
    req.flash(
      adopted ? 'success' : 'info',
      adopted
        ? `Adopted ${adopted} setting${adopted !== 1 ? 's' : ''} from the environment. The value has not changed — the compose.env line can now be removed.`
        : 'Nothing to adopt — those settings do not come from the environment.',
    );
    res.redirect(`/admin/config/${group.id}`);
  } catch (err) {
    logger.error(`[appConfig] adopt error: ${err.message}`);
    req.flash('error', `Could not adopt: ${err.message}`);
    res.redirect(`/admin/config/${req.params.group}`);
  }
};

/** Hand a key back to the environment (or to its built-in default). */
export const postRevert = async (req, res, next) => {
  try {
    const group = registry.findGroup(req.params.group);
    const key = req.body.key;
    // Only a key of this group, and never a locked one (reverting the licence
    // would let an older one be installed after it)
    if (!group || !registry.isManaged(key) || registry.isLocked(key) || !group.keys.some((k) => k.key === key)) {
      return res.status(404).render(path.join('tailwindcss', 'error'), { title: '404 - Not Found', error: { title: '404 - Not Found', message: 'No such settings group.' } });
    }
    const namesBefore = await oneDriveNamesBefore(group);
    await configStore.unset(key);
    const now = configService.sourceOf(key);
    logger.info(`[appConfig] ${key} reverted by ${req.session?.user?.username || 'unknown'}; now sourced from ${now}`);
    const entry = group.keys.find((k) => k.key === key);
    req.flash('success', entry.wording && now !== 'env'
      ? `${entry.label} is back to the standard wording.`
      : `${key} reverted — it now comes from ${now === 'env' ? 'compose.env' : `its ${now} value`}.`);
    await renameOneDriveFolders(req, namesBefore);
    res.redirect(`/admin/config/${group.id}`);
  } catch (err) {
    logger.error(`[appConfig] revert error: ${err.message}`);
    req.flash('error', `Could not revert: ${err.message}`);
    res.redirect(`/admin/config/${req.params.group}`);
  }
};

export default { getHub, getGroup, postGroup, postAdopt, postRevert };
