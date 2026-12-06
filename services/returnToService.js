/**
 * Where to send someone after a POST from a page that several pages share.
 *
 * `res.redirect('back')` follows the Referer header, but the app sends
 * `Referrer-Policy: no-referrer` (securityService), so browsers never send one
 * and 'back' always meant the home page. Instead the form says where it came
 * from: partials/_returnTo.ejs adds a hidden `returnTo` with the page's own
 * path (res.locals.currentUrl), and the handler redirects there.
 *
 * Only a same-site path is followed: it must start with one "/" (not "//" or
 * "/\", which browsers treat as another host), with no control characters.
 * Anything else falls back to the handler's own page.
 */

const MAX = 1000;

/** A safe same-site path, or ''. Pure. */
export function safeReturnPath(value) {
  if (typeof value !== 'string') return '';
  const v = value.trim();
  if (!v || v.length > MAX) return '';
  if (!v.startsWith('/') || v.startsWith('//') || v.startsWith('/\\')) return '';
  // Control characters (tabs and newlines are stripped by browsers, so "/\t/evil" would become "//evil").
  if (/[\u0000-\u001f\u007f]/.test(v)) return '';
  return v;
}

/** The form's returnTo when safe, else `fallback`. */
export function returnTo(req, fallback = '/') {
  return safeReturnPath(req?.body?.returnTo) || fallback;
}

export default { safeReturnPath, returnTo };
