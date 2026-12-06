import express from 'express';
const router = express.Router();
import ctrl from '../controllers/accidentController.js';
import quick from '../controllers/quickReportController.js';
import csrfService from '../../services/csrfService.js';

// Accident book (Health & Safety, phase 5d). Reporting is open to anyone on
// site; the book itself to admins and Health & Safety at approve or above.
// /accident-report is outside /accidents so the approve-only routeAccess
// prefix for /accidents doesn't catch it.
router.get('/accident-report', ctrl.ensureReporter, ctrl.getReport);
router.post('/accident-report', ctrl.ensureReporter, ctrl.postReport);
router.get('/accident-report/mine', ctrl.ensureReporter, ctrl.getMine);
// The quick report: one line, a photo, the site filled in. Multipart, so
// CSRF is checked after multer has read the body.
const [readQuick, saveQuick] = quick.postQuick;
router.get('/accident-report/quick', ctrl.ensureReporter, quick.getQuick);
router.post('/accident-report/quick', ctrl.ensureReporter, readQuick, csrfService.validate, saveQuick);

router.get('/accidents', ctrl.ensureBookReader, ctrl.getBook);
router.get('/accidents/:uuid/photo', ctrl.ensureBookReader, ctrl.getPhoto);
router.get('/accidents/:uuid', ctrl.ensureBookReader, ctrl.getEntry);
router.post('/accidents/:uuid', ctrl.ensureBookReader, ctrl.postEntry);

export default router;
