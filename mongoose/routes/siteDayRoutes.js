import express from 'express';
import authService from '../../services/authService.js';
import ctrl from '../controllers/siteDayController.js';

const router = express.Router();

// Site day card (Health & Safety). Same guard as /rams/brief: Site Managers
// and Supervisors hold Health & Safety at edit on their own sites, and the
// controller shows and accepts only those sites.
const HS_EDIT = [{ group: 'healthSafety', level: 'edit', project: true }];
const guard = authService.ensureGroup(HS_EDIT, null, 'admin');

router.get('/site-day', guard, ctrl.getDay);
router.post('/site-day/brief', guard, ctrl.postBrief);

export default router;
