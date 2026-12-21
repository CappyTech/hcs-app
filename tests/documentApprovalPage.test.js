import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import mongoose from 'mongoose';
import { createRequire } from 'node:module';

import { makeApprovalController } from '../mongoose/controllers/documentApprovalController.js';

const ejs = createRequire(import.meta.url)('ejs');
const PI = { id: 1, name: 'Purchase Invoice' };

const director = { _id: new mongoose.Types.ObjectId(), role: 'employee', roles: ['director'], username: 'dee', email: 'dee@x.test' };
const officer = { _id: new mongoose.Types.ObjectId(), role: 'employee', roles: ['officeManager'], username: 'ollie', email: 'ollie@x.test' };
const recipient = { _id: new mongoose.Types.ObjectId(), role: 'employee', roles: ['officeManager'], username: 'john', email: 'John@Example.test' };

// In-memory OcrDocument (as in documentApproval.test.js)
function fakeOcrDocument(docs) {
  const rows = docs.map((d) => structuredClone(d));
  const get = (r, p) => p.split('.').reduce((o, k) => (o == null ? o : o[k]), r) ?? null;
  const matches = (r, filter) => Object.entries(filter).every(([k, v]) => {
    const actual = get(r, k);
    if (v && typeof v === 'object' && '$ne' in v) return actual !== v.$ne;
    if (v && typeof v === 'object' && '$in' in v) return v.$in.includes(actual);
    return actual === v;
  });
  const setPath = (r, p, value) => {
    const keys = p.split('.');
    const last = keys.pop();
    keys.reduce((o, k) => (o[k] ??= {}), r)[last] = value;
  };
  const clone = (r) => (r ? structuredClone(r) : null);
  return {
    rows,
    findOne(filter) {
      const hit = () => clone(rows.find((r) => matches(r, filter)));
      return { select: () => ({ lean: async () => hit() }), lean: async () => hit() };
    },
    findOneAndUpdate(filter, update) {
      return {
        lean: async () => {
          await Promise.resolve();
          const r = rows.find((x) => matches(x, filter));
          if (!r) return null;
          for (const [k, v] of Object.entries(update.$set || {})) setPath(r, k, v);
          for (const [k, v] of Object.entries(update.$push || {})) r[k] = [...(r[k] || []), ...(v.$each || [v])];
          return clone(r);
        },
      };
    },
  };
}

const row = (extra = {}) => ({ paperlessId: 7, title: 'inv', documentType: PI, approval: { status: 'pending' }, processingState: 'awaiting_entry', ...extra });

function setup(rows, { next = [] } = {}) {
  const OcrDocument = fakeOcrDocument(rows);
  const notified = [];
  const ctrl = makeApprovalController({
    getModels: async () => ({ OcrDocument }),
    notify: async (kind, id, opts) => { notified.push({ kind, id, opts }); return { fired: true }; },
    loadQueue: async () => ({ docs: next }),
  });
  return { OcrDocument, notified, ctrl };
}

function call(handler, { user, body = {}, id = '7' } = {}) {
  const out = { flashes: [], status: 200, redirect: null, rendered: null };
  const req = { user, body, params: { paperlessId: id }, query: {}, flash: (t, m) => out.flashes.push([t, m]) };
  const res = {
    status(c) { out.status = c; return this; },
    redirect(u) { out.redirect = u; },
    render(view, locals) { out.rendered = { view, locals }; },
  };
  return handler(req, res, (e) => { throw e; }).then(() => out);
}

describe('approval page', () => {
  const saved = process.env.NOTIFY_INVOICE_EMAIL;
  beforeEach(() => { process.env.NOTIFY_INVOICE_EMAIL = 'john@example.test'; });
  afterEach(() => { if (saved === undefined) delete process.env.NOTIFY_INVOICE_EMAIL; else process.env.NOTIFY_INVOICE_EMAIL = saved; });

  it('GET approve renders for a Documents-view user without buttons', async () => {
    const { ctrl } = setup([row()]);
    const out = await call(ctrl.getApprove, { user: officer });
    assert.match(out.rendered.view, /approve$/);
    assert.equal(out.rendered.locals.canDecide, false);
    const html = await ejs.renderFile(path.resolve('mongoose/views/tailwindcss/paperless/approve.ejs'), {
      csrfToken: 't', ...out.rendered.locals,
    });
    assert.ok(!/>\s*Approve\s*</.test(html));
    assert.match(html, /id="pdf-viewer" data-src="\/paperless\/ocr\/7\/file"/);
    assert.ok(!/<script(?![^>]*src=)/.test(html), 'no inline script');
  });

  it('GET approve shows the buttons to someone who can decide', async () => {
    const { ctrl } = setup([row()]);
    const out = await call(ctrl.getApprove, { user: director });
    assert.equal(out.rendered.locals.canDecide, true);
    const html = await ejs.renderFile(path.resolve('mongoose/views/tailwindcss/paperless/approve.ejs'), { csrfToken: 't', ...out.rendered.locals });
    assert.match(html, /hcs-btn-primary[^>]*>[\s\S]*?Approve/);
    assert.match(html, /name="reason"[^>]*required/);
  });

  it('GET approve 404s for a missing or non-approvable document', async () => {
    const { ctrl } = setup([row({ documentType: { id: 4, name: 'Bank Statement' } })]);
    assert.equal((await call(ctrl.getApprove, { user: director, id: '99' })).status, 404);
    assert.equal((await call(ctrl.getApprove, { user: director })).status, 404);
  });

  it('POST approve by the invoice recipient approves and posts to Discord', async () => {
    const { ctrl, notified, OcrDocument } = setup([row()]);
    const out = await call(ctrl.postApprove, { user: recipient });
    assert.equal(OcrDocument.rows[0].approval.status, 'approved');
    assert.equal(notified.length, 1);
    assert.equal(notified[0].kind, 'approved');
    assert.equal(notified[0].id, 7);
    assert.equal(notified[0].opts.source, 'app');
    assert.equal(notified[0].opts.extra.approver, 'john');
    assert.deepEqual(out.flashes, [['success', 'Approved.']]);
  });

  it('POST approve by a user who can neither approve nor match the recipient is refused', async () => {
    const { ctrl, notified, OcrDocument } = setup([row()]);
    const out = await call(ctrl.postApprove, { user: officer });
    assert.equal(out.status, 200);
    assert.equal(out.redirect, '/paperless/ocr/7/approve');
    assert.equal(OcrDocument.rows[0].approval.status, 'pending');
    assert.equal(notified.length, 0);
    assert.equal(out.flashes[0][0], 'error');
  });

  it('POST reject needs a reason', async () => {
    const { ctrl, notified, OcrDocument } = setup([row()]);
    const out = await call(ctrl.postReject, { user: director, body: { reason: '  ' } });
    assert.equal(OcrDocument.rows[0].approval.status, 'pending');
    assert.equal(notified.length, 0);
    assert.equal(out.flashes[0][0], 'error');
    assert.equal(out.redirect, '/paperless/ocr/7/approve');
  });

  it('POST reject stores the reason and posts', async () => {
    const { ctrl, notified, OcrDocument } = setup([row()]);
    const out = await call(ctrl.postReject, { user: director, body: { reason: 'Wrong supplier' } });
    assert.equal(OcrDocument.rows[0].approval.status, 'rejected');
    assert.equal(OcrDocument.rows[0].approval.reason, 'Wrong supplier');
    assert.equal(notified[0].kind, 'rejected');
    assert.deepEqual(notified[0].opts.extra, { approver: 'dee', reason: 'Wrong supplier' });
    assert.equal(out.flashes[0][0], 'success');
  });

  it('POST reject by a view-only user is refused', async () => {
    const { ctrl, OcrDocument } = setup([row()]);
    const out = await call(ctrl.postReject, { user: officer, body: { reason: 'no' } });
    assert.equal(out.redirect, '/paperless/ocr/7/approve');
    assert.equal(OcrDocument.rows[0].approval.status, 'pending');
  });

  it('two decisions racing: the second is told it was already decided, with no second notice', async () => {
    const { ctrl, notified, OcrDocument } = setup([row()]);
    const [a, b] = await Promise.all([
      call(ctrl.postApprove, { user: director }),
      call(ctrl.postApprove, { user: recipient }),
    ]);
    const msgs = [...a.flashes, ...b.flashes];
    assert.equal(msgs.filter(([t]) => t === 'success').length, 1);
    assert.ok(msgs.some(([t, m]) => t === 'error' && /already decided/i.test(m)));
    assert.equal(notified.length, 1);
    assert.equal(OcrDocument.rows[0].processingHistory.length, 1);
  });

  it('approve moves on to the next waiting document, else the queue', async () => {
    const q = (paperlessId, status = null, documentType = PI) => ({ paperlessId, documentType, approval: status ? { status } : null });
    let s = setup([row()], { next: [q(7), q(12, 'pending')] });
    assert.equal((await call(s.ctrl.postApprove, { user: director })).redirect, '/paperless/ocr/12/approve');
    s = setup([row()], { next: [q(3, 'rejected'), q(7), q(9, 'pending')] });
    assert.equal((await call(s.ctrl.postApprove, { user: director })).redirect, '/paperless/ocr/9/approve');
    s = setup([row()], { next: [q(7)] });
    assert.equal((await call(s.ctrl.postApprove, { user: director })).redirect, '/paperless/queues/needs-approval');
  });

  it('approve skips next documents this user cannot decide', async () => {
    // The invoice recipient may decide invoices, not statements
    const STATEMENT = { id: 2, name: 'Supplier Statement' };
    const next = [
      { paperlessId: 20, documentType: STATEMENT, approval: { status: 'pending' } },
      { paperlessId: 21, documentType: PI, approval: { status: 'pending' } },
    ];
    let s = setup([row()], { next });
    assert.equal((await call(s.ctrl.postApprove, { user: recipient })).redirect, '/paperless/ocr/21/approve');
    s = setup([row()], { next: next.slice(0, 1) });
    assert.equal((await call(s.ctrl.postApprove, { user: recipient })).redirect, '/paperless/queues/needs-approval');
  });

  it('POST reject refuses a reason over 500 characters', async () => {
    const { ctrl, notified, OcrDocument } = setup([row()]);
    const out = await call(ctrl.postReject, { user: director, body: { reason: 'x'.repeat(501) } });
    assert.equal(OcrDocument.rows[0].approval.status, 'pending');
    assert.equal(notified.length, 0);
    assert.equal(out.flashes[0][0], 'error');
    assert.match(out.flashes[0][1], /500 characters/);
    const ok = await call(ctrl.postReject, { user: director, body: { reason: 'y'.repeat(500) } });
    assert.equal(ok.flashes[0][0], 'success');
    assert.equal(OcrDocument.rows[0].approval.reason.length, 500);
  });

  it('the reason box is capped at 500 characters', () => {
    const view = fs.readFileSync(path.resolve('mongoose/views/tailwindcss/paperless/approve.ejs'), 'utf8');
    assert.match(view, /<textarea[^>]*name="reason"[^>]*maxlength="500"/);
  });

  it('undo approval puts it back to pending for Documents approve', async () => {
    const { ctrl, OcrDocument } = setup([row({ approval: { status: 'approved' } })]);
    const out = await call(ctrl.postUnapprove, { user: director });
    assert.equal(OcrDocument.rows[0].approval.status, 'pending');
    assert.equal(out.flashes[0][0], 'success');
    const again = await call(ctrl.postUnapprove, { user: director });
    assert.equal(again.flashes[0][0], 'error');
  });

  it('routes are registered with the documents guard', () => {
    const src = fs.readFileSync(path.resolve('mongoose/routes/paperlessRoutes.js'), 'utf8');
    assert.match(src, /router\.get\("\/paperless\/ocr\/:paperlessId\/approve", \.\.\.docs\("view"\), approvalCtrl\.getApprove\)/);
    assert.match(src, /router\.post\("\/paperless\/ocr\/:paperlessId\/approve", \.\.\.docs\("view"\), approvalCtrl\.postApprove\)/);
    assert.match(src, /router\.post\("\/paperless\/ocr\/:paperlessId\/reject", \.\.\.docs\("view"\), approvalCtrl\.postReject\)/);
    assert.match(src, /router\.post\("\/paperless\/ocr\/:paperlessId\/unapprove", \.\.\.docs\("approve"\), approvalCtrl\.postUnapprove\)/);
  });
});

describe('data entry screen shows the approval state', () => {
  const render = (approval, by) => {
    const src = fs.readFileSync(path.resolve('mongoose/views/tailwindcss/paperless/entry.ejs'), 'utf8');
    return /data-approval-badge/.test(src) && /Approval page/.test(src);
  };
  it('has a badge and a link to the approval page', () => {
    assert.ok(render());
    const src = fs.readFileSync(path.resolve('mongoose/views/tailwindcss/paperless/entry.ejs'), 'utf8');
    assert.match(src, /\/approve`, label: 'Approval page'/);
    assert.match(src, /_esc\(doc\.approval\.by\.name\)/);
  });
});
