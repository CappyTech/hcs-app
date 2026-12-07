import path from 'path';
import mdb from '../services/mongooseDatabaseService.js';
import logger from '../../services/loggerService.js';
import { canEditCdm } from './cdmController.js';
import { EMERGENCY_FIELDS, parseEmergencyForm, missingEmergency } from '../services/siteEmergencyService.js';
import { linkTo } from '../../services/linkService.js';

/**
 * /site/:uuid/emergency — a site's emergency and welfare details: nearest
 * A&E, access for emergency services, what3words or grid reference, welfare,
 * first aid and the assembly point. Who may edit is the same as the CDM
 * section (canEditCdm): admins and Health & Safety at edit on any site, Site
 * Managers and Supervisors on the sites they are named on.
 */

const view = path.join('tailwindcss', 'site', 'emergency');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

async function loadSite(req) {
  const uuid = String(req.params.uuid || '');
  if (!UUID.test(uuid)) return { status: 404 };
  const site = await mdb.INTERNAL.site.findOne({ uuid }).lean();
  if (!site) return { status: 404 };
  if (!(await canEditCdm(req, site))) return { status: 403 };
  return { site };
}

const refuse = (status, next) => next({
  statusCode: status,
  message: status === 403 ? 'You cannot edit the emergency details of this site.' : 'Site not found.',
});

export const getEmergency = async (req, res, next) => {
  try {
    const { site, status } = await loadSite(req);
    if (!site) return refuse(status, next);
    const emergency = site.emergency || {};
    res.render(view, {
      title: `Emergency details: ${site.title}`,
      site,
      emergency,
      fields: EMERGENCY_FIELDS,
      missing: missingEmergency(emergency),
    });
  } catch (err) {
    next(err);
  }
};

export const postEmergency = async (req, res, next) => {
  try {
    const { site, status } = await loadSite(req);
    if (!site) return refuse(status, next);
    const back = `/site/${site.uuid}/emergency`;
    const { emergency, error } = parseEmergencyForm(req.body || {});
    if (error) {
      req.flash('error', error);
      return res.redirect(back);
    }
    emergency.updatedBy = req.user?._id || null;
    emergency.updatedAt = new Date();
    await mdb.INTERNAL.site.updateOne({ _id: site._id }, { $set: { emergency } }, { runValidators: true });
    logger.info(`[siteEmergencyController] emergency details saved on site ${site.uuid} by ${req.user?._id}`);
    const missing = missingEmergency(emergency);
    req.flash('success', missing.length ? `Saved. Still to fill in: ${missing.join(', ')}.` : 'Emergency details saved.');
    return res.redirect(linkTo('site', site.uuid));
  } catch (err) {
    if (err.name === 'ValidationError') {
      req.flash('error', err.message);
      return res.redirect(`/site/${req.params.uuid}/emergency`);
    }
    next(err);
  }
};

export default { getEmergency, postEmergency };
