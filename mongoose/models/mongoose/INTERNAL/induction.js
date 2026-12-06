import mongoose from 'mongoose';
import crypto from 'crypto';

/**
 * Inductions (Health & Safety, phase 5b; split in RAMS PR 9).
 *
 * Two kinds:
 *   • company: once per person, no site: the company's rules that hold
 *     everywhere (policy, reporting, drugs and alcohol, stopping work).
 *   • site: short, per site: that site's rules, emergency arrangements and
 *     hazards. Records from before the split have no `kind` and are site
 *     inductions.
 * The person is an employee or a CIS subcontractor; `personName` names an
 * operative a subcontractor firm sends. Site Managers and Supervisors record
 * inductions through /inductions/record, which checks the site; the Health &
 * Safety area records them anywhere through the generic pages.
 *
 * `expiryDate` is when a re-induction is due (optional): until then a
 * returning worker isn't inducted again. healthSafetyComplianceService
 * reminds before it. `acknowledged` is the person's signature: ticked by the
 * inductor for a paper sheet, or given by the person themselves when they
 * confirm a planned day (siteSignInService), which also stamps when and how.
 */
export const INDUCTION_KINDS = ['site', 'company'];

/** Covered once, in the company induction. */
export const COMPANY_INDUCTION_TOPICS = [
  'Health and safety policy', 'Accident, near-miss and hazard reporting',
  'Drugs and alcohol', 'PPE issue and care', 'Cards, training and competence',
  'Welfare, hours and fatigue', 'Stopping unsafe work', 'Raising concerns',
];

/** Covered on each site, in the short site induction. */
export const INDUCTION_TOPICS = [
  'Site rules and welfare', 'Emergency and fire procedures', 'First aid',
  'PPE', 'Site hazards', 'RAMS briefed', 'Plant, tools and permits',
  'Environment and waste',
];

const inductionSchema = new mongoose.Schema({
  uuid: { type: String, unique: true, required: true, default: () => crypto.randomUUID() },

  kind: { type: String, enum: INDUCTION_KINDS, default: 'site' },

  // ── Where (a site induction only) ───────────────────────────────────
  siteId: {
    type: mongoose.Schema.Types.ObjectId, ref: 'site', default: null,
    required: [function () { return this.kind !== 'company'; }, 'Choose the site.'],
  },

  // ── Who ─────────────────────────────────────────────────────────────
  employeeId: { type: mongoose.Schema.Types.ObjectId, ref: 'employee', default: null },
  subcontractorId: { type: mongoose.Schema.Types.ObjectId, ref: 'supplier', default: null },
  personName: { type: String, trim: true, maxlength: 120 },

  // ── The induction ───────────────────────────────────────────────────
  date: { type: Date, required: true },
  inductedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'user', default: null },
  topics: [{ type: String, enum: [...COMPANY_INDUCTION_TOPICS, ...INDUCTION_TOPICS] }],
  // The person signed or otherwise confirmed they understood it.
  acknowledged: { type: Boolean, default: false },
  // Set when the person confirmed it themselves (signed in, on confirming a day).
  acknowledgedAt: { type: Date, default: null },
  acknowledgedVia: { type: String, enum: ['account', null], default: null },
  acknowledgedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'user', default: null },
  // Re-induction due (none = doesn't need one).
  expiryDate: { type: Date, default: null },

  notes: { type: String, trim: true, maxlength: 2000 },
}, {
  timestamps: true,
});

inductionSchema.pre('validate', function (next) {
  if (this.employeeId && this.subcontractorId) {
    return next(new Error('An induction is for an employee or a subcontractor, not both.'));
  }
  if (!this.employeeId && !this.subcontractorId) {
    return next(new Error('Choose the employee or subcontractor who was inducted.'));
  }
  if (this.kind === 'company' && this.siteId) {
    return next(new Error('A company induction is not for one site. Record a site induction instead.'));
  }
  if (this.date && this.expiryDate && this.expiryDate < this.date) {
    return next(new Error('The re-induction date is before the induction.'));
  }
  next();
});

inductionSchema.index({ siteId: 1, date: -1 });
inductionSchema.index({ employeeId: 1, kind: 1 });
inductionSchema.index({ subcontractorId: 1, kind: 1 });
inductionSchema.index({ expiryDate: 1 });

export default {
  modelName: 'induction',
  schema: inductionSchema,
};
