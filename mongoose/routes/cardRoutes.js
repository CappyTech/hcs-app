import express from 'express';
import rateLimit from 'express-rate-limit';
import authService from '../../services/authService.js';
import csrfService from '../../services/csrfService.js';
import ctrl from '../controllers/cardController.js';

const router = express.Router();

// Card upload links and checks (Health & Safety). Same guard as the site day
// card: Site Managers and Supervisors hold Health & Safety at edit on their
// own sites, and the controller shows only the firms on those sites.
const HS_EDIT = [{ group: 'healthSafety', level: 'edit', project: true }];
const guard = authService.ensureGroup(HS_EDIT, null, 'admin');

router.get('/cards/links', guard, ctrl.getLinks);
router.post('/cards/links', guard, ctrl.postLink);
router.post('/cards/links/:uuid/cancel', guard, ctrl.postCancel);
router.get('/cards/check', guard, ctrl.getCheck);
router.get('/cards/photo/:uuid', guard, ctrl.getPhoto);
router.post('/cards/:uuid/checked', guard, ctrl.postChecked);
router.post('/cards/:uuid/remove', guard, ctrl.postRemove);

// The firm's page: a one-time link, no sign-in (authService PUBLIC_PATHS).
// The token is the only key, so a tight per-IP limit stops guessing on top
// of the global limiter. Multipart: CSRF is checked after multer.
const uploadLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  max: 40,
  standardHeaders: true,
  legacyHeaders: false,
  message: 'Too many requests, please try again later.',
});
const [readUpload, saveUpload] = ctrl.postUpload;
router.get('/upload-cards', uploadLimiter, ctrl.getUpload);
router.post('/upload-cards', uploadLimiter, readUpload, csrfService.validate, saveUpload);

export default router;
