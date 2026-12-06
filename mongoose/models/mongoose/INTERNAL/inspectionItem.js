import mongoose from 'mongoose';
import crypto from 'crypto';
import { INSPECTION_TYPE_KEYS } from '../../../config/inspectionTypesConfig.js';

/**
 * Something on a site that is inspected (RAMS PR 10): a scaffold, an
 * excavation, a ladder, a MEWP or a piece of plant. Its type
 * (inspectionTypesConfig) sets how often and the checklist.
 *
 *   in-use       inspections are due
 *   out-of-use   a failed inspection took it out of use; a passing one
 *                puts it back
 *   removed      off the site; kept for its inspection history
 */
export const ITEM_STATUSES = ['in-use', 'out-of-use', 'removed'];

const inspectionItemSchema = new mongoose.Schema({
  uuid: { type: String, unique: true, required: true, default: () => crypto.randomUUID() },
  siteId: { type: mongoose.Schema.Types.ObjectId, ref: 'site', required: true },
  type: { type: String, enum: INSPECTION_TYPE_KEYS, required: true },
  // Which one: "East elevation scaffold", "Trench for drainage run", "JCB 3CX".
  label: { type: String, trim: true, maxlength: 120, required: true },
  // Plant from the fleet, when it is one of ours.
  vehicleId: { type: mongoose.Schema.Types.ObjectId, ref: 'vehicle', default: null },
  status: { type: String, enum: ITEM_STATUSES, default: 'in-use' },
  // The latest inspection, kept here so a day's due list is one query.
  lastInspectedAt: { type: Date, default: null },
  lastResult: { type: String, enum: ['pass', 'fail', null], default: null },
  addedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'user', default: null },
  removedAt: { type: Date, default: null },
}, {
  timestamps: true,
});

inspectionItemSchema.index({ siteId: 1, status: 1 });

export default {
  modelName: 'inspectionItem',
  schema: inspectionItemSchema,
};
