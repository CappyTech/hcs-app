import mongoose from 'mongoose';

/**
 * How the company has shaped the app (Customise mode), one document per
 * version. Append-only: a change, an undo and "go back to how it was" all add
 * a new version holding the whole setup, so every earlier state can always be
 * returned to and nothing is ever lost.
 *
 * `pack` is the starter pack layer, `company` the owner's own changes; both
 * use the format described in companyConfigService. The newest version is the
 * one in force.
 */
const companyConfigVersionSchema = new mongoose.Schema(
  {
    number: { type: Number, required: true, unique: true, index: true },
    pack: { type: mongoose.Schema.Types.Mixed, default: () => ({}) },
    company: { type: mongoose.Schema.Types.Mixed, default: () => ({}) },
    // The starter packs the pack layer was built from (phase 4c), each
    // { id, version, auto } (auto: brought in because another pack needs it).
    packs: { type: [mongoose.Schema.Types.Mixed], default: () => [] },
    // What changed, in the words the history list shows ("Renamed Sites to Jobs").
    summary: { type: String, default: '' },
    // 'change' | 'undo' | 'restore' | 'pack'
    kind: { type: String, default: 'change' },
    // The version an undo or restore copied.
    restoredFrom: { type: Number, default: null },
    byName: { type: String, default: '' },
    byId: { type: mongoose.Schema.Types.ObjectId, ref: 'user', default: null },
  },
  { collection: 'companyconfigversions', timestamps: true, minimize: false },
);

export default {
  modelName: 'companyConfigVersion',
  schema: companyConfigVersionSchema,
};
