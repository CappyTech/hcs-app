import { describe, it, mock, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { createRequire } from 'node:module';

process.env.PAPERLESS_URL = 'mock';
process.env.ENCRYPTION_KEY ||= 'test-key';

/** 6.228.0: the Wording card on Settings → Document notifications. */

const unset = [];
const sets = [];
const storedKeys = new Set();
mock.module('../services/configStoreService.js', {
  defaultExport: {
    set: async (key, value) => { sets.push([key, value]); },
    unset: async (key) => { unset.push(key); storedKeys.delete(key); delete process.env[key]; },
    has: (key) => storedKeys.has(key),
    pendingEnvKeys: () => [],
    shadowedEnvKeys: () => [],
  },
});

let recent = [];
const queries = [];
mock.module('../mongoose/services/mongooseDatabaseService.js', {
  defaultExport: {
    PAPERLESS: {
      OcrDocument: {
        find: (filter) => { queries.push(filter); return { sort: () => ({ limit: () => ({ select: () => ({ lean: async () => recent }) }) }) }; },
      },
    },
    INTERNAL: { user: { find: () => ({ select: () => ({ sort: () => ({ lean: async () => [] }) }) }) } },
  },
});

const registry = (await import('../services/configRegistry.js')).default;
const { getGroup, postGroup, postRevert } = await import('../mongoose/controllers/appConfigController.js');
const { wordingView } = await import('../mongoose/controllers/documentWordingController.js');
const notifySvc = (await import('../mongoose/services/paperless/documentNotifyService.js')).default;
const { AREAS } = await import('../mongoose/config/settingsAreasConfig.js');
const ejs = createRequire(import.meta.url)('ejs');

const VIEW = path.resolve('mongoose/views/tailwindcss/admin/configGroup.ejs');
const SUBJECT = 'NOTIFY_TPL_INVOICE_APPROVAL_SUBJECT';

async function renderGroup(id) {
  let locals;
  await getGroup({ params: { group: id } }, { render: (_v, l) => { locals = l; } }, (e) => { throw e; });
  return { locals, html: await ejs.renderFile(VIEW, { ...locals, csrfToken: 't' }) };
}
const section = (html, id) => html.match(new RegExp(`<details[^>]*data-notice="${id}"[\\s\\S]*?</details>`))?.[0] || '';

beforeEach(() => {
  recent = [];
  queries.length = 0;
  unset.length = 0;
  sets.length = 0;
  storedKeys.clear();
  for (const k of Object.keys(process.env)) if (k.startsWith('NOTIFY_TPL_')) delete process.env[k];
});

describe('Wording card', () => {
  it('draws each wording key once, inside the card, not as a plain field', async () => {
    const { html } = await renderGroup('document-notifications');
    const card = html.match(/<section[^>]*id="wording"[\s\S]*?<\/section>/)?.[0];
    assert.ok(card, 'Wording card present');
    for (const key of registry.findGroup('document-notifications').keys.filter((k) => k.wording).map((k) => k.key)) {
      assert.equal(html.split(`name="${key}"`).length - 1, 1, key);
      assert.ok(card.includes(`name="${key}"`), `${key} in the card`);
    }
  });

  it('shows the standard wording as placeholder text', async () => {
    const { html } = await renderGroup('document-notifications');
    assert.match(html, /name="NOTIFY_TPL_INVOICE_APPROVAL_HEADING"[^>]*placeholder="Invoice to approve"/);
    assert.match(section(html, 'invoice_approval'), /<textarea[^>]*name="NOTIFY_TPL_INVOICE_APPROVAL_BODY"[^>]*placeholder="A new \{\{document_type\}\} from \{\{correspondent\}\} needs your approval\.&#10;/);
  });

  it('badges an edited notice, and only that one', async () => {
    process.env[SUBJECT] = 'Please look at {{filename}}';
    storedKeys.add(SUBJECT);
    const { html } = await renderGroup('document-notifications');
    assert.match(section(html, 'invoice_approval'), /Edited/);
    assert.match(section(html, 'invoice_approval'), /value="Please look at \{\{filename\}\}"/);
    assert.match(section(html, 'statement_approval'), /Standard wording/);
    assert.doesNotMatch(section(html, 'statement_approval'), /Edited/);
  });

  it('offers Go back to the standard wording only for a saved box', async () => {
    let { html } = await renderGroup('document-notifications');
    assert.doesNotMatch(html, new RegExp(`formaction="/admin/config/document-notifications/revert"[^>]*value="${SUBJECT}"`));
    process.env[SUBJECT] = 'Saved';
    storedKeys.add(SUBJECT);
    ({ html } = await renderGroup('document-notifications'));
    assert.match(section(html, 'invoice_approval'), new RegExp(`formaction="/admin/config/document-notifications/revert"[^>]*name="key"[^>]*value="${SUBJECT}"`));
    // and wording keys are not repeated in the page's general revert list
    assert.equal(html.split(`<input type="hidden" name="key" value="${SUBJECT}">`).length - 1, 0);
  });

  it('going back brings the standard wording back', async () => {
    process.env[SUBJECT] = 'Saved';
    storedKeys.add(SUBJECT);
    const doc = { paperlessId: 1, title: 'T', correspondent: { name: 'C' }, documentType: { id: 1, name: 'Purchase Invoice' } };
    assert.equal(notifySvc.buildMessages('approval_request_invoice', doc).email.subject, 'Saved');
    await postRevert({ params: { group: 'document-notifications' }, body: { key: SUBJECT }, session: { user: { username: 'admin' } }, flash: () => {} }, { redirect: () => {} }, (e) => { throw e; });
    assert.deepEqual(unset, [SUBJECT]);
    assert.equal(notifySvc.buildMessages('approval_request_invoice', doc).email.subject, 'Approve: T from C');
  });

  it('wires each Preview button to the sandboxed preview frame', async () => {
    const { html } = await renderGroup('document-notifications');
    assert.match(html, /<iframe[^>]*name="wording-preview"[^>]*sandbox/);
    for (const id of ['invoice_approval', 'statement_approval', 'credit_note', 'new_doc', 'kashflow', 'approved', 'rejected', 'resend']) {
      assert.match(section(html, id), new RegExp(`formaction="/admin/config/document-notifications/preview"[^>]*formtarget="wording-preview"[^>]*name="notice"[^>]*value="${id}"`), id);
    }
    assert.match(section(html, 'invoice_approval'), /data-fill-in="filename"/);
  });

  it('lists recent documents to preview with, after the made-up one', async () => {
    recent = [{ paperlessId: 11, title: 'First' }, { paperlessId: 12 }];
    const { html } = await renderGroup('document-notifications');
    const picker = section(html, 'invoice_approval').match(/<select[^>]*name="paperlessId__invoice_approval"[\s\S]*?<\/select>/)?.[0];
    assert.ok(picker, 'picker present');
    assert.match(picker, /<option value="">A made-up example<\/option>\s*<option value="11">First<\/option>\s*<option value="12">Document 12<\/option>/);
    assert.ok(queries.length >= 3, 'one lookup per document type');
  });

  it('has no inline script', async () => {
    const { html } = await renderGroup('document-notifications');
    assert.doesNotMatch(html, /<script(?![^>]*\bsrc=)[^>]*>/);
    assert.doesNotMatch(html, /\son[a-z]+="/);
    assert.match(html, /<script type="module" src="\/resources\/js\/document-wording\.js"><\/script>/);
  });

  it('leaves other settings groups alone', async () => {
    const { html, locals } = await renderGroup('pensions');
    assert.equal(locals.wording, null);
    assert.doesNotMatch(html, /id="wording"/);
    assert.doesNotMatch(html, /document-wording\.js/);
  });

  it('builds the view without a database', async () => {
    const view = await wordingView(null);
    assert.equal(view.length, 8);
    assert.deepEqual(view[0].documents, []);
  });

  it('Enter in any box saves: the form’s first submit button is Save', async () => {
    process.env[SUBJECT] = 'Saved';
    storedKeys.add(SUBJECT);
    const { html } = await renderGroup('document-notifications');
    const form = html.match(/<form method="POST" action="\/admin\/config\/document-notifications" [\s\S]*?<\/form>/)?.[0];
    const first = form.match(/<button[^>]*type="submit"[^>]*>/)?.[0];
    assert.ok(first, 'a submit button');
    assert.doesNotMatch(first, /formaction|formtarget|name=/, first);
  });

  it('a Save with the wording boxes unchanged saves nothing', async () => {
    process.env[SUBJECT] = 'Saved';
    storedKeys.add(SUBJECT);
    const flashes = [];
    await postGroup({ params: { group: 'document-notifications' }, body: { [SUBJECT]: ' Saved ', NOTIFY_TPL_INVOICE_APPROVAL_HEADING: 'New heading' }, session: { user: { username: 'admin' } }, flash: (t, m) => flashes.push([t, m]) }, { redirect: () => {} }, (e) => { throw e; });
    assert.deepEqual(sets, [['NOTIFY_TPL_INVOICE_APPROVAL_HEADING', 'New heading']]);
    assert.ok(flashes.some(([t, m]) => t === 'success' && /Saved 1 setting\b/.test(m)), JSON.stringify(flashes));
  });

  it('warns before going back loses unsaved changes', async () => {
    process.env[SUBJECT] = 'Saved';
    storedKeys.add(SUBJECT);
    const { html } = await renderGroup('document-notifications');
    assert.match(section(html, 'invoice_approval'), new RegExp(`<button[^>]*formaction="/admin/config/document-notifications/revert"[^>]*data-confirm="[^"]*unsaved[^"]*"[^>]*value="${SUBJECT}"|<button[^>]*formaction="/admin/config/document-notifications/revert"[^>]*value="${SUBJECT}"[^>]*data-confirm="[^"]*unsaved`));
  });

  it('says in plain words what going back did', async () => {
    process.env[SUBJECT] = 'Saved';
    storedKeys.add(SUBJECT);
    const flashes = [];
    await postRevert({ params: { group: 'document-notifications' }, body: { key: SUBJECT }, session: { user: { username: 'admin' } }, flash: (t, m) => flashes.push([t, m]) }, { redirect: () => {} }, (e) => { throw e; });
    assert.deepEqual(flashes, [['success', 'Invoice approval request: subject is back to the standard wording.']]);
  });

  it('wording set on the server has no Go back button, and says where it comes from', async () => {
    process.env[SUBJECT] = 'From the server';
    const { html } = await renderGroup('document-notifications');
    const s = section(html, 'invoice_approval');
    assert.match(s, /Edited/);
    assert.doesNotMatch(s, new RegExp(`formaction="/admin/config/document-notifications/revert"[^>]*value="${SUBJECT}"`));
    assert.match(s, /Set on the server/);
  });

  it('standard text saved with Windows line breaks is not Edited', async () => {
    process.env.NOTIFY_TPL_INVOICE_APPROVAL_BODY = 'A new {{document_type}} from {{correspondent}} needs your approval.\r\n\r\nTitle: {{filename}}\r\nDate: {{created}}';
    storedKeys.add('NOTIFY_TPL_INVOICE_APPROVAL_BODY');
    const { html } = await renderGroup('document-notifications');
    assert.match(section(html, 'invoice_approval'), /Standard wording/);
    assert.doesNotMatch(section(html, 'invoice_approval'), /Edited/);
  });

  it('the page opening asks for one preview, not two', () => {
    const src = fs.readFileSync(path.resolve('public/js/document-wording.js'), 'utf8');
    // Both the open notice on load and its toggle event go through the same
    // per-notice delay, so they merge into one request
    assert.doesNotMatch(src, /if \(section\.open\) refresh\(section\)/);
    assert.doesNotMatch(src, /if \(first\) refresh\(first\)/);
  });
});

describe('settings index entry', () => {
  it('describes the approval emails and their wording', () => {
    const find = (node) => {
      if (!node || typeof node !== 'object') return null;
      if (node.key === 'document-emails') return node;
      for (const v of Object.values(node)) { const hit = find(v); if (hit) return hit; }
      return null;
    };
    const entry = find(AREAS);
    assert.ok(entry, 'entry exists');
    assert.doesNotMatch(`${entry.label} ${entry.description}`, /processed/);
    assert.match(entry.label, /wording/i);
    assert.match(entry.description, /approv/);
  });
});

