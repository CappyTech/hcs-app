import mongoose from 'mongoose';

/**
 * Security audit trail — authentication and account-security events, kept
 * separate from the application log so they survive log rotation and can be
 * reviewed/filtered at /admin/security-events.
 * Documents expire automatically after 400 days (~13 months) to bound growth
 * while covering an annual audit cycle.
 */

const EVENT_TYPES = [
  'login_success',
  'login_failed',
  'account_locked',
  'logout',
  'password_changed',
  'password_reset_requested',
  'password_reset_completed',
  'totp_enabled',
  'totp_disabled',
  'backup_codes_regenerated',
  'passkey_added',
  'passkey_removed',
  'sessions_revoked',
  'role_changed',
  'email_changed',
  'sso_token_issued',
  'sso_token_denied',
  // Bank reconciliation (bankController)
  'bank_match_confirmed',
  'bank_match_bulk_confirmed',
  'bank_match_rejected',
  'bank_match_unconfirmed',
  'bank_lines_pulled_live',
  'staffology_pulled_live',
  'bank_rule_created',
  'bank_rule_updated',
  'bank_rule_autoconfirm',
  'bank_rule_deleted',
  'bank_rules_seeded',
  'bank_signoff_signed',
  'bank_signoff_reopened',
  'bank_statement_imported',
  'bank_statement_grab',
  // Job role editor (jobRoleEditorController)
  'job_role_added',
  'job_role_changed',
  'job_role_reset',
  'job_role_deleted',
  // OneDrive job folders (oneDriveFolderService, jobRegisterLifecycleService)
  'onedrive_folder_created',
  'onedrive_folder_moved',
  'onedrive_folder_renamed',
  'onedrive_folder_linked',
  'onedrive_folders_bulk_linked',
  'onedrive_folders_bulk_made',
  // A job's Files page: changes made to what is in its OneDrive folder
  'onedrive_file_uploaded',
  'onedrive_item_renamed',
  'onedrive_item_moved',
  'onedrive_item_deleted',
  'onedrive_folder_failed',
  'onedrive_connection_tested',
  // Branding (brandingController)
  'app_icon_changed',
];

const securityEventSchema = new mongoose.Schema(
  {
    type: { type: String, enum: EVENT_TYPES, required: true, index: true },

    // Who the event concerns (may be null for failed logins of unknown users)
    userId:   { type: mongoose.Schema.Types.ObjectId, ref: 'user', default: null, index: true },
    username: { type: String, trim: true, default: null },

    // Who performed it, when different (e.g. admin changing a user's role)
    actorId:   { type: mongoose.Schema.Types.ObjectId, ref: 'user', default: null },
    actorName: { type: String, trim: true, default: null },

    ip:        { type: String, default: null },
    userAgent: { type: String, default: null, maxlength: 300 },

    // Event-specific details (old/new role, lockout count, …) — never secrets
    meta: { type: Object, default: {} },

    // Indexed only by the TTL index below. A plain `index: true` here declared
    // the same createdAt_1 index without the expiry; whichever was created
    // first won, so the 400-day expiry could silently never apply.
    createdAt: { type: Date, default: () => new Date() },
  },
  { timestamps: false },
);

// Auto-expire after ~13 months
securityEventSchema.index({ createdAt: 1 }, { expireAfterSeconds: 400 * 24 * 60 * 60 });
securityEventSchema.index({ type: 1, createdAt: -1 });
// Alerts (services/alertRules.js): failed sign-ins per address, and a
// person's sign-ins per address.
securityEventSchema.index({ type: 1, ip: 1, createdAt: -1 });
securityEventSchema.index({ userId: 1, type: 1, ip: 1, createdAt: -1 });

export default { modelName: 'securityEvent', schema: securityEventSchema };
