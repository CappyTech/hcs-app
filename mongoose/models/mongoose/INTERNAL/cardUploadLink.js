import mongoose from 'mongoose';
import crypto from 'crypto';

/**
 * A one-time card upload link (RAMS PR 12): sent to a subcontractor firm so
 * it can upload its operatives' cards (a photo of each, with the type,
 * number and expiry) without an account. Each card becomes a training
 * record of the firm's, not checked until someone in the company has looked
 * at it (/cards/check).
 *
 * Only the token's sha256 is stored. The link lasts LINK_DAYS and is spent
 * by the first upload (usedAt), or cancelled early (cancelledAt).
 */
const cardUploadLinkSchema = new mongoose.Schema({
  uuid: { type: String, unique: true, required: true, default: () => crypto.randomUUID() },
  subcontractorId: { type: mongoose.Schema.Types.ObjectId, ref: 'supplier', required: true },
  firmName: { type: String, trim: true, maxlength: 160 },
  // The site it was made for, if any: shown to the firm.
  siteId: { type: mongoose.Schema.Types.ObjectId, ref: 'site', default: null },
  tokenHash: { type: String, select: false, required: true },
  expiresAt: { type: Date, required: true },
  usedAt: { type: Date, default: null },
  cancelledAt: { type: Date, default: null },
  recordCount: { type: Number, default: 0 },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'user', default: null },
}, {
  timestamps: true,
});

cardUploadLinkSchema.index({ tokenHash: 1 });
cardUploadLinkSchema.index({ subcontractorId: 1, createdAt: -1 });

export default {
  modelName: 'cardUploadLink',
  schema: cardUploadLinkSchema,
};
