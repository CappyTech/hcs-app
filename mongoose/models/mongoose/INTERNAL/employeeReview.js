import mongoose from 'mongoose';
import crypto from 'crypto';

/**
 * Reviews (HR): probation reviews, annual appraisals and one-to-ones.
 *
 * A probation review's outcome is copied onto the employee
 * (probation.outcome) by the CRUD afterCreate/afterUpdate hook, so the
 * employee record and the overview agree. `nextReviewDate` drives the
 * review-due reminder in hrComplianceService. Employees read their own.
 */
export const REVIEW_TYPES = ['Probation', 'Annual appraisal', 'One-to-one', 'Return from leave'];
export const REVIEW_OUTCOMES = ['Passed', 'Extended', 'Failed', 'Completed'];

const employeeReviewSchema = new mongoose.Schema({
  uuid: { type: String, unique: true, required: true, default: () => crypto.randomUUID() },
  employeeId: { type: mongoose.Schema.Types.ObjectId, ref: 'employee', required: true },
  type: { type: String, enum: REVIEW_TYPES, required: true },
  reviewDate: { type: Date, required: true },
  reviewer: { type: String, trim: true, maxlength: 120 },
  outcome: { type: String, enum: REVIEW_OUTCOMES, default: 'Completed' },
  objectives: { type: String, trim: true, maxlength: 4000 },
  notes: { type: String, trim: true, maxlength: 4000 },
  nextReviewDate: { type: Date, default: null },
}, {
  timestamps: true,
});

employeeReviewSchema.pre('validate', function (next) {
  const probationOnly = ['Passed', 'Extended', 'Failed'];
  if (this.type !== 'Probation' && probationOnly.includes(this.outcome)) {
    return next(new Error('Passed, extended and failed are outcomes of a probation review.'));
  }
  if (this.type === 'Probation' && this.outcome === 'Extended' && !this.nextReviewDate) {
    return next(new Error('An extended probation needs the date of the next review.'));
  }
  if (this.nextReviewDate && this.reviewDate && this.nextReviewDate < this.reviewDate) {
    return next(new Error('The next review is before this one.'));
  }
  next();
});

employeeReviewSchema.index({ employeeId: 1, reviewDate: -1 });
employeeReviewSchema.index({ nextReviewDate: 1 });

export default {
  modelName: 'employeeReview',
  schema: employeeReviewSchema,
};
