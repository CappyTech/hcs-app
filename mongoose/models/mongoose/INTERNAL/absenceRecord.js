import mongoose from 'mongoose';
import crypto from 'crypto';
import { isSelfCertified } from '../../../services/hrStageService.js';

/**
 * Sickness absence (HR).
 *
 * One record per spell of sickness: the dates, the reason, the fit note and
 * the return-to-work conversation. Attendance can already mark a day "sick";
 * this is the record behind the spell that the law and good practice expect:
 *  - a fit note is needed after 7 calendar days (self-certified before that);
 *  - Statutory Sick Pay starts after 3 waiting days (payroll handles the pay);
 *  - a return-to-work conversation is held when the person comes back.
 *
 * The reason and notes are health data (UK GDPR special category), so the
 * model is an `approveModels` entry of the HR group (HR approve and up only),
 * the audit trail stores those fields as "[redacted]", and single-record
 * reads are logged. Employees read their own.
 *
 * hrComplianceService raises a task when a spell passes 7 days with no fit
 * note, and when someone is back with no return-to-work date recorded.
 */
export const ABSENCE_REASONS = [
  'Cold, flu or infection', 'Stomach upset', 'Back or muscle pain', 'Injury at work', 'Injury outside work',
  'Mental health or stress', 'Medical appointment or procedure', 'Pregnancy-related', 'Other',
];
export const FIT_NOTE_STATUSES = ['not-fit', 'may-be-fit'];
export const HEALTH_FIELDS = ['reason', 'details', 'fitNote', 'returnToWork'];

const absenceRecordSchema = new mongoose.Schema({
  uuid: { type: String, unique: true, required: true, default: () => crypto.randomUUID() },
  employeeId: { type: mongoose.Schema.Types.ObjectId, ref: 'employee', required: true },

  startDate: { type: Date, required: true },
  endDate: { type: Date, default: null }, // none = still off
  reason: { type: String, enum: ABSENCE_REASONS, required: true },
  details: { type: String, trim: true, maxlength: 2000 },
  workRelated: { type: Boolean, default: false }, // also belongs in the accident book
  selfCertified: { type: Boolean, default: false }, // worked out (pre-validate), never asked

  fitNote: {
    receivedDate: { type: Date, default: null },
    status: { type: String, enum: [...FIT_NOTE_STATUSES, null], default: null },
    validUntil: { type: Date, default: null },
    adjustments: { type: String, trim: true, maxlength: 1000 }, // "may be fit" advice
  },

  returnToWork: {
    date: { type: Date, default: null }, // the conversation, not the first day back
    heldBy: { type: String, trim: true, maxlength: 120 },
    notes: { type: String, trim: true, maxlength: 2000 },
  },
}, {
  timestamps: true,
});
absenceRecordSchema.set('auditRedact', HEALTH_FIELDS);

/** Calendar days in the spell, counting both ends (to today while still off). */
export function absenceDays(rec, now = new Date()) {
  if (!rec?.startDate) return 0;
  const end = rec.endDate ? new Date(rec.endDate) : now;
  const start = new Date(rec.startDate);
  const d = Math.floor((Date.UTC(end.getFullYear(), end.getMonth(), end.getDate())
    - Date.UTC(start.getFullYear(), start.getMonth(), start.getDate())) / 864e5) + 1;
  return Math.max(d, 0);
}

/** True when a spell is over 7 calendar days and no fit note is recorded. */
export function needsFitNote(rec, now = new Date()) {
  return absenceDays(rec, now) > 7 && !rec?.fitNote?.receivedDate;
}

/**
 * Bradford factor over a set of spells: S² × D (S = spells, D = days).
 * Used only as a prompt for a conversation, never on its own for a decision.
 */
export function bradfordFactor(records, now = new Date()) {
  const spells = records.length;
  const days = records.reduce((n, r) => n + absenceDays(r, now), 0);
  return spells * spells * days;
}

absenceRecordSchema.pre('validate', function () {
  if (this.startDate && this.endDate && this.endDate < this.startDate) {
    throw new Error('The absence ends before it starts.');
  }
  if (this.fitNote?.receivedDate && !this.fitNote?.status) {
    throw new Error('Say whether the fit note says "not fit" or "may be fit".');
  }
  if (this.returnToWork?.date && !this.endDate) {
    throw new Error('Add the end date before recording the return-to-work conversation.');
  }
  // Up to 7 days with no fit note is self-certified: worked out, not asked.
  this.selfCertified = isSelfCertified(this);
});

absenceRecordSchema.index({ employeeId: 1, startDate: -1 });
absenceRecordSchema.index({ endDate: 1 });

export default {
  modelName: 'absenceRecord',
  schema: absenceRecordSchema,
};
