import express from 'express';
import authService from '../../services/authService.js';
import ctrl from '../controllers/savedViewController.js';

// Saved views. Anyone signed in may keep their own views; sharing one with
// the company needs the /views/share route (routeAccess, admin by default),
// which savedViewService checks. A view only redirects to its list, so the
// list's own guard and data scoping decide what it shows.
const router = express.Router();
const signedIn = authService.ensureAuthenticated;
const UUID = '[0-9a-fA-F-]{36}';

router.get('/views', signedIn, ctrl.getViews);
router.post('/views', signedIn, ctrl.postView);
router.get(`/views/:uuid(${UUID})`, signedIn, ctrl.openView);
router.post(`/views/:uuid(${UUID})`, signedIn, ctrl.postUpdate);
router.post(`/views/:uuid(${UUID})/delete`, signedIn, ctrl.postDelete);

export default router;
