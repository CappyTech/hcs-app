import { flagForLibraryTask } from '../services/ramsReviewService.js';
import path from 'path';
import mdb from '../services/mongooseDatabaseService.js';
import logger from '../../services/loggerService.js';
import rbac from '../config/rolePermissionsConfig.js';
import { RAMS_PPE } from '../models/mongoose/INTERNAL/rams.js';
import { TRAINING_TYPES } from '../models/mongoose/INTERNAL/trainingRecord.js';
import { LINKED_ASSESSMENTS } from '../models/mongoose/INTERNAL/ramsTask.js';
import {
  BLANK_ROWS, LIKELIHOOD, SEVERITY, withRisk, highestResidual, approvalProblems,
  defaultReviewDate, parseTaskForm, nextVersionOf, wroteIt,
} from '../services/ramsTaskService.js';
import { linkTo } from '../../services/linkService.js';

/**
 * RAMS task library pages (Health & Safety). The generic create, update and
 * delete routes are off for ramsTask (customRoutes in its CRUD config),
 * because hazard rows are a list the generic form can't edit. Read and list
 * stay generic (readView healthSafety/ramsTaskRead).
 *
 *   GET  /ramstask/create, POST /ramstask          new draft
 *   GET  /ramstask/update/:uuid, POST /ramstask/:uuid   edit a draft
 *   POST /ramstask/:uuid/approve                    approve (H&S approve)
 *   POST /ramstask/:uuid/new-version                draft copy of an approved one
 *   POST /ramstask/:uuid/retire                     withdraw an approved one
 *   POST /ramstask/:uuid/reviewed                   reviewed, no change: next review date
 *   POST /ramstask/:uuid/delete                     delete a draft
 */

const formView = path.join('tailwindcss', 'healthSafety', 'ramsTaskForm');
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const readPath = (t) => linkTo('ramstask', t.uuid);

const Model = () => mdb.INTERNAL.ramsTask;

async function find(req) {
  const uuid = String(req.params.uuid || '');
  if (!UUID.test(uuid)) return null;
  return Model().findOne({ uuid }).lean();
}

const notFound = (next) => next({ statusCode: 404, message: 'Task not found.' });

/** Whether this user may approve or retire library tasks. */
export const canApproveTasks = (user) => rbac.hasGroup(user, 'healthSafety', 'approve');
/** Whether this user may write library tasks. */
export const canEditTasks = (user) => rbac.hasGroup(user, 'healthSafety', 'edit');

function renderForm(res, task, { isNew }) {
  const hazards = withRisk(task.hazards || []);
  const blanks = Array.from({ length: BLANK_ROWS }, () => ({}));
  res.render(formView, {
    title: isNew ? 'New RAMS task' : `Edit ${task.title}`,
    task,
    isNew,
    rows: [...hazards, ...blanks],
    action: isNew ? '/ramstask' : `/ramstask/${task.uuid}`,
    options: { RAMS_PPE, TRAINING_TYPES, LINKED_ASSESSMENTS, LIKELIHOOD, SEVERITY },
  });
}

export const getCreate = (req, res) => renderForm(res, { title: '', version: 1, status: 'Draft', hazards: [], steps: [] }, { isNew: true });

export const postCreate = async (req, res, next) => {
  try {
    const { task, error } = parseTaskForm(req.body || {});
    if (error) {
      req.flash('error', error);
      return res.redirect(linkTo('ramstask', null, 'create'));
    }
    const doc = await Model().create({ ...task, status: 'Draft', version: 1, preparedBy: req.user?._id || null });
    logger.info(`[ramsTaskController] task ${doc.uuid} created by ${req.user?._id}`);
    req.flash('success', 'Draft saved.');
    return res.redirect(req.body?.more === '1' ? linkTo('ramstask', doc.uuid, 'update') : readPath(doc));
  } catch (err) {
    if (err.name === 'ValidationError') {
      req.flash('error', err.message);
      return res.redirect(linkTo('ramstask', null, 'create'));
    }
    next(err);
  }
};

export const getUpdate = async (req, res, next) => {
  try {
    const task = await find(req);
    if (!task) return notFound(next);
    if (task.status !== 'Draft') {
      req.flash('error', task.status === 'Approved'
        ? 'An approved task is not edited. Make a new version to change it.'
        : `A ${task.status.toLowerCase()} task can't be edited.`);
      return res.redirect(readPath(task));
    }
    return renderForm(res, task, { isNew: false });
  } catch (err) {
    next(err);
  }
};

export const postUpdate = async (req, res, next) => {
  try {
    const task = await find(req);
    if (!task) return notFound(next);
    if (task.status !== 'Draft') {
      req.flash('error', 'Only a draft can be edited.');
      return res.redirect(readPath(task));
    }
    const { task: fields, error } = parseTaskForm(req.body || {});
    if (error) {
      req.flash('error', error);
      return res.redirect(linkTo('ramstask', task.uuid, 'update'));
    }
    // Whoever saves a draft counts as writing it: they can't be its second-person approver.
    const editor = String(task.preparedBy || '') === String(req.user?._id || '') ? {} : { $addToSet: { editedBy: req.user._id } };
    await Model().updateOne({ _id: task._id, status: 'Draft' }, { $set: fields, ...editor }, { runValidators: true });
    req.flash('success', 'Draft saved.');
    return res.redirect(req.body?.more === '1' ? linkTo('ramstask', task.uuid, 'update') : readPath(task));
  } catch (err) {
    if (err.name === 'ValidationError') {
      req.flash('error', err.message);
      return res.redirect(linkTo('ramstask', req.params.uuid, 'update'));
    }
    next(err);
  }
};

export const postApprove = async (req, res, next) => {
  try {
    const task = await find(req);
    if (!task) return notFound(next);
    const reason = typeof req.body?.selfApprovalReason === 'string' ? req.body.selfApprovalReason.trim().slice(0, 500) : '';
    const problems = approvalProblems(task, req.user, reason);
    if (problems.length) {
      req.flash('error', problems.join(' '));
      return res.redirect(readPath(task));
    }
    let reviewDate = null;
    if (req.body?.reviewDate) {
      reviewDate = new Date(`${req.body.reviewDate}T00:00:00Z`);
      if (Number.isNaN(reviewDate.getTime()) || reviewDate <= new Date()) {
        req.flash('error', 'The review date must be a date in the future.');
        return res.redirect(readPath(task));
      }
    }
    const self = wroteIt(task, req.user?._id);
    const now = new Date();
    const family = task.family || task.uuid;
    // Only one approved version per task: the one before is superseded. The
    // one_approved_per_family index refuses a second approval racing this one.
    await Model().updateMany({ family, status: 'Approved', _id: { $ne: task._id } }, { $set: { status: 'Superseded' } });
    const done = await Model().updateOne({ _id: task._id, status: 'Draft' }, {
      $set: {
        status: 'Approved',
        approvedBy: req.user._id,
        approvedDate: now,
        reviewDate: reviewDate || task.reviewDate || defaultReviewDate(now),
        selfApprovalReason: self ? reason : '',
      },
    }).catch((err) => {
      if (err?.code === 11000) return { modifiedCount: 0 };
      throw err;
    });
    if (!done.modifiedCount) {
      req.flash('error', 'Another version of this task was approved at the same time. Check the library before approving again.');
      return res.redirect(readPath(task));
    }
    // RAMS built on an older version are flagged for review.
    await flagForLibraryTask({ ...task, family });
    logger.info(`[ramsTaskController] task ${task.uuid} v${task.version} approved by ${req.user._id}${self ? ' (own task, reason given)' : ''}`);
    req.flash('success', `Approved version ${task.version}.`);
    return res.redirect(readPath(task));
  } catch (err) {
    next(err);
  }
};

export const postNewVersion = async (req, res, next) => {
  try {
    const task = await find(req);
    if (!task) return notFound(next);
    if (task.status !== 'Approved') {
      req.flash('error', 'Only an approved task gets a new version.');
      return res.redirect(readPath(task));
    }
    const family = task.family || task.uuid;
    const draft = await Model().findOne({ family, status: 'Draft' }).lean();
    if (draft) {
      req.flash('success', `Version ${draft.version} is already being drafted.`);
      return res.redirect(linkTo('ramstask', draft.uuid, 'update'));
    }
    const latest = await Model().findOne({ family }).sort({ version: -1 }).select('version').lean();
    const fields = nextVersionOf({ ...task, version: Math.max(task.version || 1, latest?.version || 1) }, req.user);
    let doc;
    try {
      doc = await Model().create(fields);
    } catch (err) {
      // Two clicks at once: the one_draft_per_family index lets one through.
      if (err?.code !== 11000) throw err;
      const other = await Model().findOne({ family, status: 'Draft' }).lean();
      if (!other) throw err;
      req.flash('success', `Version ${other.version} is already being drafted.`);
      return res.redirect(linkTo('ramstask', other.uuid, 'update'));
    }
    req.flash('success', `Version ${doc.version} drafted. The approved version stays in use until this one is approved.`);
    return res.redirect(linkTo('ramstask', doc.uuid, 'update'));
  } catch (err) {
    next(err);
  }
};

export const postRetire = async (req, res, next) => {
  try {
    const task = await find(req);
    if (!task) return notFound(next);
    if (task.status !== 'Approved') {
      req.flash('error', 'Only an approved task can be retired.');
      return res.redirect(readPath(task));
    }
    await Model().updateOne({ _id: task._id, status: 'Approved' }, { $set: { status: 'Retired' } });
    await flagForLibraryTask(task, { retired: true });
    logger.info(`[ramsTaskController] task ${task.uuid} retired by ${req.user?._id}`);
    req.flash('success', 'Task retired. It stays on file but is no longer offered for new RAMS.');
    return res.redirect(readPath(task));
  } catch (err) {
    next(err);
  }
};

export const postReviewed = async (req, res, next) => {
  try {
    const task = await find(req);
    if (!task) return notFound(next);
    if (task.status !== 'Approved') {
      req.flash('error', 'Only an approved task is reviewed.');
      return res.redirect(readPath(task));
    }
    const now = new Date();
    let reviewDate = defaultReviewDate(now);
    if (req.body?.reviewDate) {
      reviewDate = new Date(`${req.body.reviewDate}T00:00:00Z`);
      if (Number.isNaN(reviewDate.getTime()) || reviewDate <= now) {
        req.flash('error', 'The next review date must be a date in the future.');
        return res.redirect(readPath(task));
      }
    }
    await Model().updateOne({ _id: task._id, status: 'Approved' }, { $set: { reviewDate, reviewedAt: now, reviewedBy: req.user._id } });
    logger.info(`[ramsTaskController] task ${task.uuid} reviewed with no change by ${req.user._id}`);
    req.flash('success', `Recorded the review. Next review due ${reviewDate.toLocaleDateString('en-GB')}.`);
    return res.redirect(readPath(task));
  } catch (err) {
    next(err);
  }
};

/** Only a draft is deleted: other versions may be on a briefed RAMS. */
export const postDelete = async (req, res, next) => {
  try {
    const task = await find(req);
    if (!task) return notFound(next);
    if (task.status !== 'Draft') {
      req.flash('error', 'Only a draft can be deleted. Retire an approved task instead.');
      return res.redirect(readPath(task));
    }
    await Model().deleteOne({ _id: task._id, status: 'Draft' });
    logger.info(`[ramsTaskController] draft ${task.uuid} deleted by ${req.user?._id}`);
    req.flash('success', 'Draft deleted.');
    const approved = await Model().findOne({ family: task.family || task.uuid, status: { $ne: 'Draft' } }).sort({ version: -1 }).select('uuid').lean();
    return res.redirect(approved ? readPath(approved) : '/ramstasks');
  } catch (err) {
    next(err);
  }
};

/** Locals for the read view (listControllerConfig readLocals). */
export async function readLocals(item, req) {
  const user = req?.user;
  const versions = item.family
    ? await Model().find({ family: item.family }).select('uuid version status approvedDate').sort({ version: -1 }).lean()
    : [];
  const ids = [item.preparedBy, item.approvedBy, item.reviewedBy].filter(Boolean);
  const names = new Map();
  if (ids.length && mdb.INTERNAL?.user) {
    for (const u of await mdb.INTERNAL.user.find({ _id: { $in: ids } }).select('username').lean()) names.set(String(u._id), u.username);
  }
  const canApprove = canApproveTasks(user);
  return {
    hazards: withRisk(item.hazards || []),
    residual: highestResidual(item.hazards || []),
    versions,
    preparedByName: item.preparedBy ? names.get(String(item.preparedBy)) || '' : '',
    approvedByName: item.approvedBy ? names.get(String(item.approvedBy)) || '' : '',
    reviewedByName: item.reviewedBy ? names.get(String(item.reviewedBy)) || '' : '',
    canEditTask: canEditTasks(user),
    canApproveTask: canApprove,
    approvalProblems: item.status === 'Draft' && canApprove ? approvalProblems(item, user, 'x') : [],
    ownTask: wroteIt(item, user?._id),
    isAdminUser: user?.role === 'admin',
  };
}

export default {
  getCreate, postCreate, getUpdate, postUpdate, postApprove, postNewVersion, postRetire, postReviewed, postDelete, readLocals,
};
