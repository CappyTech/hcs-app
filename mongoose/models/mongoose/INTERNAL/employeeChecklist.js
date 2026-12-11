import mongoose from 'mongoose';
import crypto from 'crypto';

/**
 * Starter and leaver checklists (HR).
 *
 * One checklist per starter or leaver. Most steps are worked out from the
 * app's own records (checklistService: the right to work card, the linked
 * account, …) and are not stored here. Only the steps the app cannot see are
 * ticked by hand (HAND_STEPS), each keeping who ticked it and when.
 * `completedDate` is stamped by checklistService.syncCompletion once every
 * step for the checklist's type is done; a finished checklist stays finished.
 * Payroll-side steps (P45, final pay) are ticks only: the pay itself is done
 * in payroll.
 */
export const STARTER_STEPS = {
  writtenStatementIssued: 'Written statement of terms issued (day one)',
  rightToWorkChecked: 'Right to work checked and copy kept',
  starterDetailsToPayroll: 'P45 or starter checklist, bank details and NI number to payroll',
  emergencyContact: 'Emergency contact recorded',
  pensionAssessed: 'Assessed for pension auto-enrolment',
  policiesAcknowledged: 'Handbook and policies given and acknowledged',
  inductionDone: 'Company and site induction done',
  ppeIssued: 'PPE issued',
  trainingRecorded: 'Cards and training recorded',
  accountCreated: 'App account created',
};
export const LEAVER_STEPS = {
  resignationRecorded: 'Resignation or notice recorded in writing',
  finalPayToPayroll: 'Final pay and leaving date to payroll',
  holidaySettled: 'Holiday owed or overtaken worked out',
  p45Issued: 'P45 issued',
  kitReturned: 'PPE, tools and keys returned',
  vehicleReturned: 'Vehicle and fuel card returned',
  accountDisabled: 'App and email accounts disabled',
  exitInterview: 'Exit conversation held',
};
export const CHECKLIST_TYPES = ['Starter', 'Leaver'];

// Ticked by hand: the app holds no record that answers these. (Policies: the
// app records which documents a person is assigned, not that they read them.)
export const HAND_STEPS = Object.freeze([
  'pensionAssessed', 'policiesAcknowledged', 'ppeIssued',
  'finalPayToPayroll', 'holidaySettled', 'p45Issued', 'kitReturned', 'exitInterview',
]);

const tickFields = Object.fromEntries(HAND_STEPS.map((k) => [k, {
  at: { type: Date, default: null },
  by: { type: mongoose.Schema.Types.ObjectId, ref: 'user', default: null },
  byName: { type: String, trim: true, maxlength: 120, default: null },
}]));

const employeeChecklistSchema = new mongoose.Schema({
  uuid: { type: String, unique: true, required: true, default: () => crypto.randomUUID() },
  employeeId: { type: mongoose.Schema.Types.ObjectId, ref: 'employee', required: true },
  type: { type: String, enum: CHECKLIST_TYPES, required: true },
  dueDate: { type: Date, default: null }, // start date for a starter, last day for a leaver
  ticks: tickFields,
  notes: { type: String, trim: true, maxlength: 2000 },
  completedDate: { type: Date, default: null },
}, {
  timestamps: true,
});

/** Every stored tick path, for configs that keep them off the generic forms. */
export const TICK_PATHS = Object.freeze(HAND_STEPS.flatMap((k) => ['at', 'by', 'byName'].map((f) => `ticks.${k}.${f}`)));

export function stepsFor(type) {
  return type === 'Leaver' ? LEAVER_STEPS : STARTER_STEPS;
}

employeeChecklistSchema.index({ employeeId: 1, type: 1 });
employeeChecklistSchema.index({ completedDate: 1, dueDate: 1 });

export default {
  modelName: 'employeeChecklist',
  schema: employeeChecklistSchema,
};
