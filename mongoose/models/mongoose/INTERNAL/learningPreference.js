import mongoose from 'mongoose';

/**
 * One person's learning state: whether learning mode is on, which job and
 * step they are on, the jobs they finished and the tips they dismissed.
 * Ids are only references into learningConfig; learningPreferenceService
 * resolves them again on every read, so a stale id never shows anything.
 */
const learningPreferenceSchema = new mongoose.Schema({
  userId: { type: mongoose.Schema.Types.ObjectId, ref: 'user', required: true, unique: true },
  enabled: { type: Boolean, default: false },
  activeJob: { type: String, default: null },
  activeStep: { type: String, default: null },
  completedJobs: { type: [String], default: [] },
  dismissedTips: { type: [String], default: [] },
}, {
  timestamps: true,
});

export default {
  modelName: 'learningPreference',
  schema: learningPreferenceSchema,
};
