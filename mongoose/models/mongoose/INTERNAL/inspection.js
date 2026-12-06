import mongoose from 'mongoose';
import crypto from 'crypto';
import { INSPECTION_TYPE_KEYS } from '../../../config/inspectionTypesConfig.js';

/**
 * One inspection of an inspectionItem (RAMS PR 10). A pass confirms every
 * line of the type's checklist; a fail names the lines that failed, says
 * what is wrong, and can carry a photo. The report holds what Schedule 7 of
 * the Work at Height Regulations and CDM reg 24 ask for: where, what, when,
 * who (name and job), what was found and what was done about it.
 *
 * The photo is re-encoded (no location or other metadata) and never read by
 * list pages: select: false.
 */
const inspectionSchema = new mongoose.Schema({
  uuid: { type: String, unique: true, required: true, default: () => crypto.randomUUID() },
  itemId: { type: mongoose.Schema.Types.ObjectId, ref: 'inspectionItem', required: true },
  siteId: { type: mongoose.Schema.Types.ObjectId, ref: 'site', required: true },
  type: { type: String, enum: INSPECTION_TYPE_KEYS, required: true },
  // Copied from the item, so the report reads the same if it is renamed.
  itemLabel: { type: String, trim: true, maxlength: 120 },

  inspectedAt: { type: Date, required: true },
  inspectedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'user', default: null },
  inspectorName: { type: String, trim: true, maxlength: 120 },
  inspectorRole: { type: String, trim: true, maxlength: 120 },

  result: { type: String, enum: ['pass', 'fail'], required: true },
  // Checklist keys that failed (empty on a pass).
  failed: { type: [String], default: undefined },
  notes: { type: String, trim: true, maxlength: 2000 },
  takenOutOfUse: { type: Boolean, default: false },
  // The task raised for a fail.
  taskSystemKey: { type: String, default: null },

  photo: {
    type: new mongoose.Schema({ data: Buffer, mime: String }, { _id: false }),
    select: false,
    default: undefined,
  },
  hasPhoto: { type: Boolean, default: false },
}, {
  timestamps: true,
});

inspectionSchema.pre('validate', function (next) {
  if (this.result === 'fail' && !(this.notes || '').trim()) {
    return next(new Error('Say what is wrong.'));
  }
  next();
});

inspectionSchema.index({ itemId: 1, inspectedAt: -1 });
inspectionSchema.index({ siteId: 1, inspectedAt: -1 });

export default {
  modelName: 'inspection',
  schema: inspectionSchema,
};
