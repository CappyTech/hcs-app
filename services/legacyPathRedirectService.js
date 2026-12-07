// Old page addresses that moved, sent on to where they are now, so links in
// emails, tasks, bookmarks and history keep working.
//
//   /contract/…, /contracts…, /overview/contract  →  /site/…, /sites…, /overview/site
//   (the site record was called a contract before 6.171.0)
//
// GET and HEAD get a 301; anything else a 308, which keeps the method and body.

/** Where an old path lives now, or null when it hasn't moved. Pure. */
export function movedPath(url) {
  // Any case (Express routes ignore it, so /Contracts was a 404 while /Sites
  // worked); the overview is /overview/site, so /overview/contracts goes there.
  const m = String(url || '').match(/^\/(overview\/)?contract(s?)(\/[^?]*)?(\?.*)?$/i);
  if (!m) return null;
  const overview = m[1] ? 'overview/' : '';
  return `/${overview}site${overview ? '' : m[2].toLowerCase()}${m[3] || ''}${m[4] || ''}`;
}

export default function legacyPathRedirect(req, res, next) {
  const to = movedPath(req.originalUrl || req.url);
  if (!to) return next();
  return res.redirect(req.method === 'GET' || req.method === 'HEAD' ? 301 : 308, to);
}
