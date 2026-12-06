import express from 'express';
import authService from '../../services/authService.js';
import ctrl from '../controllers/toolboxTalkController.js';

const router = express.Router();

// Toolbox talks (Health & Safety). Same guard as the site day card: Site
// Managers and Supervisors hold Health & Safety at edit on their own sites
// and give published talks there. Writing and publishing the library is
// checked in the controller: Health & Safety on every site, and admins.
const HS_EDIT = [{ group: 'healthSafety', level: 'edit', project: true }];
const guard = authService.ensureGroup(HS_EDIT, null, 'admin');

router.get('/toolbox-talks', guard, ctrl.getLibrary);
router.get('/toolbox-talks/new', guard, ctrl.getNew);
router.post('/toolbox-talks/new', guard, ctrl.postNew);
router.post('/toolbox-talks/starters', guard, ctrl.postStarters);
router.get('/toolbox-talks/give', guard, ctrl.getGive);
router.post('/toolbox-talks/give', guard, ctrl.postGive);
router.get('/toolbox-talks/given', guard, ctrl.getGiven);
router.get('/toolbox-talks/:uuid/edit', guard, ctrl.getEdit);
router.post('/toolbox-talks/:uuid/status', guard, ctrl.postStatus);
router.get('/toolbox-talks/:uuid', guard, ctrl.getTalk);
router.post('/toolbox-talks/:uuid', guard, ctrl.postEdit);

export default router;
