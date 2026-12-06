// Start-up, once: decode plain text that the old request sanitiser stored
// entity-encoded.
//
// Before 6.189.3 the global xssSanitize ran filterXSS on every request string,
// which turned `<` into `&lt;` and `>` into `&gt;` before the value was saved.
// Views escape on output, so the user saw "barrier &lt; 2.1m". Plain text is
// now stored as typed (services/securityService.js); this puts back what was
// typed in the records saved before.
//
// filterXSS's text escaping only ever produced `&lt;` and `&gt;` (it left `&`
// and quotes alone), so those two are all that's decoded. Fields that hold
// HTML (any key ending in "html": contentHtml, headerHtml, footerHtml, a
// queued email's html) are left alone, since there `&lt;` is real markup.
// Logs and records of what was sent elsewhere (audit log, API logs, security
// events, queued notifications, Paperless snapshots and OCR text) are skipped:
// they're history, and their text didn't come from a form. REST and
// STAFFOLOGY belong to the sync services and aren't touched.
//
// Writes go through the raw collection, so the audit trail and updatedAt are
// untouched. Finished runs are recorded in jobState and never repeat; a run
// that stops part-way picks up again next start (decoding is idempotent for
// anything the old sanitiser could have stored).
//
// Everything above "Database" is pure, for testing without a database.
import mdb from './mongooseDatabaseService.js';
import jobState from './jobStateService.js';
import logger from '../../services/loggerService.js';

export const JOB_NAME = 'migration:plain-text-decode';
export const NAMESPACES = ['INTERNAL', 'PAPERLESS', 'WEB'];
export const SKIP_MODELS = new Set([
  // INTERNAL infrastructure, logs and outgoing messages
  'session', 'auditLog', 'securityEvent', 'jobState', 'notification',
  'kashflowApiLog', 'paperlessApiLog', 'staffologyApiLog',
  // PAPERLESS text from Paperless itself, and snapshots/logs
  'DocumentText', 'OcrDocumentIngest', 'MailRuleSnapshot', 'NotificationLog', 'ShadowReport',
]);

const ENCODED = /&(lt|gt);/;

/** A key whose value is HTML, not plain text. Pure. */
export function isHtmlKey(key) {
  return /html$/i.test(String(key));
}

/** Decode the two entities filterXSS put into plain text. Pure. */
export function decodeText(s) {
  return s.replace(/&lt;/g, '<').replace(/&gt;/g, '>');
}

function isPlainObject(v) {
  if (v === null || typeof v !== 'object') return false;
  const proto = Object.getPrototypeOf(v);
  return proto === Object.prototype || proto === null;
}

/**
 * Decode a stored value. Returns { value, changed }. Strings are decoded,
 * arrays and plain objects walked (skipping HTML keys); anything else (dates,
 * ObjectIds, binary, numbers) is returned as is. Pure.
 */
export function decodeValue(value) {
  if (typeof value === 'string') {
    if (!ENCODED.test(value)) return { value, changed: false };
    return { value: decodeText(value), changed: true };
  }
  if (Array.isArray(value)) {
    let changed = false;
    const out = value.map((v) => {
      const r = decodeValue(v);
      if (r.changed) changed = true;
      return r.value;
    });
    return changed ? { value: out, changed } : { value, changed: false };
  }
  if (isPlainObject(value)) {
    let changed = false;
    const out = {};
    for (const [k, v] of Object.entries(value)) {
      if (isHtmlKey(k)) { out[k] = v; continue; }
      const r = decodeValue(v);
      if (r.changed) changed = true;
      out[k] = r.value;
    }
    return changed ? { value: out, changed } : { value, changed: false };
  }
  return { value, changed: false };
}

/**
 * The $set for one stored document: its changed top-level fields, decoded, or
 * null when nothing needs decoding. Pure.
 */
export function decodeDocument(doc) {
  const set = {};
  for (const [k, v] of Object.entries(doc || {})) {
    if (k === '_id' || isHtmlKey(k)) continue;
    const r = decodeValue(v);
    if (r.changed) set[k] = r.value;
  }
  return Object.keys(set).length ? set : null;
}

// ── Database ─────────────────────────────────────────────────────────────

const BATCH = 250;

async function decodeCollection(collection) {
  let ops = [];
  let fixed = 0;
  const flush = async () => {
    if (!ops.length) return;
    await collection.bulkWrite(ops, { ordered: false });
    fixed += ops.length;
    ops = [];
  };
  for await (const doc of collection.find({})) {
    const set = decodeDocument(doc);
    if (set) ops.push({ updateOne: { filter: { _id: doc._id }, update: { $set: set } } });
    if (ops.length >= BATCH) await flush();
  }
  await flush();
  return fixed;
}

/** Run once. Returns { [ns.model]: documents fixed }, or null if already done. */
export async function decodeStoredPlainText() {
  const done = await jobState.get(JOB_NAME);
  if (done && done.lastOutcome === 'ok') return null;

  const fixed = {};
  for (const ns of NAMESPACES) {
    const bucket = mdb[ns];
    if (!bucket) continue;
    for (const [name, Model] of Object.entries(bucket)) {
      if (name === 'connection' || SKIP_MODELS.has(name) || !Model?.collection) continue;
      const n = await decodeCollection(Model.collection);
      if (n) fixed[`${ns}.${name}`] = n;
    }
  }
  const total = Object.values(fixed).reduce((a, b) => a + b, 0);
  if (total) {
    logger.info(`[migration] plain text: decoded &lt;/&gt; stored by the old sanitiser in ${total} record(s): ${Object.entries(fixed).map(([k, n]) => `${k} ${n}`).join(', ')}`);
  }
  await jobState.record(JOB_NAME, { outcome: 'ok', result: { fixed: total } });
  return fixed;
}

export default { decodeStoredPlainText };
