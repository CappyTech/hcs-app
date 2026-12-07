/**
 * Data-scoping service: builds Mongoose query filters based on the
 * logged-in user's role and their linked entity.
 *
 * Admin and unrestricted-read roles get `{}` (no filter).
 * Ownership-scoped roles (employee, subcontractor, client) get a filter
 * that limits results to their own records.
 */

import rbac from '../mongoose/config/rolePermissionsConfig.js';
import logger from './loggerService.js';
import mdb from '../mongoose/services/mongooseDatabaseService.js';
import projectScope from '../mongoose/services/projectScopeService.js';

/**
 * Build a Mongoose filter object that scopes a query to the current user.
 *
 * Usage in a controller:
 *   const filter = await scopeQuery(req, 'attendance');
 *   const records = await Model.find(filter);
 *
 * @param {Object}  req       Express request (must have req.user populated)
 * @param {string}  model     Model name as it appears in rolePermissionsConfig
 * @param {string}  [operation='r'] CRUD operation character
 * @param {Object}  [opts]
 * @param {boolean} [opts.project=true] apply project-scoped grants (the
 *   user's sites). Pass false where the caller can't filter per record and
 *   wants the pre-phase-3 own-records behaviour.
 * @returns {Object} Mongoose query filter (may be empty `{}`)
 */
// HR and health surveillance reminders name a person and what is wrong
// ("Fit note needed", "Skin check"). Anyone who may see all tasks (HR at edit,
// say) still only sees their own copy of these.
const PRIVATE_TASK_KEY = /^(hr|surveillance):/;

async function scopeQuery(req, model, operation = "r", opts = {}) {
  const filter = await baseScope(req, model, operation, opts);
  if (model !== "task" || !filter || req.user?.role === "admin") return filter;
  const guard = { $or: [{ systemKey: { $not: PRIVATE_TASK_KEY } }, { userId: req.user._id }] };
  return Object.keys(filter).length ? { $and: [filter, guard] } : guard;
}

/** True when this task is someone else's HR or health reminder and the viewer isn't an admin. */
async function privateTaskHidden(req, Task, uuid) {
  if (!req.user || req.user.role === "admin") return false;
  const t = await Task.findOne({ uuid: String(uuid) }).select('systemKey userId').lean();
  return Boolean(t && PRIVATE_TASK_KEY.test(t.systemKey || '') && String(t.userId) !== String(req.user._id));
}

async function baseScope(req, model, operation = "r", { project = true } = {}) {
  if (!req.user) return null; // caller should 401

  const role = req.user.role;

  // Admin bypasses all scoping
  if (role === "admin") return {};

  const customPerms = req.user?.customPermissions || {};
  // Every role held: an unscoped grant from any of them (a job role, say)
  // lifts the scoping; otherwise the own-scoped role's filter applies.
  const { allowed, ownOnly, ownRole, projectScoped } = rbac.canAccess(
    rbac.rolesOf(req.user),
    model,
    operation,
    customPerms,
  );
  if (!allowed) return null; // caller should 403

  // If not own-only, return unscoped
  if (!ownOnly) return {};

  // Limited: own records (ownRole) and/or the user's sites (projectScoped).
  // Either may be all there is; with both, a record matching either passes.
  const ownPart = ownRole ? await ownFilter(req, model, role) : null;
  let projectPart = null;
  if (projectScoped && project) {
    projectPart = projectScope.filterFor(model, await projectScope.forRequest(req));
  }
  if (ownPart && projectPart) return { $or: [ownPart, projectPart] };
  return ownPart || projectPart || null;
}

/**
 * The own-records filter for the user's primary role, extended for IR35
 * dual-linked workers. Null when the role has no ownership mapping or the
 * user isn't linked.
 */
async function ownFilter(req, model, role) {
  // Resolve ownership — build filter for the user's primary role, then
  // extend with a secondary role when both employeeId and subcontractorId
  // are set (IR35 off-payroll workers).

  const primaryFilter = await buildOwnershipFilter(req, mdb, role, model);
  if (!primaryFilter) return null;

  // IR35 dual-link: if the employee record has ir35 + subcontractorSupplierId,
  // or the user has both employeeId and subcontractorId, extend the filter
  // so the worker sees data from both capacities.
  if (role === "employee" || role === "subcontractor") {
    const dualRole = await resolveIR35DualRole(req, mdb, role);
    if (dualRole) {
      const secondaryFilter = await buildOwnershipFilter(req, mdb, dualRole, model);
      if (secondaryFilter) {
        return { $or: [primaryFilter, secondaryFilter] };
      }
    }
  }

  return primaryFilter;
}

/**
 * Does an in-memory record match a filter from scopeQuery? Supports what
 * scopeQuery builds: field equality, { $in: [...] }, $or and $and. A
 * populated reference ({ _id }) compares by its _id. Use this instead of
 * comparing fields one by one, which breaks on $in and $or.
 * @param {Object} record
 * @param {Object|null} filter
 * @returns {boolean}
 */
function matchesFilter(record, filter) {
  if (filter === null || filter === undefined) return false;
  const str = (v) => (v && typeof v === 'object' && v._id !== undefined ? String(v._id) : String(v));
  return Object.entries(filter).every(([key, cond]) => {
    if (key === '$or') return cond.some((f) => matchesFilter(record, f));
    if (key === '$and') return cond.every((f) => matchesFilter(record, f));
    const val = record?.[key];
    if (cond && typeof cond === 'object' && cond.$not instanceof RegExp) {
      return !(typeof val === 'string' && cond.$not.test(val));
    }
    if (val === undefined || val === null) return false;
    if (cond && typeof cond === 'object' && Array.isArray(cond.$in)) {
      return cond.$in.some((c) => str(c) === str(val));
    }
    return str(val) === str(cond);
  });
}

/**
 * Build a Mongoose ownership filter for a given role + model.
 * Returns null if no mapping exists or the user lacks the required link.
 */
async function buildOwnershipFilter(req, mdb, role, model) {
  const ownerCfg = rbac.getOwnershipConfig(role, model);
  if (!ownerCfg) return null;

  const userEntityId = req.user[ownerCfg.userField]
    || (ownerCfg.userField === "subcontractorId" && req.user._ir35SupplierId)
    || null;
  if (!userEntityId) return null;

  if (
    ["SupplierId", "CustomerId", "CustomerCode"].includes(ownerCfg.modelField)
  ) {
    const linkedDoc = await resolveLinkedEntity(mdb, role, userEntityId);
    if (!linkedDoc) return null;

    if (ownerCfg.modelField === "SupplierId") return { SupplierId: linkedDoc.Id };
    if (ownerCfg.modelField === "CustomerId") return { CustomerId: linkedDoc.Id };
    if (ownerCfg.modelField === "CustomerCode") return { CustomerCode: linkedDoc.Code };
  }

  return { [ownerCfg.modelField]: userEntityId };
}

/**
 * Determine whether this user has an IR35 dual-role.
 * Checks the employee record's ir35 flag + subcontractorSupplierId.
 * Returns the secondary role name, or null.
 */
async function resolveIR35DualRole(req, mdb, primaryRole) {
  if (primaryRole === "employee" && req.user.employeeId) {
    try {
      const emp = await mdb.INTERNAL.employee
        .findById(req.user.employeeId)
        .select("ir35 subcontractorSupplierId")
        .lean();
      if (emp?.ir35 && emp.subcontractorSupplierId) {
        req.user._ir35SupplierId = emp.subcontractorSupplierId;
        return "subcontractor";
      }
    } catch (_) { /* proceed without dual-role */ }
  }

  return null;
}

/**
 * Resolve the linked KashFlow entity for a user's role.
 */
async function resolveLinkedEntity(mdb, role, entityId) {
  try {
    if (role === "subcontractor") {
      return await mdb.REST.supplier.findById(entityId);
    }
    if (role === "client") {
      return await mdb.REST.customer.findById(entityId);
    }
    return null;
  } catch (err) {
    logger.error(
      `[dataScopingService] resolveLinkedEntity error: ${err.message}`,
    );
    return null;
  }
}

/**
 * Shortcut: get filter or throw appropriate error.
 * Use in route handlers that need a clean pattern.
 */
function scopeQueryOrError(req, model, operation = "r") {
  return scopeQuery(req, model, operation).then((filter) => {
    if (filter === null) {
      const err = new Error(
        req.user ? `Access denied to ${model}` : "Not authenticated",
      );
      err.statusCode = req.user ? 403 : 401;
      throw err;
    }
    return filter;
  });
}

export default {
  scopeQuery,
  scopeQueryOrError,
  matchesFilter,
  privateTaskHidden,
};

export { scopeQuery, scopeQueryOrError, matchesFilter, privateTaskHidden };
