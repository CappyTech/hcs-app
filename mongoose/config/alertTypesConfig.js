/**
 * Alert types — the catalogue of things the platform raises as alerts.
 *
 * Each key is also an emailType (seeded by emailTypesSeedService, every channel
 * off by default) so a person can opt in to an alert type on their own
 * notifications page. Where shared destinations (Discord, an inbox, a phone,
 * a webhook) get each type is decided on Settings → System → Alerts; see
 * services/alertService.js.
 *
 * severity: 'info' | 'warning' | 'critical'. A destination with no explicit
 * route for a type gets it when the type's severity is at least the
 * destination's own minimum.
 */

export const SEVERITIES = Object.freeze(['info', 'warning', 'critical']);
export const SEVERITY_RANK = Object.freeze({ info: 0, warning: 1, critical: 2 });

export const ALERT_TYPES = Object.freeze([
  { key: 'alert-account-locked', severity: 'warning', label: 'Alert: account locked',
    description: 'An account was locked after too many failed sign-ins.' },
  { key: 'alert-login-burst', severity: 'critical', label: 'Alert: many failed sign-ins from one address',
    description: 'Lots of failed sign-ins from one internet address in a short time — someone may be guessing passwords.' },
  { key: 'alert-new-ip-sign-in', severity: 'info', label: 'Alert: sign-in from a new address',
    description: 'Someone signed in from an internet address their account has not used recently.' },
  { key: 'alert-2fa-removed', severity: 'warning', label: 'Alert: two-factor sign-in removed',
    description: 'Two-factor sign-in was turned off or cleared on an account.' },
  { key: 'alert-admin-granted', severity: 'critical', label: 'Alert: admin access given',
    description: 'An account was given the admin role.' },
  { key: 'alert-sso-denied', severity: 'warning', label: 'Alert: sync dashboard sign-in refused',
    description: 'A sign-in to the sync dashboard was refused.' },
  { key: 'alert-job-failed', severity: 'warning', label: 'Alert: background job failing',
    description: 'A background job failed, got stuck, or recovered after failing.' },
  { key: 'alert-licence', severity: 'warning', label: 'Alert: licence running out',
    description: 'The licence runs out within 30 days, has run out and is in its grace period, or has lapsed and the system is read-only. Sent once at each stage.' },
  { key: 'alert-test', severity: 'info', label: 'Alert: test message',
    description: 'The test message sent from Settings → System → Alerts.' },
]);

const BY_KEY = new Map(ALERT_TYPES.map((t) => [t.key, t]));

/** The catalogue entry for `key`, or null. */
export function alertType(key) {
  return BY_KEY.get(String(key || '')) || null;
}

/** Numeric setting from the config store (process.env), else the default. */
export function alertSetting(name, fallback) {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

export const ALERT_DEFAULTS = Object.freeze({
  ALERT_COOLDOWN_MINUTES: 15,
  ALERT_BURST_COUNT: 10,
  ALERT_BURST_MINUTES: 10,
  ALERT_NEW_IP_DAYS: 90,
  ALERT_JOB_REMINDER_HOURS: 6,
  ALERT_OUTBOX_LATE_MINUTES: 30,
  ALERT_STAFFOLOGY_STALE_HOURS: 24,
});

export const setting = (name) => alertSetting(name, ALERT_DEFAULTS[name]);

export default { SEVERITIES, SEVERITY_RANK, ALERT_TYPES, alertType, setting, ALERT_DEFAULTS };
