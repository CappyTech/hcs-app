import axios from 'axios';
import logger from '../../services/loggerService.js';

/**
 * Where hcs-sync answers, from HCS_SYNC_BASE_URL (Admin → Configuration →
 * Sessions & SSO). Read per call so a saved setting applies straight away.
 * No default: it is a different host for every company.
 *
 * A bare host ("sync.example.com") is taken as https: without a scheme the
 * address is not a URL at all and every request fails before it is sent.
 */
export function syncBaseUrl() {
  const raw = String(process.env.HCS_SYNC_BASE_URL || '').trim().replace(/\/+$/, '');
  if (!raw) return '';
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(raw) ? raw : `https://${raw}`;
}

/**
 * Ask hcs-sync to re-pull a single entity from KashFlow into the shared REST
 * namespace. This is the machine-to-machine equivalent of the "Pull & Sync"
 * button on hcs-sync's /debug page, authenticated with the shared
 * HCS_SYNC_API_KEY secret (the same key used for the SSO token handshake).
 *
 * @param {string} entityType - One of: purchase, invoice, quote, customer, supplier, project
 * @param {string|number} entityId - The KashFlow Number (or Code) to refresh
 * @returns {Promise<object>} The sync result ({ ok, action, ... })
 */
async function pullEntity(entityType, entityId) {
  const apiKey = String(process.env.HCS_SYNC_API_KEY || '').trim();
  if (!apiKey) {
    throw new Error('HCS_SYNC_API_KEY is not configured — cannot reach hcs-sync');
  }

  const base = syncBaseUrl();
  if (!base) {
    throw new Error('HCS_SYNC_BASE_URL is not configured — cannot reach hcs-sync');
  }

  const timeoutMs = Number(process.env.HCS_SYNC_TIMEOUT_MS) || 20000;

  const { data } = await axios.post(
    `${base}/api/pull`,
    { entityType, entityId },
    {
      headers: {
        'Content-Type': 'application/json',
        'X-Sync-Api-Key': apiKey,
      },
      timeout: timeoutMs,
    },
  );

  logger.info(
    `[hcsSyncService] Pulled ${entityType} ${entityId} via hcs-sync — ${data?.action || 'synced'}`,
  );
  return data;
}

/**
 * Ask hcs-sync to fetch the recent bank lines from KashFlow now (its
 * POST /api/bank/pull, hcs-sync 0.23.0+), for one bank account or all of
 * them. Behind "Pull live from KashFlow" on the bank pages.
 *
 * Never throws: every way it can fail comes back as a reason and a plain
 * message to show the person who pressed the button.
 *
 * @param {object} [p]
 * @param {number|null} [p.accountId]  one account; null for every account
 * @returns {Promise<
 *   { ok: true, from: string, pulledAt: string, accounts: object[], fetched: number, created: number, updated: number, failed: number } |
 *   { ok: false, reason: 'not-configured'|'busy'|'unavailable'|'timeout'|'failed', message: string }>}
 */
// Under the 60 seconds a proxy in front of the app may allow the browser's request.
const PULL_LIVE_TIMEOUT_MS = 45000;

/**
 * Why a pull request to hcs-sync failed, as a reason and a plain message.
 * Shared by every pull so they cannot drift apart.
 */
function pullFailure(err, { what, still, busy, outdated }) {
  const status = err?.response?.status;
  logger.warn(`[hcsSyncService] ${what} failed: ${status || err?.code || ''} ${err?.message || err}`);
  if (err?.code === 'ERR_INVALID_URL') {
    return { ok: false, reason: 'not-configured', message: 'The hcs-sync address in settings is not a valid web address.' };
  }
  if (!err?.response) {
    // It was reached and may well finish: the work carries on in hcs-sync.
    if (err?.code === 'ECONNABORTED' || err?.code === 'ETIMEDOUT') return { ok: false, reason: 'timeout', message: still };
    return { ok: false, reason: 'unavailable', message: 'hcs-sync could not be reached.' };
  }
  const told = typeof err.response.data?.message === 'string' ? err.response.data.message.trim() : '';
  if (status === 409 && err.response.data?.notConfigured) {
    return { ok: false, reason: 'not-configured', message: 'Staffology is not set up in hcs-sync.' };
  }
  if (status === 409) return { ok: false, reason: 'busy', message: busy };
  // An hcs-sync without the path: its login guard answers first, 401 with no message.
  if (status === 404 || (status === 401 && !told)) return { ok: false, reason: 'unavailable', message: outdated };
  if (status === 401 || status === 503) {
    return { ok: false, reason: 'not-configured', message: 'hcs-sync did not accept this app\u2019s key. Check HCS_SYNC_API_KEY is the same in both.' };
  }
  return { ok: false, reason: 'failed', message: told.slice(0, 200) || 'The pull failed.' };
}

async function pullBankLines({ accountId = null } = {}, { http = axios } = {}) {
  const apiKey = String(process.env.HCS_SYNC_API_KEY || '').trim();
  const base = syncBaseUrl();
  if (!apiKey || !base) {
    return { ok: false, reason: 'not-configured', message: 'hcs-sync is not set up, so bank lines cannot be pulled.' };
  }

  let data;
  try {
    ({ data } = await http.post(
      `${base}/api/bank/pull`,
      accountId == null ? {} : { accountId },
      { headers: { 'Content-Type': 'application/json', 'X-Sync-Api-Key': apiKey }, timeout: PULL_LIVE_TIMEOUT_MS },
    ));
  } catch (err) {
    return pullFailure(err, {
      what: 'bank pull',
      still: 'hcs-sync is still pulling. Reload this page in a minute to see the lines.',
      busy: 'hcs-sync is busy with a sync. Try again in a minute.',
      // Before 0.23.0 the path does not exist.
      outdated: 'This hcs-sync does not have pull live yet. It needs updating.',
    });
  }

  const accounts = Array.isArray(data?.accounts) ? data.accounts : [];
  if (!data?.ok) {
    const told = (typeof data?.message === 'string' && data.message.trim()) || accounts.find((a) => a?.error)?.error;
    return { ok: false, reason: 'failed', message: String(told || '').slice(0, 200) || 'The pull failed.' };
  }
  const good = accounts.filter((a) => !a?.error);
  const sum = (key) => good.reduce((n, a) => n + (Number(a?.[key]) || 0), 0);
  const out = {
    ok: true,
    from: data.from,
    pulledAt: data.pulledAt,
    accounts,
    fetched: sum('fetched'),
    created: sum('created'),
    updated: sum('updated'),
    failed: accounts.length - good.length,
  };
  logger.info(`[hcsSyncService] Pulled ${out.fetched} bank lines via hcs-sync (${out.created} new, ${out.failed} accounts failed)`);
  return out;
}

/**
 * The line shown after a successful pull.
 * @param {{ fetched: number, created: number, failed: number }} result
 */
function pullLiveMessage(result) {
  const fetched = Number(result?.fetched) || 0;
  const created = Number(result?.created) || 0;
  const failed = Number(result?.failed) || 0;
  let msg = fetched > 0
    ? `Pulled ${fetched.toLocaleString('en-GB')} bank line${fetched === 1 ? '' : 's'} from KashFlow (${created.toLocaleString('en-GB')} new).`
    : 'No bank lines dated in the last 60 days were found in KashFlow.';
  if (failed > 0) msg += ` ${failed} account${failed === 1 ? '' : 's'} could not be read.`;
  return msg;
}

/**
 * Ask hcs-sync to run its Staffology sync now and wait for it, so an open pay
 * run is fresh. Read-only against Staffology. Never throws.
 *
 * A sync that finished with some steps failed is still a pull: `problems`
 * says how many, so the page can warn that some figures may be old.
 */
async function pullStaffology({ http = axios } = {}) {
  const apiKey = String(process.env.HCS_SYNC_API_KEY || '').trim();
  const base = syncBaseUrl();
  if (!apiKey || !base) {
    return { ok: false, reason: 'not-configured', message: 'hcs-sync is not set up, so Staffology cannot be pulled.' };
  }
  let data;
  try {
    ({ data } = await http.post(
      `${base}/api/staffology/pull`,
      {},
      { headers: { 'Content-Type': 'application/json', 'X-Sync-Api-Key': apiKey }, timeout: PULL_LIVE_TIMEOUT_MS },
    ));
  } catch (err) {
    return pullFailure(err, {
      what: 'Staffology pull',
      still: 'hcs-sync is still syncing Staffology. Reload this page in a minute.',
      busy: 'hcs-sync is already syncing Staffology. Try again in a minute.',
      // Before 0.24.0 the path does not exist.
      outdated: 'This hcs-sync does not have the Staffology pull yet. It needs updating.',
    });
  }
  if (!data || !Array.isArray(data.errors)) {
    const told = typeof data?.message === 'string' ? data.message.trim() : '';
    return { ok: false, reason: 'failed', message: told.slice(0, 200) || 'The pull failed.' };
  }
  logger.info(`[hcsSyncService] Pulled Staffology via hcs-sync (${data.errors.length} problems)`);
  return { ok: true, pulledAt: data.pulledAt, employees: data.employees, payRuns: data.payRuns, entries: data.entries, problems: data.errors.length };
}

/** The line shown after a Staffology pull. */
function staffologyPullMessage(result) {
  const problems = Number(result?.problems) || 0;
  return problems > 0
    ? `Pulled from Staffology. ${problems} step${problems === 1 ? '' : 's'} had problems; some figures may be old.`
    : 'Pulled from Staffology.';
}

export default { pullEntity, pullBankLines, pullLiveMessage, pullStaffology, staffologyPullMessage, syncBaseUrl };
