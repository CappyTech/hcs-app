/**
 * Service worker for hcs-app.
 *
 * Served from the site root so its scope is "/". Registering it from /resources/js/
 * (as this app did previously) scopes it to /resources/js/, where it can never
 * intercept a real page.
 *
 * Caching policy, and why it is deliberately narrow:
 *
 *   - Static assets (CSS, JS, vendored libraries, images) are cached. They are
 *     identical for every user and safe to keep. Code (CSS, JS, vendored
 *     libraries) is network-first, so the first page load after a deploy runs the
 *     new code; the cached copy is only for when the network is down. The server
 *     answers max-age=0 with an ETag, so an unchanged file costs a 304. Images
 *     are served from the cache and refreshed in the background.
 *   - Page HTML is NEVER cached. This is an ERP holding payroll, HR and CIS data,
 *     and site devices are shared. Caching rendered pages would let the next person
 *     to pick up the tablet page back through the previous user's data offline,
 *     after logout. Navigations are network-only with a static offline fallback.
 *   - API/JSON responses are never cached, for the same reason plus staleness.
 *
 *   - Offline capture (RAMS PR 13): a form on one of the site pages (OUTBOX_ROUTES)
 *     that can't reach the server is kept on the phone, in IndexedDB, and the
 *     person sees a "saved on this phone" page instead of the offline page.
 *     offline-outbox.js sends it later from any page, only for the person who
 *     filled it in. Only what that person typed is kept, never a page.
 *
 * The previous implementation was cache-first across *every* request with no
 * versioning and no cleanup, which would have pinned staff to a permanently stale
 * dashboard with no way to clear it.
 */

// Bump when the precache list or caching rules change; the activate handler deletes
// every cache that does not match.
// v5: re-precache /offline.html with its own CSP (v4 copies carry the app-wide
// nonce CSP, which blocks the page's <style>).
// v6: offline capture of the site forms.
const VERSION = 'v6';
const STATIC_CACHE = `hcs-static-${VERSION}`;
const OFFLINE_URL = '/offline.html';
// The offline page embeds this logo. It must be precached alongside the page: it is
// otherwise only cached opportunistically, and the layout references it just as an
// apple-touch-icon, which most browsers never request — so an offline device could
// render the fallback page with a broken image.
const OFFLINE_LOGO = '/brand/icon-192.png';

// Kept minimal on purpose: anything listed here that 404s aborts the whole install.
const PRECACHE = [OFFLINE_URL, OFFLINE_LOGO];

// Prefixes whose responses are safe to cache (same for all users, no personal data).
const STATIC_PREFIXES = [
  '/resources/css/',
  '/resources/js/',
  '/resources/vendor/',
  '/resources/images/',
  '/brand/',
];

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches.open(STATIC_CACHE)
      .then((cache) => cache.addAll(PRECACHE))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(
        keys.filter((key) => key !== STATIC_CACHE).map((key) => caches.delete(key)),
      ))
      .then(() => self.clients.claim()),
  );
});

// Code changes with every deploy, so it's fetched first and the cache is the fallback
const CODE_PREFIXES = [
  '/resources/css/',
  '/resources/js/',
  '/resources/vendor/',
];

function isStaticAsset(url) {
  return STATIC_PREFIXES.some((prefix) => url.pathname.startsWith(prefix));
}

function isCode(url) {
  return CODE_PREFIXES.some((prefix) => url.pathname.startsWith(prefix));
}

// Only persist a direct, successful, same-origin hit. `redirected` is the
// important one: an asset behind authentication redirects to the login page,
// which answers 200 with HTML — caching that would pin the login page under
// a .js or .css URL and break the app for the rest of the cache's life.
function keep(cache, request, response) {
  if (response && response.ok && !response.redirected && response.type === 'basic') {
    cache.put(request, response.clone());
  }
  return response;
}

// ── Offline capture ──────────────────────────────────────────────────
// The site forms that may be kept on the phone when there's no signal, and
// what to call each in the outbox. Keep in step with offline-outbox.js.
const OUTBOX_ROUTES = [
  { pattern: /^\/site-day\/brief$/, label: 'RAMS briefing' },
  { pattern: /^\/inspect\/items$/, label: 'Item to inspect' },
  { pattern: /^\/inspect\/[0-9a-f-]{36}$/, label: 'Inspection' },
  { pattern: /^\/attendance\/[0-9a-f-]{36}\/sign-in$/, label: 'Site sign-in' },
  { pattern: /^\/my-rams\/[0-9a-f-]{36}$/, label: 'RAMS sign-off' },
  { pattern: /^\/sign-rams$/, label: 'RAMS sign-off' },
  { pattern: /^\/accident-report$/, label: 'Accident report' },
  { pattern: /^\/accident-report\/quick$/, label: 'Quick report' },
  { pattern: /^\/toolbox-talks\/give$/, label: 'Toolbox talk' },
];
const OUTBOX_DB = 'hcs-outbox';
const OUTBOX_STORE = 'items';

function outboxRoute(url) {
  return OUTBOX_ROUTES.find((r) => r.pattern.test(url.pathname)) || null;
}

function openOutbox() {
  return new Promise((resolve, reject) => {
    const req = indexedDB.open(OUTBOX_DB, 1);
    req.onupgradeneeded = () => req.result.createObjectStore(OUTBOX_STORE, { keyPath: 'id' });
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });
}

async function keepForm(request, label, user) {
  const form = await request.formData();
  // offline-outbox.js stamps each site form with whose it is; the page's
  // last message is the fallback (this worker may have been restarted since).
  const owner = form.has('_outboxUser') ? String(form.get('_outboxUser')) : user;
  const fields = [];
  for (const [name, value] of form.entries()) {
    // A file input left empty still sends an empty file: not worth keeping.
    if (name === '_outboxUser' || (typeof value !== 'string' && !value.size)) continue;
    fields.push(typeof value === 'string' ? [name, value] : [name, { file: value, name: value.name, type: value.type }]);
  }
  const item = {
    id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
    url: new URL(request.url).pathname,
    label,
    user: owner || '',
    fields,
    multipart: (request.headers.get('content-type') || '').startsWith('multipart/'),
    createdAt: new Date().toISOString(),
    status: 'waiting',
  };
  const db = await openOutbox();
  await new Promise((resolve, reject) => {
    const tx = db.transaction(OUTBOX_STORE, 'readwrite');
    tx.objectStore(OUTBOX_STORE).put(item);
    tx.oncomplete = resolve;
    tx.onerror = () => reject(tx.error);
  });
  db.close();
  return item;
}

// Who is signed in on each open page, as the page says (offline-outbox.js):
// a kept form belongs to whoever filled it in.
const pageUsers = new Map();
self.addEventListener('message', (event) => {
  if (event.data?.type === 'outbox-user' && event.source?.id) pageUsers.set(event.source.id, String(event.data.user || ''));
});

function savedPage(label, back) {
  const safeBack = /^\/[A-Za-z0-9/?=&_.-]*$/.test(back || '') ? back : '/';
  const html = `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Saved on this phone</title>
<style>body{font-family:system-ui,sans-serif;margin:0;padding:2rem 1rem;background:#f9fafb;color:#111827}main{max-width:28rem;margin:auto;background:#fff;border:1px solid #e5e7eb;border-radius:1rem;padding:1.5rem;text-align:center}h1{font-size:1.25rem}a{display:inline-block;margin-top:1rem;background:#16a34a;color:#fff;padding:.75rem 1.25rem;border-radius:.75rem;text-decoration:none}@media (prefers-color-scheme:dark){body{background:#111827;color:#f3f4f6}main{background:#1f2937;border-color:#374151}}</style></head>
<body><main><h1>Saved on this phone</h1><p>There's no signal, so your ${label.toLowerCase()} is kept on this phone. It will send by itself the next time the app is open with signal.</p><p>Don't clear this browser's data until it has gone.</p><a href="${safeBack}">Back</a></main></body></html>`;
  return new Response(html, {
    status: 200,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'",
    },
  });
}

self.addEventListener('fetch', (event) => {
  const { request } = event;

  // A site form posted with no signal: keep it on the phone (see above).
  if (request.method === 'POST' && request.mode === 'navigate') {
    const url = new URL(request.url);
    const route = url.origin === self.location.origin ? outboxRoute(url) : null;
    if (!route) return;
    const copy = request.clone();
    const user = pageUsers.get(event.clientId) || '';
    let back = '/';
    try {
      const ref = new URL(request.referrer);
      if (ref.origin === self.location.origin) back = ref.pathname + ref.search;
    } catch (_) { /* no referrer */ }
    event.respondWith(
      fetch(request).catch(async () => {
        try {
          await keepForm(copy, route.label, user);
          return savedPage(route.label, back);
        } catch (_) {
          return (await caches.match(OFFLINE_URL)) || Response.error();
        }
      }),
    );
    return;
  }

  // Never touch other non-GET (mutations, CSRF-protected posts) or cross-origin requests.
  if (request.method !== 'GET') return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  // Navigations: straight to the network, with a static offline page if it fails.
  // No page HTML is stored.
  if (request.mode === 'navigate') {
    event.respondWith(
      fetch(request).catch(async () => (await caches.match(OFFLINE_URL)) || Response.error()),
    );
    return;
  }

  // Code: the network first, so a deploy takes effect on the next load; the cache
  // only when offline. Serving the cached copy first ran the previous release's
  // scripts on the first load after every deploy.
  if (isCode(url)) {
    event.respondWith(
      caches.open(STATIC_CACHE).then((cache) => fetch(request)
        .then((response) => keep(cache, request, response))
        .catch(async () => (await cache.match(request)) || Response.error())),
    );
    return;
  }

  // Images: serve from cache, revalidate in the background.
  if (isStaticAsset(url)) {
    event.respondWith(
      caches.open(STATIC_CACHE).then(async (cache) => {
        const cached = await cache.match(request);
        const network = fetch(request)
          .then((response) => keep(cache, request, response))
          // respondWith() rejects undefined: with nothing cached, fail as a network error.
          .catch(() => cached || Response.error());
        return cached || network;
      }),
    );
    return;
  }

  // Everything else (API, JSON, downloads): network only.
});
