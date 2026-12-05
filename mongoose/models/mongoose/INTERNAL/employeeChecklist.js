import mongoose from 'mongoose';
import crypto from 'crypto';

/**
 * Starter and leaver checklists (HR).
 *
 * One checklist per starter or leaver, with a tick per step. Each step is a
 * Boolean so the generic form shows it as a checkbox; `completedDate` is set
 * when every step for the checklist's type is ticked (pre-validate).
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

const stepFields = Object.fromEntries(
  [...Object.keys(STARTER_STEPS), ...Object.keys(LEAVER_STEPS)].map((k) => [k, { type: Boolean, default: false }]),
);

const employeeChecklistSchema = new mongoose.Schema({
  uuid: { type: String, unique: true, required: true, default: () => crypto.randomUUID() },
  employeeId: { type: mongoose.Schema.Types.ObjectId, ref: 'employee', required: true },
  type: { type: String, enum: CHECKLIST_TYPES, required: true },
  dueDate: { type: Date, default: null }, // start date for a starter, last day for a leaver
  ...stepFields,
  notes: { type: String, trim: true, maxlength: 2000 },
  completedDate: { type: Date, default: null },
}, {
  timestamps: true,
});

export function stepsFor(type) {
  return type === 'Leaver' ? LEAVER_STEPS : STARTER_STEPS;
}

/** Steps for this checklist's type that are not ticked yet. */
export function outstandingSteps(doc) {
  return Object.keys(stepsFor(doc?.type)).filter((k) => !doc?.[k]);
}

employeeChecklistSchema.pre('validate', function (next) {
  const done = outstandingSteps(this).length === 0;
  if (done && !this.completedDate) this.completedDate = new Date();
  if (!done) this.completedDate = null;
  next();
});

employeeChecklistSchema.index({ employeeId: 1, type: 1 });
employeeChecklistSchema.index({ completedDate: 1, dueDate: 1 });

export default {
  modelName: 'employeeChecklist',
  schema: employeeChecklistSchema,
};
