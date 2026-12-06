import path from 'path';
import configStore from '../../services/configStoreService.js';
import logger from '../../services/loggerService.js';
import rbac from '../config/rolePermissionsConfig.js';
import { STANDARDS, companyStandards, missingStandards, parseStandardsForm } from '../services/hsStandardsService.js';

/**
 * /health-safety/standards — the company's standard H&S texts. Health &
 * Safety at view reads them; at manage (and admins) edits them. They are
 * kept in the config store (configRegistry group health-safety-standards,
 * locked to this page).
 */

const view = path.join('tailwindcss', 'healthSafety', 'standards');

export const canEditStandards = (user) => rbac.hasGroup(user, 'healthSafety', 'manage');

export const getStandards = (req, res) => {
  const values = companyStandards();
  res.render(view, {
    title: 'Company health and safety standards',
    standards: STANDARDS,
    values,
    missing: missingStandards(values),
    canEdit: canEditStandards(req.user),
  });
};

export const postStandards = async (req, res, next) => {
  try {
    const values = parseStandardsForm(req.body || {});
    const current = companyStandards();
    const changed = STANDARDS.filter((s) => values[s.key] !== current[s.key]);
    for (const s of changed) await configStore.set(s.key, values[s.key], req.user?._id || null);
    logger.info(`[hsStandardsController] ${changed.length} standard text(s) saved by ${req.user?._id}: ${changed.map((s) => s.key).join(', ') || 'none'}`);
    const missing = missingStandards(values);
    req.flash('success', !changed.length ? 'Nothing changed.' : missing.length ? `Saved. Still blank: ${missing.join(', ')}.` : 'Standards saved.');
    return res.redirect('/health-safety/standards');
  } catch (err) {
    next(err);
  }
};

export default { getStandards, postStandards, canEditStandards };
