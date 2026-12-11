import mongoose from 'mongoose';
import crypto from 'crypto';
import { payFor, PAY_LABELS } from '../../../services/hrStageService.js';

/**
 * Family and statutory leave (HR).
 *
 * Maternity, paternity, adoption, shared parental, unpaid parental, neonatal
 * care, carer's and bereavement leave: the notice given, the dates, keeping-
 * in-touch days and which statutory pay applies (payroll pays it). Pregnancy
 * and caring details are sensitive, so this is an `approveModels` entry of
 * the HR group, its notes are kept out of the audit trail, and employees read
 * their own.
 *
 * Limits checked here are the statutory maximums for the leave itself; pay
 * eligibility (service, earnings) is payroll's call, not this record's.
 */
export const FAMILY_LEAVE_TYPES = [
  'Maternity', 'Paternity', 'Adoption', 'Shared parental', 'Parental (unpaid)',
  'Neonatal care', "Carer's", 'Parental bereavement', 'Bereavement',
];
export const STATUTORY_PAY = ['SMP', 'SPP', 'SAP', 'ShPP', 'SNCP', 'SPBP', 'None', 'Not decided'];

// Statutory maximum length of one period, in weeks.
export const MAX_WEEKS = {
  Maternity: 52, Adoption: 52, Paternity: 2, 'Shared parental': 50,
  'Parental (unpaid)': 4, // per year, per child
  'Neonatal care': 12, "Carer's": 1, 'Parental bereavement': 2,
};
// Keeping-in-touch days allowed without ending the leave.
export const MAX_KIT_DAYS = { Maternity: 10, Adoption: 10, 'Shared parental': 20 };

const familyLeaveSchema = new mongoose.Schema({
  uuid: { type: String, unique: true, required: true, default: () => crypto.randomUUID() },
  employeeId: { type: mongoose.Schema.Types.ObjectId, ref: 'employee', required: true },
  type: { type: String, enum: FAMILY_LEAVE_TYPES, required: true },

  // Expected week of childbirth / placement date, where it applies.
  dueDate: { type: Date, default: null },
  noticeReceivedDate: { type: Date, default: null },
  startDate: { type: Date, required: true },
  endDate: { type: Date, default: null },
  expectedReturnDate: { type: Date, default: null },

  statutoryPay: { type: String, enum: STATUTORY_PAY, default: 'Not decided' },
  kitDaysUsed: { type: Number, min: 0, default: 0 },
  notes: { type: String, trim: true, maxlength: 2000 },
}, {
  timestamps: true,
});
// The type and due date say who is pregnant or adopting: kept out of the
// audit trail too, which people without HR approve may read.
familyLeaveSchema.set('auditRedact', ['notes', 'type', 'dueDate']);

familyLeaveSchema.pre('validate', function () {
  // The last day off: the end date, or the day before the expected return.
  const lastDay = this.endDate || (this.expectedReturnDate ? new Date(this.expectedReturnDate.getTime() - 864e5) : null);
  if (this.startDate && lastDay) {
    if (lastDay < this.startDate) throw new Error('The leave ends before it starts.');
    const max = MAX_WEEKS[this.type];
    // Both ends count: 2 weeks' paternity leave from a Monday ends on the
    // Sunday 13 days later (it used to let a 15th day through).
    const weeks = ((lastDay - this.startDate) / 864e5 + 1) / 7;
    if (max && weeks > max) {
      throw new Error(`${this.type} leave is at most ${max} week${max === 1 ? '' : 's'} in one period.`);
    }
  }
  if (this.statutoryPay && !payFor(this.type).includes(this.statutoryPay)) {
    throw new Error(`${PAY_LABELS[this.statutoryPay] || this.statutoryPay} does not apply to ${this.type} leave.`);
  }
  const kit = MAX_KIT_DAYS[this.type];
  if (this.kitDaysUsed > (kit ?? 0)) {
    throw new Error(kit
      ? `${this.type} leave allows up to ${kit} keeping-in-touch days.`
      : `${this.type} leave has no keeping-in-touch days.`);
  }
});

familyLeaveSchema.index({ employeeId: 1, startDate: -1 });
familyLeaveSchema.index({ endDate: 1 });

export default {
  modelName: 'familyLeave',
  schema: familyLeaveSchema,
};
