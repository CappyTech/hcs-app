import logger from './loggerService.js';
const { sanitize } = logger;
import path from 'path';
import __maintenanceService from './maintenanceService.js';

function truncate(value, max = 180) {
  const text = String(value || "");
  if (text.length <= max) return text;
  return `${text.slice(0, max)}...`;
}

function getSafeRequestMeta(req) {
  const headers = req?.headers || {};
  return {
    method: req?.method || "-",
    url: req?.originalUrl || req?.url || "-",
    ip: req?.ip || req?.socket?.remoteAddress || "-",
    userAgent: truncate(headers["user-agent"] || "-"),
    host: headers.host || "-",
    xForwardedProto: headers["x-forwarded-proto"] || "-",
    xForwardedHost: headers["x-forwarded-host"] || "-",
    contentType: headers["content-type"] || "-",
    contentLength: headers["content-length"] || "-",
    origin: headers.origin || "-",
    referer: headers.referer || headers.referrer || "-",
  };
}

/**
 * What the person sees, kept apart from what is logged. Parser errors and
 * crashes used to reach the page as "400 - SyntaxError: Expected property
 * name…", "413 - PayloadTooLargeError" or "500 - TypeError: Cannot read
 * properties of undefined": meaningless to a person, and internals besides.
 * An error raised on purpose (it carries a statusCode) keeps its own words.
 */
export function describeForPerson(error, statusCode) {
  const type = error?.type || "";
  if (statusCode === 413 || type === "entity.too.large" || error?.code === "LIMIT_FILE_SIZE") {
    return {
      statusCode: 413,
      title: "413 - Too large to send",
      message: "That was too large to send. Make it smaller (for a file, choose a smaller one) and try again.",
    };
  }
  if (type === "entity.parse.failed" || type === "charset.unsupported" || type === "encoding.unsupported") {
    return {
      statusCode: 400,
      title: "400 - Couldn't read that",
      message: "What was sent couldn't be read. Reload the page and try again.",
    };
  }
  if (statusCode >= 500 && !error?.statusCode && !error?.status) {
    return {
      statusCode,
      title: "500 - Something went wrong",
      message: "Something went wrong on our side and it has been logged. Please try again. If it keeps happening, tell your administrator.",
    };
  }
  return null;
}

const escapeHtml = (v) => String(v ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));

/**
 * The page sent when the normal error page can't be drawn: an error raised
 * before the layout's values exist (a post the body parser refuses) failed in
 * the footer and fell back to a bare line of text with no way back. This page
 * needs nothing but the public stylesheet.
 */
export function standaloneErrorPage(title, message, req) {
  let back = "/";
  const ref = req?.headers?.referer;
  if (ref) {
    try {
      const u = new URL(ref);
      if (u.host === req.headers.host) back = u.pathname + u.search;
    } catch (_) { /* not a URL */ }
  }
  return `<!DOCTYPE html>
<html lang="en" class="dark">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<link rel="stylesheet" href="/resources/css/tailwind.css">
</head>
<body class="min-h-screen bg-gray-50 dark:bg-gray-900 flex items-center justify-center px-4">
<main class="max-w-md w-full text-center bg-white dark:bg-gray-800 shadow-lg rounded-2xl p-8">
<h1 class="text-2xl font-bold text-gray-900 dark:text-gray-100">${escapeHtml(title)}</h1>
<p class="mt-3 text-gray-600 dark:text-gray-300">${escapeHtml(message)}</p>
<p class="mt-6"><a href="${escapeHtml(back)}" class="inline-flex items-center px-5 py-2.5 text-sm font-medium rounded-lg text-white bg-green-600 hover:bg-green-700">Go back</a></p>
</main>
</body>
</html>`;
}

const errorHandlerService = (error, req, res, next) => {
  // Map transient infra errors (e.g., during Docker recreate) to 503 Service Unavailable
  const isTransientInfraError = (err) => {
    if (!err) return false;
    const code = err.code || "";
    const name = err.name || "";
    const msg = (err.message || "").toLowerCase();
    return (
      code === "ECONNREFUSED" ||
      code === "ECONNRESET" ||
      code === "ETIMEDOUT" ||
      name === "MongoNetworkError" ||
      name === "MongoServerSelectionError" ||
      msg.includes("pool is closed") ||
      msg.includes("failed to connect") ||
      msg.includes("connection timed out") ||
      msg.includes("socket hang up")
    );
  };

  // Determine the status code, title, and message
  const statusCode = isTransientInfraError(error)
    ? 503
    : error.statusCode || 500;
  const title = `${statusCode} - ${error.name || "Error"}`;
  const message = isTransientInfraError(error)
    ? "Service is temporarily unavailable while the system restarts. Please retry in a few seconds."
    : error.message || "Something went wrong.";
  const stack = error.stack;

  // Log the error details — 404s are external noise, not application errors
  const logFn = statusCode === 404 ? logger.warn.bind(logger) : logger.error.bind(logger);
  logFn(`[errorHandler] Error Details:
        Status: ${statusCode}
        Title: ${title}
        Message: ${message}
        Stack: ${stack ? stack.split("\n")[0] : "No stack trace"} 
        URL: ${sanitize(req.originalUrl)}
        Method: ${sanitize(req.method)}`);

  logger.info(
    `[errorHandler] Request Context: ${JSON.stringify(getSafeRequestMeta(req))}`,
  );

  // Render the error page
  const forPerson = describeForPerson(error, statusCode);
  const shownStatus = forPerson?.statusCode || statusCode;
  const shownTitle = forPerson?.title || title;
  const shownMessage = forPerson?.message || message;
  res.status(shownStatus);
  try {
    // ✅ Patch locals if missing
    res.locals.isAuthenticated ??= false;
    res.locals.isAdmin ??= false;
    res.locals.firstName ??= null;
    res.locals.successMessage ??= null;
    res.locals.errorMessage ??= null;
    res.locals.flash ??= {};
    res.locals.session ??= req.session || {};
    if (statusCode === 503) {
      // Render the maintenance page in place — preserves the requested URL
      // (auto-refresh recovers the user) and returns a true 503 with Retry-After
      return __maintenanceService.renderUnavailable(req, res, "unavailable");
    }
    // With a callback, a template error stays here. Without one Express hands
    // it to next(err), which is the pre-DB fallback handler in app.js: a 403
    // whose page failed to render showed as "The application is starting".
    res.render(path.join("tailwindcss", "error"), {
      title: shownTitle,
      error: {
        title: shownTitle,
        message: shownMessage,
        stack,
      },
    }, (renderErr, html) => {
      if (!renderErr) return res.send(html);
      logger.error("Error rendering error page: " + renderErr.message);
      res.type("html").send(standaloneErrorPage(shownTitle, shownMessage, req));
    });
  } catch (renderError) {
    // Fallback if res.render fails
    logger.error("Error rendering error page: " + renderError.message);
    res.type("html").send(standaloneErrorPage(shownTitle, shownMessage, req));
  }
};

export default errorHandlerService;
