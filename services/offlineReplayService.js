/**
 * Offline capture, server side (RAMS PR 13).
 *
 * On site the signal drops. When a form on one of the site pages can't be
 * sent, the service worker (public/service-worker.js) keeps it on the phone,
 * and offline-outbox.js sends it again later from any page of the app, with
 * the header `X-Offline-Replay: 1` and an id of its own (`X-Offline-Id`).
 *
 * A replayed post runs through the normal route, guards and all. This
 * middleware only changes the answer: instead of a redirect with a flash
 * message for a page that isn't there, it answers JSON the outbox can act on.
 *
 *   { ok: true,  message, redirect }   saved (message: the success flash)
 *   { ok: false, message, redirect }   the route refused it (the error flash): 422
 *   { ok: false, signIn: true }        not signed in: kept until they are: 401
 *
 * The same id sent twice (an answer lost to the signal) runs once: the
 * session remembers the last REMEMBER ids it saw.
 *
 * Mounted after the flash middleware and before authentication, so a
 * replay from a signed-out phone gets { signIn: true }, not the login page.
 */

export const REPLAY_HEADER = 'x-offline-replay';
export const ID_HEADER = 'x-offline-id';
const REMEMBER = 100;
const ID = /^[A-Za-z0-9_-]{8,64}$/;

// Ids being run right now, or run lately, in this process: the session list
// alone let the same id sent twice at once (two tabs, or a retry while the
// first was still saving) run twice, since neither had finished to record it,
// and parallel session saves overwrite each other. Key: session + id.
const CLAIMS = new Map();
const CLAIM_MAX = 5000;
const CLAIM_TTL = 24 * 60 * 60 * 1000;

function claim(key, now = Date.now()) {
  const had = CLAIMS.get(key);
  if (had && now - had.at < CLAIM_TTL) return had.state;
  CLAIMS.set(key, { state: 'running', at: now });
  if (CLAIMS.size > CLAIM_MAX) CLAIMS.delete(CLAIMS.keys().next().value);
  return null;
}

/** For the tests. */
export const _claims = CLAIMS;

/** Whether this request is an outbox replay. */
export const isReplay = (req) => req.method === 'POST' && req.get?.(REPLAY_HEADER) === '1';

export function replayMiddleware(req, res, next) {
  if (!isReplay(req)) return next();
  const id = String(req.get(ID_HEADER) || '');
  if (!ID.test(id)) return res.status(400).json({ ok: false, message: 'This saved form has no id. Do it again.' });

  const seen = req.session ? (req.session.offlineReplayIds ||= []) : [];
  if (seen.includes(id)) return res.json({ ok: true, duplicate: true, message: 'Sent already.' });
  const key = `${req.sessionID || ''}:${id}`;
  const state = claim(key);
  if (state === 'done') return res.json({ ok: true, duplicate: true, message: 'Sent already.' });
  // 5xx: the outbox keeps it and tries again, by when the first has finished.
  if (state === 'running') return res.status(503).json({ ok: false, message: 'Still being sent.' });
  // Saved: remembered. Refused or failed: free to be sent again.
  res.on?.('finish', () => {
    const done = res.statusCode < 400;
    if (done) CLAIMS.set(key, { state: 'done', at: Date.now() });
    else CLAIMS.delete(key);
  });
  res.on?.('close', () => { if (CLAIMS.get(key)?.state === 'running') CLAIMS.delete(key); });

  const said = { success: [], error: [] };
  const flash = req.flash;
  // Record messages for the JSON answer instead of leaving them for a next page.
  req.flash = (type, message) => {
    if (typeof message === 'undefined') return flash ? flash(type) : [];
    (said[type] ||= []).push(String(message));
    return undefined;
  };

  res.redirect = function redirect(a, b) {
    const url = String(typeof a === 'number' ? b : a);
    if (url.startsWith('/user/login')) return res.status(401).json({ ok: false, signIn: true, message: 'Sign in to send it.' });
    const ok = !said.error.length;
    if (ok && req.session) {
      seen.push(id);
      if (seen.length > REMEMBER) seen.splice(0, seen.length - REMEMBER);
    }
    return res.status(ok ? 200 : 422).json({ ok, message: (ok ? said.success[0] : said.error[0]) || '', redirect: url });
  };

  // A page rendered as the answer (a confirmation page): fine when it's 2xx.
  const render = res.render.bind(res);
  res.render = function renderAnswer(view, locals, cb) {
    if (res.statusCode < 400 && req.session) {
      seen.push(id);
      if (seen.length > REMEMBER) seen.splice(0, seen.length - REMEMBER);
    }
    return render(view, locals, cb);
  };
  return next();
}

export default { replayMiddleware, isReplay, REPLAY_HEADER, ID_HEADER };
