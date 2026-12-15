import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';

/**
 * A job's files (oneDriveFilesService). Nothing here reaches Microsoft: global
 * fetch is replaced by an in-memory drive that answers the Graph calls by item
 * id (item, children, create, upload, content, rename/move, delete).
 */

const KEYS = ['ONEDRIVE_FOLDERS_ENABLED', 'ONEDRIVE_TENANT_ID', 'ONEDRIVE_CLIENT_ID', 'ONEDRIVE_CLIENT_SECRET', 'ONEDRIVE_OWNER'];
const OWNER = 'admin@example.test';

const folderSvc = await import('../services/oneDriveFolderService.js');
const files = (await import('../services/oneDriveFilesService.js')).default;
const mdb = (await import('../mongoose/services/mongooseDatabaseService.js')).default;

function fakeDrive() {
  let seq = 0;
  const items = new Map([['root', { id: 'root', name: 'root', parentId: null, folder: true }]]);
  const calls = [];
  const kids = (id) => [...items.values()].filter((i) => i.parentId === id);
  const pathOf = (id) => {
    const parts = [];
    for (let cur = items.get(id); cur && cur.id !== 'root'; cur = items.get(cur.parentId)) parts.unshift(cur.name);
    return parts.join('/');
  };
  const add = (path, { file = false, body = '' } = {}) => {
    let parent = items.get('root');
    const segs = path.split('/');
    segs.forEach((seg, i) => {
      let next = kids(parent.id).find((c) => c.name === seg);
      if (!next) {
        const isFile = file && i === segs.length - 1;
        next = { id: `i${++seq}`, name: seg, parentId: parent.id, folder: !isFile, body, mimeType: isFile ? 'application/pdf' : null };
        items.set(next.id, next);
      }
      parent = next;
    });
    return parent;
  };
  const view = (i) => ({
    id: i.id,
    name: i.name,
    size: i.folder ? 0 : Buffer.byteLength(i.body || ''),
    webUrl: `https://example.test/${i.id}`,
    ...(i.folder ? { folder: { childCount: kids(i.id).length } } : { file: { mimeType: i.mimeType } }),
    parentReference: { id: i.parentId, path: `/drive/root:${i.parentId === 'root' ? '' : '/' + encodeURI(pathOf(i.parentId))}` },
  });
  const json = (status, body) => new Response(status === 204 ? null : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const clash = (parentId, name, self) => kids(parentId).some((c) => c.id !== self && c.name.toLowerCase() === name.toLowerCase());

  async function fetch(url, opts = {}) {
    const method = opts.method || 'GET';
    calls.push({ method, url });
    if (url.startsWith('https://login.microsoftonline.com/')) return json(200, { access_token: 't', expires_in: 3600 });
    const u = new URL(url);
    const prefix = `/v1.0/users/${encodeURIComponent(OWNER)}/drive/items/`;
    assert.ok(u.pathname.startsWith(prefix), `unexpected URL ${url}`);
    const rest = decodeURIComponent(u.pathname.slice(prefix.length));
    let m;
    if ((m = /^([^/:]+):\/(.+):\/content$/.exec(rest)) && method === 'PUT') {
      const parent = items.get(m[1]);
      let name = m[2];
      for (let n = 1; clash(parent.id, name); n += 1) name = m[2].replace(/(\.[^.]*)?$/, ` ${n}$1`);
      const item = { id: `i${++seq}`, name, parentId: parent.id, folder: false, body: Buffer.from(opts.body).toString(), mimeType: opts.headers['Content-Type'] };
      items.set(item.id, item);
      return json(201, view(item));
    }
    if ((m = /^([^/]+)\/children$/.exec(rest))) {
      const parent = items.get(m[1]);
      if (!parent) return json(404, { error: { code: 'itemNotFound' } });
      if (method === 'GET') return json(200, { value: kids(parent.id).map(view) });
      const body = JSON.parse(opts.body);
      if (clash(parent.id, body.name)) return json(409, { error: { code: 'nameAlreadyExists', message: 'exists' } });
      const item = { id: `i${++seq}`, name: body.name, parentId: parent.id, folder: true };
      items.set(item.id, item);
      return json(201, view(item));
    }
    if ((m = /^([^/]+)\/content$/.exec(rest))) {
      const item = items.get(m[1]);
      return new Response(item.body, { status: 200, headers: { 'Content-Type': item.mimeType } });
    }
    const item = items.get(rest);
    if (!item) return json(404, { error: { code: 'itemNotFound', message: 'not found' } });
    if (method === 'GET') return json(200, view(item));
    if (method === 'DELETE') {
      const drop = (id) => { kids(id).forEach((k) => drop(k.id)); items.delete(id); };
      drop(item.id);
      return json(204);
    }
    if (method === 'PATCH') {
      const body = JSON.parse(opts.body);
      const parentId = body.parentReference?.id ?? item.parentId;
      const name = body.name ?? item.name;
      if (clash(parentId, name, item.id)) return json(409, { error: { code: 'nameAlreadyExists', message: 'exists' } });
      Object.assign(item, { parentId, name });
      return json(200, view(item));
    }
    throw new Error(`unhandled ${method} ${url}`);
  }
  return { fetch, add, pathOf, items, calls, writes: () => calls.filter((c) => c.method !== 'GET' && !c.url.startsWith('https://login.')) };
}

let drive;
let realFetch;
let job;
let savedInternal;
let events;
const settle = () => new Promise((r) => setImmediate(r));
beforeEach(() => {
  Object.assign(process.env, {
    ONEDRIVE_FOLDERS_ENABLED: 'true', ONEDRIVE_TENANT_ID: 't', ONEDRIVE_CLIENT_ID: 'c', ONEDRIVE_CLIENT_SECRET: 's', ONEDRIVE_OWNER: OWNER,
  });
  folderSvc.resetToken();
  drive = fakeDrive();
  realFetch = globalThis.fetch;
  globalThis.fetch = drive.fetch;
  job = drive.add('Jobs & Quotes/1.1 LIVE JOBS 2026/41296 Centre Court');
  drive.add('Jobs & Quotes/1.1 LIVE JOBS 2026/41296 Centre Court/Drawings/Plan.pdf', { file: true, body: '%PDF plan' });
  drive.add('Jobs & Quotes/1.1 LIVE JOBS 2026/41296 Centre Court/Photos');
  drive.add('Jobs & Quotes/1.1 LIVE JOBS 2026/41296 Centre Court/Quote.pdf', { file: true, body: '%PDF quote' });
  drive.add('Jobs & Quotes/1.1 LIVE JOBS 2026/41297 Other Job/Secret.pdf', { file: true, body: 'not yours' });
  savedInternal = mdb.INTERNAL;
  events = [];
  mdb.INTERNAL = { ...(mdb.INTERNAL || {}), securityEvent: { create: async (doc) => { events.push(doc); return doc; } } };
});
afterEach(() => {
  globalThis.fetch = realFetch;
  for (const k of KEYS) delete process.env[k];
  mdb.INTERNAL = savedInternal;
});
const idOf = (path) => [...drive.items.values()].find((i) => drive.pathOf(i.id) === `Jobs & Quotes/1.1 LIVE JOBS 2026/${path}`)?.id;

describe('job files: reading', () => {
  it('lists the job folder, folders first, with the trail and every folder for Move', async () => {
    const r = await files.list(job.id);
    assert.equal(r.folder.isRoot, true);
    assert.deepEqual(r.items.map((i) => [i.name, i.isFolder]), [['Drawings', true], ['Photos', true], ['Quote.pdf', false]]);
    assert.deepEqual(r.trail.map((t) => t.name), ['41296 Centre Court']);
    assert.deepEqual(r.folders.map((f) => f.path), ['', 'Drawings', 'Photos']);
  });

  it('lists a subfolder, with the trail back to the job folder', async () => {
    const r = await files.list(job.id, idOf('41296 Centre Court/Drawings'));
    assert.equal(r.folder.path, 'Drawings');
    assert.deepEqual(r.items.map((i) => i.name), ['Plan.pdf']);
    assert.deepEqual(r.trail.map((t) => t.name), ['41296 Centre Court', 'Drawings']);
  });

  it('refuses anything outside the job folder', async () => {
    const other = idOf('41297 Other Job/Secret.pdf');
    await assert.rejects(files.list(job.id, idOf('41297 Other Job')), { name: 'FilesError', status: 404 });
    await assert.rejects(files.download(job.id, other), /not in this job's folder/);
    await assert.rejects(files.remove(job.id, other), /not in this job's folder/);
    await assert.rejects(files.move(job.id, idOf('41296 Centre Court/Quote.pdf'), idOf('41297 Other Job')), /not in this job's folder/);
    assert.equal(drive.writes().length, 0);
  });

  it('says when there is no folder, or OneDrive is off', async () => {
    await assert.rejects(files.list(null), /no OneDrive folder yet/);
    await assert.rejects(files.list('gone'), /no longer there/);
    process.env.ONEDRIVE_FOLDERS_ENABLED = 'false';
    await assert.rejects(files.list(job.id), { status: 503 });
  });

  it('downloads a file, showing only safe types in the browser', async () => {
    const d = await files.download(job.id, idOf('41296 Centre Court/Quote.pdf'), { view: true });
    assert.equal(d.name, 'Quote.pdf');
    assert.equal(d.inline, true);
    assert.equal(await new Response(d.body).text(), '%PDF quote');
    assert.equal(files.viewable('text/html'), false);
    assert.equal(files.viewable('image/svg+xml'), false);
    assert.equal(files.viewable('image/png'), true);
    await assert.rejects(files.download(job.id, idOf('41296 Centre Court/Photos')), /folder, not a file/);
  });
});

describe('job files: changes', () => {
  it('uploads into a folder, numbering a name already there', async () => {
    const photos = idOf('41296 Centre Court/Photos');
    const out = await files.upload(job.id, photos, [
      { originalname: 'site.jpg', buffer: Buffer.from('a'), mimetype: 'image/jpeg' },
      { originalname: 'site.jpg', buffer: Buffer.from('b'), mimetype: 'image/jpeg' },
    ]);
    assert.deepEqual(out.map((o) => o.name), ['site.jpg', 'site 1.jpg']);
    await settle();
    assert.equal(events.filter((e) => e.type === 'onedrive_file_uploaded').length, 2);
    await assert.rejects(files.upload(job.id, photos, []), /Choose a file/);
  });

  it('makes a folder, and says when the name is taken', async () => {
    const made = await files.makeFolder(job.id, null, 'RAMS');
    assert.equal(drive.pathOf(made.id), 'Jobs & Quotes/1.1 LIVE JOBS 2026/41296 Centre Court/RAMS');
    await assert.rejects(files.makeFolder(job.id, null, 'photos'), /already something called "photos"/);
    await assert.rejects(files.makeFolder(job.id, null, '  '), /Give it a name/);
  });

  it('renames, but not the job folder itself', async () => {
    const id = idOf('41296 Centre Court/Quote.pdf');
    const back = await files.rename(job.id, id, 'Quote v2.pdf');
    assert.equal(back, job.id);
    assert.equal(drive.pathOf(id), 'Jobs & Quotes/1.1 LIVE JOBS 2026/41296 Centre Court/Quote v2.pdf');
    await assert.rejects(files.rename(job.id, job.id, 'x'), /named after the job/);
    await assert.rejects(files.rename(job.id, id, 'drawings'), /already something called/);
  });

  it('moves into another folder of the job, never into itself', async () => {
    const quote = idOf('41296 Centre Court/Quote.pdf');
    const drawings = idOf('41296 Centre Court/Drawings');
    assert.equal(await files.move(job.id, quote, drawings), drawings);
    assert.equal(drive.pathOf(quote), 'Jobs & Quotes/1.1 LIVE JOBS 2026/41296 Centre Court/Drawings/Quote.pdf');
    const inner = (await files.makeFolder(job.id, drawings, 'Old')).id;
    await assert.rejects(files.move(job.id, drawings, inner), /can't go inside itself/);
    await assert.rejects(files.move(job.id, drawings, drawings), /can't go inside itself/);
    await assert.rejects(files.move(job.id, job.id, drawings), /can't be moved/);
  });

  it('deletes (to the recycle bin), but not the job folder, and records it', async () => {
    const photos = idOf('41296 Centre Court/Photos');
    assert.equal(await files.remove(job.id, photos), job.id);
    assert.equal(drive.items.has(photos), false);
    await assert.rejects(files.remove(job.id, job.id), /can't be deleted/);
    await settle();
    const e = events.find((x) => x.type === 'onedrive_item_deleted');
    assert.equal(e.meta.path, 'Jobs & Quotes/1.1 LIVE JOBS 2026/41296 Centre Court/Photos');
  });

  it('cleans names of characters OneDrive forbids', () => {
    assert.equal(files.safeName('a/b:c*.pdf'), 'abc.pdf');
    assert.equal(files.safeName('Plan. '), 'Plan');
    assert.throws(() => files.safeName('..'), /Give it a name/);
  });
});
