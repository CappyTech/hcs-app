import express from 'express';
import crudController from '../controllers/CRUDController.js';
import crudConfig from '../config/CRUDControllerConfig.js';
import authService from '../../services/authService.js';
import __listControllerConfig from '../config/listControllerConfig.js';
import { UUID_V4 } from '../services/dataCheckService.js';

const router = express.Router();

router.param("uuid", (req, res, next, uuid) => {
  if (!UUID_V4.test(uuid)) {
    // Not a valid UUID — skip this CRUD route and let Express try the next
    // matching route. Sending a 404 here instead would *shadow* specific
    // routes that share the `/:model/<segment>` shape — e.g. POST /user/2fa
    // was being captured by the generated POST /user/:uuid (update) route and
    // 404'd before twoFARoutes could handle it.
    return next("route");
  }
  next();
});

// Resolve a string like 'ensureRole:admin' or 'ensureRoles:admin,accountant' into actual middleware.
// `grant` ({ model, operation }) lets a job role in whose permission groups
// grant that operation on that model; the listed primary roles are unchanged.
const resolveMiddleware = (entry = "", grant = null) => {
  if (!entry.includes(":")) return authService[entry];
  const [fn, ...rest] = entry.split(":");
  const arg = rest.join(":"); // rejoin in case of colons in args
  if (fn === "ensureRoles") {
    // Support comma-separated roles: 'ensureRoles:admin,accountant'
    const roles = arg.split(",").map((r) => r.trim());
    return authService.ensureRolesOrGrant(roles, grant);
  }
  if (fn === "ensureRole" && arg && arg !== "public") {
    return authService.ensureRolesOrGrant([arg], grant);
  }
  return authService[fn]?.(arg);
};

const ACTION_OPS = { create: "c", read: "r", update: "u", delete: "d" };

// Guard for an action whose config lists no middleware: allow only what the
// RBAC model matrix grants (admin always). The generic create/update/delete
// handlers can't enforce record ownership, so an own-only grant is refused
// for those; the read handler checks ownership itself.
export const defaultModelGuard = (model, operation) => {
  const matrix = authService.ensureModelAccess(model, operation);
  return (req, res, next) =>
    matrix(req, res, (err) => {
      if (err) return next(err);
      if (operation !== "r" && req.rbac?.ownOnly) {
        return next({
          statusCode: 403,
          name: "ForbiddenError",
          message: "You do not have permission to access this page.",
        });
      }
      next();
    });
};

// The guards for one action on one model: the middleware its config lists,
// or the RBAC matrix when it lists none.
export const guardsFor = (originalModel, action) => {
  const config = crudConfig[originalModel] || {};
  const listConfig = __listControllerConfig[originalModel] || {};
  const mergedConfig = { ...listConfig, ...config };
  const grant = { model: originalModel, operation: ACTION_OPS[action] };
  const resolved = (mergedConfig.middleware?.[action] || [])
    .map((m) => resolveMiddleware(m, grant))
    .filter(Boolean);
  return resolved.length ? resolved : [defaultModelGuard(originalModel, ACTION_OPS[action])];
};

/**
 * Would this person get past the guards for an action on a model? Runs the
 * real guards against a stand-in request, so a link is shown exactly when the
 * page will open. A guard that doesn't answer at once counts as no: a link
 * left out is better than one that ends in "Access Denied".
 */
export function canUseAction(user, model, action, path = "/") {
  if (!user) return false;
  const guards = guardsFor(model, action);
  const req = { user, path, originalUrl: path, method: "GET", headers: {}, session: {} };
  for (const guard of guards) {
    let outcome;
    try {
      guard(req, { locals: {} }, (err) => { outcome = !err; });
    } catch (_) {
      return false;
    }
    if (outcome !== true) return false;
  }
  return true;
}

// Bulk delete (INTERNAL list pages): the same guards as the single delete,
// so whoever can delete one record can delete several, and nobody else.
for (const [key, handler] of Object.entries(crudController)) {
  const match = key.match(/^bulkDelete([A-Z][a-zA-Z]*)$/);
  if (!match) continue;
  const originalModel = match[1].charAt(0).toLowerCase() + match[1].slice(1);
  const mergedConfig = {
    ...(__listControllerConfig[originalModel] || {}),
    ...(crudConfig[originalModel] || {}),
  };
  const routePath = `/${(mergedConfig.modelRename || originalModel).toLowerCase()}/bulk-delete`;
  const guards = guardsFor(originalModel, "delete");
  router.post(routePath, ...guards, handler); // e.g. /employee/bulk-delete (confirm page)
  router.post(`${routePath}/confirm`, ...guards, handler); // e.g. /employee/bulk-delete/confirm
}

for (const [key, handler] of Object.entries(crudController)) {
  const match = key.match(/^(create|read|update|delete)([A-Z][a-zA-Z]*)$/);
  if (!match) continue;

  const [_, action, modelName] = match;
  const originalModel = modelName.charAt(0).toLowerCase() + modelName.slice(1);
  const config = crudConfig[originalModel] || {};
  const listConfig =
    __listControllerConfig[originalModel] || {};
  const mergedConfig = { ...listConfig, ...config };

  const routeModel = (mergedConfig.modelRename || originalModel).toLowerCase();
  const routePath = `/${routeModel}`;
  const uuidPath = `${routePath}/:uuid`;

  // Deny by default: a model or action with no guard in its config used to be
  // open to every signed-in user (e.g. POST /appconfig, /payrollrun/read/:uuid).
  // guardsFor falls back to the RBAC model matrix instead.
  const resolvedMiddleware = guardsFor(originalModel, action);

  switch (action) {
    case "create":
      router.get(`${routePath}/create`, ...resolvedMiddleware, handler); // e.g. /employee/create
      router.post(`${routePath}`, ...resolvedMiddleware, handler); // e.g. /employee
      break;

    case "read":
      router.get(`${routePath}/read/:uuid`, ...resolvedMiddleware, handler); // ✅ e.g. /employee/read/:uuid
      break;

    case "update":
      router.get(`${routePath}/update/:uuid`, ...resolvedMiddleware, handler); // ✅ e.g. /employee/update/:uuid
      router.post(`${uuidPath}`, ...resolvedMiddleware, handler); // e.g. /employee/:uuid
      break;

    case "delete":
      router.get(`${routePath}/delete/:uuid`, ...resolvedMiddleware, handler); // ✅ e.g. /employee/delete/:uuid
      router.post(`${uuidPath}/delete`, ...resolvedMiddleware, handler); // e.g. /employee/:uuid/delete
      break;
  }
}

export default router;
