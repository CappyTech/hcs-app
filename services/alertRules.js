/**
 * alertRules — which security events and background job runs become alerts.
 *
 * onSecurityEvent(doc) is called by auditLogService.record after the event is
 * stored; onJobRun({ name, ok, error }) by the job scheduler after every run
 * (jobRegistry wires it). Both never throw and hand the alert to
 * alertService.raise, which groups repeats and routes it.
 *
 * The two pattern checks (many failed sign-ins from one address; a sign-in
 * from an address the account hasn't used lately) only look at public
 * addresses. A private, loopback or 'unknown' address means the proxy chain
 * hid the real client, and counting it would make everyone look like one
 * attacker.
 */

import net from 'node:net';
import mdb from '../mongoose/services/mongooseDatabaseService.js';
import logger from './loggerService.js';
import alertService from './alertService.js';
import { setting } from '../mongoose/config/alertTypesConfig.js';

const MINUTE = 60_000;
const DAY = 24 * 60 * MINUTE;
const EVENTS_LINK = '/settings/system/security-events';

const blocked = new net.BlockList();
for (const [addr, prefix] of [['10.0.0.0', 8], ['172.16.0.0', 12], ['192.168.0.0', 16], ['127.0.0.0', 8],
  ['169.254.0.0', 16], ['100.64.0.0', 10], ['0.0.0.0', 8]]) blocked.addSubnet(addr, prefix, 'ipv4');
for (const [addr, prefix] of [['::1', 128], ['::', 128], ['fc00::', 7], ['fe80::', 10]]) blocked.addSubnet(addr, prefix, 'ipv6');

/** True for a routable public address; false for private, loopback, CGNAT, link-local or junk. */
function isPublicIp(ip) {
  const v = String(ip || '').trim();
  const kind = net.isIP(v);
  if (!kind) return false;
  return !blocked.check(v, kind === 4 ? 'ipv4' : 'ipv6');
}

// Only a known account is named. For an unknown one the stored username is
// whatever was typed (an email address, sometimes a mistyped password), and
// that never leaves the app.
const who = (doc) => (doc.userId ? (doc.username || String(doc.userId)) : 'unknown account');

function baseFields(doc) {
  const fields = [{ name: 'Account', value: who(doc) }];
  if (doc.actorName && doc.actorName !== doc.username) fields.push({ name: 'Done by', value: doc.actorName });
  if (doc.ip) fields.push({ name: 'Address', value: doc.ip });
  return fields;
}

const asList = (v) => (Array.isArray(v) ? v.map(String) : (v == null ? [] : [String(v)]));

/** role_changed meta is { from, to } as a role string, or roles arrays with field 'roles'. */
function grantsAdmin(meta = {}) {
  if (meta.field && meta.field !== 'roles') return false;
  return asList(meta.to).includes('admin') && !asList(meta.from).includes('admin');
}

const SIMPLE = {
  account_locked: (d) => ['alert-account-locked', `Account locked: ${who(d)}`, 'The account was locked after too many failed sign-ins.'],
  totp_disabled: (d) => ['alert-2fa-removed', `Two-factor sign-in removed: ${who(d)}`, 'Two-factor sign-in was turned off or cleared on this account.'],
  sso_token_denied: (d) => ['alert-sso-denied', `Sync dashboard sign-in refused: ${who(d)}`, 'A sign-in to the sync dashboard was refused.'],
};

async function loginBurst(doc, now) {
  if (!isPublicIp(doc.ip)) return;
  const SecurityEvent = mdb.INTERNAL?.securityEvent;
  if (!SecurityEvent) return;
  const minutes = setting('ALERT_BURST_MINUTES');
  const threshold = setting('ALERT_BURST_COUNT');
  const n = await SecurityEvent.countDocuments({ type: 'login_failed', ip: doc.ip, createdAt: { $gte: new Date(now - minutes * MINUTE) } });
  if (n < threshold) return;
  alertService.raise('alert-login-burst', {
    title: `Many failed sign-ins from ${doc.ip}`,
    text: `${n} failed sign-ins from one address in ${minutes} minutes. Someone may be guessing passwords.`,
    fields: [{ name: 'Address', value: doc.ip }, { name: 'Last tried', value: who(doc) }],
    link: EVENTS_LINK, groupKey: doc.ip, slide: true, refType: 'securityEvent', refId: doc._id,
  });
}

async function newAddress(doc, now) {
  if (!doc.userId || !isPublicIp(doc.ip)) return;
  const SecurityEvent = mdb.INTERNAL?.securityEvent;
  if (!SecurityEvent) return;
  const others = { type: 'login_success', userId: doc.userId, _id: { $ne: doc._id } };
  if (!(await SecurityEvent.exists(others))) return; // first ever sign-in
  const days = setting('ALERT_NEW_IP_DAYS');
  const seen = await SecurityEvent.exists({ ...others, ip: doc.ip, createdAt: { $gte: new Date(now - days * DAY) } });
  if (seen) return;
  alertService.raise('alert-new-ip-sign-in', {
    title: `Sign-in from a new address: ${who(doc)}`,
    text: `This account has not signed in from this address in the last ${days} days.`,
    fields: baseFields(doc), link: EVENTS_LINK, groupKey: `${doc.userId}:${doc.ip}`, refType: 'securityEvent', refId: doc._id,
  });
}

// Sign-ins from a private or unknown address mean the proxy chain hid the
// client, which turns the burst and new-address checks off. Say so once a day
// (London date) instead of failing silently.
let warnedDay = null;
function warnHiddenAddress(ip, now) {
  const day = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(new Date(now));
  if (warnedDay === day) return;
  warnedDay = day;
  logger.warn(`[alertRules] sign-in from ${ip || 'an unknown address'}: the real client address is hidden, so failed sign-in and new address alerts are off for it. Check TRUST_PROXY and the proxy's X-Forwarded-For.`);
}

/** Called with each stored securityEvent. Never rejects. */
async function onSecurityEvent(doc) {
  try {
    if (!doc || !doc.type) return;
    const now = new Date(doc.createdAt || Date.now()).getTime();
    const simple = SIMPLE[doc.type];
    if (simple) {
      const [type, title, text] = simple(doc);
      alertService.raise(type, { title, text, fields: baseFields(doc), link: EVENTS_LINK, groupKey: who(doc), refType: 'securityEvent', refId: doc._id });
      return;
    }
    if (doc.type === 'role_changed' && grantsAdmin(doc.meta)) {
      alertService.raise('alert-admin-granted', {
        title: `Admin access given: ${who(doc)}`, text: 'This account was given the admin role.',
        fields: baseFields(doc), link: EVENTS_LINK, groupKey: who(doc), refType: 'securityEvent', refId: doc._id,
      });
      return;
    }
    if (doc.type === 'login_failed' || doc.type === 'login_success') {
      if (!isPublicIp(doc.ip)) return warnHiddenAddress(doc.ip, now);
      if (doc.type === 'login_failed') return await loginBurst(doc, now);
      return await newAddress(doc, now);
    }
  } catch (err) {
    logger.error(`[alertRules] ${doc?.type}: ${err.message}`);
  }
}

// ── Background jobs ───────────────────────────────────────────────────
// A failing job alerts once, reminds every ALERT_JOB_REMINDER_HOURS while it
// keeps failing, and says when it recovers. Streaks live in memory: a restart
// forgets one, which at worst repeats a single alert.
const IGNORED_JOBS = new Set(['notification-outbox', 'alert-sweep', 'alert-digest']);
const streaks = new Map();

const jobsLink = '/settings/system/jobs';

/** Called after every scheduler run with { name, ok, error, skipped }. Never throws. */
function onJobRun({ name, ok, error = null, skipped = false, now = new Date() } = {}) {
  try {
    if (!name || skipped || IGNORED_JOBS.has(name)) return;
    const streak = streaks.get(name);
    if (ok) {
      if (!streak) return;
      streaks.delete(name);
      alertService.raise('alert-job-failed', {
        title: `Background job ${name} recovered after ${streak.failures} failures`,
        text: `It had been failing since ${streak.firstAt.toISOString()}.`,
        fields: [{ name: 'Job', value: name }], link: jobsLink, groupKey: `${name}:recovered`,
      });
      return;
    }
    const fields = [{ name: 'Job', value: name }, { name: 'Error', value: String(error || 'unknown').slice(0, 300) }];
    if (!streak) {
      streaks.set(name, { failures: 1, firstAt: now, lastAlertAt: now });
      alertService.raise('alert-job-failed', {
        title: `Background job ${name} failed`, text: 'It will run again on its schedule; you will hear when it recovers.',
        fields, link: jobsLink, groupKey: name,
      });
      return;
    }
    streak.failures += 1;
    if (now - streak.lastAlertAt >= setting('ALERT_JOB_REMINDER_HOURS') * 60 * MINUTE) {
      streak.lastAlertAt = now;
      alertService.raise('alert-job-failed', {
        title: `Background job ${name} still failing (${streak.failures} failures)`,
        text: `Failing since ${streak.firstAt.toISOString()}.`,
        fields, link: jobsLink, groupKey: `${name}:reminder:${streak.failures}`,
      });
    }
  } catch (err) {
    logger.error(`[alertRules] job ${name}: ${err.message}`);
  }
}

function _resetJobs() { streaks.clear(); warnedDay = null; }

export default { onSecurityEvent, onJobRun, isPublicIp, grantsAdmin, _resetJobs };
export { onSecurityEvent, onJobRun, isPublicIp };
