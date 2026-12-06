import mongoose from 'mongoose';
import crypto from 'crypto';

/**
 * RAMS — risk assessment and method statement (Health & Safety, phase 5c).
 *
 * One per piece of work on a site (a site). Health & Safety writes and
 * approves them through the generic pages; only an Approved RAMS can be
 * briefed (ramsBriefing, recorded on /rams/brief). `reviewDate` is when it
 * must be looked at again; healthSafetyComplianceService reminds before it.
 */
export const RAMS_STATUSES = ['Draft', 'Approved', 'Superseded'];
export const RAMS_PPE = [
  'Safety boots', 'Hi-vis', 'Hard hat', 'Gloves', 'Eye protection',
  'Hearing protection', 'Dust mask / RPE', 'Chainsaw PPE', 'Harness',
];

// ── Builder parts (/rams/build, ramsBuilderService) ───────────────────
// A RAMS made with the builder snapshots the library tasks it uses (at the
// version picked) and adds what is particular to the site. Older RAMS keep
// their free-text scope / hazards / controls and are edited generically.
const score = { type: Number, min: 1, max: 5, default: null };

const ramsTaskRefSchema = new mongoose.Schema({
  taskId: { type: mongoose.Schema.Types.ObjectId, ref: 'ramsTask', required: true },
  family: { type: String, required: true },
  version: { type: Number, required: true },
  title: { type: String, trim: true, maxlength: 160 },
  // The author confirms the library task fits this site; required to approve.
  checked: { type: Boolean, default: false },
  extraHazards: { type: String, trim: true, maxlength: 2000 },
  // Snapshot of the library task at this version.
  steps: [{ type: String, trim: true, maxlength: 500 }],
  ppe: [{ type: String }],
  linkedAssessments: [{ type: String }],
  requiredTraining: [{ type: String }],
  plant: { type: String, trim: true, maxlength: 1000 },
  substances: { type: String, trim: true, maxlength: 1000 },
}, { _id: false });

const ramsHazardSchema = new mongoose.Schema({
  hazard: { type: String, trim: true, maxlength: 300, required: true },
  whoAtRisk: { type: String, trim: true, maxlength: 300 },
  likelihoodBefore: score,
  severityBefore: score,
  controls: { type: String, trim: true, maxlength: 2000 },
  likelihoodAfter: score,
  severityAfter: score,
  // 'library' rows came from a task (taskFamily); 'site' rows were added here,
  // from a Part B answer (checklistKey) or by hand.
  source: { type: String, enum: ['library', 'site'], default: 'site' },
  taskFamily: { type: String },
  checklistKey: { type: String },
}, { _id: false });

const ramsChecklistSchema = new mongoose.Schema({
  key: { type: String, required: true },
  answer: { type: String, enum: ['yes', 'no', ''], default: '' },
  note: { type: String, trim: true, maxlength: 500 },
}, { _id: false });

const ramsPlantSchema = new mongoose.Schema({
  vehicleId: { type: mongoose.Schema.Types.ObjectId, ref: 'vehicle', default: null },
  label: { type: String, trim: true, maxlength: 200 },
}, { _id: false });

// ── Review flags (ramsReviewService) ──────────────────────────────────
// Something happened that means the RAMS should be looked at again: a
// library task it uses changed, an accident on the site, someone on site
// said so, or the client asked. Cleared when it is reviewed, or replaced
// by a new version.
export const REVIEW_SOURCES = ['manual', 'client', 'accident', 'library'];
const ramsReviewFlagSchema = new mongoose.Schema({
  source: { type: String, enum: REVIEW_SOURCES, required: true },
  reason: { type: String, trim: true, maxlength: 300, required: true },
  // What raised it, so it is raised once: accident:<uuid>, library:<family>:<version>.
  ref: { type: String, trim: true, maxlength: 120 },
  at: { type: Date, default: () => new Date() },
  by: { type: mongoose.Schema.Types.ObjectId, ref: 'user', default: null },
}, { _id: false });

const ramsSchema = new mongoose.Schema({
  uuid: { type: String, unique: true, required: true, default: () => crypto.randomUUID() },

  siteId: { type: mongoose.Schema.Types.ObjectId, ref: 'site', required: true },
  title: { type: String, required: true, trim: true, maxlength: 160 },
  reference: { type: String, trim: true, maxlength: 60 },
  version: { type: Number, default: 1, min: 1 },
  status: { type: String, enum: RAMS_STATUSES, default: 'Draft' },

  // ── The assessment ──────────────────────────────────────────────────
  scope: { type: String, trim: true, maxlength: 4000 },     // the work it covers
  hazards: { type: String, trim: true, maxlength: 4000 },
  controls: { type: String, trim: true, maxlength: 4000 },  // control measures and method
  ppe: [{ type: String, enum: RAMS_PPE }],
  // Where the full signed document lives, if it is kept elsewhere.
  documentUrl: { type: String, trim: true, maxlength: 500 },

  // ── Builder ─────────────────────────────────────────────────────────
  builder: { type: Boolean, default: false },
  tasks: { type: [ramsTaskRefSchema], default: undefined },
  hazardRows: { type: [ramsHazardSchema], default: undefined },
  checklist: { type: [ramsChecklistSchema], default: undefined },
  sequence: { type: [{ type: String, trim: true, maxlength: 500 }], default: undefined },
  plant: { type: [ramsPlantSchema], default: undefined },
  plantOther: { type: String, trim: true, maxlength: 1000 },
  linkedAssessments: { type: [{ type: String }], default: undefined },
  rescuePlan: { type: String, trim: true, maxlength: 2000 },
  // Set when an admin approved a RAMS they wrote.
  selfApprovalReason: { type: String, trim: true, maxlength: 500 },

  // ── Review ──────────────────────────────────────────────────────────
  reviewFlags: { type: [ramsReviewFlagSchema], default: undefined },
  reviewedAt: { type: Date, default: null },
  reviewedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'user', default: null },
  reviewNote: { type: String, trim: true, maxlength: 500 },
  // The version this one replaces; approving this one supersedes it.
  supersedes: { type: mongoose.Schema.Types.ObjectId, ref: 'rams', default: null },

  // ── Sign-off ────────────────────────────────────────────────────────
  preparedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'user', default: null },
  // Everyone else who saved this draft in the builder: none of them may approve it either.
  editedBy: [{ type: mongoose.Schema.Types.ObjectId, ref: 'user' }],
  approvedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'user', default: null },
  approvedDate: { type: Date, default: null },
  reviewDate: { type: Date, default: null },

  notes: { type: String, trim: true, maxlength: 2000 },
}, {
  timestamps: true,
});

ramsSchema.pre('validate', function (next) {
  if (this.documentUrl && !/^https?:\/\//i.test(this.documentUrl)) {
    return next(new Error('The document link must start with http:// or https://.'));
  }
  if (this.status === 'Approved' && !this.approvedDate) this.approvedDate = new Date();
  next();
});

// A builder RAMS is written and approved only through /rams/build and its
// approval checks: the generic form (findOneAndUpdate) can't touch it.
ramsSchema.pre('findOneAndUpdate', async function () {
  if (this.getOptions().builder) return;
  const doc = await this.model.findOne(this.getQuery()).select('builder').lean();
  if (!doc?.builder) return;
  const err = new mongoose.Error.ValidationError();
  err.addError('status', new mongoose.Error.ValidatorError({
    path: 'status',
    message: 'This RAMS was made with the builder. Edit and approve it there (Open in the builder on its page).',
  }));
  throw err;
});

// Approving a new version, by any route, supersedes the one it replaces.
ramsSchema.post('findOneAndUpdate', async function () {
  const doc = await this.model.findOne(this.getQuery()).select('status supersedes').lean();
  if (doc?.status === 'Approved' && doc.supersedes) {
    await this.model.updateOne({ _id: doc.supersedes, status: 'Approved' }, { $set: { status: 'Superseded' } });
  }
});

ramsSchema.index({ siteId: 1, status: 1 });
ramsSchema.index({ 'tasks.family': 1 });
ramsSchema.index({ supersedes: 1 });
// One draft new version of a RAMS at a time, even when two clicks race.
ramsSchema.index({ supersedes: 1 }, { unique: true, partialFilterExpression: { status: 'Draft', supersedes: { $type: 'objectId' } }, name: 'one_draft_per_supersedes' });
ramsSchema.index({ reviewDate: 1 });

export default {
  modelName: 'rams',
  schema: ramsSchema,
};
