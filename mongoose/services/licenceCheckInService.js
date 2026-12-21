/**
 * licenceCheckInService — the daily call home to hcs-control.
 *
 * Each managed deployment tells hcs-control how it is (version, licence state,
 * which modules are on, how many people use it) and gets back its current
 * licence. Renewals, upgrades and cancellations therefore reach the app within
 * a day without anyone pasting a key. The call always goes out from here, so
 * nothing needs opening inbound to the customer's server.
 *
 * Off unless the deployment sets both CONTROL_PLANE_URL and
 * CONTROL_PLANE_TOKEN in its environment. Like LICENCE_PUBLIC_KEY, they are
 * not in configRegistry: they belong to whoever runs the deployment, not to
 * the company's admins.
 *
 * hcs-control is never needed for the app to work. If it cannot be reached
 * the app keeps its last licence, and that licence's own expiry and grace
 * period decide what happens.
 *
 * Request:  POST <CONTROL_PLANE_URL>/api/v1/check-in
 *           Authorization: Bearer <CONTROL_PLANE_TOKEN>
 *           { app, version, commit, baseUrl, licence: { id, state, expiresAt },
 *             modules: [enabled ids], users: { total }, at }
 * Response: { licence?: '<token>' }
 */

import { readFileSync } from 'node:fs';
import configService from '../../services/configService.js';
import configStore from '../../services/configStoreService.js';
import licenceService from '../../services/licenceService.js';
import moduleService from '../../services/moduleService.js';
import logger from '../../services/loggerService.js';
import mdb from './mongooseDatabaseService.js';

const TIMEOUT_MS = 20_000;
const pkg = JSON.parse(readFileSync(new URL('../../package.json', import.meta.url), 'utf8'));

let last = null; // { at, ok, error, renewed }

function settings() {
  const url = String(configService.get('CONTROL_PLANE_URL', '') || '').trim().replace(/\/+$/, '');
  const token = String(configService.get('CONTROL_PLANE_TOKEN', '') || '').trim();
  return { url, token, configured: !!(url && token) };
}

export function isConfigured() {
  return settings().configured;
}

/** The result of the most recent check-in since the app started, or null. */
export function lastResult() {
  return last;
}

async function report() {
  const s = licenceService.status();
  let total = null;
  try {
    total = await mdb.INTERNAL.user.countDocuments({});
  } catch (err) {
    logger.warn('[licence] could not count users: ' + err.message);
  }
  return {
    app: 'hcs-app',
    version: pkg.version,
    commit: process.env.GIT_COMMIT || null,
    baseUrl: String(configService.get('BASE_URL', '') || '') || null,
    licence: {
      id: s.licence?.jti || null,
      state: s.state,
      expiresAt: s.expiresAt ? s.expiresAt.toISOString() : null,
    },
    modules: moduleService.MODULES.filter((m) => moduleService.isEnabled(m.id)).map((m) => m.id),
    users: { total },
    at: new Date().toISOString(),
  };
}

/**
 * Accept a licence sent back by hcs-control: it must pass the same checks as
 * one pasted by hand, and, when a licence is already installed, be for the
 * same deployment.
 */
export async function acceptLicence(token, by = 'hcs-control') {
  const current = licenceService.status();
  const key = licenceService.parsePublicKey(configService.get('LICENCE_PUBLIC_KEY', ''));
  const r = licenceService.verify(token, key);
  if (!r.ok) throw new Error(r.error);
  const otherDeployment = licenceService.deploymentMismatch(r.payload);
  if (otherDeployment) throw new Error(otherDeployment);
  if (current.licence?.dep && r.payload.dep && current.licence.dep !== r.payload.dep) {
    throw new Error('The licence is for a different deployment.');
  }
  // A licence issued before the installed one would undo a later change
  // (a downgrade, a cancellation), so it is refused.
  if (Number.isFinite(current.licence?.iat) && Number.isFinite(r.payload.iat) && r.payload.iat < current.licence.iat) {
    throw new Error('The licence is older than the one already installed.');
  }
  if (String(configService.get('LICENCE_KEY', '') || '').trim() === String(token).trim()) return false;
  await configStore.set('LICENCE_KEY', String(token).trim(), by);
  return true;
}

/**
 * One check-in. The result is logged and kept for the Licence page. Does
 * nothing (and returns { skipped: true }) when hcs-control isn't configured.
 * When it is configured but the check-in fails, the result is still kept and
 * then the error is thrown, so the licence-check-in job fails and alerts.
 * Pass { throwOnFailure: false } to only get the result back.
 */
export async function checkIn({ throwOnFailure = true } = {}) {
  const { url, token, configured } = settings();
  if (!configured) return { skipped: true };
  const at = new Date();
  try {
    const res = await fetch(`${url}/api/v1/check-in`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json', Authorization: `Bearer ${token}` },
      body: JSON.stringify(await report()),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok) throw new Error(`hcs-control answered ${res.status}`);
    const body = await res.json().catch(() => ({}));
    let renewed = false;
    if (body && typeof body.licence === 'string' && body.licence.trim()) {
      renewed = await acceptLicence(body.licence, 'hcs-control');
      if (renewed) logger.info('[licence] installed a renewed licence from hcs-control');
    }
    last = { at, ok: true, error: null, renewed };
  } catch (err) {
    logger.warn('[licence] check-in failed: ' + err.message);
    last = { at, ok: false, error: err.message, renewed: false };
    if (throwOnFailure) throw new Error(`Licence check-in with hcs-control failed: ${err.message}`);
  }
  return last;
}

/** Test hook. */
export function _resetForTests() {
  last = null;
}

export default { isConfigured, lastResult, acceptLicence, checkIn, _resetForTests };
