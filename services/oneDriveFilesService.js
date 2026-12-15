/**
 * A job's files: what is in its OneDrive folder, and the changes people make
 * to it from the job's Files page, so nobody has to go to OneDrive.
 *
 * Everything happens inside the job's own folder (job.oneDriveFolderId). Each
 * call is given that folder and the id of an item in it, and the item's path
 * is checked to be inside the folder before anything is read or changed, so
 * an id from elsewhere in the drive gets nothing. The folder itself can be
 * listed and uploaded into, but not renamed, moved or deleted from here.
 *
 * Deleting puts the item in OneDrive's recycle bin (Graph DELETE), where it
 * can be got back for 93 days. Every change is a security event.
 */

import { graphRequest, GRAPH, getItemById, parentPathOf, joinPath, cleanName, settings, isConfigured, OneDriveError } from './oneDriveFolderService.js';
import auditLog from './auditLogService.js';
import logger from './loggerService.js';

/** A refusal to show the person: the message, and the HTTP status it stands for. */
export class FilesError extends Error {
  constructor(message, status = 400) {
    super(message);
    this.name = 'FilesError';
    this.status = status;
  }
}

/** Files up to this size each are uploaded, MAX_UPLOAD_FILES at a time (held in memory on the way). */
export const MAX_UPLOAD_MB = 50;
export const MAX_UPLOAD_FILES = 10;
const LONG_MS = 5 * 60_000;
const SELECT = 'id,name,size,lastModifiedDateTime,lastModifiedBy,webUrl,file,folder,parentReference';
// Folders deep or many enough to stop listing them for the Move list
const MAX_FOLDERS = 300;
const MAX_DEPTH = 8;

const itemsUrl = (s, id, suffix = '') => `${GRAPH}/users/${encodeURIComponent(s.owner)}/drive/items/${encodeURIComponent(id)}${suffix}`;
const fullPath = (item) => joinPath(parentPathOf(item), item.name);
const lower = (p) => String(p || '').toLowerCase();

/** A name for a new or renamed item: OneDrive's forbidden characters dropped, not blank, not "." or "..". */
export function safeName(name) {
  const clean = cleanName(name).replace(/[. ]+$/, '');
  if (!clean || clean === '.' || clean === '..') throw new FilesError('Give it a name.');
  if (clean.length > 200) throw new FilesError('That name is too long. Keep it under 200 characters.');
  return clean;
}

/**
 * The job folder and one item in it (the folder itself when itemId is empty
 * or its own id): { s, root, rootPath, item, path, isRoot }. Throws a
 * FilesError when OneDrive is off, the job has no folder, or the item is not
 * inside the job's folder.
 */
export async function resolve(folderId, itemId) {
  const s = settings();
  if (!isConfigured(s)) throw new FilesError('OneDrive job folders are not set up.', 503);
  if (!folderId) throw new FilesError('This job has no OneDrive folder yet. Use Find folder on the job first.', 404);
  const root = await getItemById(s, folderId);
  if (!root || !root.folder) throw new FilesError('The job\'s OneDrive folder is no longer there. Use Sync folder on the job to find it again.', 404);
  const rootPath = fullPath(root);
  if (!itemId || itemId === root.id) return { s, root, rootPath, item: root, path: rootPath, isRoot: true };
  const item = await getItemById(s, itemId);
  if (!item) throw new FilesError('That file or folder is no longer there.', 404);
  const path = fullPath(item);
  if (!lower(path).startsWith(`${lower(rootPath)}/`)) throw new FilesError('That file or folder is not in this job\'s folder.', 404);
  return { s, root, rootPath, item, path, isRoot: false };
}

/** Where an item is, relative to the job folder ("" for the folder itself). */
const inJob = (r, path = r.path) => path.slice(r.rootPath.length).replace(/^\/+/, '');

function audit(type, r, meta) {
  auditLog.record(type, null, { meta: { owner: r.s.owner, folder: r.rootPath, ...meta } });
}

/** Turn a Graph name clash into words. */
function clash(err, name) {
  if (err instanceof OneDriveError && err.status === 409) throw new FilesError(`There is already something called "${name}" there.`, 409);
  throw err;
}

async function children(s, id) {
  let url = `${itemsUrl(s, id, '/children')}?$select=${SELECT}&$top=999`;
  const out = [];
  while (url) {
    const data = await graphRequest(s, 'GET', url, null, `listing item ${id}`);
    out.push(...(data.value || []));
    url = data['@odata.nextLink'] || null;
  }
  return out;
}

const view = (i) => ({
  id: i.id,
  name: i.name,
  isFolder: Boolean(i.folder),
  size: i.size ?? null,
  count: i.folder?.childCount ?? null,
  mimeType: i.file?.mimeType || null,
  modified: i.lastModifiedDateTime || null,
  modifiedBy: i.lastModifiedBy?.user?.displayName || i.lastModifiedBy?.application?.displayName || null,
  webUrl: i.webUrl || null,
});

/** Every folder in the job folder (for Move): [{ id, path }] with path relative to it, the folder itself first as "". */
async function allFolders(r) {
  const out = [{ id: r.root.id, path: '' }];
  const queue = [{ id: r.root.id, path: '', depth: 0 }];
  while (queue.length && out.length < MAX_FOLDERS) {
    const { id, path, depth } = queue.shift();
    if (depth >= MAX_DEPTH) continue;
    for (const c of await children(r.s, id)) {
      if (!c.folder) continue;
      const p = path ? `${path}/${c.name}` : c.name;
      out.push({ id: c.id, path: p });
      queue.push({ id: c.id, path: p, depth: depth + 1 });
      if (out.length >= MAX_FOLDERS) break;
    }
  }
  return out.sort((a, b) => a.path.localeCompare(b.path, 'en-GB', { sensitivity: 'base' }));
}

/** The folders from the job folder down to this one: [{ id, name }], the job folder first. */
async function trail(r) {
  const out = [{ id: r.root.id, name: r.root.name }];
  const below = [];
  let cur = r.item;
  for (let i = 0; i < 50 && cur && cur.id !== r.root.id; i += 1) {
    below.unshift({ id: cur.id, name: cur.name });
    const parentId = cur.parentReference?.id;
    if (!parentId || parentId === r.root.id) break;
    cur = await getItemById(r.s, parentId);
  }
  return [...out, ...below];
}

/**
 * What is in a folder of the job (the job folder when folderInJobId is empty):
 * { folder: { id, name, path, isRoot }, trail, items (folders first, then
 * files, each by name), folders (every folder in the job, for Move) }.
 */
export async function list(folderId, folderInJobId) {
  const r = await resolve(folderId, folderInJobId);
  if (!r.item.folder) throw new FilesError('That is a file, not a folder.');
  const items = (await children(r.s, r.item.id)).map(view)
    .sort((a, b) => (b.isFolder - a.isFolder) || a.name.localeCompare(b.name, 'en-GB', { sensitivity: 'base', numeric: true }));
  return {
    folder: { id: r.item.id, name: r.item.name, path: inJob(r), isRoot: r.isRoot },
    trail: await trail(r),
    items,
    folders: await allFolders(r),
  };
}

/** A new folder inside a folder of the job. Returns { id, name }. */
export async function makeFolder(folderId, parentId, name) {
  const r = await resolve(folderId, parentId);
  if (!r.item.folder) throw new FilesError('New folders go inside a folder.');
  const clean = safeName(name);
  let item;
  try {
    item = await graphRequest(r.s, 'POST', itemsUrl(r.s, r.item.id, '/children'), { name: clean, folder: {}, '@microsoft.graph.conflictBehavior': 'fail' }, `creating "${clean}"`);
  } catch (err) { clash(err, clean); }
  audit('onedrive_folder_created', r, { path: joinPath(r.path, clean), itemId: item.id, from: 'job files' });
  return { id: item.id, name: item.name };
}

/**
 * Upload files ([{ originalname, buffer, mimetype }]) into a folder of the
 * job. A name already there gets a number added, as OneDrive does, rather
 * than replacing it. Returns [{ id, name }].
 */
export async function upload(folderId, parentId, files) {
  const r = await resolve(folderId, parentId);
  if (!r.item.folder) throw new FilesError('Files go inside a folder.');
  if (!files?.length) throw new FilesError('Choose a file to upload.');
  const out = [];
  for (const f of files) {
    const name = safeName(f.originalname);
    const url = `${itemsUrl(r.s, r.item.id)}:/${encodeURIComponent(name)}:/content?@microsoft.graph.conflictBehavior=rename`;
    const item = await graphRequest(r.s, 'PUT', url, null, `uploading "${name}"`, { raw: f.buffer, contentType: f.mimetype || 'application/octet-stream', timeoutMs: LONG_MS });
    logger.info(`[oneDriveFiles] uploaded "${joinPath(r.path, item.name)}" (${f.buffer.length} bytes)`);
    audit('onedrive_file_uploaded', r, { path: joinPath(r.path, item.name), itemId: item.id, size: f.buffer.length });
    out.push({ id: item.id, name: item.name });
  }
  return out;
}

/** Rename a file or folder in the job (not the job folder itself). Returns the parent folder's id. */
export async function rename(folderId, itemId, name) {
  const r = await resolve(folderId, itemId);
  if (r.isRoot) throw new FilesError('The job folder is named after the job. Change the job to rename it.');
  const clean = safeName(name);
  if (clean !== r.item.name) {
    try {
      await graphRequest(r.s, 'PATCH', itemsUrl(r.s, r.item.id), { name: clean }, `renaming "${r.path}"`);
    } catch (err) { clash(err, clean); }
    audit('onedrive_item_renamed', r, { from: r.path, to: joinPath(parentPathOf(r.item), clean), itemId: r.item.id });
  }
  return r.item.parentReference?.id || r.root.id;
}

/** Move a file or folder into another folder of the job. Returns the destination's id. */
export async function move(folderId, itemId, destId) {
  const r = await resolve(folderId, itemId);
  if (r.isRoot) throw new FilesError('The job folder itself can\'t be moved from here.');
  const dest = await resolve(folderId, destId);
  if (!dest.item.folder) throw new FilesError('Move it into a folder.');
  if (dest.item.id === r.item.id || lower(dest.path).startsWith(`${lower(r.path)}/`)) throw new FilesError('A folder can\'t go inside itself.');
  if (dest.item.id === r.item.parentReference?.id) return dest.item.id;
  try {
    await graphRequest(r.s, 'PATCH', itemsUrl(r.s, r.item.id), { parentReference: { id: dest.item.id } }, `moving "${r.path}"`);
  } catch (err) { clash(err, r.item.name); }
  audit('onedrive_item_moved', r, { from: r.path, to: joinPath(dest.path, r.item.name), itemId: r.item.id });
  return dest.item.id;
}

/** Delete a file or folder in the job (to OneDrive's recycle bin). Returns the parent folder's id. */
export async function remove(folderId, itemId) {
  const r = await resolve(folderId, itemId);
  if (r.isRoot) throw new FilesError('The job folder itself can\'t be deleted from here.');
  await graphRequest(r.s, 'DELETE', itemsUrl(r.s, r.item.id), null, `deleting "${r.path}"`);
  audit('onedrive_item_deleted', r, { path: r.path, itemId: r.item.id });
  return r.item.parentReference?.id || r.root.id;
}

// Shown in the browser rather than downloaded: types that can't run script on
// the app's own address. Anything else (HTML, SVG, Office…) is a download.
const INLINE = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/gif', 'image/webp', 'text/plain']);

/** Whether a file of this type is opened in the browser (View) rather than downloaded. */
export const viewable = (mimeType) => INLINE.has(String(mimeType || '').split(';')[0].trim().toLowerCase());

/**
 * A file's content, to send on: { name, mimeType, size, inline, body } where
 * body is a web ReadableStream. inline is true only when asked for and the
 * type is safe to show.
 */
export async function download(folderId, itemId, { view: wantView = false } = {}) {
  const r = await resolve(folderId, itemId);
  if (!r.item.file) throw new FilesError('That is a folder, not a file.');
  const resp = await graphRequest(r.s, 'GET', itemsUrl(r.s, r.item.id, '/content'), null, `downloading "${r.path}"`, { stream: true, timeoutMs: LONG_MS });
  const mimeType = r.item.file.mimeType || 'application/octet-stream';
  return { name: r.item.name, mimeType, size: r.item.size ?? null, inline: wantView && viewable(mimeType), body: resp.body };
}

export default { FilesError, MAX_UPLOAD_MB, safeName, resolve, list, makeFolder, upload, rename, move, remove, download, viewable, MAX_UPLOAD_FILES };
