import mongoose from 'mongoose';
import crypto from 'crypto';

/**
 * Where one alert type goes. With `useDefaults` on (or no row at all) the
 * type goes to every enabled destination whose minimum severity it meets;
 * with it off, only to `destinationIds` (alertDestination uuids).
 */

const alertRouteSchema = new mongoose.Schema(
  {
    uuid: { type: String, unique: true, required: true, default: () => crypto.randomUUID() },
    typeKey: { type: String, required: true, unique: true, trim: true, lowercase: true },
    useDefaults: { type: Boolean, default: true },
    destinationIds: { type: [String], default: () => [] },
  },
  { timestamps: true },
);

export default { modelName: 'alertRoute', schema: alertRouteSchema };
