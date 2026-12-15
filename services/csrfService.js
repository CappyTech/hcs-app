import crypto from 'crypto';
import logger from './loggerService.js';
import { allCsrfCookieNames } from './cookieNameService.js';
import { flashNextPage } from './flashService.js';
const { sanitize } = logger;

// Lightweight CSRF middleware (strict mode by default).
// Generates a per-session token and validates non-idempotent methods.
// Accepts token in body._csrf / body.csrfToken / X-CSRF-Token / X-XSRF-Token header.
// Validation compares against the SESSION token only (timing-safe); the cookie is
// a read-only convenience copy for JS clients that echo it back in a header.
// STRICT_MODE=false downgrades rejection to a logged warning (transitional mode
// for updating legacy forms).
//
// For multipart/form-data routes (file uploads using multer), the request body is not
// parsed at the point this global middleware runs. Those routes must use csrfService.validate
// as a per-route middleware AFTER their multer middleware so the token can be read from
// the parsed body.

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

// No CSRF cookie is set. The token lives in the session and is published to the
// page as `<meta name="csrf-token">`; the cookie that used to mirror it was read
// by nothing and validated against nothing. These are the names it may still
// have in a browser from an earlier release, cleared on the next request.
const LEGACY_CSRF_COOKIE_NAMES = allCsrfCookieNames();

// Optional comma separated path prefixes to exempt (e.g. "/user/login,/user/register")
// Built-in exemptions cover machine-to-machine API endpoints that authenticate via
// their own headers (e.g. X-Sync-Api-Key) and never carry a browser CSRF token.
const BUILTIN_EXEMPT = ["/api/sso/token", "/api/paperless/webhook"];
const EXEMPT = BUILTIN_EXEMPT.concat(
  (process.env.CSRF_EXEMPT_PATHS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean),
);

// Exempt entries match the exact path or a path-segment prefix
// ("/api/sso/token" matches "/api/sso/token" and "/api/sso/token/x",
// but NOT "/api/sso/tokenx").
function isExemptPath(reqPath) {
  return EXEMPT.some((p) => reqPath === p || reqPath.startsWith(p + "/"));
}

// Routes that read a multipart body with multer and then run csrfService.validate.
// Only these defer the check. tests/csrfService.test.js counts the uses of
// csrfService.validate, so a new upload route fails the tests until it is listed here.
export const MULTIPART_ROUTES = [
  /^\/accident-report\/quick$/,
  /^\/bank\/statements\/upload$/,
  /^\/upload-cards$/,
  /^\/[^/]+\/upload\/[^/]+$/,
  /^\/inspect\/[^/]+$/,
  /^\/website\/media$/,
  /^\/website\/media\/[^/]+\/replace$/,
  /^\/admin\/branding\/icon$/,
  /^\/company-docs\/letterhead$/,
  /^\/weekly-sheet\/import$/,
  /^\/job-register\/import$/,
  /^\/job-register\/[^/]+\/files\/upload$/,
];

// Pages reached by a one-time link (no sign-in): a refusal sends them back to the link.
const PUBLIC_LINK_PAGES = ["/sign-rams", "/upload-cards"];

export const isMultipartRoute = (reqPath) => MULTIPART_ROUTES.some((re) => re.test(reqPath || ""));

// The media type itself, not a substring: `x="multipart/form-data"` in a
// parameter of a urlencoded request must not count.
export function isMultipart(req) {
  const type = String(req.headers?.["content-type"] || "").split(";")[0].trim().toLowerCase();
  return type === "multipart/form-data";
}

function tokensMatch(supplied, expected) {
  if (typeof supplied !== "string" || typeof expected !== "string") return false;
  if (!supplied || !expected) return false;
  // Hash both sides so timingSafeEqual gets equal-length buffers.
  const ha = crypto.createHash("sha256").update(supplied).digest();
  const hb = crypto.createHash("sha256").update(expected).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function csrfService(req, res, next) {
  try {
    if (!req.session) return next();
    let createdToken = false;
    if (!req.session.csrfToken) {
      req.session.csrfToken = crypto.randomBytes(24).toString("hex");
      createdToken = true;
    }
    // The session token is the single source of truth.
    res.locals.csrfToken = req.session.csrfToken;

    // No cookie is set. There used to be one mirroring the session token, "a
    // read-only convenience copy for JS clients that echo it back in
    // X-CSRF-Token" — but nothing reads it: every fetch in this app takes the
    // token from the server-rendered `<meta name="csrf-token">` tag, and no
    // other service in the estate reads it either. It was never accepted during
    // validation, so it carried no authority and removing it changes no
    // behaviour. What it did do was hand any XSS the token directly.
    //
    // Clear the copy a returning browser may still hold. It is a session cookie
    // so it would go on its own when the browser closes, but a stale token
    // sitting in a jar invites someone to start trusting it again.
    if (req.cookies) {
      for (const name of LEGACY_CSRF_COOKIE_NAMES) {
        if (req.cookies[name] === undefined) continue;
        try {
          res.clearCookie(name, { path: "/", secure: !!req.secure, sameSite: "lax" });
        } catch (_) {}
      }
    }
    // Ensure the session cookie is set on first interaction
    if (createdToken) {
      try {
        // Non-blocking save; cookie will be sent with response
        req.session.save(() => {});
      } catch (_) {}
    }

    if (SAFE_METHODS.has(req.method)) return next();

    // Exempt explicit paths to unblock machine-to-machine flows
    if (isExemptPath(req.path)) {
      logger.warn(
        `CSRF exempt path allowed method=${sanitize(req.method)} path=${sanitize(req.originalUrl)}`,
      );
      return next();
    }

    // Multipart requests: the body hasn't been parsed yet at this point (multer runs later
    // in the route handler). Validation is deferred to csrfService.validate, placed after
    // multer — but only on the upload routes that do that. Anywhere else a multipart POST
    // would reach its handler unchecked, so it is checked here (a header token still works).
    if (isMultipart(req) && isMultipartRoute(req.path)) {
      return next();
    }

    return validateToken(req, res, next);
  } catch (err) {
    logger.error("CSRF middleware error: " + err.message);
    next();
  }
};

// Per-route CSRF validation for use after multer (or any middleware that parses multipart
// body). Add this as a middleware in route arrays after your upload middleware:
//   router.post('/upload', upload.single('file'), csrfService.validate, handler)
export const validate = function validateCsrf(req, res, next) {
  if (SAFE_METHODS.has(req.method)) return next();
  try {
    return validateToken(req, res, next);
  } catch (err) {
    logger.error("CSRF validate middleware error: " + err.message);
    next();
  }
};

// The page a refused form came from (same site only), or home.
function backPath(req) {
  const ref = req.headers?.referer;
  if (!ref) return "/";
  try {
    const u = new URL(ref);
    if (u.host !== req.headers.host || !u.pathname.startsWith("/")) return "/";
    return u.pathname + u.search;
  } catch (_) {
    return "/";
  }
}

/**
 * A refused token almost always means the page had been open too long: the
 * session ended (12-hour lifetime, signed out in another tab) or was replaced.
 * The person used to get a blank page reading "Forbidden (CSRF)" with no way
 * back. A browser is sent back with a message instead (to sign in again when
 * the session is gone); a script gets JSON. Nothing is saved either way.
 * This runs before the flash middleware, so the message goes through
 * flashService's flashNextPage.
 */
function rejectCsrf(req, res) {
  try {
    return explainCsrfRefusal(req, res);
  } catch (err) {
    // Never fall through to next(): the request stays refused.
    logger.error("CSRF refusal page failed: " + err.message);
    return res.status(403).send("Forbidden (CSRF)");
  }
}

function explainCsrfRefusal(req, res) {
  const message = "This page had been open too long, so what you sent wasn't saved.";
  const accept = req.headers.accept || "";
  const wantsJson = req.xhr || (accept.includes("application/json") && !accept.includes("text/html"));
  res.status(403);
  if (wantsJson || (req.path || "").startsWith("/api/")) {
    return res.json({ ok: false, error: "csrf", message: `${message} Reload the page and try again.` });
  }
  const signedIn = !!(req.session && req.session.passport && req.session.passport.user) || !!(req.session && req.session.user);
  const back = backPath(req);
  const flash = (text) => {
    try {
      flashNextPage(res, "error", text);
    } catch (_) { /* headers already sent */ }
  };
  // The one-time link pages: the person has no account, so not the login page.
  // Back to the same link (its token is in the form) to try again.
  const linkToken = String(req.body?.t || req.query?.t || "");
  if (PUBLIC_LINK_PAGES.includes(req.path) && /^[A-Za-z0-9_-]{32}$/.test(linkToken)) {
    flash(`${message} Please try again.`);
    return res.redirect(303, `${req.path}?t=${linkToken}`);
  }
  if (!signedIn) {
    flash(`${message} You were signed out. Sign in and try again.`);
    const next = back.startsWith("/user/login") ? "" : `?next=${encodeURIComponent(back)}`;
    return res.redirect(303, `/user/login${next}`);
  }
  flash(`${message} Please try again.`);
  return res.redirect(303, back);
}

function validateToken(req, res, next) {
    // Token may arrive in the body or a header. The query string is NOT
    // accepted: tokens in URLs leak via logs and Referer headers.
    const supplied =
      (req.body && (req.body._csrf || req.body.csrfToken)) ||
      req.headers["x-csrf-token"] ||
      req.headers["x-xsrf-token"];

    const expected = req.session && req.session.csrfToken;
    if (tokensMatch(supplied, expected)) return next();

    const strict = process.env.STRICT_MODE !== "false";
    const ob = (v) =>
      v ? `${v.slice(0, 8)}...${v.slice(-6)}(len=${v.length})` : "null";
    if (strict) {
      logger.warn(
        `CSRF blocked: ${sanitize(req.method)} ${sanitize(req.originalUrl)} supplied=${ob(supplied)} expected=${ob(expected || "none")} hasSession=${!!(req.sessionID)}`,
      );
      return rejectCsrf(req, res);
    } else {
      logger.warn(
        `CSRF missing/mismatch (allowed transitional) for ${sanitize(req.method)} ${sanitize(req.originalUrl)} supplied=${ob(supplied)} expected=${ob(expected || "none")}`,
      );
      return next();
    }
}

// CJS attached validate as a property of the middleware; keep that shape for
// consumers that use csrfService.validate off the default export.
csrfService.validate = validate;

export default csrfService;
