import mongoose from 'mongoose';
import crypto from 'crypto';

/**
 * A shared place alerts are sent to: a Discord channel webhook, an inbox, a
 * phone number or a generic https webhook. Managed on Settings → System →
 * Alerts (alertsController); never through the generic record pages.
 *
 * `target` is the webhook URL (encrypted, encryptionService) for discord and
 * webhook, or the plain address / E.164 number for email and sms. `secret`
 * (encrypted, webhook only) signs the body: X-HCS-Signature.
 */

const KINDS = ['discord', 'email', 'sms', 'webhook'];

const alertDestinationSchema = new mongoose.Schema(
  {
    uuid: { type: String, unique: true, required: true, default: () => crypto.randomUUID() },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    kind: { type: String, enum: KINDS, required: true },
    target: { type: String, required: true },
    secret: { type: String, default: null },
    enabled: { type: Boolean, default: true },
    // Without an explicit route for a type, the destination gets alerts of at
    // least this severity.
    minSeverity: { type: String, enum: ['info', 'warning', 'critical'], default: 'warning' },
    digest: { type: String, enum: ['off', 'daily'], default: 'off' },
    lastDigestAt: { type: Date, default: null },
    lastTestAt: { type: Date, default: null },
    lastTestResult: { type: String, default: null, maxlength: 300 },
  },
  { timestamps: true },
);

export default { modelName: 'alertDestination', schema: alertDestinationSchema, KINDS };
