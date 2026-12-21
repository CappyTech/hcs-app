import mdb from './mongooseDatabaseService.js';
import logger from '../../services/loggerService.js';

let intervalHandle = null;

/**
 * Delete expired sessions. Run by the 'session-cleanup' job. Does nothing when
 * the session store isn't there (no INTERNAL session model); a database error
 * is logged and thrown, so the job fails and alerts instead of reporting ok.
 */
async function cleanupOnce({ db = mdb } = {}) {
  const Session = db.INTERNAL?.session;
  if (!Session) return { skipped: true, reason: 'No session store' };
  try {
    const now = new Date();
    const result = await Session.deleteMany({ expires: { $lte: now } });
    if (result.deletedCount) {
      logger.info(`[SESSION CLEANUP] Removed ${result.deletedCount} expired sessions`);
    }
    return { removed: result.deletedCount || 0 };
  } catch (e) {
    logger.error('[SESSION CLEANUP] Error: ' + e.message);
    throw new Error(`Session cleanup failed: ${e.message}`);
  }
}

// Standalone timer, unused since the job scheduler took over; kept for scripts.
function start(intervalMs = 5 * 60 * 1000) { // default every 5 minutes
  if (intervalHandle) return;
  const tick = () => cleanupOnce().catch(() => {});
  tick(); // initial
  intervalHandle = setInterval(tick, intervalMs).unref();
  logger.info('[SESSION CLEANUP] Scheduled every ' + (intervalMs/1000) + 's');
}

function stop() {
  if (intervalHandle) clearInterval(intervalHandle);
  intervalHandle = null;
}

export default { start, stop, cleanupOnce };
