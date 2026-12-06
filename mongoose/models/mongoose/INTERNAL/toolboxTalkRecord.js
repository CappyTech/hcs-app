import mongoose from 'mongoose';
import crypto from 'crypto';

/**
 * A toolbox talk given on a site (RAMS PR 11): which talk (at which
 * version), where, when, who gave it, and who attended. Attendees are ticked
 * by the person giving it from the people planned on the site that day, as
 * for a RAMS briefing: an employee, or a subcontractor firm with the names
 * of the operatives it sent.
 */
const attendeeSchema = new mongoose.Schema({
  employeeId: { type: mongoose.Schema.Types.ObjectId, ref: 'employee', default: null },
  subcontractorId: { type: mongoose.Schema.Types.ObjectId, ref: 'supplier', default: null },
  // The person's or firm's name when given, so the record reads the same later.
  name: { type: String, trim: true, maxlength: 160 },
  // A firm's operatives, as typed.
  operatives: [{ type: String, trim: true, maxlength: 120 }],
}, { _id: false });

const toolboxTalkRecordSchema = new mongoose.Schema({
  uuid: { type: String, unique: true, required: true, default: () => crypto.randomUUID() },
  talkId: { type: mongoose.Schema.Types.ObjectId, ref: 'toolboxTalk', required: true },
  talkVersion: { type: Number, default: 1 },
  talkTitle: { type: String, trim: true, maxlength: 160 },
  siteId: { type: mongoose.Schema.Types.ObjectId, ref: 'site', required: true },
  date: { type: Date, required: true },
  givenBy: { type: mongoose.Schema.Types.ObjectId, ref: 'user', default: null },
  givenByName: { type: String, trim: true, maxlength: 120 },
  attendees: { type: [attendeeSchema], default: [] },
  notes: { type: String, trim: true, maxlength: 1000 },
}, {
  timestamps: true,
});

toolboxTalkRecordSchema.pre('validate', function (next) {
  if (!this.attendees?.length) return next(new Error('Tick who attended.'));
  next();
});

toolboxTalkRecordSchema.index({ siteId: 1, date: -1 });
toolboxTalkRecordSchema.index({ talkId: 1 });

export default {
  modelName: 'toolboxTalkRecord',
  schema: toolboxTalkRecordSchema,
};
