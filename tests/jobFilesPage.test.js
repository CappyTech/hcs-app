import { describe, it, mock, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { createRequire } from 'node:module';

/**
 * A job's Files page (jobFilesController + jobRegister/files.ejs). The files
 * service itself is tested in oneDriveFilesService.test.js; here it is faked.
 */

const JOB = { uuid: 'job-1', site: '2 Sample Road', oneDriveFolderId: 'ROOT' };
let job = JOB;
mock.module('../mongoose/services/jobRegisterService.js', {
  defaultExport: { findEntry: async (uuid) => (uuid === 'job-1' ? job : null), jobTitle: () => 'Job 800201' },
});

class FilesError extends Error {
  constructor(message, status = 400) { super(message); this.status = status; }
}
const calls = [];
let fail = null;
const LISTING = {
  folder: { id: 'D', name: 'Drawings', path: 'Drawings', isRoot: false },
  trail: [{ id: 'ROOT', name: '800201 2 Sample Road' }, { id: 'D', name: 'Drawings' }],
  items: [
    { id: 'OLD', name: 'Old', isFolder: true, count: 2 },
    { id: 'P', name: 'Plan <1>.pdf', isFolder: false, size: 2048, mimeType: 'application/pdf', modified: '2026-12-01T10:00:00Z', modifiedBy: 'Sam' },
    { id: 'X', name: 'Costs.xlsx', isFolder: false, size: 10, mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', webUrl: 'https://example.test/X' },
  ],
  folders: [{ id: 'ROOT', path: '' }, { id: 'D', path: 'Drawings' }, { id: 'OLD', path: 'Drawings/Old' }, { id: 'OLDER', path: 'Drawings/Old/Older' }, { id: 'PH', path: 'Photos' }],
};
const act = (name, value) => async (...args) => {
  calls.push([name, ...args]);
  if (fail) throw fail;
  return typeof value === 'function' ? value(...args) : value;
};
mock.module('../services/oneDriveFilesService.js', {
  defaultExport: {
    FilesError,
    MAX_UPLOAD_MB: 50,
    MAX_UPLOAD_FILES: 10,
    viewable: (m) => m === 'application/pdf',
    safeName: (n) => String(n).trim(),
    list: act('list', LISTING),
    makeFolder: act('makeFolder', (f, p, name) => ({ id: 'NEW', name })),
    rename: act('rename', 'D'),
    move: act('move', 'PH'),
    remove: act('remove', 'D'),
    upload: act('upload', (f, p, list) => list.map((x) => ({ id: 'U', name: x.originalname }))),
    download: act('download', (f, id, o) => ({ name: 'Plan ✓.pdf', mimeType: 'application/pdf', size: 3, inline: Boolean(o?.view), body: new Response('PDF').body })),
  },
});
let configured = true;
mock.module('../services/oneDriveFolderService.js', { defaultExport: { isConfigured: () => configured } });
mock.module('../mongoose/services/overviewEngine.js', { defaultExport: { breadcrumbs: () => [] } });

const ctrl = await import('../mongoose/controllers/jobFilesController.js');
const ejs = createRequire(import.meta.url)('ejs');
const VIEW = path.resolve('mongoose/views/tailwindcss/jobRegister/files.ejs');

const editor = { role: 'admin', roles: ['admin'] };
const req = (over = {}) => {
  const flashes = [];
  return { params: { uuid: 'job-1' }, query: {}, body: {}, user: editor, session: {}, flash: (t, m) => flashes.push([t, m]), flashes, ...over };
};
const res = () => {
  const r = { headers: {}, setHeader(k, v) { this.headers[k] = v; }, redirect(u) { this.to = u; }, render(v, l) { this.view = v; this.locals = l; } };
  return r;
};
const render = (locals) => ejs.renderFile(VIEW, { csrfToken: 't', crumbs: [], title: 'Files', maxMb: 50, maxFiles: 10, viewable: (m) => m === 'application/pdf', job: JOB, jobTitle: 'Job 800201', oneDriveOn: true, listing: LISTING, problem: null, canEdit: true, ...locals });

beforeEach(() => { calls.length = 0; fail = null; job = JOB; configured = true; });

describe('the Files page', () => {
  it('lists the folder with the way back, and a folder link, View for a PDF, Office for a spreadsheet', async () => {
    const html = await render({});
    assert.match(html, /<a href="\/job-register\/job-1\/files"[^>]*>800201 2 Sample Road<\/a>/);
    assert.match(html, /Up a folder/);
    assert.match(html, /href="\/job-register\/job-1\/files\?in=OLD"/);
    assert.match(html, /href="\/job-register\/job-1\/files\/P\/download\?view=1" target="_blank"/);
    assert.match(html, /Plan &lt;1&gt;\.pdf/, 'names escaped');
    assert.match(html, /href="https:\/\/example\.test\/X"[^>]*>.*Office/s);
  });

  it('gives editors upload, new folder, rename, move and delete', async () => {
    const html = await render({});
    assert.match(html, /<form method="POST" action="\/job-register\/job-1\/files\/upload" enctype="multipart\/form-data"/);
    assert.match(html, /action="\/job-register\/job-1\/files\/folder"/);
    assert.match(html, /action="\/job-register\/job-1\/files\/P\/rename"/);
    assert.match(html, /data-confirm="Delete the folder &#34;Old&#34; and everything in it\?/);
    const moveOld = html.match(/<select id="move-OLD"[\s\S]*?<\/select>/)[0];
    assert.deepEqual([...moveOld.matchAll(/value="([^"]+)"/g)].map((m) => m[1]), ['ROOT', 'PH'], 'not here, not itself, not inside itself');
    assert.doesNotMatch(html, /<script/);
  });

  it('is read-only for people who only read the register', async () => {
    const html = await render({ canEdit: false });
    assert.doesNotMatch(html, /method="POST"/);
    assert.match(html, /files\/P\/download/);
  });

  it('explains when there is no folder, or OneDrive is off', async () => {
    assert.match(await render({ job: { ...JOB, oneDriveFolderId: null }, listing: null }), /no OneDrive folder yet/);
    assert.match(await render({ oneDriveOn: false, listing: null }), /not set up/);
    assert.match(await render({ listing: null, problem: 'The job\'s OneDrive folder is no longer there.' }), /no longer there/);
  });
});

describe('the Files controller', () => {
  it('lists the folder asked for', async () => {
    const r = res();
    await ctrl.getFiles(req({ query: { in: 'D' } }), r, (e) => { throw e; });
    assert.deepEqual(calls[0], ['list', 'ROOT', 'D']);
    assert.equal(r.locals.listing, LISTING);
    assert.equal(r.locals.canEdit, true);
  });

  it('sends a folder that is gone back to the top of the job folder', async () => {
    fail = new FilesError('That file or folder is no longer there.', 404);
    const q = req({ query: { in: 'GONE' } });
    const r = res();
    await ctrl.getFiles(q, r, (e) => { throw e; });
    assert.equal(r.to, '/job-register/job-1/files');
    assert.deepEqual(q.flashes, [['error', 'That file or folder is no longer there.']]);
  });

  it('makes, renames, moves and deletes, coming back to the right folder', async () => {
    let q = req({ body: { in: 'D', name: 'RAMS' } });
    let r = res();
    await ctrl.postFolder(q, r);
    assert.deepEqual(calls.at(-1), ['makeFolder', 'ROOT', 'D', 'RAMS']);
    assert.equal(r.to, '/job-register/job-1/files?in=D');
    assert.match(q.flashes[0][1], /Made the folder "RAMS"/);

    q = req({ params: { uuid: 'job-1', itemId: 'P' }, body: { in: 'D', to: 'PH' } });
    r = res();
    await ctrl.postMove(q, r);
    assert.deepEqual(calls.at(-1), ['move', 'ROOT', 'P', 'PH']);
    assert.equal(r.to, '/job-register/job-1/files?in=PH', 'to where it went');

    q = req({ params: { uuid: 'job-1', itemId: 'P' }, body: { in: 'ROOT' } });
    r = res();
    await ctrl.postDelete(q, r);
    assert.equal(r.to, '/job-register/job-1/files', 'the job folder is the plain address');
    assert.match(q.flashes[0][1], /recycle bin/);
  });

  it('says why a change was refused, and stays in the folder', async () => {
    fail = new FilesError('There is already something called "Old" there.', 409);
    const q = req({ params: { uuid: 'job-1', itemId: 'P' }, body: { in: 'D', name: 'Old' } });
    const r = res();
    await ctrl.postRename(q, r);
    assert.deepEqual(q.flashes, [['error', 'There is already something called "Old" there.']]);
    assert.equal(r.to, '/job-register/job-1/files?in=D');
  });

  it('uploads what multer read', async () => {
    const [, save] = ctrl.postUpload;
    const q = req({ body: { in: 'D' }, files: [{ originalname: 'a.jpg', buffer: Buffer.from('x') }] });
    const r = res();
    await save(q, r);
    assert.equal(calls.at(-1)[0], 'upload');
    assert.match(q.flashes[0][1], /Uploaded 1 file: a\.jpg/);
  });

  it('downloads, in the browser only when viewing a safe type', async () => {
    const { Writable } = await import('node:stream');
    const sink = () => Object.assign(new Writable({ write(c, e, cb) { cb(); } }), res(), { headers: {} });
    let r = sink();
    let finished = new Promise((ok) => r.on('finish', ok));
    await ctrl.getDownload(req({ params: { uuid: 'job-1', itemId: 'P' }, query: { view: '1' } }), r, (e) => { throw e; });
    await finished;
    assert.equal(r.headers['Content-Type'], 'application/pdf');
    assert.match(r.headers['Content-Disposition'], /^inline; filename="Plan _.pdf"; filename\*=UTF-8''Plan%20%E2%9C%93\.pdf$/);
    r = sink();
    finished = new Promise((ok) => r.on('finish', ok));
    await ctrl.getDownload(req({ params: { uuid: 'job-1', itemId: 'P' } }), r, (e) => { throw e; });
    await finished;
    assert.equal(r.headers['Content-Type'], 'application/octet-stream');
    assert.match(r.headers['Content-Disposition'], /^attachment;/);
  });

  it('a job that does not exist is a 404', async () => {
    let got;
    await ctrl.getFiles(req({ params: { uuid: 'nope' } }), res(), (e) => { got = e; });
    assert.equal(got.statusCode, 404);
  });
});
