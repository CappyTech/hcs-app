import path from 'path';
import mdb from '../services/mongooseDatabaseService.js';
import logger from '../../services/loggerService.js';
import rbac from '../config/rolePermissionsConfig.js';
import { writeScopeFor } from './inductionController.js';
import {
  assessCdm, parseCdmForm, CLIENT_TYPES, CONTRACTOR_COUNTS, PARTIES, DOC_STATUSES,
} from '../services/cdmService.js';
import { linkTo } from '../../services/linkService.js';

/**
 * /site/:uuid/cdm — the CDM 2015 section of a site: five questions, then
 * our role, whether it is notifiable, and the documents due with their
 * status. Admins and Health & Safety at edit on every site can edit any
 * site; Site Managers and Supervisors (Health & Safety at edit on their own
 * sites) can edit the sites they are named on.
 */

const view = path.join('tailwindcss', 'site', 'cdm');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const inScope = (scope, id) => scope === null || scope.siteIds.some((c) => String(c) === String(id));

/** Whether this user may edit this site's CDM section. */
export async function canEditCdm(req, site, db = mdb) {
  const user = req?.user;
  if (!user || !site) return false;
  if (!rbac.hasGroup(user, 'healthSafety', 'edit', { project: true })) return false;
  return inScope(await writeScopeFor(req, db), site._id);
}

async function loadSite(req, res) {
  const uuid = String(req.params.uuid || '');
  if (!UUID.test(uuid)) {
    res.status(404);
    return null;
  }
  const site = await mdb.INTERNAL.site.findOne({ uuid }).lean();
  if (!site) {
    res.status(404);
    return null;
  }
  if (!(await canEditCdm(req, site))) {
    res.status(403);
    return null;
  }
  return site;
}

function notFound(res, next) {
  const status = res.statusCode === 403 ? 403 : 404;
  return next({ statusCode: status, message: status === 403 ? 'You cannot edit the CDM section of this site.' : 'Site not found.' });
}

export const getCdm = async (req, res, next) => {
  try {
    const site = await loadSite(req, res);
    if (!site) return notFound(res, next);
    const cdm = site.cdm || {};
    res.render(view, {
      title: `CDM: ${site.title}`,
      site,
      cdm,
      assessment: assessCdm(cdm),
      options: { CLIENT_TYPES, CONTRACTOR_COUNTS, PARTIES, DOC_STATUSES },
      ymd: (d) => (d ? new Date(d).toISOString().slice(0, 10) : ''),
    });
  } catch (err) {
    next(err);
  }
};

export const postCdm = async (req, res, next) => {
  try {
    const site = await loadSite(req, res);
    if (!site) return notFound(res, next);
    const back = `/site/${site.uuid}/cdm`;
    const { cdm, error } = parseCdmForm(req.body || {}, site.cdm || {});
    if (error) {
      req.flash('error', error);
      return res.redirect(back);
    }
    cdm.updatedBy = req.user?._id || null;
    cdm.answeredAt = new Date();
    await mdb.INTERNAL.site.updateOne({ _id: site._id }, { $set: { cdm } }, { runValidators: true });
    logger.info(`[cdmController] CDM section saved on site ${site.uuid} by ${req.user?._id}`);
    const { complete } = assessCdm(cdm);
    req.flash('success', complete ? 'CDM section saved.' : 'Saved. Some questions are still unanswered.');
    return res.redirect(req.body?.done === '1' ? linkTo('site', site.uuid) : back);
  } catch (err) {
    if (err.name === 'ValidationError' || err.name === 'CastError') {
      req.flash('error', err.message);
      return res.redirect(`/site/${req.params.uuid}/cdm`);
    }
    next(err);
  }
};

export default { getCdm, postCdm, canEditCdm };
