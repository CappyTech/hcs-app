/**
 * The Starter packs settings page (phase 4c).
 *
 *   GET  /settings/starter-packs                 which packs are on, what the company changed since,
 *                                                the packs to choose from; with ?base=…&addOns=…
 *                                                a preview of that choice (nothing is saved)
 *   POST /settings/starter-packs/apply           apply a choice: one new config version
 *   POST /settings/starter-packs/undo            undo the last change, if it was a pack change
 *
 * Only the company owner (admin, or the Director job role), like Customise
 * mode. All the work is in starterPackService.
 */
import path from 'path';
import starterPacks, { ChangeError } from '../services/starterPackService.js';
import companyConfig from '../services/companyConfigService.js';
import logger from '../../services/loggerService.js';

const VIEW = path.join('tailwindcss', 'settings', 'starter-packs');
export const PAGE = '/settings/starter-packs';

function crumbs(res) {
  res.locals.settingsTrail = [{ label: 'Settings', href: '/settings' }];
  res.locals.settingsCurrent = 'Starter packs';
  res.locals.settingsArea = 'starter-packs';
}

/** The choice in a query or body: { base, addOns }. */
export function choiceOf(src = {}) {
  return { base: String(src.base || ''), addOns: starterPacks.idList(src.addOns ?? src['addOns[]']) };
}

export async function getPage(req, res, next) {
  try {
    crumbs(res);
    const status = starterPacks.status();
    let preview = null;
    let previewError = '';
    const asked = req.query?.base ? choiceOf(req.query) : null;
    if (asked) {
      try {
        preview = starterPacks.plan(asked);
      } catch (err) {
        if (!(err instanceof ChangeError)) throw err;
        previewError = err.message;
      }
    }
    // The form starts at what was asked, else what is on, else Construction.
    const selected = asked || {
      base: status.base?.id || starterPacks.DEFAULT_BASE,
      addOns: status.chosenAddOns,
    };
    // The history is only for the Undo line: a store that can't be read leaves it out.
    const [last] = await companyConfig.history(1).catch((err) => {
      logger.warn(`[starterPacks] history not read: ${err.message}`);
      return [];
    });
    return res.render(VIEW, {
      title: 'Starter packs',
      status,
      bases: starterPacks.basePacks(),
      addOns: starterPacks.addOnPacks(),
      selected,
      preview,
      previewError,
      asked,
      // The startup migration's own record (by "system") changed nothing, so it isn't offered for undo.
      lastIsPack: last?.kind === 'pack' && last?.byName !== 'system',
      last,
    });
  } catch (err) {
    return next(err);
  }
}

export async function postApply(req, res) {
  try {
    const choice = choiceOf(req.body);
    const r = await starterPacks.apply(choice, { usePack: req.body?.usePack ?? req.body?.['usePack[]'] }, req.user);
    req.flash?.('success', `${r.summary}. Your own changes are kept. You can undo this here.`);
    return res.redirect(PAGE);
  } catch (err) {
    if (err instanceof ChangeError) {
      req.flash?.('error', err.message);
      return res.redirect(PAGE);
    }
    logger.error(`[starterPacks] apply failed: ${err.stack || err.message}`);
    req.flash?.('error', 'That didn’t save. Nothing was changed; please try again.');
    return res.redirect(PAGE);
  }
}

export async function postUndo(req, res) {
  try {
    const r = await starterPacks.undoLast(req.user);
    req.flash?.('success', `${String(r.summary).replace(/\.$/, '')}.`);
  } catch (err) {
    if (!(err instanceof ChangeError)) logger.error(`[starterPacks] undo failed: ${err.stack || err.message}`);
    req.flash?.('error', err instanceof ChangeError ? err.message : 'That didn’t work. Nothing was changed; please try again.');
  }
  return res.redirect(PAGE);
}

export default { getPage, postApply, postUndo, choiceOf, PAGE };
