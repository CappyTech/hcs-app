import mdb from '../services/mongooseDatabaseService.js';
import logger from '../../services/loggerService.js';
import { canEditCdm } from './cdmController.js';
import { canApproveRams } from './ramsBuilderController.js';
import { parseFlagForm, parseReviewedForm, newVersionOf } from '../services/ramsReviewService.js';
import { linkTo } from '../../services/linkService.js';

/**
 * RAMS review actions, from the RAMS page:
 *
 *   POST /rams/:uuid/review-needed   flag it (the work, plant, team or site changed; the client asked)
 *   POST /rams/:uuid/reviewed        reviewed, no change: clears the flags (H&S at approve)
 *   POST /rams/:uuid/new-version     a draft copy at the next version; approving it supersedes this one
 *
 * Flagging and new versions: the people who can build RAMS for the site
 * (canEditCdm). Recording a review with no change: Health & Safety at
 * approve, the same people who approve a RAMS.
 */

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const readPath = (r) => linkTo('rams', r.uuid);
const fail = (statusCode, message) => Object.assign(new Error(message), { statusCode });

async function load(req) {
  const uuid = String(req.params.uuid || '');
  if (!UUID.test(uuid)) return {};
  const rams = await mdb.INTERNAL.rams.findOne({ uuid }).lean();
  if (!rams) return {};
  const site = await mdb.INTERNAL.site.findById(rams.siteId).lean();
  return { rams, site };
}

export const postReviewNeeded = async (req, res, next) => {
  try {
    const { rams, site } = await load(req);
    if (!rams) return next(fail(404, 'RAMS not found.'));
    if (!(await canEditCdm(req, site)) && !canApproveRams(req.user)) return next(fail(403, "You can't flag RAMS on this site."));
    if (rams.status !== 'Approved') {
      req.flash('error', 'Only an approved RAMS is flagged for review.');
      return res.redirect(readPath(rams));
    }
    const { flag, error } = parseFlagForm(req.body || {}, req.user);
    if (error) {
      req.flash('error', error);
      return res.redirect(readPath(rams));
    }
    await mdb.INTERNAL.rams.updateOne({ _id: rams._id }, { $push: { reviewFlags: flag } });
    logger.info(`[ramsReview] RAMS ${rams.uuid} flagged for review (${flag.source}) by ${req.user?._id}`);
    req.flash('success', 'Flagged for review. Health & Safety and the site manager will see it.');
    return res.redirect(readPath(rams));
  } catch (err) {
    next(err);
  }
};

export const postReviewed = async (req, res, next) => {
  try {
    const { rams } = await load(req);
    if (!rams) return next(fail(404, 'RAMS not found.'));
    if (rams.status !== 'Approved') {
      req.flash('error', 'Only an approved RAMS is reviewed. A draft is checked when it is approved.');
      return res.redirect(readPath(rams));
    }
    const { fields, error } = parseReviewedForm(req.body || {}, req.user);
    if (error) {
      req.flash('error', error);
      return res.redirect(readPath(rams));
    }
    await mdb.INTERNAL.rams.updateOne({ _id: rams._id, status: 'Approved' }, { $set: fields });
    logger.info(`[ramsReview] RAMS ${rams.uuid} reviewed with no change by ${req.user?._id}`);
    req.flash('success', 'Review recorded. No new version, so nobody needs re-briefing.');
    return res.redirect(readPath(rams));
  } catch (err) {
    next(err);
  }
};

export const postNewVersion = async (req, res, next) => {
  try {
    const { rams, site } = await load(req);
    if (!rams) return next(fail(404, 'RAMS not found.'));
    if (!(await canEditCdm(req, site))) return next(fail(403, "You can't write RAMS for this site."));
    if (rams.status !== 'Approved') {
      req.flash('error', 'Only an approved RAMS gets a new version.');
      return res.redirect(readPath(rams));
    }
    const editPath = (r) => (r.builder ? `/rams/build/${r.uuid}` : linkTo('rams', r.uuid, 'update'));
    const draft = await mdb.INTERNAL.rams.findOne({ supersedes: rams._id, status: 'Draft' }).select('uuid builder version').lean();
    if (draft) {
      req.flash('success', `Version ${draft.version} is already being written.`);
      return res.redirect(editPath(draft));
    }
    const families = (rams.tasks || []).map((t) => t.family);
    const latest = rams.builder && families.length
      ? await mdb.INTERNAL.ramsTask.find({ family: { $in: families }, status: 'Approved' }).lean()
      : [];
    const { doc, upgraded } = newVersionOf(rams, req.user, latest);
    let saved;
    try {
      saved = await mdb.INTERNAL.rams.create(doc);
    } catch (err) {
      // Two clicks at once: the one_draft_per_supersedes index lets one through.
      if (err?.code !== 11000) throw err;
      const other = await mdb.INTERNAL.rams.findOne({ supersedes: rams._id, status: 'Draft' }).select('uuid builder version').lean();
      if (!other) throw err;
      req.flash('success', `Version ${other.version} is already being written.`);
      return res.redirect(editPath(other));
    }
    logger.info(`[ramsReview] RAMS ${rams.uuid} v${rams.version || 1} → draft v${saved.version} (${saved.uuid}) by ${req.user?._id}`);
    const bits = [`Version ${saved.version} drafted. Version ${rams.version || 1} stays in use until this one is approved.`];
    if (upgraded.length) bits.push(`Brought up to date from the task library: ${upgraded.map((u) => `${u.title} v${u.from} → v${u.to}`).join(', ')}.`);
    if (rams.builder) bits.push('Check each task for the site again.');
    req.flash('success', bits.join(' '));
    return res.redirect(editPath(saved));
  } catch (err) {
    next(err);
  }
};

export default { postReviewNeeded, postReviewed, postNewVersion };
