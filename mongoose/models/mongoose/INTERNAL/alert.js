import mongoose from 'mongoose';
import crypto from 'crypto';

/**
 * One alert group: the first occurrence of an alert type for a subject (an IP,
 * a username, a job) and every repeat folded into it while its window is open.
 * Written by services/alertService.js; read by the alert history page and the
 * daily digest.
 *
 * `foldedSince` counts repeats not yet reported; the sweep sends them as one
 * "×N more" message when the window closes.
 */

const alertSchema = new mongoose.Schema(
  {
    uuid: { type: String, unique: true, required: true, default: () => crypto.randomUUID() },
    typeKey: { type: String, required: true, index: true },
    severity: { type: String, enum: ['info', 'warning', 'critical'], required: true },
    groupKey: { type: String, required: true },
    title: { type: String, required: true, maxlength: 300 },
    text: { type: String, default: '', maxlength: 2000 },
    fields: { type: [{ _id: false, name: String, value: String }], default: () => [] },
    link: { type: String, default: null },
    count: { type: Number, default: 1 },
    foldedSince: { type: Number, default: 0 },
    firstAt: { type: Date, default: () => new Date() },
    lastAt: { type: Date, default: () => new Date() },
    windowEndsAt: { type: Date, required: true },
    open: { type: Boolean, default: true },
    deliveredTo: { type: [String], default: () => [] },
    refType: { type: String, default: null },
    refId: { type: String, default: null },
  },
  { timestamps: true },
);

// One open group per (type, subject): two raises at the same moment can't both
// open one (alertService catches the duplicate and folds instead).
alertSchema.index({ typeKey: 1, groupKey: 1 }, { unique: true, partialFilterExpression: { open: true } });
alertSchema.index({ open: 1, windowEndsAt: 1 });
alertSchema.index({ createdAt: -1 });

export default { modelName: 'alert', schema: alertSchema };
