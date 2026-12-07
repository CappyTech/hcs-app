import express from 'express';
import crudController, { registerModelHandlers, modelsLoaded } from '../controllers/CRUDController.js';
import crudConfig from '../config/CRUDControllerConfig.js';
import authService from '../../services/authService.js';
import __listControllerConfig from '../config/listControllerConfig.js';
import { UUID_V4 } from '../services/dataCheckService.js';
import { sectionHandlers } from '../controllers/sectionController.js';
import { naturalKeyFor } from '../../services/linkService.js';

const router = express.Router();

// First on the router: add any routes missing because the models weren't on
// `mdb` yet (see registerRoutes). Express reads the stack as it goes, so routes
// added here are matched by this same request.
router.use((req, res, next) => {
  ensureRoutes();
  next();
});

// A read page also opens a record by its _id, and a synced record by its
// natural key (a supplier's Code, an invoice's Number): hcs-sync owns those
// records, so one whose stored uuid isn't usable is linked that way (linkTo)
// rather than repaired. Only GET /<model>/read/:uuid takes these; the
// handler finds the record (CRUDController findForRead).
export function readRefAllowed(routePath, ref) {
  const m = /^\/([^/]+)\/read\/:uuid$/.exec(routePath || "");
  if (!m || typeof ref !== "string" || !ref || ref.length > 200) return false;
  if (/^[0-9a-f]{24}$/i.test(ref)) return true;
  return !!naturalKeyFor(m[1]) && !/[\u0000-\u001f\u007f\ufffd]/.test(ref);
}

router.param("uuid", (req, res, next, uuid) => {
  if (!UUID_V4.test(uuid) && !(req.method === "GET" && readRefAllowed(req.route?.path, uuid))) {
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

// Handlers routed so far, by controller key ("readPurchase", ...).
const routedHandlers = new Set();

/**
 * Adds routes for every CRUD handler not routed yet. The handlers come from
 * the models on `mdb`, which only exist after mdb.connect(); this module can be
 * imported before that (indexController imports canUseAction from here), and
 * routing only at import then left every /<model>/read|update|delete page as
 * the generic 404. So it runs at import and again on requests until both
 * namespaces are loaded.
 */
function registerRoutes() {
// Bulk delete (INTERNAL list pages): the same guards as the single delete,
// so whoever can delete one record can delete several, and nobody else.
for (const [key, handler] of Object.entries(crudController)) {
  if (routedHandlers.has(key)) continue;
  const match = key.match(/^bulk(Delete|Restore)([A-Z][a-zA-Z]*)$/);
  if (!match) continue;
  routedHandlers.add(key);
  const bulkAction = match[1];
  const originalModel = match[2].charAt(0).toLowerCase() + match[2].slice(1);
  const mergedConfig = {
    ...(__listControllerConfig[originalModel] || {}),
    ...(crudConfig[originalModel] || {}),
  };
  // A model that handles its own delete (customRoutes) gets no bulk delete.
  if ((mergedConfig.customRoutes || []).includes("delete")) continue;
  const guards = guardsFor(originalModel, "delete");
  if (bulkAction === "Restore") {
    // Restore ticked records from the Archived view (archiveService)
    router.post(`/${(mergedConfig.modelRename || originalModel).toLowerCase()}/bulk-restore`, ...guards, handler);
    continue;
  }
  const routePath = `/${(mergedConfig.modelRename || originalModel).toLowerCase()}/bulk-delete`;
  router.post(routePath, ...guards, handler); // e.g. /employee/bulk-delete (confirm page; archives on archivable models)
  router.post(`${routePath}/confirm`, ...guards, handler); // e.g. /employee/bulk-delete/confirm
}

for (const [key, handler] of Object.entries(crudController)) {
  if (routedHandlers.has(key)) continue;
  const match = key.match(/^(create|read|update|delete|archive|restore)([A-Z][a-zA-Z]*)$/);
  if (!match) continue;
  routedHandlers.add(key);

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
  const resolvedMiddleware = guardsFor(originalModel, action === "archive" || action === "restore" ? "delete" : action);

  // A model whose own routes handle an action (customRoutes in its CRUD
  // config) gets no generic route for it. Archive and restore stand in for
  // delete (archiveService), so they follow delete's guards and opt-outs.
  const guardAction = action === "archive" || action === "restore" ? "delete" : action;
  if ((config.customRoutes || []).includes(guardAction)) continue;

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
      {
        // One section of the record (sectionController; addresses from
        // linkTo(…, 'section')), behind the same guards as the full update.
        const sections = sectionHandlers(originalModel);
        router.get(`${uuidPath}/section/:section`, ...resolvedMiddleware, sections.edit); // e.g. /site/:uuid/section/managers
        router.post(`${uuidPath}/section/:section`, ...resolvedMiddleware, sections.save);
        router.post(`${uuidPath}/section/:section/undo`, ...resolvedMiddleware, sections.undo);
      }
      break;

    case "archive":
      router.post(`${uuidPath}/archive`, ...resolvedMiddleware, handler); // e.g. /employee/:uuid/archive
      break;

    case "restore":
      router.post(`${uuidPath}/restore`, ...resolvedMiddleware, handler); // e.g. /employee/:uuid/restore
      break;

    case "delete":
      router.get(`${routePath}/delete/:uuid`, ...resolvedMiddleware, handler); // ✅ e.g. /employee/delete/:uuid
      router.post(`${uuidPath}/delete`, ...resolvedMiddleware, handler); // e.g. /employee/:uuid/delete
      break;
  }
}
}

let routesComplete = false;
function ensureRoutes() {
  if (routesComplete) return;
  registerModelHandlers();
  registerRoutes();
  routesComplete = modelsLoaded();
}
ensureRoutes();

export default router;
