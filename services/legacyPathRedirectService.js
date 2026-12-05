// Old page addresses that moved, sent on to where they are now, so links in
// emails, tasks, bookmarks and history keep working.
//
//   /contract/…, /contracts…, /overview/contract  →  /site/…, /sites…, /overview/site
//   (the site record was called a contract before 6.171.0)
//
// GET and HEAD get a 301; anything else a 308, which keeps the method and body.

/** Where an old path lives now, or null when it hasn't moved. Pure. */
export function movedPath(url) {
  const m = String(url || '').match(/^\/(overview\/)?contract(s?)(\/[^?]*)?(\?.*)?$/);
  if (!m) return null;
  return `/${m[1] || ''}site${m[2]}${m[3] || ''}${m[4] || ''}`;
}

export default function legacyPathRedirect(req, res, next) {
  const to = movedPath(req.originalUrl || req.url);
  if (!to) return next();
  return res.redirect(req.method === 'GET' || req.method === 'HEAD' ? 301 : 308, to);
}
