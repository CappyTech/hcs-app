// Must be the first import: it completes the environment (dotenv, legacy
// app-config.json, the volume's bootstrap.json, and ENCRYPTION_KEY from or into
// the key file) before any module that reads it at import is evaluated.
import { encryptionKey as __encryptionKeyInfo } from './services/bootstrapEnv.js';
import express from 'express';
import path from 'path';
import expressLayouts from 'express-ejs-layouts';
import useragent from 'express-useragent';
import cookieParser from 'cookie-parser';
import logger from './services/loggerService.js';
import { readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';

const packageJson = JSON.parse(readFileSync(new URL('./package.json', import.meta.url), 'utf8'));

// Build/commit identity. In Docker the short SHA is baked in via the GIT_COMMIT
// build arg (see Dockerfile); in local dev we fall back to reading git directly.
// Computed once at startup — never per request.
const gitCommit = (process.env.GIT_COMMIT || (() => {
  try {
    return __child_process
      .execSync('git rev-parse --short HEAD', { cwd: __dirname, stdio: ['ignore', 'pipe', 'ignore'] })
      .toString().trim();
  } catch (_) { return ''; }
})()).trim() || null;
const gitRepoUrl = (process.env.GIT_REPO_URL || 'https://github.com/CappyTech/hcs-app').replace(/\/+$/, '');
import authService from './services/authService.js';

import mdb from './mongoose/services/mongooseDatabaseService.js';
import configService from './services/configService.js';
import __child_process from 'child_process';
import http from 'http';
import maintenance from './services/maintenanceService.js';
import __devDbRoutes from './mongoose/routes/devDbRoutes.js';
import __requestBlocklistService from './services/requestBlocklistService.js';
import __legacyPathRedirect from './services/legacyPathRedirectService.js';
import createSetupRouter from './mongoose/routes/setupRoutes.js';
import bootstrapSecrets from './services/bootstrapSecretsService.js';
import firstRunService from './services/firstRunService.js';
import __firstRunRoutes from './mongoose/routes/firstRunRoutes.js';
import __payrollTaxRatesSeedService from './mongoose/services/payrollTaxRatesSeedService.js';
import __emailTypesSeedService from './mongoose/services/emailTypesSeedService.js';
import __workbookImportStore from './mongoose/services/workbookImportStore.js';
import __jobRegisterImportService from './mongoose/services/jobRegisterImportService.js';
import __jobRegisterMigration from './mongoose/services/jobRegisterMigration.js';
import __siteRenameMigration from './mongoose/services/siteRenameMigration.js';
import __attendanceIndexMigration from './mongoose/services/attendanceIndexMigration.js';
import __attendanceFieldCleanup from './mongoose/services/attendanceFieldCleanup.js';
import __userPhoneCleanup from './mongoose/services/userPhoneCleanup.js';
import __vehicleBlankIdCleanup from './mongoose/services/vehicleBlankIdCleanup.js';
import __plainTextDecodeMigration from './mongoose/services/plainTextDecodeMigration.js';
import __approvalBackfillMigration from './mongoose/services/paperless/approvalBackfillMigration.js';
import __configValidatorService from './mongoose/services/configValidatorService.js';
import cisMappings from './mongoose/config/cisMappings.js';
import __socketService from './services/socketService.js';
import createSessionService from './mongoose/services/sessionService.js';
import __csrfService from './services/csrfService.js';
import { trustEdgeTls, securityHeaders, xssSanitize } from './services/securityService.js';
import __flashService from './services/flashService.js';
import { replayMiddleware as __offlineReplay } from './services/offlineReplayService.js';
import __passwordResetDraft from './services/passwordResetDraft.js';
import __auditContextService from './mongoose/services/auditContextService.js';
import __logRequestDetailsService from './services/logRequestDetailsService.js';
import __rateLimiterService from './services/rateLimiterService.js';
import __healthService from './services/healthService.js';
import __sessionActivityService from './mongoose/services/sessionActivityService.js';
import __authService from './services/authService.js';
import __ipService from './services/ipService.js';
import rbac from './mongoose/config/rolePermissionsConfig.js';
import departmentsConfig from './mongoose/config/departmentsConfig.js';
import __navigationService from './services/navigationService.js';
import __navPreferenceService from './mongoose/services/navPreferenceService.js';
import __layoutPreferenceService from './mongoose/services/layoutPreferenceService.js';
import __learningPreferenceService from './mongoose/services/learningPreferenceService.js';
import __dateService from './services/dateService.js';
import { linkTo as __linkTo } from './services/linkService.js';
import { optionLabel as __plainValue } from './services/plainWordsService.js';
import __currencyService from './services/currencyService.js';
import holidayController from './mongoose/controllers/holidayController.js';
import __userRoutes from './mongoose/routes/userRoutes.js';
import __attendanceRoutes from './mongoose/routes/attendanceRoutes.js';
import __cisRoutes from './mongoose/routes/cisRoutes.js';
import __indexRoutes from './mongoose/routes/indexRoutes.js';
import __adminRoutes from './mongoose/routes/adminRoutes.js';
import __alertRoutes from './mongoose/routes/alertRoutes.js';
import __loggerRoutes from './mongoose/routes/loggerRoutes.js';
import __returnsRoutes from './mongoose/routes/returnsRoutes.js';
import __settingsRoutes from './mongoose/routes/settingsRoutes.js';
import __settingsAreaRoutes from './mongoose/routes/settingsAreaRoutes.js';
import __emailRoutes from './mongoose/routes/emailRoutes.js';
import __inAppNotificationRoutes from './mongoose/routes/inAppNotificationRoutes.js';
import __inAppNotificationService from './mongoose/services/inAppNotificationService.js';
import __twoFARoutes from './mongoose/routes/twoFARoutes.js';
import __passkeyRoutes from './mongoose/routes/passkeyRoutes.js';
import __subcontractorRoutes from './mongoose/routes/subcontractorRoutes.js';
import __submissionRoutes from './mongoose/routes/submissionRoutes.js';
import __holidayRoutes from './mongoose/routes/holidayRoutes.js';
import __fileRoutes from './mongoose/routes/fileRoutes.js';
import __paperlessTags from './mongoose/config/paperlessTagsConfig.js';
import { paperlessUiBase as __paperlessUiBase } from './mongoose/services/paperless/documentQueueService.js';
import __organisation from './services/organisationService.js';
import __brand from './services/brandService.js';
import __moduleService from './services/moduleService.js';
import __licenceService from './services/licenceService.js';
import __staffologyMode from './services/staffologyModeService.js';
import { migrateLegacyKinds as __migrateNotificationKinds } from './mongoose/services/paperless/notificationLogService.js';
import __paperlessRoutes from './mongoose/routes/paperlessRoutes.js';
import __bankRoutes from './mongoose/routes/bankRoutes.js';
import __paymentRoutes from './mongoose/routes/paymentRoutes.js';
import __accountantRoutes from './mongoose/routes/accountantRoutes.js';
import __overviewRoutes from './mongoose/routes/overviewRoutes.js';
import __overviewEditorRoutes from './mongoose/routes/overviewEditorRoutes.js';
import __jobRoleEditorRoutes from './mongoose/routes/jobRoleEditorRoutes.js';
import __dataCheckRoutes from './mongoose/routes/dataCheckRoutes.js';
import __inductionRoutes from './mongoose/routes/inductionRoutes.js';
import __checklistRoutes from './mongoose/routes/checklistRoutes.js';
import __ramsRoutes from './mongoose/routes/ramsRoutes.js';
import __ramsSignRoutes from './mongoose/routes/ramsSignRoutes.js';
import __siteDayRoutes from './mongoose/routes/siteDayRoutes.js';
import __inspectionRoutes from './mongoose/routes/inspectionRoutes.js';
import __toolboxTalkRoutes from './mongoose/routes/toolboxTalkRoutes.js';
import __cardRoutes from './mongoose/routes/cardRoutes.js';
import __cdmRoutes from './mongoose/routes/cdmRoutes.js';
import __ramsTaskRoutes from './mongoose/routes/ramsTaskRoutes.js';
import __hsStandardsRoutes from './mongoose/routes/hsStandardsRoutes.js';
import __jobRegisterRoutes from './mongoose/routes/jobRegisterRoutes.js';
import __accidentRoutes from './mongoose/routes/accidentRoutes.js';
import __homeLayoutRoutes from './mongoose/routes/homeLayoutRoutes.js';
import __ssoRoutes from './mongoose/routes/ssoRoutes.js';
import __microsoftSsoRoutes from './mongoose/routes/microsoftSsoRoutes.js';
import __helpRoutes from './mongoose/routes/helpRoutes.js';
import __learningRoutes from './mongoose/routes/learningRoutes.js';
import __searchRoutes from './mongoose/routes/searchRoutes.js';
import __calendarRoutes from './mongoose/routes/calendarRoutes.js';
import { canOpenCalendar as __canOpenCalendar } from './mongoose/controllers/calendarController.js';
import __savedViewRoutes from './mongoose/routes/savedViewRoutes.js';
import __payrollRoutes from './mongoose/routes/payrollRoutes.js';
import __myPayRoutes from './mongoose/routes/myPayRoutes.js';
import __gdprRoutes from './mongoose/routes/gdprRoutes.js';
import __legalRoutes from './mongoose/routes/legalRoutes.js';
import __sessionTimeoutRoutes, { exposeSessionExpiry } from './mongoose/routes/sessionTimeoutRoutes.js';
import __rolesGuideRoutes from './mongoose/routes/rolesGuideRoutes.js';
import __companyDocsRoutes from './mongoose/routes/companyDocsRoutes.js';
import __auditRoutes from './mongoose/routes/auditRoutes.js';
import __webRoutes from './mongoose/routes/webRoutes.js';
import __webApiRoutes from './mongoose/routes/webApiRoutes.js';
import __errorHandlerService from './services/errorHandlerService.js';
import __webSocketService from './mongoose/services/webSocketService.js';
import __jobRegistry from './mongoose/services/jobRegistry.js';
import { fileURLToPath } from 'node:url';
import { dirname as _esmDirname } from 'node:path';
const __filename = fileURLToPath(import.meta.url);
const __dirname = _esmDirname(__filename);

// Process-level diagnostics for transient and unexpected errors
process.on('unhandledRejection', (reason, promise) => {
  try {
    logger.error('[process] Unhandled Promise Rejection', {
      reason: (reason && reason.message) || String(reason),
      stack: reason && reason.stack ? reason.stack.split('\n')[0] : undefined
    });
  } catch (_) {}
});
process.on('uncaughtException', (err) => {
  try {
    logger.error('[process] Uncaught Exception', {
      message: err && err.message,
      stack: err && err.stack ? err.stack.split('\n')[0] : undefined
    });
  } catch (_) {}
});

const main = async () => {
  // ── Phase 1: Start HTTP server immediately ──────────────────────────
  // The server must accept connections ASAP so Docker health checks pass
  // and users see a friendly 503 maintenance page instead of Caddy's
  // "Internal Server Error" while MongoDB is still coming up.

  const app = express();

  // One link builder for every record address (services/linkService.js), so
  // views never hardcode /<model>/read/<uuid>. app.locals reaches every render.
  app.locals.linkTo = __linkTo;
  // How a stored code reads ("full-time" → "Full time"): badges and list cells.
  app.locals.plainValue = __plainValue;

  // Behind reverse proxies (Caddy/FRP): trust loopback and the Docker bridge
  // range only. Trusting the full private-IP space would let any LAN host spoof
  // X-Forwarded-For (defeating IP-keyed rate limiting). Override with
  // TRUST_PROXY (comma-separated list) if your proxy sits on another range.
  const trustProxy = (process.env.TRUST_PROXY || 'loopback,172.16.0.0/12')
    .split(',').map((s) => s.trim()).filter(Boolean);
  app.set('trust proxy', trustProxy);

  // TLS terminates at the edge, which forwards over plain HTTP and stamps
  // X-Forwarded-Proto: http. With TRUST_EDGE_TLS=true this restores req.secure
  // so the session and CSRF cookies are sent with the Secure attribute. It must
  // run before the session middleware, which reads the scheme when it decides
  // whether to set the cookie at all.
  app.use(trustEdgeTls);

  // Security response headers, mounted before anything that can answer a
  // request — the blocklist's 403, /favicon.ico, /healthz and the maintenance
  // 503 all reply without ever reaching appRouter, and used to carry no CSP,
  // X-Frame-Options or X-Content-Type-Options at all.
  app.use(securityHeaders);
  app.set('view engine', 'ejs');
  app.set('views', [path.join(__dirname, 'mongoose/views')]);
  app.set('layout', path.join('tailwindcss', 'layout'));
  app.disable('x-powered-by');

  // Static assets (no DB required)
  app.use('/resources/css', express.static(path.join(__dirname, 'public', 'css')));
  // Branding images and vendored browser libraries must be public: they are needed by
  // the login and setup pages, and the manifest icons are fetched by the browser while
  // the user is logged out (which is exactly when installability is evaluated).
  //
  // These images (and /brand/* below) are also embedded by the sibling hcs-sync
  // dashboard on another subdomain of the same site. Helmet's default
  // `Cross-Origin-Resource-Policy: same-origin` blocks that cross-origin load
  // (ERR_BLOCKED_BY_RESPONSE.NotSameOrigin), so relax it to `same-site` for these
  // routes only: same-site permits the sibling while still refusing any unrelated
  // origin. The rest of the app keeps same-origin.
  app.use('/resources/images', (_req, res, next) => {
    res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
    next();
  }, express.static(path.join(__dirname, 'public', 'images')));
  app.use('/resources/vendor', express.static(path.join(__dirname, 'public', 'vendor')));

  // PWA. The service worker's scope is the path it is served from, so it MUST be served
  // from the site root — at /resources/js/service-worker.js its scope was /resources/js/
  // and it could never control a single real page. Both this and the manifest are
  // deliberately outside ensureAuthenticated; neither contains anything sensitive.
  app.get('/service-worker.js', (req, res) => {
    res.type('application/javascript');
    // The worker itself must never be served from cache, or clients can be pinned to a
    // stale worker indefinitely.
    res.setHeader('Cache-Control', 'no-cache');
    res.sendFile(path.join(__dirname, 'public', 'service-worker.js'));
  });
  // Branding: icon, colours, manifest and offline page come from configuration
  // (brandService), never from files naming one company. Public and DB-free:
  // before the database connects, the generated icon is served.
  const brandCorp = (_req, res, next) => {
    res.setHeader('Cross-Origin-Resource-Policy', 'same-site');
    next();
  };
  const sendIcon = (size, opts) => async (req, res, next) => {
    try {
      const png = await __brand.iconPng(size, opts);
      res.type('image/png');
      // Versioned URLs (?v=) change whenever the icon or colour does.
      res.setHeader('Cache-Control', req.query.v ? 'public, max-age=31536000, immutable' : 'public, max-age=3600');
      res.send(png);
    } catch (err) {
      next(err);
    }
  };
  app.get('/brand/icon-:size.png', brandCorp, (req, res, next) => {
    const size = Number.parseInt(req.params.size, 10);
    if (!__brand.ICON_SIZES.includes(size)) return res.status(404).end();
    return sendIcon(size)(req, res, next);
  });
  app.get('/brand/maskable-512.png', brandCorp, sendIcon(512, { maskable: true }));
  app.get('/brand/palette.css', brandCorp, (req, res) => {
    res.type('text/css');
    res.setHeader('Cache-Control', req.query.v ? 'public, max-age=31536000, immutable' : 'no-cache');
    res.send(__brand.paletteCss());
  });
  app.get('/manifest.json', (req, res) => {
    res.type('application/manifest+json');
    res.setHeader('Cache-Control', 'no-cache');
    res.send(JSON.stringify(__brand.manifest(), null, 2));
  });
  app.get('/offline.html', (req, res) => {
    res.type('html');
    res.setHeader('Cache-Control', 'no-cache');
    // The service worker precaches this response headers and all, and replays it
    // later, so the app-wide CSP's per-request nonce would block the page's
    // <style>. Give it its own policy instead: that exact style block by hash,
    // the precached logo, and no scripts at all.
    const html = __brand.offlineHtml();
    // The HTML parser turns CRLF into LF before hashing, so match it (a
    // Windows checkout serves this template with CRLF line endings).
    const css = (html.match(/<style>([\s\S]*?)<\/style>/)?.[1] ?? '').replace(/\r\n?/g, '\n');
    const styleHash = createHash('sha256').update(css, 'utf8').digest('base64');
    res.setHeader('Content-Security-Policy', [
      "default-src 'none'",
      `style-src 'sha256-${styleHash}'`,
      "img-src 'self'",
      "base-uri 'none'",
      "form-action 'none'",
      "frame-ancestors 'none'",
    ].join('; '));
    res.send(html);
  });
  app.get('/favicon.ico', brandCorp, sendIcon(32));
  // Every view's <head> reads these, including /setup before the database exists.
  app.use((req, res, next) => {
    const v = encodeURIComponent(__brand.assetVersion());
    res.locals.brand = {
      favicon: `/brand/icon-32.png?v=${v}`,
      navIcon: `/brand/icon-64.png?v=${v}`,
      touchIcon: `/brand/icon-180.png?v=${v}`,
      palette: `/brand/palette.css?v=${encodeURIComponent(__brand.brandColour())}`,
      themeColour: __brand.themeColour(),
    };
    next();
  });
  app.get('/robots.txt', (req, res) => {
    res.type('text/plain');
    res.sendFile(path.join(__dirname, 'public', 'robots.txt'));
  });

  // CSP violation reports (report-uri directive in securityService). Browsers
  // POST these automatically with no session/CSRF, so the endpoint must sit
  // outside the authenticated appRouter. Reports are logged for review.
  app.post(
    '/csp-report',
    express.json({
      type: ['application/csp-report', 'application/reports+json', 'application/json'],
      limit: '32kb',
    }),
    (req, res) => {
      try {
        const report = req.body?.['csp-report'] || req.body;
        if (report && Object.keys(report).length > 0) {
          logger.warn('[csp] Violation report: ' + JSON.stringify(report).slice(0, 2000));
        }
      } catch (_) { /* never fail a beacon */ }
      res.status(204).end();
    },
  );

  // Health check (no DB required — reports actual readiness)
  app.get('/healthz', async (req, res) => {
    const ra = (req.socket && req.socket.remoteAddress) || '';
    const isLocal = ra === '127.0.0.1' || ra === '::1' || ra === '::ffff:127.0.0.1' || ra.startsWith('127.');
    if (!isLocal) {
      return res.status(403).json({ ok: false, error: 'forbidden' });
    }
    try {
      const restReady = mdb.REST?.connection?.readyState === 1;
      const internalReady = mdb.INTERNAL?.connection?.readyState === 1;
      const paperlessReady = mdb.PAPERLESS?.connection?.readyState === 1;
      // WEB holds the public website's copy and is reported but deliberately
      // NOT part of `ok`. mdb.connect() awaits all four, so a misconfigured WEB
      // namespace fails loudly at boot; losing it later must not mark the
      // container unhealthy and restart CIS, payroll and attendance over
      // marketing content. Same reasoning in maintenanceService.dbState().
      const webReady = mdb.WEB?.connection?.readyState === 1;
      const ok = restReady && internalReady && paperlessReady;
      res.status(ok ? 200 : 503).json({
        ok,
        uptime: process.uptime(),
        db: { REST: restReady, INTERNAL: internalReady, PAPERLESS: paperlessReady, WEB: webReady },
      });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  });

  // Public health check for an outside uptime monitor (services/healthService.js):
  // 200 { status: 'ok' } or 503 with booleans and counts only. Answered here,
  // before the blocklist, session and rate limiter, and cached for 30 seconds.
  // /healthz above stays loopback-only for the Docker healthcheck.
  app.get('/health', __healthService.handler);

  // Service status page — renders the current availability state in place
  // (503 + Retry-After while degraded, redirect home when healthy).
  // /i-am-stuck is kept as a legacy alias for old bookmarks and monitors.
  app.get('/service-unavailable', (req, res) => {
    const reason = maintenance.currentReason();
    if (!reason) return res.redirect(302, '/');
    return maintenance.renderUnavailable(req, res, reason);
  });
  app.get('/i-am-stuck', (req, res) => res.redirect(301, '/service-unavailable'));

  // ── Dev-only MongoDB inspector ──────────────────────────────────────
  // Mounted BEFORE the scanner blocklist (whose /db\b pattern would 403 it
  // and autoban loopback) and before appRouter so it bypasses session/auth/
  // CSRF. Triple-gated: DEV_DB_ADMIN=true, non-production, and loopback-only
  // (enforced inside the router). Handlers access mdb lazily, so mounting
  // here in Phase 1 is safe — requests simply 404/error until MongoDB connects.
  if (process.env.DEV_DB_ADMIN === 'true' && process.env.NODE_ENV !== 'production') {
    logger.warn('[startup] DEV_DB_ADMIN enabled — mounting unauthenticated /admin/db (loopback only, dev use only)');
    app.use('/admin/db', __devDbRoutes);
  }

  // Early request blocklist for common scanner/probe paths
  app.use(__requestBlocklistService);
  // Pages that moved (contracts became sites in 6.171.0)
  app.use(__legacyPathRedirect);

  // ── Database wizard (only when nothing names a reachable MongoDB) ──────────
  // Everything else the app needs it writes for itself: ENCRYPTION_KEY is in
  // the key file on the storage volume (bootstrapEnv.js), SESSION_SECRET is
  // generated into Mongo once connected, and the first admin and company
  // details are collected by the first-run page inside the full app. The one
  // thing it cannot invent is where the database is. With no MONGO_URI /
  // MONGO_HOST anywhere, the hosts a bundled stack provides are probed first;
  // only if none answers does the wizard appear — and when it saves, startup
  // continues in this process. No restart, nothing under /app/config.
  let wizardActive = false;
  let waitForDefaultHost = false;
  if (!bootstrapSecrets.hasMongoConfig()) {
    const found = await bootstrapSecrets.probeDefaultMongoHosts();
    if (!found && bootstrapSecrets.hasSeenDatabase()) {
      // This deployment has run against a database before, so it isn't a
      // fresh install: the database is just not up yet (a server reboot can
      // start the app first). The wizard needs no sign-in, so offering it now
      // would let anyone who reached the site point the app at their own
      // database. Wait for the database instead; the maintenance page shows.
      waitForDefaultHost = true;
      logger.warn('[startup] The database is not answering yet — this deployment has used one before, so waiting for it (the setup wizard stays off)');
    } else if (!found) {
      wizardActive = true;
      logger.warn('[startup] No database configured and none of the default hosts answer — mounting the database wizard at /setup');
    }
  }
  if (__encryptionKeyInfo.source !== 'env') {
    logger.info(`[startup] ENCRYPTION_KEY source: ${__encryptionKeyInfo.source} (${__encryptionKeyInfo.file})`);
  }

  const wizardStack = express.Router();
  app.use((req, res, next) => (wizardActive ? wizardStack(req, res, next) : next()));

  // ── App router: empty until Phase 2 populates it ───────────────────
  // All real middleware and routes are mounted here once MongoDB is ready.
  // Before that, every request falls through to the maintenance guard below.
  const appRouter = express.Router();
  app.use(appRouter);

  // Maintenance/availability guard — catches all requests that fall through
  // the (initially empty) appRouter. Once Phase 2 mounts routes, only
  // requests that genuinely have no matching route will reach this, and
  // maintenanceService will pass them through to the 404 handler.
  app.use(maintenance);

  // Minimal error handler for the pre-DB phase
  app.use((err, req, res, _next) => {
    logger.error('[startup] Error before DB ready: ' + (err.message || err));
    return maintenance.renderUnavailable(req, res, 'starting');
  });

  // Start listening immediately
  const server = http.createServer(app);
  const port = Number(process.env.PORT) || 3000;
  const host = process.env.HOST || '0.0.0.0';

  server.listen(port, host, () => {
    logger.info(`[startup] Server listening on ${host}:${port}${wizardActive ? ' (database wizard)' : ' (waiting for MongoDB…)'}`);
  });

  // ── Phase 2: Connect to MongoDB and mount full app ──────────────────
  // A function, because the database wizard calls it too — once it has saved
  // a connection — so that path needs no restart either.
  let phase2Started = false;
  const mountFullApp = async () => {
  if (phase2Started) return;
  phase2Started = true;
  try {
    try {
      await mdb.connect();
    } catch (err) {
      // MongoDB not reachable yet (a server reboot can start the app first).
      // Nothing is mounted at this point, so try again rather than showing
      // the maintenance page until someone restarts the container.
      if (process.env.SSH_TUNNEL_ENABLED !== 'true') {
        const retrySeconds = Number(process.env.MONGO_STARTUP_RETRY_SECONDS) || 10;
        logger.error(`[startup] Failed to connect to MongoDB: ${err.message} — retrying in ${retrySeconds}s`);
        phase2Started = false;
        setTimeout(mountFullApp, retrySeconds * 1000);
        return;
      }
      throw err;
    }
    logger.info('[startup] MongoDB connected — mounting full application');
    try { bootstrapSecrets.markDatabaseSeen(); } catch (e) { logger.warn('[startup] Could not note that a database was used: ' + e.message); }

    // SESSION_SECRET: from the environment when set, otherwise the one this
    // deployment generated and keeps (encrypted) in INTERNAL.appconfigs.
    {
      const enc = (await import('./services/encryptionService.js')).default;
      const { source } = await bootstrapSecrets.ensureSessionSecret(mdb.INTERNAL.appConfig, enc);
      logger.info(`[startup] SESSION_SECRET source: ${source}`);
    }

    // Managed configuration lives in Mongo, so it can only be read now. It is
    // applied to process.env here, before anything that reads configuration is
    // mounted — the ~14 keys read at module import are already past, which is
    // exactly what configRegistry marks `restart: true`.
    const configStore = (await import('./services/configStoreService.js')).default;
    await configStore.load();
    configStore.logMigrationState();

    // Company changes to the overview hierarchy (overviewConfig) on top of the
    // code defaults. A failure leaves the defaults in place.
    try {
      const overviewConfig = (await import('./mongoose/services/overviewConfigService.js')).default;
      await overviewConfig.load();
    } catch (e) {
      logger.warn('[startup] Overview changes not loaded, using defaults: ' + e.message);
    }

    // Company changes to job roles (jobRoleConfig, /admin/job-roles) on top of
    // the code defaults. A failure leaves the defaults in place.
    try {
      const jobRoleConfig = (await import('./mongoose/services/jobRoleConfigService.js')).default;
      await jobRoleConfig.load();
    } catch (e) {
      logger.warn('[startup] Job role changes not loaded, using defaults: ' + e.message);
    }

    // How the company has shaped the app (Customise mode: names, hidden
    // details, its own details, reminders) on top of the code defaults.
    // A failure leaves the defaults in place.
    try {
      const companyConfig = (await import('./mongoose/services/companyConfigService.js')).default;
      await companyConfig.load();
    } catch (e) {
      logger.warn('[startup] Company setup not loaded, using defaults: ' + e.message);
    }

    // Starter packs (6.198.0): an install in use before packs existed is
    // recorded as on the Construction pack, which is how it already worked.
    // Idempotent; the company's own changes are kept exactly as they are.
    try {
      const starterPacks = (await import('./mongoose/services/starterPackService.js')).default;
      const r = await starterPacks.markExistingInstall();
      if (r === 'recorded') logger.info('[migration] Recorded the Construction starter pack for this install');
    } catch (e) {
      logger.warn('[migration] Starter pack not recorded: ' + e.message);
    }

    // One-time migration: mark existing users (without a verification token) as email-verified
    try {
      const result = await mdb.INTERNAL.user.updateMany(
        { emailVerified: { $ne: true }, emailVerificationToken: { $eq: null } },
        { $set: { emailVerified: true } }
      );
      if (result.modifiedCount > 0) {
        logger.info(`[migration] Marked ${result.modifiedCount} existing user(s) as email-verified`);
      }
    } catch (migrationErr) {
      logger.error('[migration] Email verification backfill failed', { error: migrationErr.message });
    }

    // One-time migration: NotificationLog kinds `john`/`john_resend` became
    // `invoice`/`invoice_resend` when the wording was made configurable.
    try {
      const { renamed } = await __migrateNotificationKinds(mdb.PAPERLESS?.NotificationLog);
      if (renamed > 0) logger.info(`[migration] Renamed ${renamed} legacy notification kind row(s)`);
    } catch (migrationErr) {
      logger.error('[migration] Notification kind rename failed', { error: migrationErr.message });
    }

    // Workbook uploads: expiry moved from a TTL on createdAt to expiresAt, so
    // saved uploads are kept (drops the old index, dates the old uploads).
    try {
      await __workbookImportStore.migrateExpiry();
    } catch (migrationErr) {
      logger.error('[migration] Workbook upload expiry failed', { error: migrationErr.message });
    }

    // Contracts became sites (6.171.0): the collection, contractId fields and
    // their indexes, and stored settings naming the old model. Before the
    // attendance index fix below, which expects the new index names
    try {
      await __siteRenameMigration.migrateContractsToSites();
    } catch (migrationErr) {
      logger.error('[migration] Renaming contracts to sites failed', { error: migrationErr.message });
    }

    // Attendance duplicate-prevention indexes: sparse → partial, so two
    // employees at one location on one day no longer collide
    try {
      await __attendanceIndexMigration.fixAttendanceUniqueIndexes();
    } catch (migrationErr) {
      logger.error('[migration] Attendance index fix failed', { error: migrationErr.message });
    }

    // Attendance fields nothing uses any more (overtime, pay rate, break;
    // a subcontractor's hours and day rate). Real values are kept and warned of
    try {
      await __attendanceFieldCleanup.cleanupAttendanceFields();
    } catch (migrationErr) {
      logger.error('[migration] Attendance field clean-up failed', { error: migrationErr.message });
    }

    // Users stored with phoneNumber: null collide in the sparse unique index,
    // so a second user without a number couldn't be created
    try {
      await __userPhoneCleanup.unsetBlankPhoneNumbers();
    } catch (migrationErr) {
      logger.error('[migration] Removing empty user phone numbers failed', { error: migrationErr.message });
    }

    // Vehicles stored with vin (or engine/policy number) null collide in the
    // sparse unique index, so a second vehicle without a VIN couldn't be created
    try {
      await __vehicleBlankIdCleanup.cleanupVehicleBlankIds();
    } catch (migrationErr) {
      logger.error('[migration] Removing empty vehicle VINs failed', { error: migrationErr.message });
    }

    // Records whose uuid isn't a uuid (typed or imported by hand) get a fresh
    // one, the old value logged, before the slug book below reads them. Idempotent
    try {
      const { repairBadUuids } = await import('./mongoose/services/uuidRepairService.js');
      await repairBadUuids(mdb.INTERNAL);
    } catch (migrationErr) {
      logger.error('[migration] Repairing record uuids failed', { error: migrationErr.message });
    }

    // Readable addresses (6.192.0): sites, employees and vehicles without a
    // slug get one, and the slug book linkTo reads is filled. Idempotent
    try {
      const { backfillSlugs } = await import('./mongoose/services/slugService.js');
      await backfillSlugs(mdb.INTERNAL);
    } catch (migrationErr) {
      logger.error('[migration] Giving records readable addresses failed', { error: migrationErr.message });
    }

    // Plain text the old request sanitiser stored entity-encoded (&lt; &gt;)
    // goes back to what was typed. Once; recorded in jobState
    try {
      await __plainTextDecodeMigration.decodeStoredPlainText();
    } catch (migrationErr) {
      logger.error('[migration] Decoding stored plain text failed', { error: migrationErr.message });
    }

    // Documents that existed before approval count as approved. Once; recorded
    // in jobState
    try {
      const r = await __approvalBackfillMigration.backfillApprovals();
      if (r?.approved) logger.info(`[migration] Approval backfill: ${r.approved} existing document(s) marked approved`);
    } catch (migrationErr) {
      logger.error('[migration] Approval backfill failed', { error: migrationErr.message });
    }

    // Job Register rows (one quote + project + invoice each) → jobs holding
    // quotes[] and invoices[]. Before the step below, which looks rows up by
    // their quotes' numbers
    try {
      await __jobRegisterMigration.migrateRowsToJobs();
    } catch (migrationErr) {
      logger.error('[migration] Reshaping Job Register rows into jobs failed', { error: migrationErr.message });
    }

    // Job Register rows imported before rows recorded their import
    try {
      await __jobRegisterImportService.flagImportedRows();
    } catch (migrationErr) {
      logger.error('[migration] Marking imported Job Register rows failed', { error: migrationErr.message });
    }

    // Seed payroll tax rates for known tax years (insert-only — admin edits
    // in Settings → Payroll → Tax Rates are preserved; known-bad values from
    // pre-6.8.6 seeds are corrected by exact-value match)
    try {
      const { ensureSeeded } = __payrollTaxRatesSeedService;
      const { created, corrected } = await ensureSeeded(mdb.INTERNAL.payrollTaxRates);
      if (created.length > 0) logger.info(`[migration] Seeded payroll tax rates for: ${created.join(', ')}`);
      if (corrected > 0)      logger.info(`[migration] Applied ${corrected} payroll tax rate correction(s)`);
    } catch (seedErr) {
      logger.error('[migration] Payroll tax rate seeding failed', { error: seedErr.message });
    }

    // Staffology mode: read the last passed connection test's fingerprint so
    // isStaffologyMode() can answer synchronously.
    try {
      const { default: jobState } = await import('./mongoose/services/jobStateService.js');
      await __staffologyMode.load(jobState);
    } catch (modeErr) {
      logger.warn('[staffology] could not read the mode switch: ' + modeErr.message);
    }

    // Seed the core email/notification type catalog (insert-only — admin edits
    // in Settings → Emails are preserved).
    try {
      const { ensureSeeded } = __emailTypesSeedService;
      await ensureSeeded(mdb.INTERNAL.emailType);
    } catch (seedErr) {
      logger.error('[migration] Email type seeding failed', { error: seedErr.message });
    }

    // Built-in saved views (config/savedViewsConfig.js): upserted by key,
    // removed ones deleted. People's own and shared views are never touched.
    try {
      const { default: savedViews } = await import('./mongoose/services/savedViewService.js');
      const r = await savedViews.seedBuiltIns();
      if (r.upserted || r.removed) logger.info(`[savedView] built-in views: ${r.upserted} added, ${r.removed} removed`);
    } catch (seedErr) {
      logger.error('[migration] Built-in saved views seeding failed', { error: seedErr.message });
    }

    // Validate the metadata-driven list/CRUD config against registered models.
    // Non-fatal: surfaces typo'd option keys and stale model entries that would
    // otherwise fail silently.
    try {
      __configValidatorService.validateAtStartup(mdb);
    } catch (cfgErr) {
      logger.warn('[configValidator] validation error: ' + cfgErr.message);
    }

    // Uploaded app icon (Admin → Branding); the generated mark until then.
    await __brand.load();

    // Load CIS nominal code mappings from the database
    try {
      await cisMappings.loadFromDb(mdb.REST.nominal);
      logger.info(`[cis] Loaded nominal codes — materials: [${cisMappings.materialsNominalCodes}], labour: [${cisMappings.labourNominalCodes}], cisDeduction: [${cisMappings.cisDeductionNominalCodes}]`);
    } catch (cisErr) {
      logger.error('[cis] Failed to load nominal codes from DB, using defaults', { error: cisErr.message });
    }

    const { initSocket } = __socketService;

    // Session store (requires INTERNAL connection)
    const internalClient = mdb.INTERNAL.connection.client;
    const sessionService = createSessionService(internalClient);

    // Mount the full middleware + routes into appRouter
    appRouter.use(expressLayouts);
    appRouter.use(express.json());
    appRouter.use(express.urlencoded({ extended: true }));
    appRouter.use(cookieParser());
    appRouter.use(sessionService);
    appRouter.use(__csrfService);

    // Protected static assets
    appRouter.use('/resources', authService.ensureAuthenticated, express.static(path.join(__dirname, 'public')));

    // Core middleware
    appRouter.use(useragent.express());
    // Headers are mounted at the top of the stack (see above); this is the
    // body sanitiser, which must run after the body parsers.
    appRouter.use(xssSanitize);
    appRouter.use(__flashService);
    // Offline capture: a form kept on the phone and sent later gets a JSON
    // answer instead of a redirect (offlineReplayService). Before the auth
    // guard, so a signed-out phone hears "sign in", not the login page.
    appRouter.use(__offlineReplay);
    // First run: while INTERNAL.user is empty every request goes to /setup,
    // which creates the first admin and seeds the Organisation settings in the
    // database. Sits before the auth guard (there is nobody to authenticate)
    // and after session/CSRF/flash, which its form uses.
    appRouter.use(firstRunService.firstRunGate(() => mdb.INTERNAL.user, __firstRunRoutes));
    // Drop any carried-over reset password the moment the browser navigates
    // outside the password reset flow. Mounted after the /resources static
    // handler so the reset page's own assets never look like leaving.
    appRouter.use(__passwordResetDraft.dropOnLeave);
    // Optional modules switched off on Configuration → Modules: their APIs and
    // webhooks answer 404 here, ahead of authentication (pages: see below).
    appRouter.use(__moduleService.apiGate);
    appRouter.use(authService.ensureAuthenticated);
    // Session time limit: the layout warns before the session ends and offers to
    // extend it (WCAG 2.2.1). Mounted early so every page knows its expiry.
    appRouter.use(exposeSessionExpiry);
    appRouter.use('/', __sessionTimeoutRoutes);
    // Attach user info to templates. Before ensureRouteAccess: its 403 renders
    // the error page, whose layout reads these (the footer's version, the nav).
    appRouter.use((req, res, next) => {
      res.locals.currentPath = req.path;
      // The page's own path and query, for forms that send people back to it (partials/_returnTo.ejs).
      res.locals.currentUrl = req.originalUrl;
      res.locals.navActive = (href) =>
        href === '/' ? req.path === '/' : req.path === href || req.path.startsWith(href + '/');
      res.locals.isAuthenticated = !!req.user;
      // Whose forms the offline outbox may send from this page (offline-outbox.js).
      res.locals.outboxUser = req.user ? String(req.user._id) : '';
      res.locals.role = req.user && req.user.role || null;
      res.locals.isAdmin = req.user && req.user.role === 'admin';
      // The header's Calendar link (role none and HMRC have no calendar).
      res.locals.canOpenCalendar = __canOpenCalendar(req.user);
      // Lets list views tell the viewer's own rows apart (e.g. the Tasks list
      // shows Mark done only on tasks assigned to the viewer).
      res.locals.currentUsername = req.user?.username || null;

      // RBAC: expose departments the user's role can access
      const _customPerms = req.user?.customPermissions || {};
      res.locals.userDepartments = req.user
        ? rbac.getDepartmentsForRole(rbac.rolesOf(req.user), _customPerms)
        : [];
      // Helper: check if user can access a department (usable in templates)
      res.locals.canDept = (dept) => req.user ? rbac.canAccessDepartment(rbac.rolesOf(req.user), dept, _customPerms) : false;
      // Helper: check a controlled route (rolePermissionsConfig.routeAccess), the same rule the route enforces
      res.locals.canRoute = (routePath) => req.user ? rbac.canAccessRoute(rbac.rolesOf(req.user), routePath, _customPerms) : false;
      // Canonical department registry — still exposed for views that list departments
      res.locals.departmentsConfig = departmentsConfig;
      // The header: every nav style (partials/nav/*.ejs) draws from this one
      // list. Built here, synchronously, so even a page that errors before
      // the preference lookup below still gets a usable header.
      res.locals.navStyle = __navigationService.DEFAULT_STYLE;
      res.locals.contentWidth = __layoutPreferenceService.DEFAULT_WIDTH;
      res.locals.nav = __navigationService.build({ path: req.path, user: req.user });
      // Helper: check CRUD access on a model
      res.locals.canModel = (model, op) => req.user ? rbac.canAccess(rbac.rolesOf(req.user), model, op, _customPerms).allowed : false;
      // Helper: does the user hold a permission group at a level (admin always does)
      res.locals.canGroup = (group, level) => rbac.hasGroup(req.user, group, level);
      // May the viewer see money: rates, costs, purchase and project values
      res.locals.viewerSeesValues = rbac.canSeeValues(req.user);
      // Expose role flags for template convenience
      res.locals.isEmployee = req.user && req.user.role === 'employee';
      res.locals.isSubcontractor = req.user && req.user.role === 'subcontractor';
      res.locals.isAccountant = req.user && req.user.role === 'accountant';
      res.locals.isClient = req.user && req.user.role === 'client';
      res.locals.emailVerified = req.user ? req.user.emailVerified : false;

      res.locals.firstName = req.user && req.user.username
        ? req.user.username.split('.')[0].replace(/^\w/, c => c.toUpperCase())
        : null;
      res.locals.package = packageJson.version;
      res.locals.commit = gitCommit ? gitCommit.slice(0, 7) : null;
      res.locals.commitUrl = gitCommit ? `${gitRepoUrl}/commit/${gitCommit}` : null;
      res.locals.slimDateTime = __dateService.slimDateTime;
      res.locals.fmtDate = __dateService.fmtDate;
      res.locals.formatCurrency = __currencyService.formatCurrency;
      // Lets views ask "does this document carry tag X?" without hardcoding a
      // tag name that a Paperless rename would silently invalidate.
      res.locals.hasTag = __paperlessTags.hasTag;
      res.locals.rounding = __currencyService.rounding;
      if (!res.locals.csrfToken && req.session?.csrfToken) {
        res.locals.csrfToken = req.session.csrfToken;
      }
      // Company wording (name, short name, address, contact email, website):
      // every view reads these rather than naming a company in the template.
      Object.assign(res.locals, __organisation.viewLocals());
      // Base of the Paperless web UI for "open in Paperless" links; '' when unset.
      res.locals.paperlessUiBase = __paperlessUiBase();
      // Maintenance banner: pre-announcement notice + active flag (admins
      // bypass the maintenance page, so remind them it's on)
      res.locals.maintenanceActive = maintenance.isMaintenanceOn();
      res.locals.maintenanceNotice = String(configService.get('MAINTENANCE_NOTICE', '') || '').trim();
      // Licence banner: read-only for everyone, expiry warnings for admins.
      res.locals.licenceBanner = __licenceService.bannerFor(req.user);
      res.locals.icoNumber = configService.get('ICO_NUMBER', '[ICO_NUMBER not set]');
      res.locals.lastfetched = null;
      res.locals.session = null;
      res.locals.copyrightyearstart = configService.get('INCORPORATION_YEAR');
      res.locals.copyrightyear = new Date().getFullYear();
      next();
    });
    // Pages of an optional module that is switched off answer 404, for everyone
    // (admins too). After the view locals so the error page renders normally,
    // and before the route rule, which would otherwise answer 403 first.
    appRouter.use(__moduleService.gate);
    // Licence lapsed (or missing where licensing is enforced): signed-in people
    // can still read and export, but every change answers 403.
    appRouter.use(__licenceService.readOnlyGate);
    // Payroll run in Staffology (key saved + connection test passed): the
    // in-house pay-run pages redirect to their Staffology counterparts.
    appRouter.use(__staffologyMode.gate);
    appRouter.use(authService.ensureRouteAccess);
    // BASE_URL, if nobody has set it, is how the first authenticated user
    // reached the app. CSP's own-origin entries derive from it.
    appRouter.use(firstRunService.seedBaseUrl(configStore));
    // Bind the authenticated actor to async-local storage so the DB audit plugin
    // can attribute writes (must run after auth populates req.session.user).
    appRouter.use(__auditContextService.middleware);
    appRouter.use(__logRequestDetailsService);
    appRouter.use(__rateLimiterService);
    // Maintenance/availability guard (friendly 503 when backing services restart mid-operation)
    appRouter.use(maintenance);
    // Session activity tracking (after auth)
    appRouter.use(__sessionActivityService.touchSessionActivity);
    appRouter.use(__sessionActivityService.trackPageVisit);

    // Admin-only debug route to inspect forwarded headers and connection security
    appRouter.get('/__debug/headers', __authService.ensureRole('admin'), (req, res) => {
      const { getClientIp } = __ipService;
      res.json({
        secure: req.secure,
        protocol: req.protocol,
        ip: req.ip,
        clientIp: getClientIp(req),
        ips: req.ips,
        headers: {
          host: req.headers['host'],
          'x-forwarded-for': req.headers['x-forwarded-for'] || null,
          'x-forwarded-proto': req.headers['x-forwarded-proto'] || null,
          'x-forwarded-host': req.headers['x-forwarded-host'] || null,
          'x-real-ip': req.headers['x-real-ip'] || null,
          'cf-connecting-ip': req.headers['cf-connecting-ip'] || null,
          'x-csrf-token': req.headers['x-csrf-token'] || null,
          'x-xsrf-token': req.headers['x-xsrf-token'] || null,
        },
      });
    });


    // This person's navigation style and pinned list, and their page width
    // (their own choice, else the company default). One indexed read each per
    // page; a failure keeps 'tabs' and 'standard'.
    appRouter.use(async (req, res, next) => {
      if (!req.user) return next();
      try {
        const pref = await __navPreferenceService.resolve(req.user);
        res.locals.navStyle = pref.style;
        res.locals.nav = __navigationService.build({ path: req.path, user: req.user, pinned: pref.pinned });
      } catch (err) {
        logger.warn('[navPreference] resolve failed: ' + err.message);
      }
      try {
        res.locals.contentWidth = (await __layoutPreferenceService.resolve(req.user)).width;
      } catch (err) {
        logger.warn('[layoutPreference] resolve failed: ' + err.message);
      }
      // Learning mode (learningController): when on, layout.ejs adds the guide
      // box and learning.js. Off (the default, or no database) adds nothing.
      try {
        res.locals.learningOn = (await __learningPreferenceService.get(req.user._id)).enabled;
      } catch (err) {
        logger.warn('[learningPreference] read failed: ' + err.message);
      }
      // Saved views in the header's jump box (savedViewService.navViews): only
      // for page loads, each view already checked against the list rule.
      res.locals.navViews = [];
      if (req.method === 'GET' && !req.xhr && req.accepts(['html', 'json']) === 'html') {
        try {
          const { default: savedViews } = await import('./mongoose/services/savedViewService.js');
          res.locals.navViews = await savedViews.navViews(req);
        } catch (err) {
          logger.warn('[savedView] nav views failed: ' + err.message);
        }
      }
      next();
    });

    // The bell in the header: link to /notifications with this person's unread
    // in-app count. One indexed count per page; a failure just hides the badge.
    appRouter.use(async (req, res, next) => {
      if (!req.user) return next();
      res.locals.notificationNav = { href: '/notifications', unread: 0, active: req.path === '/notifications' };
      try {
        res.locals.notificationNav.unread = await __inAppNotificationService.unreadCount(req.session?.user?.id || req.user._id);
      } catch (err) {
        logger.warn('[inAppNotification] unread count failed: ' + err.message);
      }
      next();
    });

    // App-wide meta info (Mongo)
    appRouter.use(async (req, res, next) => {
      try {
        res.locals.lastfetched = await mdb.INTERNAL.meta.findOne().sort({ lastFetchedAt: -1 }) || null;
      } catch (err) {
        logger.error('Error fetching meta: ' + err.message);
      }
      next();
    });

    // Cache control
    appRouter.use((req, res, next) => {
      res.setHeader('Cache-Control', 'no-store, no-cache, must-revalidate, proxy-revalidate, max-age=0');
      res.setHeader('Pragma', 'no-cache');
      res.setHeader('Expires', '0');
      next();
    });

    // Customise mode: may this person shape the app, and is it switched on?
    const __customise = (await import('./mongoose/controllers/customiseController.js')).default;
    appRouter.use(__customise.customiseLocals);

    // Holiday block page
    appRouter.use(holidayController.checkHoliday);

    // CRUD/list routes generate handlers by iterating mdb.REST/INTERNAL models,
    // so they must be imported after mdb.connect() — a static top-level import
    // would evaluate them against empty namespaces and register no routes.
    const __CRUDRoutes = (await import('./mongoose/routes/CRUDRoutes.js')).default;
    const __listRoutes = (await import('./mongoose/routes/listRoutes.js')).default;
    // Friendly record addresses (/sites/<name>) and redirects from the old
    // /<model>/read/<uuid> ones. First, so a rewritten request meets every
    // router after it exactly as the old address did.
    const __addressRoutes = (await import('./mongoose/routes/addressRoutes.js')).default;

    appRouter.use('/', __addressRoutes);
    // Settings areas (/settings/…): the admin pages' new addresses and the 301s
    // from the old ones. Before the routers that own the old addresses.
    appRouter.use('/', __settingsAreaRoutes);

    appRouter.use('/', __userRoutes);
    appRouter.use('/', __microsoftSsoRoutes);
    // Routes
    appRouter.use('/', __attendanceRoutes);
    appRouter.use('/', __cisRoutes);
    appRouter.use('/', __CRUDRoutes);
    appRouter.use('/', __indexRoutes);
    appRouter.use('/', __listRoutes);
    appRouter.use('/', __adminRoutes);
    appRouter.use('/', __alertRoutes);
    appRouter.use('/', __loggerRoutes);
    appRouter.use('/', __returnsRoutes);
    appRouter.use('/', __settingsRoutes);
    appRouter.use('/', (await import('./mongoose/routes/customiseRoutes.js')).default);
    appRouter.use('/', (await import('./mongoose/routes/starterPackRoutes.js')).default);
    appRouter.use('/', __emailRoutes);
    appRouter.use('/', __inAppNotificationRoutes);
    appRouter.use('/', __twoFARoutes);
    appRouter.use('/', __passkeyRoutes);
    appRouter.use('/', __subcontractorRoutes);
    appRouter.use('/', __submissionRoutes);
    appRouter.use('/', __holidayRoutes);
    // Company holidays' own add pages: the From–To form (customRoutes 'create',
    // opened as /holidaycustoms/new) and the calendar.
    appRouter.use('/', (await import('./mongoose/routes/companyHolidayRoutes.js')).default);
    appRouter.use('/', __fileRoutes);
    appRouter.use('/', __paperlessRoutes);
    appRouter.use('/', __bankRoutes);
    appRouter.use('/', __paymentRoutes);
    appRouter.use('/', __accountantRoutes);
    appRouter.use('/', __overviewRoutes);
    appRouter.use('/', __overviewEditorRoutes);
    appRouter.use('/', __jobRoleEditorRoutes);
    appRouter.use('/', __dataCheckRoutes);
    appRouter.use('/', __inductionRoutes);
    appRouter.use('/', __checklistRoutes);
    appRouter.use('/', __ramsRoutes);
    appRouter.use('/', __ramsSignRoutes);
    appRouter.use('/', __siteDayRoutes);
    appRouter.use('/', __inspectionRoutes);
    appRouter.use('/', __toolboxTalkRoutes);
    appRouter.use('/', __cardRoutes);
    appRouter.use('/', __cdmRoutes);
    appRouter.use('/', __ramsTaskRoutes);
    appRouter.use('/', __hsStandardsRoutes);
    appRouter.use('/', __jobRegisterRoutes);
    appRouter.use('/', __accidentRoutes);
    appRouter.use('/', __homeLayoutRoutes);
    appRouter.use('/', __ssoRoutes);
    appRouter.use('/', __helpRoutes);
    appRouter.use('/', __learningRoutes);
    appRouter.use('/', __searchRoutes);
    appRouter.use('/', __calendarRoutes);
    appRouter.use('/', __savedViewRoutes);
    appRouter.use('/', __payrollRoutes);
    appRouter.use('/', __myPayRoutes);
    appRouter.use('/', __gdprRoutes);
    appRouter.use('/', __legalRoutes);
    appRouter.use('/', __rolesGuideRoutes);
    appRouter.use('/', __companyDocsRoutes);
    appRouter.use('/', __auditRoutes);
    appRouter.use('/', __webRoutes);
    // Read-only content API for hcs-web. Inside appRouter so it gets body
    // parsing, request logging and maintenance's JSON 503; exempted from the
    // session guard by the "/api/web/" prefix in authService's PUBLIC_PREFIXES.
    appRouter.use('/', __webApiRoutes);

    // Catch-all 404
    appRouter.use((req, res, next) => {
      const error = new Error(`Route not found: ${req.method} ${req.originalUrl}`);
      error.statusCode = 404;
      next(error);
    });

    // Global error handler
    appRouter.use(__errorHandlerService);

    // WebSocket
    const io = initSocket(server);
    const { setupWebSocket } = __webSocketService;
    setupWebSocket(io, sessionService);

    // Start periodic background services
    // All periodic background work runs through the central job scheduler
    // (status + manual trigger at /admin/jobs)
    try { __jobRegistry.start(); } catch (e) { logger.warn('Job scheduler start failed: ' + e.message); }

    logger.info(`[startup] Application fully ready in ${process.env.NODE_ENV} on ${host}:${port}`);

  } catch (err) {
    logger.error('[startup] Failed to connect to MongoDB: ' + err.message);
    logger.error('   Server remains running — showing maintenance page to all requests');
    // Server keeps running; maintenanceService will show 503 for every request
    // because mdb connections remain in non-ready state.
  }
  };

  if (wizardActive) {
    wizardStack.use('/setup', createSetupRouter(async () => {
      wizardActive = false;
      await mountFullApp();
    }));
    wizardStack.use((req, res) => res.redirect('/setup'));
    logger.info('[startup] Database wizard ready at /setup — the app will continue in this process once a database is saved');
    return;
  }

  if (waitForDefaultHost) {
    const retrySeconds = Number(process.env.MONGO_STARTUP_RETRY_SECONDS) || 10;
    const tryAgain = async () => {
      if (await bootstrapSecrets.probeDefaultMongoHosts()) return mountFullApp();
      setTimeout(tryAgain, retrySeconds * 1000);
    };
    setTimeout(tryAgain, retrySeconds * 1000);
    return;
  }

  await mountFullApp();
};

main();
