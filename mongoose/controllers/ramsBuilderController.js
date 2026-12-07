import path from 'path';
import mdb from '../services/mongooseDatabaseService.js';
import logger from '../../services/loggerService.js';
import rbac from '../config/rolePermissionsConfig.js';
import { RAMS_PPE } from '../models/mongoose/INTERNAL/rams.js';
import { LINKED_ASSESSMENTS } from '../models/mongoose/INTERNAL/ramsTask.js';
import { canEditCdm } from './cdmController.js';
import { writeScopeFor } from './inductionController.js';
import { LIKELIHOOD, SEVERITY } from '../services/ramsTaskService.js';
import { assessCdm } from '../services/cdmService.js';
import { missingEmergency } from '../services/siteEmergencyService.js';
import { loadPeople, unsignedPeople } from '../services/ramsPrintService.js';
import { SOURCE_LABELS, MANUAL_SOURCES, flagOutdatedTasks } from '../services/ramsReviewService.js';
import {
  BLANK_ROWS, applyTasks, requiredPpe, requiredAssessments, needsRescuePlan, substancesOf, syncChecklistRows,
  reviewDateFor, defaultTitle, fullChecklist, parseBuilderForm, approvalProblems, withRisk, highestResidual, CHECKLIST, wroteIt,
} from '../services/ramsBuilderService.js';
import { linkTo } from '../../services/linkService.js';

/**
 * The RAMS builder (Health & Safety):
 *
 *   GET  /rams/build, POST /rams/build        pick the site and library tasks; makes a draft
 *   GET  /rams/build/:uuid, POST same         the editor (drafts only)
 *   POST /rams/build/:uuid/approve            approve (Health & Safety at approve)
 *
 * Who may build: the same people as a site's CDM section (canEditCdm):
 * admins and Health & Safety at edit on any site, Site Managers and
 * Supervisors on their own sites. Approval is company-wide Health & Safety
 * at approve, never the author unless an admin gives a reason.
 */

const views = {
  start: path.join('tailwindcss', 'healthSafety', 'ramsBuildStart'),
  edit: path.join('tailwindcss', 'healthSafety', 'ramsBuild'),
};
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const readPath = (r) => linkTo('rams', r.uuid);
const editPath = (r) => `/rams/build/${r.uuid}`;

export const canApproveRams = (user) => rbac.hasGroup(user, 'healthSafety', 'approve');

async function approvedTasks(db = mdb) {
  return db.INTERNAL.ramsTask.find({ status: 'Approved' }).sort({ category: 1, title: 1 }).lean();
}

/** Vehicles booked onto the site, newest first, as plant to pick from. */
async function siteVehicles(site, db = mdb) {
  const ids = await db.INTERNAL.vehicleDeployment.distinct('vehicleId', { siteId: site._id });
  if (!ids.length) return [];
  const vehicles = await db.INTERNAL.vehicle.find({ _id: { $in: ids } }).select('registrationNumber make model').lean();
  return vehicles.map((v) => ({ _id: v._id, label: `${v.registrationNumber} – ${v.make} ${v.model}` }))
    .sort((a, b) => a.label.localeCompare(b.label));
}

async function loadRams(req) {
  const uuid = String(req.params.uuid || '');
  if (!UUID.test(uuid)) return { status: 404 };
  const rams = await mdb.INTERNAL.rams.findOne({ uuid }).lean();
  if (!rams || !rams.builder) return { status: 404 };
  const site = await mdb.INTERNAL.site.findById(rams.siteId).lean();
  if (!site) return { status: 404 };
  return { rams, site };
}

const refuse = (status, next, message) => next({
  statusCode: status,
  message: message || (status === 403 ? 'You cannot build RAMS for this site.' : 'RAMS not found.'),
});

export const getStart = async (req, res, next) => {
  try {
    const scope = await writeScopeFor(req);
    const sites = await mdb.INTERNAL.site
      .find(scope === null ? { status: { $ne: 'Completed' } } : { _id: { $in: scope.siteIds }, status: { $ne: 'Completed' } })
      .select('uuid title startDate').sort({ title: 1 }).lean();
    const tasks = await approvedTasks();
    res.render(views.start, {
      title: 'Build a RAMS',
      sites,
      tasks,
      picked: String(req.query.site || ''),
    });
  } catch (err) {
    next(err);
  }
};

export const postStart = async (req, res, next) => {
  try {
    const siteUuid = String(req.body?.site || '');
    const site = UUID.test(siteUuid) ? await mdb.INTERNAL.site.findOne({ uuid: siteUuid }).lean() : null;
    if (!site) {
      req.flash('error', 'Pick the site.');
      return res.redirect('/rams/build');
    }
    if (!(await canEditCdm(req, site))) return refuse(403, next);
    const families = [].concat(req.body?.taskFamilies || []).map(String);
    const chosen = families.length ? await mdb.INTERNAL.ramsTask.find({ family: { $in: families }, status: 'Approved' }).lean() : [];
    if (!chosen.length) {
      req.flash('error', 'Tick at least one task from the library.');
      return res.redirect(`/rams/build?site=${site.uuid}`);
    }
    const built = applyTasks({}, chosen);
    const checklist = CHECKLIST.map((q) => ({ key: q.key, answer: '', note: '' }));
    const doc = await mdb.INTERNAL.rams.create({
      builder: true,
      siteId: site._id,
      title: defaultTitle(site, built.tasks),
      version: 1,
      status: 'Draft',
      scope: chosen.map((t) => t.scope).filter(Boolean).join('\n\n').slice(0, 4000),
      ...built,
      checklist,
      ppe: requiredPpe(built.tasks),
      linkedAssessments: requiredAssessments(built.tasks, checklist),
      plant: [],
      preparedBy: req.user?._id || null,
    });
    logger.info(`[ramsBuilder] RAMS ${doc.uuid} started on site ${site.uuid} by ${req.user?._id} with ${built.tasks.length} task(s)`);
    req.flash('success', 'Draft started. Check each task for this site, answer the site checklist, and review the hazards.');
    return res.redirect(editPath(doc));
  } catch (err) {
    next(err);
  }
};

export const getEdit = async (req, res, next) => {
  try {
    const { rams, site, status } = await loadRams(req);
    if (!rams) return refuse(status, next);
    if (!(await canEditCdm(req, site))) return refuse(403, next);
    if (rams.status !== 'Draft') {
      req.flash('error', 'Only a draft is edited in the builder.');
      return res.redirect(readPath(rams));
    }
    const tasks = rams.tasks || [];
    res.render(views.edit, {
      title: `Edit ${rams.title}`,
      rams,
      site,
      cdm: assessCdm(site.cdm || {}),
      emergencyMissing: missingEmergency(site.emergency || {}),
      library: await approvedTasks(),
      vehicles: await siteVehicles(site),
      checklist: fullChecklist(rams.checklist || []),
      rows: [...withRisk(rams.hazardRows || []), ...Array.from({ length: BLANK_ROWS }, () => ({ source: 'site' }))],
      requiredPpe: requiredPpe(tasks),
      requiredAssessments: requiredAssessments(tasks, rams.checklist || []),
      needsRescuePlan: needsRescuePlan(tasks),
      substances: substancesOf(tasks),
      options: { RAMS_PPE, LINKED_ASSESSMENTS, LIKELIHOOD, SEVERITY },
    });
  } catch (err) {
    next(err);
  }
};

export const postEdit = async (req, res, next) => {
  try {
    const { rams, site, status } = await loadRams(req);
    if (!rams) return refuse(status, next);
    if (!(await canEditCdm(req, site))) return refuse(403, next);
    if (rams.status !== 'Draft') {
      req.flash('error', 'Only a draft is edited in the builder.');
      return res.redirect(readPath(rams));
    }
    const parsed = parseBuilderForm(req.body || {}, rams);
    if (parsed.error) {
      req.flash('error', parsed.error);
      return res.redirect(editPath(rams));
    }
    const { fields, chosenFamilies, vehicleIds, ppeChosen, assessmentsChosen } = parsed;

    // Tasks kept keep their snapshot; new ones come from the approved library.
    const keep = fields.tasks.filter((t) => chosenFamilies.includes(t.family));
    const newFamilies = chosenFamilies.filter((f) => !keep.some((t) => t.family === f));
    const fresh = newFamilies.length ? await mdb.INTERNAL.ramsTask.find({ family: { $in: newFamilies }, status: 'Approved' }).lean() : [];
    const chosen = [...keep.map((t) => ({ family: t.family })), ...fresh];
    const applied = applyTasks({ tasks: fields.tasks, hazardRows: fields.hazardRows, sequence: fields.sequence }, chosen);
    // applyTasks keeps the parsed (ticked) refs for the families still chosen.
    const finalTasks = applied.tasks.map((t) => fields.tasks.find((p) => p.family === t.family) || t);

    const vehicles = await siteVehicles(site);
    const plant = vehicles.filter((v) => vehicleIds.includes(String(v._id))).map((v) => ({ vehicleId: v._id, label: v.label }));

    const update = {
      ...fields,
      tasks: finalTasks,
      hazardRows: syncChecklistRows(applied.hazardRows, fields.checklist),
      sequence: applied.sequence,
      // What the remaining tasks need, plus what was ticked by hand: a
      // dropped task's PPE and assessments go with it.
      ppe: [...new Set([...requiredPpe(finalTasks), ...ppeChosen])],
      linkedAssessments: [...new Set([...requiredAssessments(finalTasks, fields.checklist), ...assessmentsChosen])],
      plant,
    };
    // Whoever saves a draft counts as writing it: they can't be its second-person approver.
    const editor = String(rams.preparedBy || '') === String(req.user?._id || '') ? {} : { $addToSet: { editedBy: req.user._id } };
    await mdb.INTERNAL.rams.updateOne({ _id: rams._id, status: 'Draft' }, { $set: update, ...editor }, { runValidators: true });
    req.flash('success', fresh.length ? `Saved, and added ${fresh.map((t) => t.title).join(', ')}.` : 'Draft saved.');
    return res.redirect(req.body?.done === '1' ? readPath(rams) : editPath(rams));
  } catch (err) {
    if (err.name === 'ValidationError') {
      req.flash('error', err.message);
      return res.redirect(`/rams/build/${req.params.uuid}`);
    }
    next(err);
  }
};

export const postApprove = async (req, res, next) => {
  try {
    const { rams, site, status } = await loadRams(req);
    if (!rams) return refuse(status, next);
    const reason = typeof req.body?.selfApprovalReason === 'string' ? req.body.selfApprovalReason.trim().slice(0, 500) : '';
    const problems = approvalProblems(rams, site, req.user, reason);
    // A new version can only replace the version still in use.
    if (rams.supersedes && !(await mdb.INTERNAL.rams.exists({ _id: rams.supersedes, status: 'Approved' }))) {
      problems.push('The version this one replaces is no longer the one in use. Start a new version from the current RAMS instead.');
    }
    if (problems.length) {
      req.flash('error', problems.join(' '));
      return res.redirect(readPath(rams));
    }
    const now = new Date();
    let reviewDate = reviewDateFor(site, now);
    if (req.body?.reviewDate) {
      reviewDate = new Date(`${req.body.reviewDate}T00:00:00Z`);
      if (Number.isNaN(reviewDate.getTime()) || reviewDate <= now) {
        req.flash('error', 'The review date must be a date in the future.');
        return res.redirect(readPath(rams));
      }
    }
    const self = wroteIt(rams, req.user?._id);
    const done = await mdb.INTERNAL.rams.updateOne({ _id: rams._id, status: 'Draft' }, {
      $set: { status: 'Approved', approvedBy: req.user._id, approvedDate: now, reviewDate, selfApprovalReason: self ? reason : '' },
    });
    if (!done.modifiedCount) {
      req.flash('error', 'This RAMS was already approved.');
      return res.redirect(readPath(rams));
    }
    // A new version replaces the one before it.
    if (rams.supersedes) {
      await mdb.INTERNAL.rams.updateOne({ _id: rams.supersedes, status: 'Approved' }, { $set: { status: 'Superseded' } });
    }
    // Approved on a library task that has moved on since it was picked.
    const families = (rams.tasks || []).map((t) => t.family);
    if (families.length) {
      await flagOutdatedTasks(rams, await mdb.INTERNAL.ramsTask.find({ family: { $in: families }, status: 'Approved' }).lean());
    }
    logger.info(`[ramsBuilder] RAMS ${rams.uuid} approved by ${req.user._id}${self ? ' (own RAMS, reason given)' : ''}`);
    req.flash('success', 'RAMS approved. It can now be briefed.');
    return res.redirect(readPath(rams));
  } catch (err) {
    next(err);
  }
};

/** Locals for the RAMS read page (listControllerConfig readLocals). */
export async function readLocals(item, req) {
  const user = req?.user;
  const site = item.siteId ? await mdb.INTERNAL.site.findById(item.siteId).lean() : null;
  const ids = [item.preparedBy, item.approvedBy].filter(Boolean);
  const names = new Map();
  if (ids.length && mdb.INTERNAL?.user) {
    for (const u of await mdb.INTERNAL.user.find({ _id: { $in: ids } }).select('username').lean()) names.set(String(u._id), u.username);
  }
  const canApprove = canApproveRams(user);
  const canEdit = site ? await canEditCdm(req, site) : false;
  const tasks = item.tasks || [];
  // The version before this one, and any written since.
  const [previous, newer] = await Promise.all([
    item.supersedes ? mdb.INTERNAL.rams.findById(item.supersedes).select('uuid version status').lean() : null,
    item._id ? mdb.INTERNAL.rams.findOne({ supersedes: item._id }).sort({ version: -1 }).select('uuid version status builder').lean() : null,
  ]);
  let unbriefed = [];
  if (item.status === 'Approved' && item._id) {
    try {
      unbriefed = unsignedPeople((await loadPeople(item)).people).map((p) => (p.kind === 'operative' ? `${p.name} (${p.firm})` : p.name));
    } catch (err) {
      logger.error(`[ramsBuilder] could not work out who is unbriefed on ${item.uuid}: ${err.message}`);
    }
  }
  return {
    // Flags matter only while it is the version in use.
    reviewFlags: (item.status === 'Approved' ? item.reviewFlags || [] : []).map((f) => ({ ...f, label: SOURCE_LABELS[f.source] || f.source })),
    flagSources: MANUAL_SOURCES.map((k) => ({ key: k, label: SOURCE_LABELS[k] })),
    canFlag: item.status === 'Approved' && (canEdit || canApprove),
    canReview: item.status === 'Approved' && canApprove,
    canNewVersion: item.status === 'Approved' && canEdit && !(newer && newer.status === 'Draft'),
    previousVersion: previous,
    newerVersion: newer,
    unbriefed,
    site: site ? { uuid: site.uuid, title: site.title, location: site.location, startDate: site.startDate, endDate: site.endDate } : null,
    built: !!item.builder,
    hazardRows: withRisk(item.hazardRows || []),
    residual: highestResidual(item.hazardRows || []),
    checklist: fullChecklist(item.checklist || []),
    substances: substancesOf(tasks),
    preparedByName: item.preparedBy ? names.get(String(item.preparedBy)) || '' : '',
    approvedByName: item.approvedBy ? names.get(String(item.approvedBy)) || '' : '',
    canEditRams: canEdit,
    canApproveRams: canApprove,
    approvalProblems: item.builder && item.status === 'Draft' && canApprove ? approvalProblems(item, site, user, 'x') : [],
    ownRams: wroteIt(item, user?._id),
    isAdminUser: user?.role === 'admin',
    reviewDefault: site ? reviewDateFor(site) : null,
  };
}

export default { getStart, postStart, getEdit, postEdit, postApprove, readLocals, canApproveRams };
