import rateLimit from 'express-rate-limit';
import { getClientIp } from './ipService.js';
import logger from './loggerService.js';
import RateLimitMongoStore from './rateLimitMongoStore.js';
const { sanitize } = logger;

// A browser gets the app's error page (it used to get a bare line of text with
// no way back); a script gets JSON. Both keep the Retry-After header.
export function sendLimited(req, res, next, options) {
  const accept = req.headers?.accept || "";
  if (req.xhr || (accept.includes("application/json") && !accept.includes("text/html"))) {
    return res.status(options.statusCode).json({ ok: false, error: "rate_limited", message: options.message });
  }
  return next({
    statusCode: options.statusCode,
    name: "Too many requests",
    message: "There have been a lot of requests from your network in a short time. Wait a few minutes, then try again.",
  });
}

// Mongo-backed buckets: counters survive container restarts and are shared
// across replicas (the default MemoryStore is per-process). Fails open while
// MongoDB is unavailable.
const rateLimiterService = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutes
  max: 1500, // limit each IP to 1500 requests per windowMs
  message: "Too many requests from this IP, please try again later.",
  standardHeaders: true,
  legacyHeaders: false,
  store: new RateLimitMongoStore({ prefix: "rl:" }),
  keyGenerator: (req) => getClientIp(req),
  handler: (req, res, next, options) => {
    const ip = getClientIp(req);
    logger.warn(`[rateLimiter] Rate limit exceeded ip=${sanitize(ip)} path=${sanitize(req.path)}`);
    sendLimited(req, res, next, options);
  },
});

// Tighter per-IP limiter for the registration endpoint.
// 10 attempts per 15 minutes per IP is more than enough for legitimate use
// and significantly slows enumeration / account-farming attacks.
const registerRateLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 10,
  message: "Too many registration attempts from this IP, please try again later.",
  standardHeaders: true,
  legacyHeaders: false,
  store: new RateLimitMongoStore({ prefix: "rl-reg:" }),
  keyGenerator: (req) => getClientIp(req),
  handler: (req, res, next, options) => {
    const ip = getClientIp(req);
    logger.warn(`[rateLimiter] Registration rate limit exceeded ip=${sanitize(ip)}`);
    res.status(options.statusCode).send(options.message);
  },
  skipSuccessfulRequests: true,
});

export default rateLimiterService;
export { registerRateLimiter };
