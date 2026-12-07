import fs from 'fs';
import path from 'path';
import logger from '../../services/loggerService.js';
import mdb from '../services/mongooseDatabaseService.js';
import staffologyApiLog from '../../services/staffologyApiLogService.js';
import { fileURLToPath } from 'node:url';
import { dirname as _esmDirname } from 'node:path';
const __filename = fileURLToPath(import.meta.url);
const __dirname = _esmDirname(__filename);

const LOG_PATH = path.join(__dirname, "..", "..", "logs", "app.json.log");

/**
 * Parse the JSON log file and return an array of parsed entries (newest last).
 * @param {number} [limit] – max lines to read from the tail of the file
 * @returns {object[]}
 */
function readLogEntries(limit = 500) {
  if (!fs.existsSync(LOG_PATH)) return [];
  const lines = fs.readFileSync(LOG_PATH, "utf8").trim().split("\n");
  const tail = limit ? lines.slice(-limit) : lines;
  const entries = [];
  tail.forEach((line) => {
    try {
      entries.push(JSON.parse(line));
    } catch (_) {
      /* skip malformed */
    }
  });
  return entries;
}

/**
 * Parse a log timestamp for sorting. The JSON log writes "DD-MM-YYYY HH:mm:ss"
 * (see loggerService), which `new Date()` cannot parse — it returns Invalid Date,
 * so a `new Date(a) - new Date(b)` comparator yields NaN and the sort silently
 * does nothing, leaving entries in file (oldest-first) order. Parse the real
 * format here, and fall back to native parsing for any ISO lines.
 * @param {string} ts
 * @returns {number} epoch ms (0 when unparseable, so it sorts oldest)
 */
function logTsMs(ts) {
  const m = /^(\d{2})-(\d{2})-(\d{4})[ T](\d{2}):(\d{2}):(\d{2})/.exec(String(ts || ""));
  if (m) {
    const [, dd, mo, yyyy, hh, mi, ss] = m;
    return new Date(Number(yyyy), Number(mo) - 1, Number(dd), Number(hh), Number(mi), Number(ss)).getTime();
  }
  const t = new Date(ts).getTime();
  return Number.isNaN(t) ? 0 : t;
}

/**
 * Bucket entries by level.
 */
function bucketByLevel(entries) {
  const logsByLevel = { info: [], debug: [], warn: [], error: [] };
  entries.forEach((e) => {
    const lvl = e.level?.toLowerCase();
    if (logsByLevel[lvl]) logsByLevel[lvl].push(e);
  });
  return logsByLevel;
}

/* ── GET /logs  (HTML page) ── */
export const getLogs = async (req, res) => {
  const entries = readLogEntries(500);
  // Newest-first, to match the live /logs/api pagination.
  entries.sort((a, b) => logTsMs(b.timestamp) - logTsMs(a.timestamp));
  const logsByLevel = bucketByLevel(entries);

  res.render(path.join("tailwindcss", "admin", "logger"), {
    title: "Application Logs",
    logsByLevel,
  });
};

/* ── GET /logs/api?page=1&limit=100&level=error  (JSON – infinite scroll) ── */
export const getLogsApi = async (req, res) => {
  try {
    const all = readLogEntries(2000);

    // Optional level filter
    const levelFilter = req.query.level?.toLowerCase();
    const filtered = levelFilter
      ? all.filter((e) => e.level?.toLowerCase() === levelFilter)
      : all;

    // Sort newest-first (parse the DD-MM-YYYY HH:mm:ss log format correctly)
    filtered.sort((a, b) => logTsMs(b.timestamp) - logTsMs(a.timestamp));

    // Paginate
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const limit = Math.min(
      Math.max(parseInt(req.query.limit, 10) || 100, 1),
      500,
    );
    const start = (page - 1) * limit;
    const items = filtered.slice(start, start + limit);

    res.json({
      page,
      limit,
      total: filtered.length,
      totalPages: Math.ceil(filtered.length / limit),
      items,
    });
  } catch (err) {
    logger.error("Logs API error: " + err.message);
    res.status(500).json({ error: "Failed to read logs" });
  }
};

/* ── DELETE /logs/clear  (clear log file) ── */
export const clearLogs = async (req, res) => {
  try {
    fs.writeFileSync(LOG_PATH, "", "utf8");
    logger.info("Log file cleared by admin");
    res.json({ success: true });
  } catch (err) {
    logger.error("Clear logs error: " + err.message);
    res.status(500).json({ error: "Failed to clear logs" });
  }
};

/* ── GET /logs/download?level=error  (download as .jsonl) ── */
export const downloadLogs = async (req, res) => {
  try {
    const all = readLogEntries(5000);
    const levelFilter = req.query.level?.toLowerCase();
    const filtered = levelFilter
      ? all.filter((e) => e.level?.toLowerCase() === levelFilter)
      : all;

    const filename = levelFilter
      ? `logs-${levelFilter}-${Date.now()}.jsonl`
      : `logs-all-${Date.now()}.jsonl`;

    res.setHeader("Content-Type", "application/x-ndjson");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.send(filtered.map((e) => JSON.stringify(e)).join("\n"));
  } catch (err) {
    logger.error("Download logs error: " + err.message);
    res.status(500).json({ error: "Failed to download logs" });
  }
};

// ── Shared helper for MongoDB API log pages ──────────────────────────────────

async function getApiLogPage(res, { modelName, title, source }) {
  try {
    const model = mdb.INTERNAL?.[modelName];
    if (!model) {
      return res.render(path.join("tailwindcss", "admin", "apiLogs"), {
        title,
        source,
        entries: [],
        stats: { request: 0, response: 0, error: 0 },
        unavailable: true,
      });
    }

    const limit = 500;
    const entries = await model
      .find({})
      .sort({ createdAt: -1 })
      .limit(limit)
      .lean();

    const stats = { request: 0, response: 0, error: 0 };
    for (const e of entries) {
      if (e.direction === 'request') stats.request++;
      else if (e.direction === 'response') stats.response++;
      else if (e.direction === 'error') stats.error++;
    }

    res.render(path.join("tailwindcss", "admin", "apiLogs"), {
      title,
      source,
      entries,
      stats,
      unavailable: false,
    });
  } catch (err) {
    logger.error(`${title} logs page error: ${err.message}`);
    res.status(500).render(path.join("tailwindcss", "error"), { title: "500 - Error", error: { title: "500 - Error", message: "Failed to load API logs." } });
  }
}

/* ── GET /logs/kashflow  (KashFlow API log viewer) ── */
export const getKashflowApiLogs = (req, res) =>
  getApiLogPage(res, { modelName: 'kashflowApiLog', title: 'KashFlow API Logs', source: 'kashflow' });

/* ── GET /logs/paperless  (Paperless API log viewer) ── */
export const getPaperlessApiLogs = (req, res) =>
  getApiLogPage(res, { modelName: 'paperlessApiLog', title: 'Paperless API Logs', source: 'paperless' });

/* ── GET /logs/kashflow/data  (JSON — for live refresh) ── */
export const getKashflowApiLogsData = async (req, res) => {
  try {
    const model = mdb.INTERNAL?.kashflowApiLog;
    if (!model) return res.json({ entries: [] });
    const limit = Math.max(1, Math.min(parseInt(req.query.limit, 10) || 200, 500));
    const direction = req.query.direction;
    const filter = direction ? { direction } : {};
    const entries = await model.find(filter).sort({ createdAt: -1 }).limit(limit).lean();
    res.json({ entries });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};

/* ── GET /logs/paperless/data  (JSON — for live refresh) ── */
export const getPaperlessApiLogsData = async (req, res) => {
  try {
    const model = mdb.INTERNAL?.paperlessApiLog;
    if (!model) return res.json({ entries: [] });
    const limit = Math.max(1, Math.min(parseInt(req.query.limit, 10) || 200, 500));
    const direction = req.query.direction;
    const filter = direction ? { direction } : {};
    const entries = await model.find(filter).sort({ createdAt: -1 }).limit(limit).lean();
    res.json({ entries });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};

/* ── GET /logs/staffology  (Staffology API log viewer: hcs-app + hcs-sync) ── */
export const getStaffologyApiLogs = async (req, res) => {
  try {
    const entries = await staffologyApiLog.recentEntries({ limit: 500 });
    const stats = { request: 0, response: 0, error: 0 };
    for (const e of entries) if (stats[e.direction] != null) stats[e.direction]++;
    res.render(path.join("tailwindcss", "admin", "apiLogs"), {
      title: 'Staffology API Logs',
      source: 'staffology',
      entries,
      stats,
      showOrigin: true,
      unavailable: !mdb.INTERNAL?.staffologyApiLog && !mdb.STAFFOLOGY?.connection,
    });
  } catch (err) {
    logger.error(`Staffology API logs page error: ${err.message}`);
    res.status(500).render(path.join("tailwindcss", "error"), { title: "500 - Error", error: { title: "500 - Error", message: "Failed to load API logs." } });
  }
};

/* ── GET /logs/staffology/data  (JSON) ── */
export const getStaffologyApiLogsData = async (req, res) => {
  try {
    const limit = Math.max(1, Math.min(parseInt(req.query.limit, 10) || 200, 500));
    const entries = await staffologyApiLog.recentEntries({ limit, direction: req.query.direction });
    res.json({ entries });
  } catch (err) {
    res.status(500).json({ error: err.message });
  }
};

export default { getLogs, getLogsApi, clearLogs, downloadLogs, getKashflowApiLogs, getPaperlessApiLogs, getKashflowApiLogsData, getPaperlessApiLogsData, getStaffologyApiLogs, getStaffologyApiLogsData };
