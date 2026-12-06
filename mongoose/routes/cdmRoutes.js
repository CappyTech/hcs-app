import express from 'express';
const router = express.Router();
import authService from '../../services/authService.js';
import ctrl from '../controllers/cdmController.js';
import emergency from '../controllers/siteEmergencyController.js';

// CDM section and emergency details of a site. Site Managers and Supervisors hold Health & Safety
// at edit on their own sites; the controller checks the site is one of
// theirs. (No clash with the generic /site routes: those have no third part
// after the uuid but /delete.)
const HS_EDIT = [{ group: 'healthSafety', level: 'edit', project: true }];
const guard = authService.ensureGroup(HS_EDIT, null, 'admin');

router.get('/site/:uuid/cdm', guard, ctrl.getCdm);
router.post('/site/:uuid/cdm', guard, ctrl.postCdm);
// Emergency and welfare details: the same people as the CDM section.
router.get('/site/:uuid/emergency', guard, emergency.getEmergency);
router.post('/site/:uuid/emergency', guard, emergency.postEmergency);

export default router;
