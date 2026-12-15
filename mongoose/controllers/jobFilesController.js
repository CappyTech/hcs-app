/**
 * A job's Files page: what is in its OneDrive folder, and the changes people
 * make to it, so nobody has to go to OneDrive. Reading is for the people who
 * read the Job Register; changing is for the people who edit it (the routes
 * say which). Every action stays inside the job's own folder: see
 * services/oneDriveFilesService.js.
 */

import path from 'path';
import { Readable } from 'node:stream';
import multer from 'multer';
import logger from '../../services/loggerService.js';
import jobRegister from '../services/jobRegisterService.js';
import oneDrive from '../../services/oneDriveFolderService.js';
import files from '../../services/oneDriveFilesService.js';
import rbac from '../config/rolePermissionsConfig.js';
import overviewEngine from '../services/overviewEngine.js';

const VIEW = path.join('tailwindcss', 'jobRegister', 'files');
const jobUrl = (uuid) => `/job-register/${encodeURIComponent(uuid)}`;
const canEdit = (req) => rbac.hasGroup(req.user, 'commercial', 'edit');

/** The Files page of a job, opened at one of its folders (the job folder when none or the job folder's own id). */
export function filesUrl(uuid, folderId, rootId) {
  const base = `${jobUrl(uuid)}/files`;
  return folderId && folderId !== rootId ? `${base}?in=${encodeURIComponent(folderId)}` : base;
}

async function jobOr404(req, next) {
  const job = await jobRegister.findEntry(req.params.uuid);
  if (!job) next({ statusCode: 404, message: 'That register entry no longer exists.' });
  return job;
}

/** The error as words for the page: a FilesError as it is, anything else with what was being done. */
function say(err, doing) {
  if (err instanceof files.FilesError) return err.message;
  logger.warn(`[jobFiles] ${doing} failed: ${err.message}`);
  return `${doing[0].toUpperCase()}${doing.slice(1)} didn't work: ${err.message}`;
}

/** GET /job-register/:uuid/files[?in=<folder id>] */
export const getFiles = async (req, res, next) => {
  try {
    const job = await jobOr404(req, next);
    if (!job) return;
    const title = jobRegister.jobTitle(job);
    const locals = {
      title: `Files: ${title}`,
      job,
      jobTitle: title,
      canEdit: canEdit(req),
      oneDriveOn: oneDrive.isConfigured(),
      listing: null,
      problem: null,
      maxMb: files.MAX_UPLOAD_MB,
      maxFiles: files.MAX_UPLOAD_FILES,
      viewable: files.viewable,
      crumbs: [...overviewEngine.breadcrumbs(req, 'projects'), { label: 'Job Register', href: '/job-register' }, { label: title, href: jobUrl(job.uuid) }],
    };
    if (locals.oneDriveOn && job.oneDriveFolderId) {
      try {
        locals.listing = await files.list(job.oneDriveFolderId, req.query.in ? String(req.query.in) : null);
      } catch (err) {
        // A folder that went away, or an id from somewhere else: back to the top
        if (req.query.in && err instanceof files.FilesError && err.status === 404 && !/job's OneDrive folder/.test(err.message)) {
          req.flash('error', err.message);
          return res.redirect(filesUrl(job.uuid));
        }
        locals.problem = say(err, 'reading the folder');
      }
    }
    res.render(VIEW, locals);
  } catch (err) {
    next(err);
  }
};

/** A change to the job's files: run it, say how it went, and go back to the folder it left you in. */
function change(doing, act) {
  return async (req, res, next) => {
    let job;
    try {
      job = await jobOr404(req, next);
      if (!job) return;
    } catch (err) {
      return next(err);
    }
    const from = req.body?.in ? String(req.body.in) : null;
    try {
      const { message, folder } = await act(job, req);
      req.flash('success', message);
      res.redirect(filesUrl(job.uuid, folder ?? from, job.oneDriveFolderId));
    } catch (err) {
      req.flash('error', say(err, doing));
      res.redirect(filesUrl(job.uuid, from, job.oneDriveFolderId));
    }
  };
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

/** POST /job-register/:uuid/files/folder  { in, name } */
export const postFolder = change('making the folder', async (job, req) => {
  const made = await files.makeFolder(job.oneDriveFolderId, req.body.in || null, req.body.name);
  return { message: `Made the folder "${made.name}".` };
});

/** POST /job-register/:uuid/files/:itemId/rename  { in, name } */
export const postRename = change('renaming', async (job, req) => {
  await files.rename(job.oneDriveFolderId, req.params.itemId, req.body.name);
  return { message: `Renamed it to "${files.safeName(req.body.name)}".` };
});

/** POST /job-register/:uuid/files/:itemId/move  { in, to } */
export const postMove = change('moving', async (job, req) => {
  const to = await files.move(job.oneDriveFolderId, req.params.itemId, req.body.to || null);
  return { message: 'Moved it. This is where it is now.', folder: to };
});

/** POST /job-register/:uuid/files/:itemId/delete  { in } */
export const postDelete = change('deleting', async (job, req) => {
  await files.remove(job.oneDriveFolderId, req.params.itemId);
  return { message: 'Deleted it. It is in OneDrive\'s recycle bin for 93 days if it is needed back.' };
});

const readUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: files.MAX_UPLOAD_MB * 1024 * 1024, files: files.MAX_UPLOAD_FILES },
}).array('files', files.MAX_UPLOAD_FILES);

/** Multer, with a too-big or too-many upload sent back to the page with why, rather than an error page. */
function readUploadKindly(req, res, next) {
  readUpload(req, res, (err) => {
    if (!err) return next();
    const why = err.code === 'LIMIT_FILE_SIZE' ? `Each file can be up to ${files.MAX_UPLOAD_MB} MB.`
      : err.code === 'LIMIT_FILE_COUNT' || err.code === 'LIMIT_UNEXPECTED_FILE' ? `Upload up to ${files.MAX_UPLOAD_FILES} files at a time.`
        : `The upload couldn't be read: ${err.message}`;
    req.flash('error', `Nothing was uploaded. ${why}`);
    res.redirect(`${jobUrl(req.params.uuid)}/files`);
  });
}

/** POST /job-register/:uuid/files/upload (multipart: in, files[]). Multer, then CSRF, then this. */
export const postUpload = [
  readUploadKindly,
  change('uploading', async (job, req) => {
    const done = await files.upload(job.oneDriveFolderId, req.body.in || null, req.files || []);
    return { message: `Uploaded ${plural(done.length, 'file')}: ${done.map((d) => d.name).join(', ')}.` };
  }),
];

/** GET /job-register/:uuid/files/:itemId/download[?view=1] */
export const getDownload = async (req, res, next) => {
  let job;
  try {
    job = await jobOr404(req, next);
    if (!job) return;
    const d = await files.download(job.oneDriveFolderId, req.params.itemId, { view: req.query.view === '1' });
    const ascii = d.name.replace(/[^\x20-\x7e]/g, '_').replace(/["\\]/g, '_');
    res.setHeader('Content-Type', d.inline ? d.mimeType : 'application/octet-stream');
    res.setHeader('Content-Disposition', `${d.inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(d.name)}`);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'private, no-store');
    if (d.size != null) res.setHeader('Content-Length', String(d.size));
    const stream = Readable.fromWeb(d.body);
    stream.on('error', (err) => {
      logger.warn(`[jobFiles] download of ${req.params.itemId} broke off: ${err.message}`);
      res.destroy(err);
    });
    stream.pipe(res);
  } catch (err) {
    if (!job) return next(err);
    req.flash('error', say(err, 'downloading'));
    res.redirect(filesUrl(job.uuid));
  }
};

export default { getFiles, postFolder, postRename, postMove, postDelete, postUpload, getDownload, filesUrl };
