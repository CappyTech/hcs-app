import mongoose from 'mongoose';
import crypto from 'crypto';
import { RAMS_PPE } from './rams.js';
import { TRAINING_TYPES } from './trainingRecord.js';

/**
 * RAMS task library (Health & Safety): a generic risk assessment and method
 * statement block for one kind of work (tree felling, groundworks, ...),
 * written once and reused on site RAMS.
 *
 * Versioned: every version of one task shares `family` (the first version's
 * uuid). Editing an approved task makes a new Draft version; approving it
 * supersedes the version that was approved before. Approval and its checks
 * live in ramsTaskService; the pages are /ramstask/... (ramsTaskController).
 */
export const RAMS_TASK_STATUSES = ['Draft', 'Approved', 'Superseded', 'Retired'];
export const LINKED_ASSESSMENTS = [
  'COSHH', 'Asbestos survey', 'Work at height plan', 'Rescue plan', 'Manual handling',
  'Noise and vibration', 'Lift plan', 'Permit to dig / services scan', 'Confined space entry',
  'Young person / new or expectant mother',
];

const score = { type: Number, min: 1, max: 5, default: null };

const hazardSchema = new mongoose.Schema({
  hazard: { type: String, trim: true, maxlength: 300, required: true },
  whoAtRisk: { type: String, trim: true, maxlength: 300 },
  likelihoodBefore: score,
  severityBefore: score,
  controls: { type: String, trim: true, maxlength: 2000 },
  likelihoodAfter: score,
  severityAfter: score,
}, { _id: false });

const ramsTaskSchema = new mongoose.Schema({
  uuid: { type: String, unique: true, required: true, default: () => crypto.randomUUID() },
  family: { type: String, index: true },

  title: { type: String, required: true, trim: true, maxlength: 160 },
  category: { type: String, trim: true, maxlength: 80 },
  version: { type: Number, default: 1, min: 1 },
  status: { type: String, enum: RAMS_TASK_STATUSES, default: 'Draft' },

  scope: { type: String, trim: true, maxlength: 2000 },
  hazards: { type: [hazardSchema], default: [] },
  steps: [{ type: String, trim: true, maxlength: 500 }],
  ppe: [{ type: String, enum: RAMS_PPE }],
  requiredTraining: [{ type: String, enum: TRAINING_TYPES }],
  linkedAssessments: [{ type: String, enum: LINKED_ASSESSMENTS }],
  plant: { type: String, trim: true, maxlength: 1000 },
  substances: { type: String, trim: true, maxlength: 1000 },

  preparedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'user', default: null },
  // Everyone else who saved this draft: none of them may approve it either.
  editedBy: [{ type: mongoose.Schema.Types.ObjectId, ref: 'user' }],
  approvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'user', default: null },
  approvedDate: { type: Date, default: null },
  // Set when an admin approved their own task.
  selfApprovalReason: { type: String, trim: true, maxlength: 500 },
  reviewDate: { type: Date, default: null },
  // A review that found nothing to change moves reviewDate on without a new version.
  reviewedAt: { type: Date, default: null },
  reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'user', default: null },

  notes: { type: String, trim: true, maxlength: 2000 },
}, {
  timestamps: true,
});

ramsTaskSchema.pre('validate', function (next) {
  if (!this.family) this.family = this.uuid;
  next();
});

ramsTaskSchema.index({ family: 1, version: -1 });
// One draft and one approved version per task, even when two clicks race.
ramsTaskSchema.index({ family: 1 }, { unique: true, partialFilterExpression: { status: 'Draft', family: { $type: 'string' } }, name: 'one_draft_per_family' });
ramsTaskSchema.index({ family: 1 }, { unique: true, partialFilterExpression: { status: 'Approved', family: { $type: 'string' } }, name: 'one_approved_per_family' });
ramsTaskSchema.index({ status: 1, reviewDate: 1 });

export default {
  modelName: 'ramsTask',
  schema: ramsTaskSchema,
};
