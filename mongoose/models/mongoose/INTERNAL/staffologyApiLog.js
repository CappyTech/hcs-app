import mongoose from 'mongoose';

// hcs-app's own calls to the Staffology API (connection Test, payslips).
// hcs-sync logs its calls in the STAFFOLOGY database (staffologyapilogs); the
// /logs/staffology page shows both. One row per call: 'response' or 'error'.
// Bodies are summarised (shape only, never payroll values); the key is never stored.
const staffologyApiLogSchema = new mongoose.Schema({
  direction: { type: String, enum: ['request', 'response', 'error'], required: true, index: true },
  method:    { type: String, uppercase: true },
  url:       { type: String },
  status:    { type: Number, index: true },
  requestBody:  { type: mongoose.Schema.Types.Mixed },
  responseBody: { type: mongoose.Schema.Types.Mixed },
  errorMessage: { type: String },
  durationMs:   { type: Number },
}, {
  timestamps: true,
  capped: { size: 10 * 1024 * 1024, max: 5000 }, // 10 MB / 5 k docs rolling window
});

export default { modelName: 'staffologyApiLog', schema: staffologyApiLogSchema };
