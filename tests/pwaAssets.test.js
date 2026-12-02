import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import brand from '../services/brandService.js';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => fs.readFileSync(path.join(ROOT, p), 'utf8');

const layout = read('mongoose/views/tailwindcss/layout.ejs');
// The manifest is rendered per company by brandService, not a shipped file.
const manifest = brand.manifest();

describe('PWA wiring', () => {
  it('serves the service worker from the site root', () => {
    // A worker's scope is the path it is served from. Registering it under
    // /resources/js/ scopes it to /resources/js/, where it controls no real page.
    assert.ok(
      fs.existsSync(path.join(ROOT, 'public/service-worker.js')),
      'public/service-worker.js must exist at the public root',
    );
    assert.ok(
      !fs.existsSync(path.join(ROOT, 'public/js/service-worker.js')),
      'the old /resources/js/ copy must not come back',
    );
    assert.match(layout, /register\('\/service-worker\.js'\)/);
  });

  it('links the manifest from an unauthenticated root path', () => {
    assert.match(layout, /rel="manifest"\s+href="\/manifest\.json"/);
  });

  it('declares the icon sizes browsers require to offer an install', () => {
    const sizes = new Set(manifest.icons.map((i) => i.sizes));
    assert.ok(sizes.has('192x192'), '192x192 icon is required for installability');
    assert.ok(sizes.has('512x512'), '512x512 icon is required for installability');
    assert.ok(
      manifest.icons.some((i) => i.purpose === 'maskable'),
      'a maskable icon is required for a non-letterboxed Android icon',
    );
    assert.equal(manifest.id, '/');
    assert.equal(manifest.scope, '/');
  });

  it('points every shortcut at a real department route', () => {
    const departments = read('mongoose/config/departmentsConfig.js');
    assert.ok(manifest.shortcuts?.length, 'manifest should declare shortcuts');
    for (const s of manifest.shortcuts) {
      const slug = s.url.replace(/^\//, '');
      assert.ok(departments.includes(slug), `shortcut ${s.url} has no matching department`);
      assert.ok(s.icons?.length, `shortcut ${s.name} needs an icon`);
    }
  });

  it('serves every icon the manifest references from the brand routes', () => {
    const shortcutIcons = (manifest.shortcuts || []).flatMap((s) => s.icons || []);
    for (const icon of [...manifest.icons, ...shortcutIcons]) {
      const m = icon.src.match(/^\/brand\/(?:icon-(\d+)|maskable-512)\.png(\?v=.+)?$/);
      assert.ok(m, `icon ${icon.src} is not a /brand/ icon`);
      if (m[1]) assert.ok(brand.ICON_SIZES.includes(Number(m[1])), `${icon.src} is not a served size`);
      assert.equal(icon.sizes, `${m[1] || 512}x${m[1] || 512}`, `${icon.src} declares the wrong size`);
    }
  });

  it('names no company in the shipped PWA files', () => {
    for (const f of ['public/offline.html', 'public/service-worker.js']) {
      assert.ok(!/heron/i.test(read(f)), `${f} names a company`);
    }
    assert.ok(!fs.existsSync(path.join(ROOT, 'public/manifest/manifest.json')), 'the static manifest must not come back');
  });

  it('does not cache page HTML in the service worker', () => {
    // This is an ERP on shared site devices: cached pages would let the next user
    // page back through the previous user's payroll/HR data after logout.
    const sw = read('public/service-worker.js');
    assert.match(sw, /request\.mode === 'navigate'/);
    assert.match(sw, /caches\.match\(OFFLINE_URL\)/);
    assert.ok(
      fs.existsSync(path.join(ROOT, 'public/offline.html')),
      'the offline fallback page must exist or install fails',
    );
  });

  it('never caches a redirected response', () => {
    // An auth-gated asset redirects to the login page, which answers 200 with HTML.
    // Caching that would pin login HTML under a .js/.css URL.
    const sw = read('public/service-worker.js');
    assert.match(sw, /!response\.redirected/);
    assert.match(sw, /response\.type === 'basic'/);
  });

  it('fetches code from the network first, so a deploy shows on the next load', () => {
    // Serving the cached copy first ran the previous release's scripts on the first
    // load after every deploy (an entry screen kept reading lines the old way).
    const sw = read('public/service-worker.js');
    const code = sw.match(/const CODE_PREFIXES = \[([^\]]+)\]/)?.[1] || '';
    for (const prefix of ['/resources/css/', '/resources/js/', '/resources/vendor/']) {
      assert.ok(code.includes(`'${prefix}'`), `${prefix} should be network-first`);
    }
    assert.match(sw, /if \(isCode\(url\)\) \{\s*event\.respondWith\(\s*caches\.open\(STATIC_CACHE\)\.then\(\(cache\) => fetch\(request\)/);
  });

  it('precaches every asset the offline page embeds', () => {
    // Opportunistic caching is not enough: an offline device that never happened to
    // fetch the logo would render the fallback page with a broken image.
    const sw = read('public/service-worker.js');
    const offline = read('public/offline.html');
    const embedded = [...offline.matchAll(/<img[^>]+src="([^"]+)"/g)].map((m) => m[1]);
    assert.ok(embedded.length > 0, 'offline page should embed the logo');
    for (const src of embedded) {
      assert.ok(sw.includes(src), `${src} is embedded in offline.html but not precached`);
      assert.match(src, /^\/brand\/icon-\d+\.png$/, `${src} should be an unversioned /brand/ icon`);
    }
  });

  it('points the offline page favicon at a precached icon', () => {
    // It linked /resources/images/favicon.ico, which doesn't exist, so every
    // offline load logged a failed fetch.
    const sw = read('public/service-worker.js');
    const icon = read('public/offline.html').match(/<link rel="icon" href="([^"]+)"/)?.[1];
    assert.ok(icon && sw.includes(`'${icon}'`), `${icon} should be precached`);
  });

  it('never resolves respondWith() to undefined', () => {
    // `.catch(() => cached)` with nothing cached threw "Failed to convert value
    // to 'Response'" in the worker.
    const sw = read('public/service-worker.js');
    assert.doesNotMatch(sw, /\.catch\(\(\) => cached\)/);
    assert.doesNotMatch(sw, /\.catch\(\(\) => caches\.match\(OFFLINE_URL\)\)/);
  });

  it('gives /offline.html its own CSP that allows its style block by hash', () => {
    // The worker replays the precached response with its headers, so the
    // app-wide per-request nonce would block the page's <style>.
    const app = read('app.js');
    const route = app.slice(app.indexOf("app.get('/offline.html'"), app.indexOf("app.get('/favicon.ico'"));
    assert.match(route, /Content-Security-Policy/);
    assert.match(route, /style-src 'sha256-\$\{styleHash\}'/);
    assert.match(route, /default-src 'none'/);
    // Browsers hash the style text after turning CRLF into LF.
    assert.match(route, /replace\(\/\\r\\n\?\/g, '\\n'\)/);
  });
});

describe('third-party browser assets are self-hosted', () => {
  const views = ['mongoose/views/tailwindcss/layout.ejs',
    'mongoose/views/tailwindcss/setup/_header.ejs',
    'mongoose/views/tailwindcss/admin/deletedItems.ejs'];

  it('loads no scripts or styles from a CDN', () => {
    for (const view of views) {
      assert.ok(!/cdn\.jsdelivr\.net/.test(read(view)), `${view} still references jsdelivr`);
    }
  });

  it('allows no third-party script, style or font origin except Turnstile', () => {
    // Everything else in these three directives was dead allowlist. imgSrc is excluded
    // on purpose — its origins may be referenced by database content.
    const src = read('services/securityService.js');
    const block = src.slice(src.indexOf('styleSrc:'), src.indexOf('imgSrc:'));
    const origins = [...block.matchAll(/"(https:\/\/[^"]+)"/g)].map((m) => m[1]);
    assert.deepEqual(origins, ['https://challenges.cloudflare.com'],
      `unexpected third-party origins in script/style/font CSP: ${origins.join(', ')}`);
  });

  it('pins the vendored libraries to exact versions', () => {
    const { devDependencies: dev } = JSON.parse(read('package.json'));
    for (const pkg of ['@alpinejs/csp', 'quill', 'chart.js', 'bootstrap-icons']) {
      assert.ok(dev[pkg], `${pkg} must be a devDependency so it can be vendored`);
      assert.match(dev[pkg], /^\d+\.\d+\.\d+$/, `${pkg} must be pinned exactly, got ${dev[pkg]}`);
    }
  });
});

describe('mobile navigation', () => {
  // The default header (nav style 'tabs') lives in partials/nav/tabs.ejs;
  // layout.ejs includes whichever style the person chose (navViews.test.js
  // covers the other four).
  const tabs = read('mongoose/views/tailwindcss/partials/nav/tabs.ejs');

  it('keeps nav labels visible at every breakpoint', () => {
    // Labels were `hidden sm:inline`, leaving phone users ~11 unlabelled icons.
    const nav = tabs.slice(tabs.indexOf('<nav'), tabs.indexOf('</nav>'));
    assert.ok(!/hidden sm:inline/.test(nav), 'nav labels must not be hidden on small screens');
  });

  it('gives icon-only controls an accessible name', () => {
    assert.match(tabs, /aria-label="Main navigation"/);
    assert.match(tabs, /aria-label="Toggle light or dark theme"/);
    assert.match(tabs, /aria-hidden="true"/);
    const publicNav = read('mongoose/views/tailwindcss/partials/nav/public.ejs');
    assert.match(publicNav, /aria-label="Toggle light or dark theme"/, 'the signed-out header too');
    assert.match(publicNav, /aria-label="Main navigation"/);
  });

  it('emits aria-current unescaped so it is a real attribute', () => {
    // <%= %> would escape the quotes into &#34;, producing a dead attribute.
    assert.match(tabs, /<%-\s*_nav\.home\.active\s*\?\s*'aria-current="page"'/);
    assert.match(tabs, /<%-\s*item\.active\s*\?\s*'aria-current="page"'/);
    assert.ok(!/<%=\s*[^%]*aria-current/.test(tabs), 'never through the escaping tag');
  });
});
