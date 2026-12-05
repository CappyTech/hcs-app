// services/grabServicepPaperless.js
import crypto from 'crypto';
// Use promise-limit (installed) instead of ESM-only p-limit to avoid CJS interop issues
import promiseLimit from 'promise-limit';
import mdb from './mongooseDatabaseService.js';
import __paperlessClient from './paperless/paperlessClient.js';
const { makeClient } = __paperlessClient;
import __paperlessUpdateService from './paperless/paperlessUpdateService.js';
const { updatePaperlessWithKashFlowInfo } = __paperlessUpdateService;
import logger from '../../services/loggerService.js'; // your existing logger

const VERBOSE = process.env.PAPERLESS_VERBOSE === 'true' || process.env.DEBUG;

// Module-level guard: prevents concurrent grab runs
let grabRunning = false;
function isGrabRunning() { return grabRunning; }

// When the last grab finished (epoch ms, 0 = never). Used to debounce the
// on-view auto-ingest so opening the list doesn't fire a full sweep on every
// visit; the scheduled job keeps the mirror fresh regardless.
let lastGrabFinishedAt = 0;
function getLastGrabFinishedAt() { return lastGrabFinishedAt; }

// Serialize background CF write-backs to Paperless: docs on a page are processed in
// parallel, and firing one PATCH /documents/:id/ per doc simultaneously makes
// Paperless-ngx 500 every request under write contention. Chain them instead.
let _cfWriteBackChain = Promise.resolve();
function queueCfWriteBack(paperlessId, fn) {
  _cfWriteBackChain = _cfWriteBackChain
    .then(fn)
    .catch(e => logger.warn(`[paperless] CF write-back failed for paperlessId=${paperlessId}: ${e.message}`));
  return _cfWriteBackChain;
}

// Stable stringify: sorts object keys and normalizes dates/arrays for consistent hashing
function stableStringify(value) {
  const seen = new WeakSet();
  const normalize = (v) => {
    if (v instanceof Date) return v.toISOString();
    if (v === null || typeof v !== 'object') return v;
    if (seen.has(v)) return undefined; // break cycles
    seen.add(v);
    if (Array.isArray(v)) {
      return v.map(normalize);
    }
    const keys = Object.keys(v).sort();
    const obj = {};
    for (const k of keys) obj[k] = normalize(v[k]);
    return obj;
  };
  return JSON.stringify(normalize(value));
}

function sha256(str) {
  return crypto.createHash('sha256').update(str || '', 'utf8').digest('hex');
}

// Prefetch all custom field definitions (id -> name) to ensure we can label values without per-doc expands
async function fetchAllCustomFieldsMap(api) {
  const map = new Map();
  try {
    let page = 1;
    const pageSize = 100;
    while (true) {
      const data = await api.listCustomFields({ page, pageSize, ordering: 'name' });
      const results = Array.isArray(data?.results) ? data.results : [];
      for (const r of results) {
        if (r && typeof r.id === 'number') {
          map.set(r.id, { id: r.id, name: r.name, data_type: r.data_type });
        }
      }
      if (!data?.next || results.length === 0) break;
      page += 1;
    }
  } catch (e) {
    logger.warn(`[paperless] Unable to prefetch custom fields: ${e.message}`);
  }
  return map;
}

// Options: { since, query, pageSize, concurrency }
async function grabPaperlessOCR(options = {}) {
  if (grabRunning) {
    logger.warn('[paperless] Grab already in progress — skipping concurrent run.');
    return { processed: 0, skipped: 0, failed: 0 };
  }
  grabRunning = true;
  try {
  const {
    since = process.env.PAPERLESS_SINCE || null,     // ISO string or null
    query = process.env.PAPERLESS_QUERY || null,     // Paperless search string
    pageSize = parseInt(process.env.PAPERLESS_PAGE_SIZE || '50', 10),
    concurrency = parseInt(process.env.PAPERLESS_CONCURRENCY || '5', 10),
  } = options;

  if (VERBOSE) {
    logger.info(`[paperless] Starting grab with filters: since=${since || 'none'}, query=${query || 'none'}, pageSize=${pageSize}, concurrency=${concurrency}`);
  }

  await mdb.connect();
  const api = makeClient();

  // Per-run memoization — each unique correspondent/type/tag fetched at most once per grab
  const corrCache = new Map();
  const typeCache = new Map();
  const tagCache  = new Map();
  const getCorrCached = async (id) => {
    if (!id) return null;
    if (corrCache.has(id)) return corrCache.get(id);
    const val = await api.getCorrespondent(id).catch(() => null);
    corrCache.set(id, val);
    return val;
  };
  const getTypeCached = async (id) => {
    if (!id) return null;
    if (typeCache.has(id)) return typeCache.get(id);
    const val = await api.getDocumentType(id).catch(() => null);
    typeCache.set(id, val);
    return val;
  };
  const getTagCached = async (id) => {
    if (!id) return null;
    if (tagCache.has(id)) return tagCache.get(id);
    const val = await api.getTag(id).catch(() => null);
    tagCache.set(id, val);
    return val;
  };

  const customFieldMap = await fetchAllCustomFieldsMap(api);

  const { OcrDocument, OcrDocumentIngest } = mdb.PAPERLESS;
  if (!OcrDocument || !OcrDocumentIngest) {
    throw new Error('PAPERLESS models not loaded. Ensure OcrDocument and OcrDocumentIngest exist.');
  }

  let page = 1;
  const limit = promiseLimit(concurrency);
  let processed = 0, skipped = 0, failed = 0;
  // Every paperlessId seen in the listing sweep — used by the reconciliation pass below
  const seenIds = new Set();

  while (true) {
    const pageData = await api.listDocuments({ page, pageSize, query, modified__gte: since });

    const results = pageData.results || [];
    for (const d of results) {
      if (d && typeof d.id === 'number') seenIds.add(d.id);
    }
    if (VERBOSE) {
      const nextFlag = pageData && typeof pageData.next !== 'undefined' ? Boolean(pageData.next) : false;
      const total = typeof pageData.count === 'number' ? pageData.count : 'unknown';
      logger.info(`[paperless] page=${page} results=${results.length} total=${total} next=${nextFlag}`);
    }
    if (results.length === 0) break;

    const tasks = results.map(doc => limit(async () => {
      try {
        const ocrText = doc.content || '';
        const modified = doc.modified ? new Date(doc.modified) : null;

        // Resolve related entities and custom fields BEFORE skip decision so any change triggers processing
          const [correspondent, docType, tagsResolved, customFields] = await (async () => {
          const [corr, dtype, tags] = await Promise.all([
            getCorrCached(doc.correspondent),
            getTypeCached(doc.document_type),
            Promise.all((doc.tags || []).map(id => getTagCached(id))).then(a => a.filter(Boolean)),
          ]);

          // Custom fields: prefer presence on list payload; else fetch full document (expand)
          let cf = [];
          const rawCf = doc.custom_fields || doc.customFields || null;
          const mapCF = (entry) => {
            // Paperless custom field value may have shape { id, field: { id, name }, value }
            // or { field: <id>, value } or legacy { name, value }
            const fieldObj = entry && typeof entry.field === 'object' ? entry.field : null;
            const fieldId = fieldObj ? Number(fieldObj.id) : (
              typeof entry.field === 'number' ? Number(entry.field) : Number(entry.fieldId || entry.field_id || entry.id)
            );
            let fieldName = fieldObj && fieldObj.name
              ? String(fieldObj.name)
              : String(entry.name || entry.fieldName || entry.field_name || '');
            // If name still missing but we have an id, try lookup from prefetched map
            if ((!fieldName || fieldName === '') && Number.isFinite(fieldId) && customFieldMap && customFieldMap.size) {
              const meta = customFieldMap.get(Number(fieldId));
              if (meta && meta.name) fieldName = String(meta.name);
            }
            const value = (typeof entry.value !== 'undefined') ? entry.value : (entry.val ?? null);
            return {
              fieldId: Number.isFinite(fieldId) ? fieldId : undefined,
              fieldName: fieldName || undefined,
              value
            };
          };

          const needsName = (arr) => !arr.some(x => x.fieldName);

          if (Array.isArray(rawCf)) {
            cf = rawCf.map(mapCF).filter(x => (x.fieldId || x.fieldName || typeof x.value !== 'undefined'));
            // If names are still missing and our map couldn't fill them, refetch expanded once
            if (needsName(cf)) {
              try {
                const full = await api.getDocument(doc.id, { expand: ['custom_fields', 'custom_fields__field'] });
                const fullCf = full && (full.custom_fields || full.customFields);
                if (Array.isArray(fullCf)) {
                  cf = fullCf.map(mapCF).filter(x => (x.fieldId || x.fieldName || typeof x.value !== 'undefined'));
                }
              } catch (_) { /* ignore */ }
            }
          } else {
            try {
              const full = await api.getDocument(doc.id, { expand: ['custom_fields', 'custom_fields__field'] });
              const fullCf = full && (full.custom_fields || full.customFields);
              if (Array.isArray(fullCf)) {
                cf = fullCf.map(mapCF).filter(x => (x.fieldId || x.fieldName || typeof x.value !== 'undefined'));
              }
            } catch (_) { /* ignore */ }
          }

          return [corr, dtype, tags, cf];
        })();

        // Build the record we intend to persist (excluding transient fields)
        const record = {
          paperlessId: doc.id,
          title: doc.title || null,
          ocrText,
          correspondent: correspondent ? { id: correspondent.id, name: correspondent.name } : undefined,
          documentType: docType ? { id: docType.id, name: docType.name } : undefined,
          tags: (tagsResolved || []).map(t => ({ id: t.id, name: t.name, slug: t.slug })),
          created: doc.created ? new Date(doc.created) : undefined,
          added: doc.added ? new Date(doc.added) : undefined,
          modified,
          archiveSerialNumber: doc.archive_serial_number || null,
          originalFileName: doc.original_file_name || null,
          archivedFileName: doc.archived_file_name || null,
          customFields,
        };

        // Normalize arrays for deterministic hashing
        const normForHash = {
          ...record,
          // sort tags by id then name
          tags: (record.tags || []).slice().sort((a, b) => (a.id - b.id) || String(a.name).localeCompare(String(b.name))),
          // sort custom fields by fieldId then fieldName
          customFields: (record.customFields || []).slice().sort((a, b) => (Number(a.fieldId||0) - Number(b.fieldId||0)) || String(a.fieldName||'').localeCompare(String(b.fieldName||''))),
        };
        const contentHash = sha256(stableStringify(normForHash));

        // Check ingest tracker with composite hash across all persisted fields
        const ingest = await OcrDocumentIngest.findOne({ paperlessId: doc.id }).lean();
        const unchanged = ingest && ingest.lastContentHash === contentHash;

        // Pre-resolve KashFlow purchase number from custom fields — used in both branches.
        // Covers two cases:
        //   1. Hash changed: user just entered the number in Paperless → write it to MongoDB.
        //   2. Hash unchanged: number was already there when first ingested but backfill hadn't
        //      run yet → quietly patch without bumping the hash or status.
        const _cfKfEntry = customFields.find(
          (cf) => /kashflow\s*purchase\s*number/i.test(cf.fieldName || '')
        );
        const _cfKfNum = _cfKfEntry?.value != null ? parseInt(String(_cfKfEntry.value), 10) : NaN;
        const _hasCfKfNum = Number.isFinite(_cfKfNum) && _cfKfNum > 0;

        // Whether the Paperless doc already carries the KashFlow purchase ID as a custom field
        const _cfKfIdIncoming = customFields.some(cf => /kashflow\s*purchase\s*id/i.test(cf.fieldName || ''));

        // Helper: resolve linkage fields from REST when Paperless has a purchase number we haven't stored.
        const resolveCfKfBackfill = async () => {
          if (!_hasCfKfNum || !mdb.REST?.purchase) return {};
          try {
            const existing = await OcrDocument.findOne({ paperlessId: doc.id })
              .select('kashflowPurchaseNumber')
              .lean();
            if (existing?.kashflowPurchaseNumber) return {}; // already linked — nothing to do
            const restPurchase = await mdb.REST.purchase
              .findOne({ Number: _cfKfNum, deletedAt: null, DeletedAt: null }) // a purchase deleted in KashFlow is no link
              .select('Number Id Permalink')
              .lean();
            if (!restPurchase) {
              // Store the number anyway — it IS recorded in Paperless. The doc then shows
              // as "has KF# (no ID) — resolvable" instead of falsely "missing", and
              // resolve-numbers can link it once the purchase appears in REST.
              logger.warn(`[paperless] CF "KashFlow Purchase Number"=${_cfKfNum} not found in REST for paperlessId=${doc.id} — storing number without ID`);
              return { kashflowPurchaseNumber: _cfKfNum };
            }
            const holder = await purchaseHeldElsewhere(OcrDocument, restPurchase.Id, doc.id);
            if (holder) {
              logger.warn(`[paperless] paperlessId=${doc.id} has KashFlow purchase #${_cfKfNum} in its custom fields, but #${holder.paperlessId} already holds that purchase (copied by a Paperless split?) — not linking`);
              return {};
            }
            const patch = { kashflowPurchaseNumber: restPurchase.Number ?? _cfKfNum };
            if (typeof restPurchase.Id === 'number') patch.kashflowPurchaseId = restPurchase.Id;
            if (restPurchase.Permalink) patch.kashflowPermalink = restPurchase.Permalink;
            logger.info(`[paperless] Backfilled KashFlow linkage for paperlessId=${doc.id} (purchase #${_cfKfNum})`);
            return patch;
          } catch (err) {
            logger.warn(`[paperless] KashFlow backfill failed for paperlessId=${doc.id}: ${err.message}`);
            return {};
          }
        };

        if (unchanged) {
          // Silently patch linkage if the CF has a number we haven't captured yet
          if (_hasCfKfNum) {
            const patch = await resolveCfKfBackfill();
            if (Object.keys(patch).length > 0) {
              await OcrDocument.updateOne({ paperlessId: doc.id }, { $set: patch });
            }
          }
          await OcrDocumentIngest.updateOne(
            { paperlessId: doc.id },
            { $set: { status: 'skipped', lastFetchedAt: new Date() } }
          );
          skipped++;
          return;
        }

        // Upsert into OcrDocument (unique: paperlessId)
        const kfBackfill = await resolveCfKfBackfill();

        // Drift guard: if Paperless lost the KF ID CF but MongoDB already has the ID, re-inject
        // the CF so the $set doesn't create drift. Also fire a background write-back to Paperless.
        let finalKfId = kfBackfill.kashflowPurchaseId ?? null;
        if (finalKfId == null && !_cfKfIdIncoming) {
          const _ex = await OcrDocument.findOne({ paperlessId: doc.id })
            .select('kashflowPurchaseId kashflowPurchaseNumber kashflowPermalink lastSendStatus customFields')
            .lean();
          finalKfId = _ex?.kashflowPurchaseId ?? null;
          if (finalKfId != null) {
            queueCfWriteBack(doc.id, () => updatePaperlessWithKashFlowInfo(
              doc.id,
              { Id: _ex.kashflowPurchaseId, Number: _ex.kashflowPurchaseNumber, Permalink: _ex.kashflowPermalink },
              _ex.lastSendStatus,
            ));
          }
        }
        const customFieldsToSave = (finalKfId != null && !_cfKfIdIncoming)
          ? [...(record.customFields || []), { fieldName: 'KashFlow Purchase Id', value: String(finalKfId) }]
          : record.customFields;
        const toPersist = { ...record, customFields: customFieldsToSave, ...kfBackfill, fetchedAt: new Date(), error: null };

        await OcrDocument.updateOne(
          { paperlessId: doc.id },
          { $set: toPersist },
          { upsert: true }
        );

        // Update ingest tracker
        await OcrDocumentIngest.updateOne(
          { paperlessId: doc.id },
          {
            $set: {
              paperlessId: doc.id,
              lastModified: modified || null,
              lastContentHash: contentHash,
              lastFetchedAt: new Date(),
              status: 'fetched',
              error: null,
            },
          },
          { upsert: true }
        );

        processed++;
      } catch (err) {
        failed++;
        logger.error(`[grabServicePaperless] Failed for doc ${doc?.id}: ${err.message}`, { stack: err.stack });
        // Persist error on ingest tracker (so we can reprocess later)
        await mdb.PAPERLESS.OcrDocumentIngest.updateOne(
          { paperlessId: doc?.id },
          {
            $set: {
              paperlessId: doc?.id,
              lastFetchedAt: new Date(),
              status: 'error',
              error: String(err?.message || err),
            },
          },
          { upsert: true }
        );
      }
    }));

    await Promise.allSettled(tasks);

    if (!pageData.next) break;
    page += 1;
  }

  // ── Reconciliation pass: flag MongoDB docs deleted in Paperless ────────────
  // Only valid after a FULL unfiltered sweep (a since/query-filtered listing legitimately
  // omits docs), and only if the listing returned something (an empty listing is more
  // likely an API/permission problem than a truly emptied Paperless).
  // Reaching this point means every listing page fetched without throwing.
  let flaggedDeleted = 0, unflagged = 0;
  if (!since && !query && seenIds.size > 0) {
    const seen = [...seenIds];
    const [flagRes, unflagRes] = await Promise.all([
      // Not seen in Paperless any more → flag (keep the first-noticed timestamp on reruns)
      OcrDocument.updateMany(
        { paperlessId: { $nin: seen }, deletedInPaperlessAt: null },
        { $set: { deletedInPaperlessAt: new Date() } },
      ),
      // Seen again (restored/undeleted) → clear the flag
      OcrDocument.updateMany(
        { paperlessId: { $in: seen }, deletedInPaperlessAt: { $ne: null } },
        { $set: { deletedInPaperlessAt: null } },
      ),
    ]);
    flaggedDeleted = flagRes.modifiedCount || 0;
    unflagged = unflagRes.modifiedCount || 0;
    if (flaggedDeleted > 0) logger.warn(`[grabServicePaperless] Reconciliation: ${flaggedDeleted} MongoDB doc(s) no longer exist in Paperless — flagged deletedInPaperlessAt`);
    if (unflagged > 0) logger.info(`[grabServicePaperless] Reconciliation: ${unflagged} doc(s) reappeared in Paperless — flag cleared`);
  }

  logger.info(`[grabServicePaperless] Complete. processed=${processed} skipped=${skipped} failed=${failed} flaggedDeleted=${flaggedDeleted} unflagged=${unflagged}`);
  return { processed, skipped, failed, flaggedDeleted, unflagged };
  } finally {
    grabRunning = false;
    lastGrabFinishedAt = Date.now();
  }
}

// Ingest a single Paperless document by ID and upsert into Mongo
/**
 * The other document already linked to this KashFlow purchase, if any.
 *
 * A purchase is one invoice, so it belongs to one document. Paperless's split
 * tool copies the original's custom fields — KashFlow Purchase Id and Number
 * included — onto every invoice split out of it, so each copy arrived looking
 * linked to the original's purchase and was treated as already in KashFlow
 * (#1163–#1172). A link read from custom fields is only taken when no other
 * document holds that purchase.
 */
export async function purchaseHeldElsewhere(OcrDocument, purchaseId, paperlessId) {
  if (purchaseId == null) return null;
  return OcrDocument.findOne({ kashflowPurchaseId: purchaseId, paperlessId: { $ne: paperlessId }, deletedInPaperlessAt: null })
    .select('paperlessId')
    .lean();
}

async function ingestOnePaperlessDoc(paperlessId) {
  if (!Number.isFinite(Number(paperlessId))) throw new Error('paperlessId must be a number');
  await mdb.connect();
  const api = makeClient();
  const { OcrDocument, OcrDocumentIngest } = mdb.PAPERLESS;
  if (!OcrDocument || !OcrDocumentIngest) {
    throw new Error('PAPERLESS models not loaded. Ensure OcrDocument and OcrDocumentIngest exist.');
  }

  // Fetch full document with expansions so we can resolve custom fields cleanly
  let doc;
  try {
    doc = await api.getDocument(Number(paperlessId), { expand: ['custom_fields', 'custom_fields__field'] });
  } catch (fetchErr) {
    const is404 = fetchErr?.response?.status === 404 || /not found/i.test(fetchErr?.message || '');
    const errMsg = is404
      ? `Document #${paperlessId} not found in Paperless (404) — it may have been deleted`
      : `Failed to fetch document #${paperlessId} from Paperless: ${fetchErr.message}`;
    logger.warn(`[paperless] ${errMsg}`);
    // Persist error state so the ingest tracker reflects the failure
    await OcrDocumentIngest.updateOne(
      { paperlessId: Number(paperlessId) },
      { $set: { paperlessId: Number(paperlessId), lastFetchedAt: new Date(), status: 'error', error: errMsg } },
      { upsert: true }
    );
    if (is404) {
      await OcrDocument.updateOne(
        { paperlessId: Number(paperlessId) },
        { $set: { error: errMsg, fetchedAt: new Date() } }
      );
      // 404 = deleted in Paperless — flag it (keep the first-noticed timestamp)
      await OcrDocument.updateOne(
        { paperlessId: Number(paperlessId), deletedInPaperlessAt: null },
        { $set: { deletedInPaperlessAt: new Date() } }
      );
    }
    const err = new Error(errMsg);
    err.status = is404 ? 404 : 502;
    throw err;
  }
  if (!doc || typeof doc.id !== 'number') throw new Error('Paperless document not found');

  const [correspondent, docType, tagsResolved] = await Promise.all([
    api.getCorrespondent(doc.correspondent).catch(() => null),
    api.getDocumentType(doc.document_type).catch(() => null),
    Promise.all((doc.tags || []).map((id) => api.getTag(id).catch(() => null))).then((a) => a.filter(Boolean)),
  ]);

  // Paperless does not expand custom_fields__field, so entries arrive as
  // { field: <id>, value } with no name. Resolve names from the definitions list
  // like the grab path does — a nameless save breaks the KashFlow CF lookups below
  // and, via the drift guard, triggers a needless write-back to Paperless.
  const customFieldsRaw = doc.custom_fields || doc.customFields || [];
  const needsNameMap = Array.isArray(customFieldsRaw) && customFieldsRaw.some(
    (entry) => !(entry && typeof entry.field === 'object' && entry.field?.name) && !(entry?.name || entry?.fieldName || entry?.field_name),
  );
  const customFieldMap = needsNameMap ? await fetchAllCustomFieldsMap(api) : new Map();

  const mapCF = (entry) => {
    const fieldObj = entry && typeof entry.field === 'object' ? entry.field : null;
    const fieldId = fieldObj ? Number(fieldObj.id) : (typeof entry.field === 'number' ? Number(entry.field) : Number(entry.fieldId || entry.field_id || entry.id));
    let fieldName = fieldObj && fieldObj.name ? String(fieldObj.name) : String(entry.name || entry.fieldName || entry.field_name || '');
    if (!fieldName && Number.isFinite(fieldId)) fieldName = customFieldMap.get(fieldId)?.name || '';
    const value = typeof entry.value !== 'undefined' ? entry.value : entry.val ?? null;
    return { fieldId: Number.isFinite(fieldId) ? fieldId : undefined, fieldName: fieldName || undefined, value };
  };
  const customFields = Array.isArray(customFieldsRaw) ? customFieldsRaw.map(mapCF).filter((x) => (x.fieldId || x.fieldName || typeof x.value !== 'undefined')) : [];

  const modified = doc.modified ? new Date(doc.modified) : null;
  const record = {
    paperlessId: doc.id,
    title: doc.title || null,
    ocrText: doc.content || '',
    correspondent: correspondent ? { id: correspondent.id, name: correspondent.name } : undefined,
    documentType: docType ? { id: docType.id, name: docType.name } : undefined,
    tags: (tagsResolved || []).map((t) => ({ id: t.id, name: t.name, slug: t.slug })),
    created: doc.created ? new Date(doc.created) : undefined,
    added: doc.added ? new Date(doc.added) : undefined,
    modified,
    archiveSerialNumber: doc.archive_serial_number || null,
    originalFileName: doc.original_file_name || null,
    archivedFileName: doc.archived_file_name || null,
    customFields,
  };

  const normForHash = {
    ...record,
    tags: (record.tags || []).slice().sort((a, b) => (a.id - b.id) || String(a.name).localeCompare(String(b.name))),
    customFields: (record.customFields || []).slice().sort((a, b) => (Number(a.fieldId || 0) - Number(b.fieldId || 0)) || String(a.fieldName || '').localeCompare(String(b.fieldName || ''))),
  };
  const contentHash = sha256(stableStringify(normForHash));

  // Backfill KashFlow linkage from custom fields when the dedicated fields are not yet set.
  // If the Paperless document has "KashFlow Purchase Number" as a custom field but the DB
  // record has no kashflowPurchaseNumber, look the purchase up in the REST collection and
  // populate all linkage fields so the document appears correctly linked without a re-send.
  const kfBackfill = {};
  let _ingestExistingLink = null;
  try {
    _ingestExistingLink = await OcrDocument.findOne({ paperlessId: doc.id })
      .select('kashflowPurchaseNumber kashflowPurchaseId kashflowPermalink lastSendStatus customFields')
      .lean();
    if (!_ingestExistingLink?.kashflowPurchaseNumber) {
      const cfNumber = customFields.find(
        (cf) => /kashflow\s*purchase\s*number/i.test(cf.fieldName || '')
      );
      const rawNum = cfNumber?.value;
      const cfPurchaseNum = rawNum != null ? parseInt(String(rawNum), 10) : NaN;
      if (Number.isFinite(cfPurchaseNum) && cfPurchaseNum > 0 && mdb.REST?.purchase) {
        const restPurchase = await mdb.REST.purchase
          .findOne({ Number: cfPurchaseNum, deletedAt: null, DeletedAt: null }) // a purchase deleted in KashFlow is no link
          .select('Number Id Permalink')
          .lean();
        const holder = restPurchase ? await purchaseHeldElsewhere(OcrDocument, restPurchase.Id, doc.id) : null;
        if (holder) {
          logger.warn(
            `[paperless] paperlessId=${doc.id} has KashFlow purchase #${cfPurchaseNum} in its custom fields, but #${holder.paperlessId} already holds that purchase (copied by a Paperless split?) — not linking`
          );
        } else if (restPurchase) {
          kfBackfill.kashflowPurchaseNumber = restPurchase.Number ?? cfPurchaseNum;
          if (typeof restPurchase.Id === 'number') kfBackfill.kashflowPurchaseId = restPurchase.Id;
          if (restPurchase.Permalink) kfBackfill.kashflowPermalink = restPurchase.Permalink;
          logger.info(
            `[paperless] Backfilled KashFlow linkage for paperlessId=${doc.id} from custom field (purchase #${cfPurchaseNum})`
          );
        } else {
          // Store the number anyway — it IS recorded in Paperless. The doc then shows
          // as "has KF# (no ID) — resolvable" instead of falsely "missing".
          kfBackfill.kashflowPurchaseNumber = cfPurchaseNum;
          logger.warn(
            `[paperless] Custom field "KashFlow Purchase Number"=${cfPurchaseNum} not found in REST purchases for paperlessId=${doc.id} — storing number without ID`
          );
        }
      }
    }
  } catch (backfillErr) {
    logger.warn(`[paperless] KashFlow backfill failed for paperlessId=${doc.id}: ${backfillErr.message}`);
  }

  // Drift guard: same logic as the grab path — if Paperless lost the CF but MongoDB has the ID,
  // inject the CF entry and fire a background write-back so Paperless catches up.
  const _cfKfIdIncoming = customFields.some(cf => /kashflow\s*purchase\s*id/i.test(cf.fieldName || ''));
  const finalKfId = kfBackfill.kashflowPurchaseId ?? (_ingestExistingLink?.kashflowPurchaseId ?? null);
  const customFieldsToSave = (finalKfId != null && !_cfKfIdIncoming)
    ? [...customFields, { fieldName: 'KashFlow Purchase Id', value: String(finalKfId) }]
    : customFields;
  if (finalKfId != null && !_cfKfIdIncoming) {
    if (!kfBackfill.kashflowPurchaseId) kfBackfill.kashflowPurchaseId = finalKfId;
    queueCfWriteBack(doc.id, () => updatePaperlessWithKashFlowInfo(
      doc.id,
      { Id: finalKfId, Number: kfBackfill.kashflowPurchaseNumber ?? _ingestExistingLink?.kashflowPurchaseNumber ?? null, Permalink: kfBackfill.kashflowPermalink ?? _ingestExistingLink?.kashflowPermalink ?? null },
      _ingestExistingLink?.lastSendStatus ?? null,
    ));
  }

  // Upsert document and tracker (doc fetched successfully, so it exists in Paperless)
  await OcrDocument.updateOne(
    { paperlessId: doc.id },
    { $set: { ...record, customFields: customFieldsToSave, ...kfBackfill, fetchedAt: new Date(), error: null, deletedInPaperlessAt: null } },
    { upsert: true }
  );
  await OcrDocumentIngest.updateOne(
    { paperlessId: doc.id },
    {
      $set: {
        paperlessId: doc.id,
        lastModified: modified || null,
        lastContentHash: contentHash,
        lastFetchedAt: new Date(),
        status: 'fetched',
        error: null,
      },
    },
    { upsert: true }
  );

  if (VERBOSE) logger.info(`[paperless] Ingested single doc paperlessId=${doc.id}`);
  return { paperlessId: doc.id, status: 'fetched' };
}

export default { grabPaperlessOCR, ingestOnePaperlessDoc, isGrabRunning, getLastGrabFinishedAt };
