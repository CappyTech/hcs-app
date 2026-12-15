/**
 * learningService — which learning jobs, steps and tips a person sees, and
 * which steps a page belongs to. Pure: reads config, the person's roles and
 * the module / Staffology-mode switches; no database.
 *
 * A step is shown when its page is on (module switched on, not hidden by the
 * payroll mode) and any `needs` is met. It is the person's own (`mine`) when
 * they pass the step's `access` the way the route guard decides it (primary
 * role in access.roles, or rbac.hasGroup for one of access.groups) and the
 * global route table lets them open its page and, when the step lists
 * `actions`, at least one of those (as authService ensureRouteAccess does).
 * Admin owns every step. Admin-only steps are left
 * out for everyone else. Job roles are read from rbac at run time, so roles a
 * company edits or adds at /admin/job-roles count straight away.
 */
import config from '../config/learningConfig.js';
import rbac from '../config/rolePermissionsConfig.js';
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

const isAdmin = (user) => !!user && user.role === 'admin';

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

/** Does this person pass an access rule ({ roles, groups }) as a route guard would? */
function passes(user, access) {
  if (!user) return false;
  if (isAdmin(user)) return true;
  const a = access || {};
  if ((a.roles || []).includes(user.role || 'none')) return true;
  return (a.groups || []).some((g) => rbac.hasGroup(user, g.group, g.level, { project: !!g.project }));
}

/** Does the global route table (rolePermissionsConfig.routeAccess) let this person open a page? */
function routeTableAllows(user, path) {
  if (!path) return true;
  const matched = rbac.matchRoutePattern(path);
  if (!matched) return true;
  return rbac.canAccessRoute(rbac.rolesOf(user), matched, user.customPermissions || {});
}

const stepPath = (step) => step.open || (step.route ? literalPrefix(step.route.path) : null);

/** A route pattern as a concrete path: '/attendance/:uuid/confirm' → '/attendance/x/confirm'. */
const concretePath = (pattern) => String(pattern).split('/')
  .map((seg) => (seg.startsWith(':') ? 'x' : seg)).join('/');

/**
 * Does the global route table let this person open the step's page and do at
 * least one of its actions (when it lists any)?
 */
function routeTableAllowsStep(user, step) {
  if (step.offApp) return true;
  if (!routeTableAllows(user, stepPath(step))) return false;
  const actions = step.actions || [];
  return !actions.length || actions.some((a) => routeTableAllows(user, concretePath(a.path)));
}

/** May this person see (and do) this step? */
export function canSeeStep(user, step) {
  if (!user || !step) return false;
  if (!stepOn(step)) return false;
  if (step.adminOnly) return isAdmin(user);
  if (!passes(user, step.access)) return false;
  return routeTableAllowsStep(user, step);
}

/**
 * Who does a step, as role slugs: the primary roles in its access, then every
 * job role (as rbac knows them now) whose grants pass one of its groups —
 * each kept only when the global route table lets that role open the step's
 * page and one of its actions. Admin is listed first when it is in the
 * access roles.
 */
export function doersOf(step) {
  const access = step?.access || {};
  if (step?.adminOnly) return (access.roles || []).filter((r) => r === 'admin');
  const allowed = (probe) => !step || routeTableAllowsStep(probe, step);
  const out = (access.roles || []).filter((r) => allowed({ role: r, customPermissions: {} }));
  for (const slug of rbac.JOB_ROLES) {
    const probe = { role: 'none', roles: [slug], canSeeValues: true, customPermissions: {} };
    if ((access.groups || []).some((g) => rbac.hasGroup(probe, g.group, g.level, { project: !!g.project }))
      && allowed(probe)) out.push(slug);
  }
  return [...new Set(out)];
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
  return bestOf(stepPatterns().filter((h) => patternToRegExp(h.pattern).test(p)))
    .map(({ jobId, stepId }) => ({ jobId, stepId }));
}

/** Every in-app step's route pattern. */
function stepPatterns() {
  const out = [];
  for (const job of config.JOBS) {
    for (const step of job.steps) {
      if (step.offApp || !step.route?.path) continue;
      out.push({ jobId: job.id, stepId: step.id, pattern: step.route.path });
    }
  }
  return out;
}

/** The hits whose pattern is the most specific among them. */
function bestOf(hits) {
  const scored = hits.map((h) => ({ ...h, score: specificity(h.pattern) }));
  const best = Math.max(-1, ...scored.map((h) => h.score));
  return scored.filter((h) => h.score === best);
}

/**
 * The tips for a page that this person may see and has not dismissed. Like
 * stepsMatching, a tip shows only where its pattern is the most specific one
 * known (among steps and tips) for that path, so the /weekly-sheet/:monday?
 * tip stays off /weekly-sheet/import.
 */
export function tipsFor(user, path, dismissed = []) {
  if (!user) return [];
  const p = cleanPath(path);
  const gone = new Set(dismissed || []);
  const known = [...stepPatterns(), ...config.TIPS.map((t) => ({ pattern: t.path }))]
    .filter((h) => patternToRegExp(h.pattern).test(p));
  const best = new Set(bestOf(known).map((h) => h.pattern));
  return config.TIPS.filter((tip) => !gone.has(tip.id)
    && best.has(tip.path)
    && pathOn(literalPrefix(tip.path))
    && passes(user, tip.access)
    && routeTableAllows(user, literalPrefix(tip.path)));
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
  doersOf,
  visibleJobs,
  jobFor,
  stepsMatching,
  tipsFor,
  nextMine,
};
