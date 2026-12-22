// mongoose/models/mongoose/PAPERLESS/NotificationLog.js
//
// Every document notification hcs-app sends (or, in shadow mode, would send).
// Paperless migration H2: the partial unique index on (paperlessId, kind) for
// one-shot kinds is what replaces the `notified/*` tags — "exactly once" is a
// database guarantee, not a tag convention. Invoice re-sends (`invoice_resend`)
// are logged every time and are not unique.
//
// Kinds `john` and `john_resend` were renamed `invoice` and `invoice_resend`
// (the wording is configurable, not a person's name); notificationLogService
// migrateLegacyKinds() renames stored rows at startup.
import mongoose from 'mongoose';

//
// Document approval (6.227.0): `approval_request_*` ask for approval once;
// `approval_request_resend`, `approved` and `rejected` are logged every time.
// `invoice`, `invoice_resend` and `statement` are no longer fired, but stay
// so rows already written still validate.

/** Kinds that may be sent at most once per document. */
export const ONE_SHOT_KINDS = ['new_doc', 'invoice', 'kashflow', 'statement', 'credit_note', 'approval_request_invoice', 'approval_request_statement'];
/** Kinds logged on every send. */
export const REPEATABLE_KINDS = ['invoice_resend', 'approval_request_resend', 'approved', 'rejected'];
/** Old kind names still found in rows written before the rename. */
export const LEGACY_KINDS = { john: 'invoice', john_resend: 'invoice_resend' };

const ActorSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, default: null },
  name: { type: String, default: null },
}, { _id: false });

const ChannelResultSchema = new mongoose.Schema({
  channel: { type: String, enum: ['email', 'discord'] },
  status: { type: String, enum: ['sent', 'shadow', 'skipped', 'failed'] },
  to: { type: String, default: null },
  // Email only: the subject as sent (the wording can be edited later)
  subject: { type: String, default: null },
  error: { type: String, default: null },
  at: Date,
}, { _id: false });

const NotificationLogSchema = new mongoose.Schema({
  paperlessId: { type: Number, required: true, index: true },
  kind: { type: String, enum: [...ONE_SHOT_KINDS, ...REPEATABLE_KINDS], required: true },
  // Set from kind on validate; the unique index only covers one-shot rows
  oneShot: { type: Boolean, required: true },
  // claimed → sent | shadow | failed; `recorded` = historical entry from the H7 backfill
  status: { type: String, enum: ['claimed', 'sent', 'shadow', 'failed', 'recorded'], default: 'claimed', index: true },
  mode: { type: String, enum: ['shadow', 'live', null], default: null },
  // app = an hcs-app action; paperless = hcs-app following a Paperless tag
  // change before cutover (H6); backfill = the H7 migration
  source: { type: String, enum: ['app', 'paperless', 'backfill'], default: 'app' },
  channels: { type: [ChannelResultSchema], default: [] },
  triggeredBy: { type: ActorSchema, default: null },
  error: { type: String, default: null },
  // Live sends that failed are retried by the paperless-notification-retry job
  attempts: { type: Number, default: 0 },
  // Fill-in values passed with the notice (e.g. approver, reason), so a retry
  // rebuilds the same message
  values: { type: mongoose.Schema.Types.Mixed, default: null },
  lastAttemptAt: { type: Date, default: null },
}, { timestamps: true });

NotificationLogSchema.pre('validate', function setOneShot() {
  this.oneShot = ONE_SHOT_KINDS.includes(this.kind);
});

// Partial: only one-shot rows are unique, so invoice_resend can repeat.
// $eq on a boolean works as a partial filter on every supported MongoDB version.
NotificationLogSchema.index(
  { paperlessId: 1, kind: 1 },
  { unique: true, partialFilterExpression: { oneShot: true }, name: 'one_shot_per_document' },
);

export default {
  modelName: 'NotificationLog',
  schema: NotificationLogSchema,
};
