/**
 * licenceService — what this company's licence allows.
 *
 * hcs-app is sold as managed hosting: one deployment per company, run by us.
 * The control plane (hcs-control) issues each deployment a signed licence
 * that names the add-on modules the company pays for and when it ends. This
 * service checks that licence and answers two questions for the rest of the
 * app:
 *
 *   allowsModule(id)   may a licensed add-on (modulesConfig `licensed: true`)
 *                      be switched on at all?
 *   isReadOnly()       has the licence lapsed, so people may look and export
 *                      but not create or change anything?
 *
 * Enforcement is switched on by the deployment, not by the company: it applies
 * only when LICENCE_PUBLIC_KEY is set in the container's environment. That key
 * is deliberately not in configRegistry, so an admin of the company cannot
 * remove it from the Configuration page. With no key (our own install, a
 * developer's machine) every module is allowed and nothing is read-only.
 *
 * LICENCE_DEPLOYMENT_ID (environment only, like the key) binds the deployment
 * to its own licences: when set, a licence whose `dep` differs is invalid, so
 * another company's licence can't be installed here. Every deployment checks
 * against the same public key, so without it any valid licence would do.
 *
 * The licence itself (LICENCE_KEY) lives in the managed config store, where
 * the check-in job and Admin → Licence write it. It is a JWT signed with
 * Ed25519 (alg EdDSA). Its payload:
 *
 *   iss      'hcs-control'
 *   sub      customer id in hcs-control
 *   dep      deployment id in hcs-control
 *   company  company name, for display
 *   plan     plan name, for display
 *   modules  ids of the licensed add-ons included, e.g. ['finance', 'payroll']
 *   iat      issued at (seconds)
 *   exp      paid-up until (seconds)
 *   grace    days after exp before the app goes read-only (default 14)
 *   jti      licence id
 *
 * States, in the order a licence passes through them:
 *   unenforced  no public key: everything allowed (never read-only)
 *   missing     enforced, no licence saved              → read-only, add-ons off
 *   invalid     enforced, licence fails its checks      → read-only, add-ons off
 *   valid       before exp                              → normal
 *   expiring    within WARN_DAYS of exp                 → normal, admins warned
 *   grace       after exp, within the grace days        → normal, admins warned
 *   lapsed      after exp + grace                       → read-only, add-ons visible
 *
 * A missing or broken licence is read-only rather than "core only" so that
 * clearing the setting can never be a way round a lapsed one. Reading and
 * exporting always keep working: the data belongs to the company.
 */

import crypto from 'node:crypto';
import configService from './configService.js';

export const ISSUER = 'hcs-control';
export const GRACE_DAYS_DEFAULT = 14;
export const GRACE_DAYS_MAX = 90;
export const WARN_DAYS = 30;
const DAY_MS = 24 * 60 * 60 * 1000;
// Allowed clock difference between hcs-control and this server.
const SKEW_MS = 5 * 60 * 1000;

const READ_ONLY_STATES = new Set(['missing', 'invalid', 'lapsed']);

// ── Keys ────────────────────────────────────────────────────────────────────

/**
 * The public key as a KeyObject. Accepts what fits in one environment
 * variable: a PEM (with literal "\n" for line breaks), the base64 or base64url
 * SPKI DER, or the bare 32-byte Ed25519 key in base64url (as a JWK's `x`).
 */
export function parsePublicKey(text) {
  const raw = String(text || '').trim();
  if (!raw) return null;
  if (raw.includes('BEGIN')) {
    return crypto.createPublicKey(raw.replace(/\\n/g, '\n'));
  }
  const der = Buffer.from(raw.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  if (der.length === 32) {
    return crypto.createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x: der.toString('base64url') }, format: 'jwk' });
  }
  return crypto.createPublicKey({ key: der, format: 'der', type: 'spki' });
}

let keyCache = { text: null, key: null, error: null };
function publicKey() {
  const text = String(configService.get('LICENCE_PUBLIC_KEY', '') || '').trim();
  if (keyCache.text !== text) {
    keyCache = { text, key: null, error: null };
    try {
      keyCache.key = parsePublicKey(text);
    } catch (err) {
      keyCache.error = 'LICENCE_PUBLIC_KEY could not be read: ' + err.message;
    }
  }
  return keyCache;
}

// ── Tokens ──────────────────────────────────────────────────────────────────

function parseJson(part) {
  return JSON.parse(Buffer.from(part, 'base64url').toString('utf8'));
}

/**
 * Check a licence's signature and shape. Does not look at the dates beyond
 * nbf (a licence for the future is not valid yet); expiry is a state, not an
 * error, because a lapsed licence still says what the company had.
 *
 * Returns { ok: true, payload } or { ok: false, error }.
 */
export function verify(token, key, now = Date.now()) {
  if (!key) return { ok: false, error: 'No public key to check the licence against.' };
  const parts = String(token || '').trim().split('.');
  if (parts.length !== 3 || parts.some((p) => !p)) return { ok: false, error: 'The licence is not in the expected format.' };
  let header, payload;
  try {
    header = parseJson(parts[0]);
    payload = parseJson(parts[1]);
  } catch {
    return { ok: false, error: 'The licence is not in the expected format.' };
  }
  if (header?.alg !== 'EdDSA') return { ok: false, error: 'The licence is not signed with Ed25519.' };
  let signed = false;
  try {
    signed = crypto.verify(null, Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2], 'base64url'));
  } catch {
    signed = false;
  }
  if (!signed) return { ok: false, error: 'The licence signature does not match. It was not issued for this deployment\'s key.' };
  if (payload?.iss !== ISSUER) return { ok: false, error: 'The licence was not issued by hcs-control.' };
  if (!Number.isFinite(payload.exp)) return { ok: false, error: 'The licence has no expiry date.' };
  if (!Array.isArray(payload.modules) || payload.modules.some((m) => typeof m !== 'string')) {
    return { ok: false, error: 'The licence does not list its modules.' };
  }
  if (payload.grace !== undefined && !(Number.isFinite(payload.grace) && payload.grace >= 0 && payload.grace <= GRACE_DAYS_MAX)) {
    return { ok: false, error: 'The licence\'s grace period is out of range.' };
  }
  if (Number.isFinite(payload.nbf) && payload.nbf * 1000 > now + SKEW_MS) {
    return { ok: false, error: 'The licence is not valid yet.' };
  }
  return { ok: true, payload };
}

let tokenCache = { token: null, keyText: null, result: null };
function verified(token, keyState, now) {
  if (tokenCache.token !== token || tokenCache.keyText !== keyState.text) {
    // nbf is the only date verify() looks at; re-check it below if it was the reason.
    tokenCache = { token, keyText: keyState.text, result: verify(token, keyState.key, now) };
  }
  const r = tokenCache.result;
  if (!r.ok && /not valid yet/.test(r.error)) tokenCache.token = null; // try again next time
  return r;
}

/** The error for a licence issued to another deployment, or null. */
export function deploymentMismatch(payload) {
  const want = String(configService.get('LICENCE_DEPLOYMENT_ID', '') || '').trim();
  if (!want || payload?.dep === want) return null;
  return 'The licence is for a different deployment.';
}

// ── Status ──────────────────────────────────────────────────────────────────

/** Everything the app and the Licence page need to know, at `now`. */
export function status(now = Date.now()) {
  const keyState = publicKey();
  if (!keyState.text) {
    return { enforced: false, state: 'unenforced', readOnly: false, licence: null, error: null };
  }
  const base = { enforced: true, licence: null, error: null, expiresAt: null, readOnlyFrom: null, daysLeft: null };
  if (keyState.error) return { ...base, state: 'invalid', readOnly: true, error: keyState.error };

  const token = String(configService.get('LICENCE_KEY', '') || '').trim();
  if (!token) return { ...base, state: 'missing', readOnly: true };

  const r = verified(token, keyState, now);
  if (!r.ok) return { ...base, state: 'invalid', readOnly: true, error: r.error };
  const otherDeployment = deploymentMismatch(r.payload);
  if (otherDeployment) return { ...base, state: 'invalid', readOnly: true, error: otherDeployment };

  const licence = r.payload;
  const expiresAt = new Date(licence.exp * 1000);
  const graceDays = Number.isFinite(licence.grace) ? licence.grace : GRACE_DAYS_DEFAULT;
  const readOnlyFrom = new Date(expiresAt.getTime() + graceDays * DAY_MS);
  const daysLeft = Math.ceil((expiresAt.getTime() - now) / DAY_MS);
  let state = 'valid';
  if (now >= readOnlyFrom.getTime()) state = 'lapsed';
  else if (now >= expiresAt.getTime()) state = 'grace';
  else if (daysLeft <= WARN_DAYS) state = 'expiring';
  return { ...base, state, readOnly: READ_ONLY_STATES.has(state), licence, expiresAt, readOnlyFrom, graceDays, daysLeft };
}

/** Is licensing on for this deployment (a public key is set)? */
export function isEnforced() {
  return !!String(configService.get('LICENCE_PUBLIC_KEY', '') || '').trim();
}

/** May a licensed add-on be on? Always yes when licensing is not enforced. */
export function allowsModule(id, now = Date.now()) {
  const s = status(now);
  if (!s.enforced) return true;
  if (!s.licence) return false;
  return s.licence.modules.includes(id);
}

/** Has the licence lapsed (or gone missing), so nothing may be changed? */
export function isReadOnly(now = Date.now()) {
  return status(now).readOnly;
}

// ── Read-only mode ──────────────────────────────────────────────────────────

const SAFE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Writes that stay open while read-only, because without them nobody could
 * sign out, keep a session alive or install a renewed licence.
 */
const READ_ONLY_ALLOWED = ['/admin/licence', '/session/extend', '/user/logout'];

function allowedWhileReadOnly(path) {
  const p = String(path || '').toLowerCase();
  return READ_ONLY_ALLOWED.some((a) => p === a || p.startsWith(a + '/'));
}

export const READ_ONLY_MESSAGE =
  'This system\'s licence has lapsed, so it is read-only: you can view and export everything, but nothing can be created or changed until the licence is renewed.';

/**
 * Express middleware, mounted after authentication: refuses every change a
 * signed-in person tries to make while the licence is read-only. Pages get a
 * 403 through the normal error page; XHR and /api callers get JSON.
 * Signed-out requests (sign-in, password reset) are not affected.
 */
export function readOnlyGate(req, res, next) {
  if (SAFE_METHODS.has(req.method)) return next();
  if (!req.user) return next();
  if (allowedWhileReadOnly(req.path)) return next();
  if (!isReadOnly()) return next();
  const wantsJson = req.xhr || String(req.path).startsWith('/api/') || req.accepts(['html', 'json']) === 'json';
  if (wantsJson) return res.status(403).json({ error: 'licence_read_only', message: READ_ONLY_MESSAGE });
  return next({ statusCode: 403, name: 'LicenceReadOnlyError', message: READ_ONLY_MESSAGE });
}

/**
 * The banner for the layout, or null. Read-only is shown to everyone (it
 * explains why saving fails); the warnings before it only to admins, who are
 * the ones who can act on them.
 */
export function bannerFor(user, now = Date.now()) {
  const s = status(now);
  if (!s.enforced || s.state === 'valid') return null;
  const isAdmin = user?.role === 'admin';
  const fmt = (d) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
  if (s.readOnly) {
    let detail = READ_ONLY_MESSAGE;
    if (s.state === 'missing') detail = 'No licence is installed, so this system is read-only: you can view and export everything, but nothing can be created or changed.';
    if (s.state === 'invalid') detail = 'The installed licence could not be checked, so this system is read-only: you can view and export everything, but nothing can be created or changed.';
    return { level: 'danger', message: detail, link: isAdmin ? '/admin/licence' : null };
  }
  if (!isAdmin) return null;
  if (s.state === 'grace') {
    return { level: 'danger', message: `The licence expired on ${fmt(s.expiresAt)}. The system becomes read-only on ${fmt(s.readOnlyFrom)} unless it is renewed.`, link: '/admin/licence' };
  }
  return { level: 'warning', message: `The licence expires on ${fmt(s.expiresAt)} (${s.daysLeft} day${s.daysLeft === 1 ? '' : 's'}).`, link: '/admin/licence' };
}

/** Test hook: forget the cached key and licence check. */
export function _resetForTests() {
  keyCache = { text: null, key: null, error: null };
  tokenCache = { token: null, keyText: null, result: null };
}

export default {
  ISSUER, GRACE_DAYS_DEFAULT, WARN_DAYS, READ_ONLY_MESSAGE,
  parsePublicKey, verify, deploymentMismatch, status, isEnforced, allowsModule, isReadOnly,
  readOnlyGate, bannerFor, _resetForTests,
};
