import { describe, it, mock, beforeEach } from 'node:test';
import assert from 'node:assert/strict';

process.env.PAPERLESS_URL = 'mock';
process.env.ENCRYPTION_KEY ||= 'test-key';

/** 6.228.0: the admin preview of unsaved document notice wording. Sends nothing. */

const sent = [];
const logged = [];
let docs = [];
mock.module('../mongoose/services/mongooseDatabaseService.js', {
  defaultExport: {
    PAPERLESS: {
      OcrDocument: {
        findOne: (filter) => ({ lean: async () => docs.find((d) => d.paperlessId === filter.paperlessId && !d.deleted) || null }),
      },
      NotificationLog: { create: async (row) => { logged.push(row); return row; } },
    },
    INTERNAL: {},
  },
});
mock.module('../mongoose/services/emailBrandingService.js', {
  defaultExport: { get: async () => ({ headerEnabled: false, footerEnabled: false }) },
});
mock.module('../services/emailService.js', {
  defaultExport: { sendMail: async (m) => { sent.push(m); return {}; } },
});

const notificationService = (await import('../services/notificationService.js')).default;
const { postPreview } = await import('../mongoose/controllers/documentWordingController.js');
const routes = (await import('../mongoose/routes/settingsRoutes.js')).default;

const PREVIEW = '/admin/config/document-notifications/preview';

async function preview(body) {
  const out = { status: 200, headers: {}, body: '' };
  const res = {
    status(c) { out.status = c; return res; },
    setHeader(k, v) { out.headers[k] = v; },
    type() { return res; },
    send(b) { out.body = String(b); return res; },
  };
  await postPreview({ body, session: { user: { username: 'admin' } } }, res, (e) => { throw e; });
  return out;
}

beforeEach(() => {
  sent.length = 0;
  logged.length = 0;
  docs = [];
  for (const k of Object.keys(process.env)) if (k.startsWith('NOTIFY_TPL_')) delete process.env[k];
  process.env.NOTIFY_INVOICE_EMAIL = 'inv@example.test';
});

describe('document wording preview', () => {
  it('is admin only, and registered before the generic group save', () => {
    const layers = routes.stack.filter((l) => l.route && l.route.methods.post);
    const i = layers.findIndex((l) => l.route.path === PREVIEW);
    assert.ok(i >= 0, 'route exists');
    assert.ok(i < layers.findIndex((l) => l.route.path === '/admin/config/:group'), 'before /admin/config/:group');
    const guard = layers[i].route.stack[0].handle;
    let passed = null;
    guard({ user: { role: 'employee' }, path: PREVIEW, session: {} }, {}, (err) => { passed = err || 'next'; });
    assert.notEqual(passed, 'next', 'a non-admin is refused');
    guard({ user: { role: 'admin' }, path: PREVIEW, session: {} }, {}, (err) => { passed = err || 'next'; });
    assert.equal(passed, 'next', 'an admin gets through');
  });

  it('shows the unsaved wording under the preview CSP', async () => {
    const r = await preview({ notice: 'invoice_approval', NOTIFY_TPL_INVOICE_APPROVAL_HEADING: 'Check this one' });
    assert.equal(r.status, 200);
    assert.equal(r.headers['Content-Security-Policy'], notificationService.PREVIEW_CSP);
    assert.match(r.body, /Check this one/);
    assert.match(r.body, /inv@example\.test/);
    assert.match(r.body, /PDF attached/);
  });

  it('flags an unknown fill-in', async () => {
    const r = await preview({ notice: 'invoice_approval', NOTIFY_TPL_INVOICE_APPROVAL_BODY: 'Hi {{filenme}}' });
    assert.match(r.body, /⚠/);
    assert.match(r.body, /filenme/);
  });

  it('escapes typed HTML', async () => {
    const r = await preview({ notice: 'invoice_approval', NOTIFY_TPL_INVOICE_APPROVAL_HEADING: '<script>alert(1)</script>' });
    assert.match(r.body, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);
    assert.doesNotMatch(r.body, /<script>alert/);
  });

  it('uses a made-up document when none is chosen or it does not exist', async () => {
    assert.match((await preview({ notice: 'invoice_approval' })).body, /Example Supplier/);
    assert.match((await preview({ notice: 'invoice_approval', paperlessId__invoice_approval: '999' })).body, /Example Supplier/);
  });

  it('uses the chosen document', async () => {
    docs = [{ paperlessId: 7, title: 'Picked one', correspondent: { name: 'Picked Supplier' }, documentType: { id: 1, name: 'Purchase Invoice' } }];
    const r = await preview({ notice: 'invoice_approval', paperlessId__invoice_approval: '7' });
    assert.match(r.body, /Picked Supplier/);
  });

  it('previews a Discord-only notice', async () => {
    const r = await preview({ notice: 'approved' });
    assert.match(r.body, /Approved by Example Approver/);
    assert.doesNotMatch(r.body, /PDF attached/);
  });

  it('refuses an unknown notice', async () => {
    assert.equal((await preview({ notice: 'nope' })).status, 400);
  });

  it('sends nothing and records nothing', async () => {
    await preview({ notice: 'invoice_approval' });
    await preview({ notice: 'rejected' });
    assert.equal(sent.length, 0);
    assert.equal(logged.length, 0);
  });
});
