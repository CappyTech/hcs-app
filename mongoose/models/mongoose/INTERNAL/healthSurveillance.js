import mongoose from 'mongoose';
import crypto from 'crypto';

/**
 * Health surveillance (Health & Safety).
 *
 * Checks the law requires for people exposed to a risk at work: hand-arm
 * vibration (HAVS) from breakers, strimmers and compactors; skin checks for
 * cement and chemicals; hearing for noise; lung function for dusts such as
 * silica. One record per check, with its outcome and when the next is due.
 *
 * Outcomes are health data: this is an `approveModels` entry of the Health &
 * Safety group (H&S approve and up), the outcome detail is kept out of the
 * audit trail, single reads are logged, and employees read their own.
 * healthSafetyComplianceService reminds before `nextDueDate`.
 */
export const SURVEILLANCE_TYPES = [
  'Hand-arm vibration (HAVS)', 'Skin', 'Hearing (audiometry)', 'Lung function / respiratory',
  'Night worker assessment', 'Other',
];
export const SURVEILLANCE_OUTCOMES = ['Fit', 'Fit with restrictions', 'Referred', 'Unfit for this work'];
export const HEALTH_FIELDS = ['outcome', 'restrictions', 'notes'];

const healthSurveillanceSchema = new mongoose.Schema({
  uuid: { type: String, unique: true, required: true, default: () => crypto.randomUUID() },
  employeeId: { type: mongoose.Schema.Types.ObjectId, ref: 'employee', required: true },
  type: { type: String, enum: SURVEILLANCE_TYPES, required: true },
  checkDate: { type: Date, required: true },
  provider: { type: String, trim: true, maxlength: 120 }, // occupational health provider
  outcome: { type: String, enum: SURVEILLANCE_OUTCOMES, required: true },
  restrictions: { type: String, trim: true, maxlength: 1000 },
  nextDueDate: { type: Date, default: null },
  notes: { type: String, trim: true, maxlength: 2000 },
}, {
  timestamps: true,
});
healthSurveillanceSchema.set('auditRedact', HEALTH_FIELDS);

healthSurveillanceSchema.pre('validate', function (next) {
  if (this.outcome === 'Fit with restrictions' && !this.restrictions) {
    return next(new Error('Say what the restrictions are.'));
  }
  if (this.nextDueDate && this.checkDate && this.nextDueDate < this.checkDate) {
    return next(new Error('The next check is before this one.'));
  }
  next();
});

healthSurveillanceSchema.index({ employeeId: 1, checkDate: -1 });
healthSurveillanceSchema.index({ nextDueDate: 1 });

export default {
  modelName: 'healthSurveillance',
  schema: healthSurveillanceSchema,
};
