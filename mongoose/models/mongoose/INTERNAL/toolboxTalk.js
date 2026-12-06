import mongoose from 'mongoose';
import crypto from 'crypto';

/**
 * Toolbox talk library (RAMS PR 11): short safety talks, written like the
 * company's policies (contentHtml, edited in the same editor) and given on
 * site to the people planned there that day.
 *
 * Draft → Published → Retired. Only published talks are suggested or given.
 * Saving a published talk's text makes a new version; records keep the
 * version and title they were given at.
 *
 * matchWords and months drive the suggestions (toolboxTalkService): words
 * found in a site's approved RAMS, and the season.
 */
export const TALK_STATUSES = ['Draft', 'Published', 'Retired'];

const toolboxTalkSchema = new mongoose.Schema({
  uuid: { type: String, unique: true, required: true, default: () => crypto.randomUUID() },
  title: { type: String, required: true, trim: true, maxlength: 160 },
  summary: { type: String, trim: true, maxlength: 300 },
  contentHtml: { type: String, default: '' },
  keyPoints: [{ type: String, trim: true, maxlength: 200 }],
  matchWords: [{ type: String, trim: true, lowercase: true, maxlength: 40 }],
  months: [{ type: Number, min: 1, max: 12 }],
  status: { type: String, enum: TALK_STATUSES, default: 'Draft' },
  version: { type: Number, default: 1, min: 1 },
  // Set for talks added from the starter set, so each is added once.
  starterKey: { type: String, default: undefined },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'user', default: null },
  updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'user', default: null },
}, {
  timestamps: true,
});

toolboxTalkSchema.index({ status: 1 });
toolboxTalkSchema.index({ starterKey: 1 }, { unique: true, sparse: true });

export default {
  modelName: 'toolboxTalk',
  schema: toolboxTalkSchema,
};
