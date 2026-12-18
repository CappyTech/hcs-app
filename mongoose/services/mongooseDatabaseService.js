__dotenv.config();
import fs from 'fs';
import path from 'path';
import tunnel from 'tunnel-ssh';
import mongoose from 'mongoose';
import logger from '../../services/loggerService.js';
import configService from '../../services/configService.js';
import auditPlugin from './auditPlugin.js';
import { slugPlugin } from './slugService.js';
import { archivePlugin } from './archiveService.js';
import { SLUG_SOURCES } from '../config/addressConfig.js';
import { CUSTOM_PATH } from '../config/customiseConfig.js';

// INTERNAL models that never get the company's own details: logs, sessions,
// settings stores and other machinery nobody reads as a "thing".
const CUSTOM_EXCLUDE = new Set([
  'auditLog', 'session', 'appConfig', 'appIcon', 'companyConfigVersion', 'overviewConfig', 'jobRoleConfig',
  'inAppNotification', 'notification', 'securityEvent', 'kashflowApiLog', 'paperlessApiLog', 'staffologyApiLog',
  'alert', 'alertDestination', 'alertRoute', 'meta', 'workbookImport', 'navPreference', 'learningPreference', 'layoutPreference', 'homeLayout', 'emailPreference', 'payrollTaxRates',
]);
import __dotenv from 'dotenv';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { dirname as _esmDirname } from 'node:path';
const __filename = fileURLToPath(import.meta.url);
const __dirname = _esmDirname(__filename);

// INTERNAL models excluded from the audit trail: the audit log itself, plus
// high-frequency infrastructure writes (session activity) that would flood it,
// and parked workbook uploads (the import itself is audited record by record).
// In-app notifications are excluded too: one is written per person per notice
// and every "mark as read" is an update, which would swamp the trail.
// The uploaded app icon is binary; its upload is logged by the controller.
// Alert groups are excluded: every repeat of an alert updates its group.
export const AUDIT_EXCLUDE_MODELS = (process.env.AUDIT_EXCLUDE_MODELS || 'auditLog,session,workbookImport,inAppNotification,appIcon,alert')
  .split(',').map((s) => s.trim()).filter(Boolean);

const mdb = { REST: {}, INTERNAL: {}, PAPERLESS: {}, WEB: {}, STAFFOLOGY: {} };
let isConnected = false;
let sshServer = null;

const isTunnelEnabled = configService.get('SSH_TUNNEL_ENABLED') === 'true';

function getUriWithDb(baseUri, dbName) {
  // Replace or append the db segment before query string, robust to URIs without a path
  if (!baseUri) return '';
  const [left, query = ''] = baseUri.split('?');
  const trimmed = left.replace(/\/+$/, '');
  const protoMatch = /^mongodb(\+srv)?:\/\//.test(trimmed);
  if (protoMatch) {
    // afterHost: portion after protocol+host (may be empty or like '/admin')
    const afterHost = trimmed.replace(/^mongodb(\+srv)?:\/\/[^/]+/, '');
    let newLeft;
    if (afterHost) {
      // Replace last path segment with dbName
      newLeft = trimmed.replace(/\/(?:[^/]*)$/, `/${dbName}`);
    } else {
      // No path present; append '/dbName'
      newLeft = `${trimmed}/${dbName}`;
    }
    return query ? `${newLeft}?${query}` : newLeft;
  }
  const newLeft = `${trimmed}/${dbName}`;
  return query ? `${newLeft}?${query}` : newLeft;
}

function buildBaseMongoUriFromParts() {
  // Build a base Mongo URI from discrete config values when MONGO_URI is not provided
  const host = (configService.get('MONGO_HOST', 'localhost')).trim();
  const port = parseInt(configService.get('MONGO_PORT', '27017'), 10);
  const user = configService.get('MONGO_USER') ? String(configService.get('MONGO_USER')) : '';
  const pass = configService.get('MONGO_PASS') ? String(configService.get('MONGO_PASS')) : '';
  const authSource = (configService.get('MONGO_AUTH_SOURCE', 'admin')).trim();

  let left;
  if (user && pass) {
    // Encode credentials to support special characters
    const encUser = encodeURIComponent(user);
    const encPass = encodeURIComponent(pass);
    left = `mongodb://${encUser}:${encPass}@${host}:${port}`;
    return `${left}?authSource=${encodeURIComponent(authSource)}`;
  }
  // No auth
  left = `mongodb://${host}:${port}`;
  return left;
}

async function createNamespace(ns, connection) {
  const baseDir = path.join(__dirname, '..', 'models', 'mongoose', ns);
  const files = fs.existsSync(baseDir) ? fs.readdirSync(baseDir) : [];
  // Ensure namespace bucket exists
  if (!mdb[ns]) mdb[ns] = {};
  for (const file of files) {
    if (!file.endsWith('.js')) continue;
    const modelModule = await import(pathToFileURL(path.join(baseDir, file)).href);
    const { modelName, schema } = modelModule.default ?? modelModule;
    if (!modelName || !schema) {
      logger.warn(`Skipping model in ${ns}: ${file} (missing modelName/schema)`);
      continue;
    }
    // Attach the audit trail to INTERNAL and WEB models, skipping the audit log
    // itself and high-frequency infrastructure collections (e.g. session writes).
    // WEB is included deliberately: it holds the published website copy, and
    // "who changed this and when" is the whole point of an editorial trail.
    if ((ns === 'INTERNAL' || ns === 'WEB') && !AUDIT_EXCLUDE_MODELS.includes(modelName)) {
      schema.plugin(auditPlugin, { modelName });
    }
    // Archive instead of delete (archiveService): every INTERNAL model except
    // the audit log and the collections the trail skips gets archivedAt and
    // the shared hide-archived filter. REST (sync-owned) never does.
    if (ns === 'INTERNAL' && !AUDIT_EXCLUDE_MODELS.includes(modelName)) {
      schema.plugin(archivePlugin);
    }
    // Readable addresses (/sites/<slug>): models with a natural name get a slug.
    const slugSource = ns === 'INTERNAL' ? SLUG_SOURCES[String(modelName).toLowerCase()] : null;
    if (slugSource && !schema.path('slug')) {
      schema.plugin(slugPlugin, { model: String(modelName).toLowerCase(), source: slugSource });
    }
    // The company's own details (Customise mode) live in one sub-document, so
    // adding "Gate code" never adds a column to the schema.
    if (ns === 'INTERNAL' && !CUSTOM_EXCLUDE.has(modelName) && !schema.path(CUSTOM_PATH)) {
      schema.add({ [CUSTOM_PATH]: { type: mongoose.Schema.Types.Mixed, default: undefined } });
    }
    connection.model(modelName, schema);
    mdb[ns][modelName] = connection.model(modelName);
    if (process.env.DEBUG) logger.info(`Model loaded [${ns}]: ${modelName}`);
  }
  mdb[ns].connection = connection;
}

mdb.connect = async () => {
  try {
    if (isConnected && mdb.REST.connection && mdb.INTERNAL.connection && mdb.PAPERLESS.connection && mdb.WEB.connection && mdb.STAFFOLOGY.connection) {
      return mdb;
    }
    let localPort = null;
    if (isTunnelEnabled) {
      const getPort = (await import('get-port')).default;
      localPort = await getPort({ port: Array.from({ length: 1000 }, (_, i) => 27000 + i) });
      const sshConfig = {
        username: configService.get('SSH_USER'),
        host: configService.get('SSH_HOST'),
        port: parseInt(configService.get('SSH_PORT', '22')),
        dstHost: configService.get('SSH_REMOTE_HOST', '127.0.0.1'),
        dstPort: parseInt(configService.get('SSH_REMOTE_PORT', '27017')),
        localHost: '127.0.0.1',
        localPort,
        keepAlive: true,
      };
      const sshKeyPath = configService.get('SSH_KEY_PATH')?.trim();
      const sshPass = configService.get('SSH_PASS')?.trim();
      if (sshKeyPath) {
        try { sshConfig.privateKey = fs.readFileSync(sshKeyPath); } catch (err) { logger.error(`[mongooseDatabaseService] Failed to read SSH key at ${sshKeyPath}: ${err.message}`); throw err; }
      } else if (sshPass) {
        sshConfig.password = sshPass;
      } else {
        const msg = '[mongooseDatabaseService] No SSH auth method provided. Set SSH_KEY_PATH or SSH_PASS in .env';
        logger.error(msg);
        throw new Error(msg);
      }

      await new Promise((resolve, reject) => {
        tunnel(sshConfig, (err, server) => {
          if (err) {
            logger.error('[mongooseDatabaseService] SSH tunnel error: ' + err.message);
            return reject(err);
          }
          sshServer = server;
          // Prevent unhandled 'error' events from crashing the process (e.g., ECONNRESET during shutdown)
          server.on('error', (e) => {
            const code = e?.code || e?.errno;
            const level = e?.level;
            if (code === 'ECONNRESET' || code === 'EPIPE' || level === 'client-socket') {
              logger.warn('[mongooseDatabaseService] SSH tunnel socket error ignored: ' + (code || level));
              return;
            }
            logger.error('[mongooseDatabaseService] SSH tunnel server error: ' + e);
          });
          server.on('close', () => logger.info('[mongooseDatabaseService] SSH tunnel server closed'));
          logger.info(`[mongooseDatabaseService] SSH tunnel established on port ${localPort}`);
          resolve();
        });
      });
    }

    // Build URIs per namespace
    const restDb = configService.get('MONGO_DBNAME_REST', configService.get('MONGO_DBNAME', 'rest'));
    const internalDb = configService.get('MONGO_DBNAME_INTERNAL', configService.get('MONGO_DBNAME', 'internal'));
    const paperlessDb = configService.get('MONGO_DBNAME_PAPERLESS', 'paperless');
    // Website content authored in /website and pulled by hcs-web. Its own
    // namespace so the public site's copy is never mixed into the business data.
    const webDb = configService.get('MONGO_DBNAME_WEB', 'hcs-webdb');
    // Payroll data from Staffology, written by hcs-sync into its own database
    // so it never mixes with the accounting mirror. Read-only here.
    const staffologyDb = configService.get('MONGO_DBNAME_STAFFOLOGY', 'staffology');

    let restUri, internalUri, paperlessUri, webUri, staffologyUri;

    if (isTunnelEnabled) {
      const mongoUser = encodeURIComponent(configService.get('MONGO_USER', ''));
      const mongoPass = encodeURIComponent(configService.get('MONGO_PASS', ''));
      restUri = `mongodb://${mongoUser}:${mongoPass}@127.0.0.1:${localPort}/${restDb}?authSource=admin`;
      internalUri = `mongodb://${mongoUser}:${mongoPass}@127.0.0.1:${localPort}/${internalDb}?authSource=admin`;
      paperlessUri = `mongodb://${mongoUser}:${mongoPass}@127.0.0.1:${localPort}/${paperlessDb}?authSource=admin`;
      webUri = `mongodb://${mongoUser}:${mongoPass}@127.0.0.1:${localPort}/${webDb}?authSource=admin`;
      staffologyUri = `mongodb://${mongoUser}:${mongoPass}@127.0.0.1:${localPort}/${staffologyDb}?authSource=admin`;
      if (configService.get('DEBUG')) logger.info('[mongooseDatabaseService] Connected to MongoDB via SSH tunnel');
    } else {
      // Prefer explicit MONGO_URI; otherwise build from parts
      const rawUri = configService.get('MONGO_URI', '');
      const baseUri = (rawUri && rawUri.trim()) || buildBaseMongoUriFromParts();
      restUri = getUriWithDb(baseUri, restDb);
      internalUri = getUriWithDb(baseUri, internalDb);
      paperlessUri = getUriWithDb(baseUri, paperlessDb);
      webUri = getUriWithDb(baseUri, webDb);
      staffologyUri = getUriWithDb(baseUri, staffologyDb);
      if (configService.get('DEBUG')) logger.info('[mongooseDatabaseService] Connecting to MongoDB via ' + (rawUri ? 'MONGO_URI' : 'MONGO_HOST/PORT/USER/PASS'));
    }

    const connOptions = connectionOptions();
    const restConn = mongoose.createConnection(restUri, connOptions);
    const internalConn = mongoose.createConnection(internalUri, connOptions);
    const paperlessConn = mongoose.createConnection(paperlessUri, connOptions);
    const webConn = mongoose.createConnection(webUri, connOptions);
    const staffologyConn = mongoose.createConnection(staffologyUri, connOptions);

    const allConns = [restConn, internalConn, paperlessConn, webConn, staffologyConn];
    await Promise.all([
      new Promise((res, rej) => { restConn.once('open', res); restConn.on('error', rej); }),
      new Promise((res, rej) => { internalConn.once('open', res); internalConn.on('error', rej); }),
      new Promise((res, rej) => { paperlessConn.once('open', res); paperlessConn.on('error', rej); }),
      new Promise((res, rej) => { webConn.once('open', res); webConn.on('error', rej); }),
      new Promise((res, rej) => { staffologyConn.once('open', res); staffologyConn.on('error', rej); })
    ]).catch(async (err) => {
      // Close the ones that did open, so a retry starts clean rather than
      // leaving connections reconnecting in the background.
      await Promise.allSettled(allConns.map((c) => c.close()));
      throw err;
    });

    if (process.env.DEBUG) {
      logger.info('[mongooseDatabaseService] REST connection open');
      logger.info('[mongooseDatabaseService] INTERNAL connection open');
      logger.info('[mongooseDatabaseService] PAPERLESS connection open');
      logger.info('[mongooseDatabaseService] WEB connection open');
      logger.info('[mongooseDatabaseService] STAFFOLOGY connection open');
    }

    // Load models into each namespace
    await createNamespace('REST', restConn);
    await createNamespace('INTERNAL', internalConn);
    await createNamespace('PAPERLESS', paperlessConn);
    await createNamespace('WEB', webConn);
    await createNamespace('STAFFOLOGY', staffologyConn);

    isConnected = true;
    return mdb;
  } catch (err) {
    logger.error('[mongooseDatabaseService] Database connection setup failed: ' + err.message);
    throw err;
  }
};

/**
 * Driver timeouts. With the driver's defaults a person waited 30 seconds
 * (stopped database) to over a minute (frozen database) on a loading page
 * before the "temporarily unavailable" page appeared. These notice a lost
 * database within a few seconds, so the page appears quickly and the
 * availability check takes over. Each can be overridden by env var.
 */
export function connectionOptions(get = (k, d) => configService.get(k, d)) {
  const ms = (key, fallback) => {
    const n = Number(get(key, fallback));
    return Number.isFinite(n) && n > 0 ? n : fallback;
  };
  return {
    serverSelectionTimeoutMS: ms('MONGO_SERVER_SELECTION_TIMEOUT_MS', 5000),
    heartbeatFrequencyMS: ms('MONGO_HEARTBEAT_FREQUENCY_MS', 5000),
    connectTimeoutMS: ms('MONGO_CONNECT_TIMEOUT_MS', 5000),
    // A query on a connection that stops answering fails rather than hanging
    // the request. Long enough for the heaviest report aggregations.
    socketTimeoutMS: ms('MONGO_SOCKET_TIMEOUT_MS', 60000),
  };
}

const cleanup = async () => {
  logger.info('[mongooseDatabaseService] Cleaning up database and SSH tunnel...');
  try {
    try { await mdb.REST?.connection?.close(); } catch {}
    try { await mdb.INTERNAL?.connection?.close(); } catch {}
    try { await mdb.PAPERLESS?.connection?.close(); } catch {}
    try { await mdb.WEB?.connection?.close(); } catch {}
    try { await mdb.STAFFOLOGY?.connection?.close(); } catch {}

    if (sshServer && sshServer.close) {
      sshServer.close();
      logger.info('[mongooseDatabaseService] SSH tunnel closed');
    }
  } catch (err) {
    logger.error('[mongooseDatabaseService] Cleanup error: ' + err.message);
  } finally {
    logger.info('[mongooseDatabaseService] Cleanup complete');
  }
};

process.on('SIGINT', cleanup);
process.on('SIGTERM', cleanup);
process.on('exit', cleanup);

export default mdb;

// Loads one namespace's model files onto a connection without touching the
// database: scripts/generate-sitemap.mjs registers models on unconnected
// connections so the generated CRUD and list routes exist offline.
export { createNamespace as loadNamespaceModels };
