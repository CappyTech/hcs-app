/**
 * staffologyApiLogService — record hcs-app's own Staffology API calls in the
 * `staffologyApiLog` INTERNAL collection, and read them back together with
 * hcs-sync's calls (STAFFOLOGY database, `staffologyapilogs`, hcs-sync 0.21.0+)
 * for the /logs/staffology page.
 *
 * Only the request line, status, timing, error and the *shape* of the body are
 * kept: Staffology responses are payroll data, so values are never stored, and
 * the API key never is. Log failures are swallowed so they never break a call.
 */
import logger from './loggerService.js';
import mdb from '../mongoose/services/mongooseDatabaseService.js';

export const STAFFOLOGY_BASE = 'https://api.staffology.co.uk';
export const SYNC_COLLECTION = 'staffologyapilogs';

let _model = null;
export function setModel(model) { _model = model; }
const getModel = () => _model || mdb.INTERNAL?.staffologyApiLog || null;

/** Shape of a body without its values. */
export function summarize(body) {
  if (body == null) return null;
  if (Buffer.isBuffer(body) || body instanceof ArrayBuffer) return { redacted: true, kind: 'bytes', length: body.byteLength ?? body.length };
  if (Array.isArray(body)) return { redacted: true, kind: 'array', itemCount: body.length };
  if (typeof body === 'object') {
    const keys = Object.keys(body);
    return { redacted: true, kind: 'object', keyCount: keys.length, sampleKeys: keys.slice(0, 20) };
  }
  return { redacted: true, kind: typeof body, length: String(body).length };
}

/** The path (and query) of a Staffology URL, without the host. */
export function pathOf(url, params) {
  let p = String(url || '');
  if (p.startsWith(STAFFOLOGY_BASE)) p = p.slice(STAFFOLOGY_BASE.length) || '/';
  const q = params && typeof params === 'object'
    ? Object.entries(params).filter(([, v]) => v != null && v !== '').map(([k, v]) => `${k}=${v}`).join('&')
    : '';
  return q ? `${p}?${q}` : p;
}

async function write(entry) {
  try {
    const model = getModel();
    if (model) await model.create(entry);
  } catch (err) {
    logger.warn(`[staffologyApiLog] Failed to write log entry: ${err.message}`);
  }
}

/**
 * GET through `http` (axios or a stand-in), logging the outcome. Resolves or
 * rejects exactly as http.get would.
 */
export async function loggedGet(http, url, config = {}) {
  const t0 = Date.now();
  const where = pathOf(url, config.params);
  try {
    const res = await http.get(url, config);
    write({ direction: 'response', method: 'GET', url: where, status: res?.status ?? 200, responseBody: summarize(res?.data), durationMs: Date.now() - t0 });
    return res;
  } catch (err) {
    write({ direction: 'error', method: 'GET', url: where, status: err?.response?.status ?? null, errorMessage: String(err?.message || 'error').slice(0, 500), durationMs: Date.now() - t0 });
    throw err;
  }
}

/** One hcs-sync log row in the shape the API log page uses. */
export function fromSyncRow(r) {
  return {
    origin: 'hcs-sync',
    direction: r.ok ? 'response' : 'error',
    method: r.method || 'GET',
    url: r.query ? `${r.path}?${r.query}` : r.path,
    status: r.status ?? null,
    durationMs: r.durationMs ?? null,
    // hcs-sync stores a string; anything else (a stray object) must not break the page.
    errorMessage: r.error == null ? null : (typeof r.error === 'string' ? r.error : JSON.stringify(r.error)),
    createdAt: r.at,
    details: { runId: r.runId, trigger: r.requestedBy, attempt: r.attempt, retrying: Boolean(r.retrying) },
  };
}

/** Newest first, both origins merged. `direction` filters to response/error. */
export async function recentEntries({ limit = 500, direction } = {}) {
  const want = direction === 'response' || direction === 'error' ? direction : null;
  const appModel = getModel();
  const syncColl = mdb.STAFFOLOGY?.connection?.collection?.(SYNC_COLLECTION) || null;
  const [app, sync] = await Promise.all([
    appModel
      ? appModel.find(want ? { direction: want } : {}).sort({ createdAt: -1 }).limit(limit).lean().catch(() => [])
      : [],
    syncColl
      ? syncColl.find(want ? { ok: want === 'response' } : {}).sort({ at: -1 }).limit(limit).toArray().catch((err) => {
        logger.warn(`[staffologyApiLog] Could not read hcs-sync's log: ${err.message}`);
        return [];
      })
      : [],
  ]);
  return [
    ...app.map((e) => ({ ...e, origin: 'hcs-app', details: e.responseBody || null })),
    ...sync.map(fromSyncRow),
  ]
    .sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt))
    .slice(0, limit);
}

export default { setModel, summarize, pathOf, loggedGet, fromSyncRow, recentEntries };
