/**
 * licenceAlertService — the 'licence-alerts' job.
 *
 * The licence nearing its end used to show only as a banner, which nobody
 * sees unless they sign in. This raises an 'alert-licence' alert (Settings →
 * System → Alerts decides where it goes) once at each stage:
 *
 *   expiring   runs out within WARN_DAYS (30)
 *   grace      has run out, still working during the grace period
 *   read-only  lapsed, or no valid licence installed: the system is read-only
 *
 * The last stage sent is saved in jobState ('licence-alerts'), keyed by the
 * licence's id, before the alert is raised, so a restart never sends a stage
 * twice. A valid licence clears it, so the next renewal cycle alerts again.
 * Deployments without licensing (no public key) are never alerted.
 */

import licenceService from '../../services/licenceService.js';
import alertService from '../../services/alertService.js';
import jobStateService from './jobStateService.js';

export const STATE_NAME = 'licence-alerts';
const LINK = '/admin/licence';

/** The alert stage for a licenceService.status() result, or null when there is nothing to say. */
export function stageFor(status) {
  if (!status?.enforced) return null;
  switch (status.state) {
    case 'expiring': return 'expiring';
    case 'grace': return 'grace';
    case 'lapsed':
    case 'missing':
    case 'invalid': return 'read-only';
    default: return null;
  }
}

const day = (d) => (d ? new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/London', day: 'numeric', month: 'long', year: 'numeric' }).format(d) : null);

function message(stage, s) {
  if (stage === 'expiring') {
    const days = Math.max(0, Number(s.daysLeft) || 0);
    return {
      title: `The licence runs out in ${days} day${days === 1 ? '' : 's'}`,
      text: 'Renew it before then. After it runs out there is a grace period, then the system becomes read-only.',
    };
  }
  if (stage === 'grace') {
    return {
      title: 'The licence has run out (grace period)',
      text: `Everything still works until ${day(s.readOnlyFrom)}. After that the system becomes read-only until the licence is renewed.`,
    };
  }
  return {
    title: 'The system is read-only: no valid licence',
    text: 'People can view and export everything, but nothing can be created or changed until a valid licence is installed.',
  };
}

/**
 * Check the licence and raise an alert if it has reached a stage not yet sent.
 * Throws only when the stage can't be saved (then nothing is raised).
 */
export async function checkLicence({ status = licenceService.status(), state = jobStateService, raise = alertService.raise } = {}) {
  const stage = stageFor(status);
  const licenceId = status?.licence?.jti || null;
  const saved = (await state.get(STATE_NAME))?.lastResult || null;

  if (!stage) {
    if (saved?.stage) await state.record(STATE_NAME, { outcome: 'ok', result: { stage: null, licenceId } });
    return { stage: null, sent: false };
  }
  if (saved?.stage === stage && (saved.licenceId || null) === licenceId) {
    return { stage, sent: false };
  }

  const stored = await state.record(STATE_NAME, { outcome: 'ok', result: { stage, licenceId } });
  if (!stored) throw new Error('Could not save the licence alert stage, so the alert was not sent');

  const { title, text } = message(stage, status);
  const fields = [];
  if (status.expiresAt) fields.push({ name: 'Runs out', value: day(status.expiresAt) });
  if (status.readOnlyFrom) fields.push({ name: 'Read-only from', value: day(status.readOnlyFrom) });
  raise('alert-licence', { title, text, fields, link: LINK, groupKey: `${stage}:${licenceId || 'none'}` });
  return { stage, sent: true };
}

export default { STATE_NAME, stageFor, checkLicence };
