import mongoose from 'mongoose';
import crypto from 'crypto';
import { caseStatus, outcomesFor } from '../../../services/hrStageService.js';

/**
 * Disciplinary, grievance and capability cases (HR).
 *
 * Follows the stages of the Acas Code of Practice: raised → investigation →
 * hearing (with the right to be accompanied) → outcome → appeal → closed.
 * A warning carries the date it expires. Conduct records are confidential,
 * so this is an `approveModels` entry of the HR group, the summary and
 * findings are kept out of the audit trail, and employees have no access
 * through the app (they get their letters directly).
 */
export const HR_CASE_TYPES = ['Disciplinary', 'Grievance', 'Capability', 'Other'];
export const HR_CASE_STATUSES = ['Raised', 'Investigating', 'Hearing arranged', 'Outcome given', 'Appeal', 'Closed'];
export const HR_CASE_OUTCOMES = [
  'No action', 'Informal warning', 'First written warning', 'Final written warning', 'Dismissal',
  'Upheld', 'Partly upheld', 'Not upheld', 'Withdrawn',
];
export const WARNING_OUTCOMES = ['First written warning', 'Final written warning'];
export const CONFIDENTIAL_FIELDS = ['summary', 'investigationFindings', 'outcomeReasons', 'appealOutcome'];

const hrCaseSchema = new mongoose.Schema({
  uuid: { type: String, unique: true, required: true, default: () => crypto.randomUUID() },
  employeeId: { type: mongoose.Schema.Types.ObjectId, ref: 'employee', required: true },
  type: { type: String, enum: HR_CASE_TYPES, required: true },
  status: { type: String, enum: HR_CASE_STATUSES, default: 'Raised' },

  raisedDate: { type: Date, required: true },
  summary: { type: String, required: true, trim: true, maxlength: 4000 },

  investigator: { type: String, trim: true, maxlength: 120 },
  investigationFindings: { type: String, trim: true, maxlength: 4000 },

  hearingDate: { type: Date, default: null },
  hearingChair: { type: String, trim: true, maxlength: 120 },
  companion: { type: String, trim: true, maxlength: 120 }, // colleague or union rep

  outcome: { type: String, enum: [...HR_CASE_OUTCOMES, null], default: null },
  outcomeDate: { type: Date, default: null },
  outcomeReasons: { type: String, trim: true, maxlength: 4000 },
  warningExpiryDate: { type: Date, default: null },

  appealDate: { type: Date, default: null },
  appealOutcome: { type: String, trim: true, maxlength: 2000 },
  closedDate: { type: Date, default: null },
}, {
  timestamps: true,
});
// The outcome (a warning, a dismissal) and who sat on the case are as
// confidential in the audit trail as the reasons.
hrCaseSchema.set('auditRedact', [...CONFIDENTIAL_FIELDS, 'outcome', 'investigator', 'hearingChair', 'companion']);

hrCaseSchema.pre('validate', function () {
  if (this.outcome && !this.outcomeDate) {
    throw new Error('Add the date the outcome was given.');
  }
  if (WARNING_OUTCOMES.includes(this.outcome) && !this.warningExpiryDate) {
    throw new Error('A written warning needs the date it expires.');
  }
  if (this.outcome && !outcomesFor(this.type).includes(this.outcome)) {
    throw new Error(`"${this.outcome}" is not an outcome of a ${String(this.type).toLowerCase()} case.`);
  }
  // Where the case stands is worked out from what is recorded, never picked.
  this.status = caseStatus(this);
  if (this.outcomeDate && this.raisedDate && this.outcomeDate < this.raisedDate) {
    throw new Error('The outcome date is before the case was raised.');
  }
});

hrCaseSchema.index({ employeeId: 1, raisedDate: -1 });
hrCaseSchema.index({ status: 1 });

export default {
  modelName: 'hrCase',
  schema: hrCaseSchema,
};
