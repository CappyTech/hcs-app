import mdb from './mongooseDatabaseService.js';
import logger from '../../services/loggerService.js';

import listConfig from '../config/listControllerConfig.js';

// Pages to skip when tracking visit history
const SKIP_PREFIXES = ['/resources/', '/favicon.', '/healthz', '/i-am-stuck', '/service-unavailable', '/__debug'];
const MAX_FREQUENT_PAGES = 10;
// Kept per session; a little over what is shown so the order can settle.
const MAX_STORED_PAGES = 30;
const MAX_TRACKED_PATH = 200;

// Map a path to a human-readable label
function labelForPath(p) {
  // Department dashboards
  const deptLabels = {
    '/admin': 'Admin', '/attendance': 'Attendance', '/management': 'Management',
    '/maintenance': 'Maintenance', '/payroll': 'Payroll', '/human-resources': 'Human Resources',
    '/kashflow': 'KashFlow', '/paperless': 'Documents', '/finance': 'Finance',
    '/construction-industry-scheme': 'CIS', '/create': 'Create', '/user': 'User',
  };
  if (deptLabels[p]) return deptLabels[p];

  // List pages: /customers → "Customers"
  const listMatch = p.match(/^\/(\w+)s$/);
  if (listMatch) {
    const model = listMatch[1];
    const cfg = listConfig[model];
    if (cfg) return cfg.title || model.charAt(0).toUpperCase() + model.slice(1) + 's';
  }

  // CRUD read/update: /customer/read/<uuid> → "Customer Detail"
  const crudMatch = p.match(/^\/(\w+)\/(read|update)\/[\w-]+$/);
  if (crudMatch) {
    const model = crudMatch[1];
    const cfg = listConfig[model];
    const name = cfg?.title || model.charAt(0).toUpperCase() + model.slice(1);
    return `${name} Detail`;
  }

  // Create form: /customer/create → "Create Customer"
  const createMatch = p.match(/^\/(\w+)\/create$/);
  if (createMatch) {
    const model = createMatch[1];
    const cfg = listConfig[model];
    if (cfg?.createTitle) return cfg.createTitle;
    const name = cfg?.title || model.charAt(0).toUpperCase() + model.slice(1);
    return `Create ${name}`;
  }

  // CIS routes
  if (p.startsWith('/CIS')) return 'CIS Dashboard';

  return p;
}

// Middleware: track page visits in session for "frequently visited" feature
export const trackPageVisit = function trackPageVisit(req, res, next) {
  if (req.method !== 'GET' || !req.session?.user) return next();
  const p = req.path || '';
  if (SKIP_PREFIXES.some(pre => p.startsWith(pre))) return next();
  // Only track meaningful page routes (not API/POST endpoints)
  if (p === '/') return next(); // home page is always accessible, no need to track

  if (p.length > MAX_TRACKED_PATH) return next();

  // Counted once the page has answered, and only if it opened: a 404, a 403
  // or a form's URL used to land in "Frequently Visited" as a dead link (and
  // any URL someone typed was kept in their session). res.end is wrapped
  // because express-session saves the session from inside its own res.end,
  // which this runs before.
  const end = res.end;
  res.end = function (...args) {
    res.end = end;
    try {
      const type = String(res.getHeader?.('Content-Type') || '');
      if (res.statusCode === 200 && type.includes('text/html') && req.session) {
        recordVisit(req.session, p);
      }
    } catch (_) { /* never block the response */ }
    return end.apply(this, args);
  };

  next();
};

// Add one visit, keeping the most-visited MAX_STORED_PAGES paths.
export function recordVisit(session, p) {
  if (!session._pageVisits) session._pageVisits = {};
  const visits = session._pageVisits;
  visits[p] = (visits[p] || 0) + 1;
  const keys = Object.keys(visits);
  if (keys.length > MAX_STORED_PAGES) {
    keys.sort((a, b) => visits[a] - visits[b]);
    for (const k of keys.slice(0, keys.length - MAX_STORED_PAGES)) {
      if (k !== p) delete visits[k];
    }
  }
}

// Get the top N most-visited pages for a session, with labels
export const getFrequentPages = function getFrequentPages(session, limit = MAX_FREQUENT_PAGES) {
  const visits = session?._pageVisits || {};
  return Object.entries(visits)
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([path, count]) => ({ path, label: labelForPath(path), count }));
};

// Middleware: update lastActivity for current session (throttled)
export const touchSessionActivity = async function touchSessionActivity(req, res, next) {
  if (!req.sessionID || !req.session?.user) return next();
  try {
    const now = new Date();
    // Only update if >60s since last update to reduce writes
    if (!req.session._lastActivityTouch || (now - req.session._lastActivityTouch) > 60000) {
      req.session._lastActivityTouch = now;
  mdb.INTERNAL.session.updateOne({ _id: req.sessionID }, { $set: { lastActivity: now } }).catch(()=>{});
    }
  } catch (e) {
    logger.warn('Session activity touch failed: ' + e.message);
  } finally {
    next();
  }
};

export default { trackPageVisit, getFrequentPages, touchSessionActivity, recordVisit };
