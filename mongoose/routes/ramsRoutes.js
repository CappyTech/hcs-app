import express from 'express';
const router = express.Router();
import authService from '../../services/authService.js';
import ctrl from '../controllers/ramsController.js';
import builder from '../controllers/ramsBuilderController.js';
import printer from '../controllers/ramsPrintController.js';
import review from '../controllers/ramsReviewController.js';

// RAMS briefings (Health & Safety, phase 5c). Site Managers and Supervisors
// hold Health & Safety at edit on their own sites; the controller offers and
// accepts only approved RAMS on those sites and the people assigned to them.
// (POST /rams/brief doesn't reach the generic POST /rams/:uuid update: its
// uuid param check passes a non-UUID on.)
const HS_EDIT = [{ group: 'healthSafety', level: 'edit', project: true }];
const guard = authService.ensureGroup(HS_EDIT, null, 'admin');

router.get('/rams/brief', guard, ctrl.getBrief);
router.post('/rams/brief', guard, ctrl.postBrief);
router.post('/rams/brief/:uuid/link', guard, ctrl.postNewLink);


// The RAMS builder: the same people build as can edit a site's CDM section
// (the controller checks the site); approval is Health & Safety at approve.
router.get('/rams/build', guard, builder.getStart);
router.post('/rams/build', guard, builder.postStart);
router.get('/rams/build/:uuid', guard, builder.getEdit);
router.post('/rams/build/:uuid/approve', authService.ensureGroup('healthSafety', 'approve'), builder.postApprove);
router.post('/rams/build/:uuid', guard, builder.postEdit);

// The printable RAMS: Health & Safety at view, or a Site Manager /
// Supervisor on their own site (the controller checks the site).
router.get('/rams/:uuid/print', authService.ensureGroup([{ group: 'healthSafety', level: 'view', project: true }], null, 'admin'), printer.getPrint);

// Review: flag it, record a review with no change, or draft a new version.
// (Not caught by the generic POST /rams/:uuid: these paths are longer.)
router.post('/rams/:uuid/review-needed', guard, review.postReviewNeeded);
router.post('/rams/:uuid/reviewed', authService.ensureGroup('healthSafety', 'approve'), review.postReviewed);
router.post('/rams/:uuid/new-version', guard, review.postNewVersion);

export default router;
