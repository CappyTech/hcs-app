/**
 * learningService — which learning jobs, steps and tips a person sees, and
 * which steps a page belongs to. Pure: reads config, the person's roles and
 * the module / Staffology-mode switches; no database.
 *
 * A step is shown when its page is on (module switched on, not hidden by the
 * payroll mode) and any `needs` is met. It is the person's own (`mine`) when
 * one of their roles (base names, so `siteManager+values` counts as
 * `siteManager`) is in the step's roles; admin owns every step. Admin-only
 * steps are left out for everyone else.
 */
import config from '../config/learningConfig.js';
import rbac from '../config/rolePermissionsConfig.js';
import accessGroups from '../config/accessGroupsConfig.js';
import modules from '../../services/moduleService.js';
import staffologyMode from '../../services/staffologyModeService.js';

const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const compiled = new Map();

/**
 * An Express 4 route pattern as an anchored RegExp. Handles `:name`,
 * `:name?` (the segment and its slash are optional) and `:name(a|b)`.
 * A trailing slash is allowed and case is ignored, as Express does.
 */
export function patternToRegExp(pattern) {
  if (compiled.has(pattern)) return compiled.get(pattern);
  const segments = String(pattern).split('/').filter(Boolean);
  let src = '';
  for (const seg of segments) {
    const param = /^:(\w+)(?:\(([^)]*)\))?(\?)?$/.exec(seg);
    if (!param) {
      src += `/${escape(seg)}`;
      continue;
    }
    const value = param[2] ? `(?:${param[2]})` : '[^/]+';
    src += param[3] ? `(?:/${value})?` : `/${value}`;
  }
  const re = new RegExp(`^${src}/?$`, 'i');
  compiled.set(pattern, re);
  return re;
}

/** The literal segments of a pattern before its first parameter: '/job-register/:uuid' → '/job-register'. */
function literalPrefix(pattern) {
  const out = [];
  for (const seg of String(pattern).split('/').filter(Boolean)) {
    if (seg.startsWith(':')) break;
    out.push(seg);
  }
  return `/${out.join('/')}`;
}

/** How specific a pattern is: its count of literal segments. */
const specificity = (pattern) => String(pattern).split('/').filter((s) => s && !s.startsWith(':')).length;

const cleanPath = (path) => String(path || '').split(/[?#]/)[0];

function rolesFor(user) {
  return rbac.rolesOf(user).map(accessGroups.baseRole);
}

const isAdmin = (user) => !!user && rolesFor(user).includes('admin');

/** Is a page on for this company right now (module and payroll mode)? */
function pathOn(path) {
  if (!path) return true;
  return modules.isPathEnabled(path) && !staffologyMode.hidesPath(path);
}

/** Is the step available at all (its page is on and its needs are met)? */
function stepOn(step) {
  if (step.needs === 'staffologyMode' && !staffologyMode.isStaffologyMode()) return false;
  const path = step.open || (step.route ? literalPrefix(step.route.path) : null);
  return pathOn(path);
}

function hasRole(user, roles) {
  if (!user) return false;
  if (isAdmin(user)) return true;
  const mine = rolesFor(user);
  return (roles || []).some((r) => mine.includes(r));
}

/** May this person see (and do) this step? */
export function canSeeStep(user, step) {
  if (!user || !step) return false;
  if (!stepOn(step)) return false;
  if (step.adminOnly) return isAdmin(user);
  return hasRole(user, step.roles);
}

/**
 * The jobs this person sees. A job shows when at least one in-app step is
 * theirs; steps the company has switched off (and admin-only steps, for
 * non-admins) are removed; other people's steps stay with mine: false.
 */
export function visibleJobs(user) {
  if (!user) return [];
  const admin = isAdmin(user);
  const out = [];
  for (const job of config.JOBS) {
    const steps = job.steps
      .filter((s) => stepOn(s) && (!s.adminOnly || admin))
      .map((s) => ({ ...s, mine: canSeeStep(user, s) }));
    if (steps.some((s) => s.mine && !s.offApp)) out.push({ ...job, steps });
  }
  return out;
}

/** One job the person can see, or null. */
export function jobFor(user, jobId) {
  return visibleJobs(user).find((j) => j.id === jobId) || null;
}

/**
 * The in-app steps whose route matches a path. Only the most specific
 * patterns count, so /weekly-sheet/import is the import step and not also
 * the /weekly-sheet/:monday? plan step.
 */
export function stepsMatching(path) {
  const p = cleanPath(path);
  const hits = [];
  for (const job of config.JOBS) {
    for (const step of job.steps) {
      if (step.offApp || !step.route?.path) continue;
      if (patternToRegExp(step.route.path).test(p)) {
        hits.push({ jobId: job.id, stepId: step.id, score: specificity(step.route.path) });
      }
    }
  }
  const best = Math.max(-1, ...hits.map((h) => h.score));
  return hits.filter((h) => h.score === best).map(({ jobId, stepId }) => ({ jobId, stepId }));
}

/** The tips for a page that this person may see and has not dismissed. */
export function tipsFor(user, path, dismissed = []) {
  if (!user) return [];
  const p = cleanPath(path);
  const gone = new Set(dismissed || []);
  return config.TIPS.filter((tip) => !gone.has(tip.id)
    && patternToRegExp(tip.path).test(p)
    && pathOn(literalPrefix(tip.path))
    && hasRole(user, tip.roles));
}

/** Index of the next in-app step that is the person's own, going `dir` from `fromIndex`; -1 if none. */
export function nextMine(job, fromIndex, dir = 1) {
  const steps = job?.steps || [];
  const step = dir < 0 ? -1 : 1;
  for (let i = fromIndex + step; i >= 0 && i < steps.length; i += step) {
    if (steps[i].mine && !steps[i].offApp) return i;
  }
  return -1;
}

export default {
  patternToRegExp,
  canSeeStep,
  visibleJobs,
  jobFor,
  stepsMatching,
  tipsFor,
  nextMine,
};
