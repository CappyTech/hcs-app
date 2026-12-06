import express from 'express';
import authService from '../../services/authService.js';
import csrfService from '../../services/csrfService.js';
import ctrl from '../controllers/inspectionController.js';

const router = express.Router();

// Inspections (Health & Safety). Same guard as the site day card: Site
// Managers and Supervisors hold Health & Safety at edit on their own sites,
// and the controller shows and accepts only those sites.
const HS_EDIT = [{ group: 'healthSafety', level: 'edit', project: true }];
const guard = authService.ensureGroup(HS_EDIT, null, 'admin');

router.get('/inspect', guard, ctrl.getInspections);
router.post('/inspect/items', guard, ctrl.postItem);
router.get('/inspect/item/:uuid', guard, ctrl.getItem);
router.get('/inspect/photo/:uuid', guard, ctrl.getPhoto);
router.post('/inspect/:uuid/remove', guard, ctrl.postRemove);
// Multipart (an optional photo): CSRF is checked after multer has read the body.
const [readUpload, recordIt] = ctrl.postInspection;
router.post('/inspect/:uuid', guard, readUpload, csrfService.validate, recordIt);

export default router;
