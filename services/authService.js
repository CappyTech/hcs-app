import mdb from '../mongoose/services/mongooseDatabaseService.js';
import rbac from '../mongoose/config/rolePermissionsConfig.js';

// ── Paths that never require authentication ──────────────────────────
const PUBLIC_PATHS = new Set([
  "/user/login",
  "/user/register",
  "/user/verify-email",
  "/user/forgot-password",
  "/user/forgot-password/choose",
  "/user/reset-password",
  "/user/verify-sms-otp",
  "/user/verify-totp-reset",
  "/user/2fa",
  // Passkey sign-in (passkeyRoutes). The login pair runs before any session
  // exists; the 2FA pair checks userPending2FA in the controller.
  "/user/passkey/login/options",
  "/user/passkey/login/verify",
  "/user/2fa/passkey/options",
  "/user/2fa/passkey/verify",
  // Microsoft Entra sign-in (OIDC). Both are GET and protected by the OAuth
  // `state` parameter; they must work while logged out. Sign-in only — the
  // callback refuses any email without an existing hcs-app account.
  "/auth/microsoft",
  "/auth/microsoft/callback",
  "/health",
  // Public roles guide, linked from the signed-out home page. Read-only and
  // carries no user or business data (rolesGuideRoutes).
  "/roles",
  // Token-scoped unsubscribe. Has no browser session — it is authorised solely
  // by the per-recipient notificationToken and only ever changes that one
  // recipient's notification preferences (never a login). GET is read-only.
  "/notifications/unsubscribe",
  // One-time RAMS sign-off link (worker sign-off). No browser session; the
  // token alone opens one briefing's RAMS and records that person's
  // confirmation on it, once (ramsSignController). Rate limited.
  "/sign-rams",
  // One-time card upload link (RAMS PR 12). No browser session; the token
  // alone lets one subcontractor firm upload its operatives' cards, once,
  // as unchecked training records (cardController). Rate limited.
  "/upload-cards",
  // Machine-to-machine SSO token issuance for hcs-sync. Has no browser session;
  // it authenticates itself via the X-Sync-Api-Key header + credential check,
  // so it must bypass the session-based ensureAuthenticated guard.
  "/api/sso/token",
  // Staffology settings for hcs-sync's payroll sync. No browser session; it
  // authenticates with the X-Sync-Api-Key header in ssoController.
  "/api/sync/staffology-config",
  // Paperless "Document added" and "Document updated" webhooks (migration
  // H3). No browser session; it authenticates with PAPERLESS_WEBHOOK_SECRET in paperlessWebhookController.
  "/api/paperless/webhook",
]);
// Only the static asset subtrees are public — NOT all of /resources/.
//
// "/resources/" used to be listed here, which made isPublicPath() return true for
// everything under it. That silently defeated the ensureAuthenticated guard on the
// /resources static mount in app.js, so uploaded documents written to public/<model>/
// were downloadable by anyone with the URL. The upload store has moved out of public/
// (see services/fileStorage.js); this narrowing stops the prefix from ever granting
// blanket access again if something else lands in public/.
//
// These four must stay public: the login and setup pages load them while logged out.
const PUBLIC_PREFIXES = [
  "/resources/css/",
  "/resources/js/",
  "/resources/images/",
  "/resources/vendor/",
  "/manifest/",
  "/legal/",
  // Read-only website content API pulled by hcs-web. It has no browser session
  // — it authenticates with a bearer token checked in webApiController — so it
  // must bypass ensureAuthenticated. The prefix rather than exact paths is
  // needed because /api/web/media/:uuid carries a uuid.
  //
  // Note the narrowing lesson above applies here too: this prefix must stay
  // "/api/web/" and nothing broader. Everything under it is GET-only and
  // token-guarded; a write route added there would inherit this bypass.
  "/api/web/",
];

// Paths accessible to authenticated-but-unverified users
const UNVERIFIED_PATHS = new Set([
  "/user/verify-pending",
  "/user/resend-verification",
  "/user/logout",
  "/user/profile",
  "/user/account",
]);

// ── Per-role 2FA enforcement ──────────────────────────────────────────
// Roles listed here must have TOTP enabled; until then they are restricted
// to the account page (where 2FA is set up) and the paths below.
// Override with REQUIRE_2FA_ROLES (comma-separated; empty string disables).
function rolesRequiring2FA() {
  const raw = process.env.REQUIRE_2FA_ROLES;
  // 'auditor' is in the default because it is the one role issued to someone
  // outside the company, reaching a public hostname. Leaving it out would make
  // the least-trusted account the only one without a second factor.
  // Every job role (director, contractsManager, ...) reaches business data,
  // so the default list includes all of them too.
  const value = raw === undefined
    ? ["admin", "accountant", "auditor", ...rbac.JOB_ROLES].join(",")
    : raw;
  return value.split(",").map((s) => s.trim()).filter(Boolean);
}

// The first role a user holds that requires 2FA, or null.
function roleRequiring2FA(user) {
  const required = rolesRequiring2FA();
  // A 'flag' job role resolves to '<slug>+values'; 2FA follows the slug.
  return rbac.rolesOf(user).find((r) => required.includes(r) || required.includes(r.replace(/\+values$/, ''))) || null;
}

const TWOFA_SETUP_PATHS = new Set([
  "/user/logout",
  "/user/profile",
  "/user/verify-pending",
  "/user/resend-verification",
]);

function isTwoFASetupPath(path) {
  return TWOFA_SETUP_PATHS.has(path) || path.startsWith("/user/account");
}

function isPublicPath(url) {
  const path = url.split("?")[0];
  if (path === "/") return true;
  if (PUBLIC_PATHS.has(path)) return true;
  return PUBLIC_PREFIXES.some((p) => path.startsWith(p));
}

// ── Populate req.user from session — blocks unauthenticated users ────
async function ensureAuthenticated(req, res, next) {
  // Always allow public paths through without a user
  if (isPublicPath(req.originalUrl)) {
    if (req.session?.user) {
      try {
        const user = await mdb.INTERNAL.user.findById(req.session.user.id);
        // An archived account is signed out, as a deleted one was.
        if (user && !user.archivedAt) req.user = user;
        else delete req.session.user;
      } catch (_) {
        /* swallow — public page still works */
      }
    }
    return next();
  }

  // Authenticated paths: must have a session
  if (!req.session || !req.session.user) {
    // Store the original URL for post-login redirect
    const returnTo = req.originalUrl;
    return res.redirect("/user/login?next=" + encodeURIComponent(returnTo));
  }

  try {
    const user = await mdb.INTERNAL.user.findById(req.session.user.id);
    // An archived account is signed out, as a deleted one was.
    if (user && !user.archivedAt) {
      req.user = user;
    } else {
      delete req.session.user;
      return res.redirect("/user/login");
    }
  } catch (err) {
    return next({
      statusCode: 500,
      name: "DatabaseError",
      message: "Failed to fetch user from database",
      stack: err.stack,
    });
  }

  // Block unverified users — only allow access to verification-related pages
  // Treat legacy users (field missing in DB → undefined before Mongoose default) as verified.
  // Only block users who explicitly have emailVerified === false AND have a verification token.
  const reqPath = req.originalUrl.split("?")[0];
  if (
    req.user.emailVerified === false &&
    req.user.emailVerificationToken != null &&
    !UNVERIFIED_PATHS.has(reqPath)
  ) {
    return res.redirect("/user/verify-pending");
  }

  // Per-role 2FA enforcement: privileged roles must enable TOTP before
  // accessing anything beyond their account page.
  // A passkey counts: it always asks for the device's own unlock, so it is
  // two factors on its own (services/passkeyService.js).
  const hasSecondFactor = req.user.totpEnabled || (Array.isArray(req.user.passkeys) && req.user.passkeys.length > 0);
  const twoFARole = hasSecondFactor ? null : roleRequiring2FA(req.user);
  if (twoFARole && !isTwoFASetupPath(reqPath)) {
    if (typeof req.flash === "function") {
      req.flash(
        "error",
        `Your role (${twoFARole}) requires two-factor authentication. Please enable it to continue.`,
      );
    }
    return res.redirect("/user/account");
  }

  next();
}

// ── Access labels for tooling ─────────────────────────────────────────
// Guards are anonymous closures, so nothing outside them can tell what a route
// requires. Each factory labels the middleware it returns with `__access`;
// scripts/generate-sitemap.mjs reads the label to list who can open each
// route. The label is description only — the closure still does the check.
function labelAccess(fn, access) {
  fn.__access = access;
  return fn;
}

// ── Block unless user has one of the required role(s) ────────────────
// A job role (roles[]) never matches the listed roles directly -- they name
// primary roles. It gets in only where its group grants reach:
//   - an explicit `grant` from the caller: { model, operation } for the
//     generic CRUD/list routes, or { department } for a department dashboard;
//   - otherwise the path's routeAccess entry -- but never past a guard that
//     names 'admin' alone. routeAccess matches by longest prefix, so '/bank'
//     would otherwise open the admin-only reversal routes beneath it. Moving
//     an admin-only route to a group is a deliberate, per-route change.
// Primary roles are checked exactly as before.
function ensureRoles(...roles) {
  return ensureRolesOrGrant(roles, null);
}

function jobRoleGranted(req, roles, grant) {
  const jobRoles = rbac.jobRolesOf(req.user);
  if (!jobRoles.length) return false;
  if (grant && grant.model && grant.operation) {
    return rbac.canAccess(jobRoles, grant.model, grant.operation).allowed;
  }
  if (grant && grant.department) {
    return rbac.canAccessDepartment(jobRoles, grant.department);
  }
  if (grant && grant.groups) {
    return grant.groups.some(({ group, level, project }) => rbac.hasGroup(req.user, group, level, { project: !!project }));
  }
  if (roles.length === 1 && roles[0] === "admin") return false;
  const matched = rbac.matchRoutePattern(req.path);
  return !!matched && rbac.canAccessRoute(jobRoles, matched);
}

function ensureRolesOrGrant(roles, grant) {
  return labelAccess((req, res, next) => {
    if (!req.user) {
      return next({
        statusCode: 401,
        name: "UnauthorizedError",
        message: "User not authenticated",
      });
    }

    // 1. Role match — allow
    if (roles.includes(req.user.role)) return next();

    // 1b. Job role whose groups grant this route or model operation
    if (jobRoleGranted(req, roles, grant)) return next();

    // 2. Custom route permission — check if this path is in user's custom grants
    const customRoutes = req.user.customPermissions?.routes || [];
    if (customRoutes.length > 0) {
      const matched = rbac.matchRoutePattern(req.path);
      if (matched && customRoutes.includes(matched)) return next();
    }

    // 2b. A department given to this person opens that department's
    // dashboard, as its navigation link already promises.
    if (grant && grant.department && rbac.canAccessDepartment([], grant.department, req.user.customPermissions || {})) return next();

    return next({
      statusCode: 403,
      name: "ForbiddenError",
      message: "You do not have permission to access this page.",
    });
  }, grant ? { roles, grant } : { roles });
}

// ── Group guard: a permission-group level, plus named legacy roles ────
// ensureGroup('siteOps', 'approve')                       admin + any job role with Site Ops approve
// ensureGroup('siteOps', 'edit', 'admin', 'accountant')   ...and accountant too
// ensureGroup([{ group: 'siteOps', level: 'edit' }, { group: 'payroll', level: 'view' }], null, 'admin')
//
// This is how a route guarded by legacy roles alone (often admin only) is
// opened to job roles: deliberately, one route at a time. The longest-prefix
// routeAccess fallback in ensureRoles never opens an admin-only guard.
function ensureGroup(groupOrGrants, level, ...roles) {
  const groups = Array.isArray(groupOrGrants)
    ? groupOrGrants
    : [{ group: groupOrGrants, level }];
  // Fail at startup, not at request time, on a typo.
  for (const g of groups) rbac.hasGroup(null, g.group, g.level);
  const legacy = roles.length ? [...roles] : ["admin"];
  if (!legacy.includes("admin")) legacy.push("admin");
  return ensureRolesOrGrant(legacy, { groups });
}

// ── Shortcut — defaults to 'admin'. 'public' = passthrough. ────────
function ensureRole(role = "admin") {
  if (role === "public") return labelAccess((req, res, next) => next(), { public: true });
  return ensureRoles(role);
}

// ── Allow any authenticated user (any role) ──────────────────────────
function ensureAnyRole() {
  return labelAccess((req, res, next) => {
    if (!req.user) {
      return next({
        statusCode: 401,
        name: "UnauthorizedError",
        message: "User not authenticated",
      });
    }
    next();
  }, { anyRole: true });
}

// ── RBAC-aware middleware: check role + model + operation ─────────────
// Usage: ensureModelAccess('invoice', 'r')
function ensureModelAccess(model, operation) {
  return labelAccess((req, res, next) => {
    if (!req.user) {
      return next({
        statusCode: 401,
        name: "UnauthorizedError",
        message: "User not authenticated",
      });
    }
    const customPerms = req.user.customPermissions || {};
    const { allowed, ownOnly, ownRole } = rbac.canAccess(
      rbac.rolesOf(req.user),
      model,
      operation,
      customPerms,
    );
    if (!allowed) {
      return next({
        statusCode: 403,
        name: "ForbiddenError",
        message: `Role "${req.user.role}" cannot ${operation} on ${model}`,
      });
    }
    // Stash for downstream controllers to enforce ownership
    req.rbac = { ownOnly, model, operation };
    if (ownRole) req.rbac.ownRole = ownRole;
    next();
  }, { model, operation });
}

// ── Ownership check middleware ────────────────────────────────────────
// Attaches a Mongoose query filter to req.ownershipFilter for use in
// controllers.  Admin always gets an empty filter (sees everything).
function ensureOwnership(model) {
  return (req, res, next) => {
    if (!req.user) {
      return next({
        statusCode: 401,
        name: "UnauthorizedError",
        message: "User not authenticated",
      });
    }

    // Admin bypasses ownership
    if (req.user.role === "admin") {
      req.ownershipFilter = {};
      return next();
    }

    // Check if RBAC says this is own-only
    const ownOnly = req.rbac?.ownOnly ?? true;
    if (!ownOnly) {
      req.ownershipFilter = {};
      return next();
    }

    const ownerCfg = rbac.getOwnershipConfig(req.rbac?.ownRole || req.user.role, model);
    if (!ownerCfg) {
      return next({
        statusCode: 403,
        name: "ForbiddenError",
        message: `No ownership mapping for role "${req.user.role}" on model "${model}"`,
      });
    }

    const userEntityId = req.user[ownerCfg.userField];
    if (!userEntityId) {
      return next({
        statusCode: 403,
        name: "ForbiddenError",
        message: `User has no linked ${ownerCfg.userField}`,
      });
    }

    req.ownershipFilter = { [ownerCfg.modelField]: userEntityId };
    next();
  };
}

// ── Global route-access guard (uses routeAccess config + customPerms) ─
function ensureRouteAccess(req, res, next) {
  // Only applies to authenticated users (ensureAuthenticated runs first)
  if (!req.user) return next();

  const matched = rbac.matchRoutePattern(req.path);
  // No pattern in config → not a controlled route, let per-route guards decide
  if (!matched) return next();

  const customPerms = req.user.customPermissions || {};
  if (rbac.canAccessRoute(rbac.rolesOf(req.user), matched, customPerms)) return next();

  return next({
    statusCode: 403,
    name: "ForbiddenError",
    message: "You do not have permission to access this page.",
  });
}

// ── Department access middleware ──────────────────────────────────────
function ensureDepartment(department) {
  return labelAccess((req, res, next) => {
    if (!req.user) {
      return next({
        statusCode: 401,
        name: "UnauthorizedError",
        message: "User not authenticated",
      });
    }
    const customPerms = req.user.customPermissions || {};
    if (!rbac.canAccessDepartment(rbac.rolesOf(req.user), department, customPerms)) {
      return next({
        statusCode: 403,
        name: "ForbiddenError",
        message: `Role "${req.user.role}" cannot access department "${department}"`,
      });
    }
    next();
  }, { department });
}

export default {
  ensureAuthenticated,
  ensureRouteAccess,
  rolesRequiring2FA,
  roleRequiring2FA,
  ensureRolesOrGrant,
  ensureGroup,
  ensureRoles,
  ensureRole,
  ensureAnyRole,
  ensureModelAccess,
  ensureOwnership,
  ensureDepartment,
};

export { ensureAuthenticated, ensureRouteAccess, rolesRequiring2FA, roleRequiring2FA, ensureRolesOrGrant, ensureGroup, ensureRoles, ensureRole, ensureAnyRole, ensureModelAccess, ensureOwnership, ensureDepartment };

// Exposed for tests only — a blanket "/resources/" entry here silently disables the
// auth guard on the static mount, so it is worth asserting against.
export const PUBLIC_PREFIXES_FOR_TEST = PUBLIC_PREFIXES;
export const PUBLIC_PATHS_FOR_TEST = PUBLIC_PATHS;

// Exposed for scripts/generate-sitemap.mjs, so the sitemap marks public routes
// with the same rule ensureAuthenticated applies rather than a copy of it.
export { isPublicPath };
