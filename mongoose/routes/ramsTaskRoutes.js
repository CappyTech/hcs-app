import express from 'express';
const router = express.Router();
import authService from '../../services/authService.js';
import ctrl from '../controllers/ramsTaskController.js';

// RAMS task library. The generic create, update and delete routes are off
// for ramsTask (customRoutes): hazard rows need their own editor and only
// drafts may be deleted. Read and list stay generic. Health & Safety at
// edit writes drafts; at approve approves and retires. Project-scoped grants
// (Site Managers, Supervisors) don't reach these: the library is company-wide.
const edit = authService.ensureGroup('healthSafety', 'edit');
const approve = authService.ensureGroup('healthSafety', 'approve');

router.get('/ramstask/create', edit, ctrl.getCreate);
router.post('/ramstask', edit, ctrl.postCreate);
router.get('/ramstask/update/:uuid', edit, ctrl.getUpdate);
router.post('/ramstask/:uuid/approve', approve, ctrl.postApprove);
router.post('/ramstask/:uuid/new-version', edit, ctrl.postNewVersion);
router.post('/ramstask/:uuid/retire', approve, ctrl.postRetire);
router.post('/ramstask/:uuid/reviewed', approve, ctrl.postReviewed);
router.post('/ramstask/:uuid/delete', edit, ctrl.postDelete);
// Last: /ramstask/:uuid would otherwise catch the action paths' prefixes.
router.post('/ramstask/:uuid', edit, ctrl.postUpdate);

export default router;
