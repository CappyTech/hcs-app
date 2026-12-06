import mongoose from 'mongoose';
import crypto from 'crypto';

/**
 * RAMS briefing (Health & Safety, phase 5c): one person was briefed on an
 * approved RAMS and signed to say they understood it. `siteId` copies the
 * RAMS's site so a project-scoped grant can filter on it. Recorded on
 * /rams/brief (Site Managers and Supervisors on their own sites).
 *
 * The person then confirms on their own phone (ramsSignService): signed in
 * on /my-rams, or through a one-time link (/sign-rams). Only the link's hash
 * is kept, and only until it is used or runs out. With no confirmation the
 * briefer's record stands on its own, for anyone without a phone.
 */

/** How the person confirmed: signed in to their own account, or a one-time link. */
export const CONFIRMED_VIA = ['account', 'link'];

/** How the RAMS was got across, for people who don't read English well. */
export const EXPLAINED_HOW = ['Read through together', 'Demonstration', 'Interpreter', 'Translated copy', 'Pictures and diagrams'];

const ramsBriefingSchema = new mongoose.Schema({
  uuid: { type: String, unique: true, required: true, default: () => crypto.randomUUID() },

  ramsId: { type: mongoose.Schema.Types.ObjectId, ref: 'rams', required: true },
  siteId: { type: mongoose.Schema.Types.ObjectId, ref: 'site', required: true },
  ramsVersion: { type: Number, default: 1 },

  employeeId: { type: mongoose.Schema.Types.ObjectId, ref: 'employee', default: null },
  subcontractorId: { type: mongoose.Schema.Types.ObjectId, ref: 'supplier', default: null },
  // A subcontractor's operative with no record of their own (with subcontractorId).
  personName: { type: String, trim: true, maxlength: 120 },

  date: { type: Date, required: true },
  briefedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'user', default: null },
  explainedHow: { type: [{ type: String, enum: EXPLAINED_HOW }], default: undefined },
  // The language, or the interpreter's name.
  explainedNote: { type: String, trim: true, maxlength: 200 },
  notes: { type: String, trim: true, maxlength: 1000 },

  // The person's own confirmation that they read and understood this version.
  confirmedAt: { type: Date, default: null },
  confirmedVia: { type: String, enum: [...CONFIRMED_VIA, null], default: null },
  confirmedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'user', default: null },
  // The name typed on a one-time link, as their signature.
  confirmedName: { type: String, trim: true, maxlength: 120 },

  // One-time link: sha256 of the token, never the token. Not read by generic pages.
  signTokenHash: { type: String, select: false, default: undefined },
  signTokenExpires: { type: Date, select: false, default: undefined },
}, {
  timestamps: true,
});

ramsBriefingSchema.pre('validate', function (next) {
  if (this.employeeId && this.subcontractorId) {
    return next(new Error('A briefing is for an employee or a subcontractor, not both.'));
  }
  if (!this.employeeId && !this.subcontractorId) {
    return next(new Error('Choose the employee or subcontractor who was briefed.'));
  }
  next();
});

ramsBriefingSchema.index({ ramsId: 1, date: -1 });
ramsBriefingSchema.index({ siteId: 1 });
ramsBriefingSchema.index({ employeeId: 1 });
ramsBriefingSchema.index({ subcontractorId: 1 });
ramsBriefingSchema.index({ signTokenHash: 1 }, { sparse: true });

export default {
  modelName: 'ramsBriefing',
  schema: ramsBriefingSchema,
};
